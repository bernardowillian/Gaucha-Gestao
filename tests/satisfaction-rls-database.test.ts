// Autorização da Satisfação antes e depois da migration de escopo por unidade, no mesmo banco.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "./pglite";
import { STORAGE_STUB } from "./storage-stub";

const MIGRATION = "20261229120000_sat_rls_unit_scope.sql";
const uid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const sid = (n: number) => uid(1000 + n);
const A = uid(2001), B = uid(2002), SECTOR = uid(2101);
const PERMISSIONS = ["research.read", "research.manage", "form.create", "answer.review", "comment.review", "batch.finalize"]
  .map(name => "satisfaction." + name);
const TABLES = ["researches", "forms", "answers", "batches", "pages", "documents", "comment_revisions",
  "answer_revisions", "research_events"];

type Actor = { n: number; role?: string; scope?: "global" | "unit" | "sector"; unit?: string; over?: object };
const ACTORS: Record<string, Actor> = {
  admin: { n: 1 },
  managerA: { n: 2, role: "satisfaction_manager", scope: "unit", unit: A },
  viewerA: { n: 3, role: "satisfaction_viewer", scope: "unit", unit: A },
  managerB: { n: 4, role: "satisfaction_manager", scope: "unit", unit: B },
  globalViewer: { n: 5, role: "satisfaction_viewer", scope: "global" },
  sectorA: { n: 6, role: "satisfaction_manager", scope: "sector", unit: A },
  noRole: { n: 7 },
  otherModule: { n: 8, role: "quality", scope: "global" },
  inactiveProfile: { n: 9, role: "satisfaction_manager", scope: "unit", unit: A },
  inactiveAssignment: { n: 10, role: "satisfaction_manager", scope: "unit", unit: A },
  noSession: { n: 11, role: "satisfaction_manager", scope: "unit", unit: A },
  expiredSession: { n: 12, role: "satisfaction_manager", scope: "unit", unit: A },
  revokedSession: { n: 13, role: "satisfaction_manager", scope: "unit", unit: A },
  temporary: { n: 14, role: "satisfaction_manager", scope: "unit", unit: A },
  technical: { n: 15, role: "satisfaction_manager", scope: "unit", unit: A },
  anonymousClaim: { n: 2, over: { is_anonymous: true } },
  withoutSessionClaim: { n: 2, over: { session_id: null } },
  foreignSession: { n: 2, over: { session_id: sid(4) } },
};
const ALLOWED = ["admin", "managerA", "viewerA", "managerB", "globalViewer"];

let db: PGlite;
let vote: string;
const researches: { id: string; unit: string; form: string }[] = [];
const rows = async <T>(sql: string) => (await db.query<T>(sql)).rows;
const answers = () => JSON.stringify({ sabor: vote });

async function login(name: string) {
  const { n, over } = ACTORS[name];
  const claims = { sub: uid(n), role: "authenticated", session_id: sid(n), is_anonymous: false, ...over };
  await db.exec(`reset role; select set_config('request.jwt.claim.sub','${uid(n)}',false),
    set_config('request.jwt.claims','${JSON.stringify(claims)}',false); set role authenticated`);
}
/** Executa como o proprietário das RPCs, com as claims do ator: a mesma RLS do caminho real. */
async function asExecutor(name: string) {
  await login(name);
  await db.exec("reset role; set role satisfaction_domain_executor");
}
async function discarded<T>(work: () => Promise<T>) {
  await db.exec("reset role; begin");
  try { return await work(); } finally { await db.exec("rollback; reset role"); }
}
const code = async (sql: string) => {
  try { await db.query(sql); return "ok"; } catch (e) { return (e as { code: string }).code; }
};

