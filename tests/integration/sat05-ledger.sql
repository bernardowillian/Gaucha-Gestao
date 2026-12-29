-- Prova transacional das estruturas e ACLs SQL. O catálogo de objetos é uma
-- fixture sintética: o ensaio não transfere bytes nem habilita o perfil persistente.
\set ON_ERROR_STOP on
begin;
select gen_random_uuid() as actor, gen_random_uuid() as sess, gen_random_uuid() as unit, gen_random_uuid() as request \gset
insert into auth.users(id) values (:'actor');
insert into auth.sessions(id,user_id) values (:'sess',:'actor');
insert into core.units(id,code,name) values (:'unit','SAT05-'||left(:'actor',12),'Unidade sintética');
insert into core.user_role_assignments(user_id,role_id,scope_type,unit_id)
  select :'actor',id,'unit',:'unit' from core.roles where key='satisfaction_manager';
insert into private.identity_credentials(user_id,state) values (:'actor','active');
select private.identity_admit(:'actor',:'sess',1) = 'application' as admitted \gset
\if :admitted
\else
  do $$ begin raise exception 'Fixture sem admissão'; end $$;
\endif
insert into satisfaction.researches(unit_id,name,competence) values (:'unit','Pesquisa sintética','2086-07-01') returning id as research \gset
update satisfaction_control.settings set enabled=true;
select set_config('request.jwt.claims', json_build_object('sub',:'actor','role','authenticated','session_id',:'sess')::text,true) as claims \gset
savepoint before_r07;
insert into satisfaction.batches(research_id,status,expected_sheets) values (:'research','completed',2) returning id as lot \gset
insert into satisfaction.batches(research_id,status,is_empty) values (:'research','failed',true) returning id as other_lot \gset
select gen_random_uuid() as pdf \gset
insert into satisfaction.documents(id,research_id,batch_id,original_name,custody_state,object_key)
values (:'pdf',:'research',:'lot','Sintético.pdf','online',:'pdf'||'.pdf');
insert into satisfaction.pages(research_id,batch_id,document_id,page_number,disposition)
values (:'research',:'lot',:'pdf',1,'reference');
select set_config('sat06_fixture.research',:'research',true) as r07_research,
  set_config('sat06_fixture.pdf',:'pdf',true) as r07_pdf \gset
set local role authenticated;
select public.sat06_begin_import_delete(:'research','batch',:'other_lot',
  public.sat06_import_preview(:'research','batch',:'other_lot')->>'preview_version','excluir lote');
select public.sat06_finish_import_delete(:'research','batch',:'other_lot');
select public.sat06_finish_import_delete(:'research','batch',:'other_lot');
do $$
declare r uuid := current_setting('sat06_fixture.research')::uuid;
  pdf uuid := current_setting('sat06_fixture.pdf')::uuid;
  v jsonb := public.sat06_import_preview(r,'document',pdf);
begin
  if v#>>'{counts,references}'<>'1' or v->>'last_document'<>'true' then raise exception 'Prévia divergente'; end if;
  perform public.sat04_create_manual(r,'{}','Sintético');
  begin
    perform public.sat06_begin_import_delete(r,'document',pdf,v->>'preview_version','excluir pdf');
    raise exception 'Prévia obsoleta aceita';
  exception when sqlstate 'PT409' then null; end;
  v := public.sat06_import_preview(r,'document',pdf);
  begin
    perform public.sat06_begin_import_delete(r,'document',pdf,v->>'preview_version','excluir lote');
    raise exception 'Frase incorreta aceita';
  exception when invalid_parameter_value then null; end;
  perform public.sat06_begin_import_delete(r,'document',pdf,v->>'preview_version','excluir pdf');
  perform public.sat06_begin_import_delete(r,'document',pdf,v->>'preview_version','excluir pdf');
  if public.sat06_import_state(r,'document',pdf)->>'reconcile'<>'true' then raise exception 'Ausência sem reconciliação'; end if;
  begin
    perform public.sat06_finish_import_delete(r,'document',pdf);
    raise exception 'Limpeza sem prova física';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.sat06_finish_delete(r);
    raise exception 'Retomada cruzada';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.sat06_begin_delete(r,'obsoleta','excluir pesquisa');
    raise exception 'Exclusão concorrente';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.sat04_create_manual(r,'{}');
    raise exception 'Escrita durante limpeza';
  exception when sqlstate 'PT409' then null; end;
end $$;
reset role;
select exists(select from satisfaction.documents where id=:'pdf')
  and not exists(select from satisfaction.batches where id=:'other_lot')
  and exists(select from satisfaction_control.import_receipts where target_id=:'other_lot')
  and (select count(*)=2 from core.system_audit_log where entity_id=:'other_lot' and module='satisfaction') as r07_ok \gset
\if :r07_ok
\else
  do $$ begin raise exception 'Isolamento ou recibo divergente'; end $$;
\endif
-- Simulação transacional do comprovante do operador. A prova física roda separadamente.
update satisfaction_control.deletions set verified_at=clock_timestamp() where research_id=:'research';
set local role authenticated;
select public.sat06_finish_import_delete(:'research','document',:'pdf');
select public.sat06_finish_import_delete(:'research','document',:'pdf');
reset role;
select exists(select from satisfaction.batches where id=:'lot' and is_empty and status='failed' and expected_sheets=2)
  and exists(select from satisfaction.forms where research_id=:'research' and document_id is null)
  and not exists(select from satisfaction.documents where id=:'pdf')
  and exists(select from satisfaction_control.import_receipts where target_id=:'pdf') as r07_empty \gset
\if :r07_empty
\else
  do $$ begin raise exception 'Último PDF ou formulário manual divergente'; end $$;
\endif
rollback to before_r07;
set local role authenticated;
select * from public.sat05_begin(:'research',1,:'request',null,null,
  '{"expected_sheets":96,"batch_name":"Lote Único","reference_pages":{"1":[3],"2":[1]}}') \gset
\if :body_started
\else
  do $$ begin raise exception 'Transição SAT-05 divergente'; end $$;
\endif
select not body_started as repeat_no_body from public.sat05_begin(:'research',1,:'request',null,null,
  '{"expected_sheets":96,"batch_name":"Lote Único","reference_pages":{"1":[3],"2":[1]}}') \gset
