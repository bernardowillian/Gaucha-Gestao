import { useCallback, useEffect, useState } from 'react'
import { FileSearch } from 'lucide-react'
import { request, type BatchHeader } from './api'
import { campaignHref } from './campaign'
import { recoveryHref } from './PageRecovery'
import { PdfPageViewer } from './PdfPageViewer'
import { EmptyState, ErrorState, PageHeading, useResource } from './ui'
import { PageAuditFilters, PageVotes, type Audit, type DocumentPages } from './PageAuditView'

export function PageAudit({ campaign, params }: { campaign: string; params: URLSearchParams }) {
  const [batch, setBatch] = useState(params.get('lote') ?? '')
  const [documentId, setDocument] = useState(params.get('arquivo') ?? '')
  const [page, setPage] = useState(Number(params.get('pagina')) || 0)
  const loadBatches = useCallback((signal: AbortSignal) =>
    request<BatchHeader[]>(`/imports?campaign_id=${campaign}`, { signal }), [campaign])
  const batches = useResource(campaign, loadBatches)
  const batchId = batches.data?.find(item => String(item.id) === batch)?.id ?? batches.data?.[0]?.id
  const catalogPath = batchId ? `/campaigns/${campaign}/page-audit/batches/${batchId}` : ''
  const loadCatalog = useCallback((signal: AbortSignal) =>
    catalogPath ? request<DocumentPages[]>(catalogPath, { signal }) : Promise.resolve(undefined), [catalogPath])
  const catalog = useResource(catalogPath, loadCatalog)
  const selected = catalog.data?.find(item => String(item.id) === documentId) ?? catalog.data?.[0]
  const pages = selected?.pages ?? []
  const pageNumber = pages.includes(page) ? page : pages[0]
  const auditPath = selected && pageNumber
    ? `/campaigns/${campaign}/page-audit/documents/${selected.id}/pages/${pageNumber}` : ''
  const loadAudit = useCallback((signal: AbortSignal) =>
    auditPath ? request<Audit>(auditPath, { signal }) : Promise.resolve(undefined), [auditPath])
  const audit = useResource(auditPath, loadAudit, auditPath)
  const refresh = audit.reload

  useEffect(() => {
    // O operador pode revisar a folha em outra aba e voltar ao mesmo endereço.
    const onFocus = () => { if (auditPath && document.visibilityState === 'visible') refresh() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [auditPath, refresh])

  useEffect(() => {
    if (!selected || !pageNumber || !batchId) return
    const query = new URLSearchParams(params)
    query.set('lote', String(batchId))
    query.set('arquivo', String(selected.id))
    query.set('pagina', String(pageNumber))
    window.history.replaceState(window.history.state, '', campaignHref(campaign, 'conferencia', query))
  }, [batchId, campaign, pageNumber, params, selected])

  const reviewHref = selected && batchId ? campaignHref(campaign, 'revisao', new URLSearchParams({
    lote: String(batchId), arquivo: String(selected.id), pagina: String(pageNumber), pendentes: '1',
  })) : ''

  return <>
    <PageHeading title="Conferência por página" description="Compare a folha original com as leituras e os votos contabilizados." />
    <PageAuditFilters batches={batches.data ?? []} batchId={batchId} documents={catalog.data ?? []}
      documentId={selected?.id} pages={pages} pageNumber={pageNumber}
      onBatch={id => { setBatch(String(id)); setDocument(''); setPage(0) }}
      onDocument={id => { setDocument(String(id)); setPage(0) }} onPage={setPage} />
    {batches.error && <ErrorState message={batches.error} retry={batches.reload} />}
    {catalog.error && <ErrorState message={catalog.error} retry={catalog.reload} />}
    {(batches.refreshing || (!!batchId && catalog.refreshing)) && <p className="panel loading" role="status">Carregando arquivos…</p>}
    {!batchId && batches.data && <section className="panel"><EmptyState icon={FileSearch} title="Nenhum lote importado" /></section>}
    {catalog.data && !pageNumber && <section className="panel"><EmptyState icon={FileSearch} title="Nenhuma página disponível" /></section>}
    {selected && pageNumber > 0 && <div className="page-audit-grid">
      <div className="panel import-panel">
        <PdfPageViewer key={`${selected.id}/${pageNumber}`} document={selected.id} page={pageNumber} />
      </div>
      {audit.error && <ErrorState message={audit.error} retry={audit.reload} />}
      {!audit.data && !audit.error && <p className="panel loading" role="status">Carregando votos da página…</p>}
      {audit.data && <PageVotes data={audit.data} reviewHref={reviewHref}
        recoveryHref={recoveryHref(campaign, batchId, selected.id, pageNumber)} />}
    </div>}
  </>
}
