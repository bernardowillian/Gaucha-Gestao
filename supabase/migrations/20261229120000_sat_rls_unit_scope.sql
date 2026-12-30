-- SAT: a leitura de pesquisas passa a avaliar a permissão uma vez por unidade, não por pesquisa.
-- Não altera dados, índices, RPCs nem a regra de autorização: satisfaction.allowed continua sendo
-- o único predicado, sobre a mesma sessão e a mesma unidade obrigatória da pesquisa.
begin;
set local lock_timeout = '5s';

-- Proprietário exclusivo das duas funções, sem login, herança ou BYPASSRLS.
do $$ begin
  if pg_catalog.to_regrole('satisfaction_scope_executor') is null then
    create role satisfaction_scope_executor nologin noinherit nobypassrls;
  end if;
end $$;
grant satisfaction_scope_executor to postgres with inherit false, set true;
grant usage on schema satisfaction, private, core to satisfaction_scope_executor;
grant execute on function private.identity_enabled(), private.has_unit_permission(text, uuid),
  satisfaction.allowed(text, uuid) to satisfaction_scope_executor;
grant select (id) on core.units to satisfaction_scope_executor;
grant select (id, unit_id) on satisfaction.researches to satisfaction_scope_executor;
create policy sat_scope_units on core.units for select to satisfaction_scope_executor using (true);
create policy sat_scope_research_unit on satisfaction.researches
  for select to satisfaction_scope_executor using (true);

create function satisfaction.authorized_units(p_permission text) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select u.id from core.units u where satisfaction.allowed(p_permission, u.id)
$$;

-- in_scope é avaliada linha a linha. Sem a RLS de researches no caminho, a leitura que a
-- política sat04_read exigia passa a ser conferida aqui, com o mesmo predicado.
-- Mudou a regra de sat04_read, mude também esta condição.
create or replace function satisfaction.in_scope(p_permission text, p_research uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from satisfaction.researches r where r.id = p_research
    and satisfaction.allowed('satisfaction.research.read', r.unit_id)
    and satisfaction.allowed(p_permission, r.unit_id));
$$;

revoke all on function satisfaction.authorized_units(text), satisfaction.in_scope(text, uuid)
  from public, anon, authenticated;
do $$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on function satisfaction.authorized_units(text), satisfaction.in_scope(text, uuid)
      from service_role;
  end if;
end $$;
grant execute on function satisfaction.authorized_units(text), satisfaction.in_scope(text, uuid)
  to satisfaction_domain_executor;

grant create on schema satisfaction to satisfaction_scope_executor;
alter function satisfaction.authorized_units(text) owner to satisfaction_scope_executor;
alter function satisfaction.in_scope(text, uuid) owner to satisfaction_scope_executor;
revoke create on schema satisfaction from satisfaction_scope_executor;

alter policy sat04_read on satisfaction.researches
  using (unit_id in (select satisfaction.authorized_units('satisfaction.research.read')));

revoke satisfaction_scope_executor from postgres;
commit;
