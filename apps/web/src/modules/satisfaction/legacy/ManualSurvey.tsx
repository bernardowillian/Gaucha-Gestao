import { useCallback, useState, type FormEvent } from 'react'
import { modelDescription } from '../model'
import { ClipboardCheck } from 'lucide-react'
import { errorMessage, request } from './api'
import { formatTimestamp } from './format'
import { canAddEntries, type Campaign } from './campaign'
import { FormIdentification, type FormNumbering } from './FormIdentification'
import { ManualHistory } from './ManualHistory'
import { ManualFields, type ManualAnswerValues, type ManualIndicator } from './ManualFields'
import { ErrorState, PageHeading, useResource } from './ui'

type Catalog = { indicators: ManualIndicator[] }
type Receipt = { id: string; created_at: string; numbering: FormNumbering }

export function ManualSurvey({ campaign }: { campaign: Campaign }) {
  const model = campaign.form_model ?? 'modelo_01'
  const loadCatalog = useCallback((signal: AbortSignal) => request<Catalog>(`/surveys/catalog?model=${model}`, { signal }), [model])
  const catalog = useResource(model, loadCatalog)
  const [answers, setAnswers] = useState<ManualAnswerValues>({})
  const [comment, setComment] = useState('')
  const [receipt, setReceipt] = useState<Receipt>()
  const [created, setCreated] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !canAddEntries(campaign)) return
    setBusy(true)
    setError('')
    try {
      setReceipt(await request<Receipt>('/surveys', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campaign_id: campaign.id, answers, comment }),
      }))
      setAnswers({})
      setComment('')
      setCreated(value => value + 1)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <PageHeading title="Cadastro manual" description="Registre um formulário respondido e deixe em branco os indicadores sem resposta." />
    <p className="notice campaign-destination"><strong>Destino</strong> {campaign.name} — {campaign.unit} · {modelDescription(campaign.form_model)}</p>
    {!canAddEntries(campaign) && <p className="notice notice-demo">O cadastro está pausado para esta pesquisa.</p>}
    {catalog.error && <ErrorState message={catalog.error} retry={catalog.reload} />}
    {canAddEntries(campaign) && catalog.data && <form className="panel import-panel" onSubmit={event => void submit(event)}>
      <ManualFields indicators={catalog.data.indicators} answers={answers} onAnswer={(code, value) =>
        setAnswers(previous => ({ ...previous, [code]: value }))}
        comment={comment} onComment={setComment} busy={busy} />
      {error && <ErrorState message={error} />}
      <button className="button button-primary" disabled={busy}>{busy ? 'Salvando…' : 'Salvar formulário'}</button>
    </form>}
    {receipt && <div className="notice" role="status" aria-label="Formulário cadastrado"><ClipboardCheck size={20} />
      <span><strong>Formulário cadastrado</strong> em {formatTimestamp(receipt.created_at)}.</span>
      <FormIdentification id={receipt.id} numbering={receipt.numbering} />
    </div>}
    <ManualHistory campaign={campaign} created={created} clearReceipt={() => setReceipt(undefined)} />
  </>
}
