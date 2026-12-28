# C30 — instalação persistente e atualização

**Estado: instalada no SHA `ebcc005e679d6d5560b62f9288e535897ee6de6b` e homologada com formulários reais, conforme informado pelo mantenedor em 28/12/2026; as evidências não estão no repositório. A C30 é persistente, em uso, e os dados precisam ser preservados. A [atualização incremental](#atualização-incremental) ainda não foi executada na C30. PROD NO-GO.**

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
| Migration aditiva | Aplica antes de recriar serviços, com autorização por arquivo | Nenhuma por si |
| Somente ferramenta operacional | Troca `current`, sem recriar contêineres | Nenhuma |
| Somente documentação ou testes | Nada | Nenhuma |

**Recusadas**, sem alterar nada: mudança no banco (imagem, definição, `pg_hba`, inicialização), na imagem do Auth ou do Storage (migram o schema ao iniciar), na ACL privilegiada, em redes, volumes ou segredos, inclusão ou remoção de serviço, SHA que não seja um estado integrado da `main`, versão anterior à implantada, checkout alterado, outra máquina ou instância, serviços não saudáveis, consumidor revogado e menos de 5 GiB livres. Essas mudanças pedem janela e roteiro próprios.

**Migrations** ([classificador](../../infra/c30/migration_guard.py)), enquanto não houver backup restaurável:

- `aditiva` (objetos novos, coluna nova opcional ou com padrão, grants, `insert` sem `do update`): permitida, e o código anterior pode voltar.
- `adiante` (`create or replace`, restrições, índice único, política ou gatilho em tabela existente, `revoke`): permitida, mas **sem rollback de código**; corrige-se adiante.
- `risco` (`drop`, `delete`, `update`, `truncate`, alteração de coluna, bloco `do` e tudo que não for reconhecido): **recusada**, mesmo autorizada.

O classificador lê só os comandos de topo: **não analisa corpo de função** e não substitui a revisão da PR. Para que uma atualização seja aplicável, escrever migrations sem blocos `do`.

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

Se o plano listar migrations, repetir `--migration` para **cada** arquivo autorizado:

```bash
sudo python3 -I -B /opt/gaucha-gestao/c30/releases/SHA/infra/c30/update.py apply --sha SHA --migration ARQUIVO.sql
```

Voltar o código da última atualização:

```bash
sudo python3 -I -B /opt/gaucha-gestao/c30/releases/SHA/infra/c30/update.py rollback
```

`SHA` é o hash completo de 40 caracteres. O clone usa o repositório privado e exige credencial já disponível no host; outra forma de levar um clone completo, com `origin/main`, também serve.

### Interrupção, falha e retorno

- A atualização usa o mesmo lock da retomada e da captura de backup. Antes de tocar na Satisfação, espera até 15 minutos pelo PDF em processamento; se não terminar, cancela sem alterar nada. Um envio em andamento pode ser interrompido e precisa ser repetido pelo usuário.
- Uma falha depois do início deixa `/var/lib/gaucha-backup/c30-update.json` com a fase. Enquanto existir, `reconcile` **recusa** e a unidade systemd falha, inclusive após reiniciar o host: os serviços parados não voltam sozinhos. Corrigir a causa e repetir `apply` com o mesmo SHA e as mesmas autorizações, ou executar `rollback`. Não apagar o arquivo à mão.
- `rollback` restaura o link do frontend e recria, com o checkout e as imagens anteriores, os serviços atualizados. **Nunca reverte schema, apaga ou recria o banco**, e recusa quando houve migration `adiante`. Volta um nível.
- Migration interrompida entre o commit e o registro do hash faz o próximo plano recusar o ledger. Levar ao mantenedor.
- Histórico, sem segredos, em `/var/lib/gaucha-backup/c30-updates.log`.

### Cuidados permanentes

- **Não remover releases nem imagens antigas** sem decisão: o contêiner do banco monta um arquivo do checkout em que foi criado, e o retorno precisa do checkout e das imagens anteriores. Elas acumulam disco.
- Abas abertas podem pedir arquivos do frontend anterior: recarregar a página.
- Mudança em unidades systemd ou no Caddyfile é apenas avisada; a instalação é manual.
- O backup, quando for instalado, registra IDs de imagens: atualizar o `target.json` depois de recriar serviços.

### Homologação futura na C30

Sob GO próprio, com o primeiro SHA integrado que mude somente o frontend e, depois, um que mude um serviço:

1. Anotar contagens de usuários, pesquisas, arquivos e objetos, e os IDs dos contêineres (`sudo docker ps`).
2. Clonar, executar `plan` e conferir que o frontend implantado, o backend e os componentes listados são os esperados. Parar se houver impedimento.
3. `apply`. Conferir login pelo HTTPS, leitura de um registro real existente e, se a Satisfação foi recriada, um PDF sintético.
4. Comparar contagens e IDs: somente os serviços listados podem ter mudado.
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
3. **Backup restaurável: adiado** para frente própria, com [três pendências registradas](C30_BACKUP_OPERATIONAL_PLAN.md#pendências-da-composição-gaucha-c30). A contagem das pesquisas começa sem ele, sob [aceite temporário e limitado](../planning/DECISION_REGISTER.md#c30--contagem-das-pesquisas-sem-backup-operacional--27122026). Guardar no computador do mantenedor todos os PDFs enviados.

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

Cobre instalação limpa, atualização exclusiva do frontend e seletiva de serviços, migration aditiva e recusa de destrutiva, falha parcial com retorno, repetição recusada, instância divergente, travas de DEV e CI, Identity, origem estranha, rotas brutas, acesso sem `apikey`, upload e processamento em três unidades, recuperação do administrador, negativas de sessão, unidade e HBA, limites do worker, reconhecimento pelo backup, partida após parada total, dados ausentes, journal de captura e revogação.

**Não cobre:** reinicialização física, `systemd`, Caddy, Cloudflare, navegador, hardware da C30, carga, `mountpoint` real e captura ou restauração de backup.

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
