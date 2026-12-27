import Original from "./legacy/App";
import { Link, Navigate, Route, Routes, useParams, useLocation } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthProvider";
import { Notice } from "../../shared/ui";
import { isUuid, listUnits, rpc, SAT_READ, SAT_ROOT, type Batch, type Research, type Unit } from "./api";
import { Digitization } from "./Digitization";
import { accessKey } from "./model";
import { ScaleContext } from "./votes";
import { Overview } from "./Overview";
import { Manual, FormReview, PageReview, Review } from "./Review";
import { ResearchHome, Researches } from "./Researches";
import { Missing, NavRow, Result, useData } from "./shared";
import { Registry } from "./Registry";
import { Queue, Sheets } from "./Queues";
import "./satisfaction.css";

function FormRoute({ research }: { research?: Research }) {
  const { formId = "" } = useParams();
  const { search } = useLocation();
  const query = useData(formId, signal => isUuid(formId) ? rpc("sat04_form", { p_form: formId }, signal) : Promise.resolve(null), 10000);
  return <Result query={query} label="Carregando formulário…">{form =>
    !form || research && research.id !== form.research_id ? <Missing to={`${SAT_ROOT}/researches`}/> : research
      ? <FormReview key={form.id} form={form} research={research} reloaded={query.reload}/>
      : <Navigate replace to={`${SAT_ROOT}/researches/${form.research_id}/forms/${form.id}${search}`}/>
  }</Result>;
}

function PageRoute({ research, enabled }: { research: Research; enabled: boolean }) {
  const { document = "", page = "" } = useParams();
  const valid = isUuid(document) && /^[1-9][0-9]{0,8}$/.test(page);
  const query = useData(`${document}:${page}`, signal => valid ? rpc("sat06_pages", {
    p_research: research.id, p_document: document, p_page: Number(page),
  }, signal) : Promise.resolve([]), 10000);
  return <Result query={query} label="Carregando página…">{rows => rows[0]
    ? <PageReview key={`${document}:${page}`} research={research} page={rows[0]} enabled={enabled} reloaded={query.reload}/>
    : <Missing to={`${SAT_ROOT}/researches/${research.id}/review?mode=pages`}/>}
  </Result>;
}

async function listBatches(research: string, signal: AbortSignal) {
  const rows: Batch[] = [];
  let after = 0;
  while (!signal.aborted) {
    const page = await rpc("sat06_batches", { p_research: research, p_after: after }, signal);
    rows.push(...page);
    if (page.length < 50) break;
    after = page[page.length - 1].number;
  }
  return rows;
}

function ResearchWorkspace({ research, unit, reload }: { research: Research; unit: Unit; reload: () => void }) {
  const { can } = useAuth();
  const root = `${SAT_ROOT}/researches/${research.id}`;
  const scope = { unit_id: unit.id };
  const manual = unit.active && !research.closed_at && can("satisfaction.form.create", scope);
  const batches = useData(research.id, signal => listBatches(research.id, signal), 10000);
  const runtime = useData(research.id, signal => rpc("sat06_runtime", { p_research: research.id }, signal), 10000);
  const enabled = !!runtime.data?.[0]?.enabled && !!runtime.data[0].unit_active;
  const { state, search } = useLocation();
  const back = SAT_ROOT + "/units/" + unit.id;
  const from = typeof state?.from === "string" && state.from.startsWith(back) ? state.from : back;
  const panel = <Overview units={[unit]} fixed={research.id}/>;
  return <>
    <Link to={from}>{unit.name}</Link>
    <ResearchHome research={research} unit={unit} reload={reload}/>
    <NavRow label="Áreas da pesquisa" links={[
      { to: root, text: "Visão geral" },
      { to: root+"/digitization", text: "Importar PDFs" },
      { to: root+"/recovery", text: "Recuperação de páginas" },
      { to: root+"/manual", text: "Cadastro manual" },
      { to: root+"/review", text: "Revisão de votos" },
      { to: root+"/comments", text: "Comentários" },
      { to: root+"/reports", text: "Relatórios e exportação" },
      { to: root+"/audit", text: "Conferência por página" },
    ]}/>
    {!unit.active && <Notice tone="warning">Unidade inativa. Os registros históricos continuam disponíveis para consulta.</Notice>}
    <ScaleContext.Provider value={research.form_model ?? "modelo_01"}>
    <Routes>
      <Route index element={panel}/>
      <Route path="digitization" element={<Result query={batches} label="Carregando lotes…">{rows =>
        <Digitization research={research} batches={rows} refreshed={() => { batches.reload(); reload(); }}/>}</Result>}/>
      {(["audit","recovery","manual","comments","review"] as const).map(area => <Route key={area} path={area} element={
        <Result query={batches} label="Carregando lotes…">{rows => area === "audit" || area === "recovery"
          ? <Sheets key={area} research={research} batches={rows} enabled={enabled} recovery={area === "recovery"} reload={batches.reload}/>
          : area === "review" && new URLSearchParams(search).get("mode") === "pages"
          ? <Review research={research} batches={rows} reload={batches.reload}/>
          : <>{area === "manual" && (manual ? <Manual research={research}/> : <Notice>Cadastro indisponível. Consulte o histórico abaixo.</Notice>)}
            <Queue key={area} research={research} batches={rows} area={area}/></>}</Result>}/> )}
      <Route path="reports" element={<><section className="card sat-section"><h2>Dashboard interativo</h2>
        <p>Explore os resultados abaixo. A exportação HTML resumida ou completa com originais, comentários, recortes e avisos técnicos ainda depende de autorização de saída dos arquivos.</p>
        <p>Transferência ZIP, Excel e relatório PDF indisponíveis nesta etapa.</p></section>{panel}</>}/>
      <Route path="forms/:formId" element={<FormRoute research={research}/>}/>
      <Route path="pages/:document/:page" element={<PageRoute research={research} enabled={enabled}/>}/>
      <Route path="*" element={<Missing to={root}/>}/>
    </Routes>
    </ScaleContext.Provider>
  </>;
}

