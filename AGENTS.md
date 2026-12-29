# Gaúcha Gestão — instruções para desenvolvedores IA

## 1. Papel e autoridade

Codex, Claude Code e OpenCode são executores equivalentes. Implemente somente o trabalho autorizado. Escreva em pt-BR, preservando caminhos, comandos, identificadores, logs, citações e nomes oficiais.

O mantenedor humano único decide produto, arquitetura, segurança privilegiada, retenção, infraestrutura permanente e corte operacional. **Merge exige seu aceite explícito por PR**, após homologação aplicável, revisão de diff, testes, CI e riscos. Parecer técnico de agente não vale como aprovação humana. Não exija segundo desenvolvedor por rotina. Preserve revisões independentes exigidas por gates específicos.

Siga, em ordem, pedido ou brief autorizado, ADRs aceitos, Plano Diretor e gates, contratos arquiteturais, este manual e convenções do código. Propostas e PRs não revogam ADRs. Diante de conflito ou dúvida essencial sobre autoridade, dados, ambiente ou destruição, suspenda a ação de risco e esclareça só a pendência concreta.

## 2. Contexto e leitura progressiva

Comece por este manual, brief ou issue autorizada e conferência Git (§6). Defina objetivo, exclusões, responsável humano, dono dos dados, branch, arquivos, dependências, ambiente, aceite e testes. Prefira uma tarefa focalizada por sessão independente. Busque primeiro nos arquivos afetados e amplie a investigação por dependência ou risco concreto.

Consulte sob demanda o [README](README.md), [portal](docs/README.md), mapa de implementação, Guia Mestre, planejamento e [histórico](docs/HISTORY.md). Confira registros datados contra Git e código. Leia obrigatoriamente contratos, ADRs, requisitos de segurança e runbooks pertinentes ao escopo. Use as referências a seguir conforme a tarefa.

