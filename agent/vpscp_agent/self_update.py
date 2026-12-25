"""Self-update: run update.sh --pull from the panel.

The update restarts this agent and rebuilds the panel container, so it must
run detached from the agent's systemd cgroup (`systemd-run` transient unit)
and write its output and exit code under the state dir so both survive the
restarts. The agent only starts the run and reports log/exit progress; it
never waits for the update to finish.
"""

import os
from collections.abc import Callable
from pathlib import Path

from vpscp_agent.commands import CommandResult
from vpscp_agent.config import Settings

UPDATE_UNIT = "vpscp-self-update.service"
LOG_FILENAME = "self-update.log"
EXIT_CODE_FILENAME = "self-update.exit"
REPO_HINT_FILENAME = "repo-dir"
_ACTIVE_STATES = frozenset({"active", "activating", "reloading", "deactivating"})

Runner = Callable[..., CommandResult]


class UpdateScriptNotFound(Exception):
    pass


class UpdateAlreadyRunning(Exception):
    pass


class UpdateStartError(Exception):
    pass


def resolve_update_script(settings: Settings) -> Path | None:
    """Find an executable update.sh, preferring the explicit env override.

    update.sh records its checkout directory in the state dir on every run,
    which lets the agent find the script without hardcoding a repo path.
    """
    candidates: list[Path] = []
    if settings.update_script is not None:
        candidates.append(settings.update_script)
    hint = settings.state_dir / REPO_HINT_FILENAME
    try:
        repo_dir = Path(hint.read_text(encoding="utf-8").strip())
    except OSError:
        repo_dir = None
    if repo_dir is not None:
        candidates.append(repo_dir / "update.sh")
    for candidate in candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    return None


def is_running(runner: Runner, settings: Settings) -> bool:
    result = runner(
        ["systemctl", "is-active", UPDATE_UNIT],
        check=False,
        timeout=15,
    )
    if result.returncode == 0:
        return True
    return result.stdout.strip() in _ACTIVE_STATES


def start(runner: Runner, settings: Settings, script: Path) -> Path:
    """Launch update.sh --pull as a transient systemd unit; return the log path."""
    log_path = settings.state_dir / LOG_FILENAME
    exit_path = settings.state_dir / EXIT_CODE_FILENAME
    settings.state_dir.mkdir(parents=True, exist_ok=True)
    # Truncate log and clear any previous exit code so offsets and status always
    # refer to this run.
    log_path.write_text("", encoding="utf-8")
    exit_path.unlink(missing_ok=True)
    wrapper = (
        '"$1" --pull; '
        "rc=$?; "
        'tmp="${2}.tmp"; '
        'printf "%d\\n" "$rc" > "$tmp" && mv -f "$tmp" "$2"; '
        'exit "$rc"'
    )
    args = [
        "systemd-run",
        "--unit",
        UPDATE_UNIT,
        "--collect",
        "--description",
        "vpscp panel self-update",
        "--property",
        f"WorkingDirectory={script.parent}",
        "--property",
        f"StandardOutput=append:{log_path}",
        "--property",
        f"StandardError=append:{log_path}",
        "--",
        "/bin/sh",
        "-c",
        wrapper,
        "vpscp-self-update",
        str(script),
        str(exit_path),
    ]
    result = runner(args, check=False, timeout=30)
    if result.returncode != 0:
        if "already exists" in result.stderr:
            raise UpdateAlreadyRunning
        raise UpdateStartError(
            result.stderr.strip() or result.stdout.strip() or "systemd-run failed"
        )
    return log_path


def _read_exit_code(exit_path: Path) -> int | None:
    try:
        raw = exit_path.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    try:
        return int(raw)
    except ValueError:
        return None


def read_log(runner: Runner, settings: Settings, since: int) -> dict[str, object]:
    log_path = settings.state_dir / LOG_FILENAME
    exit_path = settings.state_dir / EXIT_CODE_FILENAME
    # Check unit state BEFORE reading files so that once `running` is False,
    # all output flushed before exit and the exit code are already on disk.
    running = is_running(runner, settings)
    try:
        text = log_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        text = ""
    lines = text.splitlines()
    exit_code = None if running else _read_exit_code(exit_path)
    return {
        "running": running,
        "exit_code": exit_code,
        "lines": lines[since:],
        "next": len(lines),
    }
