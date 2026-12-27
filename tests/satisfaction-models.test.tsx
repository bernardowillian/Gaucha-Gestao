// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listOverview, rpc } from "../apps/web/src/modules/satisfaction/api";
import { formModels, indicatorsFor, modelDescription, reasonLabel, summarize } from "../apps/web/src/modules/satisfaction/model";
import { voteName, voteOptions } from "../apps/web/src/modules/satisfaction/votes";
import { dispatch } from "../apps/web/src/modules/satisfaction/legacy/bridge";
import { request, type DashboardData } from "../apps/web/src/modules/satisfaction/legacy/api";
import { DashboardView } from "../apps/web/src/modules/satisfaction/legacy/DashboardView";
import { CampaignForm } from "../apps/web/src/modules/satisfaction/legacy/Campaigns";
import type { Campaign } from "../apps/web/src/modules/satisfaction/legacy/campaign";

vi.mock("../apps/web/src/modules/satisfaction/api", async (original) =>
  ({ ...await original<object>(), rpc: vi.fn(), listOverview: vi.fn() }));
vi.mock("../apps/web/src/modules/satisfaction/legacy/api", async (original) =>
  ({ ...await original<object>(), request: vi.fn() }));
vi.mock("../apps/web/src/core/client", () => ({ client: null }));
vi.mock("../apps/web/src/core/auth/AuthProvider", () => ({ useAuth: () => ({ can: () => true, refresh: vi.fn() }) }));

beforeEach(() => vi.resetAllMocks());
afterEach(() => cleanup());

const codes = (model: "modelo_01" | "modelo_02") => indicatorsFor(model).map(([code]) => code);

