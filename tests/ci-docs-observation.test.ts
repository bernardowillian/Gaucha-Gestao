import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { classify } from "../scripts/ci/observe-docs.mjs";

const roadmap = "docs/modules/satisfaction/ROADMAP.md";
const validation = "docs/modules/satisfaction/VALIDATION.md";
let root: string;
let base: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
function write(path: string, text = "alterado") {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
function commit() {
  git("add", "-A");
  git("commit", "-qm", "docs: apenas documentação");
  return git("rev-parse", "HEAD");
}
const observe = () => classify("pull_request", base, commit(), root);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ci03a-"));
  git("init", "-q");
  git("config", "user.name", "CI-03A");
  git("config", "user.email", "ci03a@example.test");
  git("config", "commit.gpgsign", "false");
  git("config", "core.filemode", "true");
  for (const file of [roadmap, validation, "docs/modules/abc/OPERATOR_GUIDE_V1.md",
    "docs/modules/audit/OPERATOR_GUIDE_V1.md", "app.ts", "docs/modules/sales/VEN03_LOCAL_VALIDATION.md"]) write(file, "original");
  base = commit();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("aceita edições acumuladas dos quatro documentos revisados", () => {
  write(roadmap);
  commit();
  write(validation);
  write("docs/modules/abc/OPERATOR_GUIDE_V1.md");
  write("docs/modules/audit/OPERATOR_GUIDE_V1.md");
  expect(observe()).toMatch(/^Candidata documental.*\(4\)$/);
});

it("usa o ancestral comum quando a base avança com código", () => {
  write("app.ts");
  const advanced = commit();
  git("checkout", "-q", "--detach", base);
  write(roadmap);
  expect(classify("pull_request", advanced, commit(), root)).toMatch(/^Candidata documental/);
});

it("mantém código anterior no diff mesmo com último commit documental", () => {
  write("app.ts");
  commit();
  write(roadmap);
  expect(observe()).toMatch(/^Completa/);
});

it.each([
  "docs/novo.md", "docs/modules/satisfaction/CONTRACT.md", "docs/modules/sales/VEN03_LOCAL_VALIDATION.md",
  "docs/reference/checklist.json", ".github/workflows/validate.yml", "scripts/verify-docs.mjs",
  "supabase/migrations/nova.sql", "docs/nome\ninesperado.md",
])("recusa diff misto com %s", path => {
  write(roadmap);
  write(path);
  expect(observe()).toMatch(/^Completa/);
});

it.each([
  ["exclusão", () => rmSync(join(root, roadmap))],
  ["renomeação", () => renameSync(join(root, roadmap), join(root, "outro.md"))],
  ["executável", () => chmodSync(join(root, roadmap), 0o755)],
  ["link simbólico", () => { rmSync(join(root, roadmap)); symlinkSync("VALIDATION.md", join(root, roadmap)); }],
  ["binário", () => write(roadmap, "a\0b")],
])("recusa %s", (_, change) => {
  change();
  expect(observe()).toMatch(/^Completa/);
});

it("mantém execução completa em push, diff vazio, SHA inválido ou objeto ausente", () => {
  write(roadmap);
  const head = commit();
  expect(classify("push", base, head, root)).toMatch(/^Completa/);
  for (const ref of [head, "", "--help", "f".repeat(40)]) {
    expect(classify("pull_request", ref, head, root)).toMatch(/^Completa/);
  }
});

it("recusa histórico raso mesmo com o diff disponível", () => {
  write(roadmap);
  const head = commit();
  write(".git/shallow", base + "\n");
  expect(classify("pull_request", base, head, root)).toContain("histórico incompleto");
});

it("registra a justificativa no resumo sem expor caminhos do diff", () => {
  write(roadmap);
  const summary = join(root, "summary");
  const run = () => execFileSync(process.execPath, [resolve("scripts/ci/observe-docs.mjs")], {
    cwd: root,
    env: { ...process.env, GITHUB_EVENT_NAME: "pull_request", PR_BASE: base,
      PR_HEAD: commit(), GITHUB_STEP_SUMMARY: summary },
  });
  run();
  write("app.ts");
  run();
  const result = readFileSync(summary, "utf8");
  expect(result).toContain("Candidata documental");
  expect(result).toContain("Completa — caminho fora da lista documental");
  expect(result).toContain("Validação integral mantida nos 11 jobs");
  expect(result).not.toContain("app.ts");
});
