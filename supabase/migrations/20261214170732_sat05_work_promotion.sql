begin;

grant satisfaction_work_executor to postgres with inherit false, set true;
grant usage on schema storage to satisfaction_work_executor;
grant select (id,bucket_id,name,version) on storage.objects to satisfaction_work_executor;
create policy sat05_evidence_object_read on storage.objects for select to satisfaction_work_executor
  using (bucket_id = 'satisfaction-evidence');
grant select on satisfaction_control.transfer_debits to satisfaction_work_executor;
create policy sat05_worker_debit_read on satisfaction_control.transfer_debits for select to satisfaction_work_executor
  using (attempt_id is not null);

alter table satisfaction_control.attempts add column result_sha256 bytea
  check (result_sha256 is null or pg_catalog.octet_length(result_sha256) = 32);
grant select (result_sha256), update (result_sha256) on satisfaction_control.attempts to satisfaction_work_executor;
grant update (object_id,object_version,verified_at) on satisfaction_control.evidence to satisfaction_work_executor;
create policy sat05_worker_evidence_receipt on satisfaction_control.evidence for update to satisfaction_work_executor
  using (exists (select 1 from satisfaction_control.attempts a where a.id = attempt_id
    and a.role_oid = (session_user::regrole)::oid and a.state = 'leased'));

create policy sat05_worker_promote_batch on satisfaction.batches for update to satisfaction_work_executor
  using (true) with check (status = 'completed');
create policy sat05_worker_promote_page on satisfaction.pages for update to satisfaction_work_executor
  using (true) with check (true);
create policy sat05_worker_attempt_read on satisfaction.page_attempts for select to satisfaction_work_executor using (true);
create policy sat05_worker_attempt_write on satisfaction.page_attempts for insert to satisfaction_work_executor with check (true);
create policy sat05_worker_form_read on satisfaction.forms for select to satisfaction_work_executor using (true);
create policy sat05_worker_form_write on satisfaction.forms for insert to satisfaction_work_executor
  with check (batch_id is not null and created_by is null);
create policy sat05_worker_answer_write on satisfaction.answers for insert to satisfaction_work_executor with check (true);
create policy sat05_worker_reading_write on satisfaction.answer_readings for insert to satisfaction_work_executor with check (true);
grant update(status,reason_code,raster_sha256,comment_possible,recovery_state,recovery_version) on satisfaction.pages
  to satisfaction_work_executor;
grant select(document_id,page_number,attempt), insert (document_id,page_number,attempt,status,algorithm_version,reason_code,evidence)
  on satisfaction.page_attempts to satisfaction_work_executor;
grant select(id,document_id,page_number), insert (research_id,batch_id,document_id,page_number,created_by) on satisfaction.forms
  to satisfaction_work_executor;
grant insert (form_id,research_id,indicator,state,final_option) on satisfaction.answers to satisfaction_work_executor;
grant insert (form_id,indicator,document_id,page_number,attempt,automatic_state,automatic_option,suggested_option,
  confirmed_marks,rule,reason_code,evidence) on satisfaction.answer_readings to satisfaction_work_executor;

create function satisfaction_work.complete(p_attempt uuid,p_fence bigint,p_result jsonb) returns boolean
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
    select p.disposition,p.recovery_version into v_page from satisfaction.pages p where p.document_id = v_job.document_id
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
    -- Decisões e formulários existentes nunca são regravados pela releitura.
    if v_form is not null or v_page.disposition is not null
        or v_page.recovery_version <> coalesce(v_job.expected_page_version,0) then continue; end if;
    update satisfaction.pages set status = v_status, raster_sha256 = v_raster, reason_code = v_reason,
      comment_possible = coalesce(v_entry->>'comment_status' = 'possible', false),
      recovery_state = case when v_status = 'recognized' then null else 'pending' end
    where document_id = v_job.document_id and page_number = v_number;
    if v_status <> 'recognized' then continue; end if;
    insert into satisfaction.forms(research_id,batch_id,document_id,page_number,created_by)
    values (v_job.research_id,v_job.batch_id,v_job.document_id,v_number,null) returning id into v_form;
    for v_row in select value from pg_catalog.jsonb_array_elements(v_rows) loop
      v_state := (v_row->>'state')::satisfaction.answer_state;
      v_option := case when v_state = 'valid' then (v_row->>'suggested')::satisfaction.vote_option end;
      insert into satisfaction.answers(form_id,research_id,indicator,state,final_option)
        values (v_form,v_job.research_id,v_row->>'indicator',v_state,v_option);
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
  if not exists (select 1 from satisfaction_control.jobs where batch_id = v_job.batch_id
    and state in ('queued','leased','suspended')) then
    update satisfaction.batches set status = 'completed' where id = v_job.batch_id;
  end if;
  return true;
end
$$;
revoke all on function satisfaction_work.complete(uuid,bigint,jsonb) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_work.complete(uuid,bigint,jsonb) from service_role;
  end if;
end $acl$;
grant create on schema satisfaction_work to satisfaction_work_executor;
alter function satisfaction_work.complete(uuid,bigint,jsonb) owner to satisfaction_work_executor;
revoke create on schema satisfaction_work from satisfaction_work_executor;
revoke satisfaction_work_executor from postgres;

commit;
