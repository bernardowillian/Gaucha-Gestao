import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthProvider";
import { UnitCover } from "../../core/UnitIdentity";
import { useUnitCovers } from "../../core/unitCovers";
import { Badge, Metric, PageTitle } from "../../shared/ui";
import { listResearches, rpc, SAT_ROOT, type Research, type Unit, type Page } from "./api";
import { formatPercent, periodLabel } from "./format";
import { summarize } from "./model";
import { Demo, Overview } from "./Overview";
import { ResearchEditor } from "./Researches";
import { Missing, NavRow, Result, useData } from "./shared";

async function measure(row: Research, signal: AbortSignal) {
  const data = await rpc("sat04_dashboard", { p_research: row.id }, signal);
  const votes = summarize(data.groups);
  let pages = 0, batches = 0;
  if (data.batches) {
    let cursor = 0;
    while (!signal.aborted) {
      const list = await rpc("sat06_batches", { p_research: row.id, p_after: cursor }, signal);
      batches += list.filter(b => !b.is_empty && (b.incomplete || b.unconfirmed)).length;
      if (list.length < 50) break;
      cursor = list[49].number;
    }
    let document: string | null = null, page = 0;
    while (!signal.aborted) {
      const list: Page[] = await rpc("sat06_pages", { p_research: row.id, p_after_document: document, p_after_page: page || null }, signal);
      pages += list.filter(p => !p.disposition && p.recovery_state !== "recovered" && p.status !== "recognized").length;
      if (list.length < 50) break;
      document = list[49].document_id;
      page = list[49].page_number;
    }
  }
  return { ...row, votes, forms: data.forms, tasks: [batches, pages, votes.pending, data.comments_pending] };
}
type Row = Awaited<ReturnType<typeof measure>>;
const tasks = [["Lotes aguardando ação", "digitization"], ["Páginas para recuperar", "recovery"], ["Votos para revisar", "review"], ["Comentários para transcrever", "comments"]];
const path = (r: Row) => SAT_ROOT + "/researches/" + r.id;
const pending = (r: Row) => r.tasks.some(Boolean);
const latest = (rows: Row[]) => rows.find(r => r.closed_at && r.votes.valid);
const open = (rows: Row[]) => rows.filter(r => !r.closed_at).length;

function Pending({ rows }: { rows: Row[] }) {
  return <section className="card sat-section"><h2>Pendências operacionais</h2><div className="sat-grid">
    {tasks.map(([title, route], i) => {
      const count = rows.reduce((sum, r) => sum + r.tasks[i], 0);
      return count ? <details key={route} onKeyDown={e => { if (e.key === "Escape") { e.currentTarget.open = false; e.currentTarget.querySelector("summary")?.focus(); } }}><summary>{count} · {title}</summary>
        {rows.filter(r => r.tasks[i]).map(r => <p key={r.id}><Link to={path(r) + "/" + route}>{r.name} · {periodLabel(r.competence)} ({r.tasks[i]})</Link></p>)}
      </details> : <span key={route}>0 · {title}</span>;
    })}
  </div></section>;
}

function Evolution({ rows }: { rows: Row[] }) {
  const series = rows.filter(r => r.closed_at && r.votes.valid).reverse();
  return <section className="card sat-section"><h2>Evolução da satisfação</h2>
    {!series.length && <p>Não há pesquisas concluídas com votos válidos.</p>}
    {series.map((r, i) => {
      const value = r.votes.satisfaction ?? 0;
      const delta = value - (series[i-1]?.votes.satisfaction ?? value);
      return <div className="sat-trend" key={r.id}><Link to={path(r)}>{periodLabel(r.competence)} · {r.name}</Link>
        {series.length > 1 && <progress aria-label={r.name} value={value} max={100}/>}
        <strong>{formatPercent(value)}</strong><span>{r.votes.valid} válidos {i > 0 && ' · ' + delta.toLocaleString("pt-BR", { signDisplay: "always", maximumFractionDigits: 2 }) + ' p.p.'}</span></div>;
    })}
  </section>;
}

