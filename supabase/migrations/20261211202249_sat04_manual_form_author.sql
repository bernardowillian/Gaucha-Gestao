begin;

-- Adicionar a coluna antes do default para preservar a origem dos registros
-- existentes. A restrição impede a adoção se houver formulário manual sem autor.
alter table satisfaction.forms
  add column created_by uuid references core.profiles(id),
  add constraint sat04_forms_manual_author check ((batch_id is null) = (created_by is not null));
alter table satisfaction.forms alter column created_by set default auth.uid();
create index sat04_forms_created_by on satisfaction.forms (created_by) where created_by is not null;

-- O executor continua inserindo apenas research_id. O valor padrão vem da sessão
-- validada e a RLS confere a identidade antes de gravar.
alter policy sat04_insert on satisfaction.forms
with check (
  batch_id is null and created_by = (select auth.uid())
  and satisfaction.in_scope('satisfaction.form.create', research_id)
);

-- O detalhe já serializa esta projeção sob a RLS existente. Acrescentar a
-- autoria ao final mantém as dependências e os contratos das listagens.
create or replace view satisfaction.form_scope with (security_invoker = true) as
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

commit;
