begin;

create table satisfaction_control.original_reconciliations (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  file_id uuid not null references satisfaction_control.files(id),
  object_id uuid,
  object_version text,
  outcome text not null check (outcome in ('uncertain','expired','released')),
  observation text not null check (length(observation) between 1 and 500),
  operator_role name not null default session_user,
  occurred_at timestamptz not null default pg_catalog.clock_timestamp()
);
alter table satisfaction_control.original_reconciliations enable row level security;
revoke all on satisfaction_control.original_reconciliations from public,anon,authenticated;
create table satisfaction_control.evidence_reconciliations (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  evidence_id uuid not null references satisfaction_control.evidence(id),
  object_id uuid,
  object_version text,
  observation text not null check (length(observation) between 1 and 500),
  operator_role name not null default session_user,
  occurred_at timestamptz not null default pg_catalog.clock_timestamp()
);
alter table satisfaction_control.evidence_reconciliations enable row level security;
revoke all on satisfaction_control.evidence_reconciliations from public,anon,authenticated;

-- O operador inspeciona somente a chave inventariada. A ausência no catálogo
-- não substitui a conferência da instância física e de transferências em curso.
create function satisfaction_control.reconcile_original(p_file uuid,p_release boolean,p_observation text)
returns text language plpgsql set search_path = '' as $$
declare
  v_file satisfaction_control.files%rowtype;
  v_operation satisfaction_control.operations%rowtype;
  v_id uuid;
  v_version text;
  v_outcome text;
  v_observation text := nullif(pg_catalog.btrim(p_observation),'');
  v_key text := p_file::text || '.pdf';
begin
  if v_observation is null or pg_catalog.length(v_observation) > 500 then
    raise exception 'Observação da reconciliação necessária' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sat05:transfer:satisfaction-originals/' || v_key, 0));
  select * into strict v_file from satisfaction_control.files where id = p_file;
  select * into strict v_operation from satisfaction_control.operations where id = v_file.operation_id for update;
  select * into strict v_file from satisfaction_control.files where id = p_file for update;
  if v_file.state not in ('reserved','uncertain','verified','expired') or v_operation.closed_at is null
      and v_operation.expires_at > pg_catalog.clock_timestamp()
      or exists (select 1 from satisfaction_control.transfer_debits d where d.file_id = p_file and d.finished_at is null
        and d.expires_at > pg_catalog.clock_timestamp()) then
    raise exception 'Reserva indisponível para reconciliação' using errcode = 'PT409';
  end if;
  select o.id,o.version into v_id,v_version from storage.objects o
    where o.bucket_id = 'satisfaction-originals' and o.name = v_key;
  if p_release and v_id is not null then raise exception 'Instância ainda presente' using errcode = 'PT409'; end if;
  if p_release then
    delete from satisfaction.document_fingerprints where reservation_id = p_file and sha256 = v_file.sha256;
    v_outcome := 'released';
  else
    v_outcome := case when v_id is null then 'expired' else 'uncertain' end;
  end if;
  update satisfaction_control.files set state = case when v_outcome = 'released' then 'expired' else v_outcome end,
    object_id = null,object_version = null,verified_at = null where id = p_file;
  insert into satisfaction_control.original_reconciliations(file_id,object_id,object_version,outcome,observation)
    values (p_file,v_id,v_version,v_outcome,v_observation);
  return v_outcome;
end
$$;
revoke all on function satisfaction_control.reconcile_original(uuid,boolean,text) from public,anon,authenticated;

create function satisfaction_control.reconcile_evidence(p_evidence uuid,p_observation text)
returns boolean language plpgsql set search_path = '' as $$
declare
  v_key text := p_evidence::text || '.png';
  v_id uuid;
  v_version text;
  v_observation text := nullif(pg_catalog.btrim(p_observation),'');
begin
  if v_observation is null or pg_catalog.length(v_observation) > 500 then
    raise exception 'Observação da reconciliação necessária' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sat05:transfer:satisfaction-evidence/' || v_key, 0));
  perform 1 from satisfaction_control.evidence e join satisfaction_control.attempts a on a.id = e.attempt_id
  join satisfaction_control.jobs j on j.id = a.job_id
  where e.id = p_evidence and a.state <> 'complete'
    and (a.state <> 'leased' or a.expires_at <= pg_catalog.clock_timestamp() or j.fence <> a.fence or j.state <> 'leased')
  for update of e,a;
  if not found or exists (
    select 1 from satisfaction_control.transfer_debits d where d.bucket='satisfaction-evidence' and d.object_key=v_key
      and d.finished_at is null and d.expires_at > pg_catalog.clock_timestamp()
  ) then raise exception 'Evidência indisponível para reconciliação' using errcode = 'PT409'; end if;
  select o.id,o.version into v_id,v_version from storage.objects o where o.bucket_id='satisfaction-evidence' and o.name=v_key;
  insert into satisfaction_control.evidence_reconciliations(evidence_id,object_id,object_version,observation)
    values (p_evidence,v_id,v_version,v_observation);
  return v_id is not null;
end
$$;
revoke all on function satisfaction_control.reconcile_evidence(uuid,text) from public,anon,authenticated;
do $$ begin
  if pg_catalog.to_regrole('service_role') is not null then
    revoke all on satisfaction_control.original_reconciliations,satisfaction_control.evidence_reconciliations from service_role;
    revoke all on function satisfaction_control.reconcile_original(uuid,boolean,text),satisfaction_control.reconcile_evidence(uuid,text) from service_role;
  end if;
end $$;

commit;
