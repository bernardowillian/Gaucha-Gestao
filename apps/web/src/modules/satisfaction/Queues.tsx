import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Notice } from "../../shared/ui";
import { useAuth } from "../../core/auth/AuthProvider";
import { rpc, SatisfactionError, type Batch, type FormDetail, type Page, type Research } from "./api";
import { formatTimestamp } from "./format";
import { indicatorLabel, indicatorsFor, stateLabel } from "./model";
import { FinalizeBatch, FormReview, PageReview } from "./Review";
import { PageButtons, Result, useData } from "./shared";

type Scope = { research: Research; batches: Batch[] };

// As versões só crescem: uma leitura com alguma versão menor é anterior ao que já está na tela.
const older = (next: FormDetail & { recovery_version?: number }, previous: FormDetail & { recovery_version?: number }) =>
  next.comment_version < previous.comment_version || (next.recovery_version ?? 0) < (previous.recovery_version ?? 0)
  || next.answers.some(answer => answer.version < (previous.answers.find(row => row.indicator === answer.indicator)?.version ?? 0));
const newerForm = (previous: FormDetail | undefined, next: FormDetail) => previous && older(next, previous) ? previous : next;
type Forms = { list: FormDetail[]; next?: string };
function mergeForms(previous: Forms, next: Forms): Forms {
  const known = new Map(previous.list.map(form => [form.id, form]));
  return { ...next, list: next.list.map(form => newerForm(known.get(form.id), form)) };
}
const pageKey = (p: Page) => p.document_id + "." + p.page_number;
const newerPage = (previous: Page | undefined, next: Page) =>
  previous && next.recovery_version < previous.recovery_version ? previous : next;
function mergePages(previous: Page[], next: Page[]) {
  const known = new Map(previous.map(page => [pageKey(page), page]));
  return next.map(page => newerPage(known.get(pageKey(page)), page));
}

/** Mantém na fila o item em trabalho enquanto a URL não muda, ainda que ele saia do filtro. */
function useHeld() {
  const [params] = useSearchParams();
  const search = params.toString();
  const [held, setHeld] = useState<{ id: string; search: string }>();
  // Voltar depois ao mesmo endereço não retoma uma retenção antiga.
  useEffect(() => setHeld(previous => previous?.search === search ? previous : undefined), [search]);
  return {
    id: held?.search === search ? held.id : undefined,
    hold: (id: string) => setHeld({ id, search }),
    release: () => setHeld(undefined),
  };
}

/** Releitura do item salvo. A decisão já está confirmada; a falha aqui é informada sem desfazê-la. */
function useReread() {
  const { refresh } = useAuth();
  const [failed, setFailed] = useState(false);
  return {
    failed, clear: () => setFailed(false),
    run: (read: () => Promise<void>) => void read().catch(error => {
      if (error instanceof SatisfactionError && (error.kind === "session" || error.kind === "access")) refresh();
      setFailed(true);
    }),
  };
}

function Refresh({ busy, run }: { busy: boolean; run: () => void }) {
  return <button type="button" aria-disabled={busy} onClick={() => { if (!busy) run(); }}>
    {busy ? "Atualizando…" : "Atualizar fila"}</button>;
}

