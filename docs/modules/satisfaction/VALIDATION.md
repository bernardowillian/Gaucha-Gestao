# Pesquisa de Satisfação — validação SAT-02 a SAT-06

**Ambiente autorizado.** Ubuntu nativo, checkout principal `/hd/projetos-empresa/Gaucha-Gestao`, projeto `gaucha-gestao-local`, PostgreSQL 17 e perfil Identity GG-05B ativo. API FastAPI em `http://127.0.0.1:8012` durante o ensaio. Vite e os demais módulos têm o runtime habitual. O CLI de prova reutiliza GoTrue, Kong, Identity, PostgREST e Storage. A aplicação legada na porta 8000 permanece separada.

## Repetir a homologação sintética

1. Confira a branch e o SHA informados na PR. Verifique as migrations `20261211160000` e `20261211160100` no ledger local e o container Identity saudável. O responsável pela preparação aplica o ledger incremental e reconstrói apenas Identity no DEV com o diff aprovado. O ensaio recusa outros destinos.
2. Execute os comandos abaixo a partir da raiz. Deixe a porta 8012 livre. A suíte cria duas unidades e perfis sintéticos com senhas efêmeras, autentica pelo ingresso corporativo, inicia a API e verifica casos positivos e negativos. Credenciais e tokens permanecem em memória.
3. Ao terminar, a suíte encerra o FastAPI e confirma a remoção de contas, pesquisas, unidades, trilha e bytes das fixtures. Se a limpeza falhar, a mensagem identifica a etapa e o ensaio fica incompleto.

```bash
sat02_venv="$(mktemp -d /tmp/gg-sat02-venv.XXXXXX)"
python3.14 -m venv "$sat02_venv"
"$sat02_venv/bin/python" -m pip install --require-hashes --only-binary=:all: -r apps/satisfaction/requirements.txt
"$sat02_venv/bin/python" -B -m unittest discover -s apps/satisfaction
SAT02_PYTHON="$sat02_venv/bin/python" node tests/integration/sat02.mjs gaucha-gestao-local
```

Para inspecionar a saúde local após o ensaio, mantenha o processo abaixo em primeiro plano. A saúde indica disponibilidade do FastAPI. As rotas protegidas exigem as credenciais efêmeras criadas durante a suíte. Encerre com `Ctrl+C`.

```bash
"$sat02_venv/bin/python" -B -m uvicorn main:app --app-dir apps/satisfaction --host 127.0.0.1 --port 8012 --no-access-log
```

## Matriz de aceite

| Brief | Prova |
| --- | --- |
| 1, 3–10 | JWT adulterado, sessão sem admissão e de troca, perfil inativo, logout, mudança de geração e revogação no mesmo JWT. O PATCH rejeita autoria do chamador e registra `auth.uid()`. |
| 2 | JWT expirado e assinado pela chave efêmera do executor descartável, apenas na CI. |
| 11–25 | Manager, Viewer, escopo global, perfil sem papel e setorial, dupla atribuição, administrador sem grant e com concessão explícita. Leitura, comentário, listagem, contagem, IDs inválidos e tentativa de mutação direta. |
| 26–33 | ACLs, proprietário, RLS, FK, versão, dois escritores, revogação durante espera de locks e sequência de requisições com titulares alternados. FastAPI usa HTTP e o pool do PostgREST. Pool SQL Python fica fora deste desenho. |
| 34–40 | PDF por Manager e Viewer no escopo; acessos cruzado, anônimo, direto indevido, caminho alterado, logout e admissão restrita. Verificar também a fronteira RLS na API interna por usuário. |
| 41–45 | Consulta de Comunicados com FastAPI parado, regressões da plataforma e de Identity/Storage, composição do catálogo sem concessões automáticas, legado e ambientes persistentes fora da intervenção. |

A FK da prova para `core.units` também integra a inspeção de dependências da limpeza de fixtures de Vendas. A rotina mantém o bloqueio quando houver vínculo com Satisfação.

## Evidência local de 11/12/2026

O ensaio do código `e44556b3fbc5845a6abf3d039ea295749cf77c99` passou em Ubuntu, no Compose pessoal com PostgreSQL 17.6 e Identity estrito, com 60 entradas no ledger. Manager e Viewer leram os mesmos bytes privados da unidade autorizada. Foram negados acesso cruzado, acesso público, operações diretas indevidas e novas leituras após revogação. Entre duas escritas concorrentes, uma registrou a autoria verificada no banco e a outra recebeu conflito. As esperas transacionais também foram controladas para confirmar bloqueio após revogar um grant e após mudar a geração. Ao fim, a verificação encontrou zero registros e zero objetos da prova.

As regressões locais de GG-05B, GG-11, VEN-05B, AP-02 e AP-03 passaram. A validação de documentação conferiu 55 diagramas e zero erros ou avisos. O build web reportou o aviso de chunk acima de 500 kB. O percurso humano permanece pendente. A prova de JWT expirado usa a configuração descartável da CI.

A CI identificou dois requisitos de compatibilidade. O smoke de infraestrutura passou a verificar também o bucket SAT-02. A migration candidata passou a reconhecer um papel de execução seguro que já exista no cluster quando os testes instalam o schema em outro banco. A guarda foi verificada no PostgreSQL do DEV e o ledger local das duas migrations permaneceu aplicado.

Arquitetura, privilégios e escopo de execução estão no [contrato SAT-02](CONTRACT.md). A PR registra o SHA ensaiado, os resultados de CI, as limitações e o estado da homologação humana.

