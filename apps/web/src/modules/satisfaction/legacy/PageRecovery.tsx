import { useEffect, useRef, useState } from 'react'
import { FileSearch } from 'lucide-react'
import { batchLabel, errorMessage, request, type BatchHeader } from './api'
import { useVoteOptions } from '../votes'
import { indicatorLabel, modelDescription, reasonLabel } from '../model'
import { canAddEntries, campaignHref, type Campaign } from './campaign'
import { formatPercent, formatTimestamp } from './format'
import { indicatorTone } from './indicatorTone'
import { PdfPageViewer, usePageView } from './PdfPageViewer'
import { VoteOptions } from './VoteOptions'
import { EmptyState, ErrorState, PageHeading } from './ui'
import { useQueueViewport } from './useQueueViewport'
import { QueueSnapshot } from './snapshot'
import type { ManualIndicator } from './ManualFields'

const PAGE_SIZE = 30
const criterionLabels = Object.fromEntries([
  ['pratos_dia', 'Pratos do dia'], ['apresentacao', 'Apresentação'], ['temperatura', 'Temperatura'],
  ['cheiro', 'Cheiro'], ['sabor', 'Sabor'], ['higiene_alimentos', 'Higiene dos alimentos'],
  ['atendimento', 'Atendimento'], ['higiene_utensilios', 'Higiene de utensílios'],
])
const unsaved = 'Há decisões ainda não salvas. Deseja sair da página?'
export const recoveryStates = {
  pending: 'Aguardando recuperação', recovered: 'Recuperada manualmente',
  rescan: 'Aguardando nova digitalização', disregarded: 'Desconsiderada',
}
const actionLabels: Record<string, string> = {
  save: 'Recuperação salva', pending: 'Mantida pendente', rescan: 'Nova digitalização solicitada',
  disregard: 'Página desconsiderada', undo: 'Recuperação desfeita',
}
type State = keyof typeof recoveryStates
type Action = keyof typeof actionLabels
type Comment = 'none' | 'later' | 'transcribe'
type Row = {
  document_id: string; filename: string; page: number; batch_id: string; batch_number: number
  batch_name: string | null; state: State; reason: string | null; reason_code: string | null
  recovery_state: string | null
  algorithm_version: string | null; busy: boolean
}
export type RecoveryEvent = {
  action: string; at: string; justification?: string; marks?: Record<string, string[]>
}
export type RecoveryAttempt = { status: string; at: string; reason?: string | null; algorithm_version?: string | null }
type Detail = Row & {
  versions: Record<string, number> | null; version: number; survey_id: string | null; marks: Record<string, string[]>; history: RecoveryEvent[]; attempts: RecoveryAttempt[]
  comment: { state: string; text: string | null; updated_at: string | null } | null
  comment_none?: boolean
}
type Queue = {
  items: Row[]; counts: Partial<Record<State, number>>; documents: { id: string; name: string }[]
  reasons: { code: string; label: string }[]; offset: number; total: number
}
type Draft = { marks: Record<string, string[]>; comment: Comment | ''; content: string }
const draftOf = (detail?: Detail): Draft => ({
  marks: detail?.marks ?? {},
  comment: detail?.comment?.state === 'transcribed' ? 'transcribe'
    // Sem comentário só é decisão do operador com a recuperação vigente ou restaurada pelo desfazimento.
    : detail?.comment?.state === 'pending' ? 'later'
    : detail?.recovery_state === 'recovered' || detail?.comment_none ? 'none' : '',
  content: detail?.comment?.text ?? '',
})
const commentLabels: Record<Comment | '', string> = {
  '': 'Não informado', none: 'Não existe comentário', later: 'Transcrever posteriormente', transcribe: 'Transcrever agora',
}
const sameMarks = (a?: string[], b?: string[]) => JSON.stringify(a && [...a].sort()) === JSON.stringify(b && [...b].sort())
const sameComment = (a: Draft, b: Draft) => a.comment === b.comment && (a.comment !== 'transcribe' || a.content === b.content)

