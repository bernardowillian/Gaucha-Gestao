/** Coleção lida em segundo plano, em ordem: as linhas já recebidas são sempre um prefixo da fila. */
export class Collection<T> {
  readonly rows: T[] = []
  done = false
  private failure?: { reason: unknown }
  private waiting: (() => void)[] = []
  private readonly controller = new AbortController()

  /** `step` acrescenta o próximo trecho e informa se terminou. Se falhar, é repetido do mesmo ponto. */
  constructor(private readonly step: (rows: T[], signal: AbortSignal) => Promise<boolean>) { void this.run() }

  get cancelled() { return this.controller.signal.aborted }

  cancel() {
    this.controller.abort()
    this.wake()
  }

  resume() {
    if (!this.failure) return
    this.failure = undefined
    void this.run()
  }

  /** Espera haver mais do que `seen` linhas, o fim ou o descarte; a falha da leitura é sempre repassada. */
  async progress(seen: number) {
    while (this.rows.length <= seen && !this.done && !this.failure && !this.cancelled)
      await new Promise<void>(resolve => this.waiting.push(resolve))
    if (this.failure) throw this.failure.reason
  }

  private wake() {
    for (const resolve of this.waiting.splice(0)) resolve()
  }

  private async run() {
    try {
      while (!this.done && !this.cancelled) {
        this.done = await this.step(this.rows, this.controller.signal)
        this.wake()
      }
    } catch (reason) {
      if (!this.cancelled) this.failure = { reason }
      this.wake()
    }
  }
}

// Leituras da fila aberta, mantidas só enquanto a tela existe. Após salvar, apenas o item afetado é relido.
export class QueueSnapshot {
  private reads = new Map<string, unknown>()
  private stale = new Map<string, number>()
  // Marca até a qual cada coleção está em dia: invalidar um item vale para todas as que o contêm.
  private since = new WeakMap<object, number>()
  private renewed = new WeakMap<object, Map<string, number>>()
  private marks = 0
  private collections = new Map<string, Collection<unknown>>()
  /** Item aberto que Atualizar fila mantém na tela, sem esperar a carga em ordem alcançá-lo. */
  open?: string

  /** Descarta tudo: troca de filtro ou Atualizar fila. Leituras em voo ficam no mapa antigo. */
  clear() {
    this.reads = new Map()
    this.stale = new Map()
    for (const collection of this.collections.values()) collection.cancel()
    this.collections = new Map()
    this.open = undefined
  }

  /** Leitura já guardada, sem pedir outra. */
  peek<T>(key: string) {
    return this.reads.get(key) as T | undefined
  }

  collection<T>(key: string, step: () => ConstructorParameters<typeof Collection<T>>[0]): Collection<T> {
    let found = this.collections.get(key) as Collection<T> | undefined
    if (found) found.resume()
    else {
      found = new Collection<T>(step())
      this.collections.set(key, found as Collection<unknown>)
      this.since.set(found.rows, this.marks)
    }
    return found
  }

  invalidate(key: string) {
    this.stale.set(key, ++this.marks)
  }

  async read<T>(key: string, signal: AbortSignal, load: () => Promise<T>): Promise<T> {
    const reads = this.reads
    if (reads.has(key)) return reads.get(key) as T
    const mark = this.marks
    const value = await load()
    // Uma listagem interrompida devolve parte das linhas e não pode ser guardada.
    signal.throwIfAborted()
    reads.set(key, value)
    if (typeof value === 'object' && value) this.since.set(value, mark)
    return value
  }

  /** Relê somente os itens invalidados. Uma leitura atrasada, de versão menor, é descartada. */
  async renew<T>(rows: T[], keyOf: (row: T) => string, signal: AbortSignal,
    load: (row: T) => Promise<T | undefined>, older: (next: T, previous: T) => boolean) {
    const stale = this.stale
    const renewed = this.renewed.get(rows) ?? new Map<string, number>()
    this.renewed.set(rows, renewed)
    const current = (key: string) => (stale.get(key) ?? 0) <= (renewed.get(key) ?? this.since.get(rows) ?? 0)
    for (const row of rows.filter(row => !current(keyOf(row)))) {
      const key = keyOf(row)
      const mark = stale.get(key)!
      const next = await load(row)
      signal.throwIfAborted()
      const index = rows.findIndex(other => keyOf(other) === key)
      if (index < 0 || (next && older(next, rows[index]))) continue
      if (next) rows[index] = next
      else rows.splice(index, 1)
      renewed.set(key, Math.max(mark, renewed.get(key) ?? 0))
    }
  }
}
