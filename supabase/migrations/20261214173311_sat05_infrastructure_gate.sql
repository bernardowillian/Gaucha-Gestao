begin;

-- O proprietário de funções pg_catalog no Compose é supabase_admin. A etapa
-- distinta de administração registra a ACL efetiva, sem forjar o ledger da aplicação.
create table satisfaction_control.platform_changes (
  version text primary key,
  scope text not null check (scope in ('local_dev','disposable_ci')),
  acl_before jsonb not null,
  acl_after jsonb not null,
  applied_at timestamptz not null default pg_catalog.clock_timestamp()
);
alter table satisfaction_control.platform_changes enable row level security;
revoke all on satisfaction_control.platform_changes from public,anon,authenticated;

create or replace function satisfaction_control.runtime_enabled() returns boolean
language sql stable set search_path = '' as $$
  select private.identity_enabled() and exists (
    select 1 from satisfaction_control.settings where singleton and enabled
  ) and not exists (
    select 1 from pg_catalog.pg_proc p where p.oid in (
      'pg_catalog.lo_create(oid)'::regprocedure,
      'pg_catalog.lo_creat(integer)'::regprocedure,
      'pg_catalog.lo_from_bytea(oid,bytea)'::regprocedure,
      'pg_catalog.pg_logical_emit_message(boolean,text,text,boolean)'::regprocedure,
      'pg_catalog.pg_logical_emit_message(boolean,text,bytea,boolean)'::regprocedure
    ) and (
      pg_catalog.has_function_privilege('public',p.oid,'EXECUTE') or exists (
        select 1 from pg_catalog.pg_roles r
        where (r.rolname in ('satisfaction_ingest_login','satisfaction_transfer_login')
          or r.rolname ~ '^satisfaction_consumer_[a-z0-9_]{1,32}$')
          and pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE')
      )
    )
  )
$$;

commit;
