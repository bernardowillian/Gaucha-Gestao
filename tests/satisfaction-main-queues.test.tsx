// @vitest-environment jsdom
// Jornadas da interface operacional (#pesquisas/...): telas e adaptador reais, só o cliente Supabase é sintético.
import React, { type ComponentProps } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { indicatorsFor } from "../apps/web/src/modules/satisfaction/model";
import { Comments } from "../apps/web/src/modules/satisfaction/legacy/Comments";
import { Review } from "../apps/web/src/modules/satisfaction/legacy/Review";
import { PageRecovery } from "../apps/web/src/modules/satisfaction/legacy/PageRecovery";
import { QueueSnapshot } from "../apps/web/src/modules/satisfaction/legacy/snapshot";

// A suíte completa roda em paralelo: uma tela com dezenas de fichas passa do limite padrão de 1 s por espera.
configure({ asyncUtilTimeout: 8000 });
type Args = Record<string, unknown>;
type Reply = { data?: unknown; error?: unknown; status?: number };
const auth = vi.hoisted(() => ({ can: () => true, refresh: () => {} }));
const net = vi.hoisted(() => ({ rpc: null as unknown as (name: string, args?: Record<string, unknown>) => Promise<unknown> }));
vi.mock("../apps/web/src/core/auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../apps/web/src/modules/satisfaction/legacy/PdfPageViewer", () => ({ PdfPageViewer: () => null, usePageView: () => ({}) }));
vi.mock("../apps/web/src/modules/satisfaction/legacy/PrivateMedia", () => ({ PrivateCrop: () => null, PdfLink: () => null }));
vi.mock("../apps/web/src/core/client", () => ({ client: {
  auth: { getSession: async () => ({ data: { session: { access_token: "sintetico" } } }) },
  schema: () => ({ rpc: (name: string, args: unknown) => {
    const call = { setHeader: () => call, abortSignal: () => call,
      then: (ok: (value: unknown) => unknown, no: (reason: unknown) => unknown) =>
        net.rpc(name, args as Record<string, unknown>).then(ok, no) };
    return call;
  } }),
} }));

beforeAll(() => { window.scrollTo = () => {}; Element.prototype.scrollIntoView = () => {}; });
afterEach(cleanup);

const R = "11111111-1111-4111-8111-111111111111", U = "22222222-2222-4222-8222-222222222222";
const id = (i: number) => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
const codes = indicatorsFor("modelo_01").map(([code]) => code);

