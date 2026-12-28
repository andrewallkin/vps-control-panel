import hashlib
import json
import os
import struct
from datetime import datetime, timedelta
from typing import Any

import cbor2
import httpx
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
from sqlalchemy import select
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url

import vpscp_panel.db as db_module
from tests.conftest import login, totp_code
from vpscp_panel.main import create_app
from vpscp_panel.models import AdminUser, Domain, PanelEvent, WebAuthnCredential
from vpscp_panel.settings_store import set_setting

PANEL_HOST = "panel.example.com"
PANEL_ORIGIN = f"https://{PANEL_HOST}"


class SoftAuthenticator:
    """Minimal WebAuthn L3 ECDSA P-256 authenticator for deterministic backend tests."""

    def __init__(
        self,
        *,
        rp_id: str = PANEL_HOST,
        origin: str = PANEL_ORIGIN,
        sign_count: int = 0,
        increment_sign_count: bool = False,
        backup_eligible: bool = True,
        backup_state: bool = True,
        credential_id: bytes | None = None,
    ) -> None:
        self.rp_id = rp_id
        self.origin = origin
        self.sign_count = sign_count
        self.increment_sign_count = increment_sign_count
        self.backup_eligible = backup_eligible
        self.backup_state = backup_state
        self.credential_id = credential_id or os.urandom(32)
        self.private_key = ec.generate_private_key(ec.SECP256R1())

    def _cose_public_key(self) -> bytes:
        numbers = self.private_key.public_key().public_numbers()
        x = numbers.x.to_bytes(32, "big")
        y = numbers.y.to_bytes(32, "big")
        cose = {
            1: 2,  # kty: EC2
            3: -7,  # alg: ES256
            -1: 1,  # crv: P-256
            -2: x,
            -3: y,
        }
        return cbor2.dumps(cose)

    def _flags(self, *, attested: bool) -> int:
        flags = 0x01 | 0x04  # UP | UV
        if self.backup_eligible:
            flags |= 0x08  # BE
        if self.backup_state:
            flags |= 0x10  # BS
        if attested:
            flags |= 0x40  # AT
        return flags

    def create(
        self,
        options: dict[str, Any],
        *,
        origin: str | None = None,
        rp_id: str | None = None,
        transports: list[str] | None = None,
    ) -> dict[str, Any]:
        eff_origin = origin or self.origin
        eff_rp_id = rp_id or options["rp"]["id"]
        client_data = json.dumps(
            {
                "type": "webauthn.create",
                "challenge": options["challenge"],
                "origin": eff_origin,
                "crossOrigin": False,
            }
        ).encode("utf-8")

        rp_id_hash = hashlib.sha256(eff_rp_id.encode("utf-8")).digest()
        flags = self._flags(attested=True)
        aaguid = b"\x00" * 16
        cred_len = struct.pack(">H", len(self.credential_id))
        cose_pub = self._cose_public_key()
        auth_data = (
            rp_id_hash
            + bytes([flags])
            + struct.pack(">I", self.sign_count)
            + aaguid
            + cred_len
            + self.credential_id
            + cose_pub
        )
        attestation_obj = cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth_data})
        cred_id_b64 = bytes_to_base64url(self.credential_id)
        return {
            "id": cred_id_b64,
            "rawId": cred_id_b64,
            "type": "public-key",
            "authenticatorAttachment": "platform",
            "response": {
                "clientDataJSON": bytes_to_base64url(client_data),
                "attestationObject": bytes_to_base64url(attestation_obj),
                "transports": transports if transports is not None else ["internal", "hybrid"],
            },
        }

    def get(
        self,
        options: dict[str, Any],
        *,
        origin: str | None = None,
        rp_id: str | None = None,
        sign_count_override: int | None = None,
        private_key_override: ec.EllipticCurvePrivateKey | None = None,
        credential_id_override: bytes | None = None,
    ) -> dict[str, Any]:
        eff_origin = origin or self.origin
        eff_rp_id = rp_id or options["rpId"]
        if sign_count_override is not None:
            counter = sign_count_override
        else:
            if self.increment_sign_count:
                self.sign_count += 1
            counter = self.sign_count

        client_data = json.dumps(
            {
                "type": "webauthn.get",
                "challenge": options["challenge"],
                "origin": eff_origin,
                "crossOrigin": False,
            }
        ).encode("utf-8")

        rp_id_hash = hashlib.sha256(eff_rp_id.encode("utf-8")).digest()
        flags = self._flags(attested=False)
        auth_data = rp_id_hash + bytes([flags]) + struct.pack(">I", counter)
        client_data_hash = hashlib.sha256(client_data).digest()
        signing_key = private_key_override or self.private_key
        signature = signing_key.sign(auth_data + client_data_hash, ec.ECDSA(hashes.SHA256()))
        cred_id_b64 = bytes_to_base64url(credential_id_override or self.credential_id)
        return {
            "id": cred_id_b64,
            "rawId": cred_id_b64,
            "type": "public-key",
            "authenticatorAttachment": "platform",
            "response": {
                "clientDataJSON": bytes_to_base64url(client_data),
                "authenticatorData": bytes_to_base64url(auth_data),
                "signature": bytes_to_base64url(signature),
                "userHandle": bytes_to_base64url(b"1"),
            },
        }


