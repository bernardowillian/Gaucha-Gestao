# SAT-05 — processamento de várias unidades

**Estado: opção B autorizada pelo mantenedor em 27/12/2026 e implementada na PR #172, com integração e riscos residuais [aceitos em 27/12/2026](../../planning/DECISION_REGISTER.md#c30--aceites-para-integrar-a-pr-172--27122026). Provada em ambiente descartável. Não aplicada ao DEV persistente nem à C30. PROD NO-GO.**

## Contrato

Processar PDFs de qualquer unidade cadastrada e autorizada, inclusive as criadas depois da instalação, sem intervenção no host, sem um contêiner por unidade e um trabalho por vez.

[Migration `20261228130000`](../../../supabase/migrations/20261228130000_sat05_shared_consumer.sql):

- `consumers.all_units` verdadeiro exige `unit_id` nulo. Existe no máximo um consumidor compartilhado.
- `satisfaction_control.register_shared_consumer` é executado uma vez pelo operador privilegiado, sem concessão a clientes.
- `claim`, lock da tentativa, autorização de transferência e leitura técnica de objetos obtêm a unidade da **pesquisa do trabalho**. A função privada `sat05_research_unit` devolve somente esse identificador.
- O papel do consumidor continua sem acesso a tabelas e com as mesmas cinco funções.

Consumidores de unidade fixa (DEV e CI) continuam restritos à própria unidade. Permanecem a autoridade humana vigente por titular e unidade, a unidade ativa, uma tentativa por consumidor, a prova de transferência por tentativa, RLS, regras de negócio e OMR.

## Fila

A ordem é a do aceite, entre todas as unidades. Um item não retém os demais indefinidamente:

| Situação | Efeito |
| --- | --- |
| Titular sem autoridade ou unidade inativa | Trabalho suspenso na aquisição. O próximo é atendido. |
| Falha de processamento | Trabalho falho. Falhas de transporte repetem até três tentativas. |
| Worker interrompido | Lease vence; após três tentativas o trabalho fica falho. |
| Original sem confirmação | Trabalho falho, em vez do erro que repetia o mesmo item. |

## Riscos residuais

- O banco não limita a identidade técnica a uma unidade. Um worker comprometido pode receber originais e gravar leituras falsas de qualquer unidade **com trabalho na fila**, um trabalho por vez.
- Revogar o consumidor para o processamento de todas as unidades.
- A fila é única: um lote grande de uma unidade atrasa as demais.
- O limite de 60 aquisições em 10 minutos é da plataforma.
- Um trabalho suspenso exige retomada humana, como antes.

## Provas

[Ledger transacional](../../../tests/integration/sat05-ledger.sql): registro negado a clientes, duas unidades em sequência, unidade criada após o provisionamento, perda de permissão, inativação, prova e objeto presos à tentativa, fila sem bloqueio e consumidor fixo. [Ensaio persistente](../../../infra/c30/rehearse.py): processamento real por três unidades, partida após parada e revogação.
