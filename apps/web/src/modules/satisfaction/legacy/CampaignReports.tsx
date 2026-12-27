import { useCallback, useState } from 'react'
import { ChartPie, Download, FileSpreadsheet, FileText } from 'lucide-react'
import { type CommentImages, type DashboardData, downloadCampaignReport, errorMessage, request } from './api'
import { type Campaign, campaignStatus } from './campaign'
import { modelDescription } from '../model'
import { formatNumber, periodLabel } from './format'
import { ErrorState, useResource } from './ui'

const imageOptions = [
  ['none', 'Sem imagens originais', 'Menor arquivo. Inclui as transcrições e os dados dos formulários.'],
  ['crop', 'Recorte do comentário', 'Incorpora apenas os recortes disponíveis, geralmente menores que as páginas inteiras.'],
  ['page', 'Página original completa', 'Arquivo maior. Incorpora a folha inteira dos formulários com comentários incluídos.'],
] as const

function CropAvailability({ campaignId }: { campaignId: string }) {
  const load = useCallback((signal: AbortSignal) =>
    request<{ missing: number }>(`/campaigns/${campaignId}/export/comment-crops`, { signal, cache: 'no-store' }),
  [campaignId])
  const { data, error } = useResource(String(campaignId), load)
  return <p role="status">{error ? 'A contagem de recortes está indisponível.'
    : data ? `Comentários transcritos sem recorte disponível · ${formatNumber(data.missing)}. A exportação preserva os textos desses comentários.`
      : 'Verificando recortes disponíveis…'}</p>
}

export function CampaignReports({ campaign }: { campaign: Campaign }) {
  const load = useCallback((signal: AbortSignal) =>
    request<DashboardData>(`/dashboard?campaign_id=${campaign.id}`, { signal, cache: 'no-store' }), [campaign.id])
  const { data, error, reload } = useResource(String(campaign.id), load)
  const [comments, setComments] = useState(true)
  const [originals, setOriginals] = useState(false)
  const [images, setImages] = useState<CommentImages>('none')
  const [includeWarnings, setIncludeWarnings] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [downloaded, setDownloaded] = useState(false)
  const [transferNotice, setTransferNotice] = useState(false)

  async function download() {
    setBusy(true)
    setDownloaded(false)
    setFailure('')
    try {
      await downloadCampaignReport()
      setDownloaded(true)
    } catch (problem) {
      setFailure(errorMessage(problem))
    } finally {
      setBusy(false)
    }
  }

  const facts = data && [
    ['Unidade', campaign.unit],
    ['Pesquisa', campaign.name],
    ['Período de referência', periodLabel(campaign.reference_date)],
    ['Situação', campaignStatus[campaign.status]],
    ['Modelo do formulário', modelDescription(campaign.form_model)],
    ['Formulários', formatNumber(data.surveys)],
    ['Votos válidos', formatNumber(data.valid)],
    ['Pendências de votos', data.pending ? formatNumber(data.pending) : 'Nenhuma'],
    ['Conferência dos lotes', data.batches === 0 ? 'Sem lotes'
      : data.batches_unconfirmed || data.batches_incomplete
        ? [data.batches_unconfirmed > 0 && `${formatNumber(data.batches_unconfirmed)} sem conferência final`,
           data.batches_incomplete > 0 && `${formatNumber(data.batches_incomplete)} incompletos`].filter(Boolean).join(' · ')
        : 'Conferência final registrada'],
  ]

  return <div className="export-options">
    <section className="panel chart-panel" aria-labelledby="export-title">
      <header className="panel-heading">
        <div><h2 id="export-title">Dashboard interativo</h2>
          <p>Exporte os resultados atuais desta pesquisa em um arquivo HTML interativo, que pode ser aberto em qualquer computador compatível, mesmo sem internet e sem a instalação do sistema.</p>
        </div>
        <ChartPie size={22} aria-hidden="true" />
      </header>
      {error && <ErrorState message={error} retry={reload} />}
      {!error && !facts && <p className="loading" role="status">Carregando resumo da pesquisa…</p>}
      {facts && <dl className="export-facts">
        {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>}
      <fieldset className="export-inclusions" disabled={busy}>
        <legend>Conteúdo do arquivo</legend>
        <label><input type="radio" name="report-format" checked={!originals} onChange={() => setOriginals(false)} />
          Dashboard resumido</label>
        <label><input type="radio" name="report-format" checked={originals} onChange={() => setOriginals(true)} />
          Dashboard completo com formulários originais e Conferência por página</label>
        <label><input type="checkbox" checked={comments} onChange={event => setComments(event.target.checked)} />
          Incluir comentários transcritos</label>
        {!originals && comments && <fieldset className="export-inclusions">
          <legend>Imagens originais dos comentários no dashboard resumido</legend>
          {imageOptions.map(([value, label, description]) => <label key={value}>
            <input type="radio" name="report-comment-images" checked={images === value}
              aria-describedby={`export-images-${value}`} onChange={() => setImages(value)} />
            <span>{label}<br /><small id={`export-images-${value}`}>{description}</small></span>
          </label>)}
          {images === 'crop' && <CropAvailability campaignId={campaign.id} />}
        </fieldset>}
        {originals && <p>O dashboard completo já incorpora as páginas completas dos formulários, inclusive para consulta nos comentários, e pode gerar um arquivo grande.</p>}
        <label><input type="checkbox" checked={includeWarnings} aria-describedby="export-warnings-description"
          onChange={event => setIncludeWarnings(event.target.checked)} /> Incluir avisos técnicos e pendências</label>
        <p id="export-warnings-description">Os avisos técnicos detalham as limitações e a situação da conferência da pesquisa.</p>
        <p>Transcrições e originais podem conter nomes, assinaturas e outras informações pessoais. Confira o conteúdo antes de compartilhar o arquivo fora da empresa.</p>
      </fieldset>
      <button type="button" className="button button-primary" disabled={busy || !facts} onClick={() => void download()}>
        <Download size={17} aria-hidden="true" />
        {busy ? 'Gerando relatório…' : 'Exportar dashboard interativo (.html)'}
      </button>
      {downloaded && <p className="export-feedback" role="status">Download solicitado ao navegador.</p>}
      {failure && <ErrorState message={failure} />}
    </section>
    <section className="panel chart-panel" aria-labelledby="transfer-export-title">
      <header className="panel-heading"><div><h2 id="transfer-export-title">Transferência entre instalações</h2>
        <p>O ZIP contém os PDFs, votos, transcrições e o histórico desta pesquisa. Guarde o pacote em local privado.</p>
      </div></header>
      <button type="button" className="button button-secondary" title="Transferência indisponível na Gestão"
        onClick={() => setTransferNotice(true)}>
        <Download size={17} aria-hidden="true" /> Exportar pesquisa completa para transferência
      </button>
      {transferNotice && <p className="notice" role="status">Transferência indisponível na Gaúcha Gestão.</p>}
    </section>
    <div className="export-future">
      <section className="panel sample-note"><div className="icon-tile"><FileSpreadsheet size={18} aria-hidden="true" /></div>
        <div><h2>Planilha Excel</h2><p>Em breve</p></div>
      </section>
      <section className="panel sample-note"><div className="icon-tile"><FileText size={18} aria-hidden="true" /></div>
        <div><h2>Relatório PDF</h2><p>Em breve</p></div>
      </section>
    </div>
  </div>
}
