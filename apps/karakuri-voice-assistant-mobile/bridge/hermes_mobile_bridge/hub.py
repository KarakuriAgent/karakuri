from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Optional

from .config import BridgeConfig
from .protocol import (
    DeviceCapabilities,
    ToolSpec,
    build_rpc_notification,
    build_rpc_request,
    build_rpc_result,
    normalize_profile,
    now_ms,
    truncate_for_speech,
)
from .queue_store import EventQueueStore

logger = logging.getLogger(__name__)

SendTextFn = Callable[[str], Awaitable[None]]
SubscriptionChangedFn = Callable[[list[str]], Awaitable[None]]
TextReplyFn = Callable[[str, str, str], Awaitable[bool]]
LiveHistoryFn = Callable[[Optional[str], int], list[dict[str, Any]]]


@dataclass
class ConnectedNode:
    device_id: str
    send_text: SendTextFn
    capabilities: DeviceCapabilities = field(default_factory=DeviceCapabilities)
    subscribed_profiles: list[str] = field(default_factory=list)
    tools: dict[str, ToolSpec] = field(default_factory=dict)
    connected_at_ms: int = field(default_factory=now_ms)
    last_seen_ms: int = field(default_factory=now_ms)


BUILTIN_MCP_TOOLS: list[dict[str, Any]] = [
    {
        "name": "mobile_notify",
        "description": (
            "Send a notification to the user's Android companion app (stored in Android notification shade, "
            "optionally shown on Even G2 glasses and spoken via earphones)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "message": {"type": "string", "description": "Full notification body text."},
                "title": {"type": "string", "description": "Optional short title."},
                "profile": {"type": "string", "description": "Sender Hermes profile name (empty for main)."},
                "profile_label": {"type": "string", "description": "Display label of sender profile."},
                "session_id": {"type": "string", "description": "Optional session ID for reply routing."},
                "priority": {
                    "type": "string",
                    "enum": ["low", "normal", "urgent"],
                    "default": "normal",
                },
                "speak": {"type": "boolean", "default": True},
                "show_g2": {"type": "boolean", "default": True},
                "expect_reply": {"type": "boolean", "default": False},
                "reply_window_sec": {"type": "integer", "default": 25},
                "ttl_sec": {"type": "integer", "default": 600},
            },
            "required": ["message"],
        },
    },
    {
        "name": "mobile_device_state",
        "description": "Inspect connected Android companion node status (Even G2, earphone, voice mode, tools).",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "mobile_recent_history",
        "description": "Read recent notifications delivered to the Android companion app.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "profile": {"type": "string", "description": "Optional profile filter."},
                "limit": {"type": "integer", "default": 10},
            },
        },
    },
]


