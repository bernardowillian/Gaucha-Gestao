begin;

-- As transições SAT-05 já serializam pela pesquisa e pelo lote. O estado de
-- conferência continua derivado pelas projeções e RPCs da SAT-04.
grant select(status,finalized_at), update(version,finalized_at) on satisfaction.batches to satisfaction_work_executor;
grant select(batch_id,status,recovery_state) on satisfaction.pages to satisfaction_work_executor;
alter policy sat05_worker_promote_batch on satisfaction.batches with check (true);
create index sat05_jobs_batch on satisfaction_control.jobs(batch_id,state);

create function satisfaction_control.refresh_batch_state(p_batch uuid)
returns void language sql set search_path = '' as $$
  with result as (
    select case
      when exists (select from satisfaction_control.jobs where batch_id = p_batch and state = 'leased') then 'processing'
      when exists (select from satisfaction_control.jobs where batch_id = p_batch and state in ('queued','suspended')) then 'queued'
      when exists (select from satisfaction.pages where batch_id = p_batch and
        (status = 'recognized' or recovery_state = 'recovered' or disposition in ('reference','disregarded'))) then 'completed'
      else 'failed'
    end::satisfaction.batch_status as status
  )
  update satisfaction.batches b set status = r.status, finalized_at = null,
    version = b.version + case when b.finalized_at is not null then 1 else 0 end
  from result r where b.id = p_batch and b.status <> r.status
$$;

create function satisfaction_control.mark_unprocessed_pages(p_document uuid, p_page integer, p_expected bigint, p_state text)
returns void language sql set search_path = '' as $$
  update satisfaction.pages p set
    status = case when p.status = 'queued' then 'failed'::satisfaction.page_status else p.status end,
    reason_code = case when p.status = 'queued' then 'job_' || p_state else p.reason_code end,
    recovery_state = 'pending'
  where p.document_id = p_document
    and (p_page is null or p.page_number = p_page)
    and p.disposition is null and p.recovery_version = coalesce(p_expected,0)
    and (p.status = 'queued' and p.recovery_state is null or p.recovery_state = 'rescan')
$$;
grant select(reason_code) on satisfaction.pages to satisfaction_work_executor;

create function satisfaction_control.sync_job_batch_state()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.state in ('suspended','cancelled') then
    update satisfaction_control.attempts set state = 'revoked', reason = case
      when new.state = 'cancelled' then 'cancelled' else 'origin' end
    where job_id = new.id and fence = old.fence and state = 'leased';
  end if;
  if new.state in ('failed','cancelled') then
    perform satisfaction_control.mark_unprocessed_pages(new.document_id,new.page_number,new.expected_page_version,new.state);
  end if;
  perform satisfaction_control.refresh_batch_state(new.batch_id);
  return null;
end
$$;

create function satisfaction_control.sync_page_decision_batch_state()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform satisfaction_control.refresh_batch_state(p.batch_id)
  from satisfaction.pages p where p.document_id = new.document_id and p.page_number = new.page_number
    and exists (select from satisfaction_control.jobs j where j.batch_id = p.batch_id);
  return null;
end
$$;

revoke all on function satisfaction_control.refresh_batch_state(uuid),
  satisfaction_control.mark_unprocessed_pages(uuid,integer,bigint,text),
  satisfaction_control.sync_job_batch_state(), satisfaction_control.sync_page_decision_batch_state()
  from public,anon,authenticated;
do $$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_control.refresh_batch_state(uuid),
      satisfaction_control.mark_unprocessed_pages(uuid,integer,bigint,text),
      satisfaction_control.sync_job_batch_state(), satisfaction_control.sync_page_decision_batch_state()
      from service_role;
  end if;
end $$;
create trigger sat05_sync_job_batch_state after update of state on satisfaction_control.jobs
for each row when (old.state is distinct from new.state) execute function satisfaction_control.sync_job_batch_state();
create trigger sat05_sync_page_decision_batch_state after insert on satisfaction.page_decisions
for each row execute function satisfaction_control.sync_page_decision_batch_state();

-- O perfil fica desabilitado durante a evolução. Reconciliar exclusivamente
-- lotes SAT-05 sem conferência consolidada e páginas sem decisão posterior.
do $$
declare v_job record; v_batch record;
begin
  for v_job in
    select j.document_id,j.page_number,j.expected_page_version,j.state
    from satisfaction_control.jobs j join satisfaction.batches b on b.id = j.batch_id
    where j.state in ('failed','cancelled') and b.finalized_at is null
    order by j.accepted_at desc,j.id
  loop
    perform satisfaction_control.mark_unprocessed_pages(v_job.document_id,v_job.page_number,v_job.expected_page_version,v_job.state);
  end loop;
  for v_batch in
    select distinct j.batch_id from satisfaction_control.jobs j
    join satisfaction.batches b on b.id = j.batch_id where b.finalized_at is null
  loop
    perform satisfaction_control.refresh_batch_state(v_batch.batch_id);
  end loop;
end
$$;

grant satisfaction_work_executor to postgres with inherit false,set true;
grant create on schema satisfaction_control to satisfaction_work_executor;
alter function satisfaction_control.refresh_batch_state(uuid) owner to satisfaction_work_executor;
alter function satisfaction_control.mark_unprocessed_pages(uuid,integer,bigint,text) owner to satisfaction_work_executor;
alter function satisfaction_control.sync_job_batch_state() owner to satisfaction_work_executor;
alter function satisfaction_control.sync_page_decision_batch_state() owner to satisfaction_work_executor;
revoke create on schema satisfaction_control from satisfaction_work_executor;
revoke satisfaction_work_executor from postgres;

commit;
