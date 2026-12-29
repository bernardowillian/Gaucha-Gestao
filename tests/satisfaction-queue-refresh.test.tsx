// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { Queue, Sheets } from "../apps/web/src/modules/satisfaction/Queues";
import { rpc, SatisfactionError } from "../apps/web/src/modules/satisfaction/api";
import { indicatorsFor, type FormModel } from "../apps/web/src/modules/satisfaction/model";

const auth = vi.hoisted(() => ({ can: () => true, refresh: vi.fn() }));
vi.mock("../apps/web/src/core/auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../apps/web/src/modules/satisfaction/api", async importOriginal => ({
  ...await importOriginal<typeof import("../apps/web/src/modules/satisfaction/api")>(), rpc: vi.fn(),
}));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () {};
});
afterEach(() => { cleanup(); vi.resetAllMocks(); window.history.replaceState(null, "", "/"); });

const research = { id: "r", unit_id: "u", competence: "2026-12-01", name: "Sintética", version: 1, closed_at: null };
type Args = Record<string, string | number | null | undefined>;

/** Servidor sintético com versões; `hold` adia a resposta já fotografada de uma leitura. */
function server(count = 100, model: FormModel = "modelo_01") {
  const codes = indicatorsFor(model).map(([code]) => code);
  const forms = Array.from({ length: count }, (_, i) => ({
    id: "f" + String(i).padStart(3, "0"), research_id: "r", published: true, origin: "imported", page_status: "recognized",
    document_id: "doc", page_number: i + 1, created_at: "2026-12-01T00:00:00Z", recovery_version: 0,
    comment_version: 1, comment_state: "pending" as string, body: null as string | null, detected: true,
    answers: codes.map(indicator => ({ indicator, state: "pending", version: 1, final_option: null as string | null })),
    answer_readings: codes.map(indicator => ({ indicator, attempt: 1 })),
    answer_history: [], comment_history: [], page_attempts: [], page_history: [],
  }));
  const pages = Array.from({ length: 500 }, (_, i) => ({
    document_id: "doc", page_number: i + 1, original_name: "E.pdf", status: "geometry", batch_id: "b",
    disposition: null as string | null, recovery_state: null as string | null, recovery_version: 0, form_id: null as string | null,
  }));
  const calls: { name: string; args: Args }[] = [];
  const holds: { name: string; release: () => void }[] = [];
  const state = { hold: "", fail: "" };
  vi.mocked(rpc).mockImplementation((async (name: string, args: Args = {}) => {
    calls.push({ name, args });
    if (state.fail === name) throw new SatisfactionError("A conexão com o servidor falhou.", "network");
    let result: unknown = [];
    if (name === "sat04_forms") result = structuredClone(forms);
    if (name === "sat04_form") result = structuredClone(forms.find(f => f.id === args.p_form) ?? null);
    if (name === "sat05_progress") result = { allowed: false };
    if (name === "sat06_evidence") result = [{ id: "e", object_key: "e.png", kind: "page", indicator: null, recorded_at: null }];
    if (name === "sat06_pages") {
      result = structuredClone(args.p_page ? pages.filter(p => p.page_number === args.p_page)
        : pages.slice(Number(args.p_after_page ?? 0), Number(args.p_after_page ?? 0) + 50));
    }
    if (name === "sat04_review_answer") {
      const answer = forms.find(f => f.id === args.p_form)!.answers.find(a => a.indicator === args.p_indicator)!;
      if (answer.version !== args.p_version) throw new SatisfactionError("A operação encontrou um conflito.", "conflict");
      Object.assign(answer, { state: args.p_state, final_option: args.p_option ?? null });
      result = ++answer.version;
    }
    if (name === "sat04_review_comment") {
      const form = forms.find(f => f.id === args.p_form)!;
      if (form.comment_version !== args.p_version) throw new SatisfactionError("A operação encontrou um conflito.", "conflict");
      Object.assign(form, { comment_state: args.p_state, body: args.p_text ?? null });
      result = ++form.comment_version;
    }
    if (name === "sat05_decide_page") {
      const page = pages.find(p => p.page_number === args.p_page)!;
      if (page.recovery_version !== args.p_version) throw new SatisfactionError("A operação encontrou um conflito.", "conflict");
      page.disposition = "disregarded";
      result = ++page.recovery_version;
    }
    if (state.hold === name) {
      state.hold = "";
      await new Promise<void>(release => holds.push({ name, release }));
    }
    return result;
  }) as typeof rpc);
  return {
    forms, pages, holds, state,
    since(mark: number) {
      const count: Record<string, number> = {};
      for (const { name } of calls.slice(mark)) count[name] = (count[name] ?? 0) + 1;
      return count;
    },
    mark: () => calls.length,
    args: (name: string, mark = 0) => calls.slice(mark).filter(call => call.name === name).map(call => call.args),
  };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 60));
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const decide = (value = "satisfeito") => fireEvent.change(screen.getByLabelText("Decisão do voto"), { target: { value } });
const text = () => document.body.textContent ?? "";
const reason = () => screen.getByLabelText("Justificativa") as HTMLTextAreaElement;
async function queue(area: "review" | "comments" = "review", model?: FormModel) {
  render(<BrowserRouter><Queue research={{ ...research, form_model: model }} area={area} batches={[]}/></BrowserRouter>);
  await screen.findByRole("complementary");
  await settle();
}