/** Parte da resposta aberta, da atual no servidor e do rascunho: só o que foi editado prevalece sobre o servidor. */
function reconcile(base: Detail, server: Detail, draft: Draft) {
  const before = draftOf(base), after = draftOf(server)
  const codes = [...new Set([...Object.keys(before.marks), ...Object.keys(after.marks), ...Object.keys(draft.marks)])]
  const marks: Record<string, string[]> = {}
  const conflicts: string[] = []
  let edited = false
  for (const code of codes) {
    const mine = !sameMarks(draft.marks[code], before.marks[code])
    const value = mine ? draft.marks[code] : after.marks[code]
    if (value) marks[code] = value
    if (!mine || sameMarks(draft.marks[code], after.marks[code])) continue
    edited = true
    if (!sameMarks(before.marks[code], after.marks[code])) conflicts.push(code)
  }
  const mine = !sameComment(draft, before)
  const text = mine ? draft : after
  const differs = mine && !sameComment(draft, after)
  return {
    marks, comment: text.comment, content: text.content, dirty: edited || differs,
    conflicts, commentConflict: differs && !sameComment(before, after), after,
  }
}

const keyOf = (row: Row) => `${row.document_id}/${row.page}`
/** Página e versões sobre as quais uma decisão foi confirmada. */
const basisOf = (detail: Detail) => JSON.stringify([keyOf(detail), detail.version, detail.versions, detail.comment?.updated_at ?? null])
const detailPath = (path: string, row: Row) => `${path}/documents/${row.document_id}/pages/${row.page}`

export function recoveryHref(campaign: string, batch?: string, file?: string, page?: number) {
  const query = new URLSearchParams()
  if (batch) query.set('lote', String(batch))
  if (file) query.set('arquivo', String(file))
  if (page) query.set('pagina', String(page))
  return campaignHref(campaign, 'recuperacao', query)
}

export function RecoveryHistory({ history, attempts }: { history: RecoveryEvent[]; attempts: RecoveryAttempt[] }) {
  const options = useVoteOptions()
  return <details className="page-recovery-history">
    <summary>Histórico de leituras e decisões</summary>
    <ul className="page-details">
      {history.map((item, index) => <li key={index}>
        {formatTimestamp(item.at)} · {actionLabels[item.action] ?? item.action}
        {item.justification && <span>{item.justification}</span>}
        {item.marks && <ul>{Object.entries(item.marks).map(([indicator, marks]) =>
          <li key={indicator}>{criterionLabels[indicator] ?? indicatorLabel(indicator)} · {marks.map(mark => options.find(([code]) => code === mark)?.[1]).join(', ') || 'Em branco'}</li>)}</ul>}
      </li>)}
      {attempts.map((item, index) => <li key={index}>
        {formatTimestamp(item.at)} · {item.algorithm_version ?? 'OMR'} · {item.status === 'recognized' ? 'Leitura concluída' : 'Leitura rejeitada'}
        {item.reason && <span>{reasonLabel(item.reason)}</span>}
      </li>)}
    </ul>
  </details>
}

