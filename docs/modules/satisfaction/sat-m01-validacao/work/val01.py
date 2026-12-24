import collections
from concurrent.futures import ProcessPoolExecutor
from common import *
from satisfaction_domain import omr, omr_engine
import synth01, synth02 as s, guard, guard_run as g
def one(case):
    i,kind,marks,params,fk=case
    img=g.render(s.scan(synth01.filled(marks,**fk),**params))
    out=dict(sig=guard.signature(img) is not None)
    r=read(s.scan(synth01.filled(marks,**fk),**params))
    if "rows" not in r: return out|dict(code=r.get("reason_code"))
    truth={a:g.OPT[c] for a,c,_ in marks}
    wrong=sum(x["state"]=="valid" and x["suggested"]!=truth.get(k) for k,x in enumerate(r["rows"]))
    grid=omr_engine.recognize_grid(img); ys,xs,ink=guard.grid_frame(grid)
    return out|dict(code="ok",profile=r["profile"]["version"],wrong=wrong,extra=guard.extra_rows(ys,xs,ink),
                    states=[x["state"] for x in r["rows"]],comment=(fk["comment"],r["comment_status"]))
if __name__=="__main__":
    with ProcessPoolExecutor(8) as ex: res=list(ex.map(one,list(synth01.cases(150,5))))
    ok=[r for r in res if r["code"]=="ok"]
    print("amostras",len(res),collections.Counter(r["code"] for r in res),"perfis",collections.Counter(r["profile"] for r in ok))
    print("votos válidos errados",sum(r["wrong"] for r in ok),"estados",collections.Counter(x for r in ok for x in r["states"]))
    print("linhas extras",collections.Counter(r["extra"] for r in ok),"assinatura M02",sum(r["sig"] for r in res))
    print("comentário (escrito,status)",collections.Counter(r["comment"] for r in ok))
