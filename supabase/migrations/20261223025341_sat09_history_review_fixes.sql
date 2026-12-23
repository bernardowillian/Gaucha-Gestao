begin;
-- SAT-09. Correções da revisão da SAT-07: nome reservado, revisões de comentários
-- e data original das evidências históricas. Não altera dados já gravados.
-- O nome das reservas anteriores não é conhecido e permanece nulo até a retomada.
alter table satisfaction_history.transfers add column name_key text collate pg_catalog."C";
create unique index sat09_transfers_pending_name on satisfaction_history.transfers(unit_id,name_key)
 where published_at is null;

create or replace function satisfaction_history.publish(t satisfaction_history.transfers,p jsonb)
returns jsonb language plpgsql set search_path='' set timezone='UTC' as $$
declare
 r jsonb:=p->'research'; b jsonb; n bigint; result jsonb; snapshot_hash jsonb;
begin
 insert into satisfaction.researches(id,unit_id,name,competence,created_at,updated_at,history_id)
 values(t.id,t.unit_id,r->>'name',(r->>'reference_date')::date,(r->>'created_at')::timestamptz,
 (r->>'updated_at')::timestamptz,t.id);
 for b in select value from jsonb_array_elements(p->'batches') order by (value->>'number')::bigint loop
   n:=(b->>'number')::bigint;
   update satisfaction.researches set last_batch_number=n-1 where id=t.id and last_batch_number<n;
   if not found then raise exception 'Sequência histórica inválida'; end if;
   insert into satisfaction.batches(id,research_id,name,status,expected_sheets,is_empty,received_at,created_at,finalized_at,history_id)
   values((b->>'id')::uuid,t.id,b->>'name',(b->>'status')::satisfaction.batch_status,
    (b->>'expected_sheets')::integer,(b->>'is_empty')::boolean,null,(b->>'created_at')::timestamptz,
    (b->>'finalized_at')::timestamptz,t.id);
 end loop;
 insert into satisfaction.documents(id,research_id,batch_id,original_name,received_at,byte_size,custody_state,object_key,history_id)
 select a.id,t.id,(d->>'batch_id')::uuid,d->>'original_name',(d->>'received_at')::timestamptz,a.bytes,'online',a.name,t.id
 from jsonb_array_elements(p->'documents') d join satisfaction_history.assets a
   on a.id=(d->>'id')::uuid and a.transfer=t.id and a.kind='pdf';
 insert into satisfaction.document_fingerprints(sha256,document_id)
 select decode(hash,'hex'),id from satisfaction_history.assets where transfer=t.id and kind='pdf';
 insert into satisfaction.pages(research_id,batch_id,document_id,page_number,status,disposition,recovery_state,recovery_version,comment_possible,reason_code,raster_sha256)
 select t.id,x.batch_id,x.document_id,x.page_number,x.status,x.disposition,x.recovery_state,x.recovery_version,
 x.comment_possible,x.reason_code,x.raster_sha256 from jsonb_populate_recordset(null::satisfaction.pages,p->'pages') x;
 insert into satisfaction.forms(id,research_id,batch_id,document_id,page_number,created_at,created_by,history_id,missing_page)
 select x.id,t.id,x.batch_id,x.document_id,x.page_number,x.created_at,null,t.id,x.missing_page
 from jsonb_populate_recordset(null::satisfaction.forms,p->'forms') x;
 insert into satisfaction.answers(form_id,research_id,indicator,state,final_option,version)
 select x.form_id,t.id,x.indicator,x.state,x.final_option,x.version
 from jsonb_populate_recordset(null::satisfaction.answers,p->'answers') x;
 insert into satisfaction.answer_revisions(form_id,research_id,indicator,version,previous_state,previous_option,state,final_option,decided_at,actor_id,history_id)
 select x.form_id,t.id,x.indicator,x.version,x.previous_state,x.previous_option,x.state,x.final_option,x.decided_at,null,t.id
 from jsonb_populate_recordset(null::satisfaction.answer_revisions,p->'answer_revisions') x;
 insert into satisfaction.comment_revisions(form_id,research_id,version,state,body,detected,decided_at,actor_id,history_id)
 select x.form_id,t.id,x.version,x.state,x.body,x.detected,x.decided_at,null,t.id
 from jsonb_populate_recordset(null::satisfaction.comment_revisions,p->'comment_revisions') x;
 insert into satisfaction.page_decisions(document_id,page_number,version,request_id,action,justification,details,decided_at,actor_id,history_id)
 select x.document_id,x.page_number,x.version,x.request_id,x.action,x.justification,x.details,x.decided_at,null,t.id
 from jsonb_populate_recordset(null::satisfaction.page_decisions,p->'page_decisions') x
 join satisfaction.documents d on d.id=x.document_id and d.research_id=t.id;
 if not found and jsonb_array_length(p->'page_decisions')>0 then raise exception 'Página sem destino'; end if;
 insert into satisfaction.page_attempts
 select x.* from jsonb_populate_recordset(null::satisfaction.page_attempts,p->'page_attempts') x
 join satisfaction.documents d on d.id=x.document_id and d.research_id=t.id;
 insert into satisfaction.answer_readings
 select x.* from jsonb_populate_recordset(null::satisfaction.answer_readings,p->'answer_readings') x
 join satisfaction.forms f on f.id=x.form_id and f.research_id=t.id;
 insert into satisfaction_history.records
 select x.id,t.id,x.batch_id,x.document_id,x.form_id,x.source_table,x.source_key,x.payload
 from jsonb_populate_recordset(null::satisfaction_history.records,p->'records') x;
 if exists(select from satisfaction_history.records h where h.research_id=t.id and
   (h.batch_id is not null and not exists(select from satisfaction.batches where id=h.batch_id and research_id=t.id)
   or h.document_id is not null and not exists(select from satisfaction.documents where id=h.document_id and research_id=t.id)
   or h.form_id is not null and not exists(select from satisfaction.forms where id=h.form_id and research_id=t.id)))
 or exists(select from satisfaction_history.assets a where a.transfer=t.id and a.document_id is not null
    and not exists(select from satisfaction.documents where id=a.document_id and research_id=t.id))
 then raise exception 'Vínculo histórico inválido'; end if;
 update satisfaction.researches set last_batch_number=(r->>'last_batch_number')::bigint,
 closed_at=(r->>'closed_at')::timestamptz where id=t.id;
 -- Comparação no banco dos conjuntos de formulários publicados e votos individuais.
 if exists(select source_table,source_key,payload,batch_id,document_id,form_id from satisfaction_history.records where research_id=t.id
    except select source_table,source_key,payload,batch_id,document_id,form_id from jsonb_populate_recordset(null::satisfaction_history.records,p->'records'))
 or (select count(*) from satisfaction_history.records where research_id=t.id)<>jsonb_array_length(p->'records')
 or (select coalesce(jsonb_agg(id order by id),'[]') from satisfaction.form_scope where research_id=t.id and published)
      is distinct from p->'published'
 or (select count(*) from satisfaction.answers where research_id=t.id)<>jsonb_array_length(p->'answers')
 or (select count(*) from satisfaction.forms where research_id=t.id)<>jsonb_array_length(p->'forms')
 or (select count(*) from satisfaction.documents where research_id=t.id)<>jsonb_array_length(p->'documents')
 or (select count(*) from satisfaction.page_decisions where history_id=t.id)<>jsonb_array_length(p->'page_decisions')
 or (select count(*) from satisfaction.page_attempts a join satisfaction.documents d on d.id=a.document_id where d.research_id=t.id)<>jsonb_array_length(p->'page_attempts')
 or (select count(*) from satisfaction.answer_readings a join satisfaction.forms f on f.id=a.form_id where f.research_id=t.id)<>jsonb_array_length(p->'answer_readings')
 or exists(select form_id,indicator,state,final_option,version from satisfaction.answers where research_id=t.id
    except select form_id,indicator,state,final_option,version from jsonb_populate_recordset(null::satisfaction.answers,p->'answers'))
 -- Revisões publicadas iguais às do plano, sem faltas nem acréscimos.
 or (select count(*) from satisfaction.comment_revisions where research_id=t.id)<>jsonb_array_length(p->'comment_revisions')
 or exists(select form_id,version,state,body,detected,decided_at from jsonb_populate_recordset(null::satisfaction.comment_revisions,p->'comment_revisions')
    except select form_id,version,state,body,detected,decided_at from satisfaction.comment_revisions where research_id=t.id)
 -- A última revisão sustenta o registro corrente preservado. removed e pending
 -- correspondem a dismissed. A classificação não é comparada.
 or exists(select from satisfaction_history.records h left join lateral (
      select v.state,v.body from satisfaction.comment_revisions v where v.form_id=h.form_id order by v.version desc limit 1
    ) v on true
    where h.research_id=t.id and h.source_table='survey_comments'
     and (case when v.state is null then null when v.state='transcribed' then 'transcribed' else 'dismissed' end,v.body)
       is distinct from (h.payload->>'state',h.payload->>'text'))
 -- A sequência publicada reproduz as revisões originais preservadas, na ordem dos
 -- IDs do legado. Comentário sem revisão anterior gera uma, do registro corrente.
 or exists(
   with original as (
     select form_id,row_number() over(partition by form_id order by (payload->>'id')::bigint) version,
       payload->>'state' state,payload->>'text' body,(payload->>'at')::timestamptz decided_at
     from satisfaction_history.records where research_id=t.id and source_table='comment_revisions'
   ), current_comment as (
     select form_id,(payload->>'detected')::boolean detected,payload->>'state' state,payload->>'text' body,
       (payload->>'updated_at')::timestamptz decided_at
     from satisfaction_history.records where research_id=t.id and source_table='survey_comments'
   ), expected as (
     select o.form_id,o.version,o.state,o.body,c.detected,o.decided_at
     from original o left join current_comment c on c.form_id=o.form_id
     union all
     select c.form_id,1,c.state,c.body,c.detected,c.decided_at
     from current_comment c where not exists(select from original o where o.form_id=c.form_id)
   ), published as (
     select form_id,version,state,body,detected,decided_at
     from satisfaction.comment_revisions where research_id=t.id
   )
   (select * from expected except select * from published)
   union all
   (select * from published except select * from expected))
 then raise exception 'Divergência na reconciliação'; end if;
 snapshot_hash:=satisfaction_history.snapshot(t.id);
 result:=jsonb_build_object('research',t.id,'unit',t.unit_id,'origin',t.origin,'campaign',t.campaign,
  'assets',p->'assets','provenance',p->'provenance','format_version',p->'format_version','executor',t.executor,'package',t.package,'manifest',p->'manifest','map',p->'map','report',p->'report','state',snapshot_hash);
 update satisfaction_history.transfers set receipt=result,published_at=clock_timestamp() where id=t.id;
 insert into core.system_audit_log(actor_user_id,module,action,entity_type,entity_id,unit_id,metadata)
 values(t.executor,'satisfaction','history_import','research',t.id::text,t.unit_id,jsonb_build_object('package',t.package));
 return result;
