import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthProvider";
import { Badge, Confirm, EmptyState, Metric, Notice, Table } from "../../shared/ui";
import { errorText, rpc, SAT_ROOT, SatisfactionError, type Batch, type Job, type Research } from "./api";
import { formatNumber, formatTimestamp } from "./format";
import { stateLabel } from "./model";
import { History, OperationError, PageButtons, Result, useData, useOperation } from "./shared";
import { MAX_MULTIPART, MAX_PDF, multipart, upload, uploadIntent, type UploadIntent, type UploadOutcome } from "./upload";

function UploadPanel({ research, batches, refreshed }: { research: Research; batches: Batch[]; refreshed: () => void }) {
  const { session } = useAuth();
  const key = `sat06-upload:${session?.user.id}:${research.id}`;
  const [pending, setPending] = useState<UploadIntent | undefined>(() => {
    try { return JSON.parse(sessionStorage.getItem(key) ?? "null") ?? undefined; } catch { return undefined; }
  });
  const [result, setResult] = useState<UploadOutcome>();
  const [receiptClear, setReceiptClear] = useState(false);
  const [batch, setBatch] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [inputKey, setInputKey] = useState(0);
  const [progress, setProgress] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const op = useOperation();
  useEffect(() => () => abort.current?.abort(), []);

  function persist(value: UploadIntent | undefined) {
    setPending(value);
    try {
      if (value) sessionStorage.setItem(key, JSON.stringify(value));
      else sessionStorage.removeItem(key);
    } catch { /* O navegador ainda preserva a operação durante a jornada atual. */ }
  }

  function send() {
    void op.run(async () => {
      setProgress(null);
      setReceiptClear(false);
      setResult(undefined);
      if (pending && pending.count !== files.length) {
        throw new SatisfactionError("Selecione novamente os mesmos PDFs da operação anterior.", "input");
      }
      const body = multipart(files);
      const target = batches.find(row => row.id === batch);
      if (!pending && batch && !target) throw new SatisfactionError("Lote indisponível.", "conflict");
      const opening = pending ?? uploadIntent(research, files, target);
      persist(opening);
      const controller = new AbortController();
      abort.current = controller;
      try {
        const outcome = await upload(opening, body, setProgress, controller.signal);
        setResult(outcome);
        if (outcome.files?.length === opening.count) {
          persist(undefined);
          setFiles([]);
          setInputKey(n => n + 1);
        }
        refreshed();
      } finally {
        abort.current = null;
      }
    });
  }

  function consultReceipt() {
    if (!pending) return;
    void op.run(async () => {
      const rows = await rpc("sat06_upload_receipt", { p_research: research.id, p_request: pending.key });
      const confirmed = rows.filter(row => row.state === "confirmed" || row.state === "duplicate");
      if (confirmed.length === pending.count) {
        setResult({ operation_id: pending.key, files: confirmed.map(row => ({
          ordinal: row.ordinal as number, status: row.state === "confirmed" ? "confirmed" : "duplicate",
        })) });
        persist(undefined);
        setFiles([]);
        setInputKey(n => n + 1);
        refreshed();
      } else if (rows.length === 1 && rows[0].ordinal === null) {
        setReceiptClear(true);
      } else {
        throw new SatisfactionError("Recibo ainda incompleto. Confira os lotes antes de repetir com a mesma chave.", "other");
      }
    });
  }

  return <section className="card sat-section sat-upload">
    <h2>Enviar PDFs</h2>
    <p>Até 40 PDFs, com {formatNumber(MAX_PDF)} bytes por arquivo e {formatNumber(MAX_MULTIPART)} bytes por envio, incluindo os metadados. A quantidade de páginas é conferida na recepção.</p>
    <label>Destino<select disabled={!!pending || op.busy} value={batch} onChange={e => setBatch(e.target.value)}>
      <option value="">Criar novo lote</option>
      {batches.map(row => <option key={row.id} value={row.id}>Complementar lote {row.number}</option>)}
    </select></label>
    <label>Arquivos PDF<input key={inputKey} type="file" multiple accept=".pdf,application/pdf" disabled={op.busy}
      onChange={e => setFiles(Array.from(e.target.files ?? []))}/></label>
    {files.length > 0 && <p aria-live="polite">{files.length} arquivo(s) · {formatNumber(files.reduce((sum, file) => sum + file.size, 0))} bytes de PDF</p>}
    {op.busy && <label>{progress === 1 ? "Aguardando aceite do servidor" : "Enviando para o servidor"}
      <progress max={1} value={progress ?? undefined}/>
    </label>}
    {pending && !op.busy && <Notice tone="warning">Envio em confirmação. Preserve os PDFs e consulte o recibo. Uma repetição usa a chave original.</Notice>}
    {receiptClear && <Notice>O servidor encerrou a operação sem registrar arquivos.
      <button type="button" onClick={() => { persist(undefined); setReceiptClear(false); }}>Liberar novo envio</button>
    </Notice>}
    <OperationError error={op.error}/>
    {result?.status === "existing" && <Notice>O servidor já conhece esta abertura. Consulte o recibo para confirmar os arquivos recebidos.</Notice>}
    {result?.files && <ul aria-label="Resultado do envio">
      {result.files.map(row => <li key={row.ordinal}>Arquivo {row.ordinal} · {row.status === "confirmed" ? "Recebido para processamento" : "PDF duplicado"}</li>)}
    </ul>}
    <div className="actions">
      <button className="primary" type="button" disabled={op.busy || !files.length || receiptClear} onClick={send}>
        {pending ? "Repetir mesmo envio" : "Enviar PDFs"}
      </button>
      {pending && <button type="button" disabled={op.busy} onClick={consultReceipt}>Consultar recibo</button>}
    </div>
  </section>;
}

