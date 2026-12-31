begin;

-- Localiza pela chave primária e mantém a comparação exata do nome publicado.
create or replace function satisfaction_control.published_object_read(p_bucket text,p_name text) returns boolean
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
        where e.verified_at is not null and a.state = 'complete'
          and e.id = case
            when p_name ~
              '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]png$'
            then left(p_name, 36)::uuid
          end
          and p_name = e.id::text || '.png'
          and private.has_unit_permission('satisfaction.research.read',r.unit_id)
          and private.sat05_unit_active(r.unit_id)
      )
    )
$$;

commit;
