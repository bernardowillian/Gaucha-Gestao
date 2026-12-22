import type { SVGProps } from 'react'
import type { VoteCode } from './votes'

const expressions: Record<VoteCode, string> = {
  muito_satisfeito: 'M6.5 13h11a5.5 5.5 0 0 1-11 0Z',
  satisfeito: 'M7.5 14c2.8 4 6.2 4 9 0',
  razoavel: 'M8.5 15.5h7',
  insatisfeito: 'M7.5 17c2.8-3 6.2-3 9 0',
  muito_insatisfeito: 'M6.5 18c2.8-5 8.2-5 11 0M6.5 7.5l3 1M17.5 7.5l-3 1',
}

export function VoteFace({ code, ...props }: SVGProps<SVGSVGElement> & { code: VoteCode }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" {...props}>
    <circle cx="12" cy="12" r="10.7" fill="none" stroke="currentColor" strokeWidth="1.5" />
    <circle cx="8.5" cy="10.5" r="1" fill="currentColor" />
    <circle cx="15.5" cy="10.5" r="1" fill="currentColor" />
    <path d={expressions[code]} fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}
