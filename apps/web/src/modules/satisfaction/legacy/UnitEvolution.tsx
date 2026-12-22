import { LineChart, Line, ResponsiveContainer, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts'
import type { CampaignSummary } from './campaign'
import { campaignHref } from './campaign'
import { formatNumber, formatPercent, periodLabel } from './format'
import { indicatorTone } from './indicatorTone'

const points = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1, signDisplay: 'exceptZero' })

export default function UnitEvolution({ items }: { items: CampaignSummary[] }) {
  const data = items.flatMap((item, index) => item.satisfaction === null ? [] : [{
    ...item,
    label: `${index + 1}. ${periodLabel(item.reference_date)}${item.provisional ? ' *' : ''}`,
    delta: index > 0 ? item.satisfaction - (items[index - 1].satisfaction ?? item.satisfaction) : null,
  }])
  return <section className="panel import-panel unit-evolution" aria-labelledby="evolution-title">
    <header className="panel-heading"><div><h2 id="evolution-title">Evolução da satisfação</h2>
      <p>Pesquisas concluídas com votos válidos, em ordem de referência.</p></div></header>
    {data.length < 2 ? <p className="notice">A evolução estará disponível quando houver pelo menos duas pesquisas concluídas com votos válidos.</p>
      : <div className="evolution-chart" aria-hidden="true">
        <ResponsiveContainer width="100%" height={260}>
          <LineChart data={data} margin={{ right: 24, top: 16 }}>
            <CartesianGrid vertical={false} stroke="var(--line)" />
            <XAxis dataKey="label" tick={{ fontSize: 11 }} minTickGap={24} />
            <YAxis domain={[0, 100]} width={48} tick={{ fontSize: 11 }} tickFormatter={formatPercent} />
            <Tooltip labelFormatter={(_, entries) => entries[0]?.payload.name ?? ''} formatter={value => [formatPercent(Number(value)), 'Satisfação']} />
            <Line type="linear" dataKey="satisfaction" stroke="var(--color-gaucha-green)" strokeWidth={3}
              isAnimationActive={false} dot={{ r: 5, fill: 'var(--color-gaucha-green)' }} />
          </LineChart>
        </ResponsiveContainer>
      </div>}
    {data.some(item => item.provisional) && <p className="quality-label">* Resultado provisório</p>}
    {!!data.length && <div className="evolution-table"><table>
      <caption className="sr-only">Resultados e variação em pontos percentuais</caption>
      <thead><tr><th scope="col">Pesquisa</th><th scope="col">Referência</th><th scope="col">Satisfação</th>
        <th scope="col">Votos válidos</th><th scope="col">Variação</th></tr></thead>
      <tbody>{data.map(item => <tr key={item.id}>
        <th scope="row"><a href={campaignHref(item.id)}>{item.name}</a>{item.provisional && <small>Resultado provisório</small>}</th>
        <td>{periodLabel(item.reference_date)}</td><td data-tone={indicatorTone(item.satisfaction)}>{formatPercent(item.satisfaction)}</td>
        <td>{formatNumber(item.valid)}</td><td>{item.delta === null ? '—' : `${points.format(item.delta)} p.p.`}</td>
      </tr>)}</tbody>
    </table></div>}
  </section>
}
