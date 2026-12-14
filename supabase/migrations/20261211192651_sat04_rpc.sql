begin;

-- Roles pertencem ao cluster, inclusive quando a instalação é em um banco descartável.
do $$
declare executor_oid oid;
begin
  if to_regrole('satisfaction_domain_executor') is null then
    begin
      create role satisfaction_domain_executor nologin noinherit nobypassrls;
    exception when duplicate_object or unique_violation then
      null;
    end;
  end if;
  select oid into executor_oid from pg_roles
  where rolname = 'satisfaction_domain_executor'
    and not (rolcanlogin or rolinherit or rolbypassrls or rolsuper or rolcreaterole or rolcreatedb or rolreplication);
  if executor_oid is null or exists (
    select from pg_auth_members where member = executor_oid or (
      roleid = executor_oid and (member <> 'postgres'::regrole or inherit_option or set_option or not admin_option)
    )
  ) then
    raise exception 'Papel de execução SAT-04 com privilégios ou membros inesperados';
  end if;
end;
$$;

grant satisfaction_domain_executor to postgres with inherit false, set true;
grant usage on schema satisfaction, private to satisfaction_domain_executor;
grant execute on function private.identity_enabled(), private.has_unit_permission(text, uuid),
  satisfaction.compact_spaces(text), satisfaction.normalize_name(text, boolean),
  satisfaction.research_name_key(text) to satisfaction_domain_executor;

insert into core.permissions (key, domain, resource, action, description) values
  ('satisfaction.research.read', 'satisfaction', 'research', 'read', 'Consultar pesquisas, resultados e históricos.'),
  ('satisfaction.research.manage', 'satisfaction', 'research', 'manage', 'Criar, editar, concluir e reabrir pesquisas.'),
  ('satisfaction.form.create', 'satisfaction', 'form', 'create', 'Registrar formulários manuais.'),
  ('satisfaction.answer.review', 'satisfaction', 'answer', 'review', 'Revisar votos em formulários.'),
  ('satisfaction.comment.review', 'satisfaction', 'comment', 'review', 'Registrar e revisar comentários.'),
  ('satisfaction.batch.finalize', 'satisfaction', 'batch', 'finalize', 'Finalizar a conferência de lotes.');
insert into core.role_permissions (role_id, permission_key)
select r.id, p.key from core.roles r cross join core.permissions p
where r.key in ('satisfaction_manager', 'satisfaction_viewer')
  and p.key in (
    'satisfaction.research.read', 'satisfaction.research.manage', 'satisfaction.form.create',
    'satisfaction.answer.review', 'satisfaction.comment.review', 'satisfaction.batch.finalize'
  )
  and (r.key = 'satisfaction_manager' or p.key = 'satisfaction.research.read');

create function satisfaction.allowed(p_permission text, p_unit uuid) returns boolean
language sql stable set search_path='' as $$
  select private.identity_enabled() and private.has_unit_permission(p_permission, p_unit);
$$;

create function satisfaction.in_scope(p_permission text, p_research uuid) returns boolean
language sql stable set search_path='' as $$
  select exists (select from satisfaction.researches r where r.id = p_research
    and satisfaction.allowed(p_permission, r.unit_id));
$$;

create policy sat04_read on satisfaction.researches for select to satisfaction_domain_executor
using (satisfaction.allowed('satisfaction.research.read', unit_id));
create policy sat04_insert on satisfaction.researches for insert to satisfaction_domain_executor
with check (satisfaction.allowed('satisfaction.research.manage', unit_id));

-- Os escritores disputam o mesmo lock da pesquisa. A gravação dos dados da
-- pesquisa, diferentemente da reserva do lock, exige research.manage.
create policy sat04_update on satisfaction.researches for update to satisfaction_domain_executor
using (
  satisfaction.allowed('satisfaction.research.manage', unit_id)
  or satisfaction.allowed('satisfaction.form.create', unit_id)
  or satisfaction.allowed('satisfaction.answer.review', unit_id)
  or satisfaction.allowed('satisfaction.comment.review', unit_id)
  or satisfaction.allowed('satisfaction.batch.finalize', unit_id)
)
with check (satisfaction.allowed('satisfaction.research.manage', unit_id));

