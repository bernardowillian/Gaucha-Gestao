// @vitest-environment jsdom
// Consistência das filas operacionais sob outro operador, falhas e filtros: telas e adaptador reais.
// PDF e recortes privados são substituídos: estes testes não validam as evidências.
import React, { type ComponentProps } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { indicatorsFor } from "../apps/web/src/modules/satisfaction/model";
import { Comments } from "../apps/web/src/modules/satisfaction/legacy/Comments";
import { Review } from "../apps/web/src/modules/satisfaction/legacy/Review";
import { PageRecovery } from "../apps/web/src/modules/satisfaction/legacy/PageRecovery";
import { QueueSnapshot } from "../apps/web/src/modules/satisfaction/legacy/snapshot";
import { request } from "../apps/web/src/modules/satisfaction/legacy/api";
import { codes, id, R, R2, server, type Args } from "./satisfaction-main-server";

configure({ asyncUtilTimeout: 8000 });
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
        net.rpc(name, args as Args).then(ok, no) };
    return call;
  } }),
} }));

beforeAll(() => { window.scrollTo = () => {}; Element.prototype.scrollIntoView = () => {}; });
afterEach(cleanup);

const labels = Object.fromEntries(indicatorsFor("modelo_01"));
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = (name: string) => fireEvent.click(button(name));
const counter = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling!.textContent;
const select = (label: RegExp) => screen.getByLabelText(label, { selector: "select" }) as HTMLSelectElement;
const choose = (label: RegExp, value: string) => fireEvent.change(select(label), { target: { value } });
const heading = (page: number) => screen.queryByRole("heading", { level: 2, name: `E.pdf · Página ${page}` });
const option = (code: string, name: string) =>
  within(screen.getByRole("group", { name: labels[code] })).getByRole("checkbox", { name }) as HTMLInputElement;
const idle = () => waitFor(() => expect(button("Atualizar fila").disabled).toBe(false));

const campaign = { id: R, form_model: "modelo_01", status: "open", unit_active: true, name: "S" } as ComponentProps<typeof PageRecovery>["campaign"];
async function openRecovery(params = "") {
  render(<PageRecovery campaign={campaign} params={new URLSearchParams(params)}/>);
  await idle();
}
async function refresh() {
  click("Atualizar fila");
  await idle();
}
/** Preenche todos os indicadores e o comentário da página aberta. */
function fill(name = "Satisfeito") {
  for (const code of codes) fireEvent.click(option(code, name));
  fireEvent.change(select(/^Situação do comentário/), { target: { value: "none" } });
}
/** Recuperação feita por outro operador na mesma página. */
function other(s: ReturnType<typeof server>, page: number, marks: Record<string, string[]> = {}, text: string | null = null) {
  const row = s.pages[page - 1], form = s.forms.find(f => f.id === row.form_id);
  s.decide({ p_page: page, p_version: row.recovery_version, p_action: "save", p_reason: null,
    p_answer_versions: form ? Object.fromEntries(form.answers.map(a => [a.indicator, a.version])) : null,
    p_answers: { marks: { ...Object.fromEntries(codes.map(code => [code, ["satisfeito"]])), ...marks },
      comment: text ? "transcribe" : "none", text, comment_version: form?.comment_version ?? 0 } });
}
const answersOf = (s: ReturnType<typeof server>, page: number) =>
  Object.fromEntries(s.forms.find(f => f.page_number === page)!.answers.map(a => [a.indicator, a.final_option]));

const checked = () => codes.map(code => ["Muito satisfeito", "Satisfeito", "Razoável", "Insatisfeito", "Muito insatisfeito", "Em branco"]
  .filter(name => option(code, name).checked).join("+"));
const statesOf = (s: ReturnType<typeof server>) => s.forms[0].answers.map(a => a.state);
async function undo() {
  click("Desfazer recuperação");
  fireEvent.change(screen.getByLabelText("Justificativa"), { target: { value: "sintética" } });
  click("Confirmar decisão");
  await screen.findByText("Recuperação desfeita.");
  await idle();
}
const assertUndecided = () => {
  expect(checked()).toEqual(codes.map(() => ""));
  expect(select(/^Situação do comentário/).value).toBe("");
  expect(counter("Em branco")).toBe("0");
  expect(counter("Campos sem decisão")).toBe("8");
  expect(button("Salvar recuperação").disabled).toBe(true);
  expect(button("Salvar e próximo").disabled).toBe(true);
};

