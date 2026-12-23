import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const eligible = new Set([
  "docs/modules/abc/OPERATOR_GUIDE_V1.md",
  "docs/modules/audit/OPERATOR_GUIDE_V1.md",
  "docs/modules/satisfaction/ROADMAP.md",
  "docs/modules/satisfaction/VALIDATION.md",
]);

const full = reason => `Completa — ${reason}`;

export function classify(event, base, head, cwd = process.cwd()) {
  if (event !== "pull_request") return full("evento fora de PR");
  if (![base, head].every(sha => typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha))) {
    return full("referências da PR incompletas");
  }

  const git = (...args) => execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000,
  });
  try {
    if (git("rev-parse", "--is-shallow-repository").trim() !== "false") {
      return full("histórico incompleto");
    }
    const ancestor = git("merge-base", "--all", base, head).trim();
    if (!/^[a-f0-9]{40}$/.test(ancestor)) return full("base comum ambígua");

    // Sem detecção de renomes, toda movimentação inclui uma exclusão.
    const raw = git("diff", "--raw", "--no-abbrev", "--no-renames", "-z", ancestor, head, "--");
    if (!raw || !raw.endsWith("\0")) return full("diff vazio ou incompleto");
    const fields = raw.slice(0, -1).split("\0");
    for (let i = 0; i < fields.length; i += 2) {
      if (!/^:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M$/.test(fields[i])) {
        return full("operação ou modo de arquivo fora da lista permitida");
      }
      if (!eligible.has(fields[i + 1])) return full("caminho fora da lista documental");
    }
    const stats = git("diff", "--numstat", "--no-renames", ancestor, head, "--").trimEnd().split("\n");
    if (stats.length !== fields.length / 2 || stats.some(line => !/^\d+\t\d+\t/.test(line))) {
      return full("conteúdo binário ou estatísticas incompletas");
    }
    return `Candidata documental — somente edições de texto nos caminhos permitidos (${stats.length})`;
  } catch {
    return full("não foi possível conferir o diff acumulado");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { GITHUB_EVENT_NAME, PR_BASE, PR_HEAD, GITHUB_STEP_SUMMARY } = process.env;
  const result = classify(GITHUB_EVENT_NAME, PR_BASE, PR_HEAD);
  const summary = `### CI-03A · Observação documental\n\n${result}. Validação integral mantida nos 11 jobs.\n`;
  console.log(summary);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, summary);
}
