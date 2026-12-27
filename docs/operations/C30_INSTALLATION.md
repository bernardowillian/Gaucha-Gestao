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

## Limite do processamento de PDFs

**Bloqueia a entrada em operação.** O requisito é processar várias unidades; a [proposta](../modules/satisfaction/SAT05_CONSUMIDOR_COMPARTILHADO.md) aguarda decisão. Até lá, **um consumidor técnico atende uma única unidade**, conforme o vínculo do SAT-05. Com o worker único desta composição, só a unidade escolhida tem PDFs processados. O serviço de transferência admite no máximo dois consumidores. Atender mais unidades exige decisão própria sobre o contrato de autorização. Cadastro manual e revisão não dependem do worker.

O [cadastro manual](../modules/satisfaction/CONTRACT.md) já existe na versão atual da interface. Ele não está no STAGING atual (`f9f041e`), anterior ao módulo.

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

1. `sudo systemctl disable --now gaucha-staging.service`. Conferir que os cinco contêineres pararam e que `docker inspect -f '{{.HostConfig.RestartPolicy.Name}}'` mostra `no` em todos; outra política os religaria após uma reinicialização, disputando a porta.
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

**Satisfação.** Depois de cadastrar a unidade pela Administração:

```bash
sudo python3 -I -B infra/c30/c30.py satisfaction --unit-code CODIGO
```

**Partida após reinicialização.** Instalar as duas [unidades systemd](../../infra/c30/systemd) e habilitar `gaucha-c30.timer`. Os contêineres usam `restart: "no"`: a retomada só ocorre depois de montado o HDD, inicia o que está parado sem recriar e vincula novamente o worker. Um consumidor revogado permanece revogado e a unidade systemd falha.

## Retorno

Desabilitar `gaucha-c30.timer`, parar o projeto `gaucha-c30` sem remover volumes, restaurar o Caddyfile anterior e executar `sudo systemctl enable --now gaucha-staging.service`. Dados criados na instalação nova não retornam à anterior.

## Rede

A composição não depende do firewall do host: publica somente o gateway, em `127.0.0.1`; o banco não é publicado e as redes do SAT-05 são internas e isoladas. Um firewall como o UFW não filtraria portas publicadas pelo Docker. O acesso público continua apenas pelo Cloudflare Tunnel até o Caddy. A exposição dos demais serviços do host não muda e é avaliação separada.

## Antes do primeiro lote real

1. **Senha do administrador** guardada no gerenciador de senhas do mantenedor. A redefinição pela interface recusa a própria conta e contas administrativas, e não há e-mail de recuperação: um segundo administrador não resolve.
2. **Recuperação emergencial**, a implementar com aprovação: comando local de root que confirma o alvo como administrador ativo, grava a senha digitada no terminal pela API administrativa do Auth, o que encerra as sessões, e registra auditoria; com ensaio.
3. **Backup restaurável**: configurar o destino fora do host, capturar uma vez e **provar a importação** num ambiente descartável. A ferramenta verifica o pacote, mas a importação no banco e no Storage nunca foi ensaiada.

## Backup

A ferramenta do [plano operacional](C30_BACKUP_OPERATIONAL_PLAN.md) reconhece a composição com `"profile": "gaucha-c30"` em `target.json`, com as imagens de `db` e dos oito serviços interrompidos, e exige `/home` montado. O perfil pressupõe a composição completa, com o consumidor já provisionado. `recovery.age` e `structure` precisam abranger `/etc/gaucha-gestao/c30` e `db-config`. **Instalar, agendar, capturar e restaurar são gates separados; nenhum foi executado.** A recuperação integral com Identity segue sem prova.

## Fora do alcance desta preparação

- Atualização de versão sobre a instalação: `migrate` aplica migrations pendentes, mas a troca de imagens e o retorno ainda não têm roteiro.
- Rotação de chaves e senhas. As chaves de API geradas valem cinco anos.
- Recuperação emergencial do administrador ([D01](../planning/DECISION_REGISTER.md)).
- Monitoramento e alertas além do estado das unidades systemd.
- Perfil de miniaturas e executor de derivados.

## Ensaio descartável

Cria projeto, porta, rede `172.31.247.0/27`, diretórios e segredos próprios, usa PDF sintético e remove somente o que criou. A CI o executa como root (`c30-persistent-rehearsal`).

```bash
C30_REHEARSAL=descartavel python3 -B infra/c30/rehearse.py
```

Cobre instalação limpa, repetição recusada, instância divergente, travas de DEV e CI, Identity, origem estranha, rotas brutas, acesso sem `apikey`, upload e processamento, negativas de sessão, unidade e HBA, limites do worker, reconhecimento pelo backup, partida após parada total, dados ausentes, journal de captura e revogação.

**Não cobre:** reinicialização física, `systemd`, Caddy, Cloudflare, navegador, hardware da C30, carga, `mountpoint` real e captura ou restauração de backup.

## Decisões pendentes antes do GO

1. Aprovar o [ADR-009 proposto](../decisions/ADR-009-c30-servicos-adicionais.md), com os serviços adicionais, o SSD, o convívio com o ERP e o gateway sem `key-auth`.
2. Aprovar o [consumidor compartilhado](../modules/satisfaction/SAT05_CONSUMIDOR_COMPARTILHADO.md) para várias unidades.
3. Revisão de segurança aplicável, recuperação emergencial do administrador e recuperação integral ([D01](../planning/DECISION_REGISTER.md)).
