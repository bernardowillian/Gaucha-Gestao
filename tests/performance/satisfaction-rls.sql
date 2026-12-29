-- Medição reproduzível do custo de RLS da Pesquisa de Satisfação (não faz parte de `npm test`).
-- Somente DEV local ou banco descartável com as migrations aplicadas. Todo o conjunto é
-- sintético e é descartado: a transação termina em ROLLBACK e cada escrita medida é desfeita.
--
--   docker exec -i gaucha-gestao-local-db-1 psql -X -q -U supabase_admin -d postgres \
--     < tests/performance/satisfaction-rls.sql
--
-- Saída: total de pesquisas no banco | operação | mediana de 7 execuções (min/max) |
-- chamadas a satisfaction.allowed em uma execução. Ao final, o plano do corpo de sat04_form.
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned
\pset pager off
begin;
set local lock_timeout = '2s';
set local track_functions = 'all';

insert into core.units(id, code, name)
  values ('aaaaaaaa-0000-4000-8000-000000000001', 'PERF-SYN', 'Unidade sintética de medição');
insert into auth.users(id, email, aud, role)
  values ('aaaaaaaa-0000-4000-8000-000000000002', 'perf-syn@example.invalid', 'authenticated', 'authenticated');
insert into auth.sessions(id, user_id, created_at, updated_at)
  values ('aaaaaaaa-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000002', now(), now());
insert into private.identity_credentials(user_id, generation, managed, state)
  values ('aaaaaaaa-0000-4000-8000-000000000002', 1, true, 'active')
  on conflict (user_id) do update set generation = 1, managed = true, state = 'active';
insert into private.identity_admissions(session_id, user_id, generation, purpose)
  values ('aaaaaaaa-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000002', 1, 'application');
insert into core.user_role_assignments(user_id, role_id, scope_type, unit_id)
  select 'aaaaaaaa-0000-4000-8000-000000000002', id, 'unit', 'aaaaaaaa-0000-4000-8000-000000000001'
  from core.roles where key = 'satisfaction_manager';
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000002","role":"authenticated","session_id":"aaaaaaaa-0000-4000-8000-000000000003","is_anonymous":false}', true),
  set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000002', true) \g /dev/null

create function pg_temp.votes() returns text language sql as $$
  select jsonb_build_object('sabor', (enum_range(null::satisfaction.vote_option))[1],
    'cheiro', (enum_range(null::satisfaction.vote_option))[1])::text
$$;

-- Completa o banco até `target` pesquisas, pelas mesmas RPCs do frontend (4 fichas cada).
create function pg_temp.grow(target int) returns void language plpgsql as $$
declare have int; r uuid; a text := pg_temp.votes();
begin
  select count(*) into have from satisfaction.researches;
  for i in have + 1 .. target loop
    set local role authenticated;
    r := public.sat04_save_research('Sintetica perf ' || lpad(i::text, 4, '0'), date '2026-01-01',
      'aaaaaaaa-0000-4000-8000-000000000001');
    for k in 1 .. 4 loop perform public.sat04_create_manual(r, a::jsonb, 'comentario sintetico'); end loop;
    reset role;
  end loop;
end $$;

create function pg_temp.first_research() returns uuid language sql as $$
  select id from satisfaction.researches
  where unit_id = 'aaaaaaaa-0000-4000-8000-000000000001' order by name limit 1
$$;

select pg_temp.grow(25) \g /dev/null

-- Lote importado com páginas sem leitura, para a listagem e o salvamento operacional.
insert into satisfaction.batches(id, research_id, number, status, received_at, created_at)
  values ('aaaaaaaa-0000-4000-8000-000000000004', pg_temp.first_research(), 1, 'completed', now(), now());
insert into satisfaction.documents(id, research_id, batch_id, original_name, received_at, byte_size, custody_state, object_key)
  values ('aaaaaaaa-0000-4000-8000-000000000005', pg_temp.first_research(),
    'aaaaaaaa-0000-4000-8000-000000000004', 'sintetico.pdf', now(), 1, 'online', 'perf-sintetico');
insert into satisfaction.pages(research_id, batch_id, document_id, page_number, status)
  select pg_temp.first_research(), 'aaaaaaaa-0000-4000-8000-000000000004',
    'aaaaaaaa-0000-4000-8000-000000000005', g, 'geometry' from generate_series(1, 40) g;

