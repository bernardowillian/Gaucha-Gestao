#!/usr/bin/env python3
"""SAT-09: provas de capacidade C1, C2 e C3, somente no Compose descartável da CI.

Pressupõe a base preparada por `rehearse-identity.py` no mesmo runner. Usa exclusivamente
dados sintéticos, os limites vigentes do perfil SAT-05 e as operações já existentes.
"""

import base64
import hashlib
import json
import os
import random
import re
import secrets
import subprocess
import sys
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import UUID, uuid4

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path[:0] = [str(HERE), str(ROOT / "apps/satisfaction"), str(ROOT / "apps/satisfaction/tests")]

import cv2 as cv  # noqa: E402
import synthetic_pdf  # noqa: E402
from sat05_runtime_proof import account, expect, http, sql, technical_session, upload  # noqa: E402
from satisfaction_domain.catalog import INDICATORS, OPTIONS  # noqa: E402

ROLES = {"worker": "satisfaction_consumer_local", "secondary": "satisfaction_consumer_secondary"}
CROPS_PER_PAGE = len(INDICATORS) + 1
# A escala de ensaio só valida o executor. Os resultados publicados usam a completa.
SCALES = {
    "completa": {"c1_docs": 1, "c1_pages": 1000, "c2_pages": 10, "c2_seconds": 1800,
                 "pause_at": 600, "pause_hold": 120, "c2_min_docs": 60},
    "ensaio": {"c1_docs": 1, "c1_pages": 20, "c2_pages": 4, "c2_seconds": 180,
               "pause_at": 60, "pause_hold": 20, "c2_min_docs": 6},
}
# Cotas vigentes: 10 aberturas por titular em 10 minutos.
ACTOR_INTERVAL = 75  # Folga para o envio adicional feito durante a pausa.
BACKLOG_TARGET = 12
BATCH_DOCS = 8


