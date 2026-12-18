// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { PendingCenter } from "../apps/web/src/modules/satisfaction/legacy/PendingCenter";

const campaign = {
  id: "pesquisa-a", name: "Pesquisa A", unit: "Unidade A", unit_id: "unidade-a", unit_active: true,
  version: 1, reference_date: "2026-12-01", status: "closed" as const, created_at: null, updated_at: "2026-12-01T12:00:00Z",
  closed_at: "2026-12-01T13:00:00Z", migrated_at: null, surveys: 1, batches: 0, satisfaction: 42.9, valid: 7,
  favorable: 3, provisional: false, registered_comments: 0, imports: 2, reviews: 1, comments: 0, recovery: 0,
};
const pending = { imports: 2, reviews: 1, comments: 0, recovery: 0, campaigns: [campaign] };

function renderCenter() {
  return render(
    <div>
      <button type="button">Fora</button>
      <PendingCenter location="#unidades" data={pending} failed={false} refresh={vi.fn()} />
    </div>,
  );
}

afterEach(() => {
  cleanup();
});

describe("Central de pendências · fechamento", () => {
  it("abre e fecha pelo botão de alternância", () => {
    const { container } = renderCenter();
    const details = container.querySelector("details")!;
    const summary = container.querySelector("summary")!;
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    fireEvent.click(summary);
    expect(details.open).toBe(false);
  });

  it("fecha ao clicar fora e preserva interações internas", () => {
    const { container } = renderCenter();
    const details = container.querySelector("details")!;
    details.open = true;
    fireEvent.pointerDown(screen.getByRole("heading", { name: "Central de pendências" }));
    fireEvent.click(screen.getByRole("heading", { name: "Central de pendências" }));
    expect(details.open).toBe(true);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Fora" }));
    expect(details.open).toBe(false);
  });

  it("fecha também por ativação externa sem ponteiro", () => {
    const { container } = renderCenter();
    const details = container.querySelector("details")!;
    details.open = true;
    fireEvent.click(screen.getByRole("button", { name: "Fora" }));
    expect(details.open).toBe(false);
  });

  it("fecha na navegação interna e por mudança de localização", () => {
    const { container, rerender } = renderCenter();
    const details = container.querySelector("details")!;
    details.open = true;
    fireEvent.click(container.querySelector("a")!);
    expect(details.open).toBe(false);
    details.open = true;
    rerender(
      <div>
        <button type="button">Fora</button>
        <PendingCenter location="#unidades/outra" data={pending} failed={false} refresh={vi.fn()} />
      </div>,
    );
    expect(details.open).toBe(false);
  });

  it("fecha com Escape e devolve o foco ao botão", () => {
    const { container } = renderCenter();
    const details = container.querySelector("details")!;
    const summary = container.querySelector("summary")!;
    details.open = true;
    fireEvent.keyDown(details, { key: "Escape" });
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });

  it("remove os ouvintes externos ao desmontar", () => {
    const remove = vi.spyOn(document, "removeEventListener");
    const { unmount } = renderCenter();
    unmount();
    expect(remove.mock.calls.some(([type]) => type === "pointerdown")).toBe(true);
    expect(remove.mock.calls.some(([type]) => type === "click")).toBe(true);
    remove.mockRestore();
  });

  it("reconhece cliques internos retargetizados pelo Shadow DOM", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const shadow = host.attachShadow({ mode: "open" });
    const container = document.createElement("div");
    shadow.append(container);
    const root = createRoot(container);
    act(() => root.render(<PendingCenter location="#unidades" data={pending} failed={false} refresh={vi.fn()} />));
    const details = container.querySelector("details")!;
    const heading = container.querySelector("h2")!;
    details.open = true;
    heading.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, composed: true }));
    expect(details.open).toBe(true);
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, composed: true }));
    expect(details.open).toBe(false);
    act(() => root.unmount());
    host.remove();
  });
});
