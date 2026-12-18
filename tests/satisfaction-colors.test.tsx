// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DashboardView } from "../apps/web/src/modules/satisfaction/legacy/DashboardView";
import { Demo } from "../apps/web/src/modules/satisfaction/Consolidated";
import type { DashboardData } from "../apps/web/src/modules/satisfaction/legacy/api";

const auth = { can: vi.fn(() => true), refresh: vi.fn() };
vi.mock("../apps/web/src/core/auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../apps/web/src/modules/satisfaction/legacy/Isolation", () => ({
  InstitutionalCards: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("../apps/web/src/core/unitCovers", () => ({
  useUnitCovers: () => ({ covers: new Map(), reportError: vi.fn() }),
}));
vi.mock("../apps/web/src/modules/satisfaction/legacy/notifications", async importOriginal => ({
  ...await importOriginal<typeof import("../apps/web/src/modules/satisfaction/legacy/notifications")>(),
  useLiveResource: () => ({
    data: {
      units: [{
        id: "unidade-a", code: "UA", name: "Unidade A", active: true, cover_version: null,
        campaigns: [{
          id: "pesquisa-a", name: "Pesquisa A", unit: "Unidade A", unit_id: "unidade-a", unit_active: true,
          version: 1, reference_date: "2026-12-01", status: "closed", created_at: null,
          updated_at: "2026-12-01T12:00:00Z", closed_at: "2026-12-01T13:00:00Z", migrated_at: null,
          surveys: 1, batches: 0, satisfaction: 42.857142857142854, valid: 7, favorable: 3,
          provisional: false, registered_comments: 0, imports: 0, reviews: 0, comments: 0, recovery: 0,
        }],
      }],
      campaigns: [],
      totals: {
        active_units: 1, campaigns: 1, open_campaigns: 0, surveys: 1, valid: 7, favorable: 3,
        satisfaction: 42.857142857142854, provisional: false, imports: 0, reviews: 0, comments: 0, recovery: 0,
      },
    },
    failed: false,
    refresh: vi.fn(),
  }),
}));

const emptyDistribution = { muito_satisfeito: 0, satisfeito: 0, razoavel: 0, insatisfeito: 0, muito_insatisfeito: 0 };
const lowCounts = {
  valid: 7, blank: 0, pending: 0, invalid: 0, excluded: 0, pending_percent: 0,
  satisfaction: 300 / 7,
  distribution: { ...emptyDistribution, satisfeito: 3, muito_insatisfeito: 4 },
};
const emptyCounts = {
  valid: 0, blank: 0, pending: 0, invalid: 0, excluded: 0, pending_percent: null,
  satisfaction: null, distribution: emptyDistribution,
};
const dashboard: DashboardData = {
  ...lowCounts, mode: "local", campaigns: 1, batches: 0, surveys: 1, manual_surveys: 0,
  imported_surveys: 1, recovered_surveys: 0, pdf_quality: null, batches_incomplete: 0,
  batches_unconfirmed: 0,
  indicators: [
    { ...lowCounts, code: "pratos_dia", label: "Pratos do dia" },
    { ...emptyCounts, code: "sabor", label: "Sabor" },
  ],
};

afterEach(() => {
  cleanup();
});

describe("Regra de cores de satisfação", () => {
  it("aplica low a 42,9% e empty à ausência de votos no painel legado", () => {
    const { container } = render(
      <DashboardView data={dashboard} consolidated chart={() => <div />} comments={null} />,
    );
    const summary = container.querySelector(".satisfaction-summary")!;
    expect(summary.getAttribute("data-tone")).toBe("low");
    expect(summary.textContent).toContain("42,9%");
    expect(container.querySelector(".indicator-summary-card[data-tone='low']")?.textContent).toContain("42,9%");
    expect(container.querySelector(".indicator-summary-card[data-tone='empty']")?.textContent).toContain("Sem dados");
    const rows = [...container.querySelectorAll(".indicator-label strong[data-tone]")];
    expect(rows.map(row => row.getAttribute("data-tone"))).toEqual(["low", "empty"]);
  });

  it("aplica a faixa ao indicador de satisfação geral fora do consolidado", () => {
    const { container } = render(
      <DashboardView data={dashboard} chart={() => <div />} comments={null} />,
    );
    const metric = [...container.querySelectorAll(".metric[data-tone]")]
      .find(item => item.querySelector("h2")?.textContent === "Satisfação geral");
    expect(metric?.getAttribute("data-tone")).toBe("low");
    expect(metric?.textContent).toContain("42,9%");
  });

  it("mantém o título da entrada e os tons no legado", async () => {
    const { Registry } = await import("../apps/web/src/modules/satisfaction/legacy/Registry");
    const { container } = render(
      <MemoryRouter initialEntries={["/satisfaction"]}>
        <Registry params={new URLSearchParams()} location="#unidades" />
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Pesquisas de satisfação" })).toBeTruthy();
    const metric = [...container.querySelectorAll(".metric[data-tone]")]
      .find(item => item.querySelector("h3")?.textContent === "Satisfação geral");
    expect(metric?.getAttribute("data-tone")).toBe("low");
    expect(container.querySelector(".sat-unit-score")?.getAttribute("data-tone")).toBe("low");
    expect(container.querySelector(".sat-unit-score")?.textContent).toBe("42,9%");
  });

  it("aplica a mesma regra ao consolidado nativo", () => {
    const { container } = render(<Demo />);
    expect(container.querySelector(".sat-overall")?.getAttribute("data-tone")).toBe("moderate");
    expect(container.querySelectorAll(".sat-criteria [data-tone]").length).toBe(8);
    expect(container.querySelectorAll(".sat-criterion strong[data-tone]").length).toBe(8);
  });

  it("preserva a paleta exata do legado nos estilos localizados", () => {
    const legacy = readFileSync("apps/web/src/modules/satisfaction/legacy/styles.css", "utf8");
    const consolidated = readFileSync("apps/web/src/modules/satisfaction/consolidated.css", "utf8");
    const native = readFileSync("apps/web/src/modules/satisfaction/satisfaction.css", "utf8");
    for (const css of [legacy, consolidated, native]) {
      for (const color of ["#15803d", "#facc15", "#322605", "#dc2626", "#e6ebe8", "#34453d"]) {
        expect(css).toContain(color);
      }
    }
  });
});
