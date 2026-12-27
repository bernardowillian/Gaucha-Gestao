import { useAuth } from '../../../core/auth/AuthProvider'
import { formModels, modelDescription, modelName, type FormModel } from '../model'
import { ScaleContext } from '../votes'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight, ClipboardList, Trash2 } from 'lucide-react'
import { batchLabel, batchStatus, errorMessage, request, RequestError, type BatchHeader, type Unit } from './api'
import { campaignHref, campaignStatus, campaignTabs, type Campaign, type CampaignSummary } from './campaign'
import { indicatorTone } from './indicatorTone'
import { Comments } from './Comments'
import { CompetenceSelect } from './CompetenceSelect'
import { Dashboard } from './Dashboard'
import { CampaignDeletion, type DeletionStatus } from './CampaignDeletion'
import { CampaignReports } from './CampaignReports'
import { currentCompetence, formatNumber, formatPercent, formatTimestamp, months, periodLabel } from './format'
import { Imports } from './Imports'
import { ManualSurvey } from './ManualSurvey'
import { useNotifications, type Summary } from './notifications'
import { Review } from './Review'
import { PageAudit } from './PageAudit'
import { PageRecovery, recoveryHref } from './PageRecovery'
import { Breadcrumbs, replaceFilters, unitHref, withQuery } from './navigation'
import { EmptyState, ErrorState, PageHeading, useResource } from './ui'

function suggestedName(reference: string) {
  const [year, month] = reference.split('-')
  return `${months[Number(month) - 1]} de ${year}`
}

export function CampaignForm({ campaign, unit, onSaved, onCancel }: {
  campaign?: Campaign; unit?: Unit; onSaved: (campaign: Campaign) => void; onCancel: () => void
}) {
  const [reference, setReference] = useState(campaign?.reference_date.slice(0, 7) ?? currentCompetence())
  const [name, setName] = useState(campaign?.name ?? '')
  const [model, setModel] = useState<FormModel>(campaign?.form_model ?? 'modelo_01')
  const loadContent = useCallback((signal: AbortSignal) => campaign
    ? request<{ empty: boolean }>(`/campaigns/${campaign.id}/content`, { signal })
    : Promise.resolve({ empty: true }), [campaign?.id])
  const content = useResource(String(campaign?.id), loadContent)
  const locked = !content.data?.empty
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const fields = { name: name.trim() || suggestedName(reference), reference_date: reference,
        // Só envia o modelo quando há escolha a gravar; o banco decide se a troca cabe.
        ...(model !== campaign?.form_model ? { form_model: model } : {}) }
      onSaved(await request<Campaign>(campaign ? `/campaigns/${campaign.id}` : '/campaigns', {
        method: campaign ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(campaign ? { ...fields, version: campaign.version } : { ...fields, unit_id: unit?.id }),
      }))
    } catch (failure) { setError(errorMessage(failure)) }
    finally { setBusy(false) }
  }
  return <form className="panel import-panel campaign-form" aria-label={campaign ? 'Editar pesquisa' : 'Nova pesquisa'}
    onSubmit={event => void save(event)}>
    <h2>{campaign ? 'Editar pesquisa' : 'Nova pesquisa'}</h2>
    <fieldset className="import-fields" disabled={busy}>
      {unit && <p className="campaign-destination">Unidade <strong>{unit.name}</strong></p>}
      <CompetenceSelect label="Referência" value={reference} onChange={setReference} required />
      <label>Nome da pesquisa<input maxLength={120} value={name || (!campaign ? suggestedName(reference) : '')}
        onChange={event => setName(event.target.value)} required={!!campaign} /></label>
      <label>Modelo do formulário<select value={model} disabled={locked}
        onChange={event => setModel(event.target.value as FormModel)}>
        {formModels.map(value => <option key={value} value={value}>{modelDescription(value)}</option>)}
      </select>
        {campaign && content.data && !content.data.empty && <small>O modelo não pode mudar: a pesquisa já tem formulários ou lotes.</small>}
      </label>
    </fieldset>
    {error && <ErrorState message={error} />}
    <div className="form-actions">
      <button className="button button-primary" disabled={busy || (!campaign && !unit?.active)}>
        {busy ? 'Salvando…' : campaign ? 'Salvar alterações' : 'Criar e abrir pesquisa'}
      </button>
      <button type="button" className="button button-secondary" onClick={onCancel} disabled={busy}>Cancelar</button>
    </div>
  </form>
}

