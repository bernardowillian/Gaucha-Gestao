begin;

-- A prévia pública lê um snapshot. Só a confirmação toma o lock exclusivo
-- e recalcula o impacto com a pesquisa protegida contra novas escritas.
create or replace function satisfaction_control.guard_research_write() returns trigger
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
  -- Uma confirmação recusada não deve interromper o worker nem abortar uma transferência.
  perform pg_advisory_xact_lock_shared(hashtextextended('sat06:'||target,0));
  if target is null or exists(select from satisfaction_control.deletions where research_id=target) then
    raise exception 'Pesquisa indisponível para alterações' using errcode='PT409';
  end if;
  return new;
end $$;

create or replace function public.sat06_delete_preview(p_research uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid; impact jsonb; stamp jsonb;
begin
  u := satisfaction_control.authorize_delete(p_research);
  if exists(select from satisfaction_control.deletions where research_id=p_research) then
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

create or replace function public.sat06_begin_delete(p_research uuid,p_version text,p_phrase text) returns void
language plpgsql security definer set search_path='' as $$
declare u uuid; current_preview jsonb;
begin
  u := satisfaction_control.authorize_delete(p_research);
  if p_phrase is distinct from 'excluir pesquisa' then raise exception 'Confirmação inválida' using errcode='22023'; end if;
  perform 1 from satisfaction.researches where id=p_research for update nowait;
  if exists(select from satisfaction_control.deletions where research_id=p_research) then return; end if;
  if not pg_try_advisory_xact_lock(hashtextextended('sat06:'||p_research,0)) then
    raise exception 'Alteração concorrente' using errcode='PT409';
  end if;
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

commit;
