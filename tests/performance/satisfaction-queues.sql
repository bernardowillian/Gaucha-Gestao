-- DEV pessoal, somente as duas pesquisas sintéticas do ensaio. Executar com psql -XqAt.
-- -v legacy=1 antes da migration, -v legacy=0 depois. A sessão de teste desaparece no rollback.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '2s';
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
  select 'aaaaaaaa-0000-4000-8000-000000000002', id, 'unit', (select unit_id from satisfaction.researches where name='Bench filas 431 sintética')
  from core.roles where key = 'satisfaction_manager';
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000002","role":"authenticated","session_id":"aaaaaaaa-0000-4000-8000-000000000003","is_anonymous":false}', true),
  set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000002', true) \g /dev/null

create temp table samples(n int, scenario text, run int, requests int, bytes int, ms numeric);
grant insert on samples to authenticated;
create temp table fixtures as
  select r.id, count(*)::int n from satisfaction.researches r join satisfaction.forms f on f.research_id=r.id
  where r.name in ('Bench filas 431 sintética','Perf filas 240 sintética') group by r.id;
grant select on fixtures to authenticated;
-- Controle pequeno, com pendências distribuídas na ordem de UUID.
do $$
declare r uuid; b uuid; d uuid; u uuid;
begin
  select unit_id into strict u from satisfaction.researches where name='Bench filas 431 sintética';
  r := public.sat04_save_research('C1 sintética local',date '2384-03-01',u);
  insert into satisfaction.batches(research_id,number,status,created_at,received_at)
    values(r,1,'completed',now(),now()) returning id into b;
  insert into satisfaction.documents(research_id,batch_id,original_name,received_at,byte_size,custody_state,object_key)
    values(r,b,'c1.pdf',now(),1,'online','c1-sintetica') returning id into d;
  insert into satisfaction.pages(research_id,batch_id,document_id,page_number,status,comment_possible)
    select r,b,d,n,'recognized',n in (1,6,12) from generate_series(1,12) n;
  insert into satisfaction.forms(id,research_id,batch_id,document_id,page_number,created_by)
    select ('aaaaaaaa-1111-4444-8000-'||lpad(n::text,12,'0'))::uuid,r,b,d,n,null from generate_series(1,12) n;
  insert into satisfaction.answers(form_id,research_id,indicator,state)
    select f.id,r,i.code,case when f.page_number in (1,6,12) then 'pending' else 'blank' end::satisfaction.answer_state
    from satisfaction.forms f cross join satisfaction.indicators i where f.research_id=r and i.model='modelo_01';
  insert into fixtures values(r,12);
end $$;
set local role authenticated;
\if :legacy
-- Tempo SQL acumulado, sem rede, em ordem, incluindo as páginas, PDFs sem página e numeração.
do $$
declare
  x record; part jsonb; detail jsonb; ids uuid[]; cursor_id uuid; doc uuid; page int;
  started timestamptz; bytes int; calls int; first_vote int; first_comment int;
