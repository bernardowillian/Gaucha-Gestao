import { InstitutionalCards } from './Isolation'
import { UnitCardFrame } from '../../../core/UnitIdentity'
import { useUnitCovers } from '../../../core/unitCovers'
import { Badge, Notice } from '../../../shared/ui'
import { indicatorTone } from './indicatorTone'
import { CampaignTransfer } from './CampaignTransfer'
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Building2, ChevronDown, ClipboardList, Pencil, Plus, Sparkles } from 'lucide-react'
import { type Unit, errorMessage, request } from './api'
import { CampaignCards, CampaignForm, Campaigns } from './Campaigns'
import { campaignHref, type CampaignSummary } from './campaign'
import { Dashboard } from './Dashboard'
import { formatNumber, formatPercent, formatTimestamp, periodLabel } from './format'
import { Breadcrumbs, replaceFilters, unitHref, withQuery } from './navigation'
import { pendingTypes, useLiveResource, type Summary } from './notifications'
import { PendingCenter } from './PendingCenter'
import { EmptyState, ErrorState, PageHeading } from './ui'
const UnitEvolution = lazy(() => import('./UnitEvolution'))

type UnitSummary = Unit & { cover_version: string | null; campaigns: CampaignSummary[] }
type Overview = {
  campaigns: CampaignSummary[]
  units: UnitSummary[]
  totals: Summary & {
    active_units: number; campaigns: number; open_campaigns: number; surveys: number
    valid: number; favorable: number; satisfaction: number | null; provisional: boolean
  }
}

const sum = (items: CampaignSummary[], key: 'surveys' | keyof Summary) =>
  items.reduce((total, item) => total + item[key], 0)

function eligible(item: CampaignSummary) { return item.status === 'closed' && item.valid > 0 }
function openResearch(item: CampaignSummary) { return item.status === 'open' }
function hasPending(unit: UnitSummary) {
  return unit.campaigns.some(item => pendingTypes.some(({ key }) => item[key] > 0))
}

const filters = [
  { id: '', label: 'Todas', matches: () => true },
  { id: 'ativas', label: 'Ativas', matches: (unit: UnitSummary) => unit.active },
  { id: 'em-andamento', label: 'Em andamento', matches: (unit: UnitSummary) => unit.campaigns.some(openResearch) },
  { id: 'pendencias', label: 'Com pendências', matches: hasPending },
  { id: 'sem-pesquisas', label: 'Sem pesquisas', matches: (unit: UnitSummary) => unit.campaigns.length === 0 },
  { id: 'inativas', label: 'Inativas', matches: (unit: UnitSummary) => !unit.active },
]