describe("SAT-M01 · catálogos e nomenclaturas", () => {
  it("mantém códigos, rótulos e ordem do catálogo do leitor", () => {
    const source = readFileSync("apps/satisfaction/satisfaction_domain/catalog.py", "utf8");
    const pairs = [...source.matchAll(/\("([a-z0-9_]+)", "([^"]+)"\)/g)].map(([, code, label]) => [code, label]);
    expect(formModels.flatMap(model => indicatorsFor(model))).toEqual(pairs);
    expect(formModels.map(model => indicatorsFor(model).length)).toEqual([8, 10]);
  });

  it("nomeia as opções conforme o modelo e combina os nomes no recorte misto", () => {
    expect(voteOptions("modelo_01").map(([, name]) => name))
      .toEqual(["Muito satisfeito", "Satisfeito", "Razoável", "Insatisfeito", "Muito insatisfeito"]);
    expect(voteOptions("modelo_02").map(([, name]) => name)).toEqual(["Ótimo", "Bom", "Regular", "Ruim", "Péssimo"]);
    expect(voteName("muito_insatisfeito", "mixed")).toBe("Muito insatisfeito / Péssimo");
    expect(modelDescription("modelo_02")).toBe("Modelo 02 · 10 indicadores · Ótimo a Péssimo");
    for (const code of ["incompatible_model", "model02_grid"]) {
      expect(reasonLabel(code)).toContain("Nenhum voto foi publicado");
    }
    expect(reasonLabel("rows")).toBe("rows");
  });

  it("pondera a satisfação geral pelos votos válidos, sem média entre modelos", () => {
    const counts = summarize([
      { indicator: "sabor", state: "valid", option: "satisfeito", total: 1 },
      { indicator: "m02_variedade", state: "valid", option: "satisfeito", total: 1 },
      { indicator: "m02_variedade", state: "valid", option: "insatisfeito", total: 2 },
      { indicator: "m02_sabor_aroma", state: "blank", option: null, total: 5 },
    ]);
    expect(counts.satisfaction).toBe(50);
    expect(summarize([{ indicator: "m02_variedade", state: "blank", option: null, total: 1 }]).satisfaction).toBeNull();
  });
});

describe("SAT-M01 · ponte do frontend original", () => {
  const unit = { id: "u", code: "U", name: "Unidade", active: true };
  const research = { id: "r", unit_id: "u", name: "Sintética", competence: "2026-12-01", version: 1, closed_at: null };

  beforeEach(() => vi.stubGlobal("location", { origin: "http://localhost" }));
  afterEach(() => vi.unstubAllGlobals());

  function answer(groups: object[], model = "modelo_02") {
    vi.mocked(rpc).mockImplementation((async (name: string) => ({
      sat04_dashboard: { groups, researches: 1, forms: 0, manual: 0, imported: 0, recovered: 0, comments: [] },
      sat04_researches: [{ ...research, form_model: model }],
      sat04_units: [unit],
      sat04_save_research: "r",
      sat04_create_manual: "f",
      sat04_form: { id: "f" },
    } as Record<string, unknown>)[name]) as typeof rpc);
  }

  it("envia o modelo somente quando há escolha e não preenche respostas de outro catálogo", async () => {
    answer([]);
    const save = (body: object) => dispatch("/campaigns", { method: "POST",
      body: JSON.stringify({ name: "Sintética", reference_date: "2026-12", unit_id: "u", ...body }) }).catch(() => {});
    await save({ form_model: "modelo_02" });
    await save({});
    const saved = vi.mocked(rpc).mock.calls.filter(([name]) => name === "sat04_save_research").map(([, args]) => args);
    expect(saved[0]).toMatchObject({ p_model: "modelo_02", p_unit: "u" });
    expect(saved[1]).not.toHaveProperty("p_model");
    await dispatch("/surveys", { method: "POST", body: JSON.stringify({ campaign_id: "r", comment: " ",
      answers: { m02_variedade: "satisfeito" } }) });
    expect(rpc).toHaveBeenCalledWith("sat04_create_manual",
      { p_research: "r", p_comment: null, p_answers: { m02_variedade: "satisfeito" } });
  });

  it("entrega o catálogo do modelo pedido", async () => {
    const result = await dispatch("/surveys/catalog?model=modelo_02") as { indicators: { code: string }[] };
    expect(result.indicators.map(item => item.code)).toEqual(codes("modelo_02"));
  });

  it("só considera vazia a pesquisa visível, sem formulários nem lotes", async () => {
    for (const [rows, empty] of [[[{ forms: 0, batches: 0 }], true], [[{ forms: 1, batches: 0 }], false],
      [[{ forms: 0, batches: 1 }], false], [[], false]] as const) {
      vi.mocked(listOverview).mockResolvedValueOnce(rows as never);
      expect(await dispatch("/campaigns/r/content")).toEqual({ empty });
    }
  });

  it("mostra os critérios do modelo na pesquisa sem respostas e separa o recorte misto", async () => {
    type Result = { models: string[]; indicators: { code: string }[] };
    answer([]);
    const empty = await dispatch("/dashboard?campaign_id=r") as Result;
    expect(empty.models).toEqual(["modelo_02"]);
    expect(empty.indicators.map(item => item.code)).toEqual(codes("modelo_02"));
    answer([{ indicator: "sabor", state: "valid", option: "satisfeito", total: 1 },
      { indicator: "m02_variedade", state: "valid", option: "razoavel", total: 1 }]);
    const mixed = await dispatch("/dashboard") as Result;
    expect(mixed.models).toEqual(["modelo_01", "modelo_02"]);
    expect(mixed.indicators.map(item => item.code)).toEqual([...codes("modelo_01"), ...codes("modelo_02")]);
  });
});

describe("SAT-M01 · painel misto", () => {
  const counts = (code: string, option: string, total: number) => ({ indicator: code, state: "valid" as const, option, total });
  const groups = [
    ...codes("modelo_01").map(code => counts(code, "satisfeito", 1)),
    ...codes("modelo_02").map(code => counts(code, "insatisfeito", 1)),
  ] as Parameters<typeof summarize>[0];
  const data: DashboardData = {
    ...summarize(groups), mode: "local", campaigns: 2, batches: 0, surveys: 2, manual_surveys: 2,
    imported_surveys: 0, recovered_surveys: 0, batches_incomplete: 0, batches_unconfirmed: 0,
    models: ["modelo_01", "modelo_02"],
    indicators: formModels.flatMap(model => indicatorsFor(model)).map(([code, label]) =>
      ({ code, label, ...summarize(groups.filter(row => row.indicator === code)) })),
  };

  it("separa os critérios por modelo, cada um com sua nomenclatura, e combina só no geral", () => {
    const { container } = render(<DashboardView data={data} consolidated chart={() => <div />} comments={null} />);
    for (const [suffix, size] of [["Modelo 01", 8], ["Modelo 02", 10]] as const) {
      const section = screen.getByRole("heading", { name: `Satisfação por indicador · ${suffix}` }).closest("section")!;
      expect(section.querySelectorAll(".indicator-row")).toHaveLength(size);
      const names = section.querySelector(".indicator-legend")!.textContent!;
      expect(names).toContain(suffix === "Modelo 01" ? "Muito satisfeito" : "Ótimo");
      expect(names).not.toContain(" / ");
    }
    expect(container.querySelector(".chart-legend")!.textContent).toContain("Satisfeito / Bom");
    // 8 favoráveis em 18 votos válidos; a média simples entre os modelos seria 50%.
    expect(container.querySelector(".satisfaction-value")!.textContent).toBe("44,4%");
  });
});

describe("SAT-M01 · modelo no cadastro da pesquisa", () => {
  const campaign = { id: "r", name: "Sintética", reference_date: "2026-12-01", version: 1,
    form_model: "modelo_02" } as Campaign;

  it.each([[true, false], [false, true]])("pesquisa vazia=%s deixa o seletor bloqueado=%s", async (empty, locked) => {
    vi.mocked(request).mockResolvedValue({ empty });
    render(<CampaignForm campaign={campaign} onSaved={() => {}} onCancel={() => {}} />);
    const select = screen.getByLabelText(/Modelo do formulário/) as HTMLSelectElement;
    expect(select.value).toBe("modelo_02");
    await waitFor(() => expect(request).toHaveBeenCalledWith("/campaigns/r/content", expect.anything()));
    await waitFor(() => expect(select.disabled).toBe(locked));
    expect(!!screen.queryByText(/O modelo não pode mudar/)).toBe(locked);
  });
});
