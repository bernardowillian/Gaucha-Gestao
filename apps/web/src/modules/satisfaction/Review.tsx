import { evidenceLabel, focusedEvidence } from "./evidence";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthProvider";
import { fetchPrivateObject } from "../../core/auth/privateStorage";
import { Badge, Confirm, Drawer, EmptyState, Notice, Table } from "../../shared/ui";
import { errorText, focusEvidence, isUuid, rpc, SAT_ROOT, SatisfactionError, type Answer, type Batch, type Event,
  type FormDetail, type Page, type Research } from "./api";
import { formatTimestamp } from "./format";
import { indicatorLabel, indicatorsFor, modelDescription, reasonLabel, stateLabel } from "./model";
import { History, Missing, OperationError, PageButtons, Result, useData, useOperation } from "./shared";
import { VoteFace } from "./VoteFace";
import { useVoteName, useVoteOptions, voteColors, voteOptions } from "./votes";

const researchPath = (id: string) => `${SAT_ROOT}/researches/${id}`;
function links(research: string, page: Page) {
  return `${researchPath(research)}/pages/${page.document_id}/${page.page_number}`;
}

export function FinalizeBatch({ batch, active, reload }: { batch: Batch; active: boolean; reload: () => void }) {
  const [target, setTarget] = useState<Batch>();
  const [reason, setReason] = useState("");
  return <>
    {active && batch.status === "completed" && !batch.is_empty && !batch.finalized_at &&
      <button onClick={() => { setReason(""); setTarget(batch); }}>Finalizar conferência</button>}
    {target && <Confirm title={`Finalizar conferência do lote ${batch.number}`} tone="primary"
      description={target.incomplete ? "O lote tem pendências. Confirme a finalização e registre a justificativa." : "Confirme a finalização da conferência."}
      confirmDisabled={target.incomplete && !reason.trim()} formatError={errorText} onClose={() => setTarget(undefined)}
      onConfirm={async () => {
        await rpc("sat04_finalize_batch", { p_batch: target.id, p_version: target.version,
          p_confirm: target.incomplete, p_justification: reason || null });
        reload();
      }}>
      {target.incomplete && <label>Justificativa<textarea maxLength={500} value={reason} onChange={e => setReason(e.target.value)}/></label>}
      <button onClick={() => { setTarget(undefined); reload(); }}>Recarregar lote</button>
    </Confirm>}
  </>;
}

