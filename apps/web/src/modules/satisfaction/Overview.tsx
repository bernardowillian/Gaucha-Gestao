import { useState } from "react";
import { PageFiles } from "./Review";
import { Link, useSearchParams } from "react-router-dom";
import { Badge, EmptyState, Metric, Notice, PageTitle, Table } from "../../shared/ui";
import { isUuid, listResearches, rpc, SAT_ROOT, type Dashboard, type Unit } from "./api";
import { formatNumber, formatPercent, formatTimestamp } from "./format";
import { indicatorTone } from "./indicatorTone";
import { indicators, summarize } from "./model";
import { PageButtons, Result, useData } from "./shared";
import { voteDistribution } from "./voteDistribution";
import type { Counts } from "./votes";

import { VoteFace } from "./VoteFace";

function Distribution({ counts }: { counts: Counts }) {
  return <ul className="sat-votes">
    {voteDistribution(counts).map(vote => <li key={vote.code}>
      <span className="sat-face"><VoteFace width={23} color={vote.color} code={vote.code}/>{vote.name}</span>
      {vote.percent === null ? <span aria-hidden="true">—</span> : <progress max={100} value={vote.percent} aria-label={vote.name} style={{ accentColor: vote.color }}/>}
      <span>{formatNumber(vote.value)} · {formatPercent(vote.percent)}</span>
    </li>)}
  </ul>;
}

function ring(counts: Counts) {
  if (!counts.valid) return "var(--color-border)";
  let end = 0;
  return "conic-gradient(" + voteDistribution(counts).map(v => {
    const start = end;
    end += v.percent ?? 0;
    return v.color + " " + start + "% " + end + "%";
  }).join(",") + ")";
}

function Summary({ data, indicator }: { data: Dashboard; indicator: string }) {
  const total = summarize(data.groups);
  const [order, setOrder] = useState("");
  const results = indicators.filter(([key]) => !indicator || key === indicator).map(([key,label]) => ({
    key, label, counts: summarize(data.groups.filter(group => group.indicator === key))
  }));
  if (order) results.sort((a,b) => {
    const x = a.counts.satisfaction, y = b.counts.satisfaction;
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return order === "asc" ? x-y : y-x;
  });
  return <div className="sat-stack">
    {data.provisional && <Notice tone="warning">Resultados provisórios. Há pendências na conferência, nas respostas ou nos comentários.</Notice>}
    <div className="sat-metrics sat-sample">
      <Metric label="Formulários publicados" value={formatNumber(data.forms)} hint={`${data.imported} digitalizados · ${data.manual} manuais · ${data.recovered} recuperados`}/>
      <Metric label="Respostas válidas" value={formatNumber(total.valid)}/>
      <Metric label="Em branco" value={total.blank}/><Metric label="Pendentes" value={total.pending}/>
      <Metric label="Excluídas" value={total.excluded} hint={total.invalid + " inválidas"}/>
      <Metric label="Lotes" value={data.batches} hint={data.batches_incomplete + " incompletos · " + data.batches_unconfirmed + " sem confirmação"}/>
    </div>
    {data.forms === 0 && <EmptyState title="Sem formulários publicados">Altere os filtros ou registre um formulário em uma pesquisa aberta.</EmptyState>}
    <div className="sat-score"><span>{indicator ? "Satisfação no indicador" : "Satisfação geral"}</span>
      <strong>{formatPercent(total.satisfaction)}</strong>Percentual de avaliações favoráveis</div>
    <section className="card sat-section" aria-label="Distribuição de votos">
      <h2>Distribuição de votos</h2>
      <div className="sat-chart"><div className="sat-ring" style={{ background: ring(total) }}><strong>{formatPercent(total.satisfaction)}</strong></div>
      <Distribution counts={total}/></div>
      <details><summary>Como calculamos a satisfação?</summary>Somamos os votos muito satisfeito e satisfeito e dividimos pelos votos válidos. Brancos, pendentes, inválidos e excluídos ficam fora do cálculo. Cada voto válido tem o mesmo peso.</details>
    </section>
    <section className="card sat-section"><h2>Resultados por indicador</h2>
      <label>Ordem dos indicadores<select value={order} onChange={e => setOrder(e.target.value)}>
        <option value="">Formulário</option><option value="asc">Menor satisfação primeiro</option><option value="desc">Maior satisfação primeiro</option>
      </select></label>
      {results.map(({key,label,counts}) => {
        return <details key={key}><summary><Badge tone={({ empty:"neutral", high:"success", moderate:"warning", low:"danger" } as const)[indicatorTone(counts.satisfaction)]}>{formatPercent(counts.satisfaction)}</Badge> {label} · {counts.valid} válidos
          <span className="sat-bar">{voteDistribution(counts).map(v => <span key={v.code} style={{width:(v.percent ?? 0)+"%",background:v.color}}/>)}</span></summary>
          <Distribution counts={counts}/><p>{counts.blank} em branco · {counts.pending} pendentes · {counts.invalid} inválidos · {counts.excluded} excluídos</p></details>;
      })}
    </section>
  </div>;
}

