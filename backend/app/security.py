from __future__ import annotations

import secrets
from typing import Any

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from fastapi import Response
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from app.config import Settings

SESSION_COOKIE_NAME = "classhelper_session"
OAUTH_STATE_COOKIE_NAME = "classhelper_oauth_state"


class TokenCipher:
    """Encrypts and decrypts OAuth tokens using MultiFernet keys."""

    def __init__(self, raw_keys: str) -> None:
        entries = [part.strip() for part in raw_keys.split(",") if part.strip()]
        if not entries:
            raise ValueError("OAUTH_TOKEN_ENCRYPTION_KEYS must contain at least one Fernet key")
        fernets: list[Fernet] = []
        for entry in entries:
            key_material = entry.split(":", 1)[1].strip() if ":" in entry else entry
            fernets.append(Fernet(key_material.encode("utf-8")))
        self._cipher = MultiFernet(fernets)

    def encrypt(self, plaintext: str) -> str:
        return self._cipher.encrypt(plaintext.encode("utf-8")).decode("utf-8")

    def decrypt(self, ciphertext: str) -> str:
        try:
            return self._cipher.decrypt(ciphertext.encode("utf-8")).decode("utf-8")
        except InvalidToken as exc:
            raise ValueError("Unable to decrypt stored OAuth token") from exc


class SessionManager:
    """Signs and verifies HttpOnly session and OAuth state cookies."""

    def __init__(self, secret_key: str) -> None:
        if not secret_key:
            raise ValueError("SESSION_SECRET must not be empty")
        self._session_serializer = URLSafeTimedSerializer(secret_key, salt="classhelper-session-v1")
        self._state_serializer = URLSafeTimedSerializer(secret_key, salt="classhelper-oauth-state-v1")

    def sign_session(self, user_id: int) -> str:
        return self._session_serializer.dumps({"uid": user_id})

    def verify_session(self, token: str, max_age_seconds: int) -> int | None:
        if not token:
            return None
        try:
            data = self._session_serializer.loads(token, max_age=max_age_seconds)
        except (BadSignature, SignatureExpired):
            return None
        if isinstance(data, dict) and isinstance(data.get("uid"), int):
            return data["uid"]
        return None

    def create_oauth_state(self, extra: dict[str, Any] | None = None) -> tuple[str, str]:
        nonce = secrets.token_urlsafe(24)
        payload: dict[str, Any] = {"nonce": nonce}
        if extra:
            payload.update(extra)
        signed = self._state_serializer.dumps(payload)
        return nonce, signed

    def verify_oauth_state(
        self,
        cookie_token: str | None,
        returned_nonce: str | None,
        max_age_seconds: int = 600,
    ) -> dict[str, Any] | None:
        if not cookie_token or not returned_nonce:
            return None
        try:
            data = self._state_serializer.loads(cookie_token, max_age=max_age_seconds)
        except (BadSignature, SignatureExpired):
            return None
        if not isinstance(data, dict):
            return None
        expected_nonce = data.get("nonce")
        if not isinstance(expected_nonce, str) or not secrets.compare_digest(
            expected_nonce, returned_nonce
        ):
            return None
        return data


def set_session_cookie(response: Response, token: str, settings: Settings) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=settings.session_ttl_hours * 3600,
        httponly=True,
        samesite=settings.cookie_samesite,
        secure=settings.cookie_secure,
        path="/",
    )


def clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        httponly=True,
        samesite=settings.cookie_samesite,
        secure=settings.cookie_secure,
        path="/",
    )


def set_oauth_state_cookie(response: Response, signed_state: str, settings: Settings) -> None:
    response.set_cookie(
        key=OAUTH_STATE_COOKIE_NAME,
        value=signed_state,
        max_age=600,
        httponly=True,
        samesite=settings.cookie_samesite,
        secure=settings.cookie_secure,
        path="/",
    )


def clear_oauth_state_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=OAUTH_STATE_COOKIE_NAME,
        httponly=True,
        samesite=settings.cookie_samesite,
        secure=settings.cookie_secure,
        path="/",
    )
