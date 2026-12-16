#!/bin/bash
# launchd への登録と操作: scripts/service.sh install|uninstall|restart|status|logs
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LABEL=local.karakuri
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/.karakuri/logs/karakuri.log"
DOMAIN="gui/$(id -u)"

case "${1:-}" in
  install)
    [ -f "$ROOT/.env" ] || { echo ".env がありません（.env.example を参照）" >&2; exit 1; }
    mkdir -p -m 700 "$HOME/.karakuri"
    mkdir -p "$(dirname "$LOG")"
    cat > "$PLIST" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$ROOT/scripts/start.sh</string></array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
XML
    plutil -lint "$PLIST"
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null && sleep 2 || true
    launchctl bootstrap "$DOMAIN" "$PLIST"
    ;;
  uninstall) launchctl bootout "$DOMAIN/$LABEL" || true; rm -f "$PLIST" ;;
  restart) launchctl kickstart -k "$DOMAIN/$LABEL" ;;
  status) launchctl print "$DOMAIN/$LABEL" | grep -E '^[[:space:]]*(state|pid|runs|last exit code) =' ;;
  logs) tail -n 50 -f "$LOG" ;;
  *) echo "usage: $0 install|uninstall|restart|status|logs" >&2; exit 1 ;;
esac
