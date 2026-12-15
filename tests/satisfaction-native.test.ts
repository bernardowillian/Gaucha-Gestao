import { describe, expect, it } from "vitest";
import { visibleNavigation } from "../apps/web/src/app/navigation";
import type { AccessGrant } from "../apps/web/src/core/auth/permissions";
import { summarize } from "../apps/web/src/modules/satisfaction/model";
import { multipart, MAX_MULTIPART } from "../apps/web/src/modules/satisfaction/upload";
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
