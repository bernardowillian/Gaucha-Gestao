begin;
-- SAT-07. A digitalização histórica sem página conserva o PDF, que não aparece em
-- sat06_pages. Mesma autoridade, executor, RLS e colunas daquela leitura.
grant satisfaction_domain_executor to postgres with inherit false,set true;
grant create on schema public to satisfaction_domain_executor;
set local role satisfaction_domain_executor;
create function public.sat07_documents(p_research uuid, p_batch uuid default null, p_after uuid default null)
returns table(batch_id uuid, document_id uuid, original_name text, received_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select d.batch_id, d.id, d.original_name, d.received_at
  from satisfaction.documents d
  where d.research_id = p_research and (p_batch is null or d.batch_id = p_batch)
    and (p_after is null or d.id > p_after)
    and not exists(select from satisfaction.pages p where p.document_id = d.id)
    and (select private.sat06_human_application())
  order by d.id limit 50
$$;
revoke all on function public.sat07_documents(uuid,uuid,uuid) from public,anon;
do $$ begin
  if to_regrole('service_role') is not null then
    revoke all on function public.sat07_documents(uuid,uuid,uuid) from service_role;
  end if;
end $$;
grant execute on function public.sat07_documents(uuid,uuid,uuid) to authenticated;
reset role;
revoke create on schema public from satisfaction_domain_executor;
revoke satisfaction_domain_executor from postgres;
notify pgrst, 'reload schema';
commit;