function JobActions({ research, job, reload, enabled }: { research: Research; job: Job; reload: () => void; enabled: boolean }) {
  const { can } = useAuth();
  const [decision, setDecision] = useState<{ action: "retry" | "cancel"; version: number }>();
  const [reason, setReason] = useState("");
  const request = useRef<string | null>(null);
  const scope = { unit_id: research.unit_id };
  const manage = enabled && can("satisfaction.job.manage", scope);
  const retry = manage && !research.closed_at && ["failed", "suspended"].includes(job.state)
    && job.attempt_count < 3 && can(job.page_number ? "satisfaction.page.recover" : "satisfaction.document.ingest", scope);
  const cancel = manage && !["complete", "cancelled"].includes(job.state);
  function open(action: "retry" | "cancel") {
    request.current = crypto.randomUUID();
    setReason("");
    setDecision({ action, version: job.version });
  }

  return <div className="actions">
    {retry && <button onClick={() => open("retry")}>Retomar</button>}
    {cancel && <button onClick={() => open("cancel")}>Cancelar trabalho</button>}
    {decision && <Confirm title={decision.action === "retry" ? "Retomar processamento" : "Cancelar processamento"}
      description="Registre a justificativa da decisão." tone={decision.action === "retry" ? "primary" : "danger"}
      onClose={() => setDecision(undefined)} confirmDisabled={!reason.trim()} formatError={errorText} onConfirm={async () => {
        await rpc(decision.action === "retry" ? "sat05_retry" : "sat05_cancel", {
          p_job: job.id, p_version: decision.version, p_request: request.current, p_reason: reason,
        });
        reload();
      }}>
      <label>Justificativa<textarea maxLength={500} value={reason} onChange={e => setReason(e.target.value)}/></label>
      <button onClick={() => { setDecision(undefined); reload(); }}>Recarregar trabalho</button>
    </Confirm>}
  </div>;
}

