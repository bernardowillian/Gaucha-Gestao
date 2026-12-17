# SAT-06-R03 · Matriz de paridade e roteiro de homologação

17/12/2026 · Legado aee5f9b, manual 04.7, SPA inicial 73faf54. Cada última coluna é uma prova a executar, sem aceite humano presumido. Os prefixos 04, 05 e 06 indicam RPCs sat04_, sat05_ e sat06_.

| Tela legado | Componente | Funcionalidade | Backend integrado disponível | Destino no Elo | Estado de implementação inicial | Evidência de aceite esperada |
|---|---|---|---|---|---|---|
| Entrada | main, App, navigation, ui, notifications, styles | Rotas, retorno, mensagens, erros, vazios e modais | GG-05B | Shell e Drawer | Parcial | Voltar pelo teclado e tentar novamente após erro |
| Unidades | Registry, UnitSelect | Busca, situação, cartões, capa, último resultado | 06 units, Core, 04 dashboard | Início | Ausente | Inativa, sem pesquisa e concluída sem voto |
| Cadastro | Registry | Criar, editar e inativar unidade | Core | Administração | Delegado | Conferir acesso por papel |
| Central | PendingCenter | Lote, página, voto, comentário e atalhos | 06 batches/pages, 04 dashboard | Início e resumo | Ausente | Abrir cada fila na pesquisa correta |
| Consolidado | Dashboard, CampaignSelect, CompetenceSelect | Expandir, filtrar e distinguir provisoriedade | 04 dashboard | Início | Parcial | Trocar competência, unidade, lote e origem |
| Unidade | Registry, Campaigns, campaign | Resumo, recentes, histórico, busca e situação | 04 researches | Unidade | Ausente | Voltar sem perder filtro |
| Evolução | UnitEvolution | Série, válidos e variação | 04 dashboard | Unidade | Ausente | Comparar dois períodos e série vazia |
| Pesquisa | Campaigns | Criar, editar, concluir com confirmação e reabrir | 04 save_research, set_research_state | Cabeçalho e histórico | Parcial | Conflito e confirmação de pendência |
| Painel | DashboardView, DashboardHelp, format, indicatorTone | Amostra, ajuda, ordem e indicadores | 04 dashboard | Visão geral | Parcial | Conferir denominadores e exclusões |
| Distribuição | DistributionChart, VoteFace, voteDistribution | Cinco opções, rostos e barras | Grupos válidos | Visão geral | Parcial | Zero, empate e 100% |
| Coletânea | DashboardComments, EvidenceCrop | Transcrições, recorte, ampliação e folha | 04 form, 06 evidence | Painel e detalhe | Parcial | Conferir e fechar objeto privado |
| Envio | Imports | Seleção, limites, validação, recibo e repetição | Ingresso 05 e 06 upload_receipt | Importar PDFs | R01 | Perder resposta, reconciliar e duplicar |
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
| Exclusão | CampaignDeletion, ImportManagement | Confirmação e remoção definitiva de pesquisa/documento | Sem autoridade | Gestão | Bloqueada | Decidir retenção e dependências |
| Arquivo | Campaigns | Arquivar e restaurar | Sem contrato | Gestão | SAT-08 pendente | Decidir política |
| Demonstração | App, api | Amostra sintética isolada | Fixtures de teste, sem modo de sessão demo | CI | Parcial | Não misturar com unidades reais |
| Infraestrutura | api, format.test, indicatorTone.test, voteDistribution.test | Transporte e regressões de cálculo | RPCs autenticadas | Cliente e testes | Integrado | Executar suítes focadas |
