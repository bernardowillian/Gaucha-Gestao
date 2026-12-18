// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SatisfactionError } from "../apps/web/src/modules/satisfaction/api";
import { notificationsChanged, request } from "../apps/web/src/modules/satisfaction/legacy/api";
import { useLiveResource } from "../apps/web/src/modules/satisfaction/legacy/notifications";

vi.mock("../apps/web/src/modules/satisfaction/legacy/api", () => ({
  notificationsChanged: "sat-test-change", request: vi.fn(),
}));

it("SAT-06-R04 agrupa foco e visibilidade, repete após escrita e limpa dados após recusa", async () => {
  const first = Promise.withResolvers<number>();
  const next = Promise.withResolvers<number>();
  const load = vi.mocked(request).mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
  const { result, unmount } = renderHook(() => useLiveResource<number>("/units/overview"), { wrapper: StrictMode });
  try {
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(load).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event(notificationsChanged));
    window.dispatchEvent(new Event(notificationsChanged));
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve(1));
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => next.resolve(2));
    expect(result.current.data).toBe(2);
    load.mockRejectedValueOnce(new SatisfactionError("Sem conexão", "network"));
    await act(async () => result.current.refresh());
    expect(result.current.failed).toBe(true);
    expect(result.current.data).toBe(2);
    load.mockRejectedValueOnce(new SatisfactionError("Acesso revogado", "access"));
    await act(async () => result.current.refresh());
    expect(result.current.failed).toBe(true);
    expect(result.current.data).toBeUndefined();
  } finally {
    unmount();
  }
});
