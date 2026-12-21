// @vitest-environment jsdom
import React from "react";
import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PdfPageViewer, usePageView } from "../apps/web/src/modules/satisfaction/legacy/PdfPageViewer";

vi.mock("../apps/web/src/modules/satisfaction/legacy/PrivateMedia", () => ({
  useMedia: (_: string, page: number) => page === 2 ? null : { url: "fixture-" + page },
}));

function Screen({ page }: { page: number }) {
  const view = usePageView();
  return <PdfPageViewer key={page} view={view} document="fixture" page={page} transcription />;
}

it("preserva os ajustes durante a troca da imagem e permite redefinir", () => {
  const scroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTo");
  Object.defineProperty(Element.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  try {
    const ui = render(<Screen page={1} />);
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    click("Girar página");
    click("Ampliar");
    ui.rerender(<Screen page={2} />);
    ui.rerender(<Screen page={3} />);
    const style = () => screen.getByRole("img").parentElement!.style;
    expect(style().getPropertyValue("--page-turn")).toBe("90deg");
    expect(style().getPropertyValue("--page-zoom")).toBe("125%");
    expect(screen.getByRole("region", { name: "Imagem da página" }).classList.contains("pdf-frame-zoom")).toBe(true);
    click("Ajustar à página");
    ui.rerender(<Screen page={4} />);
    expect(screen.getByRole("button", { name: "Ajustar à página" }).getAttribute("aria-pressed")).toBe("true");
    click("Redefinir visualização");
    expect(style().getPropertyValue("--page-turn")).toBe("0deg");
    expect(style().getPropertyValue("--page-zoom")).toBe("100%");
    expect(screen.getByRole("button", { name: "Ajustar à largura" }).getAttribute("aria-pressed")).toBe("true");
    ui.unmount();
  } finally {
    if (scroll) Object.defineProperty(Element.prototype, "scrollTo", scroll);
    else Reflect.deleteProperty(Element.prototype, "scrollTo");
  }
});