function Modal({ label, children, onCancel }: { label: string; children: ReactNode; onCancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return <dialog ref={dialog} className="unit-dialog" aria-label={label} onCancel={event => {
    event.preventDefault()
    // O botão fica desabilitado enquanto o formulário salva.
    const cancel = dialog.current?.querySelector<HTMLButtonElement>('button[type="button"]')
    if (!cancel?.disabled) onCancel()
  }}>{children}</dialog>
}

function UnitForm({ unit, onSaved, onCancel }: { unit?: UnitSummary; onSaved: () => void; onCancel: () => void }) {
  const [name, setName] = useState(unit?.name ?? '')
  const [active, setActive] = useState(unit?.active ?? true)
  const [file, setFile] = useState<File>()
  const [remove, setRemove] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const title = unit ? 'Editar unidade' : 'Nova unidade'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !name.trim()) return
    setSaving(true)
    setError('')
    try {
      if (file && file.size > 10 * 1024 * 1024) throw new Error('A fotografia pode ter até 10 MiB.')
      const payload = new FormData()
      payload.set('name', name)
      if (unit) {
        payload.set('active', String(active))
        payload.set('remove_cover', String(remove))
      }
      if (file) payload.set('cover', file)
      await request(unit ? `/units/${unit.id}/profile` : '/units/profile', {
        method: unit ? 'PUT' : 'POST', body: payload,
      })
      onSaved()
    } catch (failure) { setError(errorMessage(failure)) }
    finally { setSaving(false) }
  }

  return <Modal label={title} onCancel={onCancel}>
    <form className="name-form" onSubmit={submit}>
      <h2>{title}</h2>
      <label>Nome da unidade
        <input autoFocus autoComplete="off" value={name} maxLength={120} required
          onChange={event => setName(event.target.value)} disabled={saving} />
      </label>
      <label>{unit?.cover_version ? 'Substituir fotografia de capa' : 'Fotografia de capa (opcional)'}
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={saving || remove}
          aria-describedby="cover-help" onChange={event => setFile(event.target.files?.[0])} />
      </label>
      <p className="muted" id="cover-help">JPEG, PNG ou WebP. Até 10 MiB.</p>
      {unit?.cover_version && <label className="checkbox-label">
        <input type="checkbox" checked={remove} disabled={saving || !!file} onChange={event => setRemove(event.target.checked)} />
        Remover fotografia atual
      </label>}
      {unit && <label className="checkbox-label">
        <input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} disabled={saving} /> Unidade ativa
      </label>}
      {error && <ErrorState message={error} />}
      <div className="form-actions">
        <button type="submit" className="button button-primary" title="Cadastro e edição disponíveis na Administração de unidades do Core" disabled={saving || !name.trim()}>{saving ? 'Salvando…' : 'Salvar'}</button>
        <button type="button" className="button button-secondary" onClick={onCancel} disabled={saving}>Cancelar</button>
      </div>
    </form>
  </Modal>
}

function Cover({ unit, banner = false }: { unit: UnitSummary; banner?: boolean }) {
  const {covers,reportError}=useUnitCovers([unit.id])
  const image=covers.get(unit.id)
  const Title = banner ? 'h1' : 'h3'
  return <div className={banner ? 'unit-cover unit-banner' : 'unit-cover'}>
    {image ? <img key={image.url} src={image.url} style={{objectPosition:image.x+"% "+image.y+"%"}}
      loading={banner ? 'eager' : 'lazy'} decoding="async" alt="" onError={() => reportError(image)} />
      : <div className="institution-cover" aria-hidden="true"><Building2 /></div>}
    <div className="unit-cover-label">
      <span className={unit.active ? 'status status-active' : 'status'}>{unit.active ? 'Ativa' : 'Inativa'}</span>
      <Title>{unit.name}</Title>
    </div>
  </div>
}

function PendingCounts({ counts }: { counts: Summary }) {
  return <ul className="unit-pending">{pendingTypes.map(({ key, label }) =>
    <li key={key}><strong>{formatNumber(counts[key])}</strong> {label.toLocaleLowerCase('pt-BR')}</li>)}</ul>
}

function unitPending(items: CampaignSummary[]) {
  return { imports: sum(items, 'imports'), reviews: sum(items, 'reviews'), comments: sum(items, 'comments'), recovery: sum(items, 'recovery') }
}

function Result({ item }: { item?: CampaignSummary }) {
  return <div className="unit-result">
    <p>{item?.status === 'open' ? 'Satisfação parcial' : 'Última pesquisa concluída com votos válidos'}</p>
    <strong data-tone={item ? indicatorTone(item.satisfaction) : undefined}>{item ? formatPercent(item.satisfaction) : 'Sem resultado final'}</strong>
    {item && <a href={campaignHref(item.id)}>{item.name} · {periodLabel(item.reference_date)}</a>}
    {item?.provisional && <small className="quality-label">Resultado provisório</small>}
  </div>
}

