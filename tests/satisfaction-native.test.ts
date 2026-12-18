import { describe, expect, it } from "vitest";
import { visibleNavigation } from "../apps/web/src/app/navigation";
import type { AccessGrant } from "../apps/web/src/core/auth/permissions";
import { summarize } from "../apps/web/src/modules/satisfaction/model";
import { completeFiles, multipart, MAX_MULTIPART, openingRejection, uploadMetadata, uploadIntent } from "../apps/web/src/modules/satisfaction/upload";
import { formatPercent } from "../apps/web/src/modules/satisfaction/format";

function grant(scope_type: AccessGrant["scope_type"], permission = "satisfaction.research.read"): AccessGrant {
  return { scope_type, permission, unit_id: scope_type === "global" ? null : "unidade", sector_id: scope_type === "sector" ? "setor" : null };
}
const showsModule = (active: boolean, grants: AccessGrant[]) =>
  visibleNavigation(active, grants).some(group => group.group === "Qualidade" &&
    group.destinations.some(destination => destination.path === "/satisfaction"));

describe("SAT-06", () => {
  it("exige leitura explícita global ou por unidade e perfil ativo", () => {
    expect(showsModule(true, [grant("unit")])).toBe(true);
    expect(showsModule(true, [grant("global")])).toBe(true);
    expect(showsModule(true, [grant("global", "admin.user.manage")])).toBe(false);
    expect(showsModule(true, [grant("sector")])).toBe(false);
    expect(showsModule(true, [grant("unit", "satisfaction.research.manage")])).toBe(false);
    expect(showsModule(false, [grant("unit")])).toBe(false);
  });

  it("pondera a satisfação pela quantidade de respostas válidas e distingue ausência de 0%", () => {
    const counts = summarize([
      { indicator: "cheiro", state: "valid", option: "satisfeito", total: 3 },
      { indicator: "sabor", state: "valid", option: "muito_insatisfeito", total: 1 },
      { indicator: "sabor", state: "blank", option: null, total: 2 },
      { indicator: "sabor", state: "invalid", option: null, total: 1 },
      { indicator: "sabor", state: "excluded", option: null, total: 1 },
      { indicator: "sabor", state: "pending", option: null, total: 1 },
    ]);
    expect(counts).toMatchObject({ satisfaction: 75, valid: 4, blank: 2, invalid: 1, excluded: 1, pending: 1 });
    expect(formatPercent(summarize([]).satisfaction)).toBe("Sem dados");
    expect(formatPercent(summarize([{ indicator: "sabor", state: "valid", option: "insatisfeito", total: 1 }]).satisfaction)).toBe("0%");
  });

  it("mede o corpo multipart com nomes UTF-8 e preserva os PDFs", async () => {
    const head = '--teste\r\nContent-Disposition: form-data; name="files"; filename="Saúde.pdf"\r\nContent-Type: application/pdf\r\n\r\n';
    const data = multipart([new File(["%PDF"], "Saúde.pdf")], 4, "teste");
    expect(data.type).toBe("multipart/form-data; boundary=teste");
    expect(await data.text()).toBe(head + "%PDF\r\n--teste--\r\n");
    expect(data.size).toBe(new TextEncoder().encode(head + "%PDF\r\n--teste--\r\n").length);
    expect(() => multipart([new File(["%PDF"], "Saúde.pdf")], 3, "teste")).toThrow("limite por arquivo");
    const almost = new File([new Uint8Array(Math.ceil(MAX_MULTIPART / 2) - 1)], "s.pdf");
    expect(() => multipart([almost, almost], almost.size, "teste")).toThrow("metadados multipart");
  });
});

describe("SAT-06-R01", () => {
  const research = { id: "r", version: 2, unit_id: "a", name: "Pesquisa", competence: "2096-02", closed_at: null };
  const batch = { id: "b", version: 4, number: 1 } as import("../apps/web/src/modules/satisfaction/api").Batch;
  const first = new File(["%PDF-1"], "a.pdf");
  const second = new File(["%PDF-2"], "b.pdf");

  it("vincula metadados canônicos à intenção após perda de resposta", async () => {
    const data = new FormData();
    expect(uploadMetadata(data, 2)).toEqual({});
    data.set("batch_name", " Lote  Único ");
    data.set("expected_sheets", "96");
    data.set("reference_pages", '{"2":[2,1],"1":[3]}');
    const metadata = uploadMetadata(data, 2);
    expect(metadata).toEqual({ batch_name: "Lote Único", expected_sheets: 96, reference_pages: { 1: [3], 2: [1, 2] } });
    const intent = await uploadIntent(research, [first, second], undefined, undefined, metadata);
    await expect(uploadIntent(research, [first, second], undefined, intent, { ...metadata, expected_sheets: 97 })).rejects.toThrow("metadados");
    expect(() => uploadMetadata(data, 1)).toThrow();
    data.set("complement_batch_id", "b");
    expect(() => uploadMetadata(data, 2)).toThrow();
  });

  it("preserva chave, pesquisa, lote e versões após recarga e rejeita substituição e reordenação", async () => {
    const intent = await uploadIntent(research, [first, second], batch);
    const restored = JSON.parse(JSON.stringify(intent));
    expect(await uploadIntent({ ...research, version: 3 }, [first, second], undefined, restored)).toEqual(intent);
    expect(intent.batch).toEqual({ id: "b", version: 4 });
    for (const files of [[second, first], [new File(["%PDF-3"], "a.pdf"), second],
      [new File(["%PDF-1"], "c.pdf"), second], [first]]) {
      await expect(uploadIntent(research, files, batch, restored)).rejects.toThrow();
    }
    await expect(uploadIntent(research, [first, second], batch, { ...intent, fingerprints: undefined })).rejects.toThrow();
  });

  it("exige rejeição da abertura vinculada à chave, nunca apenas o status", () => {
    const detail = { code: "sat05_begin_rejected", request_id: "k" };
    for (const status of [401, 403, 409, 429]) {
      expect(openingRejection(status, detail, "k")).toBeDefined();
      expect(openingRejection(status, detail, "outra")).toBeUndefined();
      expect(openingRejection(status, null, "k")).toBeUndefined();
    }
    expect(openingRejection(503, detail, "k")).toBeUndefined();
    expect(openingRejection(409, "Abertura não reutilizável", "k")).toBeUndefined();
  });

  it("não aceita recibo vazio, parcial, repetido ou fora de ordem", () => {
    const a = { ordinal: 1, status: "confirmed" } as const;
    const b = { ordinal: 2, status: "duplicate" } as const;
    for (const files of [[], [a], [a, a], [b, a], undefined]) expect(completeFiles(files, 2)).toBe(false);
    expect(completeFiles([a, b], 2)).toBe(true);
  });
});
