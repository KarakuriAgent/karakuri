from __future__ import annotations

import hmac
import json
import logging
import uuid
from contextlib import asynccontextmanager
from typing import Any, Optional

import httpx
from fastapi import FastAPI, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

from . import __version__
from .config import BridgeConfig
from .hermes_subscriber import HermesBotChatSubscriber
from .hub import NodeHub
from .karakuri_subscriber import KarakuriEventSubscriber
from .protocol import strip_path_prefix
from .queue_store import EventQueueStore
from .state_db_watcher import HermesStateDbWatcher

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger(__name__)


class NotifyRequest(BaseModel):
    message: str
    title: str = ""
    profile: str = ""
    profile_label: str = ""
    session_id: str = ""
    priority: str = "normal"
    speak: bool = True
    show_g2: bool = True
    expect_reply: bool = False
    reply_window_sec: Optional[int] = None
    ttl_sec: Optional[int] = None


class OptionalPrefixStripMiddleware:
    """Allows the Bridge to serve seamlessly both at `/` and under `BRIDGE_PATH_PREFIX` (e.g. `/mobile-bridge`)."""

    def __init__(self, app: Any, prefix: str) -> None:
        self.app = app
        self.prefix = (prefix or "").strip().rstrip("/")

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if self.prefix and scope.get("type") in ("http", "websocket"):
            path = scope.get("path") or ""
            stripped = strip_path_prefix(path, self.prefix)
            if stripped != path:
                scope = dict(scope)
                scope["path"] = stripped
                raw_path = scope.get("raw_path")
                if isinstance(raw_path, (bytes, bytearray)):
                    scope["raw_path"] = stripped.encode("utf-8")
        await self.app(scope, receive, send)


def _matches_static_token(expected: str, auth_header: Optional[str], query_token: Optional[str]) -> bool:
    if not expected:
        return False
    token = ""
    if auth_header and auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
    elif query_token:
        token = query_token.strip()
    return bool(token) and hmac.compare_digest(token, expected)


async def verify_hermes_session(
    verify_base_url: str,
    *,
    auth_header: Optional[str] = None,
    cookie_header: Optional[str] = None,
    session_token: Optional[str] = None,
) -> bool:
    """Delegates authentication to local Hermes `/api/auth/me` so existing browser-login OAuth/cookies work directly."""
    if not verify_base_url:
        return False
    forward_headers: dict[str, str] = {"Accept": "application/json"}
    if auth_header:
        forward_headers["Authorization"] = auth_header
    if cookie_header:
        forward_headers["Cookie"] = cookie_header
    if session_token:
        forward_headers["X-Hermes-Session-Token"] = session_token
    if len(forward_headers) <= 1:
        return False
    try:
        async with httpx.AsyncClient(timeout=5.0, follow_redirects=False) as client:
            res = await client.get(f"{verify_base_url.rstrip('/')}/api/auth/me", headers=forward_headers)
            return res.status_code == 200
    except Exception as exc:
        logger.warning("Hermes /api/auth/me verification failed: %s", exc)
        return False


async def verify_karakuri_session(
    verify_base_url: str,
    *,
    auth_header: Optional[str] = None,
    cookie_header: Optional[str] = None,
    query_token: Optional[str] = None,
) -> bool:
    """Delegates authentication to Karakuri `/v1/me` (supports Bearer krk_... API token or krk_session cookie)."""
    if not verify_base_url:
        return False
    forward_headers: dict[str, str] = {"Accept": "application/json"}
    if auth_header:
        forward_headers["Authorization"] = auth_header
    elif query_token:
        forward_headers["Authorization"] = f"Bearer {query_token.strip()}"
    if cookie_header:
        forward_headers["Cookie"] = cookie_header
    if len(forward_headers) <= 1:
        return False
    try:
        async with httpx.AsyncClient(timeout=5.0, follow_redirects=False) as client:
            res = await client.get(f"{verify_base_url.rstrip('/')}/v1/me", headers=forward_headers)
            return res.status_code == 200
    except Exception as exc:
        logger.warning("Karakuri /v1/me verification failed: %s", exc)
        return False


