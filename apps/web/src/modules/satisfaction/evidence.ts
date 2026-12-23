import { focusEvidence, rpc, SatisfactionError, type Evidence } from "./api";

type Target = { p_research: string; p_document: string; p_page: number };

// A ordem do cursor é por UUID, independente da prioridade e da data do recorte.
export async function focusedEvidence(target: Target, focus: string, parent: AbortSignal) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(12000)]);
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
  throw new SatisfactionError("Busca de evidências incompleta. Consulte a lista paginada.", "other");
}

export function evidenceLabel(kind: string) {
  if (kind === "attempt") return "Evidência da tentativa de leitura";
  if (kind === "archive") return "Evidência da leitura arquivada";
  return "Imagem da página";
}
