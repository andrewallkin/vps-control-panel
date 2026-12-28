from datetime import datetime
from typing import Annotated, Any

import pyotp
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session as DbSession

from vpscp_panel.auth import (
    _as_utc,
    _settings,
    current_session,
    get_db,
    purge_expired_sessions,
    require_csrf,
    require_step_up,
)
from vpscp_panel.config import PanelSettings
from vpscp_panel.models import AdminUser, Session, WebAuthnCredential
from vpscp_panel.panel_events import panel_audited, record_panel_event
from vpscp_panel.security import (
    decrypt_secret,
    encrypt_secret,
    hash_password,
    verify_password,
    verify_totp,
)
from vpscp_panel.webauthn_service import (
    WEBAUTHN_CHALLENGE_TTL,
    PasskeyVerificationError,
    begin_authentication,
    begin_registration,
    complete_registration,
    has_mismatched_passkeys,
    list_admin_passkeys,
    lookup_challenge,
    passkey_availability,
    sanitize_passkey_name,
    serialize_passkey,
    verify_authentication,
)

router = APIRouter(prefix="/api/account", tags=["account"])


def _now(request: Request) -> datetime:
    return request.app.state.clock()


class PasswordChangeBody(BaseModel):
    current_password: str
    new_password: str
    code: str | None = None
    challenge_token: str | None = None
    credential: dict[str, Any] | None = None

    @field_validator("new_password")
    @classmethod
    def check_new_password(cls, value: str) -> str:
        if len(value) < 12:
            raise ValueError("password must be at least 12 characters")
        return value


class TotpConfirmBody(BaseModel):
    code: str


class PasskeyRegisterBody(BaseModel):
    challenge_token: str
    credential: dict[str, Any]
    name: str | None = None


class PasskeyRenameBody(BaseModel):
    name: str


@router.post("/password/challenge")
def password_change_challenge(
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
        purpose="password_change",
        request=request,
        now=now,
        ttl=WEBAUTHN_CHALLENGE_TTL,
        allow_totp_fallback=False,
    )
    return {"challenge_token": challenge_token, "options": options}


@router.post("/password")
def change_password(
    body: PasswordChangeBody,
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(require_csrf)],
    settings: Annotated[PanelSettings, Depends(_settings)],
) -> dict[str, bool]:
    now = _now(request)
    admin = db.get(AdminUser, session.admin_id)
    if admin is None:
        raise HTTPException(status_code=401, detail="unauthorized")
    if not verify_password(admin.password_hash, body.current_password):
        raise HTTPException(status_code=401, detail="invalid_credentials")

    second_factor: str
    if body.challenge_token is not None and body.credential is not None:
        challenge_row = lookup_challenge(
            db,
            raw_token=body.challenge_token,
            purpose="password_change",
            now=now,
            session_id=session.id,
        )
        if challenge_row is None:
            raise HTTPException(status_code=401, detail="invalid_credentials")
        try:
            verify_authentication(
                db,
                challenge_row=challenge_row,
                credential=body.credential,
                request=request,
                now=now,
            )
        except PasskeyVerificationError as exc:
            raise HTTPException(status_code=401, detail="invalid_credentials") from exc
        second_factor = "passkey"
    elif body.code is not None:
        if not verify_totp(admin, body.code, now, settings=settings):
            raise HTTPException(status_code=401, detail="invalid_credentials")
        second_factor = "totp"
    else:
        raise HTTPException(status_code=422, detail="second_factor_required")

    with panel_audited(
        db,
        "account.password_change",
        {"username": admin.username, "second_factor": second_factor},
    ):
        admin.password_hash = hash_password(body.new_password)
        db.commit()
    return {"ok": True}


@router.get("/passkeys")
def list_passkeys(
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(current_session)],
) -> dict[str, Any]:
    avail = passkey_availability(db, request)
    rp_id = avail["rp_id"]
    rows = list_admin_passkeys(db, session.admin_id)
    return {
        "passkeys": [serialize_passkey(row, rp_id) for row in rows],
        "rp_id": rp_id,
        "can_register": avail["available"],
        "unavailable_reason": avail["reason"],
        "has_rp_id_mismatch": has_mismatched_passkeys(db, session.admin_id, rp_id),
    }


@router.post("/passkeys/options")
def passkey_register_options(
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(require_csrf)],
    _step_up: Annotated[Session, Depends(require_step_up)],
) -> dict[str, Any]:
    now = _now(request)
    admin = db.get(AdminUser, session.admin_id)
    if admin is None:
        raise HTTPException(status_code=401, detail="unauthorized")
    return begin_registration(
        db,
        admin=admin,
        session=session,
        request=request,
        now=now,
    )