do $$
declare relation text;
begin
  foreach relation in array array[
    'batches', 'pages', 'forms', 'answers', 'answer_revisions', 'comment_revisions', 'research_events'
  ] loop
    execute format(
      'create policy sat04_read on satisfaction.%I for select to satisfaction_domain_executor
       using (satisfaction.in_scope(''satisfaction.research.read'', research_id))', relation);
  end loop;
end;
$$;

create policy sat04_read_attempt on satisfaction.page_attempts for select to satisfaction_domain_executor
using (exists (select from satisfaction.pages p where p.document_id = page_attempts.document_id
  and p.page_number = page_attempts.page_number));
create policy sat04_read_page_decision on satisfaction.page_decisions for select to satisfaction_domain_executor
using (exists (select from satisfaction.pages p where p.document_id = page_decisions.document_id
  and p.page_number = page_decisions.page_number));
create policy sat04_read_reading on satisfaction.answer_readings for select to satisfaction_domain_executor
using (exists (select from satisfaction.forms f where f.id = answer_readings.form_id));
create policy sat04_read_catalog on satisfaction.indicators for select to satisfaction_domain_executor using (true);

create policy sat04_insert on satisfaction.forms for insert to satisfaction_domain_executor
with check (batch_id is null and satisfaction.in_scope('satisfaction.form.create', research_id));
create policy sat04_insert on satisfaction.answers for insert to satisfaction_domain_executor
with check (satisfaction.in_scope('satisfaction.form.create', research_id)
  and exists (select from satisfaction.forms f where f.id = form_id and f.batch_id is null));
create policy sat04_update on satisfaction.answers for update to satisfaction_domain_executor
using (satisfaction.in_scope('satisfaction.answer.review', research_id))
with check (satisfaction.in_scope('satisfaction.answer.review', research_id));
create policy sat04_insert on satisfaction.answer_revisions for insert to satisfaction_domain_executor
with check (actor_id = auth.uid() and satisfaction.in_scope('satisfaction.answer.review', research_id));
create policy sat04_insert on satisfaction.comment_revisions for insert to satisfaction_domain_executor
with check (actor_id = auth.uid() and satisfaction.in_scope('satisfaction.comment.review', research_id));
create policy sat04_finalize on satisfaction.batches for update to satisfaction_domain_executor
using (satisfaction.in_scope('satisfaction.batch.finalize', research_id))
with check (satisfaction.in_scope('satisfaction.batch.finalize', research_id));
create policy sat04_insert on satisfaction.research_events for insert to satisfaction_domain_executor
with check (actor_id = auth.uid() and satisfaction.in_scope(case when batch_id is null
  then 'satisfaction.research.manage' else 'satisfaction.batch.finalize' end, research_id));

grant select (id, unit_id, name, competence, version, created_at, updated_at, closed_at),
  insert (unit_id, name, competence), update (name, competence, version, updated_at, closed_at)
  on satisfaction.researches to satisfaction_domain_executor;
grant select on satisfaction.indicators, satisfaction.forms, satisfaction.answers,
  satisfaction.answer_revisions, satisfaction.comment_revisions, satisfaction.research_events
  to satisfaction_domain_executor;
grant select (research_id, batch_id, document_id, page_number, status, disposition, recovery_state,
  recovery_version, comment_possible, reason_code) on satisfaction.pages to satisfaction_domain_executor;
grant select (document_id, page_number, attempt, status, algorithm_version, reason_code, processed_at)
  on satisfaction.page_attempts to satisfaction_domain_executor;
grant select (form_id, indicator, attempt, automatic_state, automatic_option, suggested_option,
  confirmed_marks, rule, reason_code) on satisfaction.answer_readings to satisfaction_domain_executor;
grant select (document_id, page_number, version, request_id, action, justification, details, actor_id, decided_at)
  on satisfaction.page_decisions to satisfaction_domain_executor;
grant select, update (version, finalized_at) on satisfaction.batches to satisfaction_domain_executor;
grant insert (research_id) on satisfaction.forms to satisfaction_domain_executor;
grant insert (form_id, research_id, indicator, state, final_option), update (state, final_option, version)
  on satisfaction.answers to satisfaction_domain_executor;
grant insert (form_id, research_id, indicator, version, previous_state, previous_option,
  state, final_option, justification) on satisfaction.answer_revisions to satisfaction_domain_executor;
grant insert (form_id, research_id, version, state, body, detected)
  on satisfaction.comment_revisions to satisfaction_domain_executor;
grant insert (research_id, batch_id, action, version, details) on satisfaction.research_events
  to satisfaction_domain_executor;

create view satisfaction.form_scope with (security_invoker = true) as
select f.id, f.research_id, r.unit_id, r.competence, f.batch_id, f.document_id, f.page_number, f.created_at,
  case when f.batch_id is null then 'manual' else 'imported' end as origin,
  (f.batch_id is null or (b.status = 'completed' and p.disposition is null
     and (p.status = 'recognized' or p.recovery_state is not distinct from 'recovered'))) as published,
  p.status as page_status, p.disposition, p.reason_code, p.recovery_state, p.recovery_version,
  coalesce(p.comment_possible, false) as comment_possible,
  coalesce(c.detected, false) or coalesce(p.comment_possible, false) as detected,
  coalesce(c.version, 0) as comment_version,
  coalesce(c.state, case when b.status = 'completed' and p.status = 'recognized'
    and p.disposition is null and p.comment_possible then 'pending' end) as comment_state,
  c.body, c.decided_at as comment_updated_at, c.first_transcribed_at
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

create view satisfaction.batch_quality with (security_invoker = true) as
select b.id, b.research_id, b.number, b.name, b.status, b.expected_sheets, b.is_empty,
  b.created_at, b.received_at, b.finalized_at, b.version, q.pages_found, q.errors, q.disregarded,
  (b.expected_sheets is not null and b.expected_sheets <> q.pages_found) as sheet_difference,
  (b.status <> 'completed' or q.errors > 0 or q.disregarded > 0
    or (b.expected_sheets is not null and b.expected_sheets <> q.pages_found)) as incomplete,
  (b.finalized_at is null or b.expected_sheets is null) as unconfirmed
from satisfaction.batches b
cross join lateral (
  select count(*) as pages_found,
    count(*) filter (where p.disposition is null and p.status in ('failed','geometry')
      and p.recovery_state is distinct from 'recovered') as errors,
    count(*) filter (where p.disposition = 'disregarded') as disregarded
  from satisfaction.pages p where p.batch_id = b.id
) q;

revoke all on satisfaction.form_scope, satisfaction.batch_quality from public, anon, authenticated;
grant select on satisfaction.form_scope, satisfaction.batch_quality to satisfaction_domain_executor;

create function satisfaction.lock_research(p_id uuid, p_permission text) returns void
language plpgsql set search_path='' as $$
begin
  perform 1 from satisfaction.researches r
  where r.id = p_id and satisfaction.allowed(p_permission, r.unit_id) for update;
  -- Um novo comando lê os grants correntes depois de obter o lock.
  if not found or not satisfaction.in_scope(p_permission, p_id) then
    raise exception 'Operação indisponível no escopo' using errcode='42501';
  end if;
end;
$$;

create function satisfaction.check_version(p_expected bigint, p_current bigint) returns void
language plpgsql immutable set search_path='' as $$
begin
  if p_expected is distinct from p_current then
    raise exception 'Versão desatualizada' using errcode='PT409';
  end if;
end;
$$;

create function satisfaction.write_comment(
  p_form uuid, p_research uuid, p_version bigint, p_state text, p_body text, p_detected boolean
) returns bigint language plpgsql set search_path='' as $$
declare clean_body text := nullif(btrim(p_body), '');
begin
  if p_state is null or p_state not in ('transcribed', 'dismissed', 'removed')
    or (p_state = 'transcribed') <> (clean_body is not null)
    or length(clean_body) > 8000 or (p_state = 'dismissed' and not p_detected) then
    raise exception 'Decisão de comentário inválida' using errcode='22023';
  end if;
  insert into satisfaction.comment_revisions (form_id, research_id, version, state, body, detected)
  values (p_form, p_research, p_version + 1, p_state, clean_body, p_detected);
  return p_version + 1;
end;
$$;

-- Dados de catálogo e identificadores usados por formulários e agregados.
create function public.sat04_researches(
  p_unit uuid default null, p_research uuid default null, p_competence date default null,
  p_after uuid default null
) returns table (
  id uuid, unit_id uuid, name text, competence date, version bigint,
  created_at timestamptz, updated_at timestamptz, closed_at timestamptz
)
language sql stable security definer set search_path='' as $$
  select r.id, r.unit_id, r.name, r.competence, r.version, r.created_at, r.updated_at, r.closed_at
  from satisfaction.researches r
  where (p_unit is null or r.unit_id = p_unit)
    and (p_research is null or r.id = p_research)
    and (p_competence is null or r.competence = date_trunc('month', p_competence::timestamp)::date)
    and (p_after is null or r.id > p_after)
  order by r.id limit 100;
$$;

create function public.sat04_save_research(
  p_name text, p_competence date, p_unit uuid default null,
  p_research uuid default null, p_version bigint default null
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
    insert into satisfaction.researches (unit_id, name, competence)
    values (p_unit, clean_name, p_competence) returning id, version into target, current_version;
  else
    if p_unit is not null then
      raise exception 'A unidade da pesquisa é imutável' using errcode='22023';
    end if;
    perform satisfaction.lock_research(p_research, 'satisfaction.research.manage');
    select r.name, r.competence, r.version into strict previous
    from satisfaction.researches r where r.id = p_research;
    perform satisfaction.check_version(p_version, previous.version);
    update satisfaction.researches r
    set name = clean_name, competence = p_competence, version = r.version + 1, updated_at = clock_timestamp()
    where r.id = p_research returning r.id, r.version into strict target, current_version;
  end if;
  insert into satisfaction.research_events (research_id, action, version, details)
  values (target, case when p_research is null then 'create' else 'edit' end, current_version,
    jsonb_build_object('name', clean_name, 'competence', p_competence));
  return target;
end;
$$;

create function public.sat04_set_research_state(
  p_research uuid, p_version bigint, p_closed boolean, p_confirm boolean default false
) returns bigint language plpgsql security definer set search_path='' as $$
declare
  current_version bigint;
  currently_closed boolean;
begin
  perform satisfaction.lock_research(p_research, 'satisfaction.research.manage');
  select version, closed_at is not null into strict current_version, currently_closed
  from satisfaction.researches where id = p_research;
  perform satisfaction.check_version(p_version, current_version);
  if p_closed is null then
    raise exception 'Informe o estado desejado' using errcode='22023';
  end if;
  if currently_closed = p_closed then return current_version; end if;
  if p_closed and p_confirm is not true and (
    exists (select from satisfaction.batch_quality q where q.research_id = p_research
      and ((q.status in ('completed', 'failed') and q.finalized_at is null) or q.incomplete))
    or exists (select from satisfaction.form_scope f where f.research_id = p_research
      and f.published and f.comment_state = 'pending')
    or exists (select from satisfaction.form_scope f join satisfaction.answers a on a.form_id = f.id
      where f.research_id = p_research and f.published and a.state = 'pending')
  ) then
    raise exception 'Confirme a conclusão com pendências' using errcode='PT409';
  end if;
  update satisfaction.researches r set
    closed_at = case when p_closed then clock_timestamp() end,
    updated_at = clock_timestamp(), version = r.version + 1
  where r.id = p_research returning r.version into strict current_version;
  insert into satisfaction.research_events (research_id, action, version, details)
  values (p_research, case when p_closed then 'close' else 'reopen' end, current_version,
    jsonb_build_object('confirmed', p_confirm is true));
  return current_version;
end;
$$;

create function public.sat04_create_manual(p_research uuid, p_answers jsonb, p_comment text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
  perform satisfaction.lock_research(p_research, 'satisfaction.form.create');
  if jsonb_typeof(p_answers) is distinct from 'object' then
    raise exception 'Informe as opções por indicador' using errcode='22023';
  end if;
  if exists (
    select from jsonb_object_keys(p_answers) k
    where not exists (select from satisfaction.indicators i where i.code = k)
  ) then
    raise exception 'Indicador desconhecido' using errcode='22023';
  end if;
  insert into satisfaction.forms (research_id) values (p_research) returning id into target;
  insert into satisfaction.answers (form_id, research_id, indicator, state, final_option)
  select target, p_research, i.code,
    case when p_answers->>i.code is null then 'blank' else 'valid' end::satisfaction.answer_state,
    (p_answers->>i.code)::satisfaction.vote_option from satisfaction.indicators i;
  if nullif(btrim(p_comment), '') is not null then
    perform satisfaction.write_comment(target, p_research, 0, 'transcribed', p_comment, false);
  end if;
  return target;
end;
$$;

create function public.sat04_review_answer(
  p_form uuid, p_indicator text, p_version bigint, p_state text,
  p_option text default null, p_justification text default null
) returns bigint language plpgsql security definer set search_path='' as $$
declare
  research uuid;
  previous satisfaction.answers%rowtype;
  current_version bigint;
begin
  select f.research_id into research from satisfaction.form_scope f where f.id = p_form and f.published;
  perform satisfaction.lock_research(research, 'satisfaction.answer.review');
  select a.* into previous from satisfaction.answers a where a.form_id = p_form and a.indicator = p_indicator;
  if not found then raise exception 'Indicador desconhecido' using errcode='22023'; end if;
  perform satisfaction.check_version(p_version, previous.version);
  if p_state is null or (p_state = 'valid') <> (p_option is not null) then
    raise exception 'Estado e opção incompatíveis' using errcode='22023';
  end if;
  update satisfaction.answers a set state = p_state::satisfaction.answer_state, final_option = p_option::satisfaction.vote_option,
    version = a.version + 1
  where a.form_id = p_form and a.indicator = p_indicator returning a.version into strict current_version;
  insert into satisfaction.answer_revisions (
    form_id, research_id, indicator, version, previous_state, previous_option, state, final_option, justification
  ) values (p_form, research, p_indicator, current_version, previous.state, previous.final_option,
    p_state::satisfaction.answer_state, p_option::satisfaction.vote_option, nullif(btrim(p_justification), ''));
  return current_version;
end;
$$;

create function public.sat04_review_comment(
  p_form uuid, p_version bigint, p_state text, p_text text default null
) returns bigint language plpgsql security definer set search_path='' as $$
declare target satisfaction.form_scope%rowtype;
begin
  select f.research_id into target.research_id from satisfaction.forms f where f.id = p_form;
  perform satisfaction.lock_research(target.research_id, 'satisfaction.comment.review');
  select s.* into strict target from satisfaction.form_scope s where s.id = p_form;
  perform satisfaction.check_version(p_version, target.comment_version);
  if not target.published then raise exception 'Formulário indisponível' using errcode='PT409'; end if;
  if p_state = 'removed' and (target.comment_state is distinct from 'transcribed' or target.detected) then
    raise exception 'Remoção exige transcrição sem detecção' using errcode='22023';
  end if;
  return satisfaction.write_comment(p_form, target.research_id, target.comment_version, p_state, p_text, target.detected);
end;
$$;

create function public.sat04_finalize_batch(
  p_batch uuid, p_version bigint, p_confirm boolean default false, p_justification text default null
) returns bigint language plpgsql security definer set search_path='' as $$
declare
  target satisfaction.batch_quality%rowtype;
  clean_justification text := nullif(btrim(p_justification), '');
  current_version bigint;
begin
  select b.research_id into target.research_id from satisfaction.batches b where b.id = p_batch;
  perform satisfaction.lock_research(target.research_id, 'satisfaction.batch.finalize');
  select q.* into strict target from satisfaction.batch_quality q where q.id = p_batch;
  perform satisfaction.check_version(p_version, target.version);
  if length(clean_justification) > 500 then
    raise exception 'Justificativa acima do limite' using errcode='22023';
  end if;
  if target.status <> 'completed' or target.finalized_at is not null or target.is_empty then
    raise exception 'O lote precisa estar processado e aberto' using errcode='PT409';
  end if;
  if target.incomplete and (p_confirm is not true or clean_justification is null) then
    raise exception 'Confirme o lote incompleto e informe uma justificativa' using errcode='PT409';
  end if;
  update satisfaction.batches b set
    finalized_at = clock_timestamp(), version = b.version + 1
  where b.id = p_batch returning b.version into strict current_version;
  insert into satisfaction.research_events (research_id, batch_id, action, version, details)
  values (target.research_id, p_batch, 'finalize', current_version, jsonb_build_object(
    'justification', clean_justification, 'expected', target.expected_sheets,
    'found', target.pages_found, 'errors', target.errors, 'disregarded', target.disregarded));
  return current_version;
end;
$$;

create function public.sat04_forms(
  p_unit uuid default null, p_research uuid default null, p_competence date default null,
  p_batch uuid default null, p_origin text default null, p_after uuid default null
) returns table (
  id uuid, research_id uuid, unit_id uuid, competence date, batch_id uuid,
  origin text, published boolean, recovery_state text, created_at timestamptz
)
language sql stable security definer set search_path='' as $$
  select f.id, f.research_id, f.unit_id, f.competence, f.batch_id,
    f.origin, f.published, f.recovery_state, f.created_at
  from satisfaction.form_scope f
  where (p_unit is null or f.unit_id = p_unit)
    and (p_research is null or f.research_id = p_research)
    and (p_competence is null or f.competence = date_trunc('month', p_competence::timestamp)::date)
    and (p_batch is null or f.batch_id = p_batch)
    and (p_origin is null or f.origin = p_origin)
    and (p_after is null or f.id > p_after)
  order by f.id limit 100;
$$;

create function public.sat04_form(p_form uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select to_jsonb(f) || jsonb_build_object(
    'answers', coalesce((
      select jsonb_agg(to_jsonb(a) order by i.ordinal)
      from satisfaction.answers a join satisfaction.indicators i on i.code = a.indicator
      where a.form_id = f.id
    ), '[]'::jsonb),
    'answer_history', coalesce((
      select jsonb_agg(to_jsonb(h) order by h.decided_at, h.indicator, h.version)
      from satisfaction.answer_revisions h where h.form_id = f.id
    ), '[]'::jsonb),
    'comment_history', coalesce((
      select jsonb_agg(to_jsonb(c) order by c.version)
      from satisfaction.comment_revisions c where c.form_id = f.id
    ), '[]'::jsonb),
    'page_attempts', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.attempt) from (
        select a.attempt, a.status, a.algorithm_version, a.reason_code, a.processed_at
        from satisfaction.page_attempts a where a.document_id = f.document_id and a.page_number = f.page_number
      ) t
    ), '[]'::jsonb),
    'answer_readings', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.attempt, t.indicator) from (
        select a.attempt, a.indicator, a.automatic_state, a.automatic_option, a.suggested_option,
          a.confirmed_marks, a.rule, a.reason_code
        from satisfaction.answer_readings a where a.form_id = f.id
      ) t
    ), '[]'::jsonb),
    'page_history', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.version) from (
        select d.version, d.request_id, d.action, d.justification, d.details, d.actor_id, d.decided_at
        from satisfaction.page_decisions d where d.document_id = f.document_id and d.page_number = f.page_number
      ) t
    ), '[]'::jsonb)
  )
  from satisfaction.form_scope f where f.id = p_form;
