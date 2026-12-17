import { useState } from 'react'

export function EvidenceCrop({ src, alt, unavailable, label = 'recorte' }: {
  src: string | null; alt: string; unavailable: string; label?: string
}) {
  const [zoom, setZoom] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!src || failed) return <p className="muted">{unavailable}</p>
  return <div className={zoom ? 'comment-evidence zoomed' : 'comment-evidence'}>
    <button className="button button-secondary" aria-expanded={zoom} type="button" onClick={() => setZoom(!zoom)}>
      {zoom ? `Reduzir ${label}` : `Ampliar ${label}`}
    </button>
    <div tabIndex={zoom ? 0 : undefined} aria-label={`Visualização de ${label}`} role="region">
      <img src={src} alt={alt} onError={() => setFailed(true)} />
    </div>
  </div>
}
