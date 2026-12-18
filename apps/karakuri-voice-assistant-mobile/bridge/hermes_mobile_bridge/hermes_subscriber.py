from __future__ import annotations

import asyncio
import json
import logging
import urllib.parse
from dataclasses import dataclass
from typing import Any, Optional

from .config import BridgeConfig
from .hub import NodeHub
from .protocol import build_rpc_request, normalize_profile

logger = logging.getLogger(__name__)

BOT_CHAT_TITLE = "Bot Chat"


@dataclass
class SubscribedSession:
    profile: str
    profile_label: str
    runtime_session_id: str
    stored_session_id: str = ""


class BotChatEventFilter:
    """
    Pure event filter matching the agreed design:
    - Forwards ONLY finalized `message.complete` events from subscribed Bot Chat sessions.
    - Ignores `reasoning.*`, `tool.*`, `status.update`, `message.delta`, `message.interim`.
    - Suppresses turns explicitly notified via `mobile_notify` in the same turn.
    - Optionally suppresses PC/Web user-initiated replies when `forward_pc_replies` is False.
    """

    def __init__(self, forward_pc_replies: bool = False) -> None:
        self.forward_pc_replies = forward_pc_replies
        self._user_initiated_sessions: set[str] = set()

    def observe_event(
        self,
        *,
        event_type: str,
        session_id: str,
        payload: dict[str, Any],
        session_lookup: dict[str, SubscribedSession],
    ) -> Optional[dict[str, Any]]:
        session = session_lookup.get(session_id)
        if session is None:
            return None

        if event_type in ("prompt.submitted", "user.message", "message.user"):
            surface = str(payload.get("surface") or "")
            # Voice-live turns are already handled live on Android; external user turns mark PC/Web chat
            if surface != "" or payload.get("role") == "user" or event_type == "prompt.submitted":
                self._user_initiated_sessions.add(session_id)
            return None

        if event_type == "message.start":
            trigger = str(payload.get("trigger") or payload.get("source") or "").lower()
            if trigger in ("user", "gui", "desktop", "web", "voice-live"):
                self._user_initiated_sessions.add(session_id)
            return None

        if event_type != "message.complete":
            # Deliberately drop reasoning.delta, tool.start, tool.complete, status.update, message.delta, etc.
            return None

        was_user_initiated = session_id in self._user_initiated_sessions
        self._user_initiated_sessions.discard(session_id)

        if str(payload.get("status") or "") == "error":
            return None

        if was_user_initiated and not self.forward_pc_replies:
            return None

        text = str(payload.get("text") or payload.get("rendered") or "").strip()
        if not text:
            return None

        return {
            "profile": session.profile,
            "profile_label": session.profile_label,
            "session_id": session.runtime_session_id,
            "text": text,
        }