function server(count = 40) {
  const forms = Array.from({ length: count }, (_, i) => ({
    id: id(i + 1), research_id: R, batch_id: "b", published: true, origin: "imported", document_id: "doc", page_number: i + 1,
    created_at: "2026-12-01T00:00:00Z", recovery_version: 0, comment_version: 1, comment_state: "pending" as string,
    body: null as string | null, detected: true,
    answers: codes.map(indicator => ({ indicator, state: "pending", version: 1, final_option: null as string | null })),
    answer_readings: codes.map(indicator => ({ indicator, attempt: 1, automatic_state: "pending" })),
    answer_history: [] as unknown[], comment_history: [], page_attempts: [], page_history: [],
  }));
  const pages = Array.from({ length: 120 }, (_, i) => ({
    document_id: "doc", page_number: i + 1, original_name: "E.pdf", status: "geometry", batch_id: "b", form_id: null,
    disposition: null as string | null, recovery_state: null as string | null, recovery_version: 0, reason_code: null,
  }));
  const calls: { name: string; args: Args }[] = [];
  /** Falha de rede na próxima chamada com este nome. */
  const fail = new Set<string>();
  const conflict = { data: null, error: { code: "PT409", message: "versão" }, status: 409 };
  net.rpc = async (name, a: Args = {}): Promise<Reply> => {
    calls.push({ name, args: a });
    if (fail.delete(name)) return { data: null, error: { message: "rede" }, status: 0 };
    let data: unknown = [];
    if (name === "sat06_units") data = [{ id: U, code: "S", name: "Unidade sintética", active: true }];
    if (name === "sat04_researches") data = [{ id: R, unit_id: U, name: "Sintética", competence: "2026-12-01", version: 1, closed_at: null }];
    if (name === "sat06_batches") data = [{ id: "b", number: 1, name: null, status: "completed", version: 1 }];
    if (name === "sat06_pages") {
      const rows = a.p_page ? pages.filter(p => p.page_number === a.p_page)
        : pages.slice(Number(a.p_after_page ?? 0), Number(a.p_after_page ?? 0) + 50);
      data = structuredClone(rows);
    }
    if (name === "sat07_documents" || name === "sat06_page_history") data = [];
    if (name === "sat04_forms") {
      const from = a.p_after ? forms.findIndex(f => f.id === a.p_after) + 1 : 0;
      data = forms.slice(from, from + 100).map(f => ({ id: f.id }));
    }
    if (name === "sat04_form") data = structuredClone(forms.find(f => f.id === a.p_form) ?? null);
    if (name === "sat04_review_comment") {
      const form = forms.find(f => f.id === a.p_form)!;
      if (form.comment_version !== a.p_version) return conflict;
      Object.assign(form, { comment_state: a.p_state, body: a.p_text });
      data = ++form.comment_version;
    }
    if (name === "sat04_review_answer") {
      const answer = forms.find(f => f.id === a.p_form)!.answers.find(x => x.indicator === a.p_indicator)!;
      if (answer.version !== a.p_version) return conflict;
      Object.assign(answer, { state: a.p_state, final_option: a.p_option });
      data = ++answer.version;
    }
    if (name === "sat05_decide_page") {
      const page = pages.find(p => p.page_number === a.p_page)!;
      if (page.recovery_version !== a.p_version) return conflict;
      page.recovery_state = a.p_action === "pending" ? "pending" : page.recovery_state;
      data = ++page.recovery_version;
    }
    return { data, error: null, status: 200 };
  };
  return {
    forms, pages, fail,
    mark: () => calls.length,
    since(mark: number) {
      const total: Record<string, number> = {};
      for (const { name } of calls.slice(mark)) total[name] = (total[name] ?? 0) + 1;
      return total;
    },
    args: (name: string, mark = 0) => calls.slice(mark).filter(c => c.name === name).map(c => c.args),
  };
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const field = () => screen.getByLabelText("Transcrição", { selector: "textarea" }) as HTMLTextAreaElement;
const counter = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling!.textContent;
const selectedRow = () => document.querySelector('[aria-pressed="true"]')!.textContent!;
const ready = () => waitFor(() => {
  expect(field().disabled).toBe(false);
  expect(button("Atualizar fila").disabled).toBe(false);
});

async function openComments() {
  render(<Comments fixedCampaign={R}/>);
  await waitFor(() => expect(field().disabled).toBe(false));
}

async function transcribe(text: string) {
  fireEvent.change(field(), { target: { value: text } });
  fireEvent.click(button("Salvar e próximo"));
}

describe("comentários", { timeout: 40000 }, () => {
  it("salva em sequência relendo só a ficha salva e a aberta, com contadores atualizados", async () => {
    const s = server();
    await openComments();
    for (let i = 1; i <= 3; i++) {
      await ready();
      const mark = s.mark();
      await transcribe("texto " + i);
      await waitFor(() => expect(counter("Transcritos")).toBe(String(i)));
      await ready();
      expect(selectedRow()).toContain(id(i + 1));
      expect(field().value).toBe("");
      const total = s.since(mark);
      expect(total.sat04_forms).toBeUndefined();
      expect(total.sat06_pages).toBeUndefined();
      // Releitura da ficha salva e detalhe da próxima.
      expect(total.sat04_form).toBe(2);
    }
    expect(counter("Aguardando transcrição")).toBe("37");
  });

  it("consulta os lotes somente da pesquisa aberta", async () => {
    const s = server(3);
    await openComments();
    expect(s.args("sat04_researches").every(a => a.p_research === R)).toBe(true);
  });

  it("não informa sucesso nem avança quando a gravação falha", async () => {
    const s = server();
    await openComments();
    s.fail.add("sat04_review_comment");
    await transcribe("rascunho");
    await screen.findByText(/conexão com o servidor falhou/i);
    expect(screen.queryByText("Comentário salvo.")).toBeNull();
    expect(field().value).toBe("rascunho");
    expect(selectedRow()).toContain(id(1));
  });

  it("informa a releitura que falhou sem desfazer a decisão confirmada", async () => {
    const s = server();
    await openComments();
    fireEvent.change(field(), { target: { value: "confirmado" } });
    s.fail.add("sat04_form");
    fireEvent.click(button("Salvar"));
    await screen.findAllByText(/conexão com o servidor falhou/i);
    expect(screen.getByText("Comentário salvo.")).toBeTruthy();
    expect(s.forms[0].body).toBe("confirmado");
    fireEvent.click(screen.getAllByRole("button", { name: "Tentar novamente" })[0]);
    await waitFor(() => expect(counter("Transcritos")).toBe("1"));
  });

  it("Atualizar fila preserva o rascunho e o item, e não sobrescreve outro operador", async () => {
    const s = server();
    await openComments();
    fireEvent.change(field(), { target: { value: "meu rascunho" } });
    Object.assign(s.forms[0], { comment_state: "transcribed", body: "texto alheio", comment_version: 2 });
    fireEvent.click(button("Atualizar fila"));
    await screen.findByText(/Este comentário mudou no servidor/);
    await ready();
    expect(field().value).toBe("meu rascunho");
    fireEvent.click(button("Salvar"));
    await screen.findByText(/conflito/i);
    expect(s.forms[0].body).toBe("texto alheio");
    await ready();
    fireEvent.click(button("Manter meu rascunho"));
    fireEvent.click(button("Salvar"));
    await waitFor(() => expect(s.forms[0].body).toBe("meu rascunho"));
  });

  it("mantém na tela o item aberto que saiu do filtro e avança ao sucessor", async () => {
    const s = server();
    render(<Comments fixedCampaign={R} initialPending/>);
    await ready();
    fireEvent.change(field(), { target: { value: "rascunho" } });
    Object.assign(s.forms[0], { comment_state: "dismissed", comment_version: 2 });
    fireEvent.click(button("Atualizar fila"));
    await waitFor(() => expect(counter("Falsos positivos")).toBe("1"));
    await ready();
    expect(field().value).toBe("rascunho");
    fireEvent.click(button("Pular"));
    await waitFor(() => expect(selectedRow()).toContain(id(2)));
  });
});

describe("votos", { timeout: 40000 }, () => {
  const free = () => waitFor(() => {
    expect((document.querySelector("fieldset.review-decision") as HTMLFieldSetElement).disabled).toBe(false);
    expect(button("Atualizar fila").disabled).toBe(false);
  });
  const open = async () => { render(<Review campaign={R} params={new URLSearchParams()}/>); await waitFor(() => button("Marcar em branco")); await free(); };

  it("salva em sequência relendo só a ficha afetada", async () => {
    const s = server(5);
    await open();
    for (let i = 1; i <= 3; i++) {
      const mark = s.mark();
      fireEvent.click(button("Marcar em branco"));
      fireEvent.click(button("Salvar e próximo"));
      await waitFor(() => expect(counter("Votos pendentes")).toBe(String(40 - i)));
      await free();
      expect(s.since(mark)).toEqual({ sat04_review_answer: 1, sat04_form: 1 });
    }
  });

  it("Atualizar fila não troca a versão da escolha feita", async () => {
    const s = server(2);
    await open();
    fireEvent.click(button("Marcar em branco"));
    Object.assign(s.forms[0].answers[0], { version: 2 });
    fireEvent.click(button("Atualizar fila"));
    await screen.findByText(/Este voto mudou no servidor/);
    await free();
    fireEvent.click(button("Salvar"));
    await screen.findByText(/conflito/i);
    expect(s.forms[0].answers[0].state).toBe("pending");
    await free();
    fireEvent.click(button("Manter minha escolha"));
    fireEvent.click(button("Salvar"));
    await waitFor(() => expect(s.forms[0].answers[0].state).toBe("blank"));
  });
});

describe("recuperação de páginas", { timeout: 40000 }, () => {
  const free = () => waitFor(() => expect(button("Manter pendente").disabled).toBe(false));
  const open = async () => {
    render(<PageRecovery campaign={{ id: R, form_model: "modelo_01", status: "open", unit_active: true, name: "S" } as ComponentProps<typeof PageRecovery>["campaign"]} params={new URLSearchParams()}/>);
    await free();
  };

  it("decide em sequência sem varrer as páginas de novo", async () => {
    const s = server();
    await open();
    for (let i = 1; i <= 3; i++) {
      const mark = s.mark();
      fireEvent.click(button("Manter pendente"));
      await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: `E.pdf · Página ${i + 1}` })).toBeTruthy());
      await free();
      // Só páginas individuais: a decidida e a aberta em seguida.
      expect(s.args("sat06_pages", mark).every(a => a.p_page)).toBe(true);
      expect(s.args("sat06_pages", mark).length).toBeLessThanOrEqual(2);
      expect(s.since(mark).sat04_researches).toBeUndefined();
    }
  });

  it("Atualizar fila preserva as respostas não salvas e avisa a mudança alheia", async () => {
    const s = server();
    await open();
    const blank = () => screen.getAllByLabelText("Em branco")[0] as HTMLInputElement;
    fireEvent.click(blank());
    s.pages[0].recovery_version = 3;
    fireEvent.click(button("Atualizar fila"));
    await screen.findByText(/Esta página mudou no servidor/);
    await free();
    expect(blank().checked).toBe(true);
    fireEvent.click(button("Manter minhas respostas"));
    expect(blank().checked).toBe(true);
  });
});

describe("leituras fora de ordem", () => {
  const signal = new AbortController().signal;
  const older = (next: { v: number }, previous: { v: number }) => next.v < previous.v;

  it("descarta releitura de versão anterior e mantém o item marcado", async () => {
    const snapshot = new QueueSnapshot(), rows = [{ v: 3 }];
    snapshot.invalidate("a");
    await snapshot.renew(rows, () => "a", signal, async () => ({ v: 2 }), older);
    expect(rows[0].v).toBe(3);
    await snapshot.renew(rows, () => "a", signal, async () => ({ v: 4 }), older);
    expect(rows[0].v).toBe(4);
  });

  it("não guarda leitura abortada nem a que chega depois do descarte", async () => {
    const snapshot = new QueueSnapshot(), aborted = new AbortController();
    aborted.abort();
    await expect(snapshot.read("k", aborted.signal, async () => 1)).rejects.toThrow();
    let release!: (value: number) => void;
    const late = snapshot.read("k", signal, () => new Promise<number>(resolve => { release = resolve; }));
    snapshot.clear();
    release(1);
    await late;
    expect(await snapshot.read("k", signal, async () => 2)).toBe(2);
  });
});
