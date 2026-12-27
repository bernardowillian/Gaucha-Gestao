-- D01: recuperação emergencial do administrador por operador local privilegiado.
-- Nenhuma função é concedida a clientes nem ao serviço Identity. A senha nunca passa pelo banco.
begin;

-- Coloca o alvo em quarentena e encerra as sessões antes de qualquer troca no Auth.
-- Sem linha no retorno, o alvo não é um administrador ativo e nada mudou.
create function private.identity_recovery_begin(p_email text)
returns table(user_id uuid, operation_id uuid) language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_user uuid;
  v_operation uuid := pg_catalog.gen_random_uuid();
begin
  if not private.identity_enabled() then return; end if;
  select u.id into v_user from auth.users u
    join core.profiles p on p.id = u.id and p.active
    join core.user_role_assignments a on a.user_id = u.id and a.active and a.scope_type = 'global'
    join core.roles r on r.id = a.role_id and r.active and r.key = 'platform_administrator'
    where pg_catalog.lower(u.email) = pg_catalog.lower(p_email) and u.email_confirmed_at is not null;
  if v_user is null then return; end if;
  perform private.identity_lock(v_user, false);
  update private.identity_operations set status = 'rejected', completed_at = pg_catalog.now()
    where target_id = v_user and status = 'in_progress';
  insert into private.identity_credentials as c (user_id, state, operation_id)
    values (v_user, 'quarantined', v_operation)
    on conflict (user_id) do update
      set state = 'quarantined', generation = c.generation + 1, operation_id = v_operation, managed = true;
  delete from private.identity_admissions where user_id = v_user;
  delete from auth.sessions where user_id = v_user;
  insert into core.system_audit_log(module, action, entity_type, entity_id, correlation_id, metadata)
    values ('core', 'identity_recovery_started', 'identity', v_user::text, v_operation::text,
      pg_catalog.jsonb_build_object('operator', 'local_privileged', 'database_role', session_user));
  return query select v_user, v_operation;
end
$$;

-- Executar somente depois de o Auth confirmar a senha nova.
create function private.identity_recovery_finish(p_user uuid, p_operation uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  if not private.identity_enabled() then return false; end if;
  perform private.identity_lock(p_user, false);
  update private.identity_credentials set state = 'active', generation = generation + 1, operation_id = null
    where user_id = p_user and operation_id = p_operation and state = 'quarantined';
  if not found then return false; end if;
  delete from private.identity_admissions where user_id = p_user;
  delete from auth.sessions where user_id = p_user;
  insert into core.system_audit_log(module, action, entity_type, entity_id, correlation_id, metadata)
    values ('core', 'identity_recovery_complete', 'identity', p_user::text, p_operation::text,
      pg_catalog.jsonb_build_object('operator', 'local_privileged', 'database_role', session_user));
  return true;
end
$$;

revoke all on function private.identity_recovery_begin(text), private.identity_recovery_finish(uuid,uuid)
  from public, anon, authenticated, gg_identity;
do $$
begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function private.identity_recovery_begin(text), private.identity_recovery_finish(uuid,uuid)
      from service_role;
  end if;
end $$;

commit;
