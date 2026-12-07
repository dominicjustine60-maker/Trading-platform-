from datetime import datetime, timezone

from tests.test_accounts import beat
from tests.test_analytics import setup_acc
from tests.test_sync import deal, round_trip, sync

NOW = int(datetime.now(timezone.utc).timestamp())


def test_risk_settings_validation_and_persistence(client):
    h, _ = setup_acc(client)
    r = client.get("/risk/settings", headers=h)
    assert r.status_code == 200
    assert all(v is None for v in r.json().values())

    bad = client.put("/risk/settings", headers=h, json={"max_drawdown_pct": 150})
    assert bad.status_code == 422
    bad2 = client.put("/risk/settings", headers=h, json={"daily_max_loss": -10})
    assert bad2.status_code == 422

    saved = client.put(
        "/risk/settings",
        headers=h,
        json={
            "daily_profit_target": 200,
            "daily_max_loss": 100,
            "max_drawdown_pct": 10,
            "risk_per_trade_pct": 2,
            "max_trades_per_day": 5,
        },
    )
    assert saved.status_code == 200
    assert saved.json()["daily_max_loss"] == 100.0
    assert saved.json()["max_trades_per_day"] == 5


def test_risk_alerts_and_deduplication(client):
    h, acc = setup_acc(client)
    beat(client, acc["api_key"], balance=900.0, equity=900.0)
    sync(
        client,
        acc["api_key"],
        deals=(
            [deal(1, None, "balance", None, 0, 0, profit=1000, symbol=None, t=NOW - 3600)]
            + round_trip(10, "buy", 0.1, 1.1, 1.09, -120, 1, comm=0, t_in=NOW - 1800, t_out=NOW - 600)
        ),
    )
    client.put(
        "/risk/settings",
        headers=h,
        json={"daily_max_loss": 100, "risk_per_trade_pct": 5, "max_trades_per_day": 1},
    )
    st = client.get("/risk/status", headers=h).json()
    assert st["alert_only"] is True
    breached_keys = {a["key"] for a in st["alerts"]}
    assert "daily_max_loss" in breached_keys
    assert "risk_per_trade_limit" not in breached_keys  # key is risk_per_trade_pct
    assert "risk_per_trade_pct" in breached_keys

    notifs = client.get("/notifications", headers=h).json()["items"]
    kinds = [n["kind"] for n in notifs]
    assert "daily_loss_limit" in kinds
    assert "risk_per_trade_limit" in kinds

    # Saving settings again the same day must not duplicate notifications
    before = len(notifs)
    client.put("/risk/settings", headers=h, json={"daily_max_loss": 100, "risk_per_trade_pct": 5})
    after = client.get("/notifications", headers=h).json()["total"]
    assert after == before


def test_drawdown_limit_ignores_deposits(client):
    h, acc = setup_acc(client)
    # Deposit 1000 and lose 100 with NO prior heartbeat (acc.balance == 0)
    sync(
        client,
        acc["api_key"],
        deals=(
            [deal(1, None, "balance", None, 0, 0, profit=1000, symbol=None, t=NOW - 3600)]
            + round_trip(10, "buy", 0.1, 1.1, 1.09, -100, 1, comm=0, t_in=NOW - 1800, t_out=NOW - 600)
        ),
    )
    client.put("/risk/settings", headers=h, json={"max_drawdown_pct": 8})
    st = client.get("/risk/status", headers=h).json()
    dd_item = next(i for i in st["items"] if i["key"] == "max_drawdown_pct")
    assert dd_item["value"] == 10.0
    assert dd_item["state"] == "breached"
