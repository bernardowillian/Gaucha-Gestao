import { FormIdentification, type FormNumbering } from './FormIdentification'
import { type ReactNode, useCallback, useId, useRef, useState } from 'react'
import { MessageSquareQuote, X } from 'lucide-react'
import { batchLabel, periodLabel, request, type CommentImages } from './api'
import { formatNumber, formatTimestamp } from './format'
import { PageImageViewer, PdfPageViewer } from './PdfPageViewer'
import { EmptyState, ErrorState, useResource } from './ui'

type Original = {
  document_id: string; page: number; filename: string; batch_number: number; batch_name: string | null
}
type Comment = {
  survey_id: string; numbering?: FormNumbering; text: string; unit: string; campaign?: string; competence: string; registered_at: string | null
  batch_id?: string | null; original?: Original; evidence?: string
}
type Collection = { registered: number; pending: number; items: Comment[] }
type CommentPage = Collection & { more: boolean }

export type ExportComments = Collection & { included: boolean }

function OriginalComment({ item, renderImage }: {
  item: Comment; renderImage?: (item: Comment) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const title = useId()
  const original = item.original
  return <>
    <button ref={trigger} type="button" className="button button-secondary dashboard-help-trigger"
      aria-haspopup="dialog" onClick={() => { setOpen(true); ref.current?.showModal() }}>
      Ver original
    </button>
    <dialog ref={ref} className="pdf-dialog original-comment-dialog" aria-labelledby={title}
      onClose={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }) }}>
      <header className="dashboard-help-header">
        <h2 id={title}>Comentário original</h2>
        <button type="button" className="icon-button" aria-label="Fechar visualização"
          onClick={() => ref.current?.close()}><X size={20} aria-hidden="true" /></button>
      </header>
      {open && <>
        {renderImage?.(item) ?? <p>Original indisponível.</p>}
        <div className="original-comment-details">
          <FormIdentification id={item.survey_id} numbering={item.numbering} />
          <dl className="export-facts">
            <div><dt>Unidade</dt><dd>{item.unit}</dd></div>
            {item.campaign && <div><dt>Pesquisa</dt><dd>{item.campaign}</dd></div>}
            <div><dt>Período</dt><dd>{periodLabel(item.competence)}</dd></div>
            {item.registered_at && <div><dt>Data e hora do registro</dt>
              <dd><time dateTime={item.registered_at}>{formatTimestamp(item.registered_at)}</time></dd></div>}
            {original && <>
              <div><dt>Lote</dt><dd>{batchLabel({ number: original.batch_number, name: original.batch_name })}</dd></div>
              <div><dt>Arquivo PDF</dt><dd>{original.filename}</dd></div>
              <div><dt>Página</dt><dd>{formatNumber(original.page)}</dd></div>
            </>}
          </dl>
          <h3>Comentário transcrito</h3>
          <blockquote className="comment-text">{item.text}</blockquote>
        </div>
      </>}
    </dialog>
  </>
}

async function loadComments(query: string, signal: AbortSignal): Promise<Collection> {
  const params = new URLSearchParams(query)
  params.set('limit', '30')
  const items: Comment[] = []
  let page: CommentPage
  do {
    signal.throwIfAborted()
    params.set('offset', String(items.length))
    page = await request<CommentPage>(`/dashboard/comments?${params}`, { signal })
    if (page.more && page.items.length === 0) {
      throw new Error('Não foi possível carregar a coletânea completa de comentários.')
    }
    items.push(...page.items)
  } while (page.more)

  if (items.length !== page.registered || new Set(items.map(item => item.survey_id)).size !== items.length) {
    throw new Error('A coletânea de comentários mudou durante o carregamento. Tente novamente.')
  }
  return { registered: page.registered, pending: page.pending, items }
}

const searchable = (text: string) => text.toLocaleLowerCase('pt-BR').normalize('NFD').replace(/\p{Diacritic}/gu, '')

function filterComments<T extends { text: string }>(items: T[], search: string): T[] {
  if (!search.trim()) return items
  const terms = searchable(search.trim()).split(/\s+/)
  return items.filter(item => {
    const text = searchable(item.text)
    return terms.every(term => text.includes(term))
  })
}

function CommentSearch({ search, onChange }: { search: string; onChange: (value: string) => void }) {
  return <label className="comment-search">
    Buscar nos comentários
    <input type="search" placeholder="Buscar nos comentários..." value={search}
      onChange={event => onChange(event.target.value)} />
  </label>
}

function CommentCard({ item, renderImage }: { item: Comment; renderImage?: (item: Comment) => ReactNode }) {
  return <li className="dashboard-comment">
    <blockquote className="comment-text">{item.text}</blockquote>
    <OriginalComment item={item} renderImage={renderImage} />
  </li>
}