function Outdated() {
  return <Notice tone="warning">A decisão foi salva, mas não foi possível atualizar este item na fila. Use “Atualizar fila”.</Notice>;
}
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
  const held = useHeld();
  const reread = useReread();
  const selected = useRef("");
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
  }, 0, mergePages);
  function patch(updated: Page) {
    query.update(rows => rows.map(row => pageKey(row) === pageKey(updated) ? newerPage(row, updated) : row));
  }
  return <Result query={query} label="Consultando páginas…">{pages => {
    const docs = new Map(pages.map(p => [p.document_id,p.original_name]));
    const rows = pages.filter(p => pageKey(p) === held.id || (!get("document") || p.document_id === get("document")) &&
      (!recovery || p.status !== "recognized" || p.disposition || p.recovery_state === "recovered") &&
      (!recovery || get("all") || (!p.disposition && p.recovery_state !== "recovered")));
    const key = pageKey;
    const index = Math.max(0, rows.findIndex(p => key(p) === (held.id ?? get("item"))));
    const page = rows[index];
    selected.current = page ? key(page) : "";
    const move = (i: number) => change("item", key(rows[i]));
    function saved(next: boolean) {
      const target = page;
      held.release();
      // Uma resposta que chega depois de o operador trocar de folha não move a seleção.
      if (next && selected.current === key(target) && rows[index+1]) move(index+1);
      reload();
      reread.run(async () => {
        const [updated] = await rpc("sat06_pages", { p_research: research.id, p_document: target.document_id, p_page: target.page_number });
        if (updated) patch(updated);
        else query.update(all => all.filter(row => key(row) !== key(target)));
      });
    }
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
        <div className="actions"><Refresh busy={query.refreshing} run={() => {
          if (page) held.hold(key(page));
          reread.clear(); query.reload(); reload();
        }}/></div>
        {reread.failed && <Outdated/>}
      </section>
      {page && <PageReview key={key(page)} page={page} research={research} enabled={enabled}
        queue={{ saved, read: updated => { held.hold(key(page)); patch(updated); } }}/>}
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
  const held = useHeld();
  const reread = useReread();
  const selected = useRef("");
  const query = useData([research.id,batch,origin,cursor].join(":"), async signal => {
    const forms = await rpc("sat04_forms",{p_research:research.id,p_origin:origin || null,p_batch:batch || null,p_after:cursor ?? null},signal);
    const list: FormDetail[] = [];
    for (let i=0; i<forms.length && !signal.aborted; i+=4) {
      const group = await Promise.all(forms.slice(i,i+4).map(f => rpc("sat04_form",{p_form:f.id},signal)));
      for (const form of group) if (form && form.research_id === research.id) list.push(form);
    }
    return { list, next: forms.length === 100 ? forms[99].id : undefined };
  }, 0, mergeForms);
  function patch(id: string, apply: (form: FormDetail) => FormDetail) {
    query.update(data => ({ ...data, list: data.list.map(form => form.id === id ? apply(form) : form) }));
  }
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
      // Itens mantidos na tela fora do filtro não entram na contagem do filtro.
      let extra = 0;
      const items = list.flatMap(form => {
        if (get("page") && form.page_number !== Number(get("page"))) return [];
        const all = area === "manual" ? [""] : comments ? ["comment"] : form.answers.map(a => a.indicator);
        const fits = (target: string) => {
          if (area === "manual") return true;
          if (comments) return match(form.comment_state);
          const answer = form.answers.find(a => a.indicator === target)!;
          return (!get("reason") || form.answer_readings.some(r => r.indicator === target && r.reason_code === get("reason")))
            && match(answer.state) && (!get("indicator") || target === get("indicator"));
        };
        // A ordem do formulário é mantida também para o item retido.
        const targets = all.filter(target => fits(target) || form.id+"."+target === held.id && ++extra);
        return targets.map(target => ({form,target,id:form.id+"."+target}));
      });
      const index = Math.max(0,items.findIndex(item => item.id === (held.id ?? get("item"))));
      const item = items[index];
      selected.current = item?.id ?? "";
      function advance() {
        if (items[index+1]) change("item",items[index+1].id);
        else if (next) {setCursors([...cursors,next]); change("item","");}
      }
      function saved(confirmed: (form: FormDetail) => FormDetail, forward: boolean) {
        const {form, id} = item;
        held.release();
        patch(form.id, confirmed);
        // Uma resposta que chega depois de o operador trocar de item não move a seleção.
        if (forward && selected.current === id) {
          if (items[index+1]) held.hold(items[index+1].id);
          advance();
        }
        reread.run(async () => {
          const latest = await rpc("sat04_form",{p_form:form.id});
          if (latest) patch(form.id, previous => newerForm(previous, latest));
          else query.update(data => ({ ...data, list: data.list.filter(row => row.id !== form.id) }));
        });
      }
      return <>
        {area !== "manual" && <div className="actions">
          <span>{list.length} formulários nesta página</span>
          <span>{comments ? list.filter(f => f.comment_state === "pending").length : list.reduce((n,f) => n+f.answers.filter(a => a.state === "pending").length,0)} pendentes</span>
          <span>{items.length - extra} no filtro</span>
          <Refresh busy={query.refreshing} run={() => { if (item) held.hold(item.id); reread.clear(); query.reload(); }}/>
        </div>}
        {reread.failed && <Outdated/>}
        <PageButtons previous={cursor ? () => setCursors(cursors.slice(0,-1)) : undefined} next={next ? () => setCursors([...cursors,next]) : undefined}/>
        {item ? <div className="sat-work">
          <aside className="card sat-list" aria-label="Fila de trabalho"><strong>{index+1} de {items.length} nesta página</strong>
            {items.map(({id,form,target}) => <button key={id} aria-current={id === item.id} onClick={() => change("item",id)}>
              {target && target !== "comment" ? indicatorLabel(target) : stateLabel(form.comment_state ?? form.origin)} · {form.page_number ? "Folha "+form.page_number : formatTimestamp(form.created_at)}</button>)}</aside>
          <div><div className="actions"><button disabled={!index} onClick={() => change("item",items[index-1].id)}>Anterior</button>
            <button disabled={!items[index+1] && !next} onClick={advance}>Pular</button></div>
            <FormReview key={item.id} research={research} form={item.form} focus={item.target}
              queue={{ saved, read: latest => { held.hold(item.id); patch(latest.id, previous => newerForm(previous, latest)); } }}/>
          </div></div> : <p>Nenhuma ocorrência nesta página de formulários.</p>}
      </>;
    }}</Result>
  </section>;
}
