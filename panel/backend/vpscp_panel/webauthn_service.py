import json
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlparse

import webauthn
from fastapi import HTTPException, Request
from sqlalchemy import delete, select
from sqlalchemy.orm import Session as DbSession
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url, options_to_json
from webauthn.helpers.exceptions import (
    InvalidAuthenticationResponse,
    InvalidRegistrationResponse,
    WebAuthnException,
)
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    AuthenticatorTransport,
    CredentialDeviceType,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from vpscp_panel.models import AdminUser, Session, WebAuthnChallenge, WebAuthnCredential
from vpscp_panel.security import new_token, token_hash
from vpscp_panel.settings_store import get_setting
from vpscp_panel.validation import DOMAIN_RE

RP_NAME = "VPS Control Panel"
MFA_TOKEN_TTL = timedelta(minutes=2)
WEBAUTHN_CHALLENGE_TTL = timedelta(minutes=3)
MAX_PASSKEY_NAME_LENGTH = 80

_VALID_TRANSPORTS = frozenset(t.value for t in AuthenticatorTransport)


class PasskeyVerificationError(Exception):
    def __init__(self, reason: str, message: str = "Passkey verification failed") -> None:
        super().__init__(message)
        self.reason = reason


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def request_scheme(request: Request) -> str:
    forwarded = request.headers.get("X-Forwarded-Proto", "").strip().lower()
    if forwarded in ("http", "https"):
        return forwarded
    return request.url.scheme


def configured_rp_id(db: DbSession) -> str | None:
    raw = get_setting(db, "panel_hostname")
    if not isinstance(raw, str):
        return None
    normalized = raw.strip().lower()
    if not normalized or not DOMAIN_RE.fullmatch(normalized):
        return None
    return normalized


def expected_origin(rp_id: str) -> str:
    return f"https://{rp_id}"


def request_matches_rp(request: Request, rp_id: str) -> tuple[bool, str | None]:
    if request_scheme(request) != "https":
        return False, "insecure_context"
    host = (request.url.hostname or "").lower()
    port = request.url.port
    if host != rp_id.lower() or port not in (None, 443):
        return False, "origin_mismatch"
    origin = request.headers.get("origin")
    if origin is not None:
        parsed = urlparse(origin)
        if parsed.scheme != "https" or (parsed.hostname or "").lower() != rp_id.lower():
            return False, "origin_mismatch"
        if parsed.port not in (None, 443):
            return False, "origin_mismatch"
    return True, None


def passkey_availability(db: DbSession, request: Request) -> dict[str, Any]:
    rp_id = configured_rp_id(db)
    if rp_id is None:
        return {
            "rp_id": None,
            "available": False,
            "reason": "panel_hostname_not_configured",
        }
    ok, reason = request_matches_rp(request, rp_id)
    return {
        "rp_id": rp_id,
        "available": ok,
        "reason": reason,
    }


def list_admin_passkeys(db: DbSession, admin_id: int) -> list[WebAuthnCredential]:
    return list(
        db.scalars(
            select(WebAuthnCredential)
            .where(WebAuthnCredential.admin_id == admin_id)
            .order_by(WebAuthnCredential.id)
        ).all()
    )


def active_passkeys_for_rp(db: DbSession, admin_id: int, rp_id: str) -> list[WebAuthnCredential]:
    return list(
        db.scalars(
            select(WebAuthnCredential)
            .where(
                WebAuthnCredential.admin_id == admin_id,
                WebAuthnCredential.rp_id == rp_id,
            )
            .order_by(WebAuthnCredential.id)
        ).all()
    )


def has_mismatched_passkeys(db: DbSession, admin_id: int, rp_id: str | None) -> bool:
    rows = list_admin_passkeys(db, admin_id)
    if not rows:
        return False
    if rp_id is None:
        return True
    return any(row.rp_id != rp_id for row in rows)


