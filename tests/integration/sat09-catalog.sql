-- SAT-09. Invariantes de autoridade sobre todo o catálogo da Satisfação, inclusive
-- objetos acrescentados depois das suítes de cada etapa. Somente leitura.
\set ON_ERROR_STOP on
begin transaction read only;
do $$
declare
  v_found text;
begin
  -- A única exceção anônima é o predicado SAT-02, usado pela política de Storage.
  with routines as (
    select p.oid, p.proacl, p.prosecdef, p.proconfig, p.proowner, p.oid::regprocedure::text as item
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname ~ '^satisfaction' or (n.nspname in ('public','private') and p.proname ~ '^sat[0-9]{2}_')
  )
  select string_agg(problem, ', ' order by problem) into v_found from (
    select item || ' executável por anon' as problem from routines
      where has_function_privilege('anon', oid, 'execute')
        and item <> 'satisfaction.sat02_can_read_document(text)'
    union all select item || ' executável por PUBLIC' from routines
      where proacl is null or exists (select from aclexplode(proacl) a where a.grantee = 0)
    union all select item || ' executável por service_role' from routines
      where has_function_privilege('service_role', oid, 'execute')
    union all select item || ' sem search_path vazio' from routines
      where not coalesce('search_path=""' = any(proconfig), false)
    union all select item || ' com proprietário privilegiado' from routines
      join pg_roles r on r.oid = proowner
      where prosecdef and r.rolname ~ '^satisfaction' and (r.rolcanlogin or r.rolsuper or r.rolbypassrls)
  ) problems;
  if v_found is not null then raise exception 'Rotinas: %', v_found; end if;

  with relations as (
    select c.oid, c.relkind, c.relrowsecurity, c.oid::regclass::text as item
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname ~ '^satisfaction' and c.relkind in ('r','p','v','m','f')
  )
  select string_agg(problem, ', ' order by problem) into v_found from (
    select item || ' sem RLS' as problem from relations where relkind in ('r','p') and not relrowsecurity
    union all select item || ' acessível a ' || role from relations
      cross join unnest(array['anon','authenticated','service_role']) as role
      where has_table_privilege(role, oid, 'select,insert,update,delete,truncate,references,trigger')
        or has_any_column_privilege(role, oid, 'select,insert,update,references')
  ) problems;
  if v_found is not null then raise exception 'Relações: %', v_found; end if;

  select string_agg(n.nspname || ' acessível a ' || role, ', ') into v_found from pg_namespace n
    cross join unnest(array['anon','authenticated','service_role']) as role
    where n.nspname ~ '^satisfaction' and has_schema_privilege(role, n.oid, 'usage,create');
  if v_found is not null then raise exception 'Schemas: %', v_found; end if;

  select string_agg(rolname, ', ') into v_found from pg_roles
    where rolname ~ '^satisfaction_' and (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb
      or rolreplication or rolinherit);
  if v_found is not null then raise exception 'Papéis com atributo indevido: %', v_found; end if;

  select string_agg(id, ', ') into v_found from storage.buckets where id ~ '^satisfaction' and public;
  if v_found is not null then raise exception 'Buckets públicos: %', v_found; end if;

  if not exists (select from pg_namespace where nspname = 'satisfaction_work')
      or (select count(*) from storage.buckets where id ~ '^satisfaction') < 4 then
    raise exception 'Catálogo da Satisfação ausente';
  end if;
end $$;
\echo PASS SAT-09 catálogo: rotinas, relações, schemas, papéis e buckets da Satisfação sem autoridade indevida.
rollback;
