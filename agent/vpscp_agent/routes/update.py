from fastapi import APIRouter, HTTPException, Query, Request

from vpscp_agent import audit, self_update

router = APIRouter(prefix="/v1/update", tags=["update"])


def _running_jobs(request: Request) -> int:
    mgr = request.app.state.jobs
    return sum(1 for job in mgr.list() if job.status == "running")


@router.post("/start")
def start_update(request: Request) -> dict[str, str]:
    # update.sh restarts the agent mid-run, which kills running jobs and
    # loses their logs; refuse the same way update.sh warns interactively.
    if _running_jobs(request):
        raise HTTPException(
            status_code=409,
            detail="agent jobs are running; wait for them to finish before updating",
        )
    settings = request.app.state.settings
    script = self_update.resolve_update_script(settings)
    if script is None:
        raise HTTPException(
            status_code=503,
            detail=(
                "update script not found; run sudo ./update.sh once on the host "
                "or set VPSCP_UPDATE_SCRIPT"
            ),
        )
    if self_update.is_running(request.app.state.runner, settings):
        raise HTTPException(status_code=409, detail="a self-update is already running")
    with audit.audited(request.app.state.db, "update.start", {"script": str(script)}):
        try:
            log_path = self_update.start(request.app.state.runner, settings, script)
        except self_update.UpdateAlreadyRunning as exc:
            raise HTTPException(status_code=409, detail="a self-update is already running") from exc
    return {"status": "started", "log": str(log_path)}


@router.get("/status")
def update_status(
    request: Request,
    since: int = Query(0, ge=0),
) -> dict[str, object]:
    settings = request.app.state.settings
    return self_update.read_log(request.app.state.runner, settings, since)