create function pg_temp.allowed_calls() returns bigint language sql as $$
  select coalesce(sum(calls), 0)::bigint from pg_stat_xact_user_functions
  where schemaname = 'satisfaction' and funcname = 'allowed'
$$;

create function pg_temp.measure() returns setof text language plpgsql as $$
declare
  res uuid := pg_temp.first_research();
  form uuid;
  total int;
  marks text;
  item record;
  t0 timestamptz;
  ms numeric[];
  calls bigint;
  n int;
  line text;
begin
  select count(*) into total from satisfaction.researches;
  select f.id into form from satisfaction.forms f
    where f.research_id = res and f.document_id is null order by f.id limit 1;
  select jsonb_build_object('marks', jsonb_object_agg(i.code, jsonb_build_array((enum_range(null::satisfaction.vote_option))[1])),
    'comment', 'none', 'text', null, 'comment_version', 0)::text into marks
    from satisfaction.indicators i where i.model = 'modelo_01';
  -- {n} é o número da execução: versão da resposta ou página ainda não salva.
  for item in select * from (values
    ('sat04_form', format('select public.sat04_form(%L)', form)),
    ('sat04_forms', format('select count(*) from public.sat04_forms(p_research => %L)', res)),
    ('sat04_dashboard', format('select public.sat04_dashboard(p_research => %L)', res)),
    ('sat06_overview', 'select count(*) from public.sat06_overview()'),
    ('sat06_batches', format('select count(*) from public.sat06_batches(p_research => %L)', res)),
    ('sat06_pages', format('select count(*) from public.sat06_pages(p_research => %L)', res)),
    ('sat04_create_manual', format('select public.sat04_create_manual(%L, %L, %L)', res, pg_temp.votes(), 'c')),
    ('sat04_review_answer', format('select public.sat04_review_answer(%L, %L, {n}, %L, %L, %L)',
      form, 'sabor', 'valid', (enum_range(null::satisfaction.vote_option))[1], 'ajuste sintetico')),
    ('sat05_decide_page', format('select public.sat05_decide_page(%L, {n}, 0, gen_random_uuid(), %L, null, %L, null)',
      'aaaaaaaa-0000-4000-8000-000000000005', 'save', marks))
  ) v(name, query) loop
    begin
      set local role authenticated;
      execute replace(item.query, '{n}', '1');
      ms := '{}';
      for n in 2 .. 8 loop
        t0 := clock_timestamp();
        execute replace(item.query, '{n}', n::text);
        ms := ms || round(extract(epoch from clock_timestamp() - t0) * 1000, 1);
      end loop;
      calls := pg_temp.allowed_calls();
      execute replace(item.query, '{n}', '9');
      calls := pg_temp.allowed_calls() - calls;
      select format('total=%s | %s | mediana=%s ms (min %s, max %s) | allowed=%s', total, item.name,
        percentile_cont(0.5) within group (order by v), min(v), max(v), calls) into line from unnest(ms) v;
      raise exception using errcode = 'P0099'; -- desfaz as escritas medidas
    exception when sqlstate 'P0099' then
      reset role;
    end;
    return next line;
  end loop;
end $$;

select 'unidades=' || count(*) from core.units;
analyze satisfaction.researches;
select pg_temp.measure();
select pg_temp.grow(50) \g /dev/null
analyze satisfaction.researches;
select pg_temp.measure();
select pg_temp.grow(75) \g /dev/null
analyze satisfaction.researches;
select pg_temp.measure();
select pg_temp.grow(125) \g /dev/null
analyze satisfaction.researches;
analyze satisfaction.forms;
analyze satisfaction.answers;
select pg_temp.measure();

select f.id as fid from satisfaction.forms f
  where f.research_id = pg_temp.first_research() and f.document_id is null order by f.id limit 1 \gset
select regexp_replace(split_part(prosrc, ';', 1), 'p_form', quote_literal(:'fid') || '::uuid', 'g') as body
  from pg_proc where oid = 'public.sat04_form(uuid)'::regprocedure \gset
set local role satisfaction_domain_executor;
explain (analyze, costs off, summary on) :body;
reset role;
rollback;
