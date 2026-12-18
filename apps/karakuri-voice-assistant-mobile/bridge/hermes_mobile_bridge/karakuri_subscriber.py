from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
import urllib.parse
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

from .config import BridgeConfig
from .hub import NodeHub
from .protocol import normalize_profile, truncate_for_speech

logger = logging.getLogger(__name__)


@dataclass
class ActiveKarakuriRun:
    run_id: str
    session_id: str
    agent_id: str
    is_voice: bool
    is_manual_user: bool
    latest_text: str = ""


class KarakuriBotEventFilter:
    """
    Pure event filter for Karakuri's `GET /v1/events` SSE stream (`ServerEvent`):
    - Tracks `run.started` to determine whether a run was initiated by:
      * voice call (`userMessage.meta.voice == True`) -> ALWAYS suppressed (heard live!)
      * manual Web/PC user (`author` omitted or `author.type == "user"`) -> suppressed unless `forward_pc_replies=True`
      * autonomous Bot trigger (`author.type in ("event", "agent", "channel")`) -> forwarded on completion!
    - Accumulates assistant `message.completed` text (ignoring tool-only messages) and emits once on `run.completed`.
    - Emits urgent notification on `approval.requested` so mobile/Even G2 alerts the user.
    """

    def __init__(self, forward_pc_replies: bool = False) -> None:
        self.forward_pc_replies = forward_pc_replies
        self._runs: dict[str, ActiveKarakuriRun] = {}

    def observe_server_event(
        self,
        server_event: dict[str, Any],
        *,
        bot_names: dict[str, str],
        subscribed_bots: Optional[set[str]] = None,
    ) -> Optional[dict[str, Any]]:
        agent_id = str(server_event.get("agentId") or "").strip()
        session_id = str(server_event.get("sessionId") or "").strip()
        ev = server_event.get("event")
        if not agent_id or not isinstance(ev, dict):
            return None

        # Only mirror registered Bots (ignore topic chat agent unless explicitly subscribed)
        if agent_id not in bot_names:
            return None
        if subscribed_bots and agent_id not in subscribed_bots:
            return None

        ev_type = str(ev.get("type") or "")
        bot_label = bot_names.get(agent_id, agent_id)

        if ev_type == "approval.requested":
            approval = ev.get("approval") if isinstance(ev.get("approval"), dict) else {}
            tool = str(approval.get("tool") or "ツール")
            apr_session = str(approval.get("sessionId") or session_id)
            return {
                "profile": agent_id,
                "profile_label": bot_label,
                "session_id": apr_session,
                "title": f"{bot_label}（承認待ち）",
                "text": f"「{tool}」の実行承認を待っています。",
                "priority": "urgent",
                "source": "karakuri_approval",
            }

        run_id = str(ev.get("runId") or "")
        if not run_id:
            return None

        if ev_type == "run.started":
            user_msg = ev.get("userMessage") if isinstance(ev.get("userMessage"), dict) else {}
            meta = user_msg.get("meta") if isinstance(user_msg.get("meta"), dict) else {}
            author = user_msg.get("author") if isinstance(user_msg.get("author"), dict) else None
            author_type = str(author.get("type") or "user") if author else "user"
            is_voice = bool(meta.get("voice"))
            is_manual_user = (author_type == "user") and not is_voice
            self._runs[run_id] = ActiveKarakuriRun(
                run_id=run_id,
                session_id=session_id or str(ev.get("sessionId") or ""),
                agent_id=agent_id,
                is_voice=is_voice,
                is_manual_user=is_manual_user,
            )
            return None

        run = self._runs.get(run_id)
        if ev_type == "message.completed":
            msg = ev.get("message") if isinstance(ev.get("message"), dict) else {}
            if msg.get("role") == "assistant":
                parts = msg.get("parts") if isinstance(msg.get("parts"), list) else []
                texts = [
                    str(p.get("text") or "").strip()
                    for p in parts
                    if isinstance(p, dict) and p.get("type") == "text" and str(p.get("text") or "").strip()
                ]
                if texts:
                    if run is None:
                        # Connected mid-run: assume autonomous if unknown
                        run = ActiveKarakuriRun(
                            run_id=run_id,
                            session_id=session_id,
                            agent_id=agent_id,
                            is_voice=False,
                            is_manual_user=False,
                        )
                        self._runs[run_id] = run
                    run.latest_text = "\n\n".join(texts)
            return None

        if ev_type == "run.failed":
            self._runs.pop(run_id, None)
            return None

        if ev_type == "run.completed":
            finished = self._runs.pop(run_id, None)
            if finished is None or not finished.latest_text.strip():
                return None
            if finished.is_voice:
                return None
            if finished.is_manual_user and not self.forward_pc_replies:
                return None
            return {
                "profile": agent_id,
                "profile_label": bot_label,
                "session_id": finished.session_id,
                "title": bot_label,
                "text": finished.latest_text.strip(),
                "priority": "normal",
                "source": "bot_chat",
            }

        return None


