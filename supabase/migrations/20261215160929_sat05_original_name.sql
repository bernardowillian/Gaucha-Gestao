begin;

-- A ausência de metadado em selos antigos é preservada. Arquivos novos têm
-- nome obrigatório na única assinatura executável pelo login de ingestão.
create function satisfaction_control.safe_original_name(p_name text)
returns boolean language sql immutable set search_path = '' as $$
  select char_length(p_name) between 1 and 255
    and p_name = btrim(p_name,' .')
    and p_name !~ '[[:cntrl:]]'
    and p_name = translate(p_name, chr(92) || '/<>:"|?*', '')
    and p_name !~ U&'[\0080-\009F\061C\200B-\200F\2028-\202E\2060-\206F\FEFF]'
$$;
revoke all on function satisfaction_control.safe_original_name(text) from public,anon,authenticated;
do $$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_control.safe_original_name(text) from service_role;
  end if;
end $$;
grant execute on function satisfaction_control.safe_original_name(text)
  to satisfaction_ingest_executor,satisfaction_human_ingest_executor;
-- Executores que atualizam outros campos da mesma linha podem avaliar o CHECK.
grant execute on function satisfaction_control.safe_original_name(text) to satisfaction_transfer_executor;
alter table satisfaction_control.files add column original_name text
  check (original_name is null or satisfaction_control.safe_original_name(original_name));
grant insert(original_name) on satisfaction_control.files to satisfaction_ingest_executor;

grant satisfaction_ingest_executor,satisfaction_human_ingest_executor to postgres with inherit false,set true;
grant create on schema satisfaction_ingest to satisfaction_ingest_executor;
grant create on schema public to satisfaction_human_ingest_executor;
set local role satisfaction_ingest_executor;
drop function satisfaction_ingest.seal_validated_file(uuid,integer,integer,integer,bytea);
create function satisfaction_ingest.seal_validated_file(p_operation uuid, p_ordinal integer,
  p_bytes integer, p_pages integer, p_sha256 bytea, p_original_name text)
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
  if p_original_name is null or not satisfaction_control.safe_original_name(p_original_name) then
    raise exception 'Metadado de nome inválido' using errcode = '22023';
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
  insert into satisfaction_control.files(operation_id, ordinal, bytes, pages, sha256, original_name)
    values (p_operation, p_ordinal, p_bytes, p_pages, p_sha256, p_original_name) returning id into v_file.id;
  return v_file.id;
end
$$;
revoke all on function satisfaction_ingest.seal_validated_file(uuid,integer,integer,integer,bytea,text) from public,anon,authenticated;
do $$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_ingest.seal_validated_file(uuid,integer,integer,integer,bytea,text) from service_role;
  end if;
end $$;
grant execute on function satisfaction_ingest.seal_validated_file(uuid,integer,integer,integer,bytea,text) to satisfaction_ingest_login;
reset role;

set local role satisfaction_human_ingest_executor;
create or replace function public.sat05_confirm(p_operation uuid, p_file uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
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
    insert into satisfaction.batches (id,research_id) values (v_operation.batch_id,v_operation.research_id);
  end if;
  insert into satisfaction.documents (id,research_id,batch_id,original_name,byte_size,custody_state,object_key)
    values (p_file,v_operation.research_id,v_operation.batch_id,coalesce(v_file.original_name,'documento.pdf'),v_file.bytes,'online',p_file::text || '.pdf');
  update satisfaction.document_fingerprints set document_id = p_file,reservation_id = null
    where sha256 = v_file.sha256 and reservation_id = p_file;
  if not found then raise exception 'Reserva indisponível' using errcode = 'PT409'; end if;
  insert into satisfaction.pages (research_id,batch_id,document_id,page_number)
    select v_operation.research_id,v_operation.batch_id,p_file,n from pg_catalog.generate_series(1,v_file.pages) n;
  insert into satisfaction_control.jobs (research_id,batch_id,document_id,accepted_by,permission_key)
    values (v_operation.research_id,v_operation.batch_id,p_file,v_operation.actor_id,'satisfaction.document.ingest');
  update satisfaction.batches set version = version+1,status = 'queued',finalized_at = null,is_empty = false
    where id = v_operation.batch_id returning version into strict v_new_version;
  update satisfaction_control.operations set batch_version = v_new_version where id = v_operation.id;
  update satisfaction_control.files set state = 'confirmed',confirmed_at = pg_catalog.clock_timestamp() where id = p_file;
  return p_file;
end
$$;
reset role;
revoke create on schema satisfaction_ingest from satisfaction_ingest_executor;
revoke create on schema public from satisfaction_human_ingest_executor;
revoke satisfaction_ingest_executor,satisfaction_human_ingest_executor from postgres;

commit;
