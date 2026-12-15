begin;

grant satisfaction_ingest_executor, satisfaction_human_ingest_executor, satisfaction_session_executor
  to postgres with inherit false, set true;

grant usage on schema core to satisfaction_session_executor;
grant select (id, active), update (active) on core.units to satisfaction_session_executor;
create policy sat05_session_unit_read on core.units for select to satisfaction_session_executor using (true);
create policy sat05_session_unit_lock on core.units for update to satisfaction_session_executor using (true) with check (false);
create function private.sat05_unit_active(p_unit uuid, p_lock boolean default false) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_lock then
    perform 1 from core.units where id = p_unit and active for share;
  else
    perform 1 from core.units where id = p_unit and active;
  end if;
  return found;
end
$$;
revoke all on function private.sat05_unit_active(uuid,boolean) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function private.sat05_unit_active(uuid,boolean) from service_role;
  end if;
end $acl$;
grant execute on function private.sat05_unit_active(uuid,boolean) to
  satisfaction_ingest_executor, satisfaction_human_ingest_executor, satisfaction_transfer_executor, satisfaction_work_executor;
grant create on schema private to satisfaction_session_executor;
alter function private.sat05_unit_active(uuid,boolean) owner to satisfaction_session_executor;
revoke create on schema private from satisfaction_session_executor;
revoke satisfaction_session_executor from postgres;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values
  ('satisfaction-originals','satisfaction-originals',false,67108864,array['application/pdf']),
  ('satisfaction-evidence','satisfaction-evidence',false,16777216,array['image/png']);

-- Storage v1.72.1 testa INSERT em uma transação revertida e conclui o upload
-- com upsert interno. Um objeto SAT-05 já escrito conserva sempre sua versão.
create function satisfaction_control.guard_object_instance() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.bucket_id in ('satisfaction-originals','satisfaction-evidence')
      or new.bucket_id in ('satisfaction-originals','satisfaction-evidence') then
    if (new.id,new.bucket_id,new.name,new.version,new.owner_id,new.metadata,new.user_metadata) is distinct from
        (old.id,old.bucket_id,old.name,old.version,old.owner_id,old.metadata,old.user_metadata) then
      raise exception 'Instância SAT-05 imutável' using errcode = '23514';
    end if;
  end if;
  return new;
end
$$;
revoke all on function satisfaction_control.guard_object_instance() from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_control.guard_object_instance() from service_role;
  end if;
end $acl$;
create trigger sat05_object_instance_immutable before update on storage.objects
  for each row when (old.bucket_id in ('satisfaction-originals','satisfaction-evidence')
    or new.bucket_id in ('satisfaction-originals','satisfaction-evidence'))
  execute function satisfaction_control.guard_object_instance();

create policy sat05_object_identity_read on storage.objects for select
  to satisfaction_ingest_executor, satisfaction_human_ingest_executor
  using (bucket_id = 'satisfaction-originals');
grant usage on schema storage to satisfaction_ingest_executor, satisfaction_human_ingest_executor;
grant select(id, bucket_id, name, version) on storage.objects to satisfaction_ingest_executor, satisfaction_human_ingest_executor;
grant select on satisfaction_control.transfer_debits to satisfaction_ingest_executor;
create policy sat05_receipt_transfer_read on satisfaction_control.transfer_debits for select to satisfaction_ingest_executor using (true);

create function satisfaction_ingest.record_verified_object(p_operation uuid, p_file uuid, p_transfer uuid,
  p_object uuid, p_version text, p_bytes integer, p_sha256 bytea)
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
  select * into v_file from satisfaction_control.files where id = p_file and operation_id = p_operation for update;
  if not found or v_file.state not in ('reserved','uncertain','verified')
      or (v_file.bytes, v_file.sha256) is distinct from (p_bytes, p_sha256)
      or p_object is null or p_version is null or not exists (
        select 1 from satisfaction_control.transfer_debits d where d.id = p_transfer and d.file_id = p_file
          and d.actor_id = v_operation.actor_id and d.session_id = v_operation.session_id
          and d.generation = v_operation.generation and d.method = 'GET' and d.finished_at is not null
          and d.finished_at <= d.expires_at and d.bucket = 'satisfaction-originals' and d.object_key = p_file::text || '.pdf'
      ) or not exists (
        select 1 from storage.objects o where o.id = p_object and o.version = p_version
          and o.bucket_id = 'satisfaction-originals' and o.name = p_file::text || '.pdf'
      ) then raise exception 'Objeto ou recibo divergente' using errcode = 'PT409'; end if;
  if v_file.state = 'verified' and (v_file.object_id, v_file.object_version) is distinct from (p_object, p_version) then
    raise exception 'Objeto ou recibo divergente' using errcode = 'PT409';
  end if;
  update satisfaction_control.files set state = 'verified', object_id = p_object, object_version = p_version,
    verified_at = coalesce(verified_at, pg_catalog.clock_timestamp()) where id = v_file.id;
  return v_file.id;
