"""Defeitos plausíveis que podem satisfazer as condições do motor do Modelo 01."""
import json, collections
from concurrent.futures import ProcessPoolExecutor
from common import *
import synth02 as s, hyp
MARKS=[(r,c,"x") for r,c in enumerate(s.PATTERN)]
def one(a):
    name,eq,skew,turn=a
    form=s.filled(MARKS)
    kind,val=name
    if kind=="risco": cv.line(form,s.p(val,22.0),s.p(val,89.5),(30,30,30),3)
    if kind=="corte": form[:, :int(val*s.PX)]=255
    if eq: form=hyp.equalize(form)
    r=read(s.scan(form,turn=turn,skew=skew))
    out=dict(case=f"{kind}@{val}",eq=eq,skew=skew,turn=turn)
    if "rows" not in r: return out|dict(accepted=False,code=r.get("reason_code"))
    got=[x["suggested"] if x["state"]=="valid" else None for x in r["rows"]]
    match={o:sum(got[k] is not None and got[k]==(hyp.OPT[s.PATTERN[k+o]] if 0<=k+o<10 else None) for k in range(8)) for o in (-1,0,1,2)}
    o=max(match,key=match.get)
    return out|dict(accepted=True,offset=o,match=match[o],valid=sum(v is not None for v in got),profile=r["profile"]["version"],strategy=r["geometry_details"]["strategy"])
if __name__=="__main__":
    names=[("risco",x) for x in (30.5,39.6,48.8,56.0,79.0,83.8)]+[("corte",x) for x in (20,45,60,75,90)]
    jobs=[(n,e,k,t) for n in names for e in (False,True) for k,t in ((0.0,1),(1.3,1),(-2.1,3))]
    with ProcessPoolExecutor(8) as ex: res=list(ex.map(one,jobs))
    json.dump(res,open("/work/adv.json","w"))
    for eq in (False,True):
        sub=[r for r in res if r["eq"]==eq]; acc=[r for r in sub if r["accepted"]]
        print("eq" if eq else "ref", "amostras",len(sub),"aceitas",len(acc),"votos válidos",sum(r["valid"] for r in acc))
        for r in acc: print("  ",r["case"],r["skew"],r["turn"],r["profile"],r["strategy"],"deslocamento",r["offset"],"coincidem",r["match"],"válidos",r["valid"])
