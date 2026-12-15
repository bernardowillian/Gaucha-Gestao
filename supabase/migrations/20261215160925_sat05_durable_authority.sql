begin;

-- Registro privado do Core. A SAT-05 cadastra a tupla e guarda a geração
-- observada. Nenhum gatilho do Core consulta tabelas de trabalho do módulo.
create table private.sat05_authority_guard (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 0
);
insert into private.sat05_authority_guard default values;
create table private.sat05_authority_watch (
  actor_id uuid not null,
  unit_id uuid not null,
  permission_key text not null check (permission_key in ('satisfaction.document.ingest','satisfaction.page.recover')),
  effective boolean not null default true,
  generation bigint not null default 0,
  primary key (actor_id,unit_id,permission_key)
);
create index sat05_authority_watch_unit on private.sat05_authority_watch(unit_id);
create table private.sat05_authority_losses (
  actor_id uuid not null,
  unit_id uuid not null,
  permission_key text not null,
  generation bigint not null,
  occurred_at timestamptz not null default pg_catalog.clock_timestamp(),
  source_relation name not null,
  primary key (actor_id,unit_id,permission_key,generation),
  foreign key (actor_id,unit_id,permission_key) references private.sat05_authority_watch
);
alter table private.sat05_authority_guard enable row level security;
alter table private.sat05_authority_watch enable row level security;
alter table private.sat05_authority_losses enable row level security;

grant select(singleton,revision),update(revision) on private.sat05_authority_guard to satisfaction_session_executor;
grant select,insert,update(effective,generation) on private.sat05_authority_watch to satisfaction_session_executor;
grant insert(actor_id,unit_id,permission_key,generation,source_relation) on private.sat05_authority_losses to satisfaction_session_executor;
create policy sat05_guard_executor on private.sat05_authority_guard to satisfaction_session_executor using (true) with check (true);
create policy sat05_watch_executor on private.sat05_authority_watch to satisfaction_session_executor using (true) with check (true);
create policy sat05_losses_executor on private.sat05_authority_losses for insert to satisfaction_session_executor with check (true);

-- O guard precede os locks da pesquisa e do trabalho. Leitores simultâneos
-- usam SHARE. Mudanças de autoridade escrevem a linha antes das linhas Core.
-- O UPDATE também força a falha de snapshots antigos em REPEATABLE READ.
create function private.sat05_lock_authority()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from private.sat05_authority_guard where singleton for share;
  if not found then raise exception 'Registro de autoridade indisponível' using errcode = '42501'; end if;
end
$$;

create function private.sat05_serialize_core_authority()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update private.sat05_authority_guard set revision = revision+1 where singleton;
  if not found then raise exception 'Registro de autoridade indisponível' using errcode = '42501'; end if;
  return null;
end
$$;

create function private.sat05_refresh_core_authority()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_ids uuid[];
  v_roles uuid[];
  v_keys text[];
begin
  case tg_table_name
    when 'profiles' then v_ids := array[old.id,new.id];
    when 'units' then v_ids := array[old.id,new.id];
    when 'user_role_assignments' then v_ids := array[old.user_id,new.user_id];
    when 'roles' then v_roles := array[old.id,new.id];
    when 'role_permissions' then
      v_roles := array[old.role_id,new.role_id];
      v_keys := array[old.permission_key,new.permission_key];
    when 'permissions' then v_keys := array[old.key,new.key];
    else raise exception 'Origem de autoridade desconhecida' using errcode = '42501';
  end case;
  if v_keys is not null
      and not (v_keys && array['satisfaction.document.ingest','satisfaction.page.recover']) then return null; end if;
  with current_authority as materialized (
    select w.actor_id,w.unit_id,w.permission_key,
      private.sat05_origin_active(w.actor_id,w.unit_id,w.permission_key,false) as effective
    from private.sat05_authority_watch w
    where (v_ids is null or case when tg_table_name = 'units' then w.unit_id else w.actor_id end = any(v_ids))
      and (v_keys is null or w.permission_key = any(v_keys))
      and (v_roles is null or exists (
        select from core.user_role_assignments a where a.role_id = any(v_roles)
          and a.user_id = w.actor_id and a.active
          and (a.scope_type = 'global' or a.scope_type = 'unit' and a.unit_id = w.unit_id)
      ))
  ), changed as (
    update private.sat05_authority_watch w set effective = c.effective,
      generation = w.generation + case when c.effective then 0 else 1 end
    from current_authority c
    where (w.actor_id,w.unit_id,w.permission_key) = (c.actor_id,c.unit_id,c.permission_key)
      and w.effective <> c.effective
    returning w.actor_id,w.unit_id,w.permission_key,w.generation,w.effective
  )
  insert into private.sat05_authority_losses(actor_id,unit_id,permission_key,generation,source_relation)
    select actor_id,unit_id,permission_key,generation,tg_table_name from changed where not effective;
  return null;
