from __future__ import annotations

import os
from dataclasses import dataclass, field


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _env_list(name: str) -> list[str]:
    raw = os.getenv(name, "").strip()
    if not raw:
        return []
    return [item.strip() for item in raw.split(",") if item.strip()]


@dataclass
class BridgeConfig:
    host: str = "127.0.0.1"
    port: int = 8765
    auth_token: str = ""
    db_path: str = "companion_bridge.db"
    # Local Hermes home for zero-auth read-only SQLite WAL Bot Chat watcher (preferred on same host)
    hermes_home: str = ""
    state_db_poll_interval_seconds: float = 1.5
    # Local Hermes URL used to verify Android's existing Hermes browser-login token/cookie via /api/auth/me
    hermes_auth_verify_url: str = ""
    # Optional public path prefix (e.g. /mobile-bridge) accepted alongside root paths
    path_prefix: str = "/mobile-bridge"
    # Karakuri Server connection (preferred: SSE /v1/events, /v1/bots, Bearer krk_...)
    karakuri_base_url: str = ""
    karakuri_api_token: str = ""
    karakuri_auth_verify_url: str = ""
    karakuri_db_path: str = ""
    # Hermes Dashboard connection (legacy fallback)
    hermes_base_url: str = ""
    hermes_bearer_token: str = ""
    hermes_session_token: str = ""
    hermes_cf_client_id: str = ""
    hermes_cf_client_secret: str = ""
    # Default subscribed profiles (can be overridden dynamically by connected Android node)
    subscribed_profiles: list[str] = field(default_factory=list)
    forward_pc_replies: bool = False
    # Delivery defaults
    default_ttl_seconds: int = 600
    summary_max_chars: int = 150
    default_reply_window_seconds: int = 25
    tool_timeout_seconds: float = 20.0

    @classmethod
    def from_env(cls) -> "BridgeConfig":
        karakuri_base = os.getenv("KARAKURI_BASE_URL", "").strip().rstrip("/")
        karakuri_verify = os.getenv("KARAKURI_AUTH_VERIFY_URL", "").strip().rstrip("/") or karakuri_base
        return cls(
            host=os.getenv("BRIDGE_HOST", "127.0.0.1"),
            port=int(os.getenv("BRIDGE_PORT", "8765")),
            auth_token=os.getenv("BRIDGE_AUTH_TOKEN", "").strip(),
            db_path=os.getenv("BRIDGE_DB_PATH", "companion_bridge.db"),
            hermes_home=os.getenv("HERMES_HOME", "").strip(),
            state_db_poll_interval_seconds=max(0.5, float(os.getenv("BRIDGE_STATE_DB_POLL_SECONDS", "1.5"))),
            hermes_auth_verify_url=os.getenv("HERMES_AUTH_VERIFY_URL", "").strip().rstrip("/"),
            path_prefix=os.getenv("BRIDGE_PATH_PREFIX", "/mobile-bridge").strip().rstrip("/"),
            karakuri_base_url=karakuri_base,
            karakuri_api_token=os.getenv("KARAKURI_API_TOKEN", "").strip(),
            karakuri_auth_verify_url=karakuri_verify,
            karakuri_db_path=os.getenv("KARAKURI_DB_PATH", "").strip(),
            hermes_base_url=os.getenv("HERMES_BASE_URL", "").strip().rstrip("/"),
            hermes_bearer_token=os.getenv("HERMES_BEARER_TOKEN", "").strip(),
            hermes_session_token=os.getenv("HERMES_SESSION_TOKEN", "").strip(),
            hermes_cf_client_id=os.getenv("HERMES_CF_CLIENT_ID", "").strip(),
            hermes_cf_client_secret=os.getenv("HERMES_CF_CLIENT_SECRET", "").strip(),
            subscribed_profiles=_env_list("BRIDGE_SUBSCRIBED_PROFILES"),
            forward_pc_replies=_env_bool("BRIDGE_FORWARD_PC_REPLIES", False),
            default_ttl_seconds=max(30, int(os.getenv("BRIDGE_DEFAULT_TTL_SECONDS", "600"))),
            summary_max_chars=max(0, int(os.getenv("BRIDGE_SUMMARY_MAX_CHARS", "150"))),
            default_reply_window_seconds=max(0, int(os.getenv("BRIDGE_REPLY_WINDOW_SECONDS", "25"))),
            tool_timeout_seconds=max(3.0, float(os.getenv("BRIDGE_TOOL_TIMEOUT_SECONDS", "20"))),
        )
