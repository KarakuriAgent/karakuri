#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

if [ -f "$SCRIPT_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$SCRIPT_DIR/.env"
  set +a
fi

export PYTHONPATH="$SCRIPT_DIR"
export BRIDGE_URL="http://127.0.0.1:${BRIDGE_PORT:-8765}"
exec "$SCRIPT_DIR/.venv/bin/python" -m hermes_mobile_bridge.mcp_stdio
