import { describe, expect, it } from 'vitest'
import { sliceFacePosition, voteDistribution } from '../apps/web/src/modules/satisfaction/voteDistribution'

const distribution = {
  muito_satisfeito: 12, satisfeito: 10, razoavel: 7, insatisfeito: 3, muito_insatisfeito: 0,
}

describe('distribuição por indicador', () => {
  it('mantém a ordem e os percentuais exatos dos cinco níveis, incluindo zero', () => {
    const levels = voteDistribution({ distribution, valid: 32 })
    expect(levels.map(level => level.code)).toEqual(Object.keys(distribution))
    expect(levels.map(level => level.percent)).toEqual([37.5, 31.25, 21.875, 9.375, 0])
    expect(levels.reduce((total, level) => total + (level.percent ?? 0), 0)).toBe(100)
  })

  it('preserva a ausência de percentual quando não há votos válidos', () => {
    const empty = { muito_satisfeito: 0, satisfeito: 0, razoavel: 0, insatisfeito: 0, muito_insatisfeito: 0 }
    expect(voteDistribution({ distribution: empty, valid: 0 }).map(level => level.percent))
      .toEqual([null, null, null, null, null])
  })
})

describe('carinhas nas fatias', () => {
  it('usa o centro angular e radial inclusive em fatias maiores que um semicírculo', () => {
    const face = sliceFacePosition(150, 150, 180, -90, 75, 125)
    expect(face?.size).toBe(30)
    expect(face?.x).toBeCloseTo(135 + 100 / Math.SQRT2)
    expect(face?.y).toBeCloseTo(135 - 100 / Math.SQRT2)
  })

  it('reduz ou omite a carinha conforme o espaço angular e radial', () => {
    const medium = sliceFacePosition(150, 150, 22, 5, 75, 125)
    expect(medium?.size).toBeGreaterThanOrEqual(15)
    expect(medium?.size).toBeLessThan(30)
    expect(sliceFacePosition(150, 150, 7, 5, 75, 125)).toBeNull()
    expect(sliceFacePosition(150, 150, 300, 30, 120, 125)).toBeNull()
    expect(sliceFacePosition(150, 150, 0, 0, 75, 125)).toBeNull()
  })
})
