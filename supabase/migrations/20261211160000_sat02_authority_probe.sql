begin;

create schema satisfaction;
revoke all on schema satisfaction from public, anon, authenticated;

-- Papel de execução das funções da prova. Não é o papel do usuário nem um login.
-- Roles são compartilhados entre os bancos do cluster. A CI instala o schema
-- também em bancos descartáveis do mesmo PostgreSQL.
do $$
declare executor_oid oid;
begin
  if not exists (select 1 from pg_roles where rolname = 'satisfaction_probe_executor') then
    begin
      create role satisfaction_probe_executor nologin noinherit nobypassrls;
    exception when duplicate_object or unique_violation then
      -- Outra instalação no cluster pode ter acabado de criar o papel.
      null;
    end;
  end if;
  select oid into executor_oid from pg_roles
  where rolname = 'satisfaction_probe_executor'
    and not (rolcanlogin or rolinherit or rolbypassrls or rolsuper or rolcreaterole or rolcreatedb or rolreplication);
  if executor_oid is null or exists (
    select 1 from pg_auth_members
    where member = executor_oid or (
      roleid = executor_oid and (member <> 'postgres'::regrole or inherit_option or set_option or not admin_option)
    )
  ) then
    raise exception 'Papel de execução SAT-02 com privilégios ou membros inesperados';
  end if;
end;
$$;
grant satisfaction_probe_executor to postgres with inherit false, set true;
grant usage on schema satisfaction, private to satisfaction_probe_executor;
grant execute on function private.has_unit_permission(text, uuid), private.identity_enabled()
  to satisfaction_probe_executor;

insert into core.permissions (key, domain, resource, action, description) values
  ('satisfaction.probe.read', 'satisfaction', 'probe', 'read', 'Consultar dados sintéticos da SAT-02.'),
  ('satisfaction.probe.update', 'satisfaction', 'probe', 'update', 'Alterar resultado sintético da SAT-02.');

insert into core.roles (key, name, description, system, global_only) values
  ('satisfaction_manager', 'Satisfaction Manager', 'Operação de Pesquisa de Satisfação no escopo atribuído.', true, false),
  ('satisfaction_viewer', 'Satisfaction Viewer', 'Consulta de Pesquisa de Satisfação no escopo atribuído.', true, false);

insert into core.role_permissions (role_id, permission_key)
select id, 'satisfaction.probe.read'
from core.roles where key in ('satisfaction_manager', 'satisfaction_viewer')
union all
select id, 'satisfaction.probe.update'
from core.roles where key = 'satisfaction_manager';

create table satisfaction.probe_researches (
  id uuid primary key,
  unit_id uuid not null references core.units(id),
  label text not null check (length(label) between 1 and 80),
  score integer not null check (score between 0 and 100),
  comment_excerpt text not null check (length(comment_excerpt) between 1 and 160),
  version integer not null default 1 check (version > 0)
);
create index sat02_probe_researches_unit on satisfaction.probe_researches(unit_id);

create table satisfaction.probe_changes (
  research_id uuid not null references satisfaction.probe_researches(id),
  version integer not null check (version > 1),
  score integer not null check (score between 0 and 100),
  actor_id uuid not null default auth.uid() references core.profiles(id),
  changed_at timestamptz not null default clock_timestamp(),
  primary key (research_id, version)
);
create index sat02_probe_changes_actor on satisfaction.probe_changes(actor_id);
alter table satisfaction.probe_researches enable row level security;
alter table satisfaction.probe_changes enable row level security;
revoke all on all tables in schema satisfaction from public, anon, authenticated;
grant select, update (score, version) on satisfaction.probe_researches to satisfaction_probe_executor;
grant insert (research_id, version, score) on satisfaction.probe_changes to satisfaction_probe_executor;

create policy sat02_read on satisfaction.probe_researches for select to satisfaction_probe_executor
  using ((select private.identity_enabled()) and private.has_unit_permission('satisfaction.probe.read', unit_id));

create policy sat02_update on satisfaction.probe_researches for update to satisfaction_probe_executor
  using (private.has_unit_permission('satisfaction.probe.update', unit_id))
  with check (private.has_unit_permission('satisfaction.probe.update', unit_id));

create policy sat02_record_change on satisfaction.probe_changes for insert to satisfaction_probe_executor
  with check (exists (
    select 1 from satisfaction.probe_researches r
    where r.id = research_id and r.version = probe_changes.version and r.score = probe_changes.score
      and private.has_unit_permission('satisfaction.probe.update', r.unit_id)
  ));

create function public.sat02_read(p_id uuid default null)
returns table(id uuid, unit_id uuid, label text, score integer, comment_excerpt text, version integer)
language sql stable security definer set search_path='' as $$
  select r.id, r.unit_id, r.label, r.score, r.comment_excerpt, r.version
  from satisfaction.probe_researches r
  where p_id is null or r.id = p_id
  order by r.id
  limit 100;
$$;

create function public.sat02_update(p_id uuid, p_score integer, p_version integer)
returns table(id uuid, unit_id uuid, label text, score integer, comment_excerpt text, version integer)
language plpgsql security definer set search_path='' as $$
declare changed satisfaction.probe_researches%rowtype;
begin
  if p_id is null or p_score is null or p_score not between 0 and 100 or p_version is null or p_version < 1 then
    raise exception 'Dados inválidos' using errcode='22023';
  end if;

  -- Só quem pode editar disputa o lock. O UPDATE reavalia a RLS depois da espera.
  perform 1 from satisfaction.probe_researches r
  where r.id = p_id and private.has_unit_permission('satisfaction.probe.update', r.unit_id)
  for update;
  if not found then
    raise exception 'Operação indisponível no escopo' using errcode='42501';
  end if;

  update satisfaction.probe_researches r
  set score = p_score, version = r.version + 1
  where r.id = p_id and r.version = p_version
  returning r.* into changed;
  if not found then
    if not exists (
      select 1 from satisfaction.probe_researches r
      where r.id = p_id and private.has_unit_permission('satisfaction.probe.update', r.unit_id)
    ) then
      raise exception 'Operação indisponível no escopo' using errcode='42501';
    end if;
    raise exception 'Versão desatualizada' using errcode='PT409';
  end if;

  insert into satisfaction.probe_changes (research_id, version, score)
  values (changed.id, changed.version, changed.score);
  return query select changed.id, changed.unit_id, changed.label, changed.score, changed.comment_excerpt, changed.version;
end;
$$;

revoke all on function public.sat02_read(uuid), public.sat02_update(uuid, integer, integer)
  from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on schema satisfaction from service_role;
    revoke all on all tables in schema satisfaction from service_role;
    revoke all on function public.sat02_read(uuid), public.sat02_update(uuid, integer, integer) from service_role;
  end if;
end;
$$;
grant execute on function public.sat02_read(uuid), public.sat02_update(uuid, integer, integer) to authenticated;
grant create on schema public to satisfaction_probe_executor;
alter function public.sat02_read(uuid) owner to satisfaction_probe_executor;
alter function public.sat02_update(uuid, integer, integer) owner to satisfaction_probe_executor;
revoke create on schema public from satisfaction_probe_executor;
revoke satisfaction_probe_executor from postgres;

commit;
