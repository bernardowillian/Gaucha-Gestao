import type { AccessGrant } from "../../core/auth/permissions";
import { voteName, voteOptions, type Counts, type Scale } from "./votes";
import type { CountGroup } from "./api";

// Mesmos códigos, rótulos e ordem de `satisfaction_domain/catalog.py` e do catálogo do banco.
const catalogs = {
  modelo_01: [
    ["pratos_dia", "Satisfação com os pratos do dia (proteínas e guarnições)"],
    ["apresentacao", "Apresentação visual dos pratos"],
    ["temperatura", "Temperatura dos alimentos"],
    ["cheiro", "Cheiro das preparações"],
    ["sabor", "Sabor das preparações"],
    ["higiene_alimentos", "Higiene dos alimentos"],
    ["atendimento", "Atendimento da equipe"],
    ["higiene_utensilios", "Higiene de utensílios"],
  ],
  modelo_02: [
    ["m02_variedade", "Variedade do cardápio"],
    ["m02_pontualidade", "Pontualidade no fornecimento de refeições"],
    ["m02_integridade", "Integridade nas embalagens/utensílios"],
    ["m02_apresentacao", "Apresentação visual"],
    ["m02_temperatura", "Temperatura"],
    ["m02_sabor_aroma", "Sabor e aroma"],
    ["m02_higiene_alimentos", "Higiene dos alimentos"],
    ["m02_apresentacao_equipe", "Apresentação da equipe"],
    ["m02_cordialidade", "Cordialidade da equipe"],
    ["m02_higiene_utensilios", "Higiene de utensílios e equipamentos"],
  ],
} as const;

export type FormModel = keyof typeof catalogs;
export const formModels = Object.keys(catalogs) as FormModel[];
export const modelName = (model: FormModel = "modelo_01") => model === "modelo_02" ? "Modelo 02" : "Modelo 01";
export const indicatorsFor = (model: FormModel = "modelo_01"): readonly (readonly [string, string])[] => catalogs[model];
export const modelDescription = (model: FormModel = "modelo_01") =>
  `${modelName(model)} · ${indicatorsFor(model).length} indicadores · ${voteOptions(model)[0][1]} a ${voteOptions(model)[4][1]}`;
export const modelOfIndicator = (code: string): FormModel => code.startsWith("m02_") ? "modelo_02" : "modelo_01";
/** Modelos com respostas no recorte; sem respostas, vale o modelo informado. */
export function modelsIn(codes: string[], fallback: FormModel = "modelo_01") {
  const found = formModels.filter(model => codes.some(code => modelOfIndicator(code) === model));
  return found.length ? found : [fallback];
}
export const scaleOf = (models: FormModel[]): Scale => models.length > 1 ? "mixed" : models[0];

const allIndicators: readonly (readonly [string, string])[] = formModels.flatMap(model => indicatorsFor(model));
export const indicatorLabel = (code: string) => allIndicators.find(([key]) => key === code)?.[1] ?? code;
export const voteLabel = (code: string | null, scale?: Scale) => voteName(code, scale) ?? "—";

// Códigos do leitor que precisam de explicação; os demais aparecem como vieram.
const reasons: Record<string, string> = {
  incompatible_model: "A folha é de outro modelo de formulário. Nenhum voto foi publicado.",
  // O leitor do Modelo 02 recusa assim tanto a folha de outro modelo quanto a grade ilegível.
  model02_grid: "Não foi possível confirmar a grade do Modelo 02. Confira o modelo da folha. Nenhum voto foi publicado.",
};
export const reasonLabel = (code: string) => reasons[code] ?? code;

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
