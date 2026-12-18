import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const project = process.argv[2];
const disposable = process.env.CI === "true" && process.env.GITHUB_ACTIONS === "true"
  && /^gg-identity-ci-\d+-\d+$/.test(project ?? "");
assert.ok(project === "gaucha-gestao-local" || disposable, "Destino SAT-05 não autorizado");
const target = `${project}-db-1`;
const gateway = "http://127.0.0.1:54321";
const accounts = ["technical", "human"].map((kind) => {
  const id = randomUUID();
  return { id, kind, email: `sat05-${id}@example.test`, password: `Sat05!${randomUUID()}` };
});
const ids = accounts.map(({ id }) => `'${id}'`).join(",");
const [technical, human] = accounts;
let phase = "destino e ledger";
let fixtures = false;

function docker(args, input) {
  return execFileSync("docker", args, {
    encoding: "utf8", input, stdio: ["pipe", "pipe", "ignore"], timeout: 15000,
  }).trim();
}

const sql = (input) => docker(["exec", "-i", target, "psql", "-XqAt", "-U", "postgres", "-d", "postgres",
  "-v", "ON_ERROR_STOP=1"], input);

function auth(path, method, payload) {
  return JSON.parse(docker(["exec", "-i", `${project}-identity-1`, "node", "--input-type=module", "-e", `
    import {readFileSync} from "node:fs";
    const {path, method, payload} = JSON.parse(readFileSync(0, "utf8"));
    const r = await fetch("http://auth:9999" + path, {
      method, redirect: "error", signal: AbortSignal.timeout(8000),
      headers: {Authorization: "Bearer " + process.env.GG_IDENTITY_AUTH_ADMIN_KEY,
        "Content-Type": "application/json"},
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    process.stdout.write(JSON.stringify({status: r.status, data: await r.json().catch(() => null)}));
  `], JSON.stringify({ path, method, payload })));
}

