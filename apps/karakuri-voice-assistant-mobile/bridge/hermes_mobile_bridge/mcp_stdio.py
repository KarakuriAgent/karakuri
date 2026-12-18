"""Zero-dependency stdio MCP proxy that forwards Hermes stdio MCP requests to Companion Bridge /mcp."""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request


def main() -> None:
    bridge_url = os.getenv("BRIDGE_URL", "http://127.0.0.1:8765").rstrip("/") + "/mcp"
    auth_token = os.getenv("BRIDGE_AUTH_TOKEN", "").strip()

    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            req_obj = json.loads(raw)
        except json.JSONDecodeError:
            continue

        # Notifications without id do not require stdout response
        has_id = "id" in req_obj and req_obj["id"] is not None
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if auth_token:
            headers["Authorization"] = f"Bearer {auth_token}"

        http_req = urllib.request.Request(
            bridge_url,
            data=raw.encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(http_req, timeout=30) as resp:
                resp_text = resp.read().decode("utf-8").strip()
            if has_id and resp_text:
                sys.stdout.write(resp_text + "\n")
                sys.stdout.flush()
        except Exception as exc:
            if has_id:
                err_payload = {
                    "jsonrpc": "2.0",
                    "id": req_obj.get("id"),
                    "error": {"code": -32000, "message": f"Bridge unreachable: {exc}"},
                }
                sys.stdout.write(json.dumps(err_payload, ensure_ascii=False) + "\n")
                sys.stdout.flush()


if __name__ == "__main__":
    main()