def _https_headers(csrf: str | None = None, *, host: str = PANEL_HOST) -> dict[str, str]:
    headers = {
        "Origin": f"https://{host}",
        "X-Forwarded-Proto": "https",
    }
    if csrf is not None:
        headers["X-CSRF-Token"] = csrf
    return headers


def _make_https_app(panel_settings, frozen_time, *, transport: httpx.MockTransport | None = None):
    from vpscp_panel.agent_client import AgentClient

    agent = AgentClient("/fake.sock", transport=transport) if transport is not None else None
    app = create_app(settings=panel_settings, agent=agent)
    app.state._test_now = frozen_time
    app.state.clock = lambda: app.state._test_now
    return app


def _set_panel_hostname(hostname: str) -> None:
    with db_module.SessionLocal() as db:
        set_setting(db, "panel_hostname", hostname)
        db.commit()


def _step_up_totp(
    client: TestClient,
    admin_user: dict,
    csrf: str,
    now: datetime,
    *,
    host: str = PANEL_HOST,
) -> None:
    code = totp_code(admin_user["totp_secret"], now)
    res = client.post(
        f"https://{host}/api/auth/step-up",
        json={"code": code},
        headers=_https_headers(csrf, host=host),
    )
    assert res.status_code == 200, res.text


def _register_passkey(
    client: TestClient,
    csrf: str,
    authenticator: SoftAuthenticator,
    *,
    name: str = "MacBook Pro",
    host: str = PANEL_HOST,
) -> dict[str, Any]:
    opt_res = client.post(
        f"https://{host}/api/account/passkeys/options",
        headers=_https_headers(csrf, host=host),
    )
    assert opt_res.status_code == 200, opt_res.text
    payload = opt_res.json()
    credential = authenticator.create(payload["options"])
    reg_res = client.post(
        f"https://{host}/api/account/passkeys",
        json={
            "challenge_token": payload["challenge_token"],
            "credential": credential,
            "name": name,
        },
        headers=_https_headers(csrf, host=host),
    )
    assert reg_res.status_code == 201, reg_res.text
    return reg_res.json()


def _event_operations() -> list[str]:
    with db_module.SessionLocal() as db:
        rows = db.scalars(select(PanelEvent).order_by(PanelEvent.id)).all()
        return [row.operation for row in rows]


