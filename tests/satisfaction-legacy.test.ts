import { records } from "../apps/web/src/modules/satisfaction/legacy/records";
import { describe, expect, it, vi } from "vitest";
import { dispatch } from "../apps/web/src/modules/satisfaction/legacy/bridge";
import { focusEvidence, rpc } from "../apps/web/src/modules/satisfaction/api";
import { campaignTabs } from "../apps/web/src/modules/satisfaction/legacy/campaign";

vi.mock("../apps/web/src/modules/satisfaction/api", async (original) => ({ ...await original<object>(), rpc: vi.fn() }));
vi.mock("../apps/web/src/core/client", () => ({ client: null }));

describe("SAT-06-R03 · fronteira do frontend original", () => {
  it("mantém as oito abas na ordem do legado", () => {
    expect(campaignTabs.map(([key]) => key)).toEqual(["visao-geral", "importar", "recuperacao",
      "cadastro-manual", "revisao", "comentarios", "relatorios", "conferencia"]);
  });

  it("recusa exclusão sem confirmação, transferência e alteração de unidade sem chamar RPC", async () => {
    vi.stubGlobal("location", { origin: "http://localhost" });
    try {
      for (const path of ["/campaigns/id", "/units/id/profile", "/imports/documents/id/transfer"]) {
        await expect(dispatch(path, { method: "DELETE" })).rejects.toThrow("indisponível");
      }
      expect(rpc).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it("preserva a versão exibida e propaga o conflito sem repetir a gravação", async () => {
    vi.stubGlobal("location", { origin: "http://localhost" });
    try {
      vi.mocked(rpc).mockRejectedValueOnce(new Error("conflito"));
      await expect(dispatch("/comments/form", { method: "PUT",
        body: JSON.stringify({ version: 7, text: "Sintético", state: "transcribed" }) })).rejects.toThrow("conflito");
      expect(rpc).toHaveBeenCalledExactlyOnceWith("sat04_review_comment", {
        p_form: "form", p_version: 7, p_text: "Sintético", p_state: "transcribed",
      });
    } finally { vi.unstubAllGlobals(); }
  });
});

it("não envia o segmento comments como UUID do lote", async () => {
  vi.mocked(rpc).mockClear().mockResolvedValue([]);
  await records("/imports/comments", new URLSearchParams(), new AbortController().signal,
    [{ id: "pesquisa" } as Parameters<typeof records>[3][number]], [], "GET", {} as Parameters<typeof records>[6]);
  expect(rpc).toHaveBeenCalledWith("sat06_pages", expect.objectContaining({p_batch:null}), expect.any(AbortSignal));
  expect(rpc).toHaveBeenCalledWith("sat04_forms", expect.objectContaining({p_batch:null}), expect.any(AbortSignal));
});

it("envia uma única decisão com todas as marcas e reabre a versão gravada", async () => {
  const page = { document_id: "doc", page_number: 2, status: "geometry", recovery_version: 0 };
  const marks = { sabor: ["satisfeito", "insatisfeito"] };
  const mock = vi.mocked(rpc).mockReset();
  mock.mockResolvedValueOnce([page]).mockResolvedValueOnce(1)
    .mockResolvedValueOnce([{ ...page, recovery_version: 1, form_id: "f", recovery_state: "recovered" }])
    .mockResolvedValueOnce({ id: "f", published: true, page_attempts: [], comment_state: "transcribed",
      comment_version: 1, body: "Teste", answers: [{ indicator: "sabor", version: 1, state: "valid", final_option: "satisfeito" }],
      answer_readings: [], answer_history: [], page_history: [{ action: "save", details: { marks, answer_versions: { sabor: 1 } } }] });
  const send = (method: string) => records("/campaigns/r/page-recovery/documents/doc/pages/2", new URLSearchParams(),
    new AbortController().signal, [{ id: "r" } as Parameters<typeof records>[3][number]], [], method,
    { action: "save", version: 0, versions: null, request_id: "req", justification: "", marks, comment: "transcribe", text: "Teste" });
  // A gravação confirma sem reler; a versão gravada é reaberta pela leitura seguinte.
  expect(await send("PUT")).toEqual({ state: "recovered" });
  const result = await send("GET");
  expect(mock.mock.calls.filter(([name]) => name === "sat05_decide_page")).toEqual([["sat05_decide_page",
    expect.objectContaining({ p_request: "req", p_answers: { marks, comment: "transcribe", text: "Teste", comment_version: 0 } })]]);
  expect(result).toMatchObject({ marks, version: 1, comment: { text: "Teste" } });
});

it("reconcilia cobertura, regras automáticas e recebimento do PDF", async () => {
  const date = "2026-12-21T10:00:00Z";
  const answers = ["a", "b", "c"].map(indicator => ({ indicator, state: "valid" }));
  vi.mocked(rpc).mockReset()
    .mockResolvedValueOnce([{ document_id: "d", page_number: 1, form_id: "f", status: "recognized", received_at: date }])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: "f" }])
    .mockResolvedValueOnce({ id: "f", research_id: "r", document_id: "d", published: true, answers,
      answer_readings: [{ indicator: "a", automatic_state: "valid", confirmed_marks: ["satisfeito"] },
        { indicator: "b", automatic_state: "valid", rule: "best_marked_option_v1", confirmed_marks: ["satisfeito", "razoavel"] },
        { indicator: "c", automatic_state: "blank", confirmed_marks: [] }] })
    .mockResolvedValueOnce([{ id: "f" }])
    .mockResolvedValueOnce({ forms: 1, recovered: 0, groups: [{ state: "valid", total: 3 }] })
    .mockResolvedValueOnce([]);
  const result = await records("/imports/b", new URLSearchParams(), new AbortController().signal,
    [{ id: "r" } as Parameters<typeof records>[3][number]],
    [{ id: "b", campaign_id: "r", expected_sheets: 2, pages_found: 1 } as Parameters<typeof records>[4][number]],
    "GET", {} as Parameters<typeof records>[6]);
  expect(result).toMatchObject({ documents: [{ received_at: date }], processing: { single: 1, multiple: 1 },
    automatic_coverage: { covered: 3, expected: 16 }, operational_coverage: { covered: 3, expected: 16 } });
});

