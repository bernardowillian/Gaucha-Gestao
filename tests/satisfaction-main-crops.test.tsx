// @vitest-environment jsdom
// Recortes das telas operacionais: a página vem da ficha já lida, sem repetir sat04_form.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { codes, id, R, server as synthetic, type Args } from "./satisfaction-main-server";
import { Comments } from "../apps/web/src/modules/satisfaction/legacy/Comments";
import { PrivateCrop } from "../apps/web/src/modules/satisfaction/legacy/PrivateMedia";
import { Review } from "../apps/web/src/modules/satisfaction/legacy/Review";

configure({ asyncUtilTimeout: 15000 });
const auth = vi.hoisted(() => ({ can: () => true, refresh: () => {} }));
const net = vi.hoisted(() => ({ rpc: null as unknown as (name: string, args?: Record<string, unknown>) => Promise<unknown> }));
const storage = vi.hoisted(() => ({ keys: [] as string[] }));
vi.mock("../apps/web/src/core/auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../apps/web/src/modules/satisfaction/legacy/PdfPageViewer", () => ({ PdfPageViewer: () => null, usePageView: () => ({}) }));
vi.mock("../apps/web/src/core/auth/privateStorage", () => ({ fetchPrivateObject: async (_: string, key: string) => {
  storage.keys.push(key);
  return new Response(key);
} }));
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
let urls = 0;
beforeEach(() => {
  storage.keys.length = 0;
  URL.createObjectURL = () => "blob:" + ++urls + "/" + storage.keys.at(-1);
  URL.revokeObjectURL = () => {};
});
afterEach(cleanup);

/** Uma evidência por indicador e uma de comentário em cada página. */
function evidenceServer() {
  const s = synthetic(net, { forms: 3 });
  const real = net.rpc;
  net.rpc = async (name, args?: Args) => {
    const reply = await real(name, args);
    if (name !== "sat06_evidence") return reply;
    const page = args!.p_page;
    return { error: null, status: 200, data: [...codes, "comment"].map((code, i) => ({
      id: String(i).padStart(4, "0"), object_key: `${page}-${code}.png`, recorded_at: null,
      kind: code === "comment" ? "comment" : "answer", indicator: code === "comment" ? null : code,
    })) };
  };
  return s;
}
const image = (alt: RegExp) => screen.getByRole("img", { name: alt }).getAttribute("src")!;
const source = (page: number) => ({ research: R, document: "doc", page });

describe("recortes sem releitura da ficha", { timeout: 60000 }, () => {
  it("votos: nenhum sat04_form por recorte, ao trocar de indicador e de ficha", async () => {
    const s = evidenceServer();
    render(<Review campaign={R} params={new URLSearchParams()}/>);
    await waitFor(() => expect(image(/Recorte da marcação/)).toContain(`1-${codes[0]}.png`));
    await waitFor(() => expect(screen.queryByText(/Carregando a fila completa/)).toBeNull());
    const mark = s.mark();
    for (let i = 1; i <= codes.length; i++) {
      fireEvent.click(screen.getByRole("button", { name: "Pular" }));
      const expected = i < codes.length ? `1-${codes[i]}.png` : `2-${codes[0]}.png`;
      await waitFor(() => expect(image(/Recorte da marcação/)).toContain(expected));
    }
    expect(s.since(mark).sat04_form).toBeUndefined();
    expect(s.since(mark).sat06_evidence).toBe(codes.length);
    expect(s.args("sat06_evidence", mark).at(-1)).toMatchObject({ p_research: R, p_document: "doc", p_page: 2 });
  });

  it("comentários: só a leitura do editor, sem outra para o recorte", async () => {
    const s = evidenceServer();
    render(<Comments fixedCampaign={R}/>);
    await waitFor(() => expect(image(/área manuscrita/)).toContain("1-comment.png"));
    await waitFor(() => expect(screen.queryByText(/Carregando a fila completa/)).toBeNull());
    const mark = s.mark();
    fireEvent.click(screen.getByRole("button", { name: "Pular" }));
    await waitFor(() => expect(image(/área manuscrita/)).toContain("2-comment.png"));
    expect(s.args("sat04_form", mark)).toEqual([{ p_form: id(2) }]);
  });

  it("não apresenta a resposta atrasada de um recorte anterior", async () => {
    const s = evidenceServer();
    const release = s.hold("sat06_evidence");
    const view = render(<PrivateCrop id={id(1)} selector={codes[0]} source={source(1)} alt="Recorte"/>);
    await waitFor(() => expect(s.args("sat06_evidence")).toHaveLength(1));
    view.rerender(<PrivateCrop id={id(2)} selector={codes[0]} source={source(2)} alt="Recorte"/>);
    await waitFor(() => expect(image(/Recorte/)).toContain("2-"));
    release();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(image(/Recorte/)).toContain("2-");
    expect(storage.keys).toEqual([`2-${codes[0]}.png`]);
  });

  it("troca o recorte quando muda só a página de origem", async () => {
    evidenceServer();
    const view = render(<PrivateCrop id={id(1)} selector="comment" source={source(1)} alt="Recorte"/>);
    await waitFor(() => expect(image(/Recorte/)).toContain("1-comment.png"));
    view.rerender(<PrivateCrop id={id(1)} selector="comment" source={source(3)} alt="Recorte"/>);
    expect(screen.queryByRole("img")).toBeNull();
    await waitFor(() => expect(image(/Recorte/)).toContain("3-comment.png"));
  });

  it.each([[undefined], [{ research: R, document: null, page: null }]])(
    "sem contexto completo, consulta a ficha (%o)", async incomplete => {
      const s = evidenceServer();
      render(<PrivateCrop id={id(3)} selector="comment" source={incomplete} alt="Recorte"/>);
      await waitFor(() => expect(image(/Recorte/)).toContain("3-comment.png"));
      expect(s.args("sat04_form")).toEqual([{ p_form: id(3) }]);
    });
});
