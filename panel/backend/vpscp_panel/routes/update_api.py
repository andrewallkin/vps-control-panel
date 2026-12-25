from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session as DbSession

from vpscp_panel.agent_client import AgentClient
from vpscp_panel.auth import current_session, get_db, require_csrf, require_step_up
from vpscp_panel.models import Session
from vpscp_panel.panel_events import panel_audited

router = APIRouter(tags=["update"])


def _agent(request: Request) -> AgentClient:
    return request.app.state.agent


@router.post("/api/update/self")
async def start_self_update(
    db: Annotated[DbSession, Depends(get_db)],
    _session: Annotated[Session, Depends(require_csrf)],
    _step_up: Annotated[Session, Depends(require_step_up)],
    agent: Annotated[AgentClient, Depends(_agent)],
) -> dict[str, Any]:
    # Proxied to the agent, which refuses while agent jobs are running. The
    # agent restarts and the panel container rebuilds mid-request, so the
    # agent starts update.sh detached and answers immediately.
    with panel_audited(db, "update.start", {}):
        return await agent.post("/v1/update/start")


@router.get("/api/update/status")
async def self_update_status(
    since: Annotated[int, Query(ge=0)],
    _session: Annotated[Session, Depends(current_session)],
    agent: Annotated[AgentClient, Depends(_agent)],
) -> dict[str, Any]:
    return await agent.get("/v1/update/status", params={"since": since})
