from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.models import AccountSnapshot
from tests.test_accounts import add, beat, broker, user
from tests.test_sync import deal, round_trip, sync

NOW = int(datetime.now(timezone.utc).timestamp())


def setup_acc(c, email="a@example.com"):
    h = user(c, email)
    bid = broker(c) if email == "a@example.com" else 1
    acc = add(c, h, bid, login=1001 if email == "a@example.com" else 2002).json()
    return h, acc


def test_overview_empty_and_with_trades(client):
    h, acc = setup_acc(client)
    empty = client.get("/analytics/overview", headers=h).json()
    assert empty["has_accounts"] is True and empty["has_trades"] is False
    assert empty["summary"]["trades"] == 0

    beat(client, acc["api_key"], balance=1050.0, equity=1060.0)
    sync(
        client,
        acc["api_key"],
        deals=(
            [deal(1, None, "balance", None, 0, 0, profit=1000, symbol=None, t=NOW - 7200)]
            + round_trip(10, "buy", 0.2, 2000, 2010, 80, 10, symbol="XAUUSD", comm=-2, t_in=NOW - 3600, t_out=NOW - 1800)
            + round_trip(11, "sell", 0.1, 1.1, 1.11, -30, 20, symbol="EURUSD", comm=-1, t_in=NOW - 1200, t_out=NOW - 600)
        ),
    )
    ov = client.get("/analytics/overview", headers=h).json()
    assert ov["has_trades"] is True
    assert ov["accounts"]["connected"] == 1
    assert ov["summary"]["trades"] == 2
    assert ov["summary"]["wins"] == 1 and ov["summary"]["losses"] == 1
    assert ov["summary"]["net_profit"] == 44.0
    assert ov["summary"]["deposits"] == 1000.0
    assert len(ov["by_symbol"]) == 2


def test_snapshot_throttle_10_minutes(client):
    h, acc = setup_acc(client)
    beat(client, acc["api_key"], balance=1000.0, equity=1000.0)
    beat(client, acc["api_key"], balance=1010.0, equity=1015.0)
    with client.app.state.Session() as db:
        snaps = db.scalars(select(AccountSnapshot)).all()
        assert len(snaps) == 1
        snaps[0].taken_at = datetime.now(timezone.utc) - timedelta(minutes=11)
        db.commit()
    beat(client, acc["api_key"], balance=1020.0, equity=1025.0)
    with client.app.state.Session() as db:
        assert len(db.scalars(select(AccountSnapshot)).all()) == 2


def test_accounts_comparison_and_calendar_and_isolation(client):
    ha, a = setup_acc(client, "a@example.com")
    hb, b = setup_acc(client, "b@example.com")
    sync(client, a["api_key"], round_trip(1, "buy", 0.1, 1.1, 1.11, 25, 1, comm=0))
    sync(client, b["api_key"], round_trip(2, "sell", 0.1, 1.1, 1.11, -15, 10, comm=0))

    comp = client.get("/analytics/accounts", headers=ha).json()
    assert len(comp) == 1 and comp[0]["net_profit"] == 25.0

    month = datetime.now(timezone.utc).strftime("%Y-%m")
    cal = client.get("/analytics/calendar", headers=ha, params={"month": month}).json()
    assert cal["month_net"] == 25.0 and cal["month_trades"] == 1

    assert client.get("/analytics/overview", headers=hb, params={"account_id": a["id"]}).status_code == 404
    assert client.get("/analytics/overview", headers=ha, params={"date_from": "2026-11-10", "date_to": "2026-11-01"}).status_code == 400