export function Campaigns({ unit, items, params }: {
  unit: Unit; items: CampaignSummary[]; params: URLSearchParams
}) {
  const search = params.get('nome') ?? ''
  const reference = params.get('competencia') ?? ''
  const status = params.get('situacao') ?? ''
  const awaitingAction = params.get('acao') === '1'
  const path = unitHref(unit.id, 'pesquisas')
  const update = (changes: Record<string, string>) => replaceFilters(path, params, changes)
  const filtered = items.filter(item =>
    item.name.toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR')) &&
    (!reference || item.reference_date.slice(0, 7) === reference) &&
    (!status || item.status === status) && (!awaitingAction || item.imports > 0)
  )

  return <>
    <div className="panel import-panel" aria-label="Filtros das pesquisas">
      <div className="import-fields">
        <label>Buscar por nome<input type="search" maxLength={120} value={search} onChange={event => update({ nome: event.target.value })} /></label>
        <CompetenceSelect label="Referência" value={reference} onChange={value => update({ competencia: value })} />
        <label>Situação<select value={status} onChange={event => update({ situacao: event.target.value })}>
          <option value="">Todas as situações</option>
          {Object.entries(campaignStatus).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select></label>
      </div>
      <label className="checkbox-row"><input type="checkbox" checked={awaitingAction}
        onChange={event => update({ acao: event.target.checked ? '1' : '' })} /> Somente pesquisas com lotes aguardando ação</label>
    </div>
    {filtered.length === 0 && <section className="panel"><EmptyState icon={ClipboardList} title="Nenhuma pesquisa encontrada" /></section>}
    <CampaignCards items={filtered} history={params} />
  </>
}

export function CampaignCards({ items, history }: { items: CampaignSummary[]; history?: URLSearchParams }) {
  const context = history?.size ? new URLSearchParams({ historico: String(history) }) : undefined
  return <div className="campaign-grid">
      {items.map(item => <article className="panel campaign-card" key={item.id}>
        <header className="panel-heading">
          <div><h2><a href={campaignHref(item.id, 'visao-geral', context)}>{item.name}</a></h2>
            <p>{periodLabel(item.reference_date)} · {modelName(item.form_model)}</p></div>
          <span className={`status-pill status-${item.status === 'open' ? 'queued' : 'completed'}`}>{campaignStatus[item.status]}</span>
        </header>
        {!item.unit_active && <p className="notice notice-demo">Unidade inativa</p>}
        <dl className="campaign-metrics">
          <div><dt>Formulários respondidos</dt><dd>{formatNumber(item.surveys)}</dd></div>
          <div><dt>Lotes importados</dt><dd>{formatNumber(item.batches)}</dd></div>
          <div><dt>{item.status === 'open' ? 'Satisfação parcial' : 'Satisfação'}</dt><dd data-tone={indicatorTone(item.satisfaction)}>{formatPercent(item.satisfaction)}</dd></div>
          <div><dt>Comentários registrados</dt><dd>{formatNumber(item.registered_comments)}</dd></div>
        </dl>
        {item.provisional && <p className="notice notice-demo">Resultados provisórios</p>}
        <div className="campaign-queue">
          <a href={campaignHref(item.id, 'importar', new URLSearchParams({ acao: '1' }))}>{item.imports} {item.imports === 1 ? 'lote aguardando ação' : 'lotes aguardando ação'}</a>
          <a href={campaignHref(item.id, 'revisao', new URLSearchParams({ pendentes: '1' }))}>{item.reviews} {item.reviews === 1 ? 'voto pendente' : 'votos pendentes'}</a>
          <a href={campaignHref(item.id, 'comentarios', new URLSearchParams({ pendentes: '1' }))}>{item.comments} {item.comments === 1 ? 'comentário aguardando transcrição' : 'comentários aguardando transcrição'}</a>
        </div>
        <footer className="campaign-card-footer">
          <small>{item.created_at ? `Criada em ${formatTimestamp(item.created_at)}` : 'Pesquisa do histórico migrado'}</small>
          <a className="button button-primary" href={campaignHref(item.id, 'visao-geral', context)}>Abrir pesquisa <ArrowRight size={16} aria-hidden="true" /></a>
        </footer>
      </article>)}
  </div>
}

function ImportHistory({ id, batch }: { id: string; batch: string }) {
  const load = useCallback((signal: AbortSignal) =>
    request<BatchHeader[]>(`/imports?campaign_id=${id}`, { signal }), [id])
  const batches = useResource(id, load)
  const visible = batches.data?.filter(item => !batch || String(item.id) === batch)
  return <section className="panel import-panel" aria-label="Histórico de importações">
    <h2>Histórico de importações</h2>
    {batches.error && <ErrorState message={batches.error} retry={batches.reload} />}
    {visible?.length === 0 && <p>Nenhum lote importado.</p>}
    {!!visible?.length && <ul className="campaign-history">{visible.map(batch => <li key={batch.id}>
      <a href={campaignHref(id, 'importar', new URLSearchParams({ lote: String(batch.id) }))}>{batchLabel(batch)}</a>
      <span>{batchStatus[batch.status]}</span><span>{formatTimestamp(batch.created_at)}</span>
    </li>)}</ul>}
  </section>
}

type ClosingSummary = Summary & { incomplete: number }

export function CampaignWorkspace({ id, tab, params, onDeleted }: {
  id: string; tab: string; params: URLSearchParams; onDeleted: (unitId: string) => void
}) {
  const { can } = useAuth()
  const load = useCallback(async (signal: AbortSignal) => {
    try {
      return { campaign: await request<Campaign>(`/campaigns/${id}`, { signal }) }
    } catch (failure) {
      const deletion = await request<DeletionStatus>(`/campaigns/${id}/deletion-status`, { signal })
        .catch(() => undefined)
      if (deletion && deletion.state !== 'not_started') return { deletion }
      throw failure
    }
  }, [id])
  const resource = useResource(id, load)
  const [updated, setUpdated] = useState<Campaign>()
  const [edit, setEdit] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [closing, setClosing] = useState<ClosingSummary>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const campaign = updated ?? resource.data?.campaign
  const notifications = useNotifications(`${tab}?${params}`, id)
  const count = notifications.data
  const batch = params.get('lote') ?? ''
  const pending = params.get('pendentes') === '1'
  const success = (item: Campaign) => { setUpdated(item); setEdit(false) }

  async function transition(action: 'close' | 'reopen', confirm = false) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      success(await request<Campaign>(`/campaigns/${id}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ confirm, version: campaign?.version }),
      }))
      setClosing(undefined)
      setNotice(action === 'close' ? 'Pesquisa concluída.' : 'Pesquisa reaberta.')
    } catch (failure) {
      if (action === 'close' && failure instanceof RequestError && failure.detail &&
        typeof failure.detail === 'object' && 'incomplete' in failure.detail) {
        setClosing(failure.detail as ClosingSummary)
      } else setError(errorMessage(failure))
    } finally { setBusy(false) }
  }

  if (resource.error) return <ErrorState message={resource.error} retry={resource.reload} />
  const deletion = resource.data?.deletion
  if (deletion?.state === 'completed') return <section className="panel">
    <p role="status">Pesquisa excluída definitivamente.</p>
    <a href={unitHref(deletion.unit_id, 'pesquisas')}>Voltar ao histórico</a>
  </section>
  if (deletion?.state === 'cleanup_pending' || deletion?.state === 'cleanup_failed') {
    const back = () => window.location.replace(unitHref(deletion.unit_id, 'pesquisas'))
    return <CampaignDeletion id={id} knownStatus={deletion} onCancel={back} onPendingExit={back} onDeleted={onDeleted} />
  }
  if (!campaign) return <p className="panel loading" role="status">Carregando pesquisa…</p>
  const activeTab = campaignTabs.find(([key]) => key === tab)?.[0]
  const badges = { importar: count?.imports, revisao: count?.reviews, comentarios: count?.comments, recuperacao: count?.recovery }
  return <>
    <Breadcrumbs items={[
      { label: campaign.unit, href: unitHref(campaign.unit_id) },
      { label: campaign.name, href: activeTab !== 'visao-geral' && activeTab ? campaignHref(id) : undefined },
      ...(activeTab !== 'visao-geral' && activeTab
        ? [{ label: campaignTabs.find(([key]) => key === activeTab)![1] }] : []),
    ]} />
    <a className="campaign-back" href={withQuery(unitHref(campaign.unit_id, 'pesquisas'),
      new URLSearchParams(params.get('historico') ?? ''))}><ArrowLeft size={16} aria-hidden="true" /> Histórico da unidade</a>
    <section className="panel campaign-header" aria-label="Dados da pesquisa">
      <PageHeading title={campaign.name} description={`${campaign.unit} · ${periodLabel(campaign.reference_date)} · ${campaignStatus[campaign.status]} · ${modelName(campaign.form_model)}`}
        actions={<>
          {can('satisfaction.research.manage', { unit_id: campaign.unit_id }) && <>
            <button type="button" className="button button-secondary" disabled={busy} onClick={() => setEdit(!edit)}>Editar pesquisa</button>
            <button type="button" className="button button-secondary button-danger-outline" disabled={busy}
              onClick={() => setDeleting(true)}>
              <Trash2 size={16} aria-hidden="true" /> Excluir pesquisa
            </button>
          </>}
          <button type="button" className="button button-secondary" disabled={busy || !!closing}
            onClick={() => void transition(campaign.status === 'open' ? 'close' : 'reopen')}>
            {campaign.status === 'open' ? 'Concluir pesquisa' : 'Reabrir pesquisa'}
          </button>
        </>} />
      {resource.data?.campaign?.experimental && <p className="notice notice-demo">
        Pesquisa de homologação do OMR. Confira os resultados antes de emitir relatórios oficiais.
      </p>}
      {!campaign.unit_active && <p className="notice notice-demo">Unidade inativa. O histórico segue disponível para consulta.</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <ErrorState message={error} />}
      {closing && <div className="notice notice-demo campaign-close" aria-label="Confirmar conclusão">
        <div><strong>Confirme a conclusão com pendências</strong>
          <p>{closing.reviews} votos pendentes · {closing.comments} comentários aguardando transcrição · {closing.imports} lotes aguardando ação · {closing.recovery} páginas aguardando recuperação · {closing.incomplete} lotes incompletos ou em processamento.</p>
        </div>
        <div className="form-actions">
          <button type="button" className="button button-primary" disabled={busy} onClick={() => void transition('close', true)}>Confirmar conclusão</button>
          <button type="button" className="button button-secondary" disabled={busy} onClick={() => setClosing(undefined)}>Cancelar</button>
        </div>
      </div>}
    </section>
    {edit && <CampaignForm campaign={campaign} onSaved={success} onCancel={() => setEdit(false)} />}
    {deleting && <CampaignDeletion id={id} onCancel={() => setDeleting(false)} onDeleted={onDeleted}
      onPendingExit={() => window.location.replace(unitHref(campaign.unit_id, 'pesquisas'))} />}
    {notifications.failed && <p className="notice notice-demo" role="status">Pendências da pesquisa sem atualização.</p>}
    <nav className="campaign-tabs" aria-label="Abas da pesquisa">
      {campaignTabs.map(([key, label]) => {
        const badge = key in badges ? badges[key as keyof typeof badges] : undefined
        return <a key={key} href={campaignHref(id, key, params.has('historico') ? new URLSearchParams({ historico: params.get('historico')! }) : undefined)} aria-current={activeTab === key ? 'page' : undefined}>
          {label}{!!badge && <span className="status-pill" aria-label={`${badge} pendências`}>{badge}</span>}
        </a>
      })}
    </nav>
    <ScaleContext.Provider value={campaign.form_model ?? 'modelo_01'}>
    {activeTab === 'visao-geral' && <>
      {batch !== 'manual' && !!count?.recovery && <p className="notice">
        <a href={recoveryHref(id, batch)}>Páginas aguardando recuperação{batch ? ' neste lote' : ` · ${count.recovery}`}</a>
      </p>}
      <Dashboard key={campaign.updated_at} fixedCampaign={id} initialBatch={batch} filters={params} />
      {batch !== 'manual' && <ImportHistory id={id} batch={batch} />}
    </>}
    {activeTab === 'importar' && <Imports key={String(params)} campaign={campaign} initialBatch={batch}
      initialActionRequired={params.get('acao') === '1'} pendingBatches={count?.imports} />}
    {activeTab === 'recuperacao' && <PageRecovery key={String(params)} campaign={campaign} params={params} />}
    {activeTab === 'cadastro-manual' && <ManualSurvey campaign={campaign} />}
    {activeTab === 'revisao' && <Review key={String(params)} campaign={id} params={params} />}
    {activeTab === 'comentarios' && <Comments key={String(params)} fixedCampaign={id} initialBatch={batch} initialPending={pending} />}
    {activeTab === 'conferencia' && <PageAudit key={String(params)} campaign={id} params={params} />}
    {activeTab === 'relatorios' && <CampaignReports campaign={campaign} />}
    {!activeTab && <ErrorState message="Aba da pesquisa não encontrada." />}
    </ScaleContext.Provider>
  </>
}

export function LegacyBatch({ id, tab, params }: { id: string; tab: string; params: URLSearchParams }) {
  const load = useCallback((signal: AbortSignal) => request<BatchHeader>(`/imports/${id}?summary=true`, { signal }), [id])
  const batch = useResource(id, load)
  const href = batch.data ? campaignHref(batch.data.campaign_id, tab, params) : undefined
  useEffect(() => { if (href) window.location.replace(href) }, [href])
  if (batch.error) return <ErrorState message={batch.error} retry={batch.reload} />
  return <p className="panel loading" role="status">Localizando a pesquisa do lote…</p>
}
