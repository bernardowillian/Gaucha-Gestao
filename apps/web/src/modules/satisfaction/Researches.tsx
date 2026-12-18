import { Isolation } from "./legacy/Isolation";
import { CampaignDeletion } from "./legacy/CampaignDeletion";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthProvider";
import { Badge, Confirm, Drawer, EmptyState, Form, PageTitle, Table } from "../../shared/ui";
import { listResearches, rpc, SAT_ROOT, SatisfactionError, errorText, type Research, type Unit } from "./api";
import { currentCompetence, formatTimestamp, periodLabel } from "./format";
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
      <Table headers={["Pesquisa", "Unidade", "Competência", "Situação"]}>
        {rows.map(row => <tr key={row.id}>
          <th scope="row"><Link to={`${SAT_ROOT}/researches/${row.id}`}>{row.name}</Link></th>
          <td>{units.find(unit => unit.id === row.unit_id)?.name ?? "Unidade indisponível"}</td>
          <td>{periodLabel(row.competence)}</td><td><Badge>{row.closed_at ? "Concluída" : "Aberta"}</Badge></td>
        </tr>)}
      </Table>
    </section> : <EmptyState title="Nenhuma pesquisa">Ajuste a unidade ou a competência para consultar outro recorte.</EmptyState>}</Result>
    {creating && <ResearchEditor units={allowed} close={() => setCreating(false)}
      saved={id => navigate(`${SAT_ROOT}/researches/${id}`)}/>}
  </>;
}

export function ResearchEditor({ units, close, saved }: {
  units: Unit[]; close: () => void; saved: (id: string) => void;
}) {
  return <Drawer label="Nova pesquisa" onClose={close}>
    <Form onCancel={close} formatError={errorText} onSave={async form => {
      saved(await rpc("sat04_save_research", {
        p_name: form.get("name"), p_competence: `${form.get("competence")}-01`, p_unit: form.get("unit"),
      }));
    }}>
      <label>Unidade<select name="unit" required defaultValue={units.length === 1 ? units[0].id : ""}>
        <option value="">Selecione</option>
        {units.map(unit => <option value={unit.id} key={unit.id}>{unit.name}</option>)}
      </select></label>
      <label>Nome da pesquisa<input name="name" required maxLength={120}/></label>
      <label>Competência<input type="month" name="competence" required defaultValue={currentCompetence()}/></label>
    </Form>
  </Drawer>;
}

export function ResearchHome({ research, unit, reload }: { research: Research; unit: Unit; reload: () => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);
  const [transition, setTransition] = useState<{ version: number; closing: boolean }>();
  const [pending, setPending] = useState(false);
  const [offset, setOffset] = useState(0);
  const history = useData(`${research.id}:${research.version}:${offset}`, signal =>
    rpc("sat04_research_history", { p_research: research.id, p_offset: offset }, signal));
  const manage = can("satisfaction.research.manage", { unit_id: unit.id });
  const closing = !research.closed_at;
  return <>
    <PageTitle title={research.name} description={unit.name + " · " + periodLabel(research.competence)}>
      <Badge>{closing ? "Em andamento" : "Concluída em " + formatTimestamp(research.closed_at)}</Badge>
        {manage && <>
          <button onClick={() => setDeleting(true)}>Excluir pesquisa</button>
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
