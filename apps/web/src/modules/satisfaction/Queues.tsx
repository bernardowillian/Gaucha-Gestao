import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthProvider";
import { rpc, type Batch, type FormDetail, type Page, type Research } from "./api";
import { formatTimestamp } from "./format";
import { indicatorLabel, indicatorsFor, stateLabel } from "./model";
import { FinalizeBatch, FormReview, PageReview } from "./Review";
import { PageButtons, Result, useData } from "./shared";

type Scope = { research: Research; batches: Batch[] };
function useFilters() {
  const [params, set] = useSearchParams();
  function change(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (key !== "item") next.delete("item");
    if (key === "batch") next.delete("document");
    if (key === "batch" && value) next.delete("origin");
    if (key === "origin" && value === "manual") next.delete("batch");
    if (value) next.set(key, value); else next.delete(key);
    set(next, { replace: true });
  }
  return { get: (key: string) => params.get(key) ?? "", change };
}

function BatchFilter({ batches }: Pick<Scope,"batches">) {
  const {get, change} = useFilters();
  return <label>Lote<select value={get("batch")} onChange={e => change("batch",e.target.value)}>
    <option value="">Todos</option>{batches.map(b => <option key={b.id} value={b.id}>Lote {b.number} · {b.name}</option>)}
  </select></label>;
}

export function Sheets({ research, batches, recovery, enabled, reload }: Scope & { recovery: boolean; enabled: boolean; reload: () => void }) {
  const { can } = useAuth();
  const { get, change } = useFilters();
  const batch = batches.find(b => b.id === get("batch"));
  const query = useData(research.id + get("batch"), async signal => {
    const rows: Page[] = [];
    while (!signal.aborted) {
      const last = rows.at(-1);
      const part = await rpc("sat06_pages", { p_research: research.id, p_batch: batch?.id ?? null,
        p_after_document: last?.document_id ?? null, p_after_page: last?.page_number ?? null }, signal);
      rows.push(...part);
      if (part.length < 50) break;
    }
    return rows;
  });
  return <Result query={query} label="Consultando páginas…">{pages => {
    const docs = new Map(pages.map(p => [p.document_id,p.original_name]));
    const rows = pages.filter(p => (!get("document") || p.document_id === get("document")) &&
      (!recovery || p.status !== "recognized" || p.disposition || p.recovery_state === "recovered") &&
      (!recovery || get("all") || (!p.disposition && p.recovery_state !== "recovered")));
    const key = (p: Page) => p.document_id + "." + p.page_number;
    const index = Math.max(0, rows.findIndex(p => key(p) === get("item")));
    const page = rows[index];
    const move = (i: number) => change("item", key(rows[i]));
    return <>
      <section className="card sat-section"><h2>{recovery ? "Recuperação de páginas" : "Conferência por página"}</h2>
        <div className="sat-filters"><BatchFilter batches={batches}/>
          <label>Documento<select value={get("document")} onChange={e => change("document",e.target.value)}><option value="">Todos</option>
            {Array.from(docs,([id,name]) => <option key={id} value={id}>{name}</option>)}</select></label>
          {recovery && <label>Fila<select value={get("all")} onChange={e => change("all",e.target.value)}><option value="">Pendentes</option><option value="1">Incluir tratadas</option></select></label>}
          {page && <label>Folha<select value={key(page)} onChange={e => change("item",e.target.value)}>{rows.map(p =>
            <option key={key(p)} value={key(p)}>{p.original_name} · {p.page_number} · {stateLabel(p.disposition ?? p.recovery_state ?? p.status)}</option>)}</select></label>}
        </div>
        {batch && !recovery && <div className="actions">{batch.pages_found} páginas · {batch.errors} rejeitadas · {batch.disregarded} desconsideradas
          {batch.finalized_at ? " · Finalizado em " + formatTimestamp(batch.finalized_at) :
            <FinalizeBatch batch={batch} reload={reload} active={can("satisfaction.batch.finalize",{unit_id:research.unit_id})}/>}</div>}
        {page ? <div className="actions"><button disabled={!index} onClick={() => move(index-1)}>Folha anterior</button>{index+1} de {rows.length}
          <button disabled={index+1 === rows.length} onClick={() => move(index+1)}>Próxima folha</button></div> : <p>Nenhuma página neste recorte.</p>}
      </section>
      {page && <PageReview key={key(page)} page={page} research={research} enabled={enabled} reloaded={() => {query.reload(); reload();}}
        advance={() => { if (rows[index+1]) move(index+1); }}/>}
    </>;
  }}</Result>;
}