def query_karakuri_sqlite_latest_messages(
    db_path: Path,
    *,
    bot_id: Optional[str] = None,
    limit: int = 5,
    summary_max_chars: int = 150,
) -> list[dict[str, Any]]:
    """Optional zero-HTTP read-only SQLite fallback against `~/.karakuri/karakuri.db`."""
    if not db_path.is_file():
        return []
    encoded = urllib.parse.quote(str(db_path))
    conn = sqlite3.connect(f"file:{encoded}?mode=ro", uri=True, timeout=2.0)
    conn.row_factory = sqlite3.Row
    try:
        agent_rows = conn.execute("SELECT id, doc FROM agents").fetchall()
        bots: dict[str, str] = {}
        for r in agent_rows:
            try:
                doc = json.loads(str(r["doc"]))
                if doc.get("kind") == "bot":
                    bots[str(r["id"])] = str(doc.get("name") or r["id"])
            except Exception:
                pass

        target_bot = normalize_profile(bot_id)
        if not target_bot:
            s_row = conn.execute("SELECT doc FROM settings WHERE id = 'global'").fetchone()
            if s_row:
                try:
                    target_bot = str(json.loads(str(s_row["doc"])).get("mainBotId") or "")
                except Exception:
                    pass
        if not target_bot and bots:
            target_bot = next(iter(bots.keys()))
        if not target_bot:
            return []

        sess_rows = conn.execute("SELECT id, doc FROM sessions").fetchall()
        bot_session_id = ""
        for sr in sess_rows:
            try:
                sdoc = json.loads(str(sr["doc"]))
                if sdoc.get("kind") == "bot" and sdoc.get("agentId") == target_bot:
                    bot_session_id = str(sr["id"])
                    break
            except Exception:
                pass
        if not bot_session_id:
            return []

        msg_rows = conn.execute(
            "SELECT seq, doc FROM messages WHERE session_id = ? ORDER BY seq DESC LIMIT ?",
            (bot_session_id, max(10, limit * 4)),
        ).fetchall()
    finally:
        conn.close()

    label = bots.get(target_bot, target_bot)
    items: list[dict[str, Any]] = []
    for mr in msg_rows:
        try:
            mdoc = json.loads(str(mr["doc"]))
        except Exception:
            continue
        if mdoc.get("role") != "assistant":
            continue
        meta = mdoc.get("meta") if isinstance(mdoc.get("meta"), dict) else {}
        if meta.get("call"):
            continue
        parts = mdoc.get("parts") if isinstance(mdoc.get("parts"), list) else []
        texts = [
            str(p.get("text") or "").strip()
            for p in parts
            if isinstance(p, dict) and p.get("type") == "text" and str(p.get("text") or "").strip()
        ]
        if not texts:
            continue
        body = "\n\n".join(texts)
        spoken, truncated = truncate_for_speech(body, summary_max_chars)
        items.append(
            {
                "event_id": int(mr["seq"]),
                "profile": target_bot,
                "profile_label": label,
                "session_id": bot_session_id,
                "source": "karakuri_db",
                "title": label,
                "body": body,
                "spoken_text": spoken,
                "truncated": truncated,
                "priority": "normal",
                "channels": ["android_notification", "even_g2", "earphone_tts"],
                "reply_window_sec": 25,
                "expect_reply": False,
                "created_at_ms": 0,
            }
        )
        if len(items) >= limit:
            break
    return items


