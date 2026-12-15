begin;

grant satisfaction_human_ingest_executor to postgres with inherit false, set true;
create policy sat05_recovery_research_read on satisfaction.researches for select to satisfaction_human_ingest_executor
  using (private.has_unit_permission('satisfaction.page.recover',unit_id));
create policy sat05_recovery_research_lock on satisfaction.researches for update to satisfaction_human_ingest_executor
  using (private.has_unit_permission('satisfaction.page.recover',unit_id)) with check (false);
create policy sat05_recovery_pages_read on satisfaction.pages for select to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction.researches r where r.id = research_id));
create policy sat05_recovery_pages_write on satisfaction.pages for update to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction.researches r where r.id = research_id
    and r.closed_at is null and private.has_unit_permission('satisfaction.page.recover',r.unit_id)));
create policy sat05_recovery_form_read on satisfaction.forms for select to satisfaction_human_ingest_executor
  using (batch_id is not null and exists (select 1 from satisfaction.researches r where r.id = research_id));
create policy sat05_recovery_form_insert on satisfaction.forms for insert to satisfaction_human_ingest_executor
  with check (batch_id is not null and created_by is null and exists (select 1 from satisfaction.researches r
    where r.id = research_id and r.closed_at is null and private.has_unit_permission('satisfaction.page.recover',r.unit_id)));
create policy sat05_recovery_answer_read on satisfaction.answers for select to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction.forms f where f.id = form_id));
create policy sat05_recovery_answer_write on satisfaction.answers for all to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction.forms f join satisfaction.researches r on r.id = f.research_id
    where f.id = form_id and r.closed_at is null and private.has_unit_permission('satisfaction.page.recover',r.unit_id)));
create policy sat05_recovery_revision_insert on satisfaction.answer_revisions for insert to satisfaction_human_ingest_executor
  with check (actor_id = auth.uid() and exists (select 1 from satisfaction.researches r
    where r.id = research_id and r.closed_at is null and private.has_unit_permission('satisfaction.page.recover',r.unit_id)));
create policy sat05_recovery_decision_read on satisfaction.page_decisions for select to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction.pages p where p.document_id = page_decisions.document_id and p.page_number = page_decisions.page_number));
create policy sat05_recovery_decision_insert on satisfaction.page_decisions for insert to satisfaction_human_ingest_executor
  with check (actor_id = auth.uid() and exists (select 1 from satisfaction.pages p join satisfaction.researches r on r.id = p.research_id
    where p.document_id = page_decisions.document_id and p.page_number = page_decisions.page_number
      and r.closed_at is null and private.has_unit_permission('satisfaction.page.recover',r.unit_id)));

grant select, update (disposition,recovery_state,recovery_version) on satisfaction.pages to satisfaction_human_ingest_executor;
grant select (id,research_id,batch_id,document_id,page_number), insert (research_id,batch_id,document_id,page_number,created_by) on satisfaction.forms
  to satisfaction_human_ingest_executor;
grant select (code) on satisfaction.indicators to satisfaction_human_ingest_executor;
create policy sat05_recovery_indicators on satisfaction.indicators for select to satisfaction_human_ingest_executor using (true);
grant select (form_id,indicator,state,final_option,version), insert (form_id,research_id,indicator,state,final_option),
  update (state,final_option,version) on satisfaction.answers to satisfaction_human_ingest_executor;
grant insert (form_id,research_id,indicator,version,previous_state,previous_option,state,final_option,justification)
  on satisfaction.answer_revisions to satisfaction_human_ingest_executor;
grant select, insert (document_id,page_number,version,request_id,action,justification,details)
  on satisfaction.page_decisions to satisfaction_human_ingest_executor;
grant insert (page_number,expected_page_version,request_id) on satisfaction_control.jobs to satisfaction_human_ingest_executor;

