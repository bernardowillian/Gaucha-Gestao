import { client } from '../../../core/client'
import { removeDeletionObjects } from '../../../shared/storageDeletion'
import type { CampaignSummary } from './campaign'
import { listOverview, listResearches, listUnits, rpc, SatisfactionError, type Batch, type Research, type Unit } from '../api'
import { indicatorsFor, modelsIn, summarize, type FormModel } from '../model'
import { MAX_MULTIPART, MAX_PDF } from '../upload'
import { RequestError, type QueueRequest } from './api'
import { records } from './records'

export function unavailable(): never {
  throw new Error('Operação indisponível na Gaúcha Gestão. Nenhuma alteração foi enviada.')
}

function campaign(row: Research, units: Unit[]) {
  const unit = units.find((u) => u.id === row.unit_id)
  if (!unit) throw new Error('Unidade indisponível.')
  return {
    ...row,
    unit: unit.name,
    unit_active: unit.active,
    reference_date: row.competence,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? '',
    status: row.closed_at ? ('closed' as const) : ('open' as const),
    migrated_at: null,
  }
}

export async function batches(id: string, signal: AbortSignal) {
  const rows: Batch[] = []
  while (true) {
    signal.throwIfAborted()
    const part = await rpc('sat06_batches', { p_research: id, p_after: rows.at(-1)?.number ?? 0 }, signal)
    rows.push(...part)
    if (part.length < 50) return rows
  }
}

function overview(rows: Awaited<ReturnType<typeof listOverview>>, units: Unit[]) {
  const campaigns: CampaignSummary[] = rows.map(row => ({
    ...campaign(row, units),
    imports: row.imports,
    recovery: row.recovery,
    reviews: row.pending,
    comments: row.comments_pending,
    surveys: row.forms,
    batches: row.batches,
    registered_comments: row.comments_registered,
    provisional: row.provisional,
    valid: row.valid,
    satisfaction: row.satisfaction,
    favorable: row.favorable,
  }))
  const sum = (key: 'imports' | 'reviews' | 'comments' | 'recovery' | 'valid' | 'favorable' | 'surveys') =>
    campaigns.reduce((n, c) => n + c[key], 0)
  const valid = sum('valid'),
    favorable = sum('favorable')
  const totals = {
    valid,
    favorable,
    satisfaction: valid ? (100 * favorable) / valid : null,
    provisional: campaigns.some((c) => c.provisional),
    surveys: sum('surveys'),
    active_units: units.filter((u) => u.active).length,
    campaigns: campaigns.length,
    open_campaigns: campaigns.filter((c) => !c.closed_at).length,
    imports: sum('imports'),
    reviews: sum('reviews'),
    comments: sum('comments'),
    recovery: sum('recovery'),
  }
  return {
    totals,
    campaigns,
    units: units.map((u) => ({
      ...u,
      cover_version: null,
      campaigns: campaigns.filter((c) => c.unit_id === u.id),
    })),
  }
}