export function Review({ research, batches, reload }: { research: Research; batches: Batch[]; reload: () => void }) {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const batch = params.get("batch") ?? "";
  const mode = params.get("mode") === "pages" ? "pages" : "forms";
  const [origin, setOrigin] = useState("");
  const [formCursors, setFormCursors] = useState<string[]>([]);
  const [pageCursors, setPageCursors] = useState<Page[]>([]);
  const formAfter = formCursors.at(-1) ?? null;
  const pageAfter = pageCursors.at(-1);
  const valid = !batch || isUuid(batch);
  const forms = useData(`${research.id}:${batch}:${origin}:${formAfter}:${mode}`, signal =>
    mode === "forms" && valid ? rpc("sat04_forms", {
      p_research: research.id, p_batch: batch || null, p_origin: origin || null, p_after: formAfter,
    }, signal) : Promise.resolve([]));
  const pages = useData(`${research.id}:${batch}:${pageAfter?.document_id}:${pageAfter?.page_number}:${mode}`, signal =>
    mode === "pages" && valid ? rpc("sat06_pages", {
      p_research: research.id, p_batch: batch || null, p_after_document: pageAfter?.document_id ?? null,
      p_after_page: pageAfter?.page_number ?? null,
    }, signal) : Promise.resolve([]));
  const currentBatch = batches.find(row => row.id === batch);

  function filter(name: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value); else next.delete(name);
    setFormCursors([]);
    setPageCursors([]);
    setParams(next);
  }

  return <div className="sat-stack">
    <section className="card sat-section">
      <h2>Conferência do lote</h2>
      <div className="sat-filters">
        <label>Lote<select value={batch} onChange={e => filter("batch", e.target.value)}>
          <option value="">Todos</option>
          {batches.map(row => <option key={row.id} value={row.id}>Lote {row.number}</option>)}
        </select></label>
        <label>Exibir<select value={mode} onChange={e => filter("mode", e.target.value === "forms" ? "" : "pages")}>
          <option value="forms">Formulários</option><option value="pages">Páginas digitalizadas</option>
        </select></label>
        {mode === "forms" && <label>Origem<select value={origin} onChange={e => { setOrigin(e.target.value); setFormCursors([]); }}>
          <option value="">Todas</option><option value="imported">Digitalizada</option><option value="manual">Manual</option>
        </select></label>}
      </div>
      {currentBatch && <div className="actions">
        <Badge>{stateLabel(currentBatch.status)}</Badge>
        <span>{currentBatch.pages_found} páginas · {currentBatch.errors} rejeitadas · {currentBatch.disregarded} desconsideradas</span>
        <span>{currentBatch.finalized_at ? `Finalizado em ${formatTimestamp(currentBatch.finalized_at)}` : "Conferência em aberto"}</span>
        <FinalizeBatch batch={currentBatch} reload={reload} active={can("satisfaction.batch.finalize", { unit_id: research.unit_id })}/>
      </div>}
    </section>
    {mode === "forms" ? <Result query={forms} label="Carregando formulários…">{rows => <section className="card sat-section">
      <h2>Formulários</h2>
      {rows.length ? <Table headers={["Registro", "Origem", "Publicação", "Ação"]}>
        {rows.map(row => <tr key={row.id}><td>{formatTimestamp(row.created_at)}</td><td>{stateLabel(row.origin)}</td>
          <td><Badge>{row.published ? "Publicado" : "Pendente"}</Badge></td>
          <td><Link to={`${researchPath(research.id)}/forms/${row.id}${batch || origin ? `?${new URLSearchParams({ batch, origin })}` : ""}`}>Abrir formulário</Link></td>
        </tr>)}
      </Table> : <EmptyState title="Nenhum formulário">Consulte as páginas digitalizadas para localizar rejeições ou resultados ainda em processamento.</EmptyState>}
      <PageButtons previous={formCursors.length ? () => setFormCursors(formCursors.slice(0, -1)) : undefined}
        next={rows.length === 100 ? () => setFormCursors([...formCursors, rows[99].id]) : undefined}/>
    </section>}</Result> : <Result query={pages} label="Carregando páginas…">{rows => <section className="card sat-section">
      <h2>Páginas digitalizadas</h2>
      {rows.length ? <Table headers={["Documento", "Página", "Situação", "Ação"]}>
        {rows.map(row => <tr key={`${row.document_id}:${row.page_number}`}><td>{row.original_name}</td><td>{row.page_number}</td>
          <td><Badge>{stateLabel(row.disposition ?? row.recovery_state ?? row.status)}</Badge></td>
          <td><Link to={links(research.id, row)}>Abrir página</Link></td>
        </tr>)}
      </Table> : <EmptyState title="Nenhuma página">Páginas aparecem após o recebimento de um PDF neste lote.</EmptyState>}
      <PageButtons previous={pageCursors.length ? () => setPageCursors(pageCursors.slice(0, -1)) : undefined}
        next={rows.length === 50 ? () => setPageCursors([...pageCursors, rows[49]]) : undefined}/>
    </section>}</Result>}
  </div>;
}