export function Queue({research,batches,area}: Scope & {area:"manual"|"comments"|"review"}) {
  const { get, change } = useFilters();
  const batch = area === "manual" ? "" : get("batch");
  const origin = area === "manual" ? "manual" : get("origin");
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const comments = area === "comments";
  const query = useData([research.id,batch,origin,cursor].join(":"), async signal => {
    const forms = await rpc("sat04_forms",{p_research:research.id,p_origin:origin || null,p_batch:batch || null,p_after:cursor ?? null},signal);
    const list: FormDetail[] = [];
    for (let i=0; i<forms.length && !signal.aborted; i+=4) {
      const group = await Promise.all(forms.slice(i,i+4).map(f => rpc("sat04_form",{p_form:f.id},signal)));
      for (const form of group) if (form && form.research_id === research.id) list.push(form);
    }
    return { list, next: forms.length === 100 ? forms[99].id : undefined };
  });
  return <section className="sat-stack"><h2>{comments ? "Comentários" : area === "manual" ? "Histórico de cadastros manuais" : "Revisão de votos"}</h2>
    {area !== "manual" && <div className="card sat-filters" onChange={() => setCursors([])}>
      <BatchFilter batches={batches}/>
      <label>Origem<select value={origin} onChange={e => change("origin",e.target.value)}><option value="">Todas</option><option value="manual">Manual</option><option value="imported">Digitalizada</option></select></label>
      <label>Página<input type="number" min={1} value={get("page")} onChange={e => change("page",e.target.value)}/></label>
      <label>Situação<select value={get("state")} onChange={e => change("state",e.target.value)}><option value="">Pendentes</option><option value="all">Todas</option>
        {(comments ? ["transcribed","dismissed","removed"] : ["valid","blank","invalid","excluded"]).map(s => <option key={s} value={s}>{stateLabel(s)}</option>)}</select></label>
      {!comments && <label>Motivo da leitura<select value={get("reason")} onChange={e => change("reason",e.target.value)}>
        <option value="">Todos</option>{Array.from(new Set(query.data?.list.flatMap(f => f.answer_readings.map(r => r.reason_code)))).map(reason => reason && <option key={reason}>{reason}</option>)}
      </select></label>}
      {!comments && <label>Indicador<select value={get("indicator")} onChange={e => change("indicator",e.target.value)}><option value="">Todos</option>
        {indicatorsFor(research.form_model).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select></label>}
    </div>}
    <Result query={query} label="Carregando fila…">{({list,next}) => {
      const match = (s: string | null) => get("state") === "all" || s === (get("state") || "pending");
      const items = list.flatMap(form => {
        if (get("page") && form.page_number !== Number(get("page"))) return [];
        const targets = area === "manual" ? [""] : comments ? match(form.comment_state) ? ["comment"] : [] :
          form.answers.filter(a => (!get("reason") || form.answer_readings.some(r => r.indicator === a.indicator && r.reason_code === get("reason"))) && match(a.state) && (!get("indicator") || a.indicator === get("indicator"))).map(a => a.indicator);
        return targets.map(target => ({form,target,id:form.id+"."+target}));
      });
      const index = Math.max(0,items.findIndex(item => item.id === get("item")));
      const item = items[index];
      function advance() {
        if (items[index+1]) change("item",items[index+1].id);
        else if (next) {setCursors([...cursors,next]); change("item","");}
      }
      return <>
        {area !== "manual" && <div className="actions">
          <span>{list.length} formulários nesta página</span>
          <span>{comments ? list.filter(f => f.comment_state === "pending").length : list.reduce((n,f) => n+f.answers.filter(a => a.state === "pending").length,0)} pendentes</span>
          <span>{items.length} no filtro</span>
        </div>}
        <PageButtons previous={cursor ? () => setCursors(cursors.slice(0,-1)) : undefined} next={next ? () => setCursors([...cursors,next]) : undefined}/>
        {item ? <div className="sat-work">
          <aside className="card sat-list" aria-label="Fila de trabalho"><strong>{index+1} de {items.length} nesta página</strong>
            {items.map(({id,form,target}) => <button key={id} aria-current={id === item.id} onClick={() => change("item",id)}>
              {target && target !== "comment" ? indicatorLabel(target) : stateLabel(form.comment_state ?? form.origin)} · {form.page_number ? "Folha "+form.page_number : formatTimestamp(form.created_at)}</button>)}</aside>
          <div><div className="actions"><button disabled={!index} onClick={() => change("item",items[index-1].id)}>Anterior</button>
            <button disabled={!items[index+1] && !next} onClick={advance}>Pular</button></div>
            <FormReview key={item.id} research={research} form={item.form} focus={item.target} reloaded={query.reload} advance={advance}/>
          </div></div> : <p>Nenhuma ocorrência nesta página de formulários.</p>}
      </>;
    }}</Result>
  </section>;
}
