"""Ensaio ponta a ponta com credenciais efêmeras no Compose descartável da CI."""

import base64
import hashlib
import json
import os
import re
import secrets
import subprocess
import time
from http.client import HTTPConnection
from pathlib import Path
from uuid import UUID, uuid4

SOURCE = Path(__file__).resolve().parents[2] / "apps/satisfaction/tests/synthetic_pdf.py"
WORKER_ROLE = "satisfaction_consumer_local"
SERVICES = ("satisfaction-upload", "satisfaction-transfer", "satisfaction-worker")


def docker(project, service, argv, source=b""):
    result = subprocess.run(["docker", "exec", "-i", f"{project}-{service}-1", *argv], input=source,
                            capture_output=True, timeout=20)
    if result.returncode != 0:
        raise SystemExit(f"SAT-05 runtime: operação de fixture falhou no serviço {service}.")
    return result.stdout


def sql(project, command):
    return docker(project, "db", ["psql", "-XqAt", "-U", "supabase_admin", "-d", "postgres",
                                 "-v", "ON_ERROR_STOP=1"], command.encode()).decode().strip()


def http(path, *, method="GET", payload=None, token=None, headers=None):
    connection = HTTPConnection("127.0.0.1", 54321, timeout=45)
    headers = dict(headers or {})
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if isinstance(payload, dict):
        headers["Content-Type"] = "application/json"
        payload = json.dumps(payload).encode()
    try:
        connection.request(method, path, body=payload, headers=headers)
        result = connection.getresponse()
        return result.status, result.read(), dict(result.getheaders())
    finally:
        connection.close()


def expect(result, status, phase):
    if result[0] != status:
        safe_messages = {
            "Operação de ingestão indisponível.", "Fronteira de ingestão indisponível.",
            "Original pendente de reconciliação.", "Original divergente da reserva.",
            "Representação de objeto inesperada.", "PDF rejeitado pela validação.",
        }
        try:
            detail = json.loads(result[1]).get("detail")
        except (ValueError, AttributeError):
            detail = None
        reason = f" {detail}" if isinstance(detail, str) and detail in safe_messages else ""
        raise SystemExit(f"SAT-05 runtime: {phase}, HTTP {result[0]}, esperado {status}.{reason}")
    return result[1]


def denied(result, phase):
    if result[0] not in (400, 401, 403, 404, 405):
        raise SystemExit(f"SAT-05 runtime: {phase}, esperava negação e recebeu HTTP {result[0]}.")


def account(project, user_id, email, password, *, technical=False):
    payload = {"id": user_id, "email": email, "password": password, "email_confirm": True}
    if technical:
        sql(project, f"insert into private.technical_provision_intents(user_id) values ('{user_id}')")
        payload["app_metadata"] = {"gg_identity_kind": "technical"}
    result = docker(project, "identity", ["node", "--input-type=module", "-e", """
import {readFileSync} from 'node:fs';
const response = await fetch('http://auth:9999/admin/users', {
  method:'POST', redirect:'error', headers:{Authorization:'Bearer '+process.env.GG_IDENTITY_AUTH_ADMIN_KEY,
    'Content-Type':'application/json'}, body:readFileSync(0)
});
process.stdout.write(String(response.status));
"""], json.dumps(payload).encode())
    if result not in (b"200", b"201"):
        raise SystemExit("SAT-05 runtime: criação administrativa da fixture recusada.")


def technical_session(project, email, password):
    result = docker(project, "satisfaction-worker", ["python", "-B", "-c", """
import http.client, sys
c=http.client.HTTPConnection('satisfaction-transfer',8080,timeout=10)
c.request('POST','/technical-session/password',sys.stdin.buffer.read(),{'Content-Type':'application/json'})
r=c.getresponse()
if r.status != 200:
    sys.exit(1)
sys.stdout.buffer.write(r.read())
"""], json.dumps({"email": email, "password": password}).encode())
    tokens = json.loads(result)
    payload = tokens["access_token"].split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    return result, str(UUID(claims["sub"])), str(UUID(claims["session_id"]))


def fixture_pdf(project):
    return docker(project, "satisfaction-worker", ["python", "-B", "-c", """
import sys
ns={'__name__':'sat05_pdf_fixture'}
exec(compile(sys.stdin.buffer.read(),'synthetic_pdf.py','exec'),ns)
page=ns['form']([(0,0,ns['BLUE'],'x')],comment=True)
sys.stdout.buffer.write(ns['pdf_bytes']([page]))
"""], SOURCE.read_bytes())


