begin;

grant usage on schema satisfaction_control to satisfaction_domain_executor;
grant select(research_id,state) on satisfaction_control.jobs to satisfaction_domain_executor;
create policy sat05_closure_pending_jobs on satisfaction_control.jobs for select to satisfaction_domain_executor
  using (satisfaction.in_scope('satisfaction.research.manage',research_id));
grant satisfaction_domain_executor to postgres with inherit false, set true;
grant create on schema public to satisfaction_domain_executor;
set local role satisfaction_domain_executor;
create or replace function public.sat04_set_research_state(
  p_research uuid, p_version bigint, p_closed boolean, p_confirm boolean default false
) returns bigint language plpgsql security definer set search_path='' as $$
declare
  current_version bigint;
  currently_closed boolean;
begin
  perform satisfaction.lock_research(p_research, 'satisfaction.research.manage');
  select version, closed_at is not null into strict current_version, currently_closed
  from satisfaction.researches where id = p_research;
  perform satisfaction.check_version(p_version, current_version);
  if p_closed is null then
    raise exception 'Informe o estado desejado' using errcode='22023';
  end if;
  if currently_closed = p_closed then return current_version; end if;
  if p_closed and p_confirm is not true and (
    exists (select 1 from satisfaction_control.jobs j where j.research_id = p_research
      and j.state in ('queued','leased','suspended'))
    or exists (select from satisfaction.batch_quality q where q.research_id = p_research
      and ((q.status in ('completed', 'failed') and q.finalized_at is null) or q.incomplete))
    or exists (select from satisfaction.form_scope f where f.research_id = p_research
      and f.published and f.comment_state = 'pending')
    or exists (select from satisfaction.form_scope f join satisfaction.answers a on a.form_id = f.id
      where f.research_id = p_research and f.published and a.state = 'pending')
  ) then
    raise exception 'Confirme a conclusão com pendências' using errcode='PT409';
  end if;
  update satisfaction.researches r set
    closed_at = case when p_closed then clock_timestamp() end,
    updated_at = clock_timestamp(), version = r.version + 1
  where r.id = p_research returning r.version into strict current_version;
  insert into satisfaction.research_events (research_id, action, version, details)
  values (p_research, case when p_closed then 'close' else 'reopen' end, current_version,
    jsonb_build_object('confirmed', p_confirm is true));
  return current_version;
end;
$$;

reset role;
revoke create on schema public from satisfaction_domain_executor;
revoke satisfaction_domain_executor from postgres;

create table satisfaction_control.job_events (
  job_id uuid not null references satisfaction_control.jobs(id),
  request_id uuid not null,
  actor_id uuid not null references core.profiles(id),
  action text not null check (action in ('retry','cancel')),
  previous_version bigint not null,
  version bigint not null,
  reason text not null check (length(reason) between 1 and 500),
  occurred_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (job_id,request_id)
);
alter table satisfaction_control.job_events enable row level security;

-- O executor humano chama somente os contratos fechados de transição.
grant satisfaction_human_ingest_executor to postgres with inherit false, set true;
grant select on satisfaction_control.jobs,satisfaction_control.job_events to satisfaction_human_ingest_executor;
grant update(state,version,fence,resumed_by) on satisfaction_control.jobs to satisfaction_human_ingest_executor;
grant insert(job_id,request_id,actor_id,action,previous_version,version,reason) on satisfaction_control.job_events
  to satisfaction_human_ingest_executor;
create policy sat05_job_human_read on satisfaction_control.jobs for select to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction.researches r where r.id = research_id));
create policy sat05_job_human_update on satisfaction_control.jobs for update to satisfaction_human_ingest_executor
  using (exists (select 1 from satisfaction.researches r where r.id = research_id
    and private.has_unit_permission('satisfaction.job.manage',r.unit_id)))
  with check (state in ('queued','cancelled'));
create policy sat05_job_human_event_read on satisfaction_control.job_events for select to satisfaction_human_ingest_executor
  using (actor_id = auth.uid());
create policy sat05_job_human_event_write on satisfaction_control.job_events for insert to satisfaction_human_ingest_executor
  with check (actor_id = auth.uid());
create policy sat05_job_manager_research on satisfaction.researches for select to satisfaction_human_ingest_executor
  using (private.has_unit_permission('satisfaction.job.manage',unit_id));
create policy sat05_job_manager_lock on satisfaction.researches for update to satisfaction_human_ingest_executor
  using (private.has_unit_permission('satisfaction.job.manage',unit_id)) with check (false);

