# SAT-06-R03 · Matriz de paridade e roteiro de homologação

## Escopo homologado

O mantenedor aceitou as jornadas até a R07 em `bc1a82f`. O [fechamento de 21/12/2026](VALIDATION.md#fechamento-da-sat-06) consolida os aceites. A matriz de 17/12 e as reprovações abaixo documentam a evolução da candidata.

Por [decisão do mantenedor](https://github.com/bernardowillian/Gaucha-Gestao/issues/152#issuecomment-7921529840), ficam adiados edição e exclusão de formulário manual, edição de metadados de lote, movimentação e renomeação, reprocessamento em massa, histórico detalhado de tentativas, projeções adicionais e otimização de filas. A exclusão de PDF e lote foi entregue na R07. Migração histórica, arquivamento e exportações mantêm os recortes de SAT-07, SAT-08 e SAT-11.

## Matriz original

17/12/2026 · Legado aee5f9b, manual 04.7, SPA inicial 73faf54. Os prefixos 04, 05 e 06 indicam RPCs sat04_, sat05_ e sat06_.

| Tela legado | Componente | Funcionalidade | Backend integrado disponível | Destino no Elo | Estado de implementação inicial | Evidência de aceite esperada |
|---|---|---|---|---|---|---|
| Entrada | main, App, navigation, ui, notifications, styles | Rotas, retorno, mensagens, erros, vazios e modais | GG-05B | Shell e Drawer | Parcial | Voltar pelo teclado e tentar novamente após erro |
| Unidades | Registry, UnitSelect | Busca, situação, cartões, capa, último resultado | 06 units, 06 overview, Core | Início | Integrado na R04 | Inativa, sem pesquisa e concluída sem voto |
| Cadastro | Registry | Criar, editar e inativar unidade | Core | Administração | Delegado | Conferir acesso por papel |
| Central | PendingCenter | Lote, página, voto, comentário e atalhos | 06 overview | Início e resumo | Integrado na R04 | Abrir cada fila na pesquisa correta |
| Consolidado | Dashboard, CampaignSelect, CompetenceSelect | Expandir, filtrar e distinguir provisoriedade | 04 dashboard | Início | Parcial | Trocar competência, unidade, lote e origem |
| Unidade | Registry, Campaigns, campaign | Resumo, recentes, histórico, busca e situação | 04 researches | Unidade | Ausente | Voltar sem perder filtro |
| Evolução | UnitEvolution | Série, válidos e variação | 04 dashboard | Unidade | Ausente | Comparar dois períodos e série vazia |
| Pesquisa | Campaigns | Criar, editar, concluir com confirmação e reabrir | 04 save_research, set_research_state | Cabeçalho e histórico | R05 corrigida em 21/12 | Editar nome e competência, recarregar, negar edição ao Viewer e verificar ausência de Editar unidade |
| Painel | DashboardView, DashboardHelp, format, indicatorTone | Amostra, ajuda, ordem e indicadores | 04 dashboard | Visão geral | Parcial | Conferir denominadores e exclusões |
| Distribuição | DistributionChart, VoteFace, voteDistribution | Cinco opções, rostos e barras | Grupos válidos | Visão geral | Parcial | Zero, empate e 100% |
| Coletânea | DashboardComments, EvidenceCrop | Transcrições, recorte, ampliação e folha | 04 form, 06 evidence | Painel e detalhe | Parcial | Conferir e fechar objeto privado |
| Envio | Imports, Digitization | PDFs, nome, folhas físicas e referências por ordinal | Ingresso 05 e recibo 06 | Importar PDFs | R05 | Repetir, complementar e conferir que a referência não publica votos |
| Gestão | ImportManagement | Complementar, acompanhar arquivo, trabalho, folha e finalizar | 06 jobs/pages/batches, 05 retry/cancel | Lotes | Parcial | Comparar progresso com worker |
| Recuperação | PageRecovery, useQueueViewport | Fila, classificar, salvar, desfazer, desconsiderar, restaurar e reler | 05 decide_page | Recuperação | Parcial | Rejeitada sem formulário e versão obsoleta |
| Manual | ManualSurvey, ManualFields, VoteOptions | Oito respostas, branco, comentário e registro | 04 create_manual | Cadastro manual | Parcial | Operar por teclado |
| Histórico | ManualHistory, FormIdentification | Identificar, paginar e rever cadastro | 04 forms/form | Cadastro manual | Parcial | Abrir último lançamento |
| Votos | Review, VoteOptions | Filtrar, sugerir, revisar, pular, salvar e avançar | 04 forms/form/review_answer | Revisão | Parcial | Duas ocorrências na mesma folha |
| Comentários | Comments | Fila, transcrever, dispensar e rever | 04 review_comment | Comentários | Parcial | Conflito preserva texto |
| Relatório | CampaignReports, DashboardPortable, portable.css | HTML resumido ou completo, navegação, originais, comentários sem imagem/com recorte/página, avisos e limitações | Sem contrato de saída | Relatórios | Posterior | Definir permissão, auditoria e custódia offline |
| Exportação | CampaignReports | Excel e PDF anunciados no legado | Ausente | Relatórios | Posterior | Definir formato e autorização |
| Conferência | PageAudit, PageAuditView, PdfPageViewer | Lote, documento, folha, original, votos, comentários e leitura | 06 pages/evidence, 04 form | Conferência por página | Parcial | Avançar folha e conferir origem |
| Portabilidade | CampaignTransfer | ZIP, prévia, conflitos, importação e histórico | Sem ingresso histórico autorizado | Unidade e relatórios | SAT-07 pendente | Decidir proveniência e reconciliação |
| Exclusão | CampaignDeletion | Pesquisa completa | 06 delete_preview, begin_delete, delete_state, finish_delete e Storage | Gestão | R05 | Confirmar frase, impedir prévia obsoleta, interromper e retomar |
| Arquivo | Campaigns | Arquivar e restaurar | Sem contrato | Gestão | SAT-08 pendente | Decidir política |
| Demonstração | App, api | Amostra sintética isolada | Fixtures de teste, sem modo de sessão demo | CI | Parcial | Não misturar com unidades reais |
| Infraestrutura | api, format.test, indicatorTone.test, voteDistribution.test | Transporte e regressões de cálculo | RPCs autenticadas | Cliente e testes | Integrado | Executar suítes focadas |

## Revisão da candidata R03

| Área | Resultado da implementação | Pendência para aceite |
|---|---|---|
| Entrada e unidade | Grade de capas do Core, seis filtros com contadores, pendências por pesquisa, resumo, busca, competência, situação, criação e série com variação | Medir volume real de consultas e validar ordenação de competências empatadas |
| Pesquisa | Oito abas, histórico, edição e transições, painel interativo, distribuição, indicadores, recorte e transcrições | Conferir ordenação por formulário ou satisfação, ajuda, recortes e ausência de votos válidos com o operador |
| Importar | Seleção nominal, acompanhamento do OMR, ações de trabalho, complementação e acesso às folhas do lote | R07 permite excluir PDF ou lote com confirmação textual. Edição dos metadados permanece indisponível. Validar identificação antes da primeira folha |
| Recuperação e conferência | Lote, PDF, folha, navegação, decisões versionadas, original e respostas | Validar leitor PDF do navegador, páginas rejeitadas, zoom e recortes reais sintéticos |
| Manual | Oito grupos com cinco rostos e branco, comentário, histórico e revisão | A ordem do cursor é por UUID. Não há numeração estável do legado |
| Votos e comentários | Fila por ocorrência, filtros, anterior, pular, editor, motivos, versões e Ctrl+Enter para salvar e avançar | Filtro local por página de 100 formulários. Medir produtividade entre páginas e conferir sugestões e conflitos |
| Relatórios | Painel interativo online, indisponibilidades declaradas | HTML offline, planilha, PDF e ZIP dependem de contrato próprio. Não houve importação, exclusão, arquivamento ou restauração |
| Demonstração | Painel de exemplo isolado em Ver demonstração | Conferir que o fechamento retorna às unidades sem alterar dados |

Para reduzir o custo de leitura, propor uma projeção agregada por unidade e pesquisa, sem textos de comentários, e outra por ocorrência com filtros, cursores, totais, versão e chave da folha. Reutilizar a autorização humana de leitura no escopo e a custódia do ingresso. Submeter essas mudanças à decisão do mantenedor antes de alterar o banco. Os totais calculados no navegador podem refletir instantes diferentes durante processamento concorrente.

Revisão de implementação pelo agente, sem segunda revisão independente. Conferir com a conta Platform Administrator no notebook, inclusive em duas unidades. Repetir as restrições de Manager e Viewer no ambiente sintético de CI. Nenhum item tem aceite humano inferido.

## Primeira correção de homologação · 17/12/2026

O mantenedor rejeitou a candidata 2915f07. Nesta rodada, a entrada única **Visão geral** em `/satisfaction` reúne os indicadores, os totais informativos de pendências, os resultados consolidados expansíveis e os cartões de unidades com a mesma estrutura de Auditorias. O endereço anterior `/satisfaction/overview` abre o consolidado na entrada única. A conferência desta rodada limita-se a essa tela.

Conferir as cores da satisfação, a independência dos filtros Unidade e Pesquisa em relação à busca de unidades, os sete cartões da amostra, a distribuição com carinhas e os critérios. Abrir a ajuda de cálculo e fechar com Escape, verificando o retorno de foco. A nova homologação permanece pendente.

## Reprodução direta após a segunda reprovação

Este registro prevalece sobre as escolhas visuais da primeira candidata. Comparação em Chromium com conteúdo de 1292 px, zoom padrão, respostas sintéticas e sem uso de dados empresariais. Foram abertos os dois aplicativos, a entrada, três abas da unidade e oito da pesquisa. As onze telas internas apresentaram a mesma largura e altura de conteúdo nesse recorte. A entrada difere pelos cards institucionais. Não há aceite por igualdade de dimensões. Restam diferenças de rasterização e avisos de indisponibilidade. Faltam provas exaustivas de modais, estados de erro, volumes altos, páginas preenchidas e ações concorrentes no novo percurso.

| Área | Limite nesta candidata |
|---|---|
| Unidades | Cadastro, edição e fotos permanecem sob autoridade do Core. A R05 retirou a edição da unidade no módulo. |
| Importação | A R05 recebe nome e total esperado no lote novo e referências nos PDFs novos, inclusive no complemento. Recibo e reconciliação continuam acessíveis pela rota de digitalização. |
| Gestão | Movimentação de documentos, renomeação e reprocessamento em massa do legado não têm equivalência direta autorizada. |
| Recuperação | Nova leitura exige justificativa. A R06-B registra marcas, respostas e comentário na mesma decisão. Aceite humano 20/20 na #154, inclusive filtros e ajustes de visualização. [Concorrência verificada](VALIDATION.md#sat-06-r06-b). |
| Manual | Consulta e criação disponíveis. Edição integral e exclusão do formulário indisponíveis. |
| Evidências | A projeção não fornece todas as marcas individuais, recortes por tentativa, histórico detalhado de lote ou metadados de documentos do legado. |
| Relatórios | Demonstração, relatório HTML portátil, transferência ZIP e contagem de recortes para exportação permanecem sem serviço equivalente. |

No DEV do notebook, a conta sintética de gestão abriu a unidade com sete pesquisas, o modal de cálculo, um lote, as oito abas, a fila de comentários e o PDF em Recuperação, Comentários e Conferência. O primeiro ensaio detectou HTTP 400 em Comentários. O adaptador passou a distinguir a coleção de comentários de um identificador de lote. O percurso repetido carregou dois itens sem erro. A verificação foi de leitura, sem homologar gravações no novo percurso.

A rodada de comparação ampliada cobriu 18 estados em cada largura de conteúdo (1292 e 343 px). Incluiu a entrada, o consolidado expandido, três abas da unidade, oito da pesquisa, nova pesquisa, edição da unidade, duas ajudas e a central de pendências. Em cada largura, 16 pares tiveram dimensões iguais. Nos outros dois, os cards institucionais mudaram a altura da página. A transferência mantém o rótulo e informa a indisponibilidade ao ser acionada. A 343 px ela ultrapassa a largura útil nas duas aplicações. A diferença de pixels ainda precisa de avaliação humana. O roteiro não esgota todos os estados e operações.

## Aceite visual parcial · 17/12/2026

O mantenedor aceitou visualmente, na tela inicial em `http://127.0.0.1:5173/satisfaction`, o ajuste do commit [`1d088c5`](https://github.com/bernardowillian/Gaucha-Gestao/commit/1d088c5948e9c9e4fcb46d105459f0f68c0f6dca) (OpenCode com DeepSeek V4.1 Flash 1214 Free): remoção da barra branca superior interna do legado, remoção do botão "Nova unidade" e reposicionamento de "Pendências" no lugar anterior. O aceite é restrito a esse ajuste e não homologa a SAT-06 completa; o restante da matriz e das pendências desta página continua em aberto. O acompanhamento consolidado está no [ROADMAP.md](ROADMAP.md#controle-dos-ajustes-e-aceites-da-homologação-sat-06).

## Ajustes de interface pós-R04 · 18/12/2026

Quatro refinamentos implementados e aguardando homologação humana: a Central de pendências fica acima dos cartões no empilhamento legado sem cobrir cabeçalho ou modais; fecha por clique/ponteiro externo com suporte a Shadow DOM e preservação de interações internas, botão, `Escape` e limpeza de ouvintes; os percentuais de satisfação recebem a regra e a paleta do legado (`>=80` alto, `>=60` moderado, abaixo baixo, `null`/sem votos vazio; `42,9%` como baixo e `Sem dados` preservado), com a limitação registrada de que o baseline aplicava o tom apenas a `.indicator-summary-card`; e o título principal de `/satisfaction` passa a ser "Pesquisas de satisfação". Detalhes e validação local em [SAT06_NATIVE_FRONTEND.md](SAT06_NATIVE_FRONTEND.md#ajustes-de-interface-pós-r04--18122026) e [VALIDATION.md](VALIDATION.md#ajustes-de-interface-pós-r04--18122026). CI hospedada, conferência visual/funcional no notebook e aceite permanecem pendentes; nenhuma nova permissão, migration, consulta ou alteração de backend. **PROD NO-GO.**

## SAT-06-R07

Na homologação sintética, exclua um PDF entre dois, confira os indicadores e a manutenção das folhas esperadas. Exclua o último e confira **Sem documentos**. Remova o lote vazio e outro completo. Confira a pesquisa e os manuais após a última remoção. Reimporte o mesmo PDF após o recibo.

A SAT-04 compara folhas esperadas com todas as páginas encontradas, inclusive referências. Uma referência não publica votos. O lote vazio fica fora das contagens de importações pendentes e dos indicadores de incompletude do painel. A conclusão da pesquisa continua pedindo confirmação adicional para lote com falha sem conferência, como no teste de fechamento da SAT-04.
