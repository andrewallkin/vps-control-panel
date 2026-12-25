from datetime import timedelta

import httpx
import pytest
from conftest import login, totp_code
from sqlalchemy import text

import vpscp_panel.db as db_module
from vpscp_panel.agent_client import AgentClient


def csrf_headers(auth):
    return {"X-CSRF-Token": auth["csrf_token"]}


def step_up(client, auth, admin_user, when):
    code = totp_code(admin_user["totp_secret"], when)
    return client.post(
        "/api/auth/step-up",
        json={"code": code},
        headers=csrf_headers(auth),
    )


@pytest.fixture
def step_time(frozen_time):
    return frozen_time + timedelta(seconds=31)


@pytest.fixture
def agent_requests():
    return []


@pytest.fixture
def update_transport(agent_requests):
    def handler(request: httpx.Request) -> httpx.Response:
        agent_requests.append(request)
        path = request.url.path
        if path == "/v1/update/start" and request.method == "POST":
            return httpx.Response(
                200,
                json={"status": "started", "log": "/var/lib/vpscp/self-update.log"},
            )
        if path == "/v1/update/status" and request.method == "GET":
            return httpx.Response(
                200,
                json={"running": False, "exit_code": 0, "lines": ["==> Done"], "next": 2},
            )
        return httpx.Response(404, json={"detail": "not found"})

    return httpx.MockTransport(handler)


@pytest.fixture
def update_client(client_factory, update_transport):
    with client_factory(transport=update_transport) as test_client:
        yield test_client


def test_start_requires_auth(update_client):
    assert update_client.post("/api/update/self").status_code == 401


def test_start_requires_csrf(update_client, admin_user, frozen_time):
    login(update_client, admin_user, frozen_time)
    response = update_client.post("/api/update/self")
    assert response.status_code == 403


def test_start_requires_step_up(update_client, admin_user, frozen_time):
    auth = login(update_client, admin_user, frozen_time)
    response = update_client.post("/api/update/self", headers=csrf_headers(auth))
    assert response.status_code == 403
    assert response.json()["detail"] == "step_up_required"


def test_start_proxies_to_agent_after_step_up(
    update_client, admin_user, frozen_time, step_time, agent_requests
):
    auth = login(update_client, admin_user, frozen_time)
    assert step_up(update_client, auth, admin_user, step_time).status_code == 200
    response = update_client.post("/api/update/self", headers=csrf_headers(auth))
    assert response.status_code == 200, response.text
    assert response.json() == {
        "status": "started",
        "log": "/var/lib/vpscp/self-update.log",
    }
    assert [(r.method, r.url.path) for r in agent_requests] == [("POST", "/v1/update/start")]


def test_start_records_panel_event(update_client, admin_user, frozen_time, step_time):
    auth = login(update_client, admin_user, frozen_time)
    step_up(update_client, auth, admin_user, step_time)
    update_client.post("/api/update/self", headers=csrf_headers(auth))
    assert db_module.SessionLocal is not None
    with db_module.SessionLocal() as db:
        rows = db.execute(
            text("SELECT operation, ok FROM panel_event WHERE operation = 'update.start'")
        ).all()
    assert rows == [("update.start", True)]


def test_start_passes_through_agent_conflict(update_client, admin_user, frozen_time, step_time):
    auth = login(update_client, admin_user, frozen_time)
    step_up(update_client, auth, admin_user, step_time)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/update/start":
            return httpx.Response(409, json={"detail": "agent jobs are running"})
        return httpx.Response(404, json={"detail": "not found"})

    update_client.app.state.agent = AgentClient(
        "/fake.sock", transport=httpx.MockTransport(handler)
    )
    response = update_client.post("/api/update/self", headers=csrf_headers(auth))
    assert response.status_code == 409
    assert response.json()["detail"] == "agent jobs are running"


def test_status_requires_auth(update_client):
    assert update_client.get("/api/update/status").status_code == 401


def test_status_proxies_since_param(update_client, admin_user, frozen_time, agent_requests):
    login(update_client, admin_user, frozen_time)
    response = update_client.get("/api/update/status", params={"since": 5})
    assert response.status_code == 200
    assert response.json() == {
        "running": False,
        "exit_code": 0,
        "lines": ["==> Done"],
        "next": 2,
    }
    status_requests = [r for r in agent_requests if r.url.path == "/v1/update/status"]
    assert status_requests[-1].url.params.get("since") == "5"