begin
  for x in select * from fixtures order by n loop
    for k in 1..5 loop
      started := clock_timestamp();
      bytes := 0; calls := 0; doc := null; page := null;
      first_vote := null; first_comment := null;
      loop
        select coalesce(jsonb_agg(p),'[]') into part from public.sat06_pages(x.id,null,null,null,doc,page) p;
        calls := calls+1; bytes := bytes+octet_length(part::text);
        exit when jsonb_array_length(part)<50;
        doc := part->49->>'document_id'; page := part->49->>'page_number';
      end loop;
      select coalesce(jsonb_agg(d),'[]') into part from public.sat07_documents(x.id) d;
      assert jsonb_array_length(part)<50;
      calls := calls+1; bytes := bytes+octet_length(part::text);
      -- A segunda enumeração numera todas as fichas. Ambas as fixtures só têm importadas.
      for pass in 1..2 loop
        cursor_id := null; ids := '{}';
        loop
          select coalesce(jsonb_agg(f),'[]') into part
            from public.sat04_forms(p_research=>x.id,p_after=>cursor_id) f;
          calls := calls+1; bytes := bytes+octet_length(part::text);
          select ids || array(select (v->>'id')::uuid from jsonb_array_elements(part) v) into ids;
          exit when jsonb_array_length(part)<100 or (pass=2 and cardinality(ids)=100);
          cursor_id := ids[cardinality(ids)];
        end loop;
      end loop;
      for j in 1..x.n loop
        if j>cardinality(ids) then
          select jsonb_agg(f) into part from public.sat04_forms(p_research=>x.id,p_after=>ids[j-1]) f;
          calls := calls+1; bytes := bytes+octet_length(part::text);
          select ids || array(select (v->>'id')::uuid from jsonb_array_elements(part) v) into ids;
        end if;
        detail := public.sat04_form(ids[j]);
        assert detail->>'published'='true';
        calls := calls+1; bytes := bytes+octet_length(detail::text);
        if detail->'answers' @> '[{"state":"pending"}]' then first_vote := coalesce(first_vote,j); end if;
        if detail->>'comment_state'='pending' then first_comment := coalesce(first_comment,j); end if;
        if j%4=0 or j=x.n then
          insert into samples select x.n, label,k,calls,bytes,1000*extract(epoch from clock_timestamp()-started)
          from (values ('voto',first_vote),('comentário',first_comment),('integral',x.n)) s(label,idx)
          where idx between j-case when j%4=0 then 4 else j%4 end+1 and j;
        end if;
      end loop;
      raise notice 'N %, rodada %',x.n,k;
    end loop;
  end loop;
end $$;
\else
do $$
declare
  x record; j int; k int; started timestamptz; result jsonb; scenario text;
  indicators text[]; targets uuid[]; target uuid; v boolean;
begin
  for x in select * from fixtures order by n loop
    foreach v in array array[true,false] loop
      -- Seleciona pendentes reais próximo ao início, meio e fim.
      targets := null; indicators := null;
      result := case when v then public.sat06_vote_queue(x.id,p_state=>'pending')
        else public.sat06_comment_queue(x.id,p_state=>'pending') end;
      for j in 0..2 loop
        k := ((result->>'total')::int - 1)*j/2;
        result := case when v then public.sat06_vote_queue(x.id,p_state=>'pending',p_offset=>k)
          else public.sat06_comment_queue(x.id,p_state=>'pending',p_offset=>k) end;
        indicators := array_append(indicators,result->'items'->0->>'indicator');
        targets := array_append(targets,(result->'items'->0->>'form_id')::uuid);
      end loop;
      for run in 1..21 loop
        foreach scenario in array array['inicial','posterior','ampla','início','meio','fim','seletiva'] loop
          j := array_position(array['início','meio','fim','seletiva'],scenario);
          target := targets[least(j,3)];
          started := clock_timestamp();
          result := case when v then public.sat06_vote_queue(x.id,
              p_form=>case when j=4 then target end,
              p_view=>case when scenario<>'ampla' then 'occurrences' else 'all' end,
              p_state=>case when scenario<>'ampla' then 'pending' end,
              p_offset=>case when scenario='posterior' then 30 else 0 end,
              p_selected=>case when j<=3 then target end,p_indicator=>indicators[j])
            else public.sat06_comment_queue(x.id,
              p_form=>case when j=4 then target end,
              p_state=>case when scenario='ampla' then null else 'pending' end,
              p_offset=>case when scenario='posterior' then 30 else 0 end,
              p_selected=>case when j<=3 then target end) end;
          insert into samples values(x.n,(case when v then 'V ' else 'C ' end)||scenario,run,1,
            octet_length(result::text),1000*extract(epoch from clock_timestamp()-started));
          assert j is null or j=4 or result->'selected'->>'position' is not null;
        end loop;
      end loop;
    end loop;
  end loop;
end $$;
\endif
reset role;
select n,scenario,count(*),min(requests),min(bytes),round(min(ms) filter(where run=1),1),
  round(percentile_disc(0.5) within group(order by ms),1),
  round(percentile_disc(0.95) within group(order by ms),1),round(max(ms),1)
from samples group by n,scenario order by 1,2;
rollback;
