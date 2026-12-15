begin;

do $$
declare
  v_name name;
  v_role pg_catalog.pg_roles%rowtype;
begin
  foreach v_name in array array['satisfaction_human_ingest_executor', 'satisfaction_session_executor']::name[] loop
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

grant satisfaction_human_ingest_executor, satisfaction_ingest_executor, satisfaction_session_executor
  to postgres with inherit false, set true;

grant usage on schema private to satisfaction_session_executor;
grant select (user_id, generation, state) on private.identity_credentials to satisfaction_session_executor;
create policy sat05_generation_read on private.identity_credentials for select to satisfaction_session_executor
  using (true);
grant execute on function private.identity_session_purpose(uuid, uuid) to satisfaction_session_executor;
create function private.identity_application_generation(p_user uuid, p_session uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select c.generation from private.identity_credentials c
  where c.user_id = p_user and c.state = 'active'
    and private.identity_session_purpose(p_user, p_session) = 'application'
$$;
revoke all on function private.identity_application_generation(uuid,uuid) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function private.identity_application_generation(uuid,uuid) from service_role;
  end if;
end $acl$;
grant execute on function private.identity_application_generation(uuid,uuid)
  to satisfaction_ingest_executor, satisfaction_human_ingest_executor, satisfaction_transfer_executor;
grant create on schema private to satisfaction_session_executor;
alter function private.identity_application_generation(uuid,uuid) owner to satisfaction_session_executor;
revoke create on schema private from satisfaction_session_executor;

grant usage on schema satisfaction_control, private to satisfaction_ingest_executor, satisfaction_human_ingest_executor;
grant usage on schema satisfaction_ingest to satisfaction_ingest_login, satisfaction_ingest_executor;
grant usage on schema satisfaction to satisfaction_human_ingest_executor;
grant select on satisfaction_control.settings to satisfaction_ingest_executor, satisfaction_human_ingest_executor;
create policy sat05_runtime_read on satisfaction_control.settings
  for select to satisfaction_ingest_executor, satisfaction_human_ingest_executor using (true);
grant execute on function private.identity_enabled(), satisfaction_control.runtime_enabled()
  to satisfaction_ingest_executor, satisfaction_human_ingest_executor;
grant execute on function private.has_unit_permission(text, uuid)
  to satisfaction_human_ingest_executor;

insert into core.permissions(key, domain, resource, action, description) values
  ('satisfaction.document.ingest', 'satisfaction', 'document', 'ingest', 'Ingerir documentos de pesquisa.'),
  ('satisfaction.page.recover', 'satisfaction', 'page', 'recover', 'Decidir a recuperação de páginas.'),
  ('satisfaction.job.manage', 'satisfaction', 'job', 'manage', 'Gerenciar a execução de trabalhos.');
insert into core.role_permissions(role_id, permission_key)
select r.id, p.key from core.roles r cross join core.permissions p
where r.key = 'satisfaction_manager'
  and p.key in ('satisfaction.document.ingest', 'satisfaction.page.recover', 'satisfaction.job.manage');

create table satisfaction_control.operations (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  actor_id uuid not null references core.profiles(id),
  session_id uuid not null,
  generation bigint not null check (generation > 0),
  unit_id uuid not null references core.units(id),
  research_id uuid not null references satisfaction.researches(id),
  research_version bigint not null check (research_version > 0),
  batch_id uuid not null,
  requested_batch_version bigint check (requested_batch_version > 0),
  batch_version bigint check (batch_version > 0),
  create_batch boolean not null,
  request_id uuid not null,
  opened_at timestamptz not null default pg_catalog.clock_timestamp(),
  expires_at timestamptz not null,
  body_budget integer not null default 95000000 check (body_budget = 95000000),
  closed_at timestamptz,
  unique (actor_id, request_id)
);
create index sat05_opening_actor on satisfaction_control.operations (actor_id, opened_at desc);
create index sat05_opening_unit on satisfaction_control.operations (unit_id, opened_at desc);
create index sat05_opening_active on satisfaction_control.operations (expires_at) where closed_at is null;

create table satisfaction_control.files (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  operation_id uuid not null references satisfaction_control.operations(id),
  ordinal integer not null check (ordinal between 1 and 40),
  bytes integer not null check (bytes between 1 and 67108864),
  pages integer not null check (pages between 1 and 1000),
  sha256 bytea not null check (pg_catalog.octet_length(sha256) = 32),
  content_type text not null default 'application/pdf' check (content_type = 'application/pdf'),
  state text not null default 'sealed' check (state in ('sealed', 'reserved', 'duplicate', 'uncertain', 'verified', 'confirmed', 'expired')),
  transfer_proof uuid not null default pg_catalog.gen_random_uuid(),
  object_id uuid,
  object_version text,
  verified_at timestamptz,
  confirmed_at timestamptz,
  unique (operation_id, ordinal),
  check ((state in ('verified', 'confirmed')) = (object_id is not null and object_version is not null and verified_at is not null)),
  check ((state = 'confirmed') = (confirmed_at is not null))
);

-- A mesma chave primária SHA-256 protege reservas pendentes e documentos aceitos.
-- As linhas SAT-04 anteriores conservam document_id e seu vínculo.
alter table satisfaction.document_fingerprints
  alter column document_id drop not null,
  add column reservation_id uuid unique references satisfaction_control.files(id),
  add constraint sat05_fingerprint_owner check (pg_catalog.num_nonnulls(document_id, reservation_id) = 1);

alter table satisfaction_control.operations enable row level security;
alter table satisfaction_control.files enable row level security;
revoke all on satisfaction_control.operations, satisfaction_control.files from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on satisfaction_control.operations, satisfaction_control.files from service_role;
  end if;
end $acl$;

create policy sat05_opening_ingest_read on satisfaction_control.operations for select
  to satisfaction_ingest_executor using (true);
create policy sat05_opening_human_read on satisfaction_control.operations for select
  to satisfaction_human_ingest_executor using (true);
create policy sat05_opening_human_insert on satisfaction_control.operations for insert
  to satisfaction_human_ingest_executor with check (actor_id = auth.uid());
create policy sat05_opening_human_update on satisfaction_control.operations for update
  to satisfaction_human_ingest_executor using (actor_id = auth.uid()) with check (actor_id = auth.uid());
grant select on satisfaction_control.operations to satisfaction_ingest_executor, satisfaction_human_ingest_executor;
grant insert (actor_id, session_id, generation, unit_id, research_id, research_version, batch_id, requested_batch_version, batch_version,
  create_batch, request_id, expires_at), update (closed_at, batch_version) on satisfaction_control.operations
  to satisfaction_human_ingest_executor;
-- O executor do selo só usa o privilégio de coluna para adquirir o lock de linha.
grant update (body_budget) on satisfaction_control.operations to satisfaction_ingest_executor;
create policy sat05_opening_ingest_lock on satisfaction_control.operations for update
  to satisfaction_ingest_executor using (true) with check (false);

create policy sat05_files_ingest_read on satisfaction_control.files for select to satisfaction_ingest_executor using (true);
create policy sat05_files_ingest_insert on satisfaction_control.files for insert to satisfaction_ingest_executor with check (state = 'sealed');
create policy sat05_files_ingest_update on satisfaction_control.files for update to satisfaction_ingest_executor
  using (state in ('reserved', 'uncertain', 'verified')) with check (state = 'verified');
-- A soma sob lock precisa incluir reservas de outros titulares no mesmo lote.
create policy sat05_files_human_read on satisfaction_control.files for select to satisfaction_human_ingest_executor
  using (true);
create policy sat05_files_human_update on satisfaction_control.files for update to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction_control.operations o where o.id = operation_id and o.actor_id = auth.uid()));
grant select on satisfaction_control.files to satisfaction_ingest_executor, satisfaction_human_ingest_executor;
grant insert (operation_id, ordinal, bytes, pages, sha256), update (state, object_id, object_version, verified_at)
  on satisfaction_control.files to satisfaction_ingest_executor;
