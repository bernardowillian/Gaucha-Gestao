import collections
from concurrent.futures import ProcessPoolExecutor
from common import *
import synth02 as s, guard, guard_run as g
def one(case):
    i,kind,marks,params,fk=case
    img=g.render(s.scan(s.filled(marks,**fk),**params)); sig=guard.signature(img)
    out=dict(found=bool(sig),turn=params["turn"],skew=abs(params["skew"]),blur=params["blur"],con=params["contrast"],noise=params["noise"])
    if sig:
        truth={r:g.OPT[c] for r,c,_ in marks}; got=g.read02(img,sig)
        wrong=[r for r,a in enumerate(got) if a["state"]=="valid" and a["suggested"]!=truth.get(r)]
        shift={o:sum(a["state"]=="valid" and a["suggested"]==truth.get(r+o) for r,a in enumerate(got)) for o in (-1,0,1)}
        out.update(wrong=len(wrong),shift=max(shift,key=shift.get) if truth else None,rows=wrong)
    return out
def style(a):
    st,seed=a
    marks=[(r,c,st) for r,c in enumerate(s.PATTERN)]
    img=g.render(s.scan(s.filled(marks,seed=seed),skew=(-1.5,0,1.2,2.0)[seed%4])); sig=guard.signature(img)
    if not sig: return st,collections.Counter(sem_grade=1)
    got=g.read02(img,sig)
    return st,collections.Counter("certo" if x["state"]=="valid" and x["suggested"]==g.OPT[c] else "errado_publicavel" if x["state"]=="valid" else x["state"] for x,c in zip(got,s.PATTERN))
if __name__=="__main__":
    with ProcessPoolExecutor(8) as ex:
        res=list(ex.map(one,list(s.cases(300,seed=23))))
        f=[r for r in res if r["found"]]
        print("páginas lidas",len(f),"com algum voto errado",sum(r["wrong"]>0 for r in f),"deslocamento",collections.Counter(r["shift"] for r in f))
        print("erros por página",collections.Counter(r["wrong"] for r in f),"linhas",collections.Counter(x for r in f for x in r["rows"]))
        for k in ("skew","blur","con","noise"):
            print(k,"achadas",round(float(np.mean([r[k] for r in f])),3),"perdidas",round(float(np.mean([r[k] for r in res if not r["found"]])),3))
        print("giro (achada,total)",{t:(sum(r["found"] for r in res if r["turn"]==t),sum(r["turn"]==t for r in res)) for t in range(4)})
        total=collections.defaultdict(collections.Counter)
        for st,c in ex.map(style,[(st,i) for st in ("x","check","circle","divider","erased","faint","thin") for i in range(8)]): total[st]+=c
        for st,c in total.items(): print("estilo",st,dict(c))
