import { FormIdentification, type FormNumbering } from './FormIdentification'
import { batchLabel, voteColors, type BatchMetadata } from './api'
import { useVoteName, useVoteOptions } from '../votes'
import { reasonLabel } from '../model'
import { formatNumber, formatPercent } from './format'
import { indicatorTone } from './indicatorTone'
import { voteStates } from './Review'
import { RecoveryHistory, type RecoveryAttempt, type RecoveryEvent } from './PageRecovery'
import { VoteFace } from './VoteFace'

export type DocumentPages = { id: string; name: string; pages: number[] }
type Vote = {
  indicator: string; label: string; detected: string[] | null; automatic_option: string | null
  state: string; final_option: string | null; decision: 'manual' | 'multiple' | 'automatic' | null
  reason: string | null; confirmed?: string[] | null
}
export type Audit = {
  disposition: 'reference' | 'disregarded' | null
  page_status: 'queued' | 'recognized' | 'geometry' | 'failed' | null
  recovery_state?: string | null; recovery_eligible?: boolean; recovery_history?: RecoveryEvent[]; attempts?: RecoveryAttempt[]
  page_reason?: string | null
  algorithm_version?: string | null
  forms: { id: string; numbering: FormNumbering; published: boolean; comment?: string; votes: Vote[] }[]
  counts: { distribution: Record<string, number>; blank: number; pending: number; excluded: number; invalid: number; valid: number; satisfaction: number | null }
  total_fields: number; reviewable_pending: number
}
const decisionLabels = { manual: 'Revisão manual', multiple: 'Automática · múltiplas marcas', automatic: 'Automática' }

