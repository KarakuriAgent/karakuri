#!/bin/bash
# speech.cpp を、画面から登録した Focus mode の声を付けて起動する（launchd から呼ばれる）。
#   scripts/speech-serve.sh /path/to/speech serve MODEL... [オプション]
# 引数のコマンドの後ろに、<データの置き場所>/focus-voices/*.wav を --add-voice で足す。
set -euo pipefail
shopt -s nullglob
for wav in "${KARAKURI_DATA_DIR:-$HOME/.karakuri}"/focus-voices/*.wav; do
  set -- "$@" --add-voice "$(basename "$wav" .wav)=$wav"
done
# exec するので launchd は speech.cpp 本体を監視する
exec "$@"
