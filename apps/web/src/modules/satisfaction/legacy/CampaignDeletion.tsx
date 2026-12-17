import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { errorMessage, notificationsChanged, request, RequestError } from './api'
import { campaignStatus, type Campaign } from './campaign'
import { formatNumber, periodLabel } from './format'
import { ErrorState, useResource } from './ui'

type Preview = Campaign & {
  preview_version: string; surveys: number; batches: number; valid: number; comments: number; processing: boolean
}

export type DeletionStatus = {
  state: 'not_started' | 'cleanup_pending' | 'cleanup_failed' | 'completed'
  unit_id: string
  pending_files: number
}

export function CampaignDeletion({ id, knownStatus, onCancel, onDeleted, onPendingExit }: {
  id: string; knownStatus?: DeletionStatus; onCancel: () => void
  onDeleted: (unitId: string) => void; onPendingExit: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const load = useCallback((signal: AbortSignal) => knownStatus
    ? Promise.resolve(undefined)
    : request<Preview>(`/campaigns/${id}/deletion-preview`, { signal }), [id, knownStatus])
  const preview = useResource(id, load)
  const [campaignName, setCampaignName] = useState('')
  const [unitName, setUnitName] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(knownStatus)
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState('')
  const item = preview.data
  const cleanup = status?.state === 'cleanup_pending' || status?.state === 'cleanup_failed'
  const unitId = status?.unit_id ?? item?.unit_id
  const exit = cleanup || uncertain ? onPendingExit : onCancel
  const ready = !uncertain && item && !item.processing && confirmed &&
    campaignName === item.name && unitName === item.unit

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  function refreshPreview() {
    setCampaignName('')
    setUnitName('')
    setConfirmed(false)
    preview.reload()
  }

  async function recover(failureMessage?: string) {
    try {
      const current = await request<DeletionStatus>(`/campaigns/${id}/deletion-status`)
      setUncertain(false)
      if (current.state === 'completed') {
        window.dispatchEvent(new Event(notificationsChanged))
        onDeleted(current.unit_id)
      } else if (current.state === 'cleanup_pending' || current.state === 'cleanup_failed') {
        window.dispatchEvent(new Event(notificationsChanged))
        setStatus(current)
        setError(failureMessage ?? 'A pesquisa foi excluída. Ainda há PDFs aguardando remoção.')
      } else {
        setStatus(undefined)
        refreshPreview()
        setError(failureMessage ?? 'Nenhuma exclusão foi registrada. Confira a prévia antes de confirmar novamente.')
      }
    } catch {
      setUncertain(true)
      setError('Não foi possível consultar o resultado da exclusão. Verifique a conexão e consulte a situação novamente.')
    }
  }

  async function remove() {
    if (busy || unitId === undefined || (!cleanup && !ready)) return
    setBusy(true)
    setError('')
    try {
      await request(`/campaigns/${id}${cleanup ? '/deletion-cleanup' : ''}`, cleanup ? { method: 'POST' } : {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campaign_name: campaignName, unit_name: unitName,
          confirm: confirmed, preview_version: item?.preview_version }),
      })
      onDeleted(unitId)
    } catch (failure) {
      const detail = failure instanceof RequestError ? failure.detail : undefined
      if (detail && typeof detail === 'object' && 'code' in detail && detail.code === 'stale_preview') {
        refreshPreview()
        setError(errorMessage(failure))
      } else {
        await recover(failure instanceof RequestError ? failure.message : undefined)
      }
    } finally { setBusy(false) }
  }

  return <dialog className="unit-dialog deletion-dialog" aria-labelledby={title} ref={dialog}
    onCancel={event => { event.preventDefault(); if (!busy) exit() }}>
    <div className="campaign-deletion-content">
      <p role="status">Exclusão indisponível na Gaúcha Gestão.</p>
      <h2 id={title}>{cleanup ? 'Remoção de PDFs pendente' : 'Excluir pesquisa definitivamente?'}</h2>
      {!cleanup && !uncertain && <>
        <p>Você está prestes a excluir permanentemente esta pesquisa e todos os dados vinculados a ela.</p>
        <p>Esta ação excluirá os formulários, votos, lotes de importação, comentários, arquivos vinculados, resultados e demais registros associados à pesquisa.</p>
        <p>Esta operação não poderá ser desfeita pelo sistema.</p>
      </>}
      {preview.error && <ErrorState message={preview.error} retry={preview.reload} />}
      {!item && !preview.error && !cleanup && !uncertain && <p role="status">Consultando os registros vinculados…</p>}
      {item && !cleanup && !uncertain && <>
        <dl className="dashboard-help-counts">
          {Object.entries({
            Pesquisa: item.name, Unidade: item.unit, Referência: periodLabel(item.reference_date),
            Situação: campaignStatus[item.status], Formulários: formatNumber(item.surveys),
            Lotes: formatNumber(item.batches), 'Votos válidos': formatNumber(item.valid),
            'Comentários transcritos ou pendentes': formatNumber(item.comments),
          }).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
        {item.processing ? <div className="notice notice-demo">
          <span>Aguarde o término do processamento para excluir a pesquisa.</span>
          <button type="button" className="button button-secondary" onClick={preview.reload}>Atualizar</button>
        </div> : <fieldset className="name-form" disabled={busy}>
          <label>Digite o nome exato da pesquisa<input autoComplete="off" value={campaignName}
            onChange={event => setCampaignName(event.target.value)} /></label>
          <label>Digite o nome exato da unidade<input autoComplete="off" value={unitName}
            onChange={event => setUnitName(event.target.value)} /></label>
          <label className="checkbox-label"><input type="checkbox" checked={confirmed}
            onChange={event => setConfirmed(event.target.checked)} />
            Estou ciente de que todos os dados desta pesquisa serão excluídos permanentemente e confirmo que desejo continuar.
          </label>
        </fieldset>}
      </>}
      {cleanup && <p>A pesquisa foi excluída do banco. {formatNumber(status.pending_files)} PDF(s) aguardam remoção.
        {status.state === 'cleanup_failed' ? 'Verifique o armazenamento local antes de tentar novamente.' : 'Você pode solicitar uma nova tentativa de remoção.'}</p>}
      {error && <ErrorState message={error} />}
      {uncertain && <button type="button" className="button button-secondary" disabled={busy}
        onClick={() => { setBusy(true); void recover().finally(() => setBusy(false)) }}>Consultar situação da exclusão</button>}
      <div className="form-actions">
        <button type="button" className="button button-secondary" autoFocus disabled={busy}
          onClick={exit}>{cleanup ? 'Voltar ao histórico' : 'Cancelar'}</button>
        <button type="button" className="button button-danger" disabled={!!item || busy || uncertain || (!ready && !cleanup)}
          onClick={() => void remove()}>{busy ? 'Excluindo…' : cleanup ? 'Concluir remoção dos PDFs' : 'Excluir pesquisa definitivamente'}</button>
      </div>
    </div>
  </dialog>
}
