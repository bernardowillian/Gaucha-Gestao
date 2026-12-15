begin;

create table satisfaction_control.jobs (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  research_id uuid not null,
  batch_id uuid not null,
  document_id uuid not null,
  page_number integer,
  expected_page_version bigint check (expected_page_version >= 0),
  accepted_by uuid not null references core.profiles(id),
  resumed_by uuid references core.profiles(id),
  accepted_at timestamptz not null default pg_catalog.clock_timestamp(),
  permission_key text not null check (permission_key in ('satisfaction.document.ingest', 'satisfaction.page.recover')),
  state text not null default 'queued' check (state in ('queued','leased','complete','failed','suspended','cancelled')),
  version bigint not null default 1 check (version > 0),
  fence bigint not null default 0 check (fence >= 0),
  attempt_count integer not null default 0 check (attempt_count between 0 and 3),
  request_id uuid unique,
  check ((page_number is null) = (expected_page_version is null)),
  foreign key (research_id, batch_id, document_id) references satisfaction.documents(research_id, batch_id, id),
  foreign key (document_id, page_number) references satisfaction.pages(document_id, page_number)
);
create unique index sat05_single_document_ingest on satisfaction_control.jobs (document_id) where page_number is null;
create index sat05_job_eligible on satisfaction_control.jobs(accepted_at,id) where state in ('queued','leased');
create index sat05_job_research on satisfaction_control.jobs(research_id,state);

create table satisfaction_control.attempts (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  job_id uuid not null references satisfaction_control.jobs(id),
  ordinal integer not null check (ordinal between 1 and 3),
  consumer_id uuid not null references satisfaction_control.consumers(user_id),
  role_oid oid not null,
  session_id uuid not null,
  generation bigint not null check (generation > 0),
  job_version bigint not null check (job_version > 0),
  fence bigint not null check (fence > 0),
  started_at timestamptz not null default pg_catalog.clock_timestamp(),
  expires_at timestamptz not null,
  transfer_proof uuid not null default pg_catalog.gen_random_uuid(),
  state text not null default 'leased' check (state in ('leased','complete','failed','expired','revoked')),
  reason text,
  unique (job_id, ordinal),
  unique (job_id, fence)
);
create unique index sat05_active_consumer_lease on satisfaction_control.attempts(consumer_id) where state='leased';
create index sat05_attempt_rate on satisfaction_control.attempts(consumer_id,started_at desc);

create table satisfaction_control.evidence (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  attempt_id uuid not null references satisfaction_control.attempts(id),
  document_id uuid not null,
  page_number integer not null,
  algorithm text not null check (length(algorithm) between 1 and 80),
  kind text not null check (kind in ('page','comment','answer')),
  indicator text references satisfaction.indicators(code),
  bytes integer not null check (bytes between 1 and 16777216),
  sha256 bytea not null check (pg_catalog.octet_length(sha256) = 32),
  object_id uuid,
  object_version text,
  verified_at timestamptz,
  foreign key (document_id, page_number) references satisfaction.pages(document_id, page_number),
  unique nulls not distinct (attempt_id, page_number, kind, indicator),
  check ((kind = 'answer') = (indicator is not null)),
  check (pg_catalog.num_nonnulls(object_id,object_version,verified_at) in (0,3))
);

create table satisfaction_control.transfer_debits (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  file_id uuid references satisfaction_control.files(id),
  attempt_id uuid references satisfaction_control.attempts(id),
  actor_id uuid not null,
  session_id uuid not null,
  generation bigint not null check (generation > 0),
  fence bigint,
  bucket text not null check (bucket in ('satisfaction-originals','satisfaction-evidence')),
  object_key text not null,
  method text not null check (method in ('POST','GET')),
  started_at timestamptz not null default pg_catalog.clock_timestamp(),
  expires_at timestamptz not null,
  finished_at timestamptz,
  check (pg_catalog.num_nonnulls(file_id,attempt_id) = 1),
  check ((attempt_id is null) = (fence is null))
);
create index sat05_transfer_file_limits on satisfaction_control.transfer_debits(file_id,bucket,object_key,method) where file_id is not null;
create index sat05_transfer_attempt_limits on satisfaction_control.transfer_debits(attempt_id,bucket,object_key,method) where attempt_id is not null;
create index sat05_transfer_active on satisfaction_control.transfer_debits(bucket,object_key,expires_at) where finished_at is null;

