import { useEffect, useState } from 'react'
import { fetchPrivateObject } from '../../../core/auth/privateStorage'
import { EvidenceIncomplete, focusedEvidence } from '../evidence'
import { rpc } from '../api'
import { EvidenceCrop } from './EvidenceCrop'

async function original(id: string, signal: AbortSignal) {
  const key = id + '.pdf'
  const { allowed } = await rpc('sat05_progress', { p_bucket: 'satisfaction-originals', p_key: key }, signal)
  if (!allowed) throw new Error('Original indisponível.')
  const response = await fetchPrivateObject('satisfaction-originals', key, signal)
  if (!response.ok) throw new Error('Original indisponível.')
  return response.blob()
}

// A página é rasterizada no cliente e nunca enviada a um renderizador externo.
async function render(id: string, page: number, signal: AbortSignal) {
  const [blob, pdf, worker] = await Promise.all([
    original(id, signal),
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  signal.throwIfAborted()
  pdf.GlobalWorkerOptions.workerSrc = worker.default
  const task = pdf.getDocument({ data: await blob.arrayBuffer() })
  const stop = () => {
    void task.destroy()
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const sheet = await (await task.promise).getPage(page)
    const size = sheet.getViewport({ scale: 1 })
    const viewport = sheet.getViewport({ scale: Math.min(2, 3200 / Math.max(size.width, size.height)) })
    const canvas = document.createElement('canvas')
    canvas.width = viewport.width
    canvas.height = viewport.height
    await sheet.render({ canvas, viewport }).promise
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject())))
  } finally {
    signal.removeEventListener('abort', stop)
    await task.destroy()
  }
}

/** Página de origem da própria ficha, vinda da leitura autorizada que a tela já fez. */
export type CropSource = { research: string; document: string | null; page: number | null }

async function evidence(form: string, indicator: string, signal: AbortSignal, source?: CropSource) {
  let research = source?.research
  let document = source?.document
  let page = source?.page
  if (!research || !document || !page) {
    const f = await rpc('sat04_form', { p_form: form }, signal)
    research = f?.research_id
    document = f?.document_id
    page = f?.page_number
    if (!research || !document || !page) return
  }
  const [match] = await focusedEvidence(
    { p_research: research, p_document: document, p_page: page }, indicator, signal,
  )
  if (!match || match.kind === 'page') return
  const response = await fetchPrivateObject(match.object_key.endsWith('.jpg') ? 'satisfaction-history' : 'satisfaction-evidence', match.object_key, signal)
  if (!response.ok) throw new Error('Falha na consulta do recorte.')
  return response.blob()
}

export function useMedia(id: string, selector: number | string, source?: CropSource) {
  const [revision, setRevision] = useState(0)
  const origin = source ? [source.research, source.document, source.page].join('/') : ''
  const key = [id, selector, origin, revision].join('/')
  const [result, setResult] = useState<{ key: string; url?: string; failed?: boolean; incomplete?: boolean }>()
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    let url: string | undefined
    const load = typeof selector === 'number' ? render(id, selector, signal) : evidence(id, selector, signal, source)
    void load
      .then((blob) => {
        if (signal.aborted) return
        url = blob && URL.createObjectURL(blob)
        setResult({ key, url })
      })
      .catch((error) => {
        if (!signal.aborted) setResult({ key, failed: true, incomplete: error instanceof EvidenceIncomplete })
      })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
    // `key` resume id, seletor e origem: o objeto `source` muda a cada desenho sem mudar o recorte.
  }, [key])
  const retry = () => setRevision((n) => n + 1)
  return result?.key === key ? { ...result, retry } : undefined
}

export function PrivateCrop({ id, selector, alt, source }: {
  id: string; selector: string | number; alt: string; source?: CropSource
}) {
  const media = useMedia(id, selector, source)
  if (media?.failed) return <div role="alert">
    <p>{media.incomplete
      ? 'Busca do recorte incompleta. Tente novamente ou consulte a imagem original da página.'
      : 'Não foi possível consultar a imagem.'}</p>
    <button className="button button-secondary" type="button" onClick={media.retry}>Tentar novamente</button>
  </div>
  return media ? (
    <EvidenceCrop src={media.url ?? null} alt={alt} unavailable="Recorte indisponível." />
  ) : (
    <p role="status">Carregando imagem…</p>
  )
}

export function PdfLink({ id }: { id: string }) {
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  const [load, setLoad] = useState(false)
  useEffect(() => {
    if (!load) return
    const controller = new AbortController()
    let object: string | undefined
    void original(id, controller.signal)
      .then((blob) => {
        if (!controller.signal.aborted) setUrl((object = URL.createObjectURL(blob)))
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => {
      controller.abort()
      if (object) URL.revokeObjectURL(object)
    }
  }, [id, load])
  return url ? (
    <a className="button button-secondary" href={url} target="_blank" rel="noopener">
      Abrir PDF original
    </a>
  ) : (
    <button className="button button-secondary" disabled={load} onClick={() => setLoad(true)}>
      {failed ? 'PDF indisponível' : load ? 'Carregando…' : 'Visualizar PDF'}
    </button>
  )
}
