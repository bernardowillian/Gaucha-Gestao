"""Validação sintética SAT-05 com sessões SQL e ordens de commit controladas."""

import json
import os
import re
import secrets
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from uuid import uuid4

WORKER = """
import json, sys, psycopg
role, password = json.loads(sys.stdin.readline())
with psycopg.connect(host='sat05-db', dbname='postgres', user=role, password=password,
                     autocommit=True, connect_timeout=3) as connection:
    for line in sys.stdin:
        try:
            cursor = connection.execute(json.loads(line))
            print(json.dumps([cursor.fetchone() if cursor.description else None, '00000'], default=str), flush=True)
        except psycopg.Error as error:
            print(json.dumps([None, error.sqlstate]), flush=True)
"""
ALGORITHM = "omr-2.5.0-hibrido-rc.2"
INDICATORS = (
    "pratos_dia",
    "apresentacao",
    "temperatura",
    "cheiro",
    "sabor",
    "higiene_alimentos",
    "atendimento",
    "higiene_utensilios",
)
ROWS = [{"indicator": code, "state": "blank"} for code in INDICATORS]


class Connection:
    def __init__(self, project, service, command, login=None):
        self.worker = login is not None
        self.process = subprocess.Popen(
            ["docker", "exec", "-i", f"{project}-{service}-1", *command],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
        )
        if login:
            self.send(json.dumps(login))
        self.query("set statement_timeout='12s'; set lock_timeout='9s'")
        self.pid = int(self.query("select pg_backend_pid()"))

    def send(self, value):
        self.process.stdin.write(value + "\n")
        self.process.stdin.flush()

    def query(self, statement, expected="00000"):
        if self.worker:
            self.send(json.dumps(statement))
            result = self.process.stdout.readline()
            if not result:
                raise AssertionError("Conexão real do consumidor indisponível.")
            row, state = json.loads(result)
            value = row[0] if row else None
        else:
            self.send(statement.rstrip(";") + ";\n\\echo sat05_result :SQLSTATE")
            lines = []
            for line in self.process.stdout:
                line = line.rstrip("\n")
                if line.startswith("sat05_result "):
                    state = line.split()[1]
                    break
                lines.append(line)
            else:
                raise AssertionError(
                    "Sessão PostgreSQL de teste encerrou antes da resposta."
                )
            value = "\n".join(lines) or None
        self.last_state = state
        if state not in ((expected,) if isinstance(expected, str) else expected):
            raise AssertionError(
                f"SQLSTATE {state}, esperado {expected}: {statement.split('(')[0]}"
            )
        return value

    def close(self):
        self.process.stdin.close()
        try:
            self.process.wait(timeout=13)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()


def literal(text):
    return "'" + str(text).replace("'", "''") + "'"


def result(status):
    page = {"page": 1, "status": status, "algorithm": ALGORITHM}
    if status == "recognized":
        page.update(rows=ROWS, raster_sha256="ca" * 32)
    return literal(json.dumps({"pages": [page], "evidence": []}))


def admin(project):
    return Connection(
        project, "db", ["psql", "-XqAt", "-U", "supabase_admin", "-d", "postgres"]
    )


