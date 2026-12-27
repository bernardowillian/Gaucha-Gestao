import type { SupabaseClient } from "@supabase/supabase-js";
import { client } from "../../core/client";
import type { VoteCode } from "./votes";
import type { FormModel } from "./model";

export const SAT_READ = "satisfaction.research.read";
export const SAT_ROOT = "/satisfaction";
export const isUuid = (value: string) => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);

export type Unit = { id: string; code: string; name: string; active: boolean };
export type Research = {
  id: string; unit_id: string; name: string; created_at?: string; updated_at?: string; competence: string; version: number; closed_at: string | null; form_model?: FormModel;
};
export type OverviewRow = Research & {
  forms: number; manual: number; imported: number; recovered: number;
  comments_pending: number; comments_registered: number; batches: number;
  batches_incomplete: number; batches_unconfirmed: number; imports: number; recovery: number;
  valid: number; favorable: number; pending: number; blank: number; invalid: number; excluded: number;
  provisional: boolean; has_more: boolean;
};
export type AnswerState = "valid" | "blank" | "pending" | "invalid" | "excluded";
export type Answer = { indicator: string; state: AnswerState; final_option: VoteCode | null; version: number };
export type Origin = "manual" | "imported";
export type FormRow = {
  id: string; research_id: string; unit_id: string; origin: Origin; published: boolean;
  created_at: string; batch_id: string | null; recovery_state: string | null;
};
export type Event = {
  id?: string; batch_id?: string; details?: Record<string,unknown>; action?: string; version: number; actor_id: string;
  occurred_at?: string; decided_at?: string; indicator?: string;
  state?: string; final_option?: VoteCode | null; body?: string | null;
  previous_state?: string; previous_option?: VoteCode | null; reason?: string | null; justification?: string | null;
};
export type FormDetail = FormRow & {
  created_by: string | null; document_id: string | null; page_number: number | null;
  page_status: string | null; disposition: string | null; reason_code: string | null;
  detected: boolean; comment_version: number; comment_state: string | null; body: string | null;
  answers: Answer[]; answer_history: Event[]; comment_history: Event[]; page_history: Event[];
  page_attempts: { attempt: number; status: string; processed_at: string; reason_code: string | null }[];
  answer_readings: {
    indicator: string; attempt: number; automatic_state: string; automatic_option: VoteCode | null; rule: string | null; confirmed_marks: VoteCode[] | null;
    suggested_option: VoteCode | null; reason_code: string | null;
  }[];
};
export type CommentRow = { form_id: string; text: string; first_transcribed_at: string };
export type CountGroup = Omit<Answer, "version" | "final_option"> & { option: VoteCode | null; total: number };
export type Dashboard = {
  researches?: number; forms: number; manual: number; imported: number; recovered: number; batches: number;
  batches_incomplete: number; batches_unconfirmed: number; comments_pending: number;
  comments_registered: number; provisional: boolean; comments: CommentRow[]; groups: CountGroup[];
};
export type Batch = {
  received_at?: string;
  id: string; number: number; name: string | null; status: string; finalized_at: string | null;
  expected_sheets: number | null; pages_found: number; errors: number; disregarded: number;
  is_empty: boolean; version: number; incomplete: boolean; unconfirmed: boolean;
};
export type Page = {
  batch_id: string; document_id: string; page_number: number; original_name: string; received_at?: string; status: string;
  disposition: string | null; recovery_state: string | null; recovery_version: number;
  reason_code: string | null; form_id: string | null;
};
export type Job = {
  id: string; batch_id: string; document_id: string; page_number: number | null;
  state: string; version: number; attempt_count: number; accepted_at: string;
};
export type Evidence = { id: string; object_key: string; kind: string; indicator: string | null; recorded_at: string | null };
// Recortes de um voto ou do comentário, o do resumo primeiro. O do registro do
// comentário precede o da página. Entre datados, vale o mais recente.
export const focusEvidence = (items: Evidence[], focus: string) =>
  items
    .filter((e) => focus === "comment" ? e.kind === "comment" || e.kind === "page_comment" : e.kind === "answer" && e.indicator === focus)
    .sort((a, b) => Number(a.kind === "page_comment") - Number(b.kind === "page_comment")
      || (b.recorded_at ?? "").localeCompare(a.recorded_at ?? "") || a.id.localeCompare(b.id));
export type Receipt = { metadata?: import("./upload").Metadata; batch_id: string; ordinal: number | null; state: "confirmed" | "duplicate" | "unresolved" };
type Args = Record<string, unknown>;

