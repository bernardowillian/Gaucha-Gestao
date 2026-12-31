begin;
set local lock_timeout = '5s';
-- Mesma capacidade e unidade de in_scope(research.read), via sat04_read de researches.
-- Evita revalidar a sessão duas vezes por revisão ou documento.
alter policy sat04_read on satisfaction.answer_revisions
  using (research_id in (select r.id from satisfaction.researches r));
alter policy sat06_document_label on satisfaction.documents
  using (research_id in (select r.id from satisfaction.researches r));

-- Mesmo executor das leituras SAT-06. O cliente não tem acesso às tabelas.
grant satisfaction_domain_executor to postgres with inherit false, set true;
grant create on schema public to satisfaction_domain_executor;
set local role satisfaction_domain_executor;

create function public.sat06_vote_queue(
  p_research uuid, p_batch uuid default null, p_document uuid default null,
  p_page integer default null, p_form uuid default null, p_view text default 'occurrences',
  p_state text default null, p_reason text default null, p_offset integer default 0,
  p_selected uuid default null, p_indicator text default null
) returns jsonb language sql stable security definer set search_path = '' as $$
  with numbered as (
    -- A posição da ficha inclui manuais e não publicadas, antes de qualquer filtro.
    select f.id as form_id, f.research_id, f.unit_id, f.competence, f.created_at,
      f.batch_id, f.document_id, f.page_number, f.published,
      row_number() over(order by f.id) as form_number, count(*) over() as form_count
    from satisfaction.form_scope f
    where f.research_id = p_research and (select private.sat06_human_application())
  ), scoped as (
    select n.*, b.number as batch_number, b.name as batch_name, d.original_name
    from numbered n
    join satisfaction.batches b on b.id = n.batch_id
    join satisfaction.documents d on d.id = n.document_id
    where n.published and (p_batch is null or n.batch_id = p_batch)
      and (p_document is null or n.document_id = p_document)
      and (p_page is null or n.page_number = p_page)
      and (p_form is null or n.form_id = p_form)
  ), latest as (
    select distinct on (r.form_id, r.indicator) r.form_id, r.indicator, r.attempt,
      r.automatic_state, r.automatic_option, r.suggested_option, r.rule, r.reason_code
    from satisfaction.answer_readings r join scoped s on s.form_id = r.form_id
    order by r.form_id, r.indicator, r.attempt desc
  ), votes as (
    select s.*, a.indicator, i.ordinal, a.state, a.final_option, a.version,
      r.attempt, r.automatic_state, r.automatic_option, r.suggested_option, r.rule, r.reason_code,
      coalesce(r.rule <> '', false) as multiple,
      exists(select from satisfaction.answer_revisions h
        where h.form_id = a.form_id and h.indicator = a.indicator) as reviewed
    from scoped s join satisfaction.answers a using(form_id)
    join satisfaction.indicators i on i.code = a.indicator
    left join latest r using(form_id, indicator)
  ), eligible as (
    select v.*, (case p_view when 'all' then true when 'reviewed' then reviewed
      when 'multiple' then multiple else automatic_state = 'pending' or state = 'pending' end)
      and (p_state is null or state::text = p_state)
      and (p_reason is null or reason_code = p_reason) as matches
    from votes v
  ), ranked as (
    select e.*, case when matches then
      count(*) filter(where matches) over(order by form_id, ordinal, indicator) - 1 end as position
    from eligible e
  ), selected as (
    select * from ranked where form_id = p_selected and indicator = p_indicator
  ), summary as (
    select count(position) as total, count(*) filter(where state = 'pending') as pending,
      count(*) filter(where reviewed) as reviewed, count(*) filter(where multiple) as multiple,
      coalesce((select position / 30 * 30 from selected), greatest(p_offset, 0)) as start_at
    from ranked
  )
  select jsonb_build_object('total', total, 'offset', start_at, 'more', total > start_at + 30,
    'totals', jsonb_build_object('pending', pending, 'reviewed', reviewed, 'multiple', multiple),
    'selected', (select to_jsonb(s) - 'matches' from selected s),
    'items', coalesce((select jsonb_agg(to_jsonb(r) - 'matches' order by position)
      from ranked r where position >= start_at and position < start_at + 30), '[]'::jsonb))
  from summary
$$;

create function public.sat06_comment_queue(
  p_research uuid, p_batch uuid default null, p_origin text default null,
  p_document uuid default null, p_file text default null, p_page integer default null,
  p_form uuid default null, p_lookup boolean default false, p_state text default null,
  p_offset integer default 0, p_selected uuid default null
) returns jsonb language sql stable security definer set search_path = '' as $$
  with numbered as (
    select f.id as form_id, f.research_id, f.unit_id, f.competence, f.created_at,
      f.batch_id, f.document_id, f.page_number,
      f.origin, f.published, f.comment_state as state, f.body, f.comment_version as version,
      f.detected, f.comment_updated_at, f.first_transcribed_at,
      row_number() over(order by f.id) as form_number, count(*) over() as form_count
    from satisfaction.form_scope f
    where f.research_id = p_research and (select private.sat06_human_application())
  ), scoped as (
    select n.*, b.number as batch_number, b.name as batch_name, d.original_name,
      n.published and (p_lookup or (n.state <> 'removed'
        and (p_state is null or n.state = p_state))) as matches
    from numbered n
    left join satisfaction.batches b on b.id = n.batch_id
    left join satisfaction.documents d on d.id = n.document_id
    where (p_batch is null or n.batch_id = p_batch)
      and (p_origin is null or n.origin = p_origin)
      and (p_document is null or n.document_id = p_document)
      and (p_file is null or strpos(d.original_name, p_file) > 0)
      and (p_page is null or n.page_number = p_page)
      and (p_form is null or n.form_id = p_form)
  ), ranked as (
    select s.*, case when matches then
      count(*) filter(where matches) over(order by form_id) - 1 end as position
    from scoped s
  ), selected as (
    select * from ranked where form_id = p_selected and published
  ), summary as (
    -- Como em records.ts, os contadores de comentários antecedem até o filtro de publicação.
    select count(position) as total, count(*) filter(where state = 'pending') as pending,
      count(*) filter(where state = 'transcribed') as transcribed,
      count(*) filter(where state = 'dismissed') as dismissed, count(*) filter(where detected) as detected,
      coalesce((select position / 30 * 30 from selected), greatest(p_offset, 0)) as start_at
    from ranked
  )
  select jsonb_build_object('total', total, 'offset', start_at, 'more', total > start_at + 30,
    'totals', jsonb_build_object('pending', pending, 'transcribed', transcribed,
      'dismissed', dismissed, 'detected', detected),
    'selected', (select to_jsonb(s) - 'matches' from selected s),
    'items', coalesce((select jsonb_agg(to_jsonb(r) - 'matches' order by position)
      from ranked r where position >= start_at and position < start_at + 30), '[]'::jsonb))
  from summary
$$;

revoke all on function public.sat06_comment_queue, public.sat06_vote_queue from public, anon;
do $$ begin
  if to_regrole('service_role') is not null then
    revoke all on function public.sat06_comment_queue, public.sat06_vote_queue from service_role;
  end if;
end $$;
grant execute on function public.sat06_comment_queue, public.sat06_vote_queue to authenticated;
reset role;
revoke create on schema public from satisfaction_domain_executor;
revoke satisfaction_domain_executor from postgres;
notify pgrst, 'reload schema';
commit;