def multipart(pdfs):
    boundary = "SAT05FixtureRuntime"
    part = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"sintetico.pdf\"\r\n"
            "Content-Type: application/pdf\r\n\r\n").encode()
    items = [item for pdf in pdfs for item in (part, pdf, b"\r\n")]
    body = b"".join([*items, f"--{boundary}--\r\n".encode()])
    return body, f"multipart/form-data; boundary={boundary}"


def upload(research, token, pdfs, key, *, version=1):
    body, content_type = multipart(pdfs)
    result = http(f"/api/satisfaction/v1/researches/{research}/uploads", method="POST", token=token, payload=body,
                  headers={"Content-Type": content_type, "If-Match": str(version), "Idempotency-Key": key})
    return result, len(body)


def metrics(project):
    source = """
import json,os
from pathlib import Path
cgroup=Path('/sys/fs/cgroup')
cpu=dict(line.split() for line in (cgroup/'cpu.stat').read_text().splitlines())
io=[item for line in (cgroup/'io.stat').read_text().splitlines() for item in line.split()[1:]]
fs=os.statvfs('/tmp')
print(json.dumps(dict(cpu_us=int(cpu['usage_usec']),peak_bytes=int((cgroup/'memory.peak').read_text()),
  io_bytes=sum(int(item.split('=')[1]) for item in io if item.startswith(('rbytes=','wbytes='))),
  tmp_bytes=(fs.f_blocks-fs.f_bavail)*fs.f_frsize)))
"""
    return {service: json.loads(docker(project, service, ["python", "-B", "-c", source])) for service in SERVICES}


def assert_capacity(project, research, token, pdf):
    size = 10 * 1024 * 1024 - 1
    start = pdf.rindex(b"startxref")
    samples = [pdf[:start] + b"%" + bytes([index]) * (size - len(pdf) - 2) + b"\n" + pdf[start:]
               for index in range(ord("A"), ord("J"))]
    baseline = int(sql(project, "select pg_database_size(current_database())"))
    before = metrics(project)
    started = time.monotonic()
    result, body_bytes = upload(research, token, samples, str(uuid4()))
    accepted = time.monotonic()
    files = json.loads(expect(result, 200, "upload próximo ao teto do perfil"))["files"]
    if len(files) != len(samples) or any(file["status"] != "confirmed" for file in files):
        raise SystemExit("SAT-05 runtime: lote de capacidade não foi confirmado integralmente.")
    ids = ",".join(f"'{UUID(file['document_id'])}'" for file in files)
    stored = int(sql(project, f"""select coalesce(sum((o.metadata->>'size')::bigint),0)
      from storage.objects o join satisfaction_control.files f on o.name = f.id::text || '.pdf'
      where f.id in ({ids}) and o.bucket_id='satisfaction-originals'"""))
    if stored != len(samples) * size or body_bytes > 95_000_000:
        raise SystemExit("SAT-05 runtime: volume armazenado ou multipart divergente do ensaio.")
    for _ in range(150):
        state = sql(project, f"select count(*) filter(where state='complete'),count(*) filter(where state in ('failed','suspended','cancelled')) from satisfaction_control.jobs where document_id in ({ids})")
        complete, failed = map(int, state.split("|"))
        if failed:
            raise SystemExit("SAT-05 runtime: falha ao consumir lote de capacidade.")
        if complete == len(samples):
            break
        time.sleep(1)
    else:
        raise SystemExit("SAT-05 runtime: lote de capacidade não terminou no prazo.")
    growth = int(sql(project, "select pg_database_size(current_database())")) - baseline
    print(f"PASS SAT-05 capacidade: objeto={size} B, multipart={body_bytes} B, framing={body_bytes-stored} B,",
          f"Storage={stored} B, ingestão={accepted-started:.3f} s, jornada={time.monotonic()-started:.3f} s, ΔPG={growth} B.")
    for service, after in metrics(project).items():
        print(f"SAT-05 capacidade {service}: pico cgroup={after['peak_bytes']} B,",
              f"ΔCPU={after['cpu_us']-before[service]['cpu_us']} μs,",
              f"ΔI/O em bloco={after['io_bytes']-before[service]['io_bytes']} B,",
              f"tmpfs final={after['tmp_bytes']} B.")