def _parse_transports(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return []
    if not isinstance(parsed, list):
        return []
    return [item for item in parsed if isinstance(item, str) and item in _VALID_TRANSPORTS]


def serialize_passkey(cred: WebAuthnCredential, current_rp_id: str | None) -> dict[str, Any]:
    return {
        "id": cred.id,
        "name": cred.name,
        "rp_id": cred.rp_id,
        "rp_id_mismatch": current_rp_id is None or cred.rp_id != current_rp_id,
        "transports": _parse_transports(cred.transports),
        "backup_eligible": cred.backup_eligible,
        "backup_state": cred.backup_state,
        "created_at": _as_utc(cred.created_at).isoformat(),
        "last_used_at": _as_utc(cred.last_used_at).isoformat() if cred.last_used_at else None,
    }


def sanitize_passkey_name(name: str | None, *, default: str = "Passkey") -> str:
    cleaned = (name or "").strip()
    if not cleaned:
        return default
    if len(cleaned) > MAX_PASSKEY_NAME_LENGTH:
        raise HTTPException(
            status_code=422,
            detail=f"passkey name must be at most {MAX_PASSKEY_NAME_LENGTH} characters",
        )
    return cleaned


def purge_expired_challenges(db: DbSession, now: datetime) -> None:
    db.execute(delete(WebAuthnChallenge).where(WebAuthnChallenge.expires_at <= now))


def create_challenge(
    db: DbSession,
    *,
    admin_id: int,
    session_id: int | None,
    purpose: str,
    challenge_bytes: bytes | None,
    rp_id: str | None,
    now: datetime,
    ttl: timedelta,
) -> tuple[str, WebAuthnChallenge]:
    purge_expired_challenges(db, now)
    raw_token = new_token()
    row = WebAuthnChallenge(
        token_hash=token_hash(raw_token),
        admin_id=admin_id,
        session_id=session_id,
        purpose=purpose,
        challenge=bytes_to_base64url(challenge_bytes) if challenge_bytes is not None else None,
        rp_id=rp_id,
        expires_at=now + ttl,
        used_at=None,
    )
    db.add(row)
    db.commit()
    return raw_token, row


def lookup_challenge(
    db: DbSession,
    *,
    raw_token: str,
    purpose: str,
    now: datetime,
    session_id: int | None = None,
) -> WebAuthnChallenge | None:
    if not raw_token:
        return None
    row = db.scalar(
        select(WebAuthnChallenge).where(
            WebAuthnChallenge.token_hash == token_hash(raw_token),
            WebAuthnChallenge.purpose == purpose,
        )
    )
    if row is None:
        return None
    if row.used_at is not None:
        return None
    if _as_utc(row.expires_at) <= _as_utc(now):
        return None
    if session_id is not None and row.session_id != session_id:
        return None
    return row


def _descriptor_from_cred(cred: WebAuthnCredential) -> PublicKeyCredentialDescriptor:
    transports = [AuthenticatorTransport(t) for t in _parse_transports(cred.transports)]
    return PublicKeyCredentialDescriptor(
        id=base64url_to_bytes(cred.credential_id),
        transports=transports or None,
    )


def begin_registration(
    db: DbSession,
    *,
    admin: AdminUser,
    session: Session,
    request: Request,
    now: datetime,
) -> dict[str, Any]:
    avail = passkey_availability(db, request)
    if not avail["available"] or avail["rp_id"] is None:
        raise HTTPException(status_code=400, detail=avail["reason"] or "passkey_unavailable")
    rp_id = str(avail["rp_id"])
    existing = active_passkeys_for_rp(db, admin.id, rp_id)
    exclude = [_descriptor_from_cred(cred) for cred in existing] or None
    options = webauthn.generate_registration_options(
        rp_id=rp_id,
        rp_name=RP_NAME,
        user_id=str(admin.id).encode("utf-8"),
        user_name=admin.username,
        user_display_name=admin.username,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.PREFERRED,
        ),
        exclude_credentials=exclude,
    )
    raw_token, _ = create_challenge(
        db,
        admin_id=admin.id,
        session_id=session.id,
        purpose="register",
        challenge_bytes=options.challenge,
        rp_id=rp_id,
        now=now,
        ttl=WEBAUTHN_CHALLENGE_TTL,
    )
    return {
        "challenge_token": raw_token,
        "options": json.loads(options_to_json(options)),
    }


def _extract_transports(credential: dict[str, Any]) -> str | None:
    response = credential.get("response")
    if not isinstance(response, dict):
        return None
    raw = response.get("transports")
    if not isinstance(raw, list):
        return None
    cleaned = [item for item in raw if isinstance(item, str) and item in _VALID_TRANSPORTS]
    if not cleaned:
        return None
    return json.dumps(cleaned)