@router.post("/passkeys", status_code=201)
def register_passkey(
    body: PasskeyRegisterBody,
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(require_csrf)],
    _step_up: Annotated[Session, Depends(require_step_up)],
) -> dict[str, Any]:
    now = _now(request)
    admin = db.get(AdminUser, session.admin_id)
    if admin is None:
        raise HTTPException(status_code=401, detail="unauthorized")
    cred = complete_registration(
        db,
        admin=admin,
        session=session,
        request=request,
        now=now,
        challenge_token=body.challenge_token,
        credential=body.credential,
        name=body.name,
    )
    record_panel_event(
        db,
        "account.passkey_register",
        {
            "username": admin.username,
            "passkey_id": cred.id,
            "name": cred.name,
            "rp_id": cred.rp_id,
        },
        ok=True,
        duration_ms=0,
        ts=now,
    )
    return serialize_passkey(cred, cred.rp_id)


@router.patch("/passkeys/{passkey_id}")
def rename_passkey(
    passkey_id: int,
    body: PasskeyRenameBody,
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(require_csrf)],
) -> dict[str, Any]:
    now = _now(request)
    cleaned = body.name.strip()
    if not cleaned:
        raise HTTPException(status_code=422, detail="passkey name must not be empty")
    name = sanitize_passkey_name(cleaned)
    row = db.get(WebAuthnCredential, passkey_id)
    if row is None or row.admin_id != session.admin_id:
        raise HTTPException(status_code=404, detail="passkey not found")
    admin = db.get(AdminUser, session.admin_id)
    row.name = name
    db.commit()
    db.refresh(row)
    record_panel_event(
        db,
        "account.passkey_rename",
        {
            "username": admin.username if admin else "",
            "passkey_id": row.id,
            "name": row.name,
        },
        ok=True,
        duration_ms=0,
        ts=now,
    )
    avail = passkey_availability(db, request)
    return serialize_passkey(row, avail["rp_id"])


@router.delete("/passkeys/{passkey_id}", status_code=204)
def remove_passkey(
    passkey_id: int,
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(require_csrf)],
    _step_up: Annotated[Session, Depends(require_step_up)],
) -> None:
    now = _now(request)
    row = db.get(WebAuthnCredential, passkey_id)
    if row is None or row.admin_id != session.admin_id:
        raise HTTPException(status_code=404, detail="passkey not found")
    admin = db.get(AdminUser, session.admin_id)
    removed_name = row.name
    db.delete(row)
    db.commit()
    record_panel_event(
        db,
        "account.passkey_remove",
        {
            "username": admin.username if admin else "",
            "passkey_id": passkey_id,
            "name": removed_name,
        },
        ok=True,
        duration_ms=0,
        ts=now,
    )


@router.post("/totp/reset")
def reset_totp(
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(require_csrf)],
    _step_up: Annotated[Session, Depends(require_step_up)],
    settings: Annotated[PanelSettings, Depends(_settings)],
) -> dict[str, str]:
    admin = db.get(AdminUser, session.admin_id)
    if admin is None:
        raise HTTPException(status_code=401, detail="unauthorized")
    secret = pyotp.random_base32()
    admin.totp_pending_enc = encrypt_secret(settings, secret)
    db.commit()
    uri = f"otpauth://totp/vpscp:{admin.username}?secret={secret}&issuer=vpscp"
    return {"secret": secret, "otpauth_uri": uri}


@router.post("/totp/confirm")
def confirm_totp(
    body: TotpConfirmBody,
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(require_csrf)],
    settings: Annotated[PanelSettings, Depends(_settings)],
) -> dict[str, bool]:
    now = _now(request)
    admin = db.get(AdminUser, session.admin_id)
    if admin is None or not admin.totp_pending_enc:
        raise HTTPException(status_code=400, detail="no pending TOTP reset")
    pending = decrypt_secret(settings, admin.totp_pending_enc)
    totp = pyotp.TOTP(pending)
    if not totp.verify(body.code, for_time=_as_utc(now), valid_window=1):
        raise HTTPException(status_code=401, detail="invalid_credentials")
    with panel_audited(db, "account.totp_switch", {"username": admin.username}):
        admin.totp_secret_enc = admin.totp_pending_enc
        admin.totp_pending_enc = None
        admin.totp_last_step = None
        db.commit()
    return {"ok": True}


@router.get("/sessions")
def list_sessions(
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(current_session)],
) -> list[dict]:
    purge_expired_sessions(db, _now(request), admin_id=session.admin_id)
    rows = db.scalars(
        select(Session).where(Session.admin_id == session.admin_id).order_by(Session.id)
    ).all()
    return [
        {
            "id": row.id,
            "created_at": _as_utc(row.created_at).isoformat(),
            "last_seen_at": _as_utc(row.last_seen_at).isoformat(),
            "ip": row.ip,
            "user_agent": row.user_agent,
            "current": row.id == session.id,
        }
        for row in rows
    ]


@router.delete("/sessions/{session_id}", status_code=204)
def revoke_session(
    session_id: int,
    request: Request,
    db: Annotated[DbSession, Depends(get_db)],
    session: Annotated[Session, Depends(require_csrf)],
) -> None:
    row = db.get(Session, session_id)
    if row is None or row.admin_id != session.admin_id:
        raise HTTPException(status_code=404, detail="session not found")
    db.delete(row)
    db.commit()
