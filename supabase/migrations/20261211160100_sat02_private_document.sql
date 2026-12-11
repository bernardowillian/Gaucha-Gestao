begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('satisfaction-sat02', 'satisfaction-sat02', false, 65536, array['application/pdf']);

-- O nome é derivado da identidade da pesquisa sintética e resolve a unidade pela RLS.
create function satisfaction.sat02_can_read_document(p_name text)
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from satisfaction.probe_researches r
    where r.id::text || '.pdf' = p_name
  );
$$;

revoke all on function satisfaction.sat02_can_read_document(text) from public, anon, authenticated;
-- A política referencia o OID da função. O schema continua inacessível ao usuário.
grant execute on function satisfaction.sat02_can_read_document(text) to anon, authenticated;
grant satisfaction_probe_executor to postgres with inherit false, set true;
grant create on schema satisfaction to satisfaction_probe_executor;
alter function satisfaction.sat02_can_read_document(text) owner to satisfaction_probe_executor;
revoke create on schema satisfaction from satisfaction_probe_executor;
revoke satisfaction_probe_executor from postgres;

create policy sat02_document_read on storage.objects for select to authenticated
  using (bucket_id = 'satisfaction-sat02');
create policy sat02_document_boundary on storage.objects as restrictive for all to anon, authenticated
  using (
    bucket_id <> 'satisfaction-sat02' or (
      storage.allow_only_operation('storage.object.get_authenticated')
      and satisfaction.sat02_can_read_document(name)
    )
  )
  with check (bucket_id <> 'satisfaction-sat02');

commit;