export function PageRecovery({ campaign, params }: { campaign: Campaign; params: URLSearchParams }) {
  const options = useVoteOptions()
  const view = usePageView()
  const path = `/campaigns/${campaign.id}/page-recovery`
  const [batches, setBatches] = useState<BatchHeader[]>([])
  const [catalog, setCatalog] = useState<ManualIndicator[]>([])
  const [batch, setBatch] = useState(params.get('lote') ?? '')
  const [file, setFile] = useState(params.get('arquivo') ?? '')
  const [state, setState] = useState<State | 'all'>(params.has('pagina') ? 'all' : 'pending')
  const [reason, setReason] = useState('')
  const [queue, setQueue] = useState<Queue>()
  const [detail, setDetail] = useState<Detail>()
  const [marks, setMarks] = useState<Record<string, string[]>>({})
  const [comment, setComment] = useState<Comment | ''>('')
  const [content, setContent] = useState('')
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [confirmation, setConfirmation] = useState<{ action: 'undo' | 'disregard' | 'rescan'; basis: string }>()
  const [justification, setJustification] = useState('')
  const retry = useRef<{ key: string; id: string } | undefined>(undefined)
  const locked = useRef(false)
  const position = useRef(0)
  const alive = useRef(true)
  const viewport = useQueueViewport(detail && keyOf(detail), busy)
  const [snapshot] = useState(() => new QueueSnapshot())
  // Página aberta que mudou no servidor enquanto há respostas não salvas.
  const [server, setServer] = useState<Detail>()
  // Decisão já gravada cuja releitura falhou: repete somente a leitura.
  const [reread, setReread] = useState<{ read: () => Promise<void>; failure: string }>()

  function loadEditor(next: Detail | undefined) {
    const draft = draftOf(next)
    setDetail(next)
    setMarks(draft.marks)
    setComment(draft.comment)
    setContent(draft.content)
    setReread(undefined)
    setConfirmation(undefined)
    setJustification('')
    setDirty(false)
    setServer(undefined)
  }

  async function readQueue(params: URLSearchParams, index: number) {
    let result = await request<Queue>(`${path}?${params}`, { snapshot })
    if (!result.items.length && result.offset && result.total) {
      // A última página da fila esvaziou: volta para a anterior.
      const last = new URLSearchParams(params)
      index = result.total - 1
      last.set('offset', String(Math.floor(index / PAGE_SIZE) * PAGE_SIZE))
      result = await request<Queue>(`${path}?${last}`, { snapshot })
    }
    return { result, index }
  }

  async function load(params: URLSearchParams, start = 0, preferred?: string) {
    const { result, index } = await readQueue(params, start)
    const selected = result.items.find(row => keyOf(row) === preferred)
      ?? result.items[Math.min(Math.max(index - result.offset, 0), result.items.length - 1)]
    const next = selected ? await request<Detail>(detailPath(path, selected), { snapshot }) : undefined
    if (alive.current) {
      position.current = result.offset + (selected ? result.items.indexOf(selected) : 0)
      setQueue(result); loadEditor(next)
    }
  }

  async function work(action: () => Promise<void>) {
    if (locked.current) return
    locked.current = true
    setError('')
    setBusy(true)
    try { await action() }
    catch (failure) { if (alive.current) setError(errorMessage(failure)) }
    finally { locked.current = false; if (alive.current) setBusy(false) }
  }

  useEffect(() => {
    alive.current = true
    const filter = new URLSearchParams({ state })
    if (batch) filter.set('batch_id', batch)
    if (file) filter.set('document_id', file)
    const page = params.get('pagina')
    if (page && file) filter.set('focus', page)
    void work(async () => {
      const [batches, catalog] = await Promise.all([
        request<BatchHeader[]>(`/imports?campaign_id=${campaign.id}`),
        request<{ indicators: ManualIndicator[] }>(`/surveys/catalog?model=${campaign.form_model ?? 'modelo_01'}`),
        load(filter, 0, page ? `${file}/${page}` : undefined),
      ])
      if (alive.current) { setBatches(batches); setCatalog(catalog.indicators) }
    })
    return () => { alive.current = false }
    // A navegação por outro atalho monta uma nova área de trabalho.
  }, [])

  useEffect(() => {
    if (!dirty) return
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    let permitted = false
    const beforeLink = (event: MouseEvent) => {
      const element = event.composedPath().find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement)
      if (element && !element.getAttribute('target') && !event.ctrlKey && !event.metaKey &&
        (element as HTMLAnchorElement).href !== location.href) {
        if (window.confirm(unsaved)) permitted = true
        else event.preventDefault()
      }
    }
    const current = location.href
    const beforeHash = (event: HashChangeEvent) => {
      if (!permitted && !window.confirm(unsaved)) {
        event.stopImmediatePropagation()
        history.replaceState(history.state, '', current)
      }
      permitted = false
    }
    window.addEventListener('beforeunload', beforeUnload)
    document.addEventListener('click', beforeLink, true)
    window.addEventListener('hashchange', beforeHash, true)
    return () => {
      window.removeEventListener('beforeunload', beforeUnload)
      document.removeEventListener('click', beforeLink, true)
      window.removeEventListener('hashchange', beforeHash, true)
    }
  }, [dirty])

  const allowLeave = () => !dirty || window.confirm(unsaved)
  const current = queue?.items.findIndex(row => detail && keyOf(row) === keyOf(detail)) ?? -1
  const absolute = current >= 0 ? (queue?.offset ?? 0) + current : position.current
  // Fora da fila, o sucessor já ocupa a posição do item aberto.
  const following = detail && current < 0 ? absolute : absolute + 1
  const merged = server && detail ? reconcile(detail, server, { marks, comment, content }) : undefined

  function keepMine() {
    if (!server || !merged) return
    setDetail(server)
    setMarks(merged.marks)
    setComment(merged.comment)
    setContent(merged.content)
    setDirty(merged.dirty)
    setServer(undefined)
    setError('')
  }

  function filters(index: number, values = { batch, file, state, reason }) {
    const query = new URLSearchParams({ state: values.state, offset: String(Math.floor(index / PAGE_SIZE) * PAGE_SIZE) })
    if (values.batch) query.set('batch_id', values.batch)
    if (values.file) query.set('document_id', values.file)
    if (values.reason) query.set('reason', values.reason)
    return query
  }

  function refresh() {
    viewport.preserve()
    setMessage('')
    void work(async () => {
      snapshot.clear()
      const lots = request<BatchHeader[]>(`/imports?campaign_id=${campaign.id}`).then(value => { if (alive.current) setBatches(value) })
      if (!detail) { await Promise.all([lots, load(filters(absolute), absolute)]); return }
      const [{ result }] = await Promise.all([readQueue(filters(absolute), absolute), lots])
      if (!alive.current) return
      setQueue(result)
      const fresh = await request<Detail>(detailPath(path, detail), { snapshot })
      if (!alive.current) return
      const index = result.items.findIndex(row => keyOf(row) === keyOf(detail))
      position.current = index >= 0 ? result.offset + index : absolute
      if (!dirty && !confirmation) return loadEditor(fresh)
      // O histórico não depende do rascunho.
      setDetail({ ...detail, history: fresh.history, attempts: fresh.attempts })
      setReread(undefined)
      setServer(fresh.version !== detail.version || JSON.stringify(fresh.versions) !== JSON.stringify(detail.versions)
        || fresh.comment?.updated_at !== detail.comment?.updated_at ? fresh : undefined)
    })
  }

  function changeFilters(values: Partial<{ batch: string; file: string; state: State | 'all'; reason: string }>) {
    if (!allowLeave()) return
    const next = { batch, file, state, reason, ...values }
    viewport.reset()
    snapshot.clear()
    setBatch(next.batch); setFile(next.file); setState(next.state); setReason(next.reason)
    // A releitura pendente passa a valer para o recorte escolhido.
    if (reread) setReread({ ...reread, read: () => load(filters(0, next)) })
    void work(() => load(filters(0, next)))
  }

  function select(index: number) {
    if (!allowLeave() || !queue || index < 0 || index >= queue.total) return
    viewport.preserve()
    void work(async () => {
      const row = queue.items[index - queue.offset]
      // Com releitura pendente, navegar reconstrói fila e contadores antes de trocar de página.
      if (row && !reread) {
        const next = await request<Detail>(detailPath(path, row), { snapshot })
        position.current = index
        loadEditor(next)
      }
      else await load(filters(index), index, row && keyOf(row))
    })
  }

  function save(action: Action, next = false) {
    if (!detail) return
    if (action !== 'save' && dirty && !allowLeave()) return
    viewport.preserve()
    void work(async () => {
      const data = {
        action, version: detail.version, versions: detail.versions,
        ...(action === 'save' ? { marks, comment, text: comment === 'transcribe' ? content : null,
          comment_version: detail.comment?.updated_at ?? null } : { justification }),
      }
      const requestKey = JSON.stringify([keyOf(detail), data])
      if (retry.current?.key !== requestKey) retry.current = { key: requestKey, id: crypto.randomUUID() }
      const saved = await request<{ state: State }>(detailPath(path, detail), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, snapshot,
        body: JSON.stringify({ ...data, request_id: retry.current.id }),
      })
      setDirty(false)
      setConfirmation(undefined)
      setMessage(actionLabels[action] + '.')
      const leavesFilter = state !== 'all' && saved.state !== state
      const target = next && !leavesFilter && absolute + 1 < (queue?.total ?? 0) ? absolute + 1 : absolute
      const read = async () => {
        if (!next && leavesFilter) {
          const fresh = await request<Detail>(detailPath(path, detail), { snapshot })
          await load(filters(absolute), absolute)
          if (alive.current) { position.current = absolute; loadEditor(fresh) }
        } else {
          await load(filters(target), target, !next ? keyOf(detail) : undefined)
        }
      }
      setServer(undefined)
      try { await read() }
      catch (failure) {
        if (!alive.current) return
        setDetail({ ...detail, state: saved.state })
        setReread({ read, failure: errorMessage(failure) })
      }
    })
  }

  const answerText = (values?: string[]) => !values ? 'sem decisão'
    : values.map(mark => options.find(([code]) => code === mark)?.[1]).join(', ') || 'Em branco'
  const commentText = (value: Comment | '', text: string) => value === 'transcribe' ? text : commentLabels[value]
  const selected = Object.values(marks).map(values => options.find(([code]) => values.includes(code))?.[0])
  const valid = selected.filter(Boolean).length
  const favorable = selected.filter(value => value === 'muito_satisfeito' || value === 'satisfeito').length
  // Sem a releitura, as versões da tela são anteriores à gravação.
  const canEdit = canAddEntries(campaign) && detail?.state !== 'disregarded' && !detail?.busy && !reread
  // Vale a versão mais nova conhecida, ainda que a tela não a tenha adotado.
  const outdated = !!confirmation && !!detail && confirmation.basis !== basisOf(server ?? detail)
  const confirm = (action: 'undo' | 'disregard' | 'rescan') => {
    if (!detail) return
    setJustification('')
    setConfirmation({ action, basis: basisOf(detail) })
  }
  const canSave = canEdit && !busy && selected.length === catalog.length && catalog.length > 0 &&
    !!comment && (comment !== 'transcribe' || !!content.trim())

  return <>
    <PageHeading title="Recuperação de páginas" description="Confira o PDF original e registre as respostas das páginas rejeitadas." />
    <p className="notice campaign-destination"><strong>Formulário</strong> {modelDescription(campaign.form_model)}</p>
    <fieldset className="panel import-fields import-panel review-filters" aria-label="Filtros da recuperação" disabled={busy}>
      <label>Lote<select value={batch} onChange={event => changeFilters({ batch: event.target.value, file: '', reason: '' })}>
        <option value="">Todos os lotes</option>
        {batches.map(item => <option value={item.id} key={item.id}>{batchLabel(item)}</option>)}
      </select></label>
      <label>Arquivo PDF<select value={file} onChange={event => changeFilters({ file: event.target.value, reason: '' })}>
        <option value="">Todos os PDFs</option>
        {queue?.documents.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select></label>
      <label>Estado da recuperação<select value={state} onChange={event => changeFilters({ state: event.target.value as State | 'all' })}>
        <option value="all">Todos os estados</option>
        {Object.entries(recoveryStates).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Motivo da rejeição<select value={reason} onChange={event => changeFilters({ reason: event.target.value })}>
        <option value="">Todos os motivos</option>
        {queue?.reasons.map(item => <option key={item.code} value={item.code}>{item.label}</option>)}
      </select></label>
    </fieldset>
    <dl className="panel import-counts comment-totals" aria-label="Resumo da recuperação">
      {Object.entries(recoveryStates).map(([value, label]) =>
        <div key={value}><dt>{label}</dt><dd>{queue?.counts[value as State] ?? 0}</dd></div>)}
    </dl>
    <div className="queue-toolbar">
      <p role="status" className="registry-hint queue-feedback">{busy ? 'Atualizando recuperação…' : message}</p>
      <button type="button" className="button button-secondary" disabled={busy} onClick={refresh}>Atualizar fila</button>
    </div>
    {reread && <ErrorState message={`A decisão foi salva, mas a tela não pôde ser atualizada. ${reread.failure}`}
      retry={() => void work(async () => {
        try { await reread.read() }
        catch (failure) { if (alive.current) setReread({ ...reread, failure: errorMessage(failure) }) }
      })} />}
    {error && <ErrorState message={error} retry={() => { if (allowLeave()) void work(() => load(filters(absolute), absolute, detail && keyOf(detail))) }} />}
    <div ref={viewport.workspace} className="queue-workspace">
      {queue && !queue.items.length && !detail && <section className="panel">
        <EmptyState icon={FileSearch} title="Nenhuma página neste recorte" />
      </section>}
      {(!!queue?.items.length || detail) && <div className="comment-grid">
        <section className="panel import-panel" aria-label="Fila de recuperação">
          <ul className="comment-list recovery-list" ref={viewport.list}>{queue?.items.map((row, index) =>
            <li key={keyOf(row)}><button type="button" aria-pressed={current === index}
              disabled={busy} onClick={() => select((queue?.offset ?? 0) + index)}>
              <strong>{row.filename} · Página {row.page}</strong>
              <span>{batchLabel({ number: row.batch_number, name: row.batch_name })} · {campaign.name}</span>
              {row.reason && <small>{reasonLabel(row.reason)}</small>}
              <span className="status">{recoveryStates[row.state]}</span>
            </button></li>)}</ul>
          {queue && queue.total > PAGE_SIZE && <div className="form-actions">
            <button className="button button-secondary" disabled={busy || !queue.offset}
              onClick={() => select(queue.offset - PAGE_SIZE)}>Página anterior</button>
            <button className="button button-secondary" disabled={busy || queue.offset + PAGE_SIZE >= queue.total}
              onClick={() => select(queue.offset + PAGE_SIZE)}>Próxima página</button>
          </div>}
        </section>
        {detail && <section className="panel import-panel comment-editor-slot page-recovery-editor" aria-label="Editor da recuperação">
          <h2>{detail.filename} · Página {detail.page}</h2>
          <p>{batchLabel({ number: detail.batch_number, name: detail.batch_name })} · {campaign.name}</p>
          <p><strong>{recoveryStates[detail.state]}</strong></p>
          {detail.reason && <p>{reasonLabel(detail.reason)}</p>}
          {server && merged && <div className="notice notice-demo" role="alert">
            <p>Esta página mudou no servidor · {recoveryStates[server.state]}. Suas respostas foram mantidas.</p>
            <p>Ao manter as suas, os campos que você não editou passam a mostrar os valores atuais.</p>
            {(merged.conflicts.length > 0 || merged.commentConflict) && <>
              <p>Você e outro operador alteraram:</p>
              <ul>
                {merged.conflicts.map(code => <li key={code}>{`${indicatorLabel(code)} · sua resposta: ${answerText(marks[code])} · atual: ${answerText(merged.after.marks[code])}`}</li>)}
                {merged.commentConflict && <li>{`Comentário · sua resposta: ${commentText(comment, content)} · atual: ${commentText(merged.after.comment, merged.after.content)}`}</li>}
              </ul>
            </>}
            <div className="form-actions">
              <button type="button" className="button button-secondary" disabled={busy}
                onClick={keepMine}>Manter minhas respostas</button>
              <button type="button" className="button button-secondary" disabled={busy}
                onClick={() => loadEditor(server)}>Usar a versão atual</button>
            </div>
          </div>}
          {detail.algorithm_version && <p className="muted">OMR · {detail.algorithm_version}</p>}
          <PdfPageViewer view={view} key={detail.batch_id} document={detail.document_id} page={detail.page} transcription />
          <h3>Respostas da página</h3>
          <p>Selecione todas as marcas confirmadas ou indique Em branco. Se houver dúvida que possa mudar a resposta, mantenha a página pendente.</p>
          <div className="manual-indicators">
            {catalog.map(indicator => <fieldset key={indicator.code} disabled={busy || !canEdit}>
              <legend>{indicator.label}</legend>
              <VoteOptions name={indicator.code} marks={marks[indicator.code] ?? []} onChange={value => {
                const values = marks[indicator.code] ?? []
                const next = values.includes(value) ? values.filter(option => option !== value) : [...values, value]
                const updated = { ...marks }
                if (next.length) updated[indicator.code] = next
                else delete updated[indicator.code]
                setMarks(updated); setDirty(true)
              }}>
                <label className="vote-option"><input type="checkbox" checked={marks[indicator.code]?.length === 0}
                  onChange={() => {
                    const updated = { ...marks }
                    if (updated[indicator.code]?.length === 0) delete updated[indicator.code]
                    else updated[indicator.code] = []
                    setMarks(updated); setDirty(true)
                  }} /> Em branco</label>
              </VoteOptions>
            </fieldset>)}
          </div>
          <fieldset className="import-fields" disabled={busy || !canEdit}>
            <legend>Comentário</legend>
            <label>Situação do comentário<select value={comment} onChange={event => { setComment(event.target.value as Comment); setDirty(true) }}>
              <option value="">Selecione</option>
              <option value="none">Não existe comentário</option>
              <option value="later">Transcrever posteriormente</option>
              <option value="transcribe">Transcrever agora</option>
            </select></label>
            {comment === 'transcribe' && <label>Transcrição<textarea value={content} maxLength={8000} rows={4}
              onChange={event => { setContent(event.target.value); setDirty(true) }} /></label>}
          </fieldset>
          <dl className="import-counts" aria-label="Resumo das respostas">
            {options.map(([code, label]) =>
              <div key={code}><dt>{label}</dt><dd>{selected.filter(value => value === code).length}</dd></div>)}
            <div><dt>Em branco</dt><dd>{selected.length - valid}</dd></div>
            <div><dt>Campos preenchidos</dt><dd>{selected.length}</dd></div>
            <div><dt>Campos sem decisão</dt><dd>{catalog.length - selected.length}</dd></div>
            <div><dt>Votos válidos</dt><dd>{valid}</dd></div>
            {valid > 0 && <div><dt>Satisfação favorável</dt><dd data-tone={indicatorTone(100 * favorable / valid)}>{formatPercent(100 * favorable / valid)}</dd></div>}
          </dl>
          <div className="form-actions">
            {canEdit && <>
              <button className="button button-primary" disabled={!canSave} onClick={() => save('save', true)}>Salvar e próximo</button>
              <button className="button button-secondary" disabled={!canSave} onClick={() => save('save')}>Salvar recuperação</button>
            </>}
            <button className="button button-secondary" disabled={busy || absolute === 0} onClick={() => select(Math.min(absolute, queue?.total ?? 0) - 1)}>Anterior</button>
            <button className="button button-secondary" disabled={busy || following >= (queue?.total ?? 0)}
              onClick={() => select(following)}>Pular</button>
            {canEdit && (detail.state === 'recovered'
              ? <button className="button button-secondary button-danger-outline" disabled={busy || !!server}
                onClick={() => confirm('undo')}>Desfazer recuperação</button>
              : <>
                <button className="button button-secondary" disabled={busy} onClick={() => save('pending', true)}>Manter pendente</button>
                <button className="button button-secondary" disabled={busy || !!server} onClick={() => confirm('rescan')}>Necessita nova digitalização</button>
                <button className="button button-secondary button-danger-outline" disabled={busy || !!server}
                  onClick={() => confirm('disregard')}>Desconsiderar página</button>
              </>)}
          </div>
          {confirmation && outdated && <div className="notice notice-demo" role="alert">
            <p>A página mudou depois que a confirmação foi aberta. Nada foi enviado. Confira a versão atual e refaça a confirmação.</p>
            <div className="form-actions">
              <button type="button" className="button button-secondary" onClick={() => setConfirmation(undefined)}>Entendi</button>
            </div>
          </div>}
          {confirmation && !outdated && <div className="notice notice-demo">
            <p>{confirmation.action === 'rescan' ? 'A página será encaminhada para nova digitalização.' : confirmation.action === 'undo'
              ? 'O formulário, os votos e o comentário sairão dos resultados. A página voltará à fila com o mesmo PDF e histórico.'
              : 'A página ficará fora dos resultados. A finalização do lote poderá exigir justificativa.'}</p>
            <label>Justificativa<input value={justification} maxLength={500} onChange={event => setJustification(event.target.value)} /></label>
            <div className="form-actions">
              <button className="button button-secondary" disabled={busy || !justification.trim()}
                onClick={() => save(confirmation.action)}>Confirmar decisão</button>
              <button className="button button-secondary" onClick={() => setConfirmation(undefined)}>Cancelar</button>
            </div>
          </div>}
          <RecoveryHistory history={detail.history} attempts={detail.attempts} />
        </section>}
      </div>}
    </div>
  </>
}