export function PageVotes({ data, reviewHref, recoveryHref }: { data: Audit; reviewHref?: string; recoveryHref?: string }) {
  const options = useVoteOptions()
  const optionLabel = useVoteName()
  const { counts } = data
  const publishedFields = counts.valid + counts.blank + counts.pending + counts.excluded + counts.invalid
  const others = [
    ['Em branco', counts.blank], ['Pendentes de revisão', counts.pending],
    ['Desconsiderados', counts.excluded], ['Inválidos', counts.invalid],
    ['Votos válidos', counts.valid], ['Total de campos', publishedFields],
  ] as const
  const notice = data.recovery_state === 'recovered' ? 'Recuperado manualmente após falha do OMR.'
    : data.disposition === 'reference' ? 'Folha de referência.'
    : data.disposition === 'disregarded' ? 'Página desconsiderada no lote.'
    : data.page_status === 'queued' ? 'Página aguardando processamento.'
    : data.page_status === 'geometry' || data.page_status === 'failed' ? 'A leitura da página não foi concluída.'
    : undefined

  return <section className="panel import-panel page-votes" aria-label="Votos da página">
    <h2>Votos da página</h2>
    {data.algorithm_version && <p className="muted">OMR · {data.algorithm_version}</p>}
    {notice && <p role="status">{notice} {data.recovery_state !== 'recovered' && data.page_reason && reasonLabel(data.page_reason)}</p>}
    <dl className="page-counts">
      {options.map(([code, label]) => <div key={code}>
        <dt><VoteFace code={code} className="vote-option-face" style={{ color: voteColors[code] }} />{label}</dt><dd>{formatNumber(counts.distribution[code])}</dd>
      </div>)}
      {others.map(([label, value]) => <div key={label}>
        <dt>{label}</dt><dd>{formatNumber(value)}</dd>
      </div>)}
      {counts.satisfaction !== null && <div><dt>Satisfação favorável</dt><dd data-tone={indicatorTone(counts.satisfaction)}>{formatPercent(counts.satisfaction)}</dd></div>}
    </dl>
    {publishedFields < data.total_fields && <p className="muted">
      Campos registrados nesta página fora do painel: {formatNumber(data.total_fields - publishedFields)}.
    </p>}
    {reviewHref && !!data.reviewable_pending && <a className="button button-secondary" href={reviewHref}>Revisar pendências desta página</a>}
    {recoveryHref && data.recovery_eligible && <a className="button button-secondary" href={recoveryHref}>
      {data.recovery_state === 'recovered' ? 'Consultar recuperação' : 'Recuperar página'}
    </a>}
    {!data.forms.length && <p className="muted">Nenhum formulário associado a esta página.</p>}
    {data.forms.map(form => <section key={form.id} aria-labelledby={`audit-form-${form.id}`}>
      <h3 id={`audit-form-${form.id}`}><FormIdentification id={form.id} numbering={form.numbering} /></h3>
      {!form.published && <p className="notice notice-demo">Formulário fora dos resultados publicados da pesquisa.</p>}
      <div className="page-vote-table" tabIndex={0} role="region" aria-label="Detalhamento dos votos do formulário">
        <table>
          <thead><tr><th scope="col">Critério</th><th scope="col">Leitura original</th>
            <th scope="col">Resposta contabilizada</th><th scope="col">Validação e origem</th></tr></thead>
          <tbody>{form.votes.map(vote => <tr key={vote.indicator}>
            <th scope="row">{vote.label}</th>
            <td>{vote.detected ? vote.detected.map(code => optionLabel(code)).join(', ') || 'Sem marca detectada' : 'Leitura indisponível'}
              {vote.automatic_option && <small>Sugestão · {optionLabel(vote.automatic_option)}</small>}</td>
            <td>{optionLabel(vote.final_option) ?? '—'}
              {!form.published && vote.final_option && <small>Fora dos resultados publicados</small>}</td>
            <td><span className={`status-pill audit-state-${vote.state}`}>{voteStates[vote.state]}</span>
              {vote.decision && <small>{decisionLabels[vote.decision]}</small>}
              {vote.confirmed?.length ? <small>Marcas confirmadas · {vote.confirmed.map(code => optionLabel(code)).join(', ')}</small> : null}
              {vote.reason && <small>{vote.reason}</small>}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {form.comment && <p><strong>Comentário</strong><br />{form.comment}</p>}
    </section>)}
    {(!!data.recovery_history?.length || !!data.attempts?.length) &&
      <RecoveryHistory history={data.recovery_history ?? []} attempts={data.attempts ?? []} />}
  </section>
}

export function PageAuditFilters({
  batches, batchId, documents, documentId, pages, pageNumber, onBatch, onDocument, onPage,
}: {
  batches: (BatchMetadata & { id: string })[]; batchId?: string
  documents: DocumentPages[]; documentId?: string; pages: number[]; pageNumber?: number
  onBatch: (id: string) => void; onDocument: (id: string) => void; onPage: (number: number) => void
}) {
  const position = pageNumber ? pages.indexOf(pageNumber) : 0
  return <div className="panel import-panel import-fields audit-filters" aria-label="Filtros da conferência">
      <label>Lote<select value={batchId ?? ''} disabled={!batches.length} onChange={event => onBatch(event.target.value)}>
        {!batches?.length && <option value="">Nenhum lote disponível</option>}
        {batches?.map(item => <option key={item.id} value={item.id}>{batchLabel(item)}</option>)}
      </select></label>
      <label>Arquivo PDF<select value={documentId ?? ''} disabled={!documents?.length}
        onChange={event => onDocument(event.target.value)}>
        {!documents?.length && <option value="">Nenhum PDF disponível</option>}
        {documents?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>Página<select value={pageNumber ?? ''} disabled={!pageNumber} onChange={event => onPage(Number(event.target.value))}>
        {!pageNumber && <option value="">Nenhuma página disponível</option>}
        {pages.map(value => <option key={value} value={value}>{value}</option>)}
      </select></label>
      <div className="form-actions audit-navigation">
        <button className="button button-secondary" disabled={position === 0}
          onClick={() => onPage(pages[position - 1])}>Página anterior</button>
        <button className="button button-secondary" disabled={position >= pages.length - 1}
          onClick={() => onPage(pages[position + 1])}>Próxima página</button>
      </div>
    </div>
}
