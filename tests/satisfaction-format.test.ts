import { describe, expect, it } from 'vitest'
import { currentCompetence, formatNumber, formatPercent, formatTimestamp, periodLabel, quarterFor } from '../apps/web/src/modules/satisfaction/format'

describe('formatação do painel', () => {
  it('distingue ausência de dados de uma satisfação efetiva de zero', () => {
    expect(formatPercent(null)).toBe('Sem dados')
    expect(formatPercent(0)).toBe('0%')
  })

  it('exibe percentuais com decimal brasileiro e agrupa a contagem', () => {
    expect(formatPercent(85.67)).toBe('85,7%')
    expect(formatNumber(1520)).toBe('1.520')
  })
})

describe('competência e recebimento', () => {
  it('sugere o mês local e apresenta o período em português', () => {
    expect(currentCompetence(new Date(2026, 1, 2))).toBe('2026-02')
    expect(periodLabel('2026-12-01')).toBe('Dezembro / 2026')
  })

  it('deriva cada trimestre civil sem limitar a competência ao fim do trimestre', () => {
    expect(['01', '03', '04', '06', '07', '09', '10', '12'].map(month =>
      quarterFor(`2026-${month}`))).toEqual([1, 1, 2, 2, 3, 3, 4, 4])
  })

  it('converte UTC para o horário de Brasília e preserva datas ausentes', () => {
    expect(formatTimestamp('2026-12-01T01:59:00+00:00')).toMatch(/30\/11\/2026.*22:59/)
    expect(formatTimestamp(null)).toBe('Data não registrada')
  })
})