def test_passkey_registration_list_rename_remove_and_audit(panel_settings, admin_user, frozen_time):
    app = _make_https_app(panel_settings, frozen_time)
    with TestClient(app, base_url=PANEL_ORIGIN) as client:
        _set_panel_hostname(PANEL_HOST)
        auth = login(client, admin_user, frozen_time)
        csrf = auth["csrf_token"]

        # Options require step-up
        res = client.post("/api/account/passkeys/options", headers=_https_headers(csrf))
        assert res.status_code == 403
        assert res.json() == {"detail": "step_up_required"}

        # Step up with TOTP (advance 31s so TOTP step is fresh)
        app.state._test_now = frozen_time + timedelta(seconds=31)
        _step_up_totp(client, admin_user, csrf, app.state._test_now)

        soft = SoftAuthenticator(backup_eligible=True, backup_state=True)
        created = _register_passkey(client, csrf, soft, name="Andrew's MacBook")
        assert created["name"] == "Andrew's MacBook"
        assert created["rp_id"] == PANEL_HOST
        assert created["rp_id_mismatch"] is False
        assert created["backup_eligible"] is True
        assert created["backup_state"] is True
        assert created["transports"] == ["internal", "hybrid"]
        assert created["last_used_at"] is None

        # List passkeys & check second-factors
        listed = client.get("/api/account/passkeys", headers=_https_headers(csrf))
        assert listed.status_code == 200
        body = listed.json()
        assert body["can_register"] is True
        assert body["rp_id"] == PANEL_HOST
        assert body["has_rp_id_mismatch"] is False
        assert len(body["passkeys"]) == 1

        factors = client.get("/api/auth/second-factors", headers=_https_headers(csrf))
        assert factors.status_code == 200
        assert factors.json()["passkey"] is True
        assert factors.json()["totp"] is True
        assert factors.json()["passkey_count"] == 1

        # Rename passkey
        renamed = client.patch(
            f"/api/account/passkeys/{created['id']}",
            json={"name": "Work Laptop"},
            headers=_https_headers(csrf),
        )
        assert renamed.status_code == 200
        assert renamed.json()["name"] == "Work Laptop"

        # Delete last passkey is allowed (TOTP remains), requires step-up
        app.state._test_now = frozen_time + timedelta(minutes=10)
        unauth_del = client.delete(
            f"/api/account/passkeys/{created['id']}",
            headers=_https_headers(csrf),
        )
        assert unauth_del.status_code == 403

        _step_up_totp(client, admin_user, csrf, app.state._test_now)
        deleted = client.delete(
            f"/api/account/passkeys/{created['id']}",
            headers=_https_headers(csrf),
        )
        assert deleted.status_code == 204

        listed_after = client.get("/api/account/passkeys", headers=_https_headers(csrf))
        assert listed_after.json()["passkeys"] == []

        ops = _event_operations()
        assert "account.passkey_register" in ops
        assert "account.passkey_rename" in ops
        assert "account.passkey_remove" in ops


