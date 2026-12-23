import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = resolve("scripts/ci/prepare-parallel.sh");
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "ci04a-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

function start(first: string, second: string, env: NodeJS.ProcessEnv = {}, path = script) {
  const child = spawn("bash", [path, "playwright", first, "supabase", second], {
    cwd: root, env: { ...process.env, GITHUB_ACTIONS: "", ...env },
  });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  const done = new Promise<{ code: number | null; output: string }>(done =>
    child.on("close", code => done({ code, output })));
  return { child, done };
}
const file = (name: string) => join(root, name);
async function until(condition: () => boolean) {
  for (let attempt = 0; attempt < 200 && !condition(); attempt++) await new Promise(r => setTimeout(r, 25));
  expect(condition()).toBe(true);
}
// Zumbis aguardando coleta não contam como processos em execução.
function running(pidFile: string) {
  try {
    const stat = readFileSync(`/proc/${readFileSync(file(pidFile), "utf8").trim()}/stat`, "utf8");
    return !stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z");
  } catch { return false; }
}

describe.runIf(process.platform === "linux")("preparação paralela da CI", () => {
  it("sobrepõe as duas preparações, identifica os logs e registra as durações", async () => {
    // Cada lado só termina depois que o outro começa: trava se forem sequenciais.
    const meet = (mine: string, other: string) => `touch ${mine}; until [ -e ${other} ]; do sleep 0.02; done; echo ok`;
    const { code, output } = await start(meet("a", "b"), meet("b", "a")).done;
    expect(code).toBe(0);
    expect(output).toContain("[playwright] ok");
    expect(output).toContain("[supabase] ok");
    expect(output).toMatch(/\[playwright\] fim: código 0, \d+s/);
    expect(output).toMatch(/\[supabase\] fim: código 0, \d+s/);
    expect(output).toMatch(/Preparação total: \d+s/);
  });

  it.each([
    ["do Playwright", 3, 0],
    ["do Supabase", 0, 4],
    ["simultânea", 3, 4],
  ])("falha %s: aguarda ambas e retorna erro", async (_, first, second) => {
    const { code, output } = await start(`exit ${first}`, `sleep 0.3; touch terminou; exit ${second}`).done;
    expect(code).toBe(1);
    expect(existsSync(file("terminou"))).toBe(true);
    for (const [label, status] of [["playwright", first], ["supabase", second]] as const) {
      expect(output.includes(`Falhou: ${label} (código ${status})`)).toBe(status !== 0);
    }
  });

  it("encerra descendentes deixados por uma preparação que falhou", async () => {
    const { code } = await start("sleep 30 >/dev/null 2>&1 & echo $! > orfao; exit 1", "true").done;
    expect(code).toBe(1);
    await until(() => !running("orfao"));
  });

  it.each([
    ["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129],
  ] as const)("em %s encerra filhos e netos, inclusive quem ignora TERM", async (signal, expected) => {
    const tree = (name: string) => `bash -c 'trap "" TERM; echo $$ > ${name}; while :; do sleep 0.1; done' & wait`;
    const { child, done } = start(tree("neto1"), tree("neto2"));
    await until(() => ["neto1", "neto2"].every(name => existsSync(file(name)) && readFileSync(file(name), "utf8").endsWith("\n")));
    child.kill(signal);
    expect((await done).code).toBe(expected);
    await until(() => !running("neto1") && !running("neto2"));
  }, 15000);

  it.each(["playwright", "supabase"])("sinal antes de registrar o PGID de %s não deixa o processo vivo", async label => {
    // Cópia com o sinal injetado entre o `&` e o registro, para tornar a janela determinística.
    const anchor = '  labels+=("$1")\n';
    const source = readFileSync(script, "utf8").replaceAll("\r\n", "\n");
    expect(source.split(anchor)).toHaveLength(2);
    const injected = `  if [[ $1 == ${label} ]]; then until [[ -s $1 ]]; do sleep 0.02; done; kill -TERM $$; fi\n`;
    writeFileSync(file("injetado.sh"), source.replace(anchor, () => injected + anchor));
    const command = (name: string) => `echo $$ > ${name}; exec sleep 30`;
    const { code } = await start(command("playwright"), command("supabase"), {}, file("injetado.sh")).done;
    expect(code).toBe(143);
    await until(() => !running("playwright") && !running("supabase"));
    // No primeiro caso o sinal chega antes de a segunda preparação existir.
    expect(existsSync(file("supabase"))).toBe(label === "supabase");
  }, 15000);

  it("no runner do GitHub encerra os grupos pelo kill externo via sudo", async () => {
    // Substituto de sudo sem privilégios: registra o uso e executa o kill do sistema.
    writeFileSync(file("sudo"), '#!/bin/sh\nprintf "%s\\n" "$*" >> sudo.log\nshift\nexec env "$@"\n');
    chmodSync(file("sudo"), 0o755);
    const { child, done } = start("echo $$ > p1; sleep 30", "echo $$ > p2; sleep 30",
      { GITHUB_ACTIONS: "true", PATH: `${root}:${process.env.PATH}` });
    await until(() => ["p1", "p2"].every(name => existsSync(file(name)) && readFileSync(file(name), "utf8").endsWith("\n")));
    child.kill("SIGINT");
    expect((await done).code).toBe(130);
    await until(() => !running("p1") && !running("p2"));
    expect(readFileSync(file("sudo.log"), "utf8")).toContain("-n kill -s TERM -- -");
  });

  it("omite chaves dos logs", async () => {
    const secrets = ["sb_secret_abc123DEF", "eyJhbGci.eyJyb2xl.c2ln", "0123456789abcdef".repeat(4)];
    const { output } = await start(`echo ${secrets.join(" ")}`, "echo postgresql://postgres:senha@127.0.0.1/db").done;
    for (const secret of [...secrets, ":senha@"]) expect(output).not.toContain(secret);
  });
});

it("mantém a barreira, os 14 scripts em ordem e o descarte no workflow", () => {
  const workflow = readFileSync(resolve(".github/workflows/validate.yml"), "utf8").replaceAll("\r\n", "\n");
  const job = workflow.slice(workflow.indexOf("  action-plans-integration:"));
  const prepare = job.indexOf("exec bash scripts/ci/prepare-parallel.sh");
  const suites = [...job.matchAll(/- run: node tests\/integration\/([\w-]+)\.mjs/g)];
  expect(suites.map(match => match[1])).toEqual([
    "action-plans", "action-plans-delegation", "evidence", "reporting", "audit", "audit-evidence",
    "audit-delete", "unit-cover", "abc", "core-references", "core-security-matrix", "sales-export",
    "announcements-security", "admin",
  ]);
  expect(prepare).toBeGreaterThan(0);
  expect(prepare).toBeLessThan(suites[0].index);
  // Sem `if`/`continue-on-error` antes do descarte, a falha da preparação pula as integrações.
  expect(job.slice(0, job.indexOf("- if: always()"))).not.toMatch(/continue-on-error|\bif:/);
  expect(job).toContain("- if: always()\n        run: npx --yes supabase@2.117.0 stop --no-backup");
});
