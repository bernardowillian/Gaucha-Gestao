// @vitest-environment jsdom
// Atualizar fila: o item aberto volta a operar antes de a carga em ordem alcançá-lo.
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { id, R, server as synthetic, type Args } from "./satisfaction-main-server";
import { Comments } from "../apps/web/src/modules/satisfaction/legacy/Comments";
import { Review } from "../apps/web/src/modules/satisfaction/legacy/Review";

configure({ asyncUtilTimeout: 15000 });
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

const OPEN = 31;
type Server = ReturnType<typeof synthetic>;

/** 40 fichas com um voto pendente só nas de número 31 a 33: o primeiro pendente está no fim da ordem. */
function late(pending = [31, 32, 33]) {
  const s = synthetic(net, { forms: 40 });
  s.forms.forEach((form, i) => form.answers.forEach((answer, k) => {
    if (pending.includes(i + 1) && k === 0) return;
    Object.assign(answer, { state: "valid", final_option: "satisfeito" });
    Object.assign(form.answer_readings[k], { automatic_state: "valid" });
  }));
  return s;
}

/** A partir daqui a carga em ordem para após 8 fichas; as leituras da ficha aberta passam. */
function stall(open = OPEN) {
  const real = net.rpc;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  net.rpc = async (name, args?: Args) => {
    if (name === "sat04_form") {
      const index = Number(String(args!.p_form).slice(-12));
      if (index > 8 && index !== open) await gate;
    }
    return real(name, args);
  };
  return release;
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const counter = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling!.textContent;
const row = () => document.querySelector('[aria-pressed="true"]')?.textContent;
const progress = () => screen.queryByText(/Carregando a fila completa/);
const waiting = () => screen.queryByText(/quando a carga alcançar/);
const free = () => waitFor(() =>
  expect((document.querySelector("fieldset.review-decision") as HTMLFieldSetElement).disabled).toBe(false));
const article = () => screen.getByRole("article", { name: "Ocorrência selecionada" }).textContent!;

async function votes(s: Server) {
  render(<Review campaign={R} params={new URLSearchParams()}/>);
  await waitFor(() => expect(counter("Votos pendentes")).toBe("3"));
  await free();
  expect(row()).toContain(id(OPEN));
  return s;
}
async function refresh() {
  fireEvent.click(button("Atualizar fila"));
  await waitFor(() => expect(waiting()).toBeTruthy());
  await free();
}

describe("Atualizar fila na revisão de votos", { timeout: 60000 }, () => {
  it("libera o voto aberto antes de a carga alcançá-lo, sem apresentar fila completa", async () => {
    const s = await votes(late());
    fireEvent.click(button("Marcar em branco"));
    const release = stall();
    const mark = s.mark();
    await refresh();
    expect(article()).toContain("Seleção ainda não salva");
    expect(button("Salvar").disabled).toBe(false);
    for (const name of ["Salvar e próximo", "Anterior", "Pular"]) expect(button(name).disabled).toBe(true);
    expect(progress()).toBeTruthy();
    expect(counter("Votos pendentes")).toBe("…");
    expect(screen.queryByText("Nenhum voto aguardando revisão")).toBeNull();
    expect(s.args("sat04_form", mark).filter(a => a.p_form === id(OPEN))).toHaveLength(1);
    release();
    await waitFor(() => expect(counter("Votos pendentes")).toBe("3"));
    expect(row()).toContain(id(OPEN));
    expect(waiting()).toBeNull();
    expect(button("Pular").disabled).toBe(false);
  });

  it("salva o voto aberto durante a carga sem abrir outro nem aceitar a leitura anterior", async () => {
    const s = await votes(late());
    const release = stall();
    await refresh();
    fireEvent.click(button("Marcar em branco"));
    fireEvent.click(button("Salvar"));
    await screen.findByText("Decisão salva.", { exact: false });
    await free();
    expect(s.forms[OPEN - 1].answers[0].state).toBe("blank");
    expect(article()).toContain(id(OPEN));
    expect(article()).toContain("Em branco");
    release();
    await waitFor(() => expect(counter("Votos pendentes")).toBe("2"));
    expect(article()).toContain(id(OPEN));
    expect(article()).toContain("Em branco");
    // Fora do filtro: o sucessor ocupa a posição do voto salvo.
    fireEvent.click(button("Pular"));
    await free();
    expect(row()).toContain(id(32));
  });

  it("mantém a escolha e a versão-base quando outro operador mudou o voto", async () => {
    const s = await votes(late());
    fireEvent.click(button("Marcar em branco"));
    Object.assign(s.forms[OPEN - 1].answers[0], { state: "excluded", version: 2 });
    const release = stall();
    await refresh();
    expect(screen.getByRole("alert").textContent).toContain("Este voto mudou no servidor");
    fireEvent.click(button("Salvar"));
    await screen.findByText(/encontrou um conflito/i, { selector: "[role=alert]" });
    expect(s.forms[OPEN - 1].answers[0].state).toBe("excluded");
    release();
    await waitFor(() => expect(counter("Votos pendentes")).toBe("2"));
    expect(article()).toContain("Seleção ainda não salva");
  });

  it("descarta a leitura em ordem mais antiga que a releitura do voto aberto", async () => {
    const s = await votes(late());
    const release = stall();
    const stale = structuredClone(s.forms[OPEN - 1]);
    Object.assign(s.forms[OPEN - 1].answers[0], { state: "excluded", version: 2 });
    const gated = net.rpc;
    let reads = 0;
    net.rpc = async (name, args?: Args) => {
      const reply = await gated(name, args);
      // A segunda leitura da ficha aberta, a da carga em ordem, chega com o estado anterior.
      return name === "sat04_form" && args!.p_form === id(OPEN) && ++reads > 1
        ? { data: stale, error: null, status: 200 } : reply;
    };
    await refresh();
    release();
    await waitFor(() => expect(counter("Votos pendentes")).toBe("2"));
    expect(article()).toContain("Desconsiderado");
  });

  it("sem outras pendências, mantém o voto aberto e termina sem sucessor", async () => {
    const s = await votes(late());
    const release = stall();
    for (const form of s.forms) Object.assign(form.answers[0], { state: "blank", version: 2 });
    await refresh();
    expect(article()).toContain("Em branco");
    release();
    await waitFor(() => expect(counter("Votos pendentes")).toBe("0"));
    expect(screen.queryByText(/não está mais disponível/)).toBeNull();
    expect(button("Pular").disabled).toBe(true);
  });

  it("informa o voto indisponível quando a releitura não o devolve", async () => {
    const s = await votes(late());
    fireEvent.click(button("Marcar em branco"));
    const release = stall();
    s.forms.splice(OPEN - 1, 1);
    await refresh().catch(() => {});
    await screen.findByText(/não está mais disponível/);
    expect(button("Salvar").disabled).toBe(true);
    release();
    await waitFor(() => expect(progress()).toBeNull());
    expect(button("Salvar").disabled).toBe(true);
  });

  it("mostra a negação da releitura sem apresentar a fila como completa", async () => {
    const s = await votes(late());
    s.control.denied = true;
    fireEvent.click(button("Atualizar fila"));
    await screen.findAllByText(/indisponível para a sessão/i);
    expect(progress()).toBeNull();
  });

  it("trocar o filtro durante a carga descarta o voto retido", async () => {
    await votes(late());
    const release = stall();
    await refresh();
    fireEvent.change(screen.getByLabelText("Ocorrências"), { target: { value: "all" } });
    await waitFor(() => expect(row()).toContain(id(1)));
    release();
    await waitFor(() => expect(progress()).toBeNull());
    expect(row()).toContain(id(1));
    expect(waiting()).toBeNull();
  });
});

describe("Atualizar fila nos comentários", { timeout: 60000 }, () => {
  const field = () => screen.getByLabelText("Transcrição", { selector: "textarea" }) as HTMLTextAreaElement;
  const enabled = () => waitFor(() => expect(field().disabled).toBe(false));

  async function open() {
    const s = synthetic(net, { forms: 40 });
    s.forms.slice(0, OPEN - 1).forEach(f => Object.assign(f, { comment_state: "dismissed" }));
    render(<Comments fixedCampaign={R} initialPending/>);
    await waitFor(() => expect(counter("Aguardando transcrição")).toBe("10"));
    await enabled();
    fireEvent.change(field(), { target: { value: "rascunho" } });
    return s;
  }

  it("libera o editor, salva durante a carga e libera a navegação ao alcançar o item", async () => {
    const s = await open();
    const release = stall();
    fireEvent.click(button("Atualizar fila"));
    await waitFor(() => expect(waiting()).toBeTruthy());
    await enabled();
    expect(field().value).toBe("rascunho");
    expect(button("Pular").disabled).toBe(true);
    expect(button("Salvar e próximo").disabled).toBe(true);
    expect(counter("Aguardando transcrição")).toBe("…");
    fireEvent.click(button("Salvar"));
    await screen.findByText("Comentário salvo.", { exact: false });
    expect(s.forms[OPEN - 1].body).toBe("rascunho");
    await enabled();
    release();
    await waitFor(() => expect(counter("Transcritos")).toBe("1"));
    await enabled();
    expect(field().value).toBe("rascunho");
    expect(button("Pular").disabled).toBe(false);
    fireEvent.click(button("Pular"));
    await waitFor(() => expect(row()).toContain(id(32)));
  });

  it("preserva o rascunho quando outro operador mudou o item", async () => {
    const s = await open();
    Object.assign(s.forms[OPEN - 1], { comment_state: "transcribed", body: "de outra pessoa", comment_version: 2 });
    const release = stall();
    fireEvent.click(button("Atualizar fila"));
    await screen.findByText(/Este comentário mudou no servidor/);
    expect(field().value).toBe("rascunho");
    release();
    await waitFor(() => expect(progress()).toBeNull());
    expect(field().value).toBe("rascunho");
  });

});
