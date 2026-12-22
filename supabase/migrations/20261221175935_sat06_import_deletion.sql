begin;

-- Uma única barreira por pesquisa. O inventário, a RLS de delete_many e a
-- reconciliação física continuam usando o UUID da pesquisa durante a limpeza.
alter table satisfaction_control.deletions
  add column target_id uuid, add column target_batch uuid,
  add column target_kind text check (target_kind in ('batch','document')),
  add column preview_version text;
create table satisfaction_control.import_receipts (
  target_id uuid primary key, research_id uuid not null, target_kind text not null,
  unit_id uuid not null, receipt jsonb not null
);
alter table satisfaction_control.import_receipts enable row level security;
revoke all on satisfaction_control.import_receipts from public,anon,authenticated;

-- Separar as entradas públicas impede que uma retomada R05 finalize uma R07.
alter function public.sat06_delete_state(uuid) set schema satisfaction_control;
alter function public.sat06_finish_delete(uuid) set schema satisfaction_control;
alter function public.sat06_begin_delete(uuid,text,text) set schema satisfaction_control;
revoke all on function satisfaction_control.sat06_delete_state(uuid),
  satisfaction_control.sat06_finish_delete(uuid),satisfaction_control.sat06_begin_delete(uuid,text,text)
  from public,anon,authenticated;

