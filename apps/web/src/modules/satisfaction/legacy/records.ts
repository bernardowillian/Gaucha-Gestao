import { rpc, type Batch, type FormDetail, type Page } from '../api'
import { indicatorLabel, indicatorsFor, reasonLabel, summarize } from '../model'
import { unavailable } from './bridge'
import type { Campaign } from './campaign'
import type { BatchHeader } from './api'
import { recovered } from './recoveryHistory'
import type { QueueSnapshot } from './snapshot'

async function pages(research: string, signal: AbortSignal, batch?: string) {
  const rows: Page[] = []
  while (true) {
    const last = rows.at(-1)
    const part = await rpc(
      'sat06_pages',
      {
        p_research: research,
        p_batch: batch ?? null,
        p_after_document: last?.document_id ?? null,
        p_after_page: last?.page_number ?? null,
      },
      signal,
    )
    rows.push(...part)
    if (part.length < 50) return rows
  }
}

// PDF histórico sem registro de página: existe no lote, mas não em sat06_pages.
async function unpaged(research: string, signal: AbortSignal, batch?: string) {
  const rows: Awaited<ReturnType<typeof rpc<'sat07_documents'>>> = []
  while (true) {
    const part = await rpc(
      'sat07_documents',
      { p_research: research, p_batch: batch ?? null, p_after: rows.at(-1)?.document_id ?? null },
      signal,
    )
    rows.push(...part)
    if (part.length < 50) return rows
  }
}

// Lê as fichas na ordem da RPC, quatro detalhes por vez. Uma falha é repetida do mesmo ponto.
function formReader(research: string, batch: string | null, origin: string | null) {
  let part: import('../api').FormRow[] | undefined
  let next = 0
  let after: string | null = null
  return async (rows: FormDetail[], signal: AbortSignal) => {
    part ??= await rpc(
      'sat04_forms',
      { p_research: research, p_batch: batch, p_origin: origin, p_after: after },
      signal,
    )
    const chunk = await Promise.all(
      part!.slice(next, next + 4).map((row) => rpc('sat04_form', { p_form: row.id }, signal)),
    )
    for (const f of chunk) if (f?.research_id === research) rows.push(f)
    next += 4
    if (next < part!.length) return false
    if (part!.length < 100) return true
    after = part![99].id
    part = undefined
    next = 0
    return false
  }
}

async function forms(research: string, signal: AbortSignal, batch: string | null, origin: string | null) {
  const step = formReader(research, batch, origin)
  const rows: FormDetail[] = []
  while (!(await step(rows, signal)));
  return rows
}

const pageKey = (p: Page) => p.document_id + '/' + p.page_number

// As versões só crescem: uma leitura com alguma versão menor é anterior à que já está na fila.
const olderForm = (next: FormDetail, previous: FormDetail) => next.comment_version < previous.comment_version
  || next.answers.some(a => a.version < (previous.answers.find(b => b.indicator === a.indicator)?.version ?? 0))

async function formIds(research: string, signal: AbortSignal) {
  const ids: string[] = []
  while (true) {
    const part: import('../api').FormRow[] = await rpc(
      'sat04_forms', { p_research: research, p_after: ids.at(-1) ?? null }, signal)
    ids.push(...part.map(row => row.id))
    if (part.length < 100) return ids
  }
}

function votes(f: FormDetail) {
  return f.answers.map((a) => {
    const reading = f.answer_readings
      .filter((r) => r.indicator === a.indicator)
      .sort((x, y) => y.attempt - x.attempt)[0]
    const reviewed = f.answer_history.some((h) => h.indicator === a.indicator)
    return {
      ...a,
      label: indicatorLabel(a.indicator),
      option: a.final_option,
      rule: reading?.rule,
      automatic_option: reading?.automatic_option,
      automatic_state: reading?.automatic_state,
      suggestion: reading?.suggested_option,
      reason: reading?.reason_code,
      reason_code: reading?.reason_code,
      reviewed,
      decision: reviewed ? 'manual' : reading ? 'automatic' : null,
      detected: null,
      confirmed: null,
    }
  })
}

