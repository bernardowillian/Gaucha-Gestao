// Origens do navegador admitidas pelo ingresso. Sem configuração, vale o DEV local.
const development = "http://127.0.0.1:5173,http://localhost:5173";

export function allowedOrigins(value) {
  if (value === undefined) return new Set(development.split(","));
  const origins = value.split(",");
  // Configuração explícita: somente origens HTTPS exatas, sem curinga, caminho ou repetição.
  for (const origin of origins) {
    let parsed;
    try { parsed = new URL(origin); } catch { parsed = null; }
    if (!parsed || parsed.protocol !== "https:" || parsed.origin !== origin || origin.includes("*")) {
      throw new Error("Origem de identidade inválida.");
    }
  }
  return new Set(origins);
}
