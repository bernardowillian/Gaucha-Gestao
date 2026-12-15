begin;

do $$
declare
  v_name name;
  v_role pg_catalog.pg_roles%rowtype;
begin
  foreach v_name in array array['satisfaction_storage_executor']::name[] loop
    if pg_catalog.to_regrole(v_name) is null then
      begin
        execute pg_catalog.format('create role %I nologin noinherit nocreaterole nocreatedb noreplication nobypassrls', v_name);
      exception when duplicate_object or unique_violation then null;
      end;
    end if;
    select * into strict v_role from pg_catalog.pg_roles where rolname = v_name;
    if v_role.rolcanlogin or v_role.rolinherit or v_role.rolsuper or v_role.rolcreaterole
        or v_role.rolcreatedb or v_role.rolreplication or v_role.rolbypassrls or exists (
          select 1 from pg_catalog.pg_auth_members m where m.member = v_role.oid or (
            m.roleid = v_role.oid and (m.member <> 'postgres'::regrole
              or m.inherit_option or m.set_option or not m.admin_option)
          )
        ) then raise exception 'Executor SAT-05 com privilégios ou membros inesperados'; end if;
  end loop;
end
$$;

grant satisfaction_storage_executor, satisfaction_session_executor to postgres with inherit false, set true;
grant usage on schema satisfaction, satisfaction_control, private, storage to satisfaction_storage_executor;
grant select on satisfaction_control.settings,satisfaction_control.operations,satisfaction_control.files,
  satisfaction_control.jobs,satisfaction_control.attempts,satisfaction_control.consumers,
  satisfaction_control.evidence,satisfaction_control.transfer_debits to satisfaction_storage_executor;
grant select(id,unit_id) on satisfaction.researches to satisfaction_storage_executor;
grant execute on function satisfaction_control.human_actor_id(), satisfaction_control.human_session_id(),
  satisfaction_control.runtime_enabled(), private.identity_enabled(), private.has_unit_permission(text,uuid)
  to satisfaction_storage_executor;
set local role satisfaction_session_executor;
grant execute on function private.identity_application_generation(uuid,uuid), private.sat05_unit_active(uuid,boolean),
  private.sat05_origin_active(uuid,uuid,text,boolean),private.bound_technical_session_live(uuid,uuid,boolean)
  to satisfaction_storage_executor;
reset role;
revoke satisfaction_session_executor from postgres;

do $$
declare v_relation text;
begin
  foreach v_relation in array array['settings','operations','files','jobs','attempts','consumers','evidence','transfer_debits'] loop
    execute pg_catalog.format('create policy sat05_storage_read on satisfaction_control.%I for select to satisfaction_storage_executor using (true)', v_relation);
  end loop;
end
$$;
create policy sat05_progress_research on satisfaction.researches for select to satisfaction_storage_executor
  using (private.has_unit_permission('satisfaction.research.read',unit_id));

create function satisfaction.sat05_technical_object_allowed(p_bucket text,p_name text) returns boolean
language sql security definer set search_path = '' as $$
  select satisfaction_control.runtime_enabled() and exists (
    select 1 from satisfaction_control.transfer_debits d
    join satisfaction_control.attempts a on a.id = d.attempt_id
    join satisfaction_control.consumers c on c.user_id = a.consumer_id
    join satisfaction_control.jobs j on j.id = a.job_id
    where d.bucket = p_bucket and d.object_key = p_name and d.finished_at is null
      and d.expires_at > pg_catalog.clock_timestamp() and d.actor_id = satisfaction_control.human_actor_id()
      and d.session_id = satisfaction_control.human_session_id()
      and c.enabled and c.generation = a.generation and d.generation = a.generation
      and c.session_id = a.session_id and d.session_id = a.session_id
      and c.role_oid = a.role_oid and a.state = 'leased' and j.state = 'leased'
      and a.expires_at > pg_catalog.clock_timestamp() and j.version = a.job_version and j.fence = a.fence and d.fence = a.fence
      and private.bound_technical_session_live(c.user_id,c.session_id,false)
      and private.sat05_origin_active(coalesce(j.resumed_by,j.accepted_by),c.unit_id,j.permission_key,false)
      and (
        p_bucket = 'satisfaction-originals' and d.method = 'GET'
          and storage.allow_only_operation('storage.object.get_authenticated') and p_name = j.document_id::text || '.pdf'
          and exists (select 1 from satisfaction_control.files f where f.id = j.document_id and f.state = 'confirmed')
        or p_bucket = 'satisfaction-evidence' and (
          d.method = 'GET' and storage.allow_only_operation('storage.object.get_authenticated')
          or d.method = 'POST' and storage.allow_only_operation('storage.object.upload')
        ) and exists (select 1 from satisfaction_control.evidence e where e.attempt_id = a.id and p_name = e.id::text || '.png')
      )
  )
