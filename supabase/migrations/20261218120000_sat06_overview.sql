begin;
-- Antes: satisfaction.in_scope('satisfaction.research.read', research_id).
-- A própria sat04_read de researches já aplica exatamente satisfaction.allowed
-- para essa permissão. O subplano não correlacionado calcula o conjunto uma vez.
do $$
declare relation text;
begin
  foreach relation in array array['batches','pages','forms','answers','comment_revisions'] loop
    execute format('alter policy sat04_read on satisfaction.%I using
      (research_id in (select r.id from satisfaction.researches r))', relation);
  end loop;
end $$;

grant satisfaction_domain_executor to postgres with inherit false, set true;
grant create on schema public to satisfaction_domain_executor;
set local role satisfaction_domain_executor;

-- Página por UUID. Cada agregado tem uma linha por pesquisa antes dos joins.
create function public.sat06_overview(p_unit uuid default null, p_research uuid default null,
  p_competence date default null, p_after uuid default null)
returns table(id uuid, unit_id uuid, name text, competence date, version bigint,
  created_at timestamptz, updated_at timestamptz, closed_at timestamptz,
  forms bigint, manual bigint, imported bigint, recovered bigint,
  comments_pending bigint, comments_registered bigint, batches bigint,
  batches_incomplete bigint, batches_unconfirmed bigint, imports bigint, recovery bigint,
  valid bigint, favorable bigint, pending bigint, blank bigint, invalid bigint, excluded bigint,
  provisional boolean, has_more boolean)
-- Evita reavaliação de subplanos RLS em laços aninhados. Ajustes locais à RPC.
language sql stable security definer set enable_nestloop = off set jit = off set search_path = '' as $$
  with candidates as materialized (
    select r.id, r.unit_id, r.name, r.competence, r.version, r.created_at, r.updated_at, r.closed_at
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
  select r.*, coalesce(f.total,0), coalesce(f.manual,0), coalesce(f.total-f.manual,0), coalesce(f.recovered,0),
    coalesce(f.pending,0), coalesce(f.registered,0), coalesce(q.total,0), coalesce(q.incomplete,0),
    coalesce(q.unconfirmed,0), coalesce(q.imports,0), coalesce(p.total,0),
    coalesce(v.valid,0), coalesce(v.favorable,0), coalesce(v.pending,0),
    coalesce(v.blank,0), coalesce(v.invalid,0), coalesce(v.excluded,0),
    coalesce(q.imports,0) + coalesce(f.pending,0) + coalesce(v.pending,0) > 0,
    exists (select from candidates offset 100) or r.id < (select max_id.id from scope max_id order by id desc limit 1)
  from scope r left join forms f on f.research_id = r.id left join votes v on v.research_id = r.id
  left join quality q on q.research_id = r.id left join recovery p on p.research_id = r.id
  order by r.id
$$;

revoke all on function public.sat06_overview from public, anon, authenticated;
do $$
begin
  if to_regrole('service_role') is not null then
    revoke all on function public.sat06_overview from service_role;
  end if;
end $$;
grant execute on function public.sat06_overview to authenticated;
reset role;
revoke create on schema public from satisfaction_domain_executor;
revoke satisfaction_domain_executor from postgres;
notify pgrst, 'reload schema';
commit;
