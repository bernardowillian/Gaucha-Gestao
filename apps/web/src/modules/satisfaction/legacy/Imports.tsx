import { useAuth } from '../../../core/auth/AuthProvider'
import { modelDescription, reasonLabel } from '../model'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { FileUp, Trash2, UploadCloud } from 'lucide-react'
import { batchLabel, batchStatus, errorMessage, notificationsChanged, periodLabel, request, uploadImport, type BatchHeader, type UploadStatus, type UploadReceipt, type BatchMetadata } from './api'
import { formatNumber, formatTimestamp, quarterFor } from './format'
import { canAddEntries, campaignHref, type Campaign } from './campaign'
import { recoveryHref, recoveryStates } from './PageRecovery'
import { PrivateCrop, PdfLink } from './PrivateMedia'
import { ImportManagement, type ImportOperation } from './ImportManagement'
import { EmptyState, ErrorState, PageHeading, useResource } from './ui'

type Settings = {
  enabled: boolean
  max_files: number; max_file_bytes: number; max_batch_bytes: number; max_pages: number
}
type Page = {
  form_id: string | null; recovery_version: number; number: number; status: string; reason: string | null; comment_status: string | null
  recovery_state: keyof typeof recoveryStates | null; recovery_eligible: boolean
  comment_crop: boolean; possible_duplicate: boolean
  disposition: 'reference' | 'disregarded' | null; profile: string | null
}
type Document = {
  id: string; name: string; byte_size: number | null; received_at: string | null; pages: number; processed: number; forms?: number
  recognized: number; recovered: number; errors: number; pending: number; status: string
}
type Batch = BatchHeader & { version: number;
  documents: Document[]
  acquisition: { expected_sheets: number | null; pages: number; references: number; disregarded: number
    recognized: number; recovered: number; errors: number; historical_errors: number; awaiting_recovery: number; rescan: number; ambiguous: number; difference: number | null }
  processing: Record<string, number>
  automatic_coverage: { covered: number; expected: number }
  operational_coverage: { covered: number; expected: number }
  final_counts: Record<string, number>
  events: { action: string; at: string; details: { justification?: string; document_id?: string; page?: number; other_batch?: number; original_batch_id?: string; moved_document_id?: string } }[]
}

export const loadBatches = (signal: AbortSignal) => request<BatchHeader[]>('/imports', { signal })

const mib = 1024 * 1024
const fileSize = (size: number) => size < mib
  ? `${Math.ceil(size / 1024)} KiB`
  : `${(size / mib).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MiB`
const quantity = (count: number, singular: string, plural: string) =>
  `${formatNumber(count)} ${count === 1 ? singular : plural}`
const running = (status: string) => ['queued', 'processing'].includes(status)
const commentLabels: Record<string, string> = {
  unreadable: 'Região de comentário não analisável', none: 'Sem comentário detectado',
  possible: 'Possível comentário',
}

const eventLabels: Record<string, string> = {
  document_deleted: 'PDF excluído', document_sent: 'PDF transferido para outro lote', document_received: 'PDF recebido de outro lote',
  reference_upload: 'Referência indicada ao importar', page_disposition: 'Classificação de página alterada',
  legacy_finalize: 'Finalização do piloto anterior', complement: 'PDF complementar adicionado', finalize: 'Lote finalizado', reprocess: 'Reprocessamento solicitado',
}

