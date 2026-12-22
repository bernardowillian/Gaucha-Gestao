import type { AccessGrant } from "../../core/auth/permissions";
import { options, type Counts } from "./votes";
import type { CountGroup } from "./api";

export const indicators = [
  ["pratos_dia", "Satisfação com os pratos do dia (proteínas e guarnições)"],
  ["apresentacao", "Apresentação visual dos pratos"],
  ["temperatura", "Temperatura dos alimentos"],
  ["cheiro", "Cheiro das preparações"],
  ["sabor", "Sabor das preparações"],
  ["higiene_alimentos", "Higiene dos alimentos"],
  ["atendimento", "Atendimento da equipe"],
  ["higiene_utensilios", "Higiene de utensílios"],
] as const;

export const indicatorLabel = (code: string) => indicators.find(([key]) => key === code)?.[1] ?? code;
export const voteLabel = (code: string | null) => options.find(([key]) => key === code)?.[1] ?? "—";

const labels: Record<string, string> = {
  valid: "Válida", blank: "Em branco", pending: "Pendente", invalid: "Inválida", excluded: "Excluída",
  queued: "Na fila", leased: "Em processamento", processing: "Em processamento",
  complete: "Processado", completed: "Processado", failed: "Falhou", suspended: "Suspenso",
  cancelled: "Cancelado", recognized: "Reconhecida", geometry: "Geometria rejeitada",
  recovered: "Recuperada", rescan: "Nova leitura", reference: "Referência", disregarded: "Desconsiderada",
  imported: "Digitalizado", manual: "Manual", transcribed: "Transcrito", dismissed: "Sem comentário",
  removed: "Removido", create: "Criação", edit: "Edição", close: "Conclusão", reopen: "Reabertura",
  finalize: "Conferência finalizada", save: "Recuperação salva", undo: "Recuperação desfeita",
  disregard: "Página desconsiderada", restore: "Página restaurada", retry: "Retomada", cancel: "Cancelamento",
};

export const stateLabel = (state: string | null | undefined) => state ? labels[state] ?? state : "—";

export function summarize(groups: CountGroup[]): Counts {
  const states = { valid: 0, blank: 0, pending: 0, invalid: 0, excluded: 0 };
  const distribution = { muito_satisfeito: 0, satisfeito: 0, razoavel: 0, insatisfeito: 0, muito_insatisfeito: 0 };
  for (const row of groups) {
    states[row.state] += row.total;
    if (row.state === "valid" && row.option) distribution[row.option] += row.total;
  }
  const total = Object.values(states).reduce((sum, value) => sum + value, 0);
  return {
    ...states, distribution,
    pending_percent: total ? states.pending * 100 / total : null,
    satisfaction: states.valid ? (distribution.muito_satisfeito + distribution.satisfeito) * 100 / states.valid : null,
  };
}

export function accessKey(actor: string, grants: AccessGrant[]) {
  return JSON.stringify([actor, grants.filter(g => g.permission.startsWith("satisfaction."))
    .map(g => JSON.stringify([g.permission, g.scope_type, g.unit_id, g.sector_id])).sort()]);
}
