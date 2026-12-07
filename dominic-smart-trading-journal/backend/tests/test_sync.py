from datetime import date, datetime, timezone

from sqlalchemy import select

from app.models import DailyStat, Deal, Notification
from tests.test_accounts import add, broker, user

NOW = int(datetime.now(timezone.utc).timestamp())


def setup(c, email="a@example.com"):
    h = user(c, email)
    created = add(c, h, broker(c) if email == "a@example.com" else 1, login=1001 if email == "a@example.com" else 2002).json()
    return h, created


def deal(ticket, pos, kind, entry, vol, price, profit=0, comm=0, swap=0, t=NOW, symbol="EURUSD"):
    return {"ticket": ticket, "position_id": pos, "kind": kind, "entry": entry, "symbol": symbol,
            "volume": vol, "price": price, "profit": profit, "commission": comm, "swap": swap, "time": t}


def sync(c, key, deals=None, positions=None, backfill=False):
    body = {"deals": deals or [], "backfill": backfill}
    if positions is not None:
        body["positions"] = positions
    return c.post("/bridge/sync", headers={"X-API-Key": key}, json=body)


def round_trip(pos, side, vol, p_in, p_out, profit, base, symbol="EURUSD", comm=-0.5, swap=0, t_in=NOW - 3600, t_out=NOW - 1800):
    out_kind = "sell" if side == "buy" else "buy"
    return [deal(base, pos, side, "in", vol, p_in, comm=comm, t=t_in, symbol=symbol),
            deal(base + 1, pos, out_kind, "out", vol, p_out, profit=profit, comm=comm, swap=swap, t=t_out, symbol=symbol)]


def trades(c, h, **params):
    return c.get("/trades", headers=h, params=params).json()


def test_closed_trade_net_profit_and_duration(client):
    h, acc = setup(client)
    r = sync(client, acc["api_key"], round_trip(500, "buy", 0.10, 1.10, 1.105, 50, 1, swap=-0.2))
    assert r.status_code == 200 and r.json()["deals_inserted"] == 2
    t = trades(client, h)["items"][0]
    assert t["status"] == "closed" and t["side"] == "buy" and t["symbol"] == "EURUSD"
    assert t["gross_profit"] == 50 and t["commission"] == -1.0 and t["swap"] == -0.2
    assert t["net_profit"] == 48.8 and t["duration_seconds"] == 1800
    assert t["open_price"] == 1.1 and t["close_price"] == 1.105


def test_sync_is_idempotent(client):
    h, acc = setup(client)
    deals = round_trip(500, "buy", 0.10, 1.10, 1.105, 50, 1)
    sync(client, acc["api_key"], deals)
    again = sync(client, acc["api_key"], deals).json()
    assert again["deals_inserted"] == 0
    assert trades(client, h)["total"] == 1
    with client.app.state.Session() as db:
        assert len(db.scalars(select(Deal)).all()) == 2
        stat = db.scalar(select(DailyStat))
        assert stat.trades == 1 and float(stat.net_profit) == 49.0


def test_partial_close_keeps_trade_open_until_fully_closed(client):
    h, acc = setup(client)
    key = acc["api_key"]
    d_in = deal(1, 700, "buy", "in", 1.0, 1.10, comm=-1, t=NOW - 3000)
    d_out1 = deal(2, 700, "sell", "out", 0.4, 1.105, profit=20, comm=-0.4, t=NOW - 2000)
    sync(client, key, [d_in, d_out1])
    t = trades(client, h)["items"][0]
    assert t["status"] == "open" and t["gross_profit"] == 20 and t["close_time"] is None
    d_out2 = deal(3, 700, "sell", "out", 0.6, 1.11, profit=45, comm=-0.6, t=NOW - 1000)
    sync(client, key, [d_out2])
    t = trades(client, h)["items"][0]
    assert t["status"] == "closed" and t["gross_profit"] == 65 and t["close_price"] == 1.108
    assert t["net_profit"] == 65 - 2.0 and trades(client, h)["total"] == 1


def test_deposits_and_withdrawals_are_not_trading_profit(client):
    h, acc = setup(client)
    sync(client, acc["api_key"], [deal(10, None, "balance", None, 0, 0, profit=1000, symbol=None),
                                  deal(11, None, "balance", None, 0, 0, profit=-200, symbol=None)])
    assert trades(client, h)["total"] == 0
    with client.app.state.Session() as db:
        stat = db.scalar(select(DailyStat))
        assert float(stat.deposits) == 1000 and float(stat.withdrawals) == 200
        assert float(stat.net_profit) == 0 and stat.trades == 0


def test_daily_stats_use_the_users_timezone(client):
    h, acc = setup(client)
    close = int(datetime(2026, 11, 10, 22, 30, tzinfo=timezone.utc).timestamp())   # 01:30 on 11 Nov in Dar es Salaam
    sync(client, acc["api_key"], round_trip(800, "sell", 0.1, 1.2, 1.19, 30, 20, t_in=close - 600, t_out=close), backfill=True)
    with client.app.state.Session() as db:
        stat = db.scalar(select(DailyStat))
        assert stat.stat_date == date(2026, 11, 11)
        assert stat.wins == 1 and stat.losses == 0 and float(stat.gross_profit) == 29.0


def test_wins_and_losses_counted_per_day(client):
    h, acc = setup(client)
    deals = (round_trip(1, "buy", 0.1, 1.1, 1.11, 10, 100) + round_trip(2, "buy", 0.1, 1.1, 1.09, -20, 110)
             + round_trip(3, "buy", 0.1, 1.1, 1.1, 1.0, 120, comm=-0.5))
    sync(client, acc["api_key"], deals)
    with client.app.state.Session() as db:
        stat = db.scalar(select(DailyStat))
        assert stat.trades == 3 and stat.wins == 1 and stat.losses == 2   # third trade: 1.0 - 1.0 commission = 0 -> neither
        assert float(stat.gross_loss) == -21.0


