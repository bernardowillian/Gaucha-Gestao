begin;
grant satisfaction_human_ingest_executor, satisfaction_domain_executor to postgres with inherit false,set true;
grant create on schema public to satisfaction_human_ingest_executor, satisfaction_domain_executor;
grant select (received_at) on satisfaction.documents to satisfaction_domain_executor;
grant select, insert(form_id,research_id,version,state,body,detected) on satisfaction.comment_revisions to satisfaction_human_ingest_executor;
create policy sat06_recovery_comment_read on satisfaction.comment_revisions for select to satisfaction_human_ingest_executor
  using (exists (select from satisfaction.forms f where f.id=form_id and f.document_id is not null));
create policy sat06_recovery_comment_write on satisfaction.comment_revisions for insert to satisfaction_human_ingest_executor
  with check (actor_id=auth.uid() and exists (select from satisfaction.researches r where r.id=research_id
    and r.closed_at is null and private.has_unit_permission('satisfaction.page.recover',r.unit_id)
    and private.has_unit_permission('satisfaction.comment.review',r.unit_id)));
set local role satisfaction_human_ingest_executor;

create or replace function public.sat05_decide_page(p_document uuid,p_page integer,p_version bigint,p_request uuid,p_action text,
  p_reason text default null,p_answers jsonb default null,p_answer_versions jsonb default null)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  v_comment satisfaction.comment_revisions%rowtype;
  v_previous_comment bigint;
  v_comment_version bigint;
  v_saved jsonb;
  v_marks jsonb;
  v_options satisfaction.vote_option[];
  v_choice text;
  v_text text;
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
    select * into v_comment from satisfaction.comment_revisions where form_id=v_form order by version desc limit 1;
    v_comment_version := coalesce(v_comment.version,0);
    v_previous_comment := v_comment_version;
    if p_action = 'undo' then
      select details into v_saved from satisfaction.page_decisions
        where document_id=p_document and page_number=p_page and action='save' order by version desc limit 1;
      if v_saved->>'comment_version' is not null and (v_saved->>'comment_version')::bigint <> v_comment_version then
        raise exception 'Comentário revisado após a recuperação' using errcode='PT409';
      end if;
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
      -- O formato SAT-05 continua aceito para decisões somente de respostas.
      if p_answers ? 'marks' then
        v_choice := p_answers->>'comment';
        v_text := nullif(btrim(p_answers->>'text'),'');
        if v_choice is null or v_choice not in ('none','later','transcribe')
          or (v_choice='transcribe') <> (v_text is not null)
          or coalesce(jsonb_typeof(p_answers->'text'),'null') not in ('string','null')
          or length(v_text)>8000 or jsonb_typeof(p_answers->'marks') is distinct from 'object' then
          raise exception 'Recuperação inválida' using errcode='22023';
        end if;
        if p_answers->'comment_version' is distinct from to_jsonb(v_comment_version) then
          raise exception 'Comentário desatualizado' using errcode='PT409';
        end if;
        v_marks := '{}';
        v_new_answers := '{}';
        for v_pair in select * from jsonb_each(p_answers->'marks') loop
          if jsonb_typeof(v_pair.value)<>'array' then raise exception 'Marcas inválidas' using errcode='22023'; end if;
          -- A ordem do enum é a prioridade de OPTIONS no legado aee5f9b.
          select array_agg(distinct x::satisfaction.vote_option order by x::satisfaction.vote_option)
            into v_options from jsonb_array_elements_text(v_pair.value) x;
          if array_position(v_options,null) is not null or coalesce(cardinality(v_options),0)<>jsonb_array_length(v_pair.value) then
            raise exception 'Marcas inválidas' using errcode='22023';
          end if;
          v_marks := v_marks || jsonb_build_object(v_pair.key,coalesce(to_jsonb(v_options),'[]'::jsonb));
          v_new_answers := v_new_answers || jsonb_build_object(v_pair.key,jsonb_build_object(
            'state',case when v_options is null then 'blank' else 'valid' end,'option',v_options[1]));
        end loop;
      else
        v_new_answers := p_answers;
      end if;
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
    if v_choice in ('later','transcribe') or (v_choice='none' and v_comment.version is not null)
       or (p_action='undo' and (v_saved->>'previous_comment_version')::bigint < v_comment_version) then
      if not private.has_unit_permission('satisfaction.comment.review',v_unit) then
        raise exception 'Comentário indisponível' using errcode='42501';
      end if;
      if p_action='undo' then
        select * into v_comment from satisfaction.comment_revisions where form_id=v_form
          and version=(v_saved->>'previous_comment_version')::bigint;
      end if;
      v_comment_version := v_comment_version+1;
      insert into satisfaction.comment_revisions(form_id,research_id,version,state,body,detected)
      values(v_form,v_page.research_id,v_comment_version,
        case when p_action='undo' then coalesce(v_comment.state,'removed')
             when v_choice='later' then 'pending' when v_choice='transcribe' then 'transcribed' else 'removed' end,
        case when p_action='undo' then v_comment.body else v_text end,
        coalesce(v_comment.detected,false) or coalesce(v_choice='later',false));
    end if;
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
      pg_catalog.jsonb_build_object('request_sha256',v_request_hash,'previous_answers',v_old_answers,'answer_versions',v_after_versions,
        'marks',v_marks,'comment',v_choice,'previous_comment_version',v_previous_comment,'comment_version',v_comment_version));
  return v_page.recovery_version;
end
$$;

reset role;
set local role satisfaction_domain_executor;
drop function public.sat06_pages(uuid,uuid,uuid,integer,uuid,integer);
create function public.sat06_pages(p_research uuid, p_batch uuid default null,
  p_document uuid default null, p_page integer default null,
  p_after_document uuid default null, p_after_page integer default null)
returns table(batch_id uuid, document_id uuid, page_number integer, original_name text, status text,
  disposition text, recovery_state text, recovery_version bigint, reason_code text, form_id uuid, received_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.batch_id, p.document_id, p.page_number, d.original_name, p.status::text, p.disposition,
    p.recovery_state, p.recovery_version, p.reason_code, f.id, d.received_at
  from satisfaction.pages p
  join satisfaction.documents d on (d.research_id, d.batch_id, d.id) = (p.research_id, p.batch_id, p.document_id)
  left join satisfaction.forms f on (f.document_id, f.page_number) = (p.document_id, p.page_number)
  where p.research_id = p_research and (p_batch is null or p.batch_id = p_batch)
    and (p_document is null or p.document_id = p_document)
    and (p_page is null or p.page_number = p_page)
    and (p_after_document is null or (p.document_id, p.page_number) > (p_after_document, p_after_page))
    and (select private.sat06_human_application())
  order by p.document_id, p.page_number limit 50
$$;

revoke all on function public.sat06_pages(uuid,uuid,uuid,integer,uuid,integer) from public,anon;
do $$ begin
  if to_regrole('service_role') is not null then
    revoke all on function public.sat06_pages(uuid,uuid,uuid,integer,uuid,integer) from service_role;
  end if;
end $$;
grant execute on function public.sat06_pages(uuid,uuid,uuid,integer,uuid,integer) to authenticated;
reset role;
revoke create on schema public from satisfaction_human_ingest_executor, satisfaction_domain_executor;
revoke satisfaction_human_ingest_executor, satisfaction_domain_executor from postgres;
notify pgrst, 'reload schema';
commit;
