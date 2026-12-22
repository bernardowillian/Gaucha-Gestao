import { lazy, useCallback } from 'react'
import { Sparkles } from 'lucide-react'
import { batchLabel, batchStatus, type BatchMetadata, type DashboardData, type Mode, request } from './api'
import { CompetenceSelect } from './CompetenceSelect'
import { replaceFilters, withQuery } from './navigation'
import { UnitSelect } from './UnitSelect'
import { CampaignSelect } from './CampaignSelect'
import { campaignHref } from './campaign'
import { ErrorState, PageHeading, useResource } from './ui'
import { DashboardComments } from './DashboardComments'
import { DashboardView } from './DashboardView'

const DistributionChart = lazy(() => import('./DistributionChart'))

type DashboardFilters = { manual: boolean; batches: (BatchMetadata & { id: string; status: string })[] }

export function Dashboard({ initialBatch = '', fixedCampaign, filters, demo = false }: {
  initialBatch?: string; fixedCampaign?: string; filters?: URLSearchParams; demo?: boolean
}) {
  const mode: Mode = demo ? 'demo' : 'local'
  const unit = fixedCampaign ? '' : filters?.get('unidade') ?? ''
  const campaign = fixedCampaign ?? filters?.get('pesquisa') ?? ''
  const reference = fixedCampaign ? '' : filters?.get('competencia') ?? ''
  const batch = initialBatch
  const manual = batch === 'manual'
  const loadScopes = useCallback((signal: AbortSignal) =>
    fixedCampaign ? request<DashboardFilters>(`/campaigns/${fixedCampaign}/dashboard-filters`, { signal }) : Promise.resolve(undefined), [fixedCampaign])
  const scopes = useResource(fixedCampaign ?? '', loadScopes)
  const selected = scopes.data?.batches.find(item => String(item.id) === batch)
  const scopeLabel = manual ? 'Cadastros manuais' : selected ? batchLabel(selected) : 'Lote selecionado'
  function scopeHref(value: string) {
    const next = new URLSearchParams(filters)
    if (value) next.set('lote', value)
    else next.delete('lote')
    return campaignHref(fixedCampaign!, 'visao-geral', next)
  }
  const update = (changes: Record<string, string>) => filters && replaceFilters('#unidades', filters, changes)
  const query = new URLSearchParams({ mode })
  if (mode === 'local') {
    if (unit) query.set('unit_id', unit)
    if (campaign) query.set('campaign_id', campaign)
    if (manual) query.set('manual_only', 'true')
    else if (batch) query.set('batch_id', batch)
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(reference)) query.set('competence', `${reference}-01`)
  }
  const key = String(query)
  const load = useCallback((signal: AbortSignal) =>
    request<DashboardData>(`/dashboard?${key}`, { signal }), [key])
  const { data, error, reload } = useResource(key, load)
  const commentFilters = new URLSearchParams()
  if (unit) commentFilters.set('unidade', unit)
  if (campaign && !fixedCampaign) commentFilters.set('pesquisa', campaign)
  if (batch) commentFilters.set('lote', batch)
  const centralHref = campaign ? campaignHref(campaign, 'comentarios', commentFilters) : undefined

  return <>
    {demo && <PageHeading title="Painel de satisfação"
      description="Explore o painel com formulários sintéticos."
      actions={<a className="button button-secondary" href={withQuery('#unidades', new URLSearchParams({ resultados: '1' }))}>
        Voltar aos dados locais
      </a>} />}
    {demo && <div className="notice notice-demo" role="status">
      <Sparkles size={18} aria-hidden="true" /><span><strong>Modo demonstração.</strong> Dados sintéticos de exemplo, separados do banco local.</span>
    </div>}
    {!demo && !fixedCampaign && !batch && <div className="panel import-panel dashboard-filters" aria-label="Filtros do painel">
      <p>Os filtros deste painel são independentes da busca e dos filtros dos cards de unidades.</p>
      <div className="import-fields">
        <UnitSelect value={unit} onChange={value => update({ unidade: value, pesquisa: '' })} />
        <CampaignSelect value={campaign} onChange={value => update({ pesquisa: value })} unit={unit} month={reference} />
        <CompetenceSelect label="Período do painel" value={reference} onChange={value => update({ competencia: value, pesquisa: '' })} />
      </div>
    </div>}
    {fixedCampaign && <div className="panel import-panel dashboard-filters" aria-label="Recorte da visão geral">
      <div className="import-fields">
        <label>Exibir resultados de<select value={batch}
          onChange={event => replaceFilters(campaignHref(fixedCampaign), filters ?? new URLSearchParams(), { lote: event.target.value })}>
          <option value="">Pesquisa completa</option>
          {(scopes.data?.manual || manual) && <option value="manual">Cadastros manuais</option>}
          {!!batch && !manual && !selected && <option value={batch}>Lote selecionado</option>}
          {scopes.data?.batches.map(item => <option key={item.id} value={item.id}>{batchLabel(item)}</option>)}
        </select></label>
        <a className="button button-secondary audit-link" href={campaignHref(fixedCampaign, 'conferencia',
          batch && !manual ? new URLSearchParams({ lote: batch }) : undefined)}>Conferência por página</a>
      </div>
      {scopes.error && <ErrorState message={scopes.error} retry={scopes.reload} />}
      {batch && <p role="status"><strong>{scopeLabel}</strong>{selected && ` · ${batchStatus[selected.status]}`} ·{' '}
        <a href={scopeHref('')}>Ver pesquisa completa e seus avisos</a></p>}
    </div>}
    {error && <ErrorState message={error} retry={reload} />}
    {!error && !data && <p className="panel loading" role="status">Carregando resultados…</p>}
    {data && data.mode === mode && <DashboardView data={data} fixedCampaign={Boolean(fixedCampaign)} consolidated={!fixedCampaign && Boolean(filters)}
      warningScope={batch ? (manual ? 'dos cadastros manuais' : 'do lote') : undefined}
      chart={DistributionChart} comments={<DashboardComments key={key} query={key}
        demo={demo} centralHref={demo ? undefined : centralHref} campaignScoped={Boolean(fixedCampaign)} />} />}
  </>
}
