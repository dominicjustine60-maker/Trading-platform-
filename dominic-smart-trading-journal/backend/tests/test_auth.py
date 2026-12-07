from app.routers import auth as auth_router

U = {"email": "Dom@Example.com", "name": "Dom", "password": "correct-horse-1"}


def register(c):
    return c.post("/auth/register", json=U)


def test_register_login_me(client):
    r = register(client)
    assert r.status_code == 201 and r.json()["user"]["email"] == "dom@example.com"
    r = client.post("/auth/login", json={"email": "dom@example.com", "password": U["password"]})
    token = r.json()["access_token"]
    me = client.get("/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200 and me.json()["timezone"] == "Africa/Dar_es_Salaam"


def test_duplicate_email_rejected(client):
    register(client)
    assert register(client).status_code == 409


def test_wrong_password_and_unknown_email_same_error(client):
    register(client)
    a = client.post("/auth/login", json={"email": "dom@example.com", "password": "nope-nope-nope"})
    b = client.post("/auth/login", json={"email": "who@example.com", "password": "nope-nope-nope"})
    assert a.status_code == b.status_code == 401 and a.json() == b.json()


def test_protected_route_needs_token(client):
    assert client.get("/auth/me").status_code == 401
    assert client.get("/auth/me", headers={"Authorization": "Bearer garbage"}).status_code == 401


def test_short_password_rejected(client):
    r = client.post("/auth/register", json={**U, "password": "short"})
    assert r.status_code == 422


def test_change_password_invalidates_old_sessions(client):
    old_token = register(client).json()["access_token"]
    old_headers = {"Authorization": f"Bearer {old_token}"}
    bad = client.post("/auth/change-password", headers=old_headers, json={"current_password": "x" * 9, "new_password": "brand-new-pass"})
    assert bad.status_code == 400
    ok = client.post("/auth/change-password", headers=old_headers, json={"current_password": U["password"], "new_password": "brand-new-pass"})
    assert ok.status_code == 200
    new_token = ok.json()["access_token"]
    assert new_token != old_token
    assert client.get("/auth/me", headers=old_headers).status_code == 401
    assert client.get("/auth/me", headers={"Authorization": f"Bearer {new_token}"}).status_code == 200
    assert client.post("/auth/login", json={"email": "dom@example.com", "password": "brand-new-pass"}).status_code == 200


def test_reset_flow_single_use_and_invalidates_old_sessions(client, monkeypatch):
    old_token = register(client).json()["access_token"]
    sent = {}
    monkeypatch.setattr(auth_router.mailer, "send_reset_link", lambda email, link: sent.update(link=link))
    r = client.post("/auth/forgot-password", json={"email": "dom@example.com"})
    assert r.status_code == 200
    token = sent["link"].split("reset_token=")[1]
    ok = client.post("/auth/reset-password", json={"token": token, "password": "after-reset-1"})
    assert ok.status_code == 200
    assert client.get("/auth/me", headers={"Authorization": f"Bearer {old_token}"}).status_code == 401
    again = client.post("/auth/reset-password", json={"token": token, "password": "after-reset-2"})
    assert again.status_code == 400
    assert client.post("/auth/login", json={"email": "dom@example.com", "password": "after-reset-1"}).status_code == 200


def test_forgot_password_does_not_reveal_unknown_email(client):
    r = client.post("/auth/forgot-password", json={"email": "ghost@example.com"})
    assert r.status_code == 200
