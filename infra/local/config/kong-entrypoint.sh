#!/bin/sh
set -eu
umask 077

# Only JWT/API key alphabets can enter the Lua expression and YAML scalar.
for key in "$SUPABASE_ANON_KEY" "$SUPABASE_SERVICE_KEY" "$SUPABASE_PUBLISHABLE_KEY" "$SUPABASE_SECRET_KEY"; do
  case "$key" in *[!A-Za-z0-9_.-]*) exit 1 ;; esac
done

# Preserve session JWTs and translate the existing CLI opaque keys on adoption.
expression="\$((headers.authorization ~= nil and headers.authorization:sub(1, 10) ~= 'Bearer sb_' and headers.authorization)"
if [ -n "$SUPABASE_SECRET_KEY" ]; then
  expression="$expression or (headers.apikey == '$SUPABASE_SECRET_KEY' and 'Bearer $SUPABASE_SERVICE_KEY')"
fi
if [ -n "$SUPABASE_PUBLISHABLE_KEY" ]; then
  expression="$expression or (headers.apikey == '$SUPABASE_PUBLISHABLE_KEY' and 'Bearer $SUPABASE_ANON_KEY')"
fi
export GG_AUTHORIZATION="$expression or headers.apikey)"
awk '
  {
    gsub(/__GG_AUTHORIZATION__/, ENVIRON["GG_AUTHORIZATION"]);
    if (ENVIRON["GG_IDENTITY_INGRESS"] == "true") {
      sub(/url: http:\/\/auth:9999\//, "url: http://identity:8080/");
      sub(/url: http:\/\/storage:5000\//, "url: http://identity:8080/storage/");
    }
    print
  }
' /gg/kong.yml > "$KONG_DECLARATIVE_CONFIG"
if [ "${GG_SAT05_INGRESS:-false}" = "true" ]; then
  test "${GG_IDENTITY_INGRESS:-false}" = "true"
  cat /gg/kong-sat05.yml >> "$KONG_DECLARATIVE_CONFIG"
fi
# Ambiente persistente: CORS restrito a uma origem HTTPS exata. Sem a variável, o DEV não muda.
if [ -n "${GG_CORS_ORIGIN:-}" ]; then
  case "$GG_CORS_ORIGIN" in *[!a-z0-9.:/-]*) exit 1 ;; esac
  case "$GG_CORS_ORIGIN" in https://*) ;; *) exit 1 ;; esac
  awk '
    { print }
    /^ *- name: cors$/ {
      indent = $0; sub(/-.*/, "", indent)
      print indent "  config:"
      print indent "    origins: [\"" ENVIRON["GG_CORS_ORIGIN"] "\"]"
    }
  ' "$KONG_DECLARATIVE_CONFIG" > "$KONG_DECLARATIVE_CONFIG.cors"
  mv "$KONG_DECLARATIVE_CONFIG.cors" "$KONG_DECLARATIVE_CONFIG"
fi
unset GG_AUTHORIZATION expression key
exec /docker-entrypoint.sh kong docker-start
