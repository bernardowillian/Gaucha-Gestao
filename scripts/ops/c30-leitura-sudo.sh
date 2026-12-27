#!/usr/bin/env bash
# Diagnóstico privilegiado da C30, somente leitura. Ver docs/operations/C30_INSTALLATION.md.
# Não altera estado, não lê conteúdo de tabelas além de contagens, não imprime variáveis de
# ambiente, segredos ou nomes de objetos e não executa nada dentro de contêineres do ERP.
set -u
export LC_ALL=C
p=gaucha-staging
idle() { nice -n 19 ionice -c 3 "$@"; }

[ "$(id -u)" = 0 ] || { echo "execute com sudo"; exit 1; }
db=$(docker ps -q --filter "label=com.docker.compose.project=$p" --filter label=com.docker.compose.service=db)
[ "$(printf '%s\n' "$db" | grep -c .)" = 1 ] || { echo "banco do projeto $p nao identificado"; exit 1; }
# Sessão somente leitura, sem espera por locks e com prazo por comando.
q() {
  docker exec -e PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=30s -c lock_timeout=2s' \
    "$db" psql -w -U supabase_admin -d postgres -XAt -v ON_ERROR_STOP=1 -c "$1"
}

echo "== host"; uname -r; grep PRETTY_NAME /etc/os-release; nproc; free -h; python3 --version
echo "== docker"; docker version --format 'engine {{.Server.Version}}'; docker compose version
echo "== containers"; docker ps -a --format '{{.Label "com.docker.compose.project"}} {{.Names}} {{.Image}} {{.Status}}'
echo "== redes"; for n in $(docker network ls -q); do
  docker network inspect -f '{{.Name}}{{range .IPAM.Config}} {{.Subnet}}{{end}}' "$n"
done
echo "== rotas"; ip -4 route show
echo "== portas em escuta"; ss -lnt
echo "== volumes"; docker volume ls --format '{{.Name}}'
echo "== imagens"; docker image ls --format '{{.Repository}}:{{.Tag}} {{.Size}}'
echo "== tamanho do banco"; q "select pg_size_pretty(pg_database_size(current_database()))"
echo "== ledger"; q "select to_regclass('infra_control.migrations'), to_regclass('supabase_migrations.schema_migrations')"
q "select count(*), max(version) from infra_control.migrations" || echo "ledger infra_control ausente"
echo "== contagens por tabela"; q "select n.nspname||'.'||c.relname||' '||(xpath('/row/c/text()', query_to_xml(format('select count(*) c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind='r' and n.nspname not in ('pg_catalog','information_schema','extensions','vault','net','cron','realtime','pgsodium') order by 1"
echo "== objetos de storage"; q "select bucket_id, count(*), coalesce(sum((metadata->>'size')::bigint),0) from storage.objects group by 1 order by 1"
echo "== espaco"; df -h / /armazenamento2
for d in /armazenamento2/gaucha-gestao/staging/* /armazenamento2/erp-contratos-temp /var/backups/gaucha-gestao/staging; do
  if [ -e "$d" ]; then idle du -sh "$d"; else echo "ausente $d"; fi
done
ls -l /var/backups/gaucha-gestao/staging
echo "== smart"; for d in /dev/sda /dev/sdb; do echo "-- $d"; smartctl -H -A -l error "$d"; done
echo "== firewall"; ufw status verbose
echo "== fim"
