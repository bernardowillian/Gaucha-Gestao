import { createContext, useContext } from 'react'
import type { FormModel } from './model'

const codes = ['muito_satisfeito', 'satisfeito', 'razoavel', 'insatisfeito', 'muito_insatisfeito'] as const

export type VoteCode = (typeof codes)[number]
export type Scale = FormModel | 'mixed'

const agreement = ['Muito satisfeito', 'Satisfeito', 'Razoável', 'Insatisfeito', 'Muito insatisfeito']
// Colunas impressas no Modelo 02.
const quality = ['Ótimo', 'Bom', 'Regular', 'Ruim', 'Péssimo']
const names: Record<Scale, string[]> = {
  modelo_01: agreement,
  modelo_02: quality,
  mixed: agreement.map((name, index) => `${name} / ${quality[index]}`),
}

const byScale = Object.fromEntries(Object.entries(names).map(([scale, labels]) =>
  [scale, codes.map((code, index) => [code, labels[index]] as const)],
)) as Record<Scale, (readonly [VoteCode, string])[]>

export const voteOptions = (scale: Scale = 'modelo_01') => byScale[scale]
export const voteName = (code: string | null | undefined, scale: Scale = 'modelo_01') =>
  byScale[scale].find(([value]) => value === code)?.[1]

// Nomenclatura da pesquisa aberta. Os resultados de várias pesquisas derivam a sua dos dados.
export const ScaleContext = createContext<Scale>('modelo_01')
export const useVoteOptions = () => voteOptions(useContext(ScaleContext))
export function useVoteName() {
  const scale = useContext(ScaleContext)
  return (code: string | null | undefined) => voteName(code, scale)
}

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
