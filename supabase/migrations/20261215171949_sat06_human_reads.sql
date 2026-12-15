begin;

-- Projeções humanas da SAT-06. Os executores técnicos e a custódia mantêm
-- as autoridades anteriores. O PostgREST continua aplicando o pre-request GG-05B.
grant satisfaction_storage_executor, satisfaction_domain_executor to postgres with inherit false, set true;
grant usage, create on schema private to satisfaction_storage_executor;
grant create on schema public to satisfaction_domain_executor, satisfaction_storage_executor;
grant usage on schema core to satisfaction_storage_executor;
grant select (id, code, name, active) on core.units to satisfaction_storage_executor;
create policy sat06_unit_reference on core.units for select to satisfaction_storage_executor
  using (private.has_unit_permission('satisfaction.research.read', id));

grant select (id, research_id, batch_id, original_name) on satisfaction.documents to satisfaction_domain_executor;
create policy sat06_document_label on satisfaction.documents for select to satisfaction_domain_executor
  using (satisfaction.in_scope('satisfaction.research.read', research_id));

grant select (job_id, actor_id, action, version, reason, occurred_at)
  on satisfaction_control.job_events to satisfaction_storage_executor;
create policy sat06_job_history on satisfaction_control.job_events for select to satisfaction_storage_executor
  using (exists (
    select from satisfaction_control.jobs j join satisfaction.researches r on r.id = j.research_id
    where j.id = job_id and private.has_unit_permission('satisfaction.research.read', r.unit_id)
  ));

create index sat06_pages_research_cursor on satisfaction.pages(research_id, document_id, page_number);
create index sat06_evidence_page_cursor on satisfaction_control.evidence(document_id, page_number, id)
  where verified_at is not null;
create index sat06_jobs_research_cursor on satisfaction_control.jobs(research_id, id);
create index sat06_job_events_version on satisfaction_control.job_events(job_id, version);

set local role satisfaction_storage_executor;

create function private.sat06_human_application() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.identity_enabled() and private.identity_application_generation(
    satisfaction_control.human_actor_id(), satisfaction_control.human_session_id()
  ) is not null
$$;
revoke all on function private.sat06_human_application() from public, anon, authenticated;
grant execute on function private.sat06_human_application() to satisfaction_domain_executor;

create function public.sat06_units(p_after uuid default null)
returns table(id uuid, code text, name text, active boolean)
language sql stable security definer set search_path = '' as $$
  select u.id, u.code, u.name, u.active
  from core.units u where (p_after is null or u.id > p_after)
    and (select private.sat06_human_application())
  order by u.id limit 100
$$;

create function public.sat06_runtime(p_research uuid)
returns table(enabled boolean, unit_active boolean)
language sql stable security definer set search_path = '' as $$
  select satisfaction_control.runtime_enabled(), u.active
  from satisfaction.researches r join core.units u on u.id = r.unit_id
  where r.id = p_research and (select private.sat06_human_application())
$$;

