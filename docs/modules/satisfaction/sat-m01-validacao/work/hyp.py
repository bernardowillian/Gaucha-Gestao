import json, collections, sys
from concurrent.futures import ProcessPoolExecutor
from common import *
import synth02 as s
OPT=["muito_satisfeito","satisfeito","razoavel","insatisfeito","muito_insatisfeito"]
def equalize(form):
    """Contrafactual: mesma folha com as cinco colunas de mesma largura."""
    X=np.array([0,*s.XS,210.0])*s.PX; T=np.array([0,*np.linspace(s.XS[0],s.XS[-1],6),210.0])*s.PX
    mx=np.interp(np.arange(form.shape[1]),T,X).astype(np.float32)
    mapx=np.tile(mx,(form.shape[0],1)); mapy=np.tile(np.arange(form.shape[0],dtype=np.float32)[:,None],(1,form.shape[1]))
    return cv.remap(form,mapx,mapy,cv.INTER_LINEAR,borderValue=(255,)*3)
def one(args):
    (i,kind,marks,params,fk),eq=args
    form=s.filled(marks,**fk)
    if eq: form=equalize(form)
    r=read(s.scan(form,**params))
    out=dict(i=i,kind=kind,eq=eq)
    if "rows" not in r: out.update(accepted=False,code=r.get("reason_code")); return out
    g=r["geometry_details"]; rows=r["rows"]
    got=[x["suggested"] if x["state"]=="valid" else None for x in rows]
    truth={row:OPT[col] for row,col,_ in marks}
    match={o:sum(got[k]==truth.get(k+o) and got[k] is not None for k in range(8)) for o in (-1,0,1,2)}
    out.update(accepted=True,strategy=g.get("strategy"),profile=r["profile"]["version"],valid=sum(v is not None for v in got),
      offset=max(match,key=match.get),match=max(match.values()),states=[x["state"] for x in rows])
    return out
if __name__=="__main__":
    n=int(sys.argv[1])
    allc=list(s.cases(n))
    with ProcessPoolExecutor(max_workers=8) as ex:
        for eq in (False,True):
            res=list(ex.map(one,[(c,eq) for c in allc]))
            acc=[r for r in res if r["accepted"]]
            print("== colunas", "equalizadas (contrafactual)" if eq else "da referência aprovada")
            print(" amostras",len(res),"grade aceita",len(acc),"com voto válido",sum(r["valid"]>0 for r in acc),"votos válidos",sum(r["valid"] for r in acc))
            print(" rejeições",collections.Counter(r["code"] for r in res if not r["accepted"]))
            print(" aceites",collections.Counter((r["strategy"],r["profile"],r["offset"]) for r in acc))
            json.dump(res,open(f"/work/hyp_{int(eq)}.json","w"))
