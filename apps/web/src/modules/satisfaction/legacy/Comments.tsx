import { FormIdentification, type FormNumbering } from './FormIdentification'
import { PrivateCrop, type CropSource } from './PrivateMedia'
import { PdfPageViewer, usePageView } from './PdfPageViewer'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { MessageSquareText } from 'lucide-react'
import { batchLabel, errorMessage, periodLabel, request } from './api'
import { CampaignSelect } from './CampaignSelect'
import { CompetenceSelect } from './CompetenceSelect'
import { formatNumber, formatTimestamp } from './format'
import { loadBatches } from './Imports'
import { QueueSnapshot } from './snapshot'
import { useQueueViewport } from './useQueueViewport'
import { UnitSelect } from './UnitSelect'
import { EmptyState, ErrorState, PageHeading, useResource } from './ui'

const states = { pending: 'Aguardando transcrição', transcribed: 'Transcrito', dismissed: 'Falso positivo' } as const
type State = keyof typeof states
type Origin = {
  survey_id: string; numbering: FormNumbering; unit: string; unit_id: string; campaign: string; competence: string; batch_id: string | null
  batch_number: number | null; batch_name: string | null
  document_id: string | null; file: string | null; page: number | null; source: 'manual' | 'imported'
  created_at: string | null
}
const decisionStates = { ...states, removed: 'Comentário removido' }
type Decision = { state: keyof typeof decisionStates; text: string | null }
type Item = Origin & Decision & { detected: boolean }
type Details = Decision & { version: number; source: CropSource;
  evidence: string | null; detected: boolean; updated_at: string | null; registered_at: string | null
  history: (Decision & { at: string })[]
}
type Page<T> = { items: T[]; more: boolean }
// Enquanto a fila completa chega não há totais, e `loaded` informa quantos formulários já vieram.
type Queue = Page<Item> & { unreached?: boolean; loaded?: number; totals?: Record<State | 'detected', number> }

function OriginLabel({ item }: { item: Origin }) {
  return <div className="comment-origin">
    <FormIdentification id={item.survey_id} numbering={item.numbering} />
    <span>{item.unit}</span>
    <span>{item.campaign} · {periodLabel(item.competence)} · {item.batch_number === null ? 'Cadastro manual' : batchLabel({ number: item.batch_number, name: item.batch_name })}</span>
    {item.file && <span>{item.file} · Página {item.page}</span>}
    {item.created_at && <span>{formatTimestamp(item.created_at)}</span>}
  </div>
}

