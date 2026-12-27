# SAT-05B — Aceite, implementação e evidências

**Atualizado em 17/12/2026 · Integrada pela PR #150 (`b802f9a`) com homologação sintética aceita · DEV pessoal e CI descartável · PROD NO-GO**

## Aceite do mantenedor e baseline

Em 14/12/2026, após a revisão independente do ChatGPT, o mantenedor aprovou integralmente a [proposta SAT-05A no SHA 4ca05ba4c195d92f18aa7ec1216355efba91c417](https://github.com/bernardowillian/Gaucha-Gestao/blob/4ca05ba4c195d92f18aa7ec1216355efba91c417/docs/modules/satisfaction/SAT05A_SECURITY_PROPOSAL.md#L197-L203). O aceite inclui o texto das linhas 197 a 203, os contratos e limites, as condições da revisão final e os riscos residuais. Entre eles estão a possibilidade de uso de credenciais técnicas válidas em leases posteriores do mesmo consumidor e a inferência residual de existência de um PDF por conflito na deduplicação global de SHA-256.

O aceite cobre implementação e validação sintética no `gaucha-gestao-local` e na CI descartável, dentro das autoridades listadas. Merge, implantação e uso de dados reais dependem de decisões próprias. As provas da candidata e a nova revisão de segurança dependem da implementação.

| Conferência inicial | Resultado |
| --- | --- |
| Git | Checkout principal em `/hd/projetos-empresa/Gaucha-Gestao`, limpo, branch `codex/sat-05-omr-storage` e HEAD remoto e local `4ca05ba4c195d92f18aa7ec1216355efba91c417`. Histórico aprovado preservado. |
| Main e CI | `b2bf93d6e97aa035be57953c2512e78f9923039a`, após integração da [PR #149](https://github.com/bernardowillian/Gaucha-Gestao/pull/149). Os workflows [Fundação](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/49297896170) e [Infraestrutura](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/49297896061) passaram na primeira tentativa, 10/10 jobs no mesmo SHA. BiDi iniciou em 18.960 ms no prazo de 25 s. A causa das falhas anteriores do Firefox permanece indeterminada. |
| DEV pessoal | PostgreSQL 17.6, ledger de 64 migrations até `20261211202249`, Identity estrito ativo e trigger `create_core_profile` habilitado. GoTrue v2.196.0, PostgREST v16.2 e Storage v1.72.1 saudáveis. Vite HTTP 200 em `http://127.0.0.1:5173`. |
| Legado de referência | Código e contratos do SHA `aee5f9b6327fde3ce31e20475e704ff42d9de9f0`, incluindo importação, worker, recuperação, comentários, revisão, estatísticas e limites. |

## Aceite complementar do ingresso privado

R04 exige que o ingresso confirme no PostgreSQL o débito de cada tentativa de transferência **antes** de falar com o Storage, inclusive em caso de falha posterior. As autoridades listadas para SQL permitem ao login de ingestão apenas selo e recibo. O login de consumidor possui os cinco contratos da fila. A rota humana e seu JWT cobrem apenas as operações humanas. A exceção técnica de Storage é restrita à política por operação e objeto. O predicado de RLS participa da transação do Storage e, portanto, a própria autorização de RLS não oferece um commit separado para contabilizar uma transferência que falhou.

Em 14/12/2026, o mantenedor autorizou expressamente esse login separado do FastAPI e do worker, somente para o DEV pessoal e a CI descartável. O login pode executar uma única função privada de validação e débito. Seus atributos exigidos são `NOINHERIT`, `NOCREATEROLE`, `NOCREATEDB`, `NOREPLICATION` e `NOBYPASSRLS`. O executor é sem login, com ACLs mínimas, referências qualificadas e `search_path` fechado. O login não recebe grants diretos sobre tabelas, dados de negócio e outros contratos, `service_role`, credencial administrativa ou acesso genérico ao Storage.

A função deve validar a identidade autenticada, o vínculo, a sessão e a geração persistidos, a operação, a reserva ou lease vigente, o fencing quando aplicável, o bucket e a chave exata. A conexão SQL não fornece a autoridade por claims arbitrárias. A decisão retorna somente os metadados mínimos de transferência, sem emissão de credenciais. O débito confirma antes da transferência e permanece após falha. A cota mantém até três POST e três GET por chave e operação ou tentativa, com proteção contra reuso, excesso de concorrência e contorno por rollback, repetição ou chamada direta.

O aceite exige preservar RLS e GG-05B, inventariar ACLs, `PUBLIC`, memberships, `pg_hba.conf` e limites de conexão. As provas devem demonstrar que o comprometimento isolado do login não concede acesso direto a objetos, assunção de identidade humana ou técnica, criação de trabalhos ou alteração de resultados OMR. O segredo individual fica fora do Git, com revogação e rotação. Testes positivos, negativos, de concorrência, revogação, falha posterior ao débito e isolamento de rede precedem a habilitação. O consumo indevido de cota é um risco residual a medir e registrar. Qualquer nova ampliação de autoridade exige decisão específica. O escopo complementar preserva o SHA histórico da proposta e permanece na [PR #150](https://github.com/bernardowillian/Gaucha-Gestao/pull/150).

## Fronteira SQL em validação

### Aceite complementar de Large Objects

Em 14/12/2026, o mantenedor autorizou revogar `EXECUTE` de `PUBLIC` somente em `pg_catalog.lo_create(oid)`, `pg_catalog.lo_creat(integer)` e `pg_catalog.lo_from_bytea(oid,bytea)` no DEV pessoal e na CI descartável. O aceite exige inventário de consumidores, preservação das ACLs explícitas e dos objetos existentes, manutenção das suítes em clusters reutilizados e bancos sem papéis opcionais, prova das autoridades efetivas, comparação do bootstrap com a evolução incremental e reversão documentada. A revogação usa `RESTRICT`. Esse aceite adicional preserva a proposta original fixada no SHA aprovado.

As três funções pertencem a `supabase_admin` e tinham ACL implícita, com `EXECUTE` de `PUBLIC` e do proprietário. `postgres` não possui opção de concessão nessa ACL. A [migration administrativa](../../../infra/local/privileged-migrations/20261214173313_sat05_restrict_large_object_creation.sql) verifica o proprietário e o destino, compara os grants explícitos, remove somente as três concessões e registra as ACLs anterior e posterior em `satisfaction_control.platform_changes`. O aplicativo mantém seu ledger normal. [Funções de Large Objects no PostgreSQL 17](https://www.postgresql.org/docs/17/lo-funcs.html)

O catálogo do DEV tinha zero Large Objects e nenhum objeto dependente dessas assinaturas. A busca cobriu código, scripts, rotinas de backup e restauração, testes e as fontes GoTrue v2.196.0, Storage v1.72.1 e PostgREST v16.2. Não foram encontradas chamadas de aplicação às três assinaturas. As extensões instaladas eram `btree_gist`, `pg_stat_statements`, `pgcrypto`, `plpgsql`, `supabase_vault` e `uuid-ossp`. O backup lógico do DEV usa `pg_dump -Fc` como `supabase_admin`, que conserva sua autoridade. A restauração a frio usa o volume físico PostgreSQL.

### Aceite complementar de mensagens no WAL

Em 15/12/2026, o mantenedor autorizou revogar exclusivamente o `EXECUTE` de `PUBLIC` nas duas assinaturas de `pg_catalog.pg_logical_emit_message`, no DEV pessoal e na CI descartável, após inventariar os consumidores e preservar os grants explícitos. As assinaturas são `(boolean,text,text,boolean)` e `(boolean,text,bytea,boolean)`. Ambas pertencem a `supabase_admin`. O DEV usa `wal_level=logical` e tinha zero slots registrados na inspeção. As funções gravam no WAL sem exigir `REPLICATION`. A busca nas fontes fixadas de GoTrue, Storage e PostgREST, nas aplicações, dependências SQL catalogadas e nos scripts versionados não encontrou consumidores. [Migration administrativa](../../../infra/local/privileged-migrations/20261215103746_sat05_restrict_wal_messages.sql) · [Código PostgreSQL 17.6](https://github.com/postgres/postgres/blob/REL_17_6/src/backend/replication/logical/logicalfuncs.c)

### Inventário consolidado

As ACLs de `PUBLIC` concedem `USAGE` em `pg_catalog`, `information_schema` e `public`. O banco conserva `CONNECT` e `TEMP`, com `CREATE` negado. A prova SQL verifica atributos, ausência de memberships dos logins, criação em schemas, ACLs de tabelas, views, colunas, sequências e o conjunto exato das assinaturas de aplicação de cada login. Verifica também a falta de `EXECUTE` nas cinco assinaturas aprovadas e nas variantes de `lo_import`. A inspeção contou zero Large Objects existentes. `pg_notify` e locks consultivos permanecem capacidades do PostgreSQL que podem consumir recursos de sessão. Os limites de conexão, tempo e rede continuam relevantes. O ensaio de ACL usa os papéis efetivos em transação revertida. A prova de conexão e tráfego do perfil é separada.

As migrations preservam o trigger `create_core_profile`. O GoTrue v2.196.0 aplica `app_metadata` depois do `INSERT` na mesma transação administrativa. A intenção prévia do operador, com o UUID exato e prazo de cinco minutos no Core, produz o perfil inativo desde o primeiro `INSERT`. O marcador administrativo confirma a intenção antes do commit pelo controle diferido. Metadados editáveis pelo usuário são irrelevantes para a classificação. A revogação de uma sessão vinculada atualiza sua referência bloqueável dentro da transação Auth. [Criação administrativa no GoTrue v2.196.0](https://github.com/supabase/auth/blob/v2.196.0/internal/api/admin.go#L387)

O ledger de ingestão vincula abertura, selo, reserva global, comprovante de transferência, recibo, documento, páginas e trabalho. A reserva pendente e o documento aceito usam a mesma chave primária de `satisfaction.document_fingerprints`. O Storage v1.72.1 conclui o upload com upsert interno após uma verificação de permissão revertida. O trigger restrito aos dois buckets SAT-05 preserva o ID, a versão e os atributos imutáveis de objetos já escritos. [Implementação da conclusão de upload](https://github.com/supabase/storage/blob/v1.72.1/src/storage/uploader.ts)

O login `satisfaction_transfer_login` possui uma concessão de `EXECUTE` em `satisfaction_transfer.authorize_transfer(uuid,uuid,text,text,text,uuid,uuid)`. A função exige a prova opaca da reserva ou tentativa, identidade e sessão correspondentes, geração atual, método e chave canônicos e vínculo vigente. A função registra os débitos e limita autorizações simultâneas por chave. O ingresso valida o JWT no GoTrue e abre a transferência depois da confirmação em autocommit. O FastAPI e o worker conferem os bytes até EOF e associam a conferência ao ID e versão da instância. A prova transacional do ledger não transfere bytes.

## Subprocesso OMR e pré-validação local

O [executor isolado](../../../apps/satisfaction/satisfaction_domain/isolated_pdf.py) chama o leitor SAT-03 com o algoritmo legado `omr-2.5.0-hibrido-rc.2`. A pré-validação exige assinatura PDF, abertura por PDFium sem criptografia, marcador de fim, contagem entre 1 e 1.000 páginas e dimensões de cada página entre 40 e 2.000 pontos. A renderização de leitura reaproveita os limites de 2.700 pixels por lado e 4.000.000 pixels por página. O teto do arquivo local é 64 MiB. A checagem do marcador final e a abertura pelo motor detectam casos de truncamento e arquivos inválidos. Uma falha de leitura ou estrutura continua sujeita à validação de cada página.

O processo filho exige usuário sem root, Landlock ABI 3 ou superior e `libseccomp.so.2`. Landlock permite ler o arquivo de entrada e os diretórios de código e bibliotecas. O filtro seccomp limita chamadas do sistema e bloqueia sockets e criação de processos. O supervisor fornece ambiente explícito, fecha descritores herdados e recebe JSON com limite de 16 MiB. O filho tem limites de 768 MiB de espaço de endereçamento, 19 s de CPU, 20 s de execução supervisionada, um processo e zero bytes para core dump. A execução local fica indisponível se a instalação dos controles falhar. Esses valores são tetos configurados. Capacidade próxima dos tetos, compatibilidade de outras imagens e saída para promoção e custódia exigem validação própria.

```mermaid
flowchart LR
  T[Teste sintético] --> I[Executor local sem credenciais]
  I --> P[Processo filho confinado por Landlock e seccomp]
  F[PDF local] --> P
  P --> J[JSON bruto com limite de tamanho]
  J --> T
```

| Bloco | Estado no checkpoint |
| --- | --- |
| B1 — Identidade e isolamento | Provisionamento GoTrue exercitado na CI do checkpoint de transporte. Confinamento local comprovado, HBA restrito e teste de topologia versionados. Concorrência, revogação de conexões TCP e rotação exigem provas adicionais. |
| B2 — Ingestão | Rota, ingresso privado, RLS, reservas, recibos e reconciliação versionados. A prova de transporte ponta a ponta com papéis ativos e o ensaio de falhas coordenadas continuam pendentes. |
| B3 — Fila e OMR | Worker, leases, fencing, releitura de originais e PNG, e promoção versionados. SQL comprovou a promoção sintética de oito respostas. Provas de processamento pelo worker no Compose e corrida entre sessões exigem validação própria. |
| B4 — Domínio | Fechamento com pendências, cancelamento, retomada explícita e recuperação versionados. A prova transacional recuperou e desfez uma página preservando o formulário e oito respostas. A matriz de concorrência e paridade permanece incompleta. |
| B5 — Validação | Há provas do subprocesso, do spool próximo ao teto e do ledger SQL. As provas integradas da candidata e a homologação funcional continuam pendentes. |

## Evidências deste checkpoint

| Ensaio | Resultado observado |
| --- | --- |
| OMR fora do confinamento × OMR isolado | Resultado integral idêntico para dois modelos sintéticos, tanto na suíte com o motor incorporado quanto na comparação local com o legado no SHA fixado. PDF colorido de 10.341 bytes e monocromático de 10.281 bytes. Uma página de cada, com leitura isolada em 566 ms e 466 ms, respectivamente, na execução de comparação. |
| Subprocesso Linux | Os testes permitiram ler o PDF exato e negaram gravar sobre ele, ler um arquivo vizinho e criar sockets IPv4, IPv6 e Unix. Verificaram descritor e variável de ambiente sintéticos ausentes, criação de processo negada, limite de memória e de saída, término por limite de CPU, timeout de parede e JSON malformado. |
| Container descartável | Dez casos do executor passaram com Docker padrão, usuário 65532, raiz somente leitura, `cap_drop=ALL`, `no-new-privileges`, rede desabilitada e `/tmp` com `noexec`. O primeiro ensaio não carregou bibliotecas nativas devido à instalação do venv no tmpfs `noexec`. O segundo instalou os mesmos locks na imagem descartável e manteve o tmpfs `noexec`. |
| Pré-validação | O executor negou PDF truncado sem marcador final, entrada em texto e PDF com segunda página abaixo do limite dimensional. O maior PDF comparado com o legado foi de 10.341 bytes. No ensaio de capacidade local, dois PDFs sintéticos de uma página preenchidos artificialmente somaram 94.908.864 bytes, com 273 bytes de multipart. O maior PDF tinha 67.108.864 bytes. Spool e pré-validação consumiram 0,827 s de parede, 0,307 s de CPU de usuário do processo pai e RSS observado de 58.620 KiB. A medição não passou por Kong, Storage, PostgreSQL ou fila. |
| Prova SQL transacional | Abertura idempotente com um único corpo, selo, reserva, conflito uniforme de hash, débito, imutabilidade do objeto sintético, recibo e confirmação de um trabalho com uma página passaram em transação revertida contra a baseline do DEV. A fixture de catálogo exclui o transporte de bytes desta prova. |

Os ensaios locais usam arquivos temporários e transações revertidas. O ensaio GoTrue verifica a exclusão das contas e da trilha sintética que criou. O checkout serve o Vite no notebook, com **homologação SAT-05B pendente**. A revisão efetiva deste diff é do agente. Não houve segunda revisão humana independente.

## Checkpoint de retomada em 15/12/2026

- A [PR #150](https://github.com/bernardowillian/Gaucha-Gestao/pull/150) permanece em rascunho na branch `codex/sat-05-omr-storage`. A proposta aprovada e as quatro revisões documentais foram preservadas. As duas migrations administrativas abrangem apenas as cinco assinaturas autorizadas e ficam separadas das 13 migrations incrementais do aplicativo.
- A [CI de infraestrutura do SHA `f97878b`](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/49521848239) passou por GG-05B, SAT-02, SAT-04, identidade técnica e ledger SAT-05 no Compose descartável. O perfil SAT-05 ainda falhou ao iniciar o PostgreSQL, pois a vírgula da expressão regular em `pg_hba.conf` foi interpretada como separador de nomes. O smoke de infraestrutura manteve a comparação exata da lista de buckets e falhou quando a lista esperada não incluía os dois novos buckets.
- `44cfb671b1879f16c96e511b0ba5b3d227b1de73` corrigiu a sintaxe do HBA, atualizou a lista exata esperada e incluiu documentos SAT-04 e reservas ativas na cota acumulada do lote. O job `infra-validate` passou na [CI desse SHA](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/49522348587). O ensaio integrado de transferências e promoção usa o mesmo Compose descartável de GG-05B. Os papéis são habilitados para o ensaio somente após as provas de ACL e rede.
- A impressão do contrato `f97878b` foi idêntica na instalação limpa da CI e na evolução provisória a partir do DEV pessoal com 64 migrations, em transação revertida. SHA-256 `596689b9bfdb1642881c581bd0831600691f10ceb1a65302aac851049c115048`. A regra de cota em `44cfb67` alterou a impressão para `9ea9d797b93c09e99e0c575a4ba96d962eca7171f2f3890497c448d838bb84f9`, também idêntica nos dois percursos.
- No SHA `44cfb67`, o perfil iniciou e comprovou a separação de Auth, REST e Storage brutos via DNS e IP e a ausência de portas novas. A jornada funcional desse SHA parou antes do primeiro upload devido a um conflito de nomes no cliente HTTP do próprio ensaio Python. A nova execução precisa demonstrar a jornada completa, o débito persistente e a negação concorrente na mesma chave.
- No checkout do notebook passaram 1.270 testes Vitest, 114 Pytest, quatro testes `unittest`, TypeScript, ESLint, Ruff, build e `verify:build`, `pip check`, auditorias npm e Python sem vulnerabilidades conhecidas e a verificação documental de 59 diagramas. O Vite respondeu HTTP 200 em `127.0.0.1:5173`. O acesso à aplicação SAT-05B depende do perfil local e das provas da candidata.
- A atualização efetiva do DEV pessoal conservou o mesmo fingerprint `9ea9d797b93c09e99e0c575a4ba96d962eca7171f2f3890497c448d838bb84f9`, chegou a **77 migrations** e registrou as duas alterações administrativas. O catálogo conservou zero Large Objects e as cinco funções ficaram executáveis apenas por `supabase_admin`. A validação pós-migration passou em SAT-02, SAT-04, identidade SAT-05 e ledger, com limpeza das fixtures e trilhas próprias. O ledger também confirmou a negação de `SET ROLE authenticated`, escrita direta de dados, parâmetro de replicação e prova ou sessão divergentes. A tabela temporária de mesmo nome e as claims de teste não alteraram a autoridade do login.
- O SHA `1b3de60` corrigiu o cliente HTTP do ensaio. A [execução da CI](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/49523576640) chegou à rota real de upload, que retornou HTTP 409. No notebook, a reprodução mostrou o arquivo reservado sem débito e sem objeto. O ingresso usava o IP do PostgreSQL na rede padrão e recebia a recusa prevista do HBA. O alias `sat05-db` existe exclusivamente na rede privada e os três runtimes o usam. A verificação de rede passou a exigir a resolução para o IP autorizado. O HBA preserva os endereços de origem e o SCRAM.
- Com `77731f2` no notebook, o upload autenticado de 10.496 bytes com multipart retornou HTTP 200. O ledger registrou POST e GET finalizados, original confirmado e trabalho criado. A fixture e seu objeto foram removidos. Na [CI desse SHA](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/49525718225), o job de infraestrutura e o Python passaram. A integração Identity falhou antes do perfil SAT-05 ao receber HTTP 502 no download GG-11. A causa desse 502 permanece indeterminada.
- O ensaio com chave codificada detectou que o Kong normaliza escapes antes de encaminhar ao Identity. O perfil SAT-05 passou a conferir o URI bruto para os dois buckets e a rota de upload, antes do encaminhamento. O proxy e a RLS continuam validando sessão, escopo e chave.
- A jornada completa no notebook confirmou custódia, idempotência, deduplicação, worker com renovação da sessão técnica, oito respostas e PNG. Também confirmou recusa das três senhas na origem HBA incorreta, recusa de aliases e operações externas, exclusão concorrente na mesma chave e persistência de três débitos após falha. O quarto débito foi recusado. A revogação removeu sessões e refreshes, encerrou uma conexão TCP aberta e recusou a seguinte. A fixture, seus objetos, usuários, dados e trilha própria foram removidos. Após essas provas, o cliente `docker attach` excedeu o prazo de encerramento do script. A limpeza candidata encerra diretamente o processo cliente, e o Compose controla o ciclo de vida do worker.
- No mesmo ensaio, nove originais de 10.485.759 bytes totalizaram **94.373.026 bytes** de multipart, incluindo 1.195 bytes de framing. Todos os 94.371.831 bytes foram registrados no Storage. A ingestão levou 11,816 s e a jornada até o último trabalho concluído levou 56,558 s. O banco cresceu 335.872 bytes durante a medição. Os picos de memória cgroup foram 163.115.008 bytes no upload, 77.697.024 no ingresso e 148.713.472 no worker. A CPU acumulada durante a carga foi de 3,141 s, 7,023 s e 7,996 s, respectivamente. Os três contadores de I/O em bloco tiveram delta zero e os tmpfs terminaram vazios. A medição cobre o teto efetivo de 10 MiB desse perfil de ensaio. Ainda faltam a medição do pico de disco temporário, o impacto sob carga concorrente dos demais serviços e a configuração de 64 MiB por objeto em transporte integral.
- A repetição do ensaio passou com duas conexões TCP autenticadas disputando o mesmo trabalho. Uma recebeu o lease. Após vencimento controlado da tentativa da fixture, a renovação foi negada e o worker concluiu com fence maior, preservando a tentativa expirada. O Viewer leu o original da própria unidade e teve o upload negado. JWT ausente ou adulterado, pesquisa sem vínculo e versão divergente foram recusados sem abrir operação.
- A pré-validação isolada recusou PDF cifrado com senha de abertura definida e com senha de abertura vazia. Um PDF sintético de 1.000 páginas passou na inspeção de metadados. Entradas de 1.001 páginas e largura de 2.001 pontos foram recusadas. Esses ensaios de metadados não mediram a execução integral do motor em 1.000 páginas.

## Contratos e transições a conferir na homologação

| Fronteira | Contrato e efeito esperado |
| --- | --- |
| Operador humano | `POST /api/satisfaction/v1/researches/{uuid}/uploads`, bearer de finalidade `application`, `If-Match` com versão da pesquisa, `Idempotency-Key` UUID e partes multipart `files`. `X-Batch-Id` e `X-Batch-Version` acompanham uma complementação. A repetição da mesma abertura recebe `202` e referencia a operação original. |
| Ingestão | `public.sat05_begin`, `sat05_reserve` e `sat05_confirm` revalidam a autoridade e a versão. `satisfaction_ingest.seal_validated_file` registra os bytes medidos, as páginas e o hash. `record_verified_object` aceita somente a conferência vinculada à instância de Storage e ao débito de leitura. O primeiro documento confirmado materializa o lote, se necessário. |
| Leitura humana | `public.sat05_progress` consulta o progresso da pesquisa autorizada. Identity libera GET autenticado da chave exata apenas para original confirmado ou PNG verificado e promovido. `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff` e o download usam a chave canônica. |
| Ingresso privado | `satisfaction_transfer.authorize_transfer` aceita ator, sessão, bucket, chave, método e prova opaca. O retorno informa ID de débito, comprimento e identidade mínimos do objeto. A chave tem uma transferência em curso e até três aquisições por método e vínculo. |
| Consumidor | `satisfaction_work.claim`, `renew`, `plan_evidence`, `complete` e `fail` exigem login autenticado e vínculo ativo. Uma tentativa usa geração, versão e fence vigentes. A aquisição posterior invalida o fence anterior. A promoção valida a identidade dos objetos e grava cada formulário de oito respostas na mesma transação. |
| Operador de banco | `register_consumer`, `bind_consumer`, `disable_consumer`, `drain_consumer`, `reconcile_original` e `reconcile_evidence` exigem autoridade de operação separada. A conciliação usa unicamente a chave inventariada, após cessar a transferência. |

```mermaid
stateDiagram-v2
  state "Na fila" as queued
  state "Com lease" as leased
  state "Suspenso" as suspended
  state "Concluído" as complete
  state "Falhou" as failed
  state "Cancelado" as cancelled
  [*] --> queued: documento confirmado
  queued --> leased: adquirir
  leased --> leased: renovar ou readquirir após vencimento
  leased --> complete: promover com fence vigente
  leased --> queued: falha recuperável
  leased --> failed: limite de tentativas
  queued --> suspended: perda de autoridade da origem
  leased --> suspended: perda de autoridade da origem
  suspended --> queued: retomada humana autorizada
  queued --> cancelled: cancelamento humano
  leased --> cancelled: cancelamento humano
```

| Evento | Efeito esperado |
| --- | --- |
| Perda de autoridade efetiva | O Core registra a perda na transação que a produz. A próxima verificação da fila suspende o trabalho e revoga o lease. Reconcessão exige retomada humana registrada. |
| Logout, expiração ou perda exclusiva de leitura | Operações humanas revalidam a sessão e a capacidade pertinente. A fila já aceita permanece sob a autoridade de ingestão ou recuperação que lhe deu origem. |
| Revogação do consumidor | Primeiro confirma `disable_consumer`, que avança geração e revoga sessões e login. Depois `drain_consumer` encerra as conexões residuais. O lease, o JWT e o fence antigos deixam de autorizar transferências ou promoção. |
| Recuperação humana | `public.sat05_decide_page` aceita a versão da recuperação e um UUID de idempotência. Salvar ou desfazer preserva o número da página, o ID do formulário e o histórico. Ações de recuperação e OCR posterior mantêm a revisão humana como decisão de domínio. |

Para a homologação, use uma pesquisa em unidade sintética e sessão `application` de um Manager dessa unidade. Envie um PDF de uma página, confirme o recibo pelo retorno do upload e repita o mesmo UUID para verificar a abertura idempotente. Um segundo UUID com o mesmo PDF deve produzir conflito genérico de hash. Consulte `sat05_progress` até a conclusão, compare o SHA-256 do GET autenticado do original e abra uma evidência PNG publicada. Confira os oito indicadores no formulário e teste a negação com uma sessão de outra unidade. Por fim, remova apenas as fixtures inventariadas ou descarte o ambiente efêmero que contém a execução.

## Operação delimitada no DEV

O perfil [Compose SAT-05](../../../infra/local/compose.sat05.yaml) acrescenta FastAPI, ingresso privado e worker, sem publicar portas. O Kong recebe a rota de upload já no ingresso de loopback do DEV. O upload fala com o PostgREST pelo Kong e acessa o Storage somente via ingresso privado. O worker alcança PostgreSQL e ingresso privado. Apenas o ingresso e o Identity dispõem de caminhos autorizados para Auth e Storage. O alias `sat05-db` restringe o destino à rede privada. O HBA limita cada login SAT-05 ao endereço do serviço correspondente.

```mermaid
flowchart LR
  H[Operador ou titular humano] --> K[Kong local]
  K --> A[FastAPI de ingestão]
  K --> I[Identity]
  A --> K
  A --> P[PostgreSQL]
  A --> T[Ingresso privado]
  W[Worker] --> P
  W --> T
  W --> C[Subprocesso OMR confinado]
  T --> G[GoTrue]
  T --> S[Storage]
  T --> P
  I --> G
  I --> S
  S --> P
```

O provisionamento autorizado reserva um UUID novo em `private.technical_provision_intents` antes do `POST /admin/users` com `app_metadata.gg_identity_kind=technical`. O operador registra o consumidor com o mesmo UUID e o papel individual, confirma a sessão pelo GoTrue interno e executa `satisfaction_control.bind_consumer` com a geração vigente. O processo do worker recebe a sessão técnica em memória por stdin. Os segredos SQL permanecem em arquivos privados separados. A renovação usa o canal interno limitado ao consumidor cadastrado. Após perda da memória do canal, uma nova sessão exige novo vínculo autorizado.

Para revogar, o operador confirma `disable_consumer` e então executa `drain_consumer`. A primeira operação avança a geração, invalida o vínculo e os refreshes por meio da sessão Auth e bloqueia conexões futuras. A segunda encerra conexões anteriores ao commit. A rotação troca os segredos individuais fora do Git e exige sessão vinculada de novo antes do retorno. Os processos carregam o segredo SQL na inicialização. Ao mudar os arquivos, use `docker compose up --force-recreate --no-deps` apenas nos serviços afetados, com os logins desabilitados até a nova conferência. O Compose pode conservar o bind mount antigo se mudar apenas o arquivo de origem do segredo. Os catálogos, a sessão vinculada e o fence são conferidos no banco.

Em reconciliação, use somente a chave exata e aguarde o fim da janela de transferência. Um original divergente fica fora da fila. `reconcile_original` serializa a inspeção, conserva o fingerprint quando existe objeto ou falta evidência da ausência física, e registra a observação do operador. A liberação exige confirmação da ausência física ou limpeza específica autorizada. `reconcile_evidence` inventaria a instância de uma tentativa encerrada sem excluir arquivos. Interrompa o perfil e desabilite os consumidores antes de uma intervenção.

As mudanças privilegiadas têm trilha separada em `satisfaction_control.platform_changes`. Fora de DEV e CI, só a [instalação persistente da C30](../../operations/C30_INSTALLATION.md) tem etapa própria, com escopo `persistent_c30`, ainda sem GO de execução. A reversão operacional começa pelo perfil desabilitado e pelos logins em `NOLOGIN`. Um retorno autorizado das ACLs compara `acl_before` com o catálogo e restaura somente a concessão de `PUBLIC` nas assinaturas registradas, preservando os grants explícitos e os objetos. Com essas concessões presentes, a condição de habilitação SQL falha.


## SAT-05B-R01 — Revisão dos estados, da autoridade e das provas

A revisão partiu de `d2c2de0977a87117cde36f1835338996fbbdf855`, com a PR #150 em rascunho e dez jobs aprovados nesse SHA. As migrations anteriores e os três aceites complementares de ingresso privado, Large Objects e WAL permanecem como registrados.

### Aceite complementar do registro de perdas no Core

Em 15/12/2026, o mantenedor autorizou, exclusivamente no DEV pessoal e na CI descartável, o registro privado e transacional de perdas efetivas de `satisfaction.document.ingest` e `satisfaction.page.recover` por titular e unidade. Autorizou a geração durável e sua serialização com a aquisição, a renovação e a promoção. A decisão exige considerar atribuições alternativas, preservar os contratos de leitura e sessão humana, manter a retomada humana explícita e provar rollback, concorrência e atomicidade. O Core opera apenas sobre suas fontes de autoridade e o registro privado. Os grants de negócio e a autenticação humana mantêm seus contratos.

### Aceite complementar do nome original no selo

Em 15/12/2026, o mantenedor autorizou o nome sanitizado como metadado descritivo limitado a 255 caracteres no selo privado. Ele fica vinculado à operação e ao ordinal, preserva a idempotência e segue para o documento. O multipart remove caminhos, controles e símbolos inseguros, usando `documento.pdf` quando não sobra um nome. A assinatura antiga foi retirada. O UUID do objeto, o hash de deduplicação e a resposta uniforme preservam o contrato anterior. Selos e documentos históricos mantêm os metadados registrados anteriormente.

### R01 — Suspensão durável

O trabalho guarda a geração observada da autoridade efetiva. Uma perda incrementa a geração e insere um evento em `private.sat05_authority_losses` na mesma transação. Uma atribuição alternativa válida mantém a geração. A reativação recupera a capacidade corrente, enquanto o trabalho guarda a geração anterior. Aquisição, renovação, promoção e débito técnico bloqueiam a tupla específica da autoridade. A RLS de Storage também compara a geração do vínculo. A próxima verificação muda o trabalho para `suspended` e encerra o lease em curso. A retomada exige capacidade de gestão do trabalho, a capacidade de origem no escopo e uma decisão idempotente com ator, motivo e versão. O limite de tentativas continua em vigor.

O guard privado serializa o cadastro da tupla e as alterações administrativas que podem modificar a autorização. O consumidor técnico bloqueia apenas a tupla usada pelo trabalho. Transações administrativas devem encerrar rapidamente. Uma perda seguida de recuperação em duas instruções da mesma transação deixa trilha se houver commit. O rollback descarta a mudança e a trilha. Trabalhos ativos anteriores à migration, sem geração verificável, entram em suspensão para decisão explícita.

### R02 — Estado do lote e conferência

Os caminhos de conclusão, falha definitiva, esgotamento e cancelamento recalculam o lote na transação do trabalho. Com lease ativo, o lote está em processamento. Com fila ou suspensão sem lease ativo, fica pendente. Uma vez resolvidos todos os trabalhos, o lote fica `completed` se houver página reconhecida, recuperada, de referência ou desconsiderada. Fica `failed` quando nenhuma dessas condições ocorre. O critério segue `refresh_batch_page_status` do legado fixado. Páginas inéditas de um trabalho definitivamente encerrado ficam como falha de execução e pendentes de recuperação. Uma releitura encerrada sem promoção devolve a página à pendência quando sua versão ainda coincide. As projeções e a RPC de conferência da SAT-04 conservam os critérios de publicação. A complementação reabre a conferência. A recuperação recalcula o resultado, inclusive em lote antes concluído ou sem página útil.

### R03 — Recuperação, releitura e origem

Uma releitura após desfazer a primeira recuperação pode preencher o mesmo formulário quando os oito votos continuam excluídos e as versões coincidem com a decisão de desfazer. A nova promoção avança as versões e conserva a trilha das decisões manuais e das tentativas. A releitura de recuperação ainda vigente mantém formulário, votos, autoria e transcrição e registra a tentativa automática. O estado da página e a publicação seguem a SAT-04. O ensaio do ledger verifica o nome de origem, a chave canônica, a imutabilidade do selo, a rejeição, a recuperação, o desfazer e a promoção do mesmo formulário.

### R04 — Corridas e limites da prova

[Ensaio de concorrência](../../../infra/local/sat05_r01_proof.py) · [Prova do ledger](../../../tests/integration/sat05-ledger.sql). O ensaio abre duas conexões TCP com logins, consumidores e sessões vinculadas distintos. A barreira consulta `pg_blocking_pids` antes de liberar o primeiro commit. A disputa de claim usa `SKIP LOCKED`. A disputa administrativa sintética entre o lock de papel e a alteração de atribuição registrou `40P01`. O PostgreSQL abortou uma transação, as duas foram revertidas e uma nova decisão foi aceita com a geração anterior intacta. Em caso de `40P01`, descarte a transação e repita a operação completa com estado e versões atuais. Confirmação e fechamento, cancelamento e promoção, revisão humana e releitura, revogação do consumidor e promoção, e revogação da origem e promoção são exercitados nas duas ordens. As sessões Auth e os recibos no ensaio de concorrência são fixtures de catálogo. A jornada de transporte independente passa por GoTrue, Kong, FastAPI, Storage e worker com bytes sintéticos.

### Homologação sintética no notebook

1. Confirme o checkout principal na branch da PR, o Vite em `http://127.0.0.1:5173`, o ledger incremental e as duas ACLs administrativas separadas. O perfil fica desabilitado ao terminar a validação.
2. Para a matriz automatizada, mantenha os serviços SAT-05 preparados no Compose local e habilite o runtime somente pelo próprio ensaio. Execute `python3 -B infra/local/sat05_r01_proof.py gaucha-gestao-local` na raiz. Ele controla os commits e remove as próprias fixtures.
3. Para aceite funcional, use a unidade e a pesquisa sintéticas de uma sessão Manager autorizada. Envie um PDF sintético com acentos no nome. Confira o nome sanitizado, a chave UUID, a repetição idempotente e o conflito genérico em nova operação. Verifique o original e a evidência conforme o roteiro de custódia acima.
4. Em lote com uma página reconhecida e uma rejeitada, confira a pendência e a justificativa de conferência. Recupere a rejeitada, registre uma revisão humana e confira a preservação na releitura. Em outra página rejeitada, salve, desfaça e autorize uma nova leitura. Compare formulário, versões e histórico.
5. Revogue e reconceda o grant de ingestão antes da próxima verificação da fila. Confira o trabalho suspenso, registre uma retomada explícita e confira o novo fence. Repita a verificação com logout para observar a continuidade do trabalho já aceito.
6. Desabilite o perfil, coloque os logins fixos em `NOLOGIN`, encerre as sessões técnicas do ensaio e exclua apenas as fixtures inventariadas. Registre a revisão do mantenedor na PR #150.

A capacidade segue dividida por teto. O maior arquivo sintético medido na custódia foi de 67.108.863 bytes. O maior multipart medido na jornada integrada teve 94.373.026 bytes, com nove PDFs. A pré-validação testou 1.000 páginas e a rejeição de 1.001, sem demonstrar o processamento OMR integral de 1.000 páginas. As corridas comprovam invariantes com duas conexões técnicas. Vazão sustentada, múltiplos uploads com OMR simultâneo e impacto prolongado nos outros módulos exigem ensaio de carga. Mantêm-se a inferência residual de existência por deduplicação e os limites de revogação de streams em curso. **PROD NO-GO.**

## SAT-06-R05

A [migration de ingresso](../../../supabase/migrations/20261218140000_sat06_ingress_metadata.sql) vincula o JSON canônico do cabeçalho `X-Sat-Metadata` (UTF-8 em Base64) à abertura. O corpo multipart continua limitado a 95.000.000 bytes. FastAPI verifica todos os ordinais e páginas reais antes do primeiro selo. O selo registra referências, e a confirmação grava `disposition=reference` antes do job. A promoção preserva tentativas e pula a publicação de votos dessas páginas. O recibo do titular inclui os metadados.

A [migration de exclusão](../../../supabase/migrations/20261218150000_sat06_research_deletion.sql) implementa [D-SAT-03](CONTRACT.md#exclusão-definitiva-da-pesquisa). Identity encaminha somente DELETE em lote na raiz dos dois buckets privados. RLS restringe `storage.object.delete_many` ao UUID, versão, bucket e chave inventariados, com sessão humana e autorização vigentes. No Storage file v1.72.1 fixado, a transação de remoção espera o backend apagar a versão e seu arquivo auxiliar. O encerramento consulta novamente o catálogo. Instâncias divergentes interrompem o fluxo.

Para indício de POST incompleto ou objeto esperado sem catálogo, esgote primeiro as remoções pela SPA. No DEV pessoal, em janela sem tráfego, o operador segue as [precauções da reconciliação](../audit/EXCLUSAO_DEFINITIVA.md#reconciliação-excepcional-no-dev-pessoal) e executa `python3 scripts/audit-delete/reconcile-local.py --research UUID_DA_PESQUISA`. Confira alvo e contagem antes de acrescentar `--apply`. Só as chaves congeladas são elegíveis. O manipulador nativo do Storage remove versões órfãs. A reinspeção sem resíduos libera a retomada pela SPA. Não há garantia sobre cópias externas nem sobre perda de catálogo sem indício.

## SAT-06-R07

A [migration incremental](../../../supabase/migrations/20261221175935_sat06_import_deletion.sql) reutiliza o inventário da R05, limitado às chaves próprias do alvo. A pesquisa admite uma limpeza por vez. A operação de lote inclui as reservas exclusivas de ingresso. A de PDF mantém o ingresso compartilhado e os demais ordinais. Nenhuma permissão nova de Storage é necessária.

Para reconciliação excepcional vale o procedimento R05 acima, com `--research` e o UUID da pesquisa. O inventário congelado determina quais chaves podem ser examinadas. A retomada ocorre na ação original do PDF ou lote. Os recibos concluídos ficam em `satisfaction_control.import_receipts` e são consultados por `sat06_import_state`. Em caso de falha, mantenha a barreira e corrija incrementalmente. Não reverta o schema com exclusões em curso.