def assert_storage_boundary(doc, token, technical_token):
    objects = "/storage/v1/object"
    key = f"satisfaction-originals/{doc}.pdf"
    authenticated = f"{objects}/authenticated/{key}"
    for method, path, label in (
        ("GET", f"{objects}/public/{key}", "GET público"),
        ("GET", f"{objects}/{key}", "GET por alias sem authenticated"),
        ("GET", authenticated + "?download=1", "GET com query"),
        ("GET", authenticated.replace(".pdf", "%2epdf"), "GET com escape"),
        ("HEAD", authenticated, "HEAD"),
        ("POST", f"{objects}/list/satisfaction-originals", "listagem"),
        ("POST", f"{objects}/sign/{key}", "assinatura"),
        ("POST", f"{objects}/{key}", "POST"),
        ("PUT", f"{objects}/{key}", "PUT"),
        ("DELETE", f"{objects}/{key}", "DELETE"),
    ):
        denied(http(path, method=method, token=token), f"fronteira de Storage ({label})")
    denied(http(authenticated), "leitura sem sessão")
    denied(http(authenticated, token=technical_token), "leitura pública com sessão de serviço")
    denied(http(authenticated, token=token, headers={"Range": "bytes=0-1"}), "leitura parcial no proxy")
    denied(http(f"{objects}/authenticated/satisfaction-originals/{uuid4()}.pdf", token=token),
           "leitura de UUID sem vínculo")
    print("PASS SAT-05 Storage: acesso público, assinatura, listagem, aliases, mutações e URL técnica negados.")


def assert_human_boundary(project, manager, unit, research, doc, token, pdf):
    counter = f"select count(*) from satisfaction_control.operations where research_id='{research}'"
    previous = sql(project, counter)
    for supplied, phase in ((None, "JWT ausente"), (token.rsplit(".", 1)[0] + ".invalid", "JWT alterado")):
        denied(upload(research, supplied, [pdf], str(uuid4()))[0], phase)
    denied(upload(str(uuid4()), token, [pdf], str(uuid4()))[0], "pesquisa fora do vínculo")
    expect(upload(research, token, [pdf], str(uuid4()), version=2)[0], 409, "versão de pesquisa divergente")
    assignment = f"user_id='{manager}' and unit_id='{unit}'"
    sql(project, f"update core.user_role_assignments set role_id=(select id from core.roles where key='satisfaction_viewer') where {assignment}")
    try:
        denied(upload(research, token, [pdf], str(uuid4()))[0], "ingestão por Viewer da unidade")
        expect(http(f"/storage/v1/object/authenticated/satisfaction-originals/{doc}.pdf", token=token),
               200, "leitura própria por Viewer da unidade")
    finally:
        sql(project, f"update core.user_role_assignments set role_id=(select id from core.roles where key='satisfaction_manager') where {assignment}")
    if sql(project, counter) != previous:
        raise SystemExit("SAT-05 runtime: chamadas recusadas abriram operação de ingestão.")
    print("PASS SAT-05 humana: Viewer pôde ler, e perfil, JWT e versão inválidos foram recusados sem abrir ingestão.")


def assert_hba(project, credentials):
    exercise = """
import json, sys
import psycopg
role,password=json.load(sys.stdin)
try:
    with psycopg.connect(host='sat05-db',dbname='postgres',user=role,password=password,connect_timeout=3):
        raise SystemExit(1)
except psycopg.OperationalError as error:
    if 'pg_hba.conf rejects' not in str(error):
        raise SystemExit(2)
"""
    for role, kind, origin in (
        ("satisfaction_ingest_login", "ingest", "satisfaction-worker"),
        ("satisfaction_transfer_login", "transfer", "satisfaction-worker"),
        (WORKER_ROLE, "worker", "satisfaction-upload"),
    ):
        docker(project, origin, ["python", "-B", "-c", exercise], json.dumps((role, credentials[kind])).encode())
    print("PASS SAT-05 HBA: as três senhas válidas foram recusadas na origem incorreta.")


