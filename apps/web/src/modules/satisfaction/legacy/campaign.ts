import type { Summary } from './notifications'
import type { FormModel } from '../model'

export type Campaign = {
  version: number; id: string; name: string; unit: string; unit_id: string; unit_active: boolean
  reference_date: string; status: 'open' | 'closed'; created_at: string | null
  experimental?: boolean
  form_model?: FormModel
  updated_at: string; closed_at: string | null; migrated_at: string | null
}
export type CampaignSummary = Campaign & Summary & {
  surveys: number; batches: number; satisfaction: number | null
  valid: number; favorable: number; provisional: boolean; registered_comments: number
}

export const campaignStatus = { open: 'Em andamento', closed: 'Concluída' }
export const campaignTabs = [
  ['visao-geral', 'Visão geral'], ['importar', 'Importar PDFs'], ['recuperacao', 'Recuperação de páginas'],
  ['cadastro-manual', 'Cadastro manual'], ['revisao', 'Revisão de votos'], ['comentarios', 'Comentários'],
  ['relatorios', 'Relatórios e exportação'], ['conferencia', 'Conferência por página'],
] as const

export function campaignHref(id: string, tab: string = 'visao-geral', query?: URLSearchParams) {
  return `#pesquisas/${id}/${tab}${query?.size ? `?${query}` : ''}`
}

export function canAddEntries(campaign: Campaign) {
  return campaign.status === 'open' && campaign.unit_active
}
