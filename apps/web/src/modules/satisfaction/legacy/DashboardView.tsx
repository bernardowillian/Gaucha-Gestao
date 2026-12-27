import { Suspense, useState, type ComponentType, type ReactNode } from 'react'
import {
  AlertCircle, ChartPie, ChefHat, ClipboardList, Clock, Eye, FileX2, ListChecks, Package, ScanLine,
  ShieldCheck, Shirt, Sparkles, Target, Thermometer, Users, Utensils, Wind, type LucideIcon,
} from 'lucide-react'
import type { DashboardData } from './api'
import { formatNumber, formatPercent } from './format'
import { DashboardHelp } from './DashboardHelp'
import { indicatorTone } from './indicatorTone'
import { VoteFace } from './VoteFace'
import { faceInk, voteDistribution } from './voteDistribution'
import { modelName, modelOfIndicator, scaleOf, type FormModel } from '../model'
import { voteOptions, type Scale } from '../votes'

const scaleFor = (data: DashboardData) => scaleOf(data.models ?? ['modelo_01'])
const favorableNames = (scale: Scale) => {
  const [[, first], [, second]] = voteOptions(scale)
  return [first, second] as const
}

function countLabel(count: number, singular: string, plural: string) {
  return `${formatNumber(count)} ${count === 1 ? singular : plural}`
}

function Metric({ label, value, detail, icon: Icon, primary = false, tone }: {
  label: string; value: string; detail: string; icon: LucideIcon; primary?: boolean
  tone?: ReturnType<typeof indicatorTone>
}) {
  return <article className={primary ? 'metric metric-primary' : 'metric'} data-tone={tone}>
    <div className="metric-title">
      <div className="icon-tile"><Icon size={18} aria-hidden="true" /></div>
      <h2>{label}</h2>
    </div>
    <strong className="metric-value">{value}</strong>
    <p>{detail}</p>
  </article>
}

function HelpCounts({ counts }: { counts: { value: number; label: string }[] }) {
  return <dl className="dashboard-help-counts">
    {counts.map(({ value, label }) => <div key={label}>
      <dt>{label}</dt><dd>{formatNumber(value)}</dd>
    </div>)}
  </dl>
}

function Satisfaction({ data }: { data: DashboardData }) {
  const { muito_satisfeito: verySatisfied, satisfeito: satisfied } = data.distribution
  const percent = formatPercent(data.satisfaction)
  const [first, second] = favorableNames(scaleFor(data))
  const counts = [
    { value: verySatisfied, label: first },
    { value: satisfied, label: second },
    { value: verySatisfied + satisfied, label: 'Total de avaliações favoráveis' },
    { value: data.valid, label: 'Total de votos válidos' },
  ]
  return <section className="panel metric-primary satisfaction-summary" aria-labelledby="satisfaction-title"
    data-tone={indicatorTone(data.satisfaction)}>
    <header className="satisfaction-header">
      <div className="metric-title">
        <div className="icon-tile"><Target size={18} aria-hidden="true" /></div>
        <h2 id="satisfaction-title">Satisfação geral</h2>
      </div>
      <DashboardHelp label="Como calculamos?" title="Como calculamos a satisfação?">
        <p>Consideramos favoráveis as avaliações {first} e {second}. O índice de satisfação
          corresponde à proporção dessas avaliações entre todos os votos válidos.</p>
        <HelpCounts counts={counts} />
        {data.valid === 0
          ? <p className="dashboard-help-equation">Não é possível calcular o índice sem votos válidos.</p>
          : <p className="dashboard-help-equation">
            ({formatNumber(verySatisfied)} + {formatNumber(satisfied)}) ÷ {formatNumber(data.valid)} × 100 = <strong>{percent}</strong>
          </p>}
        <p>Campos em branco, pendentes, inválidos e excluídos não entram no cálculo.</p>
      </DashboardHelp>
    </header>
    <div className="satisfaction-result">
      <strong className="satisfaction-value">{percent}</strong>
      <p>Percentual de avaliações favoráveis</p>
    </div>
  </section>
}

