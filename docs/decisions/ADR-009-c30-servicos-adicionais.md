# ADR-009 — Serviços adicionais e dados na C30

**Status: Aceito pelo mantenedor em 27/12/2026 (decisão de arquitetura, não aceite operacional). Não autoriza instalação.**  
**Data: 27/12/2026**  
**Adequa:** o item 3 (runtime) e o item 4 (host dedicado) do [ADR-008](ADR-008-production-host-thinkstation-c30.md). Os demais itens e os critérios de aceite do host permanecem.  
**Relacionado:** [ADR-005](ADR-005-core-authorization.md), [ADR-006 proposto](ADR-006-infra-v1-reused-hardware.md), [instalação persistente](../operations/C30_INSTALLATION.md).

## Contexto

O ADR-008 fixa o perfil mínimo de cinco serviços. Identity e o processamento de PDFs de Satisfação, já integrados e validados no DEV e na CI, exigem serviços que esse perfil não inclui. A C30 também hospeda o ERP de Contratos e tem um disco rígido com uso prolongado além do SSD.

## Decisão

1. Acrescentar ao perfil da C30: `identity`, `satisfaction-upload`, `satisfaction-transfer` e um único `satisfaction-worker`, limitado a 2 CPUs e 1 GiB, com processamento sequencial.
2. Usar as versões validadas no DEV e na CI, declaradas na [composição](../../infra/c30/compose.yaml).
3. Manter banco e objetos no SSD, em volume separado do sistema e do Docker. O disco rígido guarda os originais da instalação anterior e pode receber cópias adicionais; não é a cópia independente exigida.
4. Admitir, enquanto durar o piloto, a convivência com o ERP, sem compartilhar rede, banco, volume ou credencial.
5. Não exigir `key-auth` no gateway: a chave anônima é pública no frontend. A fronteira é Identity, grants e RLS, com prova negativa no ensaio.
6. Publicar somente em `127.0.0.1`, atrás do Caddy e do Cloudflare Tunnel.

## Consequências

- Mais memória em uso num host de 8 GiB. A capacidade precisa ser medida no primeiro processamento.
- O SSD concentra dados e sistema: a falha dele exige restauração de cópia fora do host.
- A convivência com o ERP contraria o host dedicado do ADR-008 e compartilha falhas, CPU, memória e janela de manutenção.
- Objetos ficam no Storage local, não em R2 como previu o [ADR-004](ADR-004-platform-stack.md). Adotar R2 exige decisão e trabalho próprios.

## Fora desta decisão

Autorização técnica para várias unidades ([contrato](../modules/satisfaction/SAT05_CONSUMIDOR_COMPARTILHADO.md), autorizado em separado), recuperação do administrador, backup operacional e GO.