class Proof:
    def __init__(self, project):
        self.project = project
        self.next_day = 0
        self.unit, self.actor, self.session, self.role, self.assignment = (
            uuid4() for _ in range(5)
        )
        self.clients = [
            (
                uuid4(),
                uuid4(),
                f"satisfaction_consumer_r01_{uuid4().hex[:15]}",
                secrets.token_hex(32),
            )
            for _ in range(2)
        ]

    def sql(self, statement):
        result = subprocess.run(
            [
                "docker",
                "exec",
                "-i",
                f"{self.project}-db-1",
                "psql",
                "-XqAt",
                "-U",
                "supabase_admin",
                "-d",
                "postgres",
                "-v",
                "ON_ERROR_STOP=1",
                "-v",
                "VERBOSITY=verbose",
                "-f",
                "-",
            ],
            input=statement,
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
        if result.returncode:
            state = re.search(r"<stdin>:(\d+): ERROR:\s+([0-9A-Z]{5})", result.stderr)
            constraint = re.search(r"CONSTRAINT NAME:\s+([a-zA-Z0-9_]+)", result.stderr)
            if constraint:
                print(f"Restrição durante a prova: {constraint[1]}.", file=sys.stderr)
            if state and state[2] == "42501":
                detail = re.search(r"ERROR:\s+42501:\s+([^\r\n]+)", result.stderr)
                location = re.search(r"PL/pgSQL function [^\r\n]+", result.stderr)
                print(
                    " ".join(item.group(0) for item in (detail, location) if item),
                    file=sys.stderr,
                )
            raise AssertionError(
                f"Fixture SQL falhou na linha {state[1]}, SQLSTATE {state[2]}."
                if state
                else "Fixture SQL falhou sem SQLSTATE."
            )
        return result.stdout.strip()

    def setup(self):
        prefix = f"""
          begin;
          insert into core.units(id,code,name) values ('{self.unit}','R01-{self.unit.hex[:16]}','SAT-05 R01 sintética');
          insert into auth.users(id) values ('{self.actor}');
          insert into auth.sessions(id,user_id) values ('{self.session}','{self.actor}');
          insert into private.identity_credentials(user_id,state) values ('{self.actor}','active');
          select private.identity_admit('{self.actor}','{self.session}',1);
          insert into core.roles(id,key,name) values ('{self.role}','sat-r01-{self.role.hex[:12]}','SAT-05 R01 sintético');
          insert into core.role_permissions(role_id,permission_key)
            select '{self.role}',permission_key from core.role_permissions
            where role_id=(select id from core.roles where key='satisfaction_manager');
          insert into core.user_role_assignments(id,user_id,role_id,scope_type,unit_id)
            values ('{self.assignment}','{self.actor}','{self.role}','unit','{self.unit}');
          update satisfaction_control.settings set enabled=true;
        """
        for user, session, role, password in self.clients:
            prefix += f"""
              insert into private.technical_provision_intents(user_id) values ('{user}');
              insert into auth.users(id,raw_app_meta_data) values ('{user}','{{"gg_identity_kind":"technical"}}');
              insert into auth.sessions(id,user_id) values ('{session}','{user}');
              select satisfaction_control.register_consumer('{user}','{role}','{self.unit}');
              alter role {role} password '{password}';
              select satisfaction_control.bind_consumer('{user}','{session}',1);
            """
        self.sql(prefix + "commit;")

    def cleanup(self):
        users = ",".join(
            literal(user) for user in [self.actor, *(item[0] for item in self.clients)]
        )
        # O inventário abrange somente UUIDs e a unidade exclusiva desta execução.
        self.sql(f"""
          begin;
          update satisfaction_control.settings set enabled=false;
          select satisfaction_control.disable_consumer(user_id,generation)
            from satisfaction_control.consumers where unit_id='{self.unit}' and enabled;
          alter role satisfaction_ingest_login nologin;
          alter role satisfaction_transfer_login nologin;
          commit;
          begin;
          create temp table r01_researches as select id from satisfaction.researches where unit_id='{self.unit}';
          create temp table r01_jobs as select id from satisfaction_control.jobs where research_id in (select id from r01_researches);
          create temp table r01_forms as select id from satisfaction.forms where research_id in (select id from r01_researches);
          create temp table r01_files as select f.id from satisfaction_control.files f join satisfaction_control.operations o
            on o.id=f.operation_id where o.research_id in (select id from r01_researches);
          delete from satisfaction_control.job_events where job_id in (select id from r01_jobs);
          delete from satisfaction_control.attempts where job_id in (select id from r01_jobs);
          delete from satisfaction_control.jobs where id in (select id from r01_jobs);
          delete from satisfaction_control.consumer_events where consumer_id in ({users});
          delete from satisfaction_control.consumers where user_id in ({users});
          delete from satisfaction.answer_readings where form_id in (select id from r01_forms);
          delete from satisfaction.answer_revisions where form_id in (select id from r01_forms);
          delete from satisfaction.comment_revisions where form_id in (select id from r01_forms);
          delete from satisfaction.answers where form_id in (select id from r01_forms);
          delete from satisfaction.forms where id in (select id from r01_forms);
          delete from satisfaction.page_decisions where document_id in (select id from r01_files);
          delete from satisfaction.page_attempts where document_id in (select id from r01_files);
          delete from satisfaction.pages where research_id in (select id from r01_researches);
          delete from satisfaction.document_fingerprints where document_id in (select id from r01_files)
            or reservation_id in (select id from r01_files);
          delete from satisfaction.documents where research_id in (select id from r01_researches);
          delete from satisfaction.research_events where research_id in (select id from r01_researches);
          delete from satisfaction.batches where research_id in (select id from r01_researches);
          set local storage.allow_delete_query = 'true';
          delete from storage.objects where bucket_id='satisfaction-originals'
            and name in (select id::text||'.pdf' from r01_files);
          delete from satisfaction_control.files where id in (select id from r01_files);
          delete from satisfaction_control.operations where research_id in (select id from r01_researches);
          delete from satisfaction.researches where id in (select id from r01_researches);
          delete from private.sat05_authority_losses where unit_id='{self.unit}';
          delete from private.sat05_authority_watch where unit_id='{self.unit}';
          delete from core.user_role_assignments where user_id in ({users});
          delete from core.role_permissions where role_id='{self.role}';
          delete from core.roles where id='{self.role}';
          delete from private.identity_admissions where user_id in ({users});
          delete from private.identity_credentials where user_id in ({users});
          delete from auth.sessions where user_id in ({users});
          delete from private.bound_technical_sessions where user_id in ({users});
          delete from private.technical_identities where user_id in ({users});
          delete from private.technical_provision_intents where user_id in ({users});
          delete from core.system_audit_log where unit_id='{self.unit}' or actor_user_id in ({users})
            or entity_id in ({users},'{self.role}')
            or (entity_type='role_permissions' and entity_id like '{self.role}:%');
          delete from core.profiles where id in ({users});
          delete from core.system_audit_log where entity_id in ({users});
          delete from auth.users where id in ({users});
          alter table core.units disable trigger record_change;
          delete from core.units where id='{self.unit}';
          alter table core.units enable trigger record_change;
          {" ".join(f"revoke execute on all functions in schema satisfaction_work from {role}; revoke usage on schema satisfaction_work from {role}; drop role {role};" for _, _, role, _ in self.clients)}
          commit;
        """)
        assert (
            self.sql(f"""select not exists(select from core.units where id='{self.unit}')
          and not exists(select from core.profiles where id in ({users}))
          and not exists(select from private.sat05_authority_watch where unit_id='{self.unit}')
          and not exists(select from core.system_audit_log where unit_id='{self.unit}' or actor_user_id in ({users})
            or entity_id in ({users},'{self.role}')
            or (entity_type='role_permissions' and entity_id like '{self.role}:%'))
          and exists(select from pg_trigger where tgrelid='core.units'::regclass and tgname='record_change' and tgenabled='O')
          and not exists(select from pg_roles where rolcanlogin and rolname in ('satisfaction_ingest_login','satisfaction_transfer_login'))
          and not (select enabled from satisfaction_control.settings)""")
            == "t"
        )
        print(
            "PASS SAT-05 R01: inventário removido, perfil desabilitado e logins fixos em NOLOGIN."
        )

    def human(self, session=None):
        claims = json.dumps(
            {
                "role": "authenticated",
                "sub": str(self.actor),
                "session_id": str(session or self.session),
            }
        )
        return f"set local role authenticated; set local request.jwt.claims={literal(claims)};"

    def human_query(self, statement):
        return self.sql(f"begin; {self.human()} {statement}; commit;")

    def fixture(self, *, research=None, batch=None, confirm=True):
        doc = uuid4()
        if research is None:
            research = uuid4()
            self.next_day += 1
            self.sql(
                f"insert into satisfaction.researches(id,unit_id,name,competence) values ('{research}','{self.unit}','SAT-05 R01 {self.next_day}',(date '2098-01-01'+{self.next_day}*interval '1 month')::date)"
            )
        # Apenas relógio de fixtures encerradas: a prova é de transações, não de vazão.
        self.sql(f"""update satisfaction_control.operations set opened_at=clock_timestamp()-interval '1 day'
          where unit_id='{self.unit}' and closed_at is not null and opened_at>clock_timestamp()-interval '10 minutes'""")
        destination = ""
        if batch:
            version = self.sql(
                f"select version from satisfaction.batches where id='{batch}'"
            )
            destination = f",'{batch}',{version}"
        operation = self.human_query(
            f"select operation_id from public.sat05_begin('{research}',1,'{uuid4()}'{destination})"
        )
        self.sql(f"""
          begin;
          insert into satisfaction_control.files(id,operation_id,ordinal,bytes,pages,sha256,original_name)
            values ('{doc}','{operation}',1,5,1,sha256(convert_to('{doc}','UTF8')),'Sintético.pdf');
          insert into storage.objects(bucket_id,name,version,owner_id)
            values ('satisfaction-originals','{doc}.pdf','fixture','{self.actor}');
          update satisfaction_control.files f set state='verified',object_id=o.id,object_version=o.version,verified_at=clock_timestamp()
            from storage.objects o where o.bucket_id='satisfaction-originals' and o.name='{doc}.pdf' and f.id='{doc}';
          insert into satisfaction.document_fingerprints(sha256,reservation_id)
            select sha256,id from satisfaction_control.files where id='{doc}';
          commit;
        """)
        confirm_sql = f"select public.sat05_confirm('{operation}','{doc}')"
        if confirm:
            assert self.human_query(confirm_sql) == str(doc)
            self.human_query(f"select public.sat05_confirm('{operation}',null)")
        return doc, research, confirm_sql

    def job(self, doc):
        return self.sql(
            f"select id from satisfaction_control.jobs where document_id='{doc}' order by accepted_at desc limit 1"
        )

    def batch(self, doc):
        return self.sql(f"select batch_id from satisfaction.documents where id='{doc}'")

    def state(self, doc):
        return self.sql(
            f"select state from satisfaction_control.jobs where id='{self.job(doc)}'"
        )

    def status(self, doc):
        return self.sql(
            f"select status from satisfaction.batches where id='{self.batch(doc)}'"
        )

    def decide_job(self, doc, action, version=None):
        job = self.job(doc)
        version = version or self.sql(
            f"select version from satisfaction_control.jobs where id='{job}'"
        )
        return f"select public.sat05_{action}('{job}',{version},'{uuid4()}','Decisão sintética')"

    def claim(self, worker):
        value = worker.query(
            "select json_build_array(attempt_id,fence)::text from satisfaction_work.claim()"
        )
        return json.loads(value) if value else None

    def promote(self, lease, status="recognized"):
        attempt, fence = lease
        return f"select satisfaction_work.complete('{attempt}',{fence},{result(status)}::jsonb)"

    def race(self, first, second, action, *, expected="00000"):
        # A primeira transação já executou a operação concorrente. Confirma-se
        # pelo catálogo que a segunda esperou o lock antes de liberar o commit.
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(second.query, action, expected)
            blocked = False
            try:
                deadline = time.monotonic() + 6
                while not pending.done() and time.monotonic() < deadline:
                    if (
                        self.sql(
                            f"select {first.pid}=any(pg_blocking_pids({second.pid}))"
                        )
                        == "t"
                    ):
                        blocked = True
                        break
                    time.sleep(0.04)
            finally:
                first.query("commit")
            value = pending.result(timeout=13)
            assert blocked, "A segunda sessão não esperou a primeira transação."
            return value

    def authority(self, worker):
        grant = f"update core.user_role_assignments set active={{}} where id='{self.assignment}'"
        read_only = f"delete from core.role_permissions where role_id='{self.role}' and permission_key='satisfaction.research.read'"
        doc, _, _ = self.fixture()
        self.sql(f"""insert into core.user_role_assignments(user_id,role_id,scope_type,unit_id)
          select '{self.actor}',id,'unit','{self.unit}' from core.roles where key='satisfaction_manager'""")
        self.sql(grant.format("false"))
        lease = self.claim(worker)
        assert lease and worker.query(self.promote(lease))
        self.sql(grant.format("true"))
        self.sql(
            f"delete from core.user_role_assignments where user_id='{self.actor}' and id<>'{self.assignment}'"
        )

        for relation, column, target, leased in (
            ("user_role_assignments", "id", self.assignment, False),
            ("user_role_assignments", "id", self.assignment, True),
            ("units", "id", self.unit, False),
            ("profiles", "id", self.actor, True),
            ("roles", "id", self.role, False),
        ):
            doc, _, _ = self.fixture()
            lease = self.claim(worker) if leased else None
            self.sql(
                f"update core.{relation} set active=false where {column}='{target}'"
            )
            self.sql(
                f"update core.{relation} set active=true where {column}='{target}'"
            )
            if relation == "profiles":
                self.assignment, self.session = uuid4(), uuid4()
                self.sql(f"""insert into core.user_role_assignments(id,user_id,role_id,scope_type,unit_id)
                  values ('{self.assignment}','{self.actor}','{self.role}','unit','{self.unit}');
                  insert into auth.sessions(id,user_id) values ('{self.session}','{self.actor}');
                  select private.identity_admit('{self.actor}','{self.session}',generation)
                    from private.identity_credentials where user_id='{self.actor}'""")
                grant = f"update core.user_role_assignments set active={{}} where id='{self.assignment}'"
            if lease:
                assert worker.query(self.promote(lease)) is False
            else:
                assert self.claim(worker) is None
            assert self.state(doc) == "suspended" and self.status(doc) == "queued"
            assert self.claim(worker) is None
            self.human_query(self.decide_job(doc, "retry"))
            assert worker.query(self.promote(self.claim(worker)))
            assert (
                self.sql(
                    f"select count(*) from satisfaction_control.job_events where job_id='{self.job(doc)}' and action='retry'"
                )
                == "1"
            )

        doc, _, _ = self.fixture()
        self.sql(f"begin; {grant.format('false')}; rollback;")
        self.sql(read_only)
        lease = self.claim(worker)
        assert lease
        self.sql(
            f"update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id='{self.session}'"
        )
        assert worker.query(self.promote(lease))
        self.sql(f"update auth.sessions set not_after=null where id='{self.session}'")
        doc, _, _ = self.fixture()
        self.sql(f"delete from auth.sessions where id='{self.session}'")
        assert worker.query(self.promote(self.claim(worker)))
        self.session = uuid4()
        self.sql(f"""insert into auth.sessions(id,user_id) values ('{self.session}','{self.actor}');
          select private.identity_admit('{self.actor}','{self.session}',generation)
            from private.identity_credentials where user_id='{self.actor}';
          insert into core.role_permissions(role_id,permission_key) values ('{self.role}','satisfaction.research.read')""")
        print(
            "PASS R01: concessões alternativas, perdas efetivas, retomada, rollback, leitura, expiração e logout."
        )

    def terminal(self, worker):
        for operation in ("recognized", "geometry", "fail", "expire", "cancel"):
            doc, _, _ = self.fixture()
            if operation == "cancel":
                self.human_query(self.decide_job(doc, "cancel"))
            elif operation == "expire":
                for _ in range(3):
                    attempt, _ = self.claim(worker)
                    self.sql(
                        f"update satisfaction_control.attempts set expires_at=clock_timestamp()-interval '1 second' where id='{attempt}'"
                    )
                assert self.claim(worker) is None
            else:
                lease = self.claim(worker)
                assert self.status(doc) == "processing"
                if operation == "fail":
                    assert worker.query(
                        f"select satisfaction_work.fail('{lease[0]}',{lease[1]},'integrity')"
                    )
                else:
                    assert worker.query(self.promote(lease, operation))
            assert self.status(doc) == (
                "completed" if operation == "recognized" else "failed"
            )
            assert (
                self.sql(
                    f"select status <> 'queued' from satisfaction.pages where document_id='{doc}'"
                )
                == "t"
            )

        doc, research, _ = self.fixture()
        assert worker.query(self.promote(self.claim(worker)))
        batch = self.batch(doc)
        self.human_query(
            f"select public.sat04_finalize_batch('{batch}',{self.sql(f'select version from satisfaction.batches where id={literal(batch)}')})"
        )
        extra, _, _ = self.fixture(research=research, batch=batch)
        assert self.status(doc) == "queued"
        assert worker.query(self.promote(self.claim(worker), "geometry"))
        assert self.status(doc) == "completed"
        assert (
            self.sql(
                f"select incomplete and finalized_at is null from satisfaction.batch_quality where id='{batch}'"
            )
            == "t"
        )
        marks = literal(json.dumps({code: {"state": "blank"} for code in INDICATORS}))
        self.human_query(
            f"select public.sat05_decide_page('{extra}',1,0,'{uuid4()}','save',null,{marks})"
        )
        assert (
            self.sql(
                f"select published from satisfaction.form_scope where document_id='{extra}'"
            )
            == "t"
        )
        print(
            "PASS R02: conclusão, rejeição, falha, expiração final, cancelamento, complementação e recuperação."
        )

    def deletion_race(self, human, worker):
        doc, research, _ = self.fixture()
        human.query(f"begin; {self.human()}")
        try:
            version = human.query(
                f"select public.sat06_delete_preview('{research}')->>'preview_version'"
            )
            target = f"'{research}','document','{doc}'"
            preview = human.query(
                f"select public.sat06_import_preview({target})->>'preview_version'"
            )
            # A consulta fica aberta enquanto o worker adquire o lease em outra conexão.
            lease = self.claim(worker)
            assert lease
            human.query("savepoint r07")
            human.query(
                f"select public.sat06_begin_import_delete({target},'{preview}','excluir pdf')",
                "PT409",
            )
            human.query("rollback to r07")
            human.query(
                f"select public.sat06_begin_delete('{research}','{version}','excluir pesquisa')",
                "PT409",
            )
        finally:
            human.query("rollback")
        assert worker.query(self.promote(lease))
        print("PASS R05: prévia não impede lease e a confirmação concorrente é recusada.")

    def competing_claims(self, first, second, *, expired_first):
        doc, _, _ = self.fixture()
        first.query("begin")
        lease = self.claim(first)
        try:
            assert lease and self.claim(second) is None
        finally:
            first.query("commit")
        assert second.query(self.promote(lease)) is False
        self.sql(
            f"update satisfaction_control.attempts set expires_at=clock_timestamp()-interval '1 second' where id='{lease[0]}'"
        )
        if expired_first:
            first.query("begin")
            try:
                assert first.query(self.promote(lease)) is False
                assert self.claim(second) is None
            finally:
                first.query("commit")
            retry = self.claim(second)
            assert retry and retry[1] > lease[1]
        else:
            second.query("begin")
            retry = self.claim(second)
            assert retry and retry[1] > lease[1]
            assert self.race(second, first, self.promote(lease)) is False
        assert second.query(self.promote(retry))
        assert (
            self.sql(
                f"select count(*) from satisfaction.forms where document_id='{doc}'"
            )
            == "1"
        )

    def closing(self, first, second, close_first):
        doc, research, confirm = self.fixture(confirm=False)
        close = f"select public.sat04_set_research_state('{research}',1,true,true)"
        for channel in (first, second):
            channel.query(f"begin; {self.human()}")
        if close_first:
            first.query(close)
            self.race(first, second, confirm, expected="PT409")
            second.query("rollback")
            assert (
                self.sql(
                    f"select count(*) from satisfaction_control.jobs where document_id='{doc}'"
                )
                == "0"
            )
        else:
            assert first.query(confirm) == str(doc)
            self.race(first, second, close)
            second.query("commit")
            assert (
                self.sql(
                    f"select count(*) from satisfaction_control.jobs where document_id='{doc}'"
                )
                == "1"
            )

        self.sql(
            f"update satisfaction_control.operations set closed_at=clock_timestamp() where research_id='{research}'"
        )

    def cancellation(self, worker, human, cancellation_first):
        doc, _, _ = self.fixture()
        lease = self.claim(worker)
        cancel = self.decide_job(doc, "cancel")
        human.query(f"begin; {self.human()}")
        if cancellation_first:
            human.query(cancel)
            assert self.race(human, worker, self.promote(lease)) is False
            assert self.state(doc) == "cancelled"
        else:
            worker.query("begin")
            assert worker.query(self.promote(lease))
            self.race(worker, human, cancel, expected="PT409")
            human.query("rollback")
            assert self.state(doc) == "complete"

    def review(self, worker, human, review_first):
        doc, _, _ = self.fixture()
        assert worker.query(self.promote(self.claim(worker), "geometry"))
        blank = literal(json.dumps({code: {"state": "blank"} for code in INDICATORS}))
        revised = literal(
            json.dumps(
                {
                    code: {"state": "valid", "option": "satisfeito"}
                    for code in INDICATORS
                }
            )
        )
        self.human_query(
            f"select public.sat05_decide_page('{doc}',1,0,'{uuid4()}','save',null,{blank})"
        )
        form = self.sql(f"select id from satisfaction.forms where document_id='{doc}'")
        versions = literal(
            self.sql(
                f"select jsonb_object_agg(indicator,version) from satisfaction.answers where form_id='{form}'"
            )
        )
        self.human_query(
            f"select public.sat04_review_comment('{form}',0,'transcribed','Comentário sintético')"
        )
        self.human_query(
            f"select public.sat05_decide_page('{doc}',1,1,'{uuid4()}','rescan','Releitura da fixture')"
        )
        lease = self.claim(worker)
        review = f"select public.sat05_decide_page('{doc}',1,2,'{uuid4()}','save',null,{revised},{versions})"
        human.query(f"begin; {self.human()}")
        if review_first:
            human.query(review)
            assert self.race(human, worker, self.promote(lease))
        else:
            worker.query("begin")
            assert worker.query(self.promote(lease))
            self.race(worker, human, review)
            human.query("commit")
        assert (
            self.sql(f"""select published and recovery_state='recovered' and body='Comentário sintético'
          from satisfaction.form_scope where id='{form}'""")
            == "t"
        )
        assert (
            self.sql(f"""select count(*)=8 and bool_and(final_option='satisfeito' and version=2)
          from satisfaction.answers where form_id='{form}'""")
            == "t"
        )

    def revocation(self, worker, admin_session, technical_index, revoke_first):
        doc, _, _ = self.fixture()
        lease = self.claim(worker)
        identity = self.clients[technical_index][0]
        revoke = f"select satisfaction_control.disable_consumer('{identity}',1)"
        if revoke_first:
            admin_session.query("begin")
            admin_session.query(revoke)
            assert self.race(admin_session, worker, self.promote(lease)) is False
            assert (
                self.sql(
                    f"select count(*) from satisfaction.forms where document_id='{doc}'"
                )
                == "0"
            )
            self.human_query(self.decide_job(doc, "cancel"))
        else:
            worker.query("begin")
            assert worker.query(self.promote(lease))
            self.race(worker, admin_session, revoke)
            assert (
                self.sql(
                    f"select count(*) from satisfaction.forms where document_id='{doc}'"
                )
                == "1"
            )

    def administrative_rollback(self, first, second):
        # A administração de papéis bloqueia o papel antes de editar sua
        # composição. Uma alteração de atribuição pode disputar esse lock.
        # Forçar a ordem inversa verifica 40P01, rollback e nova transação.
        doc, _, _ = self.fixture()
        role_lock = f"select id from core.roles where id='{self.role}' for update"
        change_grant = f"update core.user_role_assignments set active=false where id='{self.assignment}'"
        change_role = f"update core.roles set active=false where id='{self.role}'"
        states = ("00000", "40P01")
        first.query(f"begin; set local deadlock_timeout='400ms'; {role_lock}")
        second.query("begin; set local deadlock_timeout='400ms'")
        with ThreadPoolExecutor(max_workers=1) as pool:
            grant = pool.submit(second.query, change_grant, states)
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                if (
                    self.sql(f"select {first.pid}=any(pg_blocking_pids({second.pid}))")
                    == "t"
                ):
                    break
                time.sleep(0.04)
            else:
                first.query("rollback")
                raise AssertionError("Lock administrativo esperado não apareceu.")
            first.query(change_role, states)
            first_state = first.last_state
            first.query("rollback")
            grant.result(timeout=13)
            grant_state = second.last_state
            second.query("rollback")
        assert "40P01" in (first_state, grant_state)
        assert self.state(doc) == "queued"
        assert (
            self.sql(f"""select w.effective and w.generation=j.origin_generation
          from private.sat05_authority_watch w join satisfaction_control.jobs j on j.accepted_by=w.actor_id
          and j.permission_key=w.permission_key where j.id='{self.job(doc)}' and w.unit_id='{self.unit}'""")
            == "t"
        )
        self.human_query(self.decide_job(doc, "cancel"))
        print(
            "PASS R04: 40P01 observado entre transações administrativas sintéticas, rollback integral e nova decisão aceita."
        )

    def origin_race(self, worker, admin_session, revoke_first):
        doc, _, _ = self.fixture()
        lease = self.claim(worker)
        revoke = f"update core.user_role_assignments set active=false where id='{self.assignment}'"
        if revoke_first:
            admin_session.query("begin")
            admin_session.query(revoke)
            assert self.race(admin_session, worker, self.promote(lease)) is False
            assert self.state(doc) == "suspended"
        else:
            worker.query("begin")
            assert worker.query(self.promote(lease))
            self.race(worker, admin_session, revoke)
            assert self.state(doc) == "complete"
        self.sql(
            f"update core.user_role_assignments set active=true where id='{self.assignment}'"
        )
        if revoke_first:
            self.human_query(self.decide_job(doc, "cancel"))


def verify_r01(project):
    local = project == "gaucha-gestao-local"
    ci = (
        os.environ.get("CI") == "true"
        and os.environ.get("GITHUB_ACTIONS") == "true"
        and re.fullmatch(r"gg-identity-ci-\d+-\d+", project)
    )
    if not (local or ci):
        raise SystemExit("Destino fora do DEV pessoal e da CI descartável.")
    proof = Proof(project)
    if proof.sql("select enabled from satisfaction_control.settings") != "f":
        raise SystemExit(
            "A prova requer o perfil desabilitado e sem execução concorrente."
        )
    proof.setup()
    try:
        with ExitStack() as stack:
            workers = []
            for _, _, role, password in proof.clients:
                worker = Connection(
                    project,
                    "satisfaction-worker",
                    ["python", "-B", "-u", "-c", WORKER],
                    (role, password),
                )
                stack.callback(worker.close)
                assert worker.query("select session_user") == role
                workers.append(worker)
            first, second = workers
            assert first.pid != second.pid
            human, other = admin(project), admin(project)
            stack.callback(human.close)
            stack.callback(other.close)
            proof.authority(first)
            proof.terminal(first)
            proof.administrative_rollback(human, other)
            proof.deletion_race(human, first)
            proof.competing_claims(first, second, expired_first=True)
            proof.competing_claims(second, first, expired_first=False)
            for order in (True, False):
                proof.closing(human, other, order)
                if not order:
                    assert first.query(proof.promote(proof.claim(first)))
                proof.cancellation(first, human, order)
                proof.review(first, human, order)
                proof.origin_race(first, human, order)
            proof.revocation(first, human, 0, True)
            proof.revocation(second, human, 1, False)
        print(
            "PASS R04: dois logins reais, fence, autoridade, fechamento, cancelamento e revisão nas duas ordens."
        )
    finally:
        proof.cleanup()


if __name__ == "__main__":
    verify_r01(sys.argv[1])
