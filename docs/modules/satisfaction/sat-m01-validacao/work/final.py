"""Validação final: sementes não usadas na calibração, defeitos adversariais e marcas ambíguas."""
import collections, itertools
from concurrent.futures import ProcessPoolExecutor
from common import *
import matrix, synth01, synth02 as s
from satisfaction_domain import omr
OPT=list(omr.OPTIONS)
def defect(form,kind,value):
    h,w=form.shape[:2]
    if kind=="risco": cv.line(form,s.p(value,20),s.p(value,90),(30,30,30),3)
    if kind=="risco_total": cv.line(form,s.p(value,0),s.p(value,105),(60,60,60),2)
    if kind=="dobra": cv.line(form,s.p(0,value),s.p(210,value),(90,90,90),3)
    if kind=="corte_esq": form[:, :int(value*s.PX)]=255
    if kind=="corte_dir": form[:, int(value*s.PX):]=255
    if kind=="corte_sup": form[:int(value*s.PX)]=255
    if kind=="corte_inf": form[int(value*s.PX):]=255
    return form
DEFECTS=([("risco",x) for x in range(12,190,7)]+[("risco_total",x) for x in range(15,190,11)]+[("dobra",y) for y in (20,30,44,57,66,75,84)]
    +[("corte_esq",x) for x in (20,45,60,90,108)]+[("corte_dir",x) for x in (172,150,130)]+[("corte_sup",y) for y in (15,29,34,45)]+[("corte_inf",y) for y in (60,68,75,85)])
def one(job):
    sheet,reader,kind,value,turn,skew=job
    if sheet=="m02": marks=[(r,c,"x") for r,c in enumerate(s.PATTERN)]; form=s.filled(marks)
    else: marks=[(r,c,"x") for r,c in enumerate(s.PATTERN[:8])]; form=synth01.filled(marks)
    img=matrix.raster(s.scan(defect(form,kind,value),turn=turn,skew=skew))
    r=pdf_process.read_bitmap(matrix.Bitmap(img),reader)
    out=dict(sheet=sheet,reader=reader,case=(kind,value))
    if "rows" not in r: return out|dict(read=False,valid=0,wrong=0)
    truth={a:OPT[c] for a,c,_ in marks}
    valid=[(k,x["suggested"]) for k,x in enumerate(r["rows"]) if x["state"]=="valid"]
    return out|dict(read=True,valid=len(valid),wrong=sum(o!=truth.get(k) for k,o in valid))
def ambiguous(job):
    model,kind,seed=job
    rng=np.random.default_rng(seed); n=10 if model=="m02" else 8
    cols=[int(c) for c in rng.integers(0,4,n)]
    mod=s if model=="m02" else synth01
    marks=[]; other={}
    for r,c in enumerate(cols):
        d=int(rng.integers(c+1,5)); other[r]=d
        if kind=="dupla": marks+=[(r,c,"x"),(r,d,"x")]
        if kind=="rasura_e_x": marks+=[(r,c,"erased"),(r,d,"x")]
        if kind=="ponto": marks+=[(r,d,"x")]
    form=mod.filled(marks,seed=seed)
    if kind=="ponto":
        for r,c in enumerate(cols):
            x=(mod.XS[c]+mod.XS[c+1])/2; y=(mod.YS[r]+mod.YS[r+1])/2; cv.circle(form,s.p(x,y),4,(40,40,40),-1)
    img=matrix.raster(s.scan(form,skew=float(rng.uniform(-2,2))))
    r=pdf_process.read_bitmap(matrix.Bitmap(img),"modelo_02" if model=="m02" else "modelo_01")
    c=collections.Counter()
    if "rows" not in r: c["pagina_rejeitada"]+=1; return (model,kind),c
    for k,x in enumerate(r["rows"]):
        if x["state"]!="valid": c[x["state"]]+=1
        elif x["suggested"]==OPT[cols[k]]: c["valido_mais_favoravel" if kind=="dupla" else "valido_opcao_descartada"]+=1
        elif x["suggested"]==OPT[other[k]]: c["valido_outra_marca"]+=1
        else: c["ERRADO_celula_vazia"]+=1
    return (model,kind),c
if __name__=="__main__":
    with ProcessPoolExecutor(8) as ex:
        jobs=[(sheet,reader,k,v,turn,skew) for sheet in ("m01","m02") for reader in ("modelo_01","modelo_02") for k,v in DEFECTS for turn,skew in ((1,1.4),(3,-2.2))]
        res=list(ex.map(one,jobs))
        for sheet in ("m01","m02"):
            for reader in ("modelo_01","modelo_02"):
                sub=[r for r in res if r["sheet"]==sheet and r["reader"]==reader]
                bad=[r for r in sub if (r["wrong"] if sheet[1:]==reader[-2:] else r["valid"])]
                print(f"folha {sheet} leitor {reader}: casos {len(sub)} lidas {sum(r['read'] for r in sub)} válidos {sum(r['valid'] for r in sub)} "
                      f"{'ERRADOS' if sheet[1:]==reader[-2:] else 'PUBLICADOS EM INCOMPATÍVEL'} {sum(r['wrong'] if sheet[1:]==reader[-2:] else r['valid'] for r in sub)}",
                      sorted({r["case"] for r in bad}))
        total=collections.defaultdict(collections.Counter)
        for key,c in ex.map(ambiguous,[(m,k,900+i) for m in ("m01","m02") for k in ("dupla","rasura_e_x","ponto") for i in range(12)]): total[key]+=c
        for key,c in total.items(): print("ambígua",key,dict(c))
