from __future__ import annotations

import asyncio
import logging
import os
import re
import sqlite3
import urllib.parse
from pathlib import Path
from typing import Any, Optional

from .config import BridgeConfig
from .hub import NodeHub
from .protocol import normalize_profile, truncate_for_speech

logger = logging.getLogger(__name__)

BOT_CHAT_TITLE = "Bot Chat"
DISPLAY_NAME_RE = re.compile(r"^display_name:\s*(.+?)\s*$", re.MULTILINE)


def resolve_state_db_path(hermes_home: str, profile: str) -> Path:
    norm = normalize_profile(profile)
    base = Path(hermes_home).expanduser()
    if not norm:
        return base / "state.db"
    return base / "profiles" / norm / "state.db"


def resolve_profile_display_name(hermes_home: str, profile: str) -> str:
    norm = normalize_profile(profile)
    base = Path(hermes_home).expanduser()
    yaml_path = base / "profile.yaml" if not norm else base / "profiles" / norm / "profile.yaml"
    if yaml_path.is_file():
        try:
            text = yaml_path.read_text(encoding="utf-8", errors="ignore")
            m = DISPLAY_NAME_RE.search(text)
            if m:
                val = m.group(1).strip().strip('"').strip("'")
                if val:
                    return val
        except Exception:
            pass
    return norm or "メイン"


def _open_readonly_sqlite(db_path: Path) -> sqlite3.Connection:
    encoded = urllib.parse.quote(str(db_path))
    conn = sqlite3.connect(f"file:{encoded}?mode=ro", uri=True, timeout=2.0)
    conn.row_factory = sqlite3.Row
    return conn


def query_latest_bot_chat_messages(
    db_path: Path,
    *,
    profile: str,
    profile_label: str,
    limit: int = 5,
    summary_max_chars: int = 150,
) -> list[dict[str, Any]]:
    if not db_path.is_file():
        return []
    conn = _open_readonly_sqlite(db_path)
    try:
        rows = conn.execute(
            """
            SELECT m.id, m.session_id, m.content, m.timestamp
            FROM messages m
            JOIN sessions s ON m.session_id = s.id
            WHERE s.title = ?
              AND m.role = 'assistant'
              AND COALESCE(m._compressed_summary, 0) = 0
              AND COALESCE(m.active, 1) = 1
              AND (m.tool_calls IS NULL OR m.tool_calls IN ('', '[]'))
              AND length(trim(COALESCE(m.content, ''))) > 0
            ORDER BY m.id DESC
            LIMIT ?
            """,
            (BOT_CHAT_TITLE, max(1, limit)),
        ).fetchall()
    finally:
        conn.close()

    items: list[dict[str, Any]] = []
    for r in rows:
        body = str(r["content"] or "").strip()
        spoken, truncated = truncate_for_speech(body, summary_max_chars)
        ts_ms = int(float(r["timestamp"] or 0.0) * 1000)
        items.append(
            {
                "event_id": int(r["id"]),
                "profile": normalize_profile(profile),
                "profile_label": profile_label,
                "session_id": str(r["session_id"] or ""),
                "source": "bot_chat_db",
                "title": profile_label,
                "body": body,
                "spoken_text": spoken,
                "truncated": truncated,
                "priority": "normal",
                "channels": ["android_notification", "even_g2", "earphone_tts"],
                "reply_window_sec": 25,
                "expect_reply": False,
                "created_at_ms": ts_ms,
            }
        )
    return items


def poll_new_bot_chat_messages(
    db_path: Path,
    *,
    after_message_id: int,
    forward_pc_replies: bool = False,
) -> tuple[int, list[dict[str, Any]]]:
    """
    Reads newly committed finalized Bot Chat assistant messages strictly after `after_message_id`.
    Distinguishes autonomous turns (preceded by a user row with non-null `display_kind` such as
    `internal_notification` or `process_complete`) from manual human turns (`display_kind IS NULL`).
    """
    if not db_path.is_file():
        return after_message_id, []

    conn = _open_readonly_sqlite(db_path)
    try:
        rows = conn.execute(
            """
            SELECT m.id, m.session_id, m.role, m.content, m.tool_calls, m.finish_reason,
                   m.timestamp, m.display_kind, COALESCE(m._compressed_summary, 0) AS comp
            FROM messages m
            JOIN sessions s ON m.session_id = s.id
            WHERE s.title = ?
              AND m.id > ?
              AND COALESCE(m.active, 1) = 1
            ORDER BY m.id ASC
            """,
            (BOT_CHAT_TITLE, after_message_id),
        ).fetchall()

        if not rows:
            return after_message_id, []

        max_seen = after_message_id
        results: list[dict[str, Any]] = []

        for row in rows:
            msg_id = int(row["id"])
            if msg_id > max_seen:
                max_seen = msg_id
            if row["role"] != "assistant":
                continue
            if int(row["comp"]) != 0:
                continue
            tc = str(row["tool_calls"] or "").strip()
            if tc and tc != "[]":
                continue
            content = str(row["content"] or "").strip()
            if not content:
                continue

            # Determine trigger origin from the most recent `user` row in this session before this reply
            trigger_row = conn.execute(
                """
                SELECT display_kind, content
                FROM messages
                WHERE session_id = ? AND id < ? AND role = 'user'
                ORDER BY id DESC
                LIMIT 1
                """,
                (row["session_id"], msg_id),
            ).fetchone()

            is_voice_turn = False
            is_manual_human_turn = False
            if trigger_row is not None:
                dk = trigger_row["display_kind"]
                u_content = str(trigger_row["content"] or "")
                if u_content.lstrip().startswith("[音声チャット"):
                    is_voice_turn = True
                elif dk is None or str(dk).strip() == "":
                    is_manual_human_turn = True

            # Skip Android voice-live turns (already displayed & spoken live on Android)
            if is_voice_turn:
                continue
            if is_manual_human_turn and not forward_pc_replies:
                continue

            results.append(
                {
                    "message_id": msg_id,
                    "session_id": str(row["session_id"] or ""),
                    "text": content,
                    "timestamp": float(row["timestamp"] or 0.0),
                    "trigger_kind": str(trigger_row["display_kind"]) if (trigger_row and trigger_row["display_kind"]) else "user",
                }
            )
        return max_seen, results
    finally:
        conn.close()


