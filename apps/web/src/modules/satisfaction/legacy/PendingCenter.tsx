import { useEffect, useRef } from 'react'
import { Bell } from 'lucide-react'
import { campaignHref, type Campaign } from './campaign'
import { formatNumber } from './format'
import { pendingTypes, type Summary } from './notifications'

type Pending = Summary & { campaigns: (Campaign & Summary)[] }

export function PendingCenter({ location, data, failed, refresh }: {
  location: string; data?: Pending; failed: boolean; refresh: () => void
}) {
  const panel = useRef<HTMLDetailsElement>(null)
  useEffect(() => { if (panel.current) panel.current.open = false }, [location])
  useEffect(() => {
    function closeOutside(event: Event) {
      const current = panel.current
      if (!current?.open) return
      const path = typeof event.composedPath === 'function' ? event.composedPath() : []
      const target = event.target
      if (path.includes(current) || (target instanceof Node && current.contains(target))) return
      current.open = false
    }
    document.addEventListener('pointerdown', closeOutside, true)
    document.addEventListener('click', closeOutside, true)
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true)
      document.removeEventListener('click', closeOutside, true)
    }
  }, [])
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
