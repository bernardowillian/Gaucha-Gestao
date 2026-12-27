#!/bin/sh
# Execução descartável, sem rede; repositório somente leitura.
S=$(cd "$(dirname "$0")" && pwd)
exec docker run --rm --network none --read-only --tmpfs /tmp --user "$(id -u):$(id -g)" \
  -v $S/in:/in:ro -v $S/work:/work -v /hd/projetos-empresa/Gaucha-Gestao/apps/satisfaction:/repo:ro \
  -w /repo -e PYTHONDONTWRITEBYTECODE=1 -e PYTHONPATH=/repo:/work --entrypoint python \
  gaucha-gestao-local-satisfaction-worker:latest "$@"