end
$$;

create function private.sat05_capture_authority(p_actor uuid,p_unit uuid,p_key text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_generation bigint;
begin
  perform private.sat05_lock_authority();
  if not private.sat05_origin_active(p_actor,p_unit,p_key,false) then
    raise exception 'Autoridade de origem indisponível' using errcode = '42501';
  end if;
  insert into private.sat05_authority_watch(actor_id,unit_id,permission_key)
    values (p_actor,p_unit,p_key) on conflict do nothing;
  select generation into strict v_generation from private.sat05_authority_watch
    where actor_id = p_actor and unit_id = p_unit and permission_key = p_key and effective;
  return v_generation;
end
$$;

create function private.sat05_authority_matches(p_actor uuid,p_unit uuid,p_key text,p_generation bigint)
returns boolean language sql security definer set search_path = '' as $$
  select exists (
    select from private.sat05_authority_watch where actor_id = p_actor and unit_id = p_unit
      and permission_key = p_key and effective and generation = p_generation
  )
$$;

grant satisfaction_session_executor to postgres with inherit false,set true;
grant create on schema private to satisfaction_session_executor;
do $$
declare
  v_function text;
  v_relation text;
  v_events text;
  v_def text[][] := array[
    ['units','update of active or delete'], ['profiles','update of active or delete'],
    ['roles','update of active'], ['permissions','insert or update of active,key or delete'],
    ['user_role_assignments','insert or update of active,user_id,role_id,scope_type,unit_id or delete'],
    ['role_permissions','insert or update of role_id,permission_key or delete']
  ];
  v_row text[];
begin
  foreach v_function in array array[
    'sat05_lock_authority()', 'sat05_serialize_core_authority()', 'sat05_refresh_core_authority()',
    'sat05_capture_authority(uuid,uuid,text)', 'sat05_authority_matches(uuid,uuid,text,bigint)'
  ] loop
    execute 'revoke all on function private.' || v_function || ' from public,anon,authenticated';
    if pg_catalog.to_regrole('service_role') is not null then
      execute 'revoke all on function private.' || v_function || ' from service_role';
    end if;
  end loop;
  foreach v_row slice 1 in array v_def loop
    v_relation := v_row[1];
    v_events := v_row[2];
    execute pg_catalog.format('create trigger sat05_serialize_authority before %s on core.%I
      for each statement execute function private.sat05_serialize_core_authority()',v_events,v_relation);
    execute pg_catalog.format('create trigger sat05_record_authority after %s on core.%I
      for each row execute function private.sat05_refresh_core_authority()',v_events,v_relation);
  end loop;
  foreach v_function in array array[
    'sat05_lock_authority()', 'sat05_serialize_core_authority()', 'sat05_refresh_core_authority()',
    'sat05_capture_authority(uuid,uuid,text)', 'sat05_authority_matches(uuid,uuid,text,bigint)'
  ] loop
    execute 'alter function private.' || v_function || ' owner to satisfaction_session_executor';
  end loop;
end
$$;
set local role satisfaction_session_executor;
grant execute on function private.sat05_lock_authority()
  to satisfaction_work_executor,satisfaction_human_ingest_executor,satisfaction_transfer_executor;
grant execute on function private.sat05_capture_authority(uuid,uuid,text) to satisfaction_human_ingest_executor;
grant execute on function private.sat05_authority_matches(uuid,uuid,text,bigint)
  to satisfaction_work_executor,satisfaction_transfer_executor,satisfaction_storage_executor;
reset role;
revoke create on schema private from satisfaction_session_executor;
revoke satisfaction_session_executor from postgres;

alter table satisfaction_control.jobs add column origin_generation bigint check (origin_generation >= 0);
-- Um trabalho anterior sem geração verificável exige decisão humana.
update satisfaction_control.jobs set state = 'suspended',version = version+1,fence = fence+1
  where state in ('queued','leased');
alter table satisfaction_control.jobs add constraint sat05_active_job_generation
  check (state not in ('queued','leased') or origin_generation is not null);

create function satisfaction_control.capture_job_authority()
returns trigger language plpgsql set search_path = '' as $$
declare v_unit uuid;
begin
  if tg_op = 'INSERT' or (old.state in ('failed','suspended') and new.state = 'queued') then
    select unit_id into strict v_unit from satisfaction.researches where id = new.research_id;
    new.origin_generation := private.sat05_capture_authority(
      coalesce(new.resumed_by,new.accepted_by),v_unit,new.permission_key);
  end if;
  return new;
end
$$;
revoke all on function satisfaction_control.capture_job_authority() from public,anon,authenticated;
do $$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_control.capture_job_authority() from service_role;
  end if;
end $$;
grant execute on function satisfaction_control.capture_job_authority() to satisfaction_human_ingest_executor;
create trigger sat05_capture_job_authority before insert or update of state on satisfaction_control.jobs
for each row execute function satisfaction_control.capture_job_authority();

grant satisfaction_work_executor,satisfaction_human_ingest_executor,satisfaction_transfer_executor,satisfaction_storage_executor
  to postgres with inherit false,set true;
grant create on schema satisfaction_work,satisfaction_control to satisfaction_work_executor;
grant create on schema public to satisfaction_human_ingest_executor;
grant create on schema satisfaction_transfer to satisfaction_transfer_executor;
grant create on schema satisfaction to satisfaction_storage_executor;

set local role satisfaction_work_executor;
create or replace function satisfaction_work.claim()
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
  perform private.sat05_lock_authority();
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
  if not private.sat05_authority_matches(coalesce(v_job.resumed_by,v_job.accepted_by),v_consumer.unit_id,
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

reset role;

create or replace function satisfaction_control.lock_attempt(p_attempt uuid, p_fence bigint)
returns satisfaction_control.attempts language plpgsql set search_path = '' as $$
declare
  v_attempt satisfaction_control.attempts%rowtype;
  v_job satisfaction_control.jobs%rowtype;
  v_consumer satisfaction_control.consumers%rowtype;
begin
  if not satisfaction_control.runtime_enabled() then return null; end if;
  perform private.sat05_lock_authority();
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
  if not private.sat05_authority_matches(coalesce(v_job.resumed_by,v_job.accepted_by),v_consumer.unit_id,
    v_job.permission_key,v_job.origin_generation) then
    update satisfaction_control.jobs set state = 'suspended', version = version+1, fence = fence+1 where id = v_job.id;
    return null;
  end if;
  return v_attempt;
end
$$;

create or replace function satisfaction_control.lock_ingestion(p_operation uuid)
returns satisfaction_control.operations language plpgsql set search_path = '' as $$
declare
  v_operation satisfaction_control.operations%rowtype;
  v_research record;
  v_batch_version bigint;
begin
  select * into v_operation from satisfaction_control.operations
    where id = p_operation and actor_id = satisfaction_control.human_actor_id();
  if not found or not satisfaction_control.runtime_enabled() then
    raise exception 'Operação indisponível' using errcode = '42501';
  end if;
  perform private.sat05_lock_authority();
  select r.unit_id, r.version, r.closed_at into v_research from satisfaction.researches r
    where r.id = v_operation.research_id for update;
  if not found or v_research.unit_id <> v_operation.unit_id then
    raise exception 'Operação indisponível' using errcode = '42501';
  end if;
  select b.version into v_batch_version from satisfaction.batches b where b.id = v_operation.batch_id
    and b.research_id = v_operation.research_id for update;
  select * into strict v_operation from satisfaction_control.operations where id = p_operation for update;
  if v_operation.session_id is distinct from satisfaction_control.human_session_id()
      or v_operation.generation is distinct from private.identity_application_generation(v_operation.actor_id, v_operation.session_id)
      or not private.has_unit_permission('satisfaction.document.ingest', v_operation.unit_id)
      or not private.sat05_unit_active(v_operation.unit_id, true) then
    raise exception 'Operação indisponível' using errcode = '42501';
  end if;
  if v_research.closed_at is not null or v_research.version <> v_operation.research_version
      or v_operation.batch_version is distinct from v_batch_version
      or v_operation.expires_at <= pg_catalog.clock_timestamp() then
    raise exception 'Abertura vencida ou versão alterada' using errcode = 'PT409';
  end if;
  return v_operation;
end
$$;

create or replace function satisfaction_control.human_job_transition(p_job uuid,p_version bigint,p_request uuid,p_reason text,p_action text)
returns bigint language plpgsql set search_path = '' as $$
declare
  v_job satisfaction_control.jobs%rowtype;
  v_event satisfaction_control.job_events%rowtype;
  v_actor uuid := satisfaction_control.human_actor_id();
  v_session uuid := satisfaction_control.human_session_id();
  v_unit uuid;
  v_closed timestamptz;
  v_reason text := pg_catalog.btrim(p_reason);
begin
  if not satisfaction_control.runtime_enabled() or private.identity_application_generation(v_actor,v_session) is null then
    raise exception 'Operação indisponível' using errcode = '42501';
  end if;
  if p_action not in ('retry','cancel') or p_request is null or v_reason is null or pg_catalog.length(v_reason) not between 1 and 500 then
    raise exception 'Decisão inválida' using errcode = '22023';
  end if;
  if p_action = 'retry' then perform private.sat05_lock_authority(); end if;
  select * into v_job from satisfaction_control.jobs where id = p_job;
  if not found then raise exception 'Trabalho indisponível' using errcode = '42501'; end if;
  select unit_id,closed_at into v_unit,v_closed from satisfaction.researches where id = v_job.research_id for update;
  if not found or not private.has_unit_permission('satisfaction.job.manage',v_unit) then
    raise exception 'Trabalho indisponível' using errcode = '42501';
  end if;
  perform 1 from satisfaction.batches where id = v_job.batch_id for update;
  select * into strict v_job from satisfaction_control.jobs where id = p_job for update;
  select * into v_event from satisfaction_control.job_events where job_id = p_job and request_id = p_request;
  if found then
    if (v_event.actor_id,v_event.action,v_event.reason,v_event.previous_version) is distinct from (v_actor,p_action,v_reason,p_version) then
      raise exception 'Decisão divergente' using errcode = 'PT409';
    end if;
    return v_event.version;
  end if;
  if v_job.version is distinct from p_version or (p_action='cancel' and v_job.state in ('complete','cancelled'))
      or (p_action='retry' and (v_job.state not in ('failed','suspended') or v_job.attempt_count >= 3
        or v_closed is not null or not private.sat05_unit_active(v_unit,true)
        or not private.has_unit_permission(v_job.permission_key,v_unit))) then
    raise exception 'Trabalho ou pesquisa indisponível para a transição' using errcode = 'PT409';
  end if;
  update satisfaction_control.jobs set
    state = case when p_action = 'cancel' then 'cancelled' else 'queued' end,
    resumed_by = case when p_action = 'retry' then v_actor else resumed_by end,
    version = version+1, fence = fence+1
  where id = p_job returning version into v_job.version;
  insert into satisfaction_control.job_events(job_id,request_id,actor_id,action,previous_version,version,reason)
  values (p_job,p_request,v_actor,p_action,p_version,v_job.version,v_reason);
  return v_job.version;
end
$$;

set local role satisfaction_human_ingest_executor;
create or replace function public.sat05_begin(p_research uuid, p_research_version bigint, p_request uuid,
  p_batch uuid default null, p_batch_version bigint default null)
returns table(operation_id uuid, body_started boolean, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := satisfaction_control.human_actor_id();
  v_session uuid := satisfaction_control.human_session_id();
  v_generation bigint := private.identity_application_generation(v_actor, v_session);
  v_research record;
  v_existing satisfaction_control.operations%rowtype;
  v_clock timestamptz;
begin
  if v_generation is null or not satisfaction_control.runtime_enabled() then
    raise exception 'Operação indisponível' using errcode = '42501';
  end if;
  if p_request is null or (p_batch is null) <> (p_batch_version is null) then
    raise exception 'Abertura inválida' using errcode = '22023';
  end if;
  perform private.sat05_lock_authority();
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sat05:begin', 0));
  select r.unit_id, r.version, r.closed_at into v_research from satisfaction.researches r where r.id = p_research for update;
  if not found then raise exception 'Operação indisponível' using errcode = '42501'; end if;
  if v_generation is distinct from private.identity_application_generation(v_actor, v_session)
      or not private.has_unit_permission('satisfaction.document.ingest', v_research.unit_id)
      or not private.sat05_unit_active(v_research.unit_id, true) then
    raise exception 'Operação indisponível' using errcode = '42501';
  end if;
  v_clock := pg_catalog.clock_timestamp();
  select * into v_existing from satisfaction_control.operations o where o.actor_id = v_actor and o.request_id = p_request;
  if found then
    if v_existing.research_id <> p_research or v_existing.research_version <> p_research_version
        or v_existing.create_batch <> (p_batch is null) or (p_batch is not null and v_existing.batch_id <> p_batch)
        or v_existing.requested_batch_version is distinct from p_batch_version
        or v_existing.session_id <> v_session or v_existing.generation <> v_generation
        or v_existing.expires_at <= v_clock then
      raise exception 'Abertura não reutilizável' using errcode = 'PT409';
    end if;
    return query select v_existing.id, false, v_existing.expires_at;
    return;
  end if;
  if v_research.closed_at is not null or v_research.version is distinct from p_research_version
      or (p_batch is not null and not exists (
        select 1 from satisfaction.batches b where b.id = p_batch and b.research_id = p_research
          and b.version = p_batch_version
      )) then raise exception 'Pesquisa ou lote alterado' using errcode = 'PT409'; end if;
  if (select count(*) from satisfaction_control.operations o
      where o.actor_id = v_actor and o.opened_at > v_clock - interval '10 minutes') >= 10
      or (select count(*) from satisfaction_control.operations o
        where o.unit_id = v_research.unit_id and o.opened_at > v_clock - interval '10 minutes') >= 30
      or (select count(*) from satisfaction_control.operations o
        where o.closed_at is null and o.expires_at > v_clock) >= 2
      or exists (select 1 from satisfaction_control.operations o
        where o.actor_id = v_actor and o.closed_at is null and o.expires_at > v_clock) then
    raise exception 'Cota de ingestão indisponível' using errcode = 'PT429';
  end if;
  insert into satisfaction_control.operations as o
    (actor_id, session_id, generation, unit_id, research_id, research_version, batch_id, requested_batch_version, batch_version,
      create_batch, request_id, expires_at)
  values (v_actor, v_session, v_generation, v_research.unit_id, p_research, p_research_version,
    coalesce(p_batch, pg_catalog.gen_random_uuid()), p_batch_version, p_batch_version, p_batch is null, p_request, v_clock + interval '30 minutes')
  returning o.* into v_existing;
  return query select v_existing.id, true, v_existing.expires_at;
end
$$;
reset role;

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
  perform private.sat05_lock_authority();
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
        and private.sat05_unit_active(c.unit_id)
        and private.sat05_authority_matches(coalesce(j.resumed_by,j.accepted_by),c.unit_id,j.permission_key,j.origin_generation)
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
      and private.sat05_authority_matches(coalesce(j.resumed_by,j.accepted_by),c.unit_id,j.permission_key,j.origin_generation)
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

revoke create on schema satisfaction_work,satisfaction_control from satisfaction_work_executor;
revoke create on schema public from satisfaction_human_ingest_executor;
revoke create on schema satisfaction_transfer from satisfaction_transfer_executor;
revoke create on schema satisfaction from satisfaction_storage_executor;
revoke satisfaction_work_executor,satisfaction_human_ingest_executor,satisfaction_transfer_executor,satisfaction_storage_executor from postgres;

commit;
