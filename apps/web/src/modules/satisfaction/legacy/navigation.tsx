import { ChevronRight } from 'lucide-react'

export function unitHref(id: string, tab = 'resumo') {
  return `#unidades/${id}${tab === 'resumo' ? '' : `/${tab}`}`
}

export function withQuery(path: string, params: URLSearchParams) {
  return params.size ? `${path}?${params}` : path
}

export function replaceFilters(path: string, params: URLSearchParams, changes: Record<string, string>) {
  const next = new URLSearchParams(params)
  for (const [key, value] of Object.entries(changes)) {
    if (value) next.set(key, value)
    else next.delete(key)
  }
  const href = withQuery(path, next)
  if (href === window.location.hash) return
  window.history.replaceState(window.history.state, '', href)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}

export function Breadcrumbs({ items }: { items: { label: string; href?: string }[] }) {
  return <nav className="breadcrumbs" aria-label="Caminho de navegação">
    <ol>{[{ label: 'Unidades', href: '#unidades' }, ...items].map(({ label, href }, index) =>
      <li key={index}>
        {index > 0 && <ChevronRight size={15} aria-hidden="true" />}
        {href ? <a href={href}>{label}</a> : <span aria-current="page">{label}</span>}
      </li>
    )}</ol>
  </nav>
}