async function seed(count: number) {
  await login("admin");
  while (researches.length < count) {
    const unit = researches.length % 2 ? B : A;
    const [{ id }] = await rows<{ id: string }>(
      `select public.sat04_save_research('Sintetica ${researches.length}', date '2026-01-01', '${unit}') id`);
    const [{ form }] = await rows<{ form: string }>(
      `select public.sat04_create_manual('${id}','${answers()}','comentario sintetico') form`);
    await db.query(`select public.sat04_review_answer('${form}','sabor',1,'blank',null,'ajuste sintetico')`);
    researches.push({ id, unit, form });
  }
  await db.exec("reset role");
}

async function visibility() {
  const result: Record<string, unknown> = {};
  await db.exec("reset role");
  const columns: Record<string, string> = {};
  for (const table of TABLES) {
    columns[table] = (await rows<{ c: string }>(`select string_agg(quote_ident(attname), ',' order by attnum) c
      from pg_attribute where attrelid='satisfaction.${table}'::regclass and attnum>0 and not attisdropped
      and has_column_privilege('satisfaction_domain_executor', attrelid, attnum, 'select')`))[0].c;
  }
  for (const name of Object.keys(ACTORS)) {
    await asExecutor(name);
    const seen: Record<string, unknown> = {};
    for (const table of TABLES) {
      seen[table] = (await rows<{ r: string }>(
        `select row(${columns[table]})::text r from satisfaction.${table} order by 1`)).map(x => x.r);
    }
    for (const permission of PERMISSIONS) {
      const ids = researches.map(r => `('${r.id}'::uuid)`).join(",");
      seen[permission] = (await rows<{ id: string }>(
        `select id from (values ${ids}) v(id) where satisfaction.in_scope('${permission}', id) order by id`)).map(x => x.id);
    }
    result[name] = seen;
  }
  await db.exec("reset role");
  return result;
}

async function writes() {
  const a = researches.find(r => r.unit === A)!, b = researches.find(r => r.unit === B)!;
  const operations = [a, b].flatMap(r => [
    `select public.sat04_form('${r.form}')`,
    `select public.sat04_save_research('Nova', date '2026-02-01', '${r.unit}')`,
    `select public.sat04_create_manual('${r.id}','${answers()}','c')`,
    `select public.sat04_review_answer('${r.form}','sabor',2,'valid','${vote}','ajuste sintetico')`,
    `select public.sat04_review_comment('${r.form}',1,'transcribed','texto sintetico')`,
    `select public.sat04_set_research_state('${r.id}',1,true,true)`,
  ]);
  const result: Record<string, string> = {};
  for (const name of Object.keys(ACTORS)) {
    const codes = [];
    for (const sql of operations) codes.push(await discarded(async () => { await login(name); return code(sql); }));
    result[name] = codes.join(",");
  }
  return result;
}

let before: { visibility: Awaited<ReturnType<typeof visibility>>; writes: Awaited<ReturnType<typeof writes>> };

