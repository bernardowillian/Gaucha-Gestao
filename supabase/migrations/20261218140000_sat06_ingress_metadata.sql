begin;

-- O selo aponta para uma abertura imutável. Nenhum metadado é inferido para envios antigos.
alter table satisfaction_control.operations add column metadata jsonb not null default '{}';
alter table satisfaction_control.files add column reference_pages jsonb not null default '[]';
grant insert(metadata) on satisfaction_control.operations to satisfaction_human_ingest_executor;
grant insert(reference_pages) on satisfaction_control.files to satisfaction_ingest_executor;
grant insert(name,expected_sheets) on satisfaction.batches to satisfaction_human_ingest_executor;
grant insert(disposition) on satisfaction.pages to satisfaction_human_ingest_executor;
grant satisfaction_human_ingest_executor,satisfaction_ingest_executor,satisfaction_storage_executor
  to postgres with inherit false,set true;
grant create on schema public to satisfaction_human_ingest_executor,satisfaction_storage_executor;
grant create on schema satisfaction_ingest to satisfaction_ingest_executor;
set local role satisfaction_human_ingest_executor;

create or replace function public.sat05_begin(p_research uuid, p_research_version bigint, p_request uuid, p_batch uuid, p_batch_version bigint, p_metadata jsonb)
 RETURNS TABLE(operation_id uuid, body_started boolean, expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if p_metadata is null or jsonb_typeof(p_metadata) <> 'object'
      or p_metadata - array['batch_name','expected_sheets','reference_pages'] <> '{}'
      or (p_batch is not null and p_metadata ?| array['batch_name','expected_sheets'])
      or (p_metadata ? 'batch_name' and (jsonb_typeof(p_metadata->'batch_name') <> 'string'
        or length(p_metadata->>'batch_name') not between 1 and 120
        or p_metadata->>'batch_name' <> btrim(regexp_replace(p_metadata->>'batch_name','[[:space:]]+',' ','g'))
        or p_metadata->>'batch_name' ~ '[[:cntrl:]]'))
      or (p_metadata ? 'expected_sheets' and (jsonb_typeof(p_metadata->'expected_sheets') <> 'number'
        or p_metadata->>'expected_sheets' !~ '^([1-9][0-9]{0,3}|10000)$'))
      or (p_metadata ? 'reference_pages' and jsonb_typeof(p_metadata->'reference_pages') <> 'object')
      or exists (select from jsonb_each(p_metadata->'reference_pages') x
        where x.key !~ '^([1-9]|[1-3][0-9]|40)$' or jsonb_typeof(x.value) <> 'array'
          or jsonb_array_length(x.value) = 0 or exists (
            select from (select n,lag(n) over(order by pos) prev
              from jsonb_array_elements(x.value) with ordinality t(n,pos)) t
            where jsonb_typeof(n) <> 'number' or n::text !~ '^([1-9][0-9]{0,2}|1000)$' or n <= prev))
      or (select sum(jsonb_array_length(value)) from jsonb_each(p_metadata->'reference_pages')) > 1000 then
    raise exception 'Metadados inválidos' using errcode='22023';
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
    if v_existing.metadata <> p_metadata or v_existing.research_id <> p_research or v_existing.research_version <> p_research_version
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
      create_batch, request_id, expires_at, metadata)
  values (v_actor, v_session, v_generation, v_research.unit_id, p_research, p_research_version,
    coalesce(p_batch, pg_catalog.gen_random_uuid()), p_batch_version, p_batch_version, p_batch is null, p_request, v_clock + interval '30 minutes', p_metadata)
  returning o.* into v_existing;
  return query select v_existing.id, true, v_existing.expires_at;
end
$function$;

revoke all on function public.sat05_begin(uuid,bigint,uuid,uuid,bigint,jsonb) from public,anon;
grant execute on function public.sat05_begin(uuid,bigint,uuid,uuid,bigint,jsonb) to authenticated;
-- A assinatura legada também compara a intenção, inclusive quando os opcionais estão ausentes.
create or replace function public.sat05_begin(p_research uuid, p_research_version bigint, p_request uuid, p_batch uuid DEFAULT NULL::uuid, p_batch_version bigint DEFAULT NULL::bigint)
 RETURNS TABLE(operation_id uuid, body_started boolean, expires_at timestamp with time zone)

 language sql security definer set search_path = '' as $$
  select * from public.sat05_begin($1,$2,$3,$4,$5,'{}'::jsonb)
$$;

