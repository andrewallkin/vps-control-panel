from datetime import UTC, datetime, timedelta
from typing import Annotated, Any
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session as DbSession

import vpscp_panel.db as db_module
from vpscp_panel.client_ip import client_ip
from vpscp_panel.config import PanelSettings
from vpscp_panel.models import AdminUser, Session
from vpscp_panel.panel_events import record_panel_event
from vpscp_panel.security import (
    dummy_password_hash,
    new_token,
    token_hash,
    verify_password,
    verify_totp,
)
from vpscp_panel.settings_store import get_setting
from vpscp_panel.webauthn_service import (
    MFA_TOKEN_TTL,
    WEBAUTHN_CHALLENGE_TTL,
    PasskeyVerificationError,
    active_passkeys_for_rp,
    begin_authentication,
    has_mismatched_passkeys,
    lookup_challenge,
    passkey_availability,
    verify_authentication,
)

SESSION_COOKIE = "vpscp_session"
IDLE_TIMEOUT = timedelta(hours=2)
ABSOLUTE_TIMEOUT = timedelta(hours=12)
STEP_UP_DURATION = timedelta(minutes=5)
LOCKOUT_DURATION = timedelta(minutes=15)
MAX_FAILED_ATTEMPTS = 5


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginBody(BaseModel):
    username: str
    password: str
    code: str


class PasswordLoginBody(BaseModel):
    username: str
    password: str


class PasskeyLoginBody(BaseModel):
    mfa_token: str
    credential: dict[str, Any]


class TotpMfaLoginBody(BaseModel):
    mfa_token: str
    code: str


class StepUpBody(BaseModel):
    code: str


class StepUpPasskeyBody(BaseModel):
    challenge_token: str
    credential: dict[str, Any]


def _now(request: Request) -> datetime:
    clock = request.app.state.clock
    return clock()


def get_db() -> DbSession:
    if db_module.SessionLocal is None:
        raise RuntimeError("Database has not been initialized")
    db = db_module.SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _settings(request: Request) -> PanelSettings:
    return request.app.state.settings


def _request_scheme(request: Request) -> str:
    # The container sees nginx via the Docker bridge, so uvicorn's proxy-header
    # handling (127.0.0.1 only) never applies; nginx always overwrites this header.
    forwarded = request.headers.get("X-Forwarded-Proto", "").strip().lower()
    if forwarded in ("http", "https"):
        return forwarded
    return request.url.scheme


def _cookie_kwargs(settings: PanelSettings, request: Request) -> dict:
    secure = settings.panel_cookie_secure
    if secure is None:
        secure = _request_scheme(request) == "https"
    return {
        "key": SESSION_COOKIE,
        "httponly": True,
        "samesite": "strict",
        "path": "/",
        "secure": secure,
    }


def _stepped_up_until(session: Session, now: datetime) -> str | None:
    if session.stepped_up_at is None:
        return None
    until = _as_utc(session.stepped_up_at) + STEP_UP_DURATION
    if until <= now:
        return None
    return until.isoformat()


def _setup_complete(db: DbSession) -> bool:
    setup = get_setting(db, "setup")
    return isinstance(setup, dict) and setup.get("completed") is True


def _same_origin(request: Request, url: str) -> bool:
    parsed = urlparse(url)
    if not parsed.scheme or not parsed.netloc:
        return False
    base = f"{_request_scheme(request)}://{request.url.netloc}"
    return f"{parsed.scheme}://{parsed.netloc}" == base


def _check_login_origin(request: Request) -> None:
    origin = request.headers.get("origin")
    referer = request.headers.get("referer")
    if origin is None and referer is None:
        return
    if origin is not None and not _same_origin(request, origin):
        raise HTTPException(status_code=403, detail="bad_origin")
    if referer is not None and not _same_origin(request, referer):
        raise HTTPException(status_code=403, detail="bad_origin")