def assert_claim_race(project, doc):
    exercise = """
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
import psycopg,sys
password=Path('/run/secrets/sat05_worker_password').read_text().strip()
barrier=Barrier(2,timeout=5)
def claim():
    with psycopg.connect(host='sat05-db',dbname='postgres',user=sys.argv[1],password=password,
                         connect_timeout=3,autocommit=True) as connection:
        barrier.wait()
        return len(connection.execute('select * from satisfaction_work.claim()').fetchall())
with ThreadPoolExecutor(max_workers=2) as execution:
    results=[execution.submit(claim) for _ in range(2)]
    if sorted(item.result() for item in results) != [0,1]:
        raise SystemExit(1)
"""
    docker(project, "satisfaction-worker", ["python", "-B", "-c", exercise, WORKER_ROLE])
    old = sql(project, f"""update satisfaction_control.attempts a set expires_at=clock_timestamp()-interval '1 second'
       from satisfaction_control.jobs j where j.id=a.job_id and j.document_id='{doc}' and a.state='leased'
       returning a.id,a.fence""")
    attempt, fence = old.split("|")
    data = json.dumps({"attempt": str(UUID(attempt)), "fence": int(fence)}).encode()
    renew = """
import json,sys
from pathlib import Path
import psycopg
args=json.load(sys.stdin)
p=Path('/run/secrets/sat05_worker_password').read_text().strip()
with psycopg.connect(host='sat05-db',dbname='postgres',user=sys.argv[1],password=p,autocommit=True) as c:
    if c.execute('select satisfaction_work.renew(%s,%s)',(args['attempt'],args['fence'])).fetchone()[0] is not None:
        raise SystemExit(1)
"""
    docker(project, "satisfaction-worker", ["python", "-B", "-c", renew, WORKER_ROLE], data)
    print("PASS SAT-05 fila: duas conexões disputaram o mesmo trabalho, uma adquiriu e o lease vencido não foi renovado.")


def assert_revocation(project, technical_id, session):
    exercise = """
from pathlib import Path
import psycopg,sys
password=Path('/run/secrets/sat05_worker_password').read_text().strip()
config=dict(host='sat05-db',dbname='postgres',password=password,connect_timeout=3,application_name='sat05-revocation-ci')
with psycopg.connect(user=sys.argv[1],autocommit=True,**config) as connection:
    if connection.execute('select session_user').fetchone()[0] != sys.argv[1]:
        raise SystemExit(1)
    sys.stdin.buffer.readline()
    try:
        connection.execute('select session_user').fetchone()
    except psycopg.OperationalError:
        pass
    else:
        raise SystemExit(2)
try:
    with psycopg.connect(user=sys.argv[1], **config):
        raise SystemExit(3)
except psycopg.OperationalError as error:
    if 'not permitted to log in' not in str(error):
        raise SystemExit(4)
"""
    command = ["docker", "exec", "-i", f"{project}-satisfaction-worker-1", "python", "-B", "-c", exercise, WORKER_ROLE]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as test:
        try:
            for _ in range(30):
                ready = sql(project, "select count(*) from pg_stat_activity where application_name='sat05-revocation-ci'")
                if ready == "1":
                    break
                time.sleep(0.1)
            else:
                raise SystemExit("SAT-05 runtime: conexão anterior à revogação ausente.")
            if sql(project, f"select satisfaction_control.disable_consumer('{technical_id}',1)") != "2":
                raise SystemExit("SAT-05 runtime: revogação não avançou a geração.")
            if sql(project, f"select satisfaction_control.drain_consumer('{technical_id}',2)") != "t":
                raise SystemExit("SAT-05 runtime: conexão anterior não foi drenada.")
            test.communicate(input=b"revogado\n", timeout=10)
        finally:
            if test.poll() is None:
                test.kill()
    revoked = sql(project, f"""select not exists(select from auth.sessions where id='{session}')
      and not exists(select from auth.refresh_tokens where session_id='{session}')
      and not exists(select from pg_stat_activity where usename='{WORKER_ROLE}')""")
    if test.returncode != 0 or revoked != "t":
        raise SystemExit("SAT-05 runtime: sessão, refresh ou conexão SQL conservou autoridade.")
    print("PASS SAT-05 revogação: sessão e refresh removidos, conexão anterior encerrada e novo login SQL negado.")


