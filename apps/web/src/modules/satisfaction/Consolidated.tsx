import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Icon, type IconName } from "../../shared/icons";
import { Modal, Notice } from "../../shared/ui";
import { rpc, SAT_ROOT, type Dashboard, type Research, type Unit } from "./api";
import { formatNumber as number, formatPercent as percent, formatTimestamp, periodLabel } from "./format";
import { indicatorTone } from "./indicatorTone";
import { indicatorsFor, modelName, modelsIn, scaleOf, summarize, type FormModel } from "./model";
import { voteOptions, type Scale } from "./votes";
import { CommentSource } from "./Overview";
import { PageButtons, Result, useData } from "./shared";
import { VoteFace } from "./VoteFace";
import { faceInk, sliceFacePosition, voteDistribution } from "./voteDistribution";
import type { Counts } from "./votes";
import "./consolidated.css";

function Donut({ counts, scale }: { counts: Counts; scale: Scale }) {
  const votes = voteDistribution(counts, scale);
  let start = 0;
  return <div className="sat-distribution">
    <svg viewBox="0 0 320 320" role="img" aria-label={number(counts.valid) + " votos válidos por opção"}>
      <circle cx="160" cy="160" r="122" fill="none" stroke="var(--color-border)" strokeWidth="58"/>
      {votes.filter(v => v.value).map(v => {
        const from = start;
        const fraction = v.value / counts.valid;
        start += fraction;
        const face = sliceFacePosition(160,160,from*360,start*360,93,151);
        return <g key={v.code}>
          <title>{v.name} · {number(v.value)} votos · {percent(v.percent)}</title>
          <circle cx="160" cy="160" r="122" fill="none" stroke={v.color} strokeWidth="58"
            pathLength="1" strokeDasharray={fraction + " " + (1-fraction)} strokeDashoffset={-from} transform="translate(0 320) scale(1 -1)"/>
          {face && <VoteFace code={v.code} x={face.x} y={face.y} width={face.size} height={face.size} color={faceInk(v.code)}/>}
        </g>;
      })}
      <text x="160" y="160" textAnchor="middle" fontSize="36" fontWeight="700">{number(counts.valid)}</text>
      <text x="160" y="185" textAnchor="middle" fontSize="15">votos válidos</text>
    </svg>
    <ul aria-label="Distribuição por opção, quantidade e percentual dos votos válidos">{votes.map(v =>
      <li key={v.code}><VoteFace code={v.code} width={32} height={32} color={faceInk(v.code)} style={{background:v.color}}/>
        <span>{v.name}</span><strong>{number(v.value)}</strong><span>{v.percent === null ? "—" : percent(v.percent)}</span></li>
    )}</ul>
  </div>;
}

function Score({ counts, scale }: { counts: Counts; scale: Scale }) {
  const [help, setHelp] = useState(false);
  const [[, first], [, second]] = voteOptions(scale);
  const { muito_satisfeito: very, satisfeito: good } = counts.distribution;
  return <section className="sat-overall" data-tone={indicatorTone(counts.satisfaction)} aria-label="Satisfação geral">
    <div className="sat-head"><h2><Icon name="actionPlan"/>Satisfação geral</h2>
      <button aria-haspopup="dialog" onClick={() => setHelp(true)}><Icon name="info"/>Como calculamos?</button></div>
    <strong>{percent(counts.satisfaction)}</strong><p>Percentual de avaliações favoráveis</p>
    {help && <Modal title="Como calculamos a satisfação?" closeOnBackdrop onClose={() => setHelp(false)}>
      <div className="sat-explain">
        <p>Consideramos favoráveis as avaliações {first} e {second}. O índice mostra a proporção dessas avaliações entre todos os votos válidos.</p>
        <dl>{[[first,very],[second,good],["Avaliações favoráveis",very+good],["Votos válidos",counts.valid]].map(([label,value]) =>
          <div key={label}><dt>{label}</dt><dd>{number(Number(value))}</dd></div>)}</dl>
        <p className="sat-equation">{counts.valid ? "(" + number(very) + " + " + number(good) + ") ÷ " + number(counts.valid) + " × 100 = " + percent(counts.satisfaction)
          : "Não é possível calcular o índice sem votos válidos."}</p>
        <p>Campos em branco, pendentes, inválidos e excluídos não entram no cálculo.</p>
        <div className="actions"><button className="primary" onClick={() => setHelp(false)}>Entendi</button></div>
      </div>
    </Modal>}
  </section>;
}

