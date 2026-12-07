from datetime import datetime, timezone

from tests.test_accounts import beat
from tests.test_analytics import setup_acc
from tests.test_sync import round_trip, sync

NOW = int(datetime.now(timezone.utc).timestamp())


def test_reports_csv_and_isolation(client):
    ha, a = setup_acc(client, "a@example.com")
    hb, _ = setup_acc(client, "b@example.com")

    beat(client, a["api_key"], balance=1050.0, equity=1050.0)
    sync(
        client,
        a["api_key"],
        deals=round_trip(10, "buy", 0.2, 2000, 2010, 50, 1, symbol="XAUUSD", comm=0, t_in=NOW - 1200, t_out=NOW - 600),
    )

    r_csv = client.get("/reports/trades", headers=ha, params={"format": "csv"})
    assert r_csv.status_code == 200
    assert "attachment;" in r_csv.headers["content-disposition"]
    assert "XAUUSD" in r_csv.content.decode("utf-8-sig")

    p_csv = client.get("/reports/performance", headers=ha, params={"format": "csv"})
    assert p_csv.status_code == 200
    assert "Net P/L" in p_csv.content.decode("utf-8-sig")

    # Isolation and validation
    assert client.get("/reports/trades", headers=hb, params={"format": "csv", "account_id": a["id"]}).status_code == 404
    assert client.get("/reports/trades", headers=ha, params={"format": "bad"}).status_code == 422
    assert (
        client.get("/reports/performance", headers=ha, params={"format": "csv", "date_from": "2026-12-10", "date_to": "2026-12-01"}).status_code
        == 400
    )
