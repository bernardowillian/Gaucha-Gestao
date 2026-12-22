begin;
-- SAT-07. A senha e a habilitação temporária pertencem ao operador local.
do $$
begin
 if to_regrole('satisfaction_history_login') is null then
  create role satisfaction_history_login nologin noinherit nocreaterole nocreatedb noreplication nobypassrls connection limit 2;
 end if;
 if exists(select from pg_roles r where rolname='satisfaction_history_login' and
   (rolcanlogin or rolinherit or rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls
    or rolconnlimit<>2 or exists(select from pg_auth_members where member=r.oid or
      (roleid=r.oid and (member<>'postgres'::regrole or inherit_option or set_option or not admin_option)))))
 then raise exception 'Papel SAT-07 incompatível'; end if;
end $$;
create schema satisfaction_history;
revoke all on schema satisfaction_history from public,anon,authenticated;
grant usage on schema satisfaction_history to satisfaction_history_login;
insert into core.permissions(key,domain,resource,action,description) values
 ('satisfaction.history.import','satisfaction','history','import','Incorporar pesquisa histórica por terminal.');
insert into core.role_permissions(role_id,permission_key)
 select id,'satisfaction.history.import' from core.roles where key='platform_administrator' and global_only and system;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values
 ('satisfaction-history','satisfaction-history',false,3145728,array['image/jpeg']);

create table satisfaction_history.tickets(
 proof uuid primary key default gen_random_uuid(), actor uuid not null, sid uuid not null,
 unit_id uuid not null, generation bigint not null, expires timestamptz not null, digest text not null);
create table satisfaction_history.previews(
 nonce uuid primary key default gen_random_uuid(),stamp text not null,expires timestamptz not null default clock_timestamp()+interval '30 minutes');
alter table satisfaction_history.previews enable row level security;
create table satisfaction_history.transfers(
 id uuid primary key, origin uuid not null, campaign bigint not null check(campaign>0),
 unit_id uuid not null references core.units, package text unique not null check(package ~ '^[0-9a-f]{64}$'),
 plan_hash text not null, executor uuid not null references core.profiles,
 published_at timestamptz, receipt jsonb, unique(origin,campaign),
 check ((published_at is null)=(receipt is null)));
create table satisfaction_history.assets(
 id uuid primary key, transfer uuid not null references satisfaction_history.transfers,
 document_id uuid, page integer, kind text not null, indicator text,
 bucket text not null, name text not null, bytes integer not null, hash text not null check(hash ~ '^[0-9a-f]{64}$'),
 object_id uuid, version text, verified_at timestamptz, unique(bucket,name),
 check ((bucket='satisfaction-originals' and name=id::text||'.pdf' and bytes between 1 and 67108864
         and kind='pdf' and document_id is not null and document_id=id)
    or (bucket='satisfaction-history' and name=id::text||'.jpg' and bytes between 1 and 3145728
         and kind in ('answer','comment','archive','attempt'))));
create index sat07_assets_transfer on satisfaction_history.assets(transfer);
create table satisfaction_history.debits(
 id uuid primary key default gen_random_uuid(), asset uuid not null references satisfaction_history.assets,
 actor uuid not null,sid uuid not null, generation bigint not null, method text not null check(method in ('POST','GET')),
 started timestamptz not null default clock_timestamp(), expires timestamptz not null, finished timestamptz);
create index sat07_debits_asset on satisfaction_history.debits(asset,started);
-- Os valores históricos não fazem parte do recibo durável. Seguem o ciclo da entidade.
create table satisfaction_history.records(
 id uuid not null, research_id uuid not null references satisfaction.researches on delete cascade, primary key(research_id,id),
 batch_id uuid references satisfaction.batches on delete cascade,
 document_id uuid references satisfaction.documents on delete cascade,
 form_id uuid references satisfaction.forms on delete cascade,
 source_table text not null, source_key jsonb not null, payload jsonb not null,
 unique(research_id,source_table,source_key));
create index sat07_records_doc on satisfaction_history.records(document_id);
create index sat07_records_batch on satisfaction_history.records(batch_id);
create index sat07_records_form on satisfaction_history.records(form_id);
alter table satisfaction_history.tickets enable row level security;
alter table satisfaction_history.transfers enable row level security;
alter table satisfaction_history.assets enable row level security;
alter table satisfaction_history.debits enable row level security;
alter table satisfaction_history.records enable row level security;
revoke all on all tables in schema satisfaction_history from public,anon,authenticated,satisfaction_history_login;

create function satisfaction_history.authority(a uuid,s uuid,u uuid) returns bigint
language plpgsql set search_path='' as $$
declare g bigint;
begin
 perform private.identity_lock(a,true);
 perform private.sat05_lock_authority();
 if satisfaction_control.runtime_enabled() is not true or private.identity_session_purpose(a,s) is distinct from 'application'
   or not exists(select from core.units where id=u and active)
   or not exists(select from core.user_role_assignments x join core.roles r on r.id=x.role_id
      join core.role_permissions rp on rp.role_id=r.id join core.permissions p on p.key=rp.permission_key
      where x.user_id=a and x.active and x.scope_type='global' and r.key='platform_administrator'
       and r.system and r.global_only and r.active and p.key='satisfaction.history.import' and p.active)
 then raise insufficient_privilege; end if;
 select generation into strict g from private.identity_admissions where user_id=a and session_id=s;
 return g;
end $$;