function CommentSource({ id }: {id:string}) {
  const query = useData(id, signal => rpc("sat04_form",{p_form:id},signal));
  return <Result query={query} label="Consultando origem…">{form => form?.document_id && form.page_number
    ? <PageFiles research={form.research_id} document={form.document_id} page={form.page_number} focus="comment"/>
    : <p>Sem original digitalizado disponível.</p>}</Result>;
}

export function Demo() {
  const data: Dashboard = {
    forms: 10, manual: 10, imported: 0, recovered: 0, batches: 0, batches_incomplete: 0,
    batches_unconfirmed: 0, comments_pending: 0, comments_registered: 0, comments: [], provisional: false,
    groups: indicators.flatMap(([indicator],i) => [
      {indicator, state:"valid", option:"muito_satisfeito",total:4},
      {indicator, state:"valid", option:"satisfeito",total:5-i%4},
      {indicator, state:"valid", option:"razoavel",total:1+i%4}
    ])
  };
  return <><Notice>Demonstração com dados sintéticos. Esta amostra não altera os resultados das unidades.</Notice>
    <Summary data={data} indicator=""/></>;
}

export function Overview({ units, commentsOnly = false, fixed }: { units: Unit[]; fixed?: string; commentsOnly?: boolean }) {
  const [source, setSource] = useState("");
  const [params, setParams] = useSearchParams();
  const unit = fixed ? units[0].id : params.get("unit") ?? "";
  const competence = fixed ? "" : params.get("month") ?? "";
  const research = fixed ?? params.get("research") ?? "";
  const batch = params.get("batch") ?? "";
  const origin = params.get("origin") ?? "";
  const indicator = params.get("indicator") ?? "";
  const offset = Math.max(0, Number(params.get("comments")) || 0);
  const unitValid = !unit || units.some(row => row.id === unit);
  const monthValid = !competence || /^\d{4}-(0[1-9]|1[0-2])$/.test(competence);
  const list = useData(`research:${unit}:${competence}`, signal => unitValid && monthValid
    ? listResearches({ p_unit: unit || null, p_competence: competence ? `${competence}-01` : null }, signal)
    : Promise.resolve([]));
  const researchValid = !research || (isUuid(research) && list.data?.some(row => row.id === research));
  const batchList = useData(`batches:${research}:${researchValid}`, async signal => {
    if (!research || !researchValid) return [];
    const rows = [];
    let after = 0;
    while (!signal.aborted) {
      const page = await rpc("sat06_batches", { p_research: research, p_after: after }, signal);
      rows.push(...page);
      if (page.length < 50) break;
      after = page[page.length - 1].number;
    }
    return rows;
  });
  const valid = unitValid && monthValid && researchValid && (!batch || batchList.data?.some(row => row.id === batch))
    && (!origin || origin === "manual" || origin === "imported")
    && (!indicator || indicators.some(([code]) => code === indicator))
    && Number.isSafeInteger(offset) && offset <= 2147483617;
  const data = useData(`dashboard:${params}:${valid}`, signal => valid
    ? rpc("sat04_dashboard", {
      p_unit: unit || null, p_competence: competence ? `${competence}-01` : null,
      p_research: research || null, p_batch: batch || null, p_origin: origin || null,
      p_indicator: indicator || null, p_comments_offset: offset,
    }, signal) : Promise.resolve(null), 15000);

  function change(name: string, value: string) {
    const next = new URLSearchParams(params);
    if (["unit", "month"].includes(name)) next.delete("research");
    if (["unit", "month", "research"].includes(name)) next.delete("batch");
    if (name === "batch" && value) next.delete("origin");
    if (name === "origin" && value === "manual") next.delete("batch");
    if (name !== "comments") next.delete("comments");
    if (value) next.set(name, value); else next.delete(name);
    setParams(next);
  }

  return <>
    {!fixed && <PageTitle title={commentsOnly ? "Comentários" : "Visão geral"} description={commentsOnly
      ? "Comentários transcritos nos formulários publicados."
      : "Resultados publicados, distribuição dos votos e situação da conferência."}/>}
    <div className="card sat-filters" aria-label="Filtros de satisfação">
      {!fixed && <><label>Unidade<select value={unit} onChange={e => change("unit", e.target.value)}>
        <option value="">Todas as autorizadas</option>
        {units.map(row => <option key={row.id} value={row.id}>{row.name}{row.active ? "" : " (inativa)"}</option>)}
      </select></label>
      <label>Competência<input type="month" value={competence} onChange={e => change("month", e.target.value)}/></label>
      <label>Pesquisa<select value={research} onChange={e => change("research", e.target.value)}>
        <option value="">Todas</option>
        {list.data?.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></label>
      </>}
      {fixed ? <label>Exibir resultados de<select value={origin === "manual" ? "manual" : batch} onChange={e => {
        const next = new URLSearchParams(params);
        next.delete("batch"); next.delete("origin"); next.delete("comments");
        if (e.target.value === "manual") next.set("origin","manual");
        else if (e.target.value) next.set("batch",e.target.value);
        setParams(next);
      }}><option value="">Pesquisa completa</option><option value="manual">Cadastros manuais</option>
        {batchList.data?.map(row => <option key={row.id} value={row.id}>Lote {row.number} · {row.name}</option>)}
      </select></label> : <><label>Lote<select disabled={!research} value={batch} onChange={e => change("batch", e.target.value)}>
        <option value="">Todos</option>
        {batchList.data?.map(row => <option key={row.id} value={row.id}>Lote {row.number}{row.name ? ` · ${row.name}` : ""}</option>)}
      </select></label>
      <label>Origem<select value={origin} onChange={e => change("origin", e.target.value)}>
        <option value="">Todas</option><option value="imported">Digitalizada</option><option value="manual">Manual</option>
      </select></label>
      </>}
      {!commentsOnly && <label>Indicador<select value={indicator} onChange={e => change("indicator", e.target.value)}>
        <option value="">Todos</option>
        {indicators.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
      </select></label>}
    </div>
    {list.error && <Notice error>Não foi possível carregar as pesquisas. <button onClick={list.reload}>Tentar novamente</button></Notice>}
    {batchList.error && <Notice error>Não foi possível carregar os lotes. <button onClick={batchList.reload}>Tentar novamente</button></Notice>}
    <Result query={data} label="Carregando resultados…">{result => result ? <>
      {!commentsOnly && <Summary data={result} indicator={indicator}/>}
      <section className="card sat-section">
        <h2>{commentsOnly ? "Comentários transcritos" : "Comentários publicados"}</h2>
        <p>{result.comments_registered} transcritos · {result.comments_pending} pendentes</p>
        {result.comments.length ? <Table headers={["Data da transcrição", "Comentário", "Formulário"]}>
          {result.comments.map(comment => <tr key={comment.form_id}>
            <td>{formatTimestamp(comment.first_transcribed_at)}</td>
            <td className="sat-text">{comment.text}</td>
            <td><Link to={`${SAT_ROOT}/forms/${comment.form_id}`}>Abrir formulário</Link>
            <button type="button" onClick={() => setSource(source === comment.form_id ? "" : comment.form_id)}>{source === comment.form_id ? "Ocultar origem" : "Ver origem"}</button>
            {source === comment.form_id && <CommentSource id={source}/>}</td>
          </tr>)}
        </Table> : <p className="muted">Nenhuma transcrição neste recorte.</p>}
        <PageButtons previous={offset > 0 ? () => change("comments", String(Math.max(0, offset - 30))) : undefined}
          next={result.comments.length === 30 ? () => change("comments", String(offset + 30)) : undefined}/>
      </section>
    </> : !list.loading && !batchList.loading && <EmptyState title="Filtros indisponíveis" actions={<button onClick={() => setParams({})}>Limpar filtros</button>}>
      Selecione uma pesquisa, unidade ou lote disponível.
    </EmptyState>}</Result>
  </>;
}