function ObjectPreview({ bucket, objectKey, name, page, show = false }: {
  show?: boolean; page?: number; bucket: "satisfaction-evidence" | "satisfaction-history" | "satisfaction-originals"; objectKey: string; name: string;
}) {
  const [requested, setRequested] = useState(show);
  const [zoom, setZoom] = useState(false);
  const [preview, setPreview] = useState<{ url: string } | { error: true }>();
  const { refresh } = useAuth();
  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    let url: string | undefined;
    void (async () => {
      try {
        const response = await fetchPrivateObject(bucket, objectKey, controller.signal);
        const type = bucket === "satisfaction-history" ? "image/jpeg" : bucket === "satisfaction-evidence" ? "image/png" : "application/pdf";
        if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== type) {
          await response.body?.cancel();
          if (response.status === 401 || response.status === 403) refresh();
          throw new Error("Arquivo indisponível");
        }
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setPreview({ url });
      } catch {
        if (!controller.signal.aborted) setPreview({ error: true });
      }
    })();
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [bucket, objectKey, requested, refresh]);
  if (!requested) return <button type="button" onClick={() => { setPreview(undefined); setRequested(true); }}>{name}</button>;
  return <div className="sat-section">
    {!preview && <Notice>Carregando arquivo privado…</Notice>}
    {preview && "error" in preview && <Notice error>Arquivo indisponível para consulta.</Notice>}
    {preview && "url" in preview && (bucket !== "satisfaction-originals" ?
      <><button type="button" onClick={() => setZoom(!zoom)}>{zoom ? "Reduzir" : "Ampliar"}</button><div className="sat-crop"><img className="sat-preview" style={zoom ? {maxWidth:"none",width:"175%",maxHeight:"none"} : undefined} src={preview.url} alt={name}/></div></> :
      <><object className="sat-pdf" data={preview.url + "#page=" + (page ?? 1)} type="application/pdf" aria-label="Página original"/> <a className="button-link" href={preview.url + "#page=" + (page ?? 1)} target="_blank" rel="noopener noreferrer">Abrir PDF original em outra aba</a></>)}
    <div className="actions"><button type="button" onClick={() => setRequested(false)}>Fechar arquivo</button></div>
  </div>;
}

export function PageFiles({ research, document, page, focus }: { focus?: string; research: string; document: string; page: number }) {
  return <FileList key={JSON.stringify([research, document, page, focus])} {...{research, document, page, focus}}/>;
}

function FileList({ research, document, page, focus }: Parameters<typeof PageFiles>[0]) {
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const target = { p_research: research, p_document: document, p_page: page };
  const query = useData(`${document}:${page}:${cursor}`, signal => focus
    ? focusedEvidence(target, focus, signal)
    : rpc("sat06_evidence", { ...target, p_after: cursor ?? null }, signal), 12000);
  const custody = useData(`custody:${document}`, async signal => {
    const response = await rpc("sat05_progress", { p_bucket: "satisfaction-originals", p_key: `${document}.pdf` }, signal);
    return !!response.allowed;
  }, 12000);
  return <section className="card sat-section">
    <h2>Original e evidências</h2>
    <Result query={custody} label="Consultando custódia…">{available => available ?
      <div><ObjectPreview bucket="satisfaction-originals" objectKey={`${document}.pdf`} page={page} name="Consultar PDF original"/></div> :
      <p className="muted">Original indisponível para consulta.</p>}</Result>
    <Result query={query} label="Verificando evidências…">{items => {
      const matches = focus ? focusEvidence(items, focus) : [];
      const latest = matches[0];
      const visible = focus ? [...matches, ...items.filter(item => item.kind === "page")] : items;
      return <>
      {!visible.length && <p className="muted">{focus
        ? "Nenhum recorte ou imagem de página para esta consulta. Outras evidências, se houver, aparecem na página de origem."
        : "Nenhuma evidência disponível nesta página."}</p>}
      {focus && !latest && visible.length > 0 && <p>Recorte indisponível. Consulte a imagem da página.</p>}
      <div className="sat-fields">{visible.map(item => <ObjectPreview key={item.id} show={item.id === latest?.id}
        bucket={item.object_key.endsWith(".jpg") ? "satisfaction-history" : "satisfaction-evidence"} objectKey={item.object_key}
        name={`${item.kind === "answer" ? indicatorLabel(item.indicator ?? "") : item.kind === "comment" ? "Recorte do comentário" : item.kind === "page_comment" ? "Recorte do comentário na página" : evidenceLabel(item.kind)} · ${item.recorded_at ? formatTimestamp(item.recorded_at) : "Data original não registrada"}`}/>)}</div>
      {!focus && <PageButtons previous={cursors.length ? () => setCursors(cursors.slice(0, -1)) : undefined}
        next={items.length === 50 ? () => setCursors([...cursors, items[49].id]) : undefined}/>}
    </>;}}</Result>
  </section>;
}

