-- SAT-05: consumidor técnico compartilhado. A unidade vem da pesquisa do trabalho.
-- Consumidores de unidade fixa continuam restritos à própria unidade.
begin;

alter table satisfaction_control.consumers
  add column all_units boolean not null default false,
  alter column unit_id drop not null,
  add constraint sat05_consumer_scope check (all_units = (unit_id is null));
create unique index sat05_one_shared_consumer on satisfaction_control.consumers (all_units) where all_units;

grant satisfaction_session_executor, satisfaction_work_executor, satisfaction_transfer_executor,
  satisfaction_storage_executor to postgres with inherit false, set true;

-- Ingresso e Storage não leem pesquisas. Recebem somente a unidade de uma pesquisa.
grant usage on schema satisfaction to satisfaction_session_executor;
grant select (id, unit_id) on satisfaction.researches to satisfaction_session_executor;
create policy sat05_unit_resolution on satisfaction.researches for select to satisfaction_session_executor using (true);
create function private.sat05_research_unit(p_research uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select r.unit_id from satisfaction.researches r where r.id = p_research
$$;
revoke all on function private.sat05_research_unit(uuid) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function private.sat05_research_unit(uuid) from service_role;
  end if;
end $acl$;
grant execute on function private.sat05_research_unit(uuid)
  to satisfaction_transfer_executor, satisfaction_storage_executor;
grant create on schema private to satisfaction_session_executor;
alter function private.sat05_research_unit(uuid) owner to satisfaction_session_executor;
revoke create on schema private from satisfaction_session_executor;

-- Registro feito uma única vez pelo operador privilegiado. Nenhum cliente o executa.
create function satisfaction_control.register_shared_consumer(p_user uuid, p_login name)
returns void language plpgsql set search_path = '' as $$
declare
  v_oid oid;
begin
  if p_login is null or p_login !~ '^satisfaction_consumer_[a-z0-9_]{1,32}$' then
    raise exception 'Nome do login incompatível' using errcode = '22023';
  end if;
  if not private.is_technical_identity(p_user) or not exists (
    select 1 from core.profiles p where p.id = p_user and not p.active
  ) then
    raise exception 'Consumidor indisponível' using errcode = '42501';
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
  insert into satisfaction_control.consumers(user_id, sql_role, role_oid, all_units)
    values (p_user, p_login, v_oid, true);
  insert into satisfaction_control.consumer_events(consumer_id, generation, action)
    values (p_user, 1, 'register');
end
$$;
revoke all on function satisfaction_control.register_shared_consumer(uuid,name) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_control.register_shared_consumer(uuid,name) from service_role;
  end if;
end $acl$;

grant create on schema satisfaction_work to satisfaction_work_executor;
grant create on schema satisfaction_transfer to satisfaction_transfer_executor;
grant create on schema satisfaction to satisfaction_storage_executor;

set local role satisfaction_work_executor;
create or replace function satisfaction_work.claim()
returns table(attempt_id uuid, fence bigint, object_key text, sha256 bytea, byte_size integer,
  page_number integer, page_count integer, proof uuid, expires_at timestamptz, form_model text)
language plpgsql security definer set search_path = '' as $$
declare
  v_consumer satisfaction_control.consumers%rowtype;
  v_job satisfaction_control.jobs%rowtype;
  v_attempt satisfaction_control.attempts%rowtype;
  v_file satisfaction_control.files%rowtype;
  v_job_id uuid;
  v_unit uuid;
  v_clock timestamptz;
begin
  if not satisfaction_control.runtime_enabled() then return; end if;
  select * into v_consumer from satisfaction_control.consumers where role_oid = (session_user::regrole)::oid
    and sql_role = session_user and enabled;
  if not found then return; end if;
  select j.id into v_job_id from satisfaction_control.jobs j join satisfaction.researches r on r.id = j.research_id
    where (v_consumer.all_units or r.unit_id = v_consumer.unit_id)
      and (j.state = 'queued' or j.state = 'leased' and exists (select 1 from satisfaction_control.attempts a
        where a.job_id = j.id and a.fence = j.fence and (a.state <> 'leased' or a.expires_at <= pg_catalog.clock_timestamp())))
    order by j.accepted_at,j.id limit 1 for update of r skip locked;
  if not found then return; end if;
  select * into strict v_job from satisfaction_control.jobs where id = v_job_id;
  select r.unit_id into strict v_unit from satisfaction.researches r where r.id = v_job.research_id;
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
  if not private.sat05_lock_job_authority(coalesce(v_job.resumed_by,v_job.accepted_by),v_unit,
    v_job.permission_key,v_job.origin_generation) then
    update satisfaction_control.jobs set state = 'suspended', version = version+1, fence = satisfaction_control.jobs.fence+1
      where id = v_job.id;
    return;
  end if;
  if v_job.attempt_count >= 3 then
    update satisfaction_control.attempts a set state = 'expired'
      where a.job_id = v_job.id and a.fence = v_job.fence and a.state = 'leased';
    update satisfaction_control.jobs j set state = 'failed', version = j.version+1, fence = j.fence+1
      where j.id = v_job.id;
    return;
  end if;
  select * into v_file from satisfaction_control.files where id = v_job.document_id and state = 'confirmed';
  if not found then
    -- Um erro aqui repetiria o mesmo item e pararia a fila de todas as unidades.
    update satisfaction_control.attempts a set state = 'expired'
      where a.job_id = v_job.id and a.fence = v_job.fence and a.state = 'leased';
    update satisfaction_control.jobs j set state = 'failed', version = j.version+1, fence = j.fence+1
      where j.id = v_job.id;
    return;
  end if;
  update satisfaction_control.attempts a set state = 'expired' where a.state = 'leased' and a.expires_at <= v_clock
    and (a.consumer_id = v_consumer.user_id or a.job_id = v_job.id);
  update satisfaction_control.jobs j set state = 'leased', version = j.version+1, fence = j.fence+1, attempt_count = j.attempt_count+1
    where j.id = v_job.id returning j.* into v_job;
  insert into satisfaction_control.attempts as a (job_id,ordinal,consumer_id,role_oid,session_id,generation,job_version,fence,expires_at)
    values (v_job.id,v_job.attempt_count,v_consumer.user_id,v_consumer.role_oid,v_consumer.session_id,v_consumer.generation,
      v_job.version,v_job.fence,v_clock + interval '120 seconds') returning a.* into v_attempt;
  return query select v_attempt.id,v_attempt.fence,v_job.document_id::text || '.pdf',v_file.sha256,v_file.bytes,
    v_job.page_number,v_file.pages,v_attempt.transfer_proof,v_attempt.expires_at,
    (select r.form_model from satisfaction.researches r where r.id = v_job.research_id);
end
$$;
reset role;

create or replace function satisfaction_control.lock_attempt(p_attempt uuid, p_fence bigint)
returns satisfaction_control.attempts language plpgsql set search_path = '' as $$
declare
  v_attempt satisfaction_control.attempts%rowtype;
  v_job satisfaction_control.jobs%rowtype;
  v_consumer satisfaction_control.consumers%rowtype;
  v_unit uuid;
begin
  if not satisfaction_control.runtime_enabled() then return null; end if;
  select * into v_attempt from satisfaction_control.attempts where id = p_attempt
    and role_oid = (session_user::regrole)::oid and fence = p_fence;
  if not found then return null; end if;
  select * into strict v_job from satisfaction_control.jobs where id = v_attempt.job_id;
  select unit_id into strict v_unit from satisfaction.researches where id = v_job.research_id for update;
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
  if not private.sat05_lock_job_authority(coalesce(v_job.resumed_by,v_job.accepted_by),v_unit,
    v_job.permission_key,v_job.origin_generation) then
    update satisfaction_control.jobs set state = 'suspended', version = version+1, fence = fence+1 where id = v_job.id;
    return null;
  end if;
  return v_attempt;
end
$$;

set local role satisfaction_transfer_executor;
create or replace function satisfaction_transfer.authorize_transfer(p_actor uuid, p_session uuid, p_bucket text,
  p_key text, p_method text, p_proof uuid, p_finish uuid default null)
returns table(transfer_id uuid, byte_size integer, storage_id uuid, storage_version text)
language plpgsql security definer set search_path = '' as $$
declare
  v_file satisfaction_control.files%rowtype;
  v_operation satisfaction_control.operations%rowtype;
  v_attempt satisfaction_control.attempts%rowtype;
  v_bytes integer;
  v_generation bigint;
  v_expiry timestamptz;
  v_clock timestamptz;
  v_object uuid;
  v_storage_id uuid;
  v_storage_version text;
  v_id uuid;
begin
  if session_user <> 'satisfaction_transfer_login' or p_actor is null or p_session is null or p_proof is null
      or not satisfaction_control.runtime_enabled()
      or p_method is null or p_method not in ('GET','POST') or p_key is null or p_bucket is null
      or not (p_bucket = 'satisfaction-originals' and p_key ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}[.]pdf$'
      or p_bucket = 'satisfaction-evidence' and p_key ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}[.]png$') then
    return;
  end if;
  v_object := pg_catalog.left(p_key,36)::uuid;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sat05:transfer:' || p_bucket || '/' || p_key, 0));
  v_clock := pg_catalog.clock_timestamp();
  if p_bucket = 'satisfaction-originals' then
    select * into v_file from satisfaction_control.files where id = v_object;
    if not found then return; end if;
    v_bytes := v_file.bytes;
  end if;
  if v_file.transfer_proof = p_proof and v_file.state in ('reserved','uncertain','verified') then
    select * into v_operation from satisfaction_control.operations o where o.id = v_file.operation_id
      and o.actor_id = p_actor and o.session_id = p_session and o.closed_at is null and o.expires_at > v_clock;
    if not found or v_operation.generation is distinct from private.identity_application_generation(p_actor,p_session)
      or not private.sat05_unit_active(v_operation.unit_id)
      or not private.sat05_origin_active(p_actor,v_operation.unit_id,'satisfaction.document.ingest',false)
      or (p_method = 'POST' and v_file.state = 'verified') then return; end if;
    v_generation := v_operation.generation;
    v_expiry := v_operation.expires_at;
  else
    select a.* into v_attempt from satisfaction_control.attempts a
      join satisfaction_control.consumers c on c.user_id = a.consumer_id
      join satisfaction_control.jobs j on j.id = a.job_id
      where a.transfer_proof = p_proof and a.consumer_id = p_actor and a.session_id = p_session
        and a.state = 'leased' and a.expires_at > v_clock and j.state = 'leased'
        and j.fence = a.fence and j.version = a.job_version and c.enabled and c.session_id = a.session_id
        and c.generation = a.generation and c.role_oid = a.role_oid
        and private.sat05_unit_active(coalesce(c.unit_id,private.sat05_research_unit(j.research_id)))
        and private.sat05_lock_job_authority(coalesce(j.resumed_by,j.accepted_by),coalesce(c.unit_id,private.sat05_research_unit(j.research_id)),j.permission_key,j.origin_generation)
        and (p_bucket <> 'satisfaction-originals' or (p_method = 'GET' and v_file.state = 'confirmed' and j.document_id = v_file.id));
    if not found or not private.bound_technical_session_live(p_actor,p_session,false) then return; end if;
    v_generation := v_attempt.generation;
    v_expiry := v_attempt.expires_at;
    v_file.id := null;
    if p_bucket = 'satisfaction-evidence' then
      select e.bytes into v_bytes from satisfaction_control.evidence e where e.id = v_object
        and e.attempt_id = v_attempt.id;
      if not found then return; end if;
    end if;
  end if;
  if p_finish is not null then
    update satisfaction_control.transfer_debits t set finished_at = v_clock
    where t.id = p_finish and t.actor_id = p_actor and t.session_id = p_session and t.generation = v_generation
      and t.method = p_method and t.bucket = p_bucket and t.object_key = p_key
      and t.file_id is not distinct from v_file.id and t.attempt_id is not distinct from v_attempt.id
      and t.finished_at is null returning t.id into v_id;
    if found then return query select v_id, v_bytes, null::uuid, null::text; end if;
    return;
  end if;
  if (select count(*) from satisfaction_control.transfer_debits t where t.bucket = p_bucket and t.object_key = p_key
        and t.method = p_method and (t.file_id = v_file.id or t.attempt_id = v_attempt.id)) >= 3
      or exists (select 1 from satisfaction_control.transfer_debits t where t.bucket = p_bucket and t.object_key = p_key
        and t.finished_at is null and t.expires_at > v_clock) then return; end if;
  select o.id, o.version into v_storage_id, v_storage_version from storage.objects o
    where o.bucket_id = p_bucket and o.name = p_key;
  -- Requer uma conferência de ausência/identidade por chave exata antes de novo POST.
  -- Mesmo que a tentativa chegue ao Storage com objeto ausente, o débito fica registrado.
  insert into satisfaction_control.transfer_debits as t
    (file_id, attempt_id, actor_id, session_id, generation, fence, bucket, object_key, method, expires_at)
  values (v_file.id, v_attempt.id, p_actor, p_session, v_generation, v_attempt.fence, p_bucket, p_key, p_method,
    least(v_expiry, v_clock + interval '35 seconds')) returning t.id into v_id;
  return query select v_id, v_bytes, v_storage_id, v_storage_version;