-- A prova só é emitida pelo PostgREST após a admissão GG-05B. Nunca confiar em claims SET pelo login.
create function public.sat07_ticket(p_unit uuid,p_digest text) returns uuid
language plpgsql security definer set search_path='' as $$
declare a uuid:=auth.uid(); s uuid:=satisfaction_control.human_session_id(); g bigint; result uuid;
begin
 g:=satisfaction_history.authority(a,s,p_unit);
 if auth.jwt()->>'exp' is null or p_digest !~ '^[0-9a-f]{64}$' then raise insufficient_privilege; end if;
 delete from satisfaction_history.tickets where expires<=clock_timestamp();
 insert into satisfaction_history.tickets(actor,sid,unit_id,generation,expires,digest)
 values(a,s,p_unit,g,least(clock_timestamp()+interval '60 seconds',to_timestamp((auth.jwt()->>'exp')::bigint)),p_digest)
 returning proof into result;
 return result;
end $$;
revoke all on function public.sat07_ticket(uuid,text) from public,anon;
grant execute on function public.sat07_ticket(uuid,text) to authenticated;

-- Proveniência obrigatória para cada ausência histórica. Os executores normais
-- não recebem INSERT/UPDATE nas colunas de exceção.
alter table satisfaction.researches add column history_id uuid references satisfaction_history.transfers,
 alter column created_at drop not null, add check(created_at is not null or history_id=id and history_id is not null);
alter table satisfaction.batches add column history_id uuid references satisfaction_history.transfers,
 alter column created_at drop not null, alter column received_at drop not null,
 add check((created_at is not null and received_at is not null) or (history_id is not null and history_id=research_id));
alter table satisfaction.documents add column history_id uuid references satisfaction_history.transfers,
 alter column received_at drop not null,add check(received_at is not null or (history_id is not null and history_id=research_id));
alter table satisfaction.forms drop constraint sat04_forms_manual_author,
 drop constraint forms_research_id_batch_id_document_id_page_number_fkey,
 add column history_id uuid references satisfaction_history.transfers,
 add column missing_page boolean not null default false,
 add column linked_page integer generated always as (case when not missing_page then page_number end) stored,
 add foreign key(research_id,batch_id,document_id,linked_page) references satisfaction.pages(research_id,batch_id,document_id,page_number),
 add foreign key(research_id,batch_id,document_id) references satisfaction.documents(research_id,batch_id,id),
 alter column created_at drop not null,
 add constraint sat07_form_origin check(
   (history_id is null and not missing_page and created_at is not null and (batch_id is null)=(created_by is not null))
   or (history_id is not null and history_id=research_id and created_by is null
     and (not missing_page or (page_number is not null and page_number>0))));
alter table satisfaction.page_decisions alter column actor_id drop not null,
 add column history_id uuid references satisfaction_history.transfers,
 drop constraint page_decisions_check,
 add check ((actor_id is not null)=(history_id is null)),
 add check (action not in ('undo','rescan','reference','disregard','restore') or justification is not null
    or (history_id is not null and action='rescan'));
alter table satisfaction.answer_revisions alter column actor_id drop not null,
 add column history_id uuid references satisfaction_history.transfers,
 add check ((actor_id is not null and history_id is null) or (actor_id is null and history_id is not null and history_id=research_id));
alter table satisfaction.comment_revisions alter column actor_id drop not null,
 add column history_id uuid references satisfaction_history.transfers,
 add check ((actor_id is not null and history_id is null) or (actor_id is null and history_id is not null and history_id=research_id));
grant select(missing_page) on satisfaction.forms to satisfaction_domain_executor;
create or replace view satisfaction.form_scope with (security_invoker = true) as
select f.id, f.research_id, r.unit_id, r.competence, f.batch_id, f.document_id, f.page_number, f.created_at,
  case when f.batch_id is null then 'manual' else 'imported' end as origin,
  (f.batch_id is null or (f.missing_page and b.created_at is null and b.status not in ('queued','processing')) or (not f.missing_page and b.status = 'completed' and p.disposition is null
     and (p.status = 'recognized' or p.recovery_state is not distinct from 'recovered'))) as published,
  p.status as page_status, p.disposition, p.reason_code, p.recovery_state, p.recovery_version,
  coalesce(p.comment_possible, false) as comment_possible,
  coalesce(c.detected, false) or coalesce(p.comment_possible, false) as detected,
  coalesce(c.version, 0) as comment_version,
  coalesce(c.state, case when b.status = 'completed' and p.status = 'recognized'
    and p.disposition is null and p.comment_possible then 'pending' end) as comment_state,
  c.body, c.decided_at as comment_updated_at, c.first_transcribed_at,
  f.created_by
from satisfaction.forms f
join satisfaction.researches r on r.id = f.research_id
left join satisfaction.batches b on b.id = f.batch_id
left join satisfaction.pages p on p.document_id = f.document_id and p.page_number = f.page_number
left join lateral (
  select v.version, v.state, v.body, v.detected, v.decided_at,
    min(v.decided_at) filter (where v.state = 'transcribed') over () as first_transcribed_at
  from satisfaction.comment_revisions v where v.form_id = f.id
  order by v.version desc limit 1
) c on true;

