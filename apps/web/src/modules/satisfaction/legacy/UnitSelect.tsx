import { request, type Unit } from './api'
import { ErrorState, useResource } from './ui'

export const loadUnits = (signal: AbortSignal) => request<Unit[]>('/units', { signal })

export function UnitSelect({ value, onChange, activeOnly = false, validation }: {
  value: string; onChange: (value: string, name: string) => void; activeOnly?: boolean; validation?: string
}) {
  const units = useResource('units', loadUnits)
  return <>
    <label>Unidade
      <select aria-label="Unidade" required={activeOnly} value={value} name="unit_id" aria-invalid={validation ? true : undefined}
        aria-describedby={validation ? 'import-unit-error' : undefined}
        onChange={event => onChange(event.target.value, event.target.selectedOptions[0]?.text ?? '')}
        disabled={activeOnly && !units.data}>
        <option value="">{activeOnly ? 'Selecione uma unidade' : 'Todas as unidades'}</option>
        {units.data?.filter(unit => !activeOnly || unit.active).map(unit =>
          <option key={unit.id} value={unit.id}>{unit.name}{unit.active ? '' : ' (inativa)'}</option>)}
      </select>
      {validation && <small id="import-unit-error" className="field-error" role="alert">{validation}</small>}
    </label>
    {units.error && <ErrorState message={units.error} retry={units.reload} />}
  </>
}
