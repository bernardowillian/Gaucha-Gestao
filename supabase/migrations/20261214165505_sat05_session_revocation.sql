begin;

do $$
declare
  v_name name;
  v_role pg_catalog.pg_roles%rowtype;
begin
  foreach v_name in array array['core_technical_session_executor']::name[] loop
    if pg_catalog.to_regrole(v_name) is null then
      begin
        execute pg_catalog.format('create role %I nologin noinherit nocreaterole nocreatedb noreplication nobypassrls', v_name);
      exception when duplicate_object or unique_violation then null;
      end;
    end if;
    select * into strict v_role from pg_catalog.pg_roles where rolname = v_name;
    if v_role.rolcanlogin or v_role.rolinherit or v_role.rolsuper or v_role.rolcreaterole
        or v_role.rolcreatedb or v_role.rolreplication or v_role.rolbypassrls or exists (
          select 1 from pg_catalog.pg_auth_members m where m.member = v_role.oid or (
            m.roleid = v_role.oid and (m.member <> 'postgres'::regrole
              or m.inherit_option or m.set_option or not m.admin_option)
          )
        ) then raise exception 'Executor SAT-05 com privilégios ou membros inesperados'; end if;
  end loop;
end
$$;

grant core_technical_session_executor to postgres with inherit false, set true;
grant usage on schema private to core_technical_session_executor, satisfaction_session_executor;
grant select (session_id, user_id), update (revoked_at) on private.bound_technical_sessions
  to core_technical_session_executor;
grant select (session_id, user_id, revoked_at), update (revoked_at) on private.bound_technical_sessions
  to satisfaction_session_executor;
create policy bound_session_read on private.bound_technical_sessions for select
  to core_technical_session_executor, satisfaction_session_executor using (true);
create policy bound_session_revoke on private.bound_technical_sessions for update
  to core_technical_session_executor using (true) with check (revoked_at is not null);
create policy bound_session_lock on private.bound_technical_sessions for update
  to satisfaction_session_executor using (true) with check (false);

grant execute on function private.identity_live_session(uuid,uuid) to satisfaction_session_executor;

create function private.revoke_bound_technical_session() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update private.bound_technical_sessions set revoked_at = pg_catalog.clock_timestamp()
  where session_id = old.id and user_id = old.user_id;
  return old;
end
$$;
revoke all on function private.revoke_bound_technical_session() from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function private.revoke_bound_technical_session() from service_role;
  end if;
end $acl$;
create trigger sat05_revoke_bound_technical_session before delete on auth.sessions
  for each row execute function private.revoke_bound_technical_session();

create function private.bound_technical_session_live(p_user uuid, p_session uuid, p_lock boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_lock then
    perform 1 from private.bound_technical_sessions where session_id = p_session and user_id = p_user
      and revoked_at is null for share;
  else
    perform 1 from private.bound_technical_sessions where session_id = p_session and user_id = p_user
      and revoked_at is null;
  end if;
  return found and private.identity_live_session(p_user, p_session);
end
$$;
revoke all on function private.bound_technical_session_live(uuid,uuid,boolean) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function private.bound_technical_session_live(uuid,uuid,boolean) from service_role;
  end if;
end $acl$;
grant execute on function private.bound_technical_session_live(uuid,uuid,boolean)
  to satisfaction_work_executor, satisfaction_transfer_executor;

grant create on schema private to core_technical_session_executor, satisfaction_session_executor;
alter function private.revoke_bound_technical_session() owner to core_technical_session_executor;
grant satisfaction_session_executor to postgres with inherit false, set true;
alter function private.bound_technical_session_live(uuid,uuid,boolean) owner to satisfaction_session_executor;
revoke create on schema private from core_technical_session_executor, satisfaction_session_executor;
revoke core_technical_session_executor, satisfaction_session_executor from postgres;

commit;
