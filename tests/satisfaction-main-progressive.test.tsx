// @vitest-environment jsdom
// Carga das filas operacionais em partes: o primeiro item opera antes do restante chegar.
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { id, R, server as synthetic } from "./satisfaction-main-server";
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

/** Servidor sintético em que os detalhes das fichas acima de `limit` esperam a liberação. */
function gated(count: number, limit: number) {
  const s = synthetic(net, { forms: count });
  const real = net.rpc;
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  let closed = true;
  net.rpc = async (name, args) => {
    if (closed && name === "sat04_form" && Number(String(args!.p_form).slice(-12)) > limit) await gate;
    return real(name, args);
  };
  return { ...s, release: () => { closed = false; open(); } };
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const field = () => screen.getByLabelText("Transcrição", { selector: "textarea" }) as HTMLTextAreaElement;
const counter = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling!.textContent;
const selectedRow = () => document.querySelector('[aria-pressed="true"]')!.textContent!;
const progress = () => screen.queryByText(/Carregando a fila completa/);
const ready = () => waitFor(() => expect(field().disabled).toBe(false));
const state = (value: string) => fireEvent.change(screen.getByLabelText("Estado da transcrição"), { target: { value } });
const votesFree = () => waitFor(() =>
  expect((document.querySelector("fieldset.review-decision") as HTMLFieldSetElement).disabled).toBe(false));

describe("comentários em partes", { timeout: 60000 }, () => {
  it("opera o primeiro item antes do fim e chega a todos os formulários, sem limite em 100", async () => {
    const s = gated(240, 8);
    render(<Comments fixedCampaign={R}/>);
    await ready();
    expect(selectedRow()).toContain(id(1));
    expect(counter("Aguardando transcrição")).toBe("…");
    await waitFor(() => expect(progress()!.textContent).toContain("8 formulários lidos"));
    s.release();
    await waitFor(() => expect(counter("Aguardando transcrição")).toBe("240"));
    expect(progress()).toBeNull();
    // Cada ficha foi lida uma vez, além do detalhe aberto.
    expect(s.args("sat04_form")).toHaveLength(241);
    for (let page = 1; page < 8; page++) {
      fireEvent.click(button("Próxima página"));
      await waitFor(() => expect(selectedRow()).toContain(id(page * 30 + 1)));
    }
    expect(document.querySelector(".comment-list")!.textContent).toContain(id(240));
  });

  it("não informa fila vazia enquanto o filtro ainda pode encontrar itens", async () => {
    const s = gated(120, 8);
    Object.assign(s.forms[99], { comment_state: "dismissed" });
    render(<Comments fixedCampaign={R}/>);
    await ready();
    state("dismissed");
    await screen.findByText("Carregando…");
    expect(screen.queryByText("Nenhum comentário encontrado")).toBeNull();
    s.release();
    await waitFor(() => expect(selectedRow()).toContain(id(100)));
    await waitFor(() => expect(counter("Falsos positivos")).toBe("1"));
    state("transcribed");
    await screen.findByText("Nenhum comentário encontrado");
  });

  it("salva e avança além do que já chegou sem abrir outro formulário", async () => {
    const s = gated(40, 4);
    render(<Comments fixedCampaign={R} initialPending/>);
    await ready();
    for (let i = 1; i <= 4; i++) {
      await ready();
      expect(selectedRow()).toContain(id(i));
      fireEvent.change(field(), { target: { value: "texto " + i } });
      fireEvent.click(button("Salvar e próximo"));
      await waitFor(() => expect(s.forms[i - 1].body).toBe("texto " + i));
      if (i < 4) await waitFor(() => expect(selectedRow()).toContain(id(i + 1)));
    }
    // O sucessor ainda não chegou: o item salvo fica bloqueado, sem voltar a um anterior.
    await waitFor(() => expect(field().disabled).toBe(true));
    expect(selectedRow()).toContain(id(4));
    expect(progress()).toBeTruthy();
    expect(screen.queryByText("Nenhum comentário encontrado")).toBeNull();
    s.release();
    await waitFor(() => expect(selectedRow()).toContain(id(5)));
    await waitFor(() => expect(counter("Transcritos")).toBe("4"));
    expect(counter("Aguardando transcrição")).toBe("36");
  });

  it("mostra a falha no meio da carga, preserva o rascunho e retoma do ponto parado", async () => {
    const s = gated(40, 8);
    render(<Comments fixedCampaign={R}/>);
    await ready();
    fireEvent.change(field(), { target: { value: "meu rascunho" } });
    s.fail.add("sat04_form");
    s.release();
    await screen.findByText(/conexão com o servidor falhou/i);
    expect(field().value).toBe("meu rascunho");
    expect(counter("Aguardando transcrição")).toBe("…");
    const mark = s.mark();
    fireEvent.click(button("Tentar novamente"));
    await waitFor(() => expect(counter("Aguardando transcrição")).toBe("40"));
    expect(field().value).toBe("meu rascunho");
    // Somente as 32 fichas que faltavam.
    expect(s.since(mark).sat04_form).toBe(32);
  });

  it("Atualizar fila reencontra o item aberto e o rascunho durante a carga", async () => {
    const s = gated(80, 40);
    render(<Comments fixedCampaign={R}/>);
    await ready();
    s.release();
    await waitFor(() => expect(counter("Aguardando transcrição")).toBe("80"));
    fireEvent.click(button("Próxima página"));
    await waitFor(() => expect(selectedRow()).toContain(id(31)));
    await ready();
    fireEvent.change(field(), { target: { value: "rascunho" } });
    fireEvent.click(button("Atualizar fila"));
    await waitFor(() => expect(counter("Aguardando transcrição")).toBe("80"));
    await ready();
    // O editor libera antes; a linha aparece quando a carga alcança o item.
    await waitFor(() => expect(document.querySelector('[aria-pressed="true"]')?.textContent).toContain(id(31)));
    expect(field().value).toBe("rascunho");
  });

  it("trocar o filtro durante a carga não aplica a resposta anterior, e sair interrompe as leituras", async () => {
    const s = gated(120, 8);
    Object.assign(s.forms[1], { comment_state: "dismissed" });
    const view = render(<Comments fixedCampaign={R}/>);
    await ready();
    state("dismissed");
    await waitFor(() => expect(selectedRow()).toContain(id(2)));
    state("pending");
    await waitFor(() => expect(selectedRow()).toContain(id(1)));
    state("dismissed");
    await waitFor(() => expect(selectedRow()).toContain(id(2)));
    view.unmount();
    const mark = s.mark();
    s.release();
    await new Promise(resolve => setTimeout(resolve, 100));
    // Só chegam as respostas já pedidas (até quatro por carga descartada): nenhuma leitura nova.
    expect(s.since(mark).sat04_form ?? 0).toBeLessThanOrEqual(16);
    expect(s.since(mark).sat04_forms).toBeUndefined();
  });
});

describe("votos em partes", { timeout: 60000 }, () => {
  it("opera e salva durante a carga e mantém filtros e totais da pesquisa inteira", async () => {
    const s = gated(130, 8);
    render(<Review campaign={R} params={new URLSearchParams()}/>);
    await waitFor(() => button("Marcar em branco"));
    await votesFree();
    expect(counter("Votos pendentes")).toBe("…");
    expect(screen.queryByText("Nenhum voto aguardando revisão")).toBeNull();
    fireEvent.click(button("Marcar em branco"));
    fireEvent.click(button("Salvar e próximo"));
    await waitFor(() => expect(s.forms[0].answers[0].state).toBe("blank"));
    await votesFree();
    expect(counter("Votos pendentes")).toBe("…");
    s.release();
    await waitFor(() => expect(counter("Votos pendentes")).toBe("1.039"));
    expect(progress()).toBeNull();
  });

  it("Atualizar fila não dá o voto aberto como indisponível antes de reencontrá-lo", async () => {
    const s = gated(20, 20);
    render(<Review campaign={R} params={new URLSearchParams()}/>);
    await waitFor(() => button("Marcar em branco"));
    await votesFree();
    for (let i = 0; i < 10; i++) { fireEvent.click(button("Pular")); await votesFree(); }
    const open = selectedRow();
    fireEvent.click(button("Marcar em branco"));
    fireEvent.click(button("Atualizar fila"));
    await waitFor(() => expect(button("Atualizar fila").disabled).toBe(false));
    expect(screen.queryByText(/não está mais disponível/)).toBeNull();
    expect(selectedRow()).toBe(open);
    expect(button("Salvar").disabled).toBe(false);
    s.release();
  });
});
