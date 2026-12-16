import { accessToken, SatisfactionError, type Batch, type Research } from "./api";

export const MAX_MULTIPART = 95_000_000;
const defaultFileLimit = 10_485_760;
const configured = Number(import.meta.env.VITE_SAT05_MAX_PDF_BYTES ?? defaultFileLimit);
export const MAX_PDF = Number.isSafeInteger(configured) && configured > 0 && configured <= 67_108_864
  ? configured : defaultFileLimit;

export type UploadIntent = {
  key: string; research: string; version: number; count: number;
  batch?: { id: string; version: number };
  fingerprints?: string[]; // Ausentes nas intenções anteriores à R01.
};
export async function uploadIntent(research: Research, files: File[], batch?: Batch, previous?: UploadIntent): Promise<UploadIntent> {
  if (previous && (previous.research !== research.id || previous.count !== files.length || !previous.fingerprints)) {
    throw new SatisfactionError("Não foi possível validar a seleção anterior. Consulte o recibo antes de prosseguir.", "input");
  }
  const fingerprints: string[] = [];
  for (const file of files) {
    const bytes = await new Blob([JSON.stringify([file.name, file.size]), file]).arrayBuffer();
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    if (previous && previous.fingerprints?.[fingerprints.length] !== fingerprint) {
      throw new SatisfactionError("Selecione os mesmos PDFs, com os nomes e a ordem originais.", "input");
    }
    fingerprints.push(fingerprint);
  }
  return previous ?? { key: crypto.randomUUID(), research: research.id, version: research.version, count: files.length,
    fingerprints, batch: batch && { id: batch.id, version: batch.version } };
}

export class OpeningRejected extends SatisfactionError {}

export function openingRejection(status: number, detail: unknown, key: string) {
  if (!detail || typeof detail !== "object" || !("code" in detail) || detail.code !== "sat05_begin_rejected"
    || !("request_id" in detail) || detail.request_id !== key) return;
  switch (status) {
    case 409: return new OpeningRejected("Pesquisa ou lote alterado. Confira a versão atual antes de enviar novamente.", "conflict");
    case 429: return new OpeningRejected("Cota de envio indisponível. Aguarde antes de tentar novamente.", "other");
    case 401: return new OpeningRejected("Sessão expirada. Entre novamente.", "session");
    case 403: return new OpeningRejected("Envio não autorizado. Confira seu acesso à unidade.", "access");
  }
}

export function completeFiles(files: UploadOutcome["files"], count: number) {
  return Array.isArray(files) && files.length === count && files.every((row, index) =>
    row?.ordinal === index + 1 && (row.status === "confirmed" || row.status === "duplicate"));
}

export function multipart(files: File[], fileLimit = MAX_PDF, boundary = `gg-${crypto.randomUUID()}`) {
  if (files.length < 1 || files.length > 40) throw new SatisfactionError("Selecione entre 1 e 40 PDFs.", "input");
  const parts: BlobPart[] = [];
  for (const file of files) {
    if (!file.name.toLowerCase().endsWith(".pdf") || !file.size || file.size > fileLimit) {
      throw new SatisfactionError("Selecione PDFs dentro do limite por arquivo.", "input");
    }
    // Codifica a fronteira de cabeçalho, mantendo o nome original em UTF-8.
    const name = file.name.replace(/["\r\n\\]/g, "_");
    const header = `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: application/pdf\r\n\r\n`;
    if (new TextEncoder().encode(header).length > 8192) {
      throw new SatisfactionError("O nome de um PDF excede o limite de metadados.", "input");
    }
    parts.push(header, file, "\r\n");
  }
  parts.push(`--${boundary}--\r\n`);
  const data = new Blob(parts, { type: `multipart/form-data; boundary=${boundary}` });
  if (data.size > MAX_MULTIPART) throw new SatisfactionError("O envio completo excede 95.000.000 bytes com os metadados multipart.", "input");
  return data;
}

export type UploadOutcome = { operation_id: string; status?: "existing"; files?: { ordinal: number; status: "confirmed" | "duplicate" }[] };

export async function upload(intent: UploadIntent, body: Blob, onProgress: (progress: number | null) => void, signal: AbortSignal) {
  const token = await accessToken();
  signal.throwIfAborted();
  const url = new URL(`/api/satisfaction/v1/researches/${intent.research}/uploads`, import.meta.env.VITE_SUPABASE_URL);
  return new Promise<UploadOutcome>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url.href);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.setRequestHeader("If-Match", String(intent.version));
    xhr.setRequestHeader("Idempotency-Key", intent.key);
    if (intent.batch) {
      xhr.setRequestHeader("X-Batch-Id", intent.batch.id);
      xhr.setRequestHeader("X-Batch-Version", String(intent.batch.version));
    }
    xhr.setRequestHeader("Content-Type", body.type);
    xhr.responseType = "json";
    xhr.timeout = 180000;
    xhr.upload.onprogress = event => onProgress(event.lengthComputable ? event.loaded / event.total : null);
    const abort = () => xhr.abort();
    const uncertain = () => reject(new SatisfactionError("O envio ficou sem confirmação. Consulte o recibo ou repita com a mesma chave.", "network"));
    signal.addEventListener("abort", abort, { once: true });
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    xhr.onerror = xhr.ontimeout = xhr.onabort = uncertain;
    xhr.onload = () => {
      const rejection = openingRejection(xhr.status, xhr.response?.detail, intent.key);
      if (rejection) {
        reject(rejection);
      } else if (xhr.response?.operation_id && (
        (xhr.status === 200 && completeFiles(xhr.response.files, intent.count)) ||
        (xhr.status === 202 && xhr.response.status === "existing" && !xhr.response.files)
      )) {
        resolve(xhr.response as UploadOutcome);
      } else if (xhr.status === 401 || xhr.status === 403) {
        reject(new SatisfactionError("Sessão ou autorização de envio indisponível.", xhr.status === 401 ? "session" : "access"));
      } else if (xhr.status === 413 || xhr.status === 422 || xhr.status === 415) {
        reject(new SatisfactionError("PDF rejeitado. Confira tipo, integridade, quantidade de páginas e limites do envio.", "input"));
      } else if (xhr.status === 409) {
        reject(new SatisfactionError("A abertura pode ter expirado ou mudado de sessão. Consulte o recibo. Se a dúvida persistir, solicite reconciliação.", "conflict"));
      } else if (xhr.status === 404 || xhr.status === 503) {
        reject(new SatisfactionError("Runtime de digitalização indisponível ou resposta inconclusiva. Consulte o recibo antes de repetir.", "network"));
      } else {
        uncertain();
      }
    };
    xhr.send(body);
  });
}