create or replace function satisfaction_control.guard_research_write() returns trigger
language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
  case tg_table_name
    when 'researches' then target := new.id;
    when 'files' then select research_id into target from satisfaction_control.operations where id=new.operation_id;
    when 'evidence_reconciliations' then
      select d.research_id into target from satisfaction_control.evidence e join satisfaction.documents d on d.id=e.document_id where e.id=new.evidence_id;
    when 'attempts' then select research_id into target from satisfaction_control.jobs where id=new.job_id;
    when 'evidence','page_decisions','page_attempts','answer_readings' then
      select research_id into target from satisfaction.documents where id=new.document_id;
    when 'transfer_debits' then
      if new.file_id is not null then
        select o.research_id into target from satisfaction_control.files f join satisfaction_control.operations o on o.id=f.operation_id where f.id=new.file_id;
      else
        select j.research_id into target from satisfaction_control.attempts a join satisfaction_control.jobs j on j.id=a.job_id where a.id=new.attempt_id;
      end if;
    when 'objects' then
      if new.bucket_id='satisfaction-originals' then
        select o.research_id into target from satisfaction_control.files f join satisfaction_control.operations o on o.id=f.operation_id
          where f.id=split_part(new.name,'.',1)::uuid;
        if target is null then
          select transfer into target from satisfaction_history.assets where bucket=new.bucket_id and name=new.name;
        end if;
      elsif new.bucket_id='satisfaction-evidence' then
        select d.research_id into target from satisfaction_control.evidence e join satisfaction.documents d on d.id=e.document_id
          where e.id=split_part(new.name,'.',1)::uuid;
      else return new;
      end if;
    else target := new.research_id;
  end case;
  -- Uma confirmação recusada não deve interromper o worker nem abortar uma transferência.
  perform pg_advisory_xact_lock_shared(hashtextextended('sat06:'||target,0));
  if target is null or exists(select from satisfaction_control.deletions where research_id=target) then
    raise exception 'Pesquisa indisponível para alterações' using errcode='PT409';
  end if;
  return new;
end $$;

-- O ingresso humano continua isolado da SAT-05. As únicas chaves novas são
-- reservas com débito ativo ou objetos publicados na unidade autorizada.
create function satisfaction.sat07_allowed(b text,k text,m text) returns boolean
language plpgsql security definer set search_path='' as $$
declare item satisfaction_history.assets; t satisfaction_history.transfers; d satisfaction_history.debits;
begin
 select * into item from satisfaction_history.assets where bucket=b and name=k;
 if not found or not satisfaction_control.runtime_enabled() then return false; end if;
 select * into strict t from satisfaction_history.transfers where id=item.transfer;
 if t.published_at is not null then
   return m='GET' and exists(select from storage.objects o where o.bucket_id=b and o.name=k
     and o.id=item.object_id and o.version=item.version) and private.sat06_human_application() and private.has_unit_permission('satisfaction.research.read',t.unit_id)
    and exists(select from core.units where id=t.unit_id and active)
    and exists(select from satisfaction.researches where id=t.id and unit_id=t.unit_id)
    and (item.document_id is null or exists(select from satisfaction.documents where id=item.document_id and research_id=t.id))
    and not exists(select from satisfaction_control.deletions where research_id=t.id);
 end if;
 select * into d from satisfaction_history.debits where asset=item.id and method=m and actor=auth.uid()
   and sid=satisfaction_control.human_session_id() and finished is null and expires>clock_timestamp();
 if not found then return false; end if;
 return d.generation=satisfaction_history.authority(d.actor,d.sid,t.unit_id);
end $$;
revoke all on function satisfaction.sat07_allowed(text,text,text) from public,anon;
grant execute on function satisfaction.sat07_allowed(text,text,text) to authenticated;

create policy sat07_get on storage.objects for select to authenticated using (
 bucket_id in ('satisfaction-originals','satisfaction-history') and storage.allow_only_operation('storage.object.get_authenticated')
 and satisfaction.sat07_allowed(bucket_id,name,'GET'));
create policy sat07_post on storage.objects for insert to authenticated with check (
 bucket_id in ('satisfaction-originals','satisfaction-history') and storage.allow_only_operation('storage.object.upload')
 and satisfaction.sat07_allowed(bucket_id,name,'POST'));
alter policy sat05_storage_boundary on storage.objects using (
 bucket_id not in ('satisfaction-originals','satisfaction-evidence','satisfaction-history') or
 (storage.allow_only_operation('storage.object.get_authenticated') and (
   satisfaction.sat05_human_object_allowed(bucket_id,name) or satisfaction.sat05_technical_object_allowed(bucket_id,name)
   or satisfaction.sat07_allowed(bucket_id,name,'GET')))
 or satisfaction.can_delete_object(bucket_id,name,id,version))
 with check (bucket_id not in ('satisfaction-originals','satisfaction-evidence','satisfaction-history') or
 (storage.allow_only_operation('storage.object.upload') and (
   satisfaction.sat05_human_object_allowed(bucket_id,name) or satisfaction.sat05_technical_object_allowed(bucket_id,name)
   or satisfaction.sat07_allowed(bucket_id,name,'POST'))));
create policy sat07_no_anon on storage.objects as restrictive for all to anon
 using(bucket_id<>'satisfaction-history') with check(bucket_id<>'satisfaction-history');
create policy sat07_no_update on storage.objects as restrictive for update to authenticated
 using(bucket_id<>'satisfaction-history') with check(bucket_id<>'satisfaction-history');
create policy sat07_no_delete on storage.objects as restrictive for delete to authenticated
 using(bucket_id<>'satisfaction-history' or satisfaction.can_delete_object(bucket_id,name,id,version));

create function satisfaction_history.immutable() returns trigger language plpgsql set search_path='' as $$
begin
 if (old.id,old.bucket_id,old.name,old.version,old.owner_id,old.metadata,old.user_metadata)
    is distinct from (new.id,new.bucket_id,new.name,new.version,new.owner_id,new.metadata,new.user_metadata)
 then raise exception 'Instância histórica imutável'; end if;
 return new;