beforeAll(async () => {
  db = createTestDatabase();
  await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}', last_sign_in_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;`);
  await db.exec(STORAGE_STUB);
  for (const file of readdirSync("supabase/migrations").sort().filter(f => f < MIGRATION))
    await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
  await db.exec(`update private.identity_settings set enabled = true;
    insert into core.units(id,code,name) values ('${A}','A','Unidade A'),('${B}','B','Unidade B');
    insert into core.sectors(id,code,name) values ('${SECTOR}','S','Setor S');
    insert into core.unit_sectors values ('${A}','${SECTOR}')`);
  for (const [name, actor] of Object.entries(ACTORS)) {
    if (actor.over) continue;
    const { n } = actor;
    await db.exec(`insert into auth.users(id,email,email_confirmed_at) values ('${uid(n)}','p${n}@example.invalid',now())`);
    if (name === "admin") await db.exec(`select private.bootstrap_administrator('${uid(n)}')`);
    await db.exec(`insert into private.identity_credentials(user_id,generation,managed,state)
      values ('${uid(n)}',1,true,'${name === "temporary" ? "temporary" : "active"}')
      on conflict (user_id) do update set generation = 1, managed = true, state = excluded.state`);
    if (name !== "noSession") await db.exec(`insert into auth.sessions(id,user_id,not_after)
      values ('${sid(n)}','${uid(n)}',${name === "expiredSession" ? "now() - interval '1 day'" : "null"});
      insert into private.identity_admissions(session_id,user_id,generation,purpose) values ('${sid(n)}','${uid(n)}',1,'application')`);
    if (actor.role) await db.exec(`insert into core.user_role_assignments(user_id,role_id,scope_type,unit_id,sector_id)
      select '${uid(n)}', id, '${actor.scope}', ${actor.unit ? `'${actor.unit}'` : "null"},
        ${actor.scope === "sector" ? `'${SECTOR}'` : "null"} from core.roles where key = '${actor.role}'`);
  }
  await db.exec(`delete from auth.sessions where id = '${sid(ACTORS.revokedSession.n)}';
    update core.profiles set active = false where id = '${uid(ACTORS.inactiveProfile.n)}';
    update core.user_role_assignments set active = false where user_id = '${uid(ACTORS.inactiveAssignment.n)}';
    set session_replication_role = replica;
    insert into private.technical_identities(user_id,marker_confirmed) values ('${uid(ACTORS.technical.n)}',true);
    set session_replication_role = origin`);
  [{ vote }] = await rows<{ vote: string }>("select (enum_range(null::satisfaction.vote_option))[1] vote");
  await seed(4);
  // Um lote importado por unidade, para as políticas de lotes, documentos e páginas.
  for (const [i, research] of researches.slice(0, 2).entries()) {
    const batch = uid(3001 + i), document = uid(4001 + i);
    await db.exec(`insert into satisfaction.batches(id,research_id,number,status,received_at,created_at)
        values ('${batch}','${research.id}',1,'completed',now(),now());
      insert into satisfaction.documents(id,research_id,batch_id,original_name,received_at,byte_size,custody_state,object_key)
        values ('${document}','${research.id}','${batch}','sintetico.pdf',now(),1,'online','sintetico-${i}');
      insert into satisfaction.pages(research_id,batch_id,document_id,page_number,status)
        values ('${research.id}','${batch}','${document}',1,'geometry')`);
  }
  before = { visibility: await visibility(), writes: await writes() };
  await db.exec(readFileSync(`supabase/migrations/${MIGRATION}`, "utf8"));
}, 120000);
afterAll(async () => { await db?.close(); });