describe("desfazer recuperação não preenche respostas (R01)", { timeout: 40000 }, () => {
  it("após desfazer a primeira recuperação, a página volta sem decisões, também ao atualizar e reabrir", async () => {
    const s = server(net, { forms: 0, pages: 2 });
    await openRecovery("arquivo=doc&pagina=1");
    fill();
    click("Salvar recuperação");
    await waitFor(() => expect(button("Desfazer recuperação")).toBeTruthy());
    await idle();
    await undo();
    assertUndecided();
    expect(statesOf(s)).toEqual(codes.map(() => "excluded"));
    expect(s.args("sat05_decide_page")).toHaveLength(2);
    await refresh();
    assertUndecided();
    cleanup();
    await openRecovery("arquivo=doc&pagina=1");
    assertUndecided();
  });

  it("salvar de novo depois de desfazer grava somente o que o operador decidiu", async () => {
    const s = server(net, { forms: 0, pages: 1 });
    other(s, 1);
    await openRecovery("arquivo=doc&pagina=1");
    await undo();
    fill();
    fireEvent.click(option(codes[0], "Satisfeito"));
    fireEvent.click(option(codes[0], "Em branco"));
    click("Salvar recuperação");
    await waitFor(() => expect(s.pages[0].recovery_version).toBe(3));
    await idle();
    expect(statesOf(s)).toEqual(["blank", ...codes.slice(1).map(() => "valid")]);
    cleanup();
    await openRecovery("arquivo=doc&pagina=1");
    expect(checked()).toEqual(["Em branco", ...codes.slice(1).map(() => "Satisfeito")]);
    expect(select(/^Situação do comentário/).value).toBe("none");
    expect(counter("Em branco")).toBe("1");
  });

  it("cancelar o desfazimento não grava nem altera as respostas", async () => {
    const s = server(net, { forms: 0, pages: 1 });
    other(s, 1, { [codes[0]]: [] });
    await openRecovery("arquivo=doc&pagina=1");
    const before = checked();
    click("Desfazer recuperação");
    click("Cancelar");
    expect(checked()).toEqual(before);
    expect(before[0]).toBe("Em branco");
    expect(s.args("sat05_decide_page")).toEqual([]);
  });

  it("voto pendente, inválido ou desconsiderado na revisão não aparece como Em branco", async () => {
    const s = server(net, { forms: 0, pages: 1 });
    other(s, 1, { [codes[3]]: [] });
    ["pending", "invalid", "excluded"].forEach((state, i) =>
      Object.assign(s.forms[0].answers[i], { state, final_option: null, version: 2 }));
    await openRecovery("arquivo=doc&pagina=1");
    expect(checked().slice(0, 5)).toEqual(["", "", "", "Em branco", "Satisfeito"]);
    expect(counter("Campos sem decisão")).toBe("3");
    expect(button("Salvar recuperação").disabled).toBe(true);
  });

  it("desfazer uma segunda recuperação mostra as respostas que o servidor restaurou", async () => {
    const s = server(net, { forms: 0, pages: 1 });
    other(s, 1, { [codes[0]]: [] });
    other(s, 1, { [codes[0]]: ["razoavel"] });
    await openRecovery("arquivo=doc&pagina=1");
    await undo();
    expect(checked().slice(0, 2)).toEqual(["Em branco", "Satisfeito"]);
    // R02: a primeira recuperação registrou "Não existe comentário"; a situação dela é restaurada.
    expect(select(/^Situação do comentário/).value).toBe("none");
  });
});