class HermesBotChatSubscriber:
    """Maintains a persistent Hermes Gateway WebSocket to mirror subscribed Bot Chat completions."""

    def __init__(self, config: BridgeConfig, hub: NodeHub) -> None:
        self.config = config
        self.hub = hub
        self.event_filter = BotChatEventFilter(forward_pc_replies=config.forward_pc_replies)
        self._desired_profiles: list[str] = list(config.subscribed_profiles)
        self._sessions_by_id: dict[str, SubscribedSession] = {}
        self._sessions_by_profile: dict[str, SubscribedSession] = {}
        self._task: Optional[asyncio.Task[None]] = None
        self._ws: Any = None
        self._rpc_id = 1
        self._pending_rpc: dict[int, asyncio.Future[Any]] = {}
        self._ready_event = asyncio.Event()
        self._stop_event = asyncio.Event()
        self._sync_event = asyncio.Event()

    def start(self) -> None:
        if not self.config.hermes_base_url:
            logger.info("HERMES_BASE_URL not configured; Bot Chat auto-mirror disabled (MCP & /v1/notify still active)")
            return
        if self._task is None or self._task.done():
            self._stop_event.clear()
            self._task = asyncio.create_task(self._run_loop())

    async def stop(self) -> None:
        self._stop_event.set()
        self._sync_event.set()
        if self._ws is not None:
            try:
                await self._ws.close()
            except Exception:
                pass
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def update_subscriptions(self, profiles: list[str]) -> None:
        self._desired_profiles = [normalize_profile(p) for p in profiles]
        self._sync_event.set()

    async def submit_reply(self, profile: str, session_id: str, text: str) -> bool:
        """Forwards a direct text reply from the Android notification shade back into Hermes Bot Chat."""
        if self._ws is None:
            return False
        norm = normalize_profile(profile)
        target_session = session_id
        if not target_session and norm in self._sessions_by_profile:
            target_session = self._sessions_by_profile[norm].runtime_session_id
        if not target_session:
            return False
        params: dict[str, Any] = {
            "session_id": target_session,
            "text": text,
            "queued": False,
            "surface": "mobile-notification-reply",
        }
        if norm:
            params["profile"] = norm
        try:
            await self._send_rpc("prompt.submit", params, timeout=20.0)
            return True
        except Exception as exc:
            logger.warning("Failed to submit notification reply to Hermes: %s", exc)
            return False

    async def _run_loop(self) -> None:
        backoff = 3.0
        while not self._stop_event.is_set():
            try:
                await self._connect_and_listen()
                backoff = 3.0
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Hermes subscriber disconnected (%s); retrying in %.0fs", exc, backoff)
                self._ws = None
                self._sessions_by_id.clear()
                self._sessions_by_profile.clear()
                self._fail_pending(exc)
                try:
                    await asyncio.wait_for(self._stop_event.wait(), timeout=backoff)
                except asyncio.TimeoutError:
                    pass
                backoff = min(backoff * 2.0, 60.0)

    async def _connect_and_listen(self) -> None:
        import httpx
        import websockets

        headers = self._build_auth_headers()
        ws_url = await self._resolve_ws_url(httpx, headers)
        self._ready_event.clear()

        async with websockets.connect(
            ws_url,
            additional_headers=headers,
            ping_interval=20,
            ping_timeout=20,
            max_size=4 * 1024 * 1024,
        ) as ws:
            self._ws = ws
            reader = asyncio.create_task(self._reader_loop(ws))
            syncer = asyncio.create_task(self._sync_loop())
            try:
                await asyncio.wait_for(self._ready_event.wait(), timeout=15.0)
                self._sync_event.set()
                await reader
            finally:
                syncer.cancel()
                reader.cancel()
                self._ws = None

    async def _reader_loop(self, ws: Any) -> None:
        async for raw in ws:
            if not isinstance(raw, str):
                continue
            try:
                frame = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if not isinstance(frame, dict):
                continue

            method = frame.get("method")
            req_id = frame.get("id")

            if method is None and req_id is not None:
                fut = self._pending_rpc.pop(int(req_id), None)
                if fut is not None and not fut.done():
                    if frame.get("error"):
                        fut.set_exception(RuntimeError(str(frame["error"])))
                    else:
                        fut.set_result(frame.get("result"))
                continue

            if method == "event" and req_id is None:
                params = frame.get("params") or {}
                ev_type = str(params.get("type") or "")
                session_id = str(params.get("session_id") or "")
                payload = params.get("payload") if isinstance(params.get("payload"), dict) else {}

                if ev_type == "gateway.ready":
                    self._ready_event.set()
                    continue

                matched = self.event_filter.observe_event(
                    event_type=ev_type,
                    session_id=session_id,
                    payload=payload,
                    session_lookup=self._sessions_by_id,
                )
                if matched is not None:
                    if self.hub.was_recently_explicitly_notified(matched["profile"], matched["session_id"]):
                        logger.debug("Skipping mirrored Bot Chat completion (already sent via mobile_notify)")
                        continue
                    await self.hub.publish_notification(
                        body=matched["text"],
                        profile=matched["profile"],
                        profile_label=matched["profile_label"],
                        session_id=matched["session_id"],
                        source="bot_chat",
                        title=matched["profile_label"],
                        explicit_tool_call=False,
                    )

    async def _sync_loop(self) -> None:
        while not self._stop_event.is_set():
            await self._sync_event.wait()
            self._sync_event.clear()
            if self._ws is None:
                continue
            targets = list(self._desired_profiles)
            if not targets:
                continue
            await self._subscribe_profiles(targets)

    async def _subscribe_profiles(self, profiles: list[str]) -> None:
        try:
            profiles_res = await self._send_rpc("profiles.list", {"include_sessions": True}, timeout=15.0)
        except Exception as exc:
            logger.warning("Failed to list Hermes profiles: %s", exc)
            return

        profile_rows = (profiles_res or {}).get("profiles") or []
        for target in profiles:
            norm = normalize_profile(target)
            if norm in self._sessions_by_profile:
                continue
            matched_row = None
            for row in profile_rows:
                if not isinstance(row, dict):
                    continue
                name = str(row.get("name") or "")
                is_default = bool(row.get("is_default", False))
                if (norm == "" and (is_default or name == "default")) or name == norm:
                    matched_row = row
                    break
            if matched_row is None:
                continue

            label = str(matched_row.get("display_name") or matched_row.get("name") or norm or "メイン")
            canonical = matched_row.get("canonical_session") or {}
            bot_chat_id = str(canonical.get("resolved_id") or canonical.get("id") or "")
            if not bot_chat_id:
                try:
                    list_res = await self._send_rpc(
                        "session.list",
                        {"title": BOT_CHAT_TITLE, "include_hidden": True, "profile": norm or "default"},
                        timeout=15.0,
                    )
                    for row in (list_res or {}).get("sessions") or []:
                        if isinstance(row, dict) and row.get("title") == BOT_CHAT_TITLE:
                            bot_chat_id = str(row.get("resolved_id") or row.get("id") or "")
                            if bot_chat_id:
                                break
                except Exception:
                    pass

            if not bot_chat_id:
                continue

            resume_params: dict[str, Any] = {
                "session_id": bot_chat_id,
                "source": "desktop",
                "omit_messages": True,
                "defer_history": True,
            }
            if norm:
                resume_params["profile"] = norm
            try:
                resumed = await self._send_rpc("session.resume", resume_params, timeout=20.0)
                runtime_id = str((resumed or {}).get("session_id") or bot_chat_id)
                stored_id = str((resumed or {}).get("stored_session_id") or bot_chat_id)
                sub = SubscribedSession(
                    profile=norm,
                    profile_label=label,
                    runtime_session_id=runtime_id,
                    stored_session_id=stored_id,
                )
                self._sessions_by_id[runtime_id] = sub
                if stored_id:
                    self._sessions_by_id[stored_id] = sub
                self._sessions_by_profile[norm] = sub
                logger.info("Subscribed to Hermes Bot Chat: profile=%s session=%s", norm or "default", runtime_id)
            except Exception as exc:
                logger.warning("Failed to resume Bot Chat for profile=%s: %s", norm or "default", exc)

    async def _send_rpc(self, method: str, params: dict[str, Any], timeout: float = 15.0) -> Any:
        if self._ws is None:
            raise RuntimeError("Hermes WS not connected")
        req_id = self._rpc_id
        self._rpc_id += 1
        fut: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self._pending_rpc[req_id] = fut
        await self._ws.send(build_rpc_request(req_id, method, params))
        try:
            return await asyncio.wait_for(fut, timeout=timeout)
        finally:
            self._pending_rpc.pop(req_id, None)

    def _build_auth_headers(self) -> dict[str, str]:
        headers: dict[str, str] = {"Accept": "application/json"}
        if self.config.hermes_cf_client_id and self.config.hermes_cf_client_secret:
            headers["CF-Access-Client-Id"] = self.config.hermes_cf_client_id
            headers["CF-Access-Client-Secret"] = self.config.hermes_cf_client_secret
        if self.config.hermes_bearer_token:
            headers["Authorization"] = f"Bearer {self.config.hermes_bearer_token}"
        if self.config.hermes_session_token:
            headers["X-Hermes-Session-Token"] = self.config.hermes_session_token
        return headers

    async def _resolve_ws_url(self, httpx_mod: Any, headers: dict[str, str]) -> str:
        base = self.config.hermes_base_url.rstrip("/")
        ws_base = base.replace("https://", "wss://", 1).replace("http://", "ws://", 1)
        async with httpx_mod.AsyncClient(timeout=15.0, follow_redirects=False) as client:
            res = await client.post(f"{base}/api/auth/ws-ticket", headers=headers)
            if res.status_code == 200:
                ticket = (res.json() or {}).get("ticket")
                if ticket:
                    return f"{ws_base}/api/ws?ticket={urllib.parse.quote(str(ticket), safe='')}"
        if self.config.hermes_session_token:
            return f"{ws_base}/api/ws?token={urllib.parse.quote(self.config.hermes_session_token, safe='')}"
        raise RuntimeError(f"Unable to mint Hermes WS ticket (HTTP {res.status_code})")

    def _fail_pending(self, exc: Exception) -> None:
        for fut in list(self._pending_rpc.values()):
            if not fut.done():
                fut.set_exception(exc)
        self._pending_rpc.clear()