def test_registration_challenge_reuse_expiry_duplicate_and_rp_validation(
    panel_settings, admin_user, frozen_time
):
    app = _make_https_app(panel_settings, frozen_time)
    with TestClient(app, base_url=PANEL_ORIGIN) as client:
        auth = login(client, admin_user, frozen_time)
        csrf = auth["csrf_token"]
        app.state._test_now = frozen_time + timedelta(seconds=31)
        _step_up_totp(client, admin_user, csrf, app.state._test_now)

        # Unconfigured panel_hostname blocks registration cleanly
        no_host = client.get("/api/account/passkeys", headers=_https_headers(csrf))
        assert no_host.json()["can_register"] is False
        assert no_host.json()["unavailable_reason"] == "panel_hostname_not_configured"
        opt_fail = client.post("/api/account/passkeys/options", headers=_https_headers(csrf))
        assert opt_fail.status_code == 400
        assert opt_fail.json()["detail"] == "panel_hostname_not_configured"

        # Configure hostname
        _set_panel_hostname(PANEL_HOST)

        # Plain HTTP cannot register
        http_res = client.post(
            f"http://{PANEL_HOST}/api/account/passkeys/options",
            headers={"X-CSRF-Token": csrf},
        )
        assert http_res.status_code == 400
        assert http_res.json()["detail"] == "insecure_context"

        # Challenge TTL expiry
        opt_res = client.post("/api/account/passkeys/options", headers=_https_headers(csrf))
        assert opt_res.status_code == 200
        opt_payload = opt_res.json()
        soft = SoftAuthenticator()
        cred = soft.create(opt_payload["options"])

        app.state._test_now = app.state._test_now + timedelta(minutes=3, seconds=1)
        _step_up_totp(client, admin_user, csrf, app.state._test_now)
        expired_res = client.post(
            "/api/account/passkeys",
            json={
                "challenge_token": opt_payload["challenge_token"],
                "credential": cred,
                "name": "Expired",
            },
            headers=_https_headers(csrf),
        )
        assert expired_res.status_code == 400
        assert expired_res.json()["detail"] == "invalid_or_expired_challenge"

        # Happy registration
        opt2 = client.post("/api/account/passkeys/options", headers=_https_headers(csrf)).json()
        cred2 = soft.create(opt2["options"])
        ok_res = client.post(
            "/api/account/passkeys",
            json={
                "challenge_token": opt2["challenge_token"],
                "credential": cred2,
                "name": "Key 1",
            },
            headers=_https_headers(csrf),
        )
        assert ok_res.status_code == 201

        # Replaying same challenge token fails
        replay_res = client.post(
            "/api/account/passkeys",
            json={
                "challenge_token": opt2["challenge_token"],
                "credential": cred2,
                "name": "Replay",
            },
            headers=_https_headers(csrf),
        )
        assert replay_res.status_code == 400

        # New options include excludeCredentials with existing cred ID; duplicate submission returns 409
        opt3 = client.post("/api/account/passkeys/options", headers=_https_headers(csrf)).json()
        excluded_ids = [item["id"] for item in opt3["options"].get("excludeCredentials", [])]
        assert bytes_to_base64url(soft.credential_id) in excluded_ids

        dup_cred = soft.create(opt3["options"])
        dup_res = client.post(
            "/api/account/passkeys",
            json={
                "challenge_token": opt3["challenge_token"],
                "credential": dup_cred,
                "name": "Duplicate",
            },
            headers=_https_headers(csrf),
        )
        assert dup_res.status_code == 409
        assert dup_res.json()["detail"] == "credential_already_registered"


def test_two_phase_login_with_passkey_and_totp_fallback(panel_settings, admin_user, frozen_time):
    app = _make_https_app(panel_settings, frozen_time)
    with TestClient(app, base_url=PANEL_ORIGIN) as client:
        _set_panel_hostname(PANEL_HOST)
        auth = login(client, admin_user, frozen_time)
        csrf = auth["csrf_token"]
        app.state._test_now = frozen_time + timedelta(seconds=31)
        _step_up_totp(client, admin_user, csrf, app.state._test_now)

        # Synced passkey (sign_count stays 0 like iCloud Keychain)
        soft = SoftAuthenticator(sign_count=0, increment_sign_count=False)
        _register_passkey(client, csrf, soft, name="iCloud Passkey")

        # Logout
        client.post("/api/auth/logout", headers=_https_headers(csrf))

        # Phase 1: password
        pw_res = client.post(
            "/api/auth/login/password",
            json={"username": admin_user["username"], "password": admin_user["password"]},
            headers=_https_headers(),
        )
        assert pw_res.status_code == 200
        pw_body = pw_res.json()
        assert pw_body["second_factor"] == "passkey_or_totp"
        assert pw_body["rp_id_mismatch"] is False
        assert pw_body["options"]["rpId"] == PANEL_HOST
        assert not pw_body["options"].get("allowCredentials")
        # Not logged in yet
        assert client.get("/api/auth/me").status_code == 401

        # Phase 2: passkey assertion
        assertion = soft.get(pw_body["options"])
        pk_res = client.post(
            "/api/auth/login/passkey",
            json={"mfa_token": pw_body["mfa_token"], "credential": assertion},
            headers=_https_headers(),
        )
        assert pk_res.status_code == 200, pk_res.text
        assert pk_res.json()["username"] == "admin"
        assert client.get("/api/auth/me").status_code == 200
        assert "auth.passkey_login_success" in _event_operations()

        # Verify last_used_at was recorded
        with db_module.SessionLocal() as db:
            cred_row = db.scalar(select(WebAuthnCredential))
            assert cred_row is not None
            assert cred_row.last_used_at is not None

        # Logout and verify TOTP fallback on two-phase login
        csrf2 = pk_res.json()["csrf_token"]
        client.post("/api/auth/logout", headers=_https_headers(csrf2))

        app.state._test_now = app.state._test_now + timedelta(seconds=31)
        pw_res2 = client.post(
            "/api/auth/login/password",
            json={"username": admin_user["username"], "password": admin_user["password"]},
            headers=_https_headers(),
        )
        assert pw_res2.status_code == 200
        totp_res = client.post(
            "/api/auth/login/totp",
            json={
                "mfa_token": pw_res2.json()["mfa_token"],
                "code": totp_code(admin_user["totp_secret"], app.state._test_now),
            },
            headers=_https_headers(),
        )
        assert totp_res.status_code == 200
        assert client.get("/api/auth/me").status_code == 200