export function Registry({ units }: { units: Unit[] }) {
  const { unitId, tab = "resumo" } = useParams();
  const unit = units.find(u => u.id === unitId);
  const { can } = useAuth();
  const navigate = useNavigate();
  const [creating, create] = useState(false);
  const [demo, showDemo] = useState(false);
  const [expanded, expand] = useState(false);
  const [params, set] = useSearchParams();
  const get = (name: string) => params.get(name) ?? "";
  function change(name: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value); else next.delete(name);
    set(next, { replace: true });
  }
  const { covers, reportError } = useUnitCovers(unitId ? unit ? [unit.id] : [] : units.map(u => u.id));
  const query = useData(unitId ?? "all", async signal => {
    if (unitId && !unit) return [];
    const list = await listResearches({ p_unit: unitId ?? null }, signal);
    const rows: Row[] = [];
    for (let i = 0; i < list.length && !signal.aborted; i += 4)
      rows.push(...await Promise.all(list.slice(i, i+4).map(r => measure(r, signal))));
    return rows;
  });
  if (unitId && (!unit || !["resumo","pesquisas","evolucao"].includes(tab))) return <Missing to={SAT_ROOT}/>;
  const base = SAT_ROOT + "/units/" + unitId;
  const search = <label>Buscar por nome<input type="search" value={get("q")} onChange={e => change("q", e.target.value)}/></label>;
  const matches = (item: Unit | Research) => item.name.toLocaleLowerCase("pt-BR").includes(get("q").trim().toLocaleLowerCase("pt-BR"));
  return <Result query={query} label="Consolidando pesquisas…">{rows => {
    const last = latest(rows);
    const forms = rows.reduce((n,r) => n + r.forms, 0);
    const valid = rows.reduce((n,r) => n + r.votes.valid, 0);
    const positive = rows.reduce((n,r) => n + r.votes.distribution.satisfeito + r.votes.distribution.muito_satisfeito, 0);
    const metrics = <div className="sat-metrics">
      {unit ? <Metric label="Última satisfação" value={formatPercent(last?.votes.satisfaction ?? null)} hint={last?.name ?? "Sem conclusão com votos válidos"}/> :
        <><Metric label="Satisfação geral" value={formatPercent(valid ? positive * 100 / valid : null)} hint={valid + " votos válidos · inclui pesquisas abertas"}/>
        <Metric label="Unidades ativas" value={units.filter(u => u.active).length} hint={units.length + " autorizadas"}/></>}
      <Metric label="Pesquisas cadastradas" value={rows.length}/><Metric label="Em andamento" value={open(rows)}/>
      <Metric label="Formulários respondidos" value={forms} hint="Somente publicados"/>
    </div>;
    if (!unit) {
      const filtered = units.filter(matches);
      const byUnit = new Map(units.map(u => [u.id, rows.filter(r => r.unit_id === u.id)]));
      const filters: [string, string, Unit[]][] = [
        ["","Todas",filtered], ["active","Ativas",filtered.filter(u => u.active)],
        ["open","Em andamento",filtered.filter(u => open(byUnit.get(u.id) ?? []))],
        ["tasks","Com pendências",filtered.filter(u => byUnit.get(u.id)?.some(pending))],
        ["empty","Sem pesquisas",filtered.filter(u => !byUnit.get(u.id)?.length)],
        ["inactive","Inativas",filtered.filter(u => !u.active)]
      ];
      const visible = filters.find(([key]) => key === get("status"))?.[2] ?? filtered;
      return <>
        <PageTitle title="Pesquisa de Satisfação" description="Resultados e pendências das unidades autorizadas.">
          {(can("admin.unit.read") || can("admin.unit.manage")) && <Link className="button-link" to="/admin/units">Gerenciar unidades</Link>}
        </PageTitle>{metrics}<Pending rows={rows}/>
        <details className="card sat-disclosure" open={expanded} onToggle={e => expand(e.currentTarget.open)}><summary>Resultados consolidados</summary>{expanded && <Overview units={units}/>}</details>
        <button type="button" aria-expanded={demo} onClick={() => showDemo(!demo)}>{demo ? "Fechar demonstração" : "Ver demonstração"}</button>
        {demo && <Demo/>}
        <h2>Unidades</h2><div className="sat-filters">{search}<label>Situação<select value={get("status")} onChange={e => change("status", e.target.value)}>
          {filters.map(([key,label,list]) => <option key={key} value={key}>{label} ({list.length})</option>)}
        </select></label></div>
        {!visible.length && <p>Nenhuma unidade encontrada.</p>}
        <div className="sat-grid sat-directory">{visible.map(u => {
          const list = byUnit.get(u.id) ?? [], result = latest(list);
          return <Link className="card sat-tile" key={u.id} to={SAT_ROOT + "/units/" + u.id}>
            <UnitCover unit={u} cover={covers.get(u.id)} onCoverError={reportError}><span className="unit-cover-code">{u.code}</span><h3>{u.name}</h3></UnitCover>
            <div><Badge>{u.active ? "Ativa" : "Inativa"}</Badge><p>Última pesquisa concluída com votos válidos</p>
              <strong>{formatPercent(result?.votes.satisfaction ?? null)}</strong> · {result?.name ?? "Sem resultado concluído"}
              <p>{list.length} pesquisas · {open(list)} em andamento</p>{list.filter(pending).length} com pendências</div>
          </Link>;
        })}</div>
      </>;
    }
    const visible = tab === "resumo" ? [...rows.filter(r => !r.closed_at), ...rows.filter(r => r.closed_at).slice(0,3)] : rows.filter(r => matches(r) && r.competence.startsWith(get("period"))
      && (!get("state") || !!r.closed_at === (get("state") === "closed")) && (!get("task") || !!r.tasks[Number(get("task"))-1]));
    return <>
      <Link to={SAT_ROOT}>Unidades</Link>
      <UnitCover unit={unit} size="hero" cover={covers.get(unit.id)} onCoverError={reportError}>
        <span className="unit-cover-code">{unit.code} · {unit.active ? "Ativa" : "Inativa"}</span><h1>{unit.name}</h1>
      </UnitCover>{metrics}
      <NavRow label="Abas da unidade" links={[{to:base,text:"Resumo"},{to:base+"/pesquisas",text:"Pesquisas"},{to:base+"/evolucao",text:"Evolução"}]}/>
      {tab === "resumo" && <Pending rows={rows}/>}
      {tab === "evolucao" ? <Evolution rows={rows}/> : <>
        <div className="actions sat-heading"><h2>{tab === "resumo" ? "Pesquisas recentes" : "Pesquisas"}</h2>
          {tab === "resumo" && <Link to={base+"/pesquisas"}>Histórico completo</Link>}
          {unit.active && can("satisfaction.research.manage",{unit_id:unit.id}) && <button className="primary" onClick={() => create(true)}>Nova pesquisa</button>}</div>
        {tab === "pesquisas" && <div className="sat-filters">{search}
          <label>Competência<input type="month" value={get("period")} onChange={e => change("period",e.target.value)}/></label>
          <label>Situação<select value={get("state")} onChange={e => change("state",e.target.value)}><option value="">Todas</option><option value="open">Em andamento</option><option value="closed">Concluída</option></select></label>
          <label>Pendência<select value={get("task")} onChange={e => change("task",e.target.value)}><option value="">Todas</option>{tasks.map(([title],i) => <option value={i+1} key={title}>{title}</option>)}</select></label></div>}
        {!visible.length && <p>Nenhuma pesquisa encontrada.</p>}
        <div className="sat-grid sat-directory">{visible.map(r => <Link key={r.id} className="card sat-tile" to={path(r)} state={{ from: base + (tab === "resumo" ? "" : "/pesquisas") + "?" + params }}>
          <div><Badge>{r.closed_at ? "Concluída" : "Em andamento"}</Badge><h3>{r.name}</h3>{periodLabel(r.competence)}
          <p><strong>{formatPercent(r.votes.satisfaction)}</strong> · {r.forms} formulários · {r.votes.valid} válidos</p>{pending(r) && "Com pendências"}</div>
        </Link>)}</div>
        <p className="muted">Importação histórica, arquivamento, restauração e exclusão definitiva indisponíveis nesta etapa.</p>
        {creating && <ResearchEditor units={[unit]} close={() => create(false)} saved={id => navigate(SAT_ROOT+"/researches/"+id)}/>}
      </>}
    </>;
  }}</Result>;
}
