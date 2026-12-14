begin;

-- Uma decisão digitalizada reabre a conferência do lote, inclusive se a
-- pesquisa já foi concluída. Preservar na revisão o instante que foi retirado.
alter table satisfaction.answer_revisions add column previous_batch_finalized_at timestamptz;
grant insert (previous_batch_finalized_at) on satisfaction.answer_revisions to satisfaction_domain_executor;

create policy sat04_review_reopens_batch on satisfaction.batches for update to satisfaction_domain_executor
using (status = 'completed' and finalized_at is not null
  and satisfaction.in_scope('satisfaction.answer.review', research_id))
with check (status = 'completed' and finalized_at is null
  and satisfaction.in_scope('satisfaction.answer.review', research_id));

grant satisfaction_domain_executor to postgres with inherit false, set true;
grant create on schema public to satisfaction_domain_executor;
set local role satisfaction_domain_executor;

create or replace function public.sat04_review_answer(
  p_form uuid, p_indicator text, p_version bigint, p_state text,
  p_option text default null, p_justification text default null
) returns bigint language plpgsql security definer set search_path='' as $$
declare
  target satisfaction.form_scope%rowtype;
  previous satisfaction.answers%rowtype;
  previous_finalization timestamptz;
  current_version bigint;
begin
  select f.research_id into target.research_id from satisfaction.forms f where f.id = p_form;
  perform satisfaction.lock_research(target.research_id, 'satisfaction.answer.review');
  select f.* into strict target from satisfaction.form_scope f where f.id = p_form;
  if not target.published or (target.batch_id is not null and (
    target.page_status <> 'recognized' or not exists (
      select from satisfaction.answer_readings a where a.form_id = p_form and a.indicator = p_indicator
    )
  )) then
    raise exception 'Formulário indisponível para revisão de voto' using errcode='PT409';
  end if;
  if p_state is null or p_state not in ('valid', 'blank', 'pending', 'excluded')
    or (target.batch_id is null and p_state not in ('valid', 'blank'))
    or (p_state = 'valid') <> (p_option is not null) then
    raise exception 'Estado e opção incompatíveis com a revisão' using errcode='22023';
  end if;
  select a.* into previous from satisfaction.answers a where a.form_id = p_form and a.indicator = p_indicator;
  if not found then raise exception 'Indicador desconhecido' using errcode='22023'; end if;
  perform satisfaction.check_version(p_version, previous.version);
  update satisfaction.answers a
  set state = p_state::satisfaction.answer_state, final_option = p_option::satisfaction.vote_option,
    version = a.version + 1
  where a.form_id = p_form and a.indicator = p_indicator returning a.version into strict current_version;
  if target.batch_id is not null then
    select b.finalized_at into strict previous_finalization from satisfaction.batches b where b.id = target.batch_id;
    if previous_finalization is not null then
      update satisfaction.batches b set finalized_at = null, version = b.version + 1
      where b.id = target.batch_id;
      if not found then raise exception 'Operação indisponível no escopo' using errcode='42501'; end if;
    end if;
  end if;
  insert into satisfaction.answer_revisions (
    form_id, research_id, indicator, version, previous_state, previous_option, state, final_option,
    justification, previous_batch_finalized_at
  ) values (p_form, target.research_id, p_indicator, current_version, previous.state, previous.final_option,
    p_state::satisfaction.answer_state, p_option::satisfaction.vote_option, nullif(btrim(p_justification), ''),
    previous_finalization);
  return current_version;
end;
$$;

create or replace function public.sat04_review_comment(
  p_form uuid, p_version bigint, p_state text, p_text text default null
) returns bigint language plpgsql security definer set search_path='' as $$
declare target satisfaction.form_scope%rowtype;
begin
  select f.research_id into target.research_id from satisfaction.forms f where f.id = p_form;
  perform satisfaction.lock_research(target.research_id, 'satisfaction.comment.review');
  select s.* into strict target from satisfaction.form_scope s where s.id = p_form;
  perform satisfaction.check_version(p_version, target.comment_version);
  if not target.published then raise exception 'Formulário indisponível' using errcode='PT409'; end if;
  if p_state in ('transcribed', 'dismissed', 'removed') and p_state = target.comment_state
    and nullif(btrim(p_text), '') is not distinct from target.body then
    return target.comment_version;
  end if;
  if p_state = 'removed' and (target.comment_state is distinct from 'transcribed' or target.detected) then
    raise exception 'Remoção exige transcrição sem detecção' using errcode='22023';
  end if;
  return satisfaction.write_comment(p_form, target.research_id, target.comment_version, p_state, p_text, target.detected);
end;
$$;

reset role;
revoke create on schema public from satisfaction_domain_executor;
revoke satisfaction_domain_executor from postgres;

commit;
