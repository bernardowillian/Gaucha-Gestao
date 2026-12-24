import json, collections, time, sys
from concurrent.futures import ProcessPoolExecutor
from common import *
from satisfaction_domain import omr, omr_engine
import synth02 as s, guard, golden01, adv
OPT=list(omr.OPTIONS)
def render(page):
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(pdf_bytes([page],A4)); f.flush()
        import pypdfium2 as pdf
        d=pdf.PdfDocument(f.name); return np.array(pdf_process.render_page(d[0]).to_numpy())
def read02(img,sig):
    """Modelo 02 com o classificador atual, em duas janelas de 8 linhas."""
    _,turn,cols,ys,angle=sig
    scale=min(1,1500/max(img.shape[:2])); aligned,_=omr.deskew_with_padding(img,angle)
    full=np.ascontiguousarray(np.rot90(aligned,turn)); k=1/scale
    xs=tuple(round(x*k) for x in cols); y=tuple(round(v*k) for v in ys[1:])
    ink=omr.adaptive_ink(cv.cvtColor(full,cv.COLOR_BGR2GRAY)); out=[None]*10
    for off in (0,2):
        g=omr.Grid(full,ink,xs,y[off:off+9],0,None,omr.MONO)
        for i,cells in enumerate(omr.cell_features(g,omr.MONO)): out[off+i]=out[off+i] or omr.classify_row(cells,omr.MONO)
    return out
def m02(case):
    i,kind,marks,params,fk=case
    img=render(s.scan(s.filled(marks,**fk),**params))
    t=time.perf_counter(); sig=guard.signature(img); t=time.perf_counter()-t
    out=dict(found=sig is not None,t=t,kind=kind,style=marks[0][2] if marks else "-")
    if sig:
        truth={r:OPT[c] for r,c,_ in marks}; got=read02(img,sig)
        out["cells"]=collections.Counter(
          ("certo" if a["state"]=="valid" and a["suggested"]==truth.get(r) else
           "errado_publicavel" if a["state"]=="valid" else
           "branco_certo" if a["state"]=="blank" and r not in truth else
           "branco_perdido" if a["state"]=="blank" else "pendente") for r,a in enumerate(got))
    return out
def m01(job):
    (i,mono,marks,img),fam=job
    page=golden01.on_a4(img) if fam=="a4" else img
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(pdf_bytes([page],A4) if fam=="a4" else pdf_bytes([page])); f.flush()
        import pypdfium2 as pdf
        raster=np.array(pdf_process.render_page(pdf.PdfDocument(f.name)[0]).to_numpy())
    out=dict(sig=guard.signature(raster) is not None,accepted=False)
    try: grid=omr_engine.recognize_grid(raster)
    except omr.GeometryError: return out
    ys,xs,ink=guard.grid_frame(grid)
    return out|dict(accepted=True,extra=guard.extra_rows(ys,xs,ink),profile=grid.profile.version)
def bad(job):
    name,eq,skew,turn=job
    form=s.filled(adv.MARKS); kind,val=name
    if kind=="risco": cv.line(form,s.p(val,22.0),s.p(val,89.5),(30,30,30),3)
    if kind=="corte": form[:, :int(val*s.PX)]=255
    if eq: form=adv.hyp.equalize(form)
    raster=render(s.scan(form,turn=turn,skew=skew))
    out=dict(case=f"{kind}@{val}",eq=eq,sig=guard.signature(raster) is not None,accepted=False)
    try: grid=omr_engine.recognize_grid(raster)
    except omr.GeometryError: return out
    ys,xs,ink=guard.grid_frame(grid)
    return out|dict(accepted=True,extra=guard.extra_rows(ys,xs,ink))
if __name__=="__main__":
    with ProcessPoolExecutor(8) as ex:
        res=list(ex.map(m02,list(s.cases(300,seed=23))))
        f=[r for r in res if r["found"]]
        print("M02 assinatura",len(f),"/",len(res),"tempo mediano s",round(float(np.median([r["t"] for r in res])),3),"máx",round(max(r["t"] for r in res),3))
        print("  não achadas por tipo",collections.Counter(r["kind"] for r in res if not r["found"]))
        for st in ("x","check","thin","faint","-"):
            c=sum((r["cells"] for r in f if r["style"]==st),collections.Counter())
            if c: print("  leitura",st,dict(c))
        jobs=[(c,fam) for fam in ("nativo","a4") for c in golden01.corpus()]
        r1=list(ex.map(m01,jobs)); acc=[r for r in r1 if r["accepted"]]
        print("M01 amostras",len(r1),"assinatura M02 (falso positivo)",sum(r["sig"] for r in r1))
        print("  linhas extras (acima,abaixo) por perfil",collections.Counter((r["profile"],r["extra"]) for r in acc))
        base=json.load(open("/work/adv.json")); accepted={(r["case"],r["eq"],r["skew"],r["turn"]) for r in base if r["accepted"]}
        names=[("risco",x) for x in (30.5,39.6,48.8,56.0,79.0,83.8)]+[("corte",x) for x in (20,45,60,75,90)]
        jobs=[(n,e,k,t) for n in names for e in (False,True) for k,t in ((0.0,1),(1.3,1),(-2.1,3))]
        r2=list(ex.map(bad,jobs)); fa=[r for r in r2 if r["accepted"]]
        print("Adversariais",len(r2),"aceitos pelo motor M01",len(fa),"| desses, assinatura pega",sum(r["sig"] for r in fa),
          "| linhas extras pegam",sum(r["extra"][0]>=2 or r["extra"][1]>=1 for r in fa),"| alguma pega",sum(r["sig"] or r["extra"][0]>=2 or r["extra"][1]>=1 for r in fa))
        print("  detalhe",[(r["case"],r["eq"],r["sig"],r["extra"]) for r in fa])
        print("  assinatura achada por defeito",collections.Counter((r["case"],r["sig"]) for r in r2))
