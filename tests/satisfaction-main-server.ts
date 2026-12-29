// Servidor sintético das filas operacionais: reproduz o que as RPCs devolvem e como mudam o estado.
import { indicatorsFor } from "../apps/web/src/modules/satisfaction/model";

export type Args = Record<string, unknown>;
type Reply = { data?: unknown; error?: unknown; status?: number };
export type Net = { rpc: (name: string, args?: Args) => Promise<unknown> };

export const R = "11111111-1111-4111-8111-111111111111", R2 = "33333333-3333-4333-8333-333333333333";
export const U = "22222222-2222-4222-8222-222222222222";
export const id = (i: number) => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
export const codes = indicatorsFor("modelo_01").map(([code]) => code);

type Answer = { indicator: string; state: string; version: number; final_option: string | null };
type PageEvent = { action: string; decided_at: string; justification: string | null; details: Args };
function sheet(index: number, research: string, batch: string, page: number) {
  return {
    id: id(index), research_id: research, batch_id: batch, published: true, origin: "imported", document_id: "doc",
    page_number: page, created_at: "2026-12-01T00:00:00Z", recovery_version: 0, comment_version: 1,
    comment_state: "pending" as string | null, body: null as string | null, detected: true,
    answers: codes.map((indicator): Answer => ({ indicator, state: "pending", version: 1, final_option: null })),
    answer_readings: codes.map(indicator => ({ indicator, attempt: 1, automatic_state: "pending" })),
    answer_history: [] as Args[], comment_history: [] as Args[], page_attempts: [] as Args[],
    page_history: [] as PageEvent[],
  };
}

