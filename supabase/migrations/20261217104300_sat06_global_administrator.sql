-- SAT-06-R02 · Decisão institucional de 16/12/2026.
-- O trigger record_change registra cada vínculo. Não altera atribuições pessoais.
do $$
declare
  administrator uuid;
  manager uuid;
  viewer uuid;
  operational constant text[] := array[
    'satisfaction.research.read', 'satisfaction.research.manage', 'satisfaction.form.create',
    'satisfaction.answer.review', 'satisfaction.comment.review', 'satisfaction.batch.finalize',
    'satisfaction.document.ingest', 'satisfaction.page.recover', 'satisfaction.job.manage'
  ];
  probes constant text[] := array['satisfaction.probe.read', 'satisfaction.probe.update'];
begin
  lock table core.roles, core.permissions, core.role_permissions in share row exclusive mode;
  select id into strict administrator from core.roles
    where key = 'platform_administrator' and system and active and global_only;
  select id into strict manager from core.roles
    where key = 'satisfaction_manager' and system and active and not global_only;
  select id into strict viewer from core.roles
    where key = 'satisfaction_viewer' and system and active and not global_only;

  if (select count(*) from core.permissions where active and key = any(operational || probes)) <> 11
    or (select count(*) from core.role_permissions
        where role_id = manager and permission_key = any(operational)) <> 9
    or not exists (select from core.role_permissions
        where role_id = viewer and permission_key = 'satisfaction.research.read')
    or exists (select from core.role_permissions where
      (role_id = manager and not (permission_key = any(operational || probes)))
      or (role_id = viewer and permission_key not in ('satisfaction.research.read', 'satisfaction.probe.read'))
      or (role_id = administrator and permission_key = any(probes))) then
    raise exception 'SAT-06-R02: composição divergente no catálogo do Core';
  end if;

  -- Somente os vínculos experimentais. A prova conserva permissões, RPCs, tabelas e trilha.
  delete from core.role_permissions
    where role_id in (manager, viewer) and permission_key = any(probes);

  insert into core.role_permissions(role_id, permission_key)
    select administrator, capability from unnest(operational) as p(capability)
    on conflict (role_id, permission_key) do nothing;
end;
$$;