end
$$;
reset role;

set local role satisfaction_storage_executor;
create or replace function satisfaction.sat05_technical_object_allowed(p_bucket text,p_name text) returns boolean
language sql security definer set search_path = '' as $$
  select satisfaction_control.runtime_enabled() and exists (
    select 1 from satisfaction_control.transfer_debits d
    join satisfaction_control.attempts a on a.id = d.attempt_id
    join satisfaction_control.consumers c on c.user_id = a.consumer_id
    join satisfaction_control.jobs j on j.id = a.job_id
    where d.bucket = p_bucket and d.object_key = p_name and d.finished_at is null
      and d.expires_at > pg_catalog.clock_timestamp() and d.actor_id = satisfaction_control.human_actor_id()
      and d.session_id = satisfaction_control.human_session_id()
      and c.enabled and c.generation = a.generation and d.generation = a.generation
      and c.session_id = a.session_id and d.session_id = a.session_id
      and c.role_oid = a.role_oid and a.state = 'leased' and j.state = 'leased'
      and a.expires_at > pg_catalog.clock_timestamp() and j.version = a.job_version and j.fence = a.fence and d.fence = a.fence
      and private.bound_technical_session_live(c.user_id,c.session_id,false)
      and private.sat05_authority_matches(coalesce(j.resumed_by,j.accepted_by),coalesce(c.unit_id,private.sat05_research_unit(j.research_id)),j.permission_key,j.origin_generation)
      and (
        p_bucket = 'satisfaction-originals' and d.method = 'GET'
          and storage.allow_only_operation('storage.object.get_authenticated') and p_name = j.document_id::text || '.pdf'
          and exists (select 1 from satisfaction_control.files f where f.id = j.document_id and f.state = 'confirmed')
        or p_bucket = 'satisfaction-evidence' and (
          d.method = 'GET' and storage.allow_only_operation('storage.object.get_authenticated')
          or d.method = 'POST' and storage.allow_only_operation('storage.object.upload')
        ) and exists (select 1 from satisfaction_control.evidence e where e.attempt_id = a.id and p_name = e.id::text || '.png')
      )
  )
$$;
reset role;

revoke create on schema satisfaction_work from satisfaction_work_executor;
revoke create on schema satisfaction_transfer from satisfaction_transfer_executor;
revoke create on schema satisfaction from satisfaction_storage_executor;
revoke satisfaction_session_executor, satisfaction_work_executor, satisfaction_transfer_executor,
  satisfaction_storage_executor from postgres;

commit;