describe("SAT · releitura pontual após salvar", () => {
  for (const model of ["modelo_01", "modelo_02"] as const) {
    it.each(["Salvar e próximo", "Salvar"])(`votos (${model}) · %s relê só o formulário alterado`, async button => {
      const api = server(100, model);
      const total = 100 * indicatorsFor(model).length;
      await queue("review", model);
      expect(api.since(0).sat04_form).toBe(100);
      const mark = api.mark();
      decide();
      click(button);
      await waitFor(() => expect(text()).toContain(`${total - 1} no filtro`));
      await settle();
      expect(api.since(mark)).toEqual({ sat04_review_answer: 1, sat04_form: 1, sat06_evidence: 1, sat05_progress: 1 });
      expect(api.args("sat04_form", mark)).toEqual([{ p_form: "f000" }]);
      expect(text()).toContain(`${total - 1} pendentes`);
      expect(screen.getByRole("region", { name: indicatorsFor(model)[1][1] })).toBeTruthy();
    });
  }

  it("comentários · salvar e próximo relê só o formulário e ajusta os contadores", async () => {
    const api = server();
    await queue("comments");
    const mark = api.mark();
    fireEvent.change(screen.getByLabelText("Transcrição"), { target: { value: "Exemplo" } });
    click("Salvar e próximo");
    await waitFor(() => expect(text()).toContain("99 no filtro"));
    await settle();
    expect(api.since(mark)).toEqual({ sat04_review_comment: 1, sat04_form: 1, sat06_evidence: 1, sat05_progress: 1 });
    expect(text()).toContain("99 pendentes");
    expect(text()).toContain("Folha 2");
  });

  it("recuperação · salvar e próximo relê só a página decidida", async () => {
    const api = server();
    const reload = vi.fn();
    render(<BrowserRouter><Sheets research={research} batches={[]} enabled recovery reload={reload}/></BrowserRouter>);
    await screen.findByText("E.pdf · página 1");
    await settle();
    expect(api.since(0).sat06_pages).toBe(11);
    const mark = api.mark();
    click("Desconsiderar página");
    fireEvent.change(reason(), { target: { value: "Sintético" } });
    click("Salvar e próximo");
    await waitFor(() => expect(text()).toContain("1 de 499"));
    await settle();
    expect(screen.getByText("E.pdf · página 2")).toBeTruthy();
    expect(api.args("sat06_pages", mark)).toEqual([{ p_research: "r", p_document: "doc", p_page: 1 }]);
    expect(api.since(mark)).toMatchObject({ sat05_decide_page: 1, sat06_evidence: 1, sat05_progress: 1 });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("releitura antiga que chega depois não desfaz a decisão mais recente", async () => {
    const api = server(1);
    await queue();
    api.state.hold = "sat04_form";
    decide();
    click("Salvar e próximo");
    await waitFor(() => expect(api.holds).toHaveLength(1));
    decide("razoavel");
    click("Salvar e próximo");
    await waitFor(() => expect(text()).toContain("6 no filtro"));
    await settle();
    api.holds[0].release();
    await settle();
    expect(text()).toContain("6 no filtro");
    expect(text()).toContain("6 pendentes");
  });

  it("atualização manual iniciada antes do salvamento não regride a fila", async () => {
    const api = server(1);
    await queue();
    api.state.hold = "sat04_forms";
    click("Atualizar fila");
    await waitFor(() => expect(api.holds).toHaveLength(1));
    // A lista já foi fotografada; os detalhes antigos são fotografados e retidos antes do salvamento.
    api.state.hold = "sat04_form";
    api.holds[0].release();
    await waitFor(() => expect(api.holds).toHaveLength(2));
    decide();
    click("Salvar");
    await waitFor(() => expect(text()).toContain("7 no filtro"));
    api.holds[1].release();
    await settle();
    expect(text()).toContain("7 no filtro");
  });

  it("falha na releitura não desfaz o salvamento confirmado e é informada", async () => {
    const api = server(2);
    await queue();
    api.state.fail = "sat04_form";
    decide();
    click("Salvar e próximo");
    await waitFor(() => expect(text()).toContain("15 no filtro"));
    await screen.findByText(/não foi possível atualizar/i);
    expect(api.forms[0].answers[0].version).toBe(2);
  });

  it("falha ao salvar mantém item, rascunho e contadores", async () => {
    const api = server(2);
    await queue();
    api.state.fail = "sat04_review_answer";
    const mark = api.mark();
    decide();
    fireEvent.change(reason(), { target: { value: "Rascunho" } });
    click("Salvar e próximo");
    await screen.findByText(/conexão com o servidor falhou/);
    await settle();
    expect(text()).toContain("16 no filtro");
    expect(reason().value).toBe("Rascunho");
    expect(api.since(mark)).toEqual({ sat04_review_answer: 1 });
  });

  it("conflito mostra a decisão de outro operador sem perder o rascunho", async () => {
    const api = server(2);
    await queue();
    Object.assign(api.forms[0].answers[0], { state: "valid", final_option: "razoavel", version: 2 });
    decide();
    fireEvent.change(reason(), { target: { value: "Rascunho" } });
    click("Salvar e próximo");
    fireEvent.click(await screen.findByRole("button", { name: "Recarregar estado atual" }));
    await screen.findByText(/Voto vigente · Razoável/);
    await settle();
    expect(reason().value).toBe("Rascunho");
    expect(text()).toContain("15 no filtro");
    expect(api.forms[0].answers[0].final_option).toBe("razoavel");
    click("Salvar e próximo");
    await waitFor(() => expect(api.forms[0].answers[0].version).toBe(3));
    await waitFor(() => expect(screen.getByRole("region", { name: indicatorsFor()[1][1] })).toBeTruthy());
  });

  it("Atualizar fila traz o trabalho de outro operador e preserva item, rascunho e controle de versão", async () => {
    const api = server(2);
    await queue();
    decide();
    fireEvent.change(reason(), { target: { value: "Rascunho" } });
    Object.assign(api.forms[0].answers[0], { state: "valid", final_option: "razoavel", version: 2 });
    Object.assign(api.forms[1].answers[0], { state: "blank", version: 2 });
    click("Atualizar fila");
    await waitFor(() => expect(text()).toContain("14 pendentes"));
    await settle();
    expect(reason().value).toBe("Rascunho");
    click("Salvar");
    await screen.findByText(/encontrou um conflito/);
    expect(api.forms[0].answers[0].final_option).toBe("razoavel");
  });

  it("salvamento que confirma depois de o operador trocar de item não move a seleção", async () => {
    const api = server(3);
    await queue();
    api.state.hold = "sat04_review_answer";
    decide();
    click("Salvar e próximo");
    await waitFor(() => expect(api.holds).toHaveLength(1));
    const list = screen.getByRole("complementary");
    const aside = list.querySelectorAll("button");
    fireEvent.click(aside[10]);
    await waitFor(() => expect(aside[10].getAttribute("aria-current")).toBe("true"));
    fireEvent.change(reason(), { target: { value: "Rascunho do outro item" } });
    api.holds[0].release();
    await waitFor(() => expect(text()).toContain("23 no filtro"));
    await settle();
    expect(screen.getByRole("complementary")).toBe(list);
    expect(aside[10].getAttribute("aria-current")).toBe("true");
    expect(reason().value).toBe("Rascunho do outro item");
  });

  it("conflito na recuperação preserva o rascunho quando a página sai do filtro", async () => {
    const api = server();
    render(<BrowserRouter><Sheets research={research} batches={[]} enabled recovery reload={vi.fn()}/></BrowserRouter>);
    await screen.findByText("E.pdf · página 1");
    click("Desconsiderar página");
    fireEvent.change(reason(), { target: { value: "Rascunho" } });
    Object.assign(api.pages[0], { disposition: "reference", recovery_version: 1 });
    click("Salvar e próximo");
    fireEvent.click(await screen.findByRole("button", { name: "Recarregar estado atual" }));
    await screen.findByText(/Página na versão 1/);
    await settle();
    expect(reason().value).toBe("Rascunho");
    expect(screen.getByText("E.pdf · página 1")).toBeTruthy();
    expect(text()).toContain("de 500");
  });
});