$$;

create function satisfaction_control.published_object_read(p_bucket text,p_name text) returns boolean
language sql set search_path = '' as $$
  select satisfaction_control.runtime_enabled()
    and private.identity_application_generation(satisfaction_control.human_actor_id(),satisfaction_control.human_session_id()) is not null
    and (
      p_bucket = 'satisfaction-originals' and exists (
        select 1 from satisfaction_control.files f join satisfaction_control.operations o on o.id = f.operation_id
        where f.state = 'confirmed' and p_name = f.id::text || '.pdf'
          and private.has_unit_permission('satisfaction.research.read',o.unit_id)
          and private.sat05_unit_active(o.unit_id)
      ) or p_bucket = 'satisfaction-evidence' and exists (
        select 1 from satisfaction_control.evidence e join satisfaction_control.attempts a on a.id = e.attempt_id
        join satisfaction_control.jobs j on j.id = a.job_id join satisfaction.researches r on r.id = j.research_id
        where e.verified_at is not null and a.state = 'complete' and p_name = e.id::text || '.png'
          and private.has_unit_permission('satisfaction.research.read',r.unit_id)
          and private.sat05_unit_active(r.unit_id)
      )
    )
$$;

create function satisfaction.sat05_human_object_allowed(p_bucket text,p_name text) returns boolean
language sql security definer set search_path = '' as $$
  select (
    storage.allow_only_operation('storage.object.get_authenticated') and satisfaction_control.published_object_read(p_bucket,p_name)
  ) or (
    p_bucket = 'satisfaction-originals' and satisfaction_control.runtime_enabled() and exists (
      select 1 from satisfaction_control.files f join satisfaction_control.operations o on o.id = f.operation_id
      join satisfaction_control.transfer_debits d on d.file_id = f.id
      where p_name = f.id::text || '.pdf' and f.state in ('reserved','verified','uncertain')
        and o.actor_id = satisfaction_control.human_actor_id() and o.session_id = satisfaction_control.human_session_id()
        and o.generation = private.identity_application_generation(o.actor_id,o.session_id)
        and o.closed_at is null and o.expires_at > pg_catalog.clock_timestamp()
        and private.has_unit_permission('satisfaction.document.ingest',o.unit_id) and private.sat05_unit_active(o.unit_id)
        and d.actor_id = o.actor_id and d.session_id = o.session_id and d.generation = o.generation
        and d.bucket = p_bucket and d.object_key = p_name and d.finished_at is null and d.expires_at > pg_catalog.clock_timestamp()
        and (d.method = 'GET' and storage.allow_only_operation('storage.object.get_authenticated')
          or d.method = 'POST' and f.state in ('reserved','uncertain') and storage.allow_only_operation('storage.object.upload'))
    )
  )
$$;

