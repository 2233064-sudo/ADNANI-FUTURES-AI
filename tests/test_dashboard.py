import re

import pytest

from adnani.config import Config
from adnani.dashboard.app import NAV, create_app

from .conftest import FakeClient

PW = "correct-horse-battery"


@pytest.fixture
def app(dbp, real, tmp_path):
    cfg = Config(home=tmp_path, db_path=dbp, log_dir=tmp_path / "logs", backup_dir=tmp_path / "bk",
                 dashboard_password=PW, dashboard_secret_key="k" * 40)
    return create_app(cfg, FakeClient(real), testing=True)


def csrf(client, path="/login"):
    html = client.get(path).get_data(as_text=True)
    return re.search(r'name="csrf" value="([^"]+)"', html).group(1)


@pytest.fixture
def logged(app):
    c = app.test_client()
    tok = csrf(c)
    r = c.post("/login", data={"password": PW, "csrf": tok})
    assert r.status_code == 302
    return c


def test_requires_secrets(dbp, tmp_path):
    cfg = Config(home=tmp_path, db_path=dbp, log_dir=tmp_path, backup_dir=tmp_path)
    with pytest.raises(RuntimeError):
        create_app(cfg)


def test_login_required(app):
    c = app.test_client()
    r = c.get("/filters")
    assert r.status_code == 302 and "/login" in r.headers["Location"]
    assert c.get("/healthz").get_json() == {"status": "ok"}


def test_csrf_enforced(app):
    c = app.test_client()
    c.get("/login")
    assert c.post("/login", data={"password": PW}).status_code == 400


def test_wrong_password_rate_limited(app):
    c = app.test_client()
    tok = csrf(c)
    for _ in range(5):
        assert c.post("/login", data={"password": "nope", "csrf": tok}).status_code == 200
    assert c.post("/login", data={"password": PW, "csrf": tok}).status_code == 429


def test_open_redirect_blocked(app):
    c = app.test_client()
    tok = csrf(c)
    r = c.post("/login?next=//evil.com", data={"password": PW, "csrf": tok})
    assert r.headers["Location"] == "/"


@pytest.mark.parametrize("ep", [n[0] for n in NAV])
def test_all_pages_render(logged, app, ep):
    with app.test_request_context():
        from flask import url_for
        path = url_for(ep)
    r = logged.get(path)
    assert r.status_code == 200, path
    assert r.headers["X-Frame-Options"] == "DENY" and "Content-Security-Policy" in r.headers


def test_filter_toggle_and_params(logged, dbp):
    from adnani.settings_store import SettingsStore
    st = SettingsStore(dbp)
    before = st.get_filter("rsi")["enabled"]
    tok = csrf(logged, "/filters")
    assert logged.post("/filters/rsi/toggle", data={"csrf": tok}).status_code == 302
    assert st.get_filter("rsi")["enabled"] is (not before)
    assert 'id="f-rsi"' in logged.get("/filters").get_data(as_text=True)
    r = logged.post("/filters/rsi/params", data={"csrf": tok, "period": "abc"}, follow_redirects=True)
    assert "invalid value" in r.get_data(as_text=True)
    r = logged.post("/filters/rsi/params", data={"csrf": tok, "period": "21", "weight": "2"}, follow_redirects=True)
    assert "parameters saved" in r.get_data(as_text=True)
    assert st.get_filter("rsi")["params"]["period"] == 21
    # stale version -> conflict reported, not applied
    r = logged.post("/filters/rsi/toggle", data={"csrf": tok, "version": "0"}, follow_redirects=True)
    assert "was modified" in r.get_data(as_text=True)


def test_toggle_without_csrf_rejected(logged):
    assert logged.post("/filters/rsi/toggle").status_code == 400


def test_risk_cap_enforced_in_ui(logged):
    tok = csrf(logged, "/risk")
    r = logged.post("/risk", data={"csrf": tok, "risk_pct": "5"}, follow_redirects=True)
    assert "must be &lt;= 1.0" in r.get_data(as_text=True)


def test_sql_injection_in_path_is_harmless(logged):
    assert logged.get("/signal/' OR 1=1 --").status_code == 404
    assert logged.get("/scanner/1%20OR%201=1").status_code == 404


def test_users_add_remove(logged):
    tok = csrf(logged, "/users")
    logged.post("/users", data={"csrf": tok, "action": "add", "user_id": "999", "role": "viewer"})
    assert "999" in logged.get("/users").get_data(as_text=True)
    r = logged.post("/users", data={"csrf": tok, "action": "add", "user_id": "x1", "role": "viewer"}, follow_redirects=True)
    assert "numeric" in r.get_data(as_text=True)


def test_backup_button(logged, tmp_path):
    tok = csrf(logged, "/database")
    r = logged.post("/database", data={"csrf": tok}, follow_redirects=True)
    assert "backup written" in r.get_data(as_text=True)