def _locked_json(admin: AdminUser, now: datetime) -> JSONResponse:
    assert admin.locked_until is not None
    remaining = int((_as_utc(admin.locked_until) - now).total_seconds())
    retry = max(1, remaining)
    return JSONResponse(
        status_code=429,
        content={"detail": "locked", "retry_after_seconds": retry},
    )


def _register_failed_attempt(admin: AdminUser, now: datetime, db: DbSession) -> JSONResponse | None:
    admin.failed_attempts += 1
    if admin.failed_attempts >= MAX_FAILED_ATTEMPTS:
        admin.locked_until = now + LOCKOUT_DURATION
        admin.failed_attempts = 0
        db.commit()
        return _locked_json(admin, now)
    db.commit()
    return None


def _clear_lockout_state(admin: AdminUser, db: DbSession) -> None:
    admin.failed_attempts = 0
    admin.locked_until = None
    db.commit()


def _session_expired(session: Session, now: datetime) -> bool:
    now_utc = _as_utc(now)
    if now_utc - _as_utc(session.last_seen_at) > IDLE_TIMEOUT:
        return True
    return now_utc - _as_utc(session.created_at) > ABSOLUTE_TIMEOUT


def purge_expired_sessions(
    db: DbSession,
    now: datetime,
    *,
    admin_id: int | None = None,
) -> int:
    stmt = select(Session)
    if admin_id is not None:
        stmt = stmt.where(Session.admin_id == admin_id)
    rows = db.scalars(stmt).all()
    removed = 0
    for row in rows:
        if _session_expired(row, now):
            db.delete(row)
            removed += 1
    if removed:
        db.commit()
    return removed


async def current_session(
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
) -> Session:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise HTTPException(status_code=401, detail="unauthorized")
    now = _now(request)
    row = db.scalar(select(Session).where(Session.token_hash == token_hash(token)))
    if row is None:
        raise HTTPException(status_code=401, detail="unauthorized")
    if _session_expired(row, now):
        db.delete(row)
        db.commit()
        raise HTTPException(status_code=401, detail="unauthorized")
    row.last_seen_at = now
    db.commit()
    request.state.session = row
    return row


async def require_csrf(
    request: Request,
    session: Annotated[Session, Depends(current_session)],
) -> Session:
    header = request.headers.get("X-CSRF-Token")
    if header is None or header != session.csrf_token:
        raise HTTPException(status_code=403, detail="csrf_failed")
    return session


async def require_step_up(
    request: Request,
    session: Annotated[Session, Depends(current_session)],
) -> Session:
    now = _now(request)
    if _stepped_up_until(session, now) is None:
        raise HTTPException(status_code=403, detail="step_up_required")
    return session


def _create_session(
    db: DbSession,
    admin: AdminUser,
    request: Request,
    now: datetime,
) -> tuple[str, Session]:
    purge_expired_sessions(db, now, admin_id=admin.id)
    raw_token = new_token()
    csrf = new_token()
    user_agent = request.headers.get("user-agent") or ""
    ip = client_ip(request)
    row = Session(
        token_hash=token_hash(raw_token),
        admin_id=admin.id,
        csrf_token=csrf,
        created_at=now,
        last_seen_at=now,
        stepped_up_at=None,
        user_agent=user_agent,
        ip=ip,
    )
    db.add(row)
    db.commit()
    return raw_token, row


