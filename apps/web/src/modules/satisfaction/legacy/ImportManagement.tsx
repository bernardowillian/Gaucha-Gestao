import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { batchLabel, batchStatus, errorMessage, request, type BatchMetadata } from './api'
import { formatNumber } from './format'
import { ErrorState, useResource } from './ui'

type Destination = BatchMetadata & { id: string }

export type ImportOperation = {
  kind: 'batch' | 'document'
  id: string
  transfer?: boolean
}

type Preview = {
  preview_version: string
  identification: string
  batch: Destination
  campaign: string
  unit: string
  status: string
  closed: boolean
  unit_active: boolean
  processing: boolean
  last_document: boolean
  files: number
  references: number
  documents: number
  pages: number
  forms: number
  valid: number
  blank: number
  excluded: number
  pending: number
  comments_pending: number
  transcriptions: number
  revisions: number
  destinations: Destination[]
}

type DeletionStatus = { state: 'not_started' | 'cleanup_pending' | 'completed'; pending_files: number
  reconcile: boolean
  receipt?: { completed_at: string; target_id: string; counts: { files: number } }
}

export function ImportManagement({ campaign, operation, sourceId, onClose, onChanged }: {
  campaign: string; operation: ImportOperation
  sourceId: string
  onClose: () => void
  onChanged: (message: string, destination?: Destination) => void
}) {
  const { kind, id, transfer } = operation
  const path = `/imports/${transfer ? 'management' : 'deletion'}/${kind}/${id}`
  const query = `?campaign_id=${campaign}&batch_id=${sourceId}`
  const load = useCallback(async (signal: AbortSignal) => {
    if (!transfer) {
      const status = await request<DeletionStatus>(`${path}/status${query}`, { signal })
      if (status.state !== 'not_started') return { status }
    }
    return { item: await request<Preview>(`${path}/preview${query}`, { signal }) }
  }, [path, query, transfer])
  const preview = useResource(path, load)
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const [identification, setIdentification] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [destination, setDestination] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [recovered, setRecovered] = useState<DeletionStatus>()
  const status = recovered ?? preview.data?.status
  const pending = status?.state === 'cleanup_pending'
  const completed = status?.state === 'completed'
  const [uncertain, setUncertain] = useState(false)
  const data = preview.data?.item
  const lot = kind === 'batch'
  const phrase = lot ? 'excluir lote' : 'excluir pdf'
  const doneMessage = lot ? 'Lote excluído.' : 'PDF excluído.'
  const ready = data && !data.closed && !data.processing && data.batch.id === sourceId &&
    (transfer ? data.unit_active && !!destination : confirmed && identification === phrase)

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  function refresh() {
    setIdentification('')
    setConfirmed(false)
    setDestination('')
    preview.reload()
  }

  function close() {
    if (busy) return
    if (completed) onChanged(doneMessage)
    else onClose()
  }

  async function recover(message: string) {
    try {
      const status = await request<DeletionStatus>(`${path}/status${query}`)
      setUncertain(false)
      if (status.state === 'not_started') refresh()
      else setRecovered(status)
      setError(status.state === 'completed' ? '' : message)
    } catch {
      setUncertain(true)
      setError('Não foi possível consultar a situação da exclusão. Consulte novamente antes de confirmar.')
    }
  }

  async function submit() {
    if (busy || uncertain || (!pending && (!data || !ready))) return
    setBusy(true)
    setError('')
    try {
      if (transfer) {
        const result = await request<Destination>(`/imports/documents/${id}/transfer`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            preview_version: data?.preview_version, source_id: sourceId,
            ...(destination === 'new' ? { new_batch: true, name } : { destination_id: destination }),
          }),
        })
        onChanged(`PDF transferido para ${batchLabel(result)}.`, result)
      } else {
        const result = await request<DeletionStatus>(pending ? `${path}/cleanup${query}` : path + query, pending ? { method: 'POST' } : {
          method: 'DELETE', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identification, confirm: confirmed, preview_version: data?.preview_version }),
        })
        setRecovered(result)
      }
    } catch (failure) {
      const message = errorMessage(failure)
      if (transfer) { refresh(); setError(message) }
      else await recover(message)
    } finally { setBusy(false) }
  }

  return <dialog className="unit-dialog deletion-dialog" aria-labelledby={title} ref={dialog}
    onCancel={event => { event.preventDefault(); close() }}>
    <div className="campaign-deletion-content">
      {transfer && <p role="status">Transferência indisponível na Gaúcha Gestão.</p>}
      {completed ? <>
        <h2 id={title}>{doneMessage}</h2>
        <p role="status">Recibo de exclusão · {status.receipt?.target_id}</p>
        <p>{new Date(status.receipt!.completed_at).toLocaleString('pt-BR')} · Arquivos removidos: {status.receipt?.counts.files}</p>
        <button className="button button-primary" onClick={close}>Voltar às importações</button>
      </> : <>
      <h2 id={title}>{pending ? 'Exclusão pendente' : transfer ? 'Transferir PDF para outro lote'
        : lot ? 'Excluir lote definitivamente?' : 'Excluir PDF definitivamente?'}</h2>
      {pending && <p>Pesquisa congelada. Arquivos pendentes: {formatNumber(status.pending_files)}.
        {status.reconcile && !status.pending_files && ' Solicite ao operador a reconciliação física antes de retomar.'}</p>}
      {!pending && !uncertain && <>
        {preview.error && <ErrorState message={preview.error} retry={refresh} />}
        {!data && !preview.error && <p role="status">Consultando os registros vinculados…</p>}
        {data && <>
          <p>{transfer
            ? 'O PDF e seus registros serão movidos para o lote escolhido. As conferências dos lotes serão reabertas e a satisfação consolidada será preservada.'
            : `Os registros vinculados exclusivamente ${lot ? 'a este lote' : 'a este PDF'} serão excluídos permanentemente. A pesquisa e os formulários manuais serão preservados. Os resultados serão recalculados.`}</p>
          {data.last_document && <p className="notice notice-demo">O lote de origem ficará sem documentos. Você poderá adicionar PDFs ou excluir o lote vazio.</p>}
          <dl className="dashboard-help-counts">
            {Object.entries({
              Unidade: data.unit, Pesquisa: data.campaign, Lote: batchLabel(data.batch),
              Situação: batchStatus[data.status], ...(!lot && { PDF: data.identification }),
              ...(!transfer && { 'Arquivos no Storage': formatNumber(data.files), 'Páginas de referência': formatNumber(data.references) }),
              PDFs: formatNumber(data.documents), Páginas: formatNumber(data.pages),
              Formulários: formatNumber(data.forms), 'Votos válidos': formatNumber(data.valid),
              'Campos em branco': formatNumber(data.blank), 'Votos excluídos': formatNumber(data.excluded),
              'Votos pendentes': formatNumber(data.pending), 'Revisões de votos': formatNumber(data.revisions),
              'Comentários a transcrever': formatNumber(data.comments_pending), Transcrições: formatNumber(data.transcriptions),
            }).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
          {data.closed || data.processing || data.batch.id !== sourceId || (transfer && !data.unit_active)
            ? <p className="notice notice-demo">{data.closed ? 'Reabra a pesquisa para continuar.'
              : data.processing ? 'Aguarde o fim do processamento para continuar.'
              : data.batch.id !== sourceId ? 'O PDF está em outro lote. Volte ao acompanhamento para atualizar a lista.'
              : 'A unidade precisa estar ativa para transferir PDFs.'}</p>
            : transfer ? <fieldset className="name-form" disabled={busy}>
              <label>Lote de destino<select value={destination} onChange={event => setDestination(event.target.value)}>
                <option value="">Selecione um lote</option>
                {data.destinations.map(item => <option key={item.id} value={item.id}>{batchLabel(item)}</option>)}
                <option value="new">Criar novo lote</option>
              </select></label>
              {destination === 'new' && <label>Nome do novo lote (opcional)<input value={name} maxLength={120}
                onChange={event => setName(event.target.value)} /></label>}
            </fieldset> : <fieldset className="name-form" disabled={busy}>
              <label>Digite “{phrase}” para confirmar
                <input autoComplete="off" value={identification} onChange={event => setIdentification(event.target.value)} />
              </label>
              <label className="checkbox-label"><input type="checkbox" checked={confirmed}
                onChange={event => setConfirmed(event.target.checked)} />
                Estou ciente da exclusão permanente e confirmo que desejo continuar.
              </label>
            </fieldset>}
        </>}
      </>}
      {error && <ErrorState message={error} />}
      <div className="form-actions">
        <button type="button" className="button button-secondary" autoFocus disabled={busy}
          onClick={close}>{pending || uncertain ? 'Voltar ao lote' : 'Cancelar'}</button>
        {uncertain && <button type="button" className="button button-secondary" disabled={busy}
          onClick={() => { setBusy(true); void recover('').finally(() => setBusy(false)) }}>Consultar situação</button>}
        <button type="button" className={transfer ? 'button button-primary' : 'button button-danger'}
          disabled={transfer || busy || uncertain || (!pending && !ready)} onClick={() => void submit()}>
          {busy ? 'Aguarde…' : pending ? 'Retomar exclusão' : transfer ? 'Transferir PDF'
            : lot ? 'Excluir lote definitivamente' : 'Excluir PDF definitivamente'}
        </button>
      </div>
      </>}
    </div>
  </dialog>
}
