import { voteColors, type Counts, type VoteCode } from './api'
import { voteOptions, type Scale } from '../votes'

export function voteDistribution({ distribution, valid }: Pick<Counts, 'distribution' | 'valid'>, scale?: Scale) {
  return voteOptions(scale).map(([code, name]) => ({
    code, name, value: distribution[code], color: voteColors[code],
    percent: valid ? distribution[code] * 100 / valid : null,
  }))
}

export function faceInk(code: VoteCode) {
  return code === 'muito_insatisfeito' ? '#fff' : '#102920'
}

export function sliceFacePosition(cx: number, cy: number, startAngle: number, endAngle: number,
  innerRadius: number, outerRadius: number) {
  const radians = Math.PI / 180
  const radius = (innerRadius + outerRadius) / 2
  const halfAngle = Math.min(Math.abs(startAngle - endAngle) / 2, 90) * radians
  const boundary = Math.min(radius * Math.sin(halfAngle), (outerRadius - innerRadius) / 2)
  // O círculo que circunscreve o SVG precisa caber entre os quatro limites da fatia.
  const size = Math.min(30, Math.SQRT2 * (boundary - 2))
  if (size < 15) return null
  const midAngle = -(startAngle + endAngle) / 2 * radians
  return {
    x: cx + radius * Math.cos(midAngle) - size / 2,
    y: cy + radius * Math.sin(midAngle) - size / 2,
    size,
  }
}