function request(path, method, headers, body) {
  return fetch(gateway + path, {
    method, headers, redirect: "error", signal: AbortSignal.timeout(8000),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

try {
  assert.equal(docker(["inspect", "--format", '{{index .Config.Labels "com.docker.compose.project"}}|{{.State.Health.Status}}', target]), `${project}|healthy`);
  assert.equal(sql(`select private.identity_enabled() and to_regclass('private.technical_identities') is not null
    and to_regclass('satisfaction_control.consumers') is not null;`), "t");
  fixtures = true;
  phase = "classificação desde o provisionamento GoTrue";
  sql(`insert into private.technical_provision_intents(user_id) values ('${technical.id}');`);
  for (const { id, kind, email, password } of accounts) {
    const marker = { gg_identity_kind: "technical" };
    const answer = auth("/admin/users", "POST", { id, email, password, email_confirm: true,
      ...(kind === "technical" ? { app_metadata: marker } : { user_metadata: marker }),
    });
    assert.ok([200, 201].includes(answer.status) && answer.data?.id === id);
  }
  assert.equal(sql(`select private.is_technical_identity('${technical.id}')
    and not (select active from core.profiles where id='${technical.id}')
    and not exists (select from core.system_audit_log where entity_id = '${technical.id}'
      and entity_type = 'profiles' and after_data->>'active' = 'true')
    and not private.is_technical_identity('${human.id}')
    and (select active from core.profiles where id='${human.id}');`), "t");
  assert.ok([200, 201].includes(auth(`/admin/users/${technical.id}`, "PUT", {
    app_metadata: { gg_identity_kind: "changed" },
  }).status));
  assert.equal(sql(`select private.is_technical_identity('${technical.id}');`), "t");
  console.log("PASS SAT-05 identidade: marcador administrativo, perfil inativo e classificação persistente.");

  phase = "login público e pre-request com JWT técnico genuíno";
  const credentials = { email: technical.email, password: technical.password };
  const login = "/token?grant_type=password";
  const external = await request(`/auth/v1${login}`, "POST", { "Content-Type": "application/json" }, credentials);
  assert.equal(external.status, 400);
  const token = auth(login, "POST", credentials);
  assert.equal(token.status, 200);
  assert.ok(typeof token.data?.access_token === "string");
  const authorization = { Authorization: `Bearer ${token.data.access_token}` };
  const rest = await request("/rest/v1/rpc/sat04_researches", "POST", {
    ...authorization, "Content-Type": "application/json",
  }, {});
  assert.equal(rest.status, 403);
  for (const [projection, input] of [["overview", {}], ["units", {}], ["jobs", { p_research: randomUUID() }],
    ["evidence", { p_research: randomUUID(), p_document: randomUUID(), p_page: 1 }]]) {
    const humanRead = await request(`/rest/v1/rpc/sat06_${projection}`, "POST", {
      ...authorization, "Content-Type": "application/json",
    }, input);
    assert.equal(humanRead.status, 403);
  }
  console.log("PASS SAT-06: JWT técnico genuíno permanece inelegível para as projeções humanas.");
  const session = JSON.parse(Buffer.from(token.data.access_token.split(".")[1], "base64url")).session_id;
  assert.match(session, /^[a-f0-9-]{36}$/);
  assert.equal(sql(`begin;
    update private.identity_settings set enabled=false;
    set local request.jwt.claims = '{"sub":"${technical.id}","session_id":"${session}","role":"authenticated"}';
    select not private.identity_request_allowed() and not private.is_active_user();
    rollback;`), "t");
  console.log("PASS SAT-05 identidade: login humano, acesso REST e admissão negados, inclusive em teste transacional sem modo estrito.");

  phase = "proteções de perfil, cadastro e atribuição";
  sql(`begin;
    do $$ begin
      begin
        update core.profiles set active=true where id='${technical.id}';
        raise exception 'ativação técnica indevida';
      exception when check_violation then null;
      end;
      begin
        insert into core.user_role_assignments(user_id,role_id,scope_type)
          select '${technical.id}',id,'global' from core.roles where key='satisfaction_manager';
        raise exception 'atribuição técnica indevida';
      exception when check_violation then null;
      end;
      begin
        insert into private.identity_credentials(user_id,state) values ('${technical.id}','active');
        raise exception 'credencial humana indevida';
      exception when check_violation then null;
      end;
    end $$;
    rollback;`);
  assert.equal(sql(`select not exists(select from core.user_role_assignments where user_id='${technical.id}')
    and not exists(select from private.identity_credentials where user_id='${technical.id}')
    and not exists(select from private.identity_admissions where user_id='${technical.id}');`), "t");
  console.log("PASS SAT-05 identidade: ativação, atribuição e cadastro humano negados sem efeitos.");
} catch (error) {
  console.error(`FAIL SAT-05 identidade | ${phase}`);
  const line = error.stack?.match(/sat05-identity\.mjs:\d+:\d+/)?.[0];
  if (line) console.error(line);
  process.exitCode = 1;
} finally {
  if (fixtures) {
    try {
      sql(`begin;
        delete from private.technical_provision_intents where user_id in (${ids});
        delete from private.technical_identities where user_id in (${ids});
        delete from core.profiles where id in (${ids});
        delete from core.system_audit_log where actor_user_id in (${ids}) or entity_id in (${ids});
        commit;`);
      for (const { id } of accounts) {
        assert.ok([200, 204, 404].includes(auth(`/admin/users/${id}`, "DELETE").status));
      }
      assert.equal(sql(`select not exists(select from auth.users where id in (${ids}))
        and not exists(select from auth.sessions where user_id in (${ids}))
        and not exists(select from private.technical_identities where user_id in (${ids}))
        and not exists(select from core.system_audit_log where actor_user_id in (${ids}) or entity_id in (${ids}));`), "t");
      console.log("PASS SAT-05 identidade: fixtures, sessões e trilha sintética removidas.");
    } catch {
      console.error("FAIL SAT-05 identidade | limpeza das fixtures próprias");
      process.exitCode = 1;
    }
  }
}