def test_login_mfa_token_expiry(panel_settings, admin_user, frozen_time):
    app = _make_https_app(panel_settings, frozen_time)
    with TestClient(app, base_url=PANEL_ORIGIN) as client:
        _set_panel_hostname(PANEL_HOST)
        pw_res = client.post(
            "/api/auth/login/password",
            json={"username": admin_user["username"], "password": admin_user["password"]},
            headers=_https_headers(),
        )
        assert pw_res.status_code == 200
        assert pw_res.json()["second_factor"] == "totp"

        app.state._test_now = frozen_time + timedelta(minutes=2, seconds=1)
        totp_res = client.post(
            "/api/auth/login/totp",
            json={
                "mfa_token": pw_res.json()["mfa_token"],
                "code": totp_code(admin_user["totp_secret"], app.state._test_now),
            },
            headers=_https_headers(),
        )
        assert totp_res.status_code == 401


def test_sign_count_clone_detection_wrong_key_and_lockout(panel_settings, admin_user, frozen_time):
    app = _make_https_app(panel_settings, frozen_time)
    with TestClient(app, base_url=PANEL_ORIGIN) as client:
        _set_panel_hostname(PANEL_HOST)
        auth = login(client, admin_user, frozen_time)
        csrf = auth["csrf_token"]
        app.state._test_now = frozen_time + timedelta(seconds=31)
        _step_up_totp(client, admin_user, csrf, app.state._test_now)

        # Hardware key with monotonic sign_count
        soft = SoftAuthenticator(sign_count=10, increment_sign_count=True)
        _register_passkey(client, csrf, soft, name="Hardware Key")
        client.post("/api/auth/logout", headers=_https_headers(csrf))

        # First valid login increments sign_count 10 -> 11
        pw1 = client.post(
            "/api/auth/login/password",
            json={"username": admin_user["username"], "password": admin_user["password"]},
            headers=_https_headers(),
        ).json()
        ok1 = client.post(
            "/api/auth/login/passkey",
            json={"mfa_token": pw1["mfa_token"], "credential": soft.get(pw1["options"])},
            headers=_https_headers(),
        )
        assert ok1.status_code == 200
        with db_module.SessionLocal() as db:
            assert db.scalar(select(WebAuthnCredential)).sign_count == 11
        client.post("/api/auth/logout", headers=_https_headers(ok1.json()["csrf_token"]))

        # Stale/replayed sign_count (11 <= 11) must fail (cloned-credential detection)
        pw_clone = client.post(
            "/api/auth/login/password",
            json={"username": admin_user["username"], "password": admin_user["password"]},
            headers=_https_headers(),
        ).json()
        clone_res = client.post(
            "/api/auth/login/passkey",
            json={
                "mfa_token": pw_clone["mfa_token"],
                "credential": soft.get(pw_clone["options"], sign_count_override=11),
            },
            headers=_https_headers(),
        )
        assert clone_res.status_code == 401

        # 4 more bad assertions (wrong key) trigger lockout on 5th total failure
        wrong_key = ec.generate_private_key(ec.SECP256R1())
        for attempt in range(4):
            pw_bad = client.post(
                "/api/auth/login/password",
                json={"username": admin_user["username"], "password": admin_user["password"]},
                headers=_https_headers(),
            ).json()
            bad_assertion = soft.get(
                pw_bad["options"],
                sign_count_override=20 + attempt,
                private_key_override=wrong_key,
            )
            bad_res = client.post(
                "/api/auth/login/passkey",
                json={"mfa_token": pw_bad["mfa_token"], "credential": bad_assertion},
                headers=_https_headers(),
            )
            if attempt < 3:
                assert bad_res.status_code == 401
            else:
                assert bad_res.status_code == 429
                assert bad_res.json()["detail"] == "locked"

        ops = _event_operations()
        assert "auth.passkey_login_failure" in ops
        assert "auth.lockout" in ops

        # After lockout expires, valid passkey login clears lockout state
        app.state._test_now = app.state._test_now + timedelta(minutes=15, seconds=1)
        pw_ok = client.post(
            "/api/auth/login/password",
            json={"username": admin_user["username"], "password": admin_user["password"]},
            headers=_https_headers(),
        ).json()
        res_ok = client.post(
            "/api/auth/login/passkey",
            json={
                "mfa_token": pw_ok["mfa_token"],
                "credential": soft.get(pw_ok["options"], sign_count_override=50),
            },
            headers=_https_headers(),
        )
        assert res_ok.status_code == 200
        with db_module.SessionLocal() as db:
            admin = db.scalar(select(AdminUser).where(AdminUser.username == "admin"))
            assert admin.failed_attempts == 0
            assert admin.locked_until is None


