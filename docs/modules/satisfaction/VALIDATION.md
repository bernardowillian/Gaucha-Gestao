# Pesquisa de Satisfação — validação SAT-02 e SAT-03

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
