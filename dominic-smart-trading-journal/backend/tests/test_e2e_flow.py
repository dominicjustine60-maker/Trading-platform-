import importlib.util
from datetime import datetime, timezone
from pathlib import Path

SIM_PATH = Path(__file__).resolve().parents[2] / "mt5-bridge" / "simulate.py"
SPEC = importlib.util.spec_from_file_location("mt5_simulator_e2e", SIM_PATH)
SIM = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(SIM)


def test_full_journal_flow(client):
    reg = client.post("/auth/register", json={"email": "e2e@example.com", "name": "Dominic", "password": "strong-password-1"})
    assert reg.status_code == 201
    token = reg.json()["access_token"]
    h = {"Authorization": f"Bearer {token}"}

    # Ensure broker row exists cleanly for the isolated SQLite test DB
    from app.models import Broker
    with client.app.state.Session() as db:
        if db.get(Broker, 1) is None:
            db.add(Broker(id=1, name="Exness"))
            db.commit()

    acc_res = client.post("/accounts", headers=h, json={
        "display_name": "Exness Live",
        "broker_id": 1,
        "login": 880011,
        "server": "Exness-MT5Real",
    })
    assert acc_res.status_code == 201
    acc = acc_res.json()
    key_headers = {"X-API-Key": acc["api_key"]}

    deals, positions, balance, equity = SIM.generate_history(days=7, trades_per_day=3, seed=11, now=datetime.now(timezone.utc))
    hb = client.post("/bridge/heartbeat", headers=key_headers, json={
        "login": 880011,
        "server": "Exness-MT5Real",
        "terminal_id": "term-e2e",
        "currency": "USD",
        "leverage": 500,
        "balance": balance,
        "equity": equity,
        "terminal_connected": True,
    })
    assert hb.status_code == 200

    sync_res = client.post("/bridge/sync", headers=key_headers, json={
        "deals": deals,
        "positions": positions,
        "backfill": True,
    })
    assert sync_res.status_code == 200 and sync_res.json()["deals_inserted"] == len(deals)

    trades = client.get("/trades", headers=h)
    assert trades.status_code == 200 and trades.json()["total"] > 0

    pos_out = client.get("/positions", headers=h)
    assert pos_out.status_code == 200 and pos_out.json()["position_count"] == 1

    overview = client.get("/analytics/overview", headers=h)
    assert overview.status_code == 200 and overview.json()["summary"]["trades"] > 0

    risk = client.put("/risk/settings", headers=h, json={"daily_max_loss": 500.0, "max_trades_per_day": 10})
    assert risk.status_code == 200
    assert client.get("/risk/status", headers=h).status_code == 200

    csv_rep = client.get("/reports/trades", headers=h, params={"format": "csv"})
    assert csv_rep.status_code == 200 and b"XAUUSD" in csv_rep.content

    # Changing password returns a fresh token and revokes the old one
    pw = client.post("/auth/change-password", headers=h, json={"current_password": "strong-password-1", "new_password": "strong-password-2"})
    assert pw.status_code == 200
    new_token = pw.json()["access_token"]
    assert client.get("/auth/me", headers=h).status_code == 401
    assert client.get("/auth/me", headers={"Authorization": f"Bearer {new_token}"}).status_code == 200