// Cada formulário tem todos os critérios do seu modelo; o total de um critério é o de formulários.
function sample(data: DashboardData) {
  const models = data.models ?? ['modelo_01']
  return models.map(model => {
    const rows = data.indicators.filter(item => models.length === 1 || modelOfIndicator(item.code) === model)
    const forms = models.length === 1 ? data.surveys
      : Math.max(0, ...rows.map(item => item.valid + item.blank + item.pending + item.invalid + item.excluded))
    return { model, criteria: rows.length, forms }
  })
}

function ResponseBase({ data }: { data: DashboardData }) {
  const groups = sample(data)
  const mixed = groups.length > 1
  const expected = groups.reduce((total, group) => total + group.forms * group.criteria, 0)
  const forms = groups.reduce((total, group) => total + group.forms, 0)
  const verySatisfied = data.distribution.muito_satisfeito
  const counts = [
    { value: data.valid, label: 'Votos válidos' },
    { value: data.blank, label: 'Campos em branco' },
    { value: data.pending, label: 'Pendências' },
    { value: data.invalid, label: 'Campos inválidos' },
    { value: data.excluded, label: 'Votos excluídos' },
  ]
  const recorded = counts.reduce((total, { value }) => total + value, 0)
  return <>
    <p>Cada cartão pode gerar até um voto por critério do seu modelo. Por isso, a quantidade de
      votos pode ser superior à quantidade de formulários respondidos.</p>
    {groups.map(group => <p className="dashboard-help-equation" key={group.model}>
      {mixed && `${modelName(group.model)}: `}
      {countLabel(group.forms, 'formulário', 'formulários')} × {countLabel(group.criteria, 'critério', 'critérios')} =
      {' '}<strong>{countLabel(group.forms * group.criteria, 'campo possível', 'campos possíveis')}</strong>
    </p>)}
    <HelpCounts counts={[
      ...counts,
      { value: recorded, label: 'Total de campos contabilizados' },
      { value: expected, label: 'Total de campos esperados' },
    ]} />
    <p className="dashboard-help-equation">
      {counts.map(({ value }) => formatNumber(value)).join(' + ')} = <strong>{formatNumber(recorded)}</strong>
    </p>
    {recorded === expected && forms === data.surveys
      ? <p>Os totais contabilizado e esperado coincidem.</p>
      : <p className="dashboard-help-discrepancy"><strong>Divergência na base.</strong> Foram contabilizados
        {' '}{formatNumber(recorded)} de {formatNumber(expected)} campos esperados.</p>}
    <p>“{favorableNames(scaleFor(data))[0]}” foi a opção em {countLabel(verySatisfied, 'voto individual', 'votos individuais')}.
      Esses votos correspondem a respostas por critério, sem equivalência direta com o número de pessoas ou formulários.</p>
    <p>Os percentuais do gráfico circular usam apenas os votos válidos como denominador.</p>
    <p className="dashboard-help-note">A conferência verifica a soma dos campos. A precisão do reconhecimento
      automático depende de conferência das marcações.</p>
  </>
}

type Chart = ComponentType<Parameters<typeof import('./DistributionChart').default>[0]>

