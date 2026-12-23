import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function python(body: string) {
  const code = `import sys, subprocess\nsys.path.insert(0, ${JSON.stringify(resolve("infra/local"))})\nfrom ci_timing import end, group, step\n${body}`;
  return spawnSync("python3", ["-B", "-c", code], { encoding: "utf8" });
}
const events = (output: string) => output.replace(/dur=\d+\.\d\ds/g, "dur=N").trim().split("\n");
const read = (name: string) => readFileSync(resolve("infra/local", name), "utf8");

describe.runIf(process.platform === "linux")("tempos do ensaio de identidade", () => {
  it("separa grupos de etapas sequenciais, sem sobreposição", () => {
    const { status, stdout } = python(`
with group("a"):
    step("um")
    with group("b"):
        step("dois")
    step("tres")`);
    expect(status).toBe(0);
    expect(events(stdout)).toEqual([
      "[tempo] grupo=a inicio",
      "[tempo] etapa=a.um inicio", "[tempo] etapa=a.um fim status=ok dur=N",
      "[tempo] grupo=a.b inicio",
      "[tempo] etapa=a.b.dois inicio", "[tempo] etapa=a.b.dois fim status=ok dur=N",
      "[tempo] grupo=a.b fim status=ok dur=N",
      "[tempo] etapa=a.tres inicio", "[tempo] etapa=a.tres fim status=ok dur=N",
      "[tempo] grupo=a fim status=ok dur=N",
    ]);
  });

  it.each([
    ["SystemExit", "raise SystemExit('segredo-sintetico')", 1],
    ["CalledProcessError", "subprocess.run(['sh', '-c', 'exit 7'], check=True)", 1],
  ])("preserva %s, marca a falha e mede o descarte como etapa própria", (name, failure, code) => {
    const result = python(`
@group("a")
def main():
    step("prova")
    try:
        ${failure}
    finally:
        step("descarte")
        end()
main()`);
    expect(result.status).toBe(code);
    expect(result.stderr).toContain(name === "SystemExit" ? "segredo-sintetico" : "exit status 7");
    expect(events(result.stdout)).toEqual([
      "[tempo] grupo=a inicio",
      "[tempo] etapa=a.prova inicio", "[tempo] etapa=a.prova fim status=falha dur=N",
      "[tempo] etapa=a.descarte inicio", "[tempo] etapa=a.descarte fim status=ok dur=N",
      "[tempo] grupo=a fim status=falha dur=N",
    ]);
    // A mensagem do erro segue o caminho original e não entra nas medições.
    expect(result.stdout).not.toContain("segredo");
  });

  it("emite o início sem esperar o fim e antes da saída dos subprocessos", () => {
    const { stdout } = python(`
with group("a"):
    step("filho")
    subprocess.run(["echo", "saida-do-filho"], check=True)`);
    expect(stdout.indexOf("etapa=a.filho inicio")).toBeLessThan(stdout.indexOf("saida-do-filho"));
    expect(stdout.indexOf("saida-do-filho")).toBeLessThan(stdout.indexOf("etapa=a.filho fim"));
  });
});

it("usa somente rótulos fixos e não muda o que o notebook instala", () => {
  const sources = ["rehearse-identity.py", "rehearse-sat05-network.py", "sat05_runtime_proof.py", "sat06_browser_fixtures.py"].map(read);
  const labels = sources.flatMap(source => [...source.matchAll(/\b(?:step|group)\((.+)\)\s*:?$/gm)].map(match => match[1]));
  expect(labels.length).toBeGreaterThan(20);
  for (const label of labels) expect(label).toMatch(/^"[a-z0-9-]+"$|^"prova-" \+ suite\.removesuffix\("\.mjs"\)$/);
  // O notebook copia sat05_runtime_proof.py sem o ci_timing.py.
  expect(read("sat05_runtime_proof.py")).not.toMatch(/^(from|import) ci_timing/m);
});