function DocumentPages({ doc, busy, active, revision, action, campaign, batch }: {
  doc: Document; busy: boolean; active: boolean; revision: number; campaign: string; batch: string
  action: (name: string, body?: object) => Promise<boolean>
}) {
  const [comment, setComment] = useState('')
  const [original, setOriginal] = useState('')
  const [pageDecision, setPageDecision] = useState('')
  const [offset, setOffset] = useState(0)
  const path = `/imports/documents/${doc.id}/pages?offset=${offset}&campaign_id=${campaign}&batch_id=${batch}`
  const load = useCallback((signal: AbortSignal) => request<{ items: Page[]; more: boolean }>(path, { signal }), [path, doc.processed, revision])
  const result = useResource(path, load)
  return <>
    {result.error && <ErrorState message={result.error} retry={result.reload} />}
    {!result.data && !result.error && <p role="status">Carregando páginas…</p>}
    <ul className="page-details">
      {result.data?.items.map(page => {
        const key = `${doc.id}/pages/${page.number}`
        return <li key={page.number}>
          <strong>Página {page.number}</strong> · {page.disposition === 'reference' ? 'Folha de referência'
            : page.disposition === 'disregarded' ? 'Página desconsiderada'
            : page.recovery_state && recoveryStates[page.recovery_state] ? recoveryStates[page.recovery_state]
            : page.status === 'recognized' ? 'Formulário reconhecido'
            : page.status === 'geometry' ? 'Página rejeitada na localização da grade' : 'Erro de leitura da página'}
          {page.recovery_eligible && <a className="button button-secondary"
            href={recoveryHref(campaign, batch, doc.id, page.number)}>
            {page.recovery_state === 'recovered' ? 'Consultar recuperação' : 'Recuperar página'}
          </a>}
          {page.profile && <span> · {page.profile}</span>}
          {page.reason && <span> · {reasonLabel(page.reason)}</span>}
          {page.possible_duplicate && <span> · Imagem idêntica em outra página. Confira a origem.</span>}
          {page.comment_status && <span> · {commentLabels[page.comment_status]}</span>}
          <button type="button" className="button button-secondary" aria-expanded={original === key}
            onClick={() => setOriginal(original === key ? '' : key)}>
            {original === key ? 'Ocultar imagem original' : 'Ver imagem original'}
          </button>
          {original === key && <PrivateCrop id={doc.id} selector={page.number} alt={`Página ${page.number} de ${doc.name}`}
             />}
          {page.comment_crop && <button type="button" className="button button-secondary"
            aria-expanded={comment === key} onClick={() => setComment(comment === key ? '' : key)}>
            {comment === key ? 'Ocultar comentário' : 'Ver área de comentário'}
          </button>}
          {comment === key && page.form_id && <PrivateCrop id={page.form_id} selector="comment"
            alt={`Área de comentário da página ${page.number}`} />}
          {!active && !page.disposition && <button type="button" className="button button-secondary"
            disabled={busy} onClick={() => void action(`retry?recognized=true&document_id=${doc.id}&page_number=${page.number}`)}>
            Reprocessar página
          </button>}
          {!active && page.recovery_state !== 'recovered' && <button type="button" className="button button-secondary" aria-expanded={pageDecision === key}
            onClick={() => setPageDecision(pageDecision === key ? '' : key)}>Conferir classificação</button>}
          {pageDecision === key && <form className="page-disposition" onSubmit={event => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            void action(`documents/${key}/disposition`, { ...Object.fromEntries(data), version:page.recovery_version, request:crypto.randomUUID() })
              .then(saved => { if (saved) setPageDecision('') })
          }}>
            <label>Situação da página<select name="disposition" required defaultValue="">
              <option value="" disabled>Selecione</option>
              {page.disposition !== 'reference' && <option value="reference">Cadastrar como referência</option>}
              {page.disposition !== 'disregarded' && <option value="disregarded">Desconsiderar página</option>}
              {page.disposition && <option value="restore">Voltar a processar como pesquisa</option>}
            </select></label>
            <label>Justificativa da página<input name="justification" required maxLength={500} /></label>
            <button className="button button-primary" type="submit" disabled={busy}>Salvar classificação</button>
          </form>}
        </li>
      })}
    </ul>
      {(offset > 0 || result.data?.more) && <div className="import-actions">
        <button type="button" className="button button-secondary" disabled={!offset}
          onClick={() => setOffset(offset - 30)}>Páginas anteriores</button>
        <button type="button" className="button button-secondary" disabled={!result.data?.more}
          onClick={() => setOffset(offset + 30)}>Próximas páginas</button>
      </div>}
  </>
}

