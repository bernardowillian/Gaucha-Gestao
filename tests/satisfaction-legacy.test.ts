import { records } from "../apps/web/src/modules/satisfaction/legacy/records";
import { describe, expect, it, vi } from "vitest";
import { dispatch } from "../apps/web/src/modules/satisfaction/legacy/bridge";
import { rpc } from "../apps/web/src/modules/satisfaction/api";
import { campaignTabs } from "../apps/web/src/modules/satisfaction/legacy/campaign";

vi.mock("../apps/web/src/modules/satisfaction/api", async (original) => ({ ...await original<object>(), rpc: vi.fn() }));
vi.mock("../apps/web/src/modules/satisfaction/Registry", () => ({ measure: vi.fn() }));
vi.mock("../apps/web/src/core/client", () => ({ client: null }));

describe("SAT-06-R03 · fronteira do frontend original", () => {
  it("mantém as oito abas na ordem do legado", () => {
    expect(campaignTabs.map(([key]) => key)).toEqual(["visao-geral", "importar", "recuperacao",
      "cadastro-manual", "revisao", "comentarios", "relatorios", "conferencia"]);
  });

  it("recusa exclusão, transferência e alteração de unidade sem chamar RPC", async () => {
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
