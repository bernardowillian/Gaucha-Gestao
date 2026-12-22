begin;

-- Mesmo protocolo da AUD-DELETE-01, sem compartilhar autoridades ou chaves.
create table satisfaction_control.deletions (
  research_id uuid primary key, unit_id uuid not null, actor_id uuid not null,
  started_at timestamptz not null default clock_timestamp(), counts jsonb not null,
  reconciliation_required boolean not null default false, verified_at timestamptz,
  completed_at timestamptz, completed_by uuid,
  check ((completed_at is null) = (completed_by is null))
);
create table satisfaction_control.deletion_objects (
  research_id uuid not null references satisfaction_control.deletions,
  bucket text not null, name text not null, object_id uuid, version text,
  primary key(bucket,name)
);
create index sat06_inventory on satisfaction_control.deletion_objects(research_id);
alter table satisfaction_control.deletions enable row level security;
alter table satisfaction_control.deletion_objects enable row level security;
revoke all on satisfaction_control.deletions,satisfaction_control.deletion_objects from public,anon,authenticated;

grant satisfaction_storage_executor,satisfaction_session_executor to postgres with inherit false,set true;
set local role satisfaction_storage_executor;
grant execute on function private.sat06_human_application() to postgres;
reset role;
set local role satisfaction_session_executor;
grant execute on function private.sat05_lock_authority() to postgres;
reset role;
revoke satisfaction_storage_executor,satisfaction_session_executor from postgres;

create function satisfaction_control.authorize_delete(p_id uuid) returns uuid
language plpgsql set search_path='' as $$
declare u uuid;
begin
  perform private.sat05_lock_authority();
  select coalesce((select unit_id from satisfaction.researches where id=p_id),
                  (select unit_id from satisfaction_control.deletions where research_id=p_id)) into u;
  if u is null or private.sat06_human_application() is not true
      or private.has_unit_permission('satisfaction.research.manage',u) is not true then
    raise exception 'Pesquisa indisponível' using errcode='42501';
  end if;
  return u;
end $$;