grant update (state, confirmed_at) on satisfaction_control.files to satisfaction_human_ingest_executor;

create policy sat05_ingest_research_read on satisfaction.researches for select to satisfaction_human_ingest_executor
  using (private.has_unit_permission('satisfaction.document.ingest', unit_id));
create policy sat05_ingest_research_lock on satisfaction.researches for update to satisfaction_human_ingest_executor
  using (private.has_unit_permission('satisfaction.document.ingest', unit_id)) with check (false);
grant select (id, unit_id, version, closed_at), update (updated_at) on satisfaction.researches
  to satisfaction_human_ingest_executor;

create policy sat05_ingest_batches_read on satisfaction.batches for select to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction.researches r where r.id = research_id));
create policy sat05_ingest_batches_write on satisfaction.batches for all to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction.researches r where r.id = research_id))
  with check (exists (select 1 from satisfaction.researches r where r.id = research_id and r.closed_at is null));
grant select (id, research_id, version, status, finalized_at), insert (id, research_id), update (version, status, finalized_at, is_empty)
  on satisfaction.batches to satisfaction_human_ingest_executor;

create policy sat05_fingerprint_insert on satisfaction.document_fingerprints for insert to satisfaction_human_ingest_executor
  with check (document_id is null and exists (select 1 from satisfaction_control.files f where f.id = reservation_id));
