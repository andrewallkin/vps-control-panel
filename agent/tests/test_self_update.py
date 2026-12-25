import subprocess
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from vpscp_agent import audit
from vpscp_agent.config import load_settings
from vpscp_agent.main import create_app
from vpscp_agent.self_update import (
    REPO_HINT_FILENAME,
    UPDATE_UNIT,
    resolve_update_script,
)


@pytest.fixture
def update_env(tmp_path, monkeypatch):
    """A settings env with no update script configured."""
    env = {
        "VPSCP_STATE_DIR": str(tmp_path / "state"),
        "VPSCP_SOCKET_PATH": str(tmp_path / "agent.sock"),
        "VPSCP_APPS_DIR": str(tmp_path / "apps"),
        "VPSCP_STACK_DIR": str(tmp_path / "stack"),
        "VPSCP_DISK_PATHS": str(tmp_path),
        "VPSCP_METRICS_INTERVAL": "3600",
    }
    monkeypatch.delenv("VPSCP_UPDATE_SCRIPT", raising=False)
    return env, tmp_path


def make_script(repo: Path) -> Path:
    repo.mkdir(parents=True, exist_ok=True)
    script = repo / "update.sh"
    script.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    script.chmod(0o755)
    return script


class FakeRunner:
    def __init__(self, systemd_active: bool = False, fail_start: bool = False) -> None:
        self.calls: list[list[str]] = []
        self.systemd_active = systemd_active
        self.fail_start = fail_start

    def __call__(self, args, **kwargs):
        self.calls.append(list(args))
        if args[0] == "systemctl":
            return subprocess.CompletedProcess(args, 0 if self.systemd_active else 3, "", "")
        if args[0] == "systemd-run" and self.fail_start:
            return subprocess.CompletedProcess(
                args, 1, "", "Failed to start transient service unit: already exists"
            )
        return subprocess.CompletedProcess(args, 0, "", "")


def test_resolve_update_script_prefers_env_override(update_env):
    env, tmp_path = update_env
    env["VPSCP_UPDATE_SCRIPT"] = str(make_script(tmp_path / "custom"))
    settings = load_settings(env)
    script = resolve_update_script(settings)
    assert script == tmp_path / "custom" / "update.sh"


def test_resolve_update_script_uses_repo_hint(update_env):
    env, tmp_path = update_env
    settings = load_settings(env)
    assert resolve_update_script(settings) is None
    hint = settings.state_dir / REPO_HINT_FILENAME
    hint.parent.mkdir(parents=True, exist_ok=True)
    hint.write_text(f"{tmp_path / 'repo'}\n", encoding="utf-8")
    make_script(tmp_path / "repo")
    assert resolve_update_script(settings) == tmp_path / "repo" / "update.sh"


def test_resolve_update_script_ignores_non_executable(update_env):
    env, tmp_path = update_env
    env["VPSCP_UPDATE_SCRIPT"] = str(tmp_path / "missing" / "update.sh")
    settings = load_settings(env)
    assert resolve_update_script(settings) is None
    script = tmp_path / "missing" / "update.sh"
    script.parent.mkdir(parents=True)
    script.write_text("#!/bin/sh\n")
    assert resolve_update_script(settings) is None
    script.chmod(0o755)
    assert resolve_update_script(settings) == script


def test_start_runs_detached_unit_and_truncates_log(update_env):
    env, tmp_path = update_env
    env["VPSCP_UPDATE_SCRIPT"] = str(make_script(tmp_path / "repo"))
    settings = load_settings(env)
    log_path = settings.state_dir / "self-update.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_path.write_text("stale output from a previous run\n", encoding="utf-8")
    runner = FakeRunner()

    from vpscp_agent import self_update

    returned = self_update.start(runner, settings, Path(env["VPSCP_UPDATE_SCRIPT"]))

    assert returned == log_path
    assert log_path.read_text(encoding="utf-8") == ""
    start_call = runner.calls[-1]
    assert start_call[0] == "systemd-run"
    assert "--unit" in start_call
    assert UPDATE_UNIT in start_call
    assert "--collect" in start_call
    assert env["VPSCP_UPDATE_SCRIPT"] in start_call
    assert "--pull" in start_call
    assert any(a.startswith("StandardOutput=append:") for a in start_call)


def test_start_raises_when_unit_already_exists(update_env):
    env, tmp_path = update_env
    env["VPSCP_UPDATE_SCRIPT"] = str(make_script(tmp_path / "repo"))
    settings = load_settings(env)
    runner = FakeRunner(fail_start=True)

    from vpscp_agent import self_update

    with pytest.raises(self_update.UpdateAlreadyRunning):
        self_update.start(runner, settings, Path(env["VPSCP_UPDATE_SCRIPT"]))


def test_start_endpoint_happy_path(update_env):
    env, tmp_path = update_env
    env["VPSCP_UPDATE_SCRIPT"] = str(make_script(tmp_path / "repo"))
    settings = load_settings(env)
    runner = FakeRunner()
    app = create_app(settings, runner=runner)
    with TestClient(app) as client:
        response = client.post("/v1/update/start")
        assert response.status_code == 200, response.text
        assert response.json() == {
            "status": "started",
            "log": str(settings.state_dir / "self-update.log"),
        }
    event = audit.list_events(app.state.db)[0]
    assert event.operation == "update.start"
    assert event.ok


def test_start_endpoint_refuses_while_jobs_running(update_env):
    env, _ = update_env
    settings = load_settings(env)
    app = create_app(settings, runner=FakeRunner())
    with TestClient(app) as client:
        release = threading.Event()
        app.state.jobs.start("demo.block", {}, lambda ctx: release.wait(timeout=10))
        response = client.post("/v1/update/start")
        assert response.status_code == 409
        assert "jobs are running" in response.json()["detail"]
        release.set()


def test_start_endpoint_refuses_when_update_already_running(update_env):
    env, _ = update_env
    env["VPSCP_UPDATE_SCRIPT"] = str(make_script(update_env[1] / "repo"))
    settings = load_settings(env)
    runner = FakeRunner(systemd_active=True)
    with TestClient(create_app(settings, runner=runner)) as client:
        response = client.post("/v1/update/start")
        assert response.status_code == 409
        assert response.json()["detail"] == "a self-update is already running"


def test_start_endpoint_503_without_script(update_env):
    env, _ = update_env
    settings = load_settings(env)
    with TestClient(create_app(settings, runner=FakeRunner())) as client:
        response = client.post("/v1/update/start")
        assert response.status_code == 503
        assert "update script not found" in response.json()["detail"]


def test_status_returns_lines_and_running_flag(update_env):
    env, _ = update_env
    settings = load_settings(env)
    log_path = settings.state_dir / "self-update.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_path.write_text("==> Updating agent\n==> Done\n", encoding="utf-8")
    runner = FakeRunner()
    with TestClient(create_app(settings, runner=runner)) as client:
        response = client.get("/v1/update/status", params={"since": 1})
        assert response.status_code == 200
        assert response.json() == {"running": False, "lines": ["==> Done"], "next": 2}


def test_status_without_log(update_env):
    env, _ = update_env
    settings = load_settings(env)
    with TestClient(create_app(settings, runner=FakeRunner())) as client:
        response = client.get("/v1/update/status")
        assert response.status_code == 200
        assert response.json() == {"running": False, "lines": [], "next": 0}