def test_step_up_and_password_change_with_passkey(panel_settings, admin_user, frozen_time):
    app = _make_https_app(panel_settings, frozen_time)
    with TestClient(app, base_url=PANEL_ORIGIN) as client:
        _set_panel_hostname(PANEL_HOST)
        auth = login(client, admin_user, frozen_time)
        csrf = auth["csrf_token"]
        app.state._test_now = frozen_time + timedelta(seconds=31)
        _step_up_totp(client, admin_user, csrf, app.state._test_now)

        soft = SoftAuthenticator()
        _register_passkey(client, csrf, soft, name="Touch ID")

        # Expire initial step-up window
        app.state._test_now = app.state._test_now + timedelta(minutes=6)
        assert client.get("/api/auth/me").json()["stepped_up_until"] is None
        assert (
            client.post("/api/account/totp/reset", headers=_https_headers(csrf)).status_code == 403
        )

        # Failed passkey step-up emits audit event and returns 401
        bad_ch = client.post("/api/auth/step-up/challenge", headers=_https_headers(csrf)).json()
        wrong_key = ec.generate_private_key(ec.SECP256R1())
        bad_step = client.post(
            "/api/auth/step-up/passkey",
            json={
                "challenge_token": bad_ch["challenge_token"],
                "credential": soft.get(bad_ch["options"], private_key_override=wrong_key),
            },
            headers=_https_headers(csrf),
        )
        assert bad_step.status_code == 401
        assert "auth.step_up_passkey_failure" in _event_operations()

        # Successful passkey step-up sets stepped_up_at and unlocks step-up routes
        ch = client.post("/api/auth/step-up/challenge", headers=_https_headers(csrf)).json()
        ok_step = client.post(
            "/api/auth/step-up/passkey",
            json={
                "challenge_token": ch["challenge_token"],
                "credential": soft.get(ch["options"]),
            },
            headers=_https_headers(csrf),
        )
        assert ok_step.status_code == 200
        assert ok_step.json()["stepped_up_until"] is not None
        assert "auth.step_up_passkey_success" in _event_operations()

        # Step-up protected route now succeeds
        totp_reset = client.post("/api/account/totp/reset", headers=_https_headers(csrf))
        assert totp_reset.status_code == 200

        # Password change using passkey instead of TOTP code
        pw_ch = client.post("/api/account/password/challenge", headers=_https_headers(csrf)).json()
        pw_change = client.post(
            "/api/account/password",
            json={
                "current_password": admin_user["password"],
                "new_password": "new-super-secret-pass-99",
                "challenge_token": pw_ch["challenge_token"],
                "credential": soft.get(pw_ch["options"]),
            },
            headers=_https_headers(csrf),
        )
        assert pw_change.status_code == 200
        assert pw_change.json() == {"ok": True}

        # Confirm new password works
        client.post("/api/auth/logout", headers=_https_headers(csrf))
        login_pw = client.post(
            "/api/auth/login/password",
            json={"username": admin_user["username"], "password": "new-super-secret-pass-99"},
            headers=_https_headers(),
        )
        assert login_pw.status_code == 200