type Contracts = {
  sat04_researches: Research[];
  sat04_save_research: string;
  sat04_set_research_state: number;
  sat04_research_history: Event[];
  sat04_dashboard: Dashboard;
  sat04_forms: FormRow[];
  sat04_form: FormDetail | null;
  sat04_create_manual: string;
  sat04_review_answer: number;
  sat04_review_comment: number;
  sat04_finalize_batch: number;
  sat05_progress: Record<string, number | boolean>;
  sat05_retry: number;
  sat05_cancel: number;
  sat05_decide_page: number;
  sat06_delete_state: import("../../shared/storageDeletion").DeleteState & {
    unit_id: string; state: "not_started" | "cleanup_pending" | "completed"; pending_files: number;
  };
  sat06_delete_preview: { preview_version: string; counts: Record<string, number>; processing: boolean };
  sat06_begin_delete: void;
  sat06_finish_delete: void;
  sat06_import_preview: { counts: Record<string, number> };
  sat06_import_state: import("../../shared/storageDeletion").DeleteState & {
    state: "not_started" | "cleanup_pending" | "completed"; pending_files: number;
    receipt?: { completed_at: string; target_id: string; counts: Record<string, number> };
  };
  sat06_begin_import_delete: void;
  sat06_finish_import_delete: void;
  sat06_overview: OverviewRow[];
  sat06_units: Unit[];
  sat06_runtime: { enabled: boolean; unit_active: boolean }[];
  sat06_batches: Batch[];
  sat06_pages: Page[];
  sat07_documents: { batch_id: string; document_id: string; original_name: string; received_at: string | null }[];
  sat06_page_history: Event[];
  sat06_jobs: Job[];
  sat06_job_history: Event[];
  sat06_evidence: Evidence[];
  sat06_upload_receipt: Receipt[];
};

export class SatisfactionError extends Error {
  constructor(message: string, readonly kind: "session" | "access" | "conflict" | "confirmation" | "input" | "network" | "other") {
    super(message);
  }
}

export function errorText(error: unknown) {
  return error instanceof SatisfactionError ? error.message : "Não foi possível concluir a operação. Tente novamente.";
}

export async function accessToken() {
  const token = (await client?.auth.getSession())?.data.session?.access_token;
  if (!token) throw new SatisfactionError("Sessão encerrada. Entre novamente.", "session");
  return token;
}

export async function rpc<Name extends keyof Contracts>(name: Name, args: Args = {}, signal?: AbortSignal): Promise<Contracts[Name]> {
  const token = await accessToken();
  signal?.throwIfAborted();
  const request = (client as unknown as SupabaseClient).schema("public")
    .rpc(name, args).setHeader("Authorization", `Bearer ${token}`);
  if (signal) request.abortSignal(signal);
  const { data, error, status } = await request;
  if (!error) return data as Contracts[Name];
  if (status === 401) throw new SatisfactionError("Sessão indisponível. Entre novamente.", "session");
  if (status === 403 || error.code === "42501") {
    throw new SatisfactionError("Operação indisponível para a sessão ou unidade atual.", "access");
  }
  if (status === 409 && error.message === "Confirme a conclusão com pendências") {
    throw new SatisfactionError("Há pendências. Confirme se deseja concluir a pesquisa.", "confirmation");
  }
  if (status === 409 && error.message === "O modelo não pode mudar após a entrada de formulários") {
    throw new SatisfactionError("O modelo só pode mudar com a pesquisa vazia, sem formulários, lotes ou importação em andamento.", "conflict");
  }
  if (error.message === "Modelo de formulário indisponível") {
    throw new SatisfactionError("Este modelo de formulário ainda não está disponível neste ambiente.", "input");
  }
  if (status === 409 || error.code === "40001" || error.code === "40P01") {
    throw new SatisfactionError("A operação encontrou um conflito. Recarregue o estado atual antes de tentar novamente.", "conflict");
  }
  if (status === 0 || status >= 500) {
    throw new SatisfactionError("A conexão com o servidor falhou. Confira o estado atual antes de repetir a operação.", "network");
  }
  if (status === 400) throw new SatisfactionError("Confira os campos e as condições da operação.", "input");
  throw new SatisfactionError("Operação indisponível.", "other");
}

export async function listUnits(signal: AbortSignal) {
  const units: Unit[] = [];
  let after: string | null = null;
  while (!signal.aborted) {
    const page: Unit[] = await rpc("sat06_units", { p_after: after }, signal);
    units.push(...page);
    if (page.length < 100) break;
    after = page[page.length - 1].id;
  }
  return units.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

function byPeriod(a: Research, b: Research) {
  return b.competence.localeCompare(a.competence) || a.name.localeCompare(b.name, "pt-BR");
}

export async function listOverview(args: Args, signal: AbortSignal) {
  const rows: OverviewRow[] = [];
  let after: string | null = null;
  while (true) {
    signal.throwIfAborted();
    const page: OverviewRow[] = await rpc("sat06_overview", { ...args, p_after: after }, signal);
    rows.push(...page);
    const last = page.at(-1);
    if (!last?.has_more) break;
    after = last.id;
  }
  return rows.sort(byPeriod).map(row => ({
    ...row, satisfaction: row.valid ? row.favorable * 100 / row.valid : null,
    tasks: [row.imports, row.recovery, row.pending, row.comments_pending],
  }));
}

export async function listResearches(args: Args, signal: AbortSignal) {
  const rows: Research[] = [];
  let after: string | null = null;
  while (!signal.aborted) {
    const page: Research[] = await rpc("sat04_researches", { ...args, p_after: after }, signal);
    rows.push(...page);
    if (page.length < 100) break;
    after = page[page.length - 1].id;
  }
  return rows.sort(byPeriod);
}