describe("Satisfação: escopo de leitura por unidade", { concurrent: false }, () => {
  it("mantém as linhas visíveis e in_scope de cada ator, iguais às anteriores à migration", async () => {
    const after = await visibility();
    expect(after).toEqual(before.visibility);
    const count = (name: string) => (after[name] as { researches: string[] }).researches.length;
    expect(Object.keys(ACTORS).filter(name => count(name) > 0)).toEqual(ALLOWED);
    for (const table of ["batches", "documents", "pages"])
      expect((after.managerA as Record<string, string[]>)[table], table).toHaveLength(1);
    expect([count("admin"), count("globalViewer"), count("managerA"), count("viewerA"), count("managerB")]).toEqual([4, 4, 2, 2, 2]);
  });

  it("mantém o resultado de leituras e escritas pelas RPCs, inclusive entre unidades", async () => {
    const after = await writes();
    expect(after).toEqual(before.writes);
    for (const name of Object.keys(ACTORS).filter(n => !ALLOWED.includes(n)))
      expect(after[name].split(",").slice(1).filter((_, i) => i % 6 !== 5), name).not.toContain("ok");
    expect(after.managerA.split(",").slice(7)).toEqual(["42501", "42501", "42501", "42501", "42501"]);
    expect(after.viewerA.split(",").slice(1, 6)).toEqual(["42501", "42501", "42501", "42501", "42501"]);
  });

  it("lê pela política exatamente o que in_scope considera legível", async () => {
    for (const name of Object.keys(ACTORS)) {
      await asExecutor(name);
      const visible = await rows<{ id: string }>("select id from satisfaction.researches order by id");
      const ids = researches.map(r => `('${r.id}'::uuid)`).join(",");
      const scoped = await rows<{ id: string }>(
        `select id from (values ${ids}) v(id) where satisfaction.in_scope('satisfaction.research.read', id) order by id`);
      expect(scoped, name).toEqual(visible);
    }
    await db.exec("reset role");
  });

  it("revoga o acesso já na operação seguinte, com papel, permissão, perfil ou sessão", async () => {
    const n = ACTORS.managerA.n, a = researches.find(r => r.unit === A)!;
    const revocations = [
      `update core.user_role_assignments set active = false where user_id = '${uid(n)}'`,
      `update core.roles set active = false where key = 'satisfaction_manager'`,
      `update core.permissions set active = false where key = 'satisfaction.research.read'`,
      `update core.profiles set active = false where id = '${uid(n)}'`,
      `delete from private.identity_admissions where user_id = '${uid(n)}'`,
      `update private.identity_credentials set generation = 2 where user_id = '${uid(n)}'`,
    ];
    for (const revoke of revocations) await discarded(async () => {
      await login("managerA");
      expect(await rows("select id from public.sat04_researches()")).toHaveLength(2);
      await db.exec("reset role; " + revoke);
      await login("managerA");
      expect(await code("select public.sat04_researches()"), revoke).toBe("ok");
      expect(await rows("select id from public.sat04_researches()"), revoke).toHaveLength(0);
      expect(await code(`select public.sat04_create_manual('${a.id}','${answers()}','c')`), revoke).toBe("42501");
    });
  });

  it("sem identidade habilitada nega conta gerenciada, como antes", async () => {
    await discarded(async () => {
      await db.exec("update private.identity_settings set enabled = false");
      await asExecutor("managerA");
      expect(await rows("select id from satisfaction.researches")).toHaveLength(0);
      expect(await rows(`select satisfaction.in_scope('satisfaction.research.read', '${researches[0].id}') ok`))
        .toEqual([{ ok: false }]);
    });
  });

  it("não expõe funções nem tabelas a anon, authenticated ou service_role", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      await db.exec(`reset role; set role ${role}`);
      expect(await code("select satisfaction.authorized_units('satisfaction.research.read')"), role).toBe("42501");
      expect(await code(`select satisfaction.in_scope('satisfaction.research.read','${researches[0].id}')`), role).toBe("42501");
      expect(await code("select satisfaction.allowed('satisfaction.research.read', null)"), role).toBe("42501");
      expect(await code("select id from satisfaction.researches"), role).toBe("42501");
      await db.exec("reset role");
      expect(await rows(`select f.oid::regprocedure::text from pg_proc f where f.oid in (
          'satisfaction.authorized_units(text)'::regprocedure, 'satisfaction.in_scope(text,uuid)'::regprocedure)
        and (has_function_privilege('${role}', f.oid, 'execute') or f.proacl is null
          or exists (select from aclexplode(f.proacl) x where x.grantee = 0))`), role).toEqual([]);
    }
  });

  it("usa proprietário sem privilégio administrativo e não amplia o executor", async () => {
    await db.exec("reset role");
    expect(await rows(`select p.prosecdef, p.proconfig, r.rolname, r.rolcanlogin or r.rolinherit or r.rolsuper
        or r.rolbypassrls or r.rolcreaterole or r.rolcreatedb as privileged
      from pg_proc p join pg_roles r on r.oid = p.proowner where p.oid in (
        'satisfaction.authorized_units(text)'::regprocedure, 'satisfaction.in_scope(text,uuid)'::regprocedure)`))
      .toEqual(Array(2).fill({ prosecdef: true, proconfig: ['search_path=""'], rolname: "satisfaction_scope_executor", privileged: false }));
    expect(await rows(`select has_any_column_privilege('satisfaction_domain_executor','core.units','select,update') units,
        has_schema_privilege('satisfaction_domain_executor','core','usage') core,
        has_schema_privilege('satisfaction_scope_executor','satisfaction','create') creates,
        has_column_privilege('satisfaction_scope_executor','core.units','name','select') unit_name,
        has_column_privilege('satisfaction_scope_executor','satisfaction.researches','name','select') research_name,
        has_table_privilege('satisfaction_scope_executor','satisfaction.researches','insert,update,delete') writes`))
      .toEqual([{ units: false, core: false, creates: false, unit_name: false, research_name: false, writes: false }]);
  });

  it("não multiplica as chamadas de allowed pelo número de pesquisas", async () => {
    const { form, id } = researches[0];
    // Na PGlite o contador da transação conserva pendências anteriores: vale a diferença.
    const total = async () => Number((await rows<{ c: number }>(`select coalesce(sum(calls),0) c
      from pg_stat_xact_user_functions where schemaname = 'satisfaction' and funcname = 'allowed'`))[0].c);
    const calls = async (sql: string) => discarded(async () => {
      await db.exec("set local track_functions = 'all'");
      const start = await total();
      await login("admin");
      await db.query(sql);
      await db.exec("reset role");
      return await total() - start;
    });
    const statements = [
      `select public.sat04_form('${form}')`,
      `select * from public.sat04_forms(p_research => '${id}')`,
      `select public.sat04_dashboard(p_research => '${id}')`,
      "select * from public.sat06_overview()",
      `select public.sat04_create_manual('${id}','${answers()}','c')`,
    ];
    const few = [];
    for (const sql of statements) few.push(await calls(sql));
    await seed(24);
    const many = [];
    for (const sql of statements) many.push(await calls(sql));
    expect(many).toEqual(few);
    expect(Math.min(...few)).toBeGreaterThan(0);
  }, 60000);
});

