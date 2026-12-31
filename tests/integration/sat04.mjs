import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const project = process.argv[2];
const isCi = process.env.CI === "true" && process.env.GITHUB_ACTIONS === "true"
  && /^gg-identity-ci-\d+-\d+$/.test(project ?? "");
assert.ok(project === "gaucha-gestao-local" || isCi, "Destino de testes não autorizado");
const gateway = "http://127.0.0.1:54321";
const sqlArgs = ["exec", "-i", `${project}-db-1`, "psql", "-XqAt", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"];
const tag = randomUUID().slice(0, 8);
const [unitA, unitB, sector] = Array.from({ length: 3 }, randomUUID);
const unitList = `'${unitA}','${unitB}'`;
const actors = [];
const manager = "satisfaction_manager";
const viewer = "satisfaction_viewer";
const month = "2384-03-01";
const nextMonth = "2384-04-01";
const inScope = `select id from satisfaction.researches where unit_id in (${unitList})`;
const codes = ["pratos_dia", "apresentacao", "temperatura", "cheiro", "sabor", "higiene_alimentos", "atendimento", "higiene_utensilios"];
const codes02 = ["m02_variedade", "m02_pontualidade", "m02_integridade", "m02_apresentacao", "m02_temperatura",
  "m02_sabor_aroma", "m02_higiene_alimentos", "m02_apresentacao_equipe", "m02_cordialidade", "m02_higiene_utensilios"];
const sql = (input) => docker(sqlArgs, input).trim();
let phase = "destino";
let started = false;

function docker(args, input) {
  return execFileSync("docker", args, { encoding: "utf8", input, stdio: ["pipe", "pipe", "ignore"], timeout: 15_000 });
}

function authFixture(path, method, payload) {
  return JSON.parse(docker(["exec", "-i", `${project}-identity-1`, "node", "--input-type=module", "-e", `
    import {readFileSync} from "node:fs";
    const {path, method, payload} = JSON.parse(readFileSync(0, "utf8"));
    const response = await fetch("http://auth:9999" + path, {
      method, headers: {
        Authorization: "Bearer " + process.env.GG_IDENTITY_AUTH_ADMIN_KEY,
        "Content-Type": "application/json",
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    process.stdout.write(JSON.stringify({status: response.status, data: await response.json().catch(() => null)}));
  `], JSON.stringify({ path, method, payload })));
}

function http(path, token, json, method = "POST", extraHeaders = {}) {
  return fetch(gateway + path, {
    method, redirect: "error", signal: AbortSignal.timeout(12_000),
    headers: {
      ...extraHeaders,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(json === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
}

async function expect(response, ...statuses) {
  const actual = await response;
  const data = await actual.json().catch(() => null);
  // Identificadores da fixture, tokens, textos e detalhes SQL ficam fora do log.
  assert.ok(statuses.includes(actual.status), `HTTP ${actual.status}, esperado ${statuses.join("/")}, código ${data?.code ?? "-"}`);
  return data;
}

const rpc = (operation, actor, json = {}) => http(`/rest/v1/rpc/sat04_${operation}`, actor?.token, json);
const create = (actor, unit, name, competence = month) => rpc("save_research", actor, {
  p_unit: unit, p_name: name, p_competence: competence,
});
const manual = (actor, research, answers = {}, comment = null) => rpc("create_manual", actor, {
  p_research: research, p_answers: answers, p_comment: comment,
});
const close = (actor, research, version, confirm = false, closed = true) => rpc("set_research_state", actor, {
  p_research: research, p_version: version, p_closed: closed, p_confirm: confirm,
});
const vote = (actor, form, version, state, option = null) => rpc("review_answer", actor, {
  p_form: form, p_indicator: codes[0], p_version: version, p_state: state, p_option: option,
});
const comment = (actor, form, version, state, body = null) => rpc("review_comment", actor, {
  p_form: form, p_version: version, p_state: state, p_text: body,
});

function grant(actor, role, scope, unit = null, sectorId = null) {
  return sql(`insert into core.user_role_assignments (user_id,role_id,scope_type,unit_id,sector_id)
    select '${actor.id}',id,'${scope}',${unit ? `'${unit}'` : "null"},${sectorId ? `'${sectorId}'` : "null"}
    from core.roles where key='${role}' returning id;`);
}

async function actor(name, { role, scope = "unit", unit = unitA, sectorId, temporary, unadmitted } = {}) {
  const user = { id: randomUUID() };
  actors.push(user);
  const email = `sat04-${name}-${tag}@example.test`;
  const password = `Sat!4-${randomUUID()}`;
  const created = authFixture("/admin/users", "POST", { id: user.id, email, password, email_confirm: true });
  assert.ok([200, 201].includes(created.status) && created.data?.id === user.id, "Conta sintética");
  sql(`insert into private.identity_credentials (user_id,state,managed)
    values ('${user.id}','${temporary ? "temporary" : "active"}',${Boolean(temporary)});`);
  if (role) user.grant = grant(user, role, scope, scope === "global" ? null : unit, sectorId);
  const input = { email, password };
  const login = "/token?grant_type=password";
  if (unadmitted) {
    const result = authFixture(login, "POST", input);
    assert.equal(result.status, 200);
    user.token = result.data.access_token;
  } else {
    user.token = (await expect(http("/auth/v1" + login, null, input), 200)).access_token;
  }
  assert.equal(typeof user.token, "string", "GoTrue retornou um JWT");
  return user;
}

async function eventually(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;
    await delay(35);
  }
  assert.fail("Não foi possível observar a espera pelo lock");
}

async function duringLock(lock, startRequest, beforeCommit) {
  const control = spawn("docker", sqlArgs, { stdio: ["pipe", "pipe", "ignore"] });
  const exited = once(control, "exit");
  let output = "";
  control.stdout.on("data", (chunk) => { output += chunk; });
  control.stdin.write(`begin; select pg_backend_pid(); ${lock};\n\\echo sat04_locked\n`);
  let request;
  try {
    await eventually(() => output.includes("sat04_locked"));
    const blocker = Number(output.split("\n")[0]);
    assert.ok(Number.isInteger(blocker) && blocker > 0);
    request = startRequest();
    request.catch(() => {});
    await eventually(() => sql(`select exists (
      select from pg_locks l where not l.granted and ${blocker} = any(pg_blocking_pids(l.pid))
    );`) === "t");
    control.stdin.end(`${beforeCommit}; commit;\n`);
    assert.equal((await exited)[0], 0);
    return await request;
  } finally {
    if (!control.stdin.writableEnded) control.stdin.end("rollback;\n");
    await exited;
    await request?.catch(() => {});
  }
}

function expectSqlFailure(statement, code) {
  const result = execFileSync("docker", sqlArgs, {
    input: `\\set ON_ERROR_STOP off\nbegin;\n${statement};\n\\echo :SQLSTATE\nrollback;\n`,
    encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], timeout: 12_000,
  }).trim();
  assert.equal(result, code);
}

function insertBatch(research, status, sheets = null) {
  return sql(`insert into satisfaction.batches(research_id,status,expected_sheets)
    values ('${research}','${status}',${sheets}) returning id;`);
}

function processingBatch(research) {
  const child = spawn("docker", sqlArgs, { stdio: ["pipe", "pipe", "ignore"] });
  const done = once(child, "exit");
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stdin.end(`insert into satisfaction.batches(research_id,status)
    values ('${research}','processing') returning id,number;\n`);
  return done.then(([status]) => {
    assert.equal(status, 0, "Reserva concorrente de lote");
    return output.trim().split("|");
  });
}

function insertDocument(research, batch, hash) {
  const id = randomUUID();
  sql(`begin;
    insert into satisfaction.documents(id,research_id,batch_id,original_name,byte_size)
    values ('${id}','${research}','${batch}','sintetico.pdf',1);
    insert into satisfaction.document_fingerprints(sha256,document_id)
    values (decode('${hash}','hex'),'${id}');
    commit;`);
  return id;
}

function seedPage(research, batch, document, page, {
  status = "recognized", recovery = null, disposition = null, detected = false, answers = {}, taken = false,
} = {}) {
  const id = randomUUID();
  sql(`begin;
    insert into satisfaction.pages (research_id,batch_id,document_id,page_number,status,
      recovery_state,disposition,comment_possible,reason_code)
    values ('${research}','${batch}','${document}',${page},'${status}',
      ${recovery ? `'${recovery}'` : "null"},${disposition ? `'${disposition}'` : "null"},${detected},
      ${status === "failed" ? "'synthetic_rejection'" : "null"});
    insert into satisfaction.forms (id,research_id,batch_id,document_id,page_number)
    values ('${id}','${research}','${batch}','${document}',${page});
    insert into satisfaction.answers (form_id,research_id,indicator,state,final_option)
    values ${codes.map((code) => {
    const [state, option] = answers[code] ?? ["blank", null];
    return `('${id}','${research}','${code}','${state}',${option ? `'${option}'` : "null"})`;
  }).join(",")};
    ${taken ? `
      insert into satisfaction.page_attempts(document_id,page_number,attempt,status,algorithm_version)
      values ('${document}',${page},1,'${status}','sintetico-v1');
    ` : ""}
    commit;`);
  return id;
}

try {
  for (const service of ["db", "auth", "identity", "rest", "kong"]) {
    assert.equal(docker(["inspect", "--format",
      '{{index .Config.Labels "com.docker.compose.project"}}|{{.State.Health.Status}}',
      `${project}-${service}-1`]).trim(), `${project}|healthy`);
  }
  assert.match(docker(["port", `${project}-kong-1`, "8000/tcp"]), /(?:^|\n)127\.0\.0\.1:54321(?:\n|$)/);
  assert.equal(sql("select private.identity_enabled() and to_regclass('satisfaction.researches') is not null;"), "t");
  assert.equal(sql(`select (select count(*) from pg_proc p where p.pronamespace='public'::regnamespace
    and p.proname like 'sat04\\_%') = 11
    and not exists (
      select from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'sat04\\_%'
      and (not has_function_privilege('authenticated',p.oid,'execute')
        or has_function_privilege('anon',p.oid,'execute') or has_function_privilege('service_role',p.oid,'execute')
        or exists (select from aclexplode(p.proacl) a where a.grantee=0 and a.privilege_type='EXECUTE')
        or p.proowner <> 'satisfaction_domain_executor'::regrole or not p.prosecdef
        or not ('search_path=""' = any(p.proconfig))))
    and not exists (select from pg_roles r where r.rolname='satisfaction_domain_executor'
      and (r.rolsuper or r.rolinherit or r.rolcanlogin or r.rolbypassrls))
    and not exists (select from pg_auth_members
      where member='satisfaction_domain_executor'::regrole or (roleid='satisfaction_domain_executor'::regrole
        and (member<>'postgres'::regrole or inherit_option or set_option or not admin_option)))
    and not exists (select from pg_class c where c.relnamespace='satisfaction'::regnamespace and c.relkind='r'
      and (not c.relrowsecurity or c.relowner='satisfaction_domain_executor'::regrole
      or has_any_column_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
      or has_any_column_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
      or has_any_column_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
    and not has_any_column_privilege('satisfaction_domain_executor','satisfaction.document_fingerprints','SELECT,INSERT,UPDATE,REFERENCES')
    and not has_column_privilege('satisfaction_domain_executor','satisfaction.forms','created_by','INSERT,UPDATE')
    and not has_schema_privilege('satisfaction_domain_executor','auth','USAGE')
    and not has_column_privilege('satisfaction_domain_executor','satisfaction.answer_revisions','actor_id','INSERT')
    and not has_table_privilege('satisfaction_domain_executor','satisfaction.answer_revisions','UPDATE,DELETE')
    and not has_schema_privilege('authenticated','satisfaction','USAGE')
    and not has_schema_privilege('service_role','satisfaction','USAGE')
    and not has_schema_privilege('satisfaction_domain_executor','public','CREATE')
    and not has_any_column_privilege('satisfaction_domain_executor','core.profiles','SELECT,UPDATE')
    and not has_any_column_privilege('satisfaction_domain_executor','core.units','SELECT,UPDATE');`), "t");

  phase = "atores e escopos";
  started = true;
  sql(`begin;
    insert into core.units (id,code,name) values
      ('${unitA}','SAT04-A-${tag}','SAT-04 A'),('${unitB}','SAT04-B-${tag}','SAT-04 B');
    insert into core.sectors (id,code,name) values ('${sector}','SAT04-${tag}','SAT-04 Setor');
    insert into core.unit_sectors (unit_id,sector_id) values ('${unitA}','${sector}');
    commit;`);
  const a = await actor("manager", { role: manager });
  const mixed = await actor("mixed", { role: viewer, unit: unitB });
  grant(mixed, manager, "unit", unitA);
  const viewerA = await actor("viewer", { role: viewer });
  const sectorOnly = await actor("sector", { role: manager, scope: "sector", sectorId: sector });
  const noRole = await actor("none");
  const inactive = await actor("inactive", { role: manager });
  sql(`update core.profiles set active=false where id='${inactive.id}';`);
  const global = await actor("global", { role: manager, scope: "global" });
  const admin = await actor("admin", { role: "platform_administrator", scope: "global" });
  const temporary = await actor("temporary", { role: manager, temporary: true });
  const unadmitted = await actor("unadmitted", { role: manager, unadmitted: true });

  const sat06 = (name, person, args = {}) => http(`/rest/v1/rpc/sat06_${name}`, person?.token, args);
  async function parity(person, id) {
    const args = { p_research: id };
    const [research] = await expect(rpc("researches", person, args), 200);
    const dashboard = await expect(rpc("dashboard", person, args), 200);
    const batches = await expect(sat06("batches", person, args), 200);
    const pages = await expect(sat06("pages", person, args), 200);
    assert.ok(batches.length < 50 && pages.length < 50);
    const votes = { valid: 0, pending: 0, blank: 0, invalid: 0, excluded: 0, favorable: 0 };
    for (const group of dashboard.groups) {
      votes[group.state] += group.total;
      if (group.state === "valid" && ["muito_satisfeito", "satisfeito"].includes(group.option))
        votes.favorable += group.total;
    }
    const fields = ["forms", "manual", "imported", "recovered", "comments_pending", "comments_registered",
      "batches", "batches_incomplete", "batches_unconfirmed", "provisional"];
    const rows = await expect(sat06("overview", person, args), 200);
    assert.deepEqual(rows, [{
      ...research, ...votes, ...Object.fromEntries(fields.map(key => [key, dashboard[key]])),
      imports: batches.filter(b => !b.is_empty && (b.incomplete || b.unconfirmed)).length,
      recovery: pages.filter(p => !p.disposition && p.recovery_state !== "recovered" && p.status !== "recognized").length,
      has_more: false,
    }]);
  }

  phase = "nomes, atomicidade e leitura";
  const [first, second] = await Promise.all([
    create(a, unitA, "  Café\u00a0Straße\tＫ ﬃ "),
    create(mixed, unitA, "cafe\u0301 STRASSE k ffi"),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  const researchA = await (first.ok ? first : second).json();
  assert.match(researchA, /^[0-9a-f-]{36}$/);
  assert.equal(sql(`select satisfaction.research_name_key(U&'I İ ı Σ ς A\\001cB\\2003C');
    select satisfaction.research_name_key(U&'\\+01CCD6\\+0105D2\\0307')
      = satisfaction.research_name_key(U&'a\\+0105C9');`), "i i̇ ı σ σ a b c\nt");
  const researchB = await expect(create(global, unitB, "Café Straße K ffi"), 200);
  const empty = await expect(create(admin, unitA, "Vazia", "2384-05-01"), 200);
  await expect(create(a, unitA, "dia inválido", "2384-03-02"), 400);
  await expect(create(a, unitB, "fora de escopo"), 403);
  await expect(create(mixed, unitB, "viewer não escreve"), 403);
  await expect(create(noRole, unitA, "sem concessão"), 403);
  assert.equal((await expect(rpc("researches", noRole, { p_competence: month }), 200)).length, 0);
  assert.equal((await expect(rpc("researches", admin, { p_research: researchA }), 200)).length, 1);
  await expect(create(admin, unitA, "  Café\u00a0Straße\tＫ ﬃ "), 409);
  assert.equal((await expect(rpc("researches", admin, { p_research: researchB }), 200)).length, 1);
  await expect(rpc("save_research", admin, {
    p_research: researchB, p_version: 1, p_name: "Café Straße K ffi", p_competence: month,
  }), 200);
  for (const denied of [sectorOnly, noRole]) {
    assert.deepEqual(await expect(rpc("researches", denied, { p_competence: month }), 200), []);
    await expect(manual(denied, researchA), 403);
  }
  await expect(rpc("researches", inactive, { p_research: researchA }), 200, 403).then((data) => {
    if (Array.isArray(data)) assert.deepEqual(data, []);
  });
  for (const denied of [temporary, unadmitted]) await expect(rpc("researches", denied), 401, 403);
  const [header, payload, signature] = a.token.split(".");
  const claims = JSON.parse(Buffer.from(payload, "base64url"));
  const altered = Buffer.from(JSON.stringify({ ...claims, sub: global.id })).toString("base64url");
  await expect(rpc("researches", { token: `${header}.${altered}.${signature}` }), 401, 403);
  await expect(rpc("researches", null), 401, 403, 404);
  await expect(http("/rest/v1/researches", a.token, undefined, "GET"), 404);
  assert.deepEqual(await expect(rpc("researches", a, { p_research: researchB }), 200), []);
  for (const holder of [mixed, global]) {
    assert.deepEqual(await expect(rpc("researches", holder, { p_competence: month }), 200)
      .then((rows) => rows.map((r) => r.id).sort()), [researchA, researchB].sort());
  }
  await expect(rpc("save_research", mixed, {
    p_research: researchA, p_version: 1, p_name: "Café Straße K ffi", p_competence: nextMonth,
  }), 200).then((id) => assert.equal(id, researchA));

  await expect(manual(a, researchA, { pratos_dia: "inválido" }), 400);
  await expect(manual(a, researchA, {}, "x".repeat(8001)), 400);
  assert.equal(sql(`select
    not exists (select from satisfaction.forms where research_id='${researchA}')
    and not exists (select from satisfaction.answers where research_id='${researchA}')
    and not exists (select from satisfaction.comment_revisions where research_id='${researchA}')
    and not exists (select from satisfaction.answer_revisions where research_id='${researchA}')`), "t");
  expectSqlFailure(`insert into satisfaction.forms(research_id) values ('${researchA}')`, "23514");
  expectSqlFailure(`insert into satisfaction.forms(research_id,created_by) values ('${researchA}','${a.id}');
    set constraints all immediate`, "23514");

  const formA = await expect(manual(a, researchA, { pratos_dia: "satisfeito", apresentacao: "razoavel" }, "Texto inicial"), 200);
  phase = "autoria da criação manual";
  await expect(rpc("create_manual", admin, {
    p_research: researchB, p_answers: {}, p_created_by: global.id,
  }), 400, 404);
  assert.equal(sql(`select count(*) from satisfaction.forms where research_id='${researchB}'`), "0");
  const formB = await expect(http("/rest/v1/rpc/sat04_create_manual", admin.token, {
    p_research: researchB, p_answers: { pratos_dia: "muito_insatisfeito" },
  }, "POST", { "X-Actor-Id": global.id }), 200);
  const originalB = await expect(rpc("form", mixed, { p_form: formB }), 200);
  assert.deepEqual(originalB.answers.map(({ indicator }) => indicator), codes);
  assert.equal(originalB.created_by, admin.id);
  assert.deepEqual(originalB.comment_history, []);
  assert.deepEqual(originalB.answer_history, []);
  assert.equal(sql(`select count(*) from satisfaction.forms f
    join satisfaction.answers a on a.form_id=f.id
    where f.id='${formB}' and f.created_by='${admin.id}'`), "8");
  await expect(manual(a, researchB), 403);
  await expect(manual(viewerA, researchA), 403);
  await expect(vote(viewerA, formA, 1, "blank"), 403);
  await expect(comment(viewerA, formA, 1, "transcribed", "negação"), 403);
  assert.equal(await expect(rpc("form", a, { p_form: formB }), 200), null);
  assert.equal(await expect(rpc("form", a, { p_form: randomUUID() }), 200), null);
  let form = await expect(rpc("form", viewerA, { p_form: formA }), 200);
  assert.deepEqual(form.answers.map(({ indicator }) => indicator), codes);
  assert.deepEqual(form.answer_readings, []);
  assert.equal(form.created_by, a.id);
  assert.equal(form.comment_history[0].actor_id, a.id);
  await expect(rpc("review_answer", a, {
    p_form: formA, p_indicator: codes[0], p_version: 1, p_state: "blank", actor_id: global.id,
  }), 400, 404);
  await expect(vote(a, formA, 1, "blank", "satisfeito"), 400);
  expectSqlFailure(`update satisfaction.answers set final_option=null where form_id='${formA}'
    and indicator='pratos_dia'`, "23514");
  expectSqlFailure(`insert into satisfaction.answers(form_id,research_id,indicator,state)
    values ('${formA}','${researchA}','pratos_dia','blank')`, "23505");
  expectSqlFailure(`delete from satisfaction.researches where id='${researchA}'`, "23503");

  await expect(vote(global, formB, 1, "valid", "insatisfeito"), 200);
  sql(`update core.profiles set active=false where id='${admin.id}'`);
  const revisedB = await expect(rpc("form", mixed, { p_form: formB }), 200);
  assert.equal(revisedB.created_by, admin.id);
  assert.equal(revisedB.answer_history[0].actor_id, global.id);
  assert.equal(revisedB.answers[0].final_option, "insatisfeito");

  phase = "correções, conclusão, unidade inativa e revogação";
  await expect(close(a, researchA, 2), 200).then((v) => assert.equal(v, 3));
  await expect(manual(a, researchA), 409);
  await expect(vote(a, formA, 1, "excluded"), 400);
  const corrections = await Promise.all([
    vote(a, formA, 1, "blank"), vote(mixed, formA, 1, "blank"),
  ]);
  assert.deepEqual(corrections.map((r) => r.status).sort(), [200, 409]);
  await expect(comment(mixed, formA, 1, "transcribed", "Texto revisado"), 200);
  assert.equal(await expect(comment(mixed, formA, 2, "transcribed", "Texto revisado"), 200), 2);
  form = await expect(rpc("form", viewerA, { p_form: formA }), 200);
  assert.equal(form.created_by, a.id);
  assert.equal(form.answer_history[0].actor_id, corrections[0].ok ? a.id : mixed.id);
  assert.equal(form.body, "Texto revisado");
  assert.equal(form.first_transcribed_at, form.comment_history[0].decided_at);
  assert.equal(form.comment_history[1].actor_id, mixed.id);
  assert.equal(form.comment_history.length, 2);
  await expect(close(mixed, researchA, 3, false, false), 200);
  await expect(duringLock(
    `select id from satisfaction.researches where id='${researchA}' for update`,
    () => manual(a, researchA),
    `update core.user_role_assignments set active=false where id='${a.grant}'`,
  ), 403);
  assert.equal((await expect(rpc("dashboard", a, { p_research: researchA }), 200)).forms, 0);
  await expect(duringLock(
    `select private.identity_lock('${mixed.id}',false)`, () => vote(mixed, formA, 2, "blank"),
    `update private.identity_credentials set generation=generation+1 where user_id='${mixed.id}'`,
  ), 401, 403);
  await expect(rpc("form", mixed, { p_form: formA }), 401, 403);
  sql(`update core.units set active=false where id='${unitA}';`);
  await expect(manual(global, researchA), 409);
  await expect(create(global, unitA, "bloqueado"), 409);
  assert.equal((await expect(rpc("researches", viewerA, { p_research: researchA }), 200)).length, 1);
  sql(`update core.units set active=true where id='${unitA}';`);
  await expect(http("/auth/v1/logout?scope=local", a.token), 204);
  await expect(rpc("researches", a), 401, 403);

  phase = "lotes, FKs compostas, recuperação e publicação";
  const [processing, batchNumber] = await duringLock(
    `insert into satisfaction.batches(research_id,status,expected_sheets) values ('${researchA}','queued',5)`,
    () => processingBatch(researchA),
    "select 1",
  );
  const completed = sql(`update satisfaction.batches set status='completed'
    where research_id='${researchA}' and number=1 returning id`);
  assert.equal(batchNumber, "2");
  const hash = createHash("sha256").update(tag + "-pdf").digest("hex");
  const doc = insertDocument(researchA, completed, hash);
  const processingDoc = insertDocument(researchA, processing, createHash("sha256").update(tag + "-queue").digest("hex"));
  const otherBatch = insertBatch(researchB, "queued");
  const otherDoc = insertDocument(researchB, otherBatch, createHash("sha256").update(tag + "-else").digest("hex"));
  const removedBatch = insertBatch(researchB, "queued");
  sql(`delete from satisfaction.batches where id='${removedBatch}'`);
  const followingBatch = insertBatch(researchB, "queued");
  assert.equal(sql(`select number from satisfaction.batches where id='${followingBatch}'`), "3");
  sql(`delete from satisfaction.batches where id='${followingBatch}'`);
  expectSqlFailure(`insert into satisfaction.document_fingerprints(sha256,document_id)
    values (decode('${hash}','hex'),'${otherDoc}')`, "23505");
  expectSqlFailure(`insert into satisfaction.documents(research_id,batch_id,original_name)
    values ('${researchB}','${completed}','vínculo cruzado')`, "23503");

  const recognized = seedPage(researchA, completed, doc, 1, {
    detected: true, taken: true,
    answers: {
      pratos_dia: ["valid", "razoavel"], sabor: ["excluded", null], cheiro: ["invalid", null],
      higiene_alimentos: ["excluded", null],
    },
  });
  const recovered = seedPage(researchA, completed, doc, 2, {
    status: "failed", recovery: "recovered", taken: true,
    answers: { pratos_dia: ["valid", "muito_satisfeito"], temperatura: ["pending", null] },
  });
  const reference = seedPage(researchA, completed, doc, 3, { disposition: "reference" });
  const disregarded = seedPage(researchA, completed, doc, 4, { disposition: "disregarded" });
  const pending = seedPage(researchA, completed, doc, 5, { status: "geometry", recovery: "pending" });
  const queued = seedPage(researchA, processing, processingDoc, 1, { status: "queued" });
  sql(`insert into satisfaction.pages(research_id,batch_id,document_id,page_number)
    values ('${researchB}','${otherBatch}','${otherDoc}',1)`);
  expectSqlFailure(`insert into satisfaction.forms(research_id,batch_id,document_id,page_number)
    values ('${researchA}','${completed}','${otherDoc}',1)`, "23503");
  expectSqlFailure(`insert into satisfaction.forms(research_id,batch_id,document_id,page_number)
    values ('${researchA}','${completed}','${doc}',1)`, "23505");
  expectSqlFailure(`insert into satisfaction.answer_readings(form_id,indicator,document_id,page_number,attempt,automatic_state)
    values ('${formA}','pratos_dia','${doc}',1,1,'blank')`, "23503");

  const requestId = randomUUID();
  sql(`begin;
    insert into satisfaction.comment_revisions (form_id,research_id,version,state,detected,actor_id)
    values ('${recovered}','${researchA}',1,'pending',true,'${global.id}');
    insert into satisfaction.page_decisions (document_id,page_number,version,request_id,action,details,actor_id)
    values ('${doc}',2,1,'${requestId}','save','{"rule":"best_marked_option_v1","evidence":"original_pdf","marks":{"pratos_dia":["muito_satisfeito"]}}','${global.id}');
    update satisfaction.pages set recovery_version=1 where document_id='${doc}' and page_number=2;
    insert into satisfaction.answer_readings(form_id,indicator,document_id,page_number,attempt,automatic_state,
      automatic_option,confirmed_marks,rule)
    values ('${recognized}','pratos_dia','${doc}',1,1,'valid','razoavel','{razoavel,insatisfeito}','best_marked_option_v1');
    commit;`);
  expectSqlFailure(`insert into satisfaction.page_decisions(document_id,page_number,version,request_id,action,actor_id)
    values ('${doc}',2,2,'${requestId}','save','${global.id}')`, "23505");
  await parity(viewerA, researchA);
  // A leitura concorrente pode observar qualquer lado do commit, sempre como uma unidade.
  const readPending = () => expect(sat06("comment_queue", viewerA, {
    p_research: researchA, p_form: recognized, p_selected: recognized, p_state: "pending",
  }), 200);
  const assertSnapshot = (queue, pending) => {
    assert.equal(queue.total, Number(pending));
    assert.equal(queue.items.length, queue.total);
    assert.equal(queue.totals.pending, queue.total);
    assert.equal(queue.totals.dismissed, Number(!pending));
    assert.equal(queue.selected.position, pending ? 0 : null);
    assert.equal(queue.selected.state, pending ? "pending" : "dismissed");
  };
  assertSnapshot(await readPending(), true);
  const [concurrent] = await Promise.all([readPending(), expect(comment(global, recognized, 0, "dismissed"), 200)]);
  assertSnapshot(concurrent, concurrent.total === 1);
  assertSnapshot(await readPending(), false);
  await parity(viewerA, researchA);
  await expect(vote(global, recognized, 1, "valid", "insatisfeito"), 200);
  await parity(viewerA, researchA);
  sql(`begin;
    insert into satisfaction.page_attempts(document_id,page_number,attempt,status,algorithm_version)
    values ('${doc}',1,2,'recognized','sintetico-v2');
    insert into satisfaction.answer_readings(form_id,indicator,document_id,page_number,attempt,automatic_state)
    values ('${recognized}','pratos_dia','${doc}',1,2,'blank');
    commit;`);
  form = await expect(rpc("form", viewerA, { p_form: recognized }), 200);
  assert.equal(form.created_by, null);
  assert.equal(form.answers[0].final_option, "insatisfeito");
  assert.deepEqual(form.answer_readings.map(({ automatic_option }) => automatic_option), ["razoavel", null]);
  assert.equal(form.comment_state, "dismissed");
  const recovery = await expect(rpc("form", viewerA, { p_form: recovered }), 200);
  assert.equal(recovery.recovery_state, "recovered");
  assert.equal(recovery.page_history[0].request_id, requestId);
  assert.equal(recovery.page_attempts[0].status, "failed");
  assert.equal(recovery.comment_state, "pending");
  await expect(close(global, researchA, 4), 409);
  await expect(close(global, researchA, 4, true), 200);
  await expect(manual(global, researchA), 409);
  await expect(rpc("finalize_batch", global, { p_batch: completed, p_version: 1 }), 409);
  await expect(rpc("finalize_batch", global, {
    p_batch: completed, p_version: 1, p_confirm: true, p_justification: "Divergências sintéticas",
  }), 200);
  await expect(rpc("finalize_batch", viewerA, { p_batch: completed, p_version: 2 }), 403);
  await expect(vote(global, recovered, 1, "valid", "satisfeito"), 409);
  await expect(vote(global, recognized, 2, "invalid"), 400);
  // Uma revisão digitalizada de pesquisa concluída reabre a conferência do lote.
  await expect(vote(global, recognized, 2, "valid", "insatisfeito"), 200).then((v) => assert.equal(v, 3));
  const reopened = await expect(rpc("form", viewerA, { p_form: recognized }), 200);
  assert.ok(reopened.answer_history.at(-1).previous_batch_finalized_at);
  assert.equal((await expect(rpc("dashboard", viewerA, { p_batch: completed }), 200)).batches_unconfirmed, 1);
  await expect(rpc("finalize_batch", global, {
    p_batch: completed, p_version: 2, p_confirm: true, p_justification: "Versão anterior",
  }), 409);
  await expect(rpc("finalize_batch", global, {
    p_batch: completed, p_version: 3, p_confirm: true, p_justification: "Conferência após revisão",
  }), 200).then((v) => assert.equal(v, 4));
  // Um lote aceito anteriormente pode terminar com a pesquisa fechada.
  sql(`update satisfaction.batches set status='completed' where id='${processing}'`);
  await expect(rpc("finalize_batch", global, { p_batch: processing, p_version: 1 }), 200);
  // Reensaio de processamento para a matriz de publicação, sem worker ativo.
  sql(`update satisfaction.batches set status='processing',finalized_at=null where id='${processing}'`);

  const forms = await expect(rpc("forms", viewerA, { p_research: researchA }), 200);
  const published = forms.filter((f) => f.published).map((f) => f.id).sort();
  assert.deepEqual(published, [formA, recognized, recovered].sort());
  assert.deepEqual(forms.filter((f) => !f.published).map((f) => f.id).sort(),
    [reference, disregarded, pending, queued].sort());
  const snapshot = await expect(rpc("dashboard", viewerA, { p_unit: unitA, p_research: researchA, p_competence: "2384-04-20" }), 200);
  assert.deepEqual([snapshot.researches, snapshot.forms, snapshot.recovered,
    snapshot.comments_registered, snapshot.comments_pending, snapshot.provisional], [1, 3, 1, 1, 1, true]);
  assert.equal(snapshot.comments[0].text, "Texto revisado");
  assert.equal((await expect(rpc("dashboard", viewerA, { p_batch: otherBatch }), 200)).researches, 0);
  assert.equal((await expect(rpc("dashboard", viewerA, { p_unit: unitB, p_research: researchA }), 200)).forms, 0);

  await parity(viewerA, researchA);
  await parity(viewerA, empty);
  phase = "consultas agregadas e referência legada";
  const cases = {
    full: snapshot,
    manual: await expect(rpc("dashboard", viewerA, { p_research: researchA, p_origin: "manual" }), 200),
    batch: await expect(rpc("dashboard", viewerA, { p_batch: completed }), 200),
    zero: await expect(rpc("dashboard", global, { p_research: researchB }), 200),
    empty: await expect(rpc("dashboard", viewerA, { p_research: empty }), 200),
    indicator: await expect(rpc("dashboard", viewerA, { p_research: researchA, p_indicator: "pratos_dia" }), 200),
  };
  const python = process.env.SAT04_PYTHON ?? "python3";
  const calculated = execFileSync(python, ["-B", "tests/integration/sat04-parity.py"], {
    input: JSON.stringify(cases), encoding: "utf8", stdio: ["pipe", "pipe", "inherit"], timeout: 25_000,
  });
  process.stdout.write(calculated);

  phase = "desfazer, desconsiderar e restaurar recuperação";
  const recoveryActions = [
    ["undo", "pending", null, false],
    ["rescan", "rescan", null, false],
    ["disregard", "pending", "disregarded", false],
    ["restore", "pending", null, false],
    ["save", "recovered", null, true],
  ];
  for (const [action, state, disposition, expected] of recoveryActions) {
    sql(`begin;
      update satisfaction.pages
      set recovery_state='${state}', disposition=${disposition ? `'${disposition}'` : "null"},
        recovery_version=recovery_version+1
      where document_id='${doc}' and page_number=2;
      insert into satisfaction.page_decisions (document_id,page_number,version,request_id,action,justification,actor_id)
      select document_id,page_number,recovery_version,'${randomUUID()}','${action}','Ensaio sintético','${global.id}'
      from satisfaction.pages where document_id='${doc}' and page_number=2;
      commit;`);
    const detail = await expect(rpc("form", viewerA, { p_form: recovered }), 200);
    assert.deepEqual([detail.id, detail.published, detail.recovery_state], [recovered, expected, state]);
    assert.equal(detail.page_history.at(-1).action, action);
    await parity(viewerA, researchA);
  }

  phase = "corrida entre conclusão e nova entrada";
  await expect(close(global, researchA, 5, false, false), 200);
  await expect(duringLock(
    `select id from satisfaction.researches where id='${researchA}' for update`,
    () => manual(global, researchA),
    `update satisfaction.researches set closed_at=clock_timestamp(),version=version+1 where id='${researchA}'`,
  ), 409);
  assert.equal((await expect(rpc("forms", global, { p_research: researchA }), 200)).length, 7);
  const history = await expect(rpc("research_history", viewerA, { p_research: researchA }), 200);
  assert.deepEqual(history.map((h) => h.action), ["create", "edit", "close", "reopen", "close", "finalize", "finalize", "finalize", "reopen"]);

  phase = "alteração de competência com descendentes e custódia do original";
  await expect(rpc("save_research", global, {
    p_research: researchA, p_version: 7, p_name: "Café Straße K ffi", p_competence: "2384-06-01",
  }), 200).then((id) => assert.equal(id, researchA));
  assert.deepEqual(await expect(rpc("forms", viewerA, { p_research: researchA, p_competence: nextMonth }), 200), []);
  const moved = await expect(rpc("forms", viewerA, { p_research: researchA, p_competence: "2384-06-01" }), 200);
  assert.deepEqual(moved.map(({ id }) => id), forms.map(({ id }) => id));
  const dashboardBeforeArchive = await expect(rpc("dashboard", viewerA, { p_research: researchA }), 200);
  sql(`update satisfaction.documents set custody_state='archived' where id='${doc}'`);
  assert.deepEqual(await expect(rpc("dashboard", viewerA, { p_research: researchA }), 200), dashboardBeforeArchive);
  phase = "conclusão com lote esvaziado";
  sql(`insert into satisfaction.batches(research_id,status,is_empty) values ('${empty}','failed',true)`);
  await expect(close(global, empty, 1), 409);
  await expect(close(global, empty, 1, true), 200).then((version) => assert.equal(version, 2));
  phase = "projeções humanas SAT-06";
  assert.equal(sql(`select count(*)=20 and count(*) filter (where p.proname in ('sat06_vote_queue','sat06_comment_queue'))=2
    and count(*) filter (where p.proname in
    ('sat06_delete_preview','sat06_begin_delete','sat06_delete_state','sat06_finish_delete'))=4 and bool_and(p.prosecdef and
    'search_path=""'=any(p.proconfig) and has_function_privilege('authenticated',p.oid,'execute')
    and not has_function_privilege('anon',p.oid,'execute')
    and not has_function_privilege('service_role',p.oid,'execute')
    and not has_function_privilege('satisfaction_ingest_login',p.oid,'execute')
    and not has_function_privilege('satisfaction_transfer_login',p.oid,'execute'))
    from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'sat06_%';`), "t");
  const sat06Manager = await actor("sat06-manager", { role: manager });
  for (const person of [sat06Manager, viewerA]) {
    assert.deepEqual((await expect(sat06("units", person), 200)).map(row => row.id), [unitA]);
    await parity(person, researchA);
    for (const name of ["vote_queue", "comment_queue"]) {
      const page = await expect(sat06(name, person, { p_research: researchA, p_selected: recognized,
        ...(name === "vote_queue" ? { p_indicator: "pratos_dia", p_view: "all" } : { p_lookup: true }) }), 200);
      assert.equal(page.selected?.form_id, recognized);
      assert.equal(page.items[page.selected.position - page.offset].form_id, recognized);
    }
    assert.deepEqual((await expect(sat06("overview", person), 200)).map(r => r.id).sort(), [researchA, empty].sort());
    const batches = await expect(sat06("batches", person, { p_research: researchA }), 200);
    assert.ok(batches.some(row => row.id === completed && row.version >= 4));
    const pages = await expect(sat06("pages", person, {
      p_research: researchA, p_batch: completed, p_after_document: doc, p_after_page: 3,
    }), 200);
    assert.deepEqual(pages.map(row => row.page_number), [4, 5]);
    assert.deepEqual(pages.map(row => row.disposition), ["disregarded", null]);
    const events = await expect(sat06("page_history", person, { p_research: researchA, p_document: doc, p_page: 2 }), 200);
    assert.equal(events[0].version, 1);
    assert.equal(events[0].actor_id, global.id);
    assert.ok(!("details" in events[0]) && !("request_id" in events[0]));
  }
  const guesses = { p_research: researchB, p_document: otherDoc, p_page: 1 };
  const unknown = { p_research: randomUUID(), p_document: randomUUID(), p_page: 1 };
  for (const target of [guesses, unknown]) {
    for (const name of ["vote_queue", "comment_queue"]) {
      const page = await expect(sat06(name, viewerA, { ...target, p_selected: recognized }), 200);
      assert.deepEqual(page.items, []);
      assert.equal(page.selected, null);
      assert.equal(page.total, 0);
      assert.ok(Object.values(page.totals).every(value => value === 0));
    }
    for (const name of ["pages", "page_history", "evidence"]) {
      assert.deepEqual(await expect(sat06(name, viewerA, target), 200), []);
    }
    for (const [name, additional] of [
      ["overview", {}], ["batches", {}], ["runtime", {}], ["jobs", {}],
      ["job_history", { p_job: randomUUID() }], ["upload_receipt", { p_request: randomUUID() }],
    ]) {
      assert.deepEqual(await expect(sat06(name, viewerA, { p_research: target.p_research, ...additional }), 200), []);
    }
  }
  for (const person of [sectorOnly, noRole]) {
    assert.deepEqual(await expect(sat06("units", person), 200), []);
    assert.deepEqual(await expect(sat06("overview", person), 200), []);
    assert.deepEqual(await expect(sat06("pages", person, { p_research: researchA }), 200), []);
  }
  for (const person of [unadmitted, temporary]) await expect(sat06("overview", person), 401, 403);
  await expect(sat06("overview", inactive), 200, 403).then(data => {
    if (Array.isArray(data)) assert.deepEqual(data, []);
  });
  await expect(sat06("units", inactive), 200, 403).then(data => {
    if (Array.isArray(data)) assert.deepEqual(data, []);
  });
  for (const person of [unadmitted, temporary]) await expect(sat06("units", person), 401, 403);
  phase = "SAT-06-R05 · negação uniforme e administração global";
  for (const person of [viewerA, noRole, sectorOnly, sat06Manager]) {
    for (const id of [researchB, randomUUID(), ...(person === sat06Manager ? [] : [researchA])]) {
      for (const name of ["import_preview", "import_state", "begin_import_delete", "finish_import_delete"]) {
        const extra = name === "begin_import_delete" ? { p_version: "inválida", p_phrase: "excluir pdf" } : {};
        await expect(sat06(name, person, { p_research: id, p_kind: "document", p_target: doc, ...extra }), 403);
      }
      for (const name of ["delete_preview", "delete_state", "begin_delete", "finish_delete"]) {
        const extra = name === "begin_delete" ? { p_version: "inválida", p_phrase: "excluir pesquisa" } : {};
        await expect(sat06(name, person, { p_research: id, ...extra }), 403);
      }
    }
  }
  await expect(sat06("delete_preview", inactive, { p_research: researchA }), 401, 403);
  const sat06Admin = await actor("sat06-admin", { role: "platform_administrator", scope: "global" });
  for (const id of [researchA, researchB, empty]) await parity(sat06Admin, id);
  const adminUnits = (await expect(sat06("units", sat06Admin), 200)).map(row => row.id);
  for (const unit of [unitA, unitB]) assert.ok(adminUnits.includes(unit));
  for (const id of [researchA, researchB]) {
    assert.equal((await expect(sat06("delete_preview", sat06Admin, { p_research: id }), 200)).id, id);
    assert.ok((await expect(sat06("batches", sat06Admin, { p_research: id }), 200)).length > 0);
  }
  assert.equal(sql(`select count(*) from core.user_role_assignments where user_id='${sat06Admin.id}'`), "1");
  sql(`update core.user_role_assignments set active=false where id='${sat06Admin.grant}'`);
  await expect(sat06("import_state", sat06Admin, { p_research: researchA, p_kind: "document", p_target: doc }), 403);
  assert.deepEqual(await expect(sat06("units", sat06Admin), 200), []);
  assert.deepEqual(await expect(sat06("overview", sat06Admin), 200), []);
  sql(`update core.units set active=false where id='${unitA}';`);
  assert.equal((await expect(sat06("units", viewerA), 200))[0].active, false);
  await parity(viewerA, researchA);
  assert.ok((await expect(sat06("pages", viewerA, { p_research: researchA }), 200)).length > 0);
  sql(`update core.user_role_assignments set active=false where user_id='${viewerA.id}';`);
  assert.deepEqual(await expect(sat06("pages", viewerA, { p_research: researchA }), 200), []);
  await expect(http("/auth/v1/logout?scope=local", sat06Manager.token), 204);
  assert.deepEqual(await expect(sat06("overview", viewerA), 200), []);
  await expect(sat06("overview", sat06Manager), 401, 403);
  await expect(sat06("overview"), 401, 403, 404);
  phase = "SAT-06-R04 · paginação sem perda";
  sql(`insert into satisfaction.researches(unit_id,name,competence)
    select '${unitB}', 'R04 ' || i, '2386-01-01' from generate_series(1,101) i`);
  const filter = { p_unit: unitB, p_competence: "2386-01-25" };
  const firstPage = await expect(sat06("overview", global, filter), 200);
  assert.equal(firstPage.length, 100);
  assert.ok(firstPage.every(row => row.has_more && !row.forms && !row.valid && !row.provisional));
  const lastPage = await expect(sat06("overview", global, { ...filter, p_after: firstPage.at(-1).id }), 200);
  assert.equal(lastPage.length, 1);
  assert.ok(lastPage[0].id > firstPage.at(-1).id && !lastPage[0].has_more);
  assert.equal(new Set([...firstPage, ...lastPage].map(row => row.id)).size, 101);
  console.log("PASS SAT-06-R04: paridade por pesquisa, mutações, paginação, escopos e revogação.");
  await expect(sat06("units", sat06Manager), 401, 403);
  await expect(sat06("units"), 401, 403, 404);

  phase = "SAT-M01 · jornada sintética do Modelo 02";
  // O trecho anterior deixa a unidade A inativa, e uma unidade inativa não recebe concessões.
  sql(`update core.units set active=true where id='${unitA}';`);
  const m02 = await actor("m02-manager", { role: manager, unit: unitB });
  const m02Viewer = await actor("m02-viewer", { role: viewer, unit: unitB });
  const m02Other = await actor("m02-other", { role: manager, unit: unitA });
  const july = "2384-07-01";
  const draft = { p_unit: unitB, p_name: "Modelo 02 sintético", p_competence: july, p_model: "modelo_02" };
  await expect(rpc("save_research", m02Other, draft), 403);
  await expect(rpc("save_research", m02Viewer, draft), 403);
  await expect(rpc("save_research", m02, { ...draft, p_model: "modelo_99" }), 400);
  const second02 = await expect(rpc("save_research", m02, draft), 200);
  const model = async (id) => (await expect(rpc("researches", m02Viewer, { p_research: id }), 200))[0];
  assert.equal((await model(second02)).form_model, "modelo_02");
  // Enquanto vazia, a pesquisa pode trocar de modelo nos dois sentidos.
  for (const next of ["modelo_01", "modelo_02"]) {
    const { version } = await model(second02);
    await expect(rpc("save_research", m02, {
      p_research: second02, p_version: version, p_name: draft.p_name, p_competence: july, p_model: next,
    }), 200);
    assert.equal((await model(second02)).form_model, next);
  }
  await expect(manual(m02, second02, { [codes[0]]: "satisfeito" }), 400);
  await expect(manual(m02Other, second02), 403);
  const form02 = await expect(manual(m02, second02, {
    m02_variedade: "muito_satisfeito", m02_pontualidade: "insatisfeito",
  }, "Comentário sintético 02"), 200);
  const locked = await model(second02);
  await expect(rpc("save_research", m02, {
    p_research: second02, p_version: locked.version, p_name: draft.p_name, p_competence: july, p_model: "modelo_01",
  }), 409);
  assert.equal((await model(second02)).form_model, "modelo_02");
  let detail02 = await expect(rpc("form", m02Viewer, { p_form: form02 }), 200);
  assert.deepEqual(detail02.answers.map(({ indicator }) => indicator).sort(), [...codes02].sort());
  const review02 = { p_form: form02, p_indicator: "m02_temperatura", p_version: 1, p_state: "valid", p_option: "razoavel" };
  await expect(rpc("review_answer", m02Viewer, review02), 403);
  await expect(rpc("review_answer", m02Other, review02), 403);
  await expect(rpc("review_answer", m02, { ...review02, p_indicator: codes[0] }), 400);
  await expect(rpc("review_answer", m02, review02), 200);
  await expect(comment(m02, form02, 1, "transcribed", "Comentário sintético 02 revisado"), 200);
  detail02 = await expect(rpc("form", m02Viewer, { p_form: form02 }), 200);
  assert.equal(detail02.body, "Comentário sintético 02 revisado");
  assert.equal(await expect(rpc("form", m02Other, { p_form: form02 }), 200), null);
  const first01 = await expect(rpc("save_research", m02, {
    p_unit: unitB, p_name: "Modelo 01 sintético", p_competence: july,
  }), 200);
  assert.equal((await model(first01)).form_model, "modelo_01");
  await expect(manual(m02, first01, { pratos_dia: "satisfeito" }), 200);
  const valid = (data) => data.groups.filter((g) => g.state === "valid");
  const only02 = await expect(rpc("dashboard", m02Viewer, { p_research: second02 }), 200);
  assert.ok(only02.groups.every((g) => codes02.includes(g.indicator)));
  assert.equal(valid(only02).reduce((sum, g) => sum + g.total, 0), 3);
  const mixed02 = await expect(rpc("dashboard", m02Viewer, { p_unit: unitB, p_competence: july }), 200);
  assert.deepEqual([mixed02.researches, mixed02.forms], [2, 2]);
  assert.equal(valid(mixed02).reduce((sum, g) => sum + g.total, 0), 4);
  assert.equal(valid(mixed02).filter((g) => ["muito_satisfeito", "satisfeito"].includes(g.option))
    .reduce((sum, g) => sum + g.total, 0), 2);
  assert.equal((await expect(rpc("dashboard", m02Other, { p_research: second02 }), 200)).forms, 0);
  const overview02 = await expect(sat06("overview", m02Viewer, { p_competence: july }), 200);
  assert.deepEqual(overview02.map((r) => r.form_model).sort(), ["modelo_01", "modelo_02"]);
  console.log("PASS SAT-M01: Modelo 02 habilitado, troca só com a pesquisa vazia, manual, revisão, comentário, consolidado misto e isolamento.");
  console.log("PASS SAT-06: ACLs, Manager, Viewer, administrador global sem Manager, setor, duas unidades, histórico inativo, revogação e logout.");
  console.log("PASS SAT-04 R01: autoria manual, revisão de outro titular, perfil inativo e lote esvaziado.");
  console.log("PASS SAT-04: Auth, escopos, privilégios, integridade, autoria, concorrência e publicação.");
} catch (error) {
  console.error(`SAT-04 falhou em ${phase}.`);
  throw error;
} finally {
  if (started) {
    const ownUsers = actors.length ? actors.map(({ id }) => `'${id}'`).join(",") : "null";
    const ownDocuments = `select id from satisfaction.documents where research_id in (${inScope})`;
    const audit = `actor_user_id in (${ownUsers}) or entity_id in (${ownUsers},${unitList},'${sector}')
      or unit_id in (${unitList}) or sector_id='${sector}' or (entity_type='user_role_assignments' and
        (before_data->>'user_id' in (${ownUsers}) or after_data->>'user_id' in (${ownUsers})))`;
    // A trilha Core referencia unidades/setores. As três triggers são
    // suspensas só dentro da transação de limpeza para evitar recriar essas
    // referências ao apagar as entidades sintéticas. Rollback restaura a DDL.
    sql(`begin;
      delete from satisfaction.answer_readings where document_id in (${ownDocuments});
      delete from satisfaction.page_decisions where document_id in (${ownDocuments});
      delete from satisfaction.page_attempts where document_id in (${ownDocuments});
      delete from satisfaction.research_events where research_id in (${inScope});
      delete from satisfaction.comment_revisions where research_id in (${inScope});
      delete from satisfaction.answer_revisions where research_id in (${inScope});
      delete from satisfaction.answers where research_id in (${inScope});
      delete from satisfaction.forms where research_id in (${inScope});
      delete from satisfaction.pages where research_id in (${inScope});
      delete from satisfaction.document_fingerprints where document_id in (${ownDocuments});
      delete from satisfaction.documents where research_id in (${inScope});
      delete from satisfaction.batches where research_id in (${inScope});
      delete from satisfaction.researches where unit_id in (${unitList});
      delete from private.identity_credentials where user_id in (${ownUsers});
      delete from core.user_role_assignments where user_id in (${ownUsers});
      alter table core.units disable trigger record_change;
      alter table core.sectors disable trigger record_change;
      alter table core.unit_sectors disable trigger record_change;
      delete from core.unit_sectors where unit_id='${unitA}' and sector_id='${sector}';
      delete from core.system_audit_log where ${audit};
      delete from core.units where id in (${unitList});
      delete from core.sectors where id='${sector}';
      delete from core.profiles where id in (${ownUsers});
      delete from core.system_audit_log where ${audit};
      alter table core.unit_sectors enable trigger record_change;
      alter table core.sectors enable trigger record_change;
      alter table core.units enable trigger record_change;
      commit;`);
    for (const { id } of actors) {
      assert.ok([200, 204, 404].includes(authFixture(`/admin/users/${id}`, "DELETE").status));
    }
    assert.equal(sql(`select not exists (${inScope})
      and not exists (select from auth.users where id in (${ownUsers}))
      and not exists (select from core.units where id in (${unitList}))
      and not exists (select from core.sectors where id='${sector}')
      and not exists (select from core.system_audit_log where ${audit})
      and (select count(*) from pg_trigger where tgname='record_change' and tgenabled='O'
        and tgrelid in ('core.units'::regclass,'core.sectors'::regclass,'core.unit_sectors'::regclass))=3;`), "t");
    console.log("PASS SAT-04: remoção das fixtures, trilha sintética e triggers reativadas verificadas.");
  }
}