create function satisfaction_control.human_job_transition(p_job uuid,p_version bigint,p_request uuid,p_reason text,p_action text)
returns bigint language plpgsql set search_path = '' as $$
declare
  v_job satisfaction_control.jobs%rowtype;
  v_event satisfaction_control.job_events%rowtype;
  v_actor uuid := satisfaction_control.human_actor_id();
  v_session uuid := satisfaction_control.human_session_id();
  v_unit uuid;
  v_closed timestamptz;
  v_reason text := pg_catalog.btrim(p_reason);
begin
  if not satisfaction_control.runtime_enabled() or private.identity_application_generation(v_actor,v_session) is null then
    raise exception 'Operação indisponível' using errcode = '42501';
  end if;
  if p_action not in ('retry','cancel') or p_request is null or v_reason is null or pg_catalog.length(v_reason) not between 1 and 500 then
    raise exception 'Decisão inválida' using errcode = '22023';
  end if;
  select * into v_job from satisfaction_control.jobs where id = p_job;
  if not found then raise exception 'Trabalho indisponível' using errcode = '42501'; end if;
  select unit_id,closed_at into v_unit,v_closed from satisfaction.researches where id = v_job.research_id for update;
  if not found or not private.has_unit_permission('satisfaction.job.manage',v_unit) then
    raise exception 'Trabalho indisponível' using errcode = '42501';
  end if;
  perform 1 from satisfaction.batches where id = v_job.batch_id for update;
  select * into strict v_job from satisfaction_control.jobs where id = p_job for update;
  select * into v_event from satisfaction_control.job_events where job_id = p_job and request_id = p_request;
  if found then
    if (v_event.actor_id,v_event.action,v_event.reason,v_event.previous_version) is distinct from (v_actor,p_action,v_reason,p_version) then
      raise exception 'Decisão divergente' using errcode = 'PT409';
    end if;
    return v_event.version;
  end if;
  if v_job.version is distinct from p_version or (p_action='cancel' and v_job.state in ('complete','cancelled'))
      or (p_action='retry' and (v_job.state not in ('failed','suspended') or v_job.attempt_count >= 3
        or v_closed is not null or not private.sat05_unit_active(v_unit,true)
        or not private.has_unit_permission(v_job.permission_key,v_unit))) then
    raise exception 'Trabalho ou pesquisa indisponível para a transição' using errcode = 'PT409';
  end if;
  update satisfaction_control.jobs set
    state = case when p_action = 'cancel' then 'cancelled' else 'queued' end,
    resumed_by = case when p_action = 'retry' then v_actor else resumed_by end,
    version = version+1, fence = fence+1
  where id = p_job returning version into v_job.version;
  insert into satisfaction_control.job_events(job_id,request_id,actor_id,action,previous_version,version,reason)
  values (p_job,p_request,v_actor,p_action,p_version,v_job.version,v_reason);
  return v_job.version;
end
$$;

create function public.sat05_retry(p_job uuid,p_version bigint,p_request uuid,p_reason text) returns bigint
language sql security definer set search_path = '' as $$
  select satisfaction_control.human_job_transition(p_job,p_version,p_request,p_reason,'retry')
$$;
create function public.sat05_cancel(p_job uuid,p_version bigint,p_request uuid,p_reason text) returns bigint
language sql security definer set search_path = '' as $$
  select satisfaction_control.human_job_transition(p_job,p_version,p_request,p_reason,'cancel')
$$;
revoke all on function satisfaction_control.human_job_transition(uuid,bigint,uuid,text,text), public.sat05_retry(uuid,bigint,uuid,text),
  public.sat05_cancel(uuid,bigint,uuid,text) from public,anon,authenticated;
do $$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_control.human_job_transition(uuid,bigint,uuid,text,text),
      public.sat05_retry(uuid,bigint,uuid,text),public.sat05_cancel(uuid,bigint,uuid,text) from service_role;
  end if;
end $$;
grant execute on function satisfaction_control.human_job_transition(uuid,bigint,uuid,text,text) to satisfaction_human_ingest_executor;
grant execute on function public.sat05_retry(uuid,bigint,uuid,text),public.sat05_cancel(uuid,bigint,uuid,text) to authenticated;
grant create on schema public to satisfaction_human_ingest_executor;
alter function public.sat05_retry(uuid,bigint,uuid,text) owner to satisfaction_human_ingest_executor;
alter function public.sat05_cancel(uuid,bigint,uuid,text) owner to satisfaction_human_ingest_executor;
revoke create on schema public from satisfaction_human_ingest_executor;
revoke satisfaction_human_ingest_executor from postgres;

commit;