function ResearchRoute({ units }: { units: Unit[] }) {
  const { researchId = "" } = useParams();
  const { can } = useAuth();
  const query = useData(researchId, signal => isUuid(researchId)
    ? rpc("sat04_researches", { p_research: researchId }, signal) : Promise.resolve([]), 10000);
  return <Result query={query} label="Carregando pesquisa…">{([row]) => {
    const unit = units.find(unit => unit.id === row?.unit_id);
    return row && unit && can(SAT_READ, { unit_id: unit.id })
      ? <ResearchWorkspace key={row.id} research={row} unit={unit} reload={query.reload}/>
      : <Missing to={`${SAT_ROOT}/researches`}/>;
  }}</Result>;
}

function Workspace() {
  const units = useData("units", listUnits, 12000);
  return <Result query={units} label="Carregando unidades autorizadas…">{rows =>
    <AuthorizedRoutes key={rows.map(unit => `${unit.id}:${unit.active}`).join(",")} rows={rows}/>}
  </Result>;
}

function AuthorizedRoutes({ rows }: { rows: Unit[] }) {
  const { search } = useLocation();
  if (!rows.length) return <Notice>Não há unidades autorizadas para Pesquisa de Satisfação.</Notice>;
  return <>
    <Routes>
      <Route index element={new URLSearchParams(search).has("results") ? <Registry units={rows}/> : <Original/>}/>
      <Route path="units/:unitId/:tab?" element={<Registry units={rows}/>}/>
      <Route path="overview" element={<Navigate replace to={SAT_ROOT + "?" + new URLSearchParams([...new URLSearchParams(search), ["results", "1"]])}/>}/>
      <Route path="comments" element={<Overview units={rows} key="comments" commentsOnly/>}/>
      <Route path="researches" element={<Researches units={rows}/>}/>
      <Route path="researches/:researchId/*" element={<ResearchRoute units={rows}/>}/>
      <Route path="forms/:formId" element={<FormRoute/>}/>
      <Route path="*" element={<Missing to={SAT_ROOT}/>}/>
    </Routes>
  </>;
}

// Apenas separa montagens do React. GG-05B e RLS validam o acesso no servidor.
function sessionId(token: string): string | undefined {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { session_id } = JSON.parse(atob(payload));
    return isUuid(session_id) ? session_id : undefined;
  } catch {
    return undefined;
  }
}

export function SatisfactionModule() {
  const { session, profile, grants } = useAuth();
  const { pathname, search, hash } = useLocation();
  if (!session || !profile?.active) return <Missing to="/"/>;
  const id = sessionId(session.access_token);
  if (!id) return <Missing to="/"/>;
  const key = accessKey(session.user.id + ":" + id, grants);
  const unitOverview = pathname.replace(/\/$/, "") === SAT_ROOT && !new URLSearchParams(search).has("results")
    && (!hash || /^#unidades(?:[/?]|$)/.test(hash));
  // A visão geral já busca e revalida as unidades junto com os indicadores.
  if (unitOverview) return <Original key={key}/>;
  return <Workspace key={key}/>;
}