function VoteSelect({ name, initial, states = ["blank"], label }: { name: string; initial?: string; states?: string[]; label: string }) {
  const [value, setValue] = useState(initial ?? "");
  const options = useVoteOptions();
  return <div className="sat-choice"><label>{label}<select name={name} value={value} onChange={e => setValue(e.target.value)} required>
    <option value="" disabled>Selecione</option>
    {options.map(([code, text]) => <option key={code} value={code}>{text}</option>)}
    {states.map(state => <option key={state} value={state}>{stateLabel(state)}</option>)}
  </select></label><div className="actions">{options.map(([code,text]) => <button type="button" key={code} aria-pressed={value === code} title={text} aria-label={text} onClick={() => setValue(code)}><VoteFace width={24} code={code}/></button>)}</div></div>;
}

function vote(value: string) {
  // Só o código interessa aqui; a nomenclatura não muda o voto.
  const option = voteOptions().find(([code]) => code === value)?.[0];
  return { state: option ? "valid" : value, option: option ?? null };
}

function DecisionEditor({ title, close, saved, children, save, revalidate, inline }: { inline?: boolean;
  title: string; close: () => void; saved: (next: boolean) => void; children: React.ReactNode;
  save: (draft: FormData) => Promise<unknown>; revalidate: () => Promise<string>;
}) {
  const op = useOperation();
  const [conflict, setConflict] = useState(false);
  const [current, setCurrent] = useState("");
  const editor = <form onKeyDown={event => {
      if (event.ctrlKey && event.key === "Enter" && !conflict && !op.busy) {
        event.preventDefault();
        event.currentTarget.querySelector<HTMLButtonElement>('button[value="next"]')?.click();
      }
    }} onSubmit={event => {
      event.preventDefault();
      const next = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "next";
      const draft = new FormData(event.currentTarget);
      void op.run(async () => {
        try { await save(draft); } catch (error) {
          if (error instanceof SatisfactionError && error.kind === "conflict") setConflict(true);
          throw error;
        }
        saved(next);
      });
    }}>
      <fieldset disabled={op.busy} className="sat-answers">
        {children}
        {current && <Notice tone="warning">{current} Confira o rascunho antes de salvar.</Notice>}
        <OperationError error={op.error} reload={conflict ? () => void op.run(async () => {
          setCurrent(await revalidate());
          setConflict(false);
        }) : undefined}/>
        <div className="actions">
          <button type="button" onClick={close}>Cancelar</button>
          <button className="primary" type="submit" disabled={conflict}>Salvar</button>
          <button type="submit" value="next" title="Ctrl + Enter" disabled={conflict}>Salvar e próximo</button>
        </div>
      </fieldset>
    </form>;
  return inline ? <section className="card sat-section" aria-label={title}><h3>{title}</h3>{editor}</section>
    : <Drawer label={title} onClose={() => { if (!op.busy) close(); }}>{editor}</Drawer>;
}

export function Manual({ research }: { research: Research }) {
  const { can } = useAuth();
  const op = useOperation();
  const navigate = useNavigate();
  const root = researchPath(research.id);
  const scope = { unit_id: research.unit_id };
  const options = useVoteOptions();
  const indicators = indicatorsFor(research.form_model);
  if (research.closed_at || !can("satisfaction.form.create", scope)) return <Missing to={root}/>;
  return <section className="card sat-section">
    <h2>Cadastro manual</h2><p>{modelDescription(research.form_model)}. Registre um formulário por vez. Mantenha em branco os indicadores sem resposta.</p>
    <form onSubmit={event => {
      event.preventDefault();
      const draft = new FormData(event.currentTarget);
      void op.run(async () => {
        const inputs = Object.fromEntries(indicators.map(([code]) => [code, vote(String(draft.get(code))).option]));
        const id = await rpc("sat04_create_manual", { p_research: research.id, p_answers: inputs,
          p_comment: can("satisfaction.comment.review", scope) ? draft.get("comment") || null : null });
        navigate(`${root}/forms/${id}`);
      });
    }}>
      <fieldset className="sat-answers" disabled={op.busy}>
        {indicators.map(([code,label]) => <fieldset key={code} className="sat-manual">
          <legend>{label}</legend>
          <div>{options.map(([value,text]) => <label key={value}>
            <input type="radio" name={code} value={value}/><VoteFace width={20} color={voteColors[value]} code={value}/>{text}
          </label>)}<label><input type="radio" name={code} defaultChecked value="blank"/>Em branco</label></div>
        </fieldset>)}
        {can("satisfaction.comment.review", scope) && <label>Comentário opcional<textarea name="comment" maxLength={8000}/></label>}
        <OperationError error={op.error}/>
        <div className="actions"><button className="primary" type="submit">{op.busy ? "Registrando…" : "Registrar formulário"}</button>
          <Link className="button-link" to={`${root}/review`}>Consultar formulários</Link></div>
      </fieldset>
    </form>
  </section>;
}

