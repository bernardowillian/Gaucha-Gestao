import { currentCompetence, months, quarterFor } from './format'

export function CompetenceSelect({ value, onChange, required = false, label = "Competência" }: {
  value: string; onChange: (value: string) => void; required?: boolean; label?: string
}) {
  const [year = '', month = ''] = value ? value.split('-') : []
  const [currentYear, currentMonth] = currentCompetence().split('-')
  const first = Math.max(Number(currentYear) + 5, Number(year))
  const last = Math.min(1900, Number(year || currentYear))
  const years = Array.from({ length: first - last + 1 }, (_, index) => first - index)
  return <fieldset className="competence-select">
    <legend>{label}{value && <small>{quarterFor(value)}º trimestre</small>}</legend>
    <div>
      <select aria-label="Mês" value={month} required={required} onChange={event =>
        onChange(event.target.value ? `${year || currentYear}-${event.target.value}` : '')}>
        <option value="">{required ? 'Mês' : 'Todos os meses'}</option>
        {months.map((name, index) => <option key={name} value={String(index + 1).padStart(2, '0')}>{name}</option>)}
      </select>
      <select aria-label="Ano" value={year} required={required} onChange={event =>
        onChange(event.target.value ? `${event.target.value}-${month || currentMonth}` : '')}>
        <option value="">{required ? 'Ano' : 'Todos os anos'}</option>
        {years.map(item => <option key={item} value={item}>{item}</option>)}
      </select>
    </div>
  </fieldset>
}