def assert_durable_debit(project, research, token):
    opened = expect(http("/rest/v1/rpc/sat05_begin", method="POST", token=token, payload={
        "p_research": research, "p_research_version": 1, "p_request": str(uuid4()),
    }), 200, "abertura para stream incompleto")
    operation = str(UUID(json.loads(opened)[0]["operation_id"]))
    sealed = docker(project, "satisfaction-upload", ["python", "-B", "-c", """
import hashlib, sys
from pathlib import Path
import psycopg
op=sys.stdin.read()
p=Path('/run/secrets/sat05_ingest_password').read_text().strip()
with psycopg.connect(host='sat05-db',dbname='postgres',user='satisfaction_ingest_login',password=p,autocommit=True) as c:
    row=c.execute("select satisfaction_ingest.seal_validated_file(%s,1,3,1,%s,'falha-sintetica.pdf')",(op,hashlib.sha256(b'abc').digest())).fetchone()
    print(row[0])
"""], operation.encode())
    file_id = str(UUID(sealed.decode().strip()))
    reserved = expect(http("/rest/v1/rpc/sat05_reserve", method="POST", token=token, payload={
        "p_operation": operation, "p_file": file_id,
    }), 200, "reserva para stream incompleto")
    proof = str(UUID(json.loads(reserved)[0]["transfer_proof"]))
    denied(http(f"/storage/v1/object/authenticated/satisfaction-originals/{file_id}.pdf", token=token),
           "leitura humana da reserva pendente")
    request = json.dumps({"key": f"{file_id}.pdf", "proof": proof, "token": token}).encode()
    exercise = r"""
import http.client,json,sys
v=json.loads(sys.stdin.buffer.readline())
path='/transfer/satisfaction-originals/'+v['key']
h={'Authorization':'Bearer '+v['token'],'X-SAT05-Proof':v['proof'],'Content-Type':'application/pdf'}
def post(data):
    c=http.client.HTTPConnection('satisfaction-transfer',8080,timeout=10)
    c.request('POST',path,data,h)
    return c
def status(c):
    r=c.getresponse(); print(r.status); r.read(); c.close()
first=http.client.HTTPConnection('satisfaction-transfer',8080,timeout=10)
first.putrequest('POST',path)
for name,value in h.items():
    first.putheader(name,value)
first.putheader('Transfer-Encoding','chunked')
first.endheaders(b'1\x0d\x0ax\x0d\x0a')
sys.stdin.buffer.readline()
status(post(b'abc'))
first.send(b'0\x0d\x0a\x0d\x0a')
status(first)
for _ in range(3):
    status(post(b'x'))
"""
    command = ["docker", "exec", "-i", f"{project}-satisfaction-upload-1", "python", "-B", "-c", exercise]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as test:
        try:
            test.stdin.write(request + b"\n")
            test.stdin.flush()
            for _ in range(30):
                active = sql(project, f"select count(*) from satisfaction_control.transfer_debits where file_id='{file_id}' and finished_at is null")
                if active == "1":
                    break
                time.sleep(0.1)
            else:
                raise SystemExit("SAT-05 runtime: o débito da primeira transferência não confirmou durante o envio.")
            transferred, _ = test.communicate(input=b"next\n", timeout=12)
        finally:
            if test.poll() is None:
                test.kill()
    if test.returncode != 0:
        raise SystemExit("SAT-05 runtime: ensaio concorrente de transferência interrompido.")
    if transferred.splitlines() != [b"403", b"409", b"409", b"409", b"403"]:
        raise SystemExit("SAT-05 runtime: exclusão por chave ou limite de transferências divergente.")
    valid = sql(project, f"""select (select count(*) from satisfaction_control.transfer_debits where file_id='{file_id}' and method='POST')=3
      and not exists (select 1 from storage.objects where bucket_id='satisfaction-originals' and name='{file_id}.pdf')
      and not exists (select 1 from satisfaction_control.jobs where document_id='{file_id}')""")
    if valid != "t":
        raise SystemExit("SAT-05 runtime: stream incompleto afetou a custódia ou a fila.")
    expect(http("/rest/v1/rpc/sat05_confirm", method="POST", token=token, payload={"p_operation": operation}),
           200, "encerramento da fixture de stream")
    reconciled = sql(project, f"""select satisfaction_control.reconcile_original('{file_id}',false,'Fixture encerrada com stream incompleto');
      select count(*) from satisfaction.document_fingerprints where reservation_id='{file_id}';
      select satisfaction_control.reconcile_original('{file_id}',true,'Fixture: ingresso interrompido antes do Storage');
      select count(*) from satisfaction.document_fingerprints where reservation_id='{file_id}';""")
    if reconciled.splitlines() != ["expired", "1", "released", "0"]:
        raise SystemExit("SAT-05 runtime: a reconciliação perdeu ou reteve indevidamente o fingerprint da fixture.")
    print("PASS SAT-05 runtime: concorrência negada, três débitos persistentes, quarta aquisição recusada e custódia intacta.")
    print("PASS SAT-05 reconciliação: expiração reteve o fingerprint, liberado após confirmação específica da ausência.")


def pause_pdfs(project, page_counts):
    """PDFs sintéticos distintos, com uma marca válida por página."""
    return [base64.b64decode(item) for item in json.loads(docker(project, "satisfaction-worker", ["python", "-B", "-c", """
import base64, json, sys
ns={'__name__':'sat05_pdf_fixture'}
exec(compile(sys.stdin.buffer.read(),'synthetic_pdf.py','exec'),ns)
docs=[ns['pdf_bytes']([ns['form']([(row,column,ns['BLACK'],'x')]) for row in range(count)])
      for column,count in enumerate(json.loads(sys.argv[1]))]
print(json.dumps([base64.b64encode(doc).decode() for doc in docs]))
""", json.dumps(page_counts)], SOURCE.read_bytes()))]