-- O mesmo lock acompanha as escritas do domínio, do ingresso e do worker.
-- A verificação após o lock também vale para uma transação que começou antes do congelamento.
create function satisfaction_control.guard_research_write() returns trigger
language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
  case tg_table_name
    when 'researches' then target := new.id;
    when 'files' then select research_id into target from satisfaction_control.operations where id=new.operation_id;
    when 'evidence_reconciliations' then
      select d.research_id into target from satisfaction_control.evidence e join satisfaction.documents d on d.id=e.document_id where e.id=new.evidence_id;
    when 'attempts' then select research_id into target from satisfaction_control.jobs where id=new.job_id;
    when 'evidence','page_decisions','page_attempts','answer_readings' then
      select research_id into target from satisfaction.documents where id=new.document_id;
    when 'transfer_debits' then
      if new.file_id is not null then
        select o.research_id into target from satisfaction_control.files f join satisfaction_control.operations o on o.id=f.operation_id where f.id=new.file_id;
      else
        select j.research_id into target from satisfaction_control.attempts a join satisfaction_control.jobs j on j.id=a.job_id where a.id=new.attempt_id;
      end if;
    when 'objects' then
      if new.bucket_id='satisfaction-originals' then
        select o.research_id into target from satisfaction_control.files f join satisfaction_control.operations o on o.id=f.operation_id
          where f.id=split_part(new.name,'.',1)::uuid;
      elsif new.bucket_id='satisfaction-evidence' then
        select d.research_id into target from satisfaction_control.evidence e join satisfaction.documents d on d.id=e.document_id
          where e.id=split_part(new.name,'.',1)::uuid;
      else return new;
      end if;
    else target := new.research_id;
  end case;
  if target is null or not pg_try_advisory_xact_lock_shared(hashtextextended('sat06:'||target,0))
    or exists(select from satisfaction_control.deletions where research_id=target) then
    raise exception 'Pesquisa indisponível para alterações' using errcode='PT409';
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['researches','batches','documents','pages','forms','answers','answer_readings',
      'answer_revisions','comment_revisions','page_attempts','page_decisions','research_events'] loop
    execute format('create trigger sat06_freeze before insert or update on satisfaction.%I
      for each row execute function satisfaction_control.guard_research_write()',t);
  end loop;
  foreach t in array array['operations','files','jobs','attempts','evidence','evidence_reconciliations','transfer_debits'] loop
    execute format('create trigger sat06_freeze before insert or update on satisfaction_control.%I
      for each row execute function satisfaction_control.guard_research_write()',t);
  end loop;
end $$;
create trigger sat06_publication before insert on storage.objects for each row
  when (new.bucket_id in ('satisfaction-originals','satisfaction-evidence'))
  execute function satisfaction_control.guard_research_write();

-- Os UUIDs dos PDFs e dos recortes são exclusivos. Um duplicado não tem chave própria publicada.
create function satisfaction_control.delete_inventory(p_id uuid)
returns table(bucket text,name text,object_id uuid,version text,uncertain boolean)
language sql stable set search_path='' as $$
  with keys as (
    select 'satisfaction-originals' as bucket,f.id::text||'.pdf' as name,f.object_id,f.object_version
    from satisfaction_control.files f join satisfaction_control.operations op on op.id=f.operation_id
    where op.research_id=p_id and f.state not in ('sealed','duplicate')
    union all
    select 'satisfaction-originals',d.object_key,null::uuid,null::text from satisfaction.documents d
    where d.research_id=p_id and d.object_key is not null and not exists
      (select from satisfaction_control.files f where f.id=d.id)
    union all
    select 'satisfaction-evidence',e.id::text||'.png',e.object_id,e.object_version
    from satisfaction_control.evidence e join satisfaction.documents d on d.id=e.document_id where d.research_id=p_id
  )
  select k.bucket,k.name,o.id,o.version,
    (o.id is null and (k.object_id is not null or exists(select from satisfaction.documents d where d.object_key=k.name) or exists(select from satisfaction_control.transfer_debits t
      where t.bucket=k.bucket and t.object_key=k.name and t.method='POST')))
    or exists(select from satisfaction_control.transfer_debits t where t.bucket=k.bucket and t.object_key=k.name
      and t.method='POST' and t.finished_at is null)
  from keys k left join storage.objects o on o.bucket_id=k.bucket and o.name=k.name
$$;

create function public.sat06_delete_preview(p_research uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid; impact jsonb; stamp jsonb;
begin
  u := satisfaction_control.authorize_delete(p_research);
  if not pg_try_advisory_xact_lock(hashtextextended('sat06:'||p_research,0))
     or exists(select from satisfaction_control.deletions where research_id=p_research) then
    raise exception 'Exclusão em curso' using errcode='PT409';
  end if;
  select jsonb_build_object('id',r.id,'name',r.name,'unit_id',u,'unit',c.name,'reference_date',r.competence,
    'status',case when r.closed_at is null then 'open' else 'closed' end,
    'processing',exists(select from satisfaction_control.operations op where op.research_id=r.id
        and op.closed_at is null and op.expires_at>clock_timestamp())
      or exists(select from satisfaction_control.jobs j join satisfaction_control.attempts a on a.job_id=j.id
        where j.research_id=r.id and j.state='leased' and a.state='leased' and a.fence=j.fence and a.expires_at>clock_timestamp())
      or exists(select from satisfaction_control.transfer_debits t join satisfaction_control.delete_inventory(r.id) i
        on i.bucket=t.bucket and i.name=t.object_key where t.finished_at is null and t.expires_at>clock_timestamp()),
    'counts',jsonb_build_object(
      'batches',(select count(*) from satisfaction.batches where research_id=r.id),
      'documents',(select count(*) from satisfaction.documents where research_id=r.id),
      'pages',(select count(*) from satisfaction.pages where research_id=r.id),
      'surveys',(select count(*) from satisfaction.forms where research_id=r.id),
      'votes',(select count(*) from satisfaction.answers where research_id=r.id),
      'comments',(select count(*) from satisfaction.form_scope where research_id=r.id and (comment_possible or comment_state='transcribed')),
      'files',(select count(*) from satisfaction_control.delete_inventory(r.id) where object_id is not null))),
    jsonb_build_array(r.version,r.updated_at,
      (select sum(version) from satisfaction.batches where research_id=r.id),
      (select sum(version) from satisfaction.answers where research_id=r.id),
      (select count(*) from satisfaction.comment_revisions where research_id=r.id),
      (select sum(recovery_version) from satisfaction.pages where research_id=r.id),
      (select sum(version) from satisfaction_control.jobs where research_id=r.id),
      (select count(*) from satisfaction_control.operations where research_id=r.id),
      (select jsonb_agg(i order by i.bucket,i.name) from satisfaction_control.delete_inventory(r.id) i))
    into strict impact,stamp from satisfaction.researches r join core.units c on c.id=r.unit_id where r.id=p_research;
  return impact || jsonb_build_object('preview_version',encode(sha256(convert_to((impact::text||stamp::text),'UTF8')),'hex'));
end $$;

create function public.sat06_begin_delete(p_research uuid,p_version text,p_phrase text) returns void
language plpgsql security definer set search_path='' as $$
declare u uuid; current_preview jsonb;
begin
  u := satisfaction_control.authorize_delete(p_research);
  if p_phrase is distinct from 'excluir pesquisa' then raise exception 'Confirmação inválida' using errcode='22023'; end if;
  perform 1 from satisfaction.researches where id=p_research for update nowait;
  if exists(select from satisfaction_control.deletions where research_id=p_research) then return; end if;
  current_preview := public.sat06_delete_preview(p_research);
  if (current_preview->>'processing')::boolean or p_version is distinct from current_preview->>'preview_version' then
    raise exception 'Confira novamente a prévia' using errcode='PT409';
  end if;
  if exists(select from satisfaction.documents where research_id=p_research and
      (object_key is distinct from id::text||'.pdf' or custody_state<>'online'))
    or exists(select from satisfaction_control.delete_inventory(p_research) i join satisfaction.documents d
      on d.object_key=i.name where d.research_id<>p_research) then
    raise exception 'Custódia incompatível' using errcode='PT409';
  end if;
  if exists(select from satisfaction_control.delete_inventory(p_research) i
      join satisfaction_control.files f on i.name=f.id::text||'.pdf'
      where f.object_id is not null and i.object_id is not null and
        (f.object_id,f.object_version) is distinct from (i.object_id,i.version))
    or exists(select from satisfaction_control.delete_inventory(p_research) i
      join satisfaction_control.evidence e on i.name=e.id::text||'.png'
      where e.object_id is not null and i.object_id is not null and
        (e.object_id,e.object_version) is distinct from (i.object_id,i.version)) then
    raise exception 'Instância divergente' using errcode='PT409';
  end if;
  -- Invalida a fila e leases vencidos antes de instalar a barreira permanente.
  update satisfaction_control.jobs set state='cancelled',version=version+1,fence=fence+1
    where research_id=p_research and state in ('queued','leased','suspended');
  insert into satisfaction_control.deletions(research_id,unit_id,actor_id,counts,reconciliation_required)
    values(p_research,u,auth.uid(),current_preview->'counts',
      exists(select from satisfaction_control.delete_inventory(p_research) where uncertain));
  insert into satisfaction_control.deletion_objects
    select p_research,bucket,name,object_id,version from satisfaction_control.delete_inventory(p_research);
  insert into core.system_audit_log(actor_user_id,module,action,entity_type,entity_id,unit_id,metadata)
    values(auth.uid(),'satisfaction','research_delete_start','research',p_research::text,u,
      jsonb_build_object('counts',current_preview->'counts','result','started'));
end $$;

create function satisfaction.can_delete_object(p_bucket text,p_name text,p_object uuid,p_version text) returns boolean
language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
  if storage.allow_only_operation('storage.object.delete_many') is not true then return false; end if;
  select i.research_id into target from satisfaction_control.deletion_objects i
    join satisfaction_control.deletions d using(research_id)
    where i.bucket=p_bucket and i.name=p_name and i.object_id=p_object and i.version=p_version and d.completed_at is null;
  if not found then return false; end if;
  perform satisfaction_control.authorize_delete(target);
  return true;
end $$;
create policy sat06_cleanup_read on storage.objects for select to authenticated
  using(satisfaction.can_delete_object(bucket_id,name,id,version));
create policy sat06_cleanup_remove on storage.objects for delete to authenticated
  using(satisfaction.can_delete_object(bucket_id,name,id,version));
alter policy sat05_storage_no_delete on storage.objects using (
  bucket_id not in ('satisfaction-originals','satisfaction-evidence') or satisfaction.can_delete_object(bucket_id,name,id,version));
alter policy sat05_storage_boundary on storage.objects using (
  bucket_id not in ('satisfaction-originals','satisfaction-evidence') or
  (storage.allow_only_operation('storage.object.get_authenticated') and (
    satisfaction.sat05_human_object_allowed(bucket_id,name) or satisfaction.sat05_technical_object_allowed(bucket_id,name)))
  or satisfaction.can_delete_object(bucket_id,name,id,version));

create function public.sat06_delete_state(p_research uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid; d satisfaction_control.deletions; remaining jsonb;
begin
  u := satisfaction_control.authorize_delete(p_research);
  select * into d from satisfaction_control.deletions where research_id=p_research;
  select coalesce(jsonb_agg(t),'[]') into remaining from (
    select i.bucket,i.name from satisfaction_control.deletion_objects i join storage.objects o
      on o.bucket_id=i.bucket and o.name=i.name and o.id=i.object_id and o.version=i.version
    where i.research_id=p_research order by i.bucket,i.name limit 100) t;
  return jsonb_build_object('unit_id',u,'completed',d.completed_at is not null,
    'state',case when d.completed_at is not null then 'completed' when d.started_at is not null then 'cleanup_pending' else 'not_started' end,
    'objects',remaining,'reconcile',coalesce(d.reconciliation_required and d.verified_at is null,false),
    'pending_files',(select count(*) from satisfaction_control.deletion_objects i join storage.objects o
      on o.bucket_id=i.bucket and o.name=i.name where i.research_id=p_research),
    'receipt',to_jsonb(d));
end $$;

create function public.sat06_finish_delete(p_research uuid) returns void
language plpgsql security definer set search_path='' as $$
declare u uuid; d satisfaction_control.deletions;
begin
  u := satisfaction_control.authorize_delete(p_research);
  select * into d from satisfaction_control.deletions where research_id=p_research for update;
  if not found then raise exception 'Confirmação necessária' using errcode='PT409'; end if;
  if d.completed_at is not null then return; end if;
  if (d.reconciliation_required and d.verified_at is null) or exists(
    select from satisfaction_control.deletion_objects i join storage.objects o on o.bucket_id=i.bucket and o.name=i.name
      where i.research_id=p_research) then
    raise exception 'Limpeza pendente' using errcode='PT409';
  end if;
  delete from satisfaction.answer_revisions where research_id=p_research;
  delete from satisfaction.comment_revisions where research_id=p_research;
  delete from satisfaction.answer_readings where form_id in (select id from satisfaction.forms where research_id=p_research);
  delete from satisfaction.answers where research_id=p_research;
  delete from satisfaction.forms where research_id=p_research;
  delete from satisfaction.research_events where research_id=p_research;
  delete from satisfaction.page_attempts where document_id in (select id from satisfaction.documents where research_id=p_research);
  delete from satisfaction.page_decisions where document_id in (select id from satisfaction.documents where research_id=p_research);
  delete from satisfaction_control.evidence_reconciliations where evidence_id in
    (select id from satisfaction_control.evidence where document_id in (select id from satisfaction.documents where research_id=p_research));
  delete from satisfaction_control.evidence where document_id in (select id from satisfaction.documents where research_id=p_research);
  delete from satisfaction_control.job_events where job_id in (select id from satisfaction_control.jobs where research_id=p_research);
  delete from satisfaction_control.transfer_debits where attempt_id in
    (select a.id from satisfaction_control.attempts a join satisfaction_control.jobs j on j.id=a.job_id where j.research_id=p_research)
    or file_id in (select f.id from satisfaction_control.files f join satisfaction_control.operations o on o.id=f.operation_id where o.research_id=p_research);
  delete from satisfaction_control.attempts where job_id in (select id from satisfaction_control.jobs where research_id=p_research);
  delete from satisfaction_control.jobs where research_id=p_research;
  delete from satisfaction.pages where research_id=p_research;
  delete from satisfaction.document_fingerprints where document_id in (select id from satisfaction.documents where research_id=p_research)
    or reservation_id in (select f.id from satisfaction_control.files f join satisfaction_control.operations o on o.id=f.operation_id where o.research_id=p_research);
  delete from satisfaction_control.original_reconciliations where file_id in
    (select f.id from satisfaction_control.files f join satisfaction_control.operations o on o.id=f.operation_id where o.research_id=p_research);
  delete from satisfaction_control.files where operation_id in (select id from satisfaction_control.operations where research_id=p_research);
  delete from satisfaction_control.operations where research_id=p_research;
  delete from satisfaction.documents where research_id=p_research;
  delete from satisfaction.batches where research_id=p_research;
  delete from satisfaction.researches where id=p_research;
  delete from satisfaction_control.deletion_objects where research_id=p_research;
  update satisfaction_control.deletions set completed_at=clock_timestamp(),completed_by=auth.uid() where research_id=p_research;
  insert into core.system_audit_log(actor_user_id,module,action,entity_type,entity_id,unit_id,metadata)
    values(auth.uid(),'satisfaction','research_delete_complete','research',p_research::text,u,
      jsonb_build_object('counts',d.counts,'result','completed'));
end $$;

revoke all on function satisfaction_control.authorize_delete(uuid),satisfaction_control.guard_research_write(),
  satisfaction_control.delete_inventory(uuid),satisfaction.can_delete_object(text,text,uuid,text),
  public.sat06_delete_preview(uuid),public.sat06_begin_delete(uuid,text,text),
  public.sat06_delete_state(uuid),public.sat06_finish_delete(uuid) from public,anon,authenticated;
grant execute on function satisfaction.can_delete_object(text,text,uuid,text),public.sat06_delete_preview(uuid),
  public.sat06_begin_delete(uuid,text,text),public.sat06_delete_state(uuid),public.sat06_finish_delete(uuid) to authenticated;
do $$ begin
  if to_regrole('service_role') is not null then
    revoke all on satisfaction_control.deletions,satisfaction_control.deletion_objects from service_role;
    revoke all on function satisfaction_control.authorize_delete(uuid),satisfaction_control.guard_research_write(),
      satisfaction_control.delete_inventory(uuid),satisfaction.can_delete_object(text,text,uuid,text),
      public.sat06_delete_preview(uuid),public.sat06_begin_delete(uuid,text,text),
      public.sat06_delete_state(uuid),public.sat06_finish_delete(uuid) from service_role;
  end if;
end $$;
notify pgrst,'reload schema';
commit;
