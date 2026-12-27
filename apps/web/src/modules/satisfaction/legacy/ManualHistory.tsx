import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ClipboardList, Eye, Pencil, Trash2 } from 'lucide-react'
import { errorMessage, request, voteColors, type VoteCode } from './api'
import { useVoteName } from '../votes'
import { canAddEntries, type Campaign } from './campaign'
import { formatNumber, formatTimestamp } from './format'
import { FormIdentification, type FormNumbering } from './FormIdentification'
import { ManualFields, type ManualAnswerValues, type ManualIndicator } from './ManualFields'
import { voteStates } from './Review'
import { EmptyState, ErrorState, useResource } from './ui'
import { VoteFace } from './VoteFace'

type FormRow = {
  id: string; numbering: FormNumbering; created_at: string | null; valid: number; blank: number; comments: number
}
type History = {
  total: number; valid: number; blank: number; comments: number; page: number; pages: number; items: FormRow[]
}
type FormDetail = FormRow & {
  unit: string; campaign: string; comment: string | null; source: 'manual'; version: string
  fields: (ManualIndicator & { state: string; option: VoteCode | null })[]
}
const actions = {
  view: { label: 'Visualizar', title: 'Visualizar formulário manual', icon: Eye },
  edit: { label: 'Editar', title: 'Editar formulário manual', icon: Pencil },
  delete: { label: 'Excluir', title: 'Excluir formulário manual?', icon: Trash2 },
} as const
type Action = keyof typeof actions
type Selection = { id: string; action: Action; trigger: HTMLButtonElement }

function FormDialog({ selection, endpoint, onClose, onSaved }: {
  selection: Selection; endpoint: string; onClose: () => void; onSaved: (action: Action) => void
}) {
  const voteName = useVoteName()
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const { action, id, trigger } = selection
  const path = `${endpoint}/${id}`
  const load = useCallback((signal: AbortSignal) => request<FormDetail>(path, { signal }), [path])
  const resource = useResource(path, load)
  const item = resource.data
  const [changes, setChanges] = useState<ManualAnswerValues>({})
  const [comment, setComment] = useState<string>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const dirty = !!item && (Object.entries(changes).some(([code, value]) =>
    item.fields.find(field => field.code === code)?.option !== value) ||
    (comment !== undefined && comment !== (item.comment ?? '')))

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => {
      element.close()
      trigger.focus({ preventScroll: true })
    }
  }, [trigger])

  useEffect(() => {
    if (!dirty && !busy) return
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    const protectRoute = (event: HashChangeEvent) => {
      if (submitting.current || !window.confirm('Descartar as alterações não salvas?')) {
        event.stopImmediatePropagation()
        window.history.replaceState(window.history.state, '', event.oldURL)
      }
    }
    window.addEventListener('beforeunload', protect)
    window.addEventListener('hashchange', protectRoute, true)
    return () => {
      window.removeEventListener('beforeunload', protect)
      window.removeEventListener('hashchange', protectRoute, true)
    }
  }, [dirty, busy])

  function cancel() {
    if (!submitting.current && (!dirty || window.confirm('Descartar as alterações não salvas?'))) onClose()
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!item || action === 'view' || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      await request(path, {
        method: action === 'delete' ? 'DELETE' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'delete'
          ? { confirm: true, version: item.version }
          : { answers: changes, comment, version: item.version }),
      })
      onSaved(action)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return <dialog ref={dialog} className={`unit-dialog manual-dialog manual-dialog-${action}`} aria-labelledby={title}
    onCancel={event => { event.preventDefault(); cancel() }}>
    <div className="campaign-deletion-content">
      <h2 id={title}>{actions[action].title}</h2>
      {resource.error && <ErrorState message={resource.error} retry={resource.reload} />}
      {resource.refreshing && !resource.error && <p role="status">Consultando formulário…</p>}
      {item && <>
        <FormIdentification id={item.id} numbering={item.numbering} />
        <dl className="dashboard-help-counts">
          <div><dt>Unidade</dt><dd>{item.unit}</dd></div>
          <div><dt>Pesquisa</dt><dd>{item.campaign}</dd></div>
          {action !== 'delete' && <>
            <div><dt>Origem</dt><dd>Cadastro manual</dd></div>
            <div><dt>Data do cadastro</dt><dd>{formatTimestamp(item.created_at)}</dd></div>
          </>}
          <div><dt>Votos válidos</dt><dd>{formatNumber(item.valid)}</dd></div>
          <div><dt>Campos em branco</dt><dd>{formatNumber(item.blank)}</dd></div>
          {action === 'delete' && <div><dt>Comentários associados</dt><dd>{formatNumber(item.comments)}</dd></div>}
        </dl>
        {action === 'view' && <>
          <dl className="dashboard-help-counts">{item.fields.map(field => <div key={field.code}>
            <dt>{field.label}</dt>
            <dd className="manual-vote">{field.option && <VoteFace code={field.option}
              className="vote-option-face" style={{ color: voteColors[field.option] }} />}
              {field.option ? voteName(field.option) : voteStates[field.state]}</dd>
          </div>)}</dl>
          <h3>Comentário</h3><p className="comment-text">{item.comment ?? 'Sem comentário.'}</p>
        </>}
        {action !== 'view' && <form className="manual-edit-form" onSubmit={event => void submit(event)}>
          {action === 'edit' ? <ManualFields indicators={item.fields}
            answers={{ ...Object.fromEntries(item.fields.map(field => [field.code, field.option])), ...changes }}
            onAnswer={(code, value) => setChanges(previous => ({ ...previous, [code]: value }))}
            comment={comment ?? item.comment ?? ''} onComment={setComment} busy={busy} prefix="edit-" />
            : <p>Esta ação excluirá o formulário manual selecionado e removerá suas respostas e comentários associados dos resultados da pesquisa. Os demais formulários não serão alterados.</p>}
          {error && <ErrorState message={error} />}
          <div className="form-actions">
            <button type="button" className="button button-secondary" onClick={cancel} disabled={busy}>Cancelar</button>
            <button className={`button ${action === 'delete' ? 'button-danger' : 'button-primary'}`}
              disabled={busy}>{action === 'delete'
                ? (busy ? 'Excluindo…' : 'Confirmar exclusão') : (busy ? 'Salvando…' : 'Salvar alterações')}</button>
          </div>
        </form>}
      </>}
      {(action === 'view' || !item) &&
        <button type="button" className="button button-secondary" onClick={cancel}>{action === 'view' ? 'Fechar' : 'Cancelar'}</button>}
    </div>
  </dialog>
}

