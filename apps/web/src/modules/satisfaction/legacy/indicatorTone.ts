const HIGH_SATISFACTION = 80
const MODERATE_SATISFACTION = 60

export function indicatorTone(satisfaction: number | null) {
  if (satisfaction === null) return 'empty'
  if (satisfaction >= HIGH_SATISFACTION) return 'high'
  if (satisfaction >= MODERATE_SATISFACTION) return 'moderate'
  return 'low'
}