\if :repeat_no_body
\else
  do $$ begin raise exception 'Transição SAT-05 divergente'; end $$;
\endif
reset role;
set session authorization satisfaction_ingest_login;
select satisfaction_ingest.seal_validated_file(:'operation_id',1,3,3,decode(repeat('ab',32),'hex'),'Pesquisa de satisfação.pdf') as file \gset
select satisfaction_ingest.seal_validated_file(:'operation_id',2,3,1,decode(repeat('ab',32),'hex'),'Arquivo duplicado.pdf') as duplicate_file \gset
select satisfaction_ingest.seal_validated_file(:'operation_id',1,3,3,decode(repeat('ab',32),'hex'),'Pesquisa de satisfação.pdf') = :'file' as same_seal \gset
\if :same_seal
\else
  do $$ begin raise exception 'Selo idempotente trocou a identidade do arquivo'; end $$;
\endif
select set_config('sat05_fixture.operation', :'operation_id', true) as operation_for_test \gset
do $$ begin
  begin
    perform satisfaction_ingest.seal_validated_file(current_setting('sat05_fixture.operation')::uuid,
      1,3,3,decode(repeat('ab',32),'hex'),'Outro nome.pdf');
    raise exception 'Selo aceitou troca de nome';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform satisfaction_ingest.seal_validated_file(current_setting('sat05_fixture.operation')::uuid,
      1,3,3,decode(repeat('ab',32),'hex'),'../Outro nome.pdf');
    raise exception 'Selo aceitou componente de caminho';
  exception when invalid_parameter_value then null;
  end;
end $$;
reset session authorization;
set local role authenticated;
select * from public.sat05_reserve(:'operation_id',:'file') \gset
select status='duplicate' and object_key is null and transfer_proof is null as generic_duplicate
  from public.sat05_reserve(:'operation_id',:'duplicate_file') \gset
\if :generic_duplicate
\else
  do $$ begin raise exception 'Conflito de hash divulgou a reserva'; end $$;
\endif
reset role;
set session authorization satisfaction_transfer_login;
create temporary table files(id uuid primary key);
insert into pg_temp.files values (:'file');
set local search_path = pg_temp, public;
select pg_catalog.set_config('request.jwt.claims', '{"role":"service_role"}', true) as spoofed_claims \gset
do $$ begin
  begin
    set role authenticated;
    raise exception 'Login privado pôde assumir papel humano';
  exception when insufficient_privilege then null;
  end;
  begin
    set session_replication_role = replica;
    raise exception 'Login privado pôde alterar o modo de replicação';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from storage.objects;
    raise exception 'Login privado pôde ler diretamente storage.objects';
  exception when insufficient_privilege then null;
  end;
end $$;
select not exists (select from satisfaction_transfer.authorize_transfer(
    :'actor',:'sess','satisfaction-originals',:'object_key','POST',pg_catalog.gen_random_uuid()))
  and not exists (select from satisfaction_transfer.authorize_transfer(
    :'actor',pg_catalog.gen_random_uuid(),'satisfaction-originals',:'object_key','POST',:'transfer_proof')) as denied_binding \gset
\if :denied_binding
\else
  do $$ begin raise exception 'Prova ou sessão divergente autorizou transferência'; end $$;
\endif
select transfer_id as post_id from satisfaction_transfer.authorize_transfer(:'actor',:'sess','satisfaction-originals',:'object_key','POST',:'transfer_proof') \gset
select pg_catalog.set_config('request.jwt.claims', :'claims', true) as restored_claims \gset
reset search_path;
reset session authorization;
set local role authenticated;
set local storage.operation = 'storage.object.upload';
insert into storage.objects(bucket_id,name,version,owner_id)
  values ('satisfaction-originals',:'object_key','sat05-synthetic-version',:'actor');
reset role;
set session authorization satisfaction_transfer_login;
select transfer_id from satisfaction_transfer.authorize_transfer(:'actor',:'sess','satisfaction-originals',:'object_key','POST',:'transfer_proof',:'post_id') \gset
reset session authorization;
select id as object_id from storage.objects where bucket_id='satisfaction-originals' and name=:'object_key' \gset
select set_config('sat05_fixture.object_id', :'object_id', true) as fixture_object \gset
do $$ begin
  begin
    update storage.objects set version = 'synthetic-replacement'
      where id = current_setting('sat05_fixture.object_id')::uuid;
    raise exception 'Instância do original foi substituída';
  exception when check_violation then null;
  end;
end $$;
set session authorization satisfaction_transfer_login;
select transfer_id as get_id from satisfaction_transfer.authorize_transfer(:'actor',:'sess','satisfaction-originals',:'object_key','GET',:'transfer_proof') \gset
reset session authorization;
set local role authenticated;
set local storage.operation = 'storage.object.get_authenticated';
select count(*)=1 as allowed_bytes_read from storage.objects where bucket_id='satisfaction-originals' and name=:'object_key' \gset
\if :allowed_bytes_read
\else
  do $$ begin raise exception 'RLS do Storage negou a conferência com débito ativo'; end $$;
\endif
reset role;
set session authorization satisfaction_transfer_login;
select transfer_id from satisfaction_transfer.authorize_transfer(:'actor',:'sess','satisfaction-originals',:'object_key','GET',:'transfer_proof',:'get_id') \gset
reset session authorization;
set session authorization satisfaction_ingest_login;
select satisfaction_ingest.record_verified_object(:'operation_id',:'file',:'get_id',:'object_id','sat05-synthetic-version',3,decode(repeat('ab',32),'hex')) is not null as verified \gset
\if :verified
\else
  do $$ begin raise exception 'Recibo sintético ausente'; end $$;
\endif
reset session authorization;
set local role authenticated;
select public.sat05_confirm(:'operation_id',:'file') = :'file'::uuid as confirmed \gset
\if :confirmed
\else
  do $$ begin raise exception 'Transição SAT-05 divergente'; end $$;
\endif
reset role;
select (select count(*) from satisfaction_control.jobs where document_id = :'file') = 1
  and (select count(*) from satisfaction.pages where document_id = :'file') = 3
  and (select disposition='reference' from satisfaction.pages where document_id=:'file' and page_number=3)
  and (select name='Lote Único' and expected_sheets=96 from satisfaction.batches where research_id=:'research')
  and (select original_name = 'Pesquisa de satisfação.pdf' and object_key = :'file' || '.pdf'
       from satisfaction.documents where id = :'file') as one_job \gset
