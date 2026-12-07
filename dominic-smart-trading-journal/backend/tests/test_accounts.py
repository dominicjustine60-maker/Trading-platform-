from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from sqlalchemy import select

from app.models import Broker, MT5Account, Notification
from app.services.connection import check_heartbeats, effective_status


def user(c, email="a@example.com"):
    r = c.post("/auth/register", json={"email": email, "name": "T", "password": "password-123"})
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def broker(c) -> int:
    with c.app.state.Session() as db:
        b = Broker(name="Exness")
        db.add(b)
        db.commit()
        return b.id


def add(c, h, bid, login=1001, server="Exness-MT5Real"):
    return c.post("/accounts", headers=h, json={"display_name": "Gold", "broker_id": bid, "login": login, "server": server})


def beat(c, key, login=1001, **kw):
    body = {"login": login, "server": "Exness-MT5Real", "terminal_id": "T1", "currency": "USD",
            "leverage": 500, "balance": 1000.5, "equity": 1010.25, **kw}
    return c.post("/bridge/heartbeat", headers={"X-API-Key": key}, json=body)


def test_key_is_shown_once(client):
    h, bid = user(client), broker(client)
    r = add(client, h, bid)
    assert r.status_code == 201 and r.json()["api_key"].startswith("dstj_")
    listed = client.get("/accounts", headers=h).json()
    assert len(listed) == 1 and "api_key" not in listed[0] and "api_key_hash" not in listed[0]


def test_new_account_is_not_connected(client):
    h, bid = user(client), broker(client)
    assert add(client, h, bid).json()["status"] == "disconnected"


def test_duplicate_account_rejected(client):
    h, bid = user(client), broker(client)
    add(client, h, bid)
    assert add(client, h, bid).status_code == 409


def test_users_cannot_touch_each_others_accounts(client):
    a, b, bid = user(client, "a@example.com"), user(client, "b@example.com"), broker(client)
    acc_id = add(client, a, bid).json()["id"]
    assert client.get("/accounts", headers=b).json() == []
    assert client.get(f"/accounts/{acc_id}", headers=b).status_code == 404
    assert client.delete(f"/accounts/{acc_id}", headers=b).status_code == 404
    assert client.post(f"/accounts/{acc_id}/disconnect", headers=b).status_code == 404


def test_heartbeat_connects_and_updates_numbers(client):
    h, bid = user(client), broker(client)
    created = add(client, h, bid).json()
    assert beat(client, created["api_key"]).status_code == 200
    acc = client.get(f"/accounts/{created['id']}", headers=h).json()
    assert acc["status"] == "connected" and acc["balance"] == 1000.5 and acc["equity"] == 1010.25
    assert acc["currency"] == "USD" and acc["leverage"] == 500


def test_bridge_rejects_bad_key_and_wrong_login(client):
    h, bid = user(client), broker(client)
    key = add(client, h, bid).json()["api_key"]
    assert beat(client, "dstj_wrong").status_code == 401
    assert client.post("/bridge/heartbeat", json={}).status_code == 401
    assert beat(client, key, login=9999).status_code == 403


def test_disconnected_account_rejects_heartbeats(client):
    h, bid = user(client), broker(client)
    created = add(client, h, bid).json()
    beat(client, created["api_key"])
    r = client.post(f"/accounts/{created['id']}/disconnect", headers=h)
    assert r.json()["status"] == "disconnected" and r.json()["is_enabled"] is False
    assert beat(client, created["api_key"]).status_code == 403
    client.post(f"/accounts/{created['id']}/connect", headers=h)
    assert beat(client, created["api_key"]).status_code == 200


def test_terminal_offline_is_not_shown_as_connected(client):
    h, bid = user(client), broker(client)
    created = add(client, h, bid).json()
    beat(client, created["api_key"], terminal_connected=False)
    assert client.get(f"/accounts/{created['id']}", headers=h).json()["status"] == "disconnected"


def test_rotate_key_kills_old_key(client):
    h, bid = user(client), broker(client)
    created = add(client, h, bid).json()
    new = client.post(f"/accounts/{created['id']}/rotate-key", headers=h).json()["api_key"]
    assert beat(client, created["api_key"]).status_code == 401
    assert beat(client, new).status_code == 200


def test_effective_status_follows_heartbeat_age():
    now = datetime.now(timezone.utc)
    mk = lambda secs, enabled=True: SimpleNamespace(is_enabled=enabled, status="connected",
                                                    last_heartbeat_at=now - timedelta(seconds=secs))
    assert effective_status(mk(10), now) == "connected"
    assert effective_status(mk(90), now) == "stale"
    assert effective_status(mk(400), now) == "disconnected"
    assert effective_status(mk(10, enabled=False), now) == "disconnected"
    assert effective_status(SimpleNamespace(is_enabled=True, status="connected", last_heartbeat_at=None), now) == "disconnected"


def test_monitor_marks_lost_then_restored_with_one_notification_each(client):
    h, bid = user(client), broker(client)
    created = add(client, h, bid).json()
    beat(client, created["api_key"])
    Session = client.app.state.Session
    with Session() as db:
        acc = db.scalar(select(MT5Account))
        acc.last_heartbeat_at = datetime.now(timezone.utc) - timedelta(minutes=10)
        db.commit()
        assert check_heartbeats(db) == 1
        assert check_heartbeats(db) == 0          # running again must not repeat the alert
    assert client.get(f"/accounts/{created['id']}", headers=h).json()["status"] == "disconnected"
    beat(client, created["api_key"])
    with Session() as db:
        kinds = [n.kind for n in db.scalars(select(Notification).order_by(Notification.created_at))]
    assert sorted(kinds) == ["connection_lost", "connection_restored"]
    events = client.get(f"/accounts/{created['id']}/connections", headers=h).json()
    assert [e["state"] for e in events] == ["connected", "disconnected", "connected"]
