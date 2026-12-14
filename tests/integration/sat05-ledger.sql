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
set local role authenticated;
select * from public.sat05_begin(:'research',1,:'request') \gset
\if :body_started
\else
  do $$ begin raise exception 'Transição SAT-05 divergente'; end $$;
\endif
select not body_started as repeat_no_body from public.sat05_begin(:'research',1,:'request') \gset
\if :repeat_no_body
\else
  do $$ begin raise exception 'Transição SAT-05 divergente'; end $$;
\endif
reset role;
set session authorization satisfaction_ingest_login;
select satisfaction_ingest.seal_validated_file(:'operation_id',1,3,1,decode(repeat('ab',32),'hex')) as file \gset
select satisfaction_ingest.seal_validated_file(:'operation_id',2,3,1,decode(repeat('ab',32),'hex')) as duplicate_file \gset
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
select transfer_id as post_id from satisfaction_transfer.authorize_transfer(:'actor',:'sess','satisfaction-originals',:'object_key','POST',:'transfer_proof') \gset
select transfer_id from satisfaction_transfer.authorize_transfer(:'actor',:'sess','satisfaction-originals',:'object_key','POST',:'transfer_proof',:'post_id') \gset
reset session authorization;
insert into storage.objects(bucket_id,name,version) values ('satisfaction-originals',:'object_key','sat05-synthetic-version') returning id as object_id \gset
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
  and (select count(*) from satisfaction.pages where document_id = :'file') = 1 as one_job \gset
\if :one_job
\else
  do $$ begin raise exception 'Fila e páginas divergentes'; end $$;
\endif
select gen_random_uuid() as technical, gen_random_uuid() as technical_session,
  'satisfaction_consumer_' || left(replace(gen_random_uuid()::text, '-', ''), 16) as worker \gset
insert into private.technical_provision_intents(user_id) values (:'technical');
insert into auth.users(id,raw_app_meta_data) values (:'technical','{"gg_identity_kind":"technical"}');
insert into auth.sessions(id,user_id) values (:'technical_session',:'technical');
select satisfaction_control.register_consumer(:'technical',:'worker',:'unit') as registered \gset
grant usage on schema satisfaction_work to :"worker";
grant execute on function satisfaction_work.claim(), satisfaction_work.renew(uuid,bigint) to :"worker";
select satisfaction_control.bind_consumer(:'technical',:'technical_session',1) as bound \gset
set session authorization :"worker";
select attempt_id, fence from satisfaction_work.claim() \gset
select satisfaction_work.renew(:'attempt_id',:fence) is not null as renewed \gset
\if :renewed
\else
  do $$ begin raise exception 'Lease inicial indisponível'; end $$;
\endif
reset session authorization;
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
\echo PASS SAT-05 ledger: abertura única, selo, reserva, débito, recibo, fila, lease e negação após revogação sintética.
rollback;