end $$;
create trigger sat07_immutable before update on storage.objects for each row
 when(old.bucket_id='satisfaction-history' or new.bucket_id='satisfaction-history')
 execute function satisfaction_history.immutable();

-- Preserva os executores privados anteriores com as ACLs originais.
grant satisfaction_storage_executor to postgres with inherit false,set true;
grant create on schema public to satisfaction_storage_executor;
set local role satisfaction_storage_executor;
alter function public.sat05_progress(uuid,text,text) rename to sat07_current_progress;
alter function public.sat06_evidence(uuid,uuid,integer,uuid) rename to sat07_current_evidence;
grant execute on function public.sat07_current_progress(uuid,text,text),public.sat07_current_evidence(uuid,uuid,integer,uuid) to postgres;
revoke all on function public.sat07_current_progress(uuid,text,text),public.sat07_current_evidence(uuid,uuid,integer,uuid) from authenticated;
reset role;
revoke create on schema public from satisfaction_storage_executor;
revoke satisfaction_storage_executor from postgres;
create function public.sat05_progress(p_research uuid default null,p_bucket text default null,p_key text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if p_bucket is not null and satisfaction.sat07_allowed(p_bucket,p_key,'GET') then
   return jsonb_build_object('allowed',true);
 end if;
 return public.sat07_current_progress(p_research,p_bucket,p_key);
end $$;
create function public.sat06_evidence(p_research uuid,p_document uuid,p_page integer,p_after uuid default null)
returns table(id uuid,object_key text,kind text,indicator text,recorded_at timestamptz)
language sql security definer set search_path='' as $$
 select * from (
   select * from public.sat07_current_evidence(p_research,p_document,p_page,p_after)
   union all
   select a.id,a.name,a.kind,a.indicator,a.verified_at from satisfaction_history.assets a
   where a.transfer=p_research and a.document_id=p_document and a.page=p_page and a.kind<>'pdf'
     and (p_after is null or a.id>p_after) and satisfaction.sat07_allowed(a.bucket,a.name,'GET')
 ) x order by x.id limit 50
$$;
revoke all on function public.sat05_progress(uuid,text,text),public.sat06_evidence(uuid,uuid,integer,uuid) from public,anon;
grant execute on function public.sat05_progress(uuid,text,text),public.sat06_evidence(uuid,uuid,integer,uuid) to authenticated;

create function satisfaction_history.same_instance(b text,k text,i uuid,v text) returns boolean
language plpgsql stable set search_path='' as $$
begin
 if i is not null and exists(select from satisfaction_history.assets a where a.bucket=b and a.name=k
    and (a.object_id,a.version) is distinct from (i,v)) then raise exception 'Instância divergente'; end if;
 return true;
end $$;
create or replace function satisfaction_control.delete_inventory(p_id uuid)
returns table(bucket text,name text,object_id uuid,version text,uncertain boolean)
language sql stable set search_path='' as $$
  with keys as (
    select 'satisfaction-originals' as bucket,f.id::text||'.pdf' as name,f.object_id,f.object_version
    from satisfaction_control.files f join satisfaction_control.operations op on op.id=f.operation_id
    where op.research_id=p_id and f.state not in ('sealed','duplicate')
    union all
    select 'satisfaction-originals',d.object_key,null::uuid,null::text from satisfaction.documents d
    where d.research_id=p_id and d.object_key is not null and not exists
      (select from satisfaction_control.files f where f.id=d.id)
    union all
    select 'satisfaction-evidence',e.id::text||'.png',e.object_id,e.object_version
    from satisfaction_control.evidence e join satisfaction.documents d on d.id=e.document_id where d.research_id=p_id
    union all
    select a.bucket,a.name,a.object_id,a.version from satisfaction_history.assets a
    where a.transfer=p_id and a.bucket='satisfaction-history' and (a.document_id is null or exists(select from satisfaction.documents d where d.id=a.document_id))
  )
  select k.bucket,k.name,o.id,o.version,
    (o.id is null and (k.object_id is not null or exists(select from satisfaction.documents d where d.object_key=k.name) or exists(select from satisfaction_control.transfer_debits t
      where t.bucket=k.bucket and t.object_key=k.name and t.method='POST')))
    or exists(select from satisfaction_control.transfer_debits t where t.bucket=k.bucket and t.object_key=k.name
      and t.method='POST' and t.finished_at is null)
  from keys k left join storage.objects o on o.bucket_id=k.bucket and o.name=k.name
  where satisfaction_history.same_instance(k.bucket,k.name,o.id,o.version)
$$;
create or replace function satisfaction_control.import_inventory(p_research uuid,p_batch uuid,p_document uuid)
returns table(bucket text,name text,object_id uuid,version text,uncertain boolean)
language sql stable set search_path='' as $$
  with docs as (
    select id from satisfaction.documents where research_id=p_research and batch_id=p_batch
      and (p_document is null or id=p_document)
  ), keys as (
    select id::text||'.pdf' as name from docs
    union select f.id::text||'.pdf' from satisfaction_control.files f
      join satisfaction_control.operations o on o.id=f.operation_id
      where p_document is null and o.research_id=p_research and o.batch_id=p_batch
    union select e.id::text||'.png' from satisfaction_control.evidence e join docs d on d.id=e.document_id
    union select a.name from satisfaction_history.assets a join docs d on d.id=a.document_id
  )
  select i.* from satisfaction_control.delete_inventory(p_research) i join keys k on k.name=i.name
$$;

alter table satisfaction.comment_revisions drop constraint comment_revisions_check1,
 add check(state not in ('pending','dismissed') or detected or history_id is not null);

create or replace function public.sat06_import_preview(p_research uuid,p_kind text,p_target uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare base jsonb; b satisfaction.batches; doc uuid; label text; docs uuid[]; impact jsonb;
begin
  base := public.sat06_delete_preview(p_research);
  if p_kind='document' then
    select id,original_name into doc,label from satisfaction.documents where id=p_target and research_id=p_research;
  end if;
  select * into b from satisfaction.batches where research_id=p_research and
    (p_kind='batch' and id=p_target or id=(select batch_id from satisfaction.documents where id=doc));
  if not found then raise exception 'Importação indisponível' using errcode='42501'; end if;
  select array_agg(id order by id) into docs from satisfaction.documents
    where batch_id=b.id and (doc is null or id=doc);
  with forms as (select * from satisfaction.form_scope where document_id=any(docs)),
  votes as (select a.* from satisfaction.answers a join forms f on f.id=a.form_id)
  select jsonb_build_object('unit',base->'unit','campaign',base->'name','closed',base->>'status'='closed',
    'batch',jsonb_build_object('id',b.id,'number',b.number,'name',b.name,'expected_sheets',b.expected_sheets),
    'status',b.status,'processing',(base->>'processing')::boolean or b.status in ('queued','processing'),
    'identification',coalesce(label,'Lote '||b.number),
    'last_document',doc is not null and not exists(select from satisfaction.documents where batch_id=b.id and id<>doc),
    'counts',jsonb_build_object('documents',coalesce(cardinality(docs),0),
      'pages',(select count(*) from satisfaction.pages where document_id=any(docs)),
      'references',(select count(*) from satisfaction.pages where document_id=any(docs) and disposition='reference'),
      'forms',(select count(*) from forms),'valid',(select count(*) from votes where state='valid'),
      'votes',(select count(*) from votes),'blank',(select count(*) from votes where state='blank'),
      'excluded',(select count(*) from votes where state='excluded'),'pending',(select count(*) from votes where state='pending'),
      'revisions',(select count(*) from satisfaction.answer_revisions where form_id in (select id from forms)),
      'comments_pending',(select count(*) from forms where comment_possible and comment_state='pending'),
      'transcriptions',(select count(*) from forms where comment_state='transcribed'),
      'comment_revisions',(select count(*) from satisfaction.comment_revisions where form_id in (select id from forms)),
      'attempts',(select count(*) from satisfaction.page_attempts where document_id=any(docs)),
      'evidence',(select count(*) from satisfaction_control.evidence where document_id=any(docs))
        +(select count(*) from satisfaction_history.assets where transfer=p_research and document_id=any(docs) and bucket='satisfaction-history'),
      'files',(select count(*) from satisfaction_control.import_inventory(p_research,b.id,doc) where object_id is not null)))
    into impact;
  return impact || jsonb_build_object('preview_version',encode(sha256(convert_to(
    jsonb_build_array(base->'preview_version',p_kind,p_target,docs,b.version,impact)::text,'UTF8')),'hex'));
end $$;

-- O trigger SAT-04 aloca o número de lote. A importação ajusta o contador
-- sob lock antes de cada inclusão para conservar lacunas de lotes excluídos.
create function satisfaction_history.publish(t satisfaction_history.transfers,p jsonb)
returns jsonb language plpgsql set search_path='' set timezone='UTC' as $$
declare
 r jsonb:=p->'research'; b jsonb; n bigint; result jsonb; snapshot_hash jsonb;
begin
 insert into satisfaction.researches(id,unit_id,name,competence,created_at,updated_at,history_id)
 values(t.id,t.unit_id,r->>'name',(r->>'reference_date')::date,(r->>'created_at')::timestamptz,
 (r->>'updated_at')::timestamptz,t.id);
 for b in select value from jsonb_array_elements(p->'batches') order by (value->>'number')::bigint loop
   n:=(b->>'number')::bigint;
   update satisfaction.researches set last_batch_number=n-1 where id=t.id and last_batch_number<n;
   if not found then raise exception 'Sequência histórica inválida'; end if;
   insert into satisfaction.batches(id,research_id,name,status,expected_sheets,is_empty,received_at,created_at,finalized_at,history_id)
   values((b->>'id')::uuid,t.id,b->>'name',(b->>'status')::satisfaction.batch_status,
    (b->>'expected_sheets')::integer,(b->>'is_empty')::boolean,null,(b->>'created_at')::timestamptz,
    (b->>'finalized_at')::timestamptz,t.id);
 end loop;
 insert into satisfaction.documents(id,research_id,batch_id,original_name,received_at,byte_size,custody_state,object_key,history_id)
 select a.id,t.id,(d->>'batch_id')::uuid,d->>'original_name',(d->>'received_at')::timestamptz,a.bytes,'online',a.name,t.id
 from jsonb_array_elements(p->'documents') d join satisfaction_history.assets a
   on a.id=(d->>'id')::uuid and a.transfer=t.id and a.kind='pdf';
 insert into satisfaction.document_fingerprints(sha256,document_id)
 select decode(hash,'hex'),id from satisfaction_history.assets where transfer=t.id and kind='pdf';
 insert into satisfaction.pages(research_id,batch_id,document_id,page_number,status,disposition,recovery_state,recovery_version,comment_possible,reason_code,raster_sha256)
 select t.id,x.batch_id,x.document_id,x.page_number,x.status,x.disposition,x.recovery_state,x.recovery_version,
 x.comment_possible,x.reason_code,x.raster_sha256 from jsonb_populate_recordset(null::satisfaction.pages,p->'pages') x;
 insert into satisfaction.forms(id,research_id,batch_id,document_id,page_number,created_at,created_by,history_id,missing_page)
 select x.id,t.id,x.batch_id,x.document_id,x.page_number,x.created_at,null,t.id,x.missing_page
 from jsonb_populate_recordset(null::satisfaction.forms,p->'forms') x;
 insert into satisfaction.answers(form_id,research_id,indicator,state,final_option,version)
 select x.form_id,t.id,x.indicator,x.state,x.final_option,x.version
 from jsonb_populate_recordset(null::satisfaction.answers,p->'answers') x;
 insert into satisfaction.answer_revisions(form_id,research_id,indicator,version,previous_state,previous_option,state,final_option,decided_at,actor_id,history_id)
 select x.form_id,t.id,x.indicator,x.version,x.previous_state,x.previous_option,x.state,x.final_option,x.decided_at,null,t.id
 from jsonb_populate_recordset(null::satisfaction.answer_revisions,p->'answer_revisions') x;
 insert into satisfaction.comment_revisions(form_id,research_id,version,state,body,detected,decided_at,actor_id,history_id)
 select x.form_id,t.id,x.version,x.state,x.body,x.detected,x.decided_at,null,t.id
 from jsonb_populate_recordset(null::satisfaction.comment_revisions,p->'comment_revisions') x;
 insert into satisfaction.page_decisions(document_id,page_number,version,request_id,action,justification,details,decided_at,actor_id,history_id)
 select x.document_id,x.page_number,x.version,x.request_id,x.action,x.justification,x.details,x.decided_at,null,t.id
 from jsonb_populate_recordset(null::satisfaction.page_decisions,p->'page_decisions') x
 join satisfaction.documents d on d.id=x.document_id and d.research_id=t.id;
 if not found and jsonb_array_length(p->'page_decisions')>0 then raise exception 'Página sem destino'; end if;
 insert into satisfaction.page_attempts
 select x.* from jsonb_populate_recordset(null::satisfaction.page_attempts,p->'page_attempts') x
 join satisfaction.documents d on d.id=x.document_id and d.research_id=t.id;
 insert into satisfaction.answer_readings
 select x.* from jsonb_populate_recordset(null::satisfaction.answer_readings,p->'answer_readings') x
 join satisfaction.forms f on f.id=x.form_id and f.research_id=t.id;
 insert into satisfaction_history.records
 select x.id,t.id,x.batch_id,x.document_id,x.form_id,x.source_table,x.source_key,x.payload
 from jsonb_populate_recordset(null::satisfaction_history.records,p->'records') x;
 if exists(select from satisfaction_history.records h where h.research_id=t.id and
   (h.batch_id is not null and not exists(select from satisfaction.batches where id=h.batch_id and research_id=t.id)
   or h.document_id is not null and not exists(select from satisfaction.documents where id=h.document_id and research_id=t.id)
   or h.form_id is not null and not exists(select from satisfaction.forms where id=h.form_id and research_id=t.id)))
 or exists(select from satisfaction_history.assets a where a.transfer=t.id and a.document_id is not null
    and not exists(select from satisfaction.documents where id=a.document_id and research_id=t.id))
 then raise exception 'Vínculo histórico inválido'; end if;
 update satisfaction.researches set last_batch_number=(r->>'last_batch_number')::bigint,
 closed_at=(r->>'closed_at')::timestamptz where id=t.id;
 -- Comparação no banco dos conjuntos de formulários publicados e votos individuais.
 if exists(select source_table,source_key,payload,batch_id,document_id,form_id from satisfaction_history.records where research_id=t.id
    except select source_table,source_key,payload,batch_id,document_id,form_id from jsonb_populate_recordset(null::satisfaction_history.records,p->'records'))
 or (select count(*) from satisfaction_history.records where research_id=t.id)<>jsonb_array_length(p->'records')
 or (select coalesce(jsonb_agg(id order by id),'[]') from satisfaction.form_scope where research_id=t.id and published)
      is distinct from p->'published'
 or (select count(*) from satisfaction.answers where research_id=t.id)<>jsonb_array_length(p->'answers')
 or (select count(*) from satisfaction.forms where research_id=t.id)<>jsonb_array_length(p->'forms')
 or (select count(*) from satisfaction.documents where research_id=t.id)<>jsonb_array_length(p->'documents')
 or (select count(*) from satisfaction.page_decisions where history_id=t.id)<>jsonb_array_length(p->'page_decisions')
 or (select count(*) from satisfaction.page_attempts a join satisfaction.documents d on d.id=a.document_id where d.research_id=t.id)<>jsonb_array_length(p->'page_attempts')
 or (select count(*) from satisfaction.answer_readings a join satisfaction.forms f on f.id=a.form_id where f.research_id=t.id)<>jsonb_array_length(p->'answer_readings')
 or exists(select form_id,indicator,state,final_option,version from satisfaction.answers where research_id=t.id
    except select form_id,indicator,state,final_option,version from jsonb_populate_recordset(null::satisfaction.answers,p->'answers'))
 then raise exception 'Divergência na reconciliação'; end if;
 snapshot_hash:=satisfaction_history.snapshot(t.id);
 result:=jsonb_build_object('research',t.id,'unit',t.unit_id,'origin',t.origin,'campaign',t.campaign,
  'assets',p->'assets','provenance',p->'provenance','format_version',p->'format_version','executor',t.executor,'package',t.package,'manifest',p->'manifest','map',p->'map','report',p->'report','state',snapshot_hash);
 update satisfaction_history.transfers set receipt=result,published_at=clock_timestamp() where id=t.id;
 insert into core.system_audit_log(actor_user_id,module,action,entity_type,entity_id,unit_id,metadata)
 values(t.executor,'satisfaction','history_import','research',t.id::text,t.unit_id,jsonb_build_object('package',t.package));
 return result;
end $$;

create function satisfaction_history.snapshot(target uuid) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
 select jsonb_object_agg(kind,digest) from (
  select kind,encode(sha256(convert_to(string_agg(encode(sha256(convert_to(v::text,'UTF8')),'hex'),'' order by v::text collate "C"),'UTF8')),'hex') digest from (
   select 'researches' as kind,to_jsonb(x) as v from satisfaction.researches x where id=target
   union all
   select 'batches' as kind,to_jsonb(x) as v from satisfaction.batches x where research_id=target
   union all
   select 'documents' as kind,to_jsonb(x) as v from satisfaction.documents x where research_id=target
   union all
   select 'pages' as kind,to_jsonb(x) as v from satisfaction.pages x where research_id=target
   union all
   select 'forms' as kind,to_jsonb(x) as v from satisfaction.forms x where research_id=target
   union all
   select 'answers' as kind,to_jsonb(x) as v from satisfaction.answers x where research_id=target
   union all
   select 'answer_revisions' as kind,to_jsonb(x) as v from satisfaction.answer_revisions x where research_id=target
   union all
   select 'comment_revisions' as kind,to_jsonb(x) as v from satisfaction.comment_revisions x where research_id=target
   union all
   select 'research_events' as kind,to_jsonb(x) as v from satisfaction.research_events x where research_id=target
   union all
   select 'records' as kind,to_jsonb(x) as v from satisfaction_history.records x where research_id=target
   union all
   select 'page_attempts' as kind,to_jsonb(x) as v from satisfaction.page_attempts x where document_id in (select id from satisfaction.documents where research_id=target)
   union all
   select 'page_decisions' as kind,to_jsonb(x) as v from satisfaction.page_decisions x where document_id in (select id from satisfaction.documents where research_id=target)
   union all
   select 'answer_readings' as kind,to_jsonb(x) as v from satisfaction.answer_readings x where document_id in (select id from satisfaction.documents where research_id=target)
   union all
   select 'document_fingerprints' as kind,to_jsonb(x) as v from satisfaction.document_fingerprints x where document_id in (select id from satisfaction.documents where research_id=target)
  ) rows group by kind
 ) digests
$$;

create function satisfaction_history.run(proof_id uuid,body text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
 token satisfaction_history.tickets; t satisfaction_history.transfers; a satisfaction_history.assets;
 req jsonb; p jsonb; op text; rid uuid; unit_version bigint; binding text; nonce_id uuid; plan_hash text;
 debit satisfaction_history.debits; obj record; verb text; current_generation bigint;
begin
 if session_user<>'satisfaction_history_login' or octet_length(body)>268435456 then raise insufficient_privilege; end if;
 delete from satisfaction_history.tickets where proof=proof_id and expires>clock_timestamp()
  and digest=encode(sha256(convert_to(body,'UTF8')),'hex') returning * into token;
 if not found then raise insufficient_privilege; end if;
 current_generation:=satisfaction_history.authority(token.actor,token.sid,token.unit_id);
 if current_generation is distinct from token.generation then raise insufficient_privilege; end if;
 req:=body::jsonb; op:=req->>'op'; rid:=(req->>'id')::uuid; p:=req->'plan';
 perform pg_advisory_xact_lock(hashtextextended('sat07:'||rid::text,0));
 select * into t from satisfaction_history.transfers where id=rid for update;
 if t.id is not null and (t.unit_id<>token.unit_id or t.package is distinct from req->>'package') then
   raise exception 'Conflito histórico' using errcode='PT409';
 end if;
 if op in ('preview','reserve','publish') then
   if op='reserve' then
     perform pg_advisory_xact_lock(hashtextextended('sat07:reservas',0));
   end if;
   select version into strict unit_version from core.units where id=token.unit_id and active
     and satisfaction.research_name_key(name)=p->>'unit_key' for share;
   plan_hash:=encode(sha256(convert_to(p::text,'UTF8')),'hex');
   binding:=encode(sha256(convert_to(jsonb_build_array(plan_hash,token.actor,token.sid,token.generation,
     rid,token.unit_id,unit_version,req->>'package')::text,'UTF8')),'hex');
   if token.expires<=clock_timestamp() or (t.id is not null and t.plan_hash<>plan_hash) or
     (op<>'preview' and not exists(select from satisfaction_history.previews v where v.nonce=(req->>'confirmation')::uuid
       and v.stamp=binding and v.expires>clock_timestamp())) then raise exception 'Prévia divergente'; end if;
   if t.published_at is not null then
     perform from satisfaction.researches where id=rid for update;
     if not found or t.receipt->'state' is distinct from satisfaction_history.snapshot(rid)
       or exists(select from satisfaction_control.deletions where research_id=rid)
       or exists(select from satisfaction_history.assets x where x.transfer=rid and not exists(
         select from storage.objects o where o.bucket_id=x.bucket and o.name=x.name and o.id=x.object_id and o.version=x.version))
     then raise exception 'Estado incorporado divergente'; end if;
     return jsonb_build_object('receipt',t.receipt);
   end if;
   if exists(select from satisfaction.researches where id=rid or
        (unit_id=token.unit_id and name_key=satisfaction.research_name_key(p#>>'{research,name}')))
     or exists(select from satisfaction_history.transfers where id<>rid and
       ((origin=(p#>>'{origin,installation}')::uuid and campaign=(p#>>'{origin,campaign}')::bigint) or package=req->>'package'))
     or exists(select from jsonb_array_elements(p->'assets') x join satisfaction.document_fingerprints f
         on f.sha256=decode(x->>'hash','hex') where x->>'kind'='pdf')
   then raise exception 'Conflito histórico' using errcode='PT409'; end if;
   if exists(select from satisfaction_history.assets x join satisfaction_history.transfers h on h.id=x.transfer
      join jsonb_array_elements(p->'assets') proposed on proposed->>'hash'=x.hash
      where h.id<>rid and h.published_at is null and x.kind='pdf' and proposed->>'kind'='pdf')
   then raise exception 'Reserva histórica em conflito' using errcode='PT409'; end if;
   if op='preview' then
     delete from satisfaction_history.previews where expires<=clock_timestamp();
     insert into satisfaction_history.previews(stamp) values(binding) returning nonce into nonce_id;
     return jsonb_build_object('confirmation',nonce_id);
   end if;
   if t.id is null and op='reserve' then
     if exists(select from jsonb_array_elements(p->'assets') x join storage.objects o
       on o.name=x->>'name' and o.bucket_id=x->>'bucket') then raise exception 'Chave ocupada'; end if;
     insert into satisfaction_history.transfers(id,origin,campaign,unit_id,package,plan_hash,executor)
       values(rid,(p#>>'{origin,installation}')::uuid,(p#>>'{origin,campaign}')::bigint,token.unit_id,
         req->>'package',plan_hash,token.actor) returning * into t;
     insert into satisfaction_history.assets(id,transfer,document_id,page,kind,indicator,bucket,name,bytes,hash)
       select x.id,rid,x.document_id,x.page,x.kind,x.indicator,x.bucket,x.name,x.bytes,x.hash
       from jsonb_populate_recordset(null::satisfaction_history.assets,p->'assets') x;
   end if;
   if t.executor is distinct from token.actor then raise insufficient_privilege; end if;
   if op='reserve' then return jsonb_build_object('reserved',true); end if;
   if exists(select from satisfaction_history.assets x where x.transfer=rid and
       (x.verified_at is null or not exists(select from storage.objects o where o.bucket_id=x.bucket and o.name=x.name
          and o.id=x.object_id and o.version=x.version)))
     or exists(select from satisfaction_history.assets x join satisfaction_history.debits d on d.asset=x.id
       where x.transfer=rid and d.finished is null and d.expires>clock_timestamp())
   then raise exception 'Custódia pendente'; end if;
   return jsonb_build_object('receipt',satisfaction_history.publish(t,p));
 end if;
 if t.executor is distinct from token.actor or t.published_at is not null then raise insufficient_privilege; end if;
 if token.expires<=clock_timestamp() then raise insufficient_privilege; end if;
 select * into strict a from satisfaction_history.assets where transfer=rid and id=(req->>'asset')::uuid for update;
 select id,version into obj from storage.objects where bucket_id=a.bucket and name=a.name;
 if op='debit' then
   verb:=case when obj.id is null then 'POST' else 'GET' end;
   if obj.id is not null and not exists(select from satisfaction_history.debits where asset=a.id and method='POST')
     or a.verified_at is not null and (obj.id,obj.version) is distinct from (a.object_id,a.version)
     or exists(select from satisfaction_history.debits where asset=a.id and expires>clock_timestamp() and finished is null)
     or (select count(*) from satisfaction_history.debits where asset=a.id and method=verb and started>clock_timestamp()-interval '10 minutes')>=3
   then raise exception 'Transferência indisponível'; end if;
   insert into satisfaction_history.debits(asset,actor,sid,generation,method,expires)
     values(a.id,token.actor,token.sid,token.generation,verb,clock_timestamp()+interval '60 seconds') returning * into debit;
   return jsonb_build_object('id',debit.id,'method',verb);
 elsif op='finish' then
   update satisfaction_history.debits set finished=clock_timestamp() where asset=a.id and actor=token.actor and sid=token.sid
    and generation=token.generation and id=(req->>'debit')::uuid and finished is null and expires>clock_timestamp()
    returning * into strict debit;
   if obj.id is null or obj.version is null then raise exception 'Objeto ausente'; end if;
   if debit.method='GET' then
     if a.hash is distinct from req->>'hash' or a.bytes is distinct from (req->>'bytes')::integer then
       raise exception 'Releitura divergente'; end if;
     update satisfaction_history.assets set verified_at=clock_timestamp(),object_id=obj.id,version=obj.version where id=a.id;
   end if;
   return jsonb_build_object('verified',debit.method='GET');
 end if;
 raise insufficient_privilege;
end $$;
revoke all on all functions in schema satisfaction_history from public,anon,authenticated;
grant execute on function satisfaction_history.run(uuid,text) to satisfaction_history_login;
do $$ begin
 if to_regrole('service_role') is not null then
   revoke all on all functions in schema satisfaction_history from service_role;
   revoke all on all tables in schema satisfaction_history from service_role;
   revoke all on function public.sat07_ticket(uuid,text),satisfaction.sat07_allowed(text,text,text),
     public.sat05_progress(uuid,text,text),public.sat06_evidence(uuid,uuid,integer,uuid) from service_role;
 end if;
end $$;
notify pgrst,'reload schema';
commit;