type Decision = {
  action: string
  version: number
  versions: Record<string, number> | null
  request_id: string
  justification: string
  marks: Record<string, string[]>
  comment: string
  comment_version?: string | null
  text: string | null
}
/** Intervalo mínimo entre as atualizações da tela enquanto a fila completa chega. */
const PROGRESS_INTERVAL = 400

export async function records(
  path: string,
  q: URLSearchParams,
  signal: AbortSignal,
  campaigns: Campaign[],
  headers: (Batch & BatchHeader)[],
  method: string,
  body: Decision,
  snapshot?: QueueSnapshot,
): Promise<unknown> {
  const read = <T>(key: string, load: () => Promise<T>) => snapshot ? snapshot.read(key, signal, load) : load()
  const [, area, id, action, kind, doc, , num] = path.split('/')
  const offset = Number(q.get('offset'))
  const slice = <T>(items: T[]) => ({ items: items.slice(offset, offset + 30), more: items.length > offset + 30 })
  if (area === 'reviews' && id) {
    const f = await rpc('sat04_form', { p_form: id }, signal)
    if (!f) unavailable()
    const readings = f.answer_readings
      .filter((r) => r.indicator === action)
      .map((r) => ({ ...r, id: r.attempt, reason: r.reason_code }))
    const decisions = f.answer_history
      .filter((h) => h.indicator === action)
      .map((h) => ({
        ...h,
        at: h.decided_at,
        option: h.final_option,
        previous_state: h.previous_state,
        previous_option: h.previous_option,
      }))
    return { decisions, readings }
  }
  const specificBatch = area === 'imports' && id && !['management', 'comments', 'documents'].includes(id)
  const c = specificBatch
    ? campaigns.find((c) => c.id === headers.find((h) => h.id === id)?.campaign_id)
    : campaigns[0]
  if (!c) unavailable()
  const manual = action === 'manual-surveys'
  const batchId = specificBatch ? id : kind === 'batches' ? doc : q.get('batch_id')
  const scope = c.id + ':' + (batchId ?? '')
  // Conferência e recuperação são por página; não recebem documentos sem página.
  const byPage = action === 'page-audit' || action === 'page-recovery' || id === 'documents'
  // Na recuperação há uma só coleção por pesquisa: o editor não tem lote, e o recorte é feito aqui.
  const shared = action === 'page-recovery'
  const stored = manual ? [] : await read('pages:' + (shared ? c.id : scope),
    () => pages(c.id, signal, shared ? undefined : batchId ?? undefined))
  // O editor de uma página sempre relê a própria página; a fila relê só o que foi decidido.
  if (doc && method === 'GET') snapshot?.invalidate(doc + '/' + num)
  await snapshot?.renew(stored, pageKey, signal,
    async p => (await rpc('sat06_pages', { p_research: c.id, p_document: p.document_id, p_page: p.page_number }, signal))[0],
    (next, previous) => next.recovery_version < previous.recovery_version)
  const sheets = shared && batchId ? stored.filter(p => p.batch_id === batchId) : stored
  const loose = manual || byPage ? [] : await read('unpaged:' + scope, () => unpaged(c.id, signal, batchId ?? undefined))
  const docs = [
    ...[...new Set(sheets.map((p) => p.document_id))].map((id) => {
      const group = sheets.filter((p) => p.document_id === id)
      return { id, name: group[0].original_name, pages: group.map((p) => p.page_number),
        received_at: group[0].received_at }
    }),
    ...loose.map((d) => ({ id: d.document_id, name: d.original_name, pages: [] as number[],
      received_at: d.received_at })),
  ]
  if (action === 'page-audit' && kind === 'batches') return docs
  if (action === 'page-recovery' || action === 'page-audit') {
    const rows = sheets
      .filter((p) => action === 'page-audit' || (p.status !== 'recognized' && p.disposition !== 'reference'))
      .map((p) => {
        const b = headers.find((b) => b.id === p.batch_id)
        return {
          ...p,
          filename: p.original_name,
          page: p.page_number,
          batch_number: b?.number,
          batch_name: b?.name,
          state: p.disposition ?? p.recovery_state ?? 'pending',
          reason: p.reason_code,
          busy: p.status === 'queued' || p.status === 'processing',
          version: p.recovery_version,
        }
      })
    if (!doc) {
      const filtered = rows.filter(
        (p) =>
          (!q.get('state') || q.get('state') === 'all' || q.get('state') === p.state) &&
          (!q.get('document_id') || q.get('document_id') === p.document_id) &&
          (!q.get('reason') || q.get('reason') === p.reason_code),
      )
      const focus = filtered.findIndex((p) => p.page === Number(q.get('focus')))
      const start = focus >= 0 ? Math.floor(focus / 30) * 30 : offset
      return {
        items: filtered.slice(start, start + 30),
        offset: start,
        total: filtered.length,
        documents: docs,
        reasons: [...new Set(rows.flatMap((p) => (p.reason ? [p.reason] : [])))].map((code) => ({
          code,
          label: reasonLabel(code),
        })),
        counts: Object.fromEntries(
          ['pending', 'recovered', 'rescan', 'disregarded'].map((s) => [
            s,
            rows.filter((p) => p.state === s).length,
          ]),
        ),
      }
    }
    const p = rows.find((p) => p.document_id === doc && p.page === Number(num))
    if (!p) unavailable()
    if (method !== 'GET') {
      try {
        await rpc('sat05_decide_page', {
          p_document: doc,
          p_page: p.page,
          p_request: body.request_id,
          p_action: body.action,
          p_version: body.version,
          p_reason: body.justification || null,
          p_answer_versions: body.action === 'save' ? body.versions : null,
          p_answers:
            body.action === 'save'
              ? { marks: body.marks, comment: body.comment, text: body.text,
                  comment_version: Number(body.comment_version ?? 0) }
              : null,
          })
      } finally {
        snapshot?.invalidate(doc + '/' + num)
      }
      // A gravação está confirmada; a releitura é pedida à parte e pode falhar sozinha.
      return { state: body.action === 'save' ? 'recovered' : body.action === 'disregard' ? 'disregarded'
        : body.action === 'rescan' && p.state !== 'recovered' ? 'rescan' : body.action === 'rescan' ? p.state : 'pending' }
    }
    const f = p.form_id ? await rpc('sat04_form', { p_form: p.form_id }, signal) : null
    const history = f ? f.page_history.map(h => ({ ...h, at: h.decided_at, marks: h.details?.marks })) : (
      await rpc('sat06_page_history', { p_research: c.id, p_document: doc, p_page: p.page }, signal)
    ).map((h) => ({ ...h, at: h.decided_at }))
    const decided = recovered(f?.page_history ?? [])
    const attempts = f?.page_attempts.map((a) => ({ ...a, at: a.processed_at, reason: a.reason_code })) ?? []
    const counts = summarize(
      f?.published ? f.answers.map((a) => ({ ...a, option: a.final_option, total: 1 })) : [],
    )
    return {
      ...p,
      history,
      attempts,
      recovery_history: history,
      page_status: p.status,
      page_reason: p.reason,
      counts,
      reviewable_pending: counts.pending,
      total_fields: f?.answers.length ?? 0,
      forms: f ? [{ ...f, votes: votes(f), comment: f.body }] : [],
      survey_id: f?.id,
      versions: f ? Object.fromEntries(f.answers.map((a) => [a.indicator, a.version])) : null,
      // Lista vazia é Em branco. Resposta pendente, inválida ou excluída (inclusive ao desfazer) fica sem decisão.
      marks: Object.fromEntries(
        f?.answers.flatMap((a): [string, (string | null)[]][] => decided.marks[a.indicator]?.version === a.version ? [[a.indicator, decided.marks[a.indicator].marks]]
          : a.state === 'valid' ? [[a.indicator, [a.final_option]]]
          : a.state === 'blank' ? [[a.indicator, []]] : []) ?? [],
      ),
      comment: f?.comment_state
        ? { state: f.comment_state, text: f.body, updated_at: String(f.comment_version) }
        : null,
      // "Não existe comentário" não deixa situação na ficha: vem da decisão ainda vigente.
      comment_none: decided.comment?.choice === 'none' && decided.comment.version === f?.comment_version,
    }
  }
  if (area === 'imports' && id === 'documents')
    return slice(
      sheets
        .filter((p) => p.document_id === action)
        .map((p) => ({
          ...p,
          comment_crop: !!p.form_id,
          number: p.page_number,
          reason: p.reason_code,
          recovery_eligible: p.status !== 'recognized',
        })),
    )
  if (!manual && !['reviews', 'imports', 'surveys'].includes(area)) unavailable()
  const origin = manual || q.has('manual_only') ? 'manual' : area === 'reviews' ? 'imported' : null
  // Votos e comentários das telas operacionais operam com o início da fila; as demais leituras esperam tudo.
  const progressive = !manual && (area === 'reviews' || area === 'surveys' || id === 'comments') ? snapshot : undefined
  const collection = progressive?.collection(`forms:${scope}:${origin}`, () => formReader(c.id, batchId, origin))
  if (collection && !collection.rows.length) await collection.progress(0)
  signal.throwIfAborted()
  const complete = !collection || collection.done
  const loaded = collection?.rows.length ?? 0
  const list = collection?.rows ?? await read(`forms:${scope}:${origin}`, () => forms(c.id, signal, batchId, origin))
  // Fila descartada (filtro ou Atualizar fila) recomeça; incompleta, segue chegando sem travar a tela.
  const again = () => records(path, q, signal, campaigns, headers, method, body, snapshot)
  const follow = async (ready: boolean, result: object) => {
    if (complete) return result
    if (!ready) {
      await collection!.progress(loaded)
      signal.throwIfAborted()
      return again()
    }
    return {
      ...result,
      totals: undefined,
      loaded,
      continueLoading: async (next: AbortSignal) => {
        await new Promise(resolve => setTimeout(resolve, PROGRESS_INTERVAL))
        await collection!.progress(loaded)
        next.throwIfAborted()
        return records(path, q, next, campaigns, headers, method, body, snapshot)
      },
    }
  }
  await snapshot?.renew(list, f => f.id, signal, async f => {
    const next = await rpc('sat04_form', { p_form: f.id }, signal)
    return next?.research_id === c.id ? next : undefined
  }, olderForm)
  const positions = new Map<string, number>()
  if (list.length) {
    for (const [index, key] of (await read('positions:' + c.id, () => formIds(c.id, signal))).entries())
      positions.set(key, index + 1)
  }
  const describe = (f: FormDetail) => {
    const b = headers.find((b) => b.id === f.batch_id)
    const p = sheets.find((p) => p.form_id === f.id)
    return {
      ...f,
      numbering: { position: positions.get(f.id), total: positions.size },
      survey_id: f.id,
      unit: c.unit,
      campaign: c.name,
      campaign_id: c.id,
      competence: c.reference_date,
      file: p?.original_name ?? docs.find((d) => d.id === f.document_id)?.name,
      page: f.page_number,
      batch_number: b?.number ?? null,
      batch_name: b?.name ?? null,
      source: f.origin,
      state: f.comment_state,
      text: f.body,
      valid: f.answers.filter((a) => a.state === 'valid').length,
      blank: f.answers.filter((a) => a.state === 'blank').length,
      comments: f.body ? 1 : 0,
    }
  }
  // Atualizar fila: o item aberto volta a operar antes de a carga em ordem alcançá-lo.
  const open = progressive?.open?.split('/')[0]
  const at = open ? list.findIndex(f => f.id === open) : -1
  const unreached = !!open && !complete && at < 0
  let own: FormDetail | undefined
  if (open && area === 'reviews') {
    const key = 'open:' + open
    if (unreached) {
      // Releitura só dele, dentro do mesmo recorte da fila e também revalidada após salvar.
      const load = async () => {
        const f = await rpc('sat04_form', { p_form: open }, signal)
        return f?.research_id === c.id && (!batchId || f.batch_id === batchId) && (!origin || f.origin === origin)
          ? f : undefined
      }
      const rows = await read(key, async () => [await load()].filter(f => f !== undefined))
      await snapshot!.renew(rows, f => f.id, signal, load, olderForm)
      own = rows[0]
      if (own && !positions.size) {
        for (const [index, id] of (await read('positions:' + c.id, () => formIds(c.id, signal))).entries())
          positions.set(id, index + 1)
      }
    } else if (at >= 0) {
      // A carga em segundo plano não volta atrás do que a releitura do item aberto já trouxe.
      const seen = snapshot!.peek<FormDetail[]>(key)?.[0]
      if (seen && olderForm(list[at], seen)) list[at] = seen
    }
  }
  const items = list.map(describe)
  if (manual) {
    if (kind) {
      const f = items.find((f) => f.id === kind)
      if (!f) unavailable()
      return { ...f, comment: f.body, fields: votes(f).map((v) => ({ ...v, code: v.indicator })) }
    }
    const page = Math.max(1, Number(q.get('page')))
    const sum = (key: 'valid' | 'blank' | 'comments') => items.reduce((n, f) => n + f[key], 0)
    return {
      page,
      pages: Math.max(1, Math.ceil(items.length / 30)),
      total: items.length,
      valid: sum('valid'),
      blank: sum('blank'),
      comments: sum('comments'),
      items: items.reverse().slice((page - 1) * 30, page * 30),
    }
  }
  if (area === 'imports' && id === 'management') {
    const b = headers.find((b) => b.id === batchId)
    const file = action === 'document' ? docs.find((d) => d.id === kind) : undefined
    if (!b || (action === 'document' && !file)) unavailable()
    const group = items.filter((f) => !file || f.document_id === file.id)
    const counts = summarize(
      group.flatMap((f) => f.answers.map((a) => ({ ...a, option: a.final_option, total: 1 }))),
    )
    return {
      ...counts,
      unit: c.unit,
      campaign: c.name,
      batch: b,
      unit_active: c.unit_active,
      closed: !!c.closed_at,
      status: b.status,
      processing: ['queued', 'processing'].includes(b.status),
      identification: file?.name ?? 'Lote ' + b.number,
      last_document: !!file && docs.length === 1,
      documents: file ? 1 : docs.length,
      pages: file ? file.pages.length : sheets.length,
      forms: group.length,
      revisions: group.reduce((n, f) => n + f.answer_history.length, 0),
      comments_pending: group.filter((f) => f.state === 'pending').length,
      transcriptions: group.filter((f) => f.state === 'transcribed').length,
      destinations: headers.filter((h) => h.id !== b.id),
    }
  }
  if (area === 'imports' && id !== 'comments') {
    const b = headers.find((b) => b.id === id)
    if (!b) unavailable()
    const data = await rpc('sat04_dashboard', { p_research: c.id, p_batch: id }, signal)
    const count = (group: Page[], status: string) =>
      group.filter((p) => p.status === status || p.recovery_state === status || p.disposition === status).length
    const references = count(sheets, 'reference'),
      expected = (Math.max(b.expected_sheets ?? 0, b.pages_found) - references) * indicatorsFor(c.form_model).length
    const final = summarize(data.groups)
    const readings = list
      .filter((f) => f.published)
      .flatMap((f) =>
        f.answers
          .map((a) => [...f.answer_readings].reverse().find((r) => r.indicator === a.indicator))
          .filter((r) => r !== undefined),
      )
    const events = []
    for (let offset = 0; ; offset += 100) {
      const history = await rpc('sat04_research_history', { p_research: c.id, p_offset: offset }, signal)
      events.push(
        ...history
          .filter((h) => h.batch_id === b.id)
          .map((h) => ({ ...h, at: h.occurred_at, details: h.details ?? {} })),
      )
      if (history.length < 100) break
    }
    return {
      ...b,
      documents: docs.map((d) => {
        const group = sheets.filter((p) => p.document_id === d.id)
        const waiting = count(group, 'queued') + count(group, 'processing')
        const pending = list
          .filter((f) => f.document_id === d.id)
          .reduce((n, f) => n + f.answers.filter((a) => a.state === 'pending').length, 0)
        return {
          ...d,
          pages: group.length,
          processed: group.length - waiting,
          pending,
          status: b.status,
          byte_size: null,
          received_at: d.received_at ?? null,
          // Sem páginas, os formulários do PDF não têm como ser contados por reconhecimento.
          forms: group.length ? undefined : list.filter((f) => f.document_id === d.id).length,
          recognized: count(group, 'recognized'),
          recovered: count(group, 'recovered'),
          errors: group.filter((p) => p.status === 'failed' || p.status === 'geometry').length,
        }
      }),
      acquisition: {
        ...b,
        pages: b.pages_found,
        references,
        recognized: count(sheets, 'recognized'),
        recovered: data.recovered,
        rescan: count(sheets, 'rescan'),
        awaiting_recovery: sheets.filter(p => p.status !== 'recognized' && !p.disposition &&
          (!p.recovery_state || p.recovery_state === 'pending')).length,
        historical_errors: count(sheets, 'failed') + count(sheets, 'geometry'),
        difference: b.expected_sheets === null ? null : b.pages_found - b.expected_sheets,
      },
      processing: {
        single: readings.filter((a) => a.automatic_state === 'valid' && !a.rule).length,
        multiple: readings.filter((a) => !!a.rule).length,
      },
      automatic_coverage: { covered: readings.filter((a) => a.automatic_state === 'valid' || a.automatic_state === 'blank' || a.rule).length, expected },
      operational_coverage: { covered: final.valid + final.blank + final.invalid + final.excluded, expected },
      final_counts: final,
      events,
    }
  }
  const inFilters = (f: ReturnType<typeof describe>) =>
    (!q.get('page') || f.page === Number(q.get('page'))) &&
    (!q.get('file') || f.file?.includes(q.get('file')!)) &&
    (!q.get('document_id') || f.document_id === q.get('document_id'))
  const filtered = items.filter(inFilters)
  if (area === 'reviews') {
    const occurrences = (rows: typeof items) => rows
      .filter((f) => f.published)
      .flatMap((f) =>
        votes(f).map((v) => ({ ...f, ...v, detected: v.detected, multiple: !!v.rule })),
      )
    const all = occurrences(filtered)
    const view = q.get('view')
    // O voto aberto é devolvido mesmo quando o filtro já não o alcança.
    const keep = q.get('keep')
    const reread = own ? occurrences([describe(own)].filter(inFilters)) : []
    const kept = keep ? (unreached ? reread : all).find(v => `${v.survey_id}/${v.indicator}` === keep) ?? null : undefined
    const result = {
      kept,
      unreached,
      ...slice(
        all.filter(
          (v) =>
            (view === 'all' ||
              (view === 'reviewed'
                ? v.reviewed
                : view === 'multiple'
                  ? v.multiple
                  : v.automatic_state === 'pending' || v.state === 'pending')) &&
            (!q.get('state') || v.state === q.get('state')) &&
            (!q.get('reason') || v.reason_code === q.get('reason')),
        ),
      ),
      totals: {
        pending: all.filter((v) => v.state === 'pending').length,
        reviewed: all.filter((v) => v.reviewed).length,
        multiple: all.filter((v) => v.multiple).length,
      },
    }
    // O voto aberto já basta para operar; sem ele, falta o primeiro item da página.
    return follow(!!progressive?.open || result.items.length > 0, result)
  }
  const result = {
    unreached,
    ...slice(
      filtered.filter(
        (f) =>
          f.published &&
          (area === 'surveys' ||
            (f.state && f.state !== 'removed' && (!q.get('state') || f.state === q.get('state')))),
      ),
    ),
    totals: Object.fromEntries(
      ['pending', 'transcribed', 'dismissed', 'detected'].map((s) => [
        s,
        filtered.filter((f) => (s === 'detected' ? f.detected : f.state === s)).length,
      ]),
    ),
  }
  // O comentário aberto é lido à parte pelo editor; a fila não o espera.
  return follow(!!progressive?.open || result.items.length > 0, result)
}
