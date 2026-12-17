import { useLocation } from 'react-router-dom'
import { Isolation } from "./Isolation"
import { useEffect, useRef, useState } from 'react'
import logo from './gaucha.png'
import { isUuid } from '../api'
import { Monitor } from 'lucide-react'
import { Registry, UnitWorkspace } from './Registry'
import { Dashboard } from './Dashboard'
import { CampaignWorkspace, LegacyBatch } from './Campaigns'
import { campaignHref } from './campaign'
import { PendingCenter } from './PendingCenter'
import { unitHref, withQuery } from './navigation'
import { ErrorState } from './ui'

const legacyTabs: Record<string, string> = {
  importacao: 'importar', importar: 'importar', painel: 'visao-geral',
  'cadastro-manual': 'cadastro-manual', revisao: 'revisao', comentarios: 'comentarios', relatorios: 'relatorios',
}

function activeLocation() { return window.location.hash.slice(1) }
function isId(id: string | null | undefined): id is string { return !!id && isUuid(id) }

export default function App({ homologation }: { homologation: boolean }) {
  const [deletionNotice, setDeletionNotice] = useState<string>()
  const [location, setLocation] = useState(activeLocation)
  const route = useLocation()
  useEffect(() => { setLocation(activeLocation()) }, [route])
  const path = useRef(location.split('?')[0])
  const [id, query] = location.split('?')
  const [section, recordId, tab] = id.split('/')
  const params = new URLSearchParams(query)
  const demo = section === 'unidades' && !recordId && params.get('modo') === 'demo'
  const batch = params.get('lote')
  const campaign = params.get('pesquisa')
  const unit = params.get('unidade')
  const legacyTab = Object.hasOwn(legacyTabs, section) ? legacyTabs[section] : undefined
  const campaignId = section === 'pesquisas' && isId(recordId) ? recordId : undefined
  const unitId = section === 'unidades' && isId(recordId) ? recordId : undefined
  const legacyCampaign = isId(recordId) ? recordId : campaign
  const batchRoute = legacyTab && !isId(legacyCampaign) && isId(batch)
  let redirect: string | undefined
  if (section === 'pesquisas' && !campaignId && isId(campaign)) redirect = campaignHref(campaign, 'visao-geral', params)
  else if (legacyTab && isId(legacyCampaign)) redirect = campaignHref(legacyCampaign, legacyTab, params)
  else if (!batchRoute && !campaignId && !unitId && section && section !== 'unidades') {
    const destination = isId(unit) && section !== 'painel'
      ? unitHref(unit, 'pesquisas') : '#unidades'
    if (section === 'painel') params.set('resultados', '1')
    if (destination === '#unidades' && (params.get('acao') === '1' || params.get('pendentes') === '1')) {
      params.set('filtro', 'pendencias')
    }
    redirect = withQuery(destination, params)
  }
  const content = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function onHash() {
      const next = activeLocation()
      const nextPath = next.split('?')[0]
      setLocation(next)
      setDeletionNotice(previous => unitHref(previous ?? '', 'pesquisas').slice(1) === nextPath ? previous : undefined)
      if (path.current !== nextPath) {
        path.current = nextPath
        requestAnimationFrame(() => {
          content.current?.focus({ preventScroll: true })
          window.scrollTo(0, 0)
        })
      }
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => { if (redirect) window.location.replace(redirect) }, [redirect])
  useEffect(() => {
    const previousTitle = document.title
    document.title = `${campaignId ? 'Pesquisa' : unitId ? 'Unidade' : 'Unidades'} | Gaúcha Alimentação`
    return () => { document.title = previousTitle }
  }, [campaignId, unitId])

  return <Isolation>
    <button className="skip-link" onClick={() => content.current?.focus()}>Ir para o conteúdo</button>
    <header className="topbar">
      <div className="topbar-inner">
        <a className="brand" href="#unidades" aria-label="Gaúcha Alimentação — página inicial">
          <img src={logo} width="125" height="35" alt="" />
          <span>Gestão de satisfação</span>
        </a>
        {homologation && <span className="homologation-banner">Ambiente de homologação</span>}
        <div className="header-actions">
          <span className="installation"><Monitor size={15} aria-hidden="true" /> {demo ? 'Demonstração' : 'Instalação local'}</span>
          {!demo && <PendingCenter location={id} />}
        </div>
      </div>
    </header>
    <div className="content" tabIndex={-1} ref={content}>
      {redirect ? null : batchRoute ? <LegacyBatch id={batch} tab={legacyTab} params={params} />
        : campaignId ? <CampaignWorkspace key={campaignId} id={campaignId} tab={tab ?? 'visao-geral'} params={params}
          onDeleted={unitId => {
            setDeletionNotice(unitId)
            window.location.replace(unitHref(unitId, 'pesquisas'))
          }} />
        : unitId ? <UnitWorkspace key={unitId} id={unitId} tab={tab ?? 'resumo'} params={params}
          deleted={String(deletionNotice) === unitId && tab === 'pesquisas'} />
        : section === 'unidades' && recordId ? <ErrorState message="Unidade não encontrada." />
        : demo ? <Dashboard demo /> : <Registry params={params} />}
    </div>
  </Isolation>
}
