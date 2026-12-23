#!/usr/bin/env bash
# CI-04A: executa preparações independentes em paralelo e só retorna 0 se todas passarem.
# Uso: prepare-parallel.sh <rótulo> <comando> [<rótulo> <comando> ...]
# No workflow, chame com `exec` para receber os sinais de cancelamento do runner.
set -euo pipefail
set -m # cada preparação ganha um grupo de processos próprio

labels=() pgids=()

group_alive() { pgrep -g "$1" >/dev/null 2>&1; }

signal_group() {
  # O apt do Playwright roda como root; só o runner do GitHub usa sudo (sem senha).
  if [[ ${GITHUB_ACTIONS:-} == true ]] && sudo -n kill -s "$1" -- "-$2" 2>/dev/null; then return; fi
  kill -s "$1" -- "-$2" 2>/dev/null || true
}

any_alive() {
  local pgid
  for pgid in "${pgids[@]}"; do group_alive "$pgid" && return 0; done
  return 1
}

# Prazo de 4s: o runner do GitHub mata a árvore cerca de 10s após o cancelamento.
terminate_groups() {
  local pgid deadline=$((SECONDS + 4))
  for pgid in "${pgids[@]}"; do
    if group_alive "$pgid"; then signal_group TERM "$pgid"; fi
  done
  while any_alive && ((SECONDS < deadline)); do sleep 0.1; done
  for pgid in "${pgids[@]}"; do
    if group_alive "$pgid"; then signal_group KILL "$pgid"; fi
  done
}

interrupted() {
  trap '' INT TERM HUP
  # Recupera grupos já criados que o sinal impediu de registrar; duplicatas são inofensivas.
  mapfile -t -O "${#pgids[@]}" pgids < <(jobs -p)
  echo "Preparação interrompida por SIG$1; encerrando os processos."
  terminate_groups
  exit "$2"
}
trap 'interrupted INT 130' INT
trap 'interrupted TERM 143' TERM
trap 'interrupted HUP 129' HUP

# Os logs identificam a origem e omitem chaves, inclusive as padrão do Supabase descartável.
run_preparation() {
  local label=$1 command=$2 started=$SECONDS status=0
  echo "[$label] início"
  bash -c "$command" 2>&1 | sed -u -E \
    -e 's/sb_(secret|publishable)_[A-Za-z0-9_-]+/sb_\1_***/g' \
    -e 's/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/***/g' \
    -e 's/[0-9a-f]{32,}/***/g' \
    -e 's#(postgres(ql)?://[^:/ ]+:)[^@ ]+@#\1***@#g' \
    -e "s/^/[$label] /" || status=$?
  echo "[$label] fim: código $status, $((SECONDS - started))s"
  return "$status"
}

if (($# == 0 || $# % 2)); then
  echo "Uso: $0 <rótulo> <comando> [...]" >&2
  exit 2
fi

total_started=$SECONDS
while (($#)); do
  run_preparation "$1" "$2" </dev/null &
  labels+=("$1")
  pgids+=("$!")
  shift 2
done

# Aguarda todas, mesmo após uma falha: cada código é verificado separadamente.
failed=()
for index in "${!pgids[@]}"; do
  status=0
  wait "${pgids[$index]}" || status=$?
  if ((status)); then failed+=("${labels[$index]} (código $status)"); fi
done
echo "Preparação total: $((SECONDS - total_started))s"

if ((${#failed[@]})); then
  terminate_groups # descendentes que tenham sobrevivido à falha
  printf 'Falhou: %s\n' "${failed[@]}" >&2
  exit 1
fi