create or replace function public.sat05_confirm(p_operation uuid, p_file uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_operation satisfaction_control.operations%rowtype;
  v_file satisfaction_control.files%rowtype;
  v_new_version bigint;
begin
  select f.* into v_file from satisfaction_control.files f join satisfaction_control.operations o on o.id = f.operation_id
  where f.id = p_file and o.id = p_operation and f.state = 'confirmed'
    and o.actor_id = satisfaction_control.human_actor_id() and o.session_id = satisfaction_control.human_session_id()
    and o.generation = private.identity_application_generation(o.actor_id,o.session_id)
    and private.has_unit_permission('satisfaction.document.ingest',o.unit_id) and private.sat05_unit_active(o.unit_id)
    and satisfaction_control.runtime_enabled();
  if found then return v_file.id; end if;
  v_operation := satisfaction_control.lock_ingestion(p_operation);
  if not private.sat05_unit_active(v_operation.unit_id,true) then
    raise exception 'Unidade indisponível' using errcode = 'PT409';
  end if;
  if p_file is null then
    update satisfaction_control.operations set closed_at = coalesce(closed_at,pg_catalog.clock_timestamp()) where id = p_operation;
    return null;
  end if;
  select * into v_file from satisfaction_control.files where id = p_file and operation_id = p_operation for update;
  if not found then raise exception 'Recibo indisponível' using errcode = '42501'; end if;
  if v_file.state = 'confirmed' then return v_file.id; end if;
  if v_operation.closed_at is not null or v_file.state <> 'verified' or not exists (
      select 1 from storage.objects o where o.id = v_file.object_id and o.version = v_file.object_version
        and o.bucket_id = 'satisfaction-originals' and o.name = p_file::text || '.pdf'
    ) then raise exception 'Recibo indisponível' using errcode = 'PT409'; end if;
  if v_operation.batch_version is null then
    insert into satisfaction.batches (id,research_id,name,expected_sheets)
      values (v_operation.batch_id,v_operation.research_id,v_operation.metadata->>'batch_name',
        (v_operation.metadata->>'expected_sheets')::integer);
  end if;
  insert into satisfaction.documents (id,research_id,batch_id,original_name,byte_size,custody_state,object_key)
    values (p_file,v_operation.research_id,v_operation.batch_id,coalesce(v_file.original_name,'documento.pdf'),v_file.bytes,'online',p_file::text || '.pdf');
  update satisfaction.document_fingerprints set document_id = p_file,reservation_id = null
    where sha256 = v_file.sha256 and reservation_id = p_file;
  if not found then raise exception 'Reserva indisponível' using errcode = 'PT409'; end if;
  insert into satisfaction.pages (research_id,batch_id,document_id,page_number,disposition)
    select v_operation.research_id,v_operation.batch_id,p_file,n,
      case when v_file.reference_pages @> jsonb_build_array(n) then 'reference' end
    from pg_catalog.generate_series(1,v_file.pages) n;
  insert into satisfaction_control.jobs (research_id,batch_id,document_id,accepted_by,permission_key)
    values (v_operation.research_id,v_operation.batch_id,p_file,v_operation.actor_id,'satisfaction.document.ingest');
  update satisfaction.batches set version = version+1,status = 'queued',finalized_at = null,is_empty = false
    where id = v_operation.batch_id returning version into strict v_new_version;
  update satisfaction_control.operations set batch_version = v_new_version where id = v_operation.id;
  update satisfaction_control.files set state = 'confirmed',confirmed_at = pg_catalog.clock_timestamp() where id = p_file;
  return p_file;
end
$function$;
reset role;
set local role satisfaction_ingest_executor;
create or replace function satisfaction_ingest.seal_validated_file(p_operation uuid, p_ordinal integer, p_bytes integer, p_pages integer, p_sha256 bytea, p_original_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if p_original_name is null or not satisfaction_control.safe_original_name(p_original_name) then
    raise exception 'Metadado de nome inválido' using errcode = '22023';
  end if;
  if exists (select from jsonb_array_elements_text(v_operation.metadata->'reference_pages'->(p_ordinal::text)) t(n)
      where n::integer > p_pages) then
    raise exception 'Referência fora do PDF' using errcode='22023';
  end if;
  select * into v_file from satisfaction_control.files where operation_id = p_operation and ordinal = p_ordinal;
  if found then
    if (v_file.bytes, v_file.pages, v_file.sha256) is distinct from (p_bytes, p_pages, p_sha256)
        or (v_file.original_name is not null and v_file.original_name <> p_original_name) then
      raise exception 'Selo divergente' using errcode = '22023';
    end if;
    return v_file.id;
  end if;
  if (select coalesce(sum(f.bytes), 0) from satisfaction_control.files f where operation_id = p_operation)
      + p_bytes > v_operation.body_budget then
    raise exception 'Cota de ingestão indisponível' using errcode = 'PT429';
  end if;
  insert into satisfaction_control.files(operation_id, ordinal, bytes, pages, sha256, original_name, reference_pages)
    values (p_operation, p_ordinal, p_bytes, p_pages, p_sha256, p_original_name,
      coalesce(v_operation.metadata->'reference_pages'->(p_ordinal::text),'[]')) returning id into v_file.id;
  return v_file.id;
end
$function$;

reset role;
set local role satisfaction_storage_executor;
drop function public.sat06_upload_receipt(uuid,uuid);
create or replace function public.sat06_upload_receipt(p_research uuid, p_request uuid)
 RETURNS TABLE(batch_id uuid, ordinal integer, state text, metadata jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select o.batch_id, f.ordinal, case when f.state in ('confirmed', 'duplicate') then f.state else 'unresolved' end, o.metadata
  from satisfaction.researches r join satisfaction_control.operations o on o.research_id = r.id
  left join satisfaction_control.files f on f.operation_id = o.id
  where r.id = p_research and o.request_id = p_request and o.closed_at is not null
    and o.actor_id = satisfaction_control.human_actor_id()
    and private.has_unit_permission('satisfaction.document.ingest', r.unit_id)
    and (select private.sat06_human_application())
  order by f.ordinal limit 40
$function$;

revoke all on function public.sat06_upload_receipt(uuid,uuid) from public,anon;
grant execute on function public.sat06_upload_receipt(uuid,uuid) to authenticated;
reset role;
revoke create on schema public from satisfaction_human_ingest_executor,satisfaction_storage_executor;
revoke create on schema satisfaction_ingest from satisfaction_ingest_executor;
revoke satisfaction_human_ingest_executor,satisfaction_ingest_executor,satisfaction_storage_executor from postgres;
notify pgrst, 'reload schema';
commit;