export function ManualHistory({ campaign, created, clearReceipt }: {
  campaign: Campaign; created: number; clearReceipt: () => void
}) {
  const [paging, setPaging] = useState({ page: 1, created })
  const [selection, setSelection] = useState<Selection>()
  const [message, setMessage] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const page = paging.created === created ? paging.page : 1
  const endpoint = `/campaigns/${campaign.id}/manual-surveys`
  const path = `${endpoint}?page=${page}`
  const load = useCallback((signal: AbortSignal) => request<History>(path, { signal }), [path])
  const history = useResource(`${path}/${created}`, load, endpoint)
  const data = history.data
  const permitted = canAddEntries(campaign)
  return <section className="panel import-panel manual-history" aria-labelledby="manual-history-heading">
    <header>
      <h2 id="manual-history-heading" ref={heading} tabIndex={-1}>Histórico de cadastros manuais</h2>
      <p>Consulte e gerencie os formulários cadastrados manualmente nesta pesquisa.</p>
    </header>
    {message && <p className="notice" role="status">{message}</p>}
    {history.error && <ErrorState message={history.error} retry={history.reload} />}
    {!data && !history.error && <p role="status">Carregando histórico…</p>}
    {data && <>
      <dl className="metric-grid manual-metrics">
        {([
          ['Formulários manuais', data.total],
          ['Votos válidos', data.valid],
          ['Campos em branco', data.blank],
          ['Comentários registrados', data.comments],
        ] as const).map(([label, value]) => <div className="metric" key={label}>
          <dt>{label}</dt><dd className="metric-value">{formatNumber(value)}</dd>
        </div>)}
      </dl>
      {data.items.length ? <div className="page-vote-table" role="region" aria-label="Lista de cadastros manuais" tabIndex={0}>
        <table>
          <thead><tr>
            <th scope="col">Formulário</th><th scope="col">Cadastro</th><th scope="col">Votos válidos</th>
            <th scope="col">Campos em branco</th><th scope="col">Comentário</th><th scope="col">Ações</th>
          </tr></thead>
          <tbody>{data.items.map(row => <tr key={row.id}>
            <th scope="row"><FormIdentification id={row.id} numbering={row.numbering} /></th>
            <td>{formatTimestamp(row.created_at)}</td><td>{formatNumber(row.valid)}</td>
            <td>{formatNumber(row.blank)}</td><td>{row.comments ? 'Sim' : 'Não'}</td>
            <td><div className="manual-row-actions">
              {(permitted ? ['view', 'edit', 'delete'] as const : ['view'] as const).map(action => {
                const { label, icon: Icon } = actions[action]
                return <button key={action} type="button"
                  className={`icon-button ${action === 'delete' ? 'button-danger-outline' : ''}`}
                  title={label} aria-label={`${label} formulário ${formatNumber(row.numbering.position)}`}
                  onClick={event => setSelection({ id: row.id, action, trigger: event.currentTarget })}>
                  <Icon size={17} aria-hidden="true" />
                </button>
              })}
            </div></td>
          </tr>)}</tbody>
        </table>
      </div> : <EmptyState title="Nenhum formulário cadastrado manualmente" icon={ClipboardList} />}
      {data.pages > 1 && <nav className="form-actions" aria-label="Páginas do histórico">
        <button type="button" className="button button-secondary" disabled={data.page === 1 || history.refreshing}
          onClick={() => setPaging({ page: data.page - 1, created })}>Anterior</button>
        <span>Página {formatNumber(data.page)} de {formatNumber(data.pages)}</span>
        <button type="button" className="button button-secondary" disabled={data.page === data.pages || history.refreshing}
          onClick={() => setPaging({ page: data.page + 1, created })}>Próxima</button>
      </nav>}
    </>}
    {selection && <FormDialog selection={selection} endpoint={endpoint} onClose={() => setSelection(undefined)}
      onSaved={action => {
        setSelection(undefined)
        if (action === 'delete') heading.current?.focus({ preventScroll: true })
        if (action === 'delete') clearReceipt()
        history.reload()
        setMessage(action === 'delete' ? 'Formulário manual excluído.' : 'Alterações salvas.')
      }} />}
  </section>
}
