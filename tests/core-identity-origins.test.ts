import { describe, expect, it } from "vitest";
import { allowedOrigins } from "../apps/core-identity/origins.mjs";

describe("origens do ingresso de identidade", () => {
  it("preserva o DEV local sem configuração", () => {
    expect([...allowedOrigins(undefined)]).toEqual(["http://127.0.0.1:5173", "http://localhost:5173"]);
  });
  it("aceita somente a origem HTTPS explícita", () => {
    const origins = allowedOrigins("https://teste.example.test");
    expect([...origins]).toEqual(["https://teste.example.test"]);
    expect(origins.has("http://127.0.0.1:5173")).toBe(false);
  });
  it.each(["", "*", "https://*.example.test", "http://example.test", "https://example.test/",
    "https://example.test/app", "https://example.test,", "null"])("recusa %j", (value) => {
    expect(() => allowedOrigins(value)).toThrow();
  });
});