function BatchDetails({ id, generation, campaign, onComplement, onRenamed, onManaged }: {
  id: string; generation: number; campaign: Campaign; onComplement: (batch: Batch) => void; onRenamed: (batch: BatchMetadata) => void
  onManaged: (removed: boolean, message: string, destination?: string) => void
}) {
  const { can } = useAuth()
  const canDelete = can('satisfaction.research.manage', { unit_id: campaign.unit_id })
  const [batch, setBatch] = useState<Batch>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, refresh] = useState(0)
  const [openDocuments, setOpenDocuments] = useState(() => new Set<string>())
  const [confirmed, setConfirmed] = useState(false)
  const [justification, setJustification] = useState('')
  const [newName, setNewName] = useState<string>()
  const [renameError, setRenameError] = useState('')
  const [management, setManagement] = useState<ImportOperation>()
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let wasRunning = false
    async function poll() {
      try {
        const data = await request<Batch>(`/imports/${id}?summary=true&campaign_id=${campaign.id}`, { signal: controller.signal })
        if (controller.signal.aborted) return
        setBatch(data)
        setError('')
        if (running(data.status)) {
          wasRunning = true
          timer = setTimeout(() => { void poll() }, 700)
        } else if (wasRunning) {
          window.dispatchEvent(new Event(notificationsChanged))
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(errorMessage(failure))
      }
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [id, revision, generation, campaign.id])

  async function action(name: string, body?: object) {
    setBusy(true)
    setError('')
    try {
      await request(`/imports/${name.startsWith('documents/') ? name : `${id}/${name}`}`, {
        method: 'POST', headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      })
      setConfirmed(false)
      setJustification('')
      refresh(value => value + 1)
      return true
    } catch (failure) {
      setError(errorMessage(failure))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function rename(event: FormEvent) {
    event.preventDefault()
    if (busy || newName === undefined) return
    setBusy(true)
    setRenameError('')
    try {
      const metadata = await request<BatchMetadata>(`/imports/${id}/name`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName }),
      })
      setBatch(previous => previous && { ...previous, ...metadata })
      setNewName(undefined)
      onRenamed(metadata)
      refresh(value => value + 1)
    } catch (failure) {
      setRenameError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  if (!batch) return error
    ? <ErrorState message={error} retry={() => refresh(value => value + 1)} />
    : <p className="panel loading" role="status">Consultando lote…</p>
  const pending = batch.final_counts.pending ?? 0
  const processed = batch.documents.reduce((sum, doc) => sum + doc.processed, 0)
  const errors = batch.documents.reduce((sum, item) => sum + item.errors, 0)
  const active = running(batch.status)
  const empty = batch.status === 'empty'
  const canFinalize = !empty && batch.status !== 'failed' && !batch.finalized_at
  const acquisition = batch.acquisition
  const difference = acquisition.difference ?? 0
  const receivedForms = acquisition.pages - acquisition.references
  const { covered: automatic, expected: expectedFields } = batch.automatic_coverage
  const percentage = (count: number, total: number) =>
    (count / total).toLocaleString('pt-BR', { style: 'percent', maximumFractionDigits: 2 })
  const incomplete = difference !== 0 || errors > 0 || acquisition.disregarded > 0
  return <section className="panel import-panel" aria-label="Acompanhamento do lote">
    <header className="panel-heading import-summary">
      <div><h2>{batchLabel(batch)}</h2><p>{batch.unit} · {periodLabel(batch.competence)} · {quarterFor(batch.competence)}º trimestre</p></div>
      <strong className={`status-pill status-${batch.status}`} role="status">{batchStatus[batch.status]}</strong>
    </header>
    {error && <ErrorState message={error} retry={() => refresh(value => value + 1)} />}
    <div className="import-actions">
    {newName === undefined
      ? <button type="button" className="button button-secondary" disabled={busy}
        onClick={() => { setRenameError(''); setNewName(batch.name ?? '') }}>Renomear lote</button>
      : <form className="name-form" onSubmit={event => void rename(event)}>
        <label>Nome do lote<input value={newName} maxLength={120} disabled={busy}
          onChange={event => setNewName(event.target.value)} /></label>
        {renameError && <ErrorState message={renameError} />}
        <div className="form-actions">
          <button type="submit" className="button button-primary" disabled={busy}>Salvar nome</button>
          <button type="button" className="button button-secondary" disabled={busy}
            onClick={() => setNewName(undefined)}>Cancelar</button>
        </div>
      </form>}
      {canAddEntries(campaign) && <button className="button button-secondary" type="button" disabled={busy || active}
        onClick={() => onComplement(batch)}>Adicionar PDFs ao lote</button>}
      {canDelete && <button type="button" className="button button-secondary button-danger-outline" disabled={busy || active}
        onClick={() => setManagement({ kind: 'batch', id: batch.id })}><Trash2 size={17} aria-hidden="true" />Excluir lote</button>}
    </div>
    {management && <ImportManagement campaign={campaign.id} operation={management} sourceId={batch.id}
      onClose={() => { setManagement(undefined); refresh(value => value + 1) }}
      onChanged={(message, destination) => {
        const removed = management.kind === 'batch'
        setManagement(undefined)
        setConfirmed(false)
        setJustification('')
        refresh(value => value + 1)
        onManaged(removed, message, destination?.id)
      }} />}
    {empty && <p className="notice">Este lote está sem documentos.</p>}
    <p className="batch-received">{batch.created_at ? `Recebido em ${formatTimestamp(batch.created_at)}` : 'Recebimento sem data registrada'}</p>
    {active && <div className="batch-progress">
      <p role="status">{quantity(processed, 'página processada', 'páginas processadas')} de {formatNumber(acquisition.pages)}</p>
      <progress aria-label="Progresso do processamento" max={acquisition.pages}
        value={processed} />
    </div>}
    {!empty && <><dl className="import-counts" aria-label="Conferência da digitalização">
      {Object.entries({
        'Folhas esperadas': acquisition.expected_sheets ?? 'Não informado',
        'Páginas encontradas': acquisition.pages,
        'Folhas de referência': acquisition.references,
        'Formulários reconhecidos': receivedForms > 0
          ? `${acquisition.recognized} de ${receivedForms} (${percentage(acquisition.recognized, receivedForms)})`
          : acquisition.recognized,
        'Recuperados manualmente': acquisition.recovered,
        'Formulários PDF contabilizados': acquisition.recognized + acquisition.recovered,
        'Páginas com erro': acquisition.errors,
        'Aguardando recuperação': acquisition.awaiting_recovery,
        'Aguardando nova digitalização': acquisition.rescan,
        'Páginas com falha do OMR': acquisition.historical_errors,
        ...(acquisition.ambiguous > 0 ? { 'Com grade ambígua': acquisition.ambiguous } : {}),
        'Páginas desconsideradas': acquisition.disregarded,
      }).map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}
    </dl>
    {difference !== 0 && <p className="notice notice-demo" role="status">
      {difference > 0 ? quantity(difference, 'folha faltante', 'folhas faltantes')
        : quantity(-difference, 'página a mais', 'páginas a mais')} em relação à quantidade física. Confira o alimentador e os PDFs da sessão.
    </p>}
    <dl className="import-counts" aria-label="Resumo do processamento">
      {Object.entries({
        'Votos únicos reconhecidos': batch.processing.single ?? 0,
        'Votos múltiplos resolvidos': batch.processing.multiple ?? 0,
        'Em branco': batch.final_counts.blank ?? 0,
        'Votos pendentes de revisão': pending,
        'Cobertura automática dos campos': expectedFields > 0
          ? `${automatic} de ${expectedFields} (${percentage(automatic, expectedFields)})`
          : 'Sem campos esperados',
        'Completude operacional dos campos': expectedFields > 0
          ? `${batch.operational_coverage.covered} de ${expectedFields} (${percentage(batch.operational_coverage.covered, expectedFields)})`
          : 'Sem campos esperados',
        'Inválidos': batch.final_counts.invalid ?? 0,
        'Excluídos': batch.final_counts.excluded ?? 0,
      }).map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}
    </dl>
    </>}
    {batch.documents.map(doc => <article className="import-document" key={doc.id}>
      <div className="import-summary"><strong>{doc.name}</strong>
        <small>{doc.byte_size === null ? '' : `${fileSize(doc.byte_size)} · `}{doc.pages} pág. · {doc.received_at ? `Recebido em ${formatTimestamp(doc.received_at)}` : 'Recebimento sem data registrada'}</small></div>
      {doc.pages > 0 && <progress aria-label={`Progresso de ${doc.name}`} value={doc.processed} max={doc.pages} />}
      <div className="import-summary">
        <span>{batchStatus[doc.status]} · {doc.processed} de {quantity(doc.pages, 'página processada', 'páginas processadas')}</span>
        <span>{quantity(doc.forms ?? doc.recognized + doc.recovered, 'formulário', 'formulários')} · {doc.errors} com erro · {quantity(doc.pending, 'voto pendente', 'votos pendentes')}</span>
      </div>
      <div className="import-actions" role="group" aria-label={`Ações de ${doc.name}`}>
        <PdfLink id={doc.id}/>
        <button type="button" className="button button-secondary" disabled={busy || active}
          onClick={() => setManagement({ kind: 'document', id: doc.id, transfer: true })}>Transferir para outro lote</button>
        {canDelete && <button type="button" className="button button-secondary button-danger-outline" disabled={busy || active}
          onClick={() => setManagement({ kind: 'document', id: doc.id })}><Trash2 size={17} aria-hidden="true" />Excluir PDF</button>}
      </div>
      {doc.processed > 0 && <details onToggle={event => {
        const open = event.currentTarget.open
        setOpenDocuments(previous => {
          const next = new Set(previous)
          if (open) next.add(doc.id)
          else next.delete(doc.id)
          return next
        })
      }}>
        <summary>Detalhes por página</summary>
        {openDocuments.has(doc.id) && <DocumentPages doc={doc} busy={busy} active={active}
          revision={revision} action={action} campaign={campaign.id} batch={batch.id} />}
      </details>}
    </article>)}
    {!active && incomplete && canFinalize && <div className="finalize-fields">
      <label className="checkbox-row"><input type="checkbox" checked={confirmed}
        onChange={event => setConfirmed(event.target.checked)} /> Confirmo a finalização do lote incompleto</label>
      <label>Justificativa do lote incompleto<input value={justification} maxLength={500}
        onChange={event => setJustification(event.target.value)} /></label>
    </div>}
    {!active && <div className="import-actions">
      {pending > 0 && <a className="button button-secondary" href={campaignHref(campaign.id, 'revisao', new URLSearchParams({ lote: id, pendentes: '1' }))}>Revisar {quantity(pending, 'voto pendente', 'votos pendentes')}</a>}
      {!!batch.processing.multiple && <a className="button button-secondary"
        href={campaignHref(campaign.id, 'revisao', new URLSearchParams({ lote: id, visao: 'multiple' }))}>Conferir votos múltiplos</a>}
      {batch.status !== 'failed' && <a className="button button-secondary"
        href={campaignHref(campaign.id, 'visao-geral', new URLSearchParams({ lote: id }))}>Ver painel do lote</a>}
      {errors > 0 && <a className="button button-secondary" href={recoveryHref(campaign.id, id)}>Recuperar páginas com erro</a>}
      {canAddEntries(campaign) && errors > 0 && <button className="button button-secondary" disabled={busy}
        onClick={() => void action('retry')}>Reprocessar páginas com erro</button>}
      {canAddEntries(campaign) && acquisition.recognized > 0 && <button className="button button-secondary" disabled={busy}
        onClick={() => void action('retry?recognized=true')}>Reprocessar formulários do lote</button>}
      {canFinalize && <button className="button button-primary"
        disabled={busy || (incomplete && (!confirmed || !justification.trim()))}
        onClick={() => void action('finalize', { confirmed, justification, version: batch.version })}>
        {incomplete ? 'Finalizar lote incompleto' : pending ? 'Finalizar com pendências' : 'Finalizar lote'}
      </button>}
      {batch.finalized_at && <span role="status">Finalizado em {formatTimestamp(batch.finalized_at)}</span>}
    </div>}
    {!active && <a className="button button-secondary" href={campaignHref(campaign.id, 'comentarios', new URLSearchParams({ lote: id }))}>Ver comentários do lote</a>}
    {batch.events.length > 0 && <details><summary>Histórico do lote</summary><ul className="page-details">
      {batch.events.map((event, index) => <li key={index}>
        {eventLabels[event.action]} · {formatTimestamp(event.at)}
        {(event.details.document_id ?? event.details.moved_document_id) &&
          ` · PDF ${event.details.document_id ?? event.details.moved_document_id}`}
        {event.details.other_batch && ` · Lote ${event.details.other_batch}`}
        {event.details.original_batch_id && ` · registro no lote (ID ${event.details.original_batch_id})`}
        {event.details.page && ` · página ${event.details.page}`}
        {event.details.justification && ` · ${event.details.justification}`}
      </li>)}</ul></details>}
    {!active && pending > 0 && <p>{pending === 1 ? '1 campo pendente fica' : `${formatNumber(pending)} campos pendentes ficam`} fora do cálculo de satisfação.</p>}
  </section>
}

export function Imports({ initialBatch, initialActionRequired, pendingBatches, campaign }: {
  initialBatch: string; initialActionRequired: boolean; pendingBatches?: number; campaign: Campaign
}) {
  const loadSettings = useCallback((signal: AbortSignal) =>
    request<Settings>(`/import-settings?campaign_id=${campaign.id}`, { signal }), [campaign.id])
  const settings = useResource(campaign.id, loadSettings)
  const [actionRequired, setActionRequired] = useState(initialActionRequired)
  const load = useCallback((signal: AbortSignal) =>
    request<BatchHeader[]>(`/imports?campaign_id=${campaign.id}&awaiting_action=${actionRequired}`, { signal }), [actionRequired, campaign.id])
  const batches = useResource(`batches/${actionRequired}/${pendingBatches ?? ''}`, load)
  const [expected, setExpected] = useState('')
  const [managementMessage, setManagementMessage] = useState('')
  const [batchName, setBatchName] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [batch, setBatch] = useState(initialBatch)
  const [generation, refreshDetails] = useState(0)
  const [complement, setComplement] = useState<Batch>()
  const [references, setReferences] = useState(() => new Map<File, string>())
  const uploadForm = useRef<HTMLFormElement>(null)
  const [dragging, setDragging] = useState(false)
  const [upload, setUpload] = useState<UploadStatus>()
  const [fieldErrors, setFieldErrors] = useState({ expected: '' })
  const [referenceError, setReferenceError] = useState<File>()
  const [fileError, setFileError] = useState('')
  const [receipt, setReceipt] = useState<UploadReceipt>()
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const busy = !!upload
  const bytes = files.reduce((sum, file) => sum + file.size, 0)
  const existingBytes = complement?.documents.reduce((sum, doc) => sum + (doc.byte_size ?? 0), 0) ?? 0
  const limit = settings.data
  const batchBytes = Math.max(0, (limit?.max_batch_bytes ?? 0) - existingBytes)
  const availablePages = Math.max(0, (limit?.max_pages ?? 0) - (complement?.acquisition.pages ?? 0))

  function addFiles(selected: FileList | null) {
    if (!selected || !limit || busy) return
    const values = [...files, ...Array.from(selected)]
    if (values.length > limit.max_files) return setFileError(`Selecione até ${limit.max_files} PDFs por operação.`)
    if (values.some(file => !/\.pdf$/i.test(file.name))) return setFileError('Selecione arquivos com extensão .pdf.')
    if (values.some(file => file.size > limit.max_file_bytes)) return setFileError(`Cada PDF pode ter até ${fileSize(limit.max_file_bytes)}.`)
    if (values.reduce((sum, file) => sum + file.size, 0) > batchBytes) return setFileError(`Há ${fileSize(batchBytes)} disponíveis neste lote.`)
    if (!availablePages) return setFileError('Este lote já atingiu o limite de páginas.')
    setFiles(values)
    setFileError('')
    setError('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !limit?.enabled || !canAddEntries(campaign)) return
    const form = event.currentTarget
    const errors = {
      expected: !complement && expected && (!/^[1-9]\d*$/.test(expected) || Number(expected) > 10000)
        ? 'Informe um número inteiro entre 1 e 10.000.' : '',
    }
    setFieldErrors(errors)
    if (errors.expected) {
      form.querySelector<HTMLElement>('[name=expected_sheets]')?.focus()
      return
    }
    if (!files.length) {
      setFileError('Selecione pelo menos um PDF.')
      form.querySelector<HTMLElement>('.select-pdfs')?.focus()
      return
    }
    const data = new FormData()
    data.set('campaign_id', String(campaign.id))
    if (complement) data.set('complement_batch_id', String(complement.id))
    else {
      if (expected) data.set('expected_sheets', expected)
      if (batchName.trim()) data.set('batch_name', batchName)
    }
    const labels: Record<number, number[]> = {}
    for (const [index, file] of files.entries()) {
      const value = references.get(file)?.trim()
      if (value) {
        const numbers = value.split(',').map(Number)
        if (!/^[1-9]\d*(\s*,\s*[1-9]\d*)*$/.test(value) ||
            numbers.some(number => number > limit.max_pages) || new Set(numbers).size !== numbers.length) {
          setReferenceError(file)
          form.querySelector<HTMLElement>(`#reference-${index}`)?.focus()
          return
        }
        labels[index + 1] = numbers
      }
      data.append('files', file)
    }
    const referenceData = JSON.stringify(labels)
    data.set('reference_pages', referenceData)
    setReceipt(undefined)
    setUpload({ phase: 'sending', percent: null })
    setError('')
    setFileError('')
    try {
      const result = await uploadImport(data, setUpload, campaign.version, complement?.version)
      setReceipt(result)
      setBatchName('')
      setBatch(String(result.id))
      setFiles([])
      setReferences(new Map())
      setComplement(undefined)
      refreshDetails(value => value + 1)
      batches.reload()
    } catch (failure) {
      setError(errorMessage(failure))
      if (errorMessage(failure).startsWith('PDF já importado')) batches.reload()
    } finally {
      setUpload(undefined)
    }
  }

  const batchPicker = (actionRequired || !!batches.data?.length || batch) && <section className="panel import-panel batch-picker" aria-label="Lotes importados">
    <header className="panel-heading"><div><h2>{actionRequired ? 'Lotes aguardando ação' : 'Lotes importados'}</h2></div>
      <button type="button" className="button button-secondary" onClick={() => setActionRequired(!actionRequired)}>
        {actionRequired ? 'Ver todos os lotes' : 'Ver lotes aguardando ação'}
      </button>
    </header>
    <label>Lote<select value={batch} onChange={event => setBatch(event.target.value)}>
      <option value="">Selecione um lote</option>
      {batch && !batches.data?.some(item => String(item.id) === batch) && <option value={batch}>Lote selecionado</option>}
      {batches.data?.map(item => <option key={item.id} value={item.id}>
        {batchLabel(item)} · {item.unit} · {periodLabel(item.competence)} · {batchStatus[item.status]}
      </option>)}
    </select></label>
    {batches.data && <small>{quantity(batches.data.length, 'lote', 'lotes')}</small>}
  </section>

  const batchDetails = batch && <BatchDetails campaign={campaign} id={batch} key={batch} generation={generation}
    onManaged={(removed, message, destination) => {
      setManagementMessage(message)
      if (removed) {
        setBatch('')
        if (String(receipt?.id) === batch) setReceipt(undefined)
        if (String(complement?.id) === batch) {
          setComplement(undefined)
          setFiles([])
          setReferences(new Map())
        }
      } else {
        if (destination !== undefined) { setActionRequired(false); setBatch(String(destination)) }
        if (String(complement?.id) === batch) {
          void request<Batch>(`/imports/${batch}?summary=true&campaign_id=${campaign.id}`)
            .then(value => setComplement(previous => previous?.id === value.id ? value : previous))
            .catch(failure => setError(errorMessage(failure)))
        }
      }
      batches.reload()
      window.dispatchEvent(new Event(notificationsChanged))
    }}
    onRenamed={metadata => {
      batches.reload()
      setReceipt(previous => previous && String(previous.id) === batch ? { ...previous, ...metadata } : previous)
      setComplement(previous => previous && String(previous.id) === batch ? { ...previous, ...metadata } : previous)
    }} onComplement={value => {
      setComplement(value)
      setReceipt(undefined)
      setFiles([])
      setReferences(new Map())
      setError('')
      setFileError('')
      setReferenceError(undefined)
      uploadForm.current?.scrollIntoView({ block: 'start' })
    }} />

  return <>
    <PageHeading title="Importar PDFs" description="Envie PDFs digitalizados para reconhecer as marcações e conferir o resultado por página." />
    <p className="notice campaign-destination"><strong>Destino</strong> {campaign.name} — {campaign.unit}</p>
    <p className="notice campaign-destination"><strong>Formulário esperado</strong> {modelDescription(campaign.form_model)}.
      Envie somente folhas deste modelo; as de outro são retidas sem publicar votos.</p>
    {!canAddEntries(campaign) && <p className="notice notice-demo">Novos envios estão pausados para esta pesquisa.</p>}
    {managementMessage && <p className="notice" role="status">{managementMessage}</p>}
    {batches.error && <ErrorState message={batches.error} retry={batches.reload} />}
    {actionRequired && <>{batchPicker}{batchDetails}</>}
    {settings.error && <ErrorState message={settings.error} retry={settings.reload} />}
    {!settings.error && !limit && <p className="panel loading" role="status">Consultando a instalação local…</p>}
    {limit && !limit.enabled && <section className="panel import-panel">
      <EmptyState icon={FileUp} title="Importação indisponível nesta unidade">
        O serviço de digitalização está desabilitado para esta pesquisa.
      </EmptyState>
    </section>}
    {limit && canAddEntries(campaign) && <form ref={uploadForm} className="import-flow" noValidate onSubmit={event => void submit(event)}>
      <section className="panel import-panel import-identification" aria-labelledby="import-identification">
        <header className="panel-heading"><div><h2 id="import-identification">1. Conferir o destino</h2>
          {complement && <p>Complemento · {batchLabel(complement)}</p>}</div>
          {complement && <button type="button" className="button button-secondary" disabled={busy} onClick={() => {
            setComplement(undefined)
            setFileError('')
          }}>Cancelar complemento</button>}
        </header>
        {complement ? <p>{complement.unit} · {periodLabel(complement.competence)} · {quarterFor(complement.competence)}º trimestre</p>
          : <fieldset className="import-fields" disabled={busy}>
            <label>Folhas físicas esperadas<input type="number" name="expected_sheets" aria-label="Folhas físicas esperadas" value={expected} min={1} max={10000}
              aria-invalid={fieldErrors.expected ? true : undefined}
              aria-describedby={fieldErrors.expected ? 'expected-sheets-error' : 'expected-sheets-help'}
              onChange={event => {
                setExpected(event.target.value); setFieldErrors(previous => ({ ...previous, expected: '' }))
              }} />
              {fieldErrors.expected && <small id="expected-sheets-error" className="field-error" role="alert">{fieldErrors.expected}</small>}
            </label>
            <label>Nome do lote<input name="batch_name" value={batchName} maxLength={120}
              aria-describedby="batch-name-help" onChange={event => setBatchName(event.target.value)} />
              <small id="batch-name-help">Opcional. Identifique este lote para facilitar sua localização e conferência posteriormente.</small>
            </label>
            <small id="expected-sheets-help">A contagem física é opcional e inclui as folhas de referência.</small>
          </fieldset>}
      </section>
      <section className="panel import-panel" aria-labelledby="import-documents">
        <header className="panel-heading"><h2 id="import-documents">2. Selecionar os documentos</h2></header>
        <div className={dragging ? 'drop-area drop-active' : 'drop-area'} onDragOver={event => {
          event.preventDefault()
          if (!busy) setDragging(true)
        }} onDragLeave={() => setDragging(false)} onDrop={event => {
          event.preventDefault(); setDragging(false); addFiles(event.dataTransfer.files)
        }}>
          <UploadCloud size={26} aria-hidden="true" />
          <strong>Arraste os PDFs para cá</strong>
          <p>Até {limit.max_files} arquivos por envio · {fileSize(limit.max_file_bytes)} por PDF</p>
          <p>{fileSize(batchBytes)} e {formatNumber(availablePages)} páginas disponíveis no lote</p>
          <button type="button" className="button button-secondary select-pdfs" disabled={busy} onClick={() => input.current?.click()}>Selecionar PDFs</button>
          <input ref={input} aria-label="Arquivos PDF" type="file" accept=".pdf,application/pdf" multiple hidden
            onChange={event => { addFiles(event.target.files); event.target.value = '' }} />
        </div>
        {files.length > 0 && <>
          <p className="file-selection-total" role="status">{quantity(files.length, 'PDF selecionado', 'PDFs selecionados')} · {fileSize(bytes)}</p>
          <ul className="selected-files" aria-label="Documentos selecionados" tabIndex={0}>{files.map((file, index) =>
            <li key={`${file.name}-${index}`}><span>{file.name} <small>{fileSize(file.size)}</small></span>
              <label>Páginas de referência de {file.name}<input id={`reference-${index}`} value={references.get(file) ?? ''} disabled={busy}
                aria-invalid={referenceError === file ? true : undefined}
                aria-describedby={referenceError === file ? 'reference-error' : undefined}
                placeholder="Ex.: 1, 3" onChange={event => {
                  const value = event.target.value
                  setReferences(previous => new Map(previous).set(file, value))
                  setReferenceError(undefined)
                }} /></label>
              <button className="button button-secondary" type="button" disabled={busy}
                onClick={() => {
                  setFiles(files.filter((_, i) => i !== index))
                  setReferences(previous => {
                    const next = new Map(previous)
                    next.delete(file)
                    return next
                  })
                  setFileError('')
                  setReferenceError(undefined)
                }}>Remover<span className="sr-only"> {file.name}</span></button>
              {referenceError === file && <small id="reference-error" className="field-error" role="alert">
                Informe páginas válidas separadas por vírgula, sem repetições.
              </small>}
            </li>)}</ul>
        </>}
        {fileError && <ErrorState message={fileError} />}
      </section>
      <section className="panel import-panel import-confirmation" aria-labelledby="import-confirmation">
        <header className="panel-heading"><h2 id="import-confirmation">3. Conferir e importar</h2></header>
        <dl className="import-counts import-receipt">
          {Object.entries({
            Pesquisa: campaign.name,
            Unidade: campaign.unit,
            Referência: periodLabel(campaign.reference_date),
            'Folhas físicas': (complement ? complement.acquisition.expected_sheets : expected) || 'Não informado',
            Lote: complement ? batchLabel(complement) : batchName.trim().replace(/\s+/g, ' ') || 'Nome não informado',
            Arquivos: files.length,
            'Tamanho total': fileSize(bytes),
          }).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
        <p>As páginas encontradas serão exibidas no acompanhamento após a validação dos PDFs.</p>
        {error && <><ErrorState message={error} /><a className="button button-secondary" href={'/satisfaction/researches/'+campaign.id+'/digitization'}>Consultar recibo e reconciliação</a></>}
        {receipt && <p role="status">{batchLabel(receipt)} recebido · {quantity(receipt.pages, "página encontrada", "páginas encontradas")} no lote.</p>}
        <div className="import-actions">
          <button type="submit" className="button button-primary" disabled={busy || !limit.enabled}><FileUp size={17} />
            {complement ? 'Enviar complemento' : 'Iniciar processamento dos PDFs'}
          </button>
        </div>
        {upload && <div className="batch-progress">
          {upload.phase === 'sending' ? <>
            <p role="status">Enviando os PDFs…</p>
            <progress aria-label="Envio dos PDFs" value={upload.percent ?? undefined} max={100} />
          </> : <>
            <p role="status">{upload.counts
              ? `${upload.counts.validated} de ${upload.counts.total} PDFs validados`
              : 'Validando os PDFs e contando as páginas…'}</p>
            <progress aria-label="Validação dos PDFs" value={upload.counts?.validated} max={upload.counts?.total ?? 1} />
          </>}
        </div>}
      </section>
    </form>}
    {!actionRequired && batchPicker}
    {!actionRequired && batchDetails}
  </>
}