it("lista o PDF histórico sem registro de página, sem criar páginas", async () => {
  const answers = [{ indicator: "a", state: "valid", final_option: "satisfeito" }];
  const form = { id: "f", research_id: "r", batch_id: "b", document_id: "d", page_number: 1,
    published: true, answers, answer_readings: [], answer_history: [] };
  vi.mocked(rpc).mockReset().mockImplementation(async (name) => ({
    sat06_pages: [],
    sat07_documents: [{ batch_id: "b", document_id: "d", original_name: "teste.pdf", received_at: null }],
    sat04_forms: [{ id: "f" }],
    sat04_form: form,
    sat04_dashboard: { forms: 1, recovered: 0, groups: [{ state: "valid", total: 1 }] },
    sat04_research_history: [],
  } as Record<string, unknown>)[name] as never);
  const call = (path: string) => records(path, new URLSearchParams(), new AbortController().signal,
    [{ id: "r" } as Parameters<typeof records>[3][number]],
    [{ id: "b", campaign_id: "r", number: 1, expected_sheets: null, pages_found: 0 } as Parameters<typeof records>[4][number]],
    "GET", {} as Parameters<typeof records>[6]);
  expect(await call("/imports/b")).toMatchObject({
    documents: [{ id: "d", name: "teste.pdf", pages: 0, processed: 0, forms: 1, recognized: 0 }],
    acquisition: { pages: 0, recognized: 0 },
  });
  expect(await records("/imports/management/document/d", new URLSearchParams({ batch_id: "b" }),
    new AbortController().signal, [{ id: "r" } as Parameters<typeof records>[3][number]],
    [{ id: "b", campaign_id: "r", number: 1 } as Parameters<typeof records>[4][number]], "GET",
    {} as Parameters<typeof records>[6])).toMatchObject({ identification: "teste.pdf", documents: 1,
    pages: 0, forms: 1, last_document: true });
  vi.mocked(rpc).mockClear();
  expect(await call("/campaigns/r/page-audit/batches/b")).toEqual([]);
  expect(rpc).not.toHaveBeenCalledWith("sat07_documents", expect.anything(), expect.anything());
});

describe("SAT-09 · recortes históricos", () => {
  const item = (id: string, kind: string, recorded_at: string | null, indicator: string | null = null) =>
    ({ id, object_key: `${id}.jpg`, kind, indicator, recorded_at });

  it("prefere o recorte do registro do comentário e mantém o da página, mesmo sem data", () => {
    const items = [item("a", "page_comment", null), item("b", "comment", null), item("c", "attempt", "2026-01-02T12:00:00+00:00")];
    expect(focusEvidence(items, "comment").map((e) => e.id)).toEqual(["b", "a"]);
    expect(focusEvidence(items.slice(0, 1), "comment").map((e) => e.id)).toEqual(["a"]);
  });

  it("ordena recortes datados pela data original e deixa sem data por último", () => {
    const items = [item("a", "answer", null, "sabor"), item("b", "answer", "2026-01-02T12:00:00+00:00", "sabor"),
      item("c", "answer", "2026-01-03T12:00:00+00:00", "sabor"), item("d", "answer", null, "cheiro")];
    expect(focusEvidence(items, "sabor").map((e) => e.id)).toEqual(["c", "b", "a"]);
  });
});
