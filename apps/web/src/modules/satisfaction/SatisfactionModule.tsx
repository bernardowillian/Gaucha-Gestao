import { Link, Navigate, Route, Routes, useParams, useLocation } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthProvider";
import { Badge, Notice, PageTitle } from "../../shared/ui";
import { isUuid, listUnits, rpc, SAT_READ, SAT_ROOT, type Batch, type Research, type Unit } from "./api";
import { Digitization } from "./Digitization";
import { accessKey } from "./model";
import { Overview } from "./Overview";
import { Manual, FormReview, PageReview, Review } from "./Review";
import { ResearchHome, Researches } from "./Researches";
import { Missing, NavRow, Result, useData } from "./shared";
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
  return <>
    <Link to={`${SAT_ROOT}/researches`}>Voltar às pesquisas</Link>
    <PageTitle title={research.name} description={unit.name}><Badge>{research.closed_at ? "Concluída" : "Aberta"}</Badge></PageTitle>
    <NavRow label="Áreas da pesquisa" links={[
      { to: root, text: "Dados e histórico" },
      { to: `${root}/digitization`, text: "Digitalização" },
      { to: `${root}/review`, text: "Conferência e recuperação" },
      ...(manual ? [{ to: `${root}/manual`, text: "Lançamento manual" }] : []),
    ]}/>
    {!unit.active && <Notice tone="warning">Unidade inativa. Os registros históricos continuam disponíveis para consulta.</Notice>}
    <Routes>
      <Route index element={<ResearchHome research={research} unit={unit} reload={reload}/>}/>
      <Route path="digitization" element={<Result query={batches} label="Carregando lotes…">{rows =>
        <Digitization research={research} batches={rows} refreshed={() => { batches.reload(); reload(); }}/>}</Result>}/>
      <Route path="review" element={<Result query={batches} label="Carregando lotes…">{rows =>
        <Review research={research} batches={rows} reload={batches.reload}/>}</Result>}/>
      <Route path="manual" element={manual ? <Manual research={research}/> : <Missing to={root}/>}/>
      <Route path="forms/:formId" element={<FormRoute research={research}/>}/>
      <Route path="pages/:document/:page" element={<PageRoute research={research} enabled={enabled}/>}/>
      <Route path="*" element={<Missing to={root}/>}/>
    </Routes>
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
  const { search } = useLocation();
  return <Result query={units} label="Carregando unidades autorizadas…">{rows =>
    <AuthorizedRoutes key={rows.map(unit => `${unit.id}:${unit.active}`).join(",")} rows={rows} search={search}/>}
  </Result>;
}

function AuthorizedRoutes({ rows, search }: { rows: Unit[]; search: string }) {
  if (!rows.length) return <Notice>Não há unidades autorizadas para Pesquisa de Satisfação.</Notice>;
  return <>
    <NavRow label="Pesquisa de Satisfação" links={[
      { to: `${SAT_ROOT}/overview`, text: "Visão geral" },
      { to: `${SAT_ROOT}/researches`, text: "Pesquisas" },
      { to: `${SAT_ROOT}/comments`, text: "Comentários" },
    ]}/>
    <Routes>
      <Route index element={<Navigate replace to={`${SAT_ROOT}/overview${search}`}/>}/>
      <Route path="overview" element={<Overview units={rows}/>}/>
      <Route path="comments" element={<Overview units={rows} key="comments" commentsOnly/>}/>
      <Route path="researches" element={<Researches units={rows}/>}/>
      <Route path="researches/:researchId/*" element={<ResearchRoute units={rows}/>}/>
      <Route path="forms/:formId" element={<FormRoute/>}/>
      <Route path="*" element={<Missing to={SAT_ROOT}/>}/>
    </Routes>
  </>;
}

export function SatisfactionModule() {
  const { session, profile, grants } = useAuth();
  if (!session || !profile?.active) return <Missing to="/"/>;
  return <Workspace key={accessKey(session.user.id, grants)}/>;
}