\if :one_job
\else
  do $$ begin raise exception 'Fila e páginas divergentes'; end $$;
\endif
-- SAT-06-R05. Não remova objetos via SQL. A prova HTTP cobre o caminho físico.
savepoint before_r05;
set local role authenticated;
select set_config('sat06_fixture.research',:'research',true) as r05_research \gset
select set_config('sat06_fixture.ingress',:'file',true) as r07_ingress,
  set_config('sat06_fixture.request',:'request',true) as r05_request \gset
do $$
declare r uuid := current_setting('sat06_fixture.research')::uuid;
begin
  begin
    perform public.sat05_begin(r,1,current_setting('sat06_fixture.request')::uuid);
    raise exception 'Aceitou reuso sem os metadados';
  exception when sqlstate 'PT409' then null; end;
  if not (public.sat06_import_preview(r,'document',current_setting('sat06_fixture.ingress')::uuid)->>'processing')::boolean
    then raise exception 'Exclusão do PDF ignorou ingresso ativo'; end if;
  if not (public.sat06_delete_preview(r)->>'processing')::boolean then raise exception 'Ingresso ativo ignorado'; end if;
  begin
    perform public.sat06_begin_delete(r,public.sat06_delete_preview(r)->>'preview_version','excluir pesquisa');
    raise exception 'Permitiu excluir durante o ingresso';
  exception when sqlstate 'PT409' then null; end;
end $$;
select public.sat05_confirm(:'operation_id',null) as closed \gset
do $$
declare r uuid := current_setting('sat06_fixture.research')::uuid;
  old_version text := public.sat06_delete_preview(r)->>'preview_version';
begin
  perform public.sat04_create_manual(r,'{}','Sintético');
  begin
    perform public.sat06_begin_delete(r,old_version,'excluir pesquisa');
    raise exception 'Prévia obsoleta aceita';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.sat06_begin_delete(r,public.sat06_delete_preview(r)->>'preview_version','excluir');
    raise exception 'Frase incorreta aceita';
  exception when invalid_parameter_value then null; end;
  perform public.sat06_begin_delete(r,public.sat06_delete_preview(r)->>'preview_version','excluir pesquisa');
  begin
    perform public.sat04_create_manual(r,'{}');
    raise exception 'Pesquisa congelada aceitou alteração';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.sat06_finish_delete(r);
    raise exception 'Finalizou com arquivo presente';
  exception when sqlstate 'PT409' then null; end;
  if public.sat06_delete_state(r)->>'pending_files'<>'1' then raise exception 'Inventário divergente'; end if;
end $$;
set local storage.operation='storage.object.delete_many';
select count(*)=1 as removable from storage.objects where bucket_id='satisfaction-originals' and name=:'object_key' \gset
\if :removable
\else
  do $$ begin raise exception 'RLS não reconheceu a instância congelada'; end $$;
\endif
reset role;
insert into satisfaction.researches(unit_id,name,competence) values (:'unit','Segunda sintética','2086-08-01') returning id as second_id \gset
set local role authenticated;
select public.sat04_create_manual(:'second_id','{}','Outro sintético') as manual \gset
select public.sat04_set_research_state(:'second_id',1,true,true) as closed_version \gset
select public.sat06_begin_delete(:'second_id',public.sat06_delete_preview(:'second_id')->>'preview_version','excluir pesquisa');
select public.sat06_finish_delete(:'second_id');
select public.sat06_finish_delete(:'second_id');
reset role;
select not exists(select from satisfaction.researches where id=:'second_id')
  and exists(select from satisfaction.document_fingerprints where document_id=:'file')
  and exists(select from satisfaction_control.deletions where research_id=:'second_id' and completed_by=:'actor')
  and (select count(*)=2 from core.system_audit_log where entity_id=:'second_id' and module='satisfaction') as r05_ok \gset
\if :r05_ok
\else
  do $$ begin raise exception 'Exclusão, isolamento ou auditoria divergentes'; end $$;
\endif
rollback to before_r05;
\echo PASS SAT-06-R05: metadados, prévia, congelamento, remoção pendente, isolamento e recibo.
-- SAT-05 consumidor compartilhado: unidade vem da pesquisa. A autoridade humana continua por unidade.
savepoint shared_consumer;
-- Fixtures de concessão são gravadas pelo operador, sem a sessão humana do ensaio.
select set_config('request.jwt.claims','',true) as operator_claims \gset
do $$ declare v_role text; begin
  foreach v_role in array array['anon','authenticated','service_role'] loop
    if has_function_privilege(v_role,'satisfaction_control.register_shared_consumer(uuid,name)','execute')
        or has_function_privilege(v_role,'private.sat05_research_unit(uuid)','execute') then
      raise exception 'Registro compartilhado ou resolução de unidade concedidos a %', v_role;
    end if;
  end loop;
end $$;
select gen_random_uuid() as shared, gen_random_uuid() as shared_session,
  'satisfaction_consumer_' || left(replace(gen_random_uuid()::text, '-', ''), 16) as shared_worker \gset
insert into private.technical_provision_intents(user_id) values (:'shared');
insert into auth.users(id,raw_app_meta_data) values (:'shared','{"gg_identity_kind":"technical"}');
insert into auth.sessions(id,user_id) values (:'shared_session',:'shared');
select satisfaction_control.register_shared_consumer(:'shared',:'shared_worker') as shared_registered \gset
select satisfaction_control.bind_consumer(:'shared',:'shared_session',1) as shared_bound \gset
-- Unidade, pesquisa e trabalho criados depois do provisionamento.
select gen_random_uuid() as unit_b, gen_random_uuid() as research_b, gen_random_uuid() as batch_b,
  gen_random_uuid() as operation_b, gen_random_uuid() as file_b \gset
insert into core.units(id,code,name) values (:'unit_b','SATB-'||left(:'shared',12),'Segunda unidade sintética');
insert into core.user_role_assignments(user_id,role_id,scope_type,unit_id)
  select :'actor',id,'unit',:'unit_b' from core.roles where key='satisfaction_manager';
