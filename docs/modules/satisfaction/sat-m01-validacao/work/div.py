"""X sobre a divisória Ruim|Péssimo: diagnóstico com sementes próprias."""
import collections
from concurrent.futures import ProcessPoolExecutor
from common import *
import matrix, synth01, synth02 as s
def one(job):
    model,seed=job; mod=s if model=="modelo_02" else synth01; n=10 if model=="modelo_02" else 8
    rng=np.random.default_rng(seed)
    form=mod.filled([(r,4,"divider") for r in range(n)],seed=seed)
    res=pdf_process.read_bitmap(matrix.Bitmap(matrix.raster(s.scan(form,skew=float(rng.uniform(-2,2)),blur=float(rng.uniform(0,1.2))))),model)
    c=collections.Counter(); ratios=[]
    for x in res.get("rows",[]):
        key=(x["state"],x["suggested"],x["reason_code"]); c[key]+=1
        if x["state"]=="valid" and x["suggested"]=="insatisfeito":
            f=x["features"]; ratios.append(round(f[3]["density"]/max(f[4]["density"],1e-9),2))
    return model,c,ratios
if __name__=="__main__":
    with ProcessPoolExecutor(8) as ex: res=list(ex.map(one,[(m,5000+i) for m in ("modelo_02","modelo_01") for i in range(40)]))
    for m in ("modelo_02","modelo_01"):
        t=collections.Counter(); r=[]
        for mm,c,q in res:
            if mm==m: t+=c; r+=q
        print(m,dict(t)); 
        if r: print("  razão densidade Ruim/Péssimo nos publicados como Ruim: min %.2f med %.2f max %.2f n %d"%(min(r),float(np.median(r)),max(r),len(r)))
