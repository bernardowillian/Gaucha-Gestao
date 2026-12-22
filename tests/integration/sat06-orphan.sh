#!/usr/bin/env bash
# Prova física isolada. Sem rede, banco ou montagem do volume pessoal.
set -euo pipefail
image=public.ecr.aws/supabase/storage-api:v1.72.1@sha256:105a2584129c9600aebed6f5ac49ca4371c92b996ecd1af7179750333e9e2120
docker run --rm -i --network none --tmpfs /mnt --entrypoint sh \
  -e STORAGE_BACKEND=file -e FILE_STORAGE_BACKEND_PATH=/mnt -e GLOBAL_S3_BUCKET=stub -e TENANT_ID=stub \
  -e DATABASE_URL=postgres://localhost/synthetic -e POSTGREST_URL=http://localhost \
  -e ANON_KEY=synthetic -e SERVICE_KEY=synthetic -e AUTH_JWT_SECRET=synthetic -e FILE_SIZE_LIMIT=1024 \
  "$image" -ec '
  cat >/tmp/reconcile.mjs
  key=10000000-0000-4000-8000-000000000001.pdf
  version=20000000-0000-4000-8000-000000000002
  root=/mnt/stub/stub/satisfaction-originals
  mkdir -p "$root/$key" "$root/control"
  echo synthetic >"$root/$key/$version"
  echo synthetic >"$root/control/$version"
  check() {
    printf "{\"research\":true,\"apply\":%s,\"scopes\":[[\"satisfaction-originals\",\"%s\"]]}" "$1" "$key" |
      node /tmp/reconcile.mjs | grep -F "$2"
  }
  check false "\"found\":1,\"remaining\":1"
  check true "\"found\":1,\"remaining\":0"
  check true "\"found\":0,\"remaining\":0"
  test ! -e "$root/$key/$version"
  test -s "$root/control/$version"
' < scripts/audit-delete/reconcile-storage.mjs
