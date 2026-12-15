begin;

create schema satisfaction_control;
create schema satisfaction_ingest;
create schema satisfaction_work;
create schema satisfaction_transfer;
revoke all on schema satisfaction_control, satisfaction_ingest, satisfaction_work,
  satisfaction_transfer from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on schema satisfaction_control, satisfaction_ingest, satisfaction_work, satisfaction_transfer from service_role;
  end if;
end $acl$;

-- A configuração e as credenciais ficam desabilitadas até a verificação operacional.
do $$
declare
  v_name name;
  v_role pg_catalog.pg_roles%rowtype;
begin
  foreach v_name in array array[
    'satisfaction_ingest_login', 'satisfaction_transfer_login',
    'satisfaction_ingest_executor', 'satisfaction_work_executor', 'satisfaction_transfer_executor'
  ]::name[] loop
    if pg_catalog.to_regrole(v_name) is null then
      execute pg_catalog.format(
        'create role %I nologin noinherit nocreaterole nocreatedb noreplication nobypassrls connection limit 2', v_name
      );
    end if;
    select * into strict v_role from pg_catalog.pg_roles where rolname = v_name;
    if v_role.rolcanlogin or v_role.rolinherit or v_role.rolsuper or v_role.rolcreaterole
        or v_role.rolcreatedb or v_role.rolreplication or v_role.rolbypassrls
        or v_role.rolconnlimit <> 2 or exists (
          select 1 from pg_catalog.pg_auth_members m where m.member = v_role.oid or (
            m.roleid = v_role.oid and (m.member <> 'postgres'::regrole
              or m.inherit_option or m.set_option or not m.admin_option)
          )
        ) then
      raise exception 'Papel SAT-05 preexistente incompatível';
    end if;
  end loop;
end
$$;

create table satisfaction_control.settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false
);
insert into satisfaction_control.settings default values;

create table satisfaction_control.consumers (
  user_id uuid primary key references private.technical_identities(user_id),
  sql_role name not null unique check (sql_role ~ '^satisfaction_consumer_[a-z0-9_]{1,32}$'),
  role_oid oid not null unique,
  unit_id uuid not null references core.units(id),
  generation bigint not null default 1 check (generation > 0),
  enabled boolean not null default false,
  session_id uuid unique,
  revoked_session_id uuid,
  check (enabled = (session_id is not null)),
  check (session_id is null or session_id is distinct from revoked_session_id)
);

create table satisfaction_control.consumer_events (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  consumer_id uuid not null references satisfaction_control.consumers(user_id),
  generation bigint not null,
  action text not null check (action in ('register', 'bind', 'disable')),
  operator_role name not null default session_user,
  occurred_at timestamptz not null default pg_catalog.clock_timestamp()
);

alter table satisfaction_control.settings enable row level security;
alter table satisfaction_control.consumers enable row level security;
alter table satisfaction_control.consumer_events enable row level security;
revoke all on all tables in schema satisfaction_control from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on all tables in schema satisfaction_control from service_role;
  end if;
end $acl$;

create function satisfaction_control.runtime_enabled() returns boolean
language sql stable set search_path = '' as $$
  select private.identity_enabled() and exists (
    select 1 from satisfaction_control.settings where singleton and enabled
  )
$$;

create function satisfaction_control.register_consumer(p_user uuid, p_login name, p_unit uuid)
returns void language plpgsql set search_path = '' as $$
declare
  v_oid oid;
begin
  if p_login is null or p_login !~ '^satisfaction_consumer_[a-z0-9_]{1,32}$' then
    raise exception 'Nome do login incompatível' using errcode = '22023';
  end if;
  if not private.is_technical_identity(p_user) or not exists (
    select 1 from core.profiles p where p.id = p_user and not p.active
  ) or not exists (select 1 from core.units u where u.id = p_unit and u.active) then
    raise exception 'Consumidor ou unidade indisponível' using errcode = '42501';
  end if;
  execute pg_catalog.format(
    'create role %I nologin noinherit nocreaterole nocreatedb noreplication nobypassrls connection limit 2', p_login
  );
  execute pg_catalog.format('grant usage on schema satisfaction_work to %I', p_login);
  execute pg_catalog.format(
    'grant execute on function satisfaction_work.claim(), satisfaction_work.renew(uuid,bigint),
     satisfaction_work.plan_evidence(uuid,bigint,integer,text,text,text,integer,bytea),
     satisfaction_work.complete(uuid,bigint,jsonb), satisfaction_work.fail(uuid,bigint,text) to %I', p_login
  );
  select oid into strict v_oid from pg_catalog.pg_roles where rolname = p_login;
  insert into satisfaction_control.consumers(user_id, sql_role, role_oid, unit_id)
    values (p_user, p_login, v_oid, p_unit);
  insert into satisfaction_control.consumer_events(consumer_id, generation, action)
    values (p_user, 1, 'register');