function Distribution({ data, showHelp, chart: DistributionChart }: { data: DashboardData; showHelp: boolean; chart: Chart }) {
  const votes = voteDistribution(data, scaleFor(data))
  return <section className="panel chart-panel distribution-panel" aria-labelledby="distribution-title">
    <header className="panel-heading distribution-heading">
      <div><h2 id="distribution-title">Distribuição de respostas</h2><p>Votos válidos por opção de resposta.</p></div>
      {showHelp
        ? <DashboardHelp label="Entenda os dados" title="Entenda os dados da pesquisa">
            <ResponseBase data={data} />
          </DashboardHelp>
        : <ChartPie size={19} aria-hidden="true" />}
    </header>
    <div className="distribution">
      {data.valid === 0
        ? <div className="donut-empty"><ChartPie size={24} aria-hidden="true" /><strong>Sem votos válidos</strong></div>
        : <div className="donut">
            <Suspense fallback={null}><DistributionChart votes={votes} total={data.valid} /></Suspense>
            <div className="donut-total"><strong>{formatNumber(data.valid)}</strong><span>votos válidos</span></div>
          </div>}
      <div className="distribution-details">
        <ul className="chart-legend" aria-label="Distribuição por opção, quantidade e percentual dos votos válidos">
          {votes.map(item => <li key={item.code}>
            <VoteFace code={item.code} className="legend-face" color={faceInk(item.code)}
              style={{ background: item.color }} />
            <span>{item.name}</span><strong>{formatNumber(item.value)}<span className="sr-only"> votos</span></strong><span>{item.percent === null ? '—' : formatPercent(item.percent)}</span>
          </li>)}
        </ul>
      </div>
    </div>
  </section>
}

const indicatorAppearance: Record<string, { icon: LucideIcon; name?: string }> = {
  pratos_dia: { icon: Utensils, name: 'Pratos do dia' },
  apresentacao: { icon: Eye, name: 'Apresentação visual' },
  temperatura: { icon: Thermometer, name: 'Temperatura' },
  cheiro: { icon: Wind, name: 'Cheiro' },
  sabor: { icon: ChefHat, name: 'Sabor' },
  higiene_alimentos: { icon: ShieldCheck },
  atendimento: { icon: Users },
  higiene_utensilios: { icon: Sparkles },
  m02_variedade: { icon: Utensils },
  m02_pontualidade: { icon: Clock },
  m02_integridade: { icon: Package },
  m02_apresentacao: { icon: Eye },
  m02_temperatura: { icon: Thermometer },
  m02_sabor_aroma: { icon: ChefHat },
  m02_higiene_alimentos: { icon: ShieldCheck },
  m02_apresentacao_equipe: { icon: Shirt },
  m02_cordialidade: { icon: Users },
  m02_higiene_utensilios: { icon: Sparkles },
}

// Cada modelo tem critérios e nomenclatura próprios; não se misturam na mesma lista.
function byModel(data: DashboardData) {
  const models = data.models ?? ['modelo_01']
  return models.map(model => ({
    model, suffix: models.length > 1 ? ` · ${modelName(model)}` : '',
    indicators: data.indicators.filter(item => models.length === 1 || modelOfIndicator(item.code) === model),
  }))
}

type ModelGroup = { model: FormModel; suffix: string; indicators: DashboardData['indicators'] }

function IndicatorSummary({ model, suffix, indicators }: ModelGroup) {
  const [first, second] = favorableNames(model)
  const title = `indicator-summary-title${suffix && `-${model}`}`
  return <section aria-labelledby={title}>
    <header className="panel-heading indicator-summary-heading">
      <div><h2 id={title}>Satisfação favorável por critério{suffix}</h2>
        <p>Percentual de “{first}” e “{second}” entre os votos válidos de cada critério.</p></div>
    </header>
    <ul className="indicator-summary-grid">
      {indicators.map(({ code, label, satisfaction, valid, distribution }) => {
        const favorable = distribution.muito_satisfeito + distribution.satisfeito
        const { icon: Icon, name } = indicatorAppearance[code] ?? { icon: ListChecks }
        const percent = valid > 0 ? satisfaction : null
        return <li className="indicator-summary-card" data-tone={indicatorTone(percent)} key={code}>
          <div className="metric-title">
            <div className="icon-tile"><Icon size={18} aria-hidden="true" /></div>
            <h3>{name ?? label}</h3>
          </div>
          <strong className="indicator-summary-value">{formatPercent(percent)}</strong>
          <div className="indicator-summary-track" aria-hidden="true">
            {percent !== null && <span style={{ width: `${percent}%` }} />}
          </div>
          <p>{formatNumber(favorable)} de {countLabel(valid, 'voto válido', 'votos válidos')}</p>
        </li>
      })}
    </ul>
  </section>
}

