import { useEffect, useRef } from 'react'
import { Bell } from 'lucide-react'
import { campaignHref, type Campaign } from './campaign'
import { formatNumber } from './format'
import { pendingTypes, useLiveResource, type Summary } from './notifications'

type Pending = Summary & { campaigns: (Campaign & Summary)[] }

export function PendingCenter({ location }: { location: string }) {
  const panel = useRef<HTMLDetailsElement>(null)
  const { data, failed, refresh } = useLiveResource<Pending>('/notifications/campaigns', location)
  useEffect(() => { if (panel.current) panel.current.open = false }, [location])
  const hasPending = data && pendingTypes.some(({ key }) => data[key] > 0)

  return <details className="pending-center" ref={panel} onKeyDown={event => {
    if (event.key === 'Escape' && panel.current?.open) {
      panel.current.open = false
      panel.current.querySelector('summary')?.focus()
    }
  }}>
    <summary className="button button-secondary">
      <Bell size={17} aria-hidden="true" /> Pendências
      {failed ? <span aria-label="Consulta indisponível">!</span> : hasPending && <span className="pending-dot" aria-label="Há pendências" />}
    </summary>
    <div className="pending-popover panel">
      <h2>Central de pendências</h2>
      {failed && <p role="alert">Não foi possível atualizar as pendências. {data && 'Exibindo a última consulta disponível.'}
        <button className="button button-secondary" onClick={refresh}>Atualizar</button>
      </p>}
      {!data && !failed && <p role="status">Carregando pendências…</p>}
      {data && pendingTypes.map(({ key, label, tab, filter }) => <section key={key}>
        <h3>{label} <span>{formatNumber(data[key])}</span></h3>
        {data[key] > 0 && <ul>{data.campaigns.filter(item => item[key] > 0).map(item =>
          <li key={item.id}><a href={campaignHref(item.id, tab, new URLSearchParams({ [filter]: '1' }))}
            onClick={() => { if (panel.current) panel.current.open = false }}>
            <span><strong>{item.unit}</strong> · {item.name}</span><b>{formatNumber(item[key])}</b>
          </a></li>
        )}</ul>}
      </section>)}
    </div>
  </details>
}