end
$$;
revoke all on function satisfaction_ingest.record_verified_object(uuid,uuid,uuid,uuid,text,integer,bytea) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_ingest.record_verified_object(uuid,uuid,uuid,uuid,text,integer,bytea) from service_role;
  end if;
end $acl$;
grant execute on function satisfaction_ingest.record_verified_object(uuid,uuid,uuid,uuid,text,integer,bytea)
  to satisfaction_ingest_login;
grant create on schema satisfaction_ingest to satisfaction_ingest_executor;
alter function satisfaction_ingest.record_verified_object(uuid,uuid,uuid,uuid,text,integer,bytea)
  owner to satisfaction_ingest_executor;
revoke create on schema satisfaction_ingest from satisfaction_ingest_executor;
revoke satisfaction_ingest_executor from postgres;

create policy sat05_ingest_document_insert on satisfaction.documents for insert to satisfaction_human_ingest_executor
  with check (exists (select 1 from satisfaction.researches r where r.id = research_id and r.closed_at is null));
create policy sat05_ingest_page_insert on satisfaction.pages for insert to satisfaction_human_ingest_executor
  with check (exists (select 1 from satisfaction.researches r where r.id = research_id and r.closed_at is null));
create policy sat05_ingest_job_insert on satisfaction_control.jobs for insert to satisfaction_human_ingest_executor
  with check (state = 'queued' and accepted_by = auth.uid()
    and exists (select 1 from satisfaction.researches r where r.id = research_id and r.closed_at is null));
create policy sat05_confirm_fingerprint_read on satisfaction.document_fingerprints for select to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction_control.files f join satisfaction_control.operations o on o.id = f.operation_id
    where (f.id = reservation_id or f.id = document_id) and o.actor_id = auth.uid()));
create policy sat05_confirm_fingerprint_update on satisfaction.document_fingerprints for update to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction_control.files f join satisfaction_control.operations o on o.id = f.operation_id
    where f.id = reservation_id and o.actor_id = auth.uid()))
  with check (exists (select 1 from satisfaction_control.files f join satisfaction_control.operations o on o.id = f.operation_id
    where f.id = document_id and o.actor_id = auth.uid()));
grant insert (id,research_id,batch_id,original_name,byte_size,custody_state,object_key) on satisfaction.documents
  to satisfaction_human_ingest_executor;
grant insert (research_id,batch_id,document_id,page_number) on satisfaction.pages to satisfaction_human_ingest_executor;
grant insert (research_id,batch_id,document_id,accepted_by,permission_key) on satisfaction_control.jobs
  to satisfaction_human_ingest_executor;
grant select (sha256,reservation_id,document_id), update (reservation_id,document_id) on satisfaction.document_fingerprints
  to satisfaction_human_ingest_executor;

create function public.sat05_confirm(p_operation uuid, p_file uuid default null)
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
    values (p_file,v_operation.research_id,v_operation.batch_id,'documento.pdf',v_file.bytes,'online',p_file::text || '.pdf');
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
revoke all on function public.sat05_confirm(uuid,uuid) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function public.sat05_confirm(uuid,uuid) from service_role;
  end if;
end $acl$;
grant execute on function public.sat05_confirm(uuid,uuid) to authenticated;
grant create on schema public to satisfaction_human_ingest_executor;
alter function public.sat05_confirm(uuid,uuid) owner to satisfaction_human_ingest_executor;
revoke create on schema public from satisfaction_human_ingest_executor;
revoke satisfaction_human_ingest_executor from postgres;

commit;