insert into satisfaction.researches(id,unit_id,name,competence) values (:'research_b',:'unit_b','Unidade B','2086-07-01');
insert into satisfaction.batches(id,research_id) values (:'batch_b',:'research_b');
insert into satisfaction.documents(id,research_id,batch_id,original_name,custody_state,object_key)
  values (:'file_b',:'research_b',:'batch_b','Sintético.pdf','online',:'file_b'||'.pdf');
insert into satisfaction.pages(research_id,batch_id,document_id,page_number) values (:'research_b',:'batch_b',:'file_b',1);
insert into satisfaction_control.operations select (jsonb_populate_record(o, jsonb_build_object('id',:'operation_b',
  'unit_id',:'unit_b','research_id',:'research_b','batch_id',:'batch_b','request_id',gen_random_uuid()))).*
  from satisfaction_control.operations o where o.id=:'operation_id';
insert into satisfaction_control.files select (jsonb_populate_record(f, jsonb_build_object('id',:'file_b',
  'operation_id',:'operation_b','transfer_proof',gen_random_uuid()))).* from satisfaction_control.files f where f.id=:'file';
insert into satisfaction_control.jobs(research_id,batch_id,document_id,accepted_by,permission_key)
  values (:'research_b',:'batch_b',:'file_b',:'actor','satisfaction.document.ingest');
-- A fila compartilhada é global: o ensaio não disputa com trabalhos que já existam no banco.
update satisfaction_control.jobs set state='cancelled' where state in ('queued','leased') and document_id not in (:'file',:'file_b');
select set_config('sat05_fixture.file_a',:'file',true) as file_a_set, set_config('sat05_fixture.file_b',:'file_b',true) as file_b_set \gset
insert into storage.objects(bucket_id,name,version,owner_id)
  values ('satisfaction-originals',:'file_b'||'.pdf','sat05-synthetic-b',:'actor');
savepoint two_units;

-- Primeira unidade: prova, transferência e Storage presos à própria tentativa.
set session authorization :"shared_worker";
select attempt_id as a_attempt, fence as a_fence, object_key as a_key, proof as a_proof from satisfaction_work.claim() \gset
select satisfaction_work.renew(:'a_attempt',:a_fence) is not null and not exists(select from satisfaction_work.claim()) as a_leased \gset
reset session authorization;
set session authorization satisfaction_transfer_login;
select not exists(select from satisfaction_transfer.authorize_transfer(:'shared',:'shared_session','satisfaction-originals',
  :'file_b'||'.pdf','GET',:'a_proof')) as other_denied \gset
select transfer_id as a_get from satisfaction_transfer.authorize_transfer(:'shared',:'shared_session','satisfaction-originals',
  :'a_key','GET',:'a_proof') \gset
reset session authorization;
select set_config('request.jwt.claims', json_build_object('sub',:'shared','role','authenticated',
  'session_id',:'shared_session')::text,true) as shared_claims \gset
set local storage.operation = 'storage.object.get_authenticated';
set local role authenticated;
select count(*)=1 and min(name)=:'a_key' as object_bound from storage.objects
  where bucket_id='satisfaction-originals' and name in (:'a_key',:'file_b'||'.pdf') \gset
reset role;
select set_config('request.jwt.claims','',true) as restored \gset
\if :a_leased
  \if :other_denied
    \if :object_bound
    \else
      do $$ begin raise exception 'Storage alcançou objeto de outro trabalho'; end $$;
    \endif
  \else
    do $$ begin raise exception 'Prova de um trabalho autorizou outro objeto'; end $$;
  \endif
\else
  do $$ begin raise exception 'Primeira unidade não adquirida ou fila sem limite de um trabalho'; end $$;
\endif
set session authorization :"shared_worker";
select satisfaction_work.fail(:'a_attempt',:a_fence,'processing') as a_failed \gset
select object_key = :'file_b'||'.pdf' as b_next from satisfaction_work.claim() \gset
reset session authorization;
\if :b_next
\else
  do $$ begin raise exception 'Falha da primeira unidade reteve a segunda'; end $$;
\endif
rollback to two_units;

-- Sem permissão na unidade A: trabalho suspenso e a unidade B segue.
delete from core.user_role_assignments where user_id=:'actor' and unit_id=:'unit';
set session authorization :"shared_worker";
select count(*)=0 as a_skipped from satisfaction_work.claim() \gset
select object_key = :'file_b'||'.pdf' as b_served from satisfaction_work.claim() \gset
reset session authorization;
select (select state from satisfaction_control.jobs where document_id=:'file')='suspended' as a_suspended \gset
\if :b_served
\else
  do $$ begin raise exception 'Unidade autorizada não foi atendida'; end $$;
\endif
\if :a_suspended
\else
  do $$ begin raise exception 'Trabalho sem autoridade não foi suspenso'; end $$;
\endif
rollback to two_units;

-- Unidade inativada: nenhuma aquisição, e a promoção de um lease anterior é recusada.
set session authorization :"shared_worker";
select attempt_id as c_attempt, fence as c_fence from satisfaction_work.claim() \gset
reset session authorization;
update core.units set active=false where id in (:'unit',:'unit_b');
set session authorization :"shared_worker";
select satisfaction_work.renew(:'c_attempt',:c_fence) is null as c_denied \gset
select count(*)=0 as none_first from satisfaction_work.claim() \gset
select count(*)=0 as none_second from satisfaction_work.claim() \gset
reset session authorization;
select not exists(select from satisfaction_control.jobs where document_id in (:'file',:'file_b') and state<>'suspended') as inactive_ok \gset
\if :inactive_ok
\else
  do $$ begin raise exception 'Unidade inativa conservou trabalho ativo'; end $$;
\endif
\if :c_denied
\else
  do $$ begin raise exception 'Lease de unidade inativa renovado'; end $$;
\endif
rollback to two_units;

-- Original indisponível não repete indefinidamente o mesmo item.
update satisfaction_control.files set state='expired', confirmed_at=null, object_id=null, object_version=null, verified_at=null
  where id=:'file';
set session authorization :"shared_worker";
select count(*)=0 as missing_skipped from satisfaction_work.claim() \gset
select object_key = :'file_b'||'.pdf' as b_after_missing from satisfaction_work.claim() \gset
reset session authorization;
\if :b_after_missing
\else
  do $$ begin raise exception 'Original indisponível bloqueou a fila'; end $$;
