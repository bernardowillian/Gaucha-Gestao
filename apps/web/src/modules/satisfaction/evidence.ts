import { focusEvidence, rpc, SatisfactionError, type Evidence } from "./api";

type Target = { p_research: string; p_document: string; p_page: number };

export class EvidenceIncomplete extends SatisfactionError {
  constructor() {
    super("Busca de evidências incompleta. Tente novamente ou abra a página de origem pelo formulário.", "other");
  }
}

// A ordem do cursor é por UUID, independente da prioridade e da data do recorte.
export async function focusedEvidence(target: Target, focus: string, parent: AbortSignal) {
  const deadline = AbortSignal.timeout(12000);
  try {
    return await search(target, focus, AbortSignal.any([parent, deadline]));
  } catch (error) {
    parent.throwIfAborted();
    // O prazo aborta a chamada em curso, que o cliente relata como falha de conexão.
    if (deadline.aborted && (!(error instanceof SatisfactionError) || error.kind === "network")) throw new EvidenceIncomplete();
    throw error;
  }
}

async function search(target: Target, focus: string, signal: AbortSignal) {
  const matches: Evidence[] = [];
  const pages: Evidence[] = [];
  let after: string | null = null;
  for (let request = 0; request < 20; request++) {
    signal.throwIfAborted();
    const items: Evidence[] = await rpc("sat06_evidence", { ...target, p_after: after }, signal);
    signal.throwIfAborted();
    matches.push(...focusEvidence(items, focus));
    pages.push(...items.filter(item => item.kind === "page"));
    if (items.length < 50) {
      // A RLS também pode responder com uma lista vazia após revogação.
      if (!items.length) {
        const [research] = await rpc("sat04_researches", { p_research: target.p_research }, signal);
        signal.throwIfAborted();
        if (research?.id !== target.p_research) throw new SatisfactionError("Pesquisa indisponível.", "access");
      }
      return [...focusEvidence(matches, focus), ...pages];
    }
    const next = items[items.length - 1].id;
    if (after && next <= after) break;
    after = next;
  }
  throw new EvidenceIncomplete();
}

export function evidenceLabel(kind: string) {
  if (kind === "attempt") return "Evidência da tentativa de leitura";
  if (kind === "archive") return "Evidência da leitura arquivada";
  return "Imagem da página";
}
