begin;

-- O lock de linha do worker também representa conflito recuperável no PostgREST.
create or replace function public.sat06_begin_delete(p_research uuid,p_version text,p_phrase text) returns void
language plpgsql security definer set search_path='' as $$
declare u uuid; current_preview jsonb;
begin
  u := satisfaction_control.authorize_delete(p_research);
  if p_phrase is distinct from 'excluir pesquisa' then raise exception 'Confirmação inválida' using errcode='22023'; end if;
  begin
    perform 1 from satisfaction.researches where id=p_research for update nowait;
  exception when lock_not_available then
    raise exception 'Alteração concorrente' using errcode='PT409';
  end;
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