grant insert (sha256, reservation_id) on satisfaction.document_fingerprints to satisfaction_human_ingest_executor;

create policy sat05_quota_documents_read on satisfaction.documents for select to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction.researches r where r.id = research_id));
create policy sat05_quota_pages_read on satisfaction.pages for select to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction.researches r where r.id = research_id));
grant select (research_id,batch_id,byte_size) on satisfaction.documents to satisfaction_human_ingest_executor;
grant select (research_id,batch_id) on satisfaction.pages to satisfaction_human_ingest_executor;

create function satisfaction_control.human_actor_id() returns uuid
language sql stable set search_path = '' return auth.uid();
create function satisfaction_control.human_session_id() returns uuid
language sql stable set search_path = ''
return case when (auth.jwt()->>'session_id') ~ '^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$'
  then (auth.jwt()->>'session_id')::uuid end;

create function satisfaction_control.lock_ingestion(p_operation uuid)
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

create function public.sat05_begin(p_research uuid, p_research_version bigint, p_request uuid,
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

create function satisfaction_ingest.seal_validated_file(p_operation uuid, p_ordinal integer,
  p_bytes integer, p_pages integer, p_sha256 bytea)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_operation satisfaction_control.operations%rowtype;
  v_file satisfaction_control.files%rowtype;
begin
  select * into v_operation from satisfaction_control.operations where id = p_operation for update;
  if session_user <> 'satisfaction_ingest_login' or not found or not satisfaction_control.runtime_enabled()
      or v_operation.expires_at <= pg_catalog.clock_timestamp() or v_operation.closed_at is not null
      or not private.sat05_unit_active(v_operation.unit_id)
      or not private.sat05_origin_active(v_operation.actor_id,v_operation.unit_id,'satisfaction.document.ingest',false)
      or v_operation.generation is distinct from private.identity_application_generation(v_operation.actor_id, v_operation.session_id) then
    raise exception 'Abertura indisponível' using errcode = '42501';
  end if;
  select * into v_file from satisfaction_control.files where operation_id = p_operation and ordinal = p_ordinal;
  if found then
    if (v_file.bytes, v_file.pages, v_file.sha256) is distinct from (p_bytes, p_pages, p_sha256) then
      raise exception 'Selo divergente' using errcode = '22023';
    end if;
    return v_file.id;
  end if;
  if (select coalesce(sum(f.bytes), 0) from satisfaction_control.files f where operation_id = p_operation)
      + p_bytes > v_operation.body_budget then
    raise exception 'Cota de ingestão indisponível' using errcode = 'PT429';
  end if;
  insert into satisfaction_control.files(operation_id, ordinal, bytes, pages, sha256)
    values (p_operation, p_ordinal, p_bytes, p_pages, p_sha256) returning id into v_file.id;
  return v_file.id;
end
$$;

create function public.sat05_reserve(p_operation uuid, p_file uuid)
returns table(status text, object_key text, transfer_proof uuid)
language plpgsql security definer set search_path = '' as $$
declare
  v_operation satisfaction_control.operations%rowtype := satisfaction_control.lock_ingestion(p_operation);
  v_file satisfaction_control.files%rowtype;
  v_queued_pages bigint;
  v_queued_bytes bigint;
  v_document_bytes bigint;
  v_sizes_complete boolean;
begin
  select * into v_file from satisfaction_control.files where id = p_file and operation_id = p_operation for update;
  if not found then raise exception 'Selo indisponível' using errcode = '42501'; end if;
  if v_file.state = 'sealed' then
    if v_operation.closed_at is not null then raise exception 'Abertura encerrada' using errcode = 'PT409'; end if;
    select coalesce(sum(f.pages),0),coalesce(sum(f.bytes),0) into v_queued_pages,v_queued_bytes
    from satisfaction_control.operations o join satisfaction_control.files f on f.operation_id = o.id
    where o.batch_id = v_operation.batch_id and f.state in ('reserved','uncertain','verified')
      and o.expires_at > pg_catalog.clock_timestamp() and o.closed_at is null;
    select coalesce(sum(d.byte_size),0),count(d.byte_size) = count(*) into v_document_bytes,v_sizes_complete
    from satisfaction.documents d where d.batch_id = v_operation.batch_id;
    if not v_sizes_complete or v_document_bytes + v_queued_bytes + v_file.bytes > 536870912
        or (select count(*) from satisfaction.pages p where p.batch_id = v_operation.batch_id)
          + v_queued_pages + v_file.pages > 1000 then
      raise exception 'Cota acumulada do lote indisponível' using errcode = 'PT429';
    end if;
    insert into satisfaction.document_fingerprints(sha256, reservation_id) values (v_file.sha256, v_file.id)
      on conflict do nothing;
    v_file.state := case when found then 'reserved' else 'duplicate' end;
    update satisfaction_control.files set state = v_file.state where id = v_file.id;
  end if;
  if v_file.state = 'duplicate' then return query select 'duplicate'::text, null::text, null::uuid;
  elsif v_file.state in ('reserved', 'uncertain', 'verified', 'confirmed') then
    return query select v_file.state, v_file.id::text || '.pdf', v_file.transfer_proof;
  else raise exception 'Reserva indisponível' using errcode = 'PT409'; end if;
end
$$;

revoke all on function satisfaction_control.human_actor_id(), satisfaction_control.human_session_id(), satisfaction_control.lock_ingestion(uuid) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_control.human_actor_id(), satisfaction_control.human_session_id(), satisfaction_control.lock_ingestion(uuid) from service_role;
  end if;
end $acl$;
grant execute on function satisfaction_control.human_actor_id(), satisfaction_control.human_session_id(), satisfaction_control.lock_ingestion(uuid)
  to satisfaction_human_ingest_executor;
revoke all on function public.sat05_begin(uuid,bigint,uuid,uuid,bigint), public.sat05_reserve(uuid,uuid) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function public.sat05_begin(uuid,bigint,uuid,uuid,bigint), public.sat05_reserve(uuid,uuid) from service_role;
  end if;
end $acl$;
grant execute on function public.sat05_begin(uuid,bigint,uuid,uuid,bigint), public.sat05_reserve(uuid,uuid) to authenticated;
revoke all on function satisfaction_ingest.seal_validated_file(uuid,integer,integer,integer,bytea) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_ingest.seal_validated_file(uuid,integer,integer,integer,bytea) from service_role;
  end if;
end $acl$;
grant execute on function satisfaction_ingest.seal_validated_file(uuid,integer,integer,integer,bytea) to satisfaction_ingest_login;
grant create on schema public to satisfaction_human_ingest_executor;
grant create on schema satisfaction_ingest to satisfaction_ingest_executor;
alter function public.sat05_begin(uuid,bigint,uuid,uuid,bigint) owner to satisfaction_human_ingest_executor;
alter function public.sat05_reserve(uuid,uuid) owner to satisfaction_human_ingest_executor;
alter function satisfaction_ingest.seal_validated_file(uuid,integer,integer,integer,bytea) owner to satisfaction_ingest_executor;
revoke create on schema public from satisfaction_human_ingest_executor;
revoke create on schema satisfaction_ingest from satisfaction_ingest_executor;
revoke satisfaction_human_ingest_executor, satisfaction_ingest_executor, satisfaction_session_executor from postgres;

commit;
