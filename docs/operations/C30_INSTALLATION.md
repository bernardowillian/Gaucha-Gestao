# C30 — instalação persistente da versão atual

**Estado: preparada somente no repositório. Nada foi executado na C30. PROD NO-GO.**

Este roteiro cobre a instalação limpa da versão atual, com Identity e processamento de PDFs de Satisfação, ao lado da instalação anterior. Ele não autoriza parar serviços, instalar, publicar, criar contas reais nem usar dados reais. Cada etapa com efeito na C30 exige GO próprio do mantenedor.

Decisões de 27/12/2026 que o delimitam: instalação limpa sem migração dos registros antigos (D1), cópia integral da instalação anterior preservada na própria C30 (D1), diagnóstico privilegiado em leitura executado por pessoa (D2) e preparação em repositório com PR Draft (D3).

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

## Retorno

Desabilitar `gaucha-c30.timer`, parar o projeto `gaucha-c30` sem remover volumes, restaurar o Caddyfile anterior e executar `sudo systemctl enable --now gaucha-staging.service`. Dados criados na instalação nova não retornam à anterior.

## Rede

A composição não depende do firewall do host: publica somente o gateway, em `127.0.0.1`; o banco não é publicado e as redes do SAT-05 são internas e isoladas. Um firewall como o UFW não filtraria portas publicadas pelo Docker. O acesso público continua apenas pelo Cloudflare Tunnel até o Caddy. A exposição dos demais serviços do host não muda e é avaliação separada.

## Antes do primeiro lote real

1. **Senha do administrador** guardada no gerenciador de senhas do mantenedor. A redefinição pela interface recusa a própria conta e contas administrativas, e não há e-mail de recuperação: um segundo administrador não resolve.
2. **Recuperação emergencial**, se a senha se perder: procedimento abaixo, ensaiado em ambiente descartável. O exercício na C30 faz parte da homologação.
3. **Backup restaurável**: configurar o destino fora do host, capturar uma vez e **provar a importação** num ambiente descartável. A ferramenta verifica o pacote, mas a importação no banco e no Storage nunca foi ensaiada.

## Recuperação emergencial do administrador

Somente por quem tem root na C30, depois de confirmar a identidade do titular. Não há endpoint. A senha é digitada duas vezes no terminal, de 12 a 72 bytes, e não passa por argumento, arquivo ou banco.

```bash
sudo python3 -I -B infra/c30/c30.py recover-admin --email EMAIL
```

O alvo precisa ser um administrador global ativo; caso contrário nada muda. A conta entra em quarentena e as sessões são encerradas antes da troca no Auth. Se o comando falhar depois disso, a conta permanece fechada: repetir até concluir. A trilha `core.system_audit_log` registra `identity_recovery_started` e `identity_recovery_complete`, sem autor da aplicação e com o operador marcado como local privilegiado. O comando não identifica qual pessoa usou o root; o registro do `sudo` é a referência. Não reativa conta desativada nem concede papéis.

## Backup

A ferramenta do [plano operacional](C30_BACKUP_OPERATIONAL_PLAN.md) reconhece a composição com `"profile": "gaucha-c30"` em `target.json`, com as imagens de `db` e dos oito serviços interrompidos, e exige `/home` montado. O perfil pressupõe a composição completa, com o consumidor já provisionado. `recovery.age` e `structure` precisam abranger `/etc/gaucha-gestao/c30` e `db-config`. **Instalar, agendar, capturar e restaurar são gates separados; nenhum foi executado.** A recuperação integral com Identity segue sem prova.

## Fora do alcance desta preparação

- Atualização de versão sobre a instalação: `migrate` aplica migrations pendentes, mas a troca de imagens e o retorno ainda não têm roteiro.
- Rotação de chaves e senhas. As chaves de API geradas valem cinco anos.
- Monitoramento e alertas além do estado das unidades systemd.
- Perfil de miniaturas e executor de derivados.

## Ensaio descartável

Cria projeto, porta, rede `172.31.247.0/27`, diretórios e segredos próprios, usa PDF sintético e remove somente o que criou. A CI o executa como root (`c30-persistent-rehearsal`).

```bash
C30_REHEARSAL=descartavel python3 -B infra/c30/rehearse.py
```

Cobre instalação limpa, repetição recusada, instância divergente, travas de DEV e CI, Identity, origem estranha, rotas brutas, acesso sem `apikey`, upload e processamento em três unidades, recuperação do administrador, negativas de sessão, unidade e HBA, limites do worker, reconhecimento pelo backup, partida após parada total, dados ausentes, journal de captura e revogação.

**Não cobre:** reinicialização física, `systemd`, Caddy, Cloudflare, navegador, hardware da C30, carga, `mountpoint` real e captura ou restauração de backup.

## Decisões pendentes antes do GO

1. Aprovar o [ADR-009 proposto](../decisions/ADR-009-c30-servicos-adicionais.md), com os serviços adicionais, o SSD, o convívio com o ERP e o gateway sem `key-auth`.
2. Aceitar a PR, com os riscos do [consumidor compartilhado](../modules/satisfaction/SAT05_CONSUMIDOR_COMPARTILHADO.md#riscos-residuais).
3. Revisão de segurança aplicável, exercício da recuperação do administrador e recuperação integral ([D01](../planning/DECISION_REGISTER.md)).
