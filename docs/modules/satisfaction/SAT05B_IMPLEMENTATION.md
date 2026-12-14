# SAT-05B — Aceite, implementação e evidências

**14/12/2026 · Implementação parcial · DEV pessoal e CI descartável · PROD NO-GO**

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

O catálogo do DEV confirmou `EXECUTE` de `PUBLIC` em `pg_catalog.lo_create(oid)`, `pg_catalog.lo_creat(integer)` e `pg_catalog.lo_from_bytea(oid,bytea)`. Logins com `CONNECT` herdam esses privilégios, inclusive com `NOINHERIT`. As funções permitem criação de objetos grandes persistentes no PostgreSQL, fora dos contratos e das cotas do módulo. A busca por chamadas a essas funções no repositório não encontrou consumidores. A decisão sobre ajuste geral de ACL aguarda autorização própria. O perfil e os logins permanecem desabilitados.

As migrations candidatas registram a classificação técnica no Core, preservam o trigger `create_core_profile`, criam vínculos técnicos separados e registram o encerramento de sessões na transação Auth. O ledger de ingestão vincula abertura, selo, reserva global, comprovante de transferência, recibo, documento, página e trabalho. A reserva pendente e o documento aceito usam a mesma chave primária de `satisfaction.document_fingerprints`. A conclusão do upload do Storage v1.72.1 usa upsert interno após uma verificação de permissão revertida. A proteção de instância da candidata cobre somente os dois buckets SAT-05 e impede alteração do ID, versão e demais atributos imutáveis de um objeto existente. [Implementação da conclusão de upload](https://github.com/supabase/storage/blob/v1.72.1/src/storage/uploader.ts)

O login `satisfaction_transfer_login` possui uma concessão de `EXECUTE` em `satisfaction_transfer.authorize_transfer(uuid,uuid,text,text,text,uuid,uuid)`. A função exige a prova opaca da reserva ou tentativa, identidade e sessão correspondentes, geração atual, método e chave canônicos e vínculo vigente. A função registra os débitos e limita autorizações simultâneas por chave. A prova SQL valida apenas os estados no banco. O ingresso HTTP ainda precisa validar o JWT no GoTrue, confirmar a transação antes de abrir a transferência, conferir os streams e provar a restrição de rede.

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
| B1 — Identidade e isolamento | Confinamento do subprocesso exercitado. Classificação, vínculo persistente e revogação em migrations candidatas. Isolamento de rede, ACL efetiva com conexão real e operação de rotação pendentes. |
| B2 — Ingestão | Pré-validação do PDF local e transições SQL exercitadas. Rota HTTP, políticas por operação, releitura efetiva de bytes, integração do ingresso e reconciliação pendentes. |
| B3 — Fila e OMR | Leitura isolada de dois modelos, ledger de tentativas e contratos de aquisição, renovação, falha e planejamento de evidências. Orquestrador, promoção e provas de concorrência pendentes. |
| B4 — Domínio | Recuperação, fechamento concorrente, retomada e preservação histórica precisam dos contratos integrados e das provas de paridade. |
| B5 — Validação | Evidências do subprocesso nesta etapa. Matriz de segurança integrada, medição de capacidade e homologação da SAT-05B pendentes. |

## Evidências deste checkpoint

| Ensaio | Resultado observado |
| --- | --- |
| OMR fora do confinamento × OMR isolado | Resultado integral idêntico para dois modelos sintéticos, tanto na suíte com o motor incorporado quanto na comparação local com o legado no SHA fixado. PDF colorido de 10.341 bytes e monocromático de 10.281 bytes. Uma página de cada, com leitura isolada em 566 ms e 466 ms, respectivamente, na execução de comparação. |
| Subprocesso Linux | Os testes permitiram ler o PDF exato e negaram gravar sobre ele, ler um arquivo vizinho e criar sockets IPv4, IPv6 e Unix. Verificaram descritor e variável de ambiente sintéticos ausentes, criação de processo negada, limite de memória e de saída, término por limite de CPU, timeout de parede e JSON malformado. |
| Container descartável | Dez casos do executor passaram com Docker padrão, usuário 65532, raiz somente leitura, `cap_drop=ALL`, `no-new-privileges`, rede desabilitada e `/tmp` com `noexec`. O primeiro ensaio não carregou bibliotecas nativas devido à instalação do venv no tmpfs `noexec`. O segundo instalou os mesmos locks na imagem descartável e manteve o tmpfs `noexec`. |
| Pré-validação | O executor negou PDF truncado sem marcador final, entrada em texto e PDF com segunda página abaixo do limite dimensional. O maior PDF sintético comparado com o legado foi de 10.341 bytes. Os limites de 64 MiB, 1.000 páginas, cota por operação e desempenho perto do teto permanecem sem medição de capacidade. |
| Prova SQL transacional | Abertura idempotente com um único corpo, selo, reserva, conflito uniforme de hash, débito, imutabilidade do objeto sintético, recibo e confirmação de um trabalho com uma página passaram em transação revertida contra a baseline do DEV. A fixture de catálogo exclui o transporte de bytes desta prova. |

Os ensaios desta etapa usam arquivos temporários sintéticos. A remoção ocorre pelo fechamento do arquivo temporário do executor e pelo descarte do ambiente de teste. Nenhuma fixture PostgreSQL, conta, segredo, papel SQL ou objeto Storage foi criado. O checkout serve o Vite no notebook, com **homologação SAT-05B pendente**. A revisão efetiva deste diff é do agente. Não houve segunda revisão humana independente.
