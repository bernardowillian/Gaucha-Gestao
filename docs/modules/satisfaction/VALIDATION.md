# SAT-02 — procedimento de validação no notebook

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
