-- Equivalente persistente das duas etapas administrativas SAT-05 de infra/local/privileged-migrations.
-- Só executa num banco com o marcador C30 e a instância informada pelo operador.
begin;

do $$
declare
  v_scope text := pg_catalog.current_setting('sat05.operator_scope',true);
  v_change record;
  v_signatures oid[];
  v_before jsonb;
  v_after jsonb;
  v_preserved_before jsonb;
  v_preserved_after jsonb;
begin
  if current_user <> 'supabase_admin' or pg_catalog.current_database() <> 'postgres'
      or v_scope is distinct from 'persistent_c30'
      or pg_catalog.to_regclass('infra_control.target') is null then
    raise exception 'Alvo incompatível com a autorização persistente SAT-05';
  end if;
  if not exists (select 1 from infra_control.target where environment = 'c30_persistent'
      and instance_id = pg_catalog.current_setting('sat05.instance_id',true)) then
    raise exception 'Instância incompatível com a autorização persistente SAT-05';
  end if;
  for v_change in
    select * from (values
      ('20261214173313', array['pg_catalog.lo_create(oid)','pg_catalog.lo_creat(integer)',
        'pg_catalog.lo_from_bytea(oid,bytea)']),
      ('20261215103746', array['pg_catalog.pg_logical_emit_message(boolean,text,text,boolean)',
        'pg_catalog.pg_logical_emit_message(boolean,text,bytea,boolean)'])
    ) as changes(version, functions)
  loop
    select pg_catalog.array_agg(name::regprocedure::oid) into v_signatures
      from pg_catalog.unnest(v_change.functions) as name;
    if (select count(*) from pg_catalog.pg_proc where oid = any(v_signatures)
        and pg_catalog.pg_get_userbyid(proowner) = 'supabase_admin') <> pg_catalog.cardinality(v_signatures) then
      raise exception 'Ownership incompatível com a autorização SAT-05';
    end if;
    select pg_catalog.jsonb_object_agg(p.oid::regprocedure::text,coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner)))
      into v_before from pg_catalog.pg_proc p where p.oid = any(v_signatures);
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) order by p.oid,a.grantee,a.grantor,a.privilege_type)
      into v_preserved_before from pg_catalog.pg_proc p
      cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
      where p.oid = any(v_signatures) and a.grantee <> 0;

    execute 'revoke execute on function ' || pg_catalog.array_to_string(v_change.functions, ',') || ' from public restrict';

    select pg_catalog.jsonb_object_agg(p.oid::regprocedure::text,p.proacl)
      into v_after from pg_catalog.pg_proc p where p.oid = any(v_signatures);
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) order by p.oid,a.grantee,a.grantor,a.privilege_type)
      into v_preserved_after from pg_catalog.pg_proc p
      cross join lateral pg_catalog.aclexplode(p.proacl) a
      where p.oid = any(v_signatures) and a.grantee <> 0;
    if v_preserved_before is distinct from v_preserved_after or exists (
      select 1 from pg_catalog.pg_proc p where p.oid = any(v_signatures)
        and pg_catalog.has_function_privilege('public',p.oid,'EXECUTE')
    ) then raise exception 'ACL efetiva divergente'; end if;
    insert into satisfaction_control.platform_changes(version,scope,acl_before,acl_after)
      values (v_change.version,'persistent_c30',v_before,v_after) on conflict (version) do nothing;
  end loop;
end
$$;

commit;
