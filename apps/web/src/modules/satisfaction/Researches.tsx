import { Isolation } from "./legacy/Isolation";
import { CampaignDeletion } from "./legacy/CampaignDeletion";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthProvider";
import { Badge, Confirm, Drawer, EmptyState, Form, Notice, PageTitle, Table } from "../../shared/ui";
import { listOverview, listResearches, rpc, SAT_ROOT, SatisfactionError, errorText, type Research, type Unit } from "./api";
import { currentCompetence, formatTimestamp, periodLabel } from "./format";
import { formModels, modelDescription, modelName } from "./model";
import { History, PageButtons, Result, useData } from "./shared";

export function Researches({ units }: { units: Unit[] }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [filter, setFilter] = useState("");
  const [month, setMonth] = useState("");
  const [creating, setCreating] = useState(false);
  const query = useData(`${filter}:${month}`, signal => listResearches({
    p_unit: filter || null, p_competence: month ? `${month}-01` : null,
  }, signal));
  const allowed = units.filter(unit => unit.active && can("satisfaction.research.manage", { unit_id: unit.id }));
  return <>
    <PageTitle title="Pesquisas" description="Organize as pesquisas por unidade e competência.">
      {allowed.length > 0 && <button className="primary" onClick={() => setCreating(true)}>Nova pesquisa</button>}
    </PageTitle>
    <div className="card sat-filters">
      <label>Unidade<select value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">Todas as autorizadas</option>
        {units.map(unit => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
      </select></label>
      <label>Competência<input type="month" value={month} onChange={e => setMonth(e.target.value)}/></label>
    </div>
    <Result query={query} label="Carregando pesquisas…">{rows => rows.length ? <section className="card">
      <Table headers={["Pesquisa", "Unidade", "Competência", "Modelo", "Situação"]}>
        {rows.map(row => <tr key={row.id}>
          <th scope="row"><Link to={`${SAT_ROOT}/researches/${row.id}`}>{row.name}</Link></th>
          <td>{units.find(unit => unit.id === row.unit_id)?.name ?? "Unidade indisponível"}</td>
          <td>{periodLabel(row.competence)}</td><td>{modelName(row.form_model)}</td><td><Badge>{row.closed_at ? "Concluída" : "Aberta"}</Badge></td>
        </tr>)}
      </Table>
    </section> : <EmptyState title="Nenhuma pesquisa">Ajuste a unidade ou a competência para consultar outro recorte.</EmptyState>}</Result>
    {creating && <ResearchEditor units={allowed} close={() => setCreating(false)}
      saved={id => navigate(`${SAT_ROOT}/researches/${id}`)}/>}
  </>;
}

export function ResearchEditor({ research, units, close, saved, revalidate }: {
  research?: Research; units: Unit[]; close: () => void; saved: (id: string) => void;
  revalidate?: () => Promise<Research | undefined>;
}) {
  const [version, setVersion] = useState(research?.version);
  const [current, setCurrent] = useState<Research>();
  const [conflict, setConflict] = useState(false);
  const [reloadError, setReloadError] = useState("");
  const [model, setModel] = useState(research?.form_model ?? "modelo_01");
  // O banco é quem decide; a consulta só evita oferecer uma troca que ele recusaria.
  const content = useData(research?.id ?? "new", async signal => {
    if (!research) return true;
    const [row] = await listOverview({ p_research: research.id }, signal);
    return !!row && !row.forms && !row.batches;
  });
  return <Drawer label={research ? "Editar pesquisa" : "Nova pesquisa"} onClose={close}>
    <Form onCancel={close} formatError={errorText} saveDisabled={conflict} onSave={async form => {
      try {
        const id = await rpc("sat04_save_research", {
          p_name: form.get("name"), p_competence: `${form.get("competence")}-01`,
          ...(research ? { p_research: research.id, p_version: version } : { p_unit: form.get("unit") }),
          ...(model !== research?.form_model ? { p_model: model } : {}),
        });
        saved(id);
      } catch (e) {
        if (e instanceof SatisfactionError && e.kind === "conflict") setConflict(true);
        throw e;
      }
    }}>
      {!research && <label>Unidade<select name="unit" required defaultValue={units.length === 1 ? units[0].id : ""}>
        <option value="">Selecione</option>
        {units.map(unit => <option value={unit.id} key={unit.id}>{unit.name}</option>)}
      </select></label>}
      <label>Nome da pesquisa<input name="name" required maxLength={120} defaultValue={research?.name}/></label>
      <label>Competência<input type="month" name="competence" required defaultValue={research?.competence.slice(0, 7) ?? currentCompetence()}/></label>
      <label>Modelo do formulário<select value={model} disabled={!content.data}
        onChange={e => setModel(e.target.value as typeof model)}>
        {formModels.map(value => <option key={value} value={value}>{modelDescription(value)}</option>)}
      </select></label>
      {content.data === false && <p className="muted">O modelo não pode mudar: a pesquisa já tem formulários ou lotes.</p>}
      {conflict && <div className="actions"><button type="button" onClick={async () => {
        try {
          const latest = await revalidate?.();
          if (!latest) { setReloadError("Pesquisa indisponível."); return; }
          setCurrent(latest);
          setVersion(latest.version);
          setConflict(false);
          setReloadError("");
        } catch (e) { setReloadError(errorText(e)); }
      }}>Recarregar estado atual</button></div>}
      {current && <Notice tone="warning">Versão vigente {current.version} · {current.name} · {periodLabel(current.competence)} · {modelName(current.form_model)}. Confira os valores antes de salvar seu rascunho.</Notice>}
      {reloadError && <Notice error>{reloadError}</Notice>}
    </Form>
  </Drawer>;
}

export function ResearchHome({ research, unit, reload }: { research: Research; unit: Unit; reload: () => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [transition, setTransition] = useState<{ version: number; closing: boolean }>();
  const [pending, setPending] = useState(false);
  const [offset, setOffset] = useState(0);
  const history = useData(`${research.id}:${research.version}:${offset}`, signal =>
    rpc("sat04_research_history", { p_research: research.id, p_offset: offset }, signal));
  const manage = can("satisfaction.research.manage", { unit_id: unit.id });
  const closing = !research.closed_at;
  return <>
    <PageTitle title={research.name} description={unit.name + " · " + periodLabel(research.competence) + " · " + modelName(research.form_model)}>
      <Badge>{closing ? "Em andamento" : "Concluída em " + formatTimestamp(research.closed_at)}</Badge>
        {manage && <>
          <button onClick={() => setDeleting(true)}>Excluir pesquisa</button>
          <button onClick={() => setEditing(true)}>Editar pesquisa</button>
          <button onClick={() => { setPending(false); setTransition({ version: research.version, closing }); }}>{closing ? "Concluir pesquisa" : "Reabrir pesquisa"}</button>
        </>}
    </PageTitle>
    <details className="sat-disclosure"><summary>Histórico da pesquisa</summary>
      <Result query={history} label="Carregando histórico…">{events => <>
        <History events={events}/>
        <PageButtons previous={offset ? () => setOffset(offset - 100) : undefined}
          next={events.length === 100 ? () => setOffset(offset + 100) : undefined}/>
      </>}</Result>
    </details>
    {deleting && manage && <Isolation><CampaignDeletion id={research.id} onCancel={() => setDeleting(false)}
      onPendingExit={() => navigate(SAT_ROOT + "/researches")} onDeleted={() => navigate(SAT_ROOT + "/researches")}/></Isolation>}
    {editing && manage && <ResearchEditor research={research} units={[unit]} close={() => setEditing(false)}
      revalidate={async () => (await rpc("sat04_researches", { p_research: research.id }))[0]}
      saved={() => { setEditing(false); reload(); }}/>}
    {transition && manage && <Confirm
      title={transition.closing ? "Concluir pesquisa" : "Reabrir pesquisa"}
      description={pending ? "Existem pendências de processamento, conferência ou revisão. Confirme para concluir mesmo assim."
        : transition.closing ? "A conclusão encerra novos lançamentos e digitalizações. A revisão autorizada continua disponível."
        : "A reabertura permite novos lançamentos e digitalizações."}
      onClose={() => setTransition(undefined)} formatError={errorText} tone="primary"
      onConfirm={async () => {
        try {
          await rpc("sat04_set_research_state", { p_research: research.id, p_version: transition.version, p_closed: transition.closing, p_confirm: pending });
          reload();
        } catch (error) {
          if (error instanceof SatisfactionError && error.kind === "confirmation") setPending(true);
          throw error;
        }
      }}>{!pending && <button type="button" onClick={() => { setTransition(undefined); reload(); }}>Recarregar pesquisa</button>}</Confirm>}
  </>;
}