end $$;

create or replace function satisfaction_history.run(proof_id uuid,body text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
 token satisfaction_history.tickets; t satisfaction_history.transfers; a satisfaction_history.assets;
 req jsonb; p jsonb; op text; rid uuid; unit_version bigint; binding text; nonce_id uuid; plan_hash text;
 debit satisfaction_history.debits; obj record; verb text; current_generation bigint; title_key text;
begin
 if session_user<>'satisfaction_history_login' or octet_length(body)>268435456 then raise insufficient_privilege; end if;
 delete from satisfaction_history.tickets where proof=proof_id and expires>clock_timestamp()
  and digest=encode(sha256(convert_to(body,'UTF8')),'hex') returning * into token;
 if not found then raise insufficient_privilege; end if;
 current_generation:=satisfaction_history.authority(token.actor,token.sid,token.unit_id);
 if current_generation is distinct from token.generation then raise insufficient_privilege; end if;
 req:=body::jsonb; op:=req->>'op'; rid:=(req->>'id')::uuid; p:=req->'plan';
 perform pg_advisory_xact_lock(hashtextextended('sat07:'||rid::text,0));
 select * into t from satisfaction_history.transfers where id=rid for update;
 if t.id is not null and (t.unit_id<>token.unit_id or t.package is distinct from req->>'package') then
   raise exception 'Conflito histórico' using errcode='PT409';
 end if;
 if op in ('preview','reserve','publish') then
   if op='reserve' then
     perform pg_advisory_xact_lock(hashtextextended('sat07:reservas',0));
   end if;
   select version into strict unit_version from core.units where id=token.unit_id and active
     and satisfaction.research_name_key(name)=p->>'unit_key' for share;
   plan_hash:=encode(sha256(convert_to(p::text,'UTF8')),'hex');
   title_key:=satisfaction.research_name_key(p#>>'{research,name}');
   binding:=encode(sha256(convert_to(jsonb_build_array(plan_hash,token.actor,token.sid,token.generation,
     rid,token.unit_id,unit_version,req->>'package')::text,'UTF8')),'hex');
   if token.expires<=clock_timestamp() or (t.id is not null and t.plan_hash<>plan_hash) or
     (op<>'preview' and not exists(select from satisfaction_history.previews v where v.nonce=(req->>'confirmation')::uuid
       and v.stamp=binding and v.expires>clock_timestamp())) then raise exception 'Prévia divergente'; end if;
   if t.published_at is not null then
     perform from satisfaction.researches where id=rid for update;
     if not found or t.receipt->'state' is distinct from satisfaction_history.snapshot(rid)
       or exists(select from satisfaction_control.deletions where research_id=rid)
       or exists(select from satisfaction_history.assets x where x.transfer=rid and not exists(
         select from storage.objects o where o.bucket_id=x.bucket and o.name=x.name and o.id=x.object_id and o.version=x.version))
     then raise exception 'Estado incorporado divergente'; end if;
     return jsonb_build_object('receipt',t.receipt);
   end if;
   if exists(select from satisfaction.researches where id=rid or
        (unit_id=token.unit_id and name_key=satisfaction.research_name_key(p#>>'{research,name}')))
     or exists(select from satisfaction_history.transfers where id<>rid and
       ((origin=(p#>>'{origin,installation}')::uuid and campaign=(p#>>'{origin,campaign}')::bigint) or package=req->>'package'))
     or exists(select from jsonb_array_elements(p->'assets') x join satisfaction.document_fingerprints f
         on f.sha256=decode(x->>'hash','hex') where x->>'kind'='pdf')
     or exists(select from satisfaction_history.transfers where id<>rid and published_at is null
       and unit_id=token.unit_id and name_key=title_key)
     -- Reserva anterior à SAT-09 não tem nome conhecido. Até sua retomada,
     -- nenhuma reserva nova é aceita na mesma unidade.
     or (t.id is null and exists(select from satisfaction_history.transfers where id<>rid and published_at is null
       and unit_id=token.unit_id and name_key is null))
   then raise exception 'Conflito histórico' using errcode='PT409'; end if;
   if exists(select from satisfaction_history.assets x join satisfaction_history.transfers h on h.id=x.transfer
      join jsonb_array_elements(p->'assets') proposed on proposed->>'hash'=x.hash
      where h.id<>rid and h.published_at is null and x.kind='pdf' and proposed->>'kind'='pdf')
   then raise exception 'Reserva histórica em conflito' using errcode='PT409'; end if;
   if op='preview' then
     delete from satisfaction_history.previews where expires<=clock_timestamp();
     insert into satisfaction_history.previews(stamp) values(binding) returning nonce into nonce_id;
     return jsonb_build_object('confirmation',nonce_id);
   end if;
   if t.id is null and op='reserve' then
     if exists(select from jsonb_array_elements(p->'assets') x join storage.objects o
       on o.name=x->>'name' and o.bucket_id=x->>'bucket') then raise exception 'Chave ocupada'; end if;
     insert into satisfaction_history.transfers(id,origin,campaign,unit_id,package,plan_hash,executor,name_key)
       values(rid,(p#>>'{origin,installation}')::uuid,(p#>>'{origin,campaign}')::bigint,token.unit_id,
         req->>'package',plan_hash,token.actor,title_key) returning * into t;
     insert into satisfaction_history.assets(id,transfer,document_id,page,kind,indicator,bucket,name,bytes,hash)
       select x.id,rid,x.document_id,x.page,x.kind,x.indicator,x.bucket,x.name,x.bytes,x.hash
       from jsonb_populate_recordset(null::satisfaction_history.assets,p->'assets') x;
   end if;
   if t.executor is distinct from token.actor then raise insufficient_privilege; end if;
   -- A retomada da própria reserva anterior registra o nome do mesmo plano.
   update satisfaction_history.transfers set name_key=title_key where id=rid and name_key is null;
   if op='reserve' then return jsonb_build_object('reserved',true); end if;
   if exists(select from satisfaction_history.assets x where x.transfer=rid and
       (x.verified_at is null or not exists(select from storage.objects o where o.bucket_id=x.bucket and o.name=x.name
          and o.id=x.object_id and o.version=x.version)))
     or exists(select from satisfaction_history.assets x join satisfaction_history.debits d on d.asset=x.id
       where x.transfer=rid and d.finished is null and d.expires>clock_timestamp())
   then raise exception 'Custódia pendente'; end if;
   return jsonb_build_object('receipt',satisfaction_history.publish(t,p));
 end if;
 if t.executor is distinct from token.actor or t.published_at is not null then raise insufficient_privilege; end if;
 if token.expires<=clock_timestamp() then raise insufficient_privilege; end if;
 select * into strict a from satisfaction_history.assets where transfer=rid and id=(req->>'asset')::uuid for update;
 select id,version into obj from storage.objects where bucket_id=a.bucket and name=a.name;
 if op='debit' then
   verb:=case when obj.id is null then 'POST' else 'GET' end;
   if obj.id is not null and not exists(select from satisfaction_history.debits where asset=a.id and method='POST')
     or a.verified_at is not null and (obj.id,obj.version) is distinct from (a.object_id,a.version)
     or exists(select from satisfaction_history.debits where asset=a.id and expires>clock_timestamp() and finished is null)
     or (select count(*) from satisfaction_history.debits where asset=a.id and method=verb and started>clock_timestamp()-interval '10 minutes')>=3
   then raise exception 'Transferência indisponível'; end if;
   insert into satisfaction_history.debits(asset,actor,sid,generation,method,expires)
     values(a.id,token.actor,token.sid,token.generation,verb,clock_timestamp()+interval '60 seconds') returning * into debit;
   return jsonb_build_object('id',debit.id,'method',verb);
 elsif op='finish' then
   update satisfaction_history.debits set finished=clock_timestamp() where asset=a.id and actor=token.actor and sid=token.sid
    and generation=token.generation and id=(req->>'debit')::uuid and finished is null and expires>clock_timestamp()
    returning * into strict debit;
   if obj.id is null or obj.version is null then raise exception 'Objeto ausente'; end if;
   if debit.method='GET' then
     if a.hash is distinct from req->>'hash' or a.bytes is distinct from (req->>'bytes')::integer then
       raise exception 'Releitura divergente'; end if;
     update satisfaction_history.assets set verified_at=clock_timestamp(),object_id=obj.id,version=obj.version where id=a.id;
   end if;
   return jsonb_build_object('verified',debit.method='GET');
 end if;
 raise insufficient_privilege;
end $$;

-- recorded_at é a data original da evidência. A verificação de custódia permanece
-- em assets.verified_at. Sem data de origem, o valor é nulo.
create or replace function public.sat06_evidence(p_research uuid,p_document uuid,p_page integer,p_after uuid default null)
returns table(id uuid,object_key text,kind text,indicator text,recorded_at timestamptz)
language sql security definer set search_path='' as $$
 select * from (
   select * from public.sat07_current_evidence(p_research,p_document,p_page,p_after)
   union all
   select a.id,a.name,
     -- O recorte da página se distingue do recorte do registro do comentário.
     case when a.kind='comment' and exists(select from satisfaction_history.records h where h.research_id=a.transfer
        and h.source_table='import_pages' and h.payload->'comment_crop'->>'asset'=a.id::text)
       then 'page_comment' else a.kind end,
     a.indicator,
     case a.kind
       when 'attempt' then (select (h.payload->>'processed_at')::timestamp at time zone 'UTC'
         from satisfaction_history.records h where h.research_id=a.transfer and h.source_table='page_attempts'
           and h.payload->'comment_crop'->>'asset'=a.id::text)
       when 'archive' then (select (x.payload->>'processed_at')::timestamp at time zone 'UTC'
         from satisfaction_history.records h join satisfaction_history.records x
           on x.research_id=h.research_id and x.source_table='page_attempts'
             and x.source_key=jsonb_build_array(h.payload->'attempt_id')
         where h.research_id=a.transfer and h.source_table='reading_archives'
           and h.payload->'crop'->>'asset'=a.id::text)
     end
   from satisfaction_history.assets a
   where a.transfer=p_research and a.document_id=p_document and a.page=p_page and a.kind<>'pdf'
     and (p_after is null or a.id>p_after) and satisfaction.sat07_allowed(a.bucket,a.name,'GET')
 ) x order by x.id limit 50
$$;
notify pgrst,'reload schema';
commit;