create function public.sat05_decide_page(p_document uuid,p_page integer,p_version bigint,p_request uuid,p_action text,
  p_reason text default null,p_answers jsonb default null,p_answer_versions jsonb default null)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := satisfaction_control.human_actor_id();
  v_page satisfaction.pages%rowtype;
  v_decision satisfaction.page_decisions%rowtype;
  v_unit uuid;
  v_closed timestamptz;
  v_form uuid;
  v_prior jsonb;
  v_prior_versions jsonb;
  v_new_answers jsonb;
  v_old_answers jsonb;
  v_old_versions jsonb;
  v_after_versions jsonb;
  v_pair record;
  v_vote satisfaction.vote_option;
  v_state satisfaction.answer_state;
  v_previous record;
  v_reason text := nullif(pg_catalog.btrim(p_reason),'');
  v_request_hash text := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(p_action,p_version,v_reason,p_answers,p_answer_versions)::text,'UTF8')),'hex');
begin
  if not satisfaction_control.runtime_enabled()
      or private.identity_application_generation(v_actor,satisfaction_control.human_session_id()) is null then
    raise exception 'Operação indisponível' using errcode = '42501';
  end if;
  if p_request is null or p_action is null or p_action not in ('save','undo','pending','rescan','reference','disregard','restore')
      or pg_catalog.length(v_reason) > 500 or p_action in ('undo','rescan','reference','disregard','restore') and v_reason is null then
    raise exception 'Decisão inválida' using errcode = '22023';
  end if;
  select * into v_page from satisfaction.pages where document_id = p_document and page_number = p_page;
  if not found then raise exception 'Página indisponível' using errcode = '42501'; end if;
  select unit_id,closed_at into v_unit,v_closed from satisfaction.researches where id = v_page.research_id for update;
  if not found or not private.has_unit_permission('satisfaction.page.recover',v_unit) then
    raise exception 'Página indisponível' using errcode = '42501';
  end if;
  perform 1 from satisfaction.batches where id = v_page.batch_id for update;
  select * into strict v_page from satisfaction.pages where document_id = p_document and page_number = p_page for update;
  select * into v_decision from satisfaction.page_decisions where document_id = p_document and page_number = p_page and request_id = p_request;
  if found then
    if v_decision.actor_id <> v_actor or v_decision.details->>'request_sha256' is distinct from v_request_hash then
      raise exception 'Decisão divergente' using errcode = 'PT409';
    end if;
    return v_decision.version;
  end if;
  if v_closed is not null or v_page.recovery_version is distinct from p_version or not private.sat05_unit_active(v_unit,true) then
    raise exception 'Página ou pesquisa indisponível para a transição' using errcode = 'PT409';
  end if;
  if p_action in ('save','undo','pending','rescan') and v_page.disposition is not null then
    raise exception 'Página indisponível para recuperação' using errcode = 'PT409';
  end if;
  if p_action in ('save','undo') then
    select id into v_form from satisfaction.forms where document_id = p_document and page_number = p_page;
    if v_form is not null then
      select pg_catalog.jsonb_object_agg(a.indicator, pg_catalog.jsonb_build_object('state',a.state,'option',a.final_option)),
        pg_catalog.jsonb_object_agg(a.indicator,a.version) into v_old_answers,v_old_versions
      from satisfaction.answers a where a.form_id = v_form;
    end if;
    if p_action = 'undo' then
      if v_page.recovery_state is distinct from 'recovered' then raise exception 'Recuperação indisponível' using errcode = 'PT409'; end if;
      select d.details->'previous_answers',d.details->'answer_versions' into v_prior,v_prior_versions
      from satisfaction.page_decisions d where d.document_id = p_document and d.page_number = p_page and d.action = 'save'
      order by d.version desc limit 1;
      if not found or v_prior_versions is distinct from v_old_versions then
        raise exception 'Respostas revisadas após a recuperação' using errcode = 'PT409';
      end if;
      v_new_answers := nullif(v_prior,'null'::jsonb);
      if v_new_answers is null then
        select pg_catalog.jsonb_object_agg(i.code,pg_catalog.jsonb_build_object('state','excluded','option',null))
          into v_new_answers from satisfaction.indicators i;
      end if;
    else
      if v_page.status = 'recognized' and v_page.recovery_state is distinct from 'recovered' then
        raise exception 'Página disponível na revisão de votos' using errcode = 'PT409';
      end if;
      if v_form is not null and v_old_versions is distinct from p_answer_versions then
        raise exception 'Versões das respostas desatualizadas' using errcode = 'PT409';
      end if;
      v_new_answers := p_answers;
    end if;
    if pg_catalog.jsonb_typeof(v_new_answers) is distinct from 'object' or
       (select count(*) from pg_catalog.jsonb_object_keys(v_new_answers)) <> 8 or exists (
         select 1 from satisfaction.indicators i where not v_new_answers ? i.code
       ) then raise exception 'Informe os oito indicadores' using errcode = '22023'; end if;
    if v_form is null then
      insert into satisfaction.forms(research_id,batch_id,document_id,page_number,created_by)
      values (v_page.research_id,v_page.batch_id,p_document,p_page,null) returning id into v_form;
    end if;
    for v_pair in select key,value from pg_catalog.jsonb_each(v_new_answers) loop
      v_state := (v_pair.value->>'state')::satisfaction.answer_state;
      v_vote := (v_pair.value->>'option')::satisfaction.vote_option;
      if v_state is null or (v_state = 'valid') <> (v_vote is not null) then
        raise exception 'Resposta inválida' using errcode = '22023';
      end if;
      select a.state,a.final_option,a.version into v_previous from satisfaction.answers a where a.form_id = v_form and a.indicator = v_pair.key for update;
      if not found then
        insert into satisfaction.answers(form_id,research_id,indicator,state,final_option)
        values (v_form,v_page.research_id,v_pair.key,v_state,v_vote);
      elsif (v_previous.state,v_previous.final_option) is distinct from (v_state,v_vote) then
        update satisfaction.answers set state = v_state,final_option = v_vote,version = version+1
        where form_id = v_form and indicator = v_pair.key;
        insert into satisfaction.answer_revisions(form_id,indicator,research_id,version,previous_state,previous_option,state,final_option,justification)
        values (v_form,v_pair.key,v_page.research_id,v_previous.version+1,v_previous.state,v_previous.final_option,v_state,v_vote,v_reason);
      end if;
    end loop;
    select pg_catalog.jsonb_object_agg(a.indicator,a.version) into v_after_versions from satisfaction.answers a where a.form_id = v_form;
  end if;
  update satisfaction.pages set recovery_version = recovery_version+1,
    recovery_state = case when p_action = 'save' then 'recovered' when p_action in ('undo','pending') then 'pending'
      when p_action = 'rescan' then 'rescan' else recovery_state end,
    disposition = case when p_action = 'reference' then 'reference' when p_action = 'disregard' then 'disregarded'
      when p_action = 'restore' then null else disposition end
    where document_id = p_document and page_number = p_page returning recovery_version into v_page.recovery_version;
  if p_action = 'rescan' then
    if exists (select 1 from satisfaction_control.jobs where document_id = p_document and (page_number is null or page_number = p_page)
      and state in ('queued','leased','suspended')) then raise exception 'Trabalho anterior pendente' using errcode = 'PT409'; end if;
    insert into satisfaction_control.jobs(research_id,batch_id,document_id,page_number,expected_page_version,accepted_by,permission_key,request_id)
      values (v_page.research_id,v_page.batch_id,p_document,p_page,v_page.recovery_version,v_actor,'satisfaction.page.recover',p_request);
  end if;
  update satisfaction.batches set finalized_at = null,version = version+1,
    status = case when p_action = 'rescan' then 'queued'::satisfaction.batch_status else status end where id = v_page.batch_id;
  insert into satisfaction.page_decisions(document_id,page_number,version,request_id,action,justification,details)
    values (p_document,p_page,v_page.recovery_version,p_request,p_action,v_reason,
      pg_catalog.jsonb_build_object('request_sha256',v_request_hash,'previous_answers',v_old_answers,'answer_versions',v_after_versions));
  return v_page.recovery_version;
end
$$;

revoke all on function public.sat05_decide_page(uuid,integer,bigint,uuid,text,text,jsonb,jsonb) from public,anon,authenticated;
do $$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function public.sat05_decide_page(uuid,integer,bigint,uuid,text,text,jsonb,jsonb) from service_role;
  end if;
end $$;
grant execute on function public.sat05_decide_page(uuid,integer,bigint,uuid,text,text,jsonb,jsonb) to authenticated;
grant create on schema public to satisfaction_human_ingest_executor;
alter function public.sat05_decide_page(uuid,integer,bigint,uuid,text,text,jsonb,jsonb) owner to satisfaction_human_ingest_executor;
revoke create on schema public from satisfaction_human_ingest_executor;
revoke satisfaction_human_ingest_executor from postgres;

commit;
