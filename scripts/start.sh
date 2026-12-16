#!/bin/bash
# karakuri を起動する（launchd から呼ばれる）。
# .env の OIDC_ISSUER がローカルの模擬 IdP を指すときだけ、模擬 IdP も起動する。
set -euo pipefail
cd "$(dirname "$0")/.."
NODE="${NODE_BIN:-/opt/homebrew/bin/node}"
RUN=("$NODE" --env-file-if-exists=.env --import tsx)

if grep -Eq '^OIDC_ISSUER=http://127\.0\.0\.1:8699/?[[:space:]]*$' .env 2>/dev/null; then
  echo "模擬 IdP を使います（ローカル専用。本番は .env に Cloudflare の値を入れる）"
  "${RUN[@]}" apps/server/scripts/mock-idp.ts &
fi
# exec するので launchd は karakuri 本体を監視する。終了時は模擬 IdP もグループごと止まる
exec "${RUN[@]}" apps/server/src/main.ts
