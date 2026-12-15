begin;

-- A intenção de um UUID novo pertence ao Core. O GoTrue grava app_metadata
-- depois do INSERT, ainda na transação de criação administrativa.
create table private.technical_provision_intents (
  user_id uuid primary key,
  expires_at timestamptz not null default (pg_catalog.clock_timestamp() + interval '5 minutes')
);
alter table private.technical_provision_intents enable row level security;
revoke all on private.technical_provision_intents from public, anon, authenticated;

create table private.technical_identities (
  user_id uuid primary key references auth.users(id),
  marker_confirmed boolean not null,
  classified_at timestamptz not null default pg_catalog.clock_timestamp()
);
alter table private.technical_identities enable row level security;
revoke all on private.technical_identities from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on private.technical_identities from service_role;
  end if;
end $acl$;

-- A sessão vinculada tem uma linha bloqueável fora do schema interno do GoTrue.
-- Seu encerramento é registrado na mesma transação que encerra a sessão Auth.
create table private.bound_technical_sessions (
  session_id uuid primary key,
  user_id uuid not null references private.technical_identities(user_id),
  revoked_at timestamptz
);
alter table private.bound_technical_sessions enable row level security;
revoke all on private.bound_technical_sessions from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on private.bound_technical_sessions from service_role;
  end if;
end $acl$;

do $$
declare
  v_role pg_catalog.pg_roles%rowtype;
begin
  if pg_catalog.to_regrole('core_profile_provision_executor') is null then
    create role core_profile_provision_executor
      nologin noinherit nocreaterole nocreatedb noreplication nobypassrls;
  end if;
  select * into strict v_role from pg_catalog.pg_roles where rolname = 'core_profile_provision_executor';
  if v_role.rolcanlogin or v_role.rolinherit or v_role.rolsuper or v_role.rolcreaterole
      or v_role.rolcreatedb or v_role.rolreplication or v_role.rolbypassrls
      or exists (
        select 1 from pg_catalog.pg_auth_members m where m.member = v_role.oid or (
          m.roleid = v_role.oid and (m.member <> 'postgres'::regrole
            or m.inherit_option or m.set_option or not m.admin_option)
        )
      ) then raise exception 'Executor de perfil com privilégios ou membros inesperados'; end if;
end
$$;
grant core_profile_provision_executor to postgres with inherit false, set true;
grant usage on schema core, private to core_profile_provision_executor;
grant insert (user_id,marker_confirmed), select (user_id,marker_confirmed), update (marker_confirmed) on private.technical_identities
  to core_profile_provision_executor;
grant select (user_id,expires_at), delete on private.technical_provision_intents to core_profile_provision_executor;
grant insert (id, display_name, active) on core.profiles to core_profile_provision_executor;
create policy technical_profile_classify on private.technical_identities
  for insert to core_profile_provision_executor with check (true);
create policy technical_profile_classification_read on private.technical_identities
  for select to core_profile_provision_executor using (true);
create policy technical_profile_mark_confirmed on private.technical_identities
  for update to core_profile_provision_executor using (not marker_confirmed) with check (marker_confirmed);
create policy technical_intent_read on private.technical_provision_intents
  for select to core_profile_provision_executor using (true);
create policy technical_intent_consume on private.technical_provision_intents
  for delete to core_profile_provision_executor using (true);
create policy technical_profile_provision on core.profiles
  for insert to core_profile_provision_executor with check (true);

create function private.is_technical_identity(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.technical_identities where user_id = p_user)
$$;
revoke all on function private.is_technical_identity(uuid) from public, anon, authenticated;
grant execute on function private.is_technical_identity(uuid) to authenticated;

create or replace function private.create_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_technical boolean;
begin
  delete from private.technical_provision_intents where user_id = new.id and expires_at > pg_catalog.clock_timestamp();
  v_technical := found;
  if v_technical then
    insert into private.technical_identities(user_id,marker_confirmed)
      values (new.id,coalesce(pg_catalog.to_jsonb(new)->'raw_app_meta_data'->>'gg_identity_kind' = 'technical',false));
  end if;
  insert into core.profiles(id, display_name, active)
  values (new.id, coalesce(nullif(pg_catalog.left(pg_catalog.btrim(new.raw_user_meta_data->>'display_name'), 160), ''), 'Novo usuário'), not v_technical);
  return new;
end
$$;

