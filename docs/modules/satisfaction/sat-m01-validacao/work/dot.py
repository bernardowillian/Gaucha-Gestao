"""Diagnóstico do ponto solto: sementes próprias, fora da calibração e da validação."""
import collections, sys
from common import *
import matrix, synth01, synth02 as s
from satisfaction_domain import omr, omr_engine
for model,mod,n in (("modelo_02",s,10),("modelo_01",synth01,8)):
    for radius in (2,4,6):
        for alone in (False,True):
            c_=collections.Counter(); ex=None
            for seed in range(4000,4004):
                rng=np.random.default_rng(seed)
                cols=[int(c) for c in rng.integers(0,4,n)]; other=[int(rng.integers(c+1,5)) for c in cols]
                form=mod.filled([] if alone else [(r,d,"x") for r,d in enumerate(other)],seed=seed)
                for r,c in enumerate(cols):
                    cv.circle(form,s.p((mod.XS[c]+mod.XS[c+1])/2,(mod.YS[r]+mod.YS[r+1])/2),radius,(40,40,40),-1)
                res=pdf_process.read_bitmap(matrix.Bitmap(matrix.raster(s.scan(form,skew=float(rng.uniform(-2,2))))),model)
                for k,x in enumerate(res.get("rows",[])):
                    who=None if x["suggested"] is None else ("ponto" if x["suggested"]==list(omr.OPTIONS)[cols[k]] else "x" if x["suggested"]==list(omr.OPTIONS)[other[k]] else "outra")
                    c_[(x["state"],who)]+=1
                    if ex is None and who=="ponto": ex={k2:v for k2,v in x.items() if "crop" not in k2}
            print(model,"raio_px",radius,"só ponto" if alone else "ponto+X",dict(c_), "" if ex is None else ex)
print("PX",s.PX)