export async function dispatch(path: string, init?: QueueRequest): Promise<unknown> {
  const signal = init?.signal ?? new AbortController().signal
  const snapshot = init?.snapshot
  const read = <T>(key: string, load: () => Promise<T>) => snapshot ? snapshot.read(key, signal, load) : load()
  const { pathname, searchParams: q } = new URL(path, location.origin)
  const [, area, id, action] = pathname.split('/')
  const method = init?.method ?? 'GET'
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
  const catalog = (model?: FormModel) => indicatorsFor(model).map(([code, label]) => ({ code, label }))
  if (pathname === '/surveys/catalog') return { indicators: catalog((q.get('model') ?? undefined) as FormModel | undefined) }
  if (pathname === '/import-settings') {
    const [runtime] = await rpc('sat06_runtime', { p_research: q.get('campaign_id') }, signal)
    return {
      enabled: !!runtime?.enabled && runtime.unit_active,
      max_files: 40,
      max_file_bytes: MAX_PDF,
      max_batch_bytes: MAX_MULTIPART,
      max_pages: 1000,
    }
  }
  if (q.get('mode') === 'demo') unavailable()
  if (area === 'imports' && id === 'deletion') {
    const [, , , kind, target, step] = pathname.split('/')
    const args = { p_research: q.get('campaign_id'), p_kind: kind, p_target: target }
    const state = () => rpc('sat06_import_state', args, signal)
    if (method === 'GET' && step === 'status') return state()
    if (method === 'GET' && step === 'preview') {
      const preview = await rpc('sat06_import_preview', args, signal)
      return { ...preview, ...preview.counts }
    }
    if (method === 'DELETE' && body.confirm === true) {
      await rpc('sat06_begin_import_delete', { ...args, p_version: body.preview_version, p_phrase: body.identification })
    } else if (method !== 'POST' || step !== 'cleanup') unavailable()
    const result = await removeDeletionObjects(client?.storage, state, () => rpc('sat06_finish_import_delete', args))
    if (result !== 'completed') throw new RequestError('Solicite ao operador a conferência física do Storage.', {})
    return state()
  }
  if (area === 'campaigns' && id) {
    const args = { p_research: id }
    const state = () => rpc('sat06_delete_state', args, signal)
    if (method === 'GET' && action === 'deletion-status') return state()
    if (method === 'GET' && action === 'deletion-preview') {
      const preview = await rpc('sat06_delete_preview', args, signal)
      return { ...preview, ...preview.counts }
    }
    if ((method === 'DELETE' && !action && body.preview_version && body.phrase) ||
        (method === 'POST' && action === 'deletion-cleanup')) {
      if (method === 'DELETE') {
        await rpc('sat06_begin_delete', { ...args, p_version: body.preview_version, p_phrase: body.phrase })
      }
      const result = await removeDeletionObjects(client?.storage, state, () => rpc('sat06_finish_delete', args))
      if (result !== 'completed') throw new RequestError('É necessária a conferência física do Storage pelo operador.', {})
      return
    }
  }
  if (area === 'campaigns' && action === 'content' && method === 'GET') {
    const [row] = await listOverview({ p_research: id }, signal)
    return { empty: !!row && !row.forms && !row.batches }
  }
  if (method !== 'GET') {
    if (area === 'units') throw new Error('Operação indisponível nesta tela. Use a Administração do Core para cadastrar ou editar unidades.')
    if (area === 'campaigns' && ((!id && method === 'POST') || (id && !action && method === 'PUT'))) {
      const key = await rpc('sat04_save_research', {
        p_name: body.name,
        p_competence: body.reference_date + '-01',
        ...(body.form_model ? { p_model: body.form_model } : {}),
        ...(id ? { p_research: id, p_version: body.version } : { p_unit: body.unit_id }),
      })
      return dispatch('/campaigns/' + key)
    }
    if (area === 'campaigns' && method === 'POST' && ['close', 'reopen'].includes(action)) {
      try {
        await rpc('sat04_set_research_state', {
          p_research: id,
          p_version: body.version,
          p_closed: action === 'close',
          p_confirm: !!body.confirm,
        })
      } catch (error) {
        if (!(error instanceof SatisfactionError && error.kind === 'confirmation')) throw error
        const data = await rpc('sat04_dashboard', { p_research: id })
        const summary = await dispatch('/notifications/summary?campaign_id=' + id)
        throw new RequestError(error.message, { ...Object(summary), incomplete: data.batches_incomplete })
      }
      return dispatch('/campaigns/' + id)
    }
    if (pathname === '/surveys' && method === 'POST') {
      const key = await rpc('sat04_create_manual', {
        p_research: body.campaign_id,
        p_comment: body.comment.trim() || null,
        // O banco completa em branco os indicadores do modelo que não vierem.
        p_answers: body.answers,
      })
      return rpc('sat04_form', { p_form: key })
    }
    if (area === 'comments' && method === 'PUT') {
      try {
        const version = await rpc('sat04_review_comment', {
          p_form: id,
          p_version: body.version,
          p_text: body.text,
          p_state: body.state,
        })
        return { state: body.state, text: body.text, version }
      } finally {
        // Mesmo recusado ou sem resposta, o estado vigente desta ficha precisa ser relido.
        snapshot?.invalidate(id)
      }
    }
    if (area === 'reviews' && method === 'POST') {
      const state = (
        { choose: 'valid', accept: 'valid', exclude: 'excluded', blank: 'blank', pending: 'pending' } as Record<
          string,
          string
        >
      )[body.action]
      if (!state) unavailable()
      try {
        await rpc('sat04_review_answer', {
          p_form: id,
          p_indicator: action,
          p_version: body.version,
          p_state: state,
          p_option: body.option ?? null,
          p_justification: body.justification || null,
        })
        return { state }
      } finally {
        snapshot?.invalidate(id)
      }
    }
    if (area === 'imports' && id === 'documents' && pathname.endsWith('/disposition')) {
      return rpc('sat05_decide_page', {
        p_document: action,
        p_page: Number(pathname.split('/')[5]),
        p_version: body.version,
        p_request: body.request,
        p_action: body.disposition === 'disregarded' ? 'disregard' : body.disposition,
        p_reason: body.justification,
      })
    }
    if (area === 'imports' && action === 'finalize') {
      return rpc('sat04_finalize_batch', {
        p_batch: id,
        p_version: body.version,
        p_confirm: body.confirmed,
        p_justification: body.justification || null,
      })
    }
    if (action !== 'page-recovery') unavailable()
  }
  const offset = Number(q.get('offset'))
  const scope = {
    p_unit: area === 'units' && action === 'overview' ? id : q.get('unit_id') || null,
    p_research: area === 'campaigns' ? id || null : q.get('campaign_id') || null,
    p_competence: q.get('competence') || q.get('reference_date') || null,
  }
  if (area === 'dashboard') {
    const data = await rpc(
      'sat04_dashboard',
      {
        ...scope,
        p_origin: q.has('manual_only') ? 'manual' : null,
        p_batch: q.get('batch_id') || null,
        p_comments_offset: offset,
      },
      signal,
    )
    // Sem respostas no recorte, a pesquisa aberta ainda mostra os critérios do seu modelo.
    const fixed = !data.groups.length && scope.p_research
      ? (await rpc('sat04_researches', { p_research: scope.p_research }, signal))[0]?.form_model
      : undefined
    const models = modelsIn(data.groups.map((g) => g.indicator), fixed)
    if (id === 'comments') {
      const items = await Promise.all(
        data.comments.map(async (row) => {
          const f = await rpc('sat04_form', { p_form: row.form_id }, signal)
          if (!f) throw new Error('Formulário indisponível.')
          const c = (await dispatch('/campaigns/' + f.research_id, { signal })) as ReturnType<typeof campaign>
          const [page] = f.document_id
            ? await rpc(
                'sat06_pages',
                { p_research: f.research_id, p_document: f.document_id, p_page: f.page_number },
                signal,
              )
            : []
          const batch = page ? (await batches(f.research_id, signal)).find((b) => b.id === page.batch_id) : null
          const original =
            page && batch
              ? {
                  document_id: page.document_id,
                  page: page.page_number,
                  filename: page.original_name,
                  batch_number: batch.number,
                  batch_name: batch.name,
                }
              : undefined
          return {
            original,
            survey_id: f.id,
            text: row.text,
            registered_at: row.first_transcribed_at,
            unit: c.unit,
            campaign: c.name,
            competence: c.competence,
            batch_id: f.batch_id,
          }
        }),
      )
      return {
        items,
        pending: data.comments_pending,
        registered: data.comments_registered,
        more: offset + items.length < data.comments_registered,
      }
    }
    return {
      ...data,
      ...summarize(data.groups),
      mode: 'local',
      campaigns: data.researches,
      surveys: data.forms,
      manual_surveys: data.manual,
      imported_surveys: data.imported,
      recovered_surveys: data.recovered,
      models,
      indicators: models.flatMap(catalog).map((i) => ({ ...i, ...summarize(data.groups.filter((g) => g.indicator === i.code)) })),
    }
  }
  if (area === 'comments' && id) {
    const f = await rpc('sat04_form', { p_form: id }, signal)
    if (!f) unavailable()
    return {
      evidence: f.document_id ? f.id : null,
      source: { research: f.research_id, document: f.document_id, page: f.page_number },
      state: f.comment_state,
      text: f.body,
      detected: f.detected,
      version: f.comment_version,
      updated_at: f.comment_history.at(-1)?.decided_at,
      registered_at: f.comment_history.find((h) => h.state === 'transcribed')?.decided_at,
      history: f.comment_history.map((h) => ({ ...h, text: h.body, at: h.decided_at })),
    }
  }
  if (pathname === '/units') return listUnits(signal)
  if (area === 'units' || area === 'notifications') {
    const [units, rows] = await Promise.all([listUnits(signal), listOverview(scope, signal)])
    const info = overview(rows, units)
    if (area === 'notifications') return { ...info.totals, campaigns: info.campaigns }
    if (action === 'overview') return info.units.find((u) => u.id === id) ?? unavailable()
    return info
  }
  const [units, rows] = await Promise.all([
    read('units', () => listUnits(signal)),
    read('researches:' + JSON.stringify(scope), () => listResearches(scope, signal)),
  ])
  const campaigns = rows.map((r) => campaign(r, units))
  if (area === 'campaigns' && !action) return id ? (campaigns[0] ?? unavailable()) : campaigns
  const headers: (Batch & import('./api').BatchHeader)[] = []
  for (const c of campaigns) {
    if (area === 'campaigns' && action === 'manual-surveys') continue
    for (const b of await read('batches:' + c.id, () => batches(c.id, signal)))
      headers.push({
        ...b,
        status: b.is_empty ? 'empty' : b.status,
        campaign_id: c.id,
        unit: c.unit,
        unit_id: c.unit_id,
        competence: c.competence,
        created_at: b.received_at ?? null,
      })
  }
  if (area === 'imports' && !id)
    return headers.filter((b) => q.get('awaiting_action') !== 'true' || (!b.is_empty && (b.incomplete || b.unconfirmed)))
  if (action === 'dashboard-filters')
    return { manual: (await rpc('sat04_dashboard', { p_research: id }, signal)).manual > 0, batches: headers }
  return records(pathname, q, signal, campaigns, headers, method, body, snapshot)
}