def get_current_bot_chat_high_water(db_path: Path) -> int:
    if not db_path.is_file():
        return 0
    conn = _open_readonly_sqlite(db_path)
    try:
        row = conn.execute(
            """
            SELECT COALESCE(MAX(m.id), 0) AS max_id
            FROM messages m
            JOIN sessions s ON m.session_id = s.id
            WHERE s.title = ?
            """,
            (BOT_CHAT_TITLE,),
        ).fetchone()
        return int(row["max_id"]) if row is not None else 0
    finally:
        conn.close()


class HermesStateDbWatcher:
    """
    Zero-auth read-only SQLite WAL watcher for local Hermes deployments (`HERMES_HOME`).
    Monitors subscribed profiles' `Bot Chat` sessions and publishes finalized assistant messages
    to [NodeHub] without requiring expiring OIDC tokens.
    """

    def __init__(self, config: BridgeConfig, hub: NodeHub) -> None:
        self.config = config
        self.hub = hub
        self._hermes_home = config.hermes_home
        self._desired_profiles: list[str] = [normalize_profile(p) for p in config.subscribed_profiles]
        self._high_water_by_profile: dict[str, int] = {}
        self._task: Optional[asyncio.Task[None]] = None
        self._stop_event = asyncio.Event()

    @property
    def is_enabled(self) -> bool:
        return bool(self._hermes_home) and os.path.isdir(os.path.expanduser(self._hermes_home))

    def start(self) -> None:
        if not self.is_enabled:
            return
        if self._task is None or self._task.done():
            self._stop_event.clear()
            self._task = asyncio.create_task(self._poll_loop())
            logger.info("Started HermesStateDbWatcher on %s (profiles=%s)", self._hermes_home, self._desired_profiles)

    async def stop(self) -> None:
        self._stop_event.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def update_subscriptions(self, profiles: list[str]) -> None:
        self._desired_profiles = [normalize_profile(p) for p in profiles]

    def fetch_live_history(self, profile: Optional[str], limit: int = 5) -> list[dict[str, Any]]:
        if not self.is_enabled:
            return []
        target_profile = normalize_profile(profile) if profile is not None else (
            self._desired_profiles[0] if self._desired_profiles else ""
        )
        db_path = resolve_state_db_path(self._hermes_home, target_profile)
        label = resolve_profile_display_name(self._hermes_home, target_profile)
        try:
            return query_latest_bot_chat_messages(
                db_path,
                profile=target_profile,
                profile_label=label,
                limit=limit,
                summary_max_chars=self.config.summary_max_chars,
            )
        except Exception as exc:
            logger.warning("Failed reading live Bot Chat history for profile=%s: %s", target_profile or "default", exc)
            return []

    async def _poll_loop(self) -> None:
        interval = max(0.5, self.config.state_db_poll_interval_seconds)
        while not self._stop_event.is_set():
            profiles = list(self._desired_profiles)
            for prof in profiles:
                try:
                    await self._poll_profile(prof)
                except Exception as exc:
                    logger.warning("State DB poll error for profile=%s: %s", prof or "default", exc)
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=interval)
            except asyncio.TimeoutError:
                pass

    async def _poll_profile(self, profile: str) -> None:
        db_path = resolve_state_db_path(self._hermes_home, profile)
        if not db_path.is_file():
            return

        if profile not in self._high_water_by_profile:
            # Initialize high-water mark so old historical messages aren't spammed on boot
            hw = await asyncio.to_thread(get_current_bot_chat_high_water, db_path)
            self._high_water_by_profile[profile] = hw
            logger.info("Initialized Bot Chat watcher for profile=%s at message_id=%d", profile or "default", hw)
            return

        prev_hw = self._high_water_by_profile[profile]
        new_hw, messages = await asyncio.to_thread(
            poll_new_bot_chat_messages,
            db_path,
            after_message_id=prev_hw,
            forward_pc_replies=self.config.forward_pc_replies,
        )
        self._high_water_by_profile[profile] = new_hw

        if not messages:
            return

        label = resolve_profile_display_name(self._hermes_home, profile)
        for msg in messages:
            session_id = msg["session_id"]
            if self.hub.was_recently_explicitly_notified(profile, session_id):
                logger.debug("Skipping mirrored DB message_id=%d (already sent via mobile_notify)", msg["message_id"])
                continue
            await self.hub.publish_notification(
                body=msg["text"],
                profile=profile,
                profile_label=label,
                session_id=session_id,
                source="bot_chat",
                title=label,
                explicit_tool_call=False,
            )