export function DashboardComments({ query, centralHref, campaignScoped, demo = false }: {
  query: string; centralHref?: string; campaignScoped: boolean; demo?: boolean
}) {
  const [search, setSearch] = useState('')
  const load = useCallback((signal: AbortSignal) => loadComments(query, signal), [query])
  const { data, error, reload } = useResource(query, load)
  const items = data ? filterComments(data.items, search) : []

  return <section className="panel chart-panel dashboard-comments" aria-labelledby="dashboard-comments-title">
    <header className="panel-heading">
      <div><h2 id="dashboard-comments-title">Comentários dos entrevistados</h2>
        {campaignScoped
          ? <p>Os comentários manuscritos foram transcritos manualmente para preservar o conteúdo.
              A redação pode variar em relação ao manuscrito.</p>
          : <p>Opiniões registradas nas pesquisas de satisfação.</p>}
        {demo && <p>Comentários sintéticos de demonstração.</p>}
      </div>
      {centralHref && <a className={campaignScoped ? 'button button-primary' : 'button button-secondary'} href={centralHref}>
        {campaignScoped ? 'Abrir comentários e originais' : 'Visualizar todos os comentários'}
      </a>}
    </header>
    {error && <ErrorState message={error} retry={reload} />}
    {!error && !data && <p className="loading" role="status">Carregando comentários…</p>}
    {data && <>
      <CommentTotals data={data} />
      {data.items.length > 0 && <CommentSearch search={search} onChange={setSearch} />}
      <p className="comment-display-count" role="status">{search.trim()
        ? `Exibindo ${formatNumber(items.length)} de ${formatNumber(data.items.length)} comentários.`
        : items.length > 1 ? `Exibindo todos os ${formatNumber(items.length)} comentários.`
          : `Exibindo ${items.length} ${items.length === 1 ? 'comentário' : 'comentários'}.`}</p>
      {items.length > 0
        ? <ul className="dashboard-comment-grid">{items.map(item => <CommentCard key={item.survey_id} item={item} renderImage={!demo
          ? ({ original }) => original && <PdfPageViewer document={original.document_id} page={original.page} /> : undefined} />)}</ul>
        : <EmptyState icon={MessageSquareQuote} title={search.trim()
          ? 'Nenhum comentário encontrado' : 'Nenhum comentário transcrito para esta seleção'} />}
    </>}
  </section>
}

function CommentTotals({ data }: { data: { registered: number; pending: number } }) {
  return <dl className="dashboard-comment-totals">
        <div><dt>Comentários registrados</dt><dd>{formatNumber(data.registered)}</dd></div>
        <div><dt>Aguardando transcrição</dt><dd>{formatNumber(data.pending)}</dd></div>
      </dl>
}

const imageDescription: Record<CommentImages, string> = {
  none: 'As imagens originais não acompanham esta exportação.',
  crop: 'Os recortes disponíveis podem ser ampliados.',
  page: 'As páginas originais disponíveis podem ser consultadas abaixo.',
}

export function PortableComments({ data, images, originalSource }: {
  data: ExportComments; images: CommentImages; originalSource: (document: string, page: number) => string | undefined
}) {
  const [search, setSearch] = useState('')
  const items = filterComments(data.items, search)

  function renderImage({ original, evidence }: Comment) {
    if (images === 'none') return <p>A imagem original não foi incluída nesta modalidade de exportação.</p>
    if (images === 'crop') return evidence
      ? <PageImageViewer crop embeddedSource={evidence} />
      : <p>Recorte original indisponível para este comentário.</p>
    return original
      ? <PageImageViewer page={original.page} embeddedSource={originalSource(original.document_id, original.page)} />
      : <p>Original indisponível. Este formulário não possui PDF associado.</p>
  }

  return <section id="comentarios" className="panel chart-panel dashboard-comments" aria-labelledby="dashboard-comments-title">
    <header className="panel-heading">
      <div><h2 id="dashboard-comments-title">Comentários dos entrevistados</h2>
        {data.included
          ? <p>Os comentários manuscritos foram transcritos manualmente. A redação pode variar em relação ao manuscrito.
            {' '}{imageDescription[images]}</p>
          : <p>Esta exportação apresenta somente as contagens de comentários.</p>}
      </div>
    </header>
    <CommentTotals data={data} />
    {data.items.length > 0 && <CommentSearch search={search} onChange={setSearch} />}
    {data.included && (items.length > 0
      ? <ul className="dashboard-comment-grid">{items.map(item =>
        <CommentCard key={item.survey_id} item={item} renderImage={renderImage} />)}</ul>
      : <EmptyState icon={MessageSquareQuote} title={search.trim()
        ? 'Nenhum comentário encontrado' : 'Nenhum comentário transcrito para esta pesquisa'} />)}
  </section>
}
