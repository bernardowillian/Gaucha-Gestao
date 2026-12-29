// Reconstrói, pelo histórico de sat05_decide_page, o que o operador havia decidido na recuperação
// vigente. Sem imports: a integração com PostgreSQL carrega este arquivo direto no Node.

type Pair = { state: string; option: string | null }
type Details = {
  marks?: Record<string, string[]> | null
  comment?: string | null
  answer_versions?: Record<string, number> | null
  previous_answers?: Record<string, Pair> | null
  comment_version?: number | null
  previous_comment_version?: number | null
}
/** Cada valor só vale enquanto a resposta ou o comentário continuar nesta versão. */
export type Recovered = {
  marks: Record<string, { marks: string[]; version: number }>
  comment?: { choice: string; version: number }
}

/** `history` é o page_history de sat04_form, em ordem crescente de versão da página. */
export function recovered(history: { action?: string; details?: object | null }[]): Recovered {
  let current: Recovered = { marks: {} }
  let last: { details: Details; before: Recovered } | undefined
  for (const event of history) {
    const details = (event.details ?? {}) as Details
    if (event.action === 'save') {
      last = { details, before: current }
      current = { marks: {} }
      for (const [code, marks] of Object.entries(details.marks ?? {})) {
        const version = details.answer_versions?.[code]
        if (version !== undefined) current.marks[code] = { marks, version }
      }
      if (details.comment && details.comment_version != null) {
        current.comment = { choice: details.comment, version: details.comment_version }
      }
    } else if (event.action === 'undo' && last) {
      // O desfazimento devolve o que havia antes do último salvamento, com versões novas.
      const { details: undone, before } = last
      last = undefined
      current = { marks: {} }
      for (const [code, prior] of Object.entries(before.marks)) {
        const restored = undone.previous_answers?.[code]
        const replaced = details.previous_answers?.[code]
        const saved = undone.answer_versions?.[code]
        const version = details.answer_versions?.[code]
        if (!restored || !replaced || saved === undefined || version === undefined) continue
        // O salvamento desfeito só subiu a versão se trocou a resposta. Outra diferença é revisão posterior.
        const changed = restored.state !== replaced.state || restored.option !== replaced.option
        if (prior.version === saved - (changed ? 1 : 0)) current.marks[code] = { marks: prior.marks, version }
      }
      if (before.comment && before.comment.version === undone.previous_comment_version
          && details.comment_version != null) {
        current.comment = { choice: before.comment.choice, version: details.comment_version }
      }
    }
  }
  return current
}