function Sample({ data, counts, researches }: { data: Dashboard; counts: Counts; researches: number }) {
  const cards: [IconName,string,number,string][] = [
    ["audit","Formulários respondidos",data.forms,number(data.imported)+" de PDF · "+number(data.manual)+" manuais"+(data.recovered ? " · "+number(data.recovered)+" recuperados" : "")],
    ["success","Votos válidos",counts.valid,"Respostas contabilizadas"],
    ["file","Em branco",counts.blank,"Campos sem resposta"],
    ["warning","Pendências",counts.pending,counts.pending_percent === null ? "Sem campos na amostra" : percent(counts.pending_percent)+" dos campos"],
    ["error","Votos excluídos",counts.excluded,"Votos desconsiderados"],
    ["logs","Pesquisas cadastradas",researches,"Inclui pesquisas sem formulários"],
    ["sectors","Lotes importados",data.batches,"Envios registrados no recorte"],
  ];
  return <div className="sat-seven" role="group" aria-label="Resumo da amostra">{cards.map(([icon,label,value,detail]) =>
    <article className="card" key={label}><h3><Icon name={icon}/>{label}</h3><strong>{number(value)}</strong><span>{detail}</span></article>
  )}</div>;
}

const criteria: Record<string, [IconName,string?]> = {
  pratos_dia: ["audit","Pratos do dia"], apresentacao: ["search","Apresentação visual"], temperatura: ["costs","Temperatura"],
  cheiro: ["sectors","Cheiro"], sabor: ["actionPlan","Sabor"], higiene_alimentos: ["roles","Higiene dos alimentos"],
  atendimento: ["users","Atendimento"], higiene_utensilios: ["success","Higiene de utensílios"],
  m02_variedade: ["audit"], m02_pontualidade: ["logs"], m02_integridade: ["file"], m02_apresentacao: ["search"],
  m02_temperatura: ["costs"], m02_sabor_aroma: ["actionPlan"], m02_higiene_alimentos: ["roles"],
  m02_apresentacao_equipe: ["users"], m02_cordialidade: ["users"], m02_higiene_utensilios: ["success"],
};

function Indicators({ data, model, suffix }: { data: Dashboard; model: FormModel; suffix: string }) {
  const [order,setOrder] = useState("form");
  const [[, first], [, second]] = voteOptions(model);
  const rows = indicatorsFor(model).map(([key,label]) => ({
    key,label,icon:criteria[key][0],name:criteria[key][1] ?? label,counts:summarize(data.groups.filter(g => g.indicator === key))
  }));
  const sorted = [...rows];
  if (order !== "form") sorted.sort((a,b) => {
    const x = a.counts.satisfaction, y = b.counts.satisfaction;
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return order === "highest" ? y-x : x-y;
  });
  return <>
    <section><h2>Satisfação favorável por critério{suffix}</h2>
      <p>Percentual de “{first}” e “{second}” entre os votos válidos de cada critério.</p>
      <div className="sat-criteria">{rows.map(({key,name,icon,counts:c}) =>
        <article className="card" key={key} data-tone={indicatorTone(c.satisfaction)}>
          <h3><Icon name={icon}/>{name}</h3><strong>{percent(c.satisfaction)}</strong>
          <div aria-hidden="true"><span style={{width:(c.satisfaction ?? 0)+"%"}}/></div>
          <span>{number(c.distribution.muito_satisfeito+c.distribution.satisfeito)} de {number(c.valid)} votos válidos</span>
        </article>)}</div>
    </section>
    <section className="card"><div className="sat-head">
      <div><h2>Satisfação por indicador{suffix}</h2><p>Distribuição dos votos válidos por critério.</p></div>
      <select aria-label={"Ordem dos indicadores" + suffix} value={order} onChange={e => setOrder(e.target.value)}>
        <option value="form">Ordem do formulário</option><option value="highest">Maior satisfação</option><option value="lowest">Menor satisfação</option>
      </select></div>
      {sorted.map(({key,label,counts:c}) => {
        const votes = voteDistribution(c, model);
        return <article className="sat-criterion" key={key}>
          <div className="sat-head"><h3>{label}</h3><strong data-tone={indicatorTone(c.satisfaction)}>{percent(c.satisfaction)}</strong></div>
          <p>{number(c.valid)} votos válidos</p>
          {!!c.valid && <div className="sat-segments" aria-hidden="true">{votes.filter(v => v.value).map(v =>
            <span key={v.code} title={v.name+" · "+percent(v.percent)} style={{width:v.percent+"%",background:v.color,color:faceInk(v.code)}}>{(v.percent ?? 0) >= 7 ? percent(v.percent) : ""}</span>)}</div>}
          <ul aria-label="Distribuição do indicador">{votes.map(v => <li key={v.code}>
            <i style={{background:v.color}}/>{v.name} <strong>{number(v.value)}</strong> ({v.percent === null ? "—" : percent(v.percent)})</li>)}</ul>
        </article>;
      })}
    </section>
  </>;
}

