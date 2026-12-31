# SAT-04 · Fundação PostgreSQL

Desenho e candidata para dados sintéticos no DEV pessoal e na CI. As decisões de produto são [D-SAT-01 a D-SAT-07](../../planning/DECISION_REGISTER.md#pesquisa-de-satisfação--decisões-da-sat-01). A SAT-03 foi aprovada e integrada em `a36fe355ef10bbf84e88dc2ac5e5a895a1500c5d` pela [PR #146](https://github.com/bernardowillian/Gaucha-Gestao/pull/146). A referência de código do legado é `aee5f9b6327fde3ce31e20475e704ff42d9de9f0`. **PROD NO-GO.**

## Modelo e mapa de origem

| Origem SQLite | Relação de destino e dados |
| --- | --- |
| Company, Unit, UnitCover, identidade local | `core.units`, `core.profiles`, Auth, grants e mecanismos de ativos do Core. A SAT-07 identifica o UUID da unidade de origem. |
| SurveyCampaign | `researches`. UUID, unidade, nome e chave normalizada, competência mensal, versão, contador de lotes e instantes de criação, atualização e conclusão. |
| ImportBatch | `batches`. UUID, pesquisa, sequência por pesquisa, estado de processamento, total esperado, indicador de vazio, versão e instantes de recebimento, criação e finalização. Complementos entram no mesmo lote. |
| SourceDocument e DocumentFingerprint | `documents` e `document_fingerprints`. UUID, pertencimento, nome, tamanho, recebimento, estado de custódia e referência futura ao objeto. Reserva global SHA-256 separada do PDF e do hash do raster. |
| ImportPage | `pages`. Chave física documento/página, lote, pesquisa, estado de leitura, classificação, detecção de comentário, motivo, hash do raster e estado/versão de recuperação. |
| Survey | `forms`. UUID, pesquisa, criação e `created_by` com FK para `core.profiles`. O formulário manual registra o autor corporativo. As três referências de origem digitalizada são obrigatórias em conjunto e a autoria de criação humana fica vazia. |
| SurveyIndicator, SurveyAnswer e catálogo | `indicators`, `vote_option`, `answers`. Código/ordem, estado e opção final. A FK e a chave primária combinada com verificação diferida garantem os oito campos. |
| PageAttempt, AnswerReading, ReadingArchive | `page_attempts` e `answer_readings`. Tentativas versionam algoritmo, data e evidências. Leituras registram opção automática, sugestão, marcas, regra e detalhes por tentativa. O vínculo obriga origem digitalizada e conserva leituras anteriores. |
| ReviewDecision | `answer_revisions`. Estado e opção anteriores e novos, versão, autor, instante e justificativa. A atualização da resposta e a revisão pertencem à mesma transação. Quando a revisão reabre a conferência do lote, a trilha guarda o instante da finalização anterior. |
| Recuperação, disposição e auditoria da página | `page_decisions`. Sequência por página, ID de requisição, autor, justificativa e dados de confirmação. O resultado corrente permanece em `pages`. Operações de escrita humana de recuperação ficam na SAT-05. |
| SurveyComment, CommentRevision | `comment_revisions`. Histórico sequencial, versão atual derivada, primeira transcrição e detecção original. A ausência de revisão preserva a pendência de uma detecção reconhecida. |
| ImportEvent e eventos de pesquisa | `research_events`. Eventos de transição, autor e data, vinculados à pesquisa e ao lote quando aplicável. |
| CampaignDeletion, ImportDeletion, ManualSurveyDeletion e remoções físicas | Dependências protegidas por FKs. A [R05](CONTRACT.md#exclusão-definitiva-da-pesquisa) implementa prévia versionada e recibo para pesquisa completa. Remoções avulsas ficam fora do escopo. |
| TransferInstallation, CampaignTransfer, ServiceType histórico | SAT-07 define recibos e mapeamento por instalação, tipo e ID legado. O contrato futuro distingue `origem histórica` de `identidade corporativa`. Uma decisão histórica sem autoria terá referência legada e ator corporativo ausente, validada contra o recibo, que registra separadamente o perfil do executor da transferência. A SAT-04 exige ator corporativo para toda decisão humana persistida. |
| HTML portátil e cadastros redundantes | Permanecem na distribuição de origem. |

```mermaid
erDiagram
    CORE_UNITS ||--o{ RESEARCHES : unidade
    RESEARCHES ||--o{ BATCHES : agrupa
    RESEARCHES ||--o{ FORMS : recebe
    CORE_PROFILES o|--o{ FORMS : autoria
    RESEARCHES ||--o{ RESEARCH_EVENTS : registra
    BATCHES ||--o{ DOCUMENTS : agrupa
    DOCUMENTS ||--o| DOCUMENT_FINGERPRINTS : reserva
    DOCUMENTS ||--o{ PAGES : possui
    PAGES o|--o| FORMS : origina
    PAGES ||--o{ PAGE_ATTEMPTS : processa
    PAGES ||--o{ PAGE_DECISIONS : historico
    FORMS ||--|{ ANSWERS : oito campos
    INDICATORS ||--o{ ANSWERS : classifica
    ANSWERS ||--o{ ANSWER_READINGS : automaticas
    PAGE_ATTEMPTS ||--o{ ANSWER_READINGS : origem
    ANSWERS ||--o{ ANSWER_REVISIONS : decisoes
    FORMS ||--o{ COMMENT_REVISIONS : historico
```

## Estados, transações e publicação

- Pesquisa aberta quando `closed_at` está vazio. Criação e entrada manual exigem unidade ativa. O lock da pesquisa serializa edições, conclusão, reabertura e novas entradas. Unidade e competência dos descendentes são derivadas da pesquisa, por isso a mudança de competência preserva todos os vínculos. As revisões e a finalização de lote podem ocorrer após a conclusão. Uma revisão de voto digitalizado reabre a conferência. As versões detectam edição obsoleta.
- O lote passa por `queued`, `processing`, `completed` ou `failed`. Numeração é reservada pelo contador bloqueado da pesquisa. Complementos são novos documentos no mesmo lote. Finalização é separada do processamento. Lote completo com divergência de folhas, páginas com falha ou desconsideradas exige confirmação e justificativa. A SAT-05 controla as reservas e transições de processamento e a reabertura da conferência após complementação.
- Página `recognized` ou `recovered` entra na seleção somente se o lote estiver `completed` e não houver disposição `reference` ou `disregarded`. Formulário manual completo está publicado. Votos e coletânea compartilham a mesma seleção. Finalização e conclusão da pesquisa são independentes da publicação. O alerta provisório considera lotes incompletos/sem conferência, votos pendentes e comentários a decidir.
- Em `published_survey()`, o legado também publica digitalizações em lote histórico sem `created_at`, fora de fila/processamento e sem registro de página. A SAT-07 precisa materializar e validar a origem histórica com proveniência explícita antes de publicar essa exceção. A SAT-04 exige página para toda digitalização.
- A recuperação usa o mesmo formulário ao refazer ou desfazer. A SAT-04 permite representar `pending`, `recovered`, `rescan`, desconsideração e restauração. Transições completas, autenticação de recuperação e idempotência do retorno ficam na SAT-05. Os estados exercitados usam somente registros sintéticos sem bytes. A restrição de requisição por página impede eventos repetidos.
- Uma opção final é obrigatória para `valid` e vazia para `blank`, `pending`, `invalid` ou `excluded`. A entrada manual preenche campos omitidos como branco e a correção manual aceita opção ou branco. A revisão digitalizada exige formulário reconhecido, lote concluído e leitura do indicador, e admite opção, branco, pendência ou exclusão. A correção das marcas de uma recuperação fica na SAT-05. Decisões humanas e leituras automáticas têm persistência independente. A SAT-05 deverá manter as decisões humanas ao promover uma nova tentativa.
- A chave de nome segue NFC e o conjunto de espaços do Python para apresentação. A comparação aplica NFKC, compactação de espaços Unicode e `casefold()`. O índice usa collation binária. O PostgreSQL 17 diverge do Python 3.14 em 36 equivalências escalares NFKC e 20 sequências de composição da versão Unicode 16. A migration incorpora esses dados e as classes de combinação para o caminho afetado. Os testes incluem NFC/NFKC, acentos, caixa, espaços Python, ligaturas, dígitos/alfabetos de compatibilidade e uma sequência canônica introduzida em Unicode 16. Uma troca de versão Unicode exige conferir a chave e planejar a atualização do índice derivado. A competência armazenada é `date` no primeiro dia. A RPC de escrita recebe a data canônica e a de consulta reduz uma data ao mês. A normalização textual de `periods.py` permanece no legado até existir um consumidor que precise de `AAAA-MM` e dos erros HTTP originais. Instantes usam `timestamptz` com UTC no contrato.

## Autorização e fronteira

**Atualização de 16/12/2026.** A [R02](SAT06_NATIVE_FRONTEND.md#sat-06-r02--autoridade-global) inclui todas as capacidades abaixo no papel global do Platform Administrator. A matriz a seguir registra a composição histórica da SAT-04.

| Capacidade | Viewer | Manager | Platform Administrator |
| --- | --- | --- | --- |
| `satisfaction.research.read` | Sim | Sim | Mediante atribuição expressa |
| `satisfaction.research.manage` | | Sim | Mediante atribuição expressa |
| `satisfaction.form.create` | | Sim | Mediante atribuição expressa |
| `satisfaction.answer.review` | | Sim | Mediante atribuição expressa |
| `satisfaction.comment.review` | | Sim | Mediante atribuição expressa |
| `satisfaction.batch.finalize` | | Sim | Mediante atribuição expressa |

Escopos global ou de unidade. A atribuição exclusivamente setorial não cobre pesquisas gerais. A autorização usa o recurso persistido e exige finalidade `application`, credencial corrente, perfil ativo e grant vigente. A escrita revalida após esperas e fixa a autoria em `auth.uid()`. O executor das RPCs tem RLS e privilégios de coluna. O catálogo de permissões do Platform Administrator permanece com a composição vigente.

### Autoria da criação manual

A SAT-04-R01 registra `forms.created_by` na mesma transação que grava o formulário e as oito respostas. O valor padrão vem de `auth.uid()` após a admissão da sessão, a RLS exige o mesmo titular e a RPC recebe apenas pesquisa, respostas e comentário opcional. O executor insere somente `research_id` e não tem `INSERT` ou `UPDATE` em `created_by`. O detalhe autorizado retorna o UUID de criação. A FK mantém a referência quando o perfil fica inativo. Revisões de votos e comentários mantêm autores próprios.

Para origem digitalizada, `created_by` é nulo. A integração futura do worker define sua própria proveniência. Um escritor técnico com contexto de usuário deve informar nulo explicitamente ao inserir uma origem digitalizada. Na transferência legada, formulários históricos com autoria desconhecida exigem um contrato de proveniência próprio na SAT-07. A restrição rejeita registros manuais sem autor e a migration acrescenta a coluna antes do default, sem preencher autoria retroativamente.

### Escopo de leitura por unidade

A [migration `20261229120000`](../../../supabase/migrations/20261229120000_sat_rls_unit_scope.sql) muda a forma de avaliar a leitura de pesquisas, sem mudar a regra. A política `sat04_read` chamava `satisfaction.allowed` uma vez por pesquisa, e cada subconsulta das demais políticas repetia a varredura. Agora:

- `satisfaction.authorized_units` devolve as unidades em que `allowed` é verdadeiro, e a política compara `unit_id`, que é obrigatória e referencia `core.units`;
- `satisfaction.in_scope`, avaliada linha a linha, confere na própria consulta a leitura e a permissão pedida. **Quem mudar a regra de `sat04_read` muda também `in_scope`**; a [matriz](../../../tests/satisfaction-rls-database.test.ts) falha se divergirem;
- as duas funções são `SECURITY DEFINER`, com `search_path` vazio, e pertencem a `satisfaction_scope_executor`: sem login, herança ou `BYPASSRLS`, lendo somente `core.units.id` e `researches.id, unit_id`. Somente `satisfaction_domain_executor` as executa, sem receber privilégio em `core`.

O custo passa a crescer com o número de unidades, não com o de pesquisas.

A [C1](SAT06_NATIVE_FRONTEND.md#c1--consultas-paginadas-das-filas) usa esse conjunto de pesquisas também na leitura de documentos e revisões de respostas pelo executor de domínio. A matriz compara a visibilidade das tabelas antes e depois da alteração.

**Aplicação.** Uma transação, sem reescrita de dados nem índice. `ALTER POLICY` e `CREATE POLICY` pedem bloqueio exclusivo breve em `satisfaction.researches` e `core.units`, esta lida por todos os módulos. A migration usa `lock_timeout = '5s'`: se não obtiver o bloqueio, falha por inteiro e pode ser repetida. Aplique com a digitação da Satisfação pausada e sem transação longa aberta. Ambiente persistente exige GO próprio.

**Verificação.** Executar o [catálogo de autoridade](../../../tests/integration/sat09-catalog.sql) e conferir o ledger, uma leitura autorizada e uma recusa de outra unidade. A [medição](../../../tests/performance/satisfaction-rls.sql) cria dados sintéticos e os descarta: use somente em DEV ou banco descartável.

**Reversão.** Por migration posterior, nunca editando a aplicada. O corpo abaixo foi ensaiado no DEV em 29/12/2026, em transação descartada:

```sql
begin;
set local lock_timeout = '5s';
alter policy sat04_read on satisfaction.researches
  using (satisfaction.allowed('satisfaction.research.read', unit_id));
grant satisfaction_scope_executor to postgres with inherit true, set true;
alter function satisfaction.in_scope(text, uuid) owner to postgres;
create or replace function satisfaction.in_scope(p_permission text, p_research uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select from satisfaction.researches r where r.id = p_research
    and satisfaction.allowed(p_permission, r.unit_id));
$$;
drop function satisfaction.authorized_units(text);
drop policy sat_scope_research_unit on satisfaction.researches;
drop policy sat_scope_units on core.units;
revoke select (id, unit_id) on satisfaction.researches from satisfaction_scope_executor;
revoke select (id) on core.units from satisfaction_scope_executor;
revoke execute on function private.identity_enabled(), private.has_unit_permission(text, uuid),
  satisfaction.allowed(text, uuid) from satisfaction_scope_executor;
revoke usage on schema satisfaction, private, core from satisfaction_scope_executor;
revoke satisfaction_scope_executor from postgres;
commit;
```

O papel permanece sem privilégios; removê-lo exige conferência própria no cluster.

## Evolução e continuidade

1. A SAT-02 permanece executável enquanto a fronteira substituta passa por validação e aceite. Retirada futura por migration incremental, com inventário de grants, funções, tabelas, objetos, consumidores e trilhas e plano de restauração.
2. SAT-05 detalha tentativa, recuperação, processamento e reserva de arquivo. Erros de reserva jamais devem expor pesquisa, lote, unidade ou proprietário do original. O próprio conflito permite inferir existência. Reserva SHA-256 permanece interna nesta etapa.
3. SAT-06 integra as jornadas e o Design System Elo. SAT-07 valida ZIP v1/v2, recibos, proveniência isolada por instalação e exceções históricas. SAT-08 resolve custódia, retenção, arquivo e restauração. Arquivar bytes preserva registros, resultados e históricos. Exclusão definitiva depende de prévia versionada, trilha aprovada, tratamento transacional das relações e limpeza física retomável. O mantenedor aprovou bytes, recibos e hashes da pesquisa completa em 18/12/2026.
4. SAT-09 executa a homologação integral. SAT-10 depende de autorização para o piloto e transição. SAT-11 trata exportações.

O risco residual inclui o uso de funções com autoridade própria, volume de leitura global e inferência por conflito de hash quando houver ingestão. A revisão técnica do diff, os testes negativos de RLS e a homologação humana integram o aceite. Retenção, efeitos de exclusão em Storage e concessões privilegiadas futuras dependem de decisão específica.

Falhas de migration exigem interromper a aplicação, verificar o ledger e corrigir por avanço quando a versão já tiver sido registrada. A remoção de estruturas com registros exigiria inventário, restauração verificada e decisão específica.

## RPCs e homologação assistida

| RPC | Entrada e retorno |
| --- | --- |
| `sat04_researches`, `sat04_forms` | Filtros por UUID e competência e cursor UUID exclusivo em `p_after`. Até 100 itens. Formulários incluem o estado de publicação. |
| `sat04_form`, `sat04_research_history` | Formulário, UUID do autor da criação manual, votos e históricos autorizados. A trilha de pesquisa tem paginação por deslocamento. IDs ausentes e fora de escopo produzem a mesma resposta. |
| `sat04_save_research` | Nome e competência. Unidade na criação, UUID e versão na edição. Retorna UUID estável. |
| `sat04_set_research_state` | UUID, versão, decisão de concluir/reabrir e confirmação. Retorna a versão corrente. |
| `sat04_create_manual` | Pesquisa, opções por código e comentário inicial opcional. O comentário inicial exige a capacidade de comentar. Retorna UUID do formulário. |
| `sat04_review_answer`, `sat04_review_comment` | Formulário publicado, versão esperada, decisão e opção/texto conforme a operação. Versão inicial do comentário é zero. Retornam a versão resultante e uma decisão de comentário idêntica preserva a versão. |
| `sat04_finalize_batch` | Lote, versão, confirmação e justificativa se incompleto. Retorna a nova versão, preservando a situação da pesquisa. |
| `sat04_dashboard` | Unidade, pesquisa, competência, lote, origem e indicador opcionais. Devolve contagens inteiras, qualidade de lotes e até 30 comentários por página. [Agregador de taxas](../../../apps/satisfaction/satisfaction_domain/dashboard.py). |

Inicialize a sessão de homologação com o DEV pessoal em Identity estrito. A demonstração usa RPC/REST diretamente em `http://127.0.0.1:54321` com o JWT individual. O FastAPI da SAT-02 permanece disponível por seu procedimento próprio. A SPA continua acessível em `http://127.0.0.1:5173`.

Na raiz do checkout, execute com um Python do ambiente fixado de Satisfação. A suíte cria duas unidades e contas temporárias com escopos distintos, executa criação com e sem comentário, verifica autor inicial e autor da revisão, oito votos, agregações, correções, comentários, negações do Viewer, conclusão/reabertura, concorrência e recuperação sintética. Ao final verifica a remoção pela identidade dos registros criados.

```bash
SAT04_PYTHON=/caminho/absoluto/do/venv/bin/python \
  node tests/integration/sat04.mjs gaucha-gestao-local
```

Para comparar também com a implementação original, use o Python do venv legado e aponte para o checkout privado limpo do SHA de referência. A comparação roda as migrations Alembic em diretório temporário que remove ao sair.

```bash
SAT04_LEGACY_ROOT=/hd/projetos-empresa/gaucha-satisfacao \
SAT04_PYTHON=/hd/projetos-empresa/gaucha-satisfacao/backend/.venv/bin/python \
  node tests/integration/sat04.mjs gaucha-gestao-local
```