function CommentEditor({ view, item, details, busy, setBusy, input, snapshot, onSaved, onPrevious, onNext }: {
  view: ReturnType<typeof usePageView>
  snapshot: QueueSnapshot
  item: Origin; details: Details; busy: boolean; setBusy: (busy: boolean) => void; input: RefObject<HTMLTextAreaElement | null>; onSaved: (next: boolean, decision: Decision) => void
  onPrevious?: () => void; onNext?: () => void
}) {
  // Versão e texto em que o rascunho se baseia: atualizar a fila não os troca por baixo do operador.
  const [base, setBase] = useState({ version: details.version, text: details.text ?? '' })
  const [text, setText] = useState(base.text)
  const [error, setError] = useState('')
  const dirty = text !== base.text
  const outdated = details.version > base.version
  function adopt() {
    setBase({ version: details.version, text: details.text ?? '' })
    setError('')
  }
  useEffect(() => {
    if (details.version > base.version && text === base.text) {
      adopt()
      setText(details.text ?? '')
    }
  }, [details.version])
  const pageRoute = `/comments/${item.survey_id}`

  async function save(state: 'transcribed' | 'dismissed', next = false) {
    if (busy || (state === 'transcribed' && !text.trim())) return
    setBusy(true)
    setError('')
    try {
      const saved = await request<Decision & { version: number }>(pageRoute, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, snapshot,
        body: JSON.stringify({
          state, text: state === 'transcribed' ? text.trim() : null,
          version: base.version,
        }),
      })
      setBase({ version: saved.version, text: saved.text ?? '' })
      setText(saved.text ?? '')
      onSaved(next, saved)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const submitter = (event.nativeEvent as SubmitEvent).submitter
    if (!text.trim()) {
      setError('Informe a transcrição.')
      input.current?.focus({ preventScroll: true })
      return
    }
    void save('transcribed', submitter?.getAttribute('value') === 'next')
  }

  return <section className="panel import-panel" aria-label="Transcrição">
    <header className="panel-heading"><div><h2>{details.state === 'pending' ? 'Transcrever comentário' : 'Editar comentário'}</h2>
      <OriginLabel item={item} />
      {details.registered_at && <p>Comentário registrado em {formatTimestamp(details.registered_at)}</p>}
      {details.updated_at && details.updated_at !== details.registered_at &&
        <p>Última edição em {formatTimestamp(details.updated_at)}</p>}
    </div><span className="status">{decisionStates[details.state]}</span></header>
    {item.document_id && item.page && <PdfPageViewer view={view} document={item.document_id} page={item.page} transcription />}
    {details.evidence && <details className="comment-crop" open>
      <summary>Recorte do comentário</summary>
      <PrivateCrop key={details.evidence} id={details.evidence} selector="comment" source={details.source}
        alt="Recorte original da área manuscrita" />
    </details>}
    {outdated && dirty && <div className="notice notice-demo" role="alert">
      <p>Este comentário mudou no servidor · {decisionStates[details.state]}{details.text && ` · ${details.text}`}. Seu rascunho foi mantido.</p>
      <div className="form-actions">
        <button type="button" className="button button-secondary" disabled={busy} onClick={adopt}>Manter meu rascunho</button>
        <button type="button" className="button button-secondary" disabled={busy}
          onClick={() => { adopt(); setText(details.text ?? '') }}>Usar o texto atual</button>
      </div>
    </div>}
    <form className="comment-form" onSubmit={submit} noValidate>
      <label>Transcrição<textarea ref={input} value={text} rows={5} maxLength={8000} required disabled={busy}
        onChange={event => setText(event.target.value)} /></label>
      <div className="form-actions comment-actions">
        <button className="button button-primary" disabled={busy || !text.trim()}>Salvar</button>
        <button className="button button-secondary" value="next" disabled={busy || !text.trim() || !onNext}>Salvar e próximo</button>
        {details.detected && details.state !== 'dismissed' && <button type="button" className="button button-secondary"
          disabled={busy} onClick={() => void save('dismissed')}>Não é um comentário</button>}
        <button type="button" className="button button-secondary" disabled={busy || !onPrevious} onClick={onPrevious}>Anterior</button>
        <button type="button" className="button button-secondary" disabled={busy || !onNext} onClick={onNext}>Pular</button>
      </div>
      {error && <div className="queue-feedback"><span role="alert">{error}</span></div>}
    </form>
    {!!details.history.length && <details>
      <summary>Histórico de transcrições</summary>
      <ul className="page-details">{details.history.map((entry, index) => <li key={index}>
        <strong>{formatTimestamp(entry.at)} · {decisionStates[entry.state]}</strong>
        {entry.text && <p className="comment-text">{entry.text}</p>}
      </li>)}</ul>
    </details>}
  </section>
}