def complete_registration(
    db: DbSession,
    *,
    admin: AdminUser,
    session: Session,
    request: Request,
    now: datetime,
    challenge_token: str,
    credential: dict[str, Any],
    name: str | None,
) -> WebAuthnCredential:
    cleaned_name = sanitize_passkey_name(name)
    challenge_row = lookup_challenge(
        db,
        raw_token=challenge_token,
        purpose="register",
        now=now,
        session_id=session.id,
    )
    if challenge_row is None or not challenge_row.challenge or not challenge_row.rp_id:
        raise HTTPException(status_code=400, detail="invalid_or_expired_challenge")

    # Consume challenge immediately so it can never be replayed.
    challenge_row.used_at = now
    db.commit()

    rp_id = configured_rp_id(db)
    if rp_id is None or rp_id != challenge_row.rp_id:
        raise HTTPException(status_code=400, detail="rp_id_mismatch")
    ok, reason = request_matches_rp(request, rp_id)
    if not ok:
        raise HTTPException(status_code=400, detail=reason or "origin_mismatch")

    try:
        verified = webauthn.verify_registration_response(
            credential=credential,
            expected_challenge=base64url_to_bytes(challenge_row.challenge),
            expected_rp_id=rp_id,
            expected_origin=expected_origin(rp_id),
            require_user_presence=True,
            require_user_verification=False,
        )
    except (InvalidRegistrationResponse, WebAuthnException, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(status_code=400, detail="invalid_registration_response") from exc

    cred_id_b64 = bytes_to_base64url(verified.credential_id)
    duplicate = db.scalar(
        select(WebAuthnCredential).where(WebAuthnCredential.credential_id == cred_id_b64)
    )
    if duplicate is not None:
        raise HTTPException(status_code=409, detail="credential_already_registered")

    row = WebAuthnCredential(
        admin_id=admin.id,
        credential_id=cred_id_b64,
        public_key=bytes_to_base64url(verified.credential_public_key),
        sign_count=verified.sign_count,
        transports=_extract_transports(credential),
        backup_eligible=verified.credential_device_type == CredentialDeviceType.MULTI_DEVICE,
        backup_state=bool(verified.credential_backed_up),
        rp_id=rp_id,
        name=cleaned_name,
        created_at=now,
        last_used_at=None,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def begin_authentication(
    db: DbSession,
    *,
    admin: AdminUser,
    session_id: int | None,
    purpose: str,
    request: Request,
    now: datetime,
    ttl: timedelta,
    allow_totp_fallback: bool = False,
) -> tuple[str, dict[str, Any] | None, bool]:
    avail = passkey_availability(db, request)
    rp_id = avail["rp_id"]
    mismatched = has_mismatched_passkeys(db, admin.id, rp_id)
    creds = active_passkeys_for_rp(db, admin.id, rp_id) if (avail["available"] and rp_id) else []

    if avail["available"] and rp_id and creds:
        # Leave allow_credentials empty so browsers (e.g. iCloud Keychain)
        # offer synced discoverable passkeys for this RP.
        options = webauthn.generate_authentication_options(
            rp_id=rp_id,
            user_verification=UserVerificationRequirement.PREFERRED,
        )
        raw_token, _ = create_challenge(
            db,
            admin_id=admin.id,
            session_id=session_id,
            purpose=purpose,
            challenge_bytes=options.challenge,
            rp_id=rp_id,
            now=now,
            ttl=ttl,
        )
        return raw_token, json.loads(options_to_json(options)), mismatched

    if not allow_totp_fallback:
        if not avail["available"]:
            raise HTTPException(status_code=400, detail=avail["reason"] or "passkey_unavailable")
        if mismatched:
            raise HTTPException(status_code=400, detail="rp_id_mismatch")
        raise HTTPException(status_code=400, detail="no_passkeys_registered")

    raw_token, _ = create_challenge(
        db,
        admin_id=admin.id,
        session_id=session_id,
        purpose=purpose,
        challenge_bytes=None,
        rp_id=rp_id,
        now=now,
        ttl=ttl,
    )
    return raw_token, None, mismatched


def verify_authentication(
    db: DbSession,
    *,
    challenge_row: WebAuthnChallenge,
    credential: dict[str, Any],
    request: Request,
    now: datetime,
) -> WebAuthnCredential:
    # Consume challenge immediately so a failed or replayed assertion can never reuse it.
    challenge_row.used_at = now
    db.commit()

    if not challenge_row.challenge or not challenge_row.rp_id:
        raise PasskeyVerificationError("no_challenge")

    rp_id = configured_rp_id(db)
    if rp_id is None or rp_id != challenge_row.rp_id:
        raise PasskeyVerificationError("rp_id_mismatch")
    ok, reason = request_matches_rp(request, rp_id)
    if not ok:
        raise PasskeyVerificationError(reason or "origin_mismatch")

    cred_id = credential.get("id")
    if not isinstance(cred_id, str) or not cred_id:
        raise PasskeyVerificationError("missing_credential_id")

    cred = db.scalar(
        select(WebAuthnCredential).where(
            WebAuthnCredential.credential_id == cred_id,
            WebAuthnCredential.admin_id == challenge_row.admin_id,
        )
    )
    if cred is None:
        raise PasskeyVerificationError("unknown_credential")
    if cred.rp_id != rp_id:
        raise PasskeyVerificationError("rp_id_mismatch")

    try:
        verified = webauthn.verify_authentication_response(
            credential=credential,
            expected_challenge=base64url_to_bytes(challenge_row.challenge),
            expected_rp_id=rp_id,
            expected_origin=expected_origin(rp_id),
            credential_public_key=base64url_to_bytes(cred.public_key),
            credential_current_sign_count=cred.sign_count,
            require_user_verification=False,
        )
    except (
        InvalidAuthenticationResponse,
        WebAuthnException,
        ValueError,
        KeyError,
        TypeError,
    ) as exc:
        raise PasskeyVerificationError("invalid_assertion", str(exc)) from exc

    cred.sign_count = verified.new_sign_count
    cred.backup_eligible = verified.credential_device_type == CredentialDeviceType.MULTI_DEVICE
    cred.backup_state = bool(verified.credential_backed_up)
    cred.last_used_at = now
    db.commit()
    return cred