$$;

create function public.sat04_research_history(p_research uuid, p_offset integer default 0)
returns setof jsonb language sql stable security definer set search_path='' as $$
  select to_jsonb(e) from satisfaction.research_events e where e.research_id = p_research
  order by e.occurred_at, e.id offset greatest(p_offset, 0) limit 100;
$$;

-- O banco seleciona os mesmos formulários para votos e comentários. As taxas
-- usam summarize() no consumidor Python, a partir de contagens inteiras.
create function public.sat04_dashboard(
  p_unit uuid default null, p_research uuid default null, p_competence date default null,
  p_batch uuid default null, p_origin text default null, p_indicator text default null,
  p_comments_offset integer default 0
) returns jsonb language sql stable security definer set search_path='' as $$
  with research_scope as (
    select r.id from satisfaction.researches r
    where (p_unit is null or r.unit_id = p_unit)
      and (p_research is null or r.id = p_research)
      and (p_competence is null or r.competence = date_trunc('month', p_competence::timestamp)::date)
      and (p_batch is null or exists (
        select from satisfaction.batches b where b.id = p_batch and b.research_id = r.id
      ))
  ), published as (
    select f.id, f.batch_id, f.recovery_state, f.comment_state, f.body, f.first_transcribed_at
    from satisfaction.form_scope f join research_scope r on r.id = f.research_id
    where f.published and (p_batch is null or f.batch_id = p_batch)
      and (p_origin is null or f.origin = p_origin)
  ), groups as (
    select a.indicator, a.state, a.final_option as option, count(*) as total
    from satisfaction.answers a join published f on f.id = a.form_id
    where p_indicator is null or a.indicator = p_indicator
    group by a.indicator, a.state, a.final_option
  ), comments as (
    select f.id as form_id, f.body as text, f.first_transcribed_at
    from published f where f.comment_state = 'transcribed'
    order by f.first_transcribed_at desc, f.id offset greatest(p_comments_offset, 0) limit 30
  ), batches as (
    select q.* from satisfaction.batch_quality q join research_scope r on q.research_id = r.id
    where (p_batch is null or q.id = p_batch) and (p_origin is null or p_origin = 'imported')
  ), quality as (
    select count(*) as batches,
      count(*) filter (where not is_empty and incomplete) as incomplete,
      count(*) filter (where not is_empty and unconfirmed) as unconfirmed
    from batches
  ), totals as (
    select count(*) as forms,
      count(*) filter (where batch_id is null) as manual,
      count(*) filter (where recovery_state = 'recovered') as recovered,
      count(*) filter (where comment_state = 'pending') as comments_pending,
      count(*) filter (where comment_state = 'transcribed') as comments_registered
    from published
  )
  select jsonb_build_object(
    'researches', (select count(*) from research_scope),
    'forms', t.forms, 'manual', t.manual, 'imported', t.forms - t.manual, 'recovered', t.recovered,
    'batches', q.batches, 'batches_incomplete', q.incomplete, 'batches_unconfirmed', q.unconfirmed,
    'comments_pending', t.comments_pending, 'comments_registered', t.comments_registered,
    'provisional', (q.incomplete + q.unconfirmed + t.comments_pending > 0 or exists (
      select from satisfaction.answers a join published f on f.id = a.form_id where a.state = 'pending'
    )),
    'comments', coalesce((select jsonb_agg(to_jsonb(c) order by c.first_transcribed_at desc, c.form_id)
      from comments c), '[]'::jsonb),
    'groups', coalesce((select jsonb_agg(to_jsonb(g) order by i.ordinal, g.state, g.option)
      from groups g join satisfaction.indicators i on i.code = g.indicator), '[]'::jsonb)
  ) from totals t cross join quality q;