@router.post("/login")
def login(
    body: LoginBody,
    request: Request,
    response: Response,
    db: Annotated[DbSession, Depends(get_db)],
    settings: Annotated[PanelSettings, Depends(_settings)],
) -> dict[str, str]:
    _check_login_origin(request)
    now = _now(request)
    admin = db.scalar(select(AdminUser).where(AdminUser.username == body.username))

    if admin is not None and admin.locked_until is not None and _as_utc(admin.locked_until) > now:
        record_panel_event(
            db,
            "auth.lockout",
            {"username": body.username},
            ok=False,
            duration_ms=0,
            ts=now,
        )
        return _locked_json(admin, now)

    password_hash = admin.password_hash if admin is not None else dummy_password_hash()
    password_ok = verify_password(password_hash, body.password)

    if admin is None or not password_ok:
        if admin is not None:
            locked = _register_failed_attempt(admin, now, db)
            if locked is not None:
                record_panel_event(
                    db,
                    "auth.lockout",
                    {"username": body.username},
                    ok=False,
                    duration_ms=0,
                    ts=now,
                )
                return locked
        record_panel_event(
            db,
            "auth.login_failure",
            {"username": body.username},
            ok=False,
            duration_ms=0,
            ts=now,
        )
        raise HTTPException(status_code=401, detail="invalid_credentials")

    if not verify_totp(admin, body.code, now, settings=settings):
        locked = _register_failed_attempt(admin, now, db)
        if locked is not None:
            record_panel_event(
                db,
                "auth.lockout",
                {"username": body.username},
                ok=False,
                duration_ms=0,
                ts=now,
            )
            return locked
        record_panel_event(
            db,
            "auth.login_failure",
            {"username": body.username},
            ok=False,
            duration_ms=0,
            ts=now,
        )
        raise HTTPException(status_code=401, detail="invalid_credentials")

    _clear_lockout_state(admin, db)
    record_panel_event(
        db,
        "auth.login_success",
        {"username": admin.username},
        ok=True,
        duration_ms=0,
        ts=now,
    )
    raw_token, row = _create_session(db, admin, request, now)
    response.set_cookie(value=raw_token, **_cookie_kwargs(settings, request))
    return {"username": admin.username, "csrf_token": row.csrf_token}


@router.post("/login/password")
def login_password(
    body: PasswordLoginBody,
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
) -> Any:
    _check_login_origin(request)
    now = _now(request)
    admin = db.scalar(select(AdminUser).where(AdminUser.username == body.username))

    if admin is not None and admin.locked_until is not None and _as_utc(admin.locked_until) > now:
        record_panel_event(
            db,
            "auth.lockout",
            {"username": body.username},
            ok=False,
            duration_ms=0,
            ts=now,
        )
        return _locked_json(admin, now)

    password_hash = admin.password_hash if admin is not None else dummy_password_hash()
    password_ok = verify_password(password_hash, body.password)

    if admin is None or not password_ok:
        if admin is not None:
            locked = _register_failed_attempt(admin, now, db)
            if locked is not None:
                record_panel_event(
                    db,
                    "auth.lockout",
                    {"username": body.username},
                    ok=False,
                    duration_ms=0,
                    ts=now,
                )
                return locked
        record_panel_event(
            db,
            "auth.login_failure",
            {"username": body.username},
            ok=False,
            duration_ms=0,
            ts=now,
        )
        raise HTTPException(status_code=401, detail="invalid_credentials")

    mfa_token, options, rp_id_mismatch = begin_authentication(
        db,
        admin=admin,
        session_id=None,
        purpose="login",
        request=request,
        now=now,
        ttl=MFA_TOKEN_TTL,
        allow_totp_fallback=True,
    )
    return {
        "mfa_token": mfa_token,
        "second_factor": "passkey_or_totp" if options is not None else "totp",
        "options": options,
        "rp_id_mismatch": rp_id_mismatch,
    }