describe("recuperação de páginas", { timeout: 40000 }, () => {
  it("com lote filtrado, a página recuperada sai da fila e os contadores acompanham (A01)", async () => {
    const s = server(net, { forms: 0, pages: 4, batch: page => page < 4 ? "b" : "b2" });
    await openRecovery();
    choose(/^Lote/, "b");
    await idle();
    expect(counter("Aguardando recuperação")).toBe("3");
    fill();
    const mark = s.mark();
    click("Salvar e próximo");
    await waitFor(() => expect(heading(2)).toBeTruthy());
    await idle();
    expect(counter("Aguardando recuperação")).toBe("2");
    expect(counter("Recuperada manualmente")).toBe("1");
    expect(screen.queryByRole("button", { name: /Página 1/ })).toBeNull();
    // Sem nova varredura: só a página decidida e a aberta em seguida.
    expect(s.args("sat06_pages", mark).map(a => a.p_page)).toEqual([1, 2]);
  });

  it("a recuperação que cria a ficha associa o form_id e carrega o histórico dela", async () => {
    const s = server(net, { forms: 0, pages: 2 });
    await openRecovery("arquivo=doc&pagina=1");
    fill();
    const mark = s.mark();
    click("Salvar recuperação");
    await waitFor(() => expect(button("Desfazer recuperação")).toBeTruthy());
    await idle();
    expect(s.pages[0].form_id).toBeTruthy();
    expect(s.args("sat04_form", mark)).toContainEqual({ p_form: s.pages[0].form_id });
    expect(screen.getByText(/· Recuperação salva$/, { selector: "li" })).toBeTruthy();
    expect(option(codes[0], "Satisfeito").checked).toBe(true);
  });

  it.each([
    ["Desfazer recuperação", "Aguardando recuperação", "arquivo=doc&pagina=1"],
    ["Desconsiderar página", "Desconsiderada", ""],
    ["Necessita nova digitalização", "Aguardando nova digitalização", ""],
  ])("%s mantém fila e contadores consistentes com o lote filtrado", async (action, total, params) => {
    const s = server(net, { forms: 0, pages: 3 });
    if (params) other(s, 1);
    await openRecovery(params);
    choose(/^Lote/, "b");
    await idle();
    if (params) { choose(/^Estado da recuperação/, "recovered"); await idle(); }
    click(action);
    fireEvent.change(screen.getByLabelText("Justificativa"), { target: { value: "sintética" } });
    click("Confirmar decisão");
    await waitFor(() => expect(s.pages[0].recovery_version).toBe(params ? 2 : 1));
    await idle();
    expect(counter(total)).toBe(params ? "3" : "1");
    expect(screen.queryByRole("button", { name: /Página 1(?!\d)/ })).toBeNull();
  });

  it("a restauração feita em outra tela aparece em Atualizar fila", async () => {
    const s = server(net, { forms: 0, pages: 2 });
    s.pages[0].disposition = "disregarded";
    await openRecovery();
    expect(counter("Desconsiderada")).toBe("1");
    s.decide({ p_page: 1, p_version: 0, p_action: "restore", p_reason: "sintética", p_answers: null, p_answer_versions: null });
    await refresh();
    expect(counter("Desconsiderada")).toBe("0");
    expect(counter("Aguardando recuperação")).toBe("2");
  });

  it.each([[3, "Pular"], [2, "Pular"]])("avança ao sucessor quando o item aberto sai da fila (%i páginas, A03)", async (pages, action) => {
    const s = server(net, { forms: 0, pages });
    await openRecovery();
    other(s, 1);
    await refresh();
    expect(heading(1)).toBeTruthy();
    expect(button(action).disabled).toBe(false);
    click(action);
    await waitFor(() => expect(heading(2)).toBeTruthy());
  });

  it("incorpora o que outro operador mudou e conserva só o que foi editado (A04)", async () => {
    const s = server(net, { forms: 0, pages: 1 });
    other(s, 1, {}, "original");
    await openRecovery("arquivo=doc&pagina=1");
    fireEvent.click(option(codes[0], "Satisfeito"));
    fireEvent.click(option(codes[0], "Razoável"));
    other(s, 1, { [codes[1]]: ["insatisfeito"] }, "de outro operador");
    await refresh();
    await screen.findByText(/Esta página mudou no servidor/);
    expect(screen.queryByText(/sua resposta/i)).toBeNull();
    click("Manter minhas respostas");
    expect(option(codes[1], "Insatisfeito").checked).toBe(true);
    expect((screen.getByLabelText("Transcrição") as HTMLTextAreaElement).value).toBe("de outro operador");
    click("Salvar recuperação");
    await waitFor(() => expect(s.pages[0].recovery_version).toBe(3));
    expect(answersOf(s, 1)).toMatchObject({ [codes[0]]: "razoavel", [codes[1]]: "insatisfeito" });
    expect(s.forms[0].body).toBe("de outro operador");
  });

  it.each([["Manter minhas respostas", "razoavel", "meu texto"], ["Usar a versão atual", "insatisfeito", "texto alheio"]])(
    "no mesmo campo, mostra os dois valores antes da escolha: %s (A04)", async (choice, expected, text) => {
      const s = server(net, { forms: 0, pages: 1 });
      other(s, 1, {}, "original");
      await openRecovery("arquivo=doc&pagina=1");
      fireEvent.click(option(codes[0], "Satisfeito"));
      fireEvent.click(option(codes[0], "Razoável"));
      fireEvent.change(screen.getByLabelText("Transcrição"), { target: { value: "meu texto" } });
      other(s, 1, { [codes[0]]: ["insatisfeito"] }, "texto alheio");
      await refresh();
      expect(await screen.findByText(`${labels[codes[0]]} · sua resposta: Razoável · atual: Insatisfeito`)).toBeTruthy();
      expect(screen.getByText("Comentário · sua resposta: meu texto · atual: texto alheio")).toBeTruthy();
      click(choice);
      click("Salvar recuperação");
      await waitFor(() => expect(s.pages[0].recovery_version).toBe(3));
      expect(answersOf(s, 1)[codes[0]]).toBe(expected);
      expect(s.forms[0].body).toBe(text);
    });

  it.each(["sat06_pages", "sat04_form"])("separa a decisão salva da releitura que falhou em %s (A05)", async failing => {
    const s = server(net, { forms: 0, pages: 2 });
    await openRecovery();
    fill();
    s.control.failAfterWrite = failing;
    click("Salvar recuperação");
    await screen.findByText(/A decisão foi salva, mas a tela não pôde ser atualizada/);
    expect(screen.getByText("Recuperação salva.")).toBeTruthy();
    // Sem a releitura não há o que gravar: as versões da tela são anteriores.
    expect(screen.queryByRole("button", { name: "Salvar recuperação" })).toBeNull();
    expect(option(codes[0], "Satisfeito").checked).toBe(true);
    const mark = s.mark();
    click("Tentar novamente");
    await waitFor(() => expect(screen.queryByText(/A decisão foi salva/)).toBeNull());
    await idle();
    expect(s.args("sat05_decide_page", mark)).toEqual([]);
    expect(s.args("sat05_decide_page")).toHaveLength(1);
    expect(counter("Recuperada manualmente")).toBe("1");
  });

  it("repete a gravação sem resposta com o mesmo identificador", async () => {
    const s = server(net, { forms: 0, pages: 2 });
    await openRecovery();
    fill();
    s.fail.add("sat05_decide_page");
    click("Salvar recuperação");
    await screen.findByText(/conexão com o servidor falhou/i);
    expect(screen.queryByText("Recuperação salva.")).toBeNull();
    await idle();
    click("Salvar recuperação");
    await waitFor(() => expect(s.pages[0].recovery_version).toBe(1));
    const [first, second] = s.args("sat05_decide_page");
    expect(second.p_request).toBe(first.p_request);
  });

  it("volta à página anterior quando a última da fila é esvaziada", async () => {
    server(net, { forms: 0, pages: 31 });
    await openRecovery();
    click("Próxima página");
    await waitFor(() => expect(heading(31)).toBeTruthy());
    await idle();
    fill();
    click("Salvar e próximo");
    await waitFor(() => expect(heading(30)).toBeTruthy());
    expect(counter("Aguardando recuperação")).toBe("30");
  });

  it("Atualizar fila relê as opções de lote e o histórico aberto, preservando o rascunho (A06)", async () => {
    const s = server(net, { forms: 0, pages: 2 });
    await openRecovery();
    fireEvent.click(option(codes[0], "Satisfeito"));
    s.batches.push({ ...s.batches[0], id: "novo", number: 7 });
    other(s, 1);
    await refresh();
    expect(within(select(/^Lote/)).getByRole("option", { name: "Lote 7" })).toBeTruthy();
    expect(screen.getByText(/· Recuperação salva$/, { selector: "li" })).toBeTruthy();
    expect(option(codes[0], "Satisfeito").checked).toBe(true);
  });

  it("a revogação durante a atualização é informada, preserva o rascunho e não grava", async () => {
    const s = server(net, { forms: 0, pages: 2 });
    await openRecovery();
    fireEvent.click(option(codes[0], "Satisfeito"));
    s.control.denied = true;
    await refresh();
    expect(screen.getByText(/indisponível para a sessão ou unidade atual/)).toBeTruthy();
    expect(option(codes[0], "Satisfeito").checked).toBe(true);
    expect(s.args("sat05_decide_page")).toEqual([]);
  });
  const justification = () => screen.getByLabelText("Justificativa") as HTMLInputElement;
  const justify = (value: string) => fireEvent.change(justification(), { target: { value } });

  it.each(["Manter minhas respostas", "antes da escolha"])(
    "a confirmação de desfazer não vale para a versão que outro operador gravou: %s (N01)", async moment => {
      const s = server(net, { forms: 0, pages: 1 });
      other(s, 1);
      await openRecovery("arquivo=doc&pagina=1");
      click("Desfazer recuperação");
      justify("antiga");
      other(s, 1, { [codes[0]]: ["insatisfeito"] });
      await refresh();
      await screen.findByText(/Esta página mudou no servidor ·/);
      if (moment === "Manter minhas respostas") click(moment);
      expect(screen.getByText(/refaça a confirmação/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Confirmar decisão" })).toBeNull();
      expect(screen.queryByLabelText("Justificativa")).toBeNull();
      expect(s.args("sat05_decide_page")).toEqual([]);
      if (moment !== "Manter minhas respostas") {
        // Nova decisão só depois de adotar a versão atual.
        expect(button("Desfazer recuperação").disabled).toBe(true);
        click("Manter minhas respostas");
      }
      expect(option(codes[0], "Insatisfeito").checked).toBe(true);
      click("Desfazer recuperação");
      expect(justification().value).toBe("");
      justify("sobre a atual");
      click("Confirmar decisão");
      await waitFor(() => expect(s.pages[0].recovery_version).toBe(3));
      expect(s.args("sat05_decide_page")).toEqual([expect.objectContaining({ p_version: 2, p_reason: "sobre a atual" })]);
    });

  it.each([["Desconsiderar página", "disregard"], ["Necessita nova digitalização", "rescan"]])(
    "%s exige nova confirmação após mudança concorrente e conserva o rascunho (N01)", async (action, code) => {
      const s = server(net, { forms: 0, pages: 1 });
      await openRecovery();
      fireEvent.click(option(codes[0], "Satisfeito"));
      click(action);
      justify("antiga");
      s.decide({ p_page: 1, p_version: 0, p_action: "pending", p_reason: "outro", p_answers: null, p_answer_versions: null });
      await refresh();
      await screen.findByText(/Esta página mudou no servidor ·/);
      click("Manter minhas respostas");
      expect(screen.queryByRole("button", { name: "Confirmar decisão" })).toBeNull();
      expect(s.args("sat05_decide_page")).toEqual([]);
      expect(option(codes[0], "Satisfeito").checked).toBe(true);
      const allow = vi.spyOn(window, "confirm").mockReturnValue(true);
      click(action);
      justify("nova");
      click("Confirmar decisão");
      await waitFor(() => expect(s.pages[0].recovery_version).toBe(2));
      expect(s.args("sat05_decide_page")).toEqual([expect.objectContaining({ p_action: code, p_version: 1, p_reason: "nova" })]);
      allow.mockRestore();
    });

  it("a confirmação continua válida quando Atualizar fila não traz mudança (N01)", async () => {
    const s = server(net, { forms: 0, pages: 1 });
    await openRecovery();
    click("Desconsiderar página");
    justify("sintética");
    await refresh();
    expect(justification().value).toBe("sintética");
    click("Confirmar decisão");
    await waitFor(() => expect(s.pages[0].recovery_version).toBe(1));
  });

  it.each(["lista", "Pular"])("navegar (%s) após releitura falha reconcilia fila e contadores sem gravar (N02)", async way => {
    const s = server(net, { forms: 0, pages: 3 });
    await openRecovery();
    fill();
    s.control.failAfterWrite = "sat06_pages";
    click("Salvar recuperação");
    await screen.findByText(/A decisão foi salva, mas a tela não pôde ser atualizada/);
    await idle();
    const go = () => way === "lista" ? fireEvent.click(screen.getByRole("button", { name: /Página 2/ })) : click(way);
    // A navegação que também falha não esconde a pendência.
    s.fail.add("sat06_pages");
    go();
    await idle();
    expect(screen.getByText(/A decisão foi salva/)).toBeTruthy();
    expect(heading(1)).toBeTruthy();
    go();
    await waitFor(() => expect(heading(2)).toBeTruthy());
    await idle();
    expect(screen.queryByText(/A decisão foi salva/)).toBeNull();
    expect(counter("Aguardando recuperação")).toBe("2");
    expect(counter("Recuperada manualmente")).toBe("1");
    expect(screen.queryByRole("button", { name: /Página 1/ })).toBeNull();
    expect(s.args("sat05_decide_page")).toHaveLength(1);
  });

  it("trocar de filtro com a releitura pendente mantém Tentar novamente no filtro atual (N02)", async () => {
    const s = server(net, { forms: 0, pages: 3 });
    await openRecovery();
    fill();
    s.control.failAfterWrite = "sat06_pages";
    click("Salvar recuperação");
    await screen.findByText(/A decisão foi salva/);
    await idle();
    s.fail.add("sat06_pages");
    choose(/^Estado da recuperação/, "recovered");
    await idle();
    // A primeira é a da releitura pendente; a outra, a do erro do filtro.
    fireEvent.click(screen.getAllByRole("button", { name: "Tentar novamente" })[0]);
    await waitFor(() => expect(screen.queryByText(/A decisão foi salva/)).toBeNull());
    await idle();
    expect(heading(1)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Página 2/ })).toBeNull();
    expect(s.args("sat05_decide_page")).toHaveLength(1);
  });

  it("Atualizar fila volta um lote quando outro operador esvazia a última página (N03)", async () => {
    const s = server(net, { forms: 0, pages: 31 });
    await openRecovery();
    click("Próxima página");
    await waitFor(() => expect(heading(31)).toBeTruthy());
    await idle();
    fireEvent.click(option(codes[0], "Satisfeito"));
    other(s, 31);
    await refresh();
    expect(screen.getByRole("button", { name: /Página 30(?!\d)/ })).toBeTruthy();
    expect(counter("Aguardando recuperação")).toBe("30");
    expect(heading(31)).toBeTruthy();
    expect(option(codes[0], "Satisfeito").checked).toBe(true);
  });
});