$$;

-- Sem privilégios implícitos do schema public e sem grant ao papel de serviço.
-- Usar o catálogo para aplicar a mesma fronteira a cada assinatura SAT-04.
do $$
declare routine regprocedure;
begin
  grant create on schema public to satisfaction_domain_executor;
  for routine in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (
      'sat04_researches', 'sat04_save_research', 'sat04_set_research_state', 'sat04_create_manual',
      'sat04_review_answer', 'sat04_review_comment', 'sat04_finalize_batch',
      'sat04_forms', 'sat04_form', 'sat04_research_history', 'sat04_dashboard'
    )
  loop
    execute format('revoke all on function %s from public, anon, authenticated', routine);
    if to_regrole('service_role') is not null then
      execute format('revoke all on function %s from service_role', routine);
    end if;
    execute format('grant execute on function %s to authenticated', routine);
    execute format('alter function %s owner to satisfaction_domain_executor', routine);
  end loop;
  revoke create on schema public from satisfaction_domain_executor;
end;
$$;

revoke all on function satisfaction.allowed(text, uuid), satisfaction.in_scope(text, uuid),
  satisfaction.lock_research(uuid, text), satisfaction.check_version(bigint, bigint),
  satisfaction.write_comment(uuid, uuid, bigint, text, text, boolean) from public, anon, authenticated;
grant execute on function satisfaction.allowed(text, uuid), satisfaction.in_scope(text, uuid),
  satisfaction.lock_research(uuid, text), satisfaction.check_version(bigint, bigint),
  satisfaction.write_comment(uuid, uuid, bigint, text, text, boolean) to satisfaction_domain_executor;

revoke satisfaction_domain_executor from postgres;
commit;