end
$$;

-- A administração verifica o bearer no GoTrue interno e fornece a sessão
-- verificada. O banco confere o vínculo persistido e o papel no catálogo.
create function satisfaction_control.bind_consumer(p_user uuid, p_session uuid, p_generation bigint)
returns void language plpgsql set search_path = '' as $$
declare
  v_consumer satisfaction_control.consumers%rowtype;
begin
  select * into strict v_consumer from satisfaction_control.consumers where user_id = p_user for update;
  if not satisfaction_control.runtime_enabled() or v_consumer.enabled
      or v_consumer.generation is distinct from p_generation
      or v_consumer.revoked_session_id is not distinct from p_session
      or not private.is_technical_identity(p_user) or not exists (
        select 1 from core.profiles p where p.id = p_user and not p.active
      ) or exists (select 1 from core.user_role_assignments where user_id = p_user)
      or exists (select 1 from private.identity_credentials where user_id = p_user)
      or exists (select 1 from private.identity_admissions where user_id = p_user)
      or exists (select 1 from pg_catalog.pg_stat_activity where usesysid = v_consumer.role_oid)
      or not exists (
        select 1 from pg_catalog.pg_roles r where r.oid = v_consumer.role_oid and r.rolname = v_consumer.sql_role
          and not (r.rolinherit or r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolreplication or r.rolbypassrls)
          and r.rolconnlimit = 2
          and not exists (select 1 from pg_catalog.pg_auth_members m where m.member = r.oid)
      ) then
    raise exception 'Vínculo técnico indisponível' using errcode = '42501';
  end if;
  perform 1 from auth.sessions s where s.id = p_session and s.user_id = p_user
    and (s.not_after is null or s.not_after > pg_catalog.clock_timestamp()) for share;
  if not found then raise exception 'Sessão técnica indisponível' using errcode = '42501'; end if;
  insert into private.bound_technical_sessions(session_id, user_id) values (p_session, p_user);
  update satisfaction_control.consumers set enabled = true, session_id = p_session where user_id = p_user;
  execute pg_catalog.format('alter role %I login', v_consumer.sql_role);
  insert into satisfaction_control.consumer_events(consumer_id, generation, action)
    values (p_user, p_generation, 'bind');
end
$$;

create function satisfaction_control.disable_consumer(p_user uuid, p_generation bigint)
returns bigint language plpgsql set search_path = '' as $$
declare
  v_consumer satisfaction_control.consumers%rowtype;
begin
  select * into strict v_consumer from satisfaction_control.consumers where user_id = p_user for update;
  if v_consumer.generation is distinct from p_generation or not exists (
    select 1 from pg_catalog.pg_roles where oid = v_consumer.role_oid and rolname = v_consumer.sql_role
  ) then raise exception 'Vínculo técnico desatualizado' using errcode = '40001'; end if;
  execute pg_catalog.format('alter role %I nologin', v_consumer.sql_role);
  update satisfaction_control.consumers
    set enabled = false, generation = generation + 1,
      revoked_session_id = coalesce(session_id, revoked_session_id), session_id = null
    where user_id = p_user returning generation into v_consumer.generation;
  delete from auth.sessions where user_id = p_user;
  insert into satisfaction_control.consumer_events(consumer_id, generation, action)
    values (p_user, v_consumer.generation, 'disable');
  return v_consumer.generation;
end
$$;

-- Executar em uma transação posterior ao commit de disable_consumer. O bloqueio
-- de LOGIN já está visível quando as conexões abertas são encerradas.
create function satisfaction_control.drain_consumer(p_user uuid, p_generation bigint)
returns boolean language plpgsql set search_path = '' as $$
declare
  v_consumer satisfaction_control.consumers%rowtype;
  v_drained boolean;
begin
  select * into strict v_consumer from satisfaction_control.consumers where user_id = p_user for update;
  if v_consumer.enabled or v_consumer.generation is distinct from p_generation or exists (
    select 1 from pg_catalog.pg_roles where oid = v_consumer.role_oid and rolcanlogin
  ) then raise exception 'Vínculo técnico deve estar desabilitado' using errcode = '42501'; end if;
  select coalesce(pg_catalog.bool_and(pg_catalog.pg_terminate_backend(pid, 2000)), true)
    into v_drained from pg_catalog.pg_stat_activity where usesysid = v_consumer.role_oid;
  return v_drained;
end
$$;

revoke all on all functions in schema satisfaction_control from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on all functions in schema satisfaction_control from service_role;
  end if;
end $acl$;

commit;
