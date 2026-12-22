import { useCallback } from 'react'
import { request } from './api'
import type { Campaign } from './campaign'
import { ErrorState, useResource } from './ui'

export function CampaignSelect({ value, onChange, unit = '', month = '' }: {
  value: string; onChange: (value: string) => void; unit?: string; month?: string
}) {
  const params = new URLSearchParams({ summary: 'false' })
  if (unit) params.set('unit_id', unit)
  if (month) params.set('reference_date', `${month}-01`)
  const path = `/campaigns?${params}`
  const load = useCallback((signal: AbortSignal) => request<Campaign[]>(path, { signal }), [path])
  const campaigns = useResource(path, load)
  return <div>
    <label>Pesquisa<select value={value} onChange={event => onChange(event.target.value)}>
      <option value="">Todas as pesquisas</option>
      {value && !campaigns.data?.some(item => String(item.id) === value) &&
        <option value={value}>Pesquisa {value}</option>}
      {campaigns.data?.map(item => <option key={item.id} value={item.id}>
        {item.name}{unit ? '' : ` · ${item.unit}`}
      </option>)}
    </select></label>
    {campaigns.error && <ErrorState message={campaigns.error} retry={campaigns.reload} />}
  </div>
}