def assert_safe_pause(project, unit, token, technical_id):
    """SAT-09: NOLOGIN interrompe aquisições, conclui o trabalho em curso e preserva a sessão."""
    research = str(uuid4())
    sql(project, f"""insert into satisfaction.researches(id,unit_id,name,competence)
      values ('{research}','{unit}','Pausa segura sintética','2097-02-01')""")
    *initial, during = pause_pdfs(project, [6, 5, 4, 3, 2])
    scope = f"satisfaction_control.jobs j where j.research_id='{research}'"
    attempts = f"satisfaction_control.attempts a join satisfaction_control.jobs j on j.id=a.job_id where j.research_id='{research}'"
    backends = f"select count(*) from pg_stat_activity where usename='{WORKER_ROLE}'"

    def states():
        return sql(project, f"""select coalesce(string_agg(j.document_id::text||':'||j.state||':'||j.attempt_count,
          ',' order by j.document_id),'') from {scope}""")

    def wait(query, expected, seconds, phase):
        deadline = time.monotonic() + seconds
        while sql(project, query) != expected:
            if time.monotonic() > deadline:
                raise SystemExit(f"SAT-09 pausa: {phase}. Trabalhos: {states()}.")
            time.sleep(0.2)

    def check(query, phase):
        if sql(project, query) != "t":
            raise SystemExit(f"SAT-09 pausa: {phase}. Trabalhos: {states()}.")

    result, _ = upload(research, token, initial, str(uuid4()))
    files = json.loads(expect(result, 200, "carga sintética da pausa"))["files"]
    if len(files) != 4 or any(item["status"] != "confirmed" for item in files):
        raise SystemExit("SAT-09 pausa: carga sintética não confirmada.")
    wait(f"select count(*) from {scope} and j.state='leased'", "1", 30, "nenhum trabalho em andamento")
    in_flight = str(UUID(sql(project, f"select j.document_id from {scope} and j.state='leased'")))
    paused_at = time.monotonic()
    sql(project, f"alter role {WORKER_ROLE} nologin")
    wait(backends, "0", 60, "consumidor não drenou")
    drained = time.monotonic() - paused_at
    check(f"""select (select state='complete' from {scope} and j.document_id='{in_flight}')
      and (select count(*) filter (where j.state='queued' and j.attempt_count=0) >= 2
        and count(*) filter (where j.state not in ('queued','complete'))=0 from {scope})
      and (select count(*) from {attempts}) = (select count(*) from {scope} and j.state='complete')
      and not exists (select 1 from satisfaction_control.attempts where consumer_id='{technical_id}' and state='leased')""",
          "drenagem deixou trabalho em andamento, lease ou fila inconsistente")

    result, _ = upload(research, token, [during], str(uuid4()))
    added = json.loads(expect(result, 200, "ingresso durante a pausa"))["files"]
    if len(added) != 1 or added[0].get("status") != "confirmed":
        raise SystemExit("SAT-09 pausa: ingresso durante a pausa não confirmado.")
    frozen = states()
    time.sleep(6)  # Três ciclos ociosos do consumidor.
    if states() != frozen or sql(project, backends) != "0":
        raise SystemExit("SAT-09 pausa: houve aquisição durante a pausa.")
    running = subprocess.run(["docker", "inspect", "-f", "{{.State.Running}}", f"{project}-satisfaction-worker-1"],
                             check=True, capture_output=True, text=True, timeout=20).stdout.strip()
    check(f"""select enabled and generation=1 and exists (select 1 from auth.sessions s where s.id=c.session_id)
      from satisfaction_control.consumers c where user_id='{technical_id}'""", "vínculo técnico alterado pela pausa")
    if running != "true":
        raise SystemExit("SAT-09 pausa: consumidor encerrado durante a pausa.")

    sql(project, f"alter role {WORKER_ROLE} login")
    wait(f"select count(*) from {scope} and j.state='complete'", "5", 120, "retomada incompleta")
    check(f"""select (select bool_and(j.attempt_count=1) from {scope})
      and (select count(*)=5 and count(distinct a.job_id)=5 and bool_and(a.state='complete') from {attempts})
      and not exists (select 1 from satisfaction.documents d where d.research_id='{research}' and
        (select count(*) from satisfaction.forms f where f.document_id=d.id)
          is distinct from (select count(*) from satisfaction.pages p where p.document_id=d.id))
      and (select count(*)=20 and count(distinct (document_id,page_number))=20 from satisfaction.forms
        where research_id='{research}')
      and (select count(*)=160 from satisfaction.answers a join satisfaction.forms f on f.id=a.form_id
        where f.research_id='{research}')
      and not exists (select 1 from satisfaction.batches where research_id='{research}' and status='processing')""",
          "retomada com perda, duplicidade, nova tentativa ou lote pendente")
    print(f"PASS SAT-09 pausa: trabalho em curso concluído em {drained:.1f} s, nenhuma aquisição durante a pausa,",
          "ingresso preservado na fila e retomada com a mesma sessão: 5 trabalhos, 20 formulários, 5 tentativas.")


