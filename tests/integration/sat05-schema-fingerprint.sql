-- Impressão do contrato SAT-05, independente de OIDs e do conteúdo das tabelas.
set search_path = pg_catalog;
with relevant as (
  select c.oid, n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) as owner, c.relacl
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where c.relkind in ('r','p','v','m','S') and (
    n.nspname like 'satisfaction%' or (n.nspname='private' and c.relname in (
      'technical_identities','technical_provision_intents','bound_technical_sessions',
      'sat05_authority_guard','sat05_authority_watch','sat05_authority_losses'))
  )
), catalog as (
  select 'relation' as kind, nspname || '.' || relname as item, concat_ws('|',owner,relrowsecurity,relforcerowsecurity,relacl) as value from relevant
  union all
  select 'column', r.nspname||'.'||r.relname||'.'||a.attname,
    concat_ws('|',a.attnum,format_type(a.atttypid,a.atttypmod),a.attnotnull,pg_get_expr(d.adbin,d.adrelid),a.attacl)
  from relevant r join pg_attribute a on a.attrelid=r.oid
  left join pg_attrdef d on d.adrelid=r.oid and d.adnum=a.attnum
  where a.attnum>0 and not a.attisdropped
  union all
  select 'constraint',r.nspname||'.'||r.relname||'.'||x.conname,pg_get_constraintdef(x.oid)
  from relevant r join pg_constraint x on x.conrelid=r.oid
  union all
  select 'index',r.nspname||'.'||r.relname||'.'||i.relname,pg_get_indexdef(i.oid)
  from relevant r join pg_index x on x.indrelid=r.oid join pg_class i on i.oid=x.indexrelid
  union all
  select 'routine',p.oid::regprocedure::text,concat_ws('|',pg_get_userbyid(p.proowner),p.proacl,pg_get_functiondef(p.oid))
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.prokind='f' and (
    n.nspname like 'satisfaction%' or p.proname like 'sat05_%' or p.proname like 'sat07_%' or p.proname in (
    'sat04_set_research_state','create_profile','confirm_technical_marker','require_technical_marker',
    'is_technical_identity','guard_technical_profile','guard_technical_human_assignment','revoke_bound_technical_session',
    'bound_technical_session_live','identity_request_allowed','identity_application_generation','user_directory'))
  union all
  select 'policy',p.schemaname||'.'||p.tablename||'.'||p.policyname,concat_ws('|',p.permissive,p.roles,p.cmd,p.qual,p.with_check)
  from pg_policies p where p.schemaname like 'satisfaction%' or p.policyname like 'sat05_%' or p.policyname like 'sat07_%' or p.policyname in (
    'identity_objects_admitted','profiles_exclude_technical','technical_profile_classify','technical_profile_classification_read')
  union all
  select 'trigger',tgrelid::regclass::text||'.'||tgname,concat_ws('|',tgenabled,pg_get_triggerdef(oid))
  from pg_trigger where not tgisinternal and (tgname like 'sat05_%' or tgname like 'sat07_%' or tgname like 'guard_technical_%' or tgname='create_core_profile')
  union all
  select 'bucket',id,concat_ws('|',public,file_size_limit,allowed_mime_types) from storage.buckets where id in ('satisfaction-originals','satisfaction-evidence','satisfaction-history')
  union all
  select 'platform-acl',p.oid::regprocedure::text,concat_ws('|',pg_get_userbyid(p.proowner),p.proacl)
  from pg_proc p where p.pronamespace='pg_catalog'::regnamespace
    and p.proname in ('lo_create','lo_creat','lo_from_bytea','pg_logical_emit_message')
)
select encode(sha256(convert_to(string_agg(concat_ws('|',kind,item,value),E'\n' order by kind,item,value),'UTF8')),'hex') from catalog;
