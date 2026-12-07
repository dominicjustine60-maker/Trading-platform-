from datetime import datetime, timezone

from tests.test_accounts import beat
from tests.test_analytics import setup_acc
from tests.test_sync import round_trip, sync

NOW = int(datetime.now(timezone.utc).timestamp())


def test_notifications_lifecycle_and_isolation(client):
    ha, a = setup_acc(client, "a@example.com")
    hb, _ = setup_acc(client, "b@example.com")

    beat(client, a["api_key"], balance=1000.0, equity=1000.0)
    sync(
        client,
        a["api_key"],
        deals=round_trip(10, "buy", 0.1, 1.1, 1.11, 50, 1, comm=0, t_in=NOW - 600, t_out=NOW - 60),
    )

    page = client.get("/notifications", headers=ha).json()
    assert page["total"] >= 1
    assert page["unread"] == page["total"]
    first_id = page["items"][0]["id"]

    assert client.get("/notifications/unread-count", headers=ha).json()["count"] == page["unread"]
    assert client.get("/notifications/unread-count", headers=hb).json()["count"] == 0

    # Isolation: user B cannot read or delete user A's notification
    assert client.post(f"/notifications/{first_id}/read", headers=hb).status_code == 404
    assert client.delete(f"/notifications/{first_id}", headers=hb).status_code == 404

    # Mark one read
    res = client.post(f"/notifications/{first_id}/read", headers=ha)
    assert res.status_code == 200 and res.json()["read_at"] is not None

    # Mark all read
    assert client.post("/notifications/read-all", headers=ha).status_code == 200
    assert client.get("/notifications/unread-count", headers=ha).json()["count"] == 0

    # Delete one
    assert client.delete(f"/notifications/{first_id}", headers=ha).status_code == 200
    assert client.get("/notifications", headers=ha).json()["total"] == page["total"] - 1