it("preserva a autorização e a chave canônica dos recortes ao localizar por UUID", async () => {
  const key = "abcdefab-1234-4000-8000-0123456789ab";
  const png = key + ".png";
  const other = uid(5100) + ".png";
  const technical = ACTORS.technical.n;
  // Reproduz o gate de infraestrutura somente nesta instância em memória.
  await db.exec(`reset role;
    revoke execute on function pg_catalog.lo_create(oid), pg_catalog.lo_creat(integer),
      pg_catalog.lo_from_bytea(oid,bytea), pg_catalog.pg_logical_emit_message(boolean,text,text,boolean),
      pg_catalog.pg_logical_emit_message(boolean,text,bytea,boolean) from public;
    update satisfaction_control.settings set enabled=true;
    insert into satisfaction_control.consumers(user_id,sql_role,role_oid,unit_id)
      values ('${uid(technical)}','satisfaction_consumer_test',12345,'${A}')`);
  // As duas primeiras pesquisas têm documentos sintéticos nas unidades A e B.
  for (const i of [0, 1]) {
    await db.exec(`insert into satisfaction_control.jobs(id,research_id,batch_id,document_id,accepted_by,permission_key,state)
      values ('${uid(3100 + i)}','${researches[i].id}','${uid(3001 + i)}','${uid(4001 + i)}','${uid(ACTORS.admin.n)}','satisfaction.document.ingest','complete');
      insert into satisfaction_control.attempts(id,job_id,ordinal,consumer_id,role_oid,session_id,generation,job_version,fence,expires_at,state)
      values ('${uid(3200 + i)}','${uid(3100 + i)}',1,'${uid(technical)}',12345,'${sid(technical)}',1,1,1,now(),'complete');
      insert into satisfaction_control.evidence(id,attempt_id,document_id,page_number,algorithm,kind,bytes,sha256,object_id,object_version,verified_at)
      values ('${i ? uid(5100) : key}','${uid(3200 + i)}','${uid(4001 + i)}',1,'test','comment',1,decode(repeat('00',32),'hex'),gen_random_uuid(),'1',now())`);
  }
  await db.exec(`insert into storage.objects(bucket_id,name) values ('satisfaction-evidence','${png}');
    set storage.operation='storage.object.get_authenticated'`);
  const read = async (actor: string, name: string | null = png, bucket: string | null = "satisfaction-evidence") => {
    await login(actor);
    await db.exec("reset role; set role satisfaction_storage_executor");
    return (await db.query<{ ok: boolean | null }>(
      "select satisfaction_control.published_object_read($1,$2) ok", [bucket, name])).rows[0].ok;
  };
  const check = async () => {
    for (const actor of Object.keys(ACTORS)) {
      expect(await read(actor), actor).toBe(["admin", "managerA", "viewerA", "globalViewer"].includes(actor));
    }
    expect(await read("managerB", other)).toBe(true);
    expect(await read("managerA", png, null)).toBeNull();
    for (const invalid of [other, uid(9999) + ".png", key.toUpperCase() + ".png", png.replaceAll("-", ""),
      key + ".jpg", key + ".PNG", "/" + png, png + "/a", " " + png, png + " ", png + "x", png + "\n",
      "", null, "x.png", "g" + png.slice(1), "z".repeat(36) + ".png"]) {
      expect(await read("managerA", invalid), String(invalid)).toBe(false);
    }
    for (const change of [
      `update core.units set active=false where id='${A}'`,
      `update private.identity_credentials set generation=2 where user_id='${uid(ACTORS.managerA.n)}'`,
      `update satisfaction_control.evidence set verified_at=null,object_version=null,object_id=null where id='${key}'`,
      `update satisfaction_control.attempts set state='failed' where id='${uid(3200)}'`,
    ]) await discarded(async () => {
      await db.exec(change);
      expect(await read("managerA"), change).toBe(false);
    });
    await discarded(async () => {
      await login("managerA");
      const rpc = `select object_key from public.sat06_evidence('${researches[0].id}','${uid(4001)}',1)`;
      const get = `select name from storage.objects where bucket_id='satisfaction-evidence' and name='${png}'`;
      expect(await rows(rpc)).toEqual([{ object_key: png }]);
      expect(await rows(get)).toEqual([{ name: png }]);
      await db.exec(`reset role; update core.user_role_assignments set active=false where user_id='${uid(ACTORS.managerA.n)}'`);
      await login("managerA");
      expect(await rows(get)).toEqual([]);
      expect(await rows(rpc)).toEqual([]);
    });
    await db.exec("reset role");
    return rows("select to_jsonb(p)-'prosrc' metadata from pg_proc p where oid='satisfaction_control.published_object_read(text,text)'::regprocedure");
  };
  const original = await check();
  await db.exec(readFileSync("supabase/migrations/20261231124500_sat_evidence_uuid_lookup.sql", "utf8"));
  expect(await check()).toEqual(original);
}, 60000);

