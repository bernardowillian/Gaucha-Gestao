# Pesquisa de Satisfação — Roadmap central

**Revisão em 29/12/2026 · C30 instalada em uso; desempenho das filas em tratamento · PROD NO-GO**

Este é o índice central de planejamento e acompanhamento do módulo Pesquisa de Satisfação. Os contratos, matrizes e registros de evidência continuam sendo as fontes detalhadas; este documento consolida estado, dependências, aceites e pendências sem substituí-los. O planejamento institucional aprovado permanece o do [contrato](CONTRACT.md#planejamento-aprovado) e o das [decisões D-SAT-01 a D-SAT-07](../../planning/DECISION_REGISTER.md#pesquisa-de-satisfação--decisões-da-sat-01).

## Como ler os estados

| Camada | Significado |
| --- | --- |
| **Conclusão técnica** | Implementação, contrato ou prova registrados com evidência no DEV pessoal e/ou CI descartável, incluindo limitações conhecidas. Não equivale a aceite humano. |
| **Homologação** | Aceite explícito do mantenedor para um SHA, escopo e ambiente definidos. A homologação pode ser parcial e não se estende por inferência a outras telas, operações ou etapas. |
| **Liberação operacional** | GO específico para uso com dados reais no ambiente autorizado, com autoridade de dados, plano de retorno e gates aplicáveis. Nenhuma etapa está liberada operacionalmente; **PROD NO-GO**. |

Estados usados nas etapas: **concluída** (etapa de análise, decisão ou proposta encerrada), **integrada** (código na `main`), **em homologação** (candidata em PR aberta, com aceite parcial ou pendente) e **pendente** (não iniciada ou sem contrato/autorização).

## Visão geral SAT-00 a SAT-11

| Etapa | Assunto | Estado em 22/12/2026 | Fontes principais |
| --- | --- | --- | --- |
| SAT-00 | Não formalizada documentalmente | Sem artefato localizado; não consta do planejamento aprovado | Este roadmap |
| SAT-01 | Análise, inventário e decisões de produto | Concluída (11/12/2026) | [Contrato](CONTRACT.md), [Registro de Decisões](../../planning/DECISION_REGISTER.md#pesquisa-de-satisfação--decisões-da-sat-01) |
| SAT-02 | Prova de autorização e persistência | Concluída, homologada e integrada | [PR #145](https://github.com/bernardowillian/Gaucha-Gestao/pull/145), [VAL-02/04](VALIDATION.md) |
| SAT-03 | Incorporação controlada do legado | Integrada | [PR #146](https://github.com/bernardowillian/Gaucha-Gestao/pull/146), [Inventário SAT-03](SAT03_INCORPORATION.md) |
| SAT-04 | Fundação do domínio PostgreSQL | Integrada | [PR #147](https://github.com/bernardowillian/Gaucha-Gestao/pull/147), [Modelo SAT-04](SAT04_POSTGRESQL.md), [VAL-04](VALIDATION.md#sat-04--postgresql-autorização-e-paridade) |
| SAT-05A | Proposta de segurança de ingestão e OMR | Concluída como proposta; absorvida pela SAT-05B | [Proposta SAT-05A](SAT05A_SECURITY_PROPOSAL.md) |
| SAT-05B | Custódia privada, fila e processamento OMR | Integrada, com homologação sintética aceita | [PR #150](https://github.com/bernardowillian/Gaucha-Gestao/pull/150), [SAT-05B](SAT05B_IMPLEMENTATION.md) |
| SAT-06 | Frontend e jornadas operacionais na SPA | Homologada integralmente e integrada em `d88b552` | [PR #151](https://github.com/bernardowillian/Gaucha-Gestao/pull/151), [SAT-06](SAT06_NATIVE_FRONTEND.md), [Paridade](SAT06_PARIDADE.md) |
| SAT-07 | Migração das pesquisas históricas | Concluída, homologada com ZIPs sintéticos e integrada pela [PR #160](https://github.com/bernardowillian/Gaucha-Gestao/pull/160) | [Contrato](CONTRACT.md#planejamento-aprovado), [Paridade](SAT06_PARIDADE.md) |
| SAT-08 | Arquivamento, restauração e continuidade | Postergada integralmente | [Contrato](CONTRACT.md#storage-arquivamento-e-transferência), [Paridade](SAT06_PARIDADE.md) |
| SAT-09 | Homologação integral e capacidade | Concluída (23/12/2026): frentes #162, #165, #167 e #169, com jornada final aprovada. Prova de campo, medição na C30 e revisão independente não executadas | [Contrato](CONTRACT.md#planejamento-aprovado), [Guia Mestre](../../planning/GUIA_MESTRE_PREPARACAO_USO_GAUCHA_GESTAO_2026-11-04.md) |
| SAT-10 | Piloto e transição operacional | Preparação e execução condicionadas aos gates aplicáveis | [Contrato](CONTRACT.md#planejamento-aprovado), [Guia Mestre](../../planning/GUIA_MESTRE_PREPARACAO_USO_GAUCHA_GESTAO_2026-11-04.md) |
| SAT-M01 | Dois modelos de formulário | Concluída e integrada em 27/12/2026: PR 1 pela PR #170 (`047e8f3`) e PR 2 pela PR #171 (`1f8f99a`), com CI pós-merge 11/11. Modelo 02 habilitado no DEV pessoal; homologação encerrada pelo mantenedor com H7 e H8 não executados | [Contrato](CONTRACT.md#sat-m01--dois-modelos-de-formulário), [validação](VALIDATION.md#sat-m01--pr-2) |
| SAT-11 | Exportações Excel, PDF e evoluções | Postergada | [Contrato](CONTRACT.md#planejamento-aprovado), [Paridade](SAT06_PARIDADE.md) |

---

## SAT-00 — etapa sem registro documental

- **Estado:** não formalizada.
- **Objetivo, metas, critérios de aceite e dependências:** não há definição localizada no repositório. O planejamento aprovado registra SAT-01 em diante; qualquer recorte SAT-00 exige decisão explícita do mantenedor para não inventar escopo histórico.
- **Evidências:** busca documental em `docs/` e no histórico Git sem referência a SAT-00.

## SAT-01 — análise, inventário e decisões de produto

- **Estado:** concluída em 11/12/2026 (análise e decisão; sem implementação).
- **Objetivo:** inventariar o legado e aprovar produto, arquitetura e fronteira de incorporação.
- **Metas:** inventário das 68 operações legadas; decisões D-SAT-01 a D-SAT-07; contrato inicial; mapa de reaproveitamento.
- **Critérios de aceite:** decisões registradas e contrato aprovado; proveniência e escopo delimitados antes da implementação.
- **Dependências:** nenhuma etapa anterior formalizada.
- **Evidências:** [CONTRACT.md](CONTRACT.md), [Registro de Decisões](../../planning/DECISION_REGISTER.md#pesquisa-de-satisfação--decisões-da-sat-01), [SAT03_INCORPORATION.md](SAT03_INCORPORATION.md) (baseline de 68 declarações).

## SAT-02 — prova de autorização e persistência

- **Estado:** concluída tecnicamente, homologada e integrada pela [PR #145](https://github.com/bernardowillian/Gaucha-Gestao/pull/145) em `ee46a8d880eeb767f7d7ec990580e8bf5a537917` (árvore de `256db126306b443de3a2bade771de3c1c854939d`).
- **Objetivo:** provar a fronteira Auth/PostgreSQL/Storage com JWT do titular, RLS/RPC e persistência sintética.
- **Metas:** duas migrations, schema privado, bucket privado de prova, duas RPCs somente para `authenticated`, matriz negativa e documento PDF autenticado.
- **Critérios de aceite:** matriz sintética no DEV e CI; leitura autenticada restrita ao bucket `satisfaction-sat02`; D01 e gates preservados; testes de negação e limpeza das próprias fixtures.
- **Dependências:** SAT-01, GG-05B/Identity estrito e decisão específica de Storage de 11/12/2026.
- **Evidências:** [PR #145](https://github.com/bernardowillian/Gaucha-Gestao/pull/145) e [aceite](https://github.com/bernardowillian/Gaucha-Gestao/pull/145#issuecomment-7622795067) · [VAL-02](VALIDATION.md) · workflows [Fundação](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/48797598207) e [Infraestrutura](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/48797598046) · [SAT03_INCORPORATION.md](SAT03_INCORPORATION.md#baselines).

## SAT-03 — incorporação controlada do legado

- **Estado:** integrada pela [PR #146](https://github.com/bernardowillian/Gaucha-Gestao/pull/146) em `a36fe355ef10bbf84e88dc2ac5e5a895a1500c5d`.
- **Objetivo:** incorporar ao monorepo privado o recorte testável do código próprio do legado, com proveniência e licenças registradas.
- **Metas:** motor OMR, renderização PDF, agregador de votos, funções de apresentação e suítes isoladas; sem rota, menu, fila ou worker na SPA nesta etapa.
- **Critérios de aceite:** paridade sintética, auditoria Python, proveniência e licenças documentadas, CI da fundação aprovada; nenhuma operação legada ganha rota na plataforma nesta etapa.
- **Dependências:** SAT-02 e autorização do brief SAT-03.
- **Evidências:** [PR #146](https://github.com/bernardowillian/Gaucha-Gestao/pull/146) · [SAT03_INCORPORATION.md](SAT03_INCORPORATION.md) · [VALIDATION.md](VALIDATION.md).

## SAT-04 — fundação do domínio PostgreSQL

- **Estado:** integrada pela [PR #147](https://github.com/bernardowillian/Gaucha-Gestao/pull/147) (merge `daf499fdfdc1cb91fc28ee138f440433aebbf779`), incluindo SAT-04-R01. Uso operacional não liberado.
- **Objetivo:** substituir o modelo SQLite legado pelo domínio PostgreSQL com RLS/RPC, autoria, locks, numeração e concorrência.
- **Metas:** pesquisas, lotes, documentos, páginas, formulários, votos, comentários e históricos; revisão e conferência; autoria da criação manual na R01.
- **Critérios de aceite:** onze RPCs com `search_path` fechado e `EXECUTE` somente para `authenticated`; tabelas com RLS sem acesso direto; duas unidades, escopos, perfis inativos, setor e revogação concorrente exercitados; seis recortes sintéticos com zero divergência; criação manual com autoria preservada (R01).
- **Dependências:** SAT-02, SAT-03, modelo e critérios de [SAT03_INCORPORATION.md](SAT03_INCORPORATION.md#critérios-para-sat-04).
- **Evidências:** [PR #147](https://github.com/bernardowillian/Gaucha-Gestao/pull/147) · [SAT04_POSTGRESQL.md](SAT04_POSTGRESQL.md) · [VAL-04](VALIDATION.md#sat-04--postgresql-autorização-e-paridade) · [suíte SAT-04](../../../tests/integration/sat04.mjs) · [comparador de paridade](../../../tests/integration/sat04-parity.py).

## SAT-05A — proposta de segurança para ingestão e processamento OMR

- **Estado:** concluída como proposta; o aceite de 14/12/2026 (SHA `4ca05ba4c195d92f18aa7ec1216355efba91c417`) foi incorporado pela implementação da SAT-05B. Não há implementação independente da SAT-05A.
- **Objetivo:** definir identidade técnica GoTrue, isolamento de credenciais, conclusão durante processamento, selos, recibos, limites e aceites privilegiados.
- **Metas:** R01 identidade técnica GoTrue; R02 conclusão durante processamento; R03 vínculo e revogação; R04 selos, recibos e limites autoritativos; fronteira de Storage e OMR isolado.
- **Critérios de aceite:** proposta e riscos residuais aprovados; aceites complementares de ingresso privado, Large Objects, WAL, registro de perdas no Core e nome original no selo registrados separadamente; nenhuma ampliação de autoridade fora dos recortes aprovados.
- **Dependências:** SAT-04, CI-01/CI-01-R01 e aprovação privilegiada de 14/12/2026.
- **Evidências:** [SAT05A_SECURITY_PROPOSAL.md](SAT05A_SECURITY_PROPOSAL.md) · [aceite da proposta](https://github.com/bernardowillian/Gaucha-Gestao/blob/4ca05ba4c195d92f18aa7ec1216355efba91c417/docs/modules/satisfaction/SAT05A_SECURITY_PROPOSAL.md#L197-L203) · [SAT05B_IMPLEMENTATION.md](SAT05B_IMPLEMENTATION.md) (aceites complementares e implementação).

## SAT-05B — PDFs, fila e processamento OMR

- **Estado:** integrada pela [PR #150](https://github.com/bernardowillian/Gaucha-Gestao/pull/150) em `b802f9a6f4dd3b41029b9337740441668efc19ba`, com homologação sintética registrada no [aceite da PR #150](https://github.com/bernardowillian/Gaucha-Gestao/pull/150#issuecomment-7743113605) para `8da43284f9c1d397883ec3f5b93eeb1aed99030c`; validação local e CI descartável, sem uso real.
- **Objetivo:** implementar custódia privada de PDFs, fila PostgreSQL durável, worker OMR isolado e recuperação com preservação das decisões humanas.
- **Metas:** upload multipart autenticado, abertura idempotente, deduplicação global SHA-256, selos/recibos, leases e fencing, subprocesso confinado Landlock/seccomp, promoção de oito respostas e PNG, revisão R01 (suspensão durável, estado de lote, recuperação e corridas).
- **Critérios de aceite:** limites efetivos confirmados, fila retomável, complementação, paridade OMR sintética, preservação das decisões humanas; negações de autorização, concorrência, revogação e falha posterior ao débito; remoção das próprias fixtures e trilha.
- **Dependências:** SAT-04, SAT-05A aprovada, ingresso privado e alterações administrativas delimitadas.
- **Evidências:** [PR #150](https://github.com/bernardowillian/Gaucha-Gestao/pull/150) · [aceite da homologação sintética](https://github.com/bernardowillian/Gaucha-Gestao/pull/150#issuecomment-7743113605) · [SAT05B_IMPLEMENTATION.md](SAT05B_IMPLEMENTATION.md) · workflows [Fundação](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/49598056661) (7/7) e [Infraestrutura](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/49598056766) (3/3) · [prova de concorrência](../../../infra/local/sat05_r01_proof.py) · [prova do ledger](../../../tests/integration/sat05-ledger.sql).
- **Limites que seguem para SAT-09:** processamento integral de 1.000 páginas e carga concorrente sustentada; capacidade próxima dos tetos e ambiente autorizado permanecem provas próprias. Os dois primeiros foram exercitados na CI em [C1 e C2](VALIDATION.md#capacidade-resultados-de-c1-c2-e-c3).

## SAT-06 — frontend e jornadas operacionais na SPA

- **Estado:** homologada integralmente e integrada pela PR #151 em `d88b552`, com CI pós-merge 10/10. Ver [fechamento de 21/12/2026](VALIDATION.md#fechamento-da-sat-06).
- **Objetivo:** disponibilizar as jornadas da Pesquisa de Satisfação integradas ao shell institucional, à sessão GG-05B e às projeções humanas, sem chamadas ao serviço HTTP legado.
- **Metas:** entrada de unidades com indicadores, pendências e consolidado expansível; abas da unidade (Resumo, Pesquisas, Evolução); oito abas da pesquisa; captura, conferência, recuperação, cadastro manual, revisão de votos, comentários e conferência por página; acessos de Manager, Viewer e Platform Administrator global; R01 (recuo seguro de rejeição de abertura) e R02 (autoridade global).
- **Critérios de aceite:** matriz de paridade e roteiro de [SAT06_PARIDADE.md](SAT06_PARIDADE.md) homologados pelo mantenedor; navegação e estados validados no notebook em desktop e viewport móvel; nenhuma nova permissão, migration, autoridade ou transferência fora dos aceites registrados; diff e CI avaliados antes de qualquer merge.
- **Dependências:** SAT-04, SAT-05B, GG-05B/Identity estrito, migration complementar `sat06_human_reads.sql` e aceites de R01/R02/R03.
- **Evidências:** [PR #151](https://github.com/bernardowillian/Gaucha-Gestao/pull/151) · [SAT06_NATIVE_FRONTEND.md](SAT06_NATIVE_FRONTEND.md) · [SAT06_PARIDADE.md](SAT06_PARIDADE.md) · [migration de leituras humanas](../../../supabase/migrations/20261215171949_sat06_human_reads.sql) · [migration de autoridade global](../../../supabase/migrations/20261217104300_sat06_global_administrator.sql) · [prova Chromium](../../../tests/integration/sat06-browser.mjs).

### Incorporação do frontend original e reprovações anteriores

Após as reprovações visuais e operacionais anteriores — implementação inicial `73faf54` (com validação técnica 10/10 checks, insuficiente para homologação), correção `2915f07` e candidata `06c640f` —, a R03 incorporou os componentes de `frontend/src` do legado `aee5f9b6327fde3ce31e20475e704ff42d9de9f0` em `796b9f0`, com CSS isolado em Shadow DOM, preflight preservado, adaptadores para os contratos SAT-04/SAT-05/SAT-06 e card/cover institucionais via slot. Os ajustes `e4b718e` e `0095c42` complementaram a R03. A R03 ainda aguardava homologação naquele momento.

### Controle dos ajustes e aceites da homologação SAT-06

| Marco | Escopo | Resultado registrado |
| --- | --- | --- |
| `73faf54` | Primeira implementação da SPA | Validação técnica 10/10 checks; **rejeitada** visual e operacionalmente em 17/12/2026. Não constitui homologação. |
| R01 / R02 | Recuperação de envio e autoridade global do Platform Administrator | Revisões técnicas favoráveis e provas registradas; **não equivalem** a homologação. R02 aprovada em 16/12/2026 com a regra transversal de cobertura global. |
| `2915f07` e `06c640f` | Correções visuais/interação | **Rejeitadas**; motivaram a R03 com incorporação do frontend original. |
| `796b9f0` / `e4b718e` / `0095c42` | R03 · frontend original, CSS isolado e adaptadores | Aceite consolidado em 21/12. |
| `1d088c5` | Ajuste visual específico da tela inicial `/satisfaction` | **Aceite visual do mantenedor** registrado em 17/12/2026, restrito ao ajuste abaixo. Não é aceite da SAT-06 completa. |
| Pós-R04 (18/12/2026) | Quatro ajustes de interface: Central de pendências, fechamento por clique externo, cores da satisfação e título da entrada | **Aceite visual do mantenedor em 18/12/2026** restrito aos quatro ajustes de `3300302`. |
| R05 | Edição de unidade retirada, edição de pesquisa restaurada, ingresso e exclusão definitiva | Aceite consolidado em `ffca44a`. |
| R06-A / R06-B | Processamento e recuperação integral | Aceites em 21/12, incluindo filtros e 20/20 da #154. |
| R07 | Exclusão de PDF e lote | 16 critérios aceitos em `bc1a82f`. |

**Aceite visual parcial de 17/12/2026 (`1d088c5`):** o mantenedor aceitou visualmente, na tela inicial do módulo em `localhost:5173/satisfaction`, a remoção da barra branca superior interna herdada do legado (cabeçalho "Gaúcha / Gestão de satisfação", instalação local e Pendências), a remoção do botão "Nova unidade" e o reposicionamento do botão "Pendências" para o lugar antes ocupado por "Nova unidade", reutilizando o componente existente. O ajuste foi implementado pelo **OpenCode com DeepSeek V4.1 Flash 1214 Free** no commit [`1d088c5`](https://github.com/bernardowillian/Gaucha-Gestao/commit/1d088c5948e9c9e4fcb46d105459f0f68c0f6dca), sem alteração de backend, permissões, rotas, contratos ou dados. **Este aceite é restrito ao ajuste mencionado e não homologa a SAT-06 completa nem as demais telas da R03.**

**SAT-06-R04 · 18/12/2026.** O mantenedor autorizou a projeção consolidada e a reescrita equivalente de cinco predicados de leitura. A [implementação](SAT06_NATIVE_FRONTEND.md#sat-06-r04--visão-geral) substitui a consolidação por pesquisa na entrada e nas rotas de compatibilidade. Os [ensaios](VALIDATION.md#sat-06-r04--carregamento-e-autorização) cobrem paridade, escopo, crescimento e latência. A candidata permanece na PR #151 em Draft, sem aceite adicional ou liberação operacional. O mantenedor registrou **percepção favorável do desempenho percebido da R04, restrita a esse aspecto**; isso não constitui aprovação de segurança, homologação integral, aceite de merge ou liberação operacional.

**Ajustes de interface pós-R04 · 18/12/2026.** O mantenedor aceitou os quatro refinamentos solicitados pelo mantenedor: (1) a Central de pendências passou a ficar acima dos cartões e do conteúdo da página, com `z-index` localizado no empilhamento do legado e sem cobrir o cabeçalho ou os modais do shell; (2) a Central fecha ao clique/ponteiro externo, inclusive após retargeting do Shadow DOM, preservando o botão de abertura, as interações internas, o link de navegação, o intervalo de atualização e o fechamento por `Escape`, com limpeza dos ouvintes; (3) a regra percentual do legado `aee5f9b` foi aplicada aos indicadores de satisfação com os patamares existentes (`>=80` alto, `>=60` moderado, abaixo baixo, `null`/ausência de votos vazio) e a paleta original (`#15803d`, `#facc15`/`#322605`, `#dc2626`, `#e6ebe8`/`#34453d`), incluindo `42,9%` como baixo e preservando `Sem dados` e resultados provisórios; (4) o título principal de `/satisfaction` passou de "Unidades" para "Pesquisas de satisfação", mantendo subtítulo, breadcrumb, seção "Unidades cadastradas" e demais textos. Os ajustes não alteram backend, RPCs, migrations, RLS, permissões, contratos, fórmulas, consultas ou dependências; a limitação da paleta ampliada em relação ao baseline está registrada em [SAT06_NATIVE_FRONTEND.md](SAT06_NATIVE_FRONTEND.md#ajustes-de-interface-pós-r04--18122026). Validação local registrada em [VALIDATION.md](VALIDATION.md#ajustes-de-interface-pós-r04--18122026); homologação visual/funcional no notebook e CI da hospedada seguem como etapas próprias. **PROD NO-GO.**

Os registros acima são históricos. Prevalecem o aceite integral e os [adiamentos autorizados](SAT06_PARIDADE.md#escopo-homologado).

## SAT-07 — migração das pesquisas históricas

- **Estado:** concluída no escopo sintético da [#159](https://github.com/bernardowillian/Gaucha-Gestao/issues/159). O mantenedor [homologou](https://github.com/bernardowillian/Gaucha-Gestao/pull/160#issuecomment-7966212899) a v2 e, após a correção do PDF em `8bf3f61`, a v1 no DEV pessoal em 22/12/2026. HEAD `3df1840` integrado à `main` em `7a4a64a`.
- **Objetivo:** migrar pesquisas históricas do legado por ZIP v1/v2 para o domínio corporativo, com proveniência e reconciliação.
- **Metas:** parser e manifesto ZIP, recibos, remapeamento de unidade/ID legado, importação de leituras e decisões existentes com originais e recortes, tratamento de autoria desconhecida e da exceção de lote histórico sem `created_at`/página.
- **Critérios de aceite:** ZIP v1/v2 sintético, recibo por pesquisa, zero divergência inexplicada nos oito critérios e distribuição/contagens/resultados/históricos/vínculos/hashes, autoridade de escrita única durante o corte e reconciliação de gravações legítimas.
- **Dependências:** SAT-04, SAT-05B e SAT-06 integradas. Ingresso restrito ao DEV pessoal e CI sintética. Migração real depende de nova decisão.
- **Evidências:** [CONTRACT.md](CONTRACT.md#storage-arquivamento-e-transferência) · [SAT04_POSTGRESQL.md](SAT04_POSTGRESQL.md) (exceções históricas) · [SAT06_PARIDADE.md](SAT06_PARIDADE.md) (Portabilidade).

## SAT-08 — arquivamento, restauração e continuidade

- **Estado:** integralmente postergada por decisão do mantenedor em 22/12/2026. A estratégia de backup e recuperação será repensada em frente institucional independente, mantendo os requisitos de recuperação para uso oficial.
- **Objetivo:** definir custódia, retenção, arquivamento de negócio, restauração verificável. A R05 cobre a exclusão da pesquisa.
- **Metas:** ciclo online → em arquivamento → arquivado → em restauração → online, estado indisponível e reconciliação; cópias externas independentes e verificáveis; restauração por hash; ensaio independente GG-02/GG-03.
- **Critérios de aceite:** política aceita (D-SAT-06), custódia e restauração por hash comprovadas, ensaio independente, trilha de restauração, limites de solicitação de restauração e operações privilegiadas com decisão própria.
- **Dependências:** SAT-04, SAT-05B, políticas de retenção/backup (GG-02/GG-03), autorização operacional específica.
- **Evidências:** [CONTRACT.md](CONTRACT.md#storage-arquivamento-e-transferência) · [Registro de Decisões](../../planning/DECISION_REGISTER.md#pesquisa-de-satisfação--decisões-da-sat-01) (D-SAT-03, D-SAT-06) · [SAT04_POSTGRESQL.md](SAT04_POSTGRESQL.md) · [SAT06_PARIDADE.md](SAT06_PARIDADE.md) (Exclusão e Arquivo).

## SAT-09 — homologação integral e capacidade

- **Estado:** concluída em 23/12/2026. A primeira frente foi encerrada após H01–H12, merge da [#162](https://github.com/bernardowillian/Gaucha-Gestao/pull/162) em `b6616f13f8b03cc9f9e7ac0dc3c03b0ae5f61a39` e CI pós-merge verde. Ver [evidências e Bloco A](VALIDATION.md#sat-09--bloco-a-da-segunda-frente).
- **Segunda frente:** A03 reproduzida e corrigida no frontend. Tentativa e leitura arquivada têm rótulos distintos. O PDF sem página permanece na lista de documentos da interface principal. O [Bloco A foi homologado](VALIDATION.md#resultado-do-bloco-a--23122026) pelo mantenedor em 23/12/2026, na [PR #165](https://github.com/bernardowillian/Gaucha-Gestao/pull/165).
- **Pausa e segurança:** a [frente de 23/12/2026](VALIDATION.md#sat-09--pausa-segura-segurança-e-preparação-de-capacidade) comprova na CI descartável a pausa com o mecanismo existente, amplia a matriz de segurança e prepara a capacidade.
- **Capacidade:** [C1, C2 e C3 passaram](VALIDATION.md#capacidade-resultados-de-c1-c2-e-c3) na CI descartável em 23/12/2026. Os critérios foram aceitos em 23/12/2026 e não estimam a C30. A [jornada final](VALIDATION.md#jornada-funcional-humana-final) foi [aprovada pelo mantenedor](VALIDATION.md#resultado-da-jornada-final--23122026) em 23/12/2026.
- **Encerramento:** com a integração da [#169](https://github.com/bernardowillian/Gaucha-Gestao/pull/169). [Ficam pendentes](VALIDATION.md#encerramento-da-sat-09), sem GO, a prova de campo, a medição na C30 e a revisão humana independente.
- **Objetivo:** executar homologação integral no notebook, prova de campo autorizada, revisão de segurança e critérios de capacidade e liberação aplicáveis.
- **Metas:** jornada ponta a ponta autorizada; prova de processamento integral de 1.000 páginas e carga concorrente sustentada (herdadas do aceite da SAT-05B); revisão de segurança; critérios P1–P9/O1–O8 conforme aplicáveis.
- **Critérios de aceite:** evidências registradas para a jornada, segurança, desempenho/capacidade e gates de liberação; nenhum gate humano fechado por inferência.
- **Dependências:** SAT-06 homologada, SAT-07/08 conforme o recorte, provas de capacidade da SAT-05B e revisão de segurança.
- **Evidências:** [CONTRACT.md](CONTRACT.md#planejamento-aprovado) · [Guia Mestre](../../planning/GUIA_MESTRE_PREPARACAO_USO_GAUCHA_GESTAO_2026-11-04.md) · [SAT05B_IMPLEMENTATION.md](SAT05B_IMPLEMENTATION.md) (limites de capacidade).

## SAT-10 — piloto e transição operacional

- **Estado:** preparação e execução condicionadas aos gates aplicáveis.
- **Objetivo:** conduzir piloto com grupo/unidades autorizados e decidir transição operacional com plano de retorno.
- **Metas:** identificar público inicial, processos cobertos, sistemas legados que permanecem válidos, ter autoridade de dados, plano de retorno e aceites da operação; registrar relatos e tratar defeitos com evidências.
- **Critérios de aceite:** GO específico, autoridade de dados aprovada, plano de retorno, relatório de piloto e decisão explícita de ampliação; não desligar o legado por inferência.
- **Dependências:** SAT-09, GO operacional e aceites da operação.
- **Evidências:** [CONTRACT.md](CONTRACT.md#planejamento-aprovado) · [Guia Mestre](../../planning/GUIA_MESTRE_PREPARACAO_USO_GAUCHA_GESTAO_2026-11-04.md) (Etapa 5).

## SAT-11 — exportações Excel, PDF e evoluções

- **Estado:** permanece postergada.
- **Objetivo:** definir e entregar exportações e evoluções de relatórios/arquivos da plataforma.
- **Metas:** definir formatos Excel, PDF e evoluções, relatório HTML portátil/offline e respectiva custódia quando aplicável, com fidelidade e autorização.
- **Critérios de aceite:** formatos e permissões definidos pelo mantenedor, fidelidade validada contra o legado, autorização e escopo por unidade/papel, auditoria e custódia offline quando houver arquivo exportado.
- **Dependências:** decisão sobre formatos, permissão, auditoria e custódia offline; dados/relatórios da SAT-06; eventuais políticas da SAT-08.
- **Evidências:** [CONTRACT.md](CONTRACT.md#planejamento-aprovado) · [SAT03_INCORPORATION.md](SAT03_INCORPORATION.md) (HTML portátil permanece local) · [SAT06_PARIDADE.md](SAT06_PARIDADE.md) (Relatório e Exportação).

---

## Funcionalidades do legado ainda não implementadas ou bloqueadas

| Funcionalidade/componente legado | Situação em 22/12/2026 | Etapa responsável ou decisão pendente |
| --- | --- | --- |
| Transferência ZIP v1/v2, prévia, conflitos e importação histórica | Terminal homologado com pacotes sintéticos, sem migração real | [Procedimento SAT-07](CONTRACT.md#sat-07--importação-administrativa) |
| Relatório HTML portátil/offline, navegação com originais e comentários | Mantido na instalação local; sem contrato de saída na plataforma | SAT-11 ou decisão própria de permissão, auditoria e custódia offline (SAT-03/SAT-06) |
| Exportação Excel e PDF | Ausente; apenas anunciada no legado | SAT-11; decisão de formatos e autorização |
| Exclusão definitiva de pesquisa completa | R05 com aceite funcional anterior à R07 | [D-SAT-03](CONTRACT.md#exclusão-definitiva-da-pesquisa). A R07 estende a decisão a PDF e lote. |
| Arquivar e restaurar (arquivo de negócio) | Ausente; sem contrato | SAT-08; decisão de política (D-SAT-06 aprovada no produto) |
| Exclusão de PDF e lote | [R07 · #155](https://github.com/bernardowillian/Gaucha-Gestao/issues/155) integrada na PR #151 | Homologação da SAT-06 concluída. |
| Edição de metadados do lote | Sem equivalência autorizada | Decisão pendente; não atribuída arbitrariamente a outra etapa |
| Movimentação de documentos, renomeação e reprocessamento em massa | Sem equivalência autorizada | Decisão pendente; não atribuída arbitrariamente a outra etapa |
| Recuperação integral de páginas | R06-B homologada na PR Draft #151 | Aceite 20/20 e [verificação técnica](VALIDATION.md#sat-06-r06-b) concluída na #154. Desempenho R06-A aceito pelo mantenedor em 21/12/2026 (#153). |
| Edição integral e exclusão de formulário manual | Indisponíveis; consulta e criação disponíveis | Decisão pendente sobre contrato; SAT-06 registra o limite |
| Projeção de todas as marcas individuais, recortes por tentativa, histórico detalhado de lote e metadados de documentos legados | Incompleta; projeção atual não fornece tudo | Decisão pendente sobre novas projeções (inclui proposta de projeções agregadas/por ocorrência sujeita a aprovação antes de alterar banco) |
| Cadastro, edição e fotos de unidade | Fora do módulo; delegado ao Core | Administração/Core conforme [SAT06_PARIDADE.md](SAT06_PARIDADE.md) |
| Demonstração com amostra sintética isolada | Homologada | Aceite consolidado da #152 |

## Próximas ações e bloqueios

### Próximas ações

1. C30: a [instalação persistente](../../operations/C30_INSTALLATION.md) (PR #172, [aceites de 27/12](../../planning/DECISION_REGISTER.md#c30--aceites-para-integrar-a-pr-172--27122026)) está em uso. Após a primeira adoção da atualização incremental (PR #173), a release adotada e a referência `current` são `54056e9` e o frontend publicado segue em `ebcc005`, conforme informado pelo mantenedor em 29/12/2026. A adoção preserva serviços e imagens; a atualização efetiva deles ainda não foi exercitada, e o backup restaurável está pendente. Um consumidor compartilhado processa PDFs de todas as unidades, em sequência. Backup e restauração viraram frente própria, com [risco temporário aceito](../../planning/DECISION_REGISTER.md#c30--contagem-das-pesquisas-sem-backup-operacional--27122026) para a contagem. A SAT-10 permanece condicionada aos gates aplicáveis; SAT-08 e SAT-11 seguem adiadas. Nada começa sem autorização.

**Desempenho das filas (29/12/2026).** O mantenedor observou lentidão na C30. A correção dos salvamentos na interface operacional está [em homologação](VALIDATION.md#filas-operacionais--salvamentos--29122026). A primeira tentativa (PR #174) atingiu apenas a interface alternativa. Seguem pendentes, cada uma com autorização própria:

- a [carga em partes](VALIDATION.md#filas-operacionais--carga-inicial--30122026) libera o primeiro item de Comentários e Votos antes do fim, em homologação junto com a [otimização da RLS](VALIDATION.md#desempenho-da-rls--escopo-de-leitura-por-unidade--29122026);
- a [C1](SAT06_NATIVE_FRONTEND.md#c1--consultas-paginadas-das-filas) acrescenta duas consultas paginadas em revisão. A interface ainda lê uma ficha por vez. A integração C2 depende de autorização separada;

### Consolidação das interfaces

Não iniciada. Ordem proposta, cada etapa com autorização e aceite visual próprios: redirecionar as rotas que apenas duplicam a [interface operacional](SAT06_NATIVE_FRONTEND.md#interface-operacional-e-rotas); levar para ela o recibo de envio, os trabalhos individuais e a ficha individual; redirecionar o restante e remover o código sem uso junto com seus testes.

### Bloqueios e decisões pendentes

- **SAT-06:** homologação concluída. Limites de custódia e reinicialização registrados em [VALIDATION.md](VALIDATION.md#fechamento-da-sat-06).
- **Revisão independente:** não há segunda revisão humana independente registrada para a PR #160.
- **Decisões futuras:** retenção, backups, arquivamento, restauração, corte da migração histórica, custódia offline e itens adiados da matriz.
- **Provas técnicas futuras:** prova de campo autorizada e capacidade na C30 ou em ambiente equivalente; C1 a C3 cobrem somente a CI descartável.
- **Operacional:** nenhuma etapa tem GO de uso com dados reais; C30/STAGING/PROD exigem autorização específica. **PROD NO-GO.**

## Fontes e manutenção

- [Contrato e planejamento aprovado](CONTRACT.md)
- [Validação SAT-02 a SAT-09](VALIDATION.md)
- [Inventário SAT-03](SAT03_INCORPORATION.md) · [Modelo SAT-04](SAT04_POSTGRESQL.md)
- [Proposta SAT-05A](SAT05A_SECURITY_PROPOSAL.md) · [Implementação SAT-05B](SAT05B_IMPLEMENTATION.md)
- [Interface SAT-06](SAT06_NATIVE_FRONTEND.md) · [Paridade SAT-06](SAT06_PARIDADE.md)
- [Registro de Decisões](../../planning/DECISION_REGISTER.md) · [Roadmap de migração](../../migration/MODULE_ROADMAP.md) · [Mapa de implementação](../../architecture/IMPLEMENTATION_MAP.md) · [Portal documental](../../README.md)

Atualize este roadmap na mesma PR que alterar estado, aceite, bloqueio ou etapa do módulo. Preserve os registros históricos e não registre aceite humano sem evidência explícita.