export function Comments({ initialBatch = '', initialUnit = '', initialMonth = '', initialPending = false,
  initialCampaign = '', fixedCampaign }: {
  initialBatch?: string; initialUnit?: string; initialMonth?: string; initialPending?: boolean
  initialCampaign?: string; fixedCampaign?: string
}) {
  const view = usePageView()
  const [lookup, setLookup] = useState(false)
  const [selectedCampaign, setCampaign] = useState(initialCampaign)
  const campaign = fixedCampaign ?? selectedCampaign
  const [unit, setUnit] = useState(initialUnit)
  const [month, setMonth] = useState(initialMonth)
  const [batch, setBatch] = useState(initialBatch)
  const [state, setState] = useState(initialPending ? 'pending' : '')
  const [file, setFile] = useState('')
  const [page, setPage] = useState('')
  const [position, setPosition] = useState(0)
  const [chosen, setChosen] = useState(false)
  const [busy, setBusy] = useState(false)
  const offset = Math.floor(position / 30) * 30
  const input = useRef<HTMLTextAreaElement>(null)
  const focusNext = useRef<string | undefined>(undefined)
  const [message, setMessage] = useState('')
  const [snapshot] = useState(() => new QueueSnapshot())
  // O item aberto durante Atualizar fila permanece na tela, mesmo que saia do filtro.
  const [held, setHeld] = useState<Item | Origin>()
  const [refreshAsked, setRefreshAsked] = useState(false)
  const loadScopedBatches = useCallback((signal: AbortSignal) => fixedCampaign
    ? request<Awaited<ReturnType<typeof loadBatches>>>(`/imports?campaign_id=${fixedCampaign}`, { signal })
    : loadBatches(signal), [fixedCampaign])
  const batchesKey = `comments-batches:${fixedCampaign ?? ''}`
  const batches = useResource(batchesKey, loadScopedBatches, batchesKey)
  const query = new URLSearchParams()
  if (campaign) query.set('campaign_id', campaign)
  if (unit) query.set('unit_id', unit)
  if (month) query.set('competence', `${month}-01`)
  if (batch === 'manual') query.set('manual_only', 'true')
  else if (batch) query.set('batch_id', batch)
  if (lookup) {
    if (file.trim()) query.set('file', file.trim())
    if (Number(page) >= 1 && Number.isInteger(Number(page))) query.set('page', page)
  } else {
    if (state) query.set('state', state)
  }
  const endpoint = lookup ? '/surveys' : '/imports/comments'
  const scope = `${endpoint}?${query}`
  query.set('offset', String(offset))
  const path = `${endpoint}?${query}`
  const load = useCallback((signal: AbortSignal) => request<Queue | Page<Origin>>(path, { signal, snapshot }), [path, snapshot])
  const results = useResource(path, load, scope)
  const visibleOffset = Number(new URLSearchParams(results.dataKey?.split('?')[1]).get('offset'))
  const items = results.data?.items ?? []
  const loaded = results.data && 'loaded' in results.data ? results.data.loaded : undefined
  const loading = loaded !== undefined
  const totals = results.data && 'totals' in results.data ? results.data.totals : undefined
  const heldAt = held ? items.findIndex(item => item.survey_id === held.survey_id) : -1
  const current = heldAt >= 0 ? heldAt : Math.max(0, Math.min(position - visibleOffset, items.length - 1))
  // Fora do filtro, o sucessor já ocupa a posição do item retido.
  const missing = !!held && heldAt < 0
  // A posição pedida ainda não chegou: não mostrar outro formulário no lugar dele.
  const awaiting = loading && position - visibleOffset >= items.length
  const selected = held ? items[heldAt] ?? held : !awaiting && (!lookup || chosen) ? items[current] : undefined
  const following = missing ? current : current + 1
  const hasNext = following < items.length || !!results.data?.more || loading
  const hasPrevious = current > 0 || offset > 0
  const detailPath = selected ? `/comments/${selected.survey_id}` : ''
  const loadDetail = useCallback((signal: AbortSignal) =>
    detailPath ? request<Details>(detailPath, { signal }) : Promise.resolve(undefined), [detailPath])
  const details = useResource(detailPath, loadDetail, detailPath)
  // Sem a posição do item aberto na fila, não há anterior nem próximo confiáveis.
  const unreached = !!held && !!results.data && 'unreached' in results.data && !!results.data.unreached
  const viewport = useQueueViewport(selected && !unreached ? String(selected.survey_id) : undefined,
    results.refreshing || (!!selected && details.refreshing))

  useEffect(() => {
    if (!results.refreshing && results.data && !loading && !items.length && offset) setPosition(offset - 1)
  }, [results.data, results.refreshing, items.length, offset])

  // Declarado após as leituras: ao sair, elas são canceladas antes do descarte.
  useEffect(() => () => snapshot.clear(), [snapshot])

  useLayoutEffect(() => {
    if (!busy && !results.refreshing && details.data && selected &&
      focusNext.current !== undefined && focusNext.current !== selected.survey_id) {
      input.current?.focus({ preventScroll: true })
      input.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      focusNext.current = undefined
    }
    if (!results.refreshing && !loading && !selected) focusNext.current = undefined
  }, [selected, busy, results.refreshing, details.data])

  function refresh() {
    viewport.preserve()
    setHeld(selected)
    setRefreshAsked(true)
    setMessage('')
    snapshot.clear()
    snapshot.open = selected?.survey_id
    batches.reload()
    results.reload()
    details.reload()
  }

  function resetList() {
    viewport.reset()
    snapshot.clear()
    setHeld(undefined); setRefreshAsked(false)
    setPosition(0); setChosen(false); setMessage('')
    focusNext.current = undefined
  }

  function select(position: number, chosen = true) {
    viewport.preserve()
    snapshot.open = undefined
    setHeld(undefined); setRefreshAsked(false)
    setPosition(position)
    setChosen(chosen)
    setMessage('')
    focusNext.current = undefined
  }

  function saved(next: boolean, decision: Decision) {
    if (!selected) return
    viewport.preserve()
    const message = decision.state === 'dismissed' ? 'Falso positivo registrado.' : 'Comentário salvo.'
    // O sucessor ainda é desconhecido: o item salvo permanece aberto.
    if (unreached) {
      setRefreshAsked(false)
      details.reload()
      results.reload()
      setMessage(message)
      return
    }
    snapshot.open = undefined
    const remains = !missing && (lookup || !state || state === decision.state)
    setHeld(undefined); setRefreshAsked(false)
    const advance = next && hasNext
    if (advance) focusNext.current = selected.survey_id
    setPosition(offset + current + (advance && remains ? 1 : 0))
    details.reload()
    results.reload()
    setMessage(message)
  }

  const working = busy || results.refreshing

  return <>
    <PageHeading title="Comentários" description={lookup
      ? 'Localize o formulário para registrar ou editar seu comentário.'
      : 'Confira a página original e transcreva ou edite os comentários.'}
      actions={<button className="button button-primary" type="button" disabled={busy} onClick={() => {
        setLookup(!lookup); resetList()
      }}>{lookup ? 'Voltar à central' : 'Vincular a um formulário'}</button>} />
    <fieldset className="panel import-panel import-fields comment-filters" aria-label="Filtros dos comentários" disabled={busy}>
      {!fixedCampaign && <>
      <UnitSelect value={unit} onChange={value => { setUnit(value); setBatch(''); setCampaign(''); resetList() }} />
      <CompetenceSelect value={month} onChange={value => { setMonth(value); setBatch(''); setCampaign(''); resetList() }} />
      <CampaignSelect value={campaign} unit={unit} month={month}
        onChange={value => { setCampaign(value); setBatch(''); resetList() }} />
      </>}
      <label>Lote<select value={batch} onChange={event => { setBatch(event.target.value); resetList() }}>
        <option value="">Todos os lotes</option>
        {fixedCampaign && <option value="manual">Cadastros manuais</option>}
        {batch && batch !== 'manual' && !batches.data?.some(item => String(item.id) === batch) && <option value={batch}>Lote selecionado</option>}
        {batches.data?.filter(item => (!campaign || String(item.campaign_id) === campaign) && (!unit || String(item.unit_id) === unit) &&
          (!month || item.competence.startsWith(month))).map(item =>
          <option key={item.id} value={item.id}>{batchLabel(item)} · {item.unit}</option>)}
      </select></label>
      {lookup ? <>
        <label>Arquivo<input type="search" value={file} maxLength={255}
          onChange={event => { setFile(event.target.value); resetList() }} /></label>
        <label>Página<input type="number" min="1" step="1" value={page}
          onChange={event => { setPage(event.target.value); resetList() }} /></label>
      </> : <>
        <label>Estado da transcrição<select value={state} onChange={event => { setState(event.target.value); resetList() }}>
          <option value="">Todos os estados</option>
          {Object.entries(states).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select></label>
      </>}
    </fieldset>
    {(totals || loading) && <dl className="panel import-counts comment-totals" aria-label="Resumo dos comentários">
      {Object.entries({ 'Possíveis detectados': totals?.detected, 'Aguardando transcrição': totals?.pending,
        'Transcritos': totals?.transcribed, 'Falsos positivos': totals?.dismissed }).map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd>{value === undefined ? '…' : formatNumber(value)}</dd></div>)}
    </dl>}
    <div className="queue-toolbar">
      <p className="registry-hint queue-feedback" role="status">{message}{loading && !results.error &&
        ` Carregando a fila completa: ${formatNumber(loaded)} formulários lidos.`}{unreached && !results.error &&
        ' Anterior e próximo serão liberados quando a carga alcançar o item aberto.'}</p>
      <button type="button" className="button button-secondary" disabled={working || details.refreshing && !!selected} onClick={refresh}>
        {refreshAsked && results.refreshing ? 'Atualizando…' : 'Atualizar fila'}</button>
    </div>
    {batches.error && <ErrorState message={batches.error} retry={batches.reload} />}
    {results.error && <ErrorState message={results.error} retry={results.reload} />}
    {!results.error && (!results.data || loading && !selected && (!lookup || chosen || !items.length)) &&
      <p className="loading" role="status">Carregando…</p>}
    <div ref={viewport.workspace} className="queue-workspace">
      {results.data && !loading && !items.length && !selected && <section className="panel">
        <EmptyState icon={MessageSquareText} title={lookup ? 'Nenhum formulário encontrado' : 'Nenhum comentário encontrado'} />
      </section>}
      {(!!items.length || selected) && <div className="comment-grid">
        <section className="panel import-panel" aria-label={lookup ? 'Formulários encontrados' : 'Fila de comentários'}>
          <ul className="comment-list" ref={viewport.list}>{items.map((item, index) => <li key={item.survey_id}>
            <button type="button" aria-pressed={item.survey_id === selected?.survey_id}
              disabled={working} onClick={() => select(offset + index)}>
              <OriginLabel item={item} />
              {'state' in item && <span className="status">{decisionStates[(item as Item).state]}</span>}
            </button>
          </li>)}</ul>
          {(offset > 0 || results.data?.more) && <div className="form-actions">
            <button className="button button-secondary" disabled={working || !offset}
              onClick={() => select(offset - 30, !lookup)}>Página anterior</button>
            <button className="button button-secondary" disabled={working || !results.data?.more}
              onClick={() => select(offset + 30, !lookup)}>Próxima página</button>
          </div>}
        </section>
        {selected && <div className="comment-editor-slot">
          {details.error && <ErrorState message={details.error} retry={details.reload} />}
          {!details.error && !details.data && <p className="panel loading" role="status">Carregando transcrição…</p>}
          {details.data && <CommentEditor view={view} key={selected.survey_id} item={selected} details={details.data}
            input={input} busy={working || details.refreshing} setBusy={setBusy} snapshot={snapshot} onSaved={saved}
            onPrevious={!unreached && hasPrevious ? () => select(offset + current - 1) : undefined}
            onNext={!unreached && hasNext ? () => select(offset + following) : undefined} />}
        </div>}
      </div>}
    </div>
  </>
}