create function public.sat06_delete_state(p_research uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s jsonb;
begin
  s := satisfaction_control.sat06_delete_state(p_research);
  if s#>>'{receipt,target_id}' is not null then
    return jsonb_build_object('state','not_started','unit_id',s->'unit_id','objects','[]'::jsonb,
      'completed',false,'pending_files',0,'reconcile',false);
  end if;
  return s;
end $$;

create function public.sat06_begin_delete(p_research uuid,p_version text,p_phrase text) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform satisfaction_control.sat06_begin_delete(p_research,p_version,p_phrase);
  if exists(select from satisfaction_control.deletions where research_id=p_research and target_id is not null) then
    raise exception 'Exclusão de importação em curso' using errcode='PT409';
  end if;
end $$;

create function public.sat06_finish_delete(p_research uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform satisfaction_control.authorize_delete(p_research);
  perform from satisfaction_control.deletions where research_id=p_research and target_id is null for update;
  if not found then raise exception 'Confirmação necessária' using errcode='PT409'; end if;
  perform satisfaction_control.sat06_finish_delete(p_research);
end $$;

create function satisfaction_control.import_inventory(p_research uuid,p_batch uuid,p_document uuid)
returns table(bucket text,name text,object_id uuid,version text,uncertain boolean)
language sql stable set search_path='' as $$
  with docs as (
    select id from satisfaction.documents where research_id=p_research and batch_id=p_batch
      and (p_document is null or id=p_document)
  ), keys as (
    select id::text||'.pdf' as name from docs
    union select f.id::text||'.pdf' from satisfaction_control.files f
      join satisfaction_control.operations o on o.id=f.operation_id
      where p_document is null and o.research_id=p_research and o.batch_id=p_batch
    union select e.id::text||'.png' from satisfaction_control.evidence e join docs d on d.id=e.document_id
  )
  select i.* from satisfaction_control.delete_inventory(p_research) i join keys k on k.name=i.name
$$;

create function public.sat06_import_preview(p_research uuid,p_kind text,p_target uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare base jsonb; b satisfaction.batches; doc uuid; label text; docs uuid[]; impact jsonb;
begin
  base := public.sat06_delete_preview(p_research);
  if p_kind='document' then
    select id,original_name into doc,label from satisfaction.documents where id=p_target and research_id=p_research;
  end if;
  select * into b from satisfaction.batches where research_id=p_research and
    (p_kind='batch' and id=p_target or id=(select batch_id from satisfaction.documents where id=doc));
  if not found then raise exception 'Importação indisponível' using errcode='42501'; end if;
  select array_agg(id order by id) into docs from satisfaction.documents
    where batch_id=b.id and (doc is null or id=doc);
  with forms as (select * from satisfaction.form_scope where document_id=any(docs)),
  votes as (select a.* from satisfaction.answers a join forms f on f.id=a.form_id)
  select jsonb_build_object('unit',base->'unit','campaign',base->'name','closed',base->>'status'='closed',
    'batch',jsonb_build_object('id',b.id,'number',b.number,'name',b.name,'expected_sheets',b.expected_sheets),
    'status',b.status,'processing',(base->>'processing')::boolean or b.status in ('queued','processing'),
    'identification',coalesce(label,'Lote '||b.number),
    'last_document',doc is not null and not exists(select from satisfaction.documents where batch_id=b.id and id<>doc),
    'counts',jsonb_build_object('documents',coalesce(cardinality(docs),0),
      'pages',(select count(*) from satisfaction.pages where document_id=any(docs)),
      'references',(select count(*) from satisfaction.pages where document_id=any(docs) and disposition='reference'),
      'forms',(select count(*) from forms),'valid',(select count(*) from votes where state='valid'),
      'votes',(select count(*) from votes),'blank',(select count(*) from votes where state='blank'),
      'excluded',(select count(*) from votes where state='excluded'),'pending',(select count(*) from votes where state='pending'),
      'revisions',(select count(*) from satisfaction.answer_revisions where form_id in (select id from forms)),
      'comments_pending',(select count(*) from forms where comment_possible and comment_state='pending'),
      'transcriptions',(select count(*) from forms where comment_state='transcribed'),
      'comment_revisions',(select count(*) from satisfaction.comment_revisions where form_id in (select id from forms)),
      'attempts',(select count(*) from satisfaction.page_attempts where document_id=any(docs)),
      'evidence',(select count(*) from satisfaction_control.evidence where document_id=any(docs)),
      'files',(select count(*) from satisfaction_control.import_inventory(p_research,b.id,doc) where object_id is not null)))
    into impact;
  return impact || jsonb_build_object('preview_version',encode(sha256(convert_to(
    jsonb_build_array(base->'preview_version',p_kind,p_target,docs,b.version,impact)::text,'UTF8')),'hex'));
end $$;

create function public.sat06_import_state(p_research uuid,p_kind text,p_target uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s jsonb; u uuid; receipt jsonb;
begin
  u := satisfaction_control.authorize_delete(p_research);
  select r.receipt into receipt from satisfaction_control.import_receipts r
    where r.research_id=p_research and r.target_id=p_target and r.target_kind=p_kind and r.unit_id=u;
  if found then return jsonb_build_object('state','completed','completed',true,'receipt',receipt,
    'pending_files',0,'objects','[]'::jsonb,'reconcile',false,'unit_id',u); end if;
  s := satisfaction_control.sat06_delete_state(p_research);
  if s->>'state'='not_started' or (s#>>'{receipt,target_id}'=p_target::text and s#>>'{receipt,target_kind}'=p_kind)
    then return s; end if;
  raise exception 'Outra exclusão em curso' using errcode='PT409';
end $$;

create function public.sat06_begin_import_delete(p_research uuid,p_kind text,p_target uuid,p_version text,p_phrase text)
returns void language plpgsql security definer set search_path='' as $$
declare u uuid; v jsonb; b uuid; doc uuid; i record;
begin
  u := satisfaction_control.authorize_delete(p_research);
  if p_kind is null or p_kind not in ('batch','document') or p_phrase is distinct from
    (case when p_kind='batch' then 'excluir lote' else 'excluir pdf' end) then
    raise exception 'Confirmação inválida' using errcode='22023';
  end if;
  perform from satisfaction.researches where id=p_research for update nowait;
  if not pg_try_advisory_xact_lock(hashtextextended('sat06:'||p_research,0)) then
    raise exception 'Alteração concorrente' using errcode='PT409';
  end if;
  v := public.sat06_import_state(p_research,p_kind,p_target);
  if v->>'state'<>'not_started' then
    if v#>>'{receipt,preview_version}'=p_version then return; end if;
    raise exception 'Confirmação divergente' using errcode='PT409';
  end if;
  v := public.sat06_import_preview(p_research,p_kind,p_target);
  if (v->>'processing')::boolean or (v->>'closed')::boolean or p_version is distinct from v->>'preview_version' then
    raise exception 'Confira novamente a prévia' using errcode='PT409';
  end if;
  b := (v#>>'{batch,id}')::uuid;
  if p_kind='document' then doc := p_target; end if;
  if exists(select from satisfaction.documents d where d.batch_id=b and (doc is null or d.id=doc)
      and (d.custody_state<>'online' or d.object_key is distinct from d.id::text||'.pdf'
        or not exists(select from satisfaction_control.import_inventory(p_research,b,doc) x where x.name=d.object_key)))
    or exists(select from satisfaction_control.files f join satisfaction_control.operations o on o.id=f.operation_id
      join satisfaction.documents d on d.id=f.id where (d.batch_id=b or o.batch_id=b)
        and (o.batch_id,o.research_id) is distinct from (d.batch_id,d.research_id)) then
    raise exception 'Custódia incompatível' using errcode='PT409';
  end if;
  for i in select * from satisfaction_control.import_inventory(p_research,b,doc) loop
    if exists(select from satisfaction.documents d where d.object_key=i.name and
      (d.batch_id<>b or d.id::text||'.pdf'<>i.name or (doc is not null and d.id<>doc)))
      or exists(select from satisfaction_control.files f where f.id::text||'.pdf'=i.name and f.object_id is not null
        and i.object_id is not null and (f.object_id,f.object_version) is distinct from (i.object_id,i.version))
      or exists(select from satisfaction_control.evidence e where e.id::text||'.png'=i.name and e.object_id is not null
        and i.object_id is not null and (e.object_id,e.object_version) is distinct from (i.object_id,i.version)) then
      raise exception 'Instância divergente ou compartilhada' using errcode='PT409';
    end if;
  end loop;
  update satisfaction_control.jobs set state='cancelled',version=version+1,fence=fence+1
    where batch_id=b and (doc is null or document_id=doc) and state in ('queued','leased','suspended');
  insert into satisfaction_control.deletions(research_id,unit_id,actor_id,counts,reconciliation_required,
    target_kind,target_id,target_batch,preview_version)
    values(p_research,u,auth.uid(),v->'counts',
      exists(select from satisfaction_control.import_inventory(p_research,b,doc) where uncertain),p_kind,p_target,b,p_version);
  insert into satisfaction_control.deletion_objects
    select p_research,bucket,name,object_id,version from satisfaction_control.import_inventory(p_research,b,doc);
  insert into core.system_audit_log(actor_user_id,module,action,entity_type,entity_id,unit_id,metadata)
    values(auth.uid(),'satisfaction',p_kind||'_delete_start',p_kind,p_target::text,u,
      jsonb_build_object('counts',v->'counts','result','started','research_id',p_research));
exception when lock_not_available then raise exception 'Alteração concorrente' using errcode='PT409';
end $$;

create function public.sat06_finish_import_delete(p_research uuid,p_kind text,p_target uuid) returns void
language plpgsql security definer set search_path='' as $$
declare u uuid; d satisfaction_control.deletions; docs uuid[]; forms_ids uuid[]; jobs_ids uuid[]; files_ids uuid[]; b uuid;
begin
  u := satisfaction_control.authorize_delete(p_research);
  perform from satisfaction.researches where id=p_research for update;
  if exists(select from satisfaction_control.import_receipts where research_id=p_research and target_id=p_target
    and target_kind=p_kind and unit_id=u) then return; end if;
  select * into d from satisfaction_control.deletions where research_id=p_research and target_kind=p_kind
    and target_id=p_target and completed_at is null for update;
  if not found then raise exception 'Confirmação necessária' using errcode='PT409'; end if;
  if not pg_try_advisory_xact_lock(hashtextextended('sat06:'||p_research,0))
    or (d.reconciliation_required and d.verified_at is null) or exists(
      select from satisfaction_control.deletion_objects i join storage.objects o on o.bucket_id=i.bucket and o.name=i.name
      where i.research_id=p_research) then
    raise exception 'Limpeza pendente' using errcode='PT409';
  end if;
  b := d.target_batch;
  select array_agg(id) into docs from satisfaction.documents where research_id=p_research and batch_id=b
    and (p_kind='batch' or id=p_target);
  select array_agg(id) into forms_ids from satisfaction.forms where document_id=any(docs);
  select array_agg(id) into jobs_ids from satisfaction_control.jobs where document_id=any(docs);
  select array_agg(f.id) into files_ids from satisfaction_control.files f join satisfaction_control.operations o on o.id=f.operation_id
    where o.research_id=p_research and o.batch_id=b and (p_kind='batch' or f.id=p_target);

  delete from satisfaction.answer_revisions where form_id=any(forms_ids);
  delete from satisfaction.comment_revisions where form_id=any(forms_ids);
  delete from satisfaction.answer_readings where form_id=any(forms_ids);
  delete from satisfaction.answers where form_id=any(forms_ids);
  delete from satisfaction.forms where id=any(forms_ids);
  delete from satisfaction.page_attempts where document_id=any(docs);
  delete from satisfaction.page_decisions where document_id=any(docs);
  delete from satisfaction_control.evidence_reconciliations where evidence_id in
    (select id from satisfaction_control.evidence where document_id=any(docs));
  delete from satisfaction_control.evidence where document_id=any(docs);
  delete from satisfaction_control.job_events where job_id=any(jobs_ids);
  delete from satisfaction_control.transfer_debits where file_id=any(files_ids) or attempt_id in
    (select id from satisfaction_control.attempts where job_id=any(jobs_ids));
  delete from satisfaction_control.attempts where job_id=any(jobs_ids);
  delete from satisfaction_control.jobs where id=any(jobs_ids);
  delete from satisfaction.pages where document_id=any(docs);
  delete from satisfaction.document_fingerprints where document_id=any(docs) or reservation_id=any(files_ids);
  delete from satisfaction_control.original_reconciliations where file_id=any(files_ids);
  delete from satisfaction_control.files where id=any(files_ids);
  delete from satisfaction.documents where id=any(docs);

  -- Retira a barreira sob lock exclusivo. Qualquer erro restaura inclusive o inventário.
  delete from satisfaction_control.deletion_objects where research_id=p_research;
  delete from satisfaction_control.deletions where research_id=p_research;
  if p_kind='batch' then
    delete from satisfaction_control.operations where research_id=p_research and batch_id=b;
    delete from satisfaction.research_events where research_id=p_research and batch_id=b;
    delete from satisfaction.batches where research_id=p_research and id=b;
  else
    -- Mesma derivação terminal de refresh_batch_state, sem conceder ao
    -- executor humano acesso à rotina privada do worker.
    update satisfaction.batches set version=version+1,finalized_at=null,
      is_empty=not exists(select from satisfaction.documents where batch_id=b),
      status=(case
        when exists(select from satisfaction_control.jobs where batch_id=b and state='leased') then 'processing'
        when exists(select from satisfaction_control.jobs where batch_id=b and state in ('queued','suspended')) then 'queued'
        when exists(select from satisfaction.pages where batch_id=b and
          (status='recognized' or recovery_state='recovered' or disposition in ('reference','disregarded'))) then 'completed'
        else 'failed' end)::satisfaction.batch_status
      where id=b;
  end if;
  d.completed_by := auth.uid();
  d.completed_at := clock_timestamp();
  insert into satisfaction_control.import_receipts values(p_target,p_research,p_kind,u,to_jsonb(d));
  insert into core.system_audit_log(actor_user_id,module,action,entity_type,entity_id,unit_id,metadata)
    values(auth.uid(),'satisfaction',p_kind||'_delete_complete',p_kind,p_target::text,u,
      jsonb_build_object('counts',d.counts,'result','completed','research_id',p_research));
end $$;

do $acl$
declare fn regprocedure;
begin
  foreach fn in array array[
    'satisfaction_control.import_inventory(uuid,uuid,uuid)'::regprocedure,
    'public.sat06_delete_state(uuid)'::regprocedure,
    'public.sat06_begin_delete(uuid,text,text)'::regprocedure,
    'public.sat06_finish_delete(uuid)'::regprocedure,
    'public.sat06_import_preview(uuid,text,uuid)'::regprocedure,
    'public.sat06_import_state(uuid,text,uuid)'::regprocedure,
    'public.sat06_begin_import_delete(uuid,text,uuid,text,text)'::regprocedure,
    'public.sat06_finish_import_delete(uuid,text,uuid)'::regprocedure
  ] loop
    execute format('revoke all on function %s from public,anon,authenticated',fn);
    if to_regrole('service_role') is not null then
      execute format('revoke all on function %s from service_role',fn);
    end if;
    if exists(select from pg_proc where oid=fn and pronamespace='public'::regnamespace) then
      execute format('grant execute on function %s to authenticated',fn);
    end if;
  end loop;
  if to_regrole('service_role') is not null then
    revoke all on satisfaction_control.import_receipts from service_role;
  end if;
end $acl$;
notify pgrst,'reload schema';
commit;