create function private.confirm_technical_marker() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if pg_catalog.to_jsonb(new)->'raw_app_meta_data'->>'gg_identity_kind' = 'technical' then
    update private.technical_identities set marker_confirmed = true where user_id = new.id and not marker_confirmed;
  end if;
  return new;
end
$$;
create function private.require_technical_marker() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from private.technical_identities where user_id = new.id and not marker_confirmed) then
    raise exception 'Provisionamento técnico sem marcador GoTrue' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function private.confirm_technical_marker(), private.require_technical_marker() from public, anon, authenticated;
create trigger sat05_confirm_technical_marker after update on auth.users
  for each row execute function private.confirm_technical_marker();
create constraint trigger sat05_require_technical_marker after insert on auth.users
  deferrable initially deferred for each row execute function private.require_technical_marker();

revoke all on function private.create_profile() from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function private.create_profile() from service_role;
  end if;
end $acl$;
grant create on schema private to core_profile_provision_executor;
alter function private.is_technical_identity(uuid) owner to core_profile_provision_executor;
alter function private.create_profile() owner to core_profile_provision_executor;
alter function private.confirm_technical_marker() owner to core_profile_provision_executor;
alter function private.require_technical_marker() owner to core_profile_provision_executor;
revoke create on schema private from core_profile_provision_executor;
revoke core_profile_provision_executor from postgres;

-- Protege também escritas privilegiadas dos fluxos ordinários que passam por RLS
-- com o proprietário de funções já existentes. O perfil nasce inativo.
create function private.guard_technical_profile() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.active and private.is_technical_identity(new.id) then
    raise exception 'Perfil técnico indisponível para ativação' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function private.guard_technical_profile() from public, anon, authenticated;
create trigger guard_technical_profile before insert or update of active on core.profiles
  for each row execute function private.guard_technical_profile();

create function private.guard_technical_human_assignment() returns trigger
language plpgsql set search_path = '' as $$
begin
  if private.is_technical_identity(new.user_id) then
    raise exception 'Identidade técnica indisponível para vínculo humano' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function private.guard_technical_human_assignment() from public, anon, authenticated;
create trigger guard_technical_role_assignment before insert or update of user_id on core.user_role_assignments
  for each row execute function private.guard_technical_human_assignment();
create trigger guard_technical_identity_credential before insert or update of user_id on private.identity_credentials
  for each row execute function private.guard_technical_human_assignment();
create trigger guard_technical_identity_operator before insert or update of user_id on private.identity_operators
  for each row execute function private.guard_technical_human_assignment();
create trigger guard_technical_identity_admission before insert or update of user_id on private.identity_admissions
  for each row execute function private.guard_technical_human_assignment();

create policy profiles_exclude_technical on core.profiles as restrictive
  for all to authenticated using (not private.is_technical_identity(id))
  with check (not private.is_technical_identity(id));

create or replace function core.user_directory(p_search text default '',p_inactive boolean default false)
returns table(id uuid,display_name text,active boolean,version integer,created_at timestamptz,
 updated_at timestamptz,email text,last_sign_in_at timestamptz)
language sql stable security definer set search_path='' as $$
 select p.id,p.display_name,p.active,p.version,p.created_at,p.updated_at,u.email::text,u.last_sign_in_at
 from core.profiles p join auth.users u on u.id=p.id
 where private.is_active_user()
  and (private.has_global_permission('admin.user.read') or private.has_global_permission('admin.user.manage'))
  and (p_inactive or p.active)
  and not private.is_technical_identity(p.id)
  and (coalesce(btrim(p_search),'')='' or (
   select p.display_name ilike q or u.email::text ilike q
   from (select '%'||replace(replace(replace(left(btrim(p_search),160),'\','\\'),'%','\%'),'_','\_')||'%' as q) s))
 order by p.display_name,p.id
$$;

create or replace function private.identity_request_allowed() returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_claims jsonb;
  v_session text;
begin
  if private.is_technical_identity(auth.uid()) then return false; end if;
  if not private.identity_enabled() then
    return not exists (select 1 from private.identity_credentials where user_id = auth.uid() and managed);
  end if;
  v_claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_session := v_claims->>'session_id';
  if v_claims->>'is_anonymous' = 'true' or v_session is null
      or v_session !~ '^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$' then
    return false;
  end if;
  return coalesce(private.identity_session_purpose(auth.uid(), v_session::uuid) = 'application', false);
end
$$;

commit;
