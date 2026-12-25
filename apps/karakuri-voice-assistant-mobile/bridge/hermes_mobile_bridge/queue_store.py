from __future__ import annotations

import json
import sqlite3
import threading
from typing import Any, Optional

from .protocol import normalize_profile, now_ms


class EventQueueStore:
    """SQLite-backed durable outbox and recent Bot Chat history store with TTL & ack tracking."""

    def __init__(self, db_path: str = "companion_bridge.db") -> None:
        self._db_path = db_path
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS notifications (
                    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    profile TEXT NOT NULL,
                    profile_label TEXT NOT NULL,
                    session_id TEXT NOT NULL,
                    source TEXT NOT NULL,
                    title TEXT NOT NULL,
                    body TEXT NOT NULL,
                    spoken_text TEXT NOT NULL,
                    truncated INTEGER NOT NULL DEFAULT 0,
                    priority TEXT NOT NULL DEFAULT 'normal',
                    channels_json TEXT NOT NULL,
                    reply_window_sec INTEGER NOT NULL DEFAULT 25,
                    expect_reply INTEGER NOT NULL DEFAULT 0,
                    created_at_ms INTEGER NOT NULL,
                    expires_at_ms INTEGER NOT NULL,
                    acked INTEGER NOT NULL DEFAULT 0
                )
                """
            )
            self._conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_notifications_acked_expires ON notifications(acked, expires_at_ms)"
            )
            self._conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_notifications_profile_created ON notifications(profile, created_at_ms)"
            )
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS cached_tools (
                    name TEXT PRIMARY KEY,
                    spec_json TEXT NOT NULL,
                    updated_at_ms INTEGER NOT NULL
                )
                """
            )
            self._conn.commit()

    def enqueue_notification(
        self,
        *,
        profile: str,
        profile_label: str,
        session_id: str,
        source: str,
        title: str,
        body: str,
        spoken_text: str,
        truncated: bool,
        priority: str,
        channels: list[str],
        reply_window_sec: int,
        expect_reply: bool,
        ttl_sec: int,
        created_at_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        ts = created_at_ms if created_at_ms is not None else now_ms()
        expires_at = ts + max(1, ttl_sec) * 1000
        norm_profile = normalize_profile(profile)
        label = (profile_label or "").strip() or norm_profile or "メイン"
        channels_json = json.dumps(channels, ensure_ascii=False)

        with self._lock:
            cur = self._conn.execute(
                """
                INSERT INTO notifications (
                    profile, profile_label, session_id, source, title, body, spoken_text,
                    truncated, priority, channels_json, reply_window_sec, expect_reply,
                    created_at_ms, expires_at_ms, acked
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
                """,
                (
                    norm_profile,
                    label,
                    session_id or "",
                    source or "bot_chat",
                    title or label,
                    body,
                    spoken_text,
                    1 if truncated else 0,
                    priority or "normal",
                    channels_json,
                    max(0, reply_window_sec),
                    1 if expect_reply else 0,
                    ts,
                    expires_at,
                ),
            )
            self._conn.commit()
            event_id = int(cur.lastrowid)

        return {
            "event_id": event_id,
            "profile": norm_profile,
            "profile_label": label,
            "session_id": session_id or "",
            "source": source or "bot_chat",
            "title": title or label,
            "body": body,
            "spoken_text": spoken_text,
            "truncated": bool(truncated),
            "priority": priority or "normal",
            "channels": list(channels),
            "reply_window_sec": max(0, reply_window_sec),
            "expect_reply": bool(expect_reply),
            "created_at_ms": ts,
            "expires_at_ms": expires_at,
        }

    def get_unacked_events(
        self,
        *,
        after_event_id: int = 0,
        profiles: Optional[list[str]] = None,
        current_time_ms: Optional[int] = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        ts = current_time_ms if current_time_ms is not None else now_ms()
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM notifications
                WHERE event_id > ? AND acked = 0 AND expires_at_ms > ?
                ORDER BY event_id ASC
                LIMIT ?
                """,
                (after_event_id, ts, limit),
            ).fetchall()

        allowed = {normalize_profile(p) for p in profiles} if profiles is not None else None
        out: list[dict[str, Any]] = []
        for row in rows:
            item = self._row_to_dict(row)
            if allowed is not None and len(allowed) > 0 and item["profile"] not in allowed:
                continue
            out.append(item)
        return out

    def mark_acked(self, event_id: int) -> None:
        with self._lock:
            self._conn.execute("UPDATE notifications SET acked = 1 WHERE event_id <= ?", (event_id,))
            self._conn.commit()

    def get_recent_history(
        self,
        *,
        profile: Optional[str] = None,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        with self._lock:
            if profile is not None:
                norm = normalize_profile(profile)
                rows = self._conn.execute(
                    """
                    SELECT * FROM notifications
                    WHERE profile = ?
                    ORDER BY event_id DESC
                    LIMIT ?
                    """,
                    (norm, limit),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    """
                    SELECT * FROM notifications
                    ORDER BY event_id DESC
                    LIMIT ?
                    """,
                    (limit,),
                ).fetchall()
        return [self._row_to_dict(r) for r in rows]

    def replace_cached_tools(self, tools: list[dict[str, Any]]) -> None:
        ts = now_ms()
        with self._lock:
            self._conn.execute("DELETE FROM cached_tools")
            for item in tools:
                name = str(item.get("name") or "").strip()
                if not name:
                    continue
                self._conn.execute(
                    """
                    INSERT INTO cached_tools(name, spec_json, updated_at_ms)
                    VALUES (?, ?, ?)
                    ON CONFLICT(name) DO UPDATE SET spec_json = excluded.spec_json, updated_at_ms = excluded.updated_at_ms
                    """,
                    (name, json.dumps(item, ensure_ascii=False), ts),
                )
            self._conn.commit()

    def load_cached_tools(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT spec_json FROM cached_tools ORDER BY name ASC").fetchall()
        out: list[dict[str, Any]] = []
        for r in rows:
            try:
                parsed = json.loads(str(r["spec_json"]))
                if isinstance(parsed, dict) and parsed.get("name"):
                    out.append(parsed)
            except Exception:
                pass
        return out

    def prune_old(self, keep_latest: int = 200) -> int:
        with self._lock:
            cur = self._conn.execute(
                """
                DELETE FROM notifications
                WHERE event_id NOT IN (
                    SELECT event_id FROM notifications ORDER BY event_id DESC LIMIT ?
                )
                """,
                (keep_latest,),
            )
            self._conn.commit()
            return cur.rowcount

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    @staticmethod
    def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
        channels = json.loads(row["channels_json"]) if row["channels_json"] else []
        return {
            "event_id": int(row["event_id"]),
            "profile": row["profile"],
            "profile_label": row["profile_label"],
            "session_id": row["session_id"],
            "source": row["source"],
            "title": row["title"],
            "body": row["body"],
            "spoken_text": row["spoken_text"],
            "truncated": bool(row["truncated"]),
            "priority": row["priority"],
            "channels": channels,
            "reply_window_sec": int(row["reply_window_sec"]),
            "expect_reply": bool(row["expect_reply"]),
            "created_at_ms": int(row["created_at_ms"]),
            "expires_at_ms": int(row["expires_at_ms"]),
        }
