// Leituras da fila aberta, mantidas só enquanto a tela existe. Após salvar, apenas o item afetado é relido.
export class QueueSnapshot {
  private reads = new Map<string, unknown>()
  private stale = new Map<string, number>()
  private marks = 0

  /** Descarta tudo: troca de filtro ou Atualizar fila. Leituras em voo ficam no mapa antigo. */
  clear() {
    this.reads = new Map()
    this.stale = new Map()
  }

  invalidate(key: string) {
    this.stale.set(key, ++this.marks)
  }

  async read<T>(key: string, signal: AbortSignal, load: () => Promise<T>): Promise<T> {
    const reads = this.reads
    if (reads.has(key)) return reads.get(key) as T
    const value = await load()
    // Uma listagem interrompida devolve parte das linhas e não pode ser guardada.
    signal.throwIfAborted()
    reads.set(key, value)
    return value
  }

  /** Relê somente os itens invalidados. Uma leitura atrasada, de versão menor, é descartada. */
  async renew<T>(rows: T[], keyOf: (row: T) => string, signal: AbortSignal,
    load: (row: T) => Promise<T | undefined>, older: (next: T, previous: T) => boolean) {
    const stale = this.stale
    for (const row of rows.filter(row => stale.has(keyOf(row)))) {
      const key = keyOf(row)
      const mark = stale.get(key)
      const next = await load(row)
      signal.throwIfAborted()
      const index = rows.findIndex(other => keyOf(other) === key)
      if (index < 0 || (next && older(next, rows[index]))) continue
      if (next) rows[index] = next
      else rows.splice(index, 1)
      if (stale.get(key) === mark) stale.delete(key)
    }
  }
}
