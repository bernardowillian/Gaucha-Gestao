#!/usr/bin/env bash
set -euo pipefail

firefox=$(command -v firefox)
firefox_path=$(readlink -f "$firefox")
printf 'Firefox executável: %s\n' "$firefox_path"
"$firefox" --version
case "$firefox_path" in
  /usr/bin/firefox|/usr/lib/firefox/*) dpkg-query -W firefox 2>/dev/null || true ;;
esac
node --version
node -e 'console.log("Variáveis de proxy/Node presentes:", Object.keys(process.env).filter(key => /proxy|^node_options$/i.test(key)).sort().join(", ") || "nenhuma")'

profile=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ven05b-firefox.XXXXXXXX")
log="$profile/firefox.log"
firefox_pid=
cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Log do Firefox (perfil temporário, teste sintético):" >&2
    tail -n 40 "$log" >&2 || true
  fi
  if [[ -n "$firefox_pid" ]]; then
    kill "$firefox_pid" 2>/dev/null || true
    for attempt in {1..25}; do
      kill -0 "$firefox_pid" 2>/dev/null || break
      sleep .2
    done
    kill -KILL "$firefox_pid" 2>/dev/null || true
    wait "$firefox_pid" 2>/dev/null || true
  fi
  rm -rf -- "$profile"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Firefox reserva a porta no bind e anuncia o endereço após registrar /session.
export MOZ_HEADLESS_WIDTH=${MOZ_HEADLESS_WIDTH:-1440}
export MOZ_HEADLESS_HEIGHT=${MOZ_HEADLESS_HEIGHT:-960}
"$firefox" --headless --no-remote --profile "$profile" --remote-debugging-port 0 about:blank > "$log" 2>&1 &
firefox_pid=$!
address=
# O runner levou 8,6 s no ensaio com a configuração original.
for attempt in {1..75}; do
  if ! kill -0 "$firefox_pid" 2>/dev/null; then
    echo "Firefox (PID $firefox_pid) encerrou antes de anunciar BiDi." >&2
    exit 1
  fi
  address=$(sed -n 's/^WebDriver BiDi listening on ws:\/\///p' "$log")
  [[ -z "$address" ]] || break
  sleep .2
done
if [[ ! "$address" =~ ^(127\.0\.0\.1|\[::1\]):([0-9]{1,5})$ ]]; then
  echo "Firefox (PID $firefox_pid) não anunciou um endpoint BiDi de loopback em 15 s." >&2
  exit 1
fi
export VEN05B_FIREFOX_BIDI_HOST=${BASH_REMATCH[1]}
export VEN05B_FIREFOX_BIDI_PORT=${BASH_REMATCH[2]}
listeners=$(ss -H -ltnp "sport = :$VEN05B_FIREFOX_BIDI_PORT")
printf 'BiDi anunciado em %s (Firefox PID %s)\n%s\n' "$address" "$firefox_pid" "$listeners"
if ! awk -v address="$address" -v pid="$firefox_pid" '
  $4 == address && index($0, "pid=" pid ",") { owned = 1 }
  END { exit !owned }
' <<< "$listeners"; then
  echo "O socket BiDi anunciado não pertence ao processo Firefox do teste." >&2
  exit 1
fi
node tests/integration/sales-print-firefox.mjs