alter table satisfaction_control.jobs enable row level security;
alter table satisfaction_control.attempts enable row level security;
alter table satisfaction_control.evidence enable row level security;
alter table satisfaction_control.transfer_debits enable row level security;
revoke all on satisfaction_control.jobs, satisfaction_control.attempts, satisfaction_control.evidence,
  satisfaction_control.transfer_debits from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on satisfaction_control.jobs, satisfaction_control.attempts, satisfaction_control.evidence, satisfaction_control.transfer_debits from service_role;
  end if;
end $acl$;

grant usage on schema satisfaction_control, satisfaction_transfer, private, storage to satisfaction_transfer_executor;
grant usage on schema satisfaction_transfer to satisfaction_transfer_login;
grant select on satisfaction_control.settings, satisfaction_control.operations, satisfaction_control.files,
  satisfaction_control.jobs, satisfaction_control.attempts, satisfaction_control.consumers,
  satisfaction_control.evidence, satisfaction_control.transfer_debits to satisfaction_transfer_executor;
grant insert (file_id, attempt_id, actor_id, session_id, generation, fence, bucket, object_key, method, expires_at),
  update (finished_at) on satisfaction_control.transfer_debits to satisfaction_transfer_executor;
grant select (id, bucket_id, name, version) on storage.objects to satisfaction_transfer_executor;
create policy sat05_transfer_object_identity on storage.objects for select to satisfaction_transfer_executor
  using (bucket_id in ('satisfaction-originals','satisfaction-evidence'));
grant execute on function satisfaction_control.runtime_enabled(), private.identity_enabled() to satisfaction_transfer_executor;
grant satisfaction_transfer_executor to postgres with inherit false, set true;

do $$
declare
  v_relation text;
begin
  foreach v_relation in array array['settings','operations','files','jobs','attempts','consumers','evidence','transfer_debits'] loop
    execute pg_catalog.format('create policy sat05_transfer_read on satisfaction_control.%I for select to satisfaction_transfer_executor using (true)', v_relation);
  end loop;
end
$$;
create policy sat05_transfer_debit on satisfaction_control.transfer_debits for insert to satisfaction_transfer_executor
  with check (finished_at is null);
create policy sat05_transfer_finish on satisfaction_control.transfer_debits for update to satisfaction_transfer_executor
  using (finished_at is null) with check (finished_at is not null);

-- O ingresso valida o JWT no GoTrue. O SQL exige ainda a prova opaca emitida
-- pela abertura/reserva ou pela aquisição, e confere todo o vínculo persistido.
-- O papel de conexão não lê o segredo nem escolhe o prazo, os bytes ou o upstream.
create function satisfaction_transfer.authorize_transfer(p_actor uuid, p_session uuid, p_bucket text,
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
        and private.sat05_unit_active(c.unit_id)
        and private.sat05_origin_active(coalesce(j.resumed_by,j.accepted_by),c.unit_id,j.permission_key,false)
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
revoke all on function satisfaction_transfer.authorize_transfer(uuid,uuid,text,text,text,uuid,uuid) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_transfer.authorize_transfer(uuid,uuid,text,text,text,uuid,uuid) from service_role;
  end if;
end $acl$;
grant execute on function satisfaction_transfer.authorize_transfer(uuid,uuid,text,text,text,uuid,uuid)
  to satisfaction_transfer_login;
grant create on schema satisfaction_transfer to satisfaction_transfer_executor;
alter function satisfaction_transfer.authorize_transfer(uuid,uuid,text,text,text,uuid,uuid)
  owner to satisfaction_transfer_executor;
revoke create on schema satisfaction_transfer from satisfaction_transfer_executor;
revoke satisfaction_transfer_executor from postgres;

commit;
