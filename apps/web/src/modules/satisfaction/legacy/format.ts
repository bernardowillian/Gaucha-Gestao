const number = new Intl.NumberFormat('pt-BR')
const percent = new Intl.NumberFormat('pt-BR', {
  style: 'percent',
  maximumFractionDigits: 1,
})

export const formatNumber = (value: number) => number.format(value)
export const formatPercent = (value: number | null) =>
  value === null ? 'Sem dados' : percent.format(value / 100)

export const months = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
]

export function currentCompetence(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

export function periodLabel(date: string) {
  const [year, month] = date.split('-')
  return `${months[Number(month) - 1]} / ${year}`
}

export function quarterFor(competence: string) {
  return Math.ceil(Number(competence.split('-')[1]) / 3)
}

const localTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo',
})

export const formatTimestamp = (value: string | null) =>
  value ? localTime.format(new Date(value)) : 'Data não registrada'