function Cards({ units }: { units: UnitSummary[] }) {
  const { covers, reportError } = useUnitCovers(units.map(u => u.id))
  return <InstitutionalCards><ul className="unit-cards">{units.map(u => {
    const list = u.campaigns, result = list.find(eligible)
    const count = list.filter(item => pendingTypes.some(({key}) => item[key])).length

            return <li key={u.id}><UnitCardFrame unit={u} cover={covers.get(u.id)} onCoverError={reportError}
              to={"/satisfaction" + unitHref(u.id)} footer={list.length + " pesquisas · " + list.filter(openResearch).length + " em andamento"}>
              <div className="unit-card-score">
                <div className="unit-card-result"><span className="unit-card-caption">Última satisfação concluída</span>
                  {result ? <strong className="sat-unit-score" data-tone={indicatorTone(result.satisfaction)}>{formatPercent(result.satisfaction)}</strong>
                    : <span className="unit-card-empty">Sem resultado final</span>}
                </div>
                <p className="unit-card-badges"><Badge tone={u.active ? "success" : "neutral"}>{u.active ? "Ativa" : "Inativa"}</Badge></p>
              </div>
              {result && <p className="unit-card-trend">{result.name} · {periodLabel(result.reference_date)}</p>}
              <span className="unit-card-caption">{count ? count + (count === 1 ? " pesquisa com pendências" : " pesquisas com pendências") : "Sem pendências"}</span>
            </UnitCardFrame></li>;
          })}</ul></InstitutionalCards>
}

function Metric({ label, value, detail, primary = false, tone }: {
  label: string; value: string | number; detail: string; primary?: boolean
  tone?: ReturnType<typeof indicatorTone>
}) {
  return <div className={primary ? 'metric metric-primary' : 'metric'} data-tone={tone}><h3>{label}</h3>
    <strong className="metric-value">{typeof value === 'number' ? formatNumber(value) : value}</strong><p>{detail}</p></div>
}