describe("C1 · filas operacionais", { concurrent: false }, () => {
  const doc = uid(4001), batch = uid(3001), selected = uid(6032);
  const research = () => researches[0].id;
  type Item = { form_id: string; form_number: number; form_count: number; position: number | null;
    indicator?: string; state: string | null; version: number; reason_code?: string; reviewed?: boolean };
  type Queue = { items: Item[]; total: number; more: boolean; offset: number;
    totals: Record<string, number>; selected: Item | null };
  const queue = async (kind: "vote" | "comment", args = "", id = research()) =>
    (await rows<{ q: Queue }>(`select public.sat06_${kind}_queue('${id}'${args ? ", " + args : ""}) q`))[0].q;
  const focus = `p_selected=>'${selected}'`;
  const voteFocus = focus + ",p_indicator=>'sabor'";

  beforeAll(async () => {
    await db.exec("reset role");
    const previous = await visibility();
    await db.exec(readFileSync("supabase/migrations/20261231160000_sat06_queues.sql", "utf8"));
    expect(await visibility()).toEqual(previous);
    await db.exec(`begin;
      insert into satisfaction.pages(research_id,batch_id,document_id,page_number,status,comment_possible)
        select '${research()}','${batch}','${doc}',n,'recognized',true from generate_series(2,34) n;
      insert into satisfaction.forms(id,research_id,batch_id,document_id,page_number,created_by)
        select ('00000000-0000-4000-8000-'||lpad((6000+n)::text,12,'0'))::uuid,
          '${research()}','${batch}','${doc}',n,null from generate_series(2,34) n;
      insert into satisfaction.answers(form_id,research_id,indicator,state)
        select f.id,f.research_id,i.code,'pending' from satisfaction.forms f cross join satisfaction.indicators i
        where f.document_id='${doc}' and i.model='modelo_01';
      insert into satisfaction.page_attempts(document_id,page_number,attempt,status,algorithm_version)
        select '${doc}',32,n,'recognized','teste' from generate_series(1,2) n;
      insert into satisfaction.answer_readings(form_id,indicator,document_id,page_number,attempt,automatic_state,rule,reason_code)
        values ('${selected}','sabor','${doc}',32,1,'blank',null,'anterior'),
          ('${selected}','sabor','${doc}',32,2,'pending','best_marked_option_v1','atual');
      commit;`);
  }, 90000);

  it("não distingue pesquisa alheia de inexistente por itens, posição, seleção ou totais", async () => {
    await login("managerA");
    const empty = async () => [await queue("vote", voteFocus), await queue("comment", focus)];
    const unknown = [await queue("vote", voteFocus, uid(9999)), await queue("comment", focus, uid(9999))];
    for (const actor of Object.keys(ACTORS)) {
      await login(actor);
      const pair = await empty();
      if (["admin","managerA","viewerA","globalViewer"].includes(actor)) {
        expect(pair.map(q => q.total), actor).toEqual([264,34]);
        expect(pair.every(q => q.selected?.form_id === selected)).toBe(true);
        expect(await queue("comment", focus, researches[2].id)).toMatchObject({ total: 1, selected: null });
      } else expect(pair, actor).toEqual(unknown);
    }
    // SAT-06 mantém a leitura histórica. O acesso aos PNGs tem outra política, testada acima.
    await discarded(async () => {
      await db.exec(`update core.units set active=false where id='${A}'`);
      await login("viewerA");
      expect(await rows(`select id from public.sat04_forms(p_research=>'${research()}')`)).toHaveLength(34);
      expect((await empty()).map(q => q.total)).toEqual([264,34]);
      await login("managerB");
      expect(await empty()).toEqual(unknown);
    });
    for (const change of [
      `update private.identity_credentials set generation=2 where user_id='${uid(2)}'`,
      `update core.permissions set active=false where key='satisfaction.research.read'`,
      `delete from private.identity_admissions where user_id='${uid(2)}'`,
    ]) await discarded(async () => {
      await db.exec(change);
      await login("managerA");
      expect(await empty(), change).toEqual(unknown);
    });
    await db.exec("reset role");
    expect(await rows(`select proname from pg_proc where proname in ('sat06_vote_queue','sat06_comment_queue')
      and prosecdef and provolatile='s' and proowner='satisfaction_domain_executor'::regrole
      and 'search_path=""'=any(proconfig) and has_function_privilege('authenticated',oid,'execute')
      and not has_function_privilege('anon',oid,'execute') and not has_function_privilege('service_role',oid,'execute')`))
      .toHaveLength(2);
  }, 60000);

  it("reproduz a ordem de sat04_forms e sat04_form, numeração, limites e totais", async () => {
    await login("viewerA");
    const forms = await rows<{ id: string; detail: { answers: { indicator: string }[]; origin: string } }>(
      `select id, public.sat04_form(id) detail from public.sat04_forms(p_research=>'${research()}') order by id`);
    const votes = forms.flatMap(({ id, detail }, index) => detail.origin === "manual" ? [] :
      detail.answers.map(a => [id,a.indicator,index+1]));
    for (const kind of ["vote","comment"] as const) {
      const expected = kind === "vote" ? votes : forms.map(({ id }, index) => [id,undefined,index+1]);
      for (const offset of [-1,30,Math.floor(expected.length/30)*30,2147483647]) {
        const q = await queue(kind,`p_offset=>${offset}`);
        const start = Math.max(0,offset);
        expect(q.offset).toBe(start);
        expect(q.total).toBe(expected.length);
        expect(q.items.map(i => [i.form_id,i.indicator,i.form_number])).toEqual(expected.slice(start,start+30));
        expect(q.items.every((i,j) => i.position === start+j && i.form_count === 34)).toBe(true);
        expect(q.more).toBe(start+30 < expected.length);
      }
      for (const args of [`p_document=>'${uid(4002)}'`,`p_batch=>'${uid(3002)}'`, "p_page=>100"])
        expect((await queue(kind,args)).total).toBe(0);
    }
    expect(await queue("vote",`p_view=>'multiple',p_reason=>'atual',p_document=>'${doc}',p_page=>32`))
      .toMatchObject({ total: 1, totals: { pending: 8, reviewed: 0, multiple: 1 }, items: [{ indicator: "sabor", attempt: 2 }] });
    expect((await queue("vote","p_reason=>'anterior'")).total).toBe(0);
    expect(await queue("comment","p_state=>'transcribed'")).toMatchObject({ total: 1,
      totals: { pending: 33, transcribed: 1, dismissed: 0, detected: 33 } });
    expect((await queue("comment","p_origin=>'manual'")).total).toBe(1);
    expect((await queue("comment","p_lookup=>true,p_file=>'tico.',p_page=>32")).total).toBe(1);
    expect((await queue("comment","p_lookup=>true,p_file=>'TICO%'")).total).toBe(0);
    expect((await queue("vote",`p_form=>'${selected}',p_view=>'all'`)).total).toBe(8);
  }, 60000);

  it("reposiciona após publicação e retém a seleção após revisão de outro operador", () => discarded(async () => {
    await login("viewerA");
    const pending = focus + ",p_state=>'pending'";
    expect(await queue("comment",pending)).toMatchObject({ offset: 30, selected: { position: 30 } });
    await db.exec(`reset role; update satisfaction.pages set disposition='reference'
      where document_id='${doc}' and page_number=2`);
    await login("viewerA");
    expect(await queue("comment",pending)).toMatchObject({ total: 32, offset: 0, selected: { position: 29 } });
    await db.exec(`reset role; update satisfaction.pages set disposition=null where document_id='${doc}' and page_number=2`);
    await login("managerA");
    await db.query(`select public.sat04_review_answer('${selected}','sabor',1,'blank',null,'revisão')`);
    await db.query(`select public.sat04_review_comment('${selected}',0,'dismissed',null)`);
    await login("viewerA");
    expect(await queue("vote",voteFocus+",p_state=>'pending'")).toMatchObject({
      total: 263, selected: { position: null, reviewed: true, state: "blank", version: 2 } });
    expect((await queue("vote",voteFocus)).total).toBe(264);
    expect((await queue("vote","p_view=>'reviewed'")).total).toBe(1);
    expect(await queue("comment",pending)).toMatchObject({ total: 32, totals: { dismissed: 1 },
      selected: { position: null, state: "dismissed", version: 1 } });
    await db.exec(`reset role; update satisfaction.batches set status='processing' where id='${batch}'`);
    await login("viewerA");
    expect(await queue("vote",voteFocus)).toMatchObject({ total: 0, selected: null });
    expect(await queue("comment",pending)).toMatchObject({ total: 0, selected: null, totals: { dismissed: 1 } });
  }), 30000);
});
