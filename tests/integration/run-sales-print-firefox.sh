#!/usr/bin/env bash
set -euo pipefail

firefox=$(command -v firefox)
firefox_path=$(readlink -f "$firefox")
printf 'Firefox executável: %s\n' "$firefox_path"
timeout 10s "$firefox" --version
case "$firefox_path" in
  /usr/bin/firefox|/usr/lib/firefox/*) dpkg-query -W firefox 2>/dev/null || true ;;
esac
node --version
exec node tests/integration/firefox-startup.mjs "$firefox" "$@"