@router.post("/login/passkey")
def login_passkey(
    body: PasskeyLoginBody,
    request: Request,
    response: Response,
    db: Annotated[DbSession, Depends(get_db)],
    settings: Annotated[PanelSettings, Depends(_settings)],
) -> Any:
    _check_login_origin(request)
    now = _now(request)
    challenge_row = lookup_challenge(
        db,
        raw_token=body.mfa_token,
        purpose="login",
        now=now,
    )
    if challenge_row is None:
        raise HTTPException(status_code=401, detail="invalid_credentials")

    admin = db.get(AdminUser, challenge_row.admin_id)
    if admin is None:
        raise HTTPException(status_code=401, detail="invalid_credentials")

    if admin.locked_until is not None and _as_utc(admin.locked_until) > now:
        record_panel_event(
            db,
            "auth.lockout",
            {"username": admin.username},
            ok=False,
            duration_ms=0,
            ts=now,
        )
        return _locked_json(admin, now)

    try:
        cred = verify_authentication(
            db,
            challenge_row=challenge_row,
            credential=body.credential,
            request=request,
            now=now,
        )
    except PasskeyVerificationError as exc:
        locked = _register_failed_attempt(admin, now, db)
        record_panel_event(
            db,
            "auth.passkey_login_failure",
            {"username": admin.username, "reason": exc.reason},
            ok=False,
            duration_ms=0,
            ts=now,
        )
        if locked is not None:
            record_panel_event(
                db,
                "auth.lockout",
                {"username": admin.username},
                ok=False,
                duration_ms=0,
                ts=now,
            )
            return locked
        raise HTTPException(status_code=401, detail="invalid_credentials") from exc

    _clear_lockout_state(admin, db)
    record_panel_event(
        db,
        "auth.passkey_login_success",
        {"username": admin.username, "passkey_id": cred.id, "passkey_name": cred.name},
        ok=True,
        duration_ms=0,
        ts=now,
    )
    raw_token, row = _create_session(db, admin, request, now)
    response.set_cookie(value=raw_token, **_cookie_kwargs(settings, request))
    return {"username": admin.username, "csrf_token": row.csrf_token}


@router.post("/login/totp")
def login_totp(
    body: TotpMfaLoginBody,
    request: Request,
    response: Response,
    db: Annotated[DbSession, Depends(get_db)],
    settings: Annotated[PanelSettings, Depends(_settings)],
) -> Any:
    _check_login_origin(request)
    now = _now(request)
    challenge_row = lookup_challenge(
        db,
        raw_token=body.mfa_token,
        purpose="login",
        now=now,
    )
    if challenge_row is None:
        raise HTTPException(status_code=401, detail="invalid_credentials")

    admin = db.get(AdminUser, challenge_row.admin_id)
    if admin is None:
        raise HTTPException(status_code=401, detail="invalid_credentials")

    if admin.locked_until is not None and _as_utc(admin.locked_until) > now:
        record_panel_event(
            db,
            "auth.lockout",
            {"username": admin.username},
            ok=False,
            duration_ms=0,
            ts=now,
        )
        return _locked_json(admin, now)

    if not verify_totp(admin, body.code, now, settings=settings):
        locked = _register_failed_attempt(admin, now, db)
        if locked is not None:
            record_panel_event(
                db,
                "auth.lockout",
                {"username": admin.username},
                ok=False,
                duration_ms=0,
                ts=now,
            )
            return locked
        record_panel_event(
            db,
            "auth.login_failure",
            {"username": admin.username},
            ok=False,
            duration_ms=0,
            ts=now,
        )
        raise HTTPException(status_code=401, detail="invalid_credentials")

    challenge_row.used_at = now
    _clear_lockout_state(admin, db)
    record_panel_event(
        db,
        "auth.login_success",
        {"username": admin.username},
        ok=True,
        duration_ms=0,
        ts=now,
    )
    raw_token, row = _create_session(db, admin, request, now)
    response.set_cookie(value=raw_token, **_cookie_kwargs(settings, request))
    return {"username": admin.username, "csrf_token": row.csrf_token}


@router.get("/second-factors")
def second_factors(
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(current_session)],
) -> dict[str, Any]:
    avail = passkey_availability(db, request)
    rp_id = avail["rp_id"]
    active = (
        active_passkeys_for_rp(db, session.admin_id, rp_id)
        if (avail["available"] and rp_id)
        else []
    )
    return {
        "totp": True,
        "passkey": bool(avail["available"] and len(active) > 0),
        "passkey_count": len(active),
        "rp_id": rp_id,
        "rp_id_mismatch": has_mismatched_passkeys(db, session.admin_id, rp_id),
        "unavailable_reason": avail["reason"],
    }