function Comments({ data, offset, move, href }: {data:Dashboard;offset:number;move:(n:number)=>void;href:string}) {
  const [source,setSource] = useState("");
  const [term,setTerm] = useState("");
  const rows = data.comments.filter(c => c.text.toLocaleLowerCase("pt-BR").includes(term.trim().toLocaleLowerCase("pt-BR")));
  return <section className="card"><div className="sat-head">
    <div><h2>Comentários dos entrevistados</h2><p>Opiniões registradas nas pesquisas de satisfação.</p></div>
    <Link className="button-link" to={href}>Visualizar todos os comentários</Link></div>
    <p>{data.comments_registered} transcritos · {data.comments_pending} aguardando transcrição</p>
    {!!data.comments.length && <label>Buscar nos comentários desta página<input type="search" value={term} onChange={e => setTerm(e.target.value)}/></label>}
    <div className="sat-grid">{rows.map(row => <article key={row.form_id}>
      <span>{formatTimestamp(row.first_transcribed_at)}</span><p className="sat-text">{row.text}</p>
      <button onClick={() => setSource(row.form_id)}>Ver original</button>
    </article>)}</div>
    {!rows.length && <p>{term ? "Nenhum comentário encontrado." : "Nenhum comentário transcrito para esta seleção."}</p>}
    <PageButtons previous={offset ? () => move(Math.max(0,offset-30)) : undefined} next={offset+30<data.comments_registered ? () => move(offset+30) : undefined}/>
    {source && <Modal title="Comentário original" wide closeOnBackdrop onClose={() => setSource("")}>
      <div className="sat-explain"><CommentSource id={source}/><h3>Comentário transcrito</h3>
        <p className="sat-text">{rows.find(r => r.form_id===source)?.text}</p>
        <Link to={SAT_ROOT+"/forms/"+source}>Abrir formulário</Link></div>
    </Modal>}
  </section>;
}

