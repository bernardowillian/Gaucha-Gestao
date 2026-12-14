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

## Decisão pendente sobre o ingresso privado

R04 exige que o ingresso confirme no PostgreSQL o débito de cada tentativa de transferência **antes** de falar com o Storage, inclusive em caso de falha posterior. As autoridades listadas para SQL permitem ao login de ingestão apenas selo e recibo. O login de consumidor possui os cinco contratos da fila. A rota humana e seu JWT cobrem apenas as operações humanas. A exceção técnica de Storage é restrita à política por operação e objeto. O predicado de RLS participa da transação do Storage e, portanto, a própria autorização de RLS não oferece um commit separado para contabilizar uma transferência que falhou.

A decisão solicitada é um login exclusivo do ingresso, com `EXECUTE` restrito a uma função privada que valida o vínculo e consome um débito por método e chave. Qualquer concessão dessa autoridade depende de aceite específico. A cota mantém a exigência de até três POST e três GET por chave e operação ou tentativa. [Fronteira e cotas aprovadas](https://github.com/bernardowillian/Gaucha-Gestao/blob/4ca05ba4c195d92f18aa7ec1216355efba91c417/docs/modules/satisfaction/SAT05A_SECURITY_PROPOSAL.md#L68-L92)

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
| B1 — Identidade e isolamento | Confinamento do subprocesso exercitado. Provisionamento, vínculos, revogação, topologia entre containers e ingresso privado pendentes. |
| B2 — Ingestão | Pré-validação do PDF local exercitada. Contratos humanos, selos, recibos, Storage, deduplicação e reconciliação pendentes. |
| B3 — Fila e OMR | Leitura OMR isolada exercitada com dois modelos sintéticos. Fila PostgreSQL, lease, fencing, evidências PNG e promoção pendentes. |
| B4 — Domínio | Recuperação, fechamento concorrente, retomada e preservação histórica precisam dos contratos integrados e das provas de paridade. |
| B5 — Validação | Evidências do subprocesso nesta etapa. Matriz de segurança integrada, medição de capacidade e homologação da SAT-05B pendentes. |

## Evidências deste checkpoint

| Ensaio | Resultado observado |
| --- | --- |
| OMR fora do confinamento × OMR isolado | Resultado integral idêntico para dois modelos sintéticos, tanto na suíte com o motor incorporado quanto na comparação local com o legado no SHA fixado. PDF colorido de 10.341 bytes e monocromático de 10.281 bytes. Uma página de cada, com leitura isolada em 566 ms e 466 ms, respectivamente, na execução de comparação. |
| Subprocesso Linux | Os testes permitiram ler o PDF exato e negaram gravar sobre ele, ler um arquivo vizinho e criar sockets IPv4, IPv6 e Unix. Verificaram descritor e variável de ambiente sintéticos ausentes, criação de processo negada, limite de memória e de saída, término por limite de CPU, timeout de parede e JSON malformado. |
| Container descartável | Dez casos do executor passaram com Docker padrão, usuário 65532, raiz somente leitura, `cap_drop=ALL`, `no-new-privileges`, rede desabilitada e `/tmp` com `noexec`. O primeiro ensaio não carregou bibliotecas nativas devido à instalação do venv no tmpfs `noexec`. O segundo instalou os mesmos locks na imagem descartável e manteve o tmpfs `noexec`. |
| Pré-validação | O executor negou PDF truncado sem marcador final, entrada em texto e PDF com segunda página abaixo do limite dimensional. O maior PDF sintético comparado com o legado foi de 10.341 bytes. Os limites de 64 MiB, 1.000 páginas, cota por operação e desempenho perto do teto permanecem sem medição de capacidade. |

Os ensaios desta etapa usam arquivos temporários sintéticos. A remoção ocorre pelo fechamento do arquivo temporário do executor e pelo descarte do ambiente de teste. Nenhuma fixture PostgreSQL, conta, segredo, papel SQL ou objeto Storage foi criado. O checkout serve o Vite no notebook, com **homologação SAT-05B pendente**. A revisão efetiva deste diff é do agente. Não houve segunda revisão humana independente.
