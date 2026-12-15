begin;

grant satisfaction_session_executor, satisfaction_work_executor to postgres with inherit false, set true;

-- A execução durável verifica a concessão atual do titular no Core. A sessão
-- humana que aceitou o trabalho não é uma credencial do worker.
grant select(id, active), update(active) on core.profiles, core.roles to satisfaction_session_executor;
grant select (user_id, role_id, active, scope_type, unit_id), update (active)
  on core.user_role_assignments to satisfaction_session_executor;
grant select (role_id, permission_key) on core.role_permissions to satisfaction_session_executor;
grant select (key, active) on core.permissions to satisfaction_session_executor;
do $$
declare v_relation text;
begin
  foreach v_relation in array array['profiles','roles','user_role_assignments','role_permissions','permissions'] loop
    execute pg_catalog.format('create policy sat05_authority_read on core.%I for select to satisfaction_session_executor using (true)', v_relation);
  end loop;
  foreach v_relation in array array['profiles','roles','user_role_assignments'] loop
    execute pg_catalog.format('create policy sat05_authority_lock on core.%I for update to satisfaction_session_executor using (true) with check (false)', v_relation);
  end loop;
end
$$;
create function private.sat05_origin_active(p_actor uuid, p_unit uuid, p_permission text, p_lock boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_permission not in ('satisfaction.document.ingest','satisfaction.page.recover')
      or not private.sat05_unit_active(p_unit,p_lock) then return false; end if;
  if p_lock then
    perform 1 from core.profiles where id = p_actor and active for share;
    if not found then return false; end if;
    perform 1 from core.user_role_assignments a join core.roles r on r.id = a.role_id and r.active
    where a.user_id = p_actor and a.active and (a.scope_type = 'global' or a.scope_type = 'unit' and a.unit_id = p_unit)
    order by r.id, a.role_id for share of a,r;
  end if;
  return exists (
    select 1 from core.profiles u join core.user_role_assignments a on a.user_id = u.id and a.active
    join core.roles r on r.id = a.role_id and r.active
    join core.role_permissions rp on rp.role_id = r.id
    join core.permissions p on p.key = rp.permission_key and p.active
    where u.id = p_actor and u.active and p.key = p_permission
      and (a.scope_type = 'global' or a.scope_type = 'unit' and a.unit_id = p_unit)
  );
end
$$;
revoke all on function private.sat05_origin_active(uuid,uuid,text,boolean) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function private.sat05_origin_active(uuid,uuid,text,boolean) from service_role;
  end if;
end $acl$;
grant execute on function private.sat05_origin_active(uuid,uuid,text,boolean)
  to satisfaction_work_executor, satisfaction_transfer_executor, satisfaction_ingest_executor;
grant create on schema private to satisfaction_session_executor;
alter function private.sat05_origin_active(uuid,uuid,text,boolean) owner to satisfaction_session_executor;
revoke create on schema private from satisfaction_session_executor;
revoke satisfaction_session_executor from postgres;

grant usage on schema satisfaction, satisfaction_control, satisfaction_work, private to satisfaction_work_executor;
grant select on satisfaction_control.settings, satisfaction_control.consumers, satisfaction_control.jobs,
  satisfaction_control.attempts, satisfaction_control.files, satisfaction_control.evidence to satisfaction_work_executor;
grant update (generation) on satisfaction_control.consumers to satisfaction_work_executor;
grant update (state, version, fence, attempt_count) on satisfaction_control.jobs to satisfaction_work_executor;
grant insert (job_id, ordinal, consumer_id, role_oid, session_id, generation, job_version, fence, expires_at),
  update (state, reason, expires_at) on satisfaction_control.attempts to satisfaction_work_executor;
grant insert (attempt_id,document_id,page_number,algorithm,kind,indicator,bytes,sha256)
  on satisfaction_control.evidence to satisfaction_work_executor;
grant select(id, unit_id, version), update (updated_at) on satisfaction.researches to satisfaction_work_executor;
grant select(id, research_id, version), update (status) on satisfaction.batches to satisfaction_work_executor;
grant select (document_id,page_number,recovery_version,disposition), update (status) on satisfaction.pages to satisfaction_work_executor;
grant execute on function satisfaction_control.runtime_enabled(), private.identity_enabled() to satisfaction_work_executor;

do $$
declare v_relation text;
begin
  foreach v_relation in array array['settings','consumers','jobs','attempts','files','evidence'] loop
    execute pg_catalog.format('create policy sat05_worker_read on satisfaction_control.%I for select to satisfaction_work_executor using (true)', v_relation);
  end loop;
  foreach v_relation in array array['researches','batches','pages'] loop
    execute pg_catalog.format('create policy sat05_worker_read on satisfaction.%I for select to satisfaction_work_executor using (true)', v_relation);
    execute pg_catalog.format('create policy sat05_worker_lock on satisfaction.%I for update to satisfaction_work_executor using (true) with check (false)', v_relation);
  end loop;
end
$$;
create policy sat05_consumer_worker_lock on satisfaction_control.consumers for update to satisfaction_work_executor
  using (role_oid = (session_user::regrole)::oid) with check (false);
create policy sat05_job_worker_update on satisfaction_control.jobs for update to satisfaction_work_executor
  using (true) with check (true);
create policy sat05_attempt_worker_update on satisfaction_control.attempts for update to satisfaction_work_executor
  using (true) with check (true);
create policy sat05_attempt_worker_insert on satisfaction_control.attempts for insert to satisfaction_work_executor
  with check (role_oid = (session_user::regrole)::oid);
create policy sat05_evidence_worker_insert on satisfaction_control.evidence for insert to satisfaction_work_executor
  with check (exists (select 1 from satisfaction_control.attempts a where a.id = attempt_id
    and a.role_oid = (session_user::regrole)::oid and a.state = 'leased'));

create function satisfaction_work.claim()
returns table(attempt_id uuid, fence bigint, object_key text, sha256 bytea, byte_size integer,
  page_number integer, page_count integer, proof uuid, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_consumer satisfaction_control.consumers%rowtype;
  v_job satisfaction_control.jobs%rowtype;
  v_attempt satisfaction_control.attempts%rowtype;
  v_file satisfaction_control.files%rowtype;
  v_job_id uuid;
  v_clock timestamptz;
begin
  if not satisfaction_control.runtime_enabled() then return; end if;
  select * into v_consumer from satisfaction_control.consumers where role_oid = (session_user::regrole)::oid
    and sql_role = session_user and enabled;
  if not found then return; end if;
  select j.id into v_job_id from satisfaction_control.jobs j join satisfaction.researches r on r.id = j.research_id
    where r.unit_id = v_consumer.unit_id
      and (j.state = 'queued' or j.state = 'leased' and exists (select 1 from satisfaction_control.attempts a
        where a.job_id = j.id and a.fence = j.fence and (a.state <> 'leased' or a.expires_at <= pg_catalog.clock_timestamp())))
    order by j.accepted_at,j.id limit 1 for update of r skip locked;
  if not found then return; end if;
  select * into strict v_job from satisfaction_control.jobs where id = v_job_id;
  perform 1 from satisfaction.batches where id = v_job.batch_id for update;
  if v_job.page_number is not null then
    perform 1 from satisfaction.pages p where p.document_id = v_job.document_id and p.page_number = v_job.page_number for update;
  end if;
  select * into v_consumer from satisfaction_control.consumers where role_oid = (session_user::regrole)::oid
    and sql_role = session_user and enabled for update;
  if not found or not private.bound_technical_session_live(v_consumer.user_id,v_consumer.session_id,true) then return; end if;
  select * into v_job from satisfaction_control.jobs where id = v_job_id for update skip locked;
  if not found or v_job.state not in ('queued','leased') then return; end if;
  v_clock := pg_catalog.clock_timestamp();
  if exists (select 1 from satisfaction_control.attempts a where a.job_id = v_job.id
      and a.fence = v_job.fence and a.state = 'leased' and a.expires_at > v_clock)
      or exists (select 1 from satisfaction_control.attempts a where a.consumer_id = v_consumer.user_id
        and a.state = 'leased' and a.expires_at > v_clock)
      or (select count(*) from satisfaction_control.attempts a where a.consumer_id = v_consumer.user_id
        and a.started_at > v_clock - interval '10 minutes') >= 60 then return; end if;
  if v_job.attempt_count >= 3 then
    update satisfaction_control.attempts a set state = 'expired'
      where a.job_id = v_job.id and a.fence = v_job.fence and a.state = 'leased';
    update satisfaction_control.jobs j set state = 'failed', version = j.version+1, fence = j.fence+1
      where j.id = v_job.id;
    return;
  end if;
  if not private.sat05_origin_active(coalesce(v_job.resumed_by,v_job.accepted_by),v_consumer.unit_id,v_job.permission_key,true) then
    update satisfaction_control.jobs set state = 'suspended', version = version+1, fence = satisfaction_control.jobs.fence+1
      where id = v_job.id;
    return;
  end if;
  select * into v_file from satisfaction_control.files where id = v_job.document_id and state = 'confirmed';
  if not found then raise exception 'Original confirmado indisponível' using errcode = 'PT409'; end if;
  update satisfaction_control.attempts a set state = 'expired' where a.state = 'leased' and a.expires_at <= v_clock
    and (a.consumer_id = v_consumer.user_id or a.job_id = v_job.id);
  update satisfaction_control.jobs j set state = 'leased', version = j.version+1, fence = j.fence+1, attempt_count = j.attempt_count+1
    where j.id = v_job.id returning j.* into v_job;
  insert into satisfaction_control.attempts as a (job_id,ordinal,consumer_id,role_oid,session_id,generation,job_version,fence,expires_at)
    values (v_job.id,v_job.attempt_count,v_consumer.user_id,v_consumer.role_oid,v_consumer.session_id,v_consumer.generation,
      v_job.version,v_job.fence,v_clock + interval '120 seconds') returning a.* into v_attempt;
  return query select v_attempt.id,v_attempt.fence,v_job.document_id::text || '.pdf',v_file.sha256,v_file.bytes,
    v_job.page_number,v_file.pages,v_attempt.transfer_proof,v_attempt.expires_at;
end
$$;

create function satisfaction_control.lock_attempt(p_attempt uuid, p_fence bigint)
returns satisfaction_control.attempts language plpgsql set search_path = '' as $$
declare
  v_attempt satisfaction_control.attempts%rowtype;
  v_job satisfaction_control.jobs%rowtype;
  v_consumer satisfaction_control.consumers%rowtype;
begin
  if not satisfaction_control.runtime_enabled() then return null; end if;
  select * into v_attempt from satisfaction_control.attempts where id = p_attempt
    and role_oid = (session_user::regrole)::oid and fence = p_fence;
  if not found then return null; end if;
  select * into strict v_job from satisfaction_control.jobs where id = v_attempt.job_id;
  perform 1 from satisfaction.researches where id = v_job.research_id for update;
  perform 1 from satisfaction.batches where id = v_job.batch_id for update;
  if v_job.page_number is not null then
    perform 1 from satisfaction.pages where document_id = v_job.document_id and page_number = v_job.page_number for update;
  end if;
  select * into v_consumer from satisfaction_control.consumers where user_id = v_attempt.consumer_id
    and role_oid = (session_user::regrole)::oid and sql_role = session_user and enabled for update;
  if not found or v_consumer.generation <> v_attempt.generation or v_consumer.session_id <> v_attempt.session_id
      or not private.bound_technical_session_live(v_consumer.user_id,v_consumer.session_id,true) then return null; end if;
  select * into strict v_job from satisfaction_control.jobs where id = v_attempt.job_id for update;
  select * into strict v_attempt from satisfaction_control.attempts where id = p_attempt for update;
  if v_attempt.state <> 'leased' or v_attempt.expires_at <= pg_catalog.clock_timestamp()
      or v_job.state <> 'leased' or v_job.fence <> p_fence or v_job.version <> v_attempt.job_version then return null; end if;
  if not private.sat05_origin_active(coalesce(v_job.resumed_by,v_job.accepted_by),v_consumer.unit_id,v_job.permission_key,true) then
    update satisfaction_control.attempts set state = 'revoked', reason = 'origin' where id = p_attempt;
    update satisfaction_control.jobs set state = 'suspended', version = version+1, fence = fence+1 where id = v_job.id;
    return null;
  end if;
  return v_attempt;
end
$$;

create function satisfaction_work.renew(p_attempt uuid, p_fence bigint) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  v_attempt satisfaction_control.attempts%rowtype := satisfaction_control.lock_attempt(p_attempt,p_fence);
begin
  if v_attempt.id is null then return null; end if;
  update satisfaction_control.attempts set expires_at = pg_catalog.clock_timestamp() + interval '120 seconds'
    where id = v_attempt.id returning expires_at into v_attempt.expires_at;
  return v_attempt.expires_at;
end
$$;

create function satisfaction_work.fail(p_attempt uuid, p_fence bigint, p_reason text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_attempt satisfaction_control.attempts%rowtype := satisfaction_control.lock_attempt(p_attempt,p_fence);
begin
  if v_attempt.id is null then return false; end if;
  if p_reason is null or p_reason not in ('transport','timeout','integrity','processing','malformed') then
    raise exception 'Motivo inválido' using errcode = '22023';
  end if;
  update satisfaction_control.attempts set state = 'failed', reason = p_reason where id = v_attempt.id;
  update satisfaction_control.jobs set version = version+1, fence = fence+1,
    state = case when attempt_count < 3 and p_reason in ('transport','timeout') then 'queued' else 'failed' end
    where id = v_attempt.job_id;
  return true;
end
$$;

create function satisfaction_work.plan_evidence(p_attempt uuid,p_fence bigint,p_page integer,p_algorithm text,
  p_kind text,p_indicator text,p_bytes integer,p_sha256 bytea) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_attempt satisfaction_control.attempts%rowtype := satisfaction_control.lock_attempt(p_attempt,p_fence);
  v_job satisfaction_control.jobs%rowtype;
  v_evidence satisfaction_control.evidence%rowtype;
begin
  if v_attempt.id is null then return null; end if;
  select * into strict v_job from satisfaction_control.jobs where id = v_attempt.job_id;
  if (v_job.page_number is not null and v_job.page_number is distinct from p_page) or not exists (
    select 1 from satisfaction.pages p where p.document_id = v_job.document_id and p.page_number = p_page
  ) then raise exception 'Página indisponível para a tentativa' using errcode = '42501'; end if;
  select * into v_evidence from satisfaction_control.evidence where attempt_id = v_attempt.id and page_number = p_page
    and kind = p_kind and indicator is not distinct from p_indicator;
  if found then
    if (v_evidence.algorithm,v_evidence.bytes,v_evidence.sha256) is distinct from (p_algorithm,p_bytes,p_sha256) then
      raise exception 'Evidência divergente' using errcode = 'PT409';
    end if;
    return v_evidence.id;
  end if;
  if (select coalesce(sum(bytes),0) from satisfaction_control.evidence where attempt_id = v_attempt.id) + p_bytes > 536870912 then
    raise exception 'Cota de evidências indisponível' using errcode = 'PT429';
  end if;
  insert into satisfaction_control.evidence(attempt_id,document_id,page_number,algorithm,kind,indicator,bytes,sha256)
    values (v_attempt.id,v_job.document_id,p_page,p_algorithm,p_kind,p_indicator,p_bytes,p_sha256)
    returning id into v_evidence.id;
  return v_evidence.id;
end
$$;

revoke all on function satisfaction_control.lock_attempt(uuid,bigint) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_control.lock_attempt(uuid,bigint) from service_role;
  end if;
end $acl$;
grant execute on function satisfaction_control.lock_attempt(uuid,bigint) to satisfaction_work_executor;
revoke all on function satisfaction_work.claim(), satisfaction_work.renew(uuid,bigint), satisfaction_work.fail(uuid,bigint,text),
  satisfaction_work.plan_evidence(uuid,bigint,integer,text,text,text,integer,bytea) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_work.claim(), satisfaction_work.renew(uuid,bigint), satisfaction_work.fail(uuid,bigint,text), satisfaction_work.plan_evidence(uuid,bigint,integer,text,text,text,integer,bytea) from service_role;
  end if;
end $acl$;
grant create on schema satisfaction_work to satisfaction_work_executor;
alter function satisfaction_work.claim() owner to satisfaction_work_executor;
alter function satisfaction_work.renew(uuid,bigint) owner to satisfaction_work_executor;
alter function satisfaction_work.fail(uuid,bigint,text) owner to satisfaction_work_executor;
alter function satisfaction_work.plan_evidence(uuid,bigint,integer,text,text,text,integer,bytea) owner to satisfaction_work_executor;
revoke create on schema satisfaction_work from satisfaction_work_executor;
revoke satisfaction_work_executor from postgres;

commit;
