#!/bin/sh
set -e
B=$(cd "$(dirname "$0")" && pwd); cd "$B"
./run.sh /work/matrix.py 70707 600 200 > saidas/final-70707-matriz.txt 2>&1
./run.sh /work/final.py > saidas/final-70707-adversarial.txt 2>&1
sed 's/5000+i) for m in/6000+i) for m in/' work/div.py > work/div2.py
./run.sh /work/div2.py > saidas/final-divisoria-6000.txt 2>&1
./run.sh /work/golden01.py > saidas/final-referencia-modelo01.txt 2>&1
cmp work/golden01.json work/golden01.main.json && echo "IDENTICO à main" >> saidas/final-referencia-modelo01.txt
./run.sh /work/cmp01.py branch 70708 31338 9002 > saidas/final-comparacao-modelo01.txt 2>&1
./run-main.sh /work/cmp01.py main 70708 31338 9002 >> saidas/final-comparacao-modelo01.txt 2>&1
for s in 70708 31338 9002; do
  cmp work/cmp01_branch_$s.json work/cmp01_main_$s.json && echo "semente $s: folha a folha idêntico à main" >> saidas/final-comparacao-modelo01.txt || echo "semente $s: DIVERGE" >> saidas/final-comparacao-modelo01.txt
done
echo FIM
