-- SAT-M01 PR 1: dois modelos de formulário. Somente incrementos; nenhum dado existente muda de valor.
begin;

-- O Modelo 02 nasce indisponível. A PR 2 o libera junto com a interface.
create table satisfaction.form_models (
  code text primary key,
  available boolean not null
);
insert into satisfaction.form_models (code, available) values ('modelo_01', true), ('modelo_02', false);
alter table satisfaction.form_models enable row level security;
revoke all on table satisfaction.form_models from public, anon, authenticated;
do $$
begin
  if to_regrole('service_role') is not null then
    revoke all on table satisfaction.form_models from service_role;
  end if;
end $$;

alter table satisfaction.researches
  add column form_model text not null default 'modelo_01' references satisfaction.form_models(code);

alter table satisfaction.indicators
  add column model text not null default 'modelo_01' references satisfaction.form_models(code),
  drop constraint indicators_ordinal_key,
  drop constraint indicators_ordinal_check,
  add constraint indicators_ordinal_check check (ordinal between 1 and 10),
  add constraint indicators_model_ordinal_key unique (model, ordinal);
insert into satisfaction.indicators (code, ordinal, model) values
  ('m02_variedade', 1, 'modelo_02'),
  ('m02_pontualidade', 2, 'modelo_02'),
  ('m02_integridade', 3, 'modelo_02'),
  ('m02_apresentacao', 4, 'modelo_02'),
  ('m02_temperatura', 5, 'modelo_02'),
  ('m02_sabor_aroma', 6, 'modelo_02'),
  ('m02_higiene_alimentos', 7, 'modelo_02'),
  ('m02_apresentacao_equipe', 8, 'modelo_02'),
  ('m02_cordialidade', 9, 'modelo_02'),
  ('m02_higiene_utensilios', 10, 'modelo_02');

-- O modelo só muda com a pesquisa vazia: sem formulários, lotes ou importação aberta.
-- A linha da pesquisa fica bloqueada pelo próprio UPDATE, na mesma ordem das entradas.
create function satisfaction.check_form_model() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op = 'UPDATE' and new.form_model = old.form_model then return new; end if;
  if not exists (select from satisfaction.form_models m where m.code = new.form_model and m.available) then
    raise exception 'Modelo de formulário indisponível' using errcode='22023';
  end if;
  if tg_op = 'UPDATE' and (
    exists (select from satisfaction.forms f where f.research_id = new.id)
    or exists (select from satisfaction.batches b where b.research_id = new.id)
    or exists (select from satisfaction_control.operations o where o.research_id = new.id
      and o.closed_at is null and o.expires_at > pg_catalog.clock_timestamp())
  ) then
    raise exception 'O modelo não pode mudar após a entrada de formulários' using errcode='PT409';
  end if;
  return new;
end;
$$;
revoke all on function satisfaction.check_form_model() from public, anon, authenticated;
create trigger satm01_form_model before insert or update of form_model on satisfaction.researches
  for each row execute function satisfaction.check_form_model();

