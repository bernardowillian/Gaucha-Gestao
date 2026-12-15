begin;

do $$
declare
  v_scope text := pg_catalog.current_setting('sat05.operator_scope',true);
  v_before jsonb;
  v_after jsonb;
  v_preserved_before jsonb;
  v_preserved_after jsonb;
  v_signatures oid[] := array[
    'pg_catalog.lo_create(oid)'::regprocedure,
    'pg_catalog.lo_creat(integer)'::regprocedure,
    'pg_catalog.lo_from_bytea(oid,bytea)'::regprocedure
  ]::oid[];
begin
  if current_user <> 'supabase_admin' or pg_catalog.current_database() <> 'postgres'
      or v_scope is null or v_scope not in ('local_dev','disposable_ci')
      or (select count(*) from pg_catalog.pg_proc where oid = any(v_signatures)
        and pg_catalog.pg_get_userbyid(proowner) = 'supabase_admin') <> 3 then
    raise exception 'Alvo ou ownership incompatível com a autorização SAT-05';
  end if;
  select pg_catalog.jsonb_object_agg(p.oid::regprocedure::text,coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) into v_before
    from pg_catalog.pg_proc p where p.oid = any(v_signatures);
  select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) order by p.oid,a.grantee,a.grantor,a.privilege_type) into v_preserved_before
    from pg_catalog.pg_proc p cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
    where p.oid = any(v_signatures) and a.grantee <> 0;

  revoke execute on function pg_catalog.lo_create(oid),pg_catalog.lo_creat(integer),pg_catalog.lo_from_bytea(oid,bytea)
    from public restrict;

  select pg_catalog.jsonb_object_agg(p.oid::regprocedure::text,p.proacl) into v_after
    from pg_catalog.pg_proc p where p.oid = any(v_signatures);
  select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) order by p.oid,a.grantee,a.grantor,a.privilege_type) into v_preserved_after
    from pg_catalog.pg_proc p cross join lateral pg_catalog.aclexplode(p.proacl) a
    where p.oid = any(v_signatures) and a.grantee <> 0;
  if v_preserved_before is distinct from v_preserved_after or exists (
    select 1 from pg_catalog.pg_proc p where p.oid = any(v_signatures)
      and pg_catalog.has_function_privilege('public',p.oid,'EXECUTE')
  ) then raise exception 'ACL efetiva de Large Objects divergente'; end if;
  insert into satisfaction_control.platform_changes(version,scope,acl_before,acl_after)
  values ('20261214173313',v_scope,v_before,v_after) on conflict (version) do nothing;
end
$$;

commit;