O mantenedor homologou e aceitou o HEAD `256db126306b443de3a2bade771de3c1c854939d`, integrado em `ee46a8d880eeb767f7d7ec990580e8bf5a537917`. O aceite registra 9/9 jobs no HEAD, revisão técnica do ChatGPT e ausência de segunda revisão humana ou review formal. Os workflows pós-merge passaram após uma segunda execução de infraestrutura no mesmo SHA. [Aceite SAT-02](https://github.com/bernardowillian/Gaucha-Gestao/pull/145#issuecomment-7622795067) · [Evidências da baseline](SAT03_INCORPORATION.md#baselines)

## SAT-03 — ensaios sintéticos e dependências

Python 3.14 e instalação apenas por wheels com hashes. `requirements.txt` mantém o ambiente da API SAT-02. `requirements-sat03.txt` acrescenta NumPy, OpenCV headless e PDFium nas versões da origem, além de Pytest e Ruff. O ambiente da API pode ser instalado apenas com seu lock. O uso desses pacotes no runtime do worker fica para SAT-05. A extração estatística reaproveita Pydantic já instalado com FastAPI. Pillow, SQLAlchemy, Alembic e bibliotecas do transporte multipart ficam no legado ou nas fases de adaptação correspondentes.

```bash
# A partir de apps/satisfaction, em Ubuntu
sat03_tmp="$(mktemp -d /tmp/gg-sat03-verificacao.XXXXXX)"
python3.14 -m venv "$sat03_tmp/testes" "$sat03_tmp/auditoria"
sat03_python="$sat03_tmp/testes/bin/python"
"$sat03_python" -m pip install --require-hashes --only-binary=:all: -r requirements.txt -r requirements-sat03.txt
"$sat03_python" -m pip check
"$sat03_python" -B -m unittest discover
"$sat03_python" -B -m ruff check satisfaction_domain tests
"$sat03_python" -B -m ruff format --check satisfaction_domain tests
"$sat03_python" -B -m pytest -W error
"$sat03_tmp/auditoria/bin/python" -m pip install --require-hashes --only-binary=:all: -r requirements-audit.txt
"$sat03_tmp/auditoria/bin/python" -m pip check
sat03_audit="$sat03_tmp/auditoria/bin/pip-audit"
"$sat03_audit" --strict --require-hashes -r requirements.txt -r requirements-sat03.txt
"$sat03_audit" --strict --require-hashes -r requirements-audit.txt
```

Para atualizar os locks, usar `uv 0.13.10` e executar `uv pip compile --python-version 3.14 --only-binary :all: --generate-hashes --no-header <arquivo.in> -o <arquivo.txt>` a partir de `apps/satisfaction`. `pip check` confere a compatibilidade das versões instaladas. `pip-audit` consulta o serviço de advisories PyPI e falha em achados ou erros de auditoria. O escopo não abrange componentes nativos embarcados, imagens de container e pacotes do sistema operacional.

| Suíte | Origem | SAT-03 |
| --- | --- | --- |
| Pytest | 154 na CI do legado. 94 locais nos três arquivos selecionados. | 90 transportados, com adaptação de imports e extração de testes. Quatro dos 94 ficaram no legado: dois do laboratório OMR e dois do painel HTTP/SQLite. Os outros 60 da suíte de origem exercitam operações e infraestrutura SQLite/HTTP fora do recorte. Cinco novos casos aferem equivalência de PDFs e limites, executados também sobre a baseline. |
| Vitest | 16 em três arquivos na CI do legado. | 16 transportados com adaptação de imports. Testam distribuição, visualização, formato e faixas em módulos puros da SPA. |
| Playwright | 44 cenários em dois navegadores. Ubuntu aprovado. Windows com 43 aprovados e uma falha. | 44 cenários adiados. Dependem das jornadas e do servidor legados. A integração Elo e a interface corporativa serão verificadas em SAT-06. |

A suíte PDF seleciona explicitamente `omr-2.5.0-hibrido-rc.2` em subprocesso. Os testes OMR de origem também cobrem a seleção de motor, o modelo cromático e o monocromático, rotações, geometrias incompletas, marcas múltiplas e a ausência de respostas. A suíte sintética verifica equivalência dos casos transportados. Cobertura automática, precisão estatística e completude após revisão humana exigem métricas e homologação próprias.

### Exclusão de lote no Chromium do Windows

O cenário `e2e/import-management.spec.ts:9` chegou ao clique em **Excluir lote definitivamente**, depois de transferir um PDF para outro lote, excluí-lo e ver o lote vazio. A linha 71 aguardava o texto exato `Lote excluído.` e encontrou zero elementos até o timeout global de 75 segundos, durante a espera de 5 segundos da asserção. As duas consultas posteriores, que checariam a lista de lotes e a contagem de formulários, ficaram sem execução. A CI não publicou o estado HTTP da exclusão, o conteúdo do modal após a falha nem trace do navegador.

O código pode emitir a confirmação se o DELETE responder com sucesso ou se a consulta de status confirmar operação concluída. Também pode permanecer no modal por falha de comunicação ou limpeza pendente. O log é compatível com atraso de execução, perda da notificação ou falha funcional. O mesmo cenário aprovado no Ubuntu delimita a diferença observada e não permite classificar o resultado no Windows como intermitência confirmada. Em ensaio futuro do legado, capturar trace, resposta do DELETE, resposta de status, estado do modal e efeitos na lista e nos agregados com dados sintéticos. O fluxo permanece pendente no Windows. [CI do legado](https://github.com/bernardowillian/gaucha-satisfacao/actions/runs/48349378493/job/148465350101)


## SAT-04 — PostgreSQL, autorização e paridade

A baseline corporativa `a36fe355ef10bbf84e88dc2ac5e5a895a1500c5d` concluiu 10/10 jobs pós-merge. O checkout oficial do legado e sua `main` remota coincidiram em `aee5f9b6327fde3ce31e20475e704ff42d9de9f0`. [Fundação](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/48850998502) · [Infraestrutura](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/48850998714)

As migrations `20261211192648`, `20261211192651` e `20261211194944` levam o DEV pessoal de 60 a 63 entradas, em PostgreSQL 17.6, com Identity estrito. A suite SAT-04 obteve JWTs no GoTrue pelo ingresso local, identificou autoria no PostgreSQL e confirmou a remoção dos alvos sintéticos. [Modelo e procedimento](SAT04_POSTGRESQL.md#rpcs-e-homologação-assistida) · [Teste integrado](../../../tests/integration/sat04.mjs)

### Autorização, integridade e concorrência

| Verificação | Resultado observado no DEV |
| --- | --- |
| Duas unidades, escopos unitário e global, administrador sem/e com concessão explícita, dupla atribuição, perfil inativo, apenas setor e sem papel | Leitura filtrada e mutações restritas às capacidades vigentes. Viewer recebeu HTTP 403 ao criar, corrigir voto, revisar comentário e finalizar lote. |
| JWT adulterado, finalidade de troca de credencial, sessão sem admissão, logout, mudança de geração e grant revogado durante lock | Operações negadas. Versões e autoria permaneceram coerentes entre titulares concorrentes. |
| Privilégios efetivos e proprietário | Onze RPCs com `search_path` vazio, `EXECUTE` para authenticated e papel de execução sem login ou bypass. Tabelas com RLS, sem acesso direto de anon, authenticated ou service_role. |
| Unicidade, vínculos, estado e oito indicadores | Conflito de nome equivalente, FKs cruzadas negadas, duplicação de origem e indicador rejeitada. Inserção incompleta ou com opção/comentário inválido deixou zero formulários parciais. |
| Locks e concorrência | Números 1 e 2 em reservas que esperam no mesmo lock. Em duas correções com a mesma versão, uma ocorreu e a outra recebeu 409. Conclusão que obteve o lock primeiro impediu a nova entrada. |
| Recuperação e comentários | Resgate usou o mesmo UUID e preservou tentativa, regra, marcas e evento. Desfazer, rescan, desconsiderar e restaurar foram simulados por fixture. Leituras posteriores preservaram a decisão humana. Uma revisão digitalizada reabriu a conferência do lote e preservou a finalização anterior no histórico. Coletânea usou a primeira transcrição para ordenação e o texto vigente. |

### Resultado dos recortes sintéticos

A comparação chamou consultas do próprio legado com o SQLite temporário no Alembic 0013 e as RPCs no PostgreSQL. O mesmo agregador incorporado calculou o índice, com zero divergência nos seis recortes comparados. A suíte da CI compara os mesmos resultados esperados com o PostgreSQL. A comparação executável com o checkout privado do legado permanece disponível pelo procedimento local. [Comparador](../../../tests/integration/sat04-parity.py)

| Recorte | Pesquisas | Formulários publicados | Válidos | Branco | Pendente | Inválido | Excluído | Satisfação | Comentários registrados/pendentes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Unidade + pesquisa + competência | 1 | 3 | 3 | 17 | 1 | 1 | 2 | 100/3% | 1/1 |
| Pesquisa + manuais | 1 | 1 | 1 | 7 | 0 | 0 | 0 | 0% | 1/0 |
| Lote concluído | 1 | 2 | 2 | 10 | 1 | 1 | 2 | 50% | 0/1 |
| Outra unidade com voto não favorável | 1 | 1 | 1 | 7 | 0 | 0 | 0 | 0% | 0/0 |
| Pesquisa vazia | 1 | 0 | 0 | 0 | 0 | 0 | 0 | nulo | 0/0 |
| Recorte completo, indicador `pratos_dia` | 1 | 3 | 2 | 1 | 0 | 0 | 0 | 50% | 1/1 |

No recorte completo, a pendência é `100/24%`, um formulário publicado foi recuperado e a distribuição dos votos válidos na ordem do catálogo foi `[1, 0, 1, 1, 0]`. Quatro formulários da mesma pesquisa ficaram fora dos agregados por folha de referência, desconsideração, ausência de reconhecimento e lote em processamento. A comparação também conferiu contagens de lotes, incompletude, conferência, recuperação, textos e resultados dos oito indicadores.

A exceção legada de lote sem data de criação e sem página foi confirmada no SQLite e permanece pendente de contrato SAT-07. O histórico registra autor desconhecido por proveniência, quando aplicável à transferência futura. A SAT-04 grava as operações humanas com o titular ativo. Os testes e limites pendentes da SAT-03 seguem registrados nesta página.


### SAT-04-R01 · Autoria da criação manual

O achado da revisão de `1adb415312dd53c87c4b6ecbbf4c581c68eb6b1d` foi reproduzido no notebook antes da correção. Com o ledger em 63, a RPC criou um formulário sintético sem comentário e o detalhe retornou oito respostas e históricos vazios. A inspeção encontrou apenas a verificação diferida das respostas e os controles de entrada em `satisfaction.forms`. A consulta à trilha Core pelo UUID do formulário e pelo campo `form_id` em metadados, e a consulta a `satisfaction.research_events.details`, retornaram zero registros vinculados. Após a limpeza, pesquisas, formulários, respostas, lotes e eventos da SAT-04 estavam vazios.

A [migration incremental](../../../supabase/migrations/20261211202249_sat04_manual_form_author.sql) acrescenta a coluna de autoria e a expõe no detalhe sob a RLS existente. O ledger do notebook passa de 63 a 64. A aplicação valida a ausência de formulários manuais anteriores sem autor por meio da restrição do banco. Autoria desconhecida exige tratamento explícito de proveniência, sem preenchimento retroativo nesta candidata.

A suíte confirma que a criação sem comentário registra o titular e oito indicadores, inclusive quando o cabeçalho informa outro UUID. Parâmetros indevidos, Viewer e escrita fora da unidade são recusados. Uma opção inválida deixa zero formulários, respostas e revisões da tentativa. Outro Manager corrige uma resposta com autoria separada. O detalhe mantém o autor original após inativar seu perfil. A criação com comentário registra os dois papéis de autoria, e o detalhe digitalizado retorna autoria de criação humana nula. [Contrato de autoria](SAT04_POSTGRESQL.md#autoria-da-criação-manual) · [Prova integrada](../../../tests/integration/sat04.mjs)

No fluxo real do legado, esvaziar o lote por remoção do último documento produz `is_empty=true` com status `failed`. A fila de importações deixa de contá-lo, mas a validação de incompletude ainda exige confirmação ao concluir a pesquisa. O PostgreSQL e o SQLite temporário reproduziram esse resultado. Um lote sintético `completed` e vazio sem divergência de folhas seria tratado de forma distinta, pois a SAT-04 considera a conferência pendente nesse estado. A fase de gestão de lotes deve verificar a transição canônica de esvaziamento antes de admitir outras combinações de estado. [Procedimento assistido](SAT04_POSTGRESQL.md#rpcs-e-homologação-assistida)

## SAT-06 na SPA

A SAT-06 verifica autorização e projeções no backend real, regras de apresentação e jornada Chromium contra Compose com GG-05B, ingresso privado e worker SAT-05. A homologação humana e a CI candidata têm registros próprios. [Roteiro, limites e evidências SAT-06](SAT06_NATIVE_FRONTEND.md)

## SAT-06-R04 · Carregamento e autorização

18/12/2026 · DEV pessoal `gaucha-gestao-local`, Vite aquecido, Chromium 1366×900. Referência fornecida em `4623a56`. A repetição usou uma conta sintética temporária com apenas Platform Administrator, removida após a medição, e uma sessão compartilhada entre os contextos novos e seus reloads. A sessão original do diagnóstico não foi reutilizada. Mesmas sete unidades, sete pesquisas, 18 formulários e 144 respostas. O tempo termina no primeiro quadro com indicadores e cards. Os percentis são descritivos da amostra local, sem extrapolação para produção.

A [suíte SAT-04](../../../tests/integration/sat04.mjs) passou antes e depois. Em transação revertida, a comparação das chaves visíveis pelo executor nas cinco tabelas encontrou zero diferenças entre 11 contextos, três com formulários visíveis. O ensaio inicial sem a reescrita das políticas levou 616 ms com o mesmo ajuste local do plano. A [justificativa de equivalência](SAT06_NATIVE_FRONTEND.md#sat-06-r04--visão-geral) depende da política de pesquisas e do isolamento do executor.

O oráculo compara a linha inteira com metadados, dashboard, lotes e páginas de cada pesquisa sintética. Passaram casos com unidade inativa, pesquisa vazia, aberta e concluída, manual e digitalizada, recuperação desfeita e restaurada, descarte, divergências de lote, votos e comentários antes e depois das revisões, inclusive zero válidos. Os filtros por unidade, revogação, logout, perfil inativo, setor, ausência de papel, sessão temporária ou sem admissão e administrador global sem Manager em duas unidades passaram. A [identidade técnica SAT-05](../../../tests/integration/sat05-identity.mjs) recebeu 403. A prova local de ledger SAT-05 foi revertida ao exigir NOLOGIN dos papéis de transferência e ingestão ativos na homologação. A CI descartável é a referência para essa pré-condição.

| Indicador | Antes | Depois, mediana / p95 observado / máximo |
|---|---|---|
| Frio, 30 contextos novos | 4,55–5,66 s | 790 / 1.039 / 1.121 ms |
| Quente, 30 reloads | 5,20–5,27 s | 629 / 719 / 784 ms |
| RPCs totais / do módulo | 48 / 44 | 5 / 2 em todas as cargas |
| Dashboard individual / lotes / páginas na entrada | 14 / 10 / 10 | 0 / 0 / 0 |
| Corpos das respostas RPC | ~42,5 KB | ~10,2 KB |
| RPC principal, frio / quente | dashboard concorrente ~1,45–1,55 s | 142 / 180 / 220 ms e 138 / 170 / 207 ms |
| SQL com buffers | 860 ms e 59.117 hits para um dashboard | 94 / 116 / 150 ms para sete pesquisas, 5.429 hits em 49 de 50 execuções e 7.681 na primeira |

O teste usou `EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM public.sat06_overview()` sob `authenticated` com sessão de aplicação. A mediana SQL atende 100 ms, o p95 excede o alvo. O reload excede a meta de 500 ms. FCP mediano de 250/130 ms e maior tarefa de 165 ms. Foco junto com visibilidade e o ciclo de 15 s produziram, cada um, uma leitura de unidades e uma de indicadores. O [teste React](../../../tests/satisfaction-live.test.tsx) cobre StrictMode, escrita concorrente e erro.

Com 101 pesquisas sintéticas adicionais sem formulários, a integração recuperou 100 + 1 UUIDs sem perda nem repetição. Uma execução isolada da primeira página em transação revertida levou 823 ms e 34.395 hits. A autorização por pesquisa ainda pesa com crescimento. Não houve ensaio pesado ou prova de capacidade para 500–1.000 pesquisas. O DEV retornou às sete pesquisas. Sem novos índices, cache persistente, mudança visual ou ampliação de autoridade. Revisão pelo agente, sem segunda revisão independente. O aceite visual de `1d088c5` permanece parcial. PROD NO-GO.

Em 18/12/2026 o mantenedor registrou percepção favorável do desempenho percebido da R04, restrita a esse aspecto; não é aprovação de segurança, homologação integral ou aceite de merge.

## Ajustes de interface pós-R04 · 18/12/2026

Validação local no checkout `/hd/projetos-empresa/Gaucha-Gestao`, branch `codex/sat-06-native-frontend`, Vite ativo em `http://127.0.0.1:5173/satisfaction` (HTTP 200) e módulos alterados servidos com HTTP 200. Foram executados:

- `npm run typecheck` — sem erros.
- `npm run lint` — sem erros.
- `npm run verify:docs` — 0 erros e 0 avisos; inventário e links validados.
- `git diff --check` — sem erros de whitespace.
- Vitest focado: `tests/satisfaction-pendingCenter.test.tsx` (7 testes de abertura/fechamento, clique externo, teclado, limpeza de ouvintes e Shadow DOM), `tests/satisfaction-colors.test.tsx` (5 testes de tons, `42,9%`, ausência de votos, título e paleta localizada) e `tests/satisfaction-indicatorTone.test.ts`, `satisfaction-legacy`, `satisfaction-native`, `satisfaction-queues` e `satisfaction-live` — **7 arquivos, 35 testes aprovados**.

Não executados nesta rodada: suíte completa, build/verify:build, npm audit, jornadas Chromium/Playwright contra o backend e integrações hospedadas; delegados à CI descartável da PR. O ensaio local não comprova RLS nem substitui a homologação visual/funcional do mantenedor. **PROD NO-GO.**

## SAT-06-R05

Em 18/12/2026, no DEV pessoal, a prova SQL revertida exercitou abertura ativa, divergência de metadados, frase incorreta, prévia obsoleta, tentativa de escrita após congelamento, finalização prematura, isolamento, auditoria e repetição. O [ledger](../../../tests/integration/sat05-ledger.sql) integra a suíte hospedada.

No HTTP local, o Manager enviou PDFs sintéticos com 96 folhas esperadas e nome “Lote Único”, repetiu a intenção, tentou alterá-la, complementou o lote e conferiu o recibo. Viewer e outra unidade receberam negativas. O ensaio confirmou duplicidade, remoção física, reimportação e recibo independente. Com o worker ativo, o OMR preservou as referências sem formulário. O [percurso Chromium](../../../tests/integration/sat06-browser.mjs) interrompeu a remoção, recarregou a página, retomou e conferiu o resultado. A prova local usou Manager. A variante com Platform Administrator é da CI.

Permanecem pendentes a homologação do mantenedor e a prova de órfãos físicos em caso de falha excepcional do backend. Sem segunda revisão humana registrada. Não há aceite para dados reais, SAT-07, merge ou implantação.

Na disputa real com o worker, a primeira tentativa de prévia coincidiu com um lease que precisou expirar. A [correção de concorrência](../../../supabase/migrations/20261218160000_sat06_preview_concurrency.sql) restringe o lock exclusivo à confirmação. O [tratamento de conflito](../../../supabase/migrations/20261218161000_sat06_delete_conflict.sql) traduz a disputa de linha em HTTP 409. O novo ensaio confirmou negação durante escrita e lease ativos, conclusão do OMR, bloqueio de novo ingresso após confirmação e remoção física de dez objetos sintéticos. A [prova com duas conexões](../../../infra/local/sat05_r01_proof.py) mantém a prévia aberta durante a aquisição do lease.

## SAT-06-R06-B

Em 21/12/2026, o mantenedor [aprovou 20/20 critérios](https://github.com/bernardowillian/Gaucha-Gestao/issues/154#issuecomment-7915152264) em `a1527d9`. A confirmação dos filtros completou o aceite. A [CI funcional](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/50816819821) incluiu a falha injetada na última escrita, rollback, negativas de autorização e repetição.

- **DEV pessoal.** Ledger até `20261221121000`. Em `core.units`, o gatilho `record_change` estava habilitado (`O`). Uma inclusão sintética gerou exatamente um evento `insert`. Após rollback, zero unidades e eventos da prova. A busca pelos três UUIDs conhecidos do incidente (conta, unidade e pesquisa) em 65 relações não encontrou resíduos. A verificação de 91 FKs de Core, identidade, Satisfação e referências aos alvos não encontrou órfãos.
- **Configuração.** Uma linha em `satisfaction_control.settings`, com `enabled=true` e `runtime_enabled()=true`. Não há gatilho de histórico na tabela nem leitura anterior documentada. O valor pré-incidente permanece desconhecido. Nenhuma restauração ou escrita nessa configuração no DEV.
- **Hebrom.** Consulta agregada após a homologação encontrou dez documentos, 96 páginas, 89 reconhecidas e sete com geometria original preservada, recuperadas com decisão `save` na versão 1. Há 96 formulários com oito respostas cada. A conferência comprova coerência com a contagem anterior e as decisões humanas, sem comparação byte a byte. Nenhuma escrita no lote.
- **Concorrência.** PostgreSQL temporário sem TCP, migrations do projeto, contratos mínimos de Auth e Storage e fixture de `tests/integration/sat05-ledger.sql`. Dois gestores sintéticos da mesma unidade, com sessões distintas, disputaram a mesma página após salvar e desfazer (versão 2), com chaves e textos diferentes. A primeira transação manteve a versão 3 sem commit. A segunda aguardou a primeira, confirmado por `pg_blocking_pids` e espera `Lock`. Após commit, a segunda recebeu `PT409`. Repetir a vencedora retornou 3. A leitura final mostrou uma decisão nova, um formulário da página, oito respostas na versão 3 (sete melhores votos e um branco), uma nova revisão de comentário vencedora e nenhuma escrita concorrente. Painel com dois formulários, uma recuperação e um comentário. Instância removida. Prova SQL direta, sem disputa em dois navegadores.
- **Revisão.** Outro agente revisou estaticamente `7b18c81..a1527d9` quanto a autorização, bloqueios, versões, atomicidade, projeções e interface, sem achado bloqueante. Sem segunda revisão humana ou aprovação formal. PR #151 Draft e #152 aberta. Sem merge, deploy ou SAT-07. PROD NO-GO.

## SAT-06-R07

Em 21/12/2026, a fixture sintética transacional de `tests/integration/sat05-ledger.sql` cobriu referência, frase incorreta, prévia obsoleta, bloqueio de escrita e exclusão cruzada, ausência sem prova física, recibo, auditoria, repetição, lote vazio e preservação de manual. A fixture simula somente na transação revertida o registro de verificação do operador. A jornada de Storage real está em `tests/integration/sat06-browser.mjs` na CI hospedada.

A prova independente `bash tests/integration/sat06-orphan.sh` executou o reconciliador da R05 na imagem fixada v1.72.1 com rede desativada e volume temporário em memória. Encontrou uma versão sintética sem catálogo, preservou-a na consulta, removeu-a na aplicação e confirmou zero na repetição. O controle externo permaneceu intacto. Esse ensaio cobre o manipulador físico. Não injeta falha no volume pessoal nem testa a gravação de `verified_at` pelo invólucro Python no Compose persistente.

## Fechamento da SAT-06

Em 21/12/2026, o mantenedor homologou integralmente a candidata funcional `bc1a82f51ba547867bd14d813bb114abb877546b`. Os estados pendentes nos checkpoints anteriores são históricos. A [matriz](SAT06_PARIDADE.md#escopo-homologado) delimita os adiamentos.

| Rodada | Aceite e evidência |
| --- | --- |
| R01–R03 | Recuo seguro, autoridade global e incorporação da interface original após reprovações. O [aceite consolidado](https://github.com/bernardowillian/Gaucha-Gestao/issues/152#issuecomment-7921485775) cobre também as 16 jornadas complementares, demonstração e telas menores. |
| R04 e ajustes | Paridade e negativas de escopo na visão geral, quatro refinamentos aceitos em 18/12. |
| R05 | Em `ffca44a`, retirada da edição de unidade, edição de pesquisa restaurada, ingresso com metadados e exclusão de pesquisa aceitos. Ver ensaios de lease, retomada e reimportação acima. |
| R06-A/B | [Processamento](SAT06_NATIVE_FRONTEND.md#sat-06-r06-a--tempo-de-processamento-dos-formulários) aceito e [recuperação 20/20](https://github.com/bernardowillian/Gaucha-Gestao/issues/154#issuecomment-7915152264), com rollback e disputa entre gestores. Demora relatada em telas de revisão permanece sem nova medição. |
| R07 | 16 critérios aceitos na [#155](https://github.com/bernardowillian/Gaucha-Gestao/issues/155#issuecomment-7922552233) e [#152](https://github.com/bernardowillian/Gaucha-Gestao/issues/152#issuecomment-7922553191). [Fundação](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/50865719481) e [infraestrutura](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/50865719517) verdes no SHA funcional. |

### Revisão e DEV pessoal

Revisão dirigida do diff contra `origin/main` e segunda leitura estática por agente independente, sem bloqueante identificado. A confirmação revalida sessão humana e gestão na unidade, serializa pela pesquisa e rejeita versão obsoleta. A finalização exige ausência no catálogo e prova adicional quando indicada. Foram revistos inventário, RLS, reservas, vínculos entre alvos, recibos, recálculo e versões da recuperação. A CI funcional cobriu Viewer, outra unidade, revogação, ingresso, lease, falha parcial e retomada. Sem segunda revisão humana ou aprovação formal de merge.

Conferência somente leitura em `gaucha-gestao-local`. Ledger coincidente até `20261221175935`, quatro serviços SAT ativos e localhost HTTP 200. Duas unidades da fixture com 13 pesquisas, dois consumidores habilitados com sessões Auth vinculadas e sem revogação, 71 jobs concluídos, nenhuma operação aberta ou exclusão pendente. Todos os 559 formulários presentes tinham oito respostas. Fixtures, serviços e dados preservados durante a conferência.

A fotografia da R06-B antecede a homologação R07. Na mesma pesquisa ainda existente, os recibos de dois PDFs e do lote restante somam 10 documentos, 96 páginas e 96 formulários. O estado atual sem lotes é coerente com essas remoções registradas. O recibo anterior de pesquisa completa corresponde a outro alvo. Conferência agregada, sem comparação de bytes ou atribuição de autoria.

### Limites operacionais

- A [prova isolada](https://github.com/bernardowillian/Gaucha-Gestao/issues/152#issuecomment-7922068531) e o SQL revertido não demonstram o ciclo completo do invólucro Python no volume pessoal. Inventário e gravação de `verified_at` são etapas separadas por pesquisa. Usar um operador por pesquisa até finalizar, sem concorrência ou troca de alvo. Em dúvida, manter o congelamento e reconferir o inventário.
- Timer `gg-sat05.timer` ativo e `Linger=yes` comprovam configuração. A retomada após recarga não demonstra boot físico, renovação das duas sessões e processamento após reinício. Conferir esses pontos no próximo boot autorizado conforme o [guia](SAT06_NATIVE_FRONTEND.md#sat-06-r05). Nenhuma falha induzida ou reinicialização neste fechamento.

Esses limites permanecem como riscos operacionais para o mantenedor. A CI do commit documental e a decisão de merge são acompanhadas na [PR #151](https://github.com/bernardowillian/Gaucha-Gestao/pull/151). SAT-07 não iniciada. PROD NO-GO.

## SAT-07 — candidata da PR #160

### Revisão posterior à recuperação no legado

Leitura estática de `aee5f9b` em 22/12/2026, sem escrita no legado. Um formulário de página recuperada não pode receber `review_decision` depois, por isso o validador não foi alterado.

- `backend/app/imports.py`, `decide` (linhas 1034–1044): exige uma `AnswerReading` do formulário e página `recognized`.
- `backend/app/page_recovery.py` (linha 239): a recuperação só atua em página `geometry` ou `failed`, e não muda esse status.
- `backend/app/imports.py` (linhas 735–750 e 815–834): páginas em `recovered`, `pending` ou `rescan` com formulário não voltam à fila. A restauração de disposição é recusada em `recovered` e não enfileira página com histórico de recuperação.
- `backend/app/import_worker.py` (linhas 117–151 e 207–210): a releitura de auditoria só acrescenta tentativa. `AnswerReading` nasce apenas no processamento de página enfileirada.
- `backend/app/page_recovery.py` (linha 274): formulário de leitura automática não pode ser recuperado depois, o que também exclui a ordem inversa.

A evidência é de código, sem ensaio no legado. Um pacote que contrarie essa regra com votos divergentes continua recusado, pois o validador compara revisão e recuperação com o voto atual.

### Provas de execução acrescentadas

[`sat07_runtime_proof.py`](../../../infra/local/sat07_runtime_proof.py), somente na CI descartável: login SQL sem `SELECT`, `INSERT`, `UPDATE` ou `DELETE` direto; prova e débito emitidos antes da revogação de papel e do logout local, recusados depois; exclusão com JPEG interrompida e retomada; presença física de cada arquivo conferida antes da exclusão e ausência depois.

### CI e DEV pessoal em 22/12/2026

No SHA funcional `71717920c9d084433eac955146310dc29ddecb4f`, os dez checks passaram: [infraestrutura](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/51141243236), com a linha `PASS SAT-07 v1/v2` no log da identidade, e [fundação](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/51141243266). Sem segunda revisão humana.

No checkout `/hd/projetos-empresa/Gaucha-Gestao`, projeto `gaucha-gestao-local`:

- Antes: ledger em 92 (`20261221175935`), sem transação aberta, trabalho não concluído, exclusão pendente ou débito aberto.
- Aplicado somente o incremento `20261222173424`, em transação única com o ledger, que passou a 93, seguido de recarga do esquema do PostgREST.
- Banco: login `satisfaction_history_login` desabilitado, sem senha, limite de duas conexões e nenhuma relação alcançável diretamente. Bucket `satisfaction-history` privado, 3 MiB. Zero transferências, provas e objetos históricos. As 15 pesquisas anteriores permaneceram.
- Identity: `server.mjs` e `storage.mjs` do contêiner idênticos aos do checkout.
- Kong: arquivo idêntico ao do checkout. A chave JPEG válida chega ao Identity (401) e a inválida é recusada no gateway (404), o que confirma a recarga.
- Frontend: Vite servido de `apps/web` deste checkout, `/satisfaction` com HTTP 200 e módulos com o bucket histórico.
- Satisfação: transfer, worker e secondary idênticos ao checkout. No contêiner upload, as cópias de `sat05_transfer.py` e `sat05_worker.py`, que ele não executa, são anteriores. A SAT-07 não altera esses arquivos.
- Smoke sem escrita: `sat07_ticket` anônimo com HTTP 401 e sem concessão a `anon`.

Não executados no notebook: o importador de ponta a ponta, que exige sessão humana e cria pesquisas persistentes, e `scripts/ops/smoke.mjs`, que deixa uma unidade sintética permanente. Ambos ficam fora deste registro como evidência local. **PENDENTE DE HOMOLOGAÇÃO DO MANTENEDOR. PROD NO-GO.**

### Homologação do mantenedor e correção · 22/12/2026

Em `f42bf62`, o mantenedor **aprovou a v2** e **reprovou a v1** em um ponto: o PDF original ficava inacessível, pois o Lote 1 de Importar PDFs não listava `teste.pdf`.

**Causa.** A tela derivava os documentos das linhas de `sat06_pages`. O PDF da v1 tem zero páginas e um formulário de digitalização sem página. No DEV, a consulta somente de leitura confirmou esses totais.

**Correção em `8bf3f61f55625cf2f0e756fa6dbdb6efa466974f`.** A [migration](../../../supabase/migrations/20261222195118_sat07_documents_without_pages.sql) cria a leitura `sat07_documents`, restrita a documentos sem página, com o executor, a RLS, a sessão e as colunas de `sat06_pages`. É uma função nova exposta a `authenticated`, sem nova permissão, política ou concessão de tabela. Nenhuma leitura anterior entregava o nome desse PDF a quem só consulta. O cartão passa a contar os formulários vinculados e as listas de formulários recuperam o nome do arquivo. Nenhuma página é criada.

**Mesmo caso nas demais telas.**

- Conferência por página e recuperação: continuam restritas a páginas. O documento sem página não aparece, sem alteração.
- Contagens do lote: zero páginas e zero reconhecidas permanecem corretos.
- Exclusão por PDF: o inventário no banco encontra um documento, zero páginas, um formulário, oito votos, um arquivo e zero recortes. Sem defeito. Nada foi excluído.

**Verificação.** O teste novo em [`satisfaction-legacy.test.ts`](../../../tests/satisfaction-legacy.test.ts) falha sem a correção. A CI descartável confere a leitura no escopo, vazia fora dele e negada a anônimo. Os dez checks passaram: [infraestrutura](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/51154219028) e [fundação](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/51154218877).

**DEV pessoal.** Sem operação ativa, foi aplicada somente a `20261222195118`. O ledger passou de 93 para 94. Vite servindo os módulos corrigidos, `sat07_documents` anônimo com HTTP 401 e login SQL do importador desabilitado. Sem reimportação, exclusão ou finalização de lote.

**Aceite final em 22/12/2026.** O mantenedor [confirmou](https://github.com/bernardowillian/Gaucha-Gestao/pull/160#issuecomment-7966212899) a v1 com `teste.pdf` listado e o original aberto, além da v2, no HEAD `3df18403212768efa4002b117a13c118ffdff787`, integrado em `7a4a64a`. Sem segunda revisão humana. **PROD NO-GO.**

## SAT-09 — correções da revisão da SAT-07

Primeira frente, autorizada em 22/12/2026 para os achados R01, R03, R04, R05 e R06 da [#159](https://github.com/bernardowillian/Gaucha-Gestao/issues/159). R02 fica para a preparação da migração oficial. A leitura do legado em `aee5f9b` foi somente leitura.

- **Regras:** [vínculo de leituras, comentários, datas e reservas](CONTRACT.md#origem-e-invariantes), com a migration [`20261223025341`](../../../supabase/migrations/20261223025341_sat09_history_review_fixes.sql). Ela não altera dados gravados.
- **Testes puros:** [`test_sat07_transfer.py`](../../../apps/satisfaction/tests/test_sat07_transfer.py) cobre proveniência ambígua, contradição de algoritmo e de horário, estados e sequência de comentários.
- **CI descartável:** [`sat07_runtime_proof.py`](../../../infra/local/sat07_runtime_proof.py) cobre disputa de nome, reserva sem nome, plano alterado sobre reserva, revisão alterada ou omitida recusada sem resíduo publicado, publicação de `pending`, `removed` e comentário sem revisões, e datas das evidências.
- **Compatibilidade:** os planos das fixtures v1/v2 são idênticos aos da `main`, e o gerador produz os mesmos bytes. Pacote cujo vínculo mude com a regra nova recebe prévia divergente se já tiver sido importado.
- **Migration:** a `20261223025341` foi ajustada na própria PR após a revisão independente. Antes do ajuste, ela não estava na `main`, e o ledger do DEV pessoal tinha 94 versões, sem ela. A CI descartável é a única aplicação conhecida.
- **DEV pessoal:** resultado na [homologação de 23/12/2026](#resultado-da-homologação--23122026). A03 está no [roadmap](ROADMAP.md#sat-09--homologação-integral-e-capacidade). **PROD NO-GO.**

### Homologação da SAT-09 no DEV pessoal

Exige GO do mantenedor. Executar em Bash, na raiz do checkout que serve o localhost. Qualquer resultado diferente do esperado suspende o roteiro, sem correção manual no banco ou no Storage.

**1. Identificar o destino.** `docker context inspect --format '{{.Endpoints.docker.Host}}'` deve mostrar `unix:///var/run/docker.sock`. Em `docker compose ls`, `gaucha-gestao-local` deve listar os arquivos `compose*.yaml` deste checkout. Em `docker ps`, os serviços com healthcheck devem estar saudáveis, inclusive Identity e os de SAT-05B.

**2. Conferir a ausência de operações.** Consulta somente leitura:

```bash
docker exec -i gaucha-gestao-local-db-1 psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1 <<'SQL'
begin transaction read only;
select 'login_importador', rolcanlogin from pg_roles where rolname='satisfaction_history_login';
select 'conexoes_importador', count(*) from pg_stat_activity where usename='satisfaction_history_login';
select 'transacoes_abertas', count(*) from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and xact_start is not null;
select 'reservas_pendentes', count(*) from satisfaction_history.transfers where published_at is null;
select 'recibos', count(*) from satisfaction_history.transfers where published_at is not null;
select 'debitos_abertos', count(*) from satisfaction_history.debits where finished is null and expires>clock_timestamp();
select 'trabalhos_abertos', count(*) from satisfaction_control.jobs where state<>'complete';
select 'exclusoes_pendentes', count(*) from satisfaction_control.deletions where completed_at is null;
select 'operacoes_abertas', count(*) from satisfaction_control.operations where closed_at is null and expires_at>clock_timestamp();
select 'runtime_enabled', satisfaction_control.runtime_enabled();
commit;
SQL
```

Esperado: `login_importador|f`, `runtime_enabled|t` e zero nas demais linhas, exceto `recibos`, que informa as importações existentes (anotar o número). `operacoes_abertas` conta as operações de ingestão abertas e não expiradas. Qualquer divergência suspende a atualização (B01). Havendo reserva pendente, não aplicar a migration: a anterior à SAT-09 não tem nome e, se o plano não puder ser reproduzido, bloqueia a unidade.

**3. Parar o Vite** antes de trocar o checkout, para que nenhuma navegação use frontend e banco de versões diferentes.

**4. Sincronizar** a branch `claude/sat-09-revisao-sat07` por `git fetch`, `git switch` e `git pull --ff-only`. Conferir `git status` limpo e `git rev-parse HEAD` igual ao SHA informado na PR.

**5. Comparar o ledger inteiro** com a base, antes de aplicar. A saída deve ser vazia (94 versões):

```bash
diff <(git ls-tree --name-only origin/main supabase/migrations/ | sed 's|.*/||; s|\.sql$||') <(docker exec gaucha-gestao-local-db-1 psql -X -U postgres -d postgres -At -c "select version||'_'||name from supabase_migrations.schema_migrations order by version")
```

**6. Aplicar somente o incremento**, com o registro no ledger na mesma transação:

```bash
python3 -B - <<'PY' | docker exec -i gaucha-gestao-local-db-1 psql -X -q -U postgres -d postgres -v ON_ERROR_STOP=1
import importlib.util
spec = importlib.util.spec_from_file_location("local_dev", "infra/local/local-dev.py")
local_dev = importlib.util.module_from_spec(spec)
spec.loader.exec_module(local_dev)
name = "20261223025341_sat09_history_review_fixes"
print(local_dev.migration_batch(local_dev.ROOT / f"supabase/migrations/{name}.sql", *name.split("_", 1)))
PY
```

**7. Conferir o resultado.** A comparação abaixo deve ser vazia (95 versões), e a consulta seguinte deve devolver `t`:

```bash
diff <(ls supabase/migrations | sed 's|\.sql$||') <(docker exec gaucha-gestao-local-db-1 psql -X -U postgres -d postgres -At -c "select version||'_'||name from supabase_migrations.schema_migrations order by version")
```

```bash
docker exec gaucha-gestao-local-db-1 psql -X -U postgres -d postgres -At -c "select position('page_comment' in pg_get_functiondef('public.sat06_evidence(uuid,uuid,integer,uuid)'::regprocedure))>0"
```

**8. Subir o Vite** com `npm run dev` neste checkout. Com ele ativo, o comando abaixo deve imprimir um número maior que zero. Abrir [Satisfação](http://127.0.0.1:5173/satisfaction).

```bash
curl -s http://127.0.0.1:5173/src/modules/satisfaction/Review.tsx | grep -c page_comment
```

A conferência usa duas interfaces da mesma aplicação:

| Endereço | Finalidade na homologação |
|---|---|
| `/satisfaction#pesquisas/<pesquisa>/visao-geral`, `…/importar` e `…/comentarios` | Interface principal: totais, painel, lista de PDFs com **Abrir PDF original**, inclusive o PDF sem página, e resumo dos comentários com recorte |
| `/satisfaction/researches/<pesquisa>/forms/<ficha>` | Ficha: votos, **Original e evidências** e **Histórico do formulário**. Não há lista de fichas na interface principal |

A tela `/satisfaction/researches/<pesquisa>/digitization`, também chamada **Importar PDFs**, mostra lotes e processamento, sem lista de documentos.

**9. Regressão das pesquisas existentes (H08, H10).** Sem reimportar nem excluir: repetir a conferência do [passo 5 do contrato](CONTRACT.md#operação-e-homologação-no-notebook) para v1 e v2. Na interface principal, conferir o PDF sem página, os originais, os totais, a transcrição e o painel. Nas fichas, os votos e os JPEG. A v1 não tem JPEG. Evidência sem data aparece como **Data original não registrada**, sem falha de tela.

**10. Recibo anterior (H06).** Gerar novamente os pacotes pelo [passo 3 do contrato](CONTRACT.md#operação-e-homologação-no-notebook) e executar somente a primeira chamada do importador, sem `--confirmar`, para v1 e v2, com o login habilitado apenas durante esta janela. Esperado: o recibo existente, sem publicação, e o número de `recibos` inalterado. Os hashes dos ZIPs, com o nome de unidade do roteiro, começam por `7eb94034` (v1) e `86fce127` (v2). Diante de qualquer recusa inesperada, preservar o estado e suspender o caso até identificar a causa (B02). O importador mostra só um código, e a mensagem genérica não confirma divergência legítima. A recusa de recibo de uma pesquisa alterada depois de importada só é aceita quando a alteração for identificada.

**11. Pacote novo (H07, H09), com autorização própria.** Cria uma terceira pesquisa persistente, **Histórica sintética SAT-09**, sem tocar nas anteriores. No diretório privado e no ambiente virtual do passo 3 do contrato:

```bash
(cd "$pasta" && PYTHONPATH="$raiz" python "$raiz/tests/test_sat07_transfer.py" sat09)
```

Importar `sat09-sintetico.zip` com prévia e confirmação. Esperado: três formulários, quinze válidos, nove brancos e uma transcrição. No formulário com comentário, o resumo mostra o recorte do registro, e a conferência da página lista **Recorte do comentário** e **Recorte do comentário na página**, com imagens diferentes. A tentativa e a leitura arquivada da página 1 mostram 02/01/2026, e os demais recortes, **Data original não registrada**. O histórico do comentário tem três revisões: transcrição `Antes`, pendente e transcrição `Teste`.

**12. Encerrar (H12).** `ALTER ROLE satisfaction_history_login NOLOGIN PASSWORD NULL;`, sair da aplicação e repetir a consulta do passo 2.

O fechamento do login vale para toda janela dos passos 10 e 11, inclusive após falha ou interrupção (B03): desabilitar o login, remover a senha temporária e conferir que não restam conexões, com o resultado `f|f|0`:

```bash
docker exec gaucha-gestao-local-db-1 psql -X -U postgres -d postgres -At -c "select rolcanlogin, rolpassword is not null, (select count(*) from pg_stat_activity where usename=rolname) from pg_authid where rolname='satisfaction_history_login'"
```

| Casos | Onde são verificados |
|---|---|
| H01, H02 | Testes puros |
| H03, H04, H05 | CI descartável |
| H06 | Plano e bytes estáveis nos testes locais, consulta do recibo no passo 10 |
| H07, H09 | CI descartável (RPC e datas), tela no passo 11 |
| H08, H10 | Passo 9 |
| H11 | CI descartável. No DEV, não há ensaio de acesso fora do escopo |
| H12 | Passo 12 |

Não produzir no DEV reservas, adulterações ou concorrência para demonstrar recusas.

**Rollback:** não há reversão da migration. Falha na aplicação desfaz a transação inteira. Defeito posterior exige correção adiante em migration nova.

### Resultado da homologação · 23/12/2026

GO do mantenedor. SHA funcional homologado: `cc4eafa7395eb7cfe2c59cc640b11e7f232d203e`, com os dez checks verdes. O commit que registra este resultado altera somente documentação.

- **Destino:** checkout `/hd/projetos-empresa/Gaucha-Gestao`, projeto `gaucha-gestao-local`, DEV pessoal Ubuntu.
- **Ledger:** de 94 (`20261222195118`) para 95 (`20261223025341`), com aplicação transacional só do incremento.
- **Antes da migration:** sem reservas pendentes, transações, jobs, exclusões, débitos ou operações de ingestão abertas, `runtime_enabled` verdadeiro e login do importador desabilitado.
- **Preservação:** v1, v2 e as demais pesquisas existentes permaneceram iguais à linha de base, depois da migration, do recibo e do pacote novo.
- **Pacote novo:** **Histórica sintética SAT-09** (`9ae26909-852a-5021-8025-49cf1ddf4b61`, ZIP `a63ac26f`), com três formulários, quinze válidos, nove brancos e sete objetos verificados. São três recibos íntegros.
- **Smoke:** frontend do SHA servido, `/satisfaction` com HTTP 200 e RPCs `sat06_evidence`, `sat07_documents` e `sat07_ticket` recusadas a anônimo (401).

| Caso | Evidência | Resultado |
|---|---|---|
| H01, H02 | Testes puros anteriores, sem repetição na janela | Aprovado |
| H03, H04, H05 | CI descartável, sem repetição na janela | Aprovado |
| H06 | Recibos v1 e v2 devolvidos, idênticos aos gravados e sem publicação | Aprovado |
| H07 | CI, datas conferidas no banco e confirmação do mantenedor na tela | Aprovado |
| H08, H10 | Mantenedor confirmou v1 e v2 | Aprovado |
| H09 | CI e confirmação do mantenedor na tela | Aprovado |
| H11 | CI descartável. Sem ensaio de acesso fora do escopo no DEV | Aprovado pela CI |
| H12 | Login desabilitado, sem senha nem conexões. Logout do mantenedor confirmado (`/logout` 204 às 11:54:00 UTC e nenhuma sessão da conta) e consulta do passo 2 repetida sem pendências | Aprovado |

**Ocorrências e observações.**

- A primeira instrução da sessão apontou para a tela nativa de Importar PDFs, que não lista documentos. A conferência foi repetida na interface principal. O endereço de cada interface está no passo 8.
- O PDF sem página não aparece na tela nativa de Importar PDFs, e a tentativa e a leitura arquivada têm o mesmo rótulo, **Imagem da página**. A SAT-09 não altera essa lista nem esse rótulo. Ambos seguem para o [roadmap](ROADMAP.md#sat-09--homologação-integral-e-capacidade), com A03.
- O contêiner Auth registrava seis reinicializações na pré-verificação. Os logs tinham falhas de conexão com o banco recusada. A causa das seis reinicializações não foi confirmada. O serviço estava saudável.

Sem segunda revisão humana. **PROD NO-GO.**

## SAT-09 — Bloco A da segunda frente

Em 23/12/2026, a [PR #162](https://github.com/bernardowillian/Gaucha-Gestao/pull/162) integrou a primeira frente em `b6616f13f8b03cc9f9e7ac0dc3c03b0ae5f61a39`. A homologação H01–H12 acima e a CI pós-merge de [fundação](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/51328564482) e [infraestrutura](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/51328564374) encerram essa frente. A [#159](https://github.com/bernardowillian/Gaucha-Gestao/issues/159) segue aberta. R02 fica para a preparação da migração oficial.

### Correção e provas isoladas em 23/12/2026

Na base `670260c`, a reprodução da A03 selecionou o recorte da página em vez do comentário na posição 51. As duas interfaces agora percorrem os metadados por UUID antes de aplicar a prioridade global. A lista geral mantém paginação manual. A busca dirigida interrompe uma consulta incompleta sem selecionar um resultado parcial. O orçamento local é de 20 chamadas de evidências e 12 segundos por busca, com consulta adicional de visibilidade da pesquisa quando o conjunto final é vazio. Uma resposta cheia na vigésima chamada não prova o fim da lista.

Os [testes isolados](../../../tests/satisfaction-evidence.test.ts) cobrem posições 51 e 101, limite exato, ausência autorizada, perda de visibilidade, falha de sessão simulada, cancelamento, cursor repetido, limite de consultas e rótulos. As 11 suítes locais de Satisfação passaram (60 testes). O [teste do adaptador](../../../tests/satisfaction-legacy.test.ts) preserva o PDF sem página com zero páginas e um formulário. A aba Importar da interface principal oferece o original por documento. A rota de digitalização não é um inventário de originais. Nenhuma alteração no contrato histórico, nas reservas, nas políticas de acesso ou no banco.

### Ambiente e limites

No DEV pessoal, consulta somente leitura confirmou ledger 95 até `20261223025341`, runtime ativo, dois consumidores habilitados com sessões vinculadas e 71 jobs concluídos, sem outros estados. No diário do Docker, os reinícios 1–6 do Auth ocorreram entre 10:33:35 e 10:34:08 UTC. Cada saída foi precedida por erro fatal de conexão ao banco (uma falha de resolução e cinco recusas). O PostgreSQL registrou prontidão às 10:34:12 UTC. Auth saudável na conferência. A sequência delimita o incidente à inicialização, sem determinar a causa raiz da indisponibilidade inicial.

Sem criação de pesquisas persistentes, homologação humana do Bloco A ou ensaios de capacidade. Antes de enfileirar volume alto, demonstrar pausa e retomada seguras em ambiente descartável. A revogação do consumidor invalida sua geração e a suspensão de novos ingressos não pausa a fila. Permanecem pendentes o processamento integral de 1.000 páginas e a carga concorrente sustentada. **PROD NO-GO.**

### Refinamento após revisão independente

Uma sessão separada do Claude Code revisou `6d6de81b995d0fc85865005c1c29ab576d547371` e o considerou apto para homologação, sem bloqueantes. Os refinamentos focais autorizados pelo mantenedor são:

- **Prazo:** o esgotamento dos 12 segundos, durante uma consulta ou entre consultas, é relatado como busca incompleta. Cancelamento por troca de contexto, falha de conexão, sessão e autorização continuam distintos, sem resultado parcial.
- **Orientação:** a mensagem indica nova tentativa ou a página de origem, sem citar a lista paginada.
- **Campanhas:** o recorte distingue busca incompleta, falha de consulta e ausência, com **Tentar novamente**.
- **Visão focada:** sem recorte elegível, não afirma que a página não tem evidências.

A visão focada repete a busca completa a cada 12 segundos de intervalo. Observar essa amplificação no futuro ensaio de concorrência sustentada. Em rede lenta, um prazo esgotado na atualização periódica retira os recortes já exibidos até uma nova consulta completar.

### Divergências da homologação humana · 23/12/2026

No SHA `294fcac02a3da8bb221cbdc7693ba7e4a6f82733`, o mantenedor observou, no Formulário 2 da **Histórica sintética SAT-09** (`657615df-b8fa-5b72-b37a-9a40ee4ff0c8`, `teste.pdf`, página 1), dois recortes inteiramente brancos, sem mensagem de erro, também após **Ampliar recorte**. Nada foi salvo.

| Divergência | Observado | Objeto selecionado |
|---|---|---|
| H-A01 | Voto de pratos do dia, validado como Muito satisfeito | `answer`, JPEG de 50×24 com todos os pixels brancos |
| H-A02 | Comentário "Teste", com rabisco azul visível na página | `comment`, idêntico ao anterior |

**Investigação, somente leitura.** As evidências estão associadas à pesquisa, ao documento e à página corretos. Os três objetos baixados do Storage (os dois acima e o `page_comment`) são JPEGs válidos. O `page_comment`, de 160×72, tem menor prioridade e mostra apenas o topo do título, sem o rabisco. O quadro com **Ampliar** indica imagem carregada, pois ausência ou erro exibem texto. A RPC não foi chamada como usuário autenticado: a seleção foi deduzida da sua definição, das tabelas e das regras do código.

**Causa.** O gerador em [`test_sat07_transfer.py`](../../../apps/satisfaction/tests/test_sat07_transfer.py) recorta `image[:24, :50]`, canto branco do formulário sintético, e `image[24:96, :160]`, que não alcança a área de comentário. A v2 tem o mesmo hash branco nos recortes.

**Comparação com `main`.** Somente estática: a leitura de `origin/main` (`2f8758b`) mostra a mesma regra de seleção. A `main` não foi executada.

**Classificação.** Limitação comprovada das fixtures históricas, sem evidência de regressão da [PR #165](https://github.com/bernardowillian/Gaucha-Gestao/pull/165), aceita pelo mantenedor. Os recortes de dados reais do legado não foram verificados.

**Melhoria futura, não implementada:** corrigir as coordenadas da fixture e recusar recorte branco no teste. Isso muda os bytes dos pacotes, não corrige pesquisas já importadas e qualquer reimportação exige autorização.

### Homologação humana do Bloco A

Concluída em 23/12/2026, ver [resultado](#resultado-do-bloco-a--23122026). No localhost, com as pesquisas existentes, sem criar dados e **sem salvar**: sair de cada editor por **Cancelar**. As posições 51 e 101 ficam comprovadas pelos testes automatizados.

- **Recortes visuais:** **OMR sintético R06 antes**, com evidências do processamento. Na ficha do item 1, os dois objetos foram abertos no diagnóstico: o voto mostra **Indicador sintetico 1** com um X, e o comentário, o rabisco azul. As telas não foram abertas autenticadas.
- **Históricas:** v1, v2 e SAT-09 ficam para proveniência, datas, rótulos e documentos originais. Recorte branco nelas é esperado.

| # | Caminho | Ação | Esperado |
|---|---|---|---|
| 1 | [Ficha R06](http://127.0.0.1:5173/satisfaction/researches/067b43e3-2746-4c9c-87d9-e96f1690996d/forms/41bfb639-d775-4cf0-8b6f-9d08b74b9b8b) | **Revisar** pratos do dia e **Cancelar**. Depois **Revisar comentário** e **Cancelar** | X no indicador 1 e, no comentário, rabisco azul. Ao cancelar, volta a lista completa de evidências |
| 2 | [Revisão de votos](http://127.0.0.1:5173/satisfaction#pesquisas/067b43e3-2746-4c9c-87d9-e96f1690996d/revisao?visao=all) | Em **Ocorrências**, manter **Todas as leituras** e percorrer itens | Recorte do indicador do item selecionado |
| 3 | [Comentários](http://127.0.0.1:5173/satisfaction#pesquisas/067b43e3-2746-4c9c-87d9-e96f1690996d/comentarios) | Selecionar itens e manter **Recorte do comentário** aberto | Rabisco e página do item selecionado |
| 4 | [Importar PDFs](http://127.0.0.1:5173/satisfaction#pesquisas/067b43e3-2746-4c9c-87d9-e96f1690996d/importar) | No lote, abrir **Detalhes por página** e usar **Ver imagem original** e **Ver área de comentário** | Página e área de comentário corretas |
| 5 | [Comentários nativos](http://127.0.0.1:5173/satisfaction/comments) | No comentário da SAT-09, **Ver origem** e **Ocultar origem** | Contexto do formulário escolhido, com recorte branco. A R06 não tem transcrições e não aparece aqui |
| 6 | Itens 1 a 3 | Trocar rapidamente de formulário, indicador e item | Nenhum recorte do item anterior |
| 7 | Item 1, editor aberto | Manter por mais de 30 segundos | Conteúdo estável, sem erro nem perda do recorte |
| 8 | Item 1, com rede lenta no navegador | Reabrir o recorte | Carregamento e depois o recorte, ou busca incompleta com **Tentar novamente**. Nunca ausência |
| 9 | Item 1 e outra aba | Encerrar a sessão e consultar um recorte | Falha de sessão ou retorno ao acesso, sem imagem nova |
| 10 | Ficha R06 | **Abrir página de origem** | **Original e evidências** com lista paginada e **Consultar PDF original** |
| 11 | [Importar SAT-09](http://127.0.0.1:5173/satisfaction#pesquisas/9ae26909-852a-5021-8025-49cf1ddf4b61/importar) e [Importar v1](http://127.0.0.1:5173/satisfaction#pesquisas/4a65014c-ef7a-5194-8ac0-d14b6016ddc1/importar) | **Visualizar PDF** e, depois, **Abrir PDF original**, inclusive no PDF sem página da v1 | Documento original disponível |
| 12 | [Ficha SAT-09](http://127.0.0.1:5173/satisfaction/researches/9ae26909-852a-5021-8025-49cf1ddf4b61/forms/657615df-b8fa-5b72-b37a-9a40ee4ff0c8) | Conferir **Original e evidências** | **Evidência da tentativa de leitura** e **Evidência da leitura arquivada** com 02/01/2026, demais recortes com **Data original não registrada** |

### Resultado do Bloco A · 23/12/2026

O mantenedor aprovou expressamente D1 a D5 e concluiu os 12 itens. SHA homologado: `235db3a288a498ff3416ffd170b84f71fea7e014`. Parte dos resultados foi confirmada por capturas e parte verbalmente. Não constitui review formal `APPROVED`.

| Verificação | Resultado |
|---|---|
| Itens 1 a 12 | Aprovados pelo mantenedor |
| Recortes de voto e comentário na R06 | Corretos |
| Troca de indicadores | Sem divergência observada |
| Visão focada | Estável por mais de 30 segundos |
| Rede Regular 3G, cache desativado | Imagem carregada corretamente. **Timeout não provocado** |
| Logout em outra aba | Retorno automático ao login |
| PDF original e PDF histórico sem página | Acessíveis |
| Rótulos e datas históricas | Corretos |
| H-A01 e H-A02 | Aceitos como limitações das fixtures |

A mensagem de busca incompleta fica comprovada somente pelos testes automatizados. Sem segunda revisão humana. O aceite encerra somente o Bloco A e não cobre capacidade nem os demais blocos. **PROD NO-GO.**

## SAT-09 — pausa segura, segurança e preparação de capacidade

Frente autorizada em 23/12/2026 sobre `ccc6c32`. Sem migration, grant, mudança de runtime ou escrita no DEV persistente. **PROD NO-GO.**

### Pausa, drenagem e retomada

O consumidor abre uma conexão SQL por trabalho. `NOLOGIN` no papel do consumidor impede a próxima conexão e mantém a atual, sem avançar a geração nem encerrar a sessão técnica. Nenhuma função de produto foi criada.

| Mecanismo existente | Novas aquisições | Trabalho em andamento | Retomada | Uso |
| --- | --- | --- | --- | --- |
| `NOLOGIN` no papel do consumidor | Cessam ao fim da conexão atual | Conclui | `LOGIN`, com a mesma sessão | **Pausa operacional** |
| `disable_consumer` e `drain_consumer` | Cessam | Perde a autoridade e espera o lease vencer | Exige novo vínculo | Revogação |
| `settings.enabled=false` | Cessam, inclusive o ingresso | Perde a autoridade | Reabilitação | Desligamento do perfil |
| Parar o contêiner sem drenar | Cessam | Abandonado. Lease vence em 120 s e consome uma das três tentativas | Exige novo vínculo | Evitar |

Procedimento, com `psql` e o papel administrativo. No DEV persistente ou em qualquer ambiente além da CI descartável, exige GO específico.

1. Interromper o `gg-sat05.timer`, quando ativo. A retomada automática de um contêiner reiniciado refaz o vínculo e devolve o `LOGIN`. Não executar `bind_consumer` durante a pausa.
2. Pausar:

```sql
select format('alter role %I nologin', sql_role) from satisfaction_control.consumers where enabled
\gexec
```

3. Aguardar até a consulta abaixo retornar `0 | 0`. Antes disso, o trabalho em curso ainda pode estar executando.

```sql
select
  (select count(*) from pg_stat_activity s join satisfaction_control.consumers c on c.role_oid = s.usesysid) as conexoes,
  (select count(*) from satisfaction_control.attempts where state = 'leased' and expires_at > clock_timestamp()) as leases;
```

4. Retomar somente consumidores que continuam habilitados:

```sql
select format('alter role %I login', sql_role) from satisfaction_control.consumers where enabled
\gexec
```

Limites: o ingresso continua aceitando envios, que ficam na fila. A drenagem dura o tempo do trabalho em curso, que pode ser um PDF longo. Uma conexão aberta imediatamente antes do `NOLOGIN` ainda pode adquirir um trabalho, concluído antes de a contagem zerar. Contêiner reiniciado perde os tokens em memória e exige o fluxo de vínculo já existente.

A [prova ponta a ponta](../../../infra/local/sat05_runtime_proof.py), somente na CI descartável, usa cinco PDFs sintéticos com 20 páginas. Pausa com um trabalho em curso, confirma a conclusão dele, a ausência de lease e de conexão, o ingresso de um quinto PDF sem aquisição durante três ciclos ociosos e a retomada com o mesmo vínculo. No fim exige cinco tentativas para cinco trabalhos, 20 formulários, 160 respostas e nenhum lote em processamento.

No SHA `7866306`, os 11 checks passaram. Na [execução de infraestrutura](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/51378382792), o trabalho em curso terminou em 7,0 s após o `NOLOGIN`, sem aquisição durante a pausa, com 5 trabalhos, 20 formulários e 5 tentativas. Passaram também o isolamento entre unidades e a invariante de catálogo.

### Matriz de segurança

| Área | Evidência reaproveitada | Acréscimo desta frente |
| --- | --- | --- |
| Sessão humana, papéis, escopo e perfil inativo | [SAT-04](#autorização-integridade-e-concorrência), [SAT-06-R04](#sat-06-r04--carregamento-e-autorização) e jornadas homologadas | Nenhum |
| Identidade técnica, revogação, fence e lease | [SAT-05B](SAT05B_IMPLEMENTATION.md#r04--corridas-e-limites-da-prova), ledger e prova R01 | Consumidor de outra unidade não adquire, renova nem encerra trabalho ([ledger](../../../tests/integration/sat05-ledger.sql)) |
| Privilégios SQL | Listas por etapa: SAT-02, SAT-04 e logins SAT-05/07 | [Invariantes sobre todo o catálogo](../../../tests/integration/sat09-catalog.sql): `anon`, `PUBLIC`, `service_role`, `search_path`, RLS, schemas, atributos de papéis e buckets |
| Storage, ingresso privado, cotas, rede e HBA | SAT-05B, ensaio de rede e jornada | Nenhum |
| PDF hostil, subprocesso e limites de entrada | Testes de `isolated_pdf`, `upload_spool` e dependências auditadas na CI | Nenhum |
| Exclusões e recuperação | SAT-06-R05/R06-B/R07 | Nenhum |
| Importação histórica | [SAT-07](#provas-de-execução-acrescentadas) e [H01–H12](#resultado-da-homologação--23122026) | Nenhum |
| Seleção de evidências | [Bloco A](#resultado-do-bloco-a--23122026) | Nenhum |

A invariante de catálogo também passou em transação somente leitura no DEV pessoal. A única rotina executável por `anon` é `satisfaction.sat02_can_read_document`, predicado da política de Storage SAT-02.

Riscos residuais mantidos: inferência de existência de PDF pela deduplicação global; credencial técnica válida usada em leases posteriores do mesmo consumidor; limites de revogação de streams em curso; recortes de dados reais do legado não verificados; nenhuma revisão humana independente; ambiente C30 não avaliado.

### Capacidade: resultados de C1, C2 e C3

Medidos em 23/12/2026 no SHA `28d85d5`, na [execução 51392966892](https://github.com/bernardowillian/Gaucha-Gestao/actions/runs/51392966892) do [workflow manual](../../../.github/workflows/sat09-capacity.yml), com o [executor](../../../infra/local/sat09_capacity.py). Runner descartável de 4 vCPUs e 15,6 GiB, dados sintéticos, limites vigentes do perfil, sem mudança de produto, migration ou grant. Os relatórios JSON ficam como artefatos da execução, sujeitos à retenção do GitHub. As três provas passaram. **PROD NO-GO.**

#### C1: um PDF de 1.000 páginas, um consumidor

O PDF único mede 9.304.174 bytes, dentro do padrão de 10 MiB, e por isso não foi preciso dividir a carga.

| Medida | Resultado |
| --- | --- |
| Reconciliação | 1 trabalho e 1 tentativa concluídos; 1.000 páginas reconhecidas e 1.000 formulários; 8.000 respostas iguais aos votos marcados; nenhum lease ativo |
| Evidências | 9.000 recortes verificados, 203.746.225 bytes (cota de 536.870.912); todos baixados pela fronteira humana com SHA-256 igual, além do original |
| Tempo | 806 s no total: 793 s de processamento, 1,26 página/s. O download dos 9.001 objetos levou mais 270 s |
| Memória de pico | Worker 163 MB de 1 GiB; upload 89 MB; transferência 65 MB; Storage 596 MB; banco 305 MB |
| Falhas | Nenhum OOM nem reinício |

#### C2: dois consumidores e duas pesquisas

194 PDFs de 10 páginas (1.940 páginas) em 45 envios. A referência de 60 PDFs foi ampliada para manter a fila ocupada por 30 minutos.

| Medida | Resultado |
| --- | --- |
| Carga | 1.803 s de ingresso efetivo, 2.036 s no total com pausa (132 s) e esvaziamento. Os dois consumidores estavam com lease em 99% das 315 amostras. Fila p50 10, máximo 12 |
| Reconciliação | 194 trabalhos em uma tentativa; 1.940 formulários e 15.520 respostas iguais aos votos; 17.460 recortes verificados; 500 amostrados e os 194 originais baixados com SHA-256 igual |
| Vazão | 1,02 página/s fora da pausa; 97 trabalhos por consumidor; no máximo 32 aquisições em 10 minutos (cota 60) |
| Processamento por PDF | p50 19,1 s, p95 22,1 s, p99 24,2 s |
| Espera na fila, fora da pausa | p50 96 s, p95 122 s, p99 145 s. Reflete a fila de cerca de 10 PDFs mantida pelo ensaio |
| Memória de pico | Cada worker 142 MB de 1 GiB; Storage 892 MB; banco 397 MB; nenhum OOM nem reinício |
| Erros | Todas as leituras HTTP 200; nenhum 5xx, falha, suspensão ou duplicidade |

| Leitura concorrente | n | p50 | p95 | p99 |
| --- | ---: | ---: | ---: | ---: |
| `sat06_overview` | 270 | 0,05 s | 0,10 s | 0,19 s |
| `sat04_dashboard` | 270 | 0,04 s | 0,08 s | 0,11 s |
| `sat05_progress` | 812 | 0,01 s | 0,03 s | 0,04 s |
| `sat06_pages` | 287 | 1,29 s | **2,76 s** | 3,07 s |
| `sat06_evidence` (cada parte) | 281 | 0,29 s | **2,15 s** | 3,00 s |
| Recorte (objeto) | 281 | 0,21 s | 0,85 s | 1,25 s |

`sat06_pages` e `sat06_evidence` passaram da referência inicial de 2 s no p95. Não houve medição dessas leituras sem carga, e a causa não foi investigada.

O segundo consumidor não aumentou a vazão observada: 1,02 página/s com dois, contra 1,26 com um em C1. As cargas são diferentes (C2 tem PDFs pequenos, leituras e ingresso simultâneos), então a comparação não isola o efeito. O banco usou p50 de 150% de CPU nas duas provas, um indício a investigar antes de dimensionar consumidores.

#### C3: pausa dentro de C2

| Verificação | Resultado |
| --- | --- |
| No momento do `NOLOGIN` | 2 trabalhos em andamento e 10 na fila |
| Drenagem | 7,9 s até zero conexões dos consumidores e nenhum lease |
| Pausa mantida | 124 s, com envio de 2 PDFs; nenhuma aquisição; fila preservada |
| Vínculos | Mesma sessão e geração |
| Retomada | Primeira aquisição em 0,7 s; todos os trabalhos concluídos em uma tentativa |

A drenagem dura o resto do trabalho em curso. Com PDFs de 10 páginas são segundos; um PDF de 1.000 páginas levou 13 minutos em C1.

#### Limites destas provas

- A CI não representa a C30: CPU, disco, rede e concorrência com outros serviços são diferentes. Não há estimativa de capacidade para aquele hardware.
- O PDF sintético tem cerca de 9 KB por página. Digitalizações reais são maiores: um lote real de 1.000 páginas provavelmente excede os 10 MiB por PDF e precisa ser dividido, e recortes acima de cerca de 536 KB por página estouram a cota de evidências de um PDF de 1.000 páginas.
- Uma execução completa de cada prova. Não há medida de variação entre execuções.
- Banco, Storage e PostgREST não têm limite de memória no Compose. A memória do PostgREST não foi medida, pois a imagem não tem utilitários.
- Sem usuários reais, pico de logins, arquivos hostis sob carga ou execução de várias horas.

#### Critérios recomendados

Aceitos pelo mantenedor em 23/12/2026, junto com as limitações operacionais acima. Na C30, repetir a medição antes de tratar os critérios de desempenho como bloqueantes.

| Critério | Aceito |
| --- | --- |
| Integridade | 100% reconciliado, uma tentativa por trabalho, nenhum lease órfão, OOM ou 5xx. Bloqueante |
| PDF de 1.000 páginas | Concluir em até 30 minutos (ao menos 0,56 página/s) |
| Vazão sustentada | Ao menos 0,5 página/s no total |
| Painel, progresso e recorte | p95 até 2 s |
| Lista de páginas e evidências focadas | p95 até 4 s sob carga. Candidatas a otimização, sem alteração agora |
| Memória por worker | Pico abaixo de 512 MiB |
| Pausa | Drenagem até o fim do PDF em curso. Para pausa rápida, preferir PDFs de até 50 páginas |

### Jornada funcional humana final

Meta de 15 minutos no localhost. **Executada e aprovada integralmente pelo mantenedor em 23/12/2026**, ver [resultado](#resultado-da-jornada-final--23122026). Cria uma pesquisa sintética persistente no DEV pessoal e a exclui no fim. Não repete o que já foi homologado na [SAT-06](#fechamento-da-sat-06), no [histórico](#resultado-da-homologação--23122026) e no [Bloco A](#resultado-do-bloco-a--23122026); confere o percurso integrado de ponta a ponta.

Antes, o agente confirma o SHA servido, o ledger e os dois consumidores e gera o arquivo, sem contar no tempo:

```bash
pasta=$(mktemp -d) && docker run --rm --network none --user "$(id -u):$(id -g)" -v "$PWD":/repo:ro -v "$pasta":/saida gaucha-gestao-local-satisfaction-worker python -B -c 'import sys; sys.path[:0]=["/repo/infra/local","/repo/apps/satisfaction","/repo/apps/satisfaction/tests"]; import sat09_capacity as c; open("/saida/sat09-final.pdf","wb").write(c.document(1,10)[0])' && echo "$pasta/sat09-final.pdf"
```

| # | Ação | Esperado | Meta |
| --- | --- | --- | --- |
| 1 | Entrar, abrir as [pesquisas da unidade sintética A](http://127.0.0.1:5173/satisfaction#unidades/b0c68e52-b0e9-4c4f-af02-5f2ea8eb1b69/pesquisas) e criar uma **Nova pesquisa** de nome **SAT-09 final sintética** | Pesquisa vazia | 2 min |
| 2 | Aba **Importar PDFs**: enviar `sat09-final.pdf` e acompanhar | 10 páginas reconhecidas, sem recarregar a tela | 3 min |
| 3 | Aba **Visão geral** | 10 formulários; 8 votos "satisfeito", um por indicador, e 2 "razoável", em pratos do dia e apresentação; demais em branco | 2 min |
| 4 | Aba **Revisão de votos**, todas as leituras: corrigir um voto, abrir o formulário e o **Histórico do formulário** | Total atualizado e alteração registrada com autor | 3 min |
| 5 | Abrir o PDF original e o recorte do voto corrigido | Documento e recorte correspondentes à página | 2 min |
| 6 | Abrir a [Histórica sintética v2](http://127.0.0.1:5173/satisfaction#pesquisas/efcd4909-026d-5fd1-b717-1e4fe647798f/visao-geral) | 3 formulários, sem mudança | 1 min |
| 7 | Voltar à pesquisa criada, **Excluir pesquisa** e sair da aplicação | Pesquisa ausente; o endereço dela volta ao login | 2 min |

A pausa operacional não se repete na jornada: está coberta por C3 e pela prova ponta a ponta.

### Resultado da jornada final · 23/12/2026

O mantenedor aprovou integralmente os sete passos no localhost, com o checkout no SHA `e746dc403c408f241272a8efd1960c3efe241100`. O resultado abaixo é o declarado pelo mantenedor. Não constitui review formal `APPROVED`.

| Passo | Resultado |
| --- | --- |
| Criação da pesquisa sintética | Aprovado |
| Processamento das 10 páginas | Aprovado |
| Resultado inicial | 80% de satisfação, com 8 votos "satisfeito" e 2 "razoável" |
| Correção de voto e histórico | Aprovado |
| Recorte ampliado e PDF original | Aprovado |
| Consulta à histórica v2 | 3 formulários |
| Exclusão da pesquisa e encerramento da sessão | Aprovado |

**Limpeza conferida no DEV pessoal, somente leitura.** A exclusão da pesquisa `5ebb8c7e-037b-4be6-9e5d-58abdaa5ac07` concluiu às 19:42:21 UTC, com 1 lote, 1 documento, 10 páginas, 10 formulários, 80 votos e 91 arquivos. Não restam linhas dela nas tabelas do módulo com `research_id`, salvo o registro da própria exclusão, mantido por desenho. Não há recortes órfãos, lease ativo nem trabalho não concluído.

**Preservação.** Permanecem 19 pesquisas, entre elas as históricas v1, v2 e SAT-09, com 2, 3 e 3 formulários. Uma pesquisa vazia, **Dezembro de 2026 - dois** (unidade **Matriz - TESTE**), criada às 19:33 UTC, não é a da jornada excluída e foi preservada.

**Ressalva sobre a sessão.** O encerramento foi declarado pelo mantenedor. Na conferência das 19:43 UTC restava no banco uma sessão da conta que excluiu a pesquisa, criada às 14:01 UTC e renovada às 19:32 UTC. Os logs do Auth não estavam disponíveis para confirmar o `/logout`, e nenhuma sessão foi revogada pelo agente.

### Encerramento da SAT-09

Encerrada por decisão do mantenedor, com efeito na integração da [#169](https://github.com/bernardowillian/Gaucha-Gestao/pull/169). Não foram executados e continuam pendentes, sem GO: a prova de campo prevista no [contrato](CONTRACT.md#planejamento-aprovado), a medição na C30 e a revisão humana independente. O encerramento não libera piloto, dados reais nem deploy. **PROD NO-GO.**

## SAT-M01 — PR 1

Validação concluída em 26/12/2026 sobre amostras sintéticas; nenhum documento real. Homologação humana em [27/12/2026](#homologação-humana-em-27122026). **A meta de detecção do Modelo 02 não foi atingida na semente final.** Scripts, saídas e reprodução em [sat-m01-validacao](sat-m01-validacao/README.md). Sem revisão independente. **PROD NO-GO.**

| Critério | Resultado | Situação |
| --- | --- | --- |
| Detecção do Modelo 02 de pelo menos 98% (semente 70707) | 587/600 = 97,83% | **Não atendido** (falta 1 folha). Aceito com ressalva (D1) |
| Zero voto em célula errada na matriz | 0 em 3.776 votos (Modelo 02) e 0 em 1.544 (Modelo 01) | Atendido |
| Zero voto publicado em modelo incompatível | 0/200 folhas lidas em cada sentido; 0 nos 130 casos adversariais de cada sentido | Atendido |
| Referência determinística do Modelo 01 (384 amostras) | SHA-256 `a84172e0…a260`, igual à da `main` | Atendido |
| Nenhuma nova rejeição no Modelo 01 | 900 folhas (sementes 70708, 31338 e 9002) idênticas à `main`, folha a folha | Atendido |
| Riscos, dobras e cortes | Nenhum voto errado | Atendido |
| Marcas ambíguas encaminhadas para revisão | Ponto solto e traço sobre divisória: revisão. Duas marcas e rasura: regra existente publica a mais favorável | **Parcial**. Limitação aceita (D2) |
| Comentários e evidências | 193/193 comentários detectados no Modelo 02; 1 falso "possível" em 394 folhas sem comentário | Atendido, com a ressalva |
| Negativas de integridade, autorização e concorrência | Ledger SAT-05 nos dois modelos, catálogo SAT-09 e corrida de troca de modelo, em banco descartável | Atendido |
| Compatibilidade com ZIPs históricos v1/v2 | Testes Python aprovados (204); integração SAT-07 aprovada na CI de `cfa5aec` | Atendido; R1 corrigido |
| Tempo por página, limite de 20 s | Modelo 02: mediana 1,26 s, máximo 3,71 s (8 leituras simultâneas) | Atendido |

**Rejeições do Modelo 02.** As 13 são do estilo com todas as marcas rasuradas (13/70; 0/530 nos demais estilos). A página é retida sem publicar voto. O localizador não mudou desde a calibração; nas sementes 9001 e 31337 ele leu 592/600 e 593/600. Esses resultados são informativos e não substituem o da semente final.

**Histórico das sementes finais.** A 9001 mostrou um ponto solto publicado como voto; a 31337, um voto errado por traço sobre a divisória. Cada achado gerou uma regra de revisão exclusiva do Modelo 02 antes da 70707.

**Rasuras concorrentes.** Com uma opção rasurada mais favorável e um X na mesma linha, `best_marked_option_v1` publica a rasurada, nos dois modelos (96/96 no Modelo 01; 110 casos no Modelo 02). A regra não foi alterada.

**Custo da guarda no Modelo 01.** Em série, mediana de 0,43 s na `main` e 0,62 s nesta branch.

### Decisões do mantenedor em 26/12/2026

Aceite expresso, limitado a estes dois pontos da PR 170 sobre `cfa5aec`. Não vale como aprovação da PR nem autoriza merge, DEV ou deploy. Os resultados acima permanecem como medidos.

- **D1.** A detecção sintética de 97,83% (587/600) é aceita com ressalva. A meta original de 98% não foi atingida. As 13 folhas rejeitadas ficam retidas, sem publicar voto.
- **D2.** `best_marked_option_v1` permanece nos dois modelos, inclusive com a limitação conhecida em rasuras concorrentes: uma opção rasurada mais favorável que o X da mesma linha é publicada.

### Revisão do diff em 26/12/2026

Revisão do próprio autor, sem segunda revisão independente. Banco descartável restaurado do schema do DEV, com a migration aplicada como `postgres`.

- Funções recriadas diferem da versão anterior somente no que a SAT-M01 pretende; donos, `SECURITY DEFINER`, configurações, ACLs, membros e privilégios de schema permaneceram.
- Modelo 02 indisponível por chamada direta: criação e troca por RPC recusadas (22023); escrita direta por `authenticated` negada. Só `postgres` libera `form_models`.
- Chamada de `sat04_save_research` sem `p_model`, como a do frontend atual, continua aceita.
- Abertura, confirmação e criação manual bloqueiam a linha da pesquisa; confirmação de operação vencida é recusada.
- Ledger SAT-05 e catálogo SAT-09 aprovados.

**R1, hash histórico, corrigido em 26/12/2026.** `satisfaction_history.snapshot` calcula o hash da linha inteira da pesquisa, e a coluna `form_model` o mudava: os recibos SAT-07 publicados antes da migration passariam a falhar com "Estado incorporado divergente". A migration agora redefine a função e retira `form_model` somente quando é `modelo_01`, o que reproduz a representação anterior. Outro modelo entra no hash. Nenhum recibo é recalculado ou alterado. A migration não estava aplicada em ambiente persistente quando foi editada (DEV em `20261223025341`; nenhum projeto Supabase remoto; C30 documentada em uma base anterior de 18 migrations).

Regressão em [`rehearse-sat07-migration.py`](../../../infra/local/rehearse-sat07-migration.py), último passo do job `identity-integration`, em Compose próprio: importa os ZIPs sintéticos v1 e v2 sem a migration, grava recibos e hashes, aplica-a e exige os mesmos valores; repete prévia, reserva e publicação sem mudança de dados; detecta alteração de nome, de resposta e de modelo; e recusa Modelo 02 no uso, no pacote e num plano adulterado. Em banco descartável local, o hash ficou igual antes e depois, com o mesmo dono, atributos e ACL da função.

### Condições para o DEV persistente

Leitura em 26/12/2026: 95 migrations, só `20261224120000` pendente; 19 pesquisas (3 históricas), 567 formulários, todos com 8 respostas; nenhum job ativo, operação vigente ou transação em andamento; 47 MB. A migration é incremental, transacional e sem reversão própria: correção adiante ou restauração. Exige GO específico.

### Procedimento no DEV, somente após GO

1. Conferir o checkout no SHA aprovado, o ledger com 95 migrations e nenhum job ativo ou operação aberta.
2. Anotar os totais da visão geral e conferir os recibos: `select count(*) filter (where receipt->'state' = satisfaction_history.snapshot(id)), count(*) from satisfaction_history.transfers where published_at is not null;` (leitura de 26/12: 3 de 3).
3. Gravar cópia do banco com `pg_dump -Fc` em pasta privada, fora do repositório.
4. Parar `satisfaction-worker` e `satisfaction-secondary`.
5. Aplicar somente `20261224120000`, com a entrada no ledger na mesma transação (`migration_batch` de [`local-dev.py`](../../../infra/local/local-dev.py), enviado ao `psql -v ON_ERROR_STOP=1` do contêiner do banco).
6. Repetir a consulta do passo 2, esperando o mesmo resultado, e conferir 96 migrations e `modelo_02` indisponível.
7. Marcar a imagem atual dos workers, reconstruir e subir somente os dois, com os mesmos arquivos Compose e de ambiente em uso.
8. Iniciar o frontend e seguir o roteiro abaixo.

Se o passo 5 falhar, a transação não deixa efeito. Se o passo 6 divergir, parar e restaurar a cópia.

### Roteiro de homologação da PR 1

Somente dados sintéticos, depois do procedimento acima. Preparação: conferir SHA, ledger com 96 migrations, imagens reconstruídas e frontend em `http://localhost:5173` (parado nesta data).

| # | Passo | Esperado |
| --- | --- | --- |
| H1 | Abrir pesquisas existentes, visão geral e resultados | Mesmos totais anotados antes da migration |
| H2 | Criar e editar pesquisa; lançar formulário manual | Funciona sem escolher modelo; 8 indicadores |
| H3 | Importar PDF sintético do Modelo 01 | Votos, comentário e recortes como antes |
| H4 | Revisar e recuperar uma página; desfazer | 8 indicadores; histórico preservado |
| H5 | Importar folha sintética do Modelo 02 numa pesquisa do Modelo 01 | Página retida com `incompatible_model`, nenhum voto |
| H6 | Consultar `satisfaction.form_models` e pesquisas | `modelo_02` indisponível; toda pesquisa em `modelo_01` |
| H7 | Repetir a prévia de um ZIP histórico já importado | Devolve o recibo, sem divergência. Sem o ZIP original, vale a consulta do passo 2 |

### Homologação humana em 27/12/2026

Realizada pelo mantenedor no localhost, sobre o SHA `4ef567d22ee2a011fee1b168186e3126ad16a349`, somente com dados sintéticos, um passo por vez. A preparação do DEV pessoal foi feita em 26/12/2026, com GO específico: cópia do banco restaurada e conferida, somente a migration `20261224120000` aplicada (ledger com 96), 3 recibos SAT-07 e totais iguais antes e depois, `modelo_02` indisponível e os dois workers reconstruídos. O resultado abaixo é o declarado pelo mantenedor, conferido no banco em somente leitura quando indicado. Não constitui review formal `APPROVED`, não autoriza merge nem deploy.

| # | Resultado | Observado |
| --- | --- | --- |
| H1 | Aprovado | Totais das pesquisas históricas inalterados |
| H2 | Aprovado | Banco: pesquisa criada e editada em `modelo_01`; um formulário manual com 8 respostas |
| H3 | Aprovado | Banco: duas páginas reconhecidas com os votos e o comentário esperados; a terceira retida por geometria, sem voto |
| H4 | Aprovado | Banco: recuperação gravada e desfeita, página novamente pendente, histórico preservado |
| H5 | Aprovado, com ressalva | Banco: folha retida, sem formulário nem voto. Motivo `rows`, e não o `incompatible_model` previsto |
| H6 | Aprovado | Sem escolha de modelo na interface. Banco: `modelo_02` indisponível e 20 pesquisas em `modelo_01` |
| H7 | Aprovado, com ressalva | Banco: 3 de 3 recibos iguais ao estado atual. A prévia dos ZIPs não foi repetida |

**Ressalva do H5.** O leitor do Modelo 01 recusou a folha na conferência da grade, antes de classificá-la como modelo incompatível. A jornada humana não exercitou o motivo `incompatible_model`; o resultado exigido, nenhum voto publicado, foi atendido.

**Ressalva do H7.** O mantenedor aceitou a consulta dos recibos no lugar da prévia, embora os ZIPs originais existam, para não habilitar o login do importador no DEV. A repetição de prévia, reserva e publicação após a migration foi executada somente no ensaio descartável da CI.

**Não executado.** Prova de campo com impressão e digitalização reais, medição na C30 e revisão independente. A PR 2 não foi iniciada e o Modelo 02 permanece indisponível. **PROD NO-GO.**

## SAT-M01 — PR 2

Conclusão funcional dos dois modelos, sobre `047e8f3` (PR #170 integrada, CI pós-merge 11/11). Sem mudança no leitor OMR, na regra `best_marked_option_v1` (D1 e D2 mantidas) ou no importador SAT-07. Somente dados sintéticos. Sem revisão independente. **PROD NO-GO.**

| Cobertura | Onde |
| --- | --- |
| Catálogos iguais aos do leitor, nomenclaturas, ponderação por votos válidos e ausência de votos válidos | `tests/satisfaction-models.test.tsx` |
| Envio do modelo, catálogo por modelo, pesquisa vazia e recorte misto na ponte do frontend; painel misto; seletor bloqueado | `tests/satisfaction-models.test.tsx` |
| Criação, troca enquanto vazia, bloqueio, manual, revisão, comentário, consolidado misto, Viewer e outra unidade, por Auth e RPC | `tests/integration/sat04.mjs` (CI) |
| Habilitação, indisponibilidade como correção adiante, catálogo exato, recuperação de página retida com o catálogo do modelo | `tests/integration/sat05-ledger.sql` (CI) |
| Recibos SAT-07 anteriores à SAT-M01 com a habilitação aplicada | `infra/local/rehearse-sat07-migration.py` (CI) |

As matrizes de calibração da PR 1 e a prova de capacidade da SAT-09 não foram repetidas. A integração e o navegador são executados somente na CI descartável; o resultado por SHA fica registrado na PR.

**Folha do modelo errado.** Nas amostras desta PR, a folha do Modelo 01 numa pesquisa do Modelo 02 é retida com `model02_grid`; a do Modelo 02 numa pesquisa do Modelo 01 foi retida com `rows` na homologação da PR 1. Nos dois casos nenhum voto é publicado. O motivo `incompatible_model` não é garantido.

### Habilitação no DEV, somente após GO

O frontend desta branch funciona no Modelo 01 sem a migration; escolher o Modelo 02 é recusado até ela ser aplicada. Os workers não mudam e não precisam ser reconstruídos.

1. Conferir o checkout no SHA da PR e o ledger com 96 migrations.
2. Gravar cópia do banco com `pg_dump -Fc` em pasta privada, fora do repositório.
3. Aplicar somente `20261227120000`, com a entrada no ledger na mesma transação (`migration_batch` de [`local-dev.py`](../../../infra/local/local-dev.py), enviado ao `psql -v ON_ERROR_STOP=1` do contêiner do banco).
4. Conferir 97 migrations e `modelo_02` disponível.
5. Recarregar o frontend em `http://localhost:5173`.

### Roteiro de homologação da PR 2

Somente dados sintéticos. Use uma unidade e uma referência (mês) sem pesquisas, para o consolidado ter só os dados do roteiro. PDFs em `tmp/satm01-homologacao/`, não versionados.

| # | Passo | Esperado |
| --- | --- | --- |
| H1 | Abrir pesquisas existentes e seus resultados | Identificadas como Modelo 01; totais e nomes das opções como antes |
| H2 | Criar a pesquisa A sem mudar o modelo e a pesquisa B escolhendo o Modelo 02; trocar B para o 01 e voltar ao 02 | Modelo exibido na lista e no cabeçalho; troca aceita enquanto vazia |
| H3 | Importar em B `H3-modelo02-preenchida.pdf` | Aviso do formulário esperado; 10 votos, 2 em cada opção; satisfação 40,0%; comentário pendente com recorte |
| H4 | Editar B | Seletor de modelo bloqueado, com a explicação |
| H5 | Importar em B `H5-folha-modelo01-na-pesquisa-02.pdf` | Página retida com o aviso da grade do Modelo 02; totais de B inalterados |
| H6 | Recuperar a página retida, revisar um voto da folha do H3, transcrever o comentário e desfazer a recuperação | 10 critérios e opções Ótimo a Péssimo; histórico com os mesmos nomes; desfazer devolve a pendência |
| H7 | Em A, lançar um formulário manual com 8 "Muito satisfeito" | 8 critérios; A com 100% |
| H8 | Abrir o consolidado da unidade e referência | 18 votos válidos; satisfação 66,7% (12 de 18, e não a média de 70%); nomes combinados no geral; critérios separados, 8 e 10 |

Os valores do H8 valem com H5 e H6 sem alterar os totais: a recuperação desfeita não conta e o voto revisado no H6 deve voltar ao valor original antes do H8.

### Habilitação no DEV pessoal em 27/12/2026

Com GO específico do mantenedor, sobre o SHA `1e9f8075c14be726ffdfcdce9c914f6ebc7a1f51`, somente a migration `20261227120000`. Antes: 96 migrations e nenhum job, operação ou tentativa ativos. A cópia privada do banco foi restaurada num contêiner sem rede, já removido: 0 erros, 48 tabelas, ledger e recibos iguais. Depois: 97 migrations, `modelo_02` disponível, 48 tabelas, totais de 20 pesquisas e 3 recibos SAT-07 sem alteração. Workers não reconstruídos, em execução e com o código do checkout; o logging deles não permite leitura. A leitura real do Modelo 02 foi conferida no H3.

### Homologação humana da PR 2 em 27/12/2026

Realizada pelo mantenedor no localhost, sobre o mesmo SHA, somente com dados sintéticos, um passo por vez. Não constitui review formal `APPROVED`, não autoriza merge nem deploy.

| # | Resultado | Observado |
| --- | --- | --- |
| H1 | Aprovado | Declarado pelo mantenedor |
| H2 | Aprovado | Banco: pesquisa do Modelo 02 criada, trocada para o 01 e de volta ao 02 enquanto vazia |
| H3 | Aprovado | Banco: 10 votos válidos, 2 em cada opção, comentário detectado |
| H4 | Aprovado | Declarado pelo mantenedor |
| H5 | Aprovado | Banco: folha do Modelo 01 retida com `model02_grid`, sem voto |
| H6 | **Parcial** | Recuperação com 10 critérios, nova decisão, marcas múltiplas e desfazer; histórico com os nomes do Modelo 02. A aba de revisão de votos não foi exercitada e o comentário não foi transcrito |
| H7 | **Não executado** | Nenhum formulário manual em H-M01 |
| H8 | **Não executado** | Consolidado misto não conferido na tela |

**Encerramento.** O mantenedor determinou considerar o restante pronto e encerrar a homologação (27/12/2026). Risco residual aceito: cadastro manual, revisão de votos, transcrição de comentário e consolidado misto da PR 2 não passaram por conferência humana. Manual, revisão, comentário e dados do consolidado misto têm testes por Auth e RPC na CI; o painel misto tem teste de componente; nenhum deles substitui a jornada na tela.

As pesquisas H-M01 e H-M02 do roteiro, inclusive as vazias criadas na unidade sem consumidor, permanecem no DEV pessoal. Sem prova de campo, medição na C30 ou revisão independente. **PROD NO-GO.**

## Filas operacionais · salvamentos · 29/12/2026

DEV pessoal, sessão do mantenedor, pesquisa sintética `OMR sintético R06 limpo` (89 fichas, 7 páginas em recuperação), navegador do aplicativo, sem rede entre cliente e servidor. Antes: `main` em `54056e9`. Depois: a correção. Três salvamentos por jornada, do clique em **Salvar e próximo** (ou **Manter pendente**) até os controles do próximo item aceitarem ação.

| Jornada | Controles liberados antes → depois | Gravação confirmada | Próximo item | Evidência exibida | Requisições até liberar |
| --- | --- | --- | --- | --- | --- |
| Comentários (campo, botões e contadores) | 10,5–10,7 s → 0,62–0,67 s | 0,23–0,29 s | 0,25–0,31 s | 1,9–2,9 s → 1,7–2,2 s | 109–112 → 7 |
| Votos | 9,9–10,8 s → 0,83–0,89 s | 0,41–0,43 s | 0,44–0,46 s | 1,4–1,7 s → 1,5 s | 104–109 → 6 |
| Recuperação | 2,5–2,6 s → 0,33–0,34 s | 0,09–0,12 s | 0,33–0,34 s | não medida → 1,1–2,1 s | 22–24 → 7–9 |

- A meta de liberar em até 1 s foi atingida nas três jornadas neste volume. A imagem da próxima folha chega depois dos controles.
- A carga inicial não mudou: cerca de 10 s em comentários e votos, cerca de 1 s na recuperação. **Atualizar fila** custa o mesmo que a carga (11,6 s em comentários).
- Sem medição na C30 ou com centenas de fichas reais. A redução demonstrada é de consultas remotas: depois de salvar, a quantidade delas não cresce com o total de fichas, o que decorre do código e dos testes. O processamento no navegador ainda percorre fichas e respostas; tempo e memória em pesquisas maiores não foram avaliados.
- [Testes das telas operacionais](../../../tests/satisfaction-main-queues.test.tsx): telas e adaptador reais, cliente Supabase sintético. Contra as telas da `main`, 8 dos 12 falham.
- Dados sintéticos alterados no DEV pela medição e pelo preparo: comentários transcritos (restam 30 pendentes), votos regravados com o mesmo valor, nove votos marcados como pendentes e decisões "Manter pendente" nas páginas em recuperação.
- Homologação humana: **NÃO EXECUTADA**. **PROD NO-GO.**

### Correções após a revisão independente · 29/12/2026

A revisão estática do Codex sobre `9ee91d25a0ad3021c4f3c7d13169bd4cea6fe3e0` deu **NO-GO** com os achados A01 a A09. Todos os defeitos funcionais (A01 a A06) foram reproduzidos em teste antes da correção, assim como a fila que ficava vazia ao esvaziar a última página, anterior a esta PR. Os [testes de consistência](../../../tests/satisfaction-main-consistency.test.tsx) usam telas e adaptador reais sobre um [servidor sintético](../../../tests/satisfaction-main-server.ts) que cria fichas, versiona respostas e comentário e aplica lote, desfazimento e descarte. PDF e recortes privados são substituídos: **as evidências não são validadas por esses testes**.

Filtros de comentários e votos valem para a pesquisa inteira. O limite de 100 é o tamanho de cada consulta intermediária, verificado com 130 formulários.

Medição repetida com o mesmo método, na mesma pesquisa, com três salvamentos por jornada:

| Jornada | Controles liberados | Gravação confirmada | Próximo item | Evidência exibida | Requisições até liberar |
| --- | --- | --- | --- | --- | --- |
| Comentários | 0,58–0,60 s | 0,23–0,26 s | 0,25–0,28 s | 1,6–1,8 s | 7 |
| Votos | 0,78–0,85 s | 0,41–0,43 s | 0,45–0,48 s | 1,4–1,5 s | 5–6 |
| Recuperação | 0,25–0,30 s | 0,08–0,12 s | 0,25–0,30 s | 0,75–0,80 s | 6–8 |

- Contadores atualizados junto com os controles e iguais aos de uma carga nova. Carga inicial inalterada: 9,5 s, 10,0 s e 0,8 s.
- No DEV, com o filtro de lote, uma página foi recuperada (criando a ficha), saiu da fila e a recuperação foi desfeita em seguida. Console sem erros.
- Dados sintéticos alterados: três comentários transcritos (restam 27 pendentes), três votos decididos (restam 6 pendentes), decisões "Manter pendente" e uma ficha criada e desfeita em uma página.
- Homologação humana: **NÃO EXECUTADA**. **PROD NO-GO.**

### Segunda revisão independente · 29/12/2026

A revisão do Codex sobre `4633adff94cd6de6bb6f53570f4f06b433dbd761` manteve **NO-GO** pelo achado N01. Corrigidos na mesma PR:

- **N01:** a confirmação aberta antes de uma mudança concorrente podia ser enviada com a versão nova. Ela agora fica presa à página e às versões em que foi aberta.
- **N02:** após releitura falha, abrir outra página apagava o aviso sem atualizar fila e contadores. Agora a navegação relê tudo, sem gravar.
- **N03:** **Atualizar fila** podia mostrar lista vazia quando outro operador esvaziava a última página.

Os oito casos novos de defeito falham sem a correção; o controle da confirmação sem mudança passa antes e depois. Uma asserção antiga, que nunca encontraria o botão, foi corrigida.

No DEV, com duas abas, a confirmação de desconsiderar foi invalidada após **Manter pendente** na outra aba; nada foi descartado. Um salvamento por jornada, repetido três vezes em votos: comentários 0,57 s, votos 0,74–1,02 s e recuperação 0,32–0,34 s, com 4 a 5 requisições à API até liberar (contagem só de `/rest/v1/`). Sem campanha completa: o caminho de salvamento não mudou. Homologação humana: **NÃO EXECUTADA**. **PROD NO-GO.**

### Aceite da PR #175 · 29/12/2026

Este registro prevalece sobre os "NÃO EXECUTADA" das subseções anteriores, escritas antes da homologação. O mantenedor concluiu e aprovou a homologação humana do SHA `e5861ca259e417d23251989a968450e3a87b9086`, nas três jornadas operacionais e na concorrência entre duas abas, e autorizou o merge. A revisão técnica independente do Codex foi aprovada, conforme informado pelo mantenedor. Aceite verbal [registrado na PR #175](https://github.com/bernardowillian/Gaucha-Gestao/pull/175), sem review formal `APPROVED` e sem segunda revisão humana. **PROD NO-GO.**

## R01 · Preenchimento indevido após desfazer recuperação · 29/12/2026

- **Defeito:** após desfazer a primeira recuperação, a [recuperação operacional](SAT06_NATIVE_FRONTEND.md#interface-operacional-e-rotas) abria os indicadores como **Em branco** e o comentário como **Não existe comentário**, com o salvamento já habilitado.
- **Causa:** o adaptador da tela convertia toda resposta sem alternativa em marca vazia, que significa Em branco. O desfazimento grava corretamente as respostas como excluídas. A situação do comentário era presumida pela existência da ficha. O banco não recebia Em branco antes de um novo salvamento.
- **Correção:** somente resposta `blank` aparece como Em branco. Pendente, inválida e excluída ficam sem decisão, inclusive quando decididas na revisão de votos de uma página recuperada. "Não existe comentário" só é presumido com a recuperação vigente. Sem migration ou mudança nas RPCs.
- **Desfazer uma segunda recuperação:** a tela mostra as respostas que o banco restaura da anterior.
- **Limites:** nesse último caso as marcas múltiplas da recuperação anterior não são restauradas, e um campo cuja alternativa final não mudou ainda pode mostrar as marcas da recuperação desfeita. A interface nativa não foi alterada. Respostas já salvas não foram corrigidas automaticamente.
- [Testes de regressão](../../../tests/satisfaction-main-consistency.test.tsx): telas e adaptador reais, servidor sintético. Três dos cinco casos falham sem a correção; cancelamento e novo salvamento são controles.
- Homologação humana: **NÃO EXECUTADA**. **PROD NO-GO.**

### Aceite da PR #176 · 29/12/2026

Este registro prevalece sobre o "NÃO EXECUTADA" acima. O mantenedor homologou o SHA `1018963282a32ecabfee6c7abcd76401eb3b03ce`: primeiro desfazimento com 8 de 8 critérios aprovados e restauração de comentários com 5 de 5, sem ressalvas. Autorizou explicitamente o merge da [PR #176](https://github.com/bernardowillian/Gaucha-Gestao/pull/176). Aceite verbal, sem review formal `APPROVED`. **PROD NO-GO.**

## R02 · Restauração integral da recuperação anterior · 29/12/2026

- **Regra:** [desfazer restaura a recuperação anterior](SAT06_NATIVE_FRONTEND.md#desfazer-restaura-a-recuperação-anterior).
- **Defeito:** ao desfazer uma segunda recuperação, a tela usava as marcas do último `save`, justamente o desfeito. Com a mesma alternativa consolidada voltavam as marcas desfeitas; com alternativa diferente sumiam as marcas anteriores. **Não existe comentário** voltava como não informado.
- **Causa:** o adaptador identificava as marcas apenas pela versão da resposta, que só muda com o estado ou a alternativa final, e ignorava os desfazimentos do histórico.
- **Correção:** somente no frontend. Sem migration, sem mudança de RPC, schema ou autorização e sem alterar dados. O `page_history` já devolvido por `sat04_form` é suficiente para decisões gravadas com marcas.
- **Antes, no DEV:** pesquisa sintética `OMR sintético R06 fluxo`, tela operacional com hash e RPCs reais. Com Satisfeito + Razoável seguido de Satisfeito + Insatisfeito, desfazer mostrou Satisfeito + Insatisfeito. Com Satisfeito + Razoável seguido de Insatisfeito, mostrou só Satisfeito e comentário não informado.
- **Depois, no DEV:** as mesmas páginas mostraram Satisfeito + Razoável e a situação anterior do comentário. Salvar sem editar persistiu as duas marcas e "none". Salvamento, desfazimento e novo salvamento em outra página restauraram a primeira recuperação nas duas vezes, com todas as decisões no histórico.
- [Regressões](../../../tests/satisfaction-main-consistency.test.tsx): quatro dos dez casos novos falham sem a correção. O servidor sintético passou a ordenar marcas pelo enum, devolver os campos do histórico, restaurar o comentário e recusar desfazimento após revisão, como a RPC. A [prova do ledger](../../../tests/integration/sat05-ledger.sql) confere em PostgreSQL os campos do histórico usados na reconstrução.
- **Expectativa alterada:** o caso do R01 que desfaz uma segunda recuperação passou a esperar **Não existe comentário**, registrado na anterior, em vez de não informado.
- **Limites:** salvamentos sem marcas registradas (formato SAT-05 anterior e histórico importado) não permitem reconstruir múltiplas, e a tela mostra a alternativa gravada. A interface nativa não foi alterada.
- Homologação humana: **NÃO EXECUTADA**. **PROD NO-GO.**

## R02 · Aceite humano da PR #177 · 29/12/2026

Este registro atualiza a linha "Homologação humana: NÃO EXECUTADA" da seção anterior, escrita antes do aceite. Fonte: comentário do mantenedor na [PR #177](https://github.com/bernardowillian/Gaucha-Gestao/pull/177).

- SHA homologado `6ef9ebf7f63810eaf8dcf2684fbbd2ae58816f90`: 11/11 critérios aprovados (cenário A 6/6, cenário B 5/5), sem ressalvas.
- O mantenedor autorizou explicitamente o merge. Aceite verbal registrado pelo agente executor; **não há review formal `APPROVED`**, e o aceite não se estende a outra PR.

## Desempenho da RLS · escopo de leitura por unidade · 29/12/2026

- **Causa:** `sat04_read` avaliava `satisfaction.allowed` por pesquisa e cada subconsulta de RLS repetia a varredura. No `EXPLAIN ANALYZE` de uma ficha com 125 pesquisas, cinco varreduras somavam o tempo da consulta.
- **Correção:** [escopo de leitura por unidade](SAT04_POSTGRESQL.md#escopo-de-leitura-por-unidade), sem mudança de interface, RPC ou dados.
- **Medição:** [script](../../../tests/performance/satisfaction-rls.sql), PostgreSQL 17 do DEV pessoal, 100 migrations antes e 101 depois, mesmo conjunto sintético, unidade, gestor, sessão e parâmetros, 9 unidades no banco, mediana de 7 execuções em ms. Chamada pelo papel `authenticated`, sem HTTP.

| Operação | 25 antes → depois | 125 antes → depois | `allowed` com 125 |
| --- | --- | --- | --- |
| `sat04_form` | 151 → 64 | 705 → 67 | 626 → 54 |
| `sat04_forms` | 111 → 40 | 420 → 41 | 379 → 36 |
| `sat04_dashboard` | 179 → 84 | 836 → 90 | 752 → 72 |
| `sat06_overview` | 287 → 107 | 1427 → 128 | 1250 → 90 |
| `sat06_batches` | 81 → 43 | 411 → 35 | 375 → 27 |
| `sat06_pages` | 124 → 103 | 229 → 110 | 205 → 89 |
| `sat04_create_manual` | 88 → 69 | 308 → 73 | 276 → 60 |
| `sat04_review_answer` | 211 → 102 | 987 → 110 | 887 → 91 |
| `sat05_decide_page` | 82 → 85 | 79 → 87 | 0 → 0 |

- **Autorização:** a [matriz](../../../tests/satisfaction-rls-database.test.ts) compara, no mesmo banco antes e depois da migration, linhas visíveis, `in_scope` das seis permissões e o resultado de leituras e escritas pelas RPCs para 18 contextos, inclusive outra unidade, setor, perfil e atribuição inativos, sessão ausente, expirada, revogada, alheia ou anônima, credencial temporária e identidade técnica. Sem divergência.
- **Limites:** o ganho não se aplica a `sat05_decide_page`, que não passava por essa política. O carregamento das filas segue com um `sat04_form` por ficha. Sem medição na C30. Homologação operacional de desempenho a coordenar com a próxima otimização. **PROD NO-GO.**

## Filas operacionais · carga inicial · 30/12/2026

- **Causa medida:** Comentários e Revisão de votos pediam um `sat04_form` por ficha antes de mostrar qualquer item. As RPCs de resumo não devolvem respostas nem situação do comentário.
- **Correção:** somente na [interface operacional](SAT06_NATIVE_FRONTEND.md#filas-operacionais-após-salvar--29122026), sem RPC, RLS, migration ou dependência nova.
- **Método:** DEV pessoal, `main` em `5e11a23` antes, mesma pesquisa sintética (240 páginas, 220 fichas, 20 páginas rejeitadas, 80 comentários, 59 votos pendentes), usuário gestor sintético, Chromium em 1366×900, sem rede entre cliente e servidor. Tempo da navegação até os controles do primeiro item aceitarem ação, sem contar a renderização do PDF. Requisições a `/rest/v1/`.

| Fila | Primeiro item, antes → depois | Requisições até operar | Atualizar fila | Filtro | Fila completa depois |
| --- | --- | --- | --- | --- | --- |
| Comentários | 7,9–8,1 s → 1,1–1,2 s | 248 → 42 | 7,8 → 0,9 s | 8,3 → 1,1 s | 9,2–10,0 s |
| Votos | 8,4–8,7 s → 0,9 s | 247 → 37 | 9,7 → 0,8 s | não medido → 0,7 s | 7,0–8,7 s |
| Recuperação | 0,5 s → 0,4 s | 22 → 22 | 0,5 → 0,4 s | 0,3 → 0,3 s | 0,4 s |

- O total de consultas não mudou: cerca de 250 por carga completa. A fila completa leva até cerca de 1,5 s a mais que antes, pelo intervalo entre atualizações da tela.
- Com a fila ainda chegando: salvar e avançar em 0,8–0,9 s e pular em 0,1–0,3 s. Com ela completa: 0,5–0,6 s e 0,1–0,2 s.
- [Testes](../../../tests/satisfaction-main-progressive.test.tsx): telas e adaptador reais, servidor sintético, até 240 formulários.
- **Limites:** contadores, navegação além do que já chegou e filtros sem item no início da fila esperam a leitura correspondente, até o tempo da carga completa. O custo total cresce com o número de fichas. Sem medição na C30. **PROD NO-GO.**
- **Dados criados no DEV:** pesquisa `Perf filas 240 sintética` e um usuário `sat-perf-…@example.test`, gestor da unidade sintética A, mantidos para a homologação.

## Filas operacionais · Atualizar fila e recortes · 30/12/2026

- **Causas:** **Atualizar fila** só liberava a tela quando a carga em ordem alcançava o item aberto. Cada recorte relia a ficha com `sat04_form` antes de `sat06_evidence`.
- **Correção:** somente na [interface operacional](SAT06_NATIVE_FRONTEND.md#filas-operacionais-após-salvar--29122026), sem RPC, RLS, migration ou dependência nova.
- **Método:** DEV pessoal, `main` em `c1570d4` contra a candidata, pesquisa sintética `Bench filas 431 sintética` (431 fichas, 9 PDFs), usuário gestor sintético, build de produção, Chromium sem interface em 1366×900, mesma origem, HTTP/1.1, sem latência adicionada. Duas repetições por versão.

| Cenário | Antes | Depois |
| --- | --- | --- |
| Atualizar fila em Votos, formulário 333 aberto: item operável | 10,5–12,1 s | 1,1–1,4 s |
| Idem: Anterior e próximo liberados | 10,5–12,1 s | 10,9–12,8 s |
| Atualizar fila em Votos, formulário 5 | 1,1–1,3 s | 1,1–1,3 s |
| Atualizar fila em Comentários, formulário 5 | 1,1 s | 1,2–1,3 s |
| Recorte de voto ao pular ou voltar | 396–430 ms, 1 `sat04_form` | 313–350 ms, 0 |
| Salvar e próximo em Votos, até o recorte | 679 ms, 2 `sat04_form` | 579–646 ms, 1 |
| Recorte de comentário | 558–580 ms, 2 `sat04_form` | 444–579 ms, 1 |

- **Abertura e carga completa:** sem mudança de caminho além de uma consulta a menos. Quatro aberturas alternadas por versão, com pendente tardio, ficaram entre 11,3 e 14,4 s na candidata e 13,0 e 14,7 s na base. A carga completa variou de 13 a 19 s nas duas, sem lado consistente.
- [Testes de atualização](../../../tests/satisfaction-main-refresh.test.tsx) e [de recortes](../../../tests/satisfaction-main-crops.test.tsx): telas e adaptador reais, servidor sintético.
- **Limites:** abrir Votos com o primeiro pendente no fim da ordem continua perto do tempo da carga completa. A navegação após **Atualizar fila** em item tardio espera a carga. O custo de autorização de `sat06_evidence` não mudou. Sem medição na C30, onde a causa da demora de cerca de 6 s por recorte segue sem confirmação. **PROD NO-GO.**

## B2 · Localização dos recortes PNG por UUID · 31/12/2026

A [migration incremental](../../../supabase/migrations/20261231124500_sat_evidence_uuid_lookup.sql) acrescenta a igualdade por UUID ao ramo de PNG de `satisfaction_control.published_object_read(text,text)`. A conversão exige o formato canônico dentro do `CASE`. A igualdade textual e todas as condições de publicação e autorização continuam obrigatórias. Sem índice novo, mudança no frontend, worker ou contrato público.

### Equivalência

A [matriz em PGlite](../../../tests/satisfaction-rls-database.test.ts) executa as mesmas asserções antes e depois de instalar a migration. Para reproduzir, execute `npm test -- tests/satisfaction-rls-database.test.ts`. Os cenários de revogação e integridade usam transações revertidas na instância em memória.

| Cenário | Função antes e depois |
| --- | --- |
| PNG verificado, tentativa completa, gestor ou viewer da unidade, viewer global ou administrador | `true` |
| Outra pesquisa na unidade B | `false` para gestor A, `true` para gestor B |
| Unidade indevida, inativa, atribuição de setor sem alcance, sem papel, outro módulo, perfil ou atribuição inativos | `false` |
| Sessão ausente, expirada, revogada, de terceiro ou sem claim de sessão, anônimo, identidade técnica, credencial temporária ou geração divergente | `false` |
| PNG sem verificação ou tentativa incompleta (falha) | `false` |
| UUID inexistente, maiúsculo, sem hífens ou inválido, extensão errada ou maiúscula, caminho, espaços, sufixo, quebra de linha, nome vazio ou nulo | `false`, sem exceção de conversão |
| Bucket nulo e nome válido autorizado | `null` |
| Atribuição revogada entre leitura e download | RPC e política de GET deixam de retornar a linha |

No DEV pessoal, a comparação de `pg_proc` sem `prosrc` manteve OID, assinatura, retorno booleano, proprietário `postgres`, SQL `VOLATILE`, execução como invocador, `search_path` vazio e EXECUTE somente para `postgres` e `satisfaction_storage_executor`. Mesmas políticas, ACLs das relações e flags de RLS. Conferidos os resultados ordenados completos da RPC e as continuações a partir de cada UUID da página de nove PNGs e de uma página com três candidatos históricos. Os testes de evidência e recortes cobrem a prioridade de comentário, indicador e a troca de imagem.

### Medição no DEV pessoal

Base `27aba75` com 101 migrations até `20261229120000` e a mesma aplicação com 102 até `20261231124500`. PostgreSQL 17.6, gestor sintético, pesquisa com 431 fichas e 3.879 PNGs. As séries são sequenciais, com 20 amostras por cenário e versão. Cada célula mostra **mediana / P95 / máximo**, em ms salvo contagens. P95 é o 19º valor em ordem crescente. As medianas de etapas não são aditivas.

| PostgreSQL, uma chamada de sat06_evidence | Antes | Depois |
| --- | --- | --- |
| Execução SQL | 179,0 / 214,6 / 279,7 | 39,9 / 41,0 / 42,8 |
| Tempo acumulado em published_object_read | 167,3 / 200,9 / 260,7 | 28,5 / 29,6 / 31,4 |
| Blocos compartilhados (hits + leituras) | 12.435 em todas | 2.481 em todas |
| Chamadas de published_object_read | 9 em todas | 9 em todas |
| Chamadas de has_unit_permission | 135 em todas | 27 em todas |

Para reproduzir em cada versão, use a primeira ficha por `document_id, page_number` da pesquisa sintética, com claims da sessão de teste admitida. Em transação com `SET LOCAL track_functions = 'all'`, use `SET LOCAL ROLE authenticated` e `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM public.sat06_evidence(:'research', :'document', :page)`. Descarte um aquecimento. Após cada chamada, faça `RESET ROLE` e calcule as diferenças de `calls` e `total_time` em `pg_stat_xact_user_functions`. Retorne ao papel da chamada seguinte e finalize com `ROLLBACK`.

Para inspecionar o plano interno, use o corpo SQL instalado com bucket literal `'satisfaction-evidence'` e `$1` no lugar de `p_name`, sob `satisfaction_storage_executor`, com as mesmas claims e `SET LOCAL plan_cache_mode = force_generic_plan`. Execute `PREPARE probe(text) AS ...` e `EXPLAIN (ANALYZE, BUFFERS) EXECUTE probe(:'key')` para a primeira chave em ordem de UUID. O nó de evidência passou de `Bitmap Heap Scan` (158 hits, 319 linhas removidas pelo filtro em média por execução do nó) para `Index Scan using evidence_pkey` (3 hits, uma linha, zero descartes), com `Index Cond` sobre o `CASE` parametrizado. A redução de verificações vem da localização direta do registro.

### Navegador e Storage

Chromium sem interface no Vite local. Abrir a pesquisa sintética em `/satisfaction#pesquisas/<id>/revisao?visao=all` e depois em `/satisfaction#pesquisas/<id>/comentarios`. Para cada série, reabrir a tela, esperar a primeira imagem, repouso da rede e mais 1,5 s. Acionar **Pular** 20 vezes, após a liberação do botão e 90 ms de intervalo. Medir com `performance.now()` do clique até o evento `load` da nova imagem de recorte no Shadow DOM. É uma aproximação da apresentação, sem medir a pintura física. Usar `PerformanceResourceTiming` para a RPC e o GET autenticado. A apresentação começa em `responseEnd` do GET. O total inclui também o tempo até a RPC e a seleção até o início do GET.

A carga controlada repete leituras de fila em grupos de quatro `sat04_form` simultâneos sobre a primeira página de `sat04_forms`, até o fim da série. Isso mantém concorrência estável mesmo quando o carregamento progressivo termina. Sem carga adicional, o editor de Comentários ainda lê uma ficha por navegação. Não houve gravações de respostas.

| PNG | Versão | Clique até RPC | sat06_evidence | Seleção | GET | Apresentação | Total |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Votos sem carga | Antes | 29,0/31,3/37,6 | 207,1/238,4/245,0 | 1,0/1,3/1,3 | 220,2/267,6/337,0 | 5,0/6,3/13,2 | 470,5/518,8/575,3 |
| Votos sem carga | B2 | 27,1/28,8/32,0 | 51,0/56,4/56,7 | 0,9/1,0/1,1 | 64,0/71,1/71,6 | 4,8/6,9/7,4 | 148,2/159,5/163,1 |
| Votos com carga | Antes | 46,2/64,0/65,4 | 345,3/386,1/414,3 | 1,6/3,2/5,2 | 195,6/235,1/241,7 | 8,6/20,8/48,3 | 585,7/711,7/731,8 |
| Votos com carga | B2 | 36,0/61,6/62,6 | 82,9/106,4/165,6 | 1,4/6,7/7,5 | 97,8/151,9/155,8 | 7,4/14,8/41,1 | 233,6/295,2/372,7 |
| Comentários sem carga | Antes | 152,5/199,4/203,2 | 252,5/309,5/315,7 | 1,0/2,9/12,4 | 255,6/308,4/327,7 | 5,7/9,9/22,0 | 672,6/749,6/750,0 |
| Comentários sem carga | B2 | 154,9/174,0/174,8 | 68,6/81,7/92,0 | 1,2/2,0/2,0 | 86,6/106,2/109,1 | 5,3/9,0/14,9 | 314,5/355,4/362,5 |
| Comentários com carga | Antes | 263,0/329,0/353,6 | 379,6/413,1/416,0 | 2,5/12,4/40,5 | 255,6/309,6/328,6 | 16,6/55,7/65,2 | 931,0/1024,2/1028,8 |
| Comentários com carga | B2 | 213,5/265,5/272,9 | 79,4/100,6/103,7 | 1,5/3,2/4,7 | 128,1/177,9/187,4 | 10,1/20,7/35,6 | 425,9/525,2/540,1 |

Os controles usam o mesmo cliente autenticado no navegador, com e sem a mesma carga. Para o PDF da primeira ficha, medir de `sat05_progress` até receber o blob, sem rasterização. Para o primeiro comentário histórico por UUID de asset, usar `focusedEvidence` com foco `comment`, `fetchPrivateObject` e `Image.decode()`. Esses totais excluem a navegação da interface.

| Controle | Versão | Consulta | GET até blob | Decodificação | Total |
| --- | --- | --- | --- | --- | --- |
| PDF sem carga | Antes | 44,6/56,7/63,7 | 176,1/203,3/205,6 | — | 223,2/252,0/255,7 |
| PDF sem carga | B2 | 34,6/40,6/42,2 | 155,8/169,2/174,7 | — | 193,0/204,1/209,4 |
| PDF com carga | Antes | 62,2/84,6/90,7 | 266,9/332,5/336,2 | — | 342,5/401,1/404,6 |
| PDF com carga | B2 | 61,0/74,3/75,8 | 252,0/289,4/312,5 | — | 316,8/358,6/365,2 |
| JPEG sem carga | Antes | 12,9/15,1/18,5 | 59,8/71,3/83,4 | 1,4/2,4/2,6 | 73,8/86,4/103,1 |
| JPEG sem carga | B2 | 12,4/14,8/15,9 | 58,4/60,6/71,7 | 1,4/1,9/2,1 | 72,5/74,9/89,4 |
| JPEG com carga | Antes | 15,5/20,0/20,8 | 84,9/100,7/104,3 | 1,8/2,7/3,1 | 103,2/117,0/125,4 |
| JPEG com carga | B2 | 19,8/26,7/45,1 | 95,6/136,8/146,0 | 2,6/4,1/5,2 | 118,1/163,7/172,8 |

Em ambas as versões, o GET autenticado de PNG retornou HTTP 200. Após nova consulta autorizada e encerramento local da sessão sintética, o GET da mesma chave com a credencial anterior retornou HTTP 401. Mantidos os 10.820 registros de evidência, 13 objetos históricos (3 PDFs e 10 JPEGs) e 1.230 fichas, com comparação de conteúdo no banco e de identificadores, nomes e versões no Storage. `track_functions` permaneceu em `none` fora da transação.

### Interpretação e limites

- A mediana SQL caiu 77,7%. Do clique até a imagem, a queda foi de 68,5% e 60,1% em Votos, e de 53,2% e 54,3% em Comentários, respectivamente sem e com carga. Em Comentários, o tempo anterior à RPC continua sendo a maior parcela da mediana.
- As séries são curtas e não intercaladas. O notebook não estava isolado de carga de CPU, inclusive de um teste PGlite durante parte da baseline. Os controles também variaram, com piora do JPEG sob carga. A primeira série experimental da B1 já mostrara maior dispersão. Os 82,35% pareados da segunda série da B1 se referiam a expressões SQL experimentais.
- O maior P95 de PNG após a mudança foi 525,2 ms. O DEV não reproduziu os seis segundos da C30. A meta operacional de um segundo continua sem comprovação nesse ambiente. A abertura inicial e o fluxo de gravação não foram medidos aqui.
- Manter B3 condicionada a uma medição autorizada que mostre custo relevante dos candidatos. Se predominar o GET, separar a autorização SQL do tempo do serviço Storage e da transferência. Sem acesso à C30, deploy ou liberação operacional. **PROD NO-GO**.

## C1 · consultas de Votos e Comentários

A [migration](../../../supabase/migrations/20261231160000_sat06_queues.sql) e o [contrato SAT-06](SAT06_NATIVE_FRONTEND.md#c1--consultas-paginadas-das-filas) mantêm as RPCs anteriores. A [matriz em memória](../../../tests/satisfaction-rls-database.test.ts) compara as linhas antes e depois das duas alterações de SELECT. Compara também ordem e numeração com `sat04_forms` e `sat04_form`, última tentativa, filtros, publicação, retenção, mudança de posição e revogação. A [integração HTTP](../../../tests/integration/sat04.mjs) cobre ACL, IDs cruzados, seleção e leitura simultânea à decisão.

### Medição SQL no DEV pessoal

PostgreSQL 17.6, base `a10189c`, 1.230 fichas. Executar o [ensaio](../../../tests/performance/satisfaction-queues.sql) com `docker exec -i gaucha-gestao-local-db-1 psql -XqAt -U postgres -d postgres -v legacy=0 < tests/performance/satisfaction-queues.sql`. A linha de base usou `legacy=1` antes de aplicar C1. O script cria uma sessão sintética de gestor com escopo unitário e uma pesquisa pequena dentro de transação desfeita. As pesquisas existentes foram somente lidas. A fixture “240” tinha 220 fichas. O controle de 12 foi medido separadamente na base anterior.

O ensaio anterior soma o tempo SQL em série de páginas, documentos sem página, duas enumerações de fichas e detalhes, até o grupo de quatro com a primeira pendência ou até concluir. As duas filas compartilham a mesma sequência neste ensaio, pois as pesquisas só têm importadas. A aplicação real paraleliza quatro detalhes e intercala pausas. Não há transporte, montagem no navegador, abertura do editor, histórico ou recortes na medição. Bytes são o tamanho textual de JSONB. A primeira execução não implica cache frio do servidor. Não houve limpeza de caches. Testes locais também rodaram durante parte da linha de base.

| Fichas | Marco anterior | Chamadas | Bytes | Primeira (ms) | Mediana (ms) | P95 e máximo (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 12 | Primeiro voto / comentário | 8 | 22.186 | 291 | 293 | 332 |
| 12 | Integral | 16 | 40.955 | 666 | 666 | 742 |
| 220 | Primeiro voto | 14 | 228.438 | 3.089 | 838 | 3.089 |
| 220 | Primeiro comentário | 22 | 269.702 | 5.413 | 1.605 | 5.413 |
| 220 | Integral | 232 | 1.264.897 | 24.669 | 19.523 | 24.669 |
| 431 | Primeiro voto | 355 | 1.969.721 | 27.108 | 30.977 | 39.444 |
| 431 | Primeiro comentário | 40 | 458.763 | 3.347 | 3.347 | 4.140 |
| 431 | Integral | 451 | 2.397.571 | 33.228 | 40.348 | 49.806 |

Cinco repetições por tamanho na base anterior, portanto P95 empírico igual ao máximo. Em C1, 21 por cenário e fila, percentil discreto. Cada linha abaixo mede **uma chamada**, incluindo totais e, quando pedida, localização e página correspondente. A seleção usa a primeira, a central ou a última pendência. A página posterior começa em 30. O filtro amplo traz todos os votos ou todos os comentários elegíveis. O seletivo restringe à ficha da última pendência.

Em cada célula de tempo, a ordem é primeira execução do cenário / mediana / P95 / máximo. A escolha prévia dos alvos já aquece o plano.

| Fichas | Cenário | Votos (ms) | Comentários (ms) | Bytes V / C |
| ---: | --- | ---: | ---: | ---: |
| 12 | inicial | 81.3 / 78.8 / 94.9 / 96.1 | 57.9 / 56.9 / 75.1 / 95.1 | 18475 / 2078 |
| 220 | inicial | 103.3 / 104.2 / 115.3 / 116.6 | 69.8 / 68.1 / 75.1 / 80.2 | 23884 / 19797 |
| 431 | ampla | 122.3 / 116.1 / 122.3 / 123.9 | 71.6 / 72.9 / 79.4 / 81.9 | 24295 / 20344 |
| 431 | fim | 152.2 / 115.3 / 123.3 / 152.2 | 72.2 / 73.2 / 76.6 / 85.6 | 9600 / 11310 |
| 431 | inicial | 121.4 / 116.9 / 123.8 / 128.4 | 73.2 / 73.5 / 81.5 / 86.1 | 23836 / 19786 |
| 431 | início | 123.1 / 117.6 / 132.7 / 145.5 | 71.8 / 72.7 / 79.0 / 79.7 | 24614 / 20434 |
| 431 | meio | 121.0 / 116.5 / 125.3 / 130.1 | 72.0 / 72.6 / 77.1 / 79.6 | 24627 / 20471 |
| 431 | posterior | 125.1 / 118.0 / 130.7 / 133.4 | 71.8 / 73.5 / 82.5 / 101.9 | 8818 / 19821 |
| 431 | seletiva | 99.2 / 95.3 / 99.2 / 115.2 | 65.4 / 65.3 / 67.4 / 73.1 | 912 / 798 |
| 431 | fim sob carga | 126.4 / 125.8 / 156.1 / 169.5 | 78.0 / 75.2 / 101.5 / 103.4 | 9600 / 11310 |
| 431 | inicial sob carga | 121.6 / 122.1 / 150.3 / 217.4 | 80.3 / 77.1 / 127.8 / 130.9 | 23836 / 19786 |

Na carga concorrente, uma segunda sessão sintética leu quatro vezes as primeiras 100 fichas por `sat04_form`. Ambas as transações terminaram em rollback. A primeira tentativa de criar dois gestores em paralelo encontrou o lock de serialização de autoridade. A amostra válida usou a atribuição de teste já existente para a sessão de carga.

### Planos e limites

No ensaio inicial de 431 fichas com as políticas antigas, o plano de Votos gastou 855 ms na varredura das 367 revisões. Juntas, as duas consultas fizeram 460 chamadas de `in_scope` e 1.032 de `allowed`. Para inspecionar o plano interno, executar o corpo de cada RPC com os padrões e o UUID da pesquisa sob `satisfaction_domain_executor`, com a sessão sintética admitida, `track_functions=all`, `EXPLAIN (ANALYZE, BUFFERS)` e deltas de `pg_stat_xact_user_functions`. A chamada externa isolada oculta o plano interno.

Após C1, os dois planos somaram 17 chamadas de `authorized_units` e 136 de `allowed` (153 ms inclusivos nesta amostra), sem `in_scope` por linha. Votos usou junções por hash, última leitura por indicador, ordenação em memória de 3.448 respostas (902 kB) e janela para posição. Foram 8.936 acertos de buffers compartilhados em 117,2 ms. Comentários numerou 431 fichas, com ordenação de 107 kB, 5.106 acertos em 67,2 ms. Sem leitura de disco ou temporários nesses planos aquecidos.

A página limita a transferência, mas totais exatos e numeração ainda percorrem o conjunto autorizado. O custo de autorização depende das unidades. Entre 220 e 431 fichas a mediana inicial aumentou 12,7 ms em Votos e 5,4 ms em Comentários. Isso sustenta a integração experimental da C2 no volume testado. Não extrapolar para filas maiores, cache frio, mais operadores ou latência ponta a ponta na C30.