\endif
rollback to shared_consumer;
\echo PASS SAT-05 compartilhado: unidades em sequência, autoridade por unidade, prova vinculada, inativação e fila sem bloqueio.
select gen_random_uuid() as technical, gen_random_uuid() as technical_session,
  'satisfaction_consumer_' || left(replace(gen_random_uuid()::text, '-', ''), 16) as worker \gset
insert into private.technical_provision_intents(user_id) values (:'technical');
insert into auth.users(id,raw_app_meta_data) values (:'technical','{"gg_identity_kind":"technical"}');
insert into auth.sessions(id,user_id) values (:'technical_session',:'technical');
select satisfaction_control.register_consumer(:'technical',:'worker',:'unit') as registered \gset
grant usage on schema satisfaction_work to :"worker";
grant execute on function satisfaction_work.claim(), satisfaction_work.renew(uuid,bigint) to :"worker";
select set_config('sat05_fixture.worker',:'worker',true) as tested_worker \gset
do $$
declare
  v_role record;
  v_actual oid[];
  v_expected oid[];
begin
  for v_role in select * from pg_roles
    where rolname in ('satisfaction_ingest_login','satisfaction_transfer_login',current_setting('sat05_fixture.worker'))
  loop
    if v_role.rolcanlogin or v_role.rolconnlimit <> 2 or v_role.rolinherit
        or v_role.rolsuper or v_role.rolcreaterole or v_role.rolcreatedb or v_role.rolreplication or v_role.rolbypassrls
        or exists (select 1 from pg_auth_members m where m.member=v_role.oid or (
          m.roleid=v_role.oid and (m.member <> 'postgres'::regrole
            or m.inherit_option or m.set_option or not m.admin_option)))
        or not has_database_privilege(v_role.oid,current_database(),'CONNECT')
        or not has_database_privilege(v_role.oid,current_database(),'TEMP')
        or has_database_privilege(v_role.oid,current_database(),'CREATE')
        or exists (select 1 from pg_namespace n where n.nspname !~ '^pg_temp_' and has_schema_privilege(v_role.oid,n.oid,'CREATE')) then
      raise exception 'Atributo, membership ou criação de schema indevida';
    end if;
    if exists (
      select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
        and has_schema_privilege(v_role.oid,n.oid,'USAGE') and case when c.relkind='S'
          then has_sequence_privilege(v_role.oid,c.oid,'USAGE,SELECT,UPDATE')
          when c.relkind in ('r','v','m','f','p') then
            has_table_privilege(v_role.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            or has_any_column_privilege(v_role.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
          else false end
    ) then raise exception 'Grants diretos de dados indevidos'; end if;
    select array_agg(p.oid order by p.oid) into v_actual
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname not in ('pg_catalog','information_schema')
        and has_schema_privilege(v_role.oid,n.oid,'USAGE') and has_function_privilege(v_role.oid,p.oid,'EXECUTE');
    v_expected := case v_role.rolname
      when 'satisfaction_ingest_login' then array[
        'satisfaction_ingest.seal_validated_file(uuid,integer,integer,integer,bytea,text)'::regprocedure,
        'satisfaction_ingest.record_verified_object(uuid,uuid,uuid,uuid,text,integer,bytea)'::regprocedure]::oid[]
      when 'satisfaction_transfer_login' then array[
        'satisfaction_transfer.authorize_transfer(uuid,uuid,text,text,text,uuid,uuid)'::regprocedure]::oid[]
      else array['satisfaction_work.claim()'::regprocedure,'satisfaction_work.renew(uuid,bigint)'::regprocedure,
        'satisfaction_work.plan_evidence(uuid,bigint,integer,text,text,text,integer,bytea)'::regprocedure,
        'satisfaction_work.complete(uuid,bigint,jsonb)'::regprocedure,
        'satisfaction_work.fail(uuid,bigint,text)'::regprocedure]::oid[] end;
    if v_actual is distinct from (select array_agg(x order by x) from unnest(v_expected) x) then
      raise exception 'Assinaturas de aplicação efetivas divergentes para %',v_role.rolname;
    end if;
    if exists (
      select 1 from pg_proc p where p.pronamespace='pg_catalog'::regnamespace
        and p.proname in ('lo_create','lo_creat','lo_from_bytea','lo_import','pg_logical_emit_message')
        and has_function_privilege(v_role.oid,p.oid,'EXECUTE')
    ) then raise exception 'Acesso indevido à criação de Large Objects ou mensagens no WAL'; end if;
  end loop;
end $$;
\echo PASS SAT-05 ACLs: três perfis efetivos, sem grants de dados, escrita de Large Objects ou emissão no WAL.
select satisfaction_control.bind_consumer(:'technical',:'technical_session',1) as bound \gset
-- SAT-09: um consumidor de outra unidade, com vínculo válido, não alcança o trabalho.
select gen_random_uuid() as foreign_unit, gen_random_uuid() as foreign_technical,
  gen_random_uuid() as foreign_session,
  'satisfaction_consumer_' || left(replace(gen_random_uuid()::text, '-', ''), 16) as foreign_worker \gset
insert into core.units(id,code,name) values (:'foreign_unit','SAT09-'||left(:'foreign_technical',12),'Unidade alheia sintética');
insert into private.technical_provision_intents(user_id) values (:'foreign_technical');
insert into auth.users(id,raw_app_meta_data) values (:'foreign_technical','{"gg_identity_kind":"technical"}');
insert into auth.sessions(id,user_id) values (:'foreign_session',:'foreign_technical');
select satisfaction_control.register_consumer(:'foreign_technical',:'foreign_worker',:'foreign_unit') as foreign_registered \gset
select satisfaction_control.bind_consumer(:'foreign_technical',:'foreign_session',1) as foreign_bound \gset
set session authorization :"foreign_worker";
select count(*)=0 as isolated from satisfaction_work.claim() \gset
reset session authorization;
\if :isolated
\else
  do $$ begin raise exception 'Consumidor de outra unidade adquiriu trabalho'; end $$;
\endif
set session authorization :"worker";
select attempt_id, fence from satisfaction_work.claim() \gset
select satisfaction_work.renew(:'attempt_id',:fence) is not null as renewed \gset
\if :renewed
\else
  do $$ begin raise exception 'Lease inicial indisponível'; end $$;
\endif
reset session authorization;
set session authorization :"foreign_worker";
select satisfaction_work.renew(:'attempt_id',:fence) is null
  and not satisfaction_work.fail(:'attempt_id',:fence,'processing') as foreign_denied \gset
reset session authorization;
\if :foreign_denied
\else
  do $$ begin raise exception 'Consumidor alheio atuou no lease de outra unidade'; end $$;
\endif
\echo PASS SAT-09 isolamento: consumidor de outra unidade não adquire, renova nem encerra o trabalho.
select satisfaction_control.disable_consumer(:'technical',1) = 2 as disabled \gset
\if :disabled
\else
  do $$ begin raise exception 'Revogação não avançou a geração'; end $$;
\endif
set session authorization :"worker";
select satisfaction_work.renew(:'attempt_id',:fence) is null as denied \gset
\if :denied
\else
  do $$ begin raise exception 'Conexão antiga conservou autoridade'; end $$;
\endif
reset session authorization;
select gen_random_uuid() as next_session \gset
insert into auth.sessions(id,user_id) values (:'next_session',:'technical');
select satisfaction_control.bind_consumer(:'technical',:'next_session',2) as rebound \gset
update satisfaction_control.attempts set expires_at=clock_timestamp()-interval '1 second' where id=:'attempt_id';
select jsonb_build_object(
  'pages',jsonb_build_array(jsonb_build_object('page',1,'status','recognized','algorithm','omr-2.5.0-hibrido-rc.2',
    'raster_sha256',repeat('cd',32),'comment_status','none','rows',
    (select jsonb_agg(jsonb_build_object('indicator',code,'state','blank','confirmed','[]'::jsonb) order by ordinal)
      from satisfaction.indicators where model='modelo_01')),
    jsonb_build_object('page',3,'status','geometry','algorithm','omr-2.5.0-hibrido-rc.2','reason','columns'),
    jsonb_build_object('page',2,'status','geometry','algorithm','omr-2.5.0-hibrido-rc.2','reason','columns')),
  'evidence','[]'::jsonb
) as synthetic_result \gset
set session authorization :"worker";
select attempt_id as next_attempt, fence as next_fence from satisfaction_work.claim() \gset
select satisfaction_work.complete(:'next_attempt',:next_fence,:'synthetic_result') as promoted \gset
\if :promoted
\else
  do $$ begin raise exception 'Promoção sintética indisponível'; end $$;
\endif
reset session authorization;
set constraints all immediate;
select count(*) = 8 as atomic_answers from satisfaction.forms f join satisfaction.answers a on a.form_id=f.id
  where f.document_id=:'file' \gset
\if :atomic_answers
\else
  do $$ begin raise exception 'Promoção parcial das respostas'; end $$;
\endif
set constraints all deferred;
-- SAT-06-R06-B: falha na última escrita deve reverter inclusive a transcrição.
savepoint before_recovery;
select set_config('sat06_fixture.research',:'research',true) as fixture_research \gset
select set_config('sat06_fixture.file',:'file',true) as fixture_file,
  set_config('sat06_fixture.payload',jsonb_build_object('comment','transcribe','text','Texto sintético',
    'comment_version',0,'marks',jsonb_object_agg(code,case when ordinal=1 then '[]'::jsonb
      else '["insatisfeito","satisfeito"]'::jsonb end))::text,true) as fixture_payload
  from satisfaction.indicators where model='modelo_01' \gset
-- SAT-M01: habilitação, modelo indisponível, troca só com a pesquisa vazia e catálogo exato por modelo.
savepoint sat_m01;
do $$
declare r uuid := current_setting('sat06_fixture.research')::uuid;
  unit uuid; f uuid;
begin
  select unit_id into unit from satisfaction.researches where id=r;
  if not exists (select from satisfaction.form_models where code='modelo_02' and available) then
    raise exception 'Modelo 02 não habilitado pela migration'; end if;
  -- A indisponibilidade segue como correção adiante e precisa continuar valendo no banco.
  update satisfaction.form_models set available=false where code='modelo_02';
  begin
    insert into satisfaction.researches(unit_id,name,competence,form_model) values (unit,'Indisponível','2086-08-01','modelo_02');
    raise exception 'Modelo indisponível aceito';
  exception when sqlstate '22023' then null; end;
  update satisfaction.form_models set available=true where code='modelo_02';
  begin
    update satisfaction.researches set form_model='modelo_02' where id=r;
    raise exception 'Troca com entradas aceita';
  exception when sqlstate 'PT409' then null; end;
  insert into satisfaction.researches(unit_id,name,competence,form_model)
    values (unit,'Modelo 02 sintético','2086-09-01','modelo_02') returning id into r;
  perform set_config('sat_m01.research',r::text,true);
end $$;
set local role authenticated;
do $$
declare r uuid := current_setting('sat_m01.research')::uuid;
begin
  begin
    perform public.sat04_create_manual(r,'{"apresentacao":"satisfeito"}',null);
    raise exception 'Indicador de outro modelo aceito';
  exception when sqlstate '22023' then null; end;
  perform public.sat04_create_manual(r,'{"m02_variedade":"satisfeito"}',null);
  if not exists (select from public.sat04_researches(p_research=>r) x where x.form_model='modelo_02') then
    raise exception 'Modelo ausente na listagem'; end if;
end $$;
reset role;
set constraints all immediate;
do $$
declare r uuid := current_setting('sat_m01.research')::uuid;
begin
  if (select count(*) from satisfaction.answers where research_id=r)<>10
    or exists (select from satisfaction.answers where research_id=r and indicator not like 'm02\_%') then
    raise exception 'Catálogo do Modelo 02 divergente'; end if;
  begin
    insert into satisfaction.answers(form_id,research_id,indicator,state)
      select id,r,'apresentacao','blank' from satisfaction.forms where research_id=r;
    raise exception 'Resposta de outro modelo aceita';
  exception when check_violation then null; end;
end $$;
-- Recuperação de uma página de pesquisa do Modelo 02. A decisão grava as respostas uma a uma,
-- por isso a conferência do catálogo volta a ser adiada até o fim.
set constraints all deferred;
do $$
declare r uuid := current_setting('sat_m01.research')::uuid; b uuid; d uuid := gen_random_uuid();
begin
  insert into satisfaction.batches(research_id,status) values (r,'completed') returning id into b;
  insert into satisfaction.documents(id,research_id,batch_id,original_name,byte_size)
    values (d,r,b,'sintetico-modelo-02.pdf',1);
  insert into satisfaction.pages(research_id,batch_id,document_id,page_number,status,recovery_state,reason_code)
    values (r,b,d,1,'failed','pending','incompatible_model');
  perform set_config('sat_m01.document',d::text,true);
  perform set_config('sat_m01.marks',(select jsonb_object_agg(code,'["satisfeito"]'::jsonb)::text
    from satisfaction.indicators where model='modelo_02'),true);
  perform set_config('sat_m01.other_marks',(select jsonb_object_agg(code,'["satisfeito"]'::jsonb)::text
    from satisfaction.indicators where model='modelo_01'),true);
end $$;
set local role authenticated;
do $$
declare
  r uuid := current_setting('sat_m01.research')::uuid;
  d uuid := current_setting('sat_m01.document')::uuid;
  marks jsonb; f jsonb; form uuid;
begin
  if (public.sat04_dashboard(p_research=>r)->>'recovered')::int<>0 then raise exception 'Página retida publicada'; end if;
  marks := current_setting('sat_m01.other_marks')::jsonb;
  begin
    perform public.sat05_decide_page(d,1,0,gen_random_uuid(),'save',null,
      jsonb_build_object('comment','none','text',null,'comment_version',0,'marks',marks));
    raise exception 'Recuperação com catálogo de outro modelo aceita';
  exception when sqlstate '22023' then null; end;
  marks := current_setting('sat_m01.marks')::jsonb;
  perform public.sat05_decide_page(d,1,0,gen_random_uuid(),'save',null,
    jsonb_build_object('comment','transcribe','text','Comentário sintético do Modelo 02','comment_version',0,'marks',marks));
  select form_id into strict form from public.sat06_pages(r,null,d,1) where received_at is not null;
  f := public.sat04_form(form);
  if jsonb_array_length(f->'answers')<>10 or f->>'body' is distinct from 'Comentário sintético do Modelo 02'
    or exists (select from jsonb_array_elements(f->'answers') a where a->>'indicator' not like 'm02\_%')
    then raise exception 'Recuperação do Modelo 02 divergente'; end if;
  -- Página recuperada de leitura recusada não entra na revisão de votos.
  begin
    perform public.sat04_review_answer(form,'m02_variedade',1,'valid','insatisfeito');
    raise exception 'Revisão de página recuperada aceita';
  exception when sqlstate 'PT409' then null; end;
  if (select sum((g->>'total')::int) from jsonb_array_elements(public.sat04_dashboard(p_research=>r)->'groups') g
      -- Dez votos da página recuperada e um do cadastro manual feito acima.
      where g->>'state'='valid')<>11 then raise exception 'Totais do Modelo 02 divergentes'; end if;
end $$;
reset role;
set constraints all immediate;
rollback to sat_m01;
\echo PASS SAT-M01: disponibilidade, bloqueio do modelo, catálogo exato e recuperação do Modelo 02.
savepoint without_scope;
delete from core.user_role_assignments where user_id=:'actor' and unit_id=:'unit';
set local role authenticated;
do $$ begin
  perform public.sat05_decide_page(current_setting('sat06_fixture.file')::uuid,2,0,gen_random_uuid(),'save',
    null,current_setting('sat06_fixture.payload')::jsonb);
  raise exception 'Recuperação sem escopo aceita';
exception when insufficient_privilege then null;
end $$;
rollback to without_scope;
create function pg_temp.reject_decision() returns trigger language plpgsql as $$
begin raise exception 'Falha sintética' using errcode='P0606'; end $$;
create trigger reject_decision before insert on satisfaction.page_decisions
  for each row execute function pg_temp.reject_decision();
set local role authenticated;
do $$ begin
  perform public.sat05_decide_page(current_setting('sat06_fixture.file')::uuid,2,0,gen_random_uuid(),'save',
    null,current_setting('sat06_fixture.payload')::jsonb);
  raise exception 'Falha final não exercitada';
exception when sqlstate 'P0606' then null;
end $$;
reset role;
do $$ begin
  if exists(select from satisfaction.forms where document_id=current_setting('sat06_fixture.file')::uuid and page_number=2)
    or exists(select from satisfaction.pages where document_id=current_setting('sat06_fixture.file')::uuid
      and page_number=2 and recovery_version<>0) then raise exception 'Recuperação parcial'; end if;
end $$;
drop trigger reject_decision on satisfaction.page_decisions;
set local role authenticated;
do $$
declare
  doc uuid := current_setting('sat06_fixture.file')::uuid;
  payload jsonb := current_setting('sat06_fixture.payload')::jsonb;
  req uuid := gen_random_uuid();
  r uuid := current_setting('sat06_fixture.research')::uuid;
  f jsonb;
  totals jsonb;
begin
  for i in 1..2 loop
    if public.sat05_decide_page(doc,2,0,req,'save',null,payload)<>1 then raise exception 'Repetição divergente'; end if;
  end loop;
  begin
    perform public.sat05_decide_page(doc,2,0,req,'save',null,payload||'{"text":"Outro"}');
    raise exception 'Repetição divergente aceita';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.sat05_decide_page(doc,2,0,gen_random_uuid(),'save',null,payload);
    raise exception 'Versão obsoleta aceita';
  exception when sqlstate 'PT409' then null; end;
  select public.sat04_form(form_id) into strict f from public.sat06_pages(r,null,doc,2) where received_at is not null;
  totals := public.sat04_dashboard(p_research=>r);
  if not exists(select from public.sat06_batches(r) where received_at is not null) then raise exception 'Lote sem data'; end if;
  if (f->>'body') is distinct from 'Texto sintético' or jsonb_array_length(f->'comment_history')<>1
    or (select count(*) from jsonb_array_elements(f->'answers') a where a->>'final_option'='satisfeito')<>7
    or (select count(*) from jsonb_array_elements(f->'answers') a where a->>'state'='blank')<>1
    or (totals->>'recovered')::int is distinct from 1 or (totals->>'forms')::int is distinct from 2
    or (totals->>'comments_registered')::int is distinct from 1 then raise exception 'Totais divergentes'; end if;
  begin
    perform public.sat05_decide_page(doc,2,1,gen_random_uuid(),'save',null,payload,
      f#>'{page_history,0,details,answer_versions}');
    raise exception 'Comentário obsoleto aceito';
  exception when sqlstate 'PT409' then null; end;
  perform public.sat05_decide_page(doc,2,1,gen_random_uuid(),'undo','Teste sintético');
  if public.sat04_form((f->>'id')::uuid)->>'body' is not null then raise exception 'Comentário residual'; end if;
  perform public.sat05_decide_page(doc,2,2,gen_random_uuid(),'save',null,
    payload||'{"comment":"later","text":null,"comment_version":2}',
    public.sat04_form((f->>'id')::uuid)#>'{page_history,1,details,answer_versions}');
  if public.sat04_form((f->>'id')::uuid)->>'comment_state' is distinct from 'pending' then
    raise exception 'Pendência perdida'; end if;
  -- R02: o adaptador reconstrói a recuperação anterior por estes campos do histórico. Troca marcas
  -- sem trocar a alternativa consolidada, desfaz e confere o que a RPC preserva.
  f := public.sat04_form((f->>'id')::uuid);
  perform public.sat05_decide_page(doc,2,3,gen_random_uuid(),'save',null,
    payload||jsonb_build_object('text','Segunda','comment_version',3,
      'marks',jsonb_set(payload->'marks','{sabor}','["razoavel","satisfeito"]')),
    f#>'{page_history,2,details,answer_versions}');
  perform public.sat05_decide_page(doc,2,4,gen_random_uuid(),'undo','Teste sintético');
  f := public.sat04_form((f->>'id')::uuid);
  if f#>'{page_history,2,details,marks,sabor}' is distinct from '["satisfeito","insatisfeito"]'::jsonb
    or f#>'{page_history,3,details,marks,sabor}' is distinct from '["satisfeito","razoavel"]'::jsonb
    or f#>'{page_history,3,details,answer_versions}' is distinct from f#>'{page_history,2,details,answer_versions}'
    or f#>'{page_history,4,details,answer_versions}' is distinct from f#>'{page_history,3,details,answer_versions}'
    or f#>>'{page_history,4,details,previous_answers,sabor,option}' is distinct from 'satisfeito'
    or f#>>'{page_history,3,details,previous_answers,sabor,state}' is distinct from 'valid'
    or f#>>'{page_history,2,details,comment}' is distinct from 'later'
    or f#>>'{page_history,3,details,previous_comment_version}' is distinct from '3'
    or f#>>'{page_history,4,details,comment_version}' is distinct from '5'
    or f->>'comment_state' is distinct from 'pending' then
    raise exception 'Histórico insuficiente para restaurar a recuperação anterior'; end if;
end $$;
reset role;
rollback to before_recovery;
\echo PASS SAT-06-R06-B: atomicidade, idempotência, conflitos, comentário, marcas e totais.
select gen_random_uuid() as recover,gen_random_uuid() as undo,
  jsonb_object_agg(code,jsonb_build_object('state','valid','option','satisfeito')) as recovered_answers
  from satisfaction.indicators where model='modelo_01' \gset
set local role authenticated;
select public.sat05_decide_page(:'file',2,0,:'recover','save',null,:'recovered_answers',null)=1 as recovered \gset
\if :recovered
\else
  do $$ begin raise exception 'Recuperação sintética indisponível'; end $$;
\endif
select public.sat05_decide_page(:'file',2,1,:'undo','undo','Revisão de fixture',null,null)=2 as undone \gset
\if :undone
\else
  do $$ begin raise exception 'Desfazer recuperação sintética indisponível'; end $$;
\endif
reset role;
set constraints all immediate;
select count(*) = 8 and min(f.id::text)=max(f.id::text) as retained_answers from satisfaction.forms f join satisfaction.answers a on a.form_id=f.id
  where f.document_id=:'file' and f.page_number=2 and a.state='excluded' \gset
\if :retained_answers
\else
  do $$ begin raise exception 'O desfazer não preservou o formulário e as oito respostas'; end $$;
\endif
select id as retained_form from satisfaction.forms where document_id=:'file' and page_number=2 \gset
select gen_random_uuid() as rescan, jsonb_build_object('pages', jsonb_build_array(
   (:'synthetic_result'::jsonb #> '{pages,0}') || '{"page":2}'::jsonb), 'evidence','[]'::jsonb) as reread_result \gset
set local role authenticated;
select public.sat05_decide_page(:'file',2,2,:'rescan','rescan','Releitura da página desfeita') = 3 as rescanned \gset
\if :rescanned
\else
  do $$ begin raise exception 'Releitura da página desfeita não foi autorizada'; end $$;
\endif
reset role;
set session authorization :"worker";
select attempt_id as rescan_attempt, fence as rescan_fence from satisfaction_work.claim() \gset
select satisfaction_work.complete(:'rescan_attempt',:rescan_fence,:'reread_result') as reread \gset
\if :reread
\else
  do $$ begin raise exception 'Releitura não concluiu o trabalho'; end $$;
\endif
reset session authorization;
set constraints all immediate;
select
  (select f.published and f.page_status='recognized' and f.recovery_version=3 from satisfaction.form_scope f where f.id=:'retained_form')
  and (select count(*)=8 and bool_and(a.state='blank' and a.version=3) from satisfaction.answers a where a.form_id=:'retained_form')
  and (select count(*)=8 from satisfaction.answer_readings a where a.form_id=:'retained_form')
  and (select count(*)=8 from satisfaction.answer_revisions a where a.form_id=:'retained_form')
  and (select count(*)=3 from satisfaction.page_decisions where document_id=:'file' and page_number=2)
  and (select count(*)=2 from satisfaction.page_attempts where document_id=:'file' and page_number=2) as preserved \gset
\if :preserved
\else
  do $$ begin raise exception 'Releitura não preservou identidade, histórico, versões ou publicação'; end $$;
\endif
\echo PASS SAT-05 ledger: abertura, selo, reserva, débito, recibo, lease, revogação, promoção, recuperação, desfazer e releitura.
rollback;
