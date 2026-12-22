begin;
grant satisfaction_domain_executor to postgres with inherit false,set true;
grant create on schema public to satisfaction_domain_executor;
set local role satisfaction_domain_executor;
drop function public.sat06_batches(uuid,bigint);
create function public.sat06_batches(p_research uuid, p_after bigint default 0)
returns table(id uuid, number bigint, name text, status text, expected_sheets integer, is_empty boolean,
  finalized_at timestamptz, version bigint, pages_found bigint, errors bigint, disregarded bigint,
  incomplete boolean, unconfirmed boolean, received_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select q.id, q.number, q.name, q.status::text, q.expected_sheets, q.is_empty, q.finalized_at,
    q.version, q.pages_found, q.errors, q.disregarded, q.incomplete, q.unconfirmed, b.received_at
  from satisfaction.batch_quality q join satisfaction.batches b on b.id=q.id
  where q.research_id = p_research and q.number > coalesce(p_after, 0)
    and (select private.sat06_human_application())
  order by q.number limit 50
$$;
revoke all on function public.sat06_batches(uuid,bigint) from public,anon;
do $$ begin
  if to_regrole('service_role') is not null then
    revoke all on function public.sat06_batches(uuid,bigint) from service_role;
  end if;
end $$;
grant execute on function public.sat06_batches(uuid,bigint) to authenticated;
reset role;
revoke create on schema public from satisfaction_domain_executor;
revoke satisfaction_domain_executor from postgres;
notify pgrst, 'reload schema';
commit;
