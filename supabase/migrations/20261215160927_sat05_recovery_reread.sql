begin;

grant select(document_id,page_number,action,version,details) on satisfaction.page_decisions to satisfaction_work_executor;
create policy sat05_worker_recovery_history on satisfaction.page_decisions for select to satisfaction_work_executor using (true);
grant select(form_id,indicator,state,version), update(state,final_option,version) on satisfaction.answers to satisfaction_work_executor;
create policy sat05_worker_read_imported_answers on satisfaction.answers for select to satisfaction_work_executor
  using (exists (select from satisfaction.forms f where f.id = form_id and f.document_id is not null));
create policy sat05_worker_replace_placeholder on satisfaction.answers for update to satisfaction_work_executor
  using (state = 'excluded' and exists (select from satisfaction.forms f where f.id = form_id and f.document_id is not null))
  with check (exists (select from satisfaction.forms f where f.id = form_id and f.document_id is not null));

grant satisfaction_work_executor,satisfaction_human_ingest_executor to postgres with inherit false,set true;
grant create on schema satisfaction_work to satisfaction_work_executor;
grant create on schema public to satisfaction_human_ingest_executor;
set local role satisfaction_work_executor;
create or replace function satisfaction_work.complete(p_attempt uuid,p_fence bigint,p_result jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_attempt satisfaction_control.attempts%rowtype := satisfaction_control.lock_attempt(p_attempt,p_fence);
  v_job satisfaction_control.jobs%rowtype;
  v_evidence satisfaction_control.evidence%rowtype;
  v_page record;
  v_entry jsonb;
  v_rows jsonb;
  v_row jsonb;
  v_receipt jsonb;
  v_result bytea;
  v_form uuid;
  v_replace_placeholder boolean;
  v_new_form boolean;
  v_decision record;
  v_number integer;
  v_version integer;
  v_expected integer;
  v_status satisfaction.page_status;
  v_state satisfaction.answer_state;
  v_option satisfaction.vote_option;
  v_algorithm text := 'omr-2.5.0-hibrido-rc.2';
  v_reason text;
  v_raster bytea;
begin
  if p_result is null or pg_catalog.octet_length(p_result::text) > 16777216
      or pg_catalog.jsonb_typeof(p_result->'pages') is distinct from 'array'
      or pg_catalog.jsonb_typeof(p_result->'evidence') is distinct from 'array' then
    raise exception 'Resultado OMR inválido' using errcode = '22023';
  end if;
  v_result := pg_catalog.sha256(pg_catalog.convert_to(p_result::text,'UTF8'));
  if v_attempt.id is null then
    return satisfaction_control.runtime_enabled() and exists (
      select 1 from satisfaction_control.attempts a join satisfaction_control.consumers c on c.user_id = a.consumer_id
      where a.id = p_attempt and a.fence = p_fence and a.state = 'complete' and a.result_sha256 = v_result
        and a.role_oid = (session_user::regrole)::oid and c.enabled and c.generation = a.generation
        and c.session_id = a.session_id and private.bound_technical_session_live(c.user_id,c.session_id,false)
    );
  end if;
  select * into strict v_job from satisfaction_control.jobs where id = v_attempt.job_id;
  -- O lock da pesquisa já serializa operações humanas e técnicas do mesmo lote.
  perform 1 from satisfaction.pages p where p.document_id = v_job.document_id
    and (v_job.page_number is null or p.page_number = v_job.page_number) order by p.page_number for update;
  select count(*) into v_expected from satisfaction.pages p where p.document_id = v_job.document_id
    and (v_job.page_number is null or p.page_number = v_job.page_number);
  if v_expected not between 1 and 1000 or pg_catalog.jsonb_array_length(p_result->'pages') <> v_expected
      or (select count(distinct entry->>'page') from pg_catalog.jsonb_array_elements(p_result->'pages') entry) <> v_expected
      or pg_catalog.jsonb_array_length(p_result->'evidence') <> (select count(*) from satisfaction_control.evidence where attempt_id = v_attempt.id)
      or (select count(distinct receipt->>'id') from pg_catalog.jsonb_array_elements(p_result->'evidence') receipt)
        <> pg_catalog.jsonb_array_length(p_result->'evidence') then
    raise exception 'Resultado OMR incompleto' using errcode = '22023';
  end if;
  for v_receipt in select value from pg_catalog.jsonb_array_elements(p_result->'evidence') loop
    select * into v_evidence from satisfaction_control.evidence where id = (v_receipt->>'id')::uuid and attempt_id = v_attempt.id;
    if not found or v_evidence.bytes is distinct from (v_receipt->>'bytes')::integer
        or v_evidence.sha256 is distinct from pg_catalog.decode(v_receipt->>'sha256','hex') or not exists (
          select 1 from satisfaction_control.transfer_debits d where d.id = (v_receipt->>'transfer_id')::uuid
            and d.attempt_id = v_attempt.id and d.fence = p_fence and d.method = 'GET' and d.finished_at is not null
            and d.finished_at <= d.expires_at and d.bucket = 'satisfaction-evidence' and d.object_key = v_evidence.id::text || '.png'
        ) or not exists (
          select 1 from storage.objects o where o.bucket_id = 'satisfaction-evidence' and o.name = v_evidence.id::text || '.png'
            and o.id = (v_receipt->>'object_id')::uuid and o.version = v_receipt->>'version'
        ) then raise exception 'Evidência sem verificação correspondente' using errcode = 'PT409'; end if;
    update satisfaction_control.evidence
    set object_id = (v_receipt->>'object_id')::uuid, object_version = v_receipt->>'version', verified_at = pg_catalog.clock_timestamp()
    where id = v_evidence.id;
  end loop;
  for v_entry in select value from pg_catalog.jsonb_array_elements(p_result->'pages') loop
    v_number := (v_entry->>'page')::integer;
    v_status := (v_entry->>'status')::satisfaction.page_status;
    v_reason := v_entry->>'reason';
    v_rows := v_entry->'rows';
    v_raster := pg_catalog.decode(v_entry->>'raster_sha256','hex');
    select p.disposition,p.recovery_version,p.recovery_state into v_page from satisfaction.pages p where p.document_id = v_job.document_id
      and p.page_number = v_number and (v_job.page_number is null or p.page_number = v_job.page_number);
    if not found or v_entry->>'algorithm' is distinct from v_algorithm or v_status is null or v_status = 'queued'
        or coalesce(pg_catalog.length(v_reason),0) > 80
        or (v_raster is not null and pg_catalog.octet_length(v_raster) <> 32)
        or (v_status = 'recognized' and (v_raster is null or pg_catalog.jsonb_typeof(v_rows) is distinct from 'array')) then
      raise exception 'Página OMR inválida' using errcode = '22023';
    end if;
    if v_status = 'recognized' and (pg_catalog.jsonb_array_length(v_rows) <> 8
        or (select count(distinct entry->>'indicator') from pg_catalog.jsonb_array_elements(v_rows) entry) <> 8) then
      raise exception 'Leituras OMR incompletas' using errcode = '22023';
    end if;
    select coalesce(max(a.attempt),0)+1 into v_version from satisfaction.page_attempts a
      where a.document_id = v_job.document_id and a.page_number = v_number;
    insert into satisfaction.page_attempts(document_id,page_number,attempt,status,algorithm_version,reason_code,evidence)
    values (v_job.document_id,v_number,v_version,v_status,v_algorithm,v_reason,
      pg_catalog.jsonb_build_object('execution_attempt',v_attempt.id,'rows',coalesce(v_rows,'[]'::jsonb)));
    select id into v_form from satisfaction.forms where document_id = v_job.document_id and page_number = v_number;
    -- Uma releitura obsoleta só acrescenta o registro da tentativa.
    if v_page.disposition is not null
        or v_page.recovery_version <> coalesce(v_job.expected_page_version,0) then continue; end if;

    v_replace_placeholder := false;
    if v_form is not null and v_job.page_number is not null and v_page.recovery_state in ('rescan','pending') then
      -- A primeira recuperação criou este formulário. O desfazer conservou
      -- seu ID e deixou os oito votos excluídos nas versões registradas.
      select d.action,d.version,d.details into v_decision from satisfaction.page_decisions d
      where d.document_id = v_job.document_id and d.page_number = v_number and d.action in ('save','undo')
      order by d.version desc limit 1;
      if found and v_decision.action = 'undo' then
        v_replace_placeholder := (
          select s.details->'previous_answers' = 'null'::jsonb
          from satisfaction.page_decisions s
          where s.document_id = v_job.document_id and s.page_number = v_number
            and s.action = 'save' and s.version < v_decision.version
          order by s.version desc limit 1
        ) is true and (
          select count(*) = 8 and bool_and(a.state = 'excluded') and
            jsonb_object_agg(a.indicator,a.version) = v_decision.details->'answer_versions'
          from satisfaction.answers a where a.form_id = v_form
        ) is true;
      end if;
    end if;

    if v_form is null or v_replace_placeholder then
      update satisfaction.pages set status = v_status, raster_sha256 = v_raster, reason_code = v_reason,
        comment_possible = coalesce(v_entry->>'comment_status' = 'possible', false),
        recovery_state = case when v_status = 'recognized' then null else 'pending' end
      where document_id = v_job.document_id and page_number = v_number;
    elsif v_page.recovery_state = 'rescan' then
      update satisfaction.pages set recovery_state = 'pending'
      where document_id = v_job.document_id and page_number = v_number;
    end if;
    if v_status <> 'recognized' then continue; end if;
    v_new_form := v_form is null;
    if v_new_form then
      insert into satisfaction.forms(research_id,batch_id,document_id,page_number,created_by)
      values (v_job.research_id,v_job.batch_id,v_job.document_id,v_number,null) returning id into v_form;
    end if;
    for v_row in select value from pg_catalog.jsonb_array_elements(v_rows) loop
      v_state := (v_row->>'state')::satisfaction.answer_state;
      v_option := case when v_state = 'valid' then (v_row->>'suggested')::satisfaction.vote_option end;
      if v_new_form then
        insert into satisfaction.answers(form_id,research_id,indicator,state,final_option)
          values (v_form,v_job.research_id,v_row->>'indicator',v_state,v_option);
      elsif v_replace_placeholder then
        update satisfaction.answers set state = v_state, final_option = v_option, version = version+1
        where form_id = v_form and indicator = v_row->>'indicator';
        if not found then raise exception 'Indicador da releitura indisponível' using errcode = '22023'; end if;
      end if;
      insert into satisfaction.answer_readings(form_id,indicator,document_id,page_number,attempt,automatic_state,
        automatic_option,suggested_option,confirmed_marks,rule,reason_code)
      values (v_form,v_row->>'indicator',v_job.document_id,v_number,v_version,v_state,v_option,
        (v_row->>'suggested')::satisfaction.vote_option,
        array(select value::satisfaction.vote_option from pg_catalog.jsonb_array_elements_text(coalesce(v_row->'confirmed','[]'::jsonb))),
        v_row->>'rule',v_row->>'reason_code');
    end loop;
  end loop;
  update satisfaction_control.attempts set state = 'complete',result_sha256 = v_result where id = v_attempt.id;
  update satisfaction_control.jobs set state = 'complete',version = version+1 where id = v_job.id;
  return true;
end
$$;

reset role;
set local role satisfaction_human_ingest_executor;
create or replace function public.sat05_decide_page(p_document uuid,p_page integer,p_version bigint,p_request uuid,p_action text,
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
  if p_action = 'rescan' then perform private.sat05_lock_authority(); end if;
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
  if (p_action in ('save','undo','pending','rescan') and v_page.disposition is not null)
      or (p_action = 'pending' and v_page.recovery_state = 'recovered') then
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
      when p_action = 'rescan' and recovery_state is distinct from 'recovered' then 'rescan' else recovery_state end,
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

reset role;
revoke create on schema satisfaction_work from satisfaction_work_executor;
revoke create on schema public from satisfaction_human_ingest_executor;
revoke satisfaction_work_executor,satisfaction_human_ingest_executor from postgres;

commit;
