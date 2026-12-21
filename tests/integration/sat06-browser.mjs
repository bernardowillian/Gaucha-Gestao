import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:5173";
const gateway = "http://127.0.0.1:54321";
const project = process.argv[2];
assert.ok(project === "gaucha-gestao-local" || process.env.GITHUB_ACTIONS === "true" &&
  /^gg-identity-ci-\d+-\d+$/.test(project ?? ""), "Destino SAT-06 não autorizado");
const input = JSON.parse(readFileSync(0, "utf8"));
const researchName = `SAT-06 Sintética ${randomUUID().slice(0, 8)}`;
const pdf = Buffer.concat([Buffer.from(input.pdf, "base64"), Buffer.from(`\n% SAT06-${randomUUID()}\n%%EOF\n`)]);
const viewport = { width: 1366, height: 900 };
let vite, browser, phase = "configuração";

async function waitFor(check, message) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await delay(150);
  }
  throw new Error(message);
}

async function actorPage(actor, screen = viewport) {
  const page = await browser.newPage({ viewport: screen, hasTouch: screen.width < 600 });
  page.setDefaultTimeout(20000);
  await login(page, actor);
  return page;
}
async function login(page, actor) {
  await page.goto(origin);
  await page.getByLabel(/^E-mail$/).fill(actor.email);
  await page.getByLabel(/^Senha$/).fill(actor.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.locator("main#main").waitFor();
}
function capture(page, name) {
  if (input.screenshots) return page.screenshot({
    path: join(input.screenshots, name + ".png"), fullPage: true,
    style: ".announcement-slot { display: none !important; }",
  });
}
async function token(actor) {
  const response = await fetch(gateway + "/auth/v1/token?grant_type=password", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: actor.email, password: actor.password }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).access_token;
}
async function rpc(name, bearer, payload) {
  const response = await fetch(gateway + "/rest/v1/rpc/" + name, {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => null);
  assert.equal(response.status, 200, `RPC ${name} HTTP ${response.status} (${data?.code ?? "-"})`);
  return data;
}
const click = (page, name) => page.getByRole("button", { name, exact: true }).click();

try {
  if (project !== "gaucha-gestao-local") {
    vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "apps/web", "--config", "apps/web/vite.config.ts",
      "--strictPort", "--host", "127.0.0.1"], {
      env: { ...process.env, VITE_SUPABASE_URL: gateway, VITE_GG_IDENTITY_ENABLED: "true",
        VITE_SUPABASE_PUBLISHABLE_KEY: input.anon },
      stdio: "ignore",
    });
  }
  await waitFor(async () => (await fetch(origin).catch(() => null))?.ok, "Vite SAT-06 indisponível");
  browser = await chromium.launch();

  phase = "menu, estado vazio e criação";
  const manager = await actorPage(input.manager);
  const menu = manager.getByRole("navigation", { name: "Navegação principal" });
  await menu.getByRole("button", { name: "Qualidade", exact: true }).press("Enter");
  const homeCalls = [];
  const trackHome = request => {
    const name = new URL(request.url()).pathname.split("/").at(-1);
    if (name.startsWith("sat0")) homeCalls.push(name);
  };
  manager.on("request", trackHome);
  await menu.getByRole("link", { name: "Pesquisa de Satisfação", exact: true }).press("Enter");
  assert.equal(await menu.locator('a[href="/satisfaction"]').count(), 1);
  await manager.locator(".unit-card-link").first().waitFor();
  assert.deepEqual(homeCalls.sort(), ["sat06_overview", "sat06_units"]);
  homeCalls.length = 0;
  const updated = manager.waitForResponse(r => r.url().endsWith("/rpc/sat06_overview"));
  await manager.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await updated;
  manager.off("request", trackHome);
  assert.deepEqual(homeCalls.sort(), ["sat06_overview", "sat06_units"]);
  assert.equal(await menu.getByRole("link", { name: "Unidades", exact: true }).count(), 0);
  assert.equal(await manager.getByText("Gerenciar unidades").count(), 0);
  assert.equal(await manager.locator(".home-pending :is(details,button,a)").count(), 0);
  await manager.goto(origin + "/satisfaction/researches");
  await manager.getByRole("heading", { name: "Pesquisas", exact: true }).waitFor();
  const month = manager.getByLabel("Competência", { exact: true });
  await month.fill("2096-03");
  await manager.getByRole("heading", { name: "Nenhuma pesquisa" }).waitFor();
  await capture(manager, "01-pesquisas-vazio");
  await month.fill("");
  await click(manager, "Nova pesquisa");
  const drawer = manager.getByRole("dialog", { name: "Nova pesquisa" });
  await drawer.getByLabel("Nome da pesquisa").fill(researchName + " inicial");
  await drawer.getByLabel("Competência").fill("2096-02");
  const response = manager.waitForResponse(res => res.url().endsWith("/sat04_save_research"));
  await drawer.getByRole("button", { name: "Salvar", exact: true }).press("Enter");
  assert.equal((await response).status(), 200);
  await click(manager, "Editar pesquisa");
  const editor = manager.getByRole("dialog", { name: "Editar pesquisa" });
  assert.equal(await editor.getByLabel("Nome da pesquisa").inputValue(), researchName + " inicial");
  await editor.getByLabel("Nome da pesquisa").fill(researchName);
  await editor.getByRole("button", { name: "Salvar", exact: true }).click();
  await manager.getByRole("heading", { name: researchName, exact: true }).waitFor();
  const root = new URL(manager.url()).pathname;
  const research = root.split("/").at(-1);
  let bearer = await token(input.manager);

  phase = "lançamento manual e conflito real de versão";
  const tabs = manager.getByRole("navigation", { name: "Áreas da pesquisa" });
  assert.deepEqual(await tabs.getByRole("link").allTextContents(), ["Visão geral", "Importar PDFs", "Recuperação de páginas",
    "Cadastro manual", "Revisão de votos", "Comentários", "Relatórios e exportação", "Conferência por página"]);
  await tabs.getByRole("link", { name: "Cadastro manual", exact: true }).press("Enter");
  await manager.getByRole("group", { name: /Satisfação com os pratos/ }).getByRole("radio", { name: "Satisfeito", exact: true }).check();
  await manager.getByLabel("Comentário opcional").fill("Comentário inicial sintético");
  await click(manager, "Registrar formulário");
  await manager.getByRole("heading", { name: "Formulário manual" }).waitFor();
  const manualPath = new URL(manager.url()).pathname;
  const form = manualPath.split("/").at(-1);
  await click(manager, "Revisar comentário");
  const comment = manager.getByRole("dialog", { name: "Revisar comentário" });
  await comment.getByRole("textbox", { name: "Transcrição", exact: true }).fill("Rascunho sintético preservado");
  await rpc("sat04_review_comment", bearer, { p_form: form, p_version: 1, p_state: "transcribed", p_text: "Alteração concorrente sintética" });
  await comment.getByRole("button", { name: "Salvar", exact: true }).click();
  await manager.getByText(/operação encontrou um conflito/).waitFor();
  assert.equal(await comment.getByRole("textbox", { name: "Transcrição", exact: true }).inputValue(), "Rascunho sintético preservado");
  await comment.getByRole("button", { name: "Recarregar estado atual" }).click();
  await manager.getByText(/Comentário vigente.*Alteração concorrente/).waitFor();
  await comment.getByRole("button", { name: "Salvar e próximo" }).click();
  await manager.getByText("Rascunho sintético preservado", { exact: true }).first().waitFor();
  await capture(manager, "02-formulario-manual");

  phase = "filtros, resultado e falha de rede";
  await manager.route("**/rest/v1/rpc/sat04_dashboard", route => route.abort(), { times: 1 });
  await manager.goto(origin + "/satisfaction/overview?research=" + research);
  await manager.getByText(/conexão com o servidor falhou/).waitFor();
  await click(manager, "Tentar novamente");
  const panel = manager.locator("#sat-results");
  await panel.locator(".sat-seven").waitFor();
  assert.equal(new URL(manager.url()).pathname, "/satisfaction");
  assert.equal(await panel.getByRole("combobox", { name: /^Pesquisa/ }).inputValue(), research);
  assert.deepEqual(await panel.locator(".sat-analysis label").evaluateAll(labels => labels.map(l => l.firstChild.textContent)), ["Unidade","Pesquisa"]);
  assert.deepEqual(await panel.locator(".sat-seven h3").allTextContents(), ["Formulários respondidos", "Votos válidos",
    "Em branco", "Pendências", "Votos excluídos", "Pesquisas cadastradas", "Lotes importados"]);
  assert.equal(await panel.locator(".sat-overall > strong").innerText(), "100%");
  assert.equal(await panel.locator(".sat-distribution li svg").count(), 5);
  const help = panel.getByRole("button", { name: "Como calculamos?" });
  await help.press("Enter");
  const calculation = manager.getByRole("dialog", { name: "Como calculamos a satisfação?" });
  await calculation.getByText(/× 100 = 100%/).waitFor();
  await manager.keyboard.press("Escape");
  await calculation.waitFor({ state: "hidden" });
  assert.ok(await help.evaluate(button => button === document.activeElement));
  await capture(manager, "03-visao-geral");

  phase = "R03 · unidade e navegação contextual";
  await manager.goto(origin + "/satisfaction");
  await manager.locator(".unit-card-link").first().waitFor();
  await capture(manager, "r03-unidades");
  const [current] = await rpc("sat04_researches", bearer, { p_research: research });
  await manager.locator('a[href="/satisfaction#unidades/' + current.unit_id + '"]').press("Enter");
  const unitTabs = manager.getByRole("navigation", { name: "Abas da unidade" });
  await unitTabs.waitFor();
  assert.equal(await manager.getByRole("button", { name: "Editar unidade" }).count(), 0);
  await unitTabs.getByText("Evolução").press("Enter");
  await manager.getByRole("heading", { name: "Evolução da satisfação" }).waitFor();
  await unitTabs.getByText("Pesquisas").press("Enter");
  await manager.getByLabel("Buscar por nome").fill(researchName);
  await manager.locator(".campaign-card h2 a").filter({ hasText: researchName }).press("Enter");
  await manager.locator(".satisfaction-value").waitFor();
  await manager.goBack();
  assert.equal(await manager.getByLabel("Buscar por nome").inputValue(), researchName);
  for (const area of ["visao-geral", "importar", "recuperacao", "cadastro-manual", "revisao", "comentarios", "relatorios", "conferencia"]) {
    await manager.goto(origin + "/satisfaction#pesquisas/" + research + "/" + area);
    await manager.getByRole("navigation", { name: "Abas da pesquisa" }).locator('[aria-current="page"]').waitFor();
    await manager.locator(".legacy-body .campaign-header h1").waitFor();
    await capture(manager, "original-" + area);
  }
  for (const area of ["recovery", "review", "comments", "reports", "audit"]) {
    await manager.goto(origin + root + "/" + area);
    await tabs.locator('[aria-current="page"]').waitFor();
    await manager.locator("main h2").first().waitFor();
    await capture(manager, "r03-" + area);
  }

  phase = "upload real com perda de resposta, recibo, worker e duplicidade";
  await manager.goto(origin + root + "/digitization");
  await manager.getByRole("heading", { name: "Enviar PDFs" }).waitFor();
  const file = { name: "SAT-06 Sintética.pdf", mimeType: "application/pdf", buffer: pdf };
  await manager.getByLabel("Arquivos PDF").setInputFiles(file);
  await manager.getByLabel("Nome do lote", { exact: true }).fill("Lote Único");
  await manager.getByLabel("Folhas físicas esperadas").fill("96");
  const uploads = "**/api/satisfaction/v1/researches/*/uploads";
  const receipt = "**/rest/v1/rpc/sat06_upload_receipt";
  // Simula a versão obsoleta no fio. A rejeição e a verificação de chave são reais.
  await manager.route(uploads, async route => {
    const headers = route.request().headers();
    await route.continue({ headers: { ...headers, "if-match": String(Number(headers["if-match"]) + 1) } });
  }, { times: 1 });
  await click(manager, "Enviar PDFs");
  await manager.getByText(/Pesquisa ou lote alterado/).waitFor();
  assert.equal(await manager.getByRole("button", { name: "Consultar recibo" }).count(), 0);
  let acceptedKey;
  await manager.route(uploads, async route => {
    if (route.request().method() !== "POST") return route.continue();
    acceptedKey = route.request().headers()["idempotency-key"];
    const result = await route.fetch();
    assert.equal(result.status(), 200);
    await route.abort();
  });
  await click(manager, "Enviar PDFs");
  await manager.getByText(/envio ficou sem confirmação/i).waitFor();
  await manager.unroute(uploads);
  await manager.reload();
  await manager.getByLabel("Arquivos PDF").setInputFiles({ ...file, buffer: Buffer.concat([pdf, Buffer.from("x")]) });
  await click(manager, "Repetir mesmo envio");
  await manager.getByText(/Selecione os mesmos PDFs/).waitFor();
  await manager.route(receipt, route => route.fulfill({ json: [] }), { times: 1 });
  await click(manager, "Consultar recibo");
  await manager.getByText(/Recibo ainda incompleto/).waitFor();
  await manager.route(receipt, route => route.abort(), { times: 1 });
  await click(manager, "Consultar recibo");
  await manager.getByText(/conexão com o servidor falhou/).waitFor();
  await manager.getByLabel("Arquivos PDF").setInputFiles(file);
  const replay = manager.waitForResponse(res => res.url().endsWith("/uploads") && res.request().method() === "POST");
  await click(manager, "Repetir mesmo envio");
  const repeated = await replay;
  assert.equal(repeated.status(), 202);
  assert.ok(acceptedKey);
  assert.equal(repeated.request().headers()["idempotency-key"], acceptedKey);
  await manager.getByText(/servidor já conhece esta abertura/).waitFor();
  phase = "recibo do próprio titular após logout e nova sessão";
  await manager.locator(".sidebar").getByRole("button", { name: "Sair", exact: true }).click();
  await manager.getByLabel(/^E-mail$/).waitFor();
  await login(manager, input.manager);
  bearer = await token(input.manager);
  await manager.goto(origin + root + "/digitization");
  await manager.getByLabel("Arquivos PDF").setInputFiles(file);
  await click(manager, "Repetir mesmo envio");
  await manager.getByText(/A abertura pode ter expirado/).waitFor();
  await click(manager, "Consultar recibo");
  await manager.getByText("Arquivo 1 · Recebido para processamento").waitFor();
  await manager.getByLabel("Arquivos PDF").setInputFiles(file);
  await click(manager, "Enviar PDFs");
  await manager.getByText("Arquivo 1 · PDF duplicado").waitFor();
  await manager.getByRole("cell", { name: /Processado/ }).first().waitFor({ timeout: 65000 });
  const [initialBatch] = await rpc("sat06_batches", bearer, { p_research: research });
  assert.equal(initialBatch.name, "Lote Único");
  assert.equal(initialBatch.expected_sheets, 96);
  phase = "conflito de lote e complementação";
  await manager.getByLabel("Destino").selectOption(initialBatch.id);
  await manager.route(uploads, async route => {
    const headers = route.request().headers();
    await route.continue({ headers: { ...headers, "x-batch-version": String(initialBatch.version + 1) } });
  }, { times: 1 });
  await manager.getByLabel("Arquivos PDF").setInputFiles(file);
  await click(manager, "Enviar PDFs");
  await manager.getByText(/Pesquisa ou lote alterado/).waitFor();
  const additional = Buffer.concat([pdf, Buffer.from(`\n% complementacao-${randomUUID()}\n%%EOF\n`)]);
  await manager.getByLabel("Arquivos PDF").setInputFiles({ ...file, name: "Complemento sintético.pdf", buffer: additional });
  await click(manager, "Enviar PDFs");
  await manager.getByText("Arquivo 1 · Recebido para processamento").waitFor();
  await waitFor(async () => (await rpc("sat06_jobs", bearer, { p_research: research }))
    .filter(job => job.batch_id === initialBatch.id && job.state === "complete").length === 2,
  "Complementação do lote SAT-06 não concluída");
  assert.equal((await rpc("sat06_batches", bearer, { p_research: research })).length, 1);
  await capture(manager, "04-digitalizacao");

  phase = "conferência, recuperação, custódia e releitura";
  const pages = await rpc("sat06_pages", bearer, { p_research: research });
  const original = pages.find(page => page.page_number === 1);
  const rejected = pages.find(page => page.page_number === 2);
  assert.ok(original?.form_id && rejected && ["failed", "geometry"].includes(rejected.status));
  const firstPage = `${root}/pages/${original.document_id}/${original.page_number}`;
  await manager.goto(origin + firstPage);
  await click(manager, "Consultar PDF original");
  const download = manager.getByRole("link", { name: "Abrir PDF original em outra aba" });
  await download.waitFor();
  assert.match(await download.getAttribute("href"), /^blob:/);
  const evidenceName = manager.getByRole("button", { name: /Recorte do comentário/ }).first();
  await evidenceName.click();
  await manager.getByRole("img", { name: /Recorte do comentário/ }).waitFor();
  await capture(manager, "05-evidencias");
  await manager.getByRole("link", { name: "Conferir formulário" }).click();
  await manager.getByRole("heading", { name: "Formulário digitalizado" }).waitFor();
  await capture(manager, "06-conferencia");
  await manager.goto(origin + `${root}/pages/${rejected.document_id}/${rejected.page_number}`);
  await click(manager, "Recuperar respostas");
  const recovery = manager.getByRole("dialog", { name: "Salvar recuperação" });
  await recovery.getByLabel(/Satisfação com os pratos/).selectOption("satisfeito");
  await recovery.getByRole("button", { name: "Salvar", exact: true }).click();
  await manager.getByText("Recuperada", { exact: true }).waitFor();
  await capture(manager, "07-recuperacao");
  await click(manager, "Desfazer recuperação");
  const undo = manager.getByRole("dialog", { name: "Desfazer recuperação" });
  await undo.getByLabel("Justificativa").fill("Revisão sintética pelo ensaio");
  await undo.getByRole("button", { name: "Salvar", exact: true }).click();
  await manager.getByText("Pendente", { exact: true }).waitFor();
  await click(manager, "Solicitar nova leitura");
  const reading = manager.getByRole("dialog", { name: "Solicitar nova leitura" });
  await reading.getByLabel("Justificativa").fill("Nova leitura de página sintética");
  await reading.getByRole("button", { name: "Salvar", exact: true }).click();
  await waitFor(async () => (await rpc("sat06_jobs", bearer, { p_research: research }))
    .some(job => job.page_number === 2 && job.state === "complete"), "Releitura SAT-06 não concluída");
  await manager.goto(origin + `${root}/review?batch=${original.batch_id}&mode=pages`);
  await click(manager, "Finalizar conferência");
  const confirmBatch = manager.getByRole("dialog", { name: /Finalizar conferência do lote/ });
  if (await confirmBatch.getByLabel("Justificativa").count()) await confirmBatch.getByLabel("Justificativa").fill("Lote sintético conferido com pendência registrada");
  await confirmBatch.getByRole("button", { name: "Confirmar", exact: true }).click();
  await manager.getByText(/Finalizado em/).waitFor();

  phase = "conclusão, reabertura e comentários";
  await manager.goto(origin + root);
  await click(manager, "Concluir pesquisa");
  const close = manager.getByRole("dialog", { name: "Concluir pesquisa" });
  await close.getByRole("button", { name: "Confirmar", exact: true }).click();
  const next = manager.getByText(/Existem pendências/);
  await waitFor(async () => await next.isVisible() || await manager.getByRole("button", { name: "Reabrir pesquisa" }).isVisible(),
    "Conclusão não refletida na interface");
  if (await next.isVisible()) await close.getByRole("button", { name: "Confirmar", exact: true }).click();
  await click(manager, "Reabrir pesquisa");
  await manager.getByRole("dialog", { name: "Reabrir pesquisa" }).getByRole("button", { name: "Confirmar", exact: true }).click();
  await manager.goto(origin + "/satisfaction/comments?research=" + research);
  await manager.getByText("Rascunho sintético preservado", { exact: true }).waitFor();
  await capture(manager, "08-comentarios");

  if (input.viewer && input.other) {
    phase = "Viewer, outra unidade e celular";
    const viewer = await actorPage(input.viewer, { width: 375, height: 812 });
    await viewer.goto(origin + manualPath);
    await viewer.getByRole("heading", { name: "Formulário manual" }).waitFor();
    assert.equal(await viewer.getByRole("button", { name: "Revisar comentário" }).count(), 0);
    assert.ok(await viewer.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await capture(viewer, "09-leitor-celular");
    const other = await actorPage(input.other);
    await other.goto(origin + firstPage);
    await other.getByRole("heading", { name: "Registro indisponível" }).waitFor();
    assert.equal(await other.getByRole("button", { name: "Consultar PDF original" }).count(), 0);
  }

  if (project !== "gaucha-gestao-local") {
    phase = "SAT-06-R02 · navegação do administrador global";
    const admin = await actorPage(input.admin);
    const navigation = admin.getByRole("navigation", { name: "Navegação principal" });
    await navigation.getByRole("button", { name: "Qualidade", exact: true }).click();
    assert.equal(await navigation.getByRole("button", { name: "Pesquisa de Satisfação", exact: true }).count(), 0);
    await navigation.locator('a[href="/satisfaction"]').click();
    await admin.locator('a[href="/satisfaction#unidades/' + input.units[0] + '"]').click();
    await admin.getByRole("button", { name: "Nova pesquisa", exact: true }).waitFor();
    const adminToken = await token(input.admin);
    const units = await rpc("sat06_units", adminToken, {});
    for (const unit of input.units) assert.ok(units.some(row => row.id === unit));
    await admin.goto(origin + root + "/digitization");
    await admin.getByLabel("Arquivos PDF").waitFor();

    phase = "SAT-06-R02 · concessão e revogação na Administração";
    await admin.goto(origin + "/admin/users");
    await admin.getByPlaceholder("Nome ou e-mail").fill("SAT-06 target");
    await click(admin, "Atribuições de SAT-06 target");
    const dialog = admin.getByRole("dialog", { name: /Atribuições · SAT-06 target/ });
    const target = await token(input.target);
    const visible = () => rpc("sat06_units", target, {});
    assert.deepEqual(await visible(), []);
    for (const role of ["Satisfaction Manager", "Satisfaction Viewer"]) {
      phase = "SAT-06-R02 · " + role;
      await dialog.locator('select[name="role"]').selectOption({ label: role });
      await dialog.locator('select[name="scope"]').selectOption("unit");
      await dialog.locator('select[name="unit"]').selectOption(input.units[0]);
      await click(dialog, "Salvar");
      const revoke = dialog.getByRole("button", { name: new RegExp("^Revogar " + role) });
      await revoke.waitFor();
      assert.deepEqual((await visible()).map(row => row.id), [input.units[0]]);
      await revoke.click();
      await click(admin.getByRole("dialog", { name: "Revogar atribuição" }), "Confirmar");
      await revoke.waitFor({ state: "detached" });
      assert.deepEqual(await visible(), []);
    }
    phase = "SAT-06-R07 · exclusão individual, falha parcial e retomada";
    const imports = origin + "/satisfaction#pesquisas/" + research + "/importar";
    async function selectBatch(id) {
      await admin.goto(imports);
      await admin.getByRole("combobox", { name: "Lote", exact: true }).selectOption(id);
      await admin.getByRole("button", { name: "Excluir lote", exact: true }).waitFor();
    }
    async function removeImport(label, interrupt = false) {
      await admin.getByRole("button", { name: "Excluir " + label, exact: true }).first().click();
      const modal = admin.getByRole("dialog");
      const phrase = "excluir " + label.toLowerCase();
      await modal.getByLabel("Digite “" + phrase + "”").fill(phrase);
      await modal.getByRole("checkbox").check();
      if (interrupt) await admin.route("**/storage/v1/object/satisfaction-*", route =>
        route.request().method() === "DELETE" ? route.abort() : route.continue());
      await click(modal, "Excluir " + label + " definitivamente");
      if (interrupt) {
        await modal.getByText("Retomar exclusão").waitFor();
        await admin.unroute("**/storage/v1/object/satisfaction-*");
        await admin.reload();
        await selectBatch(initialBatch.id);
        await admin.getByRole("button", { name: "Excluir PDF", exact: true }).first().click();
        await click(modal, "Retomar exclusão");
      }
      await modal.getByText(/Recibo de exclusão/).waitFor();
      await click(modal, "Voltar às importações");
    }
    const batchRows = () => rpc("sat06_batches", adminToken, { p_research: research });
    await selectBatch(initialBatch.id);
    await removeImport("PDF", true);
    await waitFor(async () => await admin.getByRole("button", { name: "Excluir PDF", exact: true }).count() === 1,
      "PDF remanescente ausente");
    const [partial] = await batchRows();
    assert.ok(partial.incomplete && !partial.is_empty && partial.expected_sheets === 96 && !partial.finalized_at);
    await removeImport("PDF");
    await admin.getByText("Este lote está sem documentos.").waitFor();
    const [emptyBatch] = await batchRows();
    assert.ok(emptyBatch.is_empty && emptyBatch.status === "failed" && emptyBatch.expected_sheets === 96);
    await removeImport("lote");
    assert.deepEqual(await batchRows(), []);
    const dashboard = await rpc("sat04_dashboard", adminToken, { p_research: research });
    assert.equal(dashboard.manual, 1);
    assert.equal(dashboard.imported, 0);
    phase = "SAT-06-R07 · reimportação após liberação do hash e exclusão de lote completo";
    for (const removeBatch of [true, false]) {
      await admin.goto(origin + root + "/digitization");
      await admin.getByLabel("Arquivos PDF").setInputFiles(file);
      await click(admin, "Enviar PDFs");
      await admin.getByRole("cell", { name: /Processado/ }).first().waitFor({ timeout: 65000 });
      const [fresh] = await batchRows();
      assert.ok(fresh && fresh.id !== initialBatch.id);
      if (removeBatch) {
        await selectBatch(fresh.id);
        await removeImport("lote");
        assert.deepEqual(await batchRows(), []);
      }
    }
    phase = "SAT-06-R05 · falha de Storage, retomada e recibo independente";
    await admin.goto(origin + "/satisfaction#pesquisas/" + research + "/visao-geral");
    await click(admin, "Excluir pesquisa");
    const deletion = admin.getByRole("dialog", { name: "Excluir pesquisa definitivamente?" });
    await deletion.getByLabel(/Digite “excluir pesquisa”/).fill("excluir pesquisa");
    await deletion.getByRole("checkbox").check();
    await admin.route("**/storage/v1/object/satisfaction-*", route => route.request().method() === "DELETE"
      ? route.abort() : route.continue());
    await click(deletion, "Excluir pesquisa definitivamente");
    await admin.getByRole("button", { name: "Retomar exclusão" }).waitFor();
    const checkDeletion = () => rpc("sat06_delete_state", adminToken, { p_research: research });
    assert.ok((await checkDeletion()).pending_files > 0);
    await admin.unroute("**/storage/v1/object/satisfaction-*");
    await admin.reload();
    await click(admin, "Excluir pesquisa");
    await click(admin, "Retomar exclusão");
    await admin.getByText("Pesquisa excluída definitivamente.", { exact: true }).waitFor();
    const finalState = await checkDeletion();
    assert.equal(finalState.completed, true);
    assert.equal(finalState.pending_files, 0);
    assert.ok(finalState.receipt.counts.files > 1);
    assert.deepEqual(await rpc("sat04_researches", adminToken, { p_research: research }), []);
    console.log("PASS SAT-06-R02: navegação global, duas unidades, delegação e revogação de Manager e Viewer pelo Core.");
  }

  phase = "sessão encerrada";
  const logout = await manager.request.post(gateway + "/auth/v1/logout?scope=global", {
    headers: { Authorization: `Bearer ${bearer}` },
  });
  assert.equal(logout.status(), 204);
  await manager.goto(origin + manualPath);
  await waitFor(async () => await manager.getByRole("button", { name: "Entrar", exact: true }).isVisible()
    || await manager.getByRole("heading", { name: /Acesso não autorizado|Registro indisponível/ }).isVisible()
    || await manager.locator("main.center-state").getByRole("alert").isVisible(), "Interface reteve a sessão encerrada");
  assert.equal(await manager.getByRole("heading", { name: "Formulário manual" }).count(), 0);
  console.log("PASS SAT-06 navegador: Elo, teclado, filtros, conflito, ingresso real, recibo, duplicidade, complemento, OMR, PDF/PNG, recuperação, conferência, comentários e sessão encerrada.");
} catch (error) {
  // O log omite URLs, credenciais, tokens, identificadores e o conteúdo das telas.
  console.error(`SAT-06 navegador falhou em ${phase} (${error.name}).`);
  if (process.env.SAT06_DEBUG === "true" && project === "gaucha-gestao-local") console.error(error.message);
  process.exitCode = 1;
} finally {
  await browser?.close();
  vite?.kill();
}
