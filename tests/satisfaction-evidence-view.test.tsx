// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PageFiles } from "../apps/web/src/modules/satisfaction/Review";
import { PrivateCrop } from "../apps/web/src/modules/satisfaction/legacy/PrivateMedia";
import { rpc, SatisfactionError } from "../apps/web/src/modules/satisfaction/api";

const auth = vi.hoisted(() => ({ can: vi.fn(() => true), refresh: vi.fn() }));
vi.mock("../apps/web/src/core/auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../apps/web/src/core/client", () => ({ client: null }));
vi.mock("../apps/web/src/modules/satisfaction/api", async original => ({ ...await original<object>(), rpc: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const archived = { id: "1", object_key: "1.jpg", indicator: null, kind: "archive", recorded_at: null };

it.each([
  ["comment", "Nenhum recorte ou imagem de página para esta consulta."],
  [undefined, "Nenhuma evidência disponível nesta página."],
])("distingue ausência de recorte e de evidências (foco %s)", async (focus, message) => {
  vi.mocked(rpc).mockImplementation(async name => (name === "sat05_progress" ? { allowed: false }
    : name === "sat06_evidence" && focus ? [archived] : name === "sat04_researches" ? [{ id: "r" }] : []) as never);
  render(<PageFiles research="r" document="d" page={1} focus={focus}/>);
  expect((await screen.findByText(message, { exact: false })).textContent).toContain(message);
});

it("distingue busca incompleta de falha na interface de campanhas e permite repetir", async () => {
  const form = { research_id: "r", document_id: "d", page_number: 1 };
  const full = Array.from({ length: 50 }, (_, i) => ({ ...archived, id: String(i).padStart(4, "0") }));
  let cursor: "repeated" | "offline" | "empty" = "repeated";
  vi.mocked(rpc).mockImplementation(async name => {
    if (name === "sat04_form") return form as never;
    if (name === "sat04_researches") return [{ id: "r" }] as never;
    if (cursor === "offline") throw new SatisfactionError("falha", "network");
    return (cursor === "repeated" ? full : []) as never;
  });
  render(<PrivateCrop id="f" selector="comment" alt="Recorte"/>);
  expect(await screen.findByText(/Busca do recorte incompleta/)).toBeTruthy();
  cursor = "offline";
  fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  expect(await screen.findByText("Não foi possível consultar a imagem.")).toBeTruthy();
  cursor = "empty";
  fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  expect(await screen.findByText("Recorte indisponível.")).toBeTruthy();
});
