import { useState } from 'react'
import { errorMessage, request } from './api'
import { formatNumber, periodLabel } from './format'
import { ErrorState } from './ui'

type Preview = {
  confirmation: string
  compatible: boolean
  conflicts: string[]
  existing_campaign_id: string | null
  unit: string
  company: string
  target: { id: string; name: string; company: string } | null
  campaign: string
  reference_date: string
  closed: boolean
  producer_omr: string
  observed_omr: string[]
  experimental: boolean
  bytes: number
  forms: number
  published_forms: number
  batches: number
  pdfs: number
  valid: number
  blank: number
  pending: number
  transcribed: number
  comment_pending: number
}

export function CampaignTransfer({ unitId, onCancel, onImported }: {
  unitId: string
  onCancel: () => void
  onImported: (id: string) => void
}) {
  const [file, setFile] = useState<File>()
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState<'preview' | 'confirm'>()
  const [failure, setFailure] = useState('')

  async function submit(stage: 'preview' | 'confirm') {
    if (busy || !file) return
    if (stage === 'confirm' && !preview?.compatible) return
    const body = new FormData()
    body.set('package', file)
    body.set('unit_id', String(unitId))
    setBusy(stage)
    setFailure('')
    try {
      if (stage === 'preview') {
        setPreview(undefined)
        setPreview(await request<Preview>('/campaign-transfers/preview', { method: 'POST', body }))
      } else if (preview) {
        body.set('confirmation', preview.confirmation)
        const result = await request<{ id: string }>('/campaign-transfers/confirm', { method: 'POST', body })
        onImported(result.id)
      }
    } catch (problem) {
      setFailure(errorMessage(problem))
    } finally {
      setBusy(undefined)
    }
  }

  const facts = preview && [
    ['Origem', `${preview.company} · ${preview.unit}`],
    ['Unidade de destino', preview.target && `${preview.target.company} · ${preview.target.name}`],
    ['Pesquisa', preview.campaign],
    ['Período de referência', periodLabel(preview.reference_date)],
    ['Situação', preview.closed ? 'Concluída' : 'Em andamento'],
    ['OMR da instalação de origem', preview.producer_omr],
    ['Versões registradas nas leituras', preview.observed_omr.join(', ') || 'Sem leituras automáticas'],
    ['Formulários', `${formatNumber(preview.forms)} (${formatNumber(preview.published_forms)} publicados)`],
    ['Lotes', formatNumber(preview.batches)],
    ['PDFs', formatNumber(preview.pdfs)],
    ['Votos válidos', formatNumber(preview.valid)],
    ['Campos em branco', formatNumber(preview.blank)],
    ['Votos pendentes', formatNumber(preview.pending)],
    ['Comentários transcritos', formatNumber(preview.transcribed)],
    ['Comentários pendentes', formatNumber(preview.comment_pending)],
    ['Tamanho dos arquivos', `${formatNumber(preview.bytes)} bytes`],
    ['Compatibilidade', preview.compatible ? 'Compatível' : 'Importação bloqueada'],
  ]

  return <section className="panel import-panel" aria-labelledby="transfer-import-title">
    <h2 id="transfer-import-title">Importar pesquisa completa</h2>
    <p>Selecione o ZIP de transferência e confira a prévia antes de confirmar a importação nesta unidade.</p>
    <label>Pacote de pesquisa (.zip)
      <input type="file" accept=".zip,application/zip" disabled={!!busy} onChange={event => {
        setFile(event.target.files?.[0])
        setPreview(undefined)
        setFailure('')
      }} />
    </label>
    {busy && <p role="status">{busy === 'preview' ? 'Conferindo registros e PDFs…' : 'Importando a pesquisa…'}</p>}
    {facts && <dl className="export-facts">
      {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>}
    {preview?.experimental && <p className="notice notice-demo">
      O pacote contém dados de homologação do OMR. Os resultados exigem conferência antes de uso oficial.
    </p>}
    {!!preview?.conflicts.length && <ul role="alert">{preview.conflicts.map(item => <li key={item}>{item}</li>)}</ul>}
    {preview?.existing_campaign_id != null && preview.compatible && <p role="status">Este pacote já foi importado.</p>}
    {failure && <ErrorState message={failure} />}
    <div className="form-actions">
      {!preview && <button type="button" className="button button-primary" disabled={!file || !!busy}
        onClick={() => void submit('preview')}>Conferir pacote</button>}
      {preview?.compatible && (preview.existing_campaign_id != null
        ? <button type="button" className="button button-primary" onClick={() => onImported(preview.existing_campaign_id!)}>Abrir pesquisa</button>
        : <button type="button" className="button button-primary" disabled={!!busy}
          onClick={() => void submit('confirm')}>Confirmar importação</button>)}
      <button type="button" className="button button-secondary" onClick={onCancel} disabled={busy === 'confirm'}>Cancelar</button>
    </div>
  </section>
}
