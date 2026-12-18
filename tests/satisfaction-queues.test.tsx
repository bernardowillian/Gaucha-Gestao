// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Queue, Sheets } from "../apps/web/src/modules/satisfaction/Queues";
import { Demo } from "../apps/web/src/modules/satisfaction/Consolidated";
import { rpc } from "../apps/web/src/modules/satisfaction/api";

const auth = vi.hoisted(() => ({ can: vi.fn(() => true), refresh: vi.fn() }));
vi.mock("../apps/web/src/core/auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../apps/web/src/modules/satisfaction/api", async importOriginal => ({
  ...await importOriginal<typeof import("../apps/web/src/modules/satisfaction/api")>(), rpc: vi.fn(),
}));
const research = { id:"r", unit_id:"u", competence:"2026-12-01", name:"Sintética", version:1, closed_at:null };
function fixture() {
  const answers = ["sabor","cheiro"].map((indicator,i) => ({indicator, state:"pending", version:5+i, final_option:null}));
  const form = {id:"f", published:true, research_id:"r", origin:"imported", answers, page_status:"recognized",
    document_id:"doc", page_number:1, created_at:"2026-12-01T00:00:00Z", comment_version:3, comment_state:"pending",
    answer_readings:answers.map(a => ({indicator:a.indicator,attempt:1,suggested_option:"satisfeito"})),
    comment_history:[],answer_history:[],page_attempts:[],page_history:[]};
  const pages = [1,2].map(page_number => ({document_id:"doc",page_number,original_name:"Exemplo.pdf",status:page_number===1?"recognized":"geometry"}));
  vi.mocked(rpc).mockImplementation(async (name,args) => {
    if (name === "sat04_forms") return [form];
    if (name === "sat04_form") return form;
    if (name === "sat05_progress") return {allowed:false};
    if (name === "sat06_pages") return pages;
    if (name === "sat04_review_answer") {
      const answer = answers.find(a => a.indicator === args?.p_indicator)!;
      answer.state = "valid";
      return ++answer.version;
    }
    return [];
  });
}
afterEach(() => { cleanup(); vi.resetAllMocks(); });
describe("SAT-06-R03 · operação consecutiva", () => {
  it("salva dois indicadores da mesma folha com as versões individuais", async () => {
    fixture();
    render(<MemoryRouter><Queue research={research} area="review" batches={[]}/></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText("Decisão do voto"), {target:{value:"satisfeito"}});
    fireEvent.keyDown(screen.getByLabelText("Justificativa"), {key:"Enter",ctrlKey:true});
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sat04_review_answer",expect.objectContaining({p_indicator:"sabor",p_version:5,p_option:"satisfeito"})));
    await screen.findByRole("region",{name:"Cheiro das preparações"});
    fireEvent.change(screen.getByLabelText("Decisão do voto"), {target:{value:"razoavel"}});
    fireEvent.click(screen.getByRole("button",{name:"Salvar"}));
    await screen.findByText(/Nenhuma ocorrência/);
    expect(rpc).toHaveBeenCalledWith("sat04_review_answer",expect.objectContaining({p_indicator:"cheiro",p_version:6,p_option:"razoavel"}));
  });
  it("pular não grava e o leitor não recebe editor", async () => {
    fixture();
    auth.can.mockReturnValue(false);
    render(<MemoryRouter><Queue research={research} area="review" batches={[]}/></MemoryRouter>);
    fireEvent.click(await screen.findByText("Pular"));
    await screen.findByText("2 de 2 nesta página");
    expect(screen.queryByText("Salvar")).toBeNull();
    expect(vi.mocked(rpc).mock.calls.some(([name])=>name==="sat04_review_answer")).toBe(false);
  });
  it("transcreve com a versão do comentário", async () => {
    fixture();
    render(<MemoryRouter><Queue research={research} area="comments" batches={[]}/></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText("Transcrição"),{target:{value:"Exemplo"}});
    fireEvent.click(screen.getByRole("button",{name:"Salvar"}));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sat04_review_comment",expect.objectContaining({p_version:3,p_text:"Exemplo"})));
  });
  it("separa rejeitadas das folhas reconhecidas e permite navegar na conferência", async () => {
    fixture();
    const view = (recovery:boolean) => <MemoryRouter><Sheets research={research} batches={[]} enabled={false} reload={vi.fn()} recovery={recovery}/></MemoryRouter>;
    const {rerender} = render(view(true));
    await screen.findByText("Exemplo.pdf · página 2");
    expect(screen.queryByText("Exemplo.pdf · página 1")).toBeNull();
    rerender(view(false));
    await screen.findByText("Exemplo.pdf · página 1");
    fireEvent.click(screen.getByText("Próxima folha"));
    await screen.findByText("Exemplo.pdf · página 2");
  });
  it("a demonstração não consulta dados da sessão", () => {
    render(<Demo/>);
    expect(screen.getAllByText("Distribuição de respostas")).toHaveLength(1);
    expect(document.querySelectorAll(".sat-segments")).toHaveLength(8);
    expect(document.querySelectorAll(".sat-seven article")).toHaveLength(7);
    expect(document.querySelectorAll(".sat-distribution svg svg").length).toBeGreaterThan(0);
    expect(rpc).not.toHaveBeenCalled();
  });
});