function VersionHistory({ load }: { load: (cursor: number, signal: AbortSignal) => Promise<Event[]> }) {
  const [cursors, setCursors] = useState([0]);
  const cursor = cursors[cursors.length - 1];
  const query = useData(String(cursor), signal => load(cursor, signal));
  return <Result query={query} label="Carregando histórico…">{events => <>
    <History events={events}/>
    <PageButtons previous={cursors.length > 1 ? () => setCursors(cursors.slice(0, -1)) : undefined}
      next={events.length === 50 ? () => setCursors([...cursors, events[49].version]) : undefined}/>
  </>}</Result>;
}

/** Fila de trabalho: aplica a decisão confirmada sem recarregar os demais itens. */
export type FormQueue = {
  saved: (change: (form: FormDetail) => FormDetail, next: boolean) => void;
  read: (form: FormDetail) => void;
};

export function FormReview({ form, research, reloaded, queue, focus }: { queue?: FormQueue; focus?: string; form: FormDetail; research: Research; reloaded?: () => void }) {
  const { can } = useAuth();
  const voteLabel = useVoteName();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [editing, setEditing] = useState<string | undefined>(focus || undefined);
  const [notice, setNotice] = useState("");
  const expected = useRef(focus === "comment" ? form.comment_version : form.answers.find(a => a.indicator === focus)?.version ?? 0);
  const after = useOperation();
  const confirmed = useRef((current: FormDetail) => current);
  const scope = { unit_id: research.unit_id };
  const root = researchPath(research.id);
  const answer = form.answers.find(row => row.indicator === editing);
  const canComment = form.published && can("satisfaction.comment.review", scope);
  const canAnswer = form.published && can("satisfaction.answer.review", scope);
  function open(target: string, version: number) {
    expected.current = version;
    setEditing(target);
    setNotice("");
  }

  function saved(next: boolean) {
    // Ao avançar, o editor não é fechado antes da troca: o painel da folha inteira não chega a montar.
    if (queue) { if (!next) setEditing(undefined); queue.saved(confirmed.current, next); return; }
    setEditing(undefined);
    if (!next) { reloaded?.(); return; }
    void after.run(async () => {
      try {
        const batch = params.get("batch") ?? "";
        const origin = params.get("origin");
        const rows = await rpc("sat04_forms", { p_research: research.id, p_after: form.id,
          p_batch: isUuid(batch) ? batch : null, p_origin: origin === "manual" || origin === "imported" ? origin : null });
        if (rows[0]) { navigate(`${root}/forms/${rows[0].id}?${params}`); return; }
        setNotice("Registro salvo. Você chegou ao último formulário do recorte.");
      } finally { reloaded?.(); }
    });
  }

  async function reloadVersion() {
    const latest = await rpc("sat04_form", { p_form: form.id });
    if (!latest?.published) throw new SatisfactionError("Formulário indisponível para revisão.", "access");
    queue?.read(latest);
    const current = latest.answers.find(row => row.indicator === editing);
    expected.current = editing === "comment" ? latest.comment_version : current?.version ?? expected.current;
    return editing === "comment" ? `Comentário vigente · ${stateLabel(latest.comment_state)}${latest.body ? ` · ${latest.body}` : ""}.`
      : `Voto vigente · ${current?.final_option ? voteLabel(current.final_option) : stateLabel(current?.state)}.`;
  }

  function editable(row: Answer) {
    return canAnswer && (!form.document_id || form.page_status === "recognized" && form.answer_readings.some(reading => reading.indicator === row.indicator));
  }

  return <div className="sat-stack">
    {answer && editable(answer) && <DecisionEditor key={answer.indicator} inline={!!focus} title={indicatorLabel(answer.indicator)} close={() => setEditing(undefined)}
      saved={saved} revalidate={reloadVersion} save={async draft => {
        const change = vote(String(draft.get("vote")));
        const indicator = answer.indicator;
        const version = await rpc("sat04_review_answer", { p_form: form.id, p_indicator: indicator,
          p_version: expected.current, p_state: change.state, p_option: change.option, p_justification: draft.get("reason") || null });
        confirmed.current = current => ({ ...current, answers: current.answers.map(row => row.indicator === indicator
          ? { ...row, state: change.state as Answer["state"], final_option: change.option, version } : row) });
      }}>
      {form.document_id && form.page_number && <PageFiles research={research.id} document={form.document_id} page={form.page_number} focus={answer.indicator}/>}
      {form.answer_readings.filter(r => r.indicator === answer.indicator).slice(-1).map(r =>
        <p key={r.attempt}>Sugestão automática · {voteLabel(r.suggested_option)} · {r.confirmed_marks?.length ?? "—"} marcações confirmadas · {r.reason_code}</p>)}
      <VoteSelect name="vote" label="Decisão do voto" initial={answer.final_option ?? answer.state}
        states={form.origin === "manual" ? ["blank"] : ["blank", "pending", "excluded"]}/>
      <label>Justificativa<textarea name="reason" maxLength={500}/></label>
    </DecisionEditor>}
    {editing === "comment" && canComment && <DecisionEditor inline={!!focus} title="Revisar comentário" close={() => setEditing(undefined)}
      saved={saved} revalidate={reloadVersion} save={async draft => {
        const state = String(draft.get("state"));
        const text = state === "transcribed" ? String(draft.get("comment")) : null;
        const version = await rpc("sat04_review_comment", { p_form: form.id, p_version: expected.current, p_state: state, p_text: text });
        confirmed.current = current => ({ ...current, comment_state: state, body: text?.trim() || null, comment_version: version });
      }}>
      {form.document_id && form.page_number && <PageFiles research={research.id} document={form.document_id} page={form.page_number} focus="comment"/>}
      <label>Decisão<select name="state" defaultValue="transcribed">
        <option value="transcribed">Transcrever</option>
        {form.detected && <option value="dismissed">Descartar indicação de comentário</option>}
        {!form.detected && form.comment_state === "transcribed" && <option value="removed">Remover transcrição</option>}
      </select></label>
      <label>Transcrição<textarea name="comment" maxLength={8000} defaultValue={form.body ?? ""}/></label>
    </DecisionEditor>}
    <section className="card sat-section">
      <h2>Formulário {stateLabel(form.origin).toLocaleLowerCase("pt-BR")}</h2>
      <div className="actions"><Badge>{form.published ? "Publicado" : "Aguardando publicação"}</Badge>
        <span>{formatTimestamp(form.created_at)}</span>
        {form.document_id && form.page_number && <Link to={`${root}/pages/${form.document_id}/${form.page_number}`}>Abrir página de origem</Link>}
      </div>
      {form.created_by && <p className="sat-identifier">Autoria do lançamento · {form.created_by}</p>}
      {notice && <Notice tone="success">{notice}</Notice>}
      <OperationError error={after.error}/>
      {focus && focus !== "comment" && <h3>{indicatorLabel(focus)}</h3>}
      {focus !== "comment" && <Table headers={["Indicador", "Resposta", "Leitura", "Ação"]}>
        {form.answers.filter(row => !focus || focus === "comment" || focus === row.indicator).map(row => {
          const reading = form.answer_readings.filter(item => item.indicator === row.indicator).at(-1);
          return <tr key={row.indicator}><th scope="row">{indicatorLabel(row.indicator)}</th>
            <td><Badge tone={row.state === "pending" ? "warning" : "neutral"}>{row.final_option ? voteLabel(row.final_option) : stateLabel(row.state)}</Badge></td>
            <td>{reading ? [stateLabel(reading.automatic_state), reading.suggested_option ? voteLabel(reading.suggested_option) : null,
              !reading.confirmed_marks ? null : `${reading.confirmed_marks.length} marcações`, reading.reason_code].filter(Boolean).join(" · ") : "—"}</td>
            <td>{editable(row) && <button onClick={() => open(row.indicator, row.version)} aria-label={`Revisar ${indicatorLabel(row.indicator)}`}>Revisar</button>}</td>
          </tr>;
        })}
      </Table>}
    </section>
    <section className="card sat-section">
      <h2>Comentário</h2>
      <p className="sat-text">{form.body ?? (form.detected ? "Há indicação de comentário na página." : "Nenhuma transcrição registrada.")}</p>
      {canComment && <div><button onClick={() => open("comment", form.comment_version)}>Revisar comentário</button></div>}
    </section>
    {(!focus || !editing || !(answer && editable(answer) || editing === "comment" && canComment)) && form.document_id && form.page_number && <PageFiles research={research.id} document={form.document_id} page={form.page_number}/>}
    <section className="card sat-section">
      <h2>Histórico do formulário</h2>
      <details className="sat-disclosure"><summary>Revisões de votos</summary><History events={form.answer_history}/></details>
      <details className="sat-disclosure"><summary>Revisões de comentários</summary><History events={form.comment_history}/></details>
      {form.page_attempts.length > 0 && <details className="sat-disclosure"><summary>Tentativas de leitura</summary>
        <Table headers={["Tentativa", "Situação", "Data", "Motivo"]}>{form.page_attempts.map(attempt => <tr key={attempt.attempt}>
          <td>{attempt.attempt}</td><td>{stateLabel(attempt.status)}</td><td>{formatTimestamp(attempt.processed_at)}</td><td>{attempt.reason_code ?? "—"}</td>
        </tr>)}</Table>
      </details>}
      {form.page_history.length > 0 && <details className="sat-disclosure"><summary>Decisões sobre a página</summary><History events={form.page_history}/></details>}
    </section>
  </div>;
}