create function public.sat05_progress(p_research uuid default null,p_bucket text default null,p_key text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_unit uuid;
begin
  if p_bucket is not null or p_key is not null then
    return pg_catalog.jsonb_build_object('allowed',coalesce(satisfaction_control.published_object_read(p_bucket,p_key),false));
  end if;
  select r.unit_id into v_unit from satisfaction.researches r where r.id = p_research;
  if not found or not satisfaction_control.runtime_enabled()
      or private.identity_application_generation(satisfaction_control.human_actor_id(),satisfaction_control.human_session_id()) is null
      or not private.has_unit_permission('satisfaction.research.read',v_unit) or not private.sat05_unit_active(v_unit) then
    raise exception 'Pesquisa indisponível' using errcode = '42501';
  end if;
  return coalesce((select pg_catalog.jsonb_object_agg(q.state,q.total) from (
    select j.state,count(*) as total from satisfaction_control.jobs j where j.research_id = p_research group by j.state
  ) q),'{}'::jsonb);
end
$$;

revoke all on function satisfaction_control.published_object_read(text,text), satisfaction.sat05_technical_object_allowed(text,text),
  satisfaction.sat05_human_object_allowed(text,text),public.sat05_progress(uuid,text,text) from public, anon, authenticated;
do $acl$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction_control.published_object_read(text,text), satisfaction.sat05_technical_object_allowed(text,text), satisfaction.sat05_human_object_allowed(text,text),public.sat05_progress(uuid,text,text) from service_role;
  end if;
end $acl$;
grant execute on function satisfaction_control.published_object_read(text,text) to satisfaction_storage_executor;
grant execute on function satisfaction.sat05_technical_object_allowed(text,text),satisfaction.sat05_human_object_allowed(text,text),
  public.sat05_progress(uuid,text,text) to authenticated;
grant create on schema public,satisfaction to satisfaction_storage_executor;
alter function satisfaction.sat05_technical_object_allowed(text,text) owner to satisfaction_storage_executor;
alter function satisfaction.sat05_human_object_allowed(text,text) owner to satisfaction_storage_executor;
alter function public.sat05_progress(uuid,text,text) owner to satisfaction_storage_executor;
revoke create on schema public,satisfaction from satisfaction_storage_executor;
revoke satisfaction_storage_executor from postgres;

alter policy identity_objects_admitted on storage.objects
  using ((select private.identity_storage_allowed()) or (
    bucket_id in ('satisfaction-originals','satisfaction-evidence')
    and storage.allow_only_operation('storage.object.get_authenticated')
    and satisfaction.sat05_technical_object_allowed(bucket_id,name)))
  with check ((select private.identity_storage_allowed()) or (
    bucket_id = 'satisfaction-evidence' and storage.allow_only_operation('storage.object.upload')
    and satisfaction.sat05_technical_object_allowed(bucket_id,name)));

create policy sat05_storage_anon_boundary on storage.objects as restrictive for all to anon
  using (bucket_id not in ('satisfaction-originals','satisfaction-evidence'))
  with check (bucket_id not in ('satisfaction-originals','satisfaction-evidence'));
create policy sat05_storage_boundary on storage.objects as restrictive for all to authenticated
  using (bucket_id not in ('satisfaction-originals','satisfaction-evidence') or (
    storage.allow_only_operation('storage.object.get_authenticated') and (
      satisfaction.sat05_human_object_allowed(bucket_id,name) or satisfaction.sat05_technical_object_allowed(bucket_id,name))
  ))
  with check (bucket_id not in ('satisfaction-originals','satisfaction-evidence') or (
    storage.allow_only_operation('storage.object.upload') and (
      satisfaction.sat05_human_object_allowed(bucket_id,name) or satisfaction.sat05_technical_object_allowed(bucket_id,name))
  ));
create policy sat05_storage_get on storage.objects for select to authenticated using (
  bucket_id in ('satisfaction-originals','satisfaction-evidence') and storage.allow_only_operation('storage.object.get_authenticated')
  and (satisfaction.sat05_human_object_allowed(bucket_id,name) or satisfaction.sat05_technical_object_allowed(bucket_id,name)));
create policy sat05_storage_post on storage.objects for insert to authenticated with check (
  bucket_id in ('satisfaction-originals','satisfaction-evidence') and storage.allow_only_operation('storage.object.upload')
  and (satisfaction.sat05_human_object_allowed(bucket_id,name) or satisfaction.sat05_technical_object_allowed(bucket_id,name)));
create policy sat05_storage_no_update on storage.objects as restrictive for update to anon,authenticated
  using (bucket_id not in ('satisfaction-originals','satisfaction-evidence'))
  with check (bucket_id not in ('satisfaction-originals','satisfaction-evidence'));
create policy sat05_storage_no_delete on storage.objects as restrictive for delete to anon,authenticated
  using (bucket_id not in ('satisfaction-originals','satisfaction-evidence'));

commit;