describe("votos", { timeout: 40000 }, () => {
  const open = async (s: ReturnType<typeof server>) => {
    render(<Review campaign={R} params={new URLSearchParams()}/>);
    await waitFor(() => button("Marcar em branco"));
    await idle();
    return s;
  };

  it("reconcilia o voto que outro operador resolveu e saiu dos pendentes (A02)", async () => {
    const s = await open(server(net, { forms: 2 }));
    click("Marcar em branco");
    Object.assign(s.forms[0].answers[0], { state: "excluded", version: 2 });
    await refresh();
    await screen.findByText(/Este voto mudou no servidor · Desconsiderado/);
    expect(counter("Votos pendentes")).toBe("15");
    click("Manter minha escolha");
    click("Salvar");
    await waitFor(() => expect(s.forms[0].answers[0]).toMatchObject({ state: "blank", version: 3 }));
  });

  it("avisa quando o voto retido deixou de existir na pesquisa", async () => {
    const s = await open(server(net, { forms: 2 }));
    click("Marcar em branco");
    s.forms[0].published = false;
    await refresh();
    expect(await screen.findByText(/Este voto não está mais disponível/)).toBeTruthy();
    expect(button("Salvar").disabled).toBe(true);
  });

  it("informa a releitura que falhou sem desfazer a decisão confirmada", async () => {
    const s = await open(server(net, { forms: 2 }));
    click("Marcar em branco");
    s.control.failAfterWrite = "sat04_form";
    click("Salvar");
    await screen.findByText(/conexão com o servidor falhou/i);
    expect(screen.getByText("Decisão salva.")).toBeTruthy();
    expect(s.forms[0].answers[0].state).toBe("blank");
    click("Tentar novamente");
    await waitFor(() => expect(counter("Votos pendentes")).toBe("15"));
    expect(s.args("sat04_review_answer")).toHaveLength(1);
  });

  it("Atualizar fila relê o histórico expandido e as opções de lote (A06)", async () => {
    const s = await open(server(net, { forms: 2 }));
    const details = screen.getByText("Histórico de leituras e decisões").parentElement as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    await waitFor(() => expect(within(details).queryByText("Carregando histórico…")).toBeNull());
    s.batches.push({ ...s.batches[0], id: "novo", number: 7 });
    s.forms[0].answer_history.push({ indicator: codes[0], previous_state: "pending", previous_option: null,
      state: "blank", final_option: null, decided_at: "2026-12-02T00:00:00Z" });
    await refresh();
    await waitFor(() => expect(within(details).getByText(/Pendente → Em branco/)).toBeTruthy());
    await waitFor(() => expect(within(select(/^Lote/)).getByRole("option", { name: /^Lote 7/ })).toBeTruthy());
  });

  it("ignora a leitura atrasada de um filtro já trocado", async () => {
    const s = await open(server(net, { forms: 2, pages: 2, batch: page => page === 1 ? "b" : "b2" }));
    const release = s.hold("sat04_forms");
    click("Atualizar fila");
    await waitFor(() => expect(select(/^Lote/).options.length).toBe(3));
    choose(/^Lote/, "b2");
    await waitFor(() => expect(counter("Votos pendentes")).toBe("8"));
    release();
    await idle();
    expect(counter("Votos pendentes")).toBe("8");
    expect(document.querySelector(".review-source")!.textContent).toContain("Lote 2");
  });

  it("não mistura pesquisas quando a anterior responde depois da troca", async () => {
    const s = server(net, { forms: 2 });
    s.forms[1].research_id = R2;
    const release = s.hold("sat04_forms");
    const view = render(<Review key={R} campaign={R} params={new URLSearchParams()}/>);
    await waitFor(() => expect(s.args("sat04_forms")).not.toHaveLength(0));
    view.rerender(<Review key={R2} campaign={R2} params={new URLSearchParams()}/>);
    await waitFor(() => expect(counter("Votos pendentes")).toBe("8"));
    release();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(counter("Votos pendentes")).toBe("8");
    expect(document.querySelector(".review-source")!.innerHTML).toContain(id(2));
  });
});