-- SAT-07 compara o hash do estado publicado, que inclui a linha inteira da pesquisa. No
-- Modelo 01 a coluna nova fica fora dele, e os recibos anteriores continuam valendo sem
-- recálculo. Qualquer outro modelo entra no hash e aparece como divergência.
create or replace function satisfaction_history.snapshot(target uuid) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
 select jsonb_object_agg(kind,digest) from (
  select kind,encode(sha256(convert_to(string_agg(encode(sha256(convert_to(v::text,'UTF8')),'hex'),'' order by v::text collate "C"),'UTF8')),'hex') digest from (
   select 'researches' as kind,case when x.form_model='modelo_01' then to_jsonb(x)-'form_model' else to_jsonb(x) end as v
   from satisfaction.researches x where id=target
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

create or replace function satisfaction.check_form_answers() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  ids uuid[];
  form uuid;
  v_model text;
begin
  if tg_table_name = 'forms' then
    ids := array[new.id];
  elsif tg_op = 'DELETE' then
    ids := array[old.form_id];
  elsif tg_op = 'UPDATE' then
    ids := array[old.form_id, new.form_id];
  else
    ids := array[new.form_id];
  end if;
  foreach form in array ids loop
    select r.form_model into v_model from satisfaction.forms f
      join satisfaction.researches r on r.id = f.research_id where f.id = form;
    -- O conjunto precisa ser exatamente o catálogo do modelo, não só ter o mesmo tamanho.
    if found and (
      exists (select from satisfaction.indicators i where i.model = v_model
        and not exists (select from satisfaction.answers a where a.form_id = form and a.indicator = i.code))
      or exists (select from satisfaction.answers a join satisfaction.indicators i on i.code = a.indicator
        where a.form_id = form and i.model <> v_model)
    ) then
      raise exception 'O formulário exige os indicadores do modelo da pesquisa' using errcode='23514';
    end if;
  end loop;
  return null;
end;
$$;

grant select (form_model), insert (form_model), update (form_model)
  on satisfaction.researches to satisfaction_domain_executor;
grant select (form_model) on satisfaction.researches to satisfaction_work_executor, satisfaction_human_ingest_executor;
grant select (model) on satisfaction.indicators to satisfaction_human_ingest_executor;
grant select (code, model) on satisfaction.indicators to satisfaction_work_executor;
create policy satm01_worker_indicators on satisfaction.indicators for select to satisfaction_work_executor using (true);

-- Recriar claim() apagaria os vínculos concedidos a cada consumidor. Guardar e restaurar.
create temporary table satm01_claim_grants on commit drop as
  select a.grantee::regrole::text as role_name
  from pg_catalog.pg_proc p cross join lateral pg_catalog.aclexplode(p.proacl) a
  where p.oid = 'satisfaction_work.claim()'::regprocedure and a.privilege_type = 'EXECUTE'
    and a.grantee <> 0 and a.grantee <> p.proowner;
grant select on satm01_claim_grants to satisfaction_work_executor;

grant satisfaction_domain_executor, satisfaction_work_executor, satisfaction_human_ingest_executor
  to postgres with inherit false, set true;
grant create on schema public to satisfaction_domain_executor, satisfaction_human_ingest_executor;
grant create on schema satisfaction_work to satisfaction_work_executor;

set local role satisfaction_domain_executor;
create or replace function public.sat04_create_manual(p_research uuid, p_answers jsonb, p_comment text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  target uuid;
  v_model text;
begin
  perform satisfaction.lock_research(p_research, 'satisfaction.form.create');
  select r.form_model into strict v_model from satisfaction.researches r where r.id = p_research;
  if jsonb_typeof(p_answers) is distinct from 'object' then
    raise exception 'Informe as opções por indicador' using errcode='22023';
  end if;
  if exists (
    select from jsonb_object_keys(p_answers) k
    where not exists (select from satisfaction.indicators i where i.code = k and i.model = v_model)
  ) then
    raise exception 'Indicador desconhecido' using errcode='22023';
  end if;
  insert into satisfaction.forms (research_id) values (p_research) returning id into target;
  insert into satisfaction.answers (form_id, research_id, indicator, state, final_option)
  select target, p_research, i.code,
    case when p_answers->>i.code is null then 'blank' else 'valid' end::satisfaction.answer_state,
    (p_answers->>i.code)::satisfaction.vote_option from satisfaction.indicators i
    where i.model = v_model;
  if nullif(btrim(p_comment), '') is not null then
    perform satisfaction.write_comment(target, p_research, 0, 'transcribed', p_comment, false);
  end if;
  return target;
end;
$$;

drop function public.sat04_save_research(text,date,uuid,uuid,bigint);
create function public.sat04_save_research(
  p_name text, p_competence date, p_unit uuid default null,
  p_research uuid default null, p_version bigint default null, p_model text default null
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  clean_name text := satisfaction.normalize_name(satisfaction.compact_spaces(p_name), false);
  previous record;
  target uuid;
  current_version bigint;
begin
  if p_research is null then
    if p_unit is null or p_version is not null or
       not satisfaction.allowed('satisfaction.research.read', p_unit) or
       not satisfaction.allowed('satisfaction.research.manage', p_unit) then
      raise exception 'Operação indisponível no escopo' using errcode='42501';
    end if;
    insert into satisfaction.researches (unit_id, name, competence, form_model)
    values (p_unit, clean_name, p_competence, coalesce(p_model, 'modelo_01')) returning id, version into target, current_version;
  else
    if p_unit is not null then
      raise exception 'A unidade da pesquisa é imutável' using errcode='22023';
    end if;
    perform satisfaction.lock_research(p_research, 'satisfaction.research.manage');
    select r.name, r.competence, r.version into strict previous
    from satisfaction.researches r where r.id = p_research;
    perform satisfaction.check_version(p_version, previous.version);
    update satisfaction.researches r
    set name = clean_name, competence = p_competence,
      form_model = coalesce(p_model, r.form_model), version = r.version + 1, updated_at = clock_timestamp()
    where r.id = p_research returning r.id, r.version into strict target, current_version;
  end if;
  insert into satisfaction.research_events (research_id, action, version, details)
  values (target, case when p_research is null then 'create' else 'edit' end, current_version,
    jsonb_strip_nulls(jsonb_build_object('name', clean_name, 'competence', p_competence, 'model', p_model)));
  return target;
end;
$$;

drop function public.sat04_researches(uuid,uuid,date,uuid);
create function public.sat04_researches(
  p_unit uuid default null, p_research uuid default null, p_competence date default null,
  p_after uuid default null
) returns table (
  id uuid, unit_id uuid, name text, competence date, version bigint,
  created_at timestamptz, updated_at timestamptz, closed_at timestamptz, form_model text
)
language sql stable security definer set search_path='' as $$
  select r.id, r.unit_id, r.name, r.competence, r.version, r.created_at, r.updated_at, r.closed_at, r.form_model
  from satisfaction.researches r
  where (p_unit is null or r.unit_id = p_unit)
    and (p_research is null or r.id = p_research)
    and (p_competence is null or r.competence = date_trunc('month', p_competence::timestamp)::date)
    and (p_after is null or r.id > p_after)
  order by r.id limit 100;
$$;

drop function public.sat06_overview(uuid,uuid,date,uuid);
create function public.sat06_overview(p_unit uuid default null, p_research uuid default null,
  p_competence date default null, p_after uuid default null)
returns table(id uuid, unit_id uuid, name text, competence date, version bigint,
  created_at timestamptz, updated_at timestamptz, closed_at timestamptz,
  forms bigint, manual bigint, imported bigint, recovered bigint,
  comments_pending bigint, comments_registered bigint, batches bigint,
  batches_incomplete bigint, batches_unconfirmed bigint, imports bigint, recovery bigint,
  valid bigint, favorable bigint, pending bigint, blank bigint, invalid bigint, excluded bigint,
  provisional boolean, has_more boolean, form_model text)
-- Evita reavaliação de subplanos RLS em laços aninhados. Ajustes locais à RPC.
language sql stable security definer set enable_nestloop = off set jit = off set search_path = '' as $$
  with candidates as materialized (
    select r.id, r.unit_id, r.name, r.competence, r.version, r.created_at, r.updated_at, r.closed_at, r.form_model
    from satisfaction.researches r
    where (select private.sat06_human_application())
      and (p_after is null or r.id > p_after)
      and (p_unit is null or r.unit_id = p_unit)
      and (p_research is null or r.id = p_research)
      and (p_competence is null or r.competence = date_trunc('month', p_competence::timestamp)::date)
    order by r.id limit 101
  ), scope as materialized (
    select * from candidates order by id limit 100
  ), published as materialized (
    select f.id, f.research_id, f.batch_id, f.recovery_state, f.comment_state
    from satisfaction.form_scope f join scope r on r.id = f.research_id where f.published
  ), forms as (
    select research_id, count(*) as total, count(*) filter (where batch_id is null) as manual,
      count(*) filter (where recovery_state = 'recovered') as recovered,
      count(*) filter (where comment_state = 'pending') as pending,
      count(*) filter (where comment_state = 'transcribed') as registered
    from published group by research_id
  ), votes as (
    select f.research_id, count(*) filter (where a.state = 'valid') as valid,
      count(*) filter (where a.state = 'valid' and a.final_option in ('muito_satisfeito','satisfeito')) as favorable,
      count(*) filter (where a.state = 'pending') as pending,
      count(*) filter (where a.state = 'blank') as blank,
      count(*) filter (where a.state = 'invalid') as invalid,
      count(*) filter (where a.state = 'excluded') as excluded
    from published f join satisfaction.answers a on a.form_id = f.id group by f.research_id
  ), quality as (
    select b.research_id, count(*) as total,
      count(*) filter (where not b.is_empty and b.incomplete) as incomplete,
      count(*) filter (where not b.is_empty and b.unconfirmed) as unconfirmed,
      count(*) filter (where not b.is_empty and (b.incomplete or b.unconfirmed)) as imports
    from satisfaction.batch_quality b join scope r on r.id = b.research_id group by b.research_id
  ), recovery as (
    select p.research_id, count(*) as total
    from satisfaction.pages p join scope r on r.id = p.research_id
    where p.disposition is null and p.recovery_state is distinct from 'recovered' and p.status <> 'recognized'
    group by p.research_id
  )
  select r.id, r.unit_id, r.name, r.competence, r.version, r.created_at, r.updated_at, r.closed_at,
    coalesce(f.total,0), coalesce(f.manual,0), coalesce(f.total-f.manual,0), coalesce(f.recovered,0),
    coalesce(f.pending,0), coalesce(f.registered,0), coalesce(q.total,0), coalesce(q.incomplete,0),
    coalesce(q.unconfirmed,0), coalesce(q.imports,0), coalesce(p.total,0),
    coalesce(v.valid,0), coalesce(v.favorable,0), coalesce(v.pending,0),
    coalesce(v.blank,0), coalesce(v.invalid,0), coalesce(v.excluded,0),
    coalesce(q.imports,0) + coalesce(f.pending,0) + coalesce(v.pending,0) > 0,
    exists (select from candidates offset 100) or r.id < (select max_id.id from scope max_id order by id desc limit 1),
    r.form_model
  from scope r left join forms f on f.research_id = r.id left join votes v on v.research_id = r.id
  left join quality q on q.research_id = r.id left join recovery p on p.research_id = r.id
  order by r.id
$$;

revoke all on function public.sat04_save_research(text,date,uuid,uuid,bigint,text) from public, anon, authenticated;
grant execute on function public.sat04_save_research(text,date,uuid,uuid,bigint,text) to authenticated;
revoke all on function public.sat04_researches(uuid,uuid,date,uuid) from public, anon, authenticated;
grant execute on function public.sat04_researches(uuid,uuid,date,uuid) to authenticated;
revoke all on function public.sat06_overview(uuid,uuid,date,uuid) from public, anon, authenticated;
grant execute on function public.sat06_overview(uuid,uuid,date,uuid) to authenticated;
do $$
begin
  if to_regrole('service_role') is not null then
    revoke all on function public.sat04_save_research(text,date,uuid,uuid,bigint,text),
      public.sat04_researches(uuid,uuid,date,uuid),
      public.sat06_overview(uuid,uuid,date,uuid) from service_role;
  end if;
end $$;
reset role;

set local role satisfaction_work_executor;
drop function satisfaction_work.claim();
create function satisfaction_work.claim()
returns table(attempt_id uuid, fence bigint, object_key text, sha256 bytea, byte_size integer,
  page_number integer, page_count integer, proof uuid, expires_at timestamptz, form_model text)
language plpgsql security definer set search_path = '' as $$
declare
  v_consumer satisfaction_control.consumers%rowtype;
  v_job satisfaction_control.jobs%rowtype;
  v_attempt satisfaction_control.attempts%rowtype;
  v_file satisfaction_control.files%rowtype;
  v_job_id uuid;
  v_clock timestamptz;
begin
  if not satisfaction_control.runtime_enabled() then return; end if;
  select * into v_consumer from satisfaction_control.consumers where role_oid = (session_user::regrole)::oid
    and sql_role = session_user and enabled;
  if not found then return; end if;
  select j.id into v_job_id from satisfaction_control.jobs j join satisfaction.researches r on r.id = j.research_id
    where r.unit_id = v_consumer.unit_id
      and (j.state = 'queued' or j.state = 'leased' and exists (select 1 from satisfaction_control.attempts a
        where a.job_id = j.id and a.fence = j.fence and (a.state <> 'leased' or a.expires_at <= pg_catalog.clock_timestamp())))
    order by j.accepted_at,j.id limit 1 for update of r skip locked;
  if not found then return; end if;
  select * into strict v_job from satisfaction_control.jobs where id = v_job_id;
  perform 1 from satisfaction.batches where id = v_job.batch_id for update;
  if v_job.page_number is not null then
    perform 1 from satisfaction.pages p where p.document_id = v_job.document_id and p.page_number = v_job.page_number for update;
  end if;
  select * into v_consumer from satisfaction_control.consumers where role_oid = (session_user::regrole)::oid
    and sql_role = session_user and enabled for update;
  if not found or not private.bound_technical_session_live(v_consumer.user_id,v_consumer.session_id,true) then return; end if;
  select * into v_job from satisfaction_control.jobs where id = v_job_id for update skip locked;
  if not found or v_job.state not in ('queued','leased') then return; end if;
  v_clock := pg_catalog.clock_timestamp();
  if exists (select 1 from satisfaction_control.attempts a where a.job_id = v_job.id
      and a.fence = v_job.fence and a.state = 'leased' and a.expires_at > v_clock)
      or exists (select 1 from satisfaction_control.attempts a where a.consumer_id = v_consumer.user_id
        and a.state = 'leased' and a.expires_at > v_clock)
      or (select count(*) from satisfaction_control.attempts a where a.consumer_id = v_consumer.user_id
        and a.started_at > v_clock - interval '10 minutes') >= 60 then return; end if;
  if not private.sat05_lock_job_authority(coalesce(v_job.resumed_by,v_job.accepted_by),v_consumer.unit_id,
    v_job.permission_key,v_job.origin_generation) then
    update satisfaction_control.jobs set state = 'suspended', version = version+1, fence = satisfaction_control.jobs.fence+1
      where id = v_job.id;
    return;
  end if;
  if v_job.attempt_count >= 3 then
    update satisfaction_control.attempts a set state = 'expired'
      where a.job_id = v_job.id and a.fence = v_job.fence and a.state = 'leased';
    update satisfaction_control.jobs j set state = 'failed', version = j.version+1, fence = j.fence+1
      where j.id = v_job.id;
    return;
  end if;
  select * into v_file from satisfaction_control.files where id = v_job.document_id and state = 'confirmed';
  if not found then raise exception 'Original confirmado indisponível' using errcode = 'PT409'; end if;
  update satisfaction_control.attempts a set state = 'expired' where a.state = 'leased' and a.expires_at <= v_clock
    and (a.consumer_id = v_consumer.user_id or a.job_id = v_job.id);
  update satisfaction_control.jobs j set state = 'leased', version = j.version+1, fence = j.fence+1, attempt_count = j.attempt_count+1
    where j.id = v_job.id returning j.* into v_job;
  insert into satisfaction_control.attempts as a (job_id,ordinal,consumer_id,role_oid,session_id,generation,job_version,fence,expires_at)
    values (v_job.id,v_job.attempt_count,v_consumer.user_id,v_consumer.role_oid,v_consumer.session_id,v_consumer.generation,
      v_job.version,v_job.fence,v_clock + interval '120 seconds') returning a.* into v_attempt;
  return query select v_attempt.id,v_attempt.fence,v_job.document_id::text || '.pdf',v_file.sha256,v_file.bytes,
    v_job.page_number,v_file.pages,v_attempt.transfer_proof,v_attempt.expires_at,
    (select r.form_model from satisfaction.researches r where r.id = v_job.research_id);
end
$$;
revoke all on function satisfaction_work.claim() from public, anon, authenticated;
do $$
declare grantee record;
begin
  for grantee in select role_name from satm01_claim_grants loop
    execute pg_catalog.format('grant execute on function satisfaction_work.claim() to %s', grantee.role_name);
  end loop;
end $$;

create or replace function satisfaction_work.complete(p_attempt uuid,p_fence bigint,p_result jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_attempt satisfaction_control.attempts%rowtype := satisfaction_control.lock_attempt(p_attempt,p_fence);
  v_job satisfaction_control.jobs%rowtype;
  v_evidence satisfaction_control.evidence%rowtype;
  v_page record;
  v_entry jsonb;
  v_rows jsonb;
  v_row jsonb;
  v_receipt jsonb;
  v_result bytea;
  v_form uuid;
  v_replace_placeholder boolean;
  v_new_form boolean;
  v_decision record;
  v_number integer;
  v_version integer;
  v_expected integer;
  v_status satisfaction.page_status;
  v_state satisfaction.answer_state;
  v_option satisfaction.vote_option;
  v_algorithm text;
  v_model text;
  v_total integer;
  v_reason text;
  v_raster bytea;
begin
  if p_result is null or pg_catalog.octet_length(p_result::text) > 16777216
      or pg_catalog.jsonb_typeof(p_result->'pages') is distinct from 'array'
      or pg_catalog.jsonb_typeof(p_result->'evidence') is distinct from 'array' then
    raise exception 'Resultado OMR inválido' using errcode = '22023';
  end if;
  v_result := pg_catalog.sha256(pg_catalog.convert_to(p_result::text,'UTF8'));
  if v_attempt.id is null then
    return satisfaction_control.runtime_enabled() and exists (
      select 1 from satisfaction_control.attempts a join satisfaction_control.consumers c on c.user_id = a.consumer_id
      where a.id = p_attempt and a.fence = p_fence and a.state = 'complete' and a.result_sha256 = v_result
        and a.role_oid = (session_user::regrole)::oid and c.enabled and c.generation = a.generation
        and c.session_id = a.session_id and private.bound_technical_session_live(c.user_id,c.session_id,false)
    );
  end if;
  select * into strict v_job from satisfaction_control.jobs where id = v_attempt.job_id;
  -- O lock da pesquisa já serializa operações humanas e técnicas do mesmo lote.
  perform 1 from satisfaction.pages p where p.document_id = v_job.document_id
    and (v_job.page_number is null or p.page_number = v_job.page_number) order by p.page_number for update;
  select r.form_model into strict v_model from satisfaction.researches r where r.id = v_job.research_id;
  v_algorithm := case v_model when 'modelo_02' then 'omr-m02-1.0' else 'omr-2.5.0-hibrido-rc.2' end;
  select count(*) into v_total from satisfaction.indicators i where i.model = v_model;
  select count(*) into v_expected from satisfaction.pages p where p.document_id = v_job.document_id
    and (v_job.page_number is null or p.page_number = v_job.page_number);
  if v_expected not between 1 and 1000 or pg_catalog.jsonb_array_length(p_result->'pages') <> v_expected
      or (select count(distinct entry->>'page') from pg_catalog.jsonb_array_elements(p_result->'pages') entry) <> v_expected
      or pg_catalog.jsonb_array_length(p_result->'evidence') <> (select count(*) from satisfaction_control.evidence where attempt_id = v_attempt.id)
      or (select count(distinct receipt->>'id') from pg_catalog.jsonb_array_elements(p_result->'evidence') receipt)
        <> pg_catalog.jsonb_array_length(p_result->'evidence') then
    raise exception 'Resultado OMR incompleto' using errcode = '22023';
  end if;
  for v_receipt in select value from pg_catalog.jsonb_array_elements(p_result->'evidence') loop
    select * into v_evidence from satisfaction_control.evidence where id = (v_receipt->>'id')::uuid and attempt_id = v_attempt.id;
    if not found or v_evidence.bytes is distinct from (v_receipt->>'bytes')::integer
        or v_evidence.sha256 is distinct from pg_catalog.decode(v_receipt->>'sha256','hex') or not exists (
          select 1 from satisfaction_control.transfer_debits d where d.id = (v_receipt->>'transfer_id')::uuid
            and d.attempt_id = v_attempt.id and d.fence = p_fence and d.method = 'GET' and d.finished_at is not null
            and d.finished_at <= d.expires_at and d.bucket = 'satisfaction-evidence' and d.object_key = v_evidence.id::text || '.png'
        ) or not exists (
          select 1 from storage.objects o where o.bucket_id = 'satisfaction-evidence' and o.name = v_evidence.id::text || '.png'
            and o.id = (v_receipt->>'object_id')::uuid and o.version = v_receipt->>'version'
        ) then raise exception 'Evidência sem verificação correspondente' using errcode = 'PT409'; end if;
    update satisfaction_control.evidence
    set object_id = (v_receipt->>'object_id')::uuid, object_version = v_receipt->>'version', verified_at = pg_catalog.clock_timestamp()
    where id = v_evidence.id;
  end loop;
  for v_entry in select value from pg_catalog.jsonb_array_elements(p_result->'pages') loop
    v_number := (v_entry->>'page')::integer;
    v_status := (v_entry->>'status')::satisfaction.page_status;
    v_reason := v_entry->>'reason';
    v_rows := v_entry->'rows';
    v_raster := pg_catalog.decode(v_entry->>'raster_sha256','hex');
    select p.disposition,p.recovery_version,p.recovery_state into v_page from satisfaction.pages p where p.document_id = v_job.document_id
      and p.page_number = v_number and (v_job.page_number is null or p.page_number = v_job.page_number);
    if not found or v_entry->>'algorithm' is distinct from v_algorithm or v_status is null or v_status = 'queued'
        or coalesce(pg_catalog.length(v_reason),0) > 80
        or (v_raster is not null and pg_catalog.octet_length(v_raster) <> 32)
        or (v_status = 'recognized' and (v_raster is null or pg_catalog.jsonb_typeof(v_rows) is distinct from 'array')) then
      raise exception 'Página OMR inválida' using errcode = '22023';
    end if;
    if v_status = 'recognized' and (pg_catalog.jsonb_array_length(v_rows) <> v_total
        or (select count(distinct entry->>'indicator') from pg_catalog.jsonb_array_elements(v_rows) entry) <> v_total
        or exists (select from pg_catalog.jsonb_array_elements(v_rows) entry where not exists (
          select from satisfaction.indicators i where i.code = entry->>'indicator' and i.model = v_model))) then
      raise exception 'Leituras OMR incompletas' using errcode = '22023';
    end if;
    select coalesce(max(a.attempt),0)+1 into v_version from satisfaction.page_attempts a
      where a.document_id = v_job.document_id and a.page_number = v_number;
    insert into satisfaction.page_attempts(document_id,page_number,attempt,status,algorithm_version,reason_code,evidence)
    values (v_job.document_id,v_number,v_version,v_status,v_algorithm,v_reason,
      pg_catalog.jsonb_build_object('execution_attempt',v_attempt.id,'rows',coalesce(v_rows,'[]'::jsonb)));
    select id into v_form from satisfaction.forms where document_id = v_job.document_id and page_number = v_number;
    -- Uma releitura obsoleta só acrescenta o registro da tentativa.
    if v_page.disposition is not null
        or v_page.recovery_version <> coalesce(v_job.expected_page_version,0) then continue; end if;

    v_replace_placeholder := false;
    if v_form is not null and v_job.page_number is not null and v_page.recovery_state in ('rescan','pending') then
      -- A primeira recuperação criou este formulário. O desfazer conservou
      -- seu ID e deixou os oito votos excluídos nas versões registradas.
      select d.action,d.version,d.details into v_decision from satisfaction.page_decisions d
      where d.document_id = v_job.document_id and d.page_number = v_number and d.action in ('save','undo')
      order by d.version desc limit 1;
      if found and v_decision.action = 'undo' then
        v_replace_placeholder := (
          select s.details->'previous_answers' = 'null'::jsonb
          from satisfaction.page_decisions s
          where s.document_id = v_job.document_id and s.page_number = v_number
            and s.action = 'save' and s.version < v_decision.version
          order by s.version desc limit 1
        ) is true and (
          select count(*) = v_total and bool_and(a.state = 'excluded') and
            jsonb_object_agg(a.indicator,a.version) = v_decision.details->'answer_versions'
          from satisfaction.answers a where a.form_id = v_form
        ) is true;
      end if;
    end if;

    if v_form is null or v_replace_placeholder then
      update satisfaction.pages set status = v_status, raster_sha256 = v_raster, reason_code = v_reason,
        comment_possible = coalesce(v_entry->>'comment_status' = 'possible', false),
        recovery_state = case when v_status = 'recognized' then null else 'pending' end
      where document_id = v_job.document_id and page_number = v_number;
    elsif v_page.recovery_state = 'rescan' then
      update satisfaction.pages set recovery_state = 'pending'
      where document_id = v_job.document_id and page_number = v_number;
    end if;
    if v_status <> 'recognized' then continue; end if;
    v_new_form := v_form is null;
    if v_new_form then
      insert into satisfaction.forms(research_id,batch_id,document_id,page_number,created_by)
      values (v_job.research_id,v_job.batch_id,v_job.document_id,v_number,null) returning id into v_form;
    end if;
    for v_row in select value from pg_catalog.jsonb_array_elements(v_rows) loop
      v_state := (v_row->>'state')::satisfaction.answer_state;
      v_option := case when v_state = 'valid' then (v_row->>'suggested')::satisfaction.vote_option end;
      if v_new_form then
        insert into satisfaction.answers(form_id,research_id,indicator,state,final_option)
          values (v_form,v_job.research_id,v_row->>'indicator',v_state,v_option);
      elsif v_replace_placeholder then
        update satisfaction.answers set state = v_state, final_option = v_option, version = version+1
        where form_id = v_form and indicator = v_row->>'indicator';
        if not found then raise exception 'Indicador da releitura indisponível' using errcode = '22023'; end if;
      end if;
      insert into satisfaction.answer_readings(form_id,indicator,document_id,page_number,attempt,automatic_state,
        automatic_option,suggested_option,confirmed_marks,rule,reason_code)
      values (v_form,v_row->>'indicator',v_job.document_id,v_number,v_version,v_state,v_option,
        (v_row->>'suggested')::satisfaction.vote_option,
        array(select value::satisfaction.vote_option from pg_catalog.jsonb_array_elements_text(coalesce(v_row->'confirmed','[]'::jsonb))),
        v_row->>'rule',v_row->>'reason_code');
    end loop;
  end loop;
  update satisfaction_control.attempts set state = 'complete',result_sha256 = v_result where id = v_attempt.id;
  update satisfaction_control.jobs set state = 'complete',version = version+1 where id = v_job.id;
  return true;
end
$$;

reset role;
set local role satisfaction_human_ingest_executor;
create or replace function public.sat05_decide_page(p_document uuid,p_page integer,p_version bigint,p_request uuid,p_action text,
  p_reason text default null,p_answers jsonb default null,p_answer_versions jsonb default null)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  v_comment satisfaction.comment_revisions%rowtype;
  v_previous_comment bigint;
  v_comment_version bigint;
  v_saved jsonb;
  v_marks jsonb;
  v_options satisfaction.vote_option[];
  v_choice text;
  v_text text;
  v_actor uuid := satisfaction_control.human_actor_id();
  v_page satisfaction.pages%rowtype;
  v_decision satisfaction.page_decisions%rowtype;
  v_unit uuid;
  v_model text;
  v_total integer;
  v_closed timestamptz;
  v_form uuid;
  v_prior jsonb;
  v_prior_versions jsonb;
  v_new_answers jsonb;
  v_old_answers jsonb;
  v_old_versions jsonb;
  v_after_versions jsonb;
  v_pair record;
  v_vote satisfaction.vote_option;
  v_state satisfaction.answer_state;
  v_previous record;
  v_reason text := nullif(pg_catalog.btrim(p_reason),'');
  v_request_hash text := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(p_action,p_version,v_reason,p_answers,p_answer_versions)::text,'UTF8')),'hex');
begin
  if not satisfaction_control.runtime_enabled()
      or private.identity_application_generation(v_actor,satisfaction_control.human_session_id()) is null then
    raise exception 'Operação indisponível' using errcode = '42501';
  end if;
  if p_request is null or p_action is null or p_action not in ('save','undo','pending','rescan','reference','disregard','restore')
      or pg_catalog.length(v_reason) > 500 or p_action in ('undo','rescan','reference','disregard','restore') and v_reason is null then
    raise exception 'Decisão inválida' using errcode = '22023';
  end if;
  if p_action = 'rescan' then perform private.sat05_lock_authority(); end if;
  select * into v_page from satisfaction.pages where document_id = p_document and page_number = p_page;
  if not found then raise exception 'Página indisponível' using errcode = '42501'; end if;
  select unit_id,closed_at,form_model into v_unit,v_closed,v_model from satisfaction.researches where id = v_page.research_id for update;
  if not found or not private.has_unit_permission('satisfaction.page.recover',v_unit) then
    raise exception 'Página indisponível' using errcode = '42501';
  end if;
  perform 1 from satisfaction.batches where id = v_page.batch_id for update;
  select * into strict v_page from satisfaction.pages where document_id = p_document and page_number = p_page for update;
  select * into v_decision from satisfaction.page_decisions where document_id = p_document and page_number = p_page and request_id = p_request;
  if found then
    if v_decision.actor_id <> v_actor or v_decision.details->>'request_sha256' is distinct from v_request_hash then
      raise exception 'Decisão divergente' using errcode = 'PT409';
    end if;
    return v_decision.version;
  end if;
  if v_closed is not null or v_page.recovery_version is distinct from p_version or not private.sat05_unit_active(v_unit,true) then
    raise exception 'Página ou pesquisa indisponível para a transição' using errcode = 'PT409';
  end if;
  if (p_action in ('save','undo','pending','rescan') and v_page.disposition is not null)
      or (p_action = 'pending' and v_page.recovery_state = 'recovered') then
    raise exception 'Página indisponível para recuperação' using errcode = 'PT409';
  end if;
  if p_action in ('save','undo') then
    select id into v_form from satisfaction.forms where document_id = p_document and page_number = p_page;
    if v_form is not null then
      select pg_catalog.jsonb_object_agg(a.indicator, pg_catalog.jsonb_build_object('state',a.state,'option',a.final_option)),
        pg_catalog.jsonb_object_agg(a.indicator,a.version) into v_old_answers,v_old_versions
      from satisfaction.answers a where a.form_id = v_form;
    end if;
    select * into v_comment from satisfaction.comment_revisions where form_id=v_form order by version desc limit 1;
    v_comment_version := coalesce(v_comment.version,0);
    v_previous_comment := v_comment_version;
    if p_action = 'undo' then
      select details into v_saved from satisfaction.page_decisions
        where document_id=p_document and page_number=p_page and action='save' order by version desc limit 1;
      if v_saved->>'comment_version' is not null and (v_saved->>'comment_version')::bigint <> v_comment_version then
        raise exception 'Comentário revisado após a recuperação' using errcode='PT409';
      end if;
      if v_page.recovery_state is distinct from 'recovered' then raise exception 'Recuperação indisponível' using errcode = 'PT409'; end if;
      select d.details->'previous_answers',d.details->'answer_versions' into v_prior,v_prior_versions
      from satisfaction.page_decisions d where d.document_id = p_document and d.page_number = p_page and d.action = 'save'
      order by d.version desc limit 1;
      if not found or v_prior_versions is distinct from v_old_versions then
        raise exception 'Respostas revisadas após a recuperação' using errcode = 'PT409';
      end if;
      v_new_answers := nullif(v_prior,'null'::jsonb);
      if v_new_answers is null then
        select pg_catalog.jsonb_object_agg(i.code,pg_catalog.jsonb_build_object('state','excluded','option',null))
          into v_new_answers from satisfaction.indicators i where i.model = v_model;
      end if;
    else
      if v_page.status = 'recognized' and v_page.recovery_state is distinct from 'recovered' then
        raise exception 'Página disponível na revisão de votos' using errcode = 'PT409';
      end if;
      if v_form is not null and v_old_versions is distinct from p_answer_versions then
        raise exception 'Versões das respostas desatualizadas' using errcode = 'PT409';
      end if;
      -- O formato SAT-05 continua aceito para decisões somente de respostas.
      if p_answers ? 'marks' then
        v_choice := p_answers->>'comment';
        v_text := nullif(btrim(p_answers->>'text'),'');
        if v_choice is null or v_choice not in ('none','later','transcribe')
          or (v_choice='transcribe') <> (v_text is not null)
          or coalesce(jsonb_typeof(p_answers->'text'),'null') not in ('string','null')
          or length(v_text)>8000 or jsonb_typeof(p_answers->'marks') is distinct from 'object' then
          raise exception 'Recuperação inválida' using errcode='22023';
        end if;
        if p_answers->'comment_version' is distinct from to_jsonb(v_comment_version) then
          raise exception 'Comentário desatualizado' using errcode='PT409';
        end if;
        v_marks := '{}';
        v_new_answers := '{}';
        for v_pair in select * from jsonb_each(p_answers->'marks') loop
          if jsonb_typeof(v_pair.value)<>'array' then raise exception 'Marcas inválidas' using errcode='22023'; end if;
          -- A ordem do enum é a prioridade de OPTIONS no legado aee5f9b.
          select array_agg(distinct x::satisfaction.vote_option order by x::satisfaction.vote_option)
            into v_options from jsonb_array_elements_text(v_pair.value) x;
          if array_position(v_options,null) is not null or coalesce(cardinality(v_options),0)<>jsonb_array_length(v_pair.value) then
            raise exception 'Marcas inválidas' using errcode='22023';
          end if;
          v_marks := v_marks || jsonb_build_object(v_pair.key,coalesce(to_jsonb(v_options),'[]'::jsonb));
          v_new_answers := v_new_answers || jsonb_build_object(v_pair.key,jsonb_build_object(
            'state',case when v_options is null then 'blank' else 'valid' end,'option',v_options[1]));
        end loop;
      else
        v_new_answers := p_answers;
      end if;
    end if;
    select count(*) into v_total from satisfaction.indicators i where i.model = v_model;
  if pg_catalog.jsonb_typeof(v_new_answers) is distinct from 'object' or
       (select count(*) from pg_catalog.jsonb_object_keys(v_new_answers)) <> v_total or exists (
         select 1 from satisfaction.indicators i where i.model = v_model and not v_new_answers ? i.code
       ) then raise exception 'Informe os indicadores do modelo da pesquisa' using errcode = '22023'; end if;
    if v_form is null then
      insert into satisfaction.forms(research_id,batch_id,document_id,page_number,created_by)
      values (v_page.research_id,v_page.batch_id,p_document,p_page,null) returning id into v_form;
    end if;
    for v_pair in select key,value from pg_catalog.jsonb_each(v_new_answers) loop
      v_state := (v_pair.value->>'state')::satisfaction.answer_state;
      v_vote := (v_pair.value->>'option')::satisfaction.vote_option;
      if v_state is null or (v_state = 'valid') <> (v_vote is not null) then
        raise exception 'Resposta inválida' using errcode = '22023';
      end if;
      select a.state,a.final_option,a.version into v_previous from satisfaction.answers a where a.form_id = v_form and a.indicator = v_pair.key for update;
      if not found then
        insert into satisfaction.answers(form_id,research_id,indicator,state,final_option)
        values (v_form,v_page.research_id,v_pair.key,v_state,v_vote);
      elsif (v_previous.state,v_previous.final_option) is distinct from (v_state,v_vote) then
        update satisfaction.answers set state = v_state,final_option = v_vote,version = version+1
        where form_id = v_form and indicator = v_pair.key;
        insert into satisfaction.answer_revisions(form_id,indicator,research_id,version,previous_state,previous_option,state,final_option,justification)
        values (v_form,v_pair.key,v_page.research_id,v_previous.version+1,v_previous.state,v_previous.final_option,v_state,v_vote,v_reason);
      end if;
    end loop;
    if v_choice in ('later','transcribe') or (v_choice='none' and v_comment.version is not null)
       or (p_action='undo' and (v_saved->>'previous_comment_version')::bigint < v_comment_version) then
      if not private.has_unit_permission('satisfaction.comment.review',v_unit) then
        raise exception 'Comentário indisponível' using errcode='42501';
      end if;
      if p_action='undo' then
        select * into v_comment from satisfaction.comment_revisions where form_id=v_form
          and version=(v_saved->>'previous_comment_version')::bigint;
      end if;
      v_comment_version := v_comment_version+1;
      insert into satisfaction.comment_revisions(form_id,research_id,version,state,body,detected)
      values(v_form,v_page.research_id,v_comment_version,
        case when p_action='undo' then coalesce(v_comment.state,'removed')
             when v_choice='later' then 'pending' when v_choice='transcribe' then 'transcribed' else 'removed' end,
        case when p_action='undo' then v_comment.body else v_text end,
        coalesce(v_comment.detected,false) or coalesce(v_choice='later',false));
    end if;
    select pg_catalog.jsonb_object_agg(a.indicator,a.version) into v_after_versions from satisfaction.answers a where a.form_id = v_form;
  end if;
  update satisfaction.pages set recovery_version = recovery_version+1,
    recovery_state = case when p_action = 'save' then 'recovered' when p_action in ('undo','pending') then 'pending'
      when p_action = 'rescan' and recovery_state is distinct from 'recovered' then 'rescan' else recovery_state end,
    disposition = case when p_action = 'reference' then 'reference' when p_action = 'disregard' then 'disregarded'
      when p_action = 'restore' then null else disposition end
    where document_id = p_document and page_number = p_page returning recovery_version into v_page.recovery_version;
  if p_action = 'rescan' then
    if exists (select 1 from satisfaction_control.jobs where document_id = p_document and (page_number is null or page_number = p_page)
      and state in ('queued','leased','suspended')) then raise exception 'Trabalho anterior pendente' using errcode = 'PT409'; end if;
    insert into satisfaction_control.jobs(research_id,batch_id,document_id,page_number,expected_page_version,accepted_by,permission_key,request_id)
      values (v_page.research_id,v_page.batch_id,p_document,p_page,v_page.recovery_version,v_actor,'satisfaction.page.recover',p_request);
  end if;
  update satisfaction.batches set finalized_at = null,version = version+1,
    status = case when p_action = 'rescan' then 'queued'::satisfaction.batch_status else status end where id = v_page.batch_id;
  insert into satisfaction.page_decisions(document_id,page_number,version,request_id,action,justification,details)
    values (p_document,p_page,v_page.recovery_version,p_request,p_action,v_reason,
      pg_catalog.jsonb_build_object('request_sha256',v_request_hash,'previous_answers',v_old_answers,'answer_versions',v_after_versions,
        'marks',v_marks,'comment',v_choice,'previous_comment_version',v_previous_comment,'comment_version',v_comment_version));
  return v_page.recovery_version;
end
$$;

reset role;
revoke create on schema public from satisfaction_domain_executor, satisfaction_human_ingest_executor;
revoke create on schema satisfaction_work from satisfaction_work_executor;
revoke satisfaction_domain_executor, satisfaction_work_executor, satisfaction_human_ingest_executor from postgres;
notify pgrst, 'reload schema';
commit;