export function Registry({ params, location }: { params: URLSearchParams; location: string }) {
  const { data, failed, refresh } = useLiveResource<Overview>('/units/overview', location)
  const search = params.get('nome') ?? ''
  const current = filters.find(({ id }) => id === params.get('filtro')) ?? filters[0]
  const normalize = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR')
  const units = data?.units.filter(unit => normalize(unit.name).includes(normalize(search.trim()))) ?? []
  const visible = units.filter(current.matches)
  const recent = data?.units.flatMap(unit => unit.campaigns)
    .filter(item => item.updated_at)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id)).slice(0, 5)
  const expanded = params.get('resultados') === '1'
  const next = new URLSearchParams(params)
  if (expanded) next.delete('resultados')
  else next.set('resultados', '1')
  const totals = data?.totals
  if (data && !data.units.length) return <Notice>Não há unidades autorizadas para Pesquisa de Satisfação.</Notice>

  return <>
    <PageHeading title="Pesquisas de satisfação" description="Acompanhe os resultados e a operação das pesquisas de satisfação por unidade."
      actions={<PendingCenter location={location} data={data && { ...data.totals, campaigns: data.campaigns }} failed={failed} refresh={refresh} />} />
    {failed && <ErrorState message={data ? 'Falha ao atualizar as unidades. Exibindo a última consulta disponível.' : 'Não foi possível carregar as unidades.'} retry={refresh} />}
    {!data && !failed && <p className="panel loading" role="status">Carregando unidades…</p>}
    {totals && <section aria-label="Indicadores consolidados">
      <div className="home-section-heading"><h2>Indicadores consolidados</h2><span>Histórico completo · todas as unidades</span></div>
      <div className="metric-grid home-metrics">
        <Metric label="Satisfação geral" value={formatPercent(totals.satisfaction)}
          tone={indicatorTone(totals.satisfaction)}
          detail={`${formatNumber(totals.favorable)} favoráveis de ${formatNumber(totals.valid)} votos válidos${totals.provisional ? ' · Resultado provisório' : ''}`} />
        <Metric label="Unidades ativas" value={totals.active_units} detail="Locais disponíveis para novas pesquisas" />
        <Metric label="Pesquisas cadastradas" value={totals.campaigns} detail="Pesquisas concluídas e em andamento" />
        <Metric label="Em andamento" value={totals.open_campaigns} detail="Pesquisas abertas" />
        <Metric label="Formulários respondidos" value={totals.surveys} detail="Formulários publicados" />
      </div>
      <div className="panel home-pending"><h3>Pendências operacionais</h3><PendingCounts counts={totals} /></div>
    </section>}
    <section className="consolidated">
      <div className="panel consolidated-heading">
        <h2><button type="button" aria-expanded={expanded} aria-controls="consolidated-results"
          onClick={() => { window.location.hash = withQuery('#unidades', next) }}>
          <ChevronDown size={20} aria-hidden="true" /> Resultados consolidados
        </button></h2>
        <a className="button button-secondary" href="#unidades?modo=demo"><Sparkles size={16} aria-hidden="true" /> Ver demonstração</a>
      </div>
      <div id="consolidated-results" hidden={!expanded}>{expanded && <Dashboard filters={params} />}</div>
    </section>
    {data && <section aria-labelledby="unit-directory-title">
      <div className="directory-header">
        <div><h2 id="unit-directory-title">Unidades cadastradas</h2><p role="status">{formatNumber(visible.length)} de {formatNumber(data.units.length)} unidades</p></div>
        <label>Buscar por nome<input type="search" value={search} maxLength={120}
          onChange={event => replaceFilters('#unidades', params, { nome: event.target.value })} /></label>
      </div>
      <div className="unit-filters" role="group" aria-label="Filtros das unidades">
        {filters.map(filter => <button key={filter.id} type="button" className="button button-secondary"
          aria-pressed={current.id === filter.id} onClick={() => replaceFilters('#unidades', params, { filtro: filter.id })}>
          {filter.label} <span>{formatNumber(units.filter(filter.matches).length)}</span>
        </button>)}
        {(search || current.id) && <button type="button" className="button" onClick={() => replaceFilters('#unidades', params, { nome: '', filtro: '' })}>Limpar filtros</button>}
      </div>
      {visible.length ? <Cards units={visible} />
        : <div className="panel"><EmptyState icon={Building2} title={data.units.length ? 'Nenhuma unidade encontrada' : 'Nenhuma unidade cadastrada'} /></div>}
    </section>}
    {!!recent?.length && <section className="panel import-panel unit-activity">
      <h2>Atividade recente</h2>
      <ul className="campaign-history">{recent.map(item => <li key={item.id}>
        <a href={campaignHref(item.id)}>{item.name}</a><span>{item.unit}</span><time dateTime={item.updated_at}>{formatTimestamp(item.updated_at)}</time>
      </li>)}</ul>
    </section>}
  </>
}

const unitTabs = [['resumo', 'Resumo'], ['pesquisas', 'Pesquisas'], ['evolucao', 'Evolução']] as const

