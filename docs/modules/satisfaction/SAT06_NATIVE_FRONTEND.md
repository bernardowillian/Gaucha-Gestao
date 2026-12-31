# SAT-06 · Pesquisa de Satisfação na SPA

**Homologação integral até R07 · `bc1a82f` · PR #151 Draft · PROD NO-GO**

Consulte o [fechamento de 21/12/2026](VALIDATION.md#fechamento-da-sat-06) e os [adiamentos](SAT06_PARIDADE.md#escopo-homologado). Os checkpoints abaixo preservam o estado de cada rodada. Desde R02, Platform Administrator tem autoridade operacional global conforme ADR-005. A R05 mantém a edição de pesquisa e retira a edição de unidade.

## Interface operacional e rotas

A interface de referência é o percurso com hash, implementado em [`legacy/`](../../../apps/web/src/modules/satisfaction/legacy/App.tsx). É a que o menu abre e a que o mantenedor homologou. A interface nativa em `/satisfaction/…` veio primeiro (15/12/2026), foi reprovada em 17/12 e permaneceu [por compatibilidade e reconciliação](#sat-06-r03-após-a-reprovação-de-06c640f).

| Jornada | Operacional (`/satisfaction#…`) | Componente em `legacy/` | Alternativa (`/satisfaction/…`) | Necessidade própria da alternativa |
| --- | --- | --- | --- | --- |
| Unidades e histórico | `unidades`, `unidades/<id>/pesquisas` | `Registry`, `Campaigns` | `units/…`, `researches`, `?results=1` | Nenhuma identificada |
| Visão geral | `pesquisas/<id>/visao-geral` | `Dashboard` | `researches/<id>`, `overview`, `comments` | Nenhuma identificada |
| Importação | `…/importar` | `Imports` | `researches/<id>/digitization` | Recibo, reconciliação e trabalhos individuais |
| Recuperação | `…/recuperacao` | `PageRecovery` | `…/recovery` | Nenhuma identificada |
| Cadastro manual | `…/cadastro-manual` | `ManualSurvey` | `…/manual` | Nenhuma identificada |
| Votos | `…/revisao` | `Review` | `…/review` | Conferência em lote por `?mode=pages` |
| Comentários | `…/comentarios` | `Comments` | `…/comments` | Nenhuma identificada |
| Relatórios | `…/relatorios` | `CampaignReports` | `…/reports` | Nenhuma identificada |
| Conferência por página | `…/conferencia` | `PageAudit` | `…/audit` | Nenhuma identificada |
| Ficha individual | Não há | Não há | `researches/<id>/forms/<id>` | Histórico e evidências da ficha |

- A PR de interface identifica a rota e o componente efetivamente usados.
- A homologação começa em `/satisfaction` e segue por cliques. A URL das abas contém `#`.
- Os testes das jornadas operacionais montam os componentes de `legacy/`.
- A rota alternativa só é usada quando a tabela ou a tarefa identifica a necessidade. A [consolidação](ROADMAP.md#consolidação-das-interfaces) ainda não começou.

## Recorte inicial de 15/12/2026

A [PR #150](https://github.com/bernardowillian/Gaucha-Gestao/pull/150) integrou a SAT-05B em `b802f9a6f4dd3b41029b9337740441668efc19ba`. O [aceite do mantenedor](https://github.com/bernardowillian/Gaucha-Gestao/pull/150#issuecomment-7743113605) registra a homologação sintética do SHA `8da43284f9c1d397883ec3f5b93eeb1aed99030c`. A [Fundação](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/49598056661) e a [Infraestrutura](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/49598056766) passaram no SHA da main, 7/7 e 3/3. Os logs confirmam SAT-02, SAT-04, SAT-05B e SAT-05B-R01, Chromium, Firefox, auditoria npm e auditoria dos locks Python.

## Inventário anterior à implementação

O [legado fixado em aee5f9b](https://github.com/bernardowillian/gaucha-satisfacao/tree/aee5f9b6327fde3ce31e20475e704ff42d9de9f0/frontend/src) fornece referência de jornada e revisão por teclado. A SPA utiliza o shell, a sessão GG-05B e os componentes Elo. Os acessos da matriz são aplicados ao escopo global ou de unidade e condicionados à leitura de pesquisa. Viewer lê. Manager e Platform Administrator operam com os grants efetivos explicitamente atribuídos. Uma atribuição apenas setorial é insuficiente.

| Jornada no legado | Destino SAT-06 | Contrato e capacidade | Elo e lacunas identificadas |
| --- | --- | --- | --- |
| Dashboard, distribuição e comentários | `/satisfaction/overview` e `/satisfaction/comments` | `sat04_dashboard`, `satisfaction.research.read` | Filtros, métricas, tabelas e estados. Lotes aparecem de forma agregada no dashboard. |
| Campanhas, edição e histórico | `/satisfaction/researches` e `/satisfaction/researches/:researchId` | `sat04_researches`, `sat04_research_history`, `sat04_save_research`, `sat04_set_research_state`, `satisfaction.research.manage` para mutações | Formulário e confirmação Elo. O Core resolve rótulos por UUID conhecido via `unit_references`. A descoberta de unidades ainda sem pesquisa depende das atribuições conhecidas e do catálogo autorizado do Core. |
| Importação e gestão de lotes | `/satisfaction/researches/:researchId/digitization` | Upload SAT-05, `sat05_progress`, `satisfaction.document.ingest`, `sat05_retry`, `sat05_cancel` | Seleção de PDF, feedback de envio e contagem real do OMR. `sat05_progress` só informa totais por estado, sem IDs e versões de trabalho ou lote. |
| Fila de conferência, recortes e recuperação | `/satisfaction/researches/:researchId/review` e `/satisfaction/researches/:researchId/forms/:formId` | `sat04_forms`, `sat04_form`, `sat04_review_answer`, `sat04_finalize_batch`, `sat05_decide_page`, ingresso de objetos autenticado | Tabela paginada e revisão Elo. Formulários contêm originais recuperáveis pelo UUID do documento e histórico da página associada. Faltam projeções para páginas sem formulário, lotes elegíveis com versões e chaves PNG. |
| Transcrição e lançamento sem PDF | Detalhe do formulário e `/satisfaction/researches/:researchId/manual` | `sat04_review_comment`, `sat04_create_manual`, `satisfaction.comment.review`, `satisfaction.form.create` | Formulário, confirmação e histórico. A autorização do Core pode devolver autoria como UUID quando o nome não é visível. |

A R05 inclui a exclusão definitiva da pesquisa completa e a limpeza de arquivos exclusivos. SAT-07 mantém a migração histórica. SAT-08 mantém a política de arquivamento e restauração. SAT-09 mantém a prova de OMR integral de 1.000 páginas e carga sustentada, conforme o aceite da SAT-05B. SAT-10 e SAT-11 mantêm piloto, exportações e evoluções.

## Aceite complementar de leitura humana

Em 15/12/2026, o mantenedor autorizou as RPCs complementares necessárias à SAT-06 exclusivamente no DEV pessoal e na CI descartável. Autorizou projeções paginadas de unidades, lotes, trabalhos, páginas, versões, históricos e chaves de evidências autorizadas. As capacidades de negócio, a identidade GG-05B, a custódia e as autoridades de worker, FastAPI e ingresso privado seguem seus contratos. A revisão final, a homologação humana e a decisão de merge permanecem abertas.

## Contratos de leitura complementares

A [migration SAT-06](../../../supabase/migrations/20261215171949_sat06_human_reads.sql) usa os executores `satisfaction_domain_executor` e `satisfaction_storage_executor`, ambos sem login e sem `BYPASSRLS`. O PostgREST valida o titular pelo pre-request GG-05B. As nove funções exigem geração de sessão humana vigente com finalidade `application` e leitura efetiva da unidade. Todas usam `search_path` fechado. Recursos inexistentes e fora do escopo devolvem lista vazia. Somente `authenticated` pode executar as RPCs.

| RPC pública | Projeção, ordenação e limite |
| --- | --- |
| `sat06_overview(p_unit uuid, p_research uuid, p_competence date, p_after uuid)` | Metadados e indicadores por pesquisa. Filtros opcionais, ordem por UUID, até 100 linhas e continuidade por `has_more`. |
| `sat06_units(p_after uuid)` | UUID, código, nome e atividade da unidade, inclusive sem pesquisa. Cursor UUID, 100 linhas. |
| `sat06_runtime(p_research uuid)` | Disponibilidade do perfil e atividade da unidade vinculada. Até uma linha. |
| `sat06_batches(p_research uuid, p_after bigint)` | UUID, sequência, nome, situação, versão, situação da conferência, contagens de páginas, erros e desconsideradas. Cursor por sequência, 50 linhas. |
| `sat06_pages(p_research uuid, p_batch uuid, p_document uuid, p_page integer, p_after_document uuid, p_after_page integer)` | UUIDs do lote, documento e formulário, nome do PDF, número, estado, disposição, recuperação, versão e motivo da página. Cursor por documento e número, 50 linhas. |
| `sat06_page_history(p_research uuid, p_document uuid, p_page integer, p_after bigint)` | Decisão humana, justificativa, autor, instante e versão. Cursor por versão, 50 linhas. |
| `sat06_jobs(p_research uuid, p_batch uuid, p_after uuid)` | UUIDs operacionais, página, estado, versão, contagem de tentativas e aceite. Cursor UUID, 50 linhas. |
| `sat06_job_history(p_research uuid, p_job uuid, p_after bigint)` | Decisão humana, motivo, autor, instante e versão. Cursor por versão, 50 linhas. |
| `sat06_evidence(p_research uuid, p_document uuid, p_page integer, p_after uuid)` | Chave PNG, tipo de recorte, indicador e instante da verificação, após publicação autorizada. Cursor UUID, 50 linhas. |
| `sat06_upload_receipt(p_research uuid, p_request uuid)` | Lote, ordinal e resultado genérico do arquivo. Somente operação encerrada do próprio titular com capacidade de ingestão. Até 40 linhas. |

A lista de unidades mantém unidades inativas para leitura histórica. O ingresso de originais e PNG confere autorização novamente no GET. A interface mantém blobs em memória e revoga as URLs ao fechar ou desmontar a visualização. Bytes já recebidos continuam sob controle do usuário após revogação. A sessão da aba guarda a intenção e os resumos de seleção descritos na R01. O teto multipart é calculado pelos bytes do corpo montado, incluindo fronteiras e cabeçalhos UTF-8. O padrão de 10.485.760 bytes por PDF coincide com o perfil DEV versionado. Para um perfil local com teto explícito diferente, alinhe `VITE_SAT05_MAX_PDF_BYTES` com `SAT05_MAX_PDF_BYTES`.

| Operação | Capacidade de negócio no escopo da pesquisa |
| --- | --- |
| Dashboard, listagens, históricos e custódia publicada | `satisfaction.research.read` |
| Criar, editar, concluir e reabrir pesquisa | `satisfaction.research.manage` |
| Enviar PDFs e consultar recibo próprio | `satisfaction.document.ingest` |
| Cancelar trabalho | `satisfaction.job.manage` |
| Retomar trabalho | `satisfaction.job.manage` mais ingestão ou recuperação conforme a origem |
| Rever voto, rever comentário e lançar manualmente | `satisfaction.answer.review`, `satisfaction.comment.review` e `satisfaction.form.create`, respectivamente |
| Recuperar, desfazer, reler e classificar página | `satisfaction.page.recover` |
| Finalizar lote | `satisfaction.batch.finalize` |

A lista de estados de OMR usa contagens de `sat05_progress`. A barra corresponde somente aos bytes enviados pelo navegador. Após perda de resposta, o recibo e a repetição usam a chave original e os mesmos parâmetros versionados. Um retorno parcial pode exigir a reconciliação já prevista na SAT-05B. A interface mostra duplicidade genérica por ordinal e mantém o risco residual de inferência da existência do PDF aceito na SAT-05B.

## SAT-06-R01 · Recuperação do envio

O [FastAPI](../../../apps/satisfaction/sat05_upload.py) distingue uma rejeição de `sat05_begin` pelo par `detail.code = sat05_begin_rejected` e `detail.request_id` igual à chave enviada. A SPA libera a intenção por essa resposta somente na primeira tentativa. O marcador se restringe à recusa de sessão ou autorização na abertura, à cota `PT429` e ao `PT409` específico de pesquisa ou lote alterado. A abertura não reutilizável, inclusive por expiração ou troca de sessão, continua ambígua. O contrato depende da mensagem específica de versão da SAT-05B. Uma mensagem desconhecida mantém a pendência. Nenhuma autoridade, RPC ou migration foi acrescentada.

A [SPA](../../../apps/web/src/modules/satisfaction/Digitization.tsx) preserva a seleção em memória após conflito e recarrega pesquisa e lotes. A intenção fica em `sessionStorage` por titular e pesquisa, com chave, versões, destino, quantidade e SHA-256 local por ordinal sobre nome, tamanho e bytes. Esses resumos servem para conferir a seleção, permanecem privados na aba e não substituem a validação ou a deduplicação do servidor. A repetição exige a mesma seleção na ordem original. Intenções antigas sem resumos permitem somente consultar o recibo.

O HTTP 200 terminal exige confirmação de encerramento pelo FastAPI e resultados completos em ordem. Um recibo encerrado com todos os ordinais confirmados ou duplicados conclui o envio. Uma linha com ordinal nulo e estado `unresolved` permite liberar manualmente a abertura encerrada sem arquivos. O operador deve manter a aba e consultar o recibo após perda de resposta. Erro genérico, 202, recibo vazio, parcial ou indisponível e recusa posterior à primeira tentativa preservam a chave. Após novo login do mesmo titular na aba, use **Consultar recibo**. Se não houver confirmação, solicite reconciliação. Fechar a aba perde o armazenamento de sessão.

O contrato atual não prova a inexistência de uma abertura cuja primeira resposta se perdeu. Para automatizar esse caso seria necessário aprovar uma decisão atômica do titular que impeça uma abertura tardia da chave antes de declarar sua inexistência definitiva. Essa extensão segue fora da R01.

### Acesso administrativo na R01 · histórico anterior à decisão de 16/12/2026

O título Platform Administrator exige atribuição operacional adicional. Para homologar em A, use `satisfaction_manager` com escopo `unit` na unidade sintética A e setor nulo. Em Administração → Usuários → Atribuições → Conceder acesso, o Core exige `admin.user.manage` global e todas as permissões do papel no escopo, inclusive as de prova SAT-02. Confira a trilha e revalide o acesso após a concessão. Se não existir concedente habilitado, a primeira concessão exige decisão de governança. A homologação pode prosseguir com o Manager sintético.

## SAT-06-R02 · Autoridade global

Em 16/12/2026 o mantenedor aprovou o acesso operacional integral do Platform Administrator a todos os módulos. A [migration incremental](../../../supabase/migrations/20261217104300_sat06_global_administrator.sql) verifica os papéis protegidos e o catálogo e inclui as nove capacidades da tabela de operações acima no papel global. O administrador passa de 39 para 48 permissões. O inventário das demais capacidades humanas do Core não encontrou outra lacuna. A conta pessoal e suas atribuições permanecem intactas.

Manager passa de 11 para nove capacidades e Viewer de duas para uma. A migration desvincula `satisfaction.probe.read` e `satisfaction.probe.update` dos papéis de produto. O [ensaio SAT-02](../../../tests/integration/sat02.mjs) usa papéis temporários próprios. Isso preserva a prova sem incluir autoridade experimental no administrador nem criar exceções em `private.can_delegate` e `private.can_revoke`. Os três vínculos retirados e os nove incluídos passam pela auditoria do Core. Uma reversão exige nova migration aprovada que retire esses nove vínculos e restaure os três originais, após revisar delegações posteriores e trabalhos em curso sujeitos à suspensão SAT-05.

Com a sessão humana `application` vigente, entre em **Qualidade → Pesquisa de Satisfação**. Confira duas unidades e as ações de gestão. A fila depende do consumidor da unidade atendida. Em **Administração → Usuários → Atribuições**, conceda e revogue Manager e Viewer em uma conta sintética autorizada. Confira o efeito no backend e a autoria. A [prova Chromium](../../../tests/integration/sat06-browser.mjs) executa essa matriz administrativa somente na CI descartável. O [teste de domínio](../../../tests/integration/sat04.mjs) cobre operações em duas unidades, conflitos, revogação e negações. O [teste do Core](../../../tests/database.test.ts) exige cobertura global efetiva para futuras capacidades.

## Roteiro de homologação no notebook

1. Confirme o checkout principal, branch candidata, SHA e Vite em `http://127.0.0.1:5173`. Confira o ledger de aplicação e as duas alterações administrativas da SAT-05B separadamente.
2. Use as contas sintéticas Manager, Viewer da mesma unidade e Manager de outra unidade. O inventário privado contém as credenciais e os UUIDs das fixtures.
3. Como Manager, abra Qualidade → Pesquisa de Satisfação. Confira filtros e ausência de dados. Crie uma pesquisa, registre um formulário manual e transcreva um comentário.
4. Na pesquisa, abra Digitalização. Envie o PDF sintético. Confira o recibo, repita o PDF em nova operação para observar a duplicidade genérica e acompanhe os estados reais do OMR.
5. Abra Conferência e recuperação. Consulte os votos, o original e um PNG. Recupere a página rejeitada, desfaça e solicite uma nova leitura. Confira os históricos e finalize a conferência com justificativa quando houver pendências.
6. Conclua e reabra a pesquisa. Confirme as pendências quando o contrato exigir e verifique a trilha de transições.
7. Como Viewer, consulte resultados, comentários, formulários e os arquivos que o backend autorizar. Os controles de escrita ficam indisponíveis. Como Manager da outra unidade, abra o mesmo link e confira a indisponibilidade uniforme.
8. Use Tab, Enter e Escape em filtros, tabelas e caixas de edição. Confira a navegação no notebook e em viewport móvel.
9. A desativação do perfil de ensaio e a remoção de fixtures exigem inventário e autorização específica. No encerramento de 21/12, preservar serviços e sessões em uso no DEV pessoal. Ver [operação delimitada](SAT05B_IMPLEMENTATION.md#operação-delimitada-no-dev).

O ensaio de navegador da CI roda no Compose descartável já usado pelas regressões SAT-05B, com os mesmos dez jobs corporativos. O artefato `sat06-screenshots` reúne as telas sintéticas capturadas durante o ensaio. [Prova Chromium](../../../tests/integration/sat06-browser.mjs) · [Matriz de projeções e escopos](../../../tests/integration/sat04.mjs) · [Negação com identidade técnica](../../../tests/integration/sat05-identity.mjs)

A revisão do diff é do agente. A segunda revisão humana independente ainda não ocorreu. A homologação no notebook, o aceite humano para merge e os gates de liberação permanecem decisões separadas. **PROD NO-GO.**

## Checkpoint local para homologação

O checkout `/hd/projetos-empresa/Gaucha-Gestao` usa o projeto existente `gaucha-gestao-local`, PostgreSQL 17.6 e Identity estrito. A migration complementar foi aplicada em sequência, chegando a 83 migrations da aplicação. O catálogo confirma as duas alterações administrativas em registro separado. O Vite responde no loopback da porta 5173.

O ensaio local Chromium concluiu com contas e formulários sintéticos, incluindo complementação, perda de resposta após upload aceito, recibo, deduplicação, recuperação e nova leitura, conflito de versão, logout e teste de Viewer a 375 px. O PDF e o inventário privado permanecem disponíveis para homologação. O consumidor deste ensaio atende somente à unidade sintética A. A unidade B permite provar o isolamento de leitura.

A alteração SQL consiste em projeções, grants mínimos aos executores e índices auxiliares. Ela preserva os dados e o histórico. Uma reversão aprovada pode retirar as novas assinaturas e os acessos auxiliares em migration incremental após restaurar a versão anterior da SPA. Os registros de formulários, votos e custódia permanecem sob seus contratos anteriores.

## SAT-06-R03 · Paridade obrigatória em 17/12/2026

O mantenedor rejeitou visual e operacionalmente a primeira implementação em 17/12/2026. A validação técnica de 73faf54 (10/10 checks) e as revisões favoráveis de R01 e R02 não constituem homologação. O requisito vigente é preservar a organização, as funcionalidades e o fluxo operacional do Gaúcha Satisfação em aee5f9b, sem adaptação estética ao Elo, conforme a segunda reprovação de R03. A [matriz de paridade e roteiro](SAT06_PARIDADE.md) complementa o inventário inicial e prevalece para a navegação.

A entrada em `/satisfaction` apresenta unidades, indicadores, pendências e o consolidado expansível. Em `/satisfaction/units/:unitId`, verificar Resumo, Pesquisas e Evolução. Acessar a pesquisa e verificar, na ordem, Visão geral, Importar PDFs, Recuperação de páginas, Cadastro manual, Revisão de votos, Comentários, Relatórios e exportação e Conferência por página. As rotas globais anteriores continuam acessíveis. A apresentação das capas é compartilhada no Core. O PDF é consultado pelo ingresso privado e aberto na folha selecionada quando o navegador dispõe de leitor PDF.

As gravações utilizam os contratos anteriores. Permanecem obrigatórios a sessão humana, escopo efetivo, versões, reconciliação R01 e autoridade global R02. Nenhuma nova permissão, migration ou transferência foi autorizada pela R03. Homologação de Bernardo pendente, PR em Draft, sem merge ou implantação. PROD NO-GO.

## SAT-06-R03 após a reprovação de 06c640f

A entrada em Qualidade abre diretamente `/satisfaction`. O módulo carrega os componentes de `frontend/src` da revisão `aee5f9b6327fde3ce31e20475e704ff42d9de9f0` de Gaúcha Satisfação. O shell e a identidade GG-05B continuam ativos. O Shadow DOM isola o CSS e o preflight. Consultas de largura usam o contêiner disponível. Um slot mantém UnitCardFrame e UnitCover na cascata institucional. Manrope, Lucide e Recharts reproduzem tipografia, ícones e gráficos. PDF.js renderiza os originais obtidos por acesso privado, sem iframe.

O percurso principal usa `#unidades/<uuid>` e `#pesquisas/<uuid>/<aba>` dentro da rota. Os endereços anteriores continuam disponíveis para compatibilidade e reconciliação R01. O adaptador converte os contratos SAT-04 a SAT-06 sem alterar banco, consumidor, autorização nem custódia. Não há chamadas ao serviço HTTP legado. A leitura das filas requer detalhamento por formulário, com risco de latência em pesquisas grandes.

A [matriz](SAT06_PARIDADE.md) registra as lacunas. A homologação pessoal continua pendente, sem segunda revisão humana, sem merge e sem deploy. SAT-07 não iniciada. PROD NO-GO.

## Aceite visual parcial de 17/12/2026 · commit 1d088c5

O mantenedor registrou aceite visual na tela inicial do módulo em `http://127.0.0.1:5173/satisfaction` para a remoção da barra branca superior interna do legado (cabeçalho "Gaúcha / Gestão de satisfação", instalação local e Pendências), a remoção do botão "Nova unidade" e o reposicionamento do botão "Pendências" para o lugar antes ocupado por "Nova unidade", reaproveitando o componente existente. O ajuste foi implementado pelo OpenCode com DeepSeek V4.1 Flash 1214 Free no commit [`1d088c5`](https://github.com/bernardowillian/Gaucha-Gestao/commit/1d088c5948e9c9e4fcb46d105459f0f68c0f6dca), sem alteração de backend, permissões, rotas, contratos ou dados.

**Este aceite é restrito ao ajuste mencionado e não homologa a SAT-06 completa.** O controle dos ajustes, o histórico de reprovações e as pendências da R03 estão no [ROADMAP.md](ROADMAP.md#controle-dos-ajustes-e-aceites-da-homologação-sat-06).

## SAT-06-R04 · Visão geral

Em 18/12/2026, a [migration incremental](../../../supabase/migrations/20261218120000_sat06_overview.sql) acrescenta uma leitura humana com sessão GG-05B `application`, executor `satisfaction_domain_executor`, RLS, `search_path` vazio e execução pública restrita a `authenticated`. O administrador global mantém a cobertura do Core. Nenhum papel recebe capacidade de gestão ou acesso direto a tabelas.

Nas tabelas `batches`, `pages`, `forms`, `answers` e `comment_revisions`, apenas o predicado SELECT de `sat04_read` muda de `satisfaction.in_scope('satisfaction.research.read', research_id)` para `research_id in (select r.id from satisfaction.researches r)`. O primeiro verifica a existência da pesquisa visível e reaplica `satisfaction.allowed('satisfaction.research.read', r.unit_id)`. Essa é exatamente a única política SELECT de pesquisas para o executor, sem herança ou bypass. A nova expressão avalia o conjunto por instrução e mantém a decisão no Core. Alterações futuras na RLS de pesquisas ou nas associações desse executor exigem reavaliar essa equivalência. Para reverter, retornar primeiro o cliente anterior e restaurar os cinco predicados acima por nova migration, revogando a RPC complementar. Não há dados a reconstruir.

A consulta separa formulários publicados de `form_scope`, votos, lotes de `batch_quality` e páginas antes das junções finais. Um lote não vazio incompleto e não confirmado conta uma vez em Pendências. Recuperação considera página sem decisão, sem recuperação concluída e sem reconhecimento. O resultado provisório segue o dashboard. O cliente divide favoráveis pelo total válido, preserva ausência de resultado e ordena por competência e nome. Nenhum texto de comentário, histórico, PDF ou evidência compõe a resposta.

O cliente avança pelo UUID da última pesquisa enquanto houver continuação. A RPC sinaliza também as linhas intermediárias se o transporte cortar uma página. Unidades, inclusive vazias, usam o cursor de 100 de `sat06_units`, abaixo do limite PostgREST de 1.000. As páginas representam leituras sucessivas, sem snapshot persistente. A entrada direta antecipa o código durante a autenticação. Registry e Central compartilham um resultado por montagem, isolada por titular, sessão e escopos. Foco, visibilidade e intervalo de 15 segundos aproveitam a leitura em curso. Uma escrita durante a leitura agenda uma nova consulta e descarta a resposta ultrapassada. Falha de autorização limpa a projeção. Em erro de rede, a última leitura da mesma montagem permanece com aviso. Detalhes e filtros analíticos continuam usando SAT-04.

## Ajustes de interface pós-R04 · 18/12/2026

Quatro refinamentos solicitados pelo mantenedor foram implementados na branch `codex/sat-06-native-frontend` e aguardam homologação humana no notebook. Nenhuma alteração foi feita em backend, RPCs, migrations, RLS, permissões, contratos, fórmulas, consultas ou dependências. Não há nova consulta para cores ou estados.

1. **Central de pendências acima dos cartões.** O portal da Central e os cartões de unidade do legado ficam no light DOM e eram pintados depois do popover, que não tinha empilhamento próprio. O ajuste localizado em `legacy/styles.css` define `z-index: 5` em `.pending-center` e `z-index: 1` em `.pending-popover`, dentro do contexto de empilhamento do conteúdo legado. A Central fica à frente dos cartões e do conteúdo da página sem atravessar o cabeçalho fixo do shell (`--z-header: 30`) nem os modais (`--z-modal: 50`); posição, aparência, conteúdo e operação foram preservados.
2. **Fechamento por clique externo.** `legacy/PendingCenter.tsx` registra ouvintes de `pointerdown` e `click` em captura no `document`. O fechamento ignora eventos internos ao painel e ao popover usando `event.composedPath()` com fallback para `Node.contains`, cobrindo o retargeting do Shadow DOM. O clique de abertura no `summary` e as interações internas não fecham a Central; cliques externos fecham, e permanecem o botão de alternância, `Escape` com retorno de foco, fechamento por mudança de localização e por link interno, além do intervalo de atualização. Os ouvintes são removidos ao desmontar.
3. **Cores da satisfação conforme o legado.** A classificação original de `aee5f9b` foi preservada em `indicatorTone.ts`: `HIGH_SATISFACTION = 80`, `MODERATE_SATISFACTION = 60`, `null` → `empty`, `>=80` → `high`, `>=60` → `moderate`, abaixo de 60 → `low`. A paleta exata do legado é `high` `#15803d`/branco, `moderate` `#facc15`/`#322605`, `low` `#dc2626`/branco e `empty` `#e6ebe8`/`#34453d`. Ela foi aplicada de forma localizada aos percentuais de satisfação da entrada, unidades, evolução, painel consolidado, pesquisa, indicadores e telas legadas de campanhas, auditoria e recuperação, em `consolidated.css` (light DOM), `legacy/styles.css` (Shadow DOM) e `satisfaction.css` (nativo). O valor `42,9%` resulta `low`; `Sem dados`/`null` permanece `empty`; marcadores de resultado provisório, avisos e estados sem votos foram preservados. **Limitação de fidelidade:** no baseline `aee5f9b`, o tom era aplicado apenas a `.indicator-summary-card`; a extensão aos demais indicadores percentuais é o refinamento solicitado, usa a mesma paleta e os mesmos patamares, sem inventar faixas ou cores.
4. **Título da entrada.** Em `legacy/Registry.tsx`, o `PageHeading` de `/satisfaction` passou de `Unidades` para `Pesquisas de satisfação`. O subtítulo, o breadcrumb, a seção "Unidades cadastradas", o título nativo `Pesquisa de Satisfação` de `?results=1` e os demais textos foram mantidos.

**Registro do mantenedor sobre a R04:** a percepção favorável do desempenho percebido da R04 é restrita a esse aspecto e não constitui aprovação de segurança, homologação integral, aceite de merge ou liberação operacional. A PR #151 permanece em Draft; homologação humana dos ajustes e do conjunto pendente, sem segunda revisão independente. **PROD NO-GO.**

## SAT-06-R05

A SPA mantém criação, conclusão, reabertura e correções humanas. A edição de unidade permanece no Core. Em 21/12/2026 o mantenedor aprovou a retirada da edição de unidade e solicitou a volta de **Editar pesquisa** nos dois percursos. A edição envia nome, competência e versão a `sat04_save_research`, exige gestão na unidade e preserva a unidade de origem.

No lote novo, informe opcionalmente nome de até 120 caracteres e 1 a 10.000 folhas físicas, incluindo referências. Numere páginas a partir de 1 em cada PDF. Em complementos, o lote mantém nome e total. As referências se aplicam apenas aos PDFs acrescentados. Se perder a resposta, preserve a aba e consulte o recibo antes de repetir. Use a intenção original com a mesma seleção e os mesmos metadados. Se a sessão mudou ou houver resultado parcial, reconcilie antes de prosseguir.

Em **Excluir pesquisa**, confira o impacto e digite `excluir pesquisa`. Se o processamento estiver ativo, aguarde e atualize. Após falha, abra a mesma pesquisa e selecione **Excluir pesquisa → Retomar exclusão**. O estado pendente preserva os vínculos e a reserva. Consulte o [procedimento de custódia](SAT05B_IMPLEMENTATION.md#sat-06-r05) em caso de reconciliação física.

### Retomada do SAT-05 no notebook

Em 21/12/2026 o mantenedor autorizou a retomada automática e um segundo consumidor **somente no DEV pessoal**. O perfil precisa estar provisionado e habilitado. O [contrato SAT-05B](SAT05B_IMPLEMENTATION.md) permanece vigente. Nenhuma sessão é salva em disco pelo supervisor.

- O [Compose](../../../infra/local/compose.sat05.yaml) usa `unless-stopped` para ingresso e transferência. O [overlay opcional](../../../infra/local/compose.sat05-secondary.yaml) acrescenta um processo com identidade, papel, senha SQL e unidade próprios. Ele compartilha a rede do primeiro worker para manter a origem HBA, sem porta nova. Atualize a imagem local do primeiro antes de recriar o segundo.
- O [supervisor](../../../infra/local/sat05_notebook.py) usa o socket Docker local e o projeto fixo `gaucha-gestao-local`. O timer de usuário roda no boot com linger e confere os serviços a cada 45 segundos. Uma partida nova da transferência perde o estado de renovação de ambos. Reiniciar o primeiro worker também exige reanexar o segundo à rede.
- Cada retomada confere unidade, papel e geração autorizados, executa `disable_consumer`, confirma a transação, executa `drain_consumer`, autentica no canal interno, valida o titular e usa `bind_consumer`. A sessão chega por stdin. A primeira renovação no GoTrue confirma a partida. Uma revogação externa muda a geração e impede o vínculo automático. Com os processos estáveis não há novo login.
- O diretório privado `~/.config/gaucha-gestao/sat05` (0700) contém o perfil com os dois consumidores autorizados, os caminhos dos segredos SQL separados e `workers.json` (0600), inventário de autenticação técnica e estado de retomada. A ordem é `worker`, `secondary`. Somente o provisionamento autorizado define titular, unidade, senha e geração inicial. Nunca copie o inventário no Git ou em logs. Uma divergência de geração, inclusive por interrupção entre o commit e a gravação local, exige conferência do operador. Não force o estado pendente nem reabilite uma revogação.

Para atualizar a instalação **já provisionada**, a partir da raiz do checkout aprovado no notebook, com a fila ociosa, use os comandos abaixo. As cópias privadas evitam executar código de outra branch na partida.

```bash
systemctl --user stop gg-sat05.timer
install -d -m 700 ~/.local/lib/gg-sat05 ~/.config/systemd/user
install -m 600 infra/local/{sat05_notebook,sat05_runtime_proof}.py ~/.local/lib/gg-sat05/
install -m 600 infra/local/gg-sat05.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
loginctl enable-linger "$USER"
systemctl --user enable --now gg-sat05.timer
systemctl --user start gg-sat05.service
systemctl --user list-timers gg-sat05.timer
journalctl --user -u gg-sat05.service -n 10 --no-pager
docker ps --filter name=gaucha-gestao-local-satisfaction --format '{{.Names}} {{.Status}}'
```

Para manutenção, desative primeiro o timer com `systemctl --user disable --now gg-sat05.timer` e aguarde o fim do serviço. Parar o timer não revoga consumidores. Para retirar o perfil, siga a desabilitação e drenagem do SAT-05B. O linger mantém o gerenciador de usuário ativo sem login e afeta também outros serviços do usuário. Revise essas dependências antes de desfazê-lo.

Após reinício, confira os quatro contêineres, o resultado do serviço e a renovação dos dois consumidores. Um worker pode estar ativo aguardando stdin. Confirme o processamento pela evolução de um lote sintético. Se o proxy responder 503, confira primeiro a transferência e o ingresso. Preserve a aba original, pois `sessionStorage` difere entre `localhost` e `127.0.0.1`. Consulte o recibo na rota de digitalização antes de iniciar qualquer repetição.

## SAT-06-R06-A — tempo de processamento dos formulários

A [issue #153](https://github.com/bernardowillian/Gaucha-Gestao/issues/153) compara o DEV pessoal em `3736be9` com o [leitor legado](https://github.com/bernardowillian/gaucha-satisfacao/blob/aee5f9b/backend/app/import_worker.py). Ambos executam um processo por folha e OpenCV com uma thread. O legado persiste localmente em SQLite. A SAT-05 grava e relê cada PNG privado. Para 89 folhas reconhecidas são 801 recortes e 1.602 transferências, cada uma com autorização e encerramento duráveis. No notebook, o volume PostgreSQL fica no HD rotacional em `/hd`. As esperas entre objetos e os débitos dominam o tempo. A duração interna do débito exclui parte dos commits e do transporte.

O [worker](../../../apps/satisfaction/sat05_worker.py) valida os recortes e planeja até nove por folha em uma transação curta. Só após o commit envia pares pelas duas vagas existentes. Cada objeto mantém POST sem sobrescrita, GET, tamanho, digest, versão e recibo próprios. A sessão e a conexão do worker ficam no coordenador. A [transferência](../../../apps/satisfaction/sat05_transfer.py) reutiliza até duas conexões SQL em autocommit, com nova decisão por operação e descarte em erro. Permanecem o limite global de duas vagas, o consumidor por unidade, o confinamento, o motor, as cotas e a promoção com fence. Uma falha no par pode deixar um objeto já enviado para reconciliação. Avaliar contenção com ingressos simultâneos na homologação.

### Ensaio no notebook

Em duas pesquisas exclusivas da fixture DEV, enviar pelo ingresso autenticado dez PDFs de 10 × 6 e 9 × 4 folhas (36,27 MiB). Usar `tests/synthetic_pdf.py` com oito respostas alternadas, quatro orientações, inclinação de −1,2° a +1,2°, comentários alternados, ruído de 0 a 7 (semente 153) e sete folhas sem grade. Um comentário PDF antes de EOF distingue a segunda série para a deduplicação global. Comparar o raster e os resultados por ordinal e página, incluindo todas as alternativas, e os hashes dos PNGs entre execuções. Não usar digitalizações reais.

No mesmo notebook o leitor legado em modo híbrido rc.2 levou 50,13 s nas 96 folhas, sem ingresso, SQLite ou UI. Amostra instrumentada de dez folhas no subprocesso atual com confinamento ativo, em média por folha, deu 45 ms de inicialização até carregar o domínio, 19 ms de renderização, 407 ms de leitura do bitmap (inclui imports nativos), 27 ms de conversão PNG e 578 ms totais incluindo abertura, serialização e saída. São medições auxiliares, com carga de fundo variável.

| Etapa em segundos | 3736be9 | 315c044 |
| --- | ---: | ---: |
| Ingresso (abertura até fechamento) | 12,57 | 12,84 |
| Fila até primeira aquisição / espera média por documento | 1,83 / 230,67 | 0,59 / 123,47 |
| GET dos originais, soma dos débitos | 1,02 | 0,82 |
| POST / GET dos recortes, soma dos débitos | 119,75 / 65,98 | 124,27 / 53,20 |
| Persistência final, soma do último GET até processed_at por PDF | 1,07 | 0,84 |
| Abertura até última folha persistida | **543,30** | **289,53** |
| Uma atualização das RPCs principais do resumo com 89 formulários | 10,00 | 6,63 |

Não somar as linhas. O ingresso já libera documentos enquanto recebe os demais. Os débitos se sobrepõem na candidata. A duração média entre fim do POST e início do GET caiu de 131 para 42 ms na sequência global dos débitos de cada tentativa, que agora intercala objetos. A UI aguarda 700 ms após a resposta. A amostra de RPCs reproduz paginação, detalhes em grupos de quatro, painel e histórico, sem pintura do navegador e fora do total. A referência de UI coincidiu com atividade de fundo. Nenhuma alteração de UI. A RPC de detalhe retornou `confirmed_marks` como lista e o adaptador compara com o número 1. O zero exibido requer revisão separada.

**Ganho de 46,7% no tempo total. Meta de 60 s não atingida.** Restam 229,53 s acima da meta. A leitura isolada estimada em 55,4 s (96 × 0,5775) deixaria 4,6 s para as demais etapas. Só os 1.602 débitos de recortes medidos na candidata ocupam ao menos 88,7 s de relógio com duas vagas. O total é 5,78 vezes a leitura legada isolada. Uma execução por versão, com carga variável, não demonstra o tempo completo da aplicação antiga.

Em cada série, 10 documentos com uma tentativa cada, 96 páginas, 89 reconhecidas e 7 rejeitadas por geometria. Nenhuma diferença frente ao leitor antigo nos rasters, motivos, sinalização de comentário ou nas 712 respostas (estado, sugestão e marcações). Os 801 PNGs verificados por série têm objetos distintos e hashes idênticos entre séries. Na janela monitorada (fim da referência e candidata, amostras a cada 10 s), pico de 79 °C e contador térmico do pacote estável em 20. Sem migration ou mudança de limites de CPU. Homologação e aceite humano pendentes.

### R06-A · segunda rodada de 21/12/2026

[Complemento da #153](https://github.com/bernardowillian/Gaucha-Gestao/issues/153#issuecomment-7911643105) · referência `2ccb3a2` (código `315c044`) · worker `26ceca8`. No mesmo DEV, os dez PDFs sintéticos de semente 153 receberam um comentário distinto antes do EOF por pesquisa para evitar a deduplicação entre séries. O PostgreSQL continuou no HD, com `fsync` e `synchronous_commit` ligados.

O coordenador planeja uma folha por transação. Após o commit, mantém até dois envios em curso, inclusive na transição de folha. Assim que uma vaga fica livre, ela recebe outro PNG. Os recibos seguem a ordem do plano. Um único subprocesso confinado pode ler a folha seguinte do mesmo PDF enquanto os envios avançam. O coordenador controla SQL, renovação e sessão. Cada envio recebe uma cópia dos tokens. Erros interrompem a publicação, aguardam os trabalhos em curso e podem deixar planos ou objetos para reconciliação. A promoção continua sujeita ao fence. O ingresso privado, GoTrue, RLS, cotas, versões, releitura e digest continuam por objeto. Sem migration ou alteração do supervisor, do motor ou dos limites de recursos.

Um protótipo local aguardou até 6 ms para compartilhar um commit entre duas decisões SQL individuais da mesma tentativa, método e fase. Economizou 208 commits em 3.264 decisões do ingresso (incluindo originais) e levou 265,33 s. A espera média do fim do POST ao início do GET **da mesma chave** passou de 142,83 para 147,40 ms. Houve atividade de build durante parte do ensaio. Não se pode atribuir o resultado a uma única mudança. O agrupamento SQL foi descartado. A métrica de 42 ms da primeira rodada intercala chaves diferentes.

**Legado com persistência.** No checkout `aee5f9b`, motor híbrido rc.2, a fixture de teste usou FastAPI TestClient, arquivos e SQLite exclusivos no mesmo HD. Foram 3,31 s para o ingresso dos dez arquivos, 90,05 s desde o início do ingresso até esvaziar a fila com `work_one` sequencial e mais 0,07 s para detalhe do lote e painel. As 96 folhas resultaram em 89 reconhecidas e sete rejeitadas. O pico amostrado a cada 5 s foi 80 °C e o contador de throttling do pacote avançou de 20 para 23 durante o ensaio legado. Não houve medição da pintura da UI ou do agendamento normal do piloto. O legado não executa a mesma custódia privada de evidências. Os 50,13 s anteriores mediam apenas leitura.

**Caminho crítico de `26ceca8`.** Uma imagem temporária do DEV mediu intervalos monotônicos em tmpfs, sem conteúdo ou identificadores. Em 189,71 s de relógio, a união dos intervalos de POST até o recibo do GET ocupou 170,38 s. Dos 67,01 s de leitura isolada, 57,21 s coincidiram com transferências. A inspeção dos dez PDFs consumiu 1,34 s, os 89 planos 5,62 s e as dez chamadas de publicação 0,88 s. A renderização está incluída na leitura. A amostra anterior de dez folhas mediu 19 ms de renderização por folha. Não somar etapas sobrepostas.

| Trecho instrumentado dos PNGs | Chamadas | Soma em segundos |
| --- | ---: | ---: |
| Identidade, incluindo GoTrue | 1.602 | 85,53 |
| Autorização e commit antes do Storage | 1.602 | 64,97 |
| Envio ao Storage, incluindo cópia de entrada | 801 | 76,14 |
| Releitura do Storage até a cópia integral | 801 | 22,81 |
| Encerramento e commit | 1.602 | 79,70 |
| Worker, POST até recibo conferido, incluindo os trechos acima | 801 | 338,02 |

A diferença entre as medições do worker e do ingresso foi 8,87 s agregados. Inclui HTTP interno, entrega, digest e agendamento. As 3.264 chamadas de autorização do login de transferência, incluindo originais, consumiram 6,82 s de execução no `pg_stat_statements`. Só nos PNGs, as duas fases SQL em autocommit levaram 144,67 s no cliente. A diferença de pelo menos 137,85 s inclui confirmação durável, transporte e espera. Não isola o tempo de fsync. A espera média entre fim do POST e início do GET da mesma chave caiu para 121,74 ms. A soma das lacunas sem nenhum PNG entre o primeiro POST e o último GET de cada documento caiu de 102,91 para 15,10 s, pela união dos intervalos do ledger.

**Limite de decisão.** Com os custos medidos e duas vagas, 338,02 ÷ 2 dá um piso de 169,01 s para as transferências. Para caber em 60 s, cada PNG teria de ocupar em média no máximo 149,8 ms contra 422,0 ms, redução mínima de 64,5%, mesmo sem outras esperas. A leitura de 67,01 s também excedeu a meta nesta série. Não há evidência de equivalência para substituir o GET por metadados do POST.

- Mesmo eliminando hipoteticamente todo o custo das duas fases SQL, sobrariam 96,68 s de transferências com duas vagas. Um ensaio autorizado de disco de menor latência com a mesma durabilidade poderia medir uma fração desse ganho.
- Um pacote por folha reconhecida reduziria 801 objetos para 89 e 1.602 operações para 178. A 422 ms por pacote, a conta idealizada seria 18,8 s com duas vagas, sem estimar o custo dos bytes adicionais. Exigiria novo contrato para isolamento, acesso por recorte, verificação, recibos, cotas e reconciliação. Não resolve sozinho o custo do leitor. Nenhuma dessas alternativas foi aplicada.

| Medição em segundos | Referência | Instrumentada | Sem instrumentação |
| --- | ---: | ---: | ---: |
| Ingresso | 12,84 | 15,63 | 11,69 |
| Primeira aquisição / espera média | 0,59 / 123,47 | 0,77 / 84,86 | 9,54 / 83,33 |
| GET de originais, soma dos débitos | 0,82 | 0,82 | 0,93 |
| POST / GET de PNGs, soma dos débitos | 124,27 / 53,20 | 108,69 / 54,66 | 90,19 / 56,14 |
| Último GET até persistência, soma por PDF | 0,84 | 0,85 | 0,89 |
| Abertura até última persistência | **289,53** | **189,71** | **187,73** |
| Atualização das RPCs, medida à parte | 6,63 | 7,45 | 9,63 |

**Resultado.** Redução de 34,5% e 35,2% frente à referência. Amplitude de 1,98 s em duas séries com instrumentação diferente e carga variável, insuficientes para estimar percentis. A espera do POST ao GET da mesma chave foi 110,61 ms na repetição. O tempo até a UI concluída continua sem medição. As consultas de resumo ocorreram depois da persistência e não incluem a espera de 700 ms nem a pintura.

Nas três séries novas, incluindo o protótipo, houve dez documentos com uma tentativa cada, 89 reconhecidas e sete rejeitadas por geometria. Nenhuma diferença de raster, motivo, comentário ou nas 712 respostas frente ao leitor legado. Cada série teve 801 recibos verificados, 801 objetos distintos, zero duplicação por documento, folha, tipo e indicador e zero diferenças de SHA-256 por recorte contra a referência. Apenas pesquisas sintéticas novas. Hebrom, R04, R05 e `confirmed_marks` permanecem intactos.

Amostras de 5 s do pacote mostraram 80 °C e contador 20 → 20 no protótipo, 85 °C e 23 → 23 na série instrumentada, 81 °C e 23 → 25 na repetição sem instrumentação. O contador é global e o pico amostrado não captura transientes. Houve throttling na janela final, sem atribuição exclusiva ao processo. Ensaios de carga encerrados. **Estabilidade térmica, meta de 60 s e aceite humano pendentes.** A última série excedeu a meta em 127,73 s. Sem mudança de arquitetura, segurança ou durabilidade.

## SAT-06-R06-B · Recuperação integral (#154)

A migration `20261221120000` mantém a assinatura de `sat05_decide_page` e o formato anterior de respostas. Em `save`, o editor envia em `p_answers` os campos `marks` (oito listas por indicador), `comment` (none, later ou transcribe), `text` e `comment_version` numérica (zero na ausência de revisão). Uma lista vazia significa branco. O banco rejeita duplicatas e opções desconhecidas, ordena pela prioridade do legado aee5f9b e contabiliza somente a melhor marca de cada indicador. A decisão registra todas as marcas e versões. O texto fica em revisões de comentário. Uma revisão posterior de voto prevalece sobre as marcas antigas na reabertura.

A transação bloqueia pesquisa, lote e página, verifica sessão, unidade, permissão de recuperação e versões. Alterar comentários exige também `satisfaction.comment.review`. Adiar cria pendência, transcrever requer texto e indicar ausência remove o comentário anterior por revisão. Desfazer registra uma revisão compensatória quando necessário e recusa alterações concorrentes. A mesma solicitação do mesmo ator retorna a versão gravada. Conteúdo divergente com a mesma chave gera conflito. Qualquer falha reverte o conjunto. Em caso de regressão, suspender a edição e corrigir em migration incremental, preservando decisões e revisões.

Em Importar, `sat06_pages.received_at` vem do documento e `sat06_batches.received_at` vem do lote (migration `20261221121000`). A cobertura usa o maior número entre folhas esperadas e encontradas, descontadas as referências. A contagem segue o legado por leitura automática mais recente. Voto válido sem regra é único, a regra de melhor marca identifica os múltiplos resolvidos e o branco entra na cobertura automática. Marcas humanas não viram leituras OMR. O campo `confirmed_marks` é uma lista.

Em 21/12/2026, o mantenedor aprovou os 20 critérios da [#154](https://github.com/bernardowillian/Gaucha-Gestao/issues/154#issuecomment-7915152264), inclusive os filtros. A [validação técnica](VALIDATION.md#sat-06-r06-b) registra o estado após as decisões humanas, a auditoria do DEV e a concorrência.

A R06-A foi aceita pelo mantenedor em 21/12/2026. Há relato de demora ao carregar recuperação, revisão e comentários. Esta rodada não altera desempenho nem executa benchmarks intensivos. A #152 permanece aberta. Sem SAT-07 ou liberação de produção.

### Desfazer restaura a recuperação anterior

Regra aprovada pelo mantenedor em 29/12/2026. Desfazer uma recuperação restaura integralmente a anterior: estado e alternativa consolidada de cada resposta, todas as marcas múltiplas, o comentário transcrito, a situação do comentário e a correspondência entre evidências e decisões. Sem recuperação anterior, volta o estado que precedia a primeira, sem presumir Em branco. O histórico, a auditoria e as evidências originais permanecem: desfazer acrescenta uma decisão.

A RPC restaura respostas e comentário. As marcas múltiplas e **Não existe comentário** não ficam na ficha: a [interface operacional](#interface-operacional-e-rotas) os [reconstrói pelo histórico](../../../apps/web/src/modules/satisfaction/legacy/recoveryHistory.ts) das decisões da página, da primeira à última, devolvendo a cada desfazimento o que valia antes do salvamento desfeito. Um valor só é aplicado enquanto a resposta ou o comentário continuar na versão a que corresponde. Revisão individual, releitura ou outro salvamento posterior prevalecem. Sem registro suficiente, como em salvamentos anteriores às marcas, a tela mostra o que está gravado na ficha e não cria marcas.

## SAT-06-R07

Em **Importar PDFs**, selecione o lote. Use **Excluir PDF** junto ao arquivo ou **Excluir lote** no cabeçalho. Confira a unidade, a pesquisa, o lote, as páginas de referência e os registros afetados. Digite `excluir pdf` ou `excluir lote`, marque a ciência e confirme. Aguarde o recibo antes de sair. A operação é definitiva.

Se o processamento estiver ativo, aguarde e consulte novamente. Se a conexão cair, volte à mesma ação no mesmo alvo e selecione **Retomar exclusão**. Mesmo com zero arquivos no catálogo, a reconciliação excepcional pode ser necessária. O operador usa o UUID da pesquisa conforme o [procedimento de custódia](SAT05B_IMPLEMENTATION.md#sat-06-r07). A pesquisa permanece congelada até a conclusão.

## Filas operacionais após salvar · 29/12/2026

Vale para Revisão de votos, Comentários e Recuperação de páginas da [interface operacional](#interface-operacional-e-rotas).

- O adaptador guarda as leituras da fila [enquanto a tela está aberta](../../../apps/web/src/modules/satisfaction/legacy/snapshot.ts). Após salvar, relê somente a ficha ou a página afetada. Filtrar descarta o que foi guardado.
- Uma releitura de versão menor que a guardada é descartada.
- **Atualizar fila** descarta o que foi guardado, relê a fila, as opções de lote e o histórico aberto, e traz o trabalho de outros operadores. O item aberto e o que ainda não foi salvo permanecem, mesmo que o item já não caiba no filtro. O salvamento continua baseado na versão sobre a qual a edição foi feita e é recusado se ela mudou.
- Se o item aberto mudou no servidor, a tela avisa e o operador escolhe entre manter a própria edição ou usar a versão atual. Em Comentários e Votos a escolha vale para o item inteiro. Na Recuperação vale o que foi editado: os demais campos recebem os valores atuais, e um campo alterado pelos dois é listado com os dois valores antes da escolha.
- Na Recuperação, a confirmação de desfazer, desconsiderar ou pedir nova digitalização vale só para a versão em que foi aberta. Se a página mudar, a confirmação e a justificativa não são aproveitadas: o operador confere a versão atual e refaz a decisão.
- Até atualizar ou filtrar, decisões de outros operadores em outros itens não aparecem, inclusive o fim do processamento de uma releitura solicitada.
- A confirmação da gravação é separada da releitura. Se a releitura falhar, a decisão continua salva e a tela oferece **Tentar novamente**, que só lê. Na Recuperação, a página não aceita nova decisão até ser relida, e navegar ou filtrar nesse estado relê também a fila e os contadores antes de dar a atualização por concluída. Se a própria gravação ficar sem resposta, repetir sem alterar as respostas usa o mesmo identificador, e o banco não duplica a decisão.
- Em Comentários e Revisão de votos, a carga, a troca de filtro e **Atualizar fila** [liberam o primeiro item assim que ele chega](../../../apps/web/src/modules/satisfaction/legacy/records.ts) e continuam lendo o restante em segundo plano, na ordem da fila. Enquanto isso, os contadores mostram **…**, a tela informa quantos formulários já leu e um filtro sem item encontrado continua em **Carregando**, sem declarar fila vazia. Contadores e filtros só ficam finais com a fila inteira. Uma falha preserva o que está na tela, e **Tentar novamente** continua do ponto parado.
- Em **Atualizar fila**, o [item aberto volta a operar](../../../apps/web/src/modules/satisfaction/legacy/records.ts) sem esperar a carga alcançá-lo: a Revisão de votos o relê sozinho e Comentários usa a leitura do próprio editor. Dá para salvar. **Anterior**, **Pular** e **Salvar e próximo** só liberam quando a carga chega à ficha aberta, porque antes disso a posição dela é desconhecida. Um item salvo nesse intervalo permanece na tela. Na abertura e na troca de filtro nada muda.
- O recorte usa a pesquisa, o documento e a página da [ficha já lida](../../../apps/web/src/modules/satisfaction/legacy/PrivateMedia.tsx), sem outro `sat04_form`. Consumidores sem esse contexto, como a lista de páginas em **Importar PDFs**, continuam consultando a ficha. A autorização segue em `sat06_evidence` e no download autenticado.
- A Recuperação lê somente a lista de páginas e não mudou.
- A carga inicial e a atualização manual continuam lendo a fila inteira, uma ficha por consulta. Depois de salvar, a quantidade de consultas remotas não cresce com o total de fichas, mas o navegador ainda percorre a fila guardada para montar posições, filtros e contadores.

## C1 · consultas paginadas das filas

A [migration incremental](../../../supabase/migrations/20261231160000_sat06_queues.sql) acrescenta duas leituras. O menu continua abrindo `legacy/Review.tsx` e `legacy/Comments.tsx` pelo hash. O consumo dessas leituras pertence à C2.

| RPC pública | Parâmetros em ordem |
| --- | --- |
| `sat06_vote_queue` | `p_research uuid, p_batch uuid, p_document uuid, p_page integer, p_form uuid, p_view text, p_state text, p_reason text, p_offset integer, p_selected uuid, p_indicator text` |
| `sat06_comment_queue` | `p_research uuid, p_batch uuid, p_origin text, p_document uuid, p_file text, p_page integer, p_form uuid, p_lookup boolean, p_state text, p_offset integer, p_selected uuid` |

Somente a pesquisa é obrigatória. Passe filtros ausentes como `null` ou omita-os. Os padrões são `p_offset=0`, `p_view='occurrences'`, `p_lookup=false` e os demais opcionais nulos. A pesquisa determina unidade e competência. O lote, documento, número de página física e UUID da ficha restringem esse universo por igualdade. A origem de Votos é sempre importada. Comentários aceita `manual`, `imported` ou ambas e busca trecho literal do nome do PDF com distinção de caixa, inclusive em documentos históricos sem página.

Cada resposta JSONB inclui `items` (até 30), `offset` (negativos viram zero), `more`, `total` após todos os filtros, `totals` para os cartões e `selected`. Um deslocamento além do fim produz lista vazia e conserva os totais. A posição `position` começa em zero. Já `form_number` começa em um e `form_count` inclui todas as fichas visíveis da pesquisa antes dos filtros, inclusive manuais e não publicadas. A ordem é UUID da ficha e, para votos, ordinal do indicador e código como desempate.

- **Votos.** Uma linha por resposta publicada. A visão `occurrences` inclui pendência automática ou atual, inclusive uma pendência automática já revisada. Valores desconhecidos seguem essa mesma regra de `records.ts`. As outras visões são `all`, `reviewed` (há revisão) e `multiple` (regra na última tentativa). Estado atual e motivo da última leitura restringem a visão. Os cartões contam pendências atuais, revisões por indicador e múltiplos antes de visão, estado e motivo. A linha traz indicador, ordinal, estado, opção final, versão, tentativa, estado e opção automáticos, sugestão, regra, motivo e flags de revisão e múltipla.
- **Comentários.** A fila exige publicação e estado presente diferente de `removed`, com filtro opcional por estado. A busca de fichas (`p_lookup=true`, equivalente a `/surveys`) inclui toda ficha publicada, mesmo sem comentário ou com remoção, ignorando o estado. Os cartões `pending`, `transcribed`, `dismissed` e `detected` precedem os filtros de publicação e estado, como na interface. A linha traz origem, estado, corpo, versão, detecção, atualização e primeira transcrição.
- **Seleção.** Passe `p_selected` com o UUID da ficha e, em Votos, também `p_indicator`. Se corresponder, a página que contém a seleção substitui o deslocamento pedido. Se só deixou a visão, estado ou motivo, a linha publicada permanece em `selected` com posição nula e vale o deslocamento pedido. Fora do escopo de origem, sem publicação, sem acesso ou inexistente, a seleção é nula. Sem linhas autorizadas, todos os contadores são zero.
- **Origem.** Cada linha inclui `research_id`, `unit_id`, `competence`, `form_id`, `created_at`, `batch_id`, `batch_number`, `batch_name`, `document_id`, `original_name`, `page_number` e `published`. Os rótulos da pesquisa e unidade vêm dos cabeçalhos existentes. Não há binário, caminho privado ou autorização implícita de recorte.

### Autorização e consistência

Cada RPC usa `SECURITY DEFINER` com `search_path` vazio, nomes qualificados e o executor SAT-04 sem login nem bypass de RLS. Votos precisa ler respostas, revisões e leituras privadas. Comentários precisa ler a projeção corrente da ficha e os metadados privados do documento. Só `authenticated` recebe execução como cliente. Ambas exigem admissão humana SAT-06 e passam pela RLS de `satisfaction.research.read`. A leitura histórica de unidade inativa permanece disponível no escopo. O GET de evidência segue independente.

A política de SELECT do executor em documentos e revisões de respostas passa a verificar a presença da pesquisa no conjunto visível, como em respostas. A política `sat04_read` de pesquisas já exige a mesma permissão na mesma unidade que `in_scope('satisfaction.research.read', research_id)` avaliava duas vezes. Essa equivalência depende da política de pesquisas. Revalidá-la se houver mudança de escopo. Sem índice, capacidade ou grant de tabela novo. Em caso de regressão, manter o consumidor anterior e corrigir adiante, restaurando os dois predicados anteriores em migration incremental se preciso.

### Integração futura na C2

1. Adaptar somente as filas operacionais de `records.ts`. Mapear `form_id` para `survey_id`, número e quantidade para `numbering`, nomes e campos de apresentação pelo modelo atual. Continuar usando as RPCs de decisão com versão e de evidência com pesquisa, documento e página. Buscar histórico só do editor solicitado.
2. Uma chamada SQL `STABLE` usa um único snapshot para lista, contadores, seleção e numeração. Entre chamadas, importação, publicação, revisão ou remoção podem deslocar posições. Não concatenar páginas como se fossem imutáveis. Invalidar leituras antigas ao trocar escopo, atualizar ou salvar. Ignorar retornos atrasados, preservar versões mais novas, rascunho e confirmação de gravação.
3. Enviar a seleção no refresh. Na paginação explícita omiti-la para não voltar à página anterior. Se sair do filtro, reter o editor e procurar o sucessor na antiga posição. Recuar se a última página esvaziar. Quando indisponível, descartar os dados sem reutilizar a autorização antiga. Reconsultar após conflito ou erro de releitura sem repetir a gravação.
4. Homologar pelo menu, incluindo filtros, atalhos da conferência, navegação, recortes, falhas e concorrência. Medir abertura e atualização até editor e navegação separadamente. A meta de três segundos continua pendente da C2 e da futura validação operacional.