class KarakuriEventSubscriber:
    """Subscribes to Karakuri's `GET /v1/events` SSE stream and routes direct replies via `POST /v1/bots/:id/chat/messages`."""

    def __init__(self, config: BridgeConfig, hub: NodeHub) -> None:
        self.config = config
        self.hub = hub
        self.event_filter = KarakuriBotEventFilter(forward_pc_replies=config.forward_pc_replies)
        self._desired_profiles: list[str] = [normalize_profile(p) for p in config.subscribed_profiles]
        self._bot_names: dict[str, str] = {}
        self._main_bot_id: str = ""
        self._task: Optional[asyncio.Task[None]] = None
        self._stop_event = asyncio.Event()

    @property
    def is_enabled(self) -> bool:
        return bool(self.config.karakuri_base_url)

    def start(self) -> None:
        if not self.is_enabled:
            return
        if self._task is None or self._task.done():
            self._stop_event.clear()
            self._task = asyncio.create_task(self._run_loop())
            logger.info("Started KarakuriEventSubscriber on %s", self.config.karakuri_base_url)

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

    def _auth_headers(self) -> dict[str, str]:
        headers: dict[str, str] = {"Accept": "application/json"}
        token = self.config.karakuri_api_token or self.config.hermes_bearer_token
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if self.config.hermes_cf_client_id and self.config.hermes_cf_client_secret:
            headers["CF-Access-Client-Id"] = self.config.hermes_cf_client_id
            headers["CF-Access-Client-Secret"] = self.config.hermes_cf_client_secret
        return headers

    def _resolve_target_bot_id(self, profile: str) -> str:
        norm = normalize_profile(profile)
        if norm and norm in self._bot_names:
            return norm
        if not norm and self._main_bot_id:
            return self._main_bot_id
        if norm:
            return norm
        return next(iter(self._bot_names.keys()), "")

    def _subscribed_bot_set(self) -> Optional[set[str]]:
        if not self._desired_profiles:
            return None
        resolved: set[str] = set()
        for p in self._desired_profiles:
            if not p:
                if self._main_bot_id:
                    resolved.add(self._main_bot_id)
            else:
                resolved.add(p)
        return resolved if resolved else None

    async def submit_reply(self, profile: str, _session_id: str, text: str) -> bool:
        if not self.is_enabled or not text.strip():
            return False
        import httpx

        bot_id = self._resolve_target_bot_id(profile)
        if not bot_id:
            await self._refresh_bots()
            bot_id = self._resolve_target_bot_id(profile)
        if not bot_id:
            return False
        url = f"{self.config.karakuri_base_url}/v1/bots/{urllib.parse.quote(bot_id)}/chat/messages"
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                res = await client.post(
                    url,
                    headers={**self._auth_headers(), "Content-Type": "application/json"},
                    json={"text": text.strip()},
                )
                return res.status_code in (200, 201, 202)
        except Exception as exc:
            logger.warning("Failed to submit notification reply to Karakuri bot=%s: %s", bot_id, exc)
            return False

    def fetch_live_history(self, profile: Optional[str], limit: int = 5) -> list[dict[str, Any]]:
        if self.config.karakuri_db_path:
            db_file = Path(self.config.karakuri_db_path).expanduser()
            items = query_karakuri_sqlite_latest_messages(
                db_file,
                bot_id=profile,
                limit=limit,
                summary_max_chars=self.config.summary_max_chars,
            )
            if items:
                return items
        return []

    async def _refresh_bots(self) -> None:
        import httpx

        headers = self._auth_headers()
        async with httpx.AsyncClient(timeout=10.0) as client:
            bots_res, settings_res = await asyncio.gather(
                client.get(f"{self.config.karakuri_base_url}/v1/bots", headers=headers),
                client.get(f"{self.config.karakuri_base_url}/v1/settings", headers=headers),
            )
            bots_res.raise_for_status()
            bots_list = bots_res.json()
            if isinstance(bots_list, list):
                self._bot_names = {
                    str(b.get("id")): str(b.get("name") or b.get("id"))
                    for b in bots_list
                    if isinstance(b, dict) and b.get("id")
                }
            if settings_res.status_code == 200:
                s_json = settings_res.json()
                if isinstance(s_json, dict):
                    self._main_bot_id = str(s_json.get("mainBotId") or "")

    async def _run_loop(self) -> None:
        backoff = 3.0
        while not self._stop_event.is_set():
            try:
                await self._refresh_bots()
                await self._listen_sse()
                backoff = 3.0
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Karakuri SSE subscriber disconnected (%s); retrying in %.0fs", exc, backoff)
                try:
                    await asyncio.wait_for(self._stop_event.wait(), timeout=backoff)
                except asyncio.TimeoutError:
                    pass
                backoff = min(backoff * 2.0, 60.0)

    async def _listen_sse(self) -> None:
        import httpx

        headers = {**self._auth_headers(), "Accept": "text/event-stream"}
        url = f"{self.config.karakuri_base_url}/v1/events"
        timeout = httpx.Timeout(connect=10.0, read=45.0, write=10.0, pool=10.0)
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream("GET", url, headers=headers) as res:
                res.raise_for_status()
                data_lines: list[str] = []
                async for line in res.aiter_lines():
                    if self._stop_event.is_set():
                        break
                    if line == "":
                        if data_lines:
                            raw_json = "\n".join(data_lines)
                            data_lines.clear()
                            await self._handle_sse_data(raw_json)
                        continue
                    if line.startswith(":"):
                        continue
                    if line.startswith("data:"):
                        data_lines.append(line[5:].lstrip())

    async def _handle_sse_data(self, raw_json: str) -> None:
        try:
            payload = json.loads(raw_json)
        except json.JSONDecodeError:
            return
        if not isinstance(payload, dict) or "event" not in payload:
            # Initial `{}` ready frame: refresh bot list
            await self._refresh_bots()
            return

        agent_id = str(payload.get("agentId") or "")
        if agent_id and agent_id not in self._bot_names:
            try:
                await self._refresh_bots()
            except Exception:
                pass

        matched = self.event_filter.observe_server_event(
            payload,
            bot_names=self._bot_names,
            subscribed_bots=self._subscribed_bot_set(),
        )
        if matched is None:
            return

        if self.hub.was_recently_explicitly_notified(matched["profile"], matched["session_id"]):
            logger.debug("Skipping mirrored Karakuri Bot completion (already sent via mobile_notify)")
            return

        await self.hub.publish_notification(
            body=matched["text"],
            profile=matched["profile"],
            profile_label=matched["profile_label"],
            session_id=matched["session_id"],
            source=matched["source"],
            title=matched["title"],
            priority=matched["priority"],
            explicit_tool_call=False,
        )