export function UnitWorkspace({ id, tab, params, deleted }: {
  id: string; tab: string; params: URLSearchParams; deleted?: boolean
}) {
  const { data: unit, failed, refresh } = useLiveResource<UnitSummary>(`/units/${id}/overview`)
  const [form, setForm] = useState<'edit' | 'campaign' | 'transfer'>()
  const [saved, setSaved] = useState(false)
  if (!unit) return failed ? <><Breadcrumbs items={[]} /><ErrorState message="Não foi possível carregar a unidade." retry={refresh} /></>
    : <p className="panel loading" role="status">Carregando unidade…</p>

  const ongoing = unit.campaigns.filter(openResearch)
  const latest = unit.campaigns.find(eligible)
  const tabLabel = unitTabs.find(([key]) => key === tab)?.[1]
  const newCampaign = () => setForm('campaign')
  const cancel = () => setForm(undefined)
  return <>
    <Breadcrumbs items={[
      { label: unit.name, href: tab !== 'resumo' ? unitHref(id) : undefined },
      ...(tab !== 'resumo' && tabLabel ? [{ label: tabLabel }] : []),
    ]} />
    <Cover unit={unit} banner />
    {failed && <ErrorState message="Falha ao atualizar a unidade. Exibindo a última consulta disponível." retry={refresh} />}
    {saved && <p className="notice" role="status">Unidade salva.</p>}
    {deleted && <p className="notice" role="status">Pesquisa excluída definitivamente.</p>}
    <div className="unit-header-metrics">
      <section className="panel unit-latest"><Result item={latest} /></section>
      <Metric label="Pesquisas" value={unit.campaigns.length} detail="Histórico completo" />
      <Metric label="Em andamento" value={ongoing.length} detail="Pesquisas abertas" />
      <Metric label="Formulários respondidos" value={sum(unit.campaigns, 'surveys')} detail="Publicados no histórico da unidade" />
    </div>
    <div className="unit-workspace-nav">
      <nav className="campaign-tabs" aria-label="Abas da unidade">{unitTabs.map(([key, label]) =>
        <a key={key} href={unitHref(id, key)} aria-current={key === tab ? 'page' : undefined}>{label}</a>)}</nav>
      <div className="heading-actions">
        <button className="button button-secondary" onClick={() => { setSaved(false); setForm('edit') }}><Pencil size={16} aria-hidden="true" /> Editar unidade</button>
        <button type="button" className="button button-secondary" disabled={!unit.active}
          onClick={() => setForm('transfer')}>Importar pesquisa completa</button>
        <button className="button button-primary" disabled={!unit.active} onClick={newCampaign}><Plus size={17} aria-hidden="true" /> Nova pesquisa</button>
      </div>
    </div>
    {!unit.active && <p className="notice">Unidade inativa. Reative o cadastro para abrir novas pesquisas.</p>}
    {form === 'edit' && <UnitForm unit={unit} onCancel={cancel} onSaved={() => { cancel(); setSaved(true) }} />}
    {form === 'transfer' && <CampaignTransfer unitId={unit.id} onCancel={cancel}
      onImported={campaignId => { cancel(); window.location.hash = campaignHref(campaignId) }} />}
    {form === 'campaign' && <Modal label="Nova pesquisa" onCancel={cancel}>
      <CampaignForm unit={unit} onCancel={cancel} onSaved={item => { window.location.hash = campaignHref(item.id) }} />
    </Modal>}
    {tab === 'resumo' && <>
      <section className="panel home-pending" aria-label="Pendências da unidade"><h2>Pendências da unidade</h2>
        <PendingCounts counts={unitPending(unit.campaigns)} />
      </section>
      {!unit.campaigns.length && <section className="panel unit-empty">
        <EmptyState icon={ClipboardList} title="Esta unidade ainda não tem pesquisas" />
        {unit.active && <button className="button button-primary" onClick={newCampaign}>Criar primeira pesquisa</button>}
      </section>}
      {!!ongoing.length && <section className="unit-activity"><h2>Pesquisas em andamento</h2><CampaignCards items={ongoing} /></section>}
      {!!unit.campaigns.length && <section className="unit-activity">
        <div className="home-section-heading"><h2>Pesquisas recentes</h2><a className="button button-secondary" href={unitHref(id, 'pesquisas')}>Ver histórico completo</a></div>
        <ul className="panel campaign-history unit-recent">{unit.campaigns.slice(0, 5).map(item => <li key={item.id}>
          <a href={campaignHref(item.id)}>{item.name}</a><span>{periodLabel(item.reference_date)}</span>
          <span>{item.status === 'closed' ? 'Concluída' : 'Em andamento'}</span>
        </li>)}</ul>
      </section>}
    </>}
    {tab === 'pesquisas' && <Campaigns unit={unit} items={unit.campaigns} params={params} />}
    {tab === 'evolucao' && <Suspense fallback={<p className="panel loading" role="status">Carregando evolução…</p>}>
      <UnitEvolution items={unit.campaigns.filter(eligible).reverse()} />
    </Suspense>}
    {!tabLabel && <ErrorState message="Aba da unidade não encontrada." />}
  </>
}
