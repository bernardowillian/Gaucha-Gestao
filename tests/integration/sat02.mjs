import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const project = process.argv[2];
const python = process.env.SAT02_PYTHON;
const ci = process.env.CI === "true" && process.env.GITHUB_ACTIONS === "true"
  && /^gg-identity-ci-\d+-\d+$/.test(project ?? "");
assert.ok(project === "gaucha-gestao-local" || ci);
assert.ok(python?.startsWith("/"), "Indique o Python do venv isolado em SAT02_PYTHON.");

const gateway = "http://127.0.0.1:54321";
const api = "http://127.0.0.1:8012";
const resources = "/api/satisfaction/v1/probe/researches";
const bucket = "satisfaction-sat02";
const tag = randomUUID().slice(0, 8);
const units = [randomUUID(), randomUUID()];
const records = [randomUUID(), randomUUID()];
const sector = randomUUID();
const actors = new Map();
let phase = "verificação do destino";
let server;

function docker(args, input) {
  return execFileSync("docker", args, {
    encoding: "utf8", input, stdio: ["pipe", "pipe", "ignore"], timeout: 15_000,
  });
}

const sqlArgs = ["exec", "-i", `${project}-db-1`, "psql", "-XqAt", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"];
const sql = (query) => docker(sqlArgs, query).trim();
const uuidList = (values) => values.map((value) => `'${value}'`).join(",");

function fixture(service, path, method, { payload, bytes, token } = {}) {
  // Os comandos de fixture usam a fronteira já usada pela integração GG-05B.
  // A chave do serviço permanece no container e o FastAPI fica fora deste caminho.
  return JSON.parse(docker(["exec", "-i", `${project}-identity-1`, "node", "--input-type=module", "-e", `
    import {readFileSync} from "node:fs";
    const {service, path, method, payload, bytes, token} = JSON.parse(readFileSync(0, "utf8"));
    const upstream = service === "auth" ? "http://auth:9999" : "http://storage:5000";
    const response = await fetch(upstream + path, {
      method, headers: {
        Authorization: "Bearer " + (token ?? process.env.GG_IDENTITY_AUTH_ADMIN_KEY),
        "Content-Type": bytes ? "application/pdf" : "application/json",
      },
      ...(bytes ? {body: Buffer.from(bytes, "base64")} : payload ? {body: JSON.stringify(payload)} : {}),
    });
    process.stdout.write(JSON.stringify({status: response.status, data: await response.json().catch(() => null)}));
  `], JSON.stringify({ service, path, method, payload, bytes: bytes?.toString("base64"), token })));
}

const authFixture = (path, method, payload) => fixture("auth", path, method, { payload });
const documentKey = (index) => `${records[index]}.pdf`;
const objectPath = (index) => `/object/authenticated/${bucket}/${documentKey(index)}`;

function syntheticPdf() {
  const parts = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = parts.map((part, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${part}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  const xref = pdf.length;
  pdf += `xref\n0 4\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

async function http(base, path, token, { method = "GET", json, headers = {} } = {}) {
  return fetch(base + path, {
    method, redirect: "error", signal: AbortSignal.timeout(8_000),
    headers: {
      ...headers,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(json === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(json === undefined ? {} : { body: JSON.stringify(json) }),
  });
}

function status(response, ...expected) {
  assert.ok(expected.includes(response.status), `HTTP ${response.status}, esperado ${expected.join("/")}`);
  return response;
}

async function eventually(check) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await check()) return;
    await delay(50);
  }
  assert.fail("Condição de sincronização não observada.");
}

function grant(actor, role, scope, unit = null, sectorId = null) {
  const nullable = (id) => id ? `'${id}'` : "null";
  return sql(`insert into core.user_role_assignments(user_id,role_id,scope_type,unit_id,sector_id)
    select '${actor.id}',id,'${scope}',${nullable(unit)},${nullable(sectorId)} from core.roles
    where key='${role}' returning id;`);
}

// Os papéis de produto nunca recebem a autoridade experimental da fixture.
const manager = `sat02_manager_${tag}`;
const viewer = `sat02_viewer_${tag}`;
const probeRoles = [randomUUID(), randomUUID()];
const roleIds = uuidList(probeRoles);
async function actor(name, { role = null, scope = "unit", unit = units[0], sectorId = null, temporary = false, unadmitted = false } = {}) {
  const entry = { id: randomUUID(), email: `sat02-${name}-${tag}@example.test` };
  actors.set(name, entry);
  const secret = `Sat!2-${randomUUID()}`;
  const account = { id: entry.id, email: entry.email, password: secret, email_confirm: true };
  const created = authFixture("/admin/users", "POST", account);
  assert.ok([200, 201].includes(created.status) && created.data?.id === entry.id, "Cadastro sintético no Auth");
  sql(`insert into private.identity_credentials(user_id,state,managed)
    values ('${entry.id}','${temporary ? "temporary" : "active"}',${temporary});`);
  if (role) entry.grant = grant(entry, role, scope, scope === "global" ? null : unit, sectorId);

  const path = "/token?grant_type=password";
  const input = { email: entry.email, password: secret };
  if (unadmitted) {
    const login = authFixture(path, "POST", input);
    assert.equal(login.status, 200);
    entry.token = login.data.access_token;
  } else {
    const login = status(await http(gateway, "/auth/v1" + path, null, { method: "POST", json: input }), 200);
    entry.token = (await login.json()).access_token;
  }
  assert.ok(typeof entry.token === "string");
  // Decodificação exclusiva do teste para localizar a sessão própria de fixture.
  entry.session = JSON.parse(Buffer.from(entry.token.split(".")[1], "base64url")).session_id;
  assert.match(entry.session, /^[a-f0-9-]{36}$/);
  return entry;
}

const get = (user, index) => http(api, `${resources}/${records[index]}`, user.token);
const document = (user, index) => http(api, `${resources}/${records[index]}/document`, user.token);
const patch = (user, index, score, version, headers) => http(api, `${resources}/${records[index]}`, user.token, {
  method: "PATCH", json: { score, version }, headers,
});
const rpc = (operation, user, json) => http(gateway, `/rest/v1/rpc/sat02_${operation}`, user?.token, { method: "POST", json });

async function list(user, indices) {
  const response = status(await http(api, resources, user.token), 200);
  const data = await response.json();
  assert.equal(data.count, indices.length);
  assert.deepEqual(data.items.map(({ id }) => id).sort(), indices.map((i) => records[i]).sort());
}

function expiredCiFixture(token) {
  // Usa apenas a chave efêmera do Compose descartável da CI. Nada chega ao
  // FastAPI além do JWT expirado, e nenhuma credencial é impressa.
  const credentials = readFileSync(join(process.env.RUNNER_TEMP, "gg-identity-ci.env"), "utf8");
  const signingKey = credentials.match(/^JWT_SECRET=([^\r\n]+)$/m)?.[1];
  assert.ok(signingKey, "Chave descartável da CI indisponível");
  const [header, payload, signature] = token.split(".");
  const sign = (body) => createHmac("sha256", signingKey).update(body).digest("base64url");
  assert.ok(sign(`${header}.${payload}`) === signature, "Assinatura da fixture CI não confere");
  const claims = JSON.parse(Buffer.from(payload, "base64url"));
  const now = Math.floor(Date.now() / 1000);
  claims.iat = now - 7200;
  claims.exp = now - 3600;
  const body = `${header}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
  return `${body}.${sign(body)}`;
}

async function stopServer() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, "exit");
  server.kill("SIGTERM");
  await exited;
}

async function acrossTransaction(lock, request, commit) {
  const control = spawn("docker", sqlArgs, { stdio: ["pipe", "pipe", "ignore"] });
  const exited = once(control, "exit");
  let output = "";
  control.stdout.on("data", (chunk) => { output += chunk; });
  control.stdin.write(`begin; select pg_backend_pid(); ${lock};\n\\echo sat02_locked\n`);
  let pending;
  try {
    await eventually(() => output.includes("sat02_locked"));
    const blocker = Number(output.split("\n")[0]);
    assert.ok(Number.isInteger(blocker) && blocker > 0);
    pending = request();
    // Ao verificar o lock do servidor, o teste distingue a corrida de dois
    // pedidos independentes. A requisição começa antes da mudança do grant.
    await eventually(() => sql(`select exists (
      select from pg_locks l where not l.granted and ${blocker} = any(pg_blocking_pids(l.pid))
    );`) === "t");
    control.stdin.end(`${commit}; commit;\n`);
    const [code] = await exited;
    assert.equal(code, 0);
    return await pending;
  } finally {
    if (!control.stdin.writableEnded) control.stdin.end("rollback;\n");
    await exited;
    await pending?.catch(() => {});
  }
}

let fixturesStarted = false;
try {
  for (const service of ["db", "auth", "identity", "rest", "kong", "storage"]) {
    assert.equal(docker(["inspect", "--format",
      '{{index .Config.Labels "com.docker.compose.project"}}|{{.State.Health.Status}}',
      `${project}-${service}-1`]).trim(), `${project}|healthy`);
  }
  assert.match(docker(["port", `${project}-kong-1`, "8000/tcp"]), /(?:^|\n)127\.0\.0\.1:54321(?:\n|$)/);
  assert.equal(sql("select private.identity_enabled() and to_regclass('satisfaction.probe_researches') is not null;"), "t");
  assert.equal(await http(api, "/health").then(() => true).catch(() => false), false, "Encerre a instância da prova na porta 8012.");

  phase = "grants, proprietários e integridade referencial";
  assert.equal(sql(`select count(*) from core.role_permissions p join core.roles r on r.id=p.role_id
    where r.key in ('platform_administrator','satisfaction_manager','satisfaction_viewer')
      and p.permission_key in ('satisfaction.probe.read','satisfaction.probe.update');`), "0");
  assert.equal(sql(`select exists (select from pg_roles
    where rolname='satisfaction_probe_executor' and not rolcanlogin and not rolsuper and not rolbypassrls and not rolinherit)
    and not has_schema_privilege('authenticated','satisfaction','USAGE')
    and not has_schema_privilege('satisfaction_probe_executor','public','CREATE')
    and not has_table_privilege('authenticated','satisfaction.probe_researches','SELECT')
    and not has_table_privilege('satisfaction_probe_executor','core.profiles','SELECT')
    and not has_table_privilege('satisfaction_probe_executor','auth.users','SELECT')
    and not has_table_privilege('satisfaction_probe_executor','audit.inspections','SELECT')
    and not has_column_privilege('satisfaction_probe_executor','satisfaction.probe_researches','unit_id','UPDATE')
    and not has_column_privilege('satisfaction_probe_executor','satisfaction.probe_changes','actor_id','INSERT')
    and not has_function_privilege('anon','public.sat02_update(uuid,integer,integer)','EXECUTE')
    and not has_function_privilege('service_role','public.sat02_update(uuid,integer,integer)','EXECUTE')
    and (select count(*) = 2 from pg_class c join pg_namespace n on c.relnamespace=n.oid
      where n.nspname='satisfaction' and c.relname in ('probe_researches','probe_changes')
        and c.relkind='r' and c.relrowsecurity
        and c.relowner <> 'satisfaction_probe_executor'::regrole)
    and (select count(*) = 2 from pg_proc p where p.proname in ('sat02_read','sat02_update')
      and p.prosecdef and p.proconfig @> array['search_path=""']
      and p.proowner = 'satisfaction_probe_executor'::regrole);`), "t");
  assert.throws(() => sql(`insert into satisfaction.probe_researches(id,unit_id,label,score,comment_excerpt)
    values ('${records[0]}','${randomUUID()}','Inválido',10,'Inválido');`));

  phase = "fixtures isoladas";
  fixturesStarted = true;
  sql(`begin;
    insert into core.roles(id,key,name,system) values
      ('${probeRoles[0]}','${manager}','SAT-02 escrita ${tag}',true),
      ('${probeRoles[1]}','${viewer}','SAT-02 leitura ${tag}',true);
    insert into core.role_permissions(role_id,permission_key) values
      ('${probeRoles[0]}','satisfaction.probe.read'),('${probeRoles[0]}','satisfaction.probe.update'),
      ('${probeRoles[1]}','satisfaction.probe.read');
    insert into core.units(id,code,name) values
      ('${units[0]}','SAT02-A-${tag}','SAT-02 unidade sintética A'),
      ('${units[1]}','SAT02-B-${tag}','SAT-02 unidade sintética B');
    insert into core.sectors(id,code,name) values ('${sector}','SAT02-S-${tag}','SAT-02 setor sintético');
    insert into core.unit_sectors(unit_id,sector_id) values ('${units[0]}','${sector}');
    insert into satisfaction.probe_researches(id,unit_id,label,score,comment_excerpt) values
      ('${records[0]}','${units[0]}','Pesquisa A',10,'Comentário sintético A'),
      ('${records[1]}','${units[1]}','Pesquisa B',90,'Comentário sintético B');
    commit;`);
  const a = await actor("manager-a", { role: manager });
  const readA = await actor("viewer-a", { role: viewer });
  const mixed = await actor("mixed", { role: manager });
  grant(mixed, viewer, "unit", units[1]);
  const global = await actor("global", { role: manager, scope: "global" });
  const admin = await actor("admin", { role: "platform_administrator", scope: "global" });
  const none = await actor("no-role");
  const sectorOnly = await actor("sector", { role: manager, scope: "sector", sectorId: sector });
  const temporary = await actor("temporary", { role: manager, temporary: true });
  const unadmitted = await actor("unadmitted", { role: manager, unadmitted: true });
  const disabled = await actor("disabled", { role: manager });
  const pdf = syntheticPdf();
  for (const index of [0, 1]) {
    const uploaded = fixture("storage", `/object/${bucket}/${documentKey(index)}`, "POST", { bytes: pdf });
    assert.ok([200, 201].includes(uploaded.status), "Carga administrativa da fixture PDF");
  }

  server = spawn(python, ["-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", "8012", "--no-access-log"],
    { cwd: resolve("apps/satisfaction"), stdio: "ignore", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  await eventually(async () => {
    assert.equal(server.exitCode, null, "Porta 8012 indisponível ou erro na partida do FastAPI");
    return http(api, "/health").then((response) => response.ok).catch(() => false);
  });

  phase = "sessão, papéis e ausência de enumeração";
  status(await http(api, resources), 401);
  const [h, p, s] = a.token.split(".");
  status(await http(api, resources, [h, p, (s[0] === "a" ? "b" : "a") + s.slice(1)].join(".")), 401);
  if (ci) {
    const expired = expiredCiFixture(a.token);
    status(await http(api, resources, expired), 401);
    status(await http(gateway, "/rest/v1/rpc/sat06_units", expired, { method: "POST", json: {} }), 401);
    console.log("PASS SAT-02: JWT assinado e expirado rejeitado na CI descartável.");
  }
  for (const denied of [temporary, unadmitted]) {
    status(await get(denied, 0), 403);
    status(await rpc("read", denied, { p_id: records[0] }), 403);
  }
  sql(`update core.profiles set active=false where id='${disabled.id}';`);
  status(await get(disabled, 0), 403);
  for (const [user, visible] of [[a, [0]], [readA, [0]], [mixed, [0, 1]], [global, [0, 1]],
    [admin, []], [none, []], [sectorOnly, []]]) await list(user, visible);
  status(await get(a, 1), 404);
  status(await get(readA, 1), 404);
  assert.equal((await status(await get(readA, 0), 200).json()).comment_excerpt, "Comentário sintético A");
  status(await patch(a, 1, 10, 1), 403);
  status(await patch(mixed, 1, 10, 1), 403);
  status(await patch(readA, 0, 10, 1), 403);
  status(await patch(admin, 0, 10, 1), 403);
  status(await rpc("update", readA, { p_id: records[0], p_score: 42, p_version: 1 }), 403);
  status(await http(gateway, "/rest/v1/probe_researches?select=*", a.token, {
    headers: { "Accept-Profile": "satisfaction" },
  }), 406);
  assert.throws(() => sql("set role authenticated; select id from satisfaction.probe_researches;"));
  status(await http(api, `${resources}/inválido`, a.token), 422);
  status(await http(api, `${resources}/${records[0]}`, a.token, {
    method: "PATCH", json: { score: 11, version: 1, actor_id: readA.id, unit_id: units[1] },
  }), 422);

  phase = "Storage privado, acesso direto e negativos por unidade";
  assert.equal(sql(`select public or file_size_limit <> 65536 from storage.buckets where id='${bucket}';`), "f");
  for (const user of [a, readA]) {
    const result = status(await document(user, 0), 200);
    assert.equal(result.headers.get("cache-control"), "private, no-store");
    assert.equal(result.headers.get("content-type"), "application/pdf");
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), pdf);
    assert.deepEqual(Buffer.from(await status(await http(gateway, "/storage/v1" + objectPath(0), user.token), 200).arrayBuffer()), pdf);
    status(await document(user, 1), 404);
    status(await http(gateway, "/storage/v1" + objectPath(1), user.token), 400, 403, 404);
    assert.ok([400, 403, 404].includes(fixture("storage", objectPath(1), "GET", { token: user.token }).status));
  }
  for (const denied of [temporary, unadmitted, disabled]) {
    status(await document(denied, 0), 403);
    status(await http(gateway, "/storage/v1" + objectPath(0), denied.token), 401, 403, 404);
  }
  status(await http(gateway, "/storage/v1" + objectPath(0)), 401, 403, 404);
  for (const [path, method, json] of [
    [`/object/public/${bucket}/${documentKey(0)}`, "GET"],
    [`/object/${bucket}/${documentKey(0)}`, "GET"],
    [`/object/list/${bucket}`, "POST", { prefix: "" }],
    [`/object/sign/${bucket}/${documentKey(0)}`, "POST", { expiresIn: 60 }],
    [`/object/${bucket}/${documentKey(0)}`, "POST"],
    [objectPath(0) + "?download", "GET"],
    [`/object/authenticated/${bucket}/diretorio/${documentKey(0)}`, "GET"],
    [`/object/authenticated/${bucket}/${documentKey(0).toUpperCase()}`, "GET"],
    [objectPath(0), "HEAD"],
  ]) status(await http(gateway, "/storage/v1" + path, a.token, { method, json }), 403, 404, 405);
  for (const [path, method, payload] of [
    [`/object/sign/${bucket}/${documentKey(0)}`, "POST", { expiresIn: 60 }],
    [`/object/${bucket}/${randomUUID()}.pdf`, "POST"],
  ]) {
    const direct = fixture("storage", path, method, { payload, bytes: payload ? undefined : pdf, token: a.token });
    assert.ok([400, 401, 403, 404].includes(direct.status));
  }

  phase = "gravação, escopo, autoria e concorrência otimista";
  status(await patch(a, 0, 11, 1, { "X-User-ID": readA.id }), 200);
  assert.equal(sql(`select concat_ws('|', actor_id,score) from satisfaction.probe_changes
    where research_id='${records[0]}' and version=2;`), `${a.id}|11`);
  grant(admin, manager, "global");
  status(await patch(admin, 1, 91, 1), 200);
  status(await patch(global, 1, 92, 2), 200);
  const contested = await Promise.all([patch(a, 0, 25, 2), patch(mixed, 0, 45, 2)]);
  const winner = contested.findIndex((response) => response.ok);
  assert.deepEqual(contested.map((response) => response.status).sort(), [200, 409]);
  assert.equal(sql(`select concat_ws('|', actor_id,score) from satisfaction.probe_changes
    where research_id='${records[0]}' and version=3;`), winner === 0 ? `${a.id}|25` : `${mixed.id}|45`);
  await Promise.all([list(readA, [0]), list(none, []), list(mixed, [0, 1]), list(sectorOnly, [])]);

  phase = "revogação de grant com mutação concorrente";
  status(await acrossTransaction(
    `select id from satisfaction.probe_researches where id='${records[0]}' for update`,
    () => patch(a, 0, 70, 3),
    `update core.user_role_assignments set active=false where id='${a.grant}'`,
  ), 403);
  await list(a, []);
  status(await document(a, 0), 404);
  status(await http(gateway, "/storage/v1" + objectPath(0), a.token), 400, 403, 404);
  assert.equal(sql(`select version from satisfaction.probe_researches where id='${records[0]}';`), "3");
  status(await patch(mixed, 0, 71, 3), 200);

  phase = "lock da identidade, geração e revogação da sessão";
  status(await acrossTransaction(
    `select private.identity_lock('${mixed.id}',false)`,
    () => patch(mixed, 0, 75, 4),
    `update private.identity_credentials set generation=generation+1 where user_id='${mixed.id}'`,
  ), 403);
  assert.equal(sql(`select version from satisfaction.probe_researches where id='${records[0]}';`), "4");
  status(await get(mixed, 0), 403);
  status(await http(gateway, "/storage/v1" + objectPath(0), mixed.token), 401, 403, 404);
  status(await http(gateway, "/auth/v1/logout?scope=local", readA.token, { method: "POST" }), 204);
  status(await get(readA, 0), 403, 401);
  status(await document(readA, 0), 403, 401);
  status(await http(gateway, "/storage/v1" + objectPath(0), readA.token), 401, 403, 404);
  await list(global, [0, 1]);

  phase = "isolamento de disponibilidade";
  await stopServer();
  status(await http(gateway, "/rest/v1/rpc/announcements_published", none.token, { method: "POST", json: {} }), 200);
  console.log("PASS SAT-02: Identity, RPC/RLS, escopos, autoria, concorrência e Storage privado.");

} catch (error) {
  const detail = /^HTTP \d+, esperado [\d/]+$/.test(error.message) ? ` | ${error.message}` : "";
  console.error(`FAIL SAT-02 | ${phase}${detail}`);
  const location = error.stack?.match(/sat02\.mjs:\d+:\d+/)?.[0];
  if (location) console.error(location);
  process.exitCode = 1;
} finally {
  await stopServer();
  if (fixturesStarted) {
    try {
      const users = uuidList([...actors.values()].map(({ id }) => id));
      const ownUsers = users || "null";
      const ownUnits = uuidList(units);
      const ownRecords = uuidList(records);
      const objectKeys = [documentKey(0), documentKey(1)];
      if (sql(`select count(*) from storage.objects where bucket_id='${bucket}' and name in (${uuidList(objectKeys)});`) !== "0") {
        const removed = fixture("storage", `/object/${bucket}`, "DELETE", { payload: { prefixes: objectKeys } });
        assert.ok([200, 204].includes(removed.status));
        assert.equal(sql(`select count(*) from storage.objects where bucket_id='${bucket}' and name in (${uuidList(objectKeys)});`), "0");
      }
      const audit = `(entity_type='roles' and entity_id in (${roleIds}))
        or (entity_type='role_permissions' and coalesce(after_data,before_data)->>'role_id' in (${roleIds}))
        or actor_user_id in (${ownUsers}) or entity_id in (${ownUsers},${ownUnits},'${sector}')
        or unit_id in (${ownUnits}) or sector_id='${sector}'
        or (entity_type='user_role_assignments' and
          (before_data->>'user_id' in (${ownUsers}) or after_data->>'user_id' in (${ownUsers})))`;
      sql(`begin;
        delete from satisfaction.probe_changes where research_id in (${ownRecords});
        delete from satisfaction.probe_researches where id in (${ownRecords});
        delete from private.identity_credentials where user_id in (${ownUsers});
        delete from core.user_role_assignments where user_id in (${ownUsers});
        delete from core.role_permissions where role_id in (${roleIds});
        delete from core.roles where id in (${roleIds});
        alter table core.units disable trigger record_change;
        alter table core.sectors disable trigger record_change;
        alter table core.unit_sectors disable trigger record_change;
        delete from core.unit_sectors where unit_id in (${ownUnits}) and sector_id='${sector}';
        delete from core.system_audit_log where ${audit};
        delete from core.units where id in (${ownUnits});
        delete from core.sectors where id='${sector}';
        delete from core.profiles where id in (${ownUsers});
        delete from core.system_audit_log where ${audit};
        alter table core.unit_sectors enable trigger record_change;
        alter table core.sectors enable trigger record_change;
        alter table core.units enable trigger record_change;
        commit;`);
      for (const { id } of actors.values()) {
        assert.ok([200, 204, 404].includes(authFixture(`/admin/users/${id}`, "DELETE").status));
      }
      assert.equal(sql(`select not exists (select from satisfaction.probe_researches where id in (${ownRecords}))
        and not exists (select from core.roles where id in (${roleIds}))
        and not exists (select from auth.users where id in (${ownUsers}))
        and not exists (select from core.units where id in (${ownUnits}))
        and not exists (select from core.sectors where id='${sector}')
        and not exists (select from core.system_audit_log where ${audit});`), "t");
      console.log("PASS SAT-02: ausência das fixtures e de sua trilha verificada.");
    } catch {
      console.error("A limpeza das fixtures SAT-02 falhou. Conferir somente as entidades sintéticas do ensaio.");
      process.exitCode = 1;
    }
  }
}
