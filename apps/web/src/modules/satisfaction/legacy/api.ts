export { periodLabel } from './format'

export type Mode = 'local' | 'demo'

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

export type DashboardData = Counts & {
  mode: Mode
  campaigns: number
  batches: number
  surveys: number
  manual_surveys: number
  imported_surveys: number
  recovered_surveys: number
  pdf_quality?: {
    recognized: number; awaiting_recovery: number; rescan: number; disregarded: number; historical_errors: number
    expected_fields: number; automatic_fields: number; completed_fields: number
  } | null
  batches_incomplete: number
  batches_unconfirmed: number
  indicators: (Counts & { code: string; label: string })[]
}

export type Unit = { id: string; code: string; name: string; active: boolean }
export const voteColors = {
  muito_satisfeito: 'var(--chart-very-positive)',
  satisfeito: 'var(--chart-positive)',
  razoavel: 'var(--chart-neutral)',
  insatisfeito: 'var(--chart-negative)',
  muito_insatisfeito: 'var(--chart-very-negative)',
}

export const notificationsChanged = 'gaucha:notifications-changed'

export class RequestError extends Error {
  constructor(message: string, public readonly detail: unknown) { super(message) }
}

export type UploadStatus = { phase: 'sending'; percent: number | null }
  | { phase: 'validating'; counts: { validated: number; total: number } | null }

export type BatchMetadata = { number: number; name: string | null }
export type UploadReceipt = BatchMetadata & { id: string; pages: number }

export function batchLabel({ number, name }: BatchMetadata) {
  return `Lote ${number}${name ? ` — ${name}` : ""}`
}

export function errorMessage(error: unknown) {
  if (error instanceof TypeError) return 'Não foi possível conectar ao serviço local.'
  return error instanceof Error ? error.message : 'Ocorreu um erro inesperado.'
}


export type BatchHeader = BatchMetadata & {
  id: string; unit_id: string; unit: string
  campaign_id: string; competence: string; created_at: string | null; status: string; finalized_at: string | null
}

export const batchStatus: Record<string, string> = {
  queued: 'Na fila', processing: 'Processando', completed: 'Concluído',
  partial: 'Concluído com erros', failed: 'Falha no processamento',
  empty: 'Sem documentos', unknown: 'Processamento sem registro',
}

import { dispatch, unavailable } from './bridge'
export { uploadImport } from './ingress'
export type CommentImages = 'none' | 'crop' | 'page'
export async function downloadCampaignReport(...args: [string, boolean, boolean, boolean, CommentImages]) {
  if (args.length) unavailable()
}
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const result = await dispatch(path, init)
  if (init?.method && init.method !== 'GET') window.dispatchEvent(new Event(notificationsChanged))
  return result as T
}