def test_panel_hostname_change_invalidates_passkeys_and_emits_audit(
    panel_settings, admin_user, frozen_time
):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"ok": True})

    app = _make_https_app(panel_settings, frozen_time, transport=httpx.MockTransport(handler))
    with TestClient(app, base_url=PANEL_ORIGIN) as client:
        with db_module.SessionLocal() as db:
            db.add(Domain(name="example.com", zone_id="z1"))
            db.add(Domain(name="other.org", zone_id="z2"))
            set_setting(db, "panel_hostname", PANEL_HOST)
            db.commit()

        auth = login(client, admin_user, frozen_time)
        csrf = auth["csrf_token"]
        app.state._test_now = frozen_time + timedelta(seconds=31)
        _step_up_totp(client, admin_user, csrf, app.state._test_now)

        soft = SoftAuthenticator()
        _register_passkey(client, csrf, soft, name="Old Host Key")

        # Change panel_hostname to a different domain
        change = client.post(
            "/api/panel-hostname",
            json={"domain": "other.org", "subdomain": "panel"},
            headers=_https_headers(csrf),
        )
        assert change.status_code == 200, change.text
        assert change.json() == {
            "panel_hostname": "panel.other.org",
            "passkeys_invalidated": 1,
        }
        assert "panel.hostname_passkey_invalidated" in _event_operations()

        # Login on new hostname falls back to TOTP and signals rp_id_mismatch
        client.post("/api/auth/logout", headers=_https_headers(csrf))
        pw_res = client.post(
            "https://panel.other.org/api/auth/login/password",
            json={"username": admin_user["username"], "password": admin_user["password"]},
            headers=_https_headers(host="panel.other.org"),
        )
        assert pw_res.status_code == 200
        assert pw_res.json()["second_factor"] == "totp"
        assert pw_res.json()["options"] is None
        assert pw_res.json()["rp_id_mismatch"] is True

        # Submitting an assertion against the mismatched credential fails safely
        fake_assertion = soft.get(
            {
                "challenge": bytes_to_base64url(b"0" * 32),
                "rpId": "panel.other.org",
            },
            origin="https://panel.other.org",
            rp_id="panel.other.org",
        )
        fail_res = client.post(
            "https://panel.other.org/api/auth/login/passkey",
            json={"mfa_token": pw_res.json()["mfa_token"], "credential": fake_assertion},
            headers=_https_headers(host="panel.other.org"),
        )
        assert fail_res.status_code == 401

        # Signing in via TOTP on the new hostname shows rp_id_mismatch in passkey settings
        app.state._test_now = app.state._test_now + timedelta(seconds=31)
        totp_login = client.post(
            "https://panel.other.org/api/auth/login",
            json={
                "username": admin_user["username"],
                "password": admin_user["password"],
                "code": totp_code(admin_user["totp_secret"], app.state._test_now),
            },
            headers=_https_headers(host="panel.other.org"),
        )
        assert totp_login.status_code == 200
        new_csrf = totp_login.json()["csrf_token"]
        listed = client.get(
            "https://panel.other.org/api/account/passkeys",
            headers=_https_headers(new_csrf, host="panel.other.org"),
        )
        assert listed.status_code == 200
        assert listed.json()["has_rp_id_mismatch"] is True
        assert listed.json()["passkeys"][0]["rp_id_mismatch"] is True