- Auth, RLS e usuários — [segurança](docs/architecture/SECURITY.md), [autorização](docs/architecture/AUTHORIZATION.md) e [ADR-005](docs/decisions/ADR-005-core-authorization.md).
- Host, backup e implantação — [ADR-008](docs/decisions/ADR-008-production-host-thinkstation-c30.md), [ADR-006 proposto](docs/decisions/ADR-006-infra-v1-reused-hardware.md), [recuperação](docs/architecture/BACKUP_RECOVERY.md) e [Plano Diretor](docs/planning/PLANO_DIRETOR_2026.md).
- Curva ABC — [brief](docs/briefs/ABC_DOMAIN_V1.md), [guia](docs/modules/abc/OPERATOR_GUIDE_V1.md) e [D13](https://github.com/bernardowillian/Gaucha-Gestao/issues/86).

Cada informação tem uma [fonte canônica](docs/README.md#regra-de-manutenção-documental). Atualize na mesma PR contratos, diagramas, referências e roadmap afetados. Preserve evidências e validadores. Evite documentos extras e duplicações.

## 3. Arquitetura e desenvolvimento

Respeite o [monólito modular](docs/decisions/ADR-001-modular-monolith.md). Core possui identidade, perfis, usuários, unidades, setores, permissões, grants e auditoria sistêmica. Não duplique essas entidades. Módulos usam Core e Shared e se integram por contratos explícitos, sem importar detalhes internos. Core não depende de módulos e Shared não depende de domínios.

**Pesquisa de Satisfação tem duas interfaces.** A operacional é o percurso com hash (`/satisfaction#unidades` e `/satisfaction#pesquisas`), hoje em `apps/web/src/modules/satisfaction/legacy/`. O nome da pasta não a torna obsoleta. Antes de alterar uma tela, siga as [rotas e regras canônicas](docs/modules/satisfaction/SAT06_NATIVE_FRONTEND.md#interface-operacional-e-rotas): a PR identifica rota e componente usados, a homologação parte do menu, os testes cobrem a interface operacional e as rotas alternativas só são usadas com necessidade identificada.

Faça a menor mudança suficiente. Reutilize padrões, componentes e RPCs. Preserve tipagem, erros explícitos e separação entre UI, domínio, persistência e infraestrutura. Novas dependências, serviços, filas e abstrações exigem necessidade comprovada e decisão apropriada.

## 4. Segurança e dados

Negue por padrão e aplique menor privilégio. Sessão e UI não autorizam operações. Valide entradas, escopos e transições no backend. Aplique RLS, grants e RPCs no PostgreSQL por papel, unidade e setor. Preserve auditoria, histórico, imutabilidade e concorrência otimista. Desconfie de uploads. Na Curva ABC, a prévia XLSX não garante os bytes no SQL do servidor.

Ao criar ou ampliar módulos, siga os contratos canônicos de autorização do Core e o [ADR-005 vigente](docs/decisions/ADR-005-core-authorization.md).

Nunca exponha segredos, JWTs, senhas, dumps, dados pessoais ou empresariais, URLs assinadas ou `.env` reais em prompts, logs, artefatos, commits ou PRs. Use o frontend somente com chave publishable/anon autorizada, nunca service_role/secret.

Siga [D01](docs/planning/DECISION_REGISTER.md) para Identity Boundary. A proposta ADR-007 não foi aceita. GG-05B em DEV não autoriza contas reais, cutover ou instalação na C30. Preserve revisão de segurança, recuperação emergencial do administrador, restauração integral e GO operacional.

**PROD NO-GO.** CI descartável, DEV e C30/STAGING persistente são separados. DEV compartilhado, legado, ERP e C30 não são sandboxes. Antes de intervir, valide inventário, estado implantado, impacto e lacunas de recuperação pelos runbooks. Exija GO específico para intervenções nesses ambientes, dados reais e deploy. CI, merge e testes locais não liberam P1–P9, O1–O8, recuperação ou produção.

## 5. Ambiente local

Prefira [Ubuntu nativo](docs/operations/LOCAL_DEV_UBUNTU.md). [Windows com WSL2 e Docker Desktop](docs/operations/LOCAL_DEV_WINDOWS.md) também tem suporte. Confira destino, serviços e schema. Reutilize Docker/Supabase DEV pessoal `gaucha-gestao-local` com dados de teste e execução sequencial. Worktree não isola banco. Prefira testes em memória ou CI descartável. Novos containers, stacks, volumes, portas ou bancos exigem justificativa. Ensaio destrutivo isolado exige autorização específica.

Migrations append-only. Confira ledger, dependências, preservação de dados e reversão ou correção adiante. Aplique localmente só incrementos necessários, compatíveis e não destrutivos. Sem GO específico, não execute reset, `db push`, `--linked`, seed persistente, migração remota, formatação, `docker compose down -v` e `docker volume prune`.

**Exceção permanente para dados de teste solicitados pelo mantenedor.** Exclusivamente no DEV pessoal confirmado acima, execute exclusão real e completa do conjunto solicitado, inclusive dados criados por agentes. Não substitua por inativação, retenção ou arquivo, nem exija backup ou segunda autorização. Identifique alvos, relações e chaves estrangeiras. Remova dependências pertencentes ao conjunto, inclusive históricos, auditorias, evidências e objetos vinculados abrangidos. Prefira transação e confirme por consultas que os alvos desapareceram. Pergunte apenas sobre ambiguidade concreta ou referência externa ao conjunto. Não altere migrations, autorização, RLS ou código de produção para limpar dados. O pedido não abrange banco inteiro, volumes, outros projetos ou qualquer outro ambiente.

## 6. Git e coordenação entre agentes

Confira `git status`, branch, HEAD, `origin/main` atualizado, diff inclusive staged, commits recentes e `git worktree list`. Use branch própria de `origin/main` no checkout do notebook que serve o localhost. Worktree extra só por concorrência ou isolamento justificado.

Mantenha um escritor coordenado por área, arquivo, branch e runtime, especialmente Core/Auth, migrations, CI e banco. Coordene sobreposições na issue antes de editar. Prefira revisão sem escrita. Preserve trabalho alheio e local. Isole colisões de forma identificada, reversível e verificável. Nunca descarte alterações, use `reset --hard`, `clean -fd` ou force-push. Homologue uma PR por vez ou registre cada commit combinado.

Faça commits focalizados, push da branch e [PR](.github/pull_request_template.md). Transfira trabalho por brief, Git, SHA, diff, PR, evidências e pendências, sem conversas completas nem retrabalho. Não faça push direto na main, auto-merge, exclusão de branch não integrada, tag ou release autônoma. Não antecipe ruleset ou CODEOWNERS obrigatório. Reavalie proteção antes do GO final.

## 7. Validação e homologação

Revise o diff completo. Execute testes proporcionais ao risco sem dispensar checks exigidos. Inclua negativas de RLS, grants, perfil inativo, unidade indevida e concorrência quando pertinentes. Registre `npm run verify:docs` na PR. Consulte a [referência técnica](docs/development/LOCAL_FOUNDATION.md) para diagramas, banco, concorrência e CI.

Para funcionalidade com teste manual, **antes do merge**, após publicar a PR, entregue o HEAD no checkout que serve o localhost. Com acesso local, sincronize sem nova autorização via fetch, switch e fast-forward quando necessário. Confira worktrees, migrations, SHA carregado, inicialização do frontend e smoke test. Só marque **PRONTO PARA HOMOLOGAÇÃO** na PR após confirmação. Schema pendente bloqueia o fluxo afetado.

Se faltar sincronização, registre **PENDENTE DE SINCRONIZAÇÃO LOCAL**. Sem acesso ao notebook, declare entrega **NÃO EXECUTADA** e forneça comandos específicos. O mantenedor homologa no localhost. Refine na mesma PR, repita as verificações e aguarde decisão explícita após revisão final do diff e CI.

## 8. Relatório de conclusão

Informe arquivos, branch, SHA, PR, comandos e resultados reais por revisão, testes omitidos, limitações, riscos e próxima decisão. Para homologação, inclua checkout, URL local, smoke e migrations. Registre revisão efetiva, ausência de segunda revisão humana e risco residual. Identifique aceite verbal por data, autor e escopo, sem atribuir review formal `APPROVED` nem estender aceite a outra PR.