async def is_request_authorized(
    cfg: BridgeConfig,
    *,
    auth_header: Optional[str],
    query_token: Optional[str],
    cookie_header: Optional[str],
    session_token: Optional[str],
) -> bool:
    # No auth configured at all -> open (dev only)
    if not cfg.auth_token and not cfg.karakuri_auth_verify_url and not cfg.hermes_auth_verify_url:
        return True
    if _matches_static_token(cfg.auth_token, auth_header, query_token):
        return True
    if cfg.karakuri_api_token and _matches_static_token(cfg.karakuri_api_token, auth_header, query_token):
        return True
    if cfg.karakuri_auth_verify_url:
        if await verify_karakuri_session(
            cfg.karakuri_auth_verify_url,
            auth_header=auth_header,
            cookie_header=cookie_header,
            query_token=query_token,
        ):
            return True
    if cfg.hermes_auth_verify_url:
        return await verify_hermes_session(
            cfg.hermes_auth_verify_url,
            auth_header=auth_header,
            cookie_header=cookie_header,
            session_token=session_token,
        )
    return False


def create_app(config: Optional[BridgeConfig] = None) -> FastAPI:
    cfg = config or BridgeConfig.from_env()
    store = EventQueueStore(cfg.db_path)

    karakuri_ref: dict[str, Optional[KarakuriEventSubscriber]] = {"instance": None}
    subscriber_ref: dict[str, Optional[HermesBotChatSubscriber]] = {"instance": None}
    watcher_ref: dict[str, Optional[HermesStateDbWatcher]] = {"instance": None}

    async def _on_subs_changed(profiles: list[str]) -> None:
        k = karakuri_ref["instance"]
        if k is not None and k.is_enabled:
            await k.update_subscriptions(profiles)
        w = watcher_ref["instance"]
        if w is not None:
            await w.update_subscriptions(profiles)
        sub = subscriber_ref["instance"]
        if sub is not None:
            await sub.update_subscriptions(profiles)

    async def _on_text_reply(profile: str, session_id: str, text: str) -> bool:
        k = karakuri_ref["instance"]
        if k is not None and k.is_enabled:
            return await k.submit_reply(profile, session_id, text)
        sub = subscriber_ref["instance"]
        if sub is None:
            return False
        return await sub.submit_reply(profile, session_id, text)

    def _on_fetch_live_history(profile: Optional[str], limit: int) -> list[dict[str, Any]]:
        k = karakuri_ref["instance"]
        if k is not None and k.is_enabled:
            items = k.fetch_live_history(profile, limit)
            if items:
                return items
        w = watcher_ref["instance"]
        if w is None or not w.is_enabled:
            return []
        return w.fetch_live_history(profile, limit)

    hub = NodeHub(
        config=cfg,
        store=store,
        on_subscriptions_changed=_on_subs_changed,
        on_text_reply=_on_text_reply,
        on_fetch_live_history=_on_fetch_live_history,
    )
    karakuri_sub = KarakuriEventSubscriber(cfg, hub)
    karakuri_ref["instance"] = karakuri_sub
    watcher = HermesStateDbWatcher(cfg, hub)
    watcher_ref["instance"] = watcher
    subscriber = HermesBotChatSubscriber(cfg, hub)
    subscriber_ref["instance"] = subscriber

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if karakuri_sub.is_enabled:
            karakuri_sub.start()
        elif watcher.is_enabled:
            watcher.start()
        else:
            subscriber.start()
        try:
            yield
        finally:
            await karakuri_sub.stop()
            await watcher.stop()
            await subscriber.stop()
            store.close()

    app = FastAPI(title="Karakuri Mobile Companion Bridge", version=__version__, lifespan=lifespan)
    if cfg.path_prefix:
        app.add_middleware(OptionalPrefixStripMiddleware, prefix=cfg.path_prefix)
    app.state.hub = hub
    app.state.store = store
    app.state.config = cfg

    async def _require_http_auth(request: Request, token: Optional[str]) -> None:
        ok = await is_request_authorized(
            cfg,
            auth_header=request.headers.get("authorization"),
            query_token=token,
            cookie_header=request.headers.get("cookie"),
            session_token=request.headers.get("x-hermes-session-token"),
        )
        if not ok:
            raise HTTPException(status_code=401, detail="Unauthorized")

    @app.get("/health")
    async def health() -> dict[str, Any]:
        return {
            "ok": True,
            "version": __version__,
            "mode": (
                "karakuri_sse"
                if karakuri_sub.is_enabled
                else ("state_db_watcher" if watcher.is_enabled else "ws_subscriber")
            ),
            "karakuri_auth_enabled": bool(cfg.karakuri_auth_verify_url),
            "hermes_auth_enabled": bool(cfg.hermes_auth_verify_url),
            "path_prefix": cfg.path_prefix,
            "connected_nodes": hub.connected_node_count,
            "subscribed_profiles": hub.get_all_subscribed_profiles(),
        }

    @app.get("/v1/nodes")
    async def list_nodes(
        request: Request,
        token: Optional[str] = Query(default=None),
    ) -> dict[str, Any]:
        await _require_http_auth(request, token)
        return {"nodes": hub.describe_nodes(), "mcp_tools": hub.list_mcp_tools()}

    @app.get("/v1/history")
    async def list_history(
        request: Request,
        profile: Optional[str] = Query(default=None),
        limit: int = Query(default=20, ge=1, le=50),
        token: Optional[str] = Query(default=None),
    ) -> dict[str, Any]:
        await _require_http_auth(request, token)
        return {"items": store.get_recent_history(profile=profile, limit=limit)}

    @app.post("/v1/notify")
    async def post_notify(
        req: NotifyRequest,
        request: Request,
        token: Optional[str] = Query(default=None),
    ) -> dict[str, Any]:
        await _require_http_auth(request, token)
        res = await hub.publish_notification(
            body=req.message,
            title=req.title,
            profile=req.profile,
            profile_label=req.profile_label,
            session_id=req.session_id,
            source="http_notify",
            priority=req.priority,
            speak=req.speak,
            show_g2=req.show_g2,
            expect_reply=req.expect_reply,
            reply_window_sec=req.reply_window_sec,
            ttl_sec=req.ttl_sec,
            explicit_tool_call=True,
        )
        return {"ok": True, "event_id": res["event"]["event_id"], "delivered_nodes": res["delivered_nodes"]}

    @app.post("/mcp")
    async def mcp_endpoint(
        request: Request,
        token: Optional[str] = Query(default=None),
    ) -> dict[str, Any]:
        """Streamable HTTP MCP JSON-RPC 2.0 endpoint for Hermes Agent."""
        await _require_http_auth(request, token)

        body = await request.json()
        req_id = body.get("id")
        method = str(body.get("method") or "")
        params = body.get("params") if isinstance(body.get("params"), dict) else {}

        if method == "initialize":
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {"tools": {"listChanged": True}},
                    "serverInfo": {"name": "hermes-mobile-bridge", "version": __version__},
                },
            }

        if method in ("notifications/initialized", "ping"):
            return {"jsonrpc": "2.0", "id": req_id, "result": {}}

        if method == "tools/list":
            return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": hub.list_mcp_tools()}}

        if method == "tools/call":
            tool_name = str(params.get("name") or "")
            tool_args = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
            caller_profile = str(request.headers.get("X-Hermes-Profile") or tool_args.get("profile") or "")
            try:
                tool_result = await hub.call_mcp_tool(tool_name, tool_args, caller_profile=caller_profile)
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [
                            {"type": "text", "text": json.dumps(tool_result, ensure_ascii=False)},
                        ],
                        "isError": False,
                    },
                }
            except Exception as exc:
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": str(exc)}],
                        "isError": True,
                    },
                }

        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32601, "message": f"Method not found: {method}"},
        }

    @app.websocket("/ws/node")
    async def node_websocket(
        websocket: WebSocket,
        token: Optional[str] = Query(default=None),
    ) -> None:
        ok = await is_request_authorized(
            cfg,
            auth_header=websocket.headers.get("authorization"),
            query_token=token,
            cookie_header=websocket.headers.get("cookie"),
            session_token=websocket.headers.get("x-hermes-session-token"),
        )
        if not ok:
            await websocket.close(code=4401, reason="Unauthorized")
            return

        await websocket.accept()
        device_id = f"node-{uuid.uuid4().hex[:8]}"
        send_fn = websocket.send_text
        await hub.attach_connection(device_id, send_fn)
        try:
            while True:
                raw = await websocket.receive_text()
                device_id = await hub.handle_incoming_text(device_id, raw)
        except WebSocketDisconnect:
            pass
        finally:
            await hub.detach_connection(device_id, send_text=send_fn)

    return app


app = create_app()


def main() -> None:
    import uvicorn

    cfg = BridgeConfig.from_env()
    uvicorn.run(
        "hermes_mobile_bridge.server:app",
        host=cfg.host,
        port=cfg.port,
        reload=False,
    )


if __name__ == "__main__":
    main()