function Indicators({ model, suffix, indicators: items }: ModelGroup) {
  const [sort, setSort] = useState('form')
  const title = `indicators-title${suffix && `-${model}`}`
  const indicators = sort === 'form' ? items : [...items].sort((a, b) =>
    (sort === 'highest' ? (b.satisfaction ?? -1) - (a.satisfaction ?? -1)
      : (a.satisfaction ?? 101) - (b.satisfaction ?? 101)))
  return <section className="panel chart-panel" aria-labelledby={title}>
    <header className="panel-heading">
      <div><h2 id={title}>Satisfação por indicador{suffix}</h2><p>Distribuição dos votos válidos por critério.</p></div>
      <select aria-label={`Ordem dos indicadores${suffix}`} value={sort} onChange={event => setSort(event.target.value)}>
        <option value="form">Ordem do formulário</option>
        <option value="highest">Maior satisfação</option>
        <option value="lowest">Menor satisfação</option>
      </select>
    </header>
    <ul className="indicator-list">
      {indicators.map(indicator => {
        const votes = voteDistribution(indicator, model)
        return <li key={indicator.code} className="indicator-row">
          <div className="indicator-label"><h3>{indicator.label}</h3>
            <strong data-tone={indicatorTone(indicator.satisfaction)} aria-label={`Satisfação: ${formatPercent(indicator.satisfaction)}`}>{formatPercent(indicator.satisfaction)}</strong>
          </div>
          <p>{countLabel(indicator.valid, 'voto válido', 'votos válidos')}</p>
          {indicator.valid > 0 && <div className="indicator-track" aria-hidden="true">
            {votes.filter(item => item.value > 0).map(item =>
              <div className="indicator-segment" key={item.code}
                title={`${item.name} · ${countLabel(item.value, 'voto', 'votos')} · ${formatPercent(item.percent)}`}
                style={{ flexBasis: `${item.percent}%`, background: item.color, color: faceInk(item.code) }}>
                <span>{formatPercent(item.percent)}</span>
              </div>)}
          </div>}
          <ul className="indicator-legend" aria-label="Distribuição do indicador">
            {votes.map(item => <li key={item.code}>
              <span className="legend-dot" style={{ background: item.color }} />
              <span>{item.name}: <strong>{formatNumber(item.value)}</strong>
                {' '}({item.percent === null ? '—' : formatPercent(item.percent)})</span>
            </li>)}
          </ul>
        </li>
      })}
    </ul>
  </section>
}