describe("comentários", { timeout: 40000 }, () => {
  it("com mais de 100 formulários, filtros e totais valem para a pesquisa inteira", async () => {
    server(net, { forms: 130 });
    type Queue = { items: { survey_id: string }[]; more: boolean; totals: Record<string, number> };
    const queue = await request<Queue>(`/imports/comments?campaign_id=${R}&state=pending&offset=120`);
    expect(queue.totals.pending).toBe(130);
    expect(queue.items.map(item => item.survey_id)).toEqual(Array.from({ length: 10 }, (_, i) => id(121 + i)));
    expect(queue.more).toBe(false);
    const found = await request<Queue>(`/surveys?campaign_id=${R}&page=115`);
    expect(found.items.map(item => item.survey_id)).toEqual([id(115)]);
  });

  it("a revogação durante a atualização é informada e preserva o rascunho", async () => {
    const s = server(net, { forms: 3 });
    render(<Comments fixedCampaign={R}/>);
    const field = () => screen.getByLabelText("Transcrição", { selector: "textarea" }) as HTMLTextAreaElement;
    await waitFor(() => expect(field().disabled).toBe(false));
    fireEvent.change(field(), { target: { value: "rascunho" } });
    s.control.denied = true;
    click("Atualizar fila");
    await screen.findAllByText(/indisponível para a sessão ou unidade atual/);
    expect(field().value).toBe("rascunho");
    expect(s.args("sat04_review_comment")).toEqual([]);
  });
});

