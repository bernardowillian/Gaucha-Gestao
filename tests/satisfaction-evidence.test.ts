import { focusedEvidence, evidenceLabel } from "../apps/web/src/modules/satisfaction/evidence";
import { afterEach, expect, it, vi } from "vitest";
import { rpc, SatisfactionError, type Evidence } from "../apps/web/src/modules/satisfaction/api";

vi.mock("../apps/web/src/modules/satisfaction/api", async (original) => ({ ...await original<object>(), rpc: vi.fn() }));
vi.mock("../apps/web/src/core/client", () => ({ client: null }));

const row = (i: number, kind = "archive"): Evidence => ({
  id: String(i).padStart(4, "0"), object_key: i + ".jpg", indicator: null, kind, recorded_at: null,
});
const first = Array.from({ length: 50 }, (_, i) => row(i));
const signal = new AbortController().signal;
const target = { p_research: "r", p_document: "d", p_page: 1 };

it("prioriza o comentário na posição 51 sobre o recorte da página", async () => {
  vi.mocked(rpc).mockResolvedValueOnce([row(0, "page_comment"), ...first.slice(1)]).mockResolvedValueOnce([row(50, "comment")]);
  const items = await focusedEvidence(target, "comment", signal);
  expect(items[0].id).toBe("0050");
});

it("percorre dois cursores mantendo unidade de consulta e prefere o voto mais recente", async () => {
  const vote = (i: number, date: string) => ({...row(i, "answer"), indicator: "sabor", recorded_at: date});
  const mock = vi.mocked(rpc).mockReset().mockResolvedValueOnce([vote(0, "2026-01-01"), ...first.slice(1)])
    .mockResolvedValueOnce(first.map((_, i) => row(50 + i))).mockResolvedValueOnce([vote(100, "2026-02-01")]);
  const items = await focusedEvidence(target, "sabor", signal);
  expect(items.map(item => item.id)).toEqual(["0100", "0000"]);
  expect(mock.mock.calls.map(([,args]) => args)).toEqual([null, "0049", "0099"].map(p_after => ({...target, p_after})));
});

it.each([49, 50])("distingue fim autorizado com %i itens de uma falha", async count => {
  const mock = vi.mocked(rpc).mockReset().mockResolvedValueOnce(first.slice(0, count));
  if (count === 50) mock.mockResolvedValueOnce([]).mockResolvedValueOnce([{id: "r"}] as never);
  expect(await focusedEvidence(target, "comment", signal)).toEqual([]);
  expect(mock).toHaveBeenCalledTimes(count === 50 ? 3 : 1);
});

it("descarta o resultado parcial quando a unidade deixa de ser visível", async () => {
  vi.mocked(rpc).mockReset().mockResolvedValueOnce([row(0, "comment"), ...first.slice(1)])
    .mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  await expect(focusedEvidence(target, "comment", signal)).rejects.toMatchObject({kind: "access"});
});

it("propaga a falha da segunda consulta sem usar a primeira como fallback", async () => {
  vi.mocked(rpc).mockReset().mockResolvedValueOnce(first).mockRejectedValueOnce(new Error("sessão"));
  await expect(focusedEvidence(target, "comment", signal)).rejects.toThrow("sessão");
});

it("interrompe a busca na troca de contexto mesmo com resposta tardia", async () => {
  const controller = new AbortController();
  const mock = vi.mocked(rpc).mockReset().mockImplementationOnce(async () => {
    controller.abort();
    return first;
  });
  await expect(focusedEvidence(target, "comment", controller.signal)).rejects.toMatchObject({name: "AbortError"});
  expect(mock).toHaveBeenCalledTimes(1);
});

it("recusa cursor repetido e limita a varredura sem declarar ausência", async () => {
  const mock = vi.mocked(rpc).mockReset().mockResolvedValue(first);
  await expect(focusedEvidence(target, "comment", signal)).rejects.toThrow("incompleta");
  expect(mock).toHaveBeenCalledTimes(2);
  let index = 0;
  mock.mockReset().mockImplementation(async () => first.map(() => row(index++)));
  await expect(focusedEvidence(target, "comment", signal)).rejects.toThrow("incompleta");
  expect(mock).toHaveBeenCalledTimes(20);
});

it("distingue tentativa, leitura arquivada e imagem da página", () => {
  expect(["attempt", "archive", "page"].map(evidenceLabel)).toEqual([
    "Evidência da tentativa de leitura", "Evidência da leitura arquivada", "Imagem da página",
  ]);
});

afterEach(() => vi.restoreAllMocks());

function deadline() {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
  return { timeout, expire: () => controller.abort(new DOMException("prazo", "TimeoutError")) };
}
const offline = () => new SatisfactionError("A conexão com o servidor falhou.", "network");
const incomplete = { kind: "other", message: expect.stringContaining("incompleta") };

it("relata busca incompleta quando o prazo de 12 s termina durante uma consulta", async () => {
  const { timeout, expire } = deadline();
  vi.mocked(rpc).mockReset().mockResolvedValueOnce([row(0, "comment"), ...first.slice(1)])
    .mockImplementationOnce(async () => { expire(); throw offline(); });
  await expect(focusedEvidence(target, "comment", signal)).rejects.toMatchObject(incomplete);
  expect(timeout).toHaveBeenCalledWith(12000);
});

it("relata busca incompleta quando o prazo termina entre consultas e descarta a resposta tardia", async () => {
  const { expire } = deadline();
  const mock = vi.mocked(rpc).mockReset().mockImplementationOnce(async () => {
    expire();
    return [row(0, "comment"), ...first.slice(1)];
  });
  await expect(focusedEvidence(target, "comment", signal)).rejects.toMatchObject(incomplete);
  expect(mock).toHaveBeenCalledTimes(1);
});

it("preserva o cancelamento do contexto mesmo com o prazo também esgotado", async () => {
  const { expire } = deadline();
  const context = new AbortController();
  vi.mocked(rpc).mockReset().mockImplementationOnce(async () => { context.abort(); expire(); throw offline(); });
  await expect(focusedEvidence(target, "comment", context.signal)).rejects.toMatchObject({ name: "AbortError" });
});

it.each(["network", "session", "access"] as const)("preserva a falha %s que não decorre do prazo", async kind => {
  vi.mocked(rpc).mockReset().mockRejectedValueOnce(new SatisfactionError("falha", kind));
  await expect(focusedEvidence(target, "comment", signal)).rejects.toMatchObject({ kind, message: "falha" });
});

it.each(["session", "access"] as const)("não encobre a falha %s com o esgotamento do prazo", async kind => {
  const { expire } = deadline();
  vi.mocked(rpc).mockReset().mockImplementationOnce(async () => { expire(); throw new SatisfactionError("falha", kind); });
  await expect(focusedEvidence(target, "comment", signal)).rejects.toMatchObject({ kind });
});
