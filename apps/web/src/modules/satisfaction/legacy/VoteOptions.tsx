import type { CSSProperties, ReactNode } from 'react'
import { voteColors } from './api'
import { useVoteOptions } from '../votes'
import { VoteFace } from './VoteFace'

export function VoteOptions({ name, value, onChange, children, marks }: {
  name: string; value?: string; marks?: string[]; onChange: (code: string) => void; children?: ReactNode
}) {
  const options = useVoteOptions()
  return <div className="vote-options">
    {options.map(([code, label]) => <label className="vote-option" key={code}
      style={{ '--vote-color': voteColors[code] } as CSSProperties}>
      <input type={marks ? 'checkbox' : 'radio'} name={name} checked={marks ? marks.includes(code) : value === code} onChange={() => onChange(code)} />
      <VoteFace code={code} className="vote-option-face" />
      <span>{label}</span>
    </label>)}
    {children}
  </div>
}