function Analysis({ data, researches, children }: { data: Dashboard; researches: number; children?: ReactNode }) {
  const [help,setHelp] = useState(false);
  const counts = summarize(data.groups);
  const models = modelsIn(data.groups.map(g => g.indicator));
  const scale = scaleOf(models);
  return <>
    {data.provisional && <Notice tone="warning">Resultados provisórios. {counts.pending} votos pendentes · {data.comments_pending} comentários pendentes · {data.batches_unconfirmed} lotes sem confirmação · {data.batches_incomplete} incompletos.</Notice>}
    <Score counts={counts} scale={scale}/>
    <Sample data={data} counts={counts} researches={researches}/>
    <section className="card"><div className="sat-head"><div><h2>Distribuição de respostas</h2><p>Votos válidos por opção de resposta.</p></div>
      <button aria-haspopup="dialog" onClick={() => setHelp(true)}><Icon name="info"/>Entenda os dados</button></div>
      <Donut counts={counts} scale={scale}/>
      {help && <Modal title="Entenda os dados da pesquisa" closeOnBackdrop onClose={() => setHelp(false)}>
        <div className="sat-explain"><p>Cada formulário tem os critérios do seu modelo: oito no Modelo 01 e dez no Modelo 02. Cada resposta válida conta uma vez na distribuição. A porcentagem de cada opção usa o total de votos válidos do recorte.</p>
          <p>Brancos não têm marcação. Pendências aguardam revisão. Votos inválidos e excluídos ficam fora do índice. Um resultado provisório pode mudar após a conferência.</p></div>
      </Modal>}
    </section>
    {models.map(model => <Indicators key={model} data={data} model={model} suffix={models.length > 1 ? " · " + modelName(model) : ""}/>)}
    {children}
    <section className="card"><h2>Amostra analisada</h2><p>{number(counts.valid)} votos válidos · {number(counts.blank+counts.pending+counts.invalid+counts.excluded)} campos fora do índice · {number(counts.invalid)} inválidos</p></section>
  </>;
}

export function Demo() {
  const data: Dashboard = {
    forms: 10, manual: 10, imported: 0, recovered: 0, batches: 0, batches_incomplete: 0,
    batches_unconfirmed: 0, comments_pending: 0, comments_registered: 0, comments: [], provisional: false,
    groups: indicatorsFor().flatMap(([indicator],i) => [
      {indicator, state:"valid", option:"muito_satisfeito",total:4},
      {indicator, state:"valid", option:"satisfeito",total:5-i%4},
      {indicator, state:"valid", option:"razoavel",total:1+i%4}
    ])
  };
  return <div className="sat-consolidated"><Notice>Demonstração com dados sintéticos. Esta amostra não altera os resultados das unidades.</Notice>
    <Analysis data={data} researches={1}/></div>;
}

export function Consolidated({ units, researches }: { units: Unit[]; researches: Research[] }) {
  const [params,setParams] = useSearchParams();
  const unit = params.get("unit") ?? "", research = params.get("research") ?? "";
  const offset = Number(params.get("comments") || 0);
  const options = researches.filter(r => !unit || r.unit_id === unit);
  const valid = (!unit || units.some(u => u.id === unit)) && (!research || options.some(r => r.id === research))
    && Number.isSafeInteger(offset) && offset >= 0 && offset <= 2147483617;
  const key = [unit,research,offset,valid].join(":");
  const query = useData(key, signal => valid ? rpc("sat04_dashboard", {
    p_unit:unit || null, p_research:research || null, p_comments_offset:offset
  },signal) : Promise.resolve(null),15000);
  function change(name:string,value:string) {
    const next = new URLSearchParams(params);
    next.delete("comments");
    if (name === "unit") next.delete("research");
    if (value) next.set(name,value); else next.delete(name);
    setParams(next);
  }
  return <div className="sat-consolidated">
    <section className="card sat-analysis">
      <p><Icon name="filter"/>Os filtros deste painel são independentes da busca e dos filtros dos cards de unidades.</p>
      <div><label>Unidade<select value={unit} onChange={e => change("unit",e.target.value)}>
        <option value="">Todas as unidades</option>{units.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label>Pesquisa<select value={research} onChange={e => change("research",e.target.value)}>
          <option value="">Todas as pesquisas</option>{options.map(r => <option key={r.id} value={r.id}>{r.name} · {periodLabel(r.competence)}</option>)}</select></label>
      </div>
    </section>
    <Result query={query} label="Carregando resultados consolidados…">{data => {
      if (!data) return <Notice>Filtros indisponíveis. <button onClick={() => change("unit","")}>Limpar filtros</button></Notice>;
      return <Analysis data={data} researches={research ? 1 : options.length}>
        <Comments key={key} data={data} offset={offset} move={n => change("comments",String(n))} href={SAT_ROOT+"/comments?"+new URLSearchParams({unit,research})}/>
      </Analysis>;
    }}</Result>
  </div>;
}