create function public.sat06_jobs(p_research uuid, p_batch uuid default null, p_after uuid default null)
returns table(id uuid, batch_id uuid, document_id uuid, page_number integer, state text,
  version bigint, attempt_count integer, accepted_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select j.id, j.batch_id, j.document_id, j.page_number, j.state, j.version, j.attempt_count, j.accepted_at
  from satisfaction.researches r join satisfaction_control.jobs j on j.research_id = r.id
  where r.id = p_research and (p_after is null or j.id > p_after)
    and (p_batch is null or j.batch_id = p_batch)
    and (select private.sat06_human_application())
  order by j.id limit 50
$$;

create function public.sat06_job_history(p_research uuid, p_job uuid, p_after bigint default 0)
returns table(version bigint, action text, reason text, actor_id uuid, occurred_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select e.version, e.action, e.reason, e.actor_id, e.occurred_at
  from satisfaction.researches r join satisfaction_control.jobs j on j.research_id = r.id
  join satisfaction_control.job_events e on e.job_id = j.id
  where r.id = p_research and j.id = p_job and e.version > coalesce(p_after, 0)
    and (select private.sat06_human_application())
  order by e.version limit 50
$$;

create function public.sat06_evidence(p_research uuid, p_document uuid, p_page integer, p_after uuid default null)
returns table(id uuid, object_key text, kind text, indicator text, recorded_at timestamptz)
language sql security definer set search_path = '' as $$
  select e.id, e.id::text || '.png', e.kind, e.indicator, e.verified_at
  from satisfaction.researches r join satisfaction_control.jobs j on j.research_id = r.id
  join satisfaction_control.attempts a on a.job_id = j.id
  join satisfaction_control.evidence e on e.attempt_id = a.id and e.document_id = j.document_id
  where r.id = p_research and j.document_id = p_document and e.page_number = p_page
    and (p_after is null or e.id > p_after)
    and e.verified_at is not null and a.state = 'complete'
    and (select private.sat06_human_application())
    and satisfaction_control.published_object_read('satisfaction-evidence', e.id::text || '.png')
  order by e.id limit 50
$$;

-- O recibo mostra exclusivamente a operação finalizada do titular. Antes
-- disso, o cliente mantém a chave original e trata o resultado como incerto.
create function public.sat06_upload_receipt(p_research uuid, p_request uuid)
returns table(batch_id uuid, ordinal integer, state text)
language sql stable security definer set search_path = '' as $$
  select o.batch_id, f.ordinal, case when f.state in ('confirmed', 'duplicate') then f.state else 'unresolved' end
  from satisfaction.researches r join satisfaction_control.operations o on o.research_id = r.id
  left join satisfaction_control.files f on f.operation_id = o.id
  where r.id = p_research and o.request_id = p_request and o.closed_at is not null
    and o.actor_id = satisfaction_control.human_actor_id()
    and private.has_unit_permission('satisfaction.document.ingest', r.unit_id)
    and (select private.sat06_human_application())
  order by f.ordinal limit 40
$$;

reset role;
set local role satisfaction_domain_executor;

create function public.sat06_batches(p_research uuid, p_after bigint default 0)
returns table(id uuid, number bigint, name text, status text, expected_sheets integer, is_empty boolean,
  finalized_at timestamptz, version bigint, pages_found bigint, errors bigint, disregarded bigint,
  incomplete boolean, unconfirmed boolean)
language sql stable security definer set search_path = '' as $$
  select q.id, q.number, q.name, q.status::text, q.expected_sheets, q.is_empty, q.finalized_at,
    q.version, q.pages_found, q.errors, q.disregarded, q.incomplete, q.unconfirmed
  from satisfaction.batch_quality q
  where q.research_id = p_research and q.number > coalesce(p_after, 0)
    and (select private.sat06_human_application())
  order by q.number limit 50
$$;

create function public.sat06_pages(p_research uuid, p_batch uuid default null,
  p_document uuid default null, p_page integer default null,
  p_after_document uuid default null, p_after_page integer default null)
returns table(batch_id uuid, document_id uuid, page_number integer, original_name text, status text,
  disposition text, recovery_state text, recovery_version bigint, reason_code text, form_id uuid)
language sql stable security definer set search_path = '' as $$
  select p.batch_id, p.document_id, p.page_number, d.original_name, p.status::text, p.disposition,
    p.recovery_state, p.recovery_version, p.reason_code, f.id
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

create function public.sat06_page_history(p_research uuid, p_document uuid, p_page integer, p_after bigint default 0)
returns table(version bigint, action text, justification text, actor_id uuid, decided_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select d.version, d.action, d.justification, d.actor_id, d.decided_at
  from satisfaction.pages p join satisfaction.page_decisions d
    on (p.document_id, p.page_number) = (d.document_id, d.page_number)
  where p.research_id = p_research and p.document_id = p_document and p.page_number = p_page
    and d.version > coalesce(p_after, 0) and (select private.sat06_human_application())
  order by d.version limit 50
$$;

reset role;

do $$
declare routine record;
  has_service boolean := to_regrole('service_role') is not null;
begin
  for routine in
    select p.oid::regprocedure as signature, pg_get_userbyid(p.proowner) as owner
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('sat06_units', 'sat06_runtime', 'sat06_jobs',
      'sat06_job_history', 'sat06_evidence', 'sat06_upload_receipt', 'sat06_batches', 'sat06_pages', 'sat06_page_history')
  loop
    execute format('set local role %I', routine.owner);
    execute format('revoke all on function %s from public, anon, authenticated', routine.signature);
    if has_service then
      execute format('revoke all on function %s from service_role', routine.signature);
    end if;
    execute format('grant execute on function %s to authenticated', routine.signature);
    reset role;
  end loop;
end $$;

revoke create on schema public from satisfaction_domain_executor, satisfaction_storage_executor;
revoke create on schema private from satisfaction_storage_executor;
revoke satisfaction_storage_executor, satisfaction_domain_executor from postgres;

notify pgrst, 'reload schema';
commit;