function JobHistory({ research, job }: { research: Research; job: Job }) {
  const [cursors, setCursors] = useState([0]);
  const cursor = cursors[cursors.length - 1];
  const query = useData(`${job.id}:${job.version}:${cursor}`, signal =>
    rpc("sat06_job_history", { p_research: research.id, p_job: job.id, p_after: cursor }, signal));
  return <Result query={query} label="Carregando decisões…">{events => <>
    <History events={events}/>
    <PageButtons previous={cursors.length > 1 ? () => setCursors(cursors.slice(0, -1)) : undefined}
      next={events.length === 50 ? () => setCursors([...cursors, events[49].version]) : undefined}/>
  </>}</Result>;
}

export function Digitization({ research, batches, refreshed }: { research: Research; batches: Batch[]; refreshed: () => void }) {
  const { can } = useAuth();
  const [cursors, setCursors] = useState([""]);
  const [selected, setSelected] = useState("");
  const cursor = cursors[cursors.length - 1];
  const runtime = useData(research.id, signal => rpc("sat06_runtime", { p_research: research.id }, signal), 5000);
  const enabled = !!runtime.data?.[0]?.enabled && !!runtime.data[0].unit_active;
  const progress = useData<Record<string, number | boolean>>(`${research.id}:${enabled}`, signal => enabled
    ? rpc("sat05_progress", { p_research: research.id }, signal) : Promise.resolve({}), 5000);
  const jobs = useData(`${research.id}:${selected}:${cursor}`, signal =>
    rpc("sat06_jobs", { p_research: research.id, p_after: cursor || null, p_batch: selected || null }, signal), 5000);
  const reload = () => { jobs.reload(); progress.reload(); refreshed(); };
  const root = `${SAT_ROOT}/researches/${research.id}`;

  return <div className="sat-stack">
    <Result query={runtime} label="Consultando disponibilidade…">{rows => <>
      {!rows[0]?.enabled && <Notice tone="warning">A digitalização está indisponível. O perfil SAT-05 está desabilitado.</Notice>}
      {rows[0]?.enabled && !rows[0].unit_active && <Notice tone="warning">Unidade inativa. A digitalização está indisponível.</Notice>}
      {enabled && !research.closed_at && can("satisfaction.document.ingest", { unit_id: research.unit_id }) &&
        <UploadPanel research={research} batches={batches} refreshed={reload}/>}
    </>}</Result>
    <section className="card sat-section">
      <h2>Processamento OMR</h2>
      {enabled && <Result query={progress} label="Consultando fila…">{counts =>
        <div className="sat-metrics">{["queued", "leased", "complete", "failed", "suspended", "cancelled"].map(state =>
          <Metric key={state} label={stateLabel(state)} value={Number(counts[state] ?? 0)}/>)}</div>
      }</Result>}
      <label>Lote<select value={selected} onChange={e => { setSelected(e.target.value); setCursors([""]); }}>
        <option value="">Todos</option>
        {batches.map(batch => <option key={batch.id} value={batch.id}>Lote {batch.number}</option>)}
      </select></label>
      <Result query={jobs} label="Carregando trabalhos…">{rows => <>
        {rows.length ? <Table headers={["Recebido em", "Lote", "Situação", "Ações"]}>
          {rows.map(job => <tr key={job.id}>
            <td>{formatTimestamp(job.accepted_at)}</td>
            <td><Link to={`${root}/review?batch=${job.batch_id}`}>Lote {batches.find(batch => batch.id === job.batch_id)?.number ?? ""}</Link></td>
            <td><Badge>{stateLabel(job.state)}</Badge> · {job.attempt_count} tentativa(s)</td>
            <td><JobActions research={research} job={job} enabled={enabled} reload={reload}/>
              <details className="sat-disclosure"><summary>Histórico do trabalho</summary><JobHistory research={research} job={job}/></details></td>
          </tr>)}
        </Table> : <EmptyState title="Nenhum trabalho de digitalização">Os trabalhos aparecem após o recebimento dos PDFs.</EmptyState>}
        <PageButtons previous={cursors.length > 1 ? () => setCursors(cursors.slice(0, -1)) : undefined}
          next={rows.length === 50 ? () => setCursors([...cursors, rows[49].id]) : undefined}/>
      </>}</Result>
    </section>
  </div>;
}
