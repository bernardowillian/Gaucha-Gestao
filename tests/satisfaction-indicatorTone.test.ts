import { expect, it } from 'vitest'
import { indicatorTone } from '../apps/web/src/modules/satisfaction/indicatorTone'

it.each([
  [null, 'empty'],
  [0, 'low'],
  [59.99, 'low'],
  [60, 'moderate'],
  [79.99, 'moderate'],
  [80, 'high'],
  [100, 'high'],
] as const)('define a faixa de %s como %s', (value, tone) => {
  expect(indicatorTone(value)).toBe(tone)
})