describe("cache das filas", () => {
  const signal = new AbortController().signal;
  type Row = { v: number };
  const older = (next: Row, previous: Row) => next.v < previous.v;
  const deferred = () => {
    let resolve!: (row: Row) => void;
    return { promise: new Promise<Row>(done => { resolve = done; }), resolve };
  };

  it("relê o item em cada coleção que o contém (A01)", async () => {
    const snapshot = new QueueSnapshot();
    const all = await snapshot.read("all", signal, async () => [{ v: 1 }]);
    const lot = await snapshot.read("lot", signal, async () => [{ v: 1 }]);
    snapshot.invalidate("a");
    await snapshot.renew(all, () => "a", signal, async () => ({ v: 2 }), older);
    await snapshot.renew(lot, () => "a", signal, async () => ({ v: 2 }), older);
    expect([all[0].v, lot[0].v]).toEqual([2, 2]);
  });

  it("duas releituras resolvidas em ordem inversa conservam a mais nova", async () => {
    const snapshot = new QueueSnapshot(), rows = await snapshot.read("k", signal, async () => [{ v: 1 }]);
    snapshot.invalidate("a");
    const first = deferred(), second = deferred();
    const early = snapshot.renew(rows, () => "a", signal, () => first.promise, older);
    const late = snapshot.renew(rows, () => "a", signal, () => second.promise, older);
    second.resolve({ v: 3 });
    await late;
    first.resolve({ v: 2 });
    await early;
    expect(rows[0].v).toBe(3);
  });

  it("a invalidação durante uma releitura obriga outra", async () => {
    const snapshot = new QueueSnapshot(), rows = await snapshot.read("k", signal, async () => [{ v: 1 }]);
    snapshot.invalidate("a");
    const first = deferred();
    const running = snapshot.renew(rows, () => "a", signal, () => first.promise, older);
    snapshot.invalidate("a");
    first.resolve({ v: 2 });
    await running;
    const load = vi.fn(async () => ({ v: 3 }));
    await snapshot.renew(rows, () => "a", signal, load, older);
    expect(load).toHaveBeenCalledOnce();
    await snapshot.renew(rows, () => "a", signal, load, older);
    expect(load).toHaveBeenCalledOnce();
  });
});

