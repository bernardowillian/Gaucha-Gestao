# Referência técnica de desenvolvimento e validação

Para o DEV pessoal persistente `gaucha-gestao-local`, use o [README](../../README.md#primeiros-passos-ambiente-local) e o [runbook compartilhado](../operations/DOCKER_LOCAL_STANDARDIZATION.md). Os procedimentos de instalação e uso diário estão nos guias de plataforma.

A CI usa Supabase CLI em integração de aplicação e Compose mínimo ou específico de Identity em infraestrutura. Use os [workflows](../../.github/workflows/) e o [guia de laboratórios](../../infra/README.md) para o contexto descartável. Mantenha comandos de reset e descarte limitados ao alvo sintético explicitamente autorizado. O estado das contas e objetos é próprio de cada ambiente.

## Validação documental

Depois de `npm ci`, execute `npm run verify:docs`. A etapa roda em todas as PRs e em pushes na `main`. Ela precisa de Git e Node.js, funciona sem serviços locais e resolve o checkout a partir da localização do script. Para testar só as fixtures, use `npm test -- tests/documentation.test.ts`.

Para reproduzir a renderização executada na CI, use o Chromium do Playwright:

```bash
npx playwright install chromium
npm run verify:docs:diagrams
```

Se faltarem bibliotecas do sistema, consulte a instalação usada na [CI](../../.github/workflows/validate.yml). O primeiro comando baixa o navegador. A renderização funciona sem rede, Vite ou banco e verifica todos os blocos, inclusive os novos e alterados. O comando principal valida a sintaxe via Mermaid com JSDOM, sem navegador. O SVG confirma que o conteúdo pode ser renderizado. A exatidão do diagrama exige revisão humana.

- **Inventário e links.** O Git fornece arquivos rastreados e novos arquivos não ignorados. O validador verifica a grafia exata no checkout, limita as leituras a arquivos regulares e exclui diretórios gerados e caminhos usuais de credenciais e dados locais. Markdown GFM, HTML e Mermaid autônomo entram no inventário. Links e imagens em exemplos de código ficam de fora. Caminhos com `/` partem da raiz do repositório. Os HTML na raiz de `apps/web` seguem a raiz e o diretório `public/` do Vite. Destinos `main` deste repositório são resolvidos na revisão em validação.
- **Erros e avisos.** Erros informam arquivo, linha, destino e motivo e fazem o comando sair com código diferente de zero. Avisos de SHA indicam revisão, árvore ou blob fora do Git disponível, como no clone raso da CI. Com os objetos locais, a verificação usa a árvore histórica e suas âncoras. Outras branches, PRs, issues, commits e URLs externas ficam registradas na contagem sem consulta HTTP. Links GitHub para linhas de código, âncoras Markdown e IDs de HTML/SVG têm verificação local.
- **Mudanças de caminhos.** Atualize links, fragmentos e referências dos consumidores na mesma PR. Indexe novos registros em [HISTORY.md](../HISTORY.md), diretamente ou por um índice complementar dentro de `docs/history/`. Preserve aliases de compatibilidade. As poucas entradas fixadas em [contracts.mjs](../../scripts/docs/contracts.mjs) guardam a navegação de entrada, fontes centrais, a âncora da matriz GG-01–GG-15 e o apontador D5-B. Se uma fonte for movida, atualize seu vínculo e a regra correspondente na mesma PR.
- **Consumidores.** O validador lê as tags do mesmo [contrato do catálogo de Vendas](../../tests/integration/sales-catalog-sources.mjs) usado pelo runner. Também verifica referências explícitas a documentos e JSON nos comentários de linha das migrations, o caminho do script de Salas e a estrutura dos JSONs de checklist. As suítes existentes de Auditoria verificam contagens, versão, ordem e paridade com o banco.
- **Evidências.** Vincule artefatos novos no registro correspondente. Para custódia por hash, versione um `SHA256SUMS` (ou `SHA256SUMS.txt`) com SHA-256 e caminhos relativos a arquivos regulares dentro do diretório do manifesto. Preserve os bytes publicados, incluindo finais LF quando os hashes foram calculados com LF. Para mudança legítima, prefira evidência com nova revisão e manifesto próprio. Qualquer alteração ao manifesto histórico protegido precisa de justificativa e revisão explícitas na PR, com a verificação da origem dos novos bytes e atualização deliberada do digest protegido. O validador somente lê os arquivos.
- **Limites.** A automação confere vínculos, formatos e contratos objetivos. Revisão técnica verifica significado, atualidade das políticas, conteúdo de evidências sem manifesto e autorizações. O número de documentos, links e diagramas é calculado em cada execução.

## Auditoria de dependências

O job `validate` instala a árvore do lockfile com `npm ci` e audita também as dependências de desenvolvimento com `npm audit --audit-level=moderate`. Para uma correção pontual, registre os advisories com `npm audit --json`, confirme a origem dos pacotes com `npm explain` e revise as mudanças propostas por `npm audit fix --dry-run`. Preserve os intervalos dos manifests quando a versão corrigida couber neles. Confira o diff do lockfile e repita a instalação e a auditoria antes de enviar a PR.

## Frontend e CI

Para mudanças de frontend, execute conforme o escopo e os checks exigidos:

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run verify:build
npm audit --audit-level=moderate
```

Confira os 11 jobs da revisão. Em Fundação, `browser-integration` renderiza diagramas, verifica a exportação e os PDFs de Vendas e testa Comunicados com transporte interceptado. Ele roda em paralelo com `action-plans-integration`, que mantém o Chromium e as integrações com Supabase. Também rodam `validate` e as cinco suítes de `sales-integration`. Em Infraestrutura, confira `infra-validate`, `identity-integration` e `satisfaction-python`.

Uma nova revisão cancela execuções anteriores apenas no mesmo workflow da mesma PR. Cada push tem grupo próprio, inclusive na `main`. Laboratórios descartáveis de `scripts/ops` não autorizam deploy nem intervenção no STAGING persistente.

## Concorrência em testes locais

Para repetir uma suíte com timeouts intermitentes, reduza a concorrência local e registre SHA, comando, falha e resultado da repetição. Exemplo verificado no notebook:

```bash
npm test -- --maxWorkers=4
```

Quatro workers são um exemplo. Ajuste à capacidade da máquina e evite sobrepor a suíte a integrações pesadas no mesmo runtime. Preserve as asserções e os comandos da CI.

Se houver intermitência em `action-plans-integration`, consulte a [issue #41](https://github.com/bernardowillian/Gaucha-Gestao/issues/41) e registre a ocorrência na [#57](https://github.com/bernardowillian/Gaucha-Gestao/issues/57) antes de abrir outra issue. Uma repetição verde não comprova correção da causa.

## Testes de banco

`npm run test:rls` cria um PostgreSQL efêmero via PGlite e aplica as migrations,
com papéis `anon`/`authenticated`, contrato mínimo `auth.users`/`auth.uid()`, grants,
RLS e triggers reais. Cobre negação, escopos, delegação, auditoria e concorrência
otimista. Não simula políticas em JavaScript.

`test:rls` executa apenas `tests/database.test.ts`; `npm test` inclui também as suítes
de Audit, Action Plans e Evidence. O harness de evidências usa um stub de Storage;
isso não substitui a API real. A CI inclui `tests/integration/action-plans.mjs`,
`evidence.mjs`, `reporting.mjs`, `audit.mjs`, `audit-evidence.mjs` e `admin.mjs` contra Supabase local com
Storage e Chromium a 375px (Admin também a 768/1024/1440).
`audit-evidence.mjs` acrescenta bytes reais de Storage, concorrência em duas sessões
PostgreSQL, matriz de acesso, reconciliation e restauração de um arquivo. Seu runner
recusa endpoints fora de `127.0.0.1`.
A presença de uma suíte no workflow não comprova que sua execução passou; consulte
os jobs da revisão correspondente.
Dispositivos reais iOS/Android exigem validação manual separada.

Antes de integrar um ambiente real, valide login, convite, restauração de sessão e chamadas Data API
no DEV configurado pelo runbook. A CI executa somente validações, sem deploy.

