import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip, type PieLabelRenderProps } from 'recharts'
import { formatNumber, formatPercent } from './format'
import { faceInk, sliceFacePosition, type voteDistribution } from './voteDistribution'
import { VoteFace } from './VoteFace'

export default function DistributionChart({ votes, total }: {
  total: number
  votes: ReturnType<typeof voteDistribution>
}) {
  const slices = votes.filter(item => item.value > 0)
  function renderFace({ cx, cy, startAngle, endAngle, innerRadius, outerRadius, index }: PieLabelRenderProps) {
    const item = slices[index]
    if (!item || startAngle == null || endAngle == null || innerRadius == null || outerRadius == null) return null
    const face = sliceFacePosition(Number(cx), Number(cy), startAngle, endAngle, innerRadius, outerRadius)
    if (!face) return null
    return <VoteFace code={item.code} x={face.x} y={face.y} width={face.size} height={face.size}
      color={faceInk(item.code)} className="slice-face" />
  }

  return <ResponsiveContainer width="100%" height="100%">
    <PieChart accessibilityLayer={false}>
      <Pie data={slices} dataKey="value" innerRadius="58%" outerRadius="94%"
        stroke="none" labelLine={false} label={renderFace} isAnimationActive={false}>
        {slices.map(item => <Cell key={item.code} fill={item.color} />)}
      </Pie>
      <Tooltip formatter={value => `${formatNumber(Number(value))} votos · ${formatPercent(Number(value) * 100 / total)}`} />
    </PieChart>
  </ResponsiveContainer>
}
