"""Modelo 01, mesmas folhas da matriz: grava o resultado por folha do motor montado em /repo."""
import collections, hashlib, json, sys
from concurrent.futures import ProcessPoolExecutor
from common import *
import matrix, synth01, synth02 as s
def one(case):
    i,kind,style,marks,params,fk=case
    marks=[m for m in marks if m[0]<8]
    if params["turn"] in (1,3): params=dict(params,shift=(params["shift"][0]-4,params["shift"][1]))
    img=matrix.raster(s.scan(synth01.filled(marks,**fk),**params))
    r=pdf_process.read_bitmap(matrix.Bitmap(img))
    rows=r.get("rows")
    return dict(i=i,style=style,image=hashlib.sha256(img.tobytes()).hexdigest()[:16],code=r.get("reason_code") if rows is None else "ok",
        rows=None if rows is None else [[x["state"],x["suggested"],x["reason_code"],x["confirmed"],x["rule"]] for x in rows],
        comment=r.get("comment_status"))
if __name__=="__main__":
    label=sys.argv[1]
    for seed in map(int,sys.argv[2:]):
        with ProcessPoolExecutor(8) as ex: res=list(ex.map(one,list(matrix.cases(300,seed))))
        json.dump(res,open(f"/work/cmp01_{label}_{seed}.json","w"),sort_keys=True)
        print(label,"semente",seed,"lidas",sum(r["code"]=="ok" for r in res),"de",len(res),"rejeições",dict(collections.Counter(r["code"] for r in res if r["code"]!="ok")))
