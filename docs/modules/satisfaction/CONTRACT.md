# Pesquisa de Satisfação — contrato de integração

O mantenedor aprovou a SAT-01 e homologou a SAT-02 em 11/12/2026. A prova foi integrada pela [PR #145](https://github.com/bernardowillian/Gaucha-Gestao/pull/145) para dados sintéticos no DEV pessoal e na CI descartável. As decisões de produto constam no [Registro de Decisões](../../planning/DECISION_REGISTER.md#pesquisa-de-satisfação--decisões-da-sat-01). A [SAT-03](SAT03_INCORPORATION.md) foi aprovada e integrada pela [PR #146](https://github.com/bernardowillian/Gaucha-Gestao/pull/146). A [SAT-04](SAT04_POSTGRESQL.md) foi integrada pela [PR #147](https://github.com/bernardowillian/Gaucha-Gestao/pull/147). A [PR #150](https://github.com/bernardowillian/Gaucha-Gestao/pull/150) integrou a fundação SAT-05B no SHA `b802f9a6f4dd3b41029b9337740441668efc19ba`, com homologação sintética registrada no aceite da PR. A [SAT-06](SAT06_NATIVE_FRONTEND.md) foi rejeitada na primeira homologação visual e operacional em 17/12/2026. A [R03](SAT06_PARIDADE.md) incorporou o frontend original após as reprovações e aguarda nova homologação; o aceite visual de `1d088c5` cobre somente o ajuste da tela inicial descrito no [roadmap central](ROADMAP.md#controle-dos-ajustes-e-aceites-da-homologação-sat-06). O estado consolidado e as pendências ficam no [ROADMAP.md](ROADMAP.md). **PROD NO-GO.**

## Arquitetura aprovada e desenho por etapa

Pesquisa de Satisfação fica em **Qualidade** na SPA da Gaúcha Gestão. Reutiliza identidade, sessão, navegação, Design System Elo e unidades do Core. O módulo é proprietário dos seus dados, evidências e processamento. O Core mantém identidade, organização, catálogo de papéis, grants e auditoria sistêmica. A direção de dependência segue [ADR-001](../../decisions/ADR-001-modular-monolith.md), [ADR-002](../../decisions/ADR-002-core-and-module-ownership.md) e [ADR-005](../../decisions/ADR-005-core-authorization.md).

- `apps/web/src/modules/satisfaction/` contém as funções de apresentação da SAT-03 e as jornadas SAT-06 integradas ao shell Elo e à sessão GG-05B. A prova SAT-02 usa API local.
- [`apps/satisfaction/`](../../../apps/satisfaction/) contém a API de prova e o pacote de domínio exercitado de forma isolada. O FastAPI opera com RPC/REST e JWT do titular. Um worker especializado, com autorização técnica para os jobs reservados e seus objetos, exige desenho e aceite próprio.
- [`supabase/migrations/`](../../../supabase/migrations/) é o ledger PostgreSQL. Manter as revisões Alembic 0001–0013 como referência da distribuição legada. A SAT-04 adapta o modelo, os locks, as FKs compostas, a numeração de lote e os instantes UTC.
- Frontend e API poderão usar a mesma origem corporativa. O worker interno processará PDFs fora das transações de reserva e gravação. A proposta inicial usa PostgreSQL para estado e reserva da fila, com retentativa, idempotência e proteção contra conclusão de tentativa vencida. A expansão depende de carga medida.

## Alternativas de autorização

| Alternativa | Avaliação para SAT-02 |
| --- | --- |
| **A. RPC/REST com a sessão do titular** | Escolhida para a prova. Reusa JWT verificado pelo PostgREST, `identity_pre_request()`, lock GG-05B, helper Core e autorização do banco no mesmo fluxo. FastAPI recebe e encaminha o bearer sem decidir identidade ou escopo. |
| **B. Acesso SQL restrito** | Adequação a considerar quando o reaproveitamento de SQLAlchemy precisar de acesso direto. Exigiria demonstrar vínculo autenticado, admissão, geração, locks, isolamento do pool, permissões e autoria. |
| **C. Contexto opaco de curta duração** | Reavaliar apenas se a necessidade de B estiver demonstrada. Acrescenta emissão, consumo, validade, proteção de replay, falhas de rede e uma nova fronteira que exigiria aprovação. |

### Fronteira, privilégios e transações

- FastAPI usa uma origem de upstream fixa no loopback e envia apenas o bearer à operação definida pelo servidor. Nenhum login, segredo de assinatura, chave de serviço ou credencial SQL entra no runtime. Parâmetros de autor e unidade são recusados. O transporte aplica respostas privadas, sem cache, e erros sem ecoar campos recebidos.
- O PostgREST valida o bearer e executa o pre-request da GG-05B. A RLS exige perfil ativo, modo estrito e capacidade efetiva na unidade vinculada. O login pode estar admitido e a operação ainda ser negada por escopo, finalidade, geração, perfil ou grant. Nenhuma tabela `satisfaction` é exposta na Data API.
- Duas RPCs no schema `public` têm `EXECUTE` somente para `authenticated`. `satisfaction_probe_executor` é o proprietário das funções, sem login, herança administrativa ou `BYPASSRLS`. As tabelas têm proprietário de migração distinto. O executor recebe apenas leitura da prova, atualização de valor/versão, inserção da mudança sem colunas de autoria e dois helpers Core delimitados. As funções usam `SECURITY DEFINER`, `search_path` vazio e nomes qualificados.
- A mutação reserva a linha no escopo do escritor, reavalia as políticas ao gravar, exige a versão esperada e grava a alteração com autoria padrão `auth.uid()` na mesma transação. As relações com unidade e perfil têm FK. O teste controla uma revogação concorrente enquanto a requisição espera um lock. Contagens vêm apenas dos itens autorizados da resposta sintética, limitada a 100 itens.
- PostgREST administra seu pool. O processo Python mantém conexões HTTP sem selecionar papel SQL ou reter autoridade de uma requisição para a próxima. O teste alterna titulares e verifica uma operação válida após negação e rollback. Qualquer pool SQL direto futuro exigirá prova própria.
- O Platform Administrator genérico não ganha grants automáticos nesta prova. Na SAT-02 original o caso positivo usava Satisfaction Manager global adicional. Desde a R02, apenas a fixture concede um papel temporário de prova. Provisionamento ou administração do Core mantém as regras existentes.

### Rotas da prova no DEV

| Operação sob `/api/satisfaction/v1/probe/researches` | Contrato |
| --- | --- |
| `GET` na coleção | `items` e `count` dos registros visíveis, incluindo comentário sintético. |
| `GET /{id}` | Pesquisa sintética e versão. Resposta uniforme para ID ausente ou fora do escopo. |
| `PATCH /{id}` | Recebe `score` de 0 a 100 e `version`, grava nova versão e trilha. Conflito de versão responde `409`. |
| `GET /{id}/document` | PDF privado da pesquisa após autorização RPC e nova autorização no Storage. Teto de 64 KiB. |

As estruturas `probe_researches` e `probe_changes` são experimentais. As duas unidades e os registros pertencem à fixture e ficam no banco durante o ensaio. O catálogo inicial da SAT-02 vinculava `satisfaction_manager` e `satisfaction_viewer` a `satisfaction.probe.read` e, para Manager, `satisfaction.probe.update`. A migration não cria perfis, unidades, documentos nem atribuições de usuários.

### Composição vigente desde a decisão de 16/12/2026

A [R02](SAT06_NATIVE_FRONTEND.md#sat-06-r02--autoridade-global) separa os vínculos experimentais dos papéis de produto. Manager tem as nove capacidades operacionais e Viewer somente a leitura. O Platform Administrator possui todas as nove em escopo global por sua própria atribuição. A [prova SAT-02](../../../tests/integration/sat02.mjs) cria e remove seus dois papéis exclusivos por execução. A decisão não antecipa funcionalidades de etapas futuras.

### Matriz de produto aprovada

| Capacidade | Satisfaction Viewer | Satisfaction Manager | Platform Administrator |
| --- | --- | --- | --- |
| Pesquisas, resultados, comentários transcritos, históricos e evidências disponíveis | Sim | Sim | Com capacidade explícita |
| Criação e correções no ciclo operacional | — | Sim | Com capacidade explícita |
| Exclusão de pesquisa completa | — | Sim, com controles e escopo | Com capacidade explícita e controles |
| Arquivamento de negócio | — | Sim, com integridade e escopo | Com capacidade explícita e controles |
| Solicitar restauração de original | — | Limites a confirmar no contrato da operação | Com capacidade explícita |
| Mídia física, acesso do SO, backup e recuperação de infraestrutura | Governança operacional | Governança operacional | Governança operacional |

As atribuições de negócio são globais ou por unidade. Setor isolado não concede acesso a pesquisas gerais. A prova exercita leitura, comentário, alteração sintética e documento, e mantém a governança do Core. A operação de pesquisas concluídas preservará as possibilidades vigentes de revisão, correção e tratamento.

## Storage, arquivamento e transferência

**Aceite específico de 11/12/2026.** O mantenedor autorizou apenas a leitura autenticada de PDFs sintéticos do bucket privado `satisfaction-sat02` no ingresso estrito de Identity, no DEV pessoal e na CI. O [diff de ingresso](../../../apps/core-identity/storage.mjs) admite `GET` no caminho autenticado, UUID canônico e extensão `.pdf`. O Storage exige a operação autenticada exata e o vínculo de autorização pela RLS. As mudanças de rota conservam a validação GoTrue, a finalidade, a geração e a revogação. Upload, listagem, assinatura, leitura pública e alterações em outros buckets ficam fora desse aceite. A fixture usa o mecanismo administrativo já existente da suíte GG-05B, com chave confinada ao container e alvos identificados por UUID. O ensaio verifica negações pelo gateway e pela API interna de Storage usando o JWT do titular.

A API resolve o documento pela pesquisa. O Storage revalida o escopo e a admissão no GET. A resposta é um anexo privado e o buffer é limitado. Bytes entregues antes da revogação permanecem com o usuário. O risco adicional é a nova superfície de objeto autenticado e depende da interseção entre allowlist, admissão e RLS. A aprovação específica cobre essa extensão na prova. Os gates [D01](../../planning/DECISION_REGISTER.md), a revisão de segurança aplicável e o aceite de merge permanecem.

**Evolução.** Preservar complementação de lote e deduplicação global por SHA-256. Aos usuários sem acesso ao registro original, retornar informação genérica e medir o risco de inferência pela própria existência do conflito. Distinguir limite agregado do lote dos aproximadamente 95 MB de PDFs por requisição. A Cloudflare documenta 100 MB em Free/Pro e configuração local potencialmente menor. O [manifesto do DEV](../../../infra/local/compose.yaml) declara `FILE_SIZE_LIMIT=52428800` e o [perfil versionado de infraestrutura](../../../infra/supabase/docker-compose.yml) declara `10485760`. Validar os tetos efetivos de zona, proxy, API e Storage quando houver ambiente autorizado. O bucket da prova tem limite próprio de 64 KiB. [Cloudflare HTTP 413](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/)

Os originais seguem o ciclo **online → em arquivamento → arquivado → em restauração → online**, com estado **indisponível** e reconciliação quando a verificação falhar. Antes de retirar a cópia online, verificar cópias externas independentes e recuperáveis, hashes, mídia e custódia. Em restauração, conferir SHA-256 e segurança da republicação. A autorização sobre o ciclo de negócio e a operação privilegiada de SO e mídia são distintas. GG-02/GG-03 cobrem backup e ensaio de recuperação da infraestrutura. Transferência administrativa por LAN/SSH pode transportar pacotes acima do tamanho suportado no navegador.

Para migração, reutilizar ZIP v1/v2, inventariar proveniência, mapear a unidade legada para o UUID do Core e validar os pacotes e recibos antes de publicar. Importar leituras e decisões existentes com os originais e recortes. O aceite compara por pesquisa os oito critérios, distribuição, contagens, resultados, históricos, vínculos e hashes, com zero divergência inexplicada. Históricos já excluídos e outros dados fora do ZIP exigem decisão própria. Manter uma autoridade de escrita por pesquisa durante o corte e reconciliar gravações legítimas se houver retorno. [Formato e inventário do ZIP](https://github.com/bernardowillian/gaucha-satisfacao/blob/aee5f9b6327fde3ce31e20475e704ff42d9de9f0/docs/TRANSFERENCIA_PESQUISAS.md)

## Reaproveitamento proposto

A análise SAT-01 inventariou 68 operações do legado. O mapa abaixo aponta os blocos para incorporação seletiva a partir de `aee5f9b`. O [inventário SAT-03](SAT03_INCORPORATION.md#recorte-por-componente) registra o fechamento executável, as referências e os adiamentos. A instalação 04.7 permanece independente.

| Origem | Destino proposto |
| --- | --- |
| `omr*.py`, `catalog.py`, `pdf_process.py`, `pdf_limits.py` | Preservar motor, regra de marcas, catálogo, renderização e limites nativos. Fixar versão e registrar tentativa por página. |
| `imports.py`, `import_management.py`, `import_worker.py` | Adaptar ingestão, fila PostgreSQL, capacidade, duplicidade, redistribuição e retomada. |
| `campaigns.py`, `statistics.py`, `surveys.py`, `comments.py`, `page_recovery.py`, `page_audit.py`, `manual_surveys.py` | Preservar domínio, cálculos, recorte de publicação, comentários e jornadas. Adaptar autorização e concorrência em PostgreSQL. |
| `db.py`, `models.py`, `identities.py`, `registry.py`, `local_requests.py` | Adaptar ORM e transações. Substituir locks e IDs SQLite, unidades e identidade locais pelos contratos de destino. |
| `campaign_transfer.py`, `transfer_records.py` | Reutilizar parser, manifesto, remapeamento e recibo ZIP. Adaptar armazenamento e vínculo com Core. |
| React `Imports`, `Review`, `PageRecovery`, `PageAudit`, `PdfPageViewer`, `Comments`, `ManualHistory`, `DashboardView` | Adaptar para Elo e React Router. Preservar filtros, foco, atalhos, visualização de originais e **Salvar e próximo**. |
| `campaign_export.py`, `DashboardPortable.tsx`, `build-portable.mjs` | Permanecem na distribuição local. Excel e PDF são evoluções futuras na plataforma. |

## Planejamento aprovado

| Etapa | Dependência e aceite esperado |
| --- | --- |
| SAT-02 — fronteira | Integrada, homologada e aprovada. Matriz sintética Auth/PostgreSQL/Storage no DEV e na CI. |
| SAT-03 — incorporação controlada | Aprovada e integrada, com paridade sintética, proveniência, CI e auditoria Python. |
| SAT-04 — fundação do domínio PostgreSQL | Integrada pela [PR #147](https://github.com/bernardowillian/Gaucha-Gestao/pull/147); [contrato e modelo](SAT04_POSTGRESQL.md) e [critérios de aceite](SAT03_INCORPORATION.md#critérios-para-sat-04) preservados. |
| SAT-05 — PDFs, fila e processamento OMR | [Proposta SAT-05A](SAT05A_SECURITY_PROPOSAL.md) aprovada e absorvida pela [implementação SAT-05B](SAT05B_IMPLEMENTATION.md), integrada pela PR #150 com homologação sintética aceita. O aceite funcional exige limites efetivos confirmados, fila retomável, complementação, paridade OMR sintética e preservação das decisões humanas. |
| SAT-06 — frontend nativo e jornadas operacionais | [Interface](SAT06_NATIVE_FRONTEND.md) e [paridade](SAT06_PARIDADE.md) homologadas integralmente e integradas pela PR #151 em `d88b552`. Ver [fechamento de 21/12/2026](VALIDATION.md#fechamento-da-sat-06). |
| SAT-07 — migração das pesquisas históricas | [Terminal ZIP v1/v2](#sat-07--importação-administrativa) em validação sintética. |
| SAT-08 — arquivamento, restauração e continuidade | Política aceita, custódia, restauração por hash e ensaio independente GG-02/GG-03. |
| SAT-09 — homologação integral | Jornada no notebook, teste de campo autorizado, revisão de segurança e critérios de capacidade e liberação aplicáveis. |
| SAT-10 — piloto e transição operacional | GO específico, autoridade de dados, plano de retorno e aceites da operação. |
| SAT-11 — exportações Excel, PDF e evoluções | Definir formatos e validar fidelidade, autorização e escopo. |

A paridade da exclusão de lote no Chromium/Windows e a homologação estatística independente do OMR ainda exigem evidências próprias. Consulte os [resultados e limites](VALIDATION.md).

## Exclusão definitiva da pesquisa

Decisão D-SAT-03 de 18/12/2026, aprovada pelo mantenedor na [Issue #152](https://github.com/bernardowillian/Gaucha-Gestao/issues/152).

1. A exclusão abrange o cadastro, lotes, documentos, páginas, formulários, votos, comentários, revisões, recuperações, resultados, processamento e arquivos exclusivos. Preserva Core, usuários, outras pesquisas, vínculos ativos externos, backups conforme a política vigente, auditoria administrativa e recibo independente. O recibo registra UUID da pesquisa, unidade, atores, datas, quantidades e resultado sem reproduzir conteúdo.
2. Hashes e reservas só são liberados após comprovar ausência física e exclusividade. Um PDF duplicado não dá autoridade sobre o original de outra pesquisa. Depois da limpeza, o mesmo PDF pode ser importado novamente.
3. Satisfaction Manager global ou da unidade e Platform Administrator global usam `satisfaction.research.manage` com sessão humana vigente. Cada etapa revalida o escopo. Viewer, perfil inativo e escopo alheio recebem a mesma negativa de um alvo indisponível.
4. Pesquisas abertas, concluídas ou com pendências são elegíveis. Ingresso, transferência ou processamento ativo bloqueiam a confirmação. A confirmação cancela filas e invalida leases vencidos, bloqueando novas escritas e publicação tardia.
5. A prévia vem do banco. Mudança do conjunto exige nova conferência. A confirmação exige a frase exata `excluir pesquisa`.
6. Congelamento, inventário e evento inicial são atômicos. O Storage remove as instâncias autorizadas. Ausência verificada, limpeza relacional, liberação dos hashes e recibo final precedem o sucesso. Uma falha mantém a operação pendente para retomada idempotente.
7. O desenvolvimento e os ensaios sintéticos ficam no DEV pessoal e CI descartável. No recorte original da R05 a exclusão era restrita à pesquisa. Dados reais e implantação continuam fora do escopo. SAT-07 bloqueada e PROD NO-GO.

### D-SAT-03 ampliada em 21/12/2026

A [Issue #155](https://github.com/bernardowillian/Gaucha-Gestao/issues/155) autoriza excluir um PDF ou um lote na pesquisa aberta. Aplicam-se a mesma sessão, permissão por unidade, custódia, auditoria e retomada da R05. A prévia vincula pesquisa, lote, tipo, UUID, impacto e versão. A frase exata é `excluir pdf` ou `excluir lote`. A barreira da pesquisa serializa a limpeza com as demais escritas. Uma retomada exige o mesmo alvo e revalida a autoridade atual.

A exclusão alcança somente os registros exclusivos do alvo. Permanecem a pesquisa, os manuais, os demais PDFs e lotes, o Core, a auditoria e os backups previstos. O último PDF deixa o lote em `failed`, com `is_empty=true`. A remoção de todos os lotes preserva a pesquisa. A conferência do lote remanescente reabre sem alterar nome, número ou total esperado. O recibo independente conserva identificadores, atores, datas e contagens, sem nomes de arquivos nem respostas.

A homologação da D-SAT-03 cobre pesquisa, PDF e lote. A edição da pesquisa foi restaurada e a gestão de unidades permanece no Core. Os [adiamentos](SAT06_PARIDADE.md#escopo-homologado) não ampliam as permissões vigentes.

## SAT-M01 — dois modelos de formulário

Decisões do mantenedor para os formulários "Modelo 01" (8 indicadores) e "Modelo 02" (10 indicadores, mesma escala de cinco opções e campo de comentários). Ambos medem 210 × 105 mm, são impressos em preto e branco e digitalizados em A4.

1. A pesquisa tem um único modelo, escolhido na criação. Ele só muda enquanto não houver formulários, lotes ou importação aberta. O modelo não é reconhecido automaticamente.
2. O OMR lê apenas votos e comentários. Data, horário e identificação do respondente não são lidos.
3. Cada modelo tem catálogo próprio. O Modelo 01 mantém os códigos existentes; o Modelo 02 usa códigos com prefixo `m02_`. O banco exige o conjunto exato do modelo em cada formulário.
4. Folha de um modelo enviada à pesquisa do outro não publica votos.
5. Em resultados mistos, o consolidado geral soma os votos válidos, com detalhamento separado por modelo e nomenclatura combinada. A satisfação geral continua sendo os votos das duas primeiras opções sobre todos os votos válidos, sem média entre modelos.
6. `satisfaction.form_models` controla a disponibilidade. A migration `20261227120000` habilita o Modelo 02, junto da seleção na interface, da revisão humana e dos resultados. Correção adiante, se necessária: voltar `available` para `false`, o que impede novas escolhas do modelo sem alterar pesquisas e respostas existentes.
7. A importação histórica SAT-07 (ZIP v1/v2) continua exclusiva do Modelo 01. No hash do estado publicado, `form_model` fica de fora quando é `modelo_01`, para preservar os recibos anteriores; outro modelo aparece como divergência.

Os códigos das cinco opções são os mesmos; só o nome exibido muda:

| Modelo 01 | Modelo 02 | Recorte misto |
| --- | --- | --- |
| Muito satisfeito | Ótimo | Muito satisfeito / Ótimo |
| Satisfeito | Bom | Satisfeito / Bom |
| Razoável | Regular | Razoável / Regular |
| Insatisfeito | Ruim | Insatisfeito / Ruim |
| Muito insatisfeito | Péssimo | Muito insatisfeito / Péssimo |

O recorte misto usa o nome combinado nos totais gerais; o detalhamento por critério é separado por modelo e usa o nome do próprio modelo. A grafia combinada foi adotada na PR 2 e depende de confirmação na homologação.

O leitor do Modelo 02 (`omr-m02-1.0`) localiza a grade pelas proporções impressas e recusa a página quando não a confirma. Com mais de uma marca confirmada na mesma linha, vale a regra existente `best_marked_option_v1`. Por decisão do mantenedor em 26/12/2026, ela permanece nos dois modelos, com a limitação conhecida de publicar uma opção rasurada quando ela é mais favorável que a marca mantida.

## SAT-07 — importação administrativa

Em 22/12/2026 o mantenedor autorizou na [#159](https://github.com/bernardowillian/Gaucha-Gestao/issues/159) a implementação e dois complementos exclusivos do DEV pessoal e da CI sintética. O [contrato privado](https://github.com/bernardowillian/Gaucha-Gestao/issues/159#issuecomment-7960969409) separa o login SQL do importador das autoridades SAT-05B. O [bucket de recortes](https://github.com/bernardowillian/Gaucha-Gestao/issues/159#issuecomment-7961011886) conserva os JPEG originais com leitura autenticada, inventário e exclusão SAT-06. A atualização local autorizada limita-se à recriação de Identity e ao reload do Kong, sem interromper os demais serviços. Nenhum dado ou componente do notebook é fonte para a C30. Migração real, corte e implantação exigem novas decisões. **PROD NO-GO.**

### Origem e invariantes

O [leitor](../../../apps/satisfaction/satisfaction_domain/campaign_transfer.py), [validador](../../../apps/satisfaction/satisfaction_domain/transfer_records.py), [esquema](../../../apps/satisfaction/satisfaction_domain/transfer_schema.py) e [testes](../../../apps/satisfaction/tests/test_sat07_transfer.py) adaptam respectivamente `backend/app/campaign_transfer.py`, `transfer_records.py`, `models.py` e `backend/tests/test_campaign_transfer.py` de [gaucha-satisfacao em aee5f9b](https://github.com/bernardowillian/gaucha-satisfacao/tree/aee5f9b6327fde3ce31e20475e704ff42d9de9f0). A validação relacional dispensa o ORM e o SQLite. O ZIP deve ser armazenado sem compressão, até 2 GiB, 4.096 entradas, manifesto até 2 MiB, registros até 96 MiB. O leitor confinado limita cada PDF a 64 MiB e 1.000 páginas. O formato legado admite até 128 MiB, mas o destino recusa o excedente. Cada JPEG de até 3 MiB e quatro milhões de pixels passa por decodificação confinada. Os hashes comprovam integridade. A autenticidade da procedência depende de conferência externa.

A [projeção](../../../apps/satisfaction/satisfaction_domain/historical.py) usa instalação e pesquisa de origem como namespace UUID, tipo e chave de origem como identificador. O mapa inclui chaves compostas e referências retiradas. A unidade deve existir, estar ativa e corresponder pelo nome normalizado. O Core não replica empresas e serviços legados. A referência de empresa continua no histórico. A [migration](../../../supabase/migrations/20261222173424_sat07_historical_migration.sql) vincula as ausências de autoria e instantes à transferência. O executor consta do recibo e da auditoria. A origem digital sem página conserva número e documento, sem criar página ou tentativa. A publicação excepcional exige ausência da página e da criação do lote, fora da fila. As demais regras são as da SAT-04.

Os registros de origem ficam em `satisfaction_history.records` com chave legada e vínculos UUID. Recortes são substituídos por referência e hash. O histórico inclui serviços, leituras arquivadas, eventos, recibos de exclusão abrangidos e detalhes não representáveis nas projeções correntes. Tentativas sem algoritmo e leituras sem vínculo inequívoco permanecem no histórico privado. Decisões de recuperação sem versões anteriores suficientes não habilitam desfazer automaticamente. Não se reexecuta OMR.

A leitura vigente é ligada à última tentativa reconhecida sem a marca de auditoria (`recovery_audit_rows`). Em página ainda em recuperação (`recovered`, `pending` ou `rescan`), a tentativa também precisa anteceder o primeiro evento de recuperação, pois a releitura de auditoria só ocorre depois dele. Não há vínculo se a tentativa não tiver algoritmo, ou se o algoritmo dela divergir do registrado no voto ou do registrado na página reconhecida, cada um conferido quando existir. Também não há vínculo se a página referenciada ou desconsiderada tiver mais de uma candidata, ou se `processed_at` recuar contra a ordem dos IDs em qualquer tentativa da página. O legado escolhe a tentativa pelo ID e grava o instante na inclusão, portanto a contradição impede identificar a última e separar a releitura de auditoria. Sem vínculo, o voto histórico não habilita revisão. A regra segue o código em `aee5f9b`. Versões anteriores do legado não foram verificadas.

As revisões de comentário aceitam `transcribed`, `dismissed`, `removed` e `pending`, com texto somente em `transcribed`. `removed` e `pending` correspondem a `dismissed` no registro corrente. A classificação não é comparada, pois o legado deixou de gravá-la nas revisões e preservou o valor antigo no registro. O validador confere estados, textos e o último estado antes da reserva. A publicação confere novamente no banco e compara a sequência publicada com as revisões preservadas em `satisfaction_history.records`: formulário, ordem dos IDs do legado, estado, texto, instante e detecção. Comentário sem revisões gera uma, a partir do registro corrente.

`recorded_at` informa a data original da evidência, disponível para recortes de tentativa e de leitura arquivada. Nos demais fica vazio. A verificação de custódia permanece em `assets.verified_at`. O resumo usa o recorte do registro do comentário e a conferência apresenta também o da página. A exclusão definitiva remove os registros vinculados em cascata. Permanecem a prova de importação, mapas, resumos, identificadores e hashes de custódia. Não importar recibos de pesquisas excluídas ou dados externos ao ZIP.

### Operação e homologação no notebook

1. Confirmar `gaucha-gestao-local`, Identity estrito, SAT-05B operacional e ledger até `20261223025341`. Usar Linux nativo com Docker local, Python 3.14 sem root e ambiente virtual com os três arquivos de requisitos fixados. A sessão humana de aplicação precisa de Platform Administrator global ativo com `satisfaction.history.import`. Escolher explicitamente o UUID da unidade de teste ativa chamada **SAT-06 Unidade sintética A**. Se já houver pesquisa de mesmo nome ou PDF de mesmo hash, parar e preservar o destino.
2. O responsável local habilita `satisfaction_history_login` somente durante a janela de ensaio. No psql administrativo local, usar `\password satisfaction_history_login` e depois `ALTER ROLE satisfaction_history_login LOGIN;`. Não registrar segredo no histórico, em argumentos ou no Git. O login nasce desabilitado, sem grants de tabelas, limitado a duas conexões. O terminal solicita sessão e senha sem eco; obter a sessão pelo [roteiro abaixo](#sessão-humana-no-terminal-somente-dev-pessoal). Nunca usar credencial de serviço. Encerrar a janela com `ALTER ROLE satisfaction_history_login NOLOGIN PASSWORD NULL;` após sair do importador.
3. Na raiz do checkout, gerar dois arquivos privados em diretório novo. Não regenerar o ZIP entre a prévia e a confirmação.

```bash
umask 077
ambiente=$(mktemp -d)
python3.14 -m venv "$ambiente"
source "$ambiente/bin/activate"
cd apps/satisfaction
python -m pip install --require-hashes --only-binary=:all: -r requirements.txt -r requirements-sat03.txt -r requirements-sat05.txt
pasta=$(mktemp -d)
raiz=$PWD
(cd "$pasta" && PYTHONPATH="$raiz" python "$raiz/tests/test_sat07_transfer.py")
read -r -p 'UUID da unidade sintética: ' unidade
arquivo="$pasta/sat07-sintetico-v1.zip"
python sat07.py "$arquivo" --unidade "$unidade"
read -r -p 'Confirmação da prévia: ' prova
python sat07.py "$arquivo" --unidade "$unidade" --confirmar "$prova"
```

4. A prévia valida a cópia privada, o manifesto, os conflitos e o destino. Não publica pesquisa nem envia objetos. Conferir origem, unidade, competência, totais, conclusão e SHA-256. A prova aleatória vale 30 minutos para o mesmo pacote, projeção, unidade e versão, titular, sessão e geração. Confirmar somente depois da conferência. Repetir a prévia do mesmo arquivo exige recibo idêntico e nova leitura dos objetos. Repetir o roteiro com `sat07-sintetico-v2.zip`. Para a atualização de um DEV já homologado, seguir o [roteiro da SAT-09](VALIDATION.md#homologação-da-sat-09-no-dev-pessoal).
5. Em [Satisfação](http://127.0.0.1:5173/satisfaction), conferir v1 aberta com dois formulários publicados, dez válidos e seis brancos, inclusive digitalização sem página. Na v2 concluída, conferir três formulários, quinze válidos, nove brancos, uma transcrição, revisão da leitura em branco e recuperação da segunda página. Cada opção soma dois votos na v1 e três na v2. Os cinco primeiros critérios têm um voto por formulário, os três últimos são brancos. Ambos os painéis devem mostrar 40%. Verificar originais e JPEG. Exigir zero divergência inexplicada. Não excluir pesquisas existentes para repetir o ensaio.

### Sessão humana no terminal, somente DEV pessoal

Não há endpoint, comando ou permissão nova para entregar a sessão. A própria pessoa titular copia o JWT da sua sessão do navegador para o prompt sem eco. O JWT equivale à sua autoridade até expirar (uma hora na configuração local) ou até o logout. Não enviá-lo a chat ou agente, não salvar em arquivo, variável de ambiente, argumento, captura de tela ou log.

1. Antes, desativar o histórico de qualquer gerenciador de área de transferência e a sincronização dela. Sem essa garantia, não prosseguir.
2. Usar um terminal do sistema, fora do painel de terminal de um agente e sem gravação de sessão (`script`, `tee`, asciinema ou registro do multiplexador).
3. No navegador, entrar com a própria conta em [http://127.0.0.1:5173](http://127.0.0.1:5173). Abrir o console das ferramentas de desenvolvedor nessa aba e executar somente o comando abaixo. `copy` envia o valor à área de transferência sem exibi-lo. O histórico do console conserva o comando, não o JWT. Não usar `console.log`, a aba Armazenamento nem a aba Rede para copiar o valor.

```js
copy(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k)))).access_token)
```

4. Colar apenas no prompt `Sessão humana (JWT):` do `sat07.py`, com `Ctrl+Shift+V`, e pressionar Enter. Nunca colar no prompt do shell. Se nada for solicitado, não colar.
5. Logo depois, substituir a área de transferência com `copy('')` no console. A confirmação pede o JWT de novo: repetir os passos 3 e 4 na mesma sessão, sem logout entre a prévia e a confirmação, pois a prova se vincula à sessão.
6. Ao terminar o ensaio, sair da aplicação para revogar a sessão. Se o JWT aparecer em qualquer tela, arquivo ou mensagem, sair imediatamente e registrar o incidente sem repetir o valor.

Se o navegador não oferecer `copy` no console, parar. Outro meio de entrega exige código e nova decisão.

### Falha, retomada e exclusão

Cada chamada privada consome uma prova curta emitida pelo PostgREST para o resumo do comando. O banco revalida admissão, geração, atividade, papel, permissão e conflitos. Reserva, transferência e publicação são etapas distintas. O cliente confirma o débito antes de POST sem upsert ou GET autenticado na rede local do Storage. A política confere chave, método, sessão e janela. O orçamento é de três débitos por método e chave em dez minutos. A releitura verifica tamanho e hash antes de selar ID e versão. A publicação do domínio, do histórico, da auditoria e do recibo é transacional.

Em interrupção, aguardar até 60 segundos pelo vencimento do débito, repetir a prévia com o mesmo titular e os mesmos bytes e confirmar novamente. Uma chave já presente exige releitura. Estado divergente, colisão ou falta de bytes bloqueiam o fluxo. Não sobrescrever, mesclar ou remover objetos por SQL. Reservas incompletas não expiram automaticamente. A reserva pendente segura o nome normalizado na unidade, inclusive quando abandonada, sem função de cancelamento. Reserva anterior a `20261223025341` não tem nome gravado e, até ser retomada, bloqueia reservas novas na unidade. A criação manual de pesquisa não consulta reservas. Se usar o nome durante uma transferência, a publicação é recusada e a reserva e seus objetos permanecem. Se a retomada for impossível, preservar a reserva e pedir decisão específica para reconciliação ou remoção restrita. A exclusão SAT-06 inventaria os JPEG da pesquisa, lote ou documento, usa o mesmo bloqueio e admite retomada. Se a interface exigir reconciliação física, seguir o [procedimento de exclusão](SAT05B_IMPLEMENTATION.md) somente para o inventário autorizado.