export function DashboardView({ data, fixedCampaign = false, consolidated = false, portable = false, chart, comments, quality, showWarnings = true, warningScope }: {
  data: DashboardData; fixedCampaign?: boolean; consolidated?: boolean; portable?: boolean; chart: Chart
  comments: ReactNode; quality?: ReactNode; showWarnings?: boolean; warningScope?: string
}) {
  const demo = data.mode === 'demo'
  const showSummary = fixedCampaign || consolidated
  const pdf = data.pdf_quality
  const progress = (fields: number) => pdf?.expected_fields
    ? `${formatNumber(fields)} de ${formatNumber(pdf.expected_fields)} (${formatPercent(100 * fields / pdf.expected_fields)})`
    : 'Sem campos esperados'
  const showPendingWarning = (portable || consolidated || fixedCampaign) && data.pending > 0
  return <>
    {showWarnings && (data.batches_incomplete > 0 || data.batches_unconfirmed > 0 || showPendingWarning) && <div className="notice notice-demo" role="status">
      <AlertCircle size={18} aria-hidden="true" /><span><strong>Resultados provisórios{warningScope ? ` ${warningScope}` : ''}.</strong> {[
        showPendingWarning && countLabel(data.pending, 'voto pendente', 'votos pendentes'),
        data.batches_incomplete > 0 && countLabel(data.batches_incomplete, 'lote incompleto ou em processamento', 'lotes incompletos ou em processamento'),
        data.batches_unconfirmed > 0 && countLabel(data.batches_unconfirmed, 'lote sem conferência final de digitalização', 'lotes sem conferência final de digitalização'),
      ].filter(Boolean).join(' · ')}.</span>
    </div>}
    {showWarnings && quality}
    {!fixedCampaign && pdf && (pdf.historical_errors > 0 || data.recovered_surveys > 0) && <dl className="panel import-counts" aria-label="Operação de páginas PDF">
      {Object.entries({
        'Reconhecidos pelo OMR': pdf.recognized, 'Recuperados manualmente': data.recovered_surveys,
        'PDF contabilizados': data.imported_surveys, 'Cadastros manuais avulsos': data.manual_surveys,
        'Aguardando recuperação': pdf.awaiting_recovery, 'Aguardando nova digitalização': pdf.rescan,
        'Páginas desconsideradas': pdf.disregarded, 'Páginas com falha do OMR': pdf.historical_errors,
        'Cobertura automática': progress(pdf.automatic_fields),
        'Completude operacional': progress(pdf.completed_fields),
      }).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>}
    {consolidated && <Satisfaction data={data} />}
    <div className="metric-grid" data-context={demo ? undefined : fixedCampaign ? 'campaign' : 'global'} aria-label="Resumo da amostra">
      {!showSummary && <Metric label="Satisfação geral" value={formatPercent(data.satisfaction)}
        detail="Entre os votos válidos" icon={Target} tone={indicatorTone(data.satisfaction)} />}
      <Metric label="Formulários respondidos" value={formatNumber(data.surveys)} detail={demo ? 'Formulários de exemplo'
          : !data.recovered_surveys ? `${countLabel(data.imported_surveys, 'importado', 'importados')} · ${countLabel(data.manual_surveys, 'manual', 'manuais')}`
          : `${countLabel(data.imported_surveys, 'de PDF', 'de PDF')} · ${countLabel(data.recovered_surveys ?? 0, 'recuperado', 'recuperados')} · ${countLabel(data.manual_surveys, 'manual avulso', 'manuais avulsos')}`}
        icon={ClipboardList} />
      <Metric label="Votos válidos" value={formatNumber(data.valid)} detail="Respostas contabilizadas" icon={ListChecks} />
      <Metric label="Em branco" value={formatNumber(data.blank)} detail="Campos sem resposta" icon={ScanLine} />
      <Metric label="Pendências" value={formatNumber(data.pending)}
        detail={data.pending_percent === null ? 'Sem campos na amostra' : `${formatPercent(data.pending_percent)} dos campos`} icon={AlertCircle} />
      <Metric label="Votos excluídos" value={formatNumber(data.excluded)} detail="Votos desconsiderados" icon={FileX2} />
      {!demo && !fixedCampaign && <Metric label="Pesquisas cadastradas" value={formatNumber(data.campaigns)}
        detail="Inclui pesquisas sem formulários" icon={ClipboardList} />}
      {!demo && <Metric label="Lotes importados" value={formatNumber(data.batches)}
        detail="Envios registrados no recorte" icon={FileX2} />}
    </div>
    <div className="dashboard-charts" id={portable ? 'indicadores' : undefined}>
      {fixedCampaign && <Satisfaction data={data} />}
      <Distribution data={data} showHelp={showSummary} chart={chart} />
      {showSummary && byModel(data).map(group => <IndicatorSummary key={group.model} {...group} />)}
      {byModel(data).map(group => <Indicators key={group.model} {...group} />)}
    </div>
    {comments}
    <section className="panel sample-note" aria-label="Amostra analisada">
      <div className="icon-tile"><ListChecks size={19} aria-hidden="true" /></div>
      <div><h2>Amostra analisada</h2>
        <p>{formatNumber(data.valid)} votos válidos · {formatNumber(data.blank + data.pending + data.invalid + data.excluded)} campos fora do índice · {formatNumber(data.invalid)} inválidos</p></div>
    </section>
  </>
}