def test_wrong_origin_on_login_passkey_rejected(panel_settings, admin_user, frozen_time):
    app = _make_https_app(panel_settings, frozen_time)
    with TestClient(app, base_url=PANEL_ORIGIN) as client:
        _set_panel_hostname(PANEL_HOST)
        auth = login(client, admin_user, frozen_time)
        csrf = auth["csrf_token"]
        app.state._test_now = frozen_time + timedelta(seconds=31)
        _step_up_totp(client, admin_user, csrf, app.state._test_now)

        soft = SoftAuthenticator()
        _register_passkey(client, csrf, soft, name="Key")
        client.post("/api/auth/logout", headers=_https_headers(csrf))

        pw = client.post(
            "/api/auth/login/password",
            json={"username": admin_user["username"], "password": admin_user["password"]},
            headers=_https_headers(),
        ).json()

        # Assertion signed for a phishing origin must fail verification even with valid HTTP Origin header
        phished = soft.get(pw["options"], origin="https://evil.example")
        res = client.post(
            "/api/auth/login/passkey",
            json={"mfa_token": pw["mfa_token"], "credential": phished},
            headers=_https_headers(),
        )
        assert res.status_code == 401

        # Cross-origin HTTP Origin header is rejected with 403
        res_hdr = client.post(
            "/api/auth/login/password",
            json={"username": admin_user["username"], "password": admin_user["password"]},
            headers={"Origin": "https://evil.example", "X-Forwarded-Proto": "https"},
        )
        assert res_hdr.status_code == 403


def test_http_login_falls_back_to_totp(panel_settings, admin_user, frozen_time):
    app = _make_https_app(panel_settings, frozen_time)
    with TestClient(app, base_url=PANEL_ORIGIN) as client:
        _set_panel_hostname(PANEL_HOST)
        auth = login(client, admin_user, frozen_time)
        csrf = auth["csrf_token"]
        app.state._test_now = frozen_time + timedelta(seconds=31)
        _step_up_totp(client, admin_user, csrf, app.state._test_now)
        _register_passkey(client, csrf, SoftAuthenticator(), name="Key")
        client.post("/api/auth/logout", headers=_https_headers(csrf))

    # Access over plain HTTP: passkey is not offered, TOTP works
    with TestClient(app, base_url="http://127.0.0.1:8080") as http_client:
        pw_res = http_client.post(
            "/api/auth/login/password",
            json={"username": admin_user["username"], "password": admin_user["password"]},
        )
        assert pw_res.status_code == 200
        assert pw_res.json()["second_factor"] == "totp"
        assert pw_res.json()["options"] is None


def test_base64url_roundtrip_helper():
    raw = os.urandom(32)
    assert base64url_to_bytes(bytes_to_base64url(raw)) == raw


def test_cli_reset_totp_works_with_registered_passkeys(panel_settings, admin_user, frozen_time):
    import subprocess
    import sys
    from pathlib import Path

    app = _make_https_app(panel_settings, frozen_time)
    with TestClient(app, base_url=PANEL_ORIGIN) as client:
        _set_panel_hostname(PANEL_HOST)
        auth = login(client, admin_user, frozen_time)
        csrf = auth["csrf_token"]
        app.state._test_now = frozen_time + timedelta(seconds=31)
        _step_up_totp(client, admin_user, csrf, app.state._test_now)
        _register_passkey(client, csrf, SoftAuthenticator(), name="Synced Key")

    env = os.environ.copy()
    env.update(
        {
            "PANEL_SECRET_KEY": panel_settings.panel_secret_key,
            "PANEL_DATA_DIR": str(panel_settings.panel_data_dir),
            "PANEL_STATIC_DIR": str(panel_settings.panel_static_dir),
        }
    )
    backend_dir = Path(__file__).resolve().parents[1]

    help_res = subprocess.run(
        [sys.executable, "-m", "vpscp_panel.cli", "--help"],
        cwd=backend_dir,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert help_res.returncode == 0
    assert "passkey" in help_res.stdout.lower()

    reset_res = subprocess.run(
        [sys.executable, "-m", "vpscp_panel.cli", "reset-totp"],
        cwd=backend_dir,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert reset_res.returncode == 0, reset_res.stderr
    assert "otpauth://" in reset_res.stdout

    # Registered passkey stays intact after TOTP recovery
    with db_module.SessionLocal() as db:
        assert len(db.scalars(select(WebAuthnCredential)).all()) == 1
