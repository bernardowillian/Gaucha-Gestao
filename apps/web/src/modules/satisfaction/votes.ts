export const options = [
  ['muito_satisfeito', 'Muito satisfeito'],
  ['satisfeito', 'Satisfeito'],
  ['razoavel', 'Razoável'],
  ['insatisfeito', 'Insatisfeito'],
  ['muito_insatisfeito', 'Muito insatisfeito'],
] as const

export type VoteCode = (typeof options)[number][0]

export type Counts = {
  valid: number
  blank: number
  pending: number
  invalid: number
  excluded: number
  pending_percent: number | null
  satisfaction: number | null
  distribution: Record<VoteCode, number>
}

export const voteColors = {
  muito_satisfeito: 'var(--chart-very-positive)',
  satisfeito: 'var(--chart-positive)',
  razoavel: 'var(--chart-neutral)',
  insatisfeito: 'var(--chart-negative)',
  muito_insatisfeito: 'var(--chart-very-negative)',
}