class NodeHub:
    """Manages connected Android Companion Nodes, MCP tool registry/dispatch, and durable notifications."""

    def __init__(
        self,
        config: BridgeConfig,
        store: EventQueueStore,
        on_subscriptions_changed: Optional[SubscriptionChangedFn] = None,
        on_text_reply: Optional[TextReplyFn] = None,
        on_fetch_live_history: Optional[LiveHistoryFn] = None,
    ) -> None:
        self.config = config
        self.store = store
        self._on_subscriptions_changed = on_subscriptions_changed
        self._on_text_reply = on_text_reply
        self._on_fetch_live_history = on_fetch_live_history
        self._nodes: dict[str, ConnectedNode] = {}
        self._pending_rpc: dict[str, asyncio.Future[Any]] = {}
        # Tracks recent explicit mobile_notify calls per (profile, session_id) to deduplicate Bot Chat mirror
        self._recent_explicit_notify: dict[tuple[str, str], float] = {}
        # Retains last-registered Android dynamic MCP tool schemas so Karakuri mcp-http discovery succeeds even while phone sleeps
        self._cached_node_tools: dict[str, ToolSpec] = {}
        for raw_spec in self.store.load_cached_tools():
            spec = ToolSpec.from_dict(raw_spec)
            if spec is not None:
                self._cached_node_tools[spec.name] = spec

    @property
    def connected_node_count(self) -> int:
        return len(self._nodes)

    def get_all_subscribed_profiles(self) -> list[str]:
        seen: set[str] = set()
        ordered: list[str] = []
        for prof in self.config.subscribed_profiles:
            norm = normalize_profile(prof)
            if norm not in seen:
                seen.add(norm)
                ordered.append(norm)
        for node in self._nodes.values():
            for prof in node.subscribed_profiles:
                norm = normalize_profile(prof)
                if norm not in seen:
                    seen.add(norm)
                    ordered.append(norm)
        return ordered

    async def attach_connection(self, temp_id: str, send_text: SendTextFn) -> ConnectedNode:
        node = ConnectedNode(device_id=temp_id, send_text=send_text)
        self._nodes[temp_id] = node
        return node

    async def detach_connection(self, device_id: str, send_text: Optional[SendTextFn] = None) -> None:
        existing = self._nodes.get(device_id)
        if existing is None:
            return
        if send_text is not None and existing.send_text is not send_text:
            return
        self._nodes.pop(device_id, None)
        logger.info("Companion node detached: %s", device_id)
        await self._notify_subscription_change()

    async def handle_incoming_text(self, current_id: str, raw: str) -> str:
        """Handles a JSON-RPC frame from an Android node; returns the active device_id."""
        try:
            msg = json.loads(raw)
        except json.JSONDecodeError:
            return current_id
        if not isinstance(msg, dict):
            return current_id

        node = self._nodes.get(current_id)
        if node is None:
            return current_id
        node.last_seen_ms = now_ms()

        method = msg.get("method")
        req_id = msg.get("id")

        # 1. Response to server-initiated request (tool.invoke / device.ask)
        if method is None and req_id is not None:
            key = str(req_id)
            fut = self._pending_rpc.pop(key, None)
            if fut is not None and not fut.done():
                if "error" in msg and msg["error"] is not None:
                    err = msg["error"]
                    err_msg = err.get("message", "Tool execution error") if isinstance(err, dict) else str(err)
                    fut.set_exception(RuntimeError(err_msg))
                else:
                    fut.set_result(msg.get("result"))
            return current_id

        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}

        # 2. Node registration / capability update
        if method == "node.register":
            new_device_id = str(params.get("device_id") or current_id).strip() or current_id
            if new_device_id != current_id:
                self._nodes.pop(current_id, None)
                node.device_id = new_device_id
                self._nodes[new_device_id] = node

            node.capabilities = DeviceCapabilities.from_dict(params.get("capabilities"))
            raw_profiles = params.get("subscribed_profiles")
            if isinstance(raw_profiles, list):
                node.subscribed_profiles = [normalize_profile(str(p)) for p in raw_profiles]

            raw_tools = params.get("tools")
            parsed_tools: dict[str, ToolSpec] = {}
            if isinstance(raw_tools, list):
                for item in raw_tools:
                    if isinstance(item, dict):
                        spec = ToolSpec.from_dict(item)
                        if spec is not None:
                            parsed_tools[spec.name] = spec
            node.tools = parsed_tools
            # Replace (not merge) so tools the app no longer has disappear. A frame without `tools` leaves them alone.
            if isinstance(raw_tools, list):
                self._cached_node_tools = dict(parsed_tools)
                self.store.replace_cached_tools([spec.to_mcp_tool() for spec in parsed_tools.values()])

            last_ack = int(params.get("last_ack_event_id") or 0)
            logger.info(
                "Registered node=%s profiles=%s tools=%d last_ack=%d",
                node.device_id,
                node.subscribed_profiles,
                len(node.tools),
                last_ack,
            )

            if req_id is not None:
                await self._safe_send(
                    node,
                    build_rpc_result(
                        req_id,
                        {
                            "ok": True,
                            "device_id": node.device_id,
                            "registered_tools": sorted(node.tools.keys()),
                            "server_time_ms": now_ms(),
                        },
                    ),
                )

            await self._notify_subscription_change()
            await self._replay_unacked_to_node(node, after_event_id=last_ack)
            return node.device_id

        # 3. Heartbeat ping
        if method == "node.ping":
            if req_id is not None:
                await self._safe_send(node, build_rpc_result(req_id, {"pong": True, "ts_ms": now_ms()}))
            return current_id

        # 4. Node event notifications (ack, state updates, text reply from notification shade)
        if method == "node.event":
            ev_type = str(params.get("type") or "")
            if ev_type == "notification.ack":
                ev_id = int(params.get("event_id") or 0)
                if ev_id > 0:
                    self.store.mark_acked(ev_id)
            elif ev_type == "device.state_changed":
                node.capabilities = DeviceCapabilities.from_dict(params.get("capabilities"))
            elif ev_type == "notification.text_reply":
                profile = normalize_profile(params.get("profile"))
                session_id = str(params.get("session_id") or "")
                reply_text = str(params.get("text") or "").strip()
                if reply_text and self._on_text_reply is not None:
                    asyncio.create_task(self._on_text_reply(profile, session_id, reply_text))
            return current_id

        # 5. Fetch recent history on demand (e.g. EarFun left-tap fallback when local cache is empty)
        if method == "history.latest":
            profile = params.get("profile")
            limit = max(1, min(20, int(params.get("limit") or 5)))
            norm_prof = normalize_profile(str(profile)) if profile is not None else None
            items = (
                self._on_fetch_live_history(norm_prof, limit)
                if self._on_fetch_live_history is not None
                else []
            )
            if not items:
                items = self.store.get_recent_history(profile=norm_prof, limit=limit)
            logger.info("history.latest node=%s profile=%s -> %d items", node.device_id, norm_prof or "default", len(items))
            if req_id is not None:
                await self._safe_send(node, build_rpc_result(req_id, {"items": items}))
            return current_id

        return current_id

    def mark_explicit_notify(self, profile: str, session_id: str) -> None:
        key = (normalize_profile(profile), session_id or "")
        self._recent_explicit_notify[key] = time.monotonic()

    def was_recently_explicitly_notified(self, profile: str, session_id: str, window_sec: float = 15.0) -> bool:
        now_t = time.monotonic()
        # Clean old entries
        expired = [k for k, ts in self._recent_explicit_notify.items() if now_t - ts > window_sec]
        for k in expired:
            self._recent_explicit_notify.pop(k, None)
        norm = normalize_profile(profile)
        return (norm, session_id or "") in self._recent_explicit_notify or (norm, "") in self._recent_explicit_notify

    async def publish_notification(
        self,
        *,
        body: str,
        profile: str = "",
        profile_label: str = "",
        session_id: str = "",
        source: str = "bot_chat",
        title: str = "",
        priority: str = "normal",
        speak: bool = True,
        show_g2: bool = True,
        expect_reply: bool = False,
        reply_window_sec: Optional[int] = None,
        ttl_sec: Optional[int] = None,
        explicit_tool_call: bool = False,
    ) -> dict[str, Any]:
        clean_body = (body or "").strip()
        if not clean_body:
            raise ValueError("Notification message body must not be empty")

        norm_profile = normalize_profile(profile)
        if explicit_tool_call:
            self.mark_explicit_notify(norm_profile, session_id)

        spoken_text, truncated = truncate_for_speech(clean_body, self.config.summary_max_chars)
        channels: list[str] = ["android_notification"]
        if show_g2:
            channels.append("even_g2")
        if speak:
            channels.append("earphone_tts")

        event = self.store.enqueue_notification(
            profile=norm_profile,
            profile_label=profile_label or norm_profile or "メイン",
            session_id=session_id,
            source=source,
            title=title or profile_label or norm_profile or "Karakuri",
            body=clean_body,
            spoken_text=spoken_text,
            truncated=truncated,
            priority=priority if priority in ("low", "normal", "urgent") else "normal",
            channels=channels,
            reply_window_sec=(
                reply_window_sec if reply_window_sec is not None else self.config.default_reply_window_seconds
            ),
            expect_reply=expect_reply,
            ttl_sec=ttl_sec if ttl_sec is not None else self.config.default_ttl_seconds,
        )

        delivered = 0
        payload_frame = build_rpc_notification("device.notify", event)
        for node in list(self._nodes.values()):
            if not self._node_matches_profile(node, norm_profile, explicit_tool_call):
                continue
            if await self._safe_send(node, payload_frame):
                delivered += 1

        return {"event": event, "delivered_nodes": delivered}

    async def invoke_android_tool(
        self,
        *,
        tool_name: str,
        arguments: dict[str, Any],
        caller_profile: str = "",
        reason: str = "",
        timeout_sec: Optional[float] = None,
    ) -> Any:
        target = self._find_node_with_tool(tool_name)
        if target is None:
            raise RuntimeError(f"Android ツール '{tool_name}' を提供する接続中端末が見つかりません")

        call_id = f"tool-{uuid.uuid4().hex[:12]}"
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[Any] = loop.create_future()
        self._pending_rpc[call_id] = fut

        effective_timeout = timeout_sec if timeout_sec is not None else self.config.tool_timeout_seconds
        frame = build_rpc_request(
            call_id,
            "tool.invoke",
            {
                "tool": tool_name,
                "arguments": arguments or {},
                "caller_profile": normalize_profile(caller_profile),
                "reason": reason,
                "timeout_ms": int(effective_timeout * 1000),
            },
        )

        sent = await self._safe_send(target, frame)
        if not sent:
            self._pending_rpc.pop(call_id, None)
            raise RuntimeError("Android 端末へのツール要求送信に失敗しました")

        try:
            return await asyncio.wait_for(fut, timeout=effective_timeout + 1.0)
        except asyncio.TimeoutError:
            self._pending_rpc.pop(call_id, None)
            await self._safe_send(
                target,
                build_rpc_notification("tool.cancel", {"call_id": call_id, "tool": tool_name}),
            )
            raise RuntimeError(f"Android ツール '{tool_name}' がタイムアウトしました ({effective_timeout:.0f}s)。操作された可能性があります。画面を確かめずに、やり直さないでください")

    def list_mcp_tools(self) -> list[dict[str, Any]]:
        tools: list[dict[str, Any]] = list(BUILTIN_MCP_TOOLS)
        seen = {t["name"] for t in tools}
        for node in self._nodes.values():
            for spec in node.tools.values():
                if spec.name not in seen:
                    seen.add(spec.name)
                    tools.append(spec.to_mcp_tool())
        for spec in self._cached_node_tools.values():
            if spec.name not in seen:
                seen.add(spec.name)
                tools.append(spec.to_mcp_tool())
        return tools

    async def call_mcp_tool(
        self,
        name: str,
        arguments: Optional[dict[str, Any]] = None,
        caller_profile: str = "",
    ) -> dict[str, Any]:
        args = arguments or {}
        if name == "mobile_notify":
            res = await self.publish_notification(
                body=str(args.get("message") or ""),
                title=str(args.get("title") or ""),
                profile=str(args.get("profile") or caller_profile or ""),
                profile_label=str(args.get("profile_label") or ""),
                session_id=str(args.get("session_id") or ""),
                source="mobile_notify",
                priority=str(args.get("priority") or "normal"),
                speak=bool(args.get("speak", True)),
                show_g2=bool(args.get("show_g2", True)),
                expect_reply=bool(args.get("expect_reply", False)),
                reply_window_sec=(
                    int(args["reply_window_sec"]) if args.get("reply_window_sec") is not None else None
                ),
                ttl_sec=int(args["ttl_sec"]) if args.get("ttl_sec") is not None else None,
                explicit_tool_call=True,
            )
            return {
                "ok": True,
                "event_id": res["event"]["event_id"],
                "delivered_nodes": res["delivered_nodes"],
                "queued_for_reconnect": res["delivered_nodes"] == 0,
            }

        if name == "mobile_device_state":
            return {"ok": True, "nodes": self.describe_nodes()}

        if name == "mobile_recent_history":
            prof = args.get("profile")
            limit = max(1, min(30, int(args.get("limit") or 10)))
            items = self.store.get_recent_history(
                profile=normalize_profile(str(prof)) if prof is not None else None,
                limit=limit,
            )
            return {"ok": True, "items": items}

        return await self.invoke_android_tool(
            tool_name=name,
            arguments=args,
            caller_profile=caller_profile,
        )

    def describe_nodes(self) -> list[dict[str, Any]]:
        return [
            {
                "device_id": n.device_id,
                "capabilities": n.capabilities.to_dict(),
                "subscribed_profiles": list(n.subscribed_profiles),
                "tools": sorted(n.tools.keys()),
                "connected_at_ms": n.connected_at_ms,
                "last_seen_ms": n.last_seen_ms,
            }
            for n in self._nodes.values()
        ]

    async def _replay_unacked_to_node(self, node: ConnectedNode, after_event_id: int) -> None:
        profiles = node.subscribed_profiles if node.subscribed_profiles else None
        pending = self.store.get_unacked_events(after_event_id=after_event_id, profiles=profiles)
        if not pending:
            return
        if len(pending) >= 3:
            # Burst suppression: deliver full notifications to shade silently for older ones, speak summary on latest
            for older in pending[:-1]:
                silent_ev = dict(older)
                silent_ev["channels"] = ["android_notification"]
                silent_ev["is_replay_batch"] = True
                await self._safe_send(node, build_rpc_notification("device.notify", silent_ev))
            latest = dict(pending[-1])
            latest["spoken_text"] = (
                f"{latest['profile_label']}から{len(pending)}件の未読があります。最新は、{latest['spoken_text']}"
            )
            latest["is_replay_batch"] = True
            await self._safe_send(node, build_rpc_notification("device.notify", latest))
            return

        for ev in pending:
            await self._safe_send(node, build_rpc_notification("device.notify", ev))

    async def _notify_subscription_change(self) -> None:
        if self._on_subscriptions_changed is None:
            return
        try:
            await self._on_subscriptions_changed(self.get_all_subscribed_profiles())
        except Exception:
            logger.exception("Failed to notify subscription change")

    def _find_node_with_tool(self, tool_name: str) -> Optional[ConnectedNode]:
        for node in self._nodes.values():
            if tool_name in node.tools:
                return node
        return None

    @staticmethod
    def _node_matches_profile(node: ConnectedNode, norm_profile: str, explicit_tool_call: bool) -> bool:
        if explicit_tool_call:
            return True
        if not node.subscribed_profiles:
            return True
        return norm_profile in node.subscribed_profiles

    @staticmethod
    async def _safe_send(node: ConnectedNode, text: str) -> bool:
        try:
            await node.send_text(text)
            return True
        except Exception as exc:
            logger.warning("Failed sending frame to node=%s: %s", node.device_id, exc)
            return False