const pageActions = {
  save: "Salvar recuperação", undo: "Desfazer recuperação", rescan: "Solicitar nova leitura", pending: "Marcar recuperação pendente",
  reference: "Classificar como referência", disregard: "Desconsiderar página", restore: "Restaurar página",
};

export type PageQueue = { saved: (next: boolean) => void; read: (page: Page) => void };

export function PageReview({ research, page, enabled, reloaded, queue }: { queue?: PageQueue;
  research: Research; page: Page; enabled: boolean; reloaded?: () => void;
}) {
  const { can } = useAuth();
  const voteLabel = useVoteName();
  const indicators = indicatorsFor(research.form_model);
  const navigate = useNavigate();
  const [action, setAction] = useState<keyof typeof pageActions>();
  const [current, setCurrent] = useState(page);
  const intent = useRef<{ key: string; payload: string } | undefined>(undefined);
  const after = useOperation();
  const form = useData(page.form_id ?? "", signal => page.form_id ? rpc("sat04_form", { p_form: page.form_id }, signal) : Promise.resolve(null));
  const versions = useRef<Record<string, number> | null>(null);
  const seen = useRef(page);
  useEffect(() => {
    // Uma recuperação altera votos sem trocar o formulário consultado; um formulário novo já é lido pela chave.
    const previous = seen.current;
    seen.current = page;
    if (previous.form_id === page.form_id && previous.recovery_version !== page.recovery_version) form.reload();
  });
  const allowed = !research.closed_at && enabled && can("satisfaction.page.recover", { unit_id: research.unit_id });
  const recoverable = !page.disposition && (page.status !== "recognized" || page.recovery_state === "recovered");
  const root = researchPath(research.id);

  function open(decision: keyof typeof pageActions) {
    setCurrent(page);
    versions.current = form.data ? Object.fromEntries(form.data.answers.map(row => [row.indicator, row.version])) : null;
    intent.current = undefined;
    setAction(decision);
  }

  async function reloadVersion() {
    const [updated] = await rpc("sat06_pages", {
      p_research: research.id, p_document: page.document_id, p_page: page.page_number,
    });
    if (!updated) throw new SatisfactionError("Página indisponível.", "access");
    const latest = updated.form_id ? await rpc("sat04_form", { p_form: updated.form_id }) : null;
    versions.current = latest ? Object.fromEntries(latest.answers.map(row => [row.indicator, row.version])) : null;
    setCurrent(updated);
    queue?.read(updated);
    return `Página na versão ${updated.recovery_version} · ${stateLabel(updated.disposition ?? updated.recovery_state ?? updated.status)}.
      ${latest?.answers.map(row => `${indicatorLabel(row.indicator)} · ${row.final_option ? voteLabel(row.final_option) : stateLabel(row.state)}`).join(" / ") ?? ""}`;
  }

  function saved(next: boolean) {
    setAction(undefined);
    if (queue) { queue.saved(next); return; }
    if (!next) { reloaded?.(); return; }
    void after.run(async () => {
      try {
        const [following] = await rpc("sat06_pages", { p_research: research.id, p_batch: page.batch_id,
          p_after_document: page.document_id, p_after_page: page.page_number });
        if (following) navigate(links(research.id, following));
        else navigate(`${root}/review?batch=${page.batch_id}&mode=pages`);
      } finally { reloaded?.(); }
    });
  }

  return <div className="sat-stack">
    <section className="card sat-section">
      <h2>{page.original_name} · página {page.page_number}</h2>
      <div className="actions">
        <Badge>{stateLabel(page.disposition ?? page.recovery_state ?? page.status)}</Badge>
        {page.reason_code && <span>{reasonLabel(page.reason_code)}</span>}
        {page.form_id && <Link to={`${root}/forms/${page.form_id}`}>Conferir formulário</Link>}
      </div>
      {allowed && <div className="actions">
        {recoverable && <button disabled={form.loading || !!form.error || !!page.form_id && !form.data}
          onClick={() => open("save")}>Recuperar respostas</button>}
        {page.recovery_state === "recovered" && !page.disposition && <button onClick={() => open("undo")}>{pageActions.undo}</button>}
        {recoverable && page.recovery_state !== "recovered" && <button onClick={() => open("pending")}>{pageActions.pending}</button>}
        {!page.disposition && <button onClick={() => open("rescan")}>{pageActions.rescan}</button>}
        {page.disposition
          ? <button onClick={() => open("restore")}>{pageActions.restore}</button>
          : <><button onClick={() => open("reference")}>{pageActions.reference}</button>
            <button onClick={() => open("disregard")}>{pageActions.disregard}</button></>}
      </div>}
      <OperationError error={after.error}/>
    </section>
    <PageFiles research={research.id} document={page.document_id} page={page.page_number}/>
    <Result query={form} label="Consultando votos…">{detail => detail && <section className="card sat-section"><h2>Votos da página</h2>
      {detail.answers.map(a => <div key={a.indicator}>{indicatorLabel(a.indicator)} · {a.final_option ? voteLabel(a.final_option) : stateLabel(a.state)}</div>)}
      <p>{detail.body ?? stateLabel(detail.comment_state)}</p></section>}</Result>
    <section className="card sat-section"><h2>Histórico da página</h2>
      <VersionHistory key={page.recovery_version} load={(cursor, signal) => rpc("sat06_page_history", {
        p_research: research.id, p_document: page.document_id, p_page: page.page_number, p_after: cursor,
      }, signal)}/>
    </section>
    {action && allowed && <DecisionEditor title={pageActions[action]} close={() => setAction(undefined)} saved={saved}
      revalidate={reloadVersion} save={draft => {
        const args = { p_document: page.document_id, p_page: page.page_number, p_version: current.recovery_version, p_action: action,
          p_reason: draft.get("reason") || null,
          p_answers: action === "save" ? Object.fromEntries(indicators.map(([code]) => [code, vote(String(draft.get(code)))])) : null,
          p_answer_versions: action === "save" ? versions.current : null };
        const payload = JSON.stringify(args);
        if (intent.current?.payload !== payload) intent.current = { key: crypto.randomUUID(), payload };
        return rpc("sat05_decide_page", { ...args, p_request: intent.current.key });
      }}>
      {action === "save" && <div className="sat-fields">
        {indicators.map(([code, label]) => {
          const current = form.data?.answers.find(row => row.indicator === code);
          return <VoteSelect key={code} name={code} label={label} initial={current?.final_option ?? current?.state ?? "blank"}
            states={["blank", "pending", "invalid", "excluded"]}/>;
        })}
      </div>}
      <label>Justificativa<textarea name="reason" maxLength={500} required={action !== "save" && action !== "pending"}/></label>
    </DecisionEditor>}
  </div>;
}
