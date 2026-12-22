import { VoteOptions } from './VoteOptions'

export type ManualIndicator = { code: string; label: string }
export type ManualAnswerValues = Record<string, string | null>

export function ManualFields({ indicators, answers, onAnswer, comment, onComment, busy, prefix = '' }: {
  indicators: ManualIndicator[]; answers: ManualAnswerValues; onAnswer: (code: string, value: string | null) => void
  comment: string; onComment: (text: string) => void; busy: boolean; prefix?: string
}) {
  return <>
    <div className="manual-indicators">
      {indicators.map(indicator => <fieldset key={indicator.code} disabled={busy}>
        <legend>{indicator.label}</legend>
        <VoteOptions name={prefix + indicator.code} value={answers[indicator.code] ?? undefined}
          onChange={value => onAnswer(indicator.code, value)}>
          <label className="vote-option">
            <input type="radio" name={prefix + indicator.code} checked={!answers[indicator.code]}
              onChange={() => onAnswer(indicator.code, null)} /> Em branco
          </label>
        </VoteOptions>
      </fieldset>)}
    </div>
    <label>Comentário (opcional)<textarea value={comment} maxLength={8000} rows={3} disabled={busy}
      onChange={event => onComment(event.target.value)} /></label>
  </>
}