def document(serial, pages):
    """PDF sintético único, com um voto conhecido por página."""
    images, expected = [], {}
    codes = list(OPTIONS)
    for index in range(pages):
        row, column = index % len(INDICATORS), (index // len(INDICATORS) + serial) % len(codes)
        image = synthetic_pdf.form([(row, column, synthetic_pdf.BLACK, "x")]).copy()
        cv.putText(image, f"DOC {serial:04d} PAG {index + 1:04d}", (65, 50),
                   cv.FONT_HERSHEY_SIMPLEX, 0.8, synthetic_pdf.BLACK, 2)
        images.append(image)
        for position, (indicator, _) in enumerate(INDICATORS):
            expected[(index + 1, indicator)] = ("valid", codes[column]) if position == row else ("blank", None)
    return synthetic_pdf.pdf_bytes(images), expected


def percentiles(values):
    if not values:
        return None
    ordered = sorted(values)

    def rank(share):
        return round(ordered[max(0, -(-len(ordered) * share // 100) - 1)], 3)

    return {"n": len(ordered), "p50": rank(50), "p95": rank(95), "p99": rank(99), "max": round(ordered[-1], 3)}


def command(args, **options):
    return subprocess.run(args, check=True, capture_output=True, text=True, **options).stdout.strip()


class Session:
    """Sessão humana sintética, renovada antes de expirar."""

    def __init__(self, project, unit, role, label):
        self.id, self.email = str(uuid4()), f"sat09-{label}-{uuid4()}@example.test"
        self.password = secrets.token_hex(24)
        self.lock, self.value, self.issued = threading.Lock(), None, None
        account(project, self.id, self.email, self.password)
        sql(project, f"""begin;
          insert into private.identity_credentials(user_id,state) values ('{self.id}','active');
          insert into core.user_role_assignments(user_id,role_id,scope_type,unit_id)
            select '{self.id}',id,'unit','{unit}' from core.roles where key='{role}';
          commit;""")

    def token(self):
        with self.lock:
            # O relógio monotônico de um runner recém-ligado pode ser menor que a validade.
            if self.issued is None or time.monotonic() - self.issued > 2400:
                result = http("/auth/v1/token?grant_type=password", method="POST",
                              payload={"email": self.email, "password": self.password})
                self.value = json.loads(expect(result, 200, "sessão humana"))["access_token"]
                self.issued = time.monotonic()
            return self.value


class Environment:
    def __init__(self, consumers):
        self.project = os.environ.get("GG_IDENTITY_CI_PROJECT", "")
        if (os.environ.get("CI") != "true" or os.environ.get("GITHUB_ACTIONS") != "true"
                or not re.fullmatch(r"gg-identity-ci-\d+-\d+", self.project)):
            raise SystemExit("Capacidade SAT-09 permitida somente no Compose descartável da CI.")
        self.temporary = Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
        self.names = list(ROLES)[:consumers]
        self.technical = {name: (str(uuid4()), f"sat09-{name}-{uuid4()}@example.test") for name in self.names}
        self.passwords, self.secrets, self.attached = {}, [], []
        credentials = self.temporary / "gg-identity-ci.env"
        for kind in ("ingest", "transfer", *self.names):
            path = self.temporary / f"sat09-{kind}.secret"
            self.passwords[kind] = secrets.token_hex(32)
            with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as stream:
                stream.write(self.passwords[kind])
            self.secrets.append(path)
            variable = {"ingest": "SAT05_INGEST_PASSWORD_FILE", "transfer": "SAT05_TRANSFER_PASSWORD_FILE",
                        "worker": "SAT05_WORKER_PASSWORD_FILE", "secondary": "SAT05_SECONDARY_PASSWORD_FILE"}[kind]
            os.environ[variable] = str(path)
        os.environ["SAT05_CONSUMERS"] = json.dumps({email: uid for uid, email in self.technical.values()})
        os.environ["SAT05_RUNTIME_UID"], os.environ["SAT05_RUNTIME_GID"] = str(os.getuid()), str(os.getgid())
        os.environ["SAT09_WORKER_IMAGE"] = f"{self.project}-satisfaction-worker"
        files = ["compose.yaml", "compose.identity.yaml", "compose.sat05.yaml"]
        if consumers == 2:
            files += ["compose.sat05-secondary.yaml", "compose.sat09-capacity.yaml"]
        self.compose = ["docker", "compose", "-p", self.project, "--env-file", str(credentials), "--env-file",
                        str(self.temporary / "gg-identity-runtime-ci.env"),
                        *(part for name in files for part in ("-f", str(HERE / name))), "--profile", "sat05"]

    def container(self, service):
        return f"{self.project}-{service}-1"

    def services(self):
        names = ["db", "kong", "storage", "auth", "rest", "identity", "satisfaction-upload",
                 "satisfaction-transfer", "satisfaction-worker"]
        return names + (["satisfaction-secondary"] if "secondary" in self.names else [])

    def start(self):
        subprocess.run(self.compose + ["config", "--quiet"], check=True)
        subprocess.run(self.compose + ["up", "-d", "--build", "--wait", "--wait-timeout", "180", "db", "kong",
                                       "satisfaction-upload", "satisfaction-transfer", "satisfaction-worker"],
                       check=True)
        if "secondary" in self.names:
            subprocess.run(self.compose + ["up", "-d", "--no-build", "satisfaction-secondary"], check=True)
        time.sleep(3)
        self.unit = str(uuid4())
        sql(self.project, f"""insert into core.units(id,code,name)
          values ('{self.unit}','SAT09-{self.unit[:8]}','SAT-09 capacidade sintética')""")
        sessions = {}
        for name, (uid, email) in self.technical.items():
            password = secrets.token_hex(20)
            account(self.project, uid, email, password, technical=True)
            tokens, subject, session = technical_session(self.project, email, password)
            if subject != uid:
                raise SystemExit("SAT-09: titularidade técnica divergente.")
            sessions[name] = (tokens, session)
        statements = ["begin"]
        for name, (uid, _) in self.technical.items():
            statements += [f"select satisfaction_control.register_consumer('{uid}','{ROLES[name]}','{self.unit}')",
                           f"alter role {ROLES[name]} password '{self.passwords[name]}'"]
        statements += [f"alter role satisfaction_ingest_login password '{self.passwords['ingest']}' login",
                       f"alter role satisfaction_transfer_login password '{self.passwords['transfer']}' login",
                       "update satisfaction_control.settings set enabled=true"]
        statements += [f"select satisfaction_control.bind_consumer('{uid}','{sessions[name][1]}',1)"
                       for name, (uid, _) in self.technical.items()]
        sql(self.project, ";\n".join([*statements, "commit;"]))
        for name, (tokens, _) in sessions.items():
            channel = subprocess.Popen(["docker", "attach", "--sig-proxy=false", self.container(f"satisfaction-{name}")],
                                       stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            channel.stdin.write(tokens + b"\n")
            channel.stdin.close()
            self.attached.append(channel)

    def research(self, label):
        rid = str(uuid4())
        sql(self.project, f"""insert into satisfaction.researches(id,unit_id,name,competence)
          values ('{rid}','{self.unit}','Capacidade sintética {label}','2098-01-01')""")
        return rid

    def stop(self):
        for channel in self.attached:
            if channel.poll() is None:
                channel.kill()
                channel.wait(timeout=10)
        try:
            sql(self.project, """update satisfaction_control.settings set enabled=false;
              select satisfaction_control.disable_consumer(user_id,generation)
                from satisfaction_control.consumers where enabled""")
        finally:
            subprocess.run(self.compose + ["down", "-v", "--remove-orphans"], check=False)
            for path in self.secrets:
                path.unlink(missing_ok=True)

    def resources(self, samples):
        result = {}
        for service in self.services():
            name = self.container(service)
            state = json.loads(command(["docker", "inspect", "-f", "{{json .State}}", name]))
            entry = {"running": state["Running"], "oom_killed": state["OOMKilled"],
                     "restarts": int(command(["docker", "inspect", "-f", "{{.RestartCount}}", name])),
                     "memory_limit": int(command(["docker", "inspect", "-f", "{{.HostConfig.Memory}}", name]))}
            if state["Running"]:
                entry.update(self.cgroup_memory(name))
            entry["cpu_percent"] = percentiles([sample[service] for sample in samples if service in sample])
            result[service] = entry
        return result

    def cgroup_memory(self, name):
        """A imagem do PostgREST não tem utilitários; nela ficam só o estado e o limite."""
        try:
            peak = int(command(["docker", "exec", name, "cat", "/sys/fs/cgroup/memory.peak"]))
            events = command(["docker", "exec", name, "cat", "/sys/fs/cgroup/memory.events"])
        except subprocess.CalledProcessError:
            return {"memory_peak": None, "oom_kill": None}
        return {"memory_peak": peak, "oom_kill": int(dict(line.split() for line in events.splitlines())["oom_kill"])}

    def cpu_sample(self):
        lines = command(["docker", "stats", "--no-stream", "--format", "{{.Name}} {{.CPUPerc}}",
                         *(self.container(s) for s in self.services())], timeout=30).splitlines()
        prefix = len(self.project) + 1
        return {name[prefix:-2]: float(value.rstrip("%")) for name, value in (line.split() for line in lines)}

    def queue(self):
        return json.loads(sql(self.project, """select json_build_object(
          'queued',count(*) filter(where state='queued'),'leased',count(*) filter(where state='leased'),
          'complete',count(*) filter(where state='complete'),
          'broken',count(*) filter(where state in ('failed','suspended','cancelled')),
          'attempts',(select count(*) from satisfaction_control.attempts)) from satisfaction_control.jobs"""))


class Ingress:
    def __init__(self, env):
        self.env, self.expected, self.originals, self.uploads = env, {}, {}, []
        self.serial = 0

    def send(self, research, session, docs, pages):
        batch = []
        for _ in range(docs):
            self.serial += 1
            data, expected = document(self.serial, pages)
            digest = hashlib.sha256(data).hexdigest()
            self.expected[digest], self.originals[digest] = expected, len(data)
            batch.append(data)
        version = int(sql(self.env.project, f"select version from satisfaction.researches where id='{research}'"))
        token = session.token()
        started = time.monotonic()
        result, size = upload(research, token, batch, str(uuid4()), version=version)
        elapsed = time.monotonic() - started
        files = json.loads(expect(result, 200, "ingresso de capacidade"))["files"]
        if len(files) != docs or any(item["status"] != "confirmed" for item in files):
            raise SystemExit("SAT-09: ingresso sem confirmação integral.")
        self.uploads.append({"docs": docs, "pages": docs * pages, "multipart_bytes": size,
                             "seconds": round(elapsed, 3), "at": time.time()})


class Readers:
    """Leituras com as cadências da interface: painel, progresso e evidência focada."""

    def __init__(self, env, researches, manager, viewer):
        self.env, self.stopping, self.records, self.threads = env, threading.Event(), [], []
        plan = [(15, self.panel, manager, researches), (15, self.panel, viewer, researches[::-1]),
                (5, self.progress, manager, researches), (5, self.progress, viewer, researches[::-1]),
                (12, self.focused, manager, researches), (12, self.focused, viewer, researches[::-1])]
        for period, action, session, targets in plan:
            thread = threading.Thread(target=self.loop, args=(period, action, session, targets), daemon=True)
            self.threads.append(thread)
            thread.start()

    def call(self, name, path, session, payload=None):
        started, status, body = time.monotonic(), 0, b""
        try:
            status, body, _ = http(path, method="GET" if payload is None else "POST",
                                   payload=payload, token=session.token())
        except (OSError, SystemExit) as error:
            status, body = 0, type(error).__name__.encode()
        self.records.append((name, status, time.monotonic() - started, time.time()))
        return body if status == 200 else None

    def rpc(self, name, session, payload):
        body = self.call(name, f"/rest/v1/rpc/{name}", session, payload)
        return None if body is None else json.loads(body)

    def panel(self, session, research, turn):
        self.rpc("sat06_overview", session, {})
        self.rpc("sat04_dashboard", session, {"p_research": research})

    def progress(self, session, research, turn):
        self.rpc("sat05_progress", session, {"p_research": research})

    def focused(self, session, research, turn):
        pages = self.rpc("sat06_pages", session, {"p_research": research})
        ready = [page for page in pages or [] if page["status"] == "recognized"]
        if not ready:
            return
        page = random.Random(turn).choice(ready)
        target = {"p_research": research, "p_document": page["document_id"], "p_page": page["page_number"]}
        found, after = [], None
        while True:
            part = self.rpc("sat06_evidence", session, {**target, "p_after": after})
            if part is None:
                return
            found += part
            if len(part) < 50:
                break
            after = part[-1]["id"]
        if found:
            self.call("recorte", f"/storage/v1/object/authenticated/satisfaction-evidence/{found[0]['object_key']}",
                      session)

    def loop(self, period, action, session, researches):
        turn = 0
        while not self.stopping.is_set():
            action(session, researches[turn % len(researches)], turn)
            turn += 1
            self.stopping.wait(period)

    def stop(self):
        self.stopping.set()
        for thread in self.threads:
            thread.join(timeout=60)

    def summary(self):
        by_name = {}
        for name in sorted({record[0] for record in self.records}):
            chosen = [record for record in self.records if record[0] == name]
            by_name[name] = {"latency_s": percentiles([r[2] for r in chosen]),
                             "status": dict(Counter(str(r[1]) for r in chosen))}
        return by_name


def jobs_timeline(env):
    return json.loads(sql(env.project, """select coalesce(json_agg(t),'[]') from (
      select j.id, j.research_id, extract(epoch from j.accepted_at) accepted,
        extract(epoch from a.started_at) claimed, a.consumer_id,
        extract(epoch from (select max(f.created_at) from satisfaction.forms f where f.document_id=j.document_id)) done
      from satisfaction_control.jobs j join satisfaction_control.attempts a on a.job_id=j.id and a.state='complete') t"""))


def reconcile(env, ingress, researches, failures):
    ids = ",".join(f"'{UUID(r)}'" for r in researches)
    totals = json.loads(sql(env.project, f"""select json_build_object(
      'jobs',(select json_object_agg(k,n) from (select state||':'||attempt_count k,count(*) n
         from satisfaction_control.jobs group by 1) x),
      'attempts',(select json_object_agg(k,n) from (select state||coalesce(':'||reason,'') k,count(*) n
         from satisfaction_control.attempts group by 1) x),
      'leased_attempts',(select count(*) from satisfaction_control.attempts where state='leased'),
      'documents',(select count(*) from satisfaction.documents where research_id in ({ids})),
      'pages',(select count(*) from satisfaction.pages where research_id in ({ids})),
      'recognized',(select count(*) from satisfaction.pages where research_id in ({ids}) and status='recognized'),
      'forms',(select count(*) from satisfaction.forms where research_id in ({ids})),
      'distinct_form_pages',(select count(distinct (document_id,page_number)) from satisfaction.forms
         where research_id in ({ids})),
      'answers',(select count(*) from satisfaction.answers where research_id in ({ids})),
      'batches',(select json_object_agg(status,n) from (select status,count(*) n from satisfaction.batches
         where research_id in ({ids}) group by 1) x),
      'evidence',(select count(*) from satisfaction_control.evidence),
      'evidence_verified',(select count(*) from satisfaction_control.evidence where verified_at is not null),
      'evidence_bytes',(select coalesce(sum(bytes),0) from satisfaction_control.evidence),
      'evidence_max_attempt_bytes',(select max(n) from (select sum(bytes) n
         from satisfaction_control.evidence group by attempt_id) x),
      'evidence_slots',(select count(distinct (document_id,page_number,kind,indicator))
         from satisfaction_control.evidence),
      'evidence_without_object',(select count(*) from satisfaction_control.evidence e
         left join storage.objects o on o.bucket_id='satisfaction-evidence' and o.name=e.id::text||'.png'
         where o.id is null or (o.metadata->>'size')::bigint<>e.bytes),
      'evidence_objects',(select count(*) from storage.objects where bucket_id='satisfaction-evidence'),
      'original_objects',(select count(*) from storage.objects where bucket_id='satisfaction-originals'),
      'database_bytes',pg_database_size(current_database()))"""))
    documents, pages = len(ingress.expected), sum(upload["pages"] for upload in ingress.uploads)
    rows = sql(env.project, f"""select encode(fl.sha256,'hex'),f.page_number,a.indicator,a.state,
      coalesce(a.final_option::text,'') from satisfaction.answers a join satisfaction.forms f on f.id=a.form_id
      join satisfaction_control.files fl on fl.id=f.document_id where f.research_id in ({ids})""").splitlines()
    observed = {}
    for row in rows:
        digest, page, indicator, state, option = row.split("|")
        observed[(digest, int(page), indicator)] = (state, option or None)
    wanted = {(digest, *key): value for digest, answers in ingress.expected.items() for key, value in answers.items()}
    totals["answers_divergent"] = sum(observed.get(key) != value for key, value in wanted.items())
    totals["answers_unexpected"] = len(observed.keys() - wanted.keys())
    expectations = {
        "trabalhos concluídos em uma tentativa": totals["jobs"] == {"complete:1": documents},
        "uma tentativa concluída por trabalho": totals["attempts"] == {"complete": documents},
        "nenhum lease órfão": totals["leased_attempts"] == 0,
        "documentos sem perda ou duplicidade": totals["documents"] == documents,
        "páginas reconhecidas": totals["pages"] == totals["recognized"] == pages,
        "um formulário por página": totals["forms"] == totals["distinct_form_pages"] == pages,
        "oito respostas por formulário": totals["answers"] == pages * len(INDICATORS),
        "votos iguais aos marcados": totals["answers_divergent"] == totals["answers_unexpected"] == 0,
        "lotes fora de processamento": "processing" not in totals["batches"],
        "evidências completas e verificadas": (totals["evidence"] == totals["evidence_verified"]
            == totals["evidence_slots"] == totals["evidence_objects"] == pages * CROPS_PER_PAGE),
        "objetos de evidência íntegros no catálogo": totals["evidence_without_object"] == 0,
        "originais sem perda": totals["original_objects"] == documents,
    }
    failures += [name for name, ok in expectations.items() if not ok]
    return totals


def verify_bytes(env, ingress, session, sample, failures):
    """Baixa pela fronteira humana e compara SHA-256 com o registro."""
    rows = sql(env.project, """select 'satisfaction-evidence/'||id||'.png', encode(sha256,'hex')
      from satisfaction_control.evidence union all
      select 'satisfaction-originals/'||id||'.pdf', encode(sha256,'hex') from satisfaction_control.files
      where state='confirmed'""").splitlines()
    pairs = [row.split("|") for row in rows]
    evidence = [pair for pair in pairs if pair[0].startswith("satisfaction-evidence/")]
    originals = [pair for pair in pairs if pair not in evidence]
    if sample and len(evidence) > sample:
        evidence = random.Random(9).sample(evidence, sample)

    def check(pair):
        status, body, _ = http(f"/storage/v1/object/authenticated/{pair[0]}", token=session.token())
        return status == 200 and hashlib.sha256(body).hexdigest() == pair[1]

    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=4) as execution:
        good = list(execution.map(check, evidence + originals))
    if not all(good):
        failures.append("bytes baixados divergentes do registro")
    if {digest for _, digest in originals} != set(ingress.expected):
        failures.append("originais divergentes dos enviados")
    return {"evidence_checked": len(evidence), "originals_checked": len(originals), "divergent": good.count(False),
            "seconds": round(time.monotonic() - started, 1)}


def wait_drain(env, seconds, samples, failures, phase):
    deadline = time.monotonic() + seconds
    while True:
        state = env.queue()
        if not state["queued"] and not state["leased"]:
            return
        if time.monotonic() > deadline:
            failures.append(f"{phase}: fila não terminou no prazo ({state})")
            return
        samples.append(env.cpu_sample())
        time.sleep(5)


def backends(env):
    return int(sql(env.project, "select count(*) from pg_stat_activity where usename ~ '^satisfaction_consumer_'"))


def pause(env, ingress, research, session, scale, failures):
    """C3: drena os dois consumidores, mantém o ingresso e retoma com os mesmos vínculos."""
    bindings = """select string_agg(concat_ws(':',sql_role,generation,session_id,enabled),',' order by sql_role)
      from satisfaction_control.consumers"""
    before = sql(env.project, bindings)
    at_pause = env.queue()
    started = time.time()
    sql(env.project, ";".join(f"alter role {ROLES[name]} nologin" for name in env.names))
    while backends(env):
        if time.time() - started > 600:
            failures.append("C3: consumidores não drenaram")
            break
        time.sleep(0.5)
    drained = time.time()
    state = env.queue()
    if state["leased"]:
        failures.append("C3: lease ativo após a drenagem")
    queued = "select id from satisfaction_control.jobs where state='queued'"
    frozen = set(sql(env.project, queued).split())
    ingress.send(research, session, 2, scale["c2_pages"])
    held = time.monotonic() + scale["pause_hold"]
    while time.monotonic() < held:
        current = env.queue()
        if current["attempts"] != state["attempts"] or current["leased"] or backends(env):
            failures.append("C3: aquisição ou conexão durante a pausa")
            break
        time.sleep(5)
    waiting = set(sql(env.project, queued).split())
    if not frozen <= waiting or len(waiting) != len(frozen) + 2:
        failures.append("C3: fila não preservada")
    if sql(env.project, bindings) != before:
        failures.append("C3: vínculo técnico alterado")
    resumed = time.time()
    sql(env.project, ";".join(f"alter role {ROLES[name]} login" for name in env.names))
    while env.queue()["attempts"] == state["attempts"]:
        if time.time() - resumed > 60:
            failures.append("C3: sem aquisição após a retomada")
            break
        time.sleep(0.5)
    return {"leased_at_pause": at_pause["leased"], "queued_at_pause": at_pause["queued"],
            "drain_seconds": round(drained - started, 1), "queued_preserved": len(frozen),
            "held_seconds": round(resumed - drained, 1), "first_claim_seconds": round(time.time() - resumed, 1),
            "started": started, "ended": time.time()}


def run_c1(env, scale, report, failures):
    research = env.research("C1")
    manager = Session(env.project, env.unit, "satisfaction_manager", "c1")
    ingress, samples = Ingress(env), []
    started = time.monotonic()
    ingress.send(research, manager, scale["c1_docs"], scale["c1_pages"])
    accepted = time.monotonic()
    pages = scale["c1_docs"] * scale["c1_pages"]
    wait_drain(env, pages * 4, samples, failures, "C1")
    finished = time.monotonic()
    report["ingress"] = ingress.uploads
    report["document_bytes"] = percentiles(list(ingress.originals.values()))
    report["seconds"] = {"ingress": round(accepted - started, 1), "processing": round(finished - accepted, 1),
                         "total": round(finished - started, 1)}
    report["pages_per_second"] = round(pages / (finished - accepted), 3)
    timeline = jobs_timeline(env)
    report["job_processing_s"] = percentiles([job["done"] - job["claimed"] for job in timeline if job["done"]])
    report["reconciliation"] = reconcile(env, ingress, [research], failures)
    report["bytes"] = verify_bytes(env, ingress, manager, 0, failures)
    report["resources"] = env.resources(samples)


def run_c2(env, scale, report, failures):
    researches = [env.research("C2-A"), env.research("C2-B")]
    managers = [Session(env.project, env.unit, "satisfaction_manager", f"c2-{i}") for i in range(2)]
    viewer = Session(env.project, env.unit, "satisfaction_viewer", "c2-viewer")
    ingress, samples, timeline = Ingress(env), [], []
    turn, paused = 0, None
    started = time.monotonic()
    ingress.send(researches[0], managers[0], 4, scale["c2_pages"])
    ingress.send(researches[1], managers[1], 4, scale["c2_pages"])
    last_send = [time.monotonic()] * 2
    readers = Readers(env, researches, managers[0], viewer)
    try:
        while True:
            out = paused["ended"] - paused["started"] if paused else 0
            effective = time.monotonic() - started - out
            if effective >= scale["c2_seconds"] and len(ingress.expected) >= scale["c2_min_docs"]:
                break
            state = env.queue()
            if state["broken"]:
                failures.append(f"C2: trabalho encerrado sem sucesso ({state})")
                break
            if paused is None and effective >= scale["pause_at"] and state["leased"] == len(env.names):
                paused = pause(env, ingress, researches[turn % 2], managers[turn % 2], scale, failures)
                turn += 1
                continue
            actor = turn % 2
            backlog = state["queued"] + state["leased"]
            if backlog < BACKLOG_TARGET and time.monotonic() - last_send[actor] >= ACTOR_INTERVAL:
                ingress.send(researches[actor], managers[actor],
                             min(BATCH_DOCS, BACKLOG_TARGET - backlog + 2), scale["c2_pages"])
                last_send[actor], turn = time.monotonic(), turn + 1
            elif backlog < BACKLOG_TARGET and time.monotonic() - last_send[1 - actor] >= ACTOR_INTERVAL:
                turn += 1
            timeline.append({"at": time.time(), **state})
            samples.append(env.cpu_sample())
            time.sleep(3)
        if paused is None:
            failures.append("C3: a pausa não foi exercitada")
        ingress_end = time.time()
        effective = time.monotonic() - started - (paused["ended"] - paused["started"] if paused else 0)
        wait_drain(env, 900, samples, failures, "C2")
    finally:
        readers.stop()
    finished = time.monotonic()
    jobs = jobs_timeline(env)
    pages = sum(item["pages"] for item in ingress.uploads)
    window = [sample for sample in timeline
              if not paused or not paused["started"] <= sample["at"] <= paused["ended"]]
    claims = {}
    for job in jobs:
        claims.setdefault(job["consumer_id"], []).append(job["claimed"])
    busiest = {name: max(sum(start <= other < start + 600 for other in times) for start in times)
               for name, times in ((n, claims.get(env.technical[n][0], [])) for n in env.names) if times}
    paused_span = (paused["started"], paused["ended"]) if paused else (0, 0)
    report["c3_pause"] = paused
    report["seconds"] = {"total": round(finished - started, 1), "effective_ingress_load": round(effective, 1),
                         "paused": round(paused_span[1] - paused_span[0], 1),
                         "tail_after_ingress": round(time.time() - ingress_end, 1)}
    report["documents"], report["pages"] = len(ingress.expected), pages
    report["uploads"] = {"count": len(ingress.uploads),
                         "seconds": percentiles([item["seconds"] for item in ingress.uploads])}
    report["document_bytes"] = percentiles(list(ingress.originals.values()))
    report["pages_per_second_effective"] = round(pages / (finished - started - report["seconds"]["paused"]), 3)
    report["job_processing_s"] = percentiles([job["done"] - job["claimed"] for job in jobs if job["done"]])
    outside = [job for job in jobs if not (job["accepted"] <= paused_span[1] and job["claimed"] >= paused_span[0])]
    report["queue_wait_s_without_pause"] = percentiles([job["claimed"] - job["accepted"] for job in outside])
    report["queue_wait_s_all"] = percentiles([job["claimed"] - job["accepted"] for job in jobs])
    report["jobs_per_consumer"] = {name: len(claims.get(env.technical[name][0], [])) for name in env.names}
    report["max_claims_in_10_min"] = busiest
    report["sustained"] = {
        "samples": len(window),
        "share_with_two_leases": round(sum(s["leased"] == 2 for s in window) / max(1, len(window)), 3),
        "share_without_lease": round(sum(s["leased"] == 0 for s in window) / max(1, len(window)), 3),
        "queued": percentiles([s["queued"] for s in window])}
    report["reads"] = readers.summary()
    if any(record[1] >= 500 or record[1] == 0 for record in readers.records):
        failures.append("leituras com erro 5xx ou falha de transporte")
    if any(record[1] != 200 for record in readers.records):
        failures.append("leituras recusadas")
    if not all(report["jobs_per_consumer"].values()):
        failures.append("um consumidor não processou trabalhos")
    report["reconciliation"] = reconcile(env, ingress, researches, failures)
    report["bytes"] = verify_bytes(env, ingress, managers[0], 500, failures)
    report["resources"] = env.resources(samples)
    report["queue_timeline"] = timeline


def main():
    scenario = sys.argv[1] if len(sys.argv) == 2 else ""
    scale_name = os.environ.get("SAT09_SCALE", "ensaio")
    if scenario not in ("c1", "c2") or scale_name not in SCALES:
        raise SystemExit("Uso: SAT09_SCALE=ensaio|completa sat09_capacity.py c1|c2")
    env = Environment(1 if scenario == "c1" else 2)
    output = env.temporary / "sat09-capacity"
    output.mkdir(exist_ok=True)
    report = {"scenario": scenario, "scale": scale_name, "parameters": SCALES[scale_name],
              "runner": {"cpus": os.cpu_count(),
                         "memory_bytes": os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")},
              "sha": os.environ.get("GITHUB_SHA")}
    failures = []
    try:
        env.start()
        (run_c1 if scenario == "c1" else run_c2)(env, SCALES[scale_name], report, failures)
        for service, state in report["resources"].items():
            if not state["running"] or state["oom_killed"] or state.get("oom_kill") or state["restarts"]:
                failures.append(f"{service}: OOM, reinício ou parada")
    except BaseException as error:
        failures.append(f"execução interrompida: {type(error).__name__}: {str(error)[:200]}")
        try:
            report["queue_at_failure"] = env.queue()
            report["attempts_at_failure"] = sql(env.project, """select state,coalesce(reason,'-'),count(*)
              from satisfaction_control.attempts group by 1,2""")
        except BaseException:
            pass
        raise
    finally:
        report["failures"] = failures
        report["approved"] = not failures
        (output / f"{scenario}.json").write_text(json.dumps(report, indent=1))
        printable = json.dumps({k: v for k, v in report.items() if k != "queue_timeline"}, indent=1)
        print(printable)
        if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(summary, "a") as stream:
                stream.write(f"### SAT-09 {scenario.upper()} ({scale_name}): "
                             f"{'APROVADA' if not failures else 'REPROVADA'}\n\n```json\n{printable}\n```\n")
        env.stop()
    if failures:
        raise SystemExit(f"SAT-09 {scenario.upper()} reprovada: {'; '.join(failures)}")
    print(f"PASS SAT-09 {scenario.upper()} ({scale_name}).")


if __name__ == "__main__":
    main()
