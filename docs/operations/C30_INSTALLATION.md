# C30 — instalação persistente e atualização

**Estado: instalada no SHA `ebcc005e679d6d5560b62f9288e535897ee6de6b` e homologada com formulários reais, conforme informado pelo mantenedor em 28/12/2026; as evidências não estão no repositório. A C30 é persistente, em uso, e os dados precisam ser preservados. A [PR #173](https://github.com/bernardowillian/Gaucha-Gestao/pull/173), da [atualização incremental](#atualização-incremental), foi integrada em `54056e9`. A [primeira adoção](#primeira-adoção-da-ferramenta) foi executada na C30 e homologada pelo mantenedor em 29/12/2026, conforme informado por ele. A release adotada e a referência `current` são `54056e9`; o frontend publicado segue em `ebcc005`; pelo procedimento, serviços e imagens foram preservados, sem recriação nem compilação. Ressalvas: as evidências não estão no repositório; a atualização efetiva dos serviços, a publicação de frontend e o retorno ainda não foram exercitados na C30; o backup restaurável continua pendente. PROD NO-GO.**

Este roteiro cobre a instalação limpa da versão atual, com Identity e processamento de PDFs de Satisfação, ao lado da instalação anterior. Ele não autoriza parar serviços, instalar, publicar, criar contas reais nem usar dados reais. Cada etapa com efeito na C30 exige GO próprio do mantenedor.

Decisões de 27/12/2026 que o delimitam: instalação limpa sem migração dos registros antigos (D1), cópia integral da instalação anterior preservada na própria C30 apenas para guarda (D1), diagnóstico privilegiado em leitura executado por pessoa (D2) e preparação em repositório com PR Draft (D3). Backup e restauração ficaram para uma frente própria, com [aceite temporário de risco](../planning/DECISION_REGISTER.md#c30--contagem-das-pesquisas-sem-backup-operacional--27122026). A janela segue o [checklist final](#checklist-final-da-janela).

## O que muda em relação ao STAGING atual

| Item | STAGING atual (`gaucha-staging`) | Composição nova (`gaucha-c30`) |
| --- | --- | --- |
| Versões | Upstream reduzido ([infra/README](../../infra/README.md)) | As validadas no DEV e na CI com Identity e SAT-05 |
| Serviços | `db`, `auth`, `rest`, `storage`, `kong` | Os cinco, mais `identity`, `satisfaction-upload`, `satisfaction-transfer` e um `satisfaction-worker` (2 CPUs, 1 GiB) |
| Dados | HDD, `/armazenamento2/gaucha-gestao/staging` | SSD, `/home/gaucha-gestao/c30` |
| Configuração | `/etc/gaucha-gestao/staging` | `/etc/gaucha-gestao/c30` (root, 0700) |
| Gateway | Exige `apikey` (`key-auth`) | **Não exige `apikey`.** Identity controla Auth e Storage; grants e RLS controlam REST |
| CORS | Genérico | Somente a origem HTTPS configurada |
| Miniaturas | Desligadas | Desligadas (sem `imgproxy`) |

Fontes: [composição](../../infra/c30/compose.yaml), [comando operacional](../../infra/c30/c30.py), [ensaio descartável](../../infra/c30/rehearse.py).

O caminho persistente é separado das travas existentes. `apply-sat05-acl.py` continua restrito a DEV e CI. A [etapa privilegiada persistente](../../infra/c30/privileged/sat05_persistent_acl.sql) exige o marcador `c30_persistent` e a instância da configuração. A configuração fica vinculada ao `machine-id` em que foi criada. A migration [`20261228120000`](../../supabase/migrations/20261228120000_sat05_persistent_scope.sql) apenas admite registrar esse escopo.

## Processamento de PDFs

Um consumidor técnico compartilhado atende todas as unidades, um trabalho por vez. Unidades cadastradas depois pela Administração não exigem ação no host. [Contrato e riscos](../modules/satisfaction/SAT05_CONSUMIDOR_COMPARTILHADO.md). O [cadastro manual](../modules/satisfaction/CONTRACT.md) e a revisão não dependem do worker.

## 1. Diagnóstico em leitura

[`scripts/ops/c30-leitura-sudo.sh`](../../scripts/ops/c30-leitura-sudo.sh) usa apenas consultas. As do banco rodam em sessão somente leitura, sem espera por lock e com prazo de 30 s. Não lê arquivos de ambiente, não inspeciona contêineres, não executa nada em contêineres do ERP e não lista objetos. Do ERP, mede apenas o tamanho do diretório.

Efeitos residuais: registro do `sudo`, um processo `psql` no contêiner do banco e leitura de disco em `du`, contagens e SMART. A saída contém endereços internos e regras de firewall: **não publicar nem commitar**.

Na máquina com acesso SSH, a partir da raiz do repositório, substituindo `usuario@c30`:

```bash
ssh -t usuario@c30 "sudo bash -c \"\$(echo $(base64 -w0 scripts/ops/c30-leitura-sudo.sh) | base64 -d)\"" | tee ~/c30-leitura.txt
```

O mantenedor o executou em 27/12/2026. Os requisitos abaixo foram atendidos, sem atualização nem reinicialização. O comando não grava arquivo na C30. Ao repetir, conferir:

- Docker Engine **28 ou superior**, exigido pela rede isolada do SAT-05.
- Nenhuma rede ou rota sobreposta a `172.30.248.0/27`.
- `/home` montado como volume próprio (`findmnt /home`), com espaço para dados novos e para a cópia preservada.
- Memória disponível: os três processos de Satisfação admitem até 1 GiB cada.

## 2. Preservar a instalação anterior

Na janela autorizada, com o serviço anterior parado. Os originais continuam no HDD e a cópia vai para o SSD, em outro disco. Ainda assim fica no mesmo host: **não é backup**.

1. `sudo systemctl disable --now gaucha-staging.service`. Conferir que os contêineres pararam e que **não voltam sozinhos após reiniciar o host**. O comando abaixo deve mostrar `exited` e `no` em todos os cinco:

   ```bash
   sudo docker ps -a --filter label=com.docker.compose.project=gaucha-staging -q | xargs sudo docker inspect -f '{{.Name}} {{.State.Status}} {{.HostConfig.RestartPolicy.Name}}'
   ```

   Se algum mostrar outra política, ajustá-lo com `sudo docker update --restart=no NOME`, dentro do mesmo GO, e repetir a conferência. Depois da primeira reinicialização do host, executar o comando novamente antes de usar o sistema: nenhum contêiner antigo pode estar `running`.
2. Criar `/home/gaucha-gestao/preservado-AAAAMMDD` (root, 0700), que ainda não exista.
3. Copiar com `cp -a` ou `tar --acls --xattrs --numeric-owner`: `staging/` em `/armazenamento2/gaucha-gestao`, `/etc/gaucha-gestao`, `/opt/gaucha-gestao`, `/etc/caddy`, `/var/backups/gaucha-gestao` e a unidade `gaucha-staging.service`.
4. Guardar as imagens em uso com `docker image save`.
5. Gerar manifesto SHA-256 e conferi-lo contra a origem antes de continuar.

Os originais não são removidos: a composição nova usa caminhos, projeto e volumes próprios. Não usar `down -v` nem `prune`. O contêiner parado de teste de restauração também permanece.

## 3. Instalar

Pré-requisitos: GO específico, diagnóstico conferido, etapa 2 concluída, acesso de saída para baixar imagens e dependências, checkout do SHA aprovado em `/opt/gaucha-gestao/c30/releases/<SHA>` **clonado com `umask 022`** e link `current` apontando para ele.

```bash
cd /opt/gaucha-gestao/c30/current
```

```bash
sudo python3 -I -B infra/c30/c30.py init --origin https://teste.gauchagestao.online --data-root /home/gaucha-gestao/c30
```

```bash
sudo python3 -I -B infra/c30/c30.py preflight
```

```bash
sudo python3 -I -B infra/c30/c30.py install
```

```bash
sudo python3 -I -B infra/c30/c30.py admin --email EMAIL --name "NOME"
```

`install` recusa projeto com contêineres e checkout alterado. `admin` pede a senha no terminal, cria o único administrador inicial e habilita o Identity.

**Frontend.** `sudo python3 -I -B infra/c30/c30.py web-env` imprime as três variáveis públicas. Compilar com elas, executar `npm run verify:build`, publicar em diretório novo de `/opt/gaucha-gestao/c30/web/releases` e apontar `web/current`. Ajustar o Caddy conforme o [exemplo](../../infra/c30/Caddyfile.example), que acrescenta `/api/satisfaction/v1/*`; validar antes de recarregar.

**Satisfação.** Uma única vez, depois de `admin`. Não depende de unidade cadastrada:

```bash
sudo python3 -I -B infra/c30/c30.py satisfaction
```

**Partida após reinicialização.** Instalar as duas [unidades systemd](../../infra/c30/systemd) e habilitar `gaucha-c30.timer`. Os contêineres usam `restart: "no"`: a retomada só ocorre depois de montado o HDD, inicia o que está parado sem recriar e vincula novamente o worker. Um consumidor revogado permanece revogado e a unidade systemd falha.

## Atualização incremental

Ferramenta: [`update.py`](../../infra/c30/update.py). Nunca reinstalar, usar `down`, apagar volumes ou aplicar migrations por fora para atualizar. Cada atualização exige GO próprio do mantenedor, com o SHA.

### O que a ferramenta decide

Compara a versão implantada com a pretendida (arquivos no Git e Compose resolvido) e mexe somente no que mudou.

| Mudança | Efeito | Interrupção |
| --- | --- | --- |
| Somente frontend | Compila em contêiner, publica em `web/releases/<SHA>` e troca o link `web/current` | Nenhuma. Backend, banco, worker e link `current` ficam como estão |
| Código ou configuração de serviço | Prepara as imagens antes, recria somente os serviços afetados, retoma o worker e troca `current` | Somente dos serviços recriados |
| Migration | Aplica antes de recriar serviços, com autorização por arquivo e SHA; a destrutiva exige autorização de alto risco | A da própria migration |
| Somente ferramenta operacional | Troca `current`, sem recriar contêineres | Nenhuma |
| Somente documentação ou testes | Nada | Nenhuma |

**Recusadas**, sem alterar nada: mudança no banco (imagem, definição, `pg_hba`, inicialização), na imagem do Auth ou do Storage (migram o schema ao iniciar), na ACL privilegiada, em redes, volumes ou segredos, inclusão ou remoção de serviço, migration ilegível para a ferramenta ou sem transação única, SHA que não seja um estado integrado da `main`, versão anterior à implantada, checkout alterado ou com arquivos não rastreados ou ignorados, outra máquina ou instância, serviços não saudáveis, consumidor revogado e menos de 5 GiB livres. Essas mudanças pedem janela e roteiro próprios.

### Migrations

Decisão do mantenedor em 28/12/2026: o sistema segue em desenvolvimento ativo e **nenhuma evolução legítima do schema é proibida pela ferramenta**, inclusive remoção de colunas e tabelas, mudança de tipo, transformação de dados e troca de funções ou políticas. Ela substitui o bloqueio absoluto de migrations destrutivas, anterior a esta decisão. O risco define o que precisa ser autorizado.

Cada migration exige **revisão técnica individual do SQL** e **autorização explícita do mantenedor para o arquivo no SHA** (`--sha` com `--migration`). Não há autorização global, opção `force` nem forma de desligar as proteções. Reset do banco, exclusão de volumes e reinstalação destrutiva continuam proibidos.

**Não há backup restaurável comprovado.** Para a operação das pesquisas o mantenedor conhece e aceita esse risco, mas esse aceite não autoriza nenhuma migration. A migration `destrutiva` exige aceite próprio, arquivo por arquivo: o que ela remover ou reescrever não é recuperado.

O [classificador](../../infra/c30/migration_guard.py) é uma proteção auxiliar. **Não prova que um SQL é seguro nem compatível**: lê os comandos de topo e o texto dos blocos `do`, e não o que uma função faz quando é chamada.

| Classe | O que é | Exige | Retorno de código |
| --- | --- | --- | --- |
| `aditiva` | Tabela, view, tipo, sequência ou schema novos, função só em schema criado pelo próprio lote, coluna nova com padrão literal ou opcional, grant de um objeto do lote por comando, `insert` de valores literais | `--migration` | Sim |
| `adiante` | Todo o resto que não seja reconhecidamente destrutivo, inclusive quando a compatibilidade não pode ser determinada: **função nova em schema existente** (pode ser sobrecarga), comandos com vários objetos, partição, herança, `search_path`, funções substituídas, políticas, restrições, `update`, blocos `do`, chamadas de função, `revoke`, grants sobre objetos existentes | `--migration` e `--sem-retorno` | Não |
| `destrutiva` | `delete`, `truncate`, `drop` de tabela, schema, coluna, tipo, sequência ou papel, mudança de tipo de coluna, `drop … cascade` | `--migration`, `--sem-retorno`, `--destrutiva ARQUIVO@SHA` e `--sem-backup ARQUIVO@SHA` | Não |
| `bloqueada` | A ferramenta não consegue ler o arquivo com segurança: meta-comando do `psql` ou barra invertida fora de texto, comentário aninhado ou sem fechamento, aspas ou `$tag$` sem fechamento, `standard_conforming_strings`, texto que não é UTF-8 ou tem byte nulo | Recusada, sem contorno: reescrever o arquivo | — |

- `--destrutiva` autoriza o alto risco e `--sem-backup` aceita a perda irrecuperável. Os dois valem para um arquivo em um SHA: depois de trocar o SHA, repetir a revisão e informar os novos valores.
- Antes de autorizar uma `destrutiva`, registrar na revisão quais tabelas, colunas, linhas e objetos são afetados, por que a perda é aceitável e o que ainda os usa. O `plan` lista por inteiro os comandos destrutivos reconhecidos, mas não conta linhas nem encontra dependências.
- `update` e blocos `do` podem reescrever dados sem serem classificados como destrutivos: sem backup, a revisão precisa dizer quais linhas mudam e por quê.
- A busca por operação destrutiva dentro de `do` inclui textos, para alcançar SQL dinâmico. Uma mensagem com essas palavras também classifica o arquivo como destrutivo: reescrevê-la evita a autorização de alto risco.
- Cada arquivo é um bloco `do` sozinho ou `begin; …; commit;`, sem outro `commit`, `end`, `rollback` ou `savepoint` de topo, mesmo na mesma linha; a conferência ocorre antes de executar qualquer arquivo e nenhuma autorização a dispensa. Funções com corpo `begin atomic` são recusadas por essa leitura: usar corpo entre `$$`. Se um arquivo falhar, nada dele fica no banco; os anteriores do mesmo lote permanecem.
- **Rollback volta código, nunca schema nem dados.** Vale o que o ledger registra como aplicado: migration `adiante` ou `destrutiva` que não confirmou não impede o retorno.

### Comandos

Preparar o checkout do SHA aprovado ao lado do atual, com `umask 022` e histórico completo. Não mover `current` à mão.

```bash
sudo sh -c 'umask 022; git clone https://github.com/bernardowillian/Gaucha-Gestao.git /opt/gaucha-gestao/c30/releases/SHA && git -C /opt/gaucha-gestao/c30/releases/SHA checkout --detach SHA'
```

Plano, somente leitura:

```bash
sudo python3 -I -B /opt/gaucha-gestao/c30/releases/SHA/infra/c30/update.py plan --sha SHA
```

Aplicar, o mesmo comando para frontend e backend:

```bash
sudo python3 -I -B /opt/gaucha-gestao/c30/releases/SHA/infra/c30/update.py apply --sha SHA
```

Se o plano listar migrations, repetir `--migration` para **cada** arquivo autorizado. Para cada uma marcada como `adiante` ou `destrutiva`, informar também `--sem-retorno`:

```bash
sudo python3 -I -B /opt/gaucha-gestao/c30/releases/SHA/infra/c30/update.py apply --sha SHA --migration ARQUIVO.sql --sem-retorno ARQUIVO.sql
```

Para cada migration `destrutiva`, informar ainda `--destrutiva` e `--sem-backup`, com o nome do arquivo, `@` e o SHA completo, como o `plan` mostra:

```bash
sudo python3 -I -B /opt/gaucha-gestao/c30/releases/SHA/infra/c30/update.py apply --sha SHA --migration ARQUIVO.sql --sem-retorno ARQUIVO.sql --destrutiva ARQUIVO.sql@SHA --sem-backup ARQUIVO.sql@SHA
```

Voltar o código da última atualização:

```bash
sudo python3 -I -B /opt/gaucha-gestao/c30/releases/SHA/infra/c30/update.py rollback
```

Manter o `-I -B`: arquivos gerados dentro do checkout fazem a ferramenta recusá-lo. `SHA` é o hash completo de 40 caracteres. O clone usa o repositório privado e exige credencial já disponível no host; outra forma de levar um clone completo, com `origin/main`, também serve.

### Interrupção, falha e retorno

- A atualização usa o mesmo lock da retomada e da captura de backup. Antes de tocar na Satisfação, espera até 15 minutos pelo PDF em processamento ou pela aquisição em trânsito; se não terminar, cancela. Um envio em andamento pode ser interrompido e precisa ser repetido pelo usuário.
- Uma falha depois do início deixa `/var/lib/gaucha-backup/c30-update.json` com a fase. Enquanto existir, `reconcile` **recusa** e a unidade systemd falha, inclusive após reiniciar o host: os serviços parados não voltam sozinhos. **Não apagar o arquivo, volumes ou dados.**
- A atualização só se declara cancelada se nem configuração, nem serviços, nem banco mudaram e o worker segue de pé. A partir da fase `configuração`, o registro permanece e `apply` ou `rollback` resolvem, sem editar o `c30.env`.
- Queda do terminal (SIGHUP) e SIGTERM passam pelo mesmo tratamento de falha. Encerramento que não pode ser interceptado (SIGKILL, falta de energia) deixa o registro, e às vezes o worker pausado; `apply` ou `rollback` tratam os dois.
- `rollback` recusado por PDF em processamento não altera nada. Repetir depois.

| Situação | O que fazer |
| --- | --- |
| Falha passageira (rede, imagem, serviço lento) | Repetir `apply` com o mesmo SHA e as mesmas autorizações |
| Migration falhou sem confirmar, ou só há `aditiva` aplicada | `rollback` |
| Há migration `adiante` ou `destrutiva` aplicada | Publicar a correção na `main` e executar `apply` com o SHA **descendente** e autorizações vinculadas a ele. O arquivo que não chegou a ser aplicado pode ser corrigido |
| Execução morreu entre o commit e o registro do hash | `apply` ou `rollback` completam o registro, se o arquivo for idêntico ao do SHA pendente |

**Exigem intervenção do mantenedor:** dado existente que impede a migration (não há correção automática de dados); ledger divergente sem registro pendente; arquivo aplicado sem hash e diferente no checkout; comando SQL que continua em execução; consumidor revogado; checkout ou imagens anteriores removidos; rollback que falha repetidamente.

`rollback` restaura o link do frontend e recria, com o checkout e as imagens anteriores, somente os serviços que chegaram a ser recriados. Volta um nível. Histórico, sem segredos, em `/var/lib/gaucha-backup/c30-updates.log`.

### Primeira adoção da ferramenta

A versão instalada (`ebcc005`) tem uma retomada que ignora o registro de atualização pendente. Por isso a ferramenta recusa, sobre ela, qualquer atualização que recrie serviços, construa imagens ou traga migrations. A primeira atualização apenas adota a ferramenta, **com autorização operacional própria**, separada das atualizações de frontend ou backend que vierem depois:

1. Usar o SHA da `main` que integrou a ferramenta. O `plan` deve mostrar `Serviços recriados: nenhum`, `Imagens construídas: nenhuma`, `Frontend: sem mudança` e nenhuma migration. **Se mostrar outra coisa, parar.**
2. `apply`. Somente o link `current` e o `C30_RELEASE` mudam, e as imagens existentes ganham o nome da nova versão.
3. Conferir que os IDs dos contêineres são os mesmos, fazer login e ler um registro real existente.

A adoção não publica frontend: o plano continua mostrando em `Frontend implantado` o SHA instalado, registrado em `/var/lib/gaucha-backup/c30-web.json` quando o diretório publicado não tem o SHA no nome. A receita de compilação (`web.Dockerfile` e `dockerignore`), que o frontend instalado não usou, só conta como mudança quando alterada depois de introduzida.

A partir daí, a versão implantada respeita o registro pendente. O checkout `ebcc005` continua no host: não executar o `c30.py migrate` dele, que contorna a ferramenta.

### Cuidados permanentes

- **Não remover releases nem imagens antigas** sem decisão: o contêiner do banco monta um arquivo do checkout em que foi criado, e o retorno precisa do checkout e das imagens anteriores. Elas acumulam disco.
- Abas abertas podem pedir arquivos do frontend anterior: recarregar a página.
- Mudança em unidades systemd ou no Caddyfile é apenas avisada; a instalação é manual.
- O backup, quando for instalado, registra IDs de imagens: atualizar o `target.json` depois de recriar serviços.

### Homologação futura na C30

Sob GO próprio para cada etapa, depois da adoção, com um SHA que mude somente o frontend e, depois, um que mude um serviço:

1. Anotar contagens de usuários, pesquisas, arquivos e objetos, hashes de uma amostra de objetos, e os IDs dos contêineres (`sudo docker ps`).
2. Clonar, executar `plan` e conferir que o frontend implantado, o backend e os componentes listados são os esperados. Parar se houver impedimento.
3. `apply`. Conferir login pelo HTTPS, leitura de um registro real existente e, se a Satisfação foi recriada, um PDF sintético.
4. Comparar contagens, hashes e IDs: somente os serviços listados podem ter mudado.
5. `rollback`, conferir, e `apply` de novo.
6. Depois de reiniciar o host em uma janela, confirmar que `gaucha-c30.service` termina sem erro.

## Instalação inicial interrompida

Vale somente para a primeira instalação, **antes de qualquer dado real**. Depois disso, parar e levar o caso ao mantenedor: não limpar, mover nem reinstalar. O procedimento é manual e não foi ensaiado.

1. Parar no primeiro erro. Registrar a etapa, a mensagem e o horário, sem copiar segredos.
2. Conferir o que existe, sem alterar:

   ```bash
   sudo docker ps -a --filter label=com.docker.compose.project=gaucha-c30
   ```

3. Seguir o caso correspondente. Na dúvida, usar o último.

| Onde falhou | Conduta |
| --- | --- |
| `preflight`, ou `install` sem nenhum contêiner criado (build ou download) | Corrigir a causa e repetir o mesmo comando. |
| `admin` recusou e-mail, nome ou senha antes de criar a conta | Repetir com a entrada corrigida. |
| `satisfaction` falhou **depois** de exibir `Consumidor técnico compartilhado registrado.` | Executar `sudo python3 -I -B infra/c30/c30.py reconcile`. |
| Qualquer outra falha em `init`, `install` com contêineres, `admin` ou `satisfaction` | Recomeçar a instalação limpa, abaixo, com GO do mantenedor. |

Não completar a instalação com SQL ou comandos Compose avulsos: `install` recusa contêineres existentes, e a ACL privilegiada, a senha do Identity e o inventário do consumidor não têm retomada própria.

**Recomeçar do zero.** Confirmar que não há dado real. Remover contêineres e volumes e mover diretórios são ações destrutivas ou de efeito amplo: executar um comando por vez, conferindo o resultado. Nunca usar `down -v`, `prune` ou `rm`, e nunca alterar nada de `gaucha-staging` ou do ERP.

1. Parar a retomada automática, se instalada: `sudo systemctl disable --now gaucha-c30.timer`.
2. Se `/etc/gaucha-gestao/c30/c30.env` existir, a partir de `/opt/gaucha-gestao/c30/current`:

   ```bash
   sudo docker compose --project-name gaucha-c30 --env-file /etc/gaucha-gestao/c30/c30.env -f infra/c30/compose.yaml down
   ```

3. Se `sudo docker volume ls` mostrar `gaucha-c30_db-config`, removê-lo pelo nome exato com `sudo docker volume rm gaucha-c30_db-config`.
4. Renomear, com `mv`, `/etc/gaucha-gestao/c30` e `/home/gaucha-gestao/c30` para nomes datados terminados em `-interrompida`, que ainda não existam. Guardar até o mantenedor autorizar o descarte.
5. Repetir desde `init`.

## Parada e retorno à instalação anterior

A instalação anterior é guardada, não usada. Retornar a ela exige decisão do mantenedor. Ela volta com os próprios dados: **nada lançado na instalação nova retorna**, e os usuários entram com as credenciais antigas.

1. Avisar quem usa o sistema e aguardar o processamento em curso, se possível.
2. Impedir que a instalação nova volte sozinha:

   ```bash
   sudo systemctl disable --now gaucha-c30.timer
   ```

   ```bash
   sudo systemctl stop gaucha-c30.service
   ```

3. Parar os contêineres, sem remover nada:

   ```bash
   cd /opt/gaucha-gestao/c30/current
   ```

   ```bash
   sudo docker compose --project-name gaucha-c30 --env-file /etc/gaucha-gestao/c30/c30.env -f infra/c30/compose.yaml stop
   ```

4. Conferir que não há contêiner em execução nem porta 54321 em escuta:

   ```bash
   sudo docker ps --filter label=com.docker.compose.project=gaucha-c30
   ```

   ```bash
   sudo ss -lnt
   ```

5. Restaurar o Caddyfile salvo antes da janela, validar e recarregar:

   ```bash
   sudo cp -a /etc/caddy/Caddyfile.antes-c30 /etc/caddy/Caddyfile
   ```

   ```bash
   sudo caddy validate --config /etc/caddy/Caddyfile
   ```

   ```bash
   sudo systemctl reload caddy
   ```

6. Religar a instalação anterior:

   ```bash
   sudo systemctl enable --now gaucha-staging.service
   ```

7. Conferir cinco contêineres `gaucha-staging` saudáveis e, pelo endereço HTTPS, login e leitura de um registro antigo. O Cloudflare Tunnel não muda.

Não remover contêineres, volumes ou dados de `gaucha-c30`: ficam parados até decisão sobre o que foi lançado.

## Rede

A composição não depende do firewall do host: publica somente o gateway, em `127.0.0.1`; o banco não é publicado e as redes do SAT-05 são internas e isoladas. Um firewall como o UFW não filtraria portas publicadas pelo Docker. O acesso público continua apenas pelo Cloudflare Tunnel até o Caddy. A exposição dos demais serviços do host não muda e é avaliação separada.

## Antes do primeiro lote real

1. **Senha do administrador** guardada no gerenciador de senhas do mantenedor. A redefinição pela interface recusa a própria conta e contas administrativas, e não há e-mail de recuperação: um segundo administrador não resolve.
2. **Recuperação emergencial**, se a senha se perder: procedimento abaixo, ensaiado em ambiente descartável. O exercício na C30 faz parte da homologação.
3. **Backup restaurável: adiado** para frente própria, com [pendências registradas](C30_BACKUP_OPERATIONAL_PLAN.md#pendências-da-composição-gaucha-c30). A contagem das pesquisas começa sem ele, sob [aceite temporário e limitado](../planning/DECISION_REGISTER.md#c30--contagem-das-pesquisas-sem-backup-operacional--27122026). Guardar no computador do mantenedor todos os PDFs enviados.

## Recuperação emergencial do administrador

Somente por quem tem root na C30, depois de confirmar a identidade do titular. Não há endpoint. A senha é digitada duas vezes no terminal, de 12 a 72 bytes, e não passa por argumento, arquivo ou banco.

```bash
sudo python3 -I -B infra/c30/c30.py recover-admin --email EMAIL
```

O alvo precisa ser um administrador global ativo; caso contrário nada muda. A conta entra em quarentena e as sessões são encerradas antes da troca no Auth. Se o comando falhar depois disso, a conta permanece fechada: repetir até concluir. A trilha `core.system_audit_log` registra `identity_recovery_started` e `identity_recovery_complete`, sem autor da aplicação e com o operador marcado como local privilegiado. O comando não identifica qual pessoa usou o root; o registro do `sudo` é a referência. Não reativa conta desativada nem concede papéis.

## Backup

A ferramenta do [plano operacional](C30_BACKUP_OPERATIONAL_PLAN.md) reconhece a composição com `"profile": "gaucha-c30"` em `target.json`, com as imagens de `db` e dos oito serviços interrompidos, e exige `/home` montado. O perfil pressupõe a composição completa, com o consumidor já provisionado. `recovery.age` e `structure` precisam abranger `/etc/gaucha-gestao/c30` e `db-config`. **Instalar, agendar, capturar e restaurar são gates separados; nenhum foi executado.** A recuperação integral com Identity segue sem prova. **Não instalar nem agendar o backup nesta janela:** há [defeitos abertos](C30_BACKUP_OPERATIONAL_PLAN.md#pendências-da-composição-gaucha-c30) na composição nova.

## Fora do alcance desta preparação

- Atualização de banco, Auth, Storage, redes, segredos ou ACL privilegiada: a [atualização incremental](#atualização-incremental) recusa e não há roteiro.
- Rotação de chaves e senhas. As chaves de API geradas valem cinco anos.
- Monitoramento e alertas além do estado das unidades systemd.
- Perfil de miniaturas e executor de derivados.

## Ensaio descartável

Cria projeto, porta, rede `172.31.247.0/27`, diretórios e segredos próprios, usa PDF sintético e remove somente o que criou. A CI o executa como root (`c30-persistent-rehearsal`).

```bash
C30_REHEARSAL=descartavel python3 -B infra/c30/rehearse.py
```

Cobre instalação limpa, atualização exclusiva do frontend e seletiva de serviços, migrations aditiva, com falha sem commit, corrigida por SHA descendente e destrutiva recusada, duas transações numa linha recusadas, falha no primeiro `up` recuperada, falha parcial e worker pausado com retorno, repetição recusada, instância divergente, travas de DEV e CI, Identity, origem estranha, rotas brutas, acesso sem `apikey`, upload e processamento em três unidades, recuperação do administrador, negativas de sessão, unidade e HBA, limites do worker, reconhecimento pelo backup, partida após parada total, dados ausentes, journal de captura e revogação.

**Não cobre:** a transição real a partir de `ebcc005` (a recusa sobre versão sem guarda tem teste unitário), encerramento de processo no meio de uma fase (sinais têm teste unitário), PDF em processamento durante a parada do worker, reinicialização física, `systemd`, Caddy, Cloudflare, navegador, hardware da C30, carga, `mountpoint` real e captura ou restauração de backup.

## Decisões pendentes antes do GO

O ADR-009, a revisão de segurança, os riscos residuais e a integração foram [aceitos em 27/12/2026](../planning/DECISION_REGISTER.md#c30--aceites-para-integrar-a-pr-172--27122026), com a homologação na C30 no lugar da homologação prévia no localhost. Faltam:

1. O GO específico da janela de instalação, com data e SHA integrado, para uso de dados sintéticos.
2. Depois da homologação online, a autorização específica para contar pesquisas reais. Os demais módulos não recebem dados reais nesta etapa.

A [D01](../planning/DECISION_REGISTER.md) continua aberta, inclusive quanto à recuperação integral. **PROD NO-GO.**

## Checklist final da janela

**Reconfirmação imediatamente antes.** Não repetir o diagnóstico completo.

- [ ] GO registrado, com o SHA integrado e CI verde. Registro do `sudo` disponível.
- [ ] `sudo docker version` com Engine 28 ou superior.
- [ ] `findmnt /home` e `df -h /home /armazenamento2` com espaço para dados novos e cópia preservada.
- [ ] `ip -4 route show` sem sobreposição a `172.30.248.0/27`; `free -h` com folga, com o ERP em uso.
- [ ] `sudo docker ps -a` com os cinco serviços anteriores e o ERP como esperado.
- [ ] `systemctl list-timers 'gaucha*'` sem backup agendado da instalação anterior. Se houver, desabilitar dentro do GO.

**Instalação**

- [ ] Preservar a instalação anterior, com manifesto conferido ([etapa 2](#2-preservar-a-instalação-anterior)).
- [ ] Salvar o Caddyfile: `sudo cp -a /etc/caddy/Caddyfile /etc/caddy/Caddyfile.antes-c30`, sem sobrescrever uma cópia existente.
- [ ] `init`, `preflight`, `install`, `admin`, frontend com `verify:build`, Caddy, `satisfaction`, unidades systemd e timer ([etapa 3](#3-instalar)).
- [ ] Senha do administrador guardada no gerenciador.
- [ ] Qualquer falha: [instalação interrompida](#instalação-inicial-interrompida). Desistência: [parada e retorno](#parada-e-retorno-à-instalação-anterior).

**Homologação online**, pelo endereço HTTPS, com dados sintéticos:

- [ ] Login, cadastro de unidade e usuário, senha temporária e troca.
- [ ] PDF dos dois modelos: upload, processamento, revisão e resultados. Um lançamento manual.
- [ ] Usuário de uma unidade não vê nem envia dados de outra; sem sessão, nada é lido.
- [ ] `recover-admin` exercitado.
- [ ] Reinício do host: o sistema volta, processa um PDF e nenhum contêiner antigo está `running`.
- [ ] Memória e tempo do processamento anotados, com o ERP em uso.

**Antes do primeiro lote real**

- [ ] Prova de campo: um lote pequeno de formulários reais dos dois modelos, conferido à mão contra o resultado.
- [ ] PDFs originais guardados no computador do mantenedor e formulários físicos preservados.
- [ ] Aceite explícito da homologação e autorização específica da contagem. Somente pesquisas de satisfação: nenhum outro módulo recebe dados reais. Problema sem correção imediata: suspender os lançamentos.
