# SAT-M01 PR 1 — scripts e saídas da validação

Resultados e situação dos critérios em [VALIDATION.md](../VALIDATION.md#sat-m01--pr-1). Tudo sintético.

- `validar.sh` executa a sequência final; `run.sh` roda cada script num container descartável, sem rede, com o repositório somente leitura.
- `work/`: geradores de folhas (`synth01.py`, `synth02.py`), matriz (`matrix.py`), riscos e ambiguidades (`final.py`), divisória (`div.py`), ponto solto (`dot.py`), referência do Modelo 01 (`golden01.py`), comparação com a `main` (`cmp01.py`) e tempo (`tempo.py`).
- `saidas/`: `final-*` são do motor identificado em `motor-no-commit.sha256`; `anterior-*` são de versões anteriores e servem só de histórico.

Para reproduzir, copie esta pasta para fora do repositório, coloque em `in/` os quatro PDFs de referência (não versionados; hashes em `saidas/referencias.sha256`) e ajuste nos `run*.sh` o caminho do repositório. A comparação usa `run-main.sh`, cópia do `run.sh` apontando para a `apps/satisfaction` extraída da `main` com `git archive`.
