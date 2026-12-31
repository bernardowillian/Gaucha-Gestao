import { useCallback, useEffect, useState } from 'react'
import { ClipboardCheck } from 'lucide-react'
import { batchLabel, errorMessage, request, type BatchHeader } from './api'
import { useVoteName } from '../votes'
import { campaignHref } from './campaign'
import { formatNumber, periodLabel } from './format'
import { PrivateCrop } from './PrivateMedia'
import { EmptyState, ErrorState, PageHeading, useResource } from './ui'
import { useQueueViewport } from './useQueueViewport'
import { FormIdentification, type FormNumbering } from './FormIdentification'
import { VoteOptions } from './VoteOptions'
import { QueueSnapshot } from './snapshot'

type Item = {
  survey_id: string; numbering: FormNumbering; indicator: string; label: string; state: string; option: string | null; automatic_state: string
  unit: string; campaign: string; campaign_id: string; competence: string; file: string; batch_id: string; batch_number: number; batch_name: string | null
  page: number; detected: string[] | null; confirmed: string[] | null; reason: string; reason_code: string | null
  suggestion: string | null; version: string; rule: string | null; has_evidence: boolean
  research_id: string; document_id: string | null; page_number: number | null
}
// Enquanto a fila completa chega não há totais, e `loaded` informa quantos formulários já vieram.
// `unreached`: a carga em ordem ainda não chegou ao voto aberto.
type ReviewPage = { kept?: Item | null; unreached?: boolean; items: Item[]; more: boolean; loaded?: number; totals?: Record<'pending' | 'reviewed' | 'multiple', number> }
const pageSize = 30
const voteKey = (item: Item) => `${item.survey_id}/${item.indicator}`
export const voteStates: Record<string, string> = {
  valid: 'Validado', blank: 'Em branco', pending: 'Pendente', invalid: 'Inválido', excluded: 'Desconsiderado',
}
const reasons: Record<string, string> = {
  weak: 'Marcação fraca', edge: 'Traço na borda', multiple_uncertain: 'Múltiplas marcações incertas',
  possible_erasure: 'Possível rasura', multiple: 'Múltiplas marcas resolvidas',
}
type History = {
  decisions: { at: string; previous_state: string; previous_option: string | null
    state: string; option: string | null }[]
  readings: { id: string; algorithm_version: string; automatic_state: string; automatic_option: string | null
    reason: string; has_evidence: boolean }[]
}
function decisionLabel(state: string, option: string | null | undefined) {
  return option ? `${voteStates[state]} · ${option}` : voteStates[state]
}

function OccurrenceHistory({ route }: { route: string }) {
  const optionLabel = useVoteName()
  const load = useCallback((signal: AbortSignal) => request<History>(`${route}/history`, { signal }), [route])
  const history = useResource(route, load)
  if (history.error) return <ErrorState message={history.error} retry={history.reload} />
  if (!history.data) return <p>Carregando histórico…</p>
  const { decisions, readings } = history.data
  return <ul className="page-details">
    {decisions.map((item, index) => <li key={`decision-${index}`}>
      {new Date(item.at).toLocaleString('pt-BR')} · {decisionLabel(item.previous_state, optionLabel(item.previous_option))} → {decisionLabel(item.state, optionLabel(item.option))}
    </li>)}
    {readings.map(item => <li key={item.id}>
      {item.algorithm_version} · {decisionLabel(item.automatic_state, optionLabel(item.automatic_option))} · {item.reason}
      {item.has_evidence && <> · Recorte arquivado indisponível</>}
    </li>)}
    {decisions.length + readings.length === 0 && <li>Histórico vazio.</li>}
  </ul>
}

const actions = {
  accept: 'Aceitar sugestão',
  choose: 'Escolher avaliação',
  blank: 'Marcar em branco',
  exclude: 'Desconsiderar voto',
  pending: 'Manter pendente',
}
type DecisionAction = keyof typeof actions