def verify_runtime(project, credentials, technical):
    if (os.environ.get("CI") != "true" or os.environ.get("GITHUB_ACTIONS") != "true"
            or not re.fullmatch(r"gg-identity-ci-\d+-\d+", project)):
        raise SystemExit("Ensaio funcional permitido somente no Compose descartável da CI.")
    # Import tardio: o notebook instala este arquivo sem o ci_timing.
    from ci_timing import end, step
    step("fixtures")
    technical_id, technical_email = technical
    technical_password = secrets.token_hex(20)
    account(project, technical_id, technical_email, technical_password, technical=True)
    worker_tokens, authenticated_user, session = technical_session(project, technical_email, technical_password)
    if authenticated_user != technical_id:
        raise SystemExit("SAT-05 runtime: titularidade técnica divergente.")
    unit, research = str(uuid4()), str(uuid4())
    manager, manager_email, manager_password = str(uuid4()), f"sat05-{uuid4()}@example.test", secrets.token_hex(20)
    account(project, manager, manager_email, manager_password)
    sql(project, f"""begin;
      insert into core.units(id,code,name) values ('{unit}','SAT05-RUNTIME','Unidade sintética SAT-05');
      insert into satisfaction.researches(id,unit_id,name,competence) values ('{research}','{unit}','Pesquisa sintética SAT-05','2097-01-01');
      insert into private.identity_credentials(user_id,state) values ('{manager}','active');
      insert into core.user_role_assignments(user_id,role_id,scope_type,unit_id)
        select '{manager}',id,'unit','{unit}' from core.roles where key='satisfaction_manager';
      select satisfaction_control.register_consumer('{technical_id}','{WORKER_ROLE}','{unit}');
      alter role {WORKER_ROLE} password '{credentials['worker']}';
      alter role satisfaction_ingest_login password '{credentials['ingest']}' login;
      alter role satisfaction_transfer_login password '{credentials['transfer']}' login;
      update satisfaction_control.settings set enabled=true;
      select satisfaction_control.bind_consumer('{technical_id}','{session}',1);
      commit;""")
    attachment = None
    try:
        result = expect(http("/auth/v1/token?grant_type=password", method="POST", payload={
            "email": manager_email, "password": manager_password,
        }), 200, "sessão humana")
        token = json.loads(result)["access_token"]
        pdf = fixture_pdf(project)
        step("hba")
        assert_hba(project, credentials)
        step("upload")
        key = str(uuid4())
        result, _ = upload(research, token, [pdf], key)
        if result[0] != 200:
            states = sql(project, f"""select coalesce(string_agg(concat_ws(':',f.state,d.method,d.finished_at is not null,
              o.id is not null),',' order by d.started_at),'sem-selo')
              from satisfaction_control.operations i join satisfaction_control.files f on f.operation_id=i.id
              left join satisfaction_control.transfer_debits d on d.file_id=f.id
              left join storage.objects o on o.bucket_id='satisfaction-originals' and o.name=f.id::text||'.pdf'
              where i.research_id='{research}'""")
            print(f"SAT-05 diagnóstico da fixture: estado:método:finalizado:objeto = {states}.")
        uploaded = json.loads(expect(result, 200, "upload autenticado"))
        documents = uploaded.get("files", [])
        if len(documents) != 1 or documents[0].get("status") != "confirmed":
            raise SystemExit("SAT-05 runtime: documento não confirmado.")
        doc = str(UUID(documents[0]["document_id"]))
        if sql(project, f"""select original_name='sintetico.pdf' and object_key='{doc}.pdf'
          from satisfaction.documents where id='{doc}'""") != "t":
            raise SystemExit("SAT-05 runtime: nome de origem ou chave do objeto divergente.")
        step("disputa-fila")
        assert_claim_race(project, doc)
        step("processamento")
        attachment = subprocess.Popen(["docker", "attach", "--sig-proxy=false", f"{project}-satisfaction-worker-1"],
                                      stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        attachment.stdin.write(worker_tokens + b"\n")
        attachment.stdin.close()
        expect(upload(research, token, [b"ignorado"], key)[0], 202, "repetição da abertura")
        duplicate = json.loads(expect(upload(research, token, [pdf], str(uuid4()))[0], 200, "deduplicação"))
        if duplicate.get("files") != [{"ordinal": 1, "status": "duplicate"}]:
            raise SystemExit("SAT-05 runtime: conflito de hash divergente.")
        raw_path = f"/storage/v1/object/authenticated/satisfaction-originals/{doc}.pdf"
        if hashlib.sha256(expect(http(raw_path, token=token), 200, "download confirmado")).digest() != hashlib.sha256(pdf).digest():
            raise SystemExit("SAT-05 runtime: original armazenado diverge da fixture.")
        assert_storage_boundary(doc, token, json.loads(worker_tokens)["access_token"])
        for _ in range(60):
            state = sql(project, f"select state from satisfaction_control.jobs where document_id='{doc}'")
            if state == "complete":
                break
            if state in {"failed", "suspended", "cancelled"}:
                reason = sql(project, f"select coalesce(a.reason,'-') from satisfaction_control.attempts a join satisfaction_control.jobs j on j.id=a.job_id where j.document_id='{doc}' order by a.ordinal desc limit 1")
                raise SystemExit(f"SAT-05 runtime: estado {state}, motivo {reason}.")
            time.sleep(1)
        else:
            raise SystemExit("SAT-05 runtime: worker não concluiu a fixture no prazo.")
        retry = sql(project, f"""select count(*)=2 and count(*) filter(where a.state='expired')=1
          and max(a.fence) filter (where a.state='complete') > min(a.fence)
          from satisfaction_control.attempts a join satisfaction_control.jobs j on j.id=a.job_id where j.document_id='{doc}'""")
        if retry != "t":
            raise SystemExit("SAT-05 runtime: retomada sem o fence avançado e o histórico esperado.")
        shape = sql(project, f"""select count(*)=8 and count(*) filter (where a.indicator='pratos_dia' and a.final_option='muito_satisfeito')=1
          from satisfaction.answers a join satisfaction.forms f on f.id=a.form_id where f.document_id='{doc}'""")
        if shape != "t":
            raise SystemExit("SAT-05 runtime: promoção não conservou os oito indicadores esperados.")
        png = sql(project, f"select id from satisfaction_control.evidence where document_id='{doc}' and verified_at is not null order by id limit 1")
        png = str(UUID(png))
        evidence = expect(http(f"/storage/v1/object/authenticated/satisfaction-evidence/{png}.png", token=token), 200, "leitura de evidência")
        if not evidence.startswith(b"\x89PNG\r\n\x1a\n"):
            raise SystemExit("SAT-05 runtime: evidência fora do formato PNG.")
        print("PASS SAT-05 runtime: PDF integral, deduplicação, fila, worker, oito respostas e evidência PNG autorizada.")
        step("fronteira-humana")
        assert_human_boundary(project, manager, unit, research, doc, token, pdf)
        step("debito-duravel")
        assert_durable_debit(project, research, token)
        step("capacidade")
        assert_capacity(project, research, token, pdf)
        step("sat06-fixtures")
        from sat06_browser_fixtures import verify_ci_browser
        verify_ci_browser(project, credentials, unit)
        step("sat07")
        from sat07_runtime_proof import verify_history
        verify_history(project, token)
        step("pausa")
        assert_safe_pause(project, unit, token, technical_id)
        step("revogacao")
        assert_revocation(project, technical_id, session)
    finally:
        step("encerramento")
        if attachment is not None and attachment.poll() is None:
            # Encerra o cliente attach local. O Compose descarta o worker no fim do ensaio.
            attachment.kill()
            attachment.wait(timeout=10)
        sql(project, f"""begin;
          update satisfaction_control.settings set enabled=false;
          select case when enabled then satisfaction_control.disable_consumer(user_id,generation) else generation end
            from satisfaction_control.consumers where user_id='{technical_id}';
          alter role satisfaction_ingest_login nologin;
          alter role satisfaction_transfer_login nologin;
          commit;""")
        sql(project, f"select satisfaction_control.drain_consumer('{technical_id}',2)")
        end()