export function server(net: Net, { forms: count = 40, pages: total = 120, batch = (() => "b") as (page: number) => string } = {}) {
  const forms = Array.from({ length: count }, (_, i) => sheet(i + 1, R, batch(i + 1), i + 1));
  const pages = Array.from({ length: total }, (_, i) => ({
    research_id: R, document_id: "doc", page_number: i + 1, original_name: "E.pdf", status: "geometry",
    batch_id: batch(i + 1), form_id: null as string | null, disposition: null as string | null,
    recovery_state: null as string | null, recovery_version: 0, reason_code: null,
  }));
  const batches = [{ id: "b", number: 1, name: null as string | null, status: "completed", version: 1 }];
  if (pages.some(p => p.batch_id === "b2")) batches.push({ ...batches[0], id: "b2", number: 2 });
  const calls: { name: string; args: Args }[] = [];
  /** Falha de rede na próxima chamada com este nome. */
  const fail = new Set<string>();
  const holds: { name: string; wait: Promise<void> }[] = [];
  const control = {
    /** Arma a falha de uma leitura somente depois que a próxima gravação for aceita. */
    failAfterWrite: "" as string,
    /** Sessão ou unidade revogada: toda chamada é recusada. */
    denied: false,
  };
  const conflict = { data: null, error: { code: "PT409", message: "versão" }, status: 409 };
  const written = () => { if (control.failAfterWrite) fail.add(control.failAfterWrite); control.failAfterWrite = ""; };
  const reviewComment = (form: ReturnType<typeof sheet>, state: string, body: string | null) => {
    Object.assign(form, { comment_state: state, body });
    form.comment_version += 1;
    form.comment_history.push({ state, body, decided_at: "2026-12-02T00:00:00Z" });
  };

  /** Decisão de página como em sat05_decide_page: cria a ficha, versiona respostas e comentário. */
  function decide(a: Args): Reply {
    const page = pages.find(p => p.page_number === a.p_page)!;
    if (page.recovery_version !== a.p_version) return conflict;
    const action = a.p_action as string;
    let form = forms.find(f => f.id === page.form_id);
    const input = a.p_answers as { marks: Record<string, string[]>; comment: string; text: string | null; comment_version: number } | null;
    if (action === "save" || action === "undo") {
      const versions = form ? Object.fromEntries(form.answers.map(x => [x.indicator, x.version])) : null;
      if (action === "save" && form && JSON.stringify(a.p_answer_versions) !== JSON.stringify(versions)) return conflict;
      if (action === "save" && input!.comment_version !== (form?.comment_version ?? 0)) return conflict;
      if (!form) {
        form = { ...sheet(900 + page.page_number, page.research_id, page.batch_id, page.page_number), comment_version: 0,
          comment_state: null, detected: false, answer_readings: [], answers: [] };
        forms.push(form);
        page.form_id = form.id;
      }
      const previous = structuredClone(form.answers);
      // Como na RPC: desfazer restaura o que havia antes do último salvamento, ou exclui se não havia ficha.
      const saved = [...form.page_history].reverse().find(event => event.action === "save")?.details.previous_answers as Answer[] | undefined;
      for (const code of codes) {
        const marks = input?.marks[code];
        const before = saved?.find(x => x.indicator === code);
        const next = action === "undo" ? { state: before?.state ?? "excluded", final_option: before?.final_option ?? null }
          : { state: marks!.length ? "valid" : "blank", final_option: marks![0] ?? null };
        const answer = form.answers.find(x => x.indicator === code);
        if (!answer) form.answers.push({ indicator: code, version: 1, ...next });
        else if (answer.state !== next.state || answer.final_option !== next.final_option) Object.assign(answer, next, { version: answer.version + 1 });
      }
      if (action === "save" && input!.comment !== "none") {
        reviewComment(form, input!.comment === "later" ? "pending" : "transcribed", input!.text);
      } else if (form.comment_version) reviewComment(form, "removed", null);
      form.page_history.push({ action, decided_at: "2026-12-02T00:00:00Z", justification: (a.p_reason as string) ?? null,
        details: action === "save" ? { marks: structuredClone(input!.marks), previous_answers: previous,
          answer_versions: Object.fromEntries(form.answers.map(x => [x.indicator, x.version])) } : {} });
    }
    page.recovery_version += 1;
    if (action === "save") page.recovery_state = "recovered";
    if (action === "undo" || action === "pending") page.recovery_state = "pending";
    if (action === "rescan") page.recovery_state = "rescan";
    if (action === "disregard") page.disposition = "disregarded";
    if (action === "restore") page.disposition = null;
    written();
    return { data: page.recovery_version, error: null, status: 200 };
  }

  net.rpc = async (name, a: Args = {}): Promise<Reply> => {
    calls.push({ name, args: a });
    const hold = holds.findIndex(h => h.name === name);
    const held = hold < 0 ? undefined : holds.splice(hold, 1)[0];
    const reply = answer(name, a);
    // A resposta é a do instante do pedido, mesmo quando chega depois.
    if (held) await held.wait;
    return reply;
  };

  function answer(name: string, a: Args): Reply {
    if (control.denied) return { data: null, error: { code: "42501", message: "negado" }, status: 403 };
    if (fail.delete(name)) return { data: null, error: { message: "rede" }, status: 0 };
    let data: unknown = [];
    if (name === "sat06_units") data = [{ id: U, code: "S", name: "Unidade sintética", active: true }];
    if (name === "sat04_researches") {
      data = [R, R2].filter(key => !a.p_research || key === a.p_research)
        .map(key => ({ id: key, unit_id: U, name: "Sintética", competence: "2026-12-01", version: 1, closed_at: null }));
    }
    if (name === "sat06_batches") data = structuredClone(batches.filter(b => b.number > Number(a.p_after ?? 0)));
    if (name === "sat06_pages") {
      const rows = pages.filter(p => p.research_id === a.p_research && (!a.p_batch || p.batch_id === a.p_batch)
        && (!a.p_page || p.page_number === a.p_page) && (!a.p_after_page || p.page_number > Number(a.p_after_page)));
      data = structuredClone(rows.slice(0, 50));
    }
    if (name === "sat04_forms") {
      const rows = forms.filter(f => f.research_id === a.p_research && (!a.p_batch || f.batch_id === a.p_batch));
      const from = a.p_after ? rows.findIndex(f => f.id === a.p_after) + 1 : 0;
      data = rows.slice(from, from + 100).map(f => ({ id: f.id }));
    }
    if (name === "sat04_form") data = structuredClone(forms.find(f => f.id === a.p_form) ?? null);
    if (name === "sat04_review_comment") {
      const form = forms.find(f => f.id === a.p_form)!;
      if (form.comment_version !== a.p_version) return conflict;
      reviewComment(form, a.p_state as string, a.p_text as string | null);
      written();
      data = form.comment_version;
    }
    if (name === "sat04_review_answer") {
      const current = forms.find(f => f.id === a.p_form)!.answers.find(x => x.indicator === a.p_indicator)!;
      if (current.version !== a.p_version) return conflict;
      Object.assign(current, { state: a.p_state, final_option: a.p_option });
      written();
      data = ++current.version;
    }
    if (name === "sat05_decide_page") return decide(a);
    return { data, error: null, status: 200 };
  }

  return {
    forms, pages, batches, fail, control, decide,
    /** Retém a próxima resposta desta chamada até a liberação. */
    hold(name: string) {
      let release!: () => void;
      holds.push({ name, wait: new Promise<void>(resolve => { release = resolve; }) });
      return release;
    },
    mark: () => calls.length,
    since(mark: number) {
      const sum: Record<string, number> = {};
      for (const { name } of calls.slice(mark)) sum[name] = (sum[name] ?? 0) + 1;
      return sum;
    },
    args: (name: string, mark = 0) => calls.slice(mark).filter(c => c.name === name).map(c => c.args),
  };
}
