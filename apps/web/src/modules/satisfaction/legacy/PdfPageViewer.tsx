import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMedia } from './PrivateMedia'
import { Expand, Minus, MoveHorizontal, Plus, RotateCcw, RotateCw, Scan, Shrink } from 'lucide-react'

type Mode = 'page' | 'width' | 'zoom'
const minZoom = 15
const maxZoom = 300

export function usePageView(initial: Mode = 'width') {
  const [mode, setMode] = useState<Mode>(initial)
  const [zoom, setZoom] = useState(100)
  const [turn, setTurn] = useState(0)
  return { mode, setMode, zoom, setZoom, turn, setTurn }
}
type View = ReturnType<typeof usePageView>

export function PdfPageViewer({ document, page, view, transcription = false }: {
  view?: View
  document: string; page: number; transcription?: boolean
}) {
  const media=useMedia(document,page)
  return media ? <PageImageViewer view={view} page={page} transcription={transcription} embeddedSource={media.url} /> : <p role="status">Carregando página…</p>
}

type PageImageProps = { view?: View; embeddedSource?: string } & (
  | { page: number; crop?: false; transcription?: boolean; sourceForTurn?: (turn: number) => string }
  | { crop: true; page?: never; transcription?: never; sourceForTurn?: never }
)

export function PageImageViewer({ view, page, crop = false, transcription = false, sourceForTurn, embeddedSource }: PageImageProps) {
  const initial = transcription || crop ? 'width' : 'page'
  const local = usePageView(initial)
  const { mode, setMode, zoom, setZoom, turn, setTurn } = view ?? local
  const [expanded, setExpanded] = useState(false)
  const [failed, setFailed] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const frame = useRef<HTMLDivElement>(null)
  const [aspect, setAspect] = useState(0)
  const src = sourceForTurn ? sourceForTurn(turn) : embeddedSource
  const rotated = !sourceForTurn && turn % 2 === 1
  const ratio = rotated ? 1 / aspect : aspect

  useLayoutEffect(() => {
    if (expanded) dialog.current?.showModal()
    else if (restoreFocus.current) {
      toggle.current?.focus({ preventScroll: true })
      restoreFocus.current = false
    }
  }, [expanded])
  useEffect(() => {
    frame.current?.scrollTo({ top: 0, left: 0 })
  }, [src, mode, expanded, turn])

  function magnify(change: number) {
    const area = frame.current
    const image = area?.querySelector('img')
    const imageRatio = sourceForTurn ? (image?.naturalWidth ?? 0) / (image?.naturalHeight || 1) : ratio
    const fit = area && imageRatio && area.clientWidth
      ? Math.min(100, 100 * area.clientHeight * imageRatio / area.clientWidth)
      : 100
    const current = mode === 'page' ? Math.round(fit) : 100
    const next = Math.max(minZoom, Math.min(maxZoom, (mode === 'zoom' ? zoom : current) + change))
    setZoom(next)
    setMode('zoom')
  }

  const compact = transcription && !expanded
  const heading = crop ? 'Recorte do comentário' : 'Página completa'
  const alt = crop ? 'Recorte original do comentário manuscrito' : `Página original ${page} do PDF`
  const buttons = [
    { label: 'Redefinir visualização', icon: RotateCcw, click: () => { setMode(initial); setZoom(100); setTurn(0) } },
    { label: 'Reduzir', icon: Minus, click: () => magnify(-25), disabled: mode === 'zoom' && zoom === minZoom },
    { label: 'Ampliar', icon: Plus, click: () => magnify(25), disabled: mode === 'zoom' && zoom === maxZoom },
    { label: 'Ajustar à largura', icon: MoveHorizontal, click: () => setMode('width'), pressed: mode === 'width' },
    { label: crop ? 'Ajustar à área' : 'Ajustar à página', icon: Scan, click: () => setMode('page'), pressed: mode === 'page' },
    { label: crop ? 'Girar recorte' : 'Girar página', icon: RotateCw, click: () => setTurn((turn + 1) % 4) },
    {
      label: expanded ? 'Fechar visualização ampliada' : 'Visualizar em tamanho ampliado',
      icon: expanded ? Shrink : Expand,
      ref: expanded ? undefined : toggle,
      click: () => { if (expanded) dialog.current?.close(); else setExpanded(true) },
    },
  ]
  const controls = <div className="form-actions pdf-controls" role="group" aria-label={crop ? 'Controles do recorte' : 'Controles da página'}>
    {buttons.map(({ label, icon: Icon, click, pressed, disabled, ref }) =>
      <button key={label} type="button" className="button button-secondary" ref={ref} onClick={click}
        aria-pressed={pressed} disabled={disabled} aria-label={compact ? label : undefined}
        title={compact ? label : undefined}>{compact ? <Icon size={16} aria-hidden="true" /> : label}</button>)}
  </div>
  const image = (
    <div ref={frame} className={`pdf-frame pdf-frame-${mode}${sourceForTurn ? '' : ' pdf-embedded'}`}
      tabIndex={0} role="region" aria-label={crop ? 'Imagem do recorte' : 'Imagem da página'}>
      {!src || failed === src ? <p role="status">{crop ? 'Recorte original indisponível para este comentário.' : 'Página original indisponível.'}</p> :
        sourceForTurn ? <img key={src} src={src} alt={alt} decoding="async"
          style={mode === 'zoom' ? { width: `${zoom}%` } : undefined} onError={() => setFailed(src)} /> :
          <div className="embedded-page" style={{
            '--page-ratio': ratio || 1, '--page-zoom': `${zoom}%`, '--page-turn': `${turn * 90}deg`,
            '--image-width': rotated ? `${100 * aspect}%` : '100%',
          } as CSSProperties}>
            <img src={src} alt={alt} decoding="async"
              onLoad={event => setAspect(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)}
              onError={() => setFailed(src)} />
          </div>}
    </div>
  )

  return <section className={transcription ? 'pdf-viewer comment-pdf-viewer' : 'pdf-viewer'} aria-label={crop ? heading : 'Página completa do PDF'}>
    {transcription ? <div className="pdf-viewer-heading">
      <h3>{heading}</h3>
      {!expanded && controls}
    </div> : <><h3>{heading}</h3>{!expanded && controls}</>}
    {expanded ? <dialog ref={dialog} className="pdf-dialog" aria-label={crop ? 'Recorte original ampliado' : 'Página original ampliada'}
      onClose={() => { restoreFocus.current = true; setExpanded(false) }}>{controls}{image}</dialog> : image}
  </section>
}
