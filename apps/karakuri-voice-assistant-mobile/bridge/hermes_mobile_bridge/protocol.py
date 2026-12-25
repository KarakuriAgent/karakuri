from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass, field
from typing import Any, Optional

CODE_BLOCK_RE = re.compile(r"```[\s\S]*?```")
MARKDOWN_LINK_RE = re.compile(r"\[([^\]]+)]\([^)]+\)")
INLINE_CODE_RE = re.compile(r"`([^`]+)`")
HEADING_RE = re.compile(r"(?m)^#{1,6}\s+")
BOLD_ITALIC_RE = re.compile(r"(\*\*|__|~~|\*)")
URL_RE = re.compile(r"https?://\S+")
END_TOKEN_RE = re.compile(r"\[\[?\s*END_SESSION\s*\]?\]", re.IGNORECASE)
MULTI_SPACE_RE = re.compile(r"[ \t]{2,}")
MULTI_NEWLINE_RE = re.compile(r"\n{3,}")


def now_ms() -> int:
    return int(time.time() * 1000)


def strip_path_prefix(path: str, prefix: str) -> str:
    clean_prefix = (prefix or "").strip().rstrip("/")
    if not clean_prefix:
        return path
    if path == clean_prefix:
        return "/"
    if path.startswith(clean_prefix + "/"):
        return path[len(clean_prefix):]
    return path


def normalize_profile(profile: Optional[str]) -> str:
    raw = (profile or "").strip()
    return "" if raw in ("", "default", "__main__") else raw


def clean_for_speech(text: str) -> str:
    cleaned = END_TOKEN_RE.sub("", text or "")
    cleaned = CODE_BLOCK_RE.sub("（コード省略）", cleaned)
    cleaned = MARKDOWN_LINK_RE.sub(r"\1", cleaned)
    cleaned = INLINE_CODE_RE.sub(r"\1", cleaned)
    cleaned = HEADING_RE.sub("", cleaned)
    cleaned = BOLD_ITALIC_RE.sub("", cleaned)
    cleaned = URL_RE.sub("（URL省略）", cleaned)
    cleaned = MULTI_SPACE_RE.sub(" ", cleaned)
    cleaned = MULTI_NEWLINE_RE.sub("\n\n", cleaned)
    return cleaned.strip()


def truncate_for_speech(text: str, max_chars: int = 150) -> tuple[str, bool]:
    cleaned = clean_for_speech(text)
    if max_chars <= 0 or len(cleaned) <= max_chars:
        return cleaned, False
    cut = cleaned[:max_chars]
    # Prefer breaking cleanly at sentence punctuation if reasonably close to limit
    for sep in ("。", "！", "？", "\n", "、", ". "):
        idx = cut.rfind(sep)
        if idx >= max_chars // 2:
            cut = cut[: idx + len(sep)].strip()
            break
    return f"{cut.rstrip()}…（続きは通知欄へ）", True


@dataclass
class DeviceCapabilities:
    even_g2_connected: bool = False
    earphone_connected: bool = False
    screen_unlocked: bool = False
    in_call: bool = False
    voice_mode_active: bool = False
    active_voice_profile: str = ""
    active_voice_session_id: str = ""

    @classmethod
    def from_dict(cls, data: Optional[dict[str, Any]]) -> "DeviceCapabilities":
        if not isinstance(data, dict):
            return cls()
        return cls(
            even_g2_connected=bool(data.get("even_g2_connected", False)),
            earphone_connected=bool(data.get("earphone_connected", False)),
            screen_unlocked=bool(data.get("screen_unlocked", False)),
            in_call=bool(data.get("in_call", False)),
            voice_mode_active=bool(data.get("voice_mode_active", False)),
            active_voice_profile=normalize_profile(data.get("active_voice_profile")),
            active_voice_session_id=str(data.get("active_voice_session_id") or ""),
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "even_g2_connected": self.even_g2_connected,
            "earphone_connected": self.earphone_connected,
            "screen_unlocked": self.screen_unlocked,
            "in_call": self.in_call,
            "voice_mode_active": self.voice_mode_active,
            "active_voice_profile": self.active_voice_profile,
            "active_voice_session_id": self.active_voice_session_id,
        }


@dataclass
class ToolSpec:
    name: str
    description: str
    input_schema: dict[str, Any] = field(default_factory=lambda: {"type": "object", "properties": {}})
    risk_level: str = "read_only"

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Optional["ToolSpec"]:
        name = str(data.get("name") or "").strip()
        if not name:
            return None
        schema = data.get("inputSchema") or data.get("input_schema") or {"type": "object", "properties": {}}
        if not isinstance(schema, dict):
            schema = {"type": "object", "properties": {}}
        return cls(
            name=name,
            description=str(data.get("description") or ""),
            input_schema=schema,
            risk_level=str(data.get("risk_level") or "read_only"),
        )

    def to_mcp_tool(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "description": self.description,
            "inputSchema": self.input_schema,
        }


def to_mcp_call_result(result: Any) -> dict[str, Any]:
    """Converts a tool result into an MCP CallToolResult.

    Android tools return ``{"ok", "text", "image": {"mimeType", "data"}}``; ``text`` is passed through as is
    so newlines and quotes are not escaped. Results without them stay JSON.
    """
    if not isinstance(result, dict):
        return {"content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}], "isError": False}

    content: list[dict[str, Any]] = []
    text = result.get("text")
    if isinstance(text, str) and text:
        content.append({"type": "text", "text": text})
    image = result.get("image")
    if isinstance(image, dict) and image.get("data") and image.get("mimeType"):
        content.append({"type": "image", "mimeType": str(image["mimeType"]), "data": str(image["data"])})
    error = result.get("error")
    if not content and result.get("ok") is False and isinstance(error, str) and error:
        content.append({"type": "text", "text": error})
    if not content:
        content.append({"type": "text", "text": json.dumps(result, ensure_ascii=False)})
    return {"content": content, "isError": result.get("ok") is False}


def build_rpc_notification(method: str, params: dict[str, Any]) -> str:
    return json.dumps({"jsonrpc": "2.0", "method": method, "params": params}, ensure_ascii=False)


def build_rpc_request(req_id: Any, method: str, params: dict[str, Any]) -> str:
    return json.dumps(
        {"jsonrpc": "2.0", "id": req_id, "method": method, "params": params},
        ensure_ascii=False,
    )


def build_rpc_result(req_id: Any, result: Any) -> str:
    return json.dumps({"jsonrpc": "2.0", "id": req_id, "result": result}, ensure_ascii=False)


def build_rpc_error(req_id: Any, code: int, message: str) -> str:
    return json.dumps(
        {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}},
        ensure_ascii=False,
    )