@router.get("/me")
def me(
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(current_session)],
) -> dict:
    admin = db.get(AdminUser, session.admin_id)
    if admin is None:
        raise HTTPException(status_code=401, detail="unauthorized")
    now = _now(request)
    return {
        "username": admin.username,
        "csrf_token": session.csrf_token,
        "stepped_up_until": _stepped_up_until(session, now),
        "setup_complete": _setup_complete(db),
    }


@router.post("/logout")
def logout(
    request: Request,
    response: Response,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(require_csrf)],
    settings: Annotated[PanelSettings, Depends(_settings)],
) -> dict[str, bool]:
    db.delete(session)
    db.commit()
    response.delete_cookie(**_cookie_kwargs(settings, request))
    return {"ok": True}


@router.post("/step-up")
def step_up(
    body: StepUpBody,
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(require_csrf)],
    settings: Annotated[PanelSettings, Depends(_settings)],
) -> dict[str, str | None]:
    now = _now(request)
    admin = db.get(AdminUser, session.admin_id)
    if admin is None:
        raise HTTPException(status_code=401, detail="unauthorized")
    if not verify_totp(admin, body.code, now, settings=settings):
        record_panel_event(
            db,
            "auth.step_up_failure",
            {"username": admin.username},
            ok=False,
            duration_ms=0,
            ts=now,
        )
        raise HTTPException(status_code=401, detail="invalid_credentials")
    session.stepped_up_at = now
    db.commit()
    record_panel_event(
        db,
        "auth.step_up_success",
        {"username": admin.username},
        ok=True,
        duration_ms=0,
        ts=now,
    )
    return {"stepped_up_until": _stepped_up_until(session, now)}


@router.post("/step-up/challenge")
def step_up_challenge(
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(require_csrf)],
) -> dict[str, Any]:
    now = _now(request)
    admin = db.get(AdminUser, session.admin_id)
    if admin is None:
        raise HTTPException(status_code=401, detail="unauthorized")
    challenge_token, options, _ = begin_authentication(
        db,
        admin=admin,
        session_id=session.id,
        purpose="step_up",
        request=request,
        now=now,
        ttl=WEBAUTHN_CHALLENGE_TTL,
        allow_totp_fallback=False,
    )
    return {"challenge_token": challenge_token, "options": options}


@router.post("/step-up/passkey")
def step_up_passkey(
    body: StepUpPasskeyBody,
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(require_csrf)],
) -> dict[str, str | None]:
    now = _now(request)
    admin = db.get(AdminUser, session.admin_id)
    if admin is None:
        raise HTTPException(status_code=401, detail="unauthorized")
    challenge_row = lookup_challenge(
        db,
        raw_token=body.challenge_token,
        purpose="step_up",
        now=now,
        session_id=session.id,
    )
    if challenge_row is None:
        record_panel_event(
            db,
            "auth.step_up_passkey_failure",
            {"username": admin.username, "reason": "invalid_or_expired_challenge"},
            ok=False,
            duration_ms=0,
            ts=now,
        )
        raise HTTPException(status_code=401, detail="invalid_credentials")
    try:
        cred = verify_authentication(
            db,
            challenge_row=challenge_row,
            credential=body.credential,
            request=request,
            now=now,
        )
    except PasskeyVerificationError as exc:
        record_panel_event(
            db,
            "auth.step_up_passkey_failure",
            {"username": admin.username, "reason": exc.reason},
            ok=False,
            duration_ms=0,
            ts=now,
        )
        raise HTTPException(status_code=401, detail="invalid_credentials") from exc

    session.stepped_up_at = now
    db.commit()
    record_panel_event(
        db,
        "auth.step_up_passkey_success",
        {"username": admin.username, "passkey_id": cred.id, "passkey_name": cred.name},
        ok=True,
        duration_ms=0,
        ts=now,
    )
    return {"stepped_up_until": _stepped_up_until(session, now)}
