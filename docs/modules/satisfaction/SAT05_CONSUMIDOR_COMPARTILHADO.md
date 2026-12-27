# SAT-05 — processamento de várias unidades

**Estado: proposta de 27/12/2026. Nada implementado. Altera o contrato de autorização técnica e exige decisão do mantenedor.**

## Requisito

Processar PDFs de qualquer unidade cadastrada e autorizada, inclusive as criadas depois da instalação pela interface, sem SSH por unidade, sem um contêiner por unidade e em sequência.

## Contrato atual

Cada consumidor é um usuário técnico, um papel SQL e **uma** unidade ([registro](../../../supabase/migrations/20261214164707_sat05_private_control.sql)). `claim`, o lock da tentativa, a transferência e a leitura técnica de objetos usam a unidade do consumidor. O provisionamento cria papel SQL e usuário no Auth, por operação privilegiada no host, e o ingresso admite até dois consumidores. Não atende ao requisito.

## Opções

| | A. Um consumidor por unidade, provisionado sozinho | B. Um consumidor compartilhado (**recomendada**) |
| --- | --- | --- |
| Unidade nova | Rotina root cria usuário técnico e papel SQL sem operador | Nada a provisionar |
| Contrato no banco | Mantido; a autorização do provisionamento passa a ser automática | Novo tipo de consumidor, sem unidade fixa |
| Código | Worker com várias sessões, ingresso sem o limite de dois, rotina de provisionamento | Cinco funções e uma coluna no banco; worker e ingresso iguais |
| Processo comprometido | Alcança todas as unidades, pois guarda todas as credenciais | Alcança todas as unidades |

A opção A parece mais restritiva, mas um único processo com todas as credenciais não isola unidades entre si, e ela cria privilégios automaticamente.

## Proposta B

1. `consumers.all_units` booleano, com `unit_id` nulo somente quando verdadeiro. Consumidores existentes não mudam.
2. `satisfaction_control.register_shared_consumer`, sem concessão a clientes, para o operador, uma única vez.
3. `claim`, `lock_attempt`, `authorize_transfer` e `sat05_technical_object_allowed` passam a obter a unidade da **pesquisa do trabalho** quando o consumidor é compartilhado. `register_consumer` e a retomada atual seguem iguais.
4. `c30.py satisfaction` deixa de pedir código de unidade.

Permanecem: a autoridade humana vigente, por titular e unidade, conferida em cada aquisição e promoção; unidade ativa; uma tentativa por consumidor; prova de transferência por tentativa; RLS; regras de negócio e OMR.

## Riscos

- O banco deixa de limitar a identidade técnica a uma unidade. Um worker comprometido poderia receber originais e gravar leituras falsas de qualquer unidade **com trabalho na fila**, um trabalho por vez.
- Revogar o consumidor para o processamento de todas as unidades.
- A fila é única: um lote grande de uma unidade atrasa as outras, e um erro persistente no primeiro item bloqueia todas.
- O limite de 60 aquisições em 10 minutos passa a ser da plataforma.

## Testes exigidos

- Duas unidades processadas em sequência pelo mesmo consumidor.
- Unidade cadastrada **depois** do provisionamento, processada sem ação no host.
- Titular sem permissão na unidade A: trabalho suspenso, unidade B segue.
- Unidade inativada: nenhuma aquisição nem promoção.
- Prova de um trabalho não lê nem grava objeto de outro.
- Registro compartilhado negado a `anon`, `authenticated` e `service_role`.
- Consumidor de unidade fixa sem mudança de comportamento (DEV e CI atuais).
- Revogação e retomada no ensaio persistente.

## Estimativa

Migration incremental, testes e CI: cerca de 45 minutos de trabalho do agente, fora a revisão do mantenedor.