def test_notifications_only_for_fresh_live_trades(client):
    h, acc = setup(client)
    key = acc["api_key"]
    sync(client, key, [deal(1, 9, "buy", "in", 0.1, 1.1, t=NOW - 120)])
    sync(client, key, [deal(2, 9, "sell", "out", 0.1, 1.11, profit=10, t=NOW - 60)])
    with client.app.state.Session() as db:
        kinds = sorted(n.kind for n in db.scalars(select(Notification)))
    assert kinds == ["trade_closed", "trade_opened"]


def test_backfill_and_old_trades_do_not_notify(client):
    h, acc = setup(client)
    sync(client, acc["api_key"], round_trip(5, "buy", 0.1, 1.1, 1.11, 10, 1), backfill=True)
    sync(client, acc["api_key"], round_trip(6, "buy", 0.1, 1.1, 1.11, 10, 3, t_in=NOW - 9 * 86400, t_out=NOW - 8 * 86400))
    with client.app.state.Session() as db:
        assert db.scalars(select(Notification)).all() == []


def test_filters_sort_and_pagination(client):
    h, acc = setup(client)
    deals = (round_trip(1, "buy", 0.1, 1.1, 1.11, 10.5, 100, symbol="EURUSD", comm=0)
             + round_trip(2, "sell", 0.2, 2000, 2010, -20, 110, symbol="XAUUSD", comm=0)
             + round_trip(3, "sell", 0.3, 1.1, 1.09, 5, 120, symbol="EURUSD", comm=0))
    sync(client, acc["api_key"], deals)
    assert trades(client, h, symbol="eur")["total"] == 2
    assert trades(client, h, side="sell")["total"] == 2
    assert trades(client, h, result="loss")["total"] == 1
    assert trades(client, h, result="win")["total"] == 2
    asc = trades(client, h, sort="net_profit", order="asc")["items"]
    assert [t["net_profit"] for t in asc] == [-20, 5, 10.5]
    assert trades(client, h, sort="volume", order="desc")["items"][0]["volume"] == 0.3
    p2 = trades(client, h, page_size=2, page=2)
    assert p2["total"] == 3 and len(p2["items"]) == 1 and p2["net_profit_total"] == -4.5
    today = datetime.now(timezone.utc).date().isoformat()
    assert trades(client, h, date_from="2000-01-01", date_to="2000-01-02")["total"] == 0
    assert trades(client, h, date_from=today, date_to=today)["total"] >= 0


def test_live_positions_snapshot(client):
    h, acc = setup(client)
    key = acc["api_key"]
    pos = {"ticket": 900, "kind": "position", "order_type": "buy", "symbol": "XAUUSD", "side": "buy", "volume": 0.1,
           "open_price": 2000.5, "current_price": 2002.0, "sl": 1990, "tp": 2020, "profit": 15.0, "swap": -0.5,
           "magic": 0, "comment": "", "time": NOW - 100}
    pend = {**pos, "ticket": 901, "kind": "pending", "order_type": "buy_limit", "profit": 0, "swap": 0}
    sync(client, key, positions=[pos, pend])
    out = client.get("/positions", headers=h).json()
    assert out["position_count"] == 1 and out["pending_count"] == 1 and out["floating_profit"] == 14.5
    sync(client, key)                                   # no snapshot sent: nothing changes
    assert len(client.get("/positions", headers=h).json()["items"]) == 2
    sync(client, key, positions=[])                     # empty snapshot: everything closed
    assert client.get("/positions", headers=h).json()["items"] == []


def test_sync_state_returns_newest_deal_time(client):
    h, acc = setup(client)
    key = acc["api_key"]
    assert client.get("/bridge/sync-state", headers={"X-API-Key": key}).json() == {"last_deal_time": 0, "deal_count": 0}
    sync(client, key, round_trip(1, "buy", 0.1, 1.1, 1.11, 10, 1, t_in=NOW - 500, t_out=NOW - 100))
    state = client.get("/bridge/sync-state", headers={"X-API-Key": key}).json()
    assert state["last_deal_time"] == NOW - 100 and state["deal_count"] == 2


def test_users_only_see_their_own_trades(client):
    ha, a = setup(client)
    sync(client, a["api_key"], round_trip(1, "buy", 0.1, 1.1, 1.11, 10, 1))
    hb = user(client, "b@example.com")
    b = add(client, hb, 1, login=2002).json()
    assert trades(client, hb)["total"] == 0 and client.get("/positions", headers=hb).json()["items"] == []
    assert client.get("/trades", headers=hb, params={"account_id": a["id"]}).status_code == 404
    sync(client, b["api_key"], round_trip(2, "sell", 0.1, 1.1, 1.09, 10, 50))
    assert trades(client, ha)["total"] == 1 and trades(client, hb)["total"] == 1


def test_sync_needs_valid_key_and_enabled_account(client):
    h, acc = setup(client)
    assert client.post("/bridge/sync", json={"deals": []}).status_code == 401
    assert sync(client, "dstj_nope").status_code == 401
    client.post(f"/accounts/{acc['id']}/disconnect", headers=h)
    assert sync(client, acc["api_key"]).status_code == 403
    assert client.get("/bridge/sync-state", headers={"X-API-Key": acc["api_key"]}).status_code == 403


def test_rejects_bad_payload(client):
    h, acc = setup(client)
    bad = client.post("/bridge/sync", headers={"X-API-Key": acc["api_key"]}, json={"deals": [{"ticket": 1}]})
    assert bad.status_code == 422
