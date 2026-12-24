# SAT-M01 PR 1 — validação parcial e retomada

**A validação não está concluída.** Interrompida em 24/12/2026. Amostras sintéticas; nenhum documento real. **PROD NO-GO.**

## Concluído sobre o motor deste commit

Hashes em `saidas/motor-no-commit.sha256`.

| Verificação | Resultado |
| --- | --- |
| Testes Python | 204 aprovados |
| `ruff check` e `ruff format --check` (0.17.6) | Aprovados |
| Calibração, semente 101, Modelo 02 (300 folhas) | 298 lidas (99,33%); 1.930 votos corretos, nenhum errado |
| Calibração, semente 101, Modelo 01 (150 folhas) | 150 lidas; nenhum voto errado |
| X sobre a divisória, sementes 5000–5039 | Modelo 02: nenhum voto válido errado; Modelo 01: 320 corretos |
| Banco descartável: ledger SAT-05 nos dois modelos e catálogo SAT-09 | Aprovados |
| Troca de modelo durante entrada em andamento | Esperou o bloqueio e foi recusada |

O ledger do Modelo 02 foi uma variante descartável do `sat05-ledger.sql`; não faz parte da CI.

## Concluído sobre versões anteriores do motor (não valem como resultado final)

| Semente final | Modelo 02 | Achado que motivou nova regra |
| --- | --- | --- |
| 9001 (`saidas/1-…`) | 592/600 (98,67%), nenhum voto errado nas folhas | Ponto solto publicado como voto |
| 31337 (`saidas/2-…`) | 593/600 (98,83%), 1 voto errado em 3.846 | Traço sobre a divisória |

Na semente 31337: Modelo 01 com 295/300 (rejeições `continuity` e `rows`); nenhuma leitura no leitor incompatível (200 em cada sentido); nenhum voto errado ou publicado em modelo incompatível nos riscos, dobras e cortes; referência determinística do Modelo 01 (384 amostras) com SHA-256 `a84172e01b7794aa5685c13811bf6be3c538a5e6e0f03ed9d062af3a186aa260`, igual à da `main`.

As folhas do Modelo 01 rejeitadas nas sementes finais não foram comparadas, folha a folha, com o motor da `main`.

## Falta executar

Sobre o motor deste commit, a semente final **70707**: matriz (600 + 200 folhas), riscos e marcas ambíguas, divisória com sementes 6000–6039 e a referência determinística do Modelo 01. A execução iniciada terminou só os testes Python (`saidas/3-…`).

Também não executados: CI, PR, `verify:docs:diagrams`, migration no DEV persistente, homologação manual, prova de campo, medição na C30 e revisão independente.

## Como retomar

Exige Docker e a imagem local `gaucha-gestao-local-satisfaction-worker:latest`. A pasta `~/sat-m01-retomada` do notebook tem os scripts e os PDFs de referência, que não vão para o GitHub (hashes em `saidas/referencias.sha256`). Sem ela, copie `run.sh` e `work/` para uma pasta nova e coloque os quatro PDFs em `in/`. O `run.sh` monta o repositório somente para leitura, no caminho usado neste notebook.

```bash
cd /hd/projetos-empresa/Gaucha-Gestao && git switch claude/sat-m01-fundacao-processamento && sha256sum -c docs/modules/satisfaction/sat-m01-validacao/saidas/motor-no-commit.sha256
```

```bash
~/sat-m01-retomada/run.sh -m pytest -p no:cacheprovider -q tests
```

```bash
~/sat-m01-retomada/run.sh /work/matrix.py 70707 600 200 | tee ~/sat-m01-retomada/saidas/final-70707-matriz.txt
```

```bash
~/sat-m01-retomada/run.sh /work/final.py | tee ~/sat-m01-retomada/saidas/final-70707-adversarial.txt
```

```bash
sed 's/5000+i) for m in/6000+i) for m in/' ~/sat-m01-retomada/work/div.py > ~/sat-m01-retomada/work/div2.py && ~/sat-m01-retomada/run.sh /work/div2.py
```

```bash
~/sat-m01-retomada/run.sh /work/golden01.py | head -1
```

A matriz leva cerca de meia hora. Se uma regra do motor mudar depois de ver o resultado da 70707, use outra semente nova.

## Ponto pendente de decisão

Nos dois modelos, com uma opção rasurada mais favorável e um X na mesma linha, a regra existente `best_marked_option_v1` publica a rasurada.