function Occurrence({ item, gone, generation, busy, setBusy, snapshot, onSaved, onPrevious, onNext }: {
  item: Item; gone: boolean; generation: number; busy: boolean; setBusy: (busy: boolean) => void; snapshot: QueueSnapshot
  onSaved: (state: string, advance: boolean) => void
  onPrevious?: () => void; onNext?: () => void
}) {
  const optionLabel = useVoteName()
  const [selected, setSelected] = useState('')
  const [action, setAction] = useState<DecisionAction>()
  const [error, setError] = useState('')
  const [history, setHistory] = useState(false)
  const route = `/reviews/${voteKey(item)}`
  // Versão em que a escolha foi feita: atualizar a fila não a troca por baixo do operador.
  const [base, setBase] = useState<string>()
  const outdated = !!action && base !== undefined && item.version !== base

  function choose(next: DecisionAction) {
    setBase(current => current ?? item.version)
    setAction(next)
  }
  function discard() {
    setBase(undefined); setAction(undefined); setSelected(''); setError('')
  }

  async function save(advance: boolean) {
    if (!action || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await request<{ state: string }>(route, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, snapshot,
        body: JSON.stringify({ version: base ?? item.version, action, option: action === 'choose' ? selected : action === 'accept' ? item.suggestion : undefined }),
      })
      setBase(undefined)
      setAction(undefined)
      setSelected('')
      onSaved(result.state, advance)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  return <article className="panel import-panel review-item" aria-label="Ocorrência selecionada">
    <header className="panel-heading import-summary"><div>
      <h2>{item.label}</h2>
      <p>{item.campaign} · {item.unit} · {periodLabel(item.competence)}</p>
      <p className="review-source"><FormIdentification id={item.survey_id} numbering={item.numbering} /> <a href={campaignHref(item.campaign_id, 'importar', new URLSearchParams({ lote: String(item.batch_id) }))}>{batchLabel({ number: item.batch_number, name: item.batch_name })}</a> · {item.file} · página {item.page}</p>
    </div><strong className="status-pill" role="status">{decisionLabel(item.state, optionLabel(item.option))}</strong></header>
    <PrivateCrop id={item.survey_id} selector={item.indicator}
      source={{ research: item.research_id, document: item.document_id, page: item.page_number }}
      alt={`Recorte da marcação em ${item.label}`} />
    <div className="review-reading">
      <p><strong>Opções detectadas </strong>{item.detected ? item.detected.map(code => optionLabel(code)).join(', ') || 'Nenhuma' : 'Leitura indisponível'}</p>
      <p><strong>Marcações confirmadas </strong>{item.confirmed?.map(code => optionLabel(code)).join(', ') || 'Sem confirmação'}</p>
      <p><strong>Sugestão automática </strong>{optionLabel(item.suggestion) ?? 'Sem sugestão'}</p>
      {item.rule && <p><strong>Regra aplicada </strong>{item.rule}</p>}
      <p>{item.reason} <small>· {item.version}</small></p>
    </div>
    <fieldset className="review-decision" disabled={busy}>
      <legend>Decisão de revisão</legend>
      <VoteOptions name="review-vote" value={action === 'choose' ? selected : action === 'accept' ? item.suggestion ?? undefined : undefined}
        onChange={code => { setSelected(code); choose('choose') }} />
      <div className="form-actions">
        {(['accept', 'blank', 'exclude', 'pending'] as const).map(value =>
          <button key={value} type="button" className="button button-secondary"
            aria-pressed={action === value} disabled={value === 'accept' && !item.suggestion}
            onClick={() => choose(value)}>{actions[value]}</button>)}
      </div>
      <p className="registry-hint queue-feedback">{action && <span role="status">Seleção ainda não salva · {
        action === 'choose' ? optionLabel(selected) : actions[action]
      }</span>}</p>
    </fieldset>
    {outdated && <div className="notice notice-demo" role="alert">
      <p>Este voto mudou no servidor · {decisionLabel(item.state, optionLabel(item.option))}. Sua escolha foi mantida.</p>
      <div className="form-actions">
        <button type="button" className="button button-secondary" disabled={busy}
          onClick={() => { setBase(item.version); setError('') }}>Manter minha escolha</button>
        <button type="button" className="button button-secondary" disabled={busy} onClick={discard}>Descartar minha escolha</button>
      </div>
    </div>}
    {gone && <p className="notice notice-demo" role="alert">Este voto não está mais disponível na pesquisa.</p>}
    <div className="queue-feedback">{error && <span role="alert">{error}</span>}</div>
    <div className="form-actions">
      <button className="button button-primary" disabled={busy || gone || !action} onClick={() => void save(false)}>
        {busy ? 'Salvando…' : 'Salvar'}
      </button>
      <button className="button button-secondary" disabled={busy || gone || !action || !onNext}
        onClick={() => void save(true)}>Salvar e próximo</button>
      <button className="button button-secondary" disabled={busy || !onPrevious} onClick={onPrevious}>Anterior</button>
      <button className="button button-secondary" disabled={busy || !onNext} onClick={onNext}>Pular</button>
    </div>
    <details onToggle={event => setHistory(event.currentTarget.open)}>
      <summary>Histórico de leituras e decisões</summary>
      {history && <OccurrenceHistory key={`${generation}/${item.version}`} route={route} />}
    </details>
  </article>
}

export function Review({ campaign, params }: { campaign: string; params: URLSearchParams }) {
  const loadBatches = useCallback((signal: AbortSignal) =>
    request<BatchHeader[]>(`/imports?campaign_id=${campaign}`, { signal }), [campaign])
  const lots = useResource(campaign, loadBatches, campaign)
  const [batch, setBatch] = useState(params.get('lote') ?? '')
  const document = batch === params.get('lote') ? params.get('arquivo') : null
  const [page, setPage] = useState(params.get('pagina') ?? '')
  const [view, setView] = useState(params.get('visao') || 'occurrences')
  const [stateOverride, setState] = useState(params.get('estado'))
  const defaultsToPending = params.get('pendentes') === '1' || !params.size
  const state = stateOverride ?? (view === 'occurrences' && defaultsToPending ? 'pending' : '')
  const [reason, setReason] = useState(params.get('motivo') ?? '')
  const [position, setPosition] = useState(0)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [snapshot] = useState(() => new QueueSnapshot())
  // O voto aberto durante Atualizar fila permanece na tela, mesmo que saia do filtro.
  const [held, setHeld] = useState<Item>()
  const [refreshAsked, setRefreshAsked] = useState(false)
  // Voto que a consulta deve trazer mesmo fora do filtro, e quantas atualizações foram pedidas.
  const [keep, setKeep] = useState('')
  const [generation, setGeneration] = useState(0)
  const offset = Math.floor(position / pageSize) * pageSize
  const query = new URLSearchParams({ view, campaign_id: campaign })
  if (batch) query.set('batch_id', batch)
  if (document) query.set('document_id', document)
  if (Number.isInteger(Number(page)) && Number(page) >= 1) query.set('page', String(Number(page)))
  if (state) query.set('state', state)
  if (reason) query.set('reason', reason)
  const scope = String(query)
  query.set('offset', String(offset))
  if (keep) query.set('keep', keep)
  const key = String(query)
  const load = useCallback((signal: AbortSignal) => request<ReviewPage>(`/reviews?${key}`, { signal, snapshot }), [key, snapshot])
  const { data, error, reload, refreshing, dataKey } = useResource(key, load, scope)
  const visibleOffset = Number(new URLSearchParams(dataKey).get('offset'))
  const items = data?.items ?? []
  const heldAt = held ? items.findIndex(item => voteKey(item) === voteKey(held)) : -1
  const index = heldAt >= 0 ? heldAt : Math.max(0, Math.min(position - visibleOffset, items.length - 1))
  // Fora do filtro, o sucessor já ocupa a posição do voto retido.
  const missing = !!held && heldAt < 0
  const kept = held && keep === voteKey(held) ? data?.kept : undefined
  const loading = data?.loaded !== undefined
  // A posição pedida ainda não chegou: não mostrar outro voto no lugar dela.
  const awaiting = loading && position - visibleOffset >= items.length
  const selected = held ? items[heldAt] ?? kept ?? held : awaiting ? undefined : items[index]
  const gone = missing && kept === null && !refreshing
  const following = missing ? index : index + 1
  const hasNext = Boolean(data?.more || following < items.length || loading)

  // Sem a posição do voto aberto na fila, não há anterior nem próximo confiáveis.
  const unreached = !!held && !!data?.unreached
  const viewport = useQueueViewport(selected && !unreached ? voteKey(selected) : undefined, refreshing)

  useEffect(() => {
    if (!refreshing && data && !loading && !data.items.length && offset) setPosition(offset - 1)
  }, [data, offset, refreshing])

  // Declarado após as leituras: ao sair, elas são canceladas antes do descarte.
  useEffect(() => () => snapshot.clear(), [snapshot])

  function refresh() {
    viewport.preserve()
    setHeld(selected)
    setRefreshAsked(true)
    setMessage('')
    setKeep(selected ? voteKey(selected) : '')
    setGeneration(value => value + 1)
    snapshot.clear()
    snapshot.open = selected && voteKey(selected)
    lots.reload()
    reload()
  }

  function select(position: number) {
    viewport.preserve()
    snapshot.open = undefined
    setHeld(undefined); setRefreshAsked(false)
    setPosition(position)
    setMessage('')
  }

  function resetFilters() {
    viewport.reset()
    snapshot.clear()
    setHeld(undefined); setRefreshAsked(false); setKeep('')
    setPosition(0)
    setMessage('')
  }

  function saved(nextState: string, advance: boolean) {
    if (!selected) return
    // O sucessor ainda é desconhecido: o voto salvo permanece na tela com o estado novo.
    if (unreached) {
      viewport.preserve()
      setRefreshAsked(false)
      setMessage('Decisão salva.')
      reload()
      return
    }
    snapshot.open = undefined
    const stays = !missing && (!state || state === nextState)
      && (view !== 'occurrences' || selected.automatic_state === 'pending' || nextState === 'pending')
    // Quando o voto sai do filtro, seu sucessor ocupa a mesma posição na fila.
    viewport.preserve()
    setHeld(undefined); setRefreshAsked(false)
    setPosition(offset + index + (advance && stays ? 1 : 0))
    setMessage('Decisão salva.')
    reload()
  }

  return <>
    <PageHeading title="Revisão de votos" description="Confira a marcação original e registre a decisão final de cada indicador." />
    <fieldset className="panel import-fields import-panel review-filters" aria-label="Filtros da revisão" disabled={busy}>
      <label>Lote<select value={batch} onChange={event => { setBatch(event.target.value); resetFilters() }}>
        <option value="">Todos os lotes</option>
        {batch && !lots.data?.some(item => String(item.id) === batch) && <option value={batch}>Lote selecionado</option>}
        {lots.data?.map(item => <option key={item.id} value={item.id}>{batchLabel(item)} · {item.unit}</option>)}
      </select></label>
      <label>Ocorrências<select value={view} onChange={event => {
        setView(event.target.value); setReason(''); resetFilters()
      }}>
        <option value="occurrences">Encaminhadas para revisão</option>
        <option value="reviewed">Revisadas por uma pessoa</option>
        <option value="multiple">Votos múltiplos resolvidos</option>
        <option value="all">Todas as leituras</option>
      </select></label>
      <label>Página<input type="number" min={1} step={1} value={page} onChange={event => { setPage(event.target.value); resetFilters() }} /></label>
      <label>Estado<select value={state} onChange={event => { setState(event.target.value); resetFilters() }}>
        <option value="">Todos os estados</option>
        {Object.entries(voteStates).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Motivo<select value={reason} onChange={event => { setReason(event.target.value); resetFilters() }}>
        <option value="">Todos os motivos</option>
        {Object.entries(reasons).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      {document && <p className="registry-hint">
        <a href={campaignHref(campaign, 'conferencia', new URLSearchParams({ lote: batch, arquivo: document, pagina: page }))}>Voltar à conferência da página</a>
        {' · '}<a href={campaignHref(campaign, 'revisao', new URLSearchParams({ lote: batch, pagina: page, pendentes: '1' }))}>Ver todos os PDFs do lote</a>
      </p>}
    </fieldset>
    {data && <dl className="panel import-counts comment-totals" aria-label="Resumo da revisão">
      {Object.entries({ 'Votos pendentes': data.totals?.pending, 'Revisados por uma pessoa': data.totals?.reviewed,
        'Múltiplos resolvidos automaticamente': data.totals?.multiple }).map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd>{value === undefined ? '…' : formatNumber(value)}</dd></div>)}
    </dl>}
    <div className="queue-toolbar">
      <p className="registry-hint queue-feedback" role="status">{message}{loading && !error &&
        ` Carregando a fila completa: ${formatNumber(data!.loaded!)} formulários lidos.`}{unreached && !error &&
        ' Anterior e próximo serão liberados quando a carga alcançar o voto aberto.'}</p>
      <button type="button" className="button button-secondary" disabled={busy || refreshing} onClick={refresh}>
        {refreshAsked && refreshing ? 'Atualizando…' : 'Atualizar fila'}</button>
    </div>
    {lots.error && <ErrorState message={lots.error} retry={lots.reload} />}
    {error && <ErrorState message={error} retry={reload} />}
    {!error && (!data || loading && !selected) && <p className="panel loading" role="status">Carregando ocorrências…</p>}
    <div ref={viewport.workspace} className="queue-workspace">
      {data && !loading && !items.length && !offset && !selected && <section className="panel import-panel"><EmptyState icon={ClipboardCheck}
        title={state === 'pending' ? 'Nenhum voto aguardando revisão' : 'Nenhuma ocorrência'}>
        Altere os filtros para consultar outras leituras.
      </EmptyState></section>}
      {selected && <div className="comment-grid">
        <section className="panel import-panel" aria-label="Fila de revisão">
          <ul className="comment-list review-list" ref={viewport.list}>
            {items.map((item, position) => <li key={voteKey(item)}>
            <button type="button" aria-pressed={voteKey(item) === voteKey(selected)} disabled={busy || refreshing}
              onClick={() => select(offset + position)}>
              <span className="comment-origin">
                <strong>{item.label}</strong>
                <span><FormIdentification id={item.survey_id} numbering={item.numbering} /> {batchLabel({ number: item.batch_number, name: item.batch_name })} · página {item.page}</span>
                {item.reason_code && <span>{reasons[item.reason_code] ?? item.reason}</span>}
              </span>
              <span className="status">{voteStates[item.state]}</span>
            </button>
          </li>)}</ul>
          {(offset > 0 || data?.more) && <div className="form-actions">
            <button className="button button-secondary" disabled={busy || refreshing || !offset}
              onClick={() => select(offset - pageSize)}>Página anterior</button>
            <button className="button button-secondary" disabled={busy || refreshing || !data?.more}
              onClick={() => select(offset + pageSize)}>Próxima página</button>
          </div>}
        </section>
        <Occurrence key={voteKey(selected)} item={selected} gone={gone} generation={generation} busy={busy || refreshing} setBusy={setBusy} snapshot={snapshot} onSaved={saved}
          onPrevious={!unreached && offset + index > 0 ? () => select(offset + index - 1) : undefined}
          onNext={!unreached && hasNext ? () => select(offset + following) : undefined} />
      </div>}
    </div>
  </>
}