describe("desfazer restaura a recuperação anterior (R02)", { timeout: 60000 }, () => {
  const comment = () => select(/^Situação do comentário/).value;
  const text = () => (screen.getByLabelText("Transcrição") as HTMLTextAreaElement).value;
  const all = (first: string) => [first, ...codes.slice(1).map(() => "Satisfeito")];
  const openPage = () => openRecovery("arquivo=doc&pagina=1");
  async function reopen() {
    cleanup();
    await openPage();
  }
  /** Marca o primeiro indicador exatamente com estas alternativas. */
  function mark(...names: string[]) {
    for (const name of ["Muito satisfeito", "Satisfeito", "Razoável", "Insatisfeito", "Muito insatisfeito", "Em branco"]) {
      if (option(codes[0], name).checked !== names.includes(name)) fireEvent.click(option(codes[0], name));
    }
  }
  function situation(value: string, content?: string) {
    fireEvent.change(select(/^Situação do comentário/), { target: { value } });
    if (content) fireEvent.change(screen.getByLabelText("Transcrição"), { target: { value: content } });
  }
  async function save(s: ReturnType<typeof server>) {
    const next = s.pages[0].recovery_version + 1;
    click("Salvar recuperação");
    await waitFor(() => expect(s.pages[0].recovery_version).toBe(next));
    await idle();
  }
  async function first(names: string[], value = "none", content?: string) {
    const s = server(net, { forms: 0, pages: 1 });
    await openPage();
    fill();
    mark(...names);
    situation(value, content);
    await save(s);
    return s;
  }
  const lastSaved = (s: ReturnType<typeof server>) =>
    (s.args("sat05_decide_page").at(-1)!.p_answers as { marks: Record<string, string[]>; comment: string; text: string | null });

  it.each([
    ["A · mesma alternativa consolidada", ["Satisfeito", "Insatisfeito"]],
    ["B · alternativa consolidada diferente", ["Insatisfeito"]],
  ])("%s: volta às marcas anteriores, persiste e salva o que mostra", async (_, second) => {
    const s = await first(["Satisfeito", "Razoável"]);
    mark(...second);
    await save(s);
    await undo();
    const expected = all("Satisfeito+Razoável");
    expect(checked()).toEqual(expected);
    expect(comment()).toBe("none");
    await refresh();
    expect(checked()).toEqual(expected);
    await reopen();
    expect(checked()).toEqual(expected);
    expect(comment()).toBe("none");
    await save(s);
    expect(lastSaved(s).marks[codes[0]]).toEqual(["satisfeito", "razoavel"]);
    expect(lastSaved(s).comment).toBe("none");
    expect(s.forms[0].page_history.map(e => e.action)).toEqual(["save", "save", "undo", "save"]);
    expect((s.forms[0].page_history[1].details.marks as Record<string, string[]>)[codes[0]])
      .toEqual(second.length > 1 ? ["satisfeito", "insatisfeito"] : ["insatisfeito"]);
  });

  it("recuperação, desfazimento e nova recuperação em sequência mantêm a cadeia", async () => {
    const s = await first(["Satisfeito", "Razoável"]);
    mark("Insatisfeito");
    await save(s);
    await undo();
    mark("Muito insatisfeito", "Razoável");
    await save(s);
    await undo();
    expect(checked()).toEqual(all("Satisfeito+Razoável"));
    await save(s);
    mark("Em branco");
    await save(s);
    await undo();
    expect(checked()).toEqual(all("Satisfeito+Razoável"));
  });

  it("depois de desfazer a primeira, a segunda desfeita volta a ficar sem decisões", async () => {
    const s = await first(["Satisfeito", "Razoável"]);
    await undo();
    fill();
    situation("none");
    await save(s);
    await undo();
    assertUndecided();
  });

  it("Em branco explícito anterior é restaurado como Em branco", async () => {
    const s = await first(["Em branco"]);
    mark("Satisfeito", "Razoável");
    await save(s);
    await undo();
    expect(checked()).toEqual(all("Em branco"));
  });

  it("revisão individual entre as recuperações prevalece sobre as marcas antigas", async () => {
    const s = await first(["Satisfeito", "Razoável"]);
    const form = s.forms[0];
    await net.rpc("sat04_review_answer", { p_form: form.id, p_indicator: codes[0], p_version: 1,
      p_state: "valid", p_option: "satisfeito" });
    await refresh();
    mark("Insatisfeito");
    await save(s);
    await undo();
    expect(checked()).toEqual(all("Satisfeito"));
  });

  it.each([
    ["transcrito", "transcribe", "texto anterior"],
    ["pendente", "later", undefined],
    ["inexistente", "none", undefined],
  ])("restaura o comentário anterior %s", async (_, value, content) => {
    const s = await first(["Satisfeito"], value, content);
    situation("transcribe", "texto da segunda");
    await save(s);
    await undo();
    for (const check of [refresh, reopen]) {
      await check();
      expect(comment()).toBe(value);
      if (content) expect(text()).toBe(content);
    }
    await save(s);
    expect(lastSaved(s)).toMatchObject({ comment: value, text: content ?? null });
  });

  it("não desfaz por cima de um comentário revisado por outro operador", async () => {
    const s = await first(["Satisfeito"]);
    situation("later");
    await save(s);
    click("Desfazer recuperação");
    await net.rpc("sat04_review_comment", { p_form: s.forms[0].id, p_version: s.forms[0].comment_version,
      p_state: "transcribed", p_text: "revisão concorrente" });
    fireEvent.change(screen.getByLabelText("Justificativa"), { target: { value: "sintética" } });
    click("Confirmar decisão");
    await screen.findByRole("alert");
    expect(s.forms[0].body).toBe("revisão concorrente");
    expect(s.pages[0]).toMatchObject({ recovery_state: "recovered", recovery_version: 2 });
  });
});
