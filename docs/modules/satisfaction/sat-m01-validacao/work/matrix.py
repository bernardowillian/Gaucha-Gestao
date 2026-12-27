"""Matriz pela leitura de produto (read_bitmap). Uso: matrix.py SEMENTE N."""
import sys, collections, time, hashlib, json
from concurrent.futures import ProcessPoolExecutor
from common import *
import pypdfium2 as pdf
import synth01, synth02 as s
from satisfaction_domain import omr
OPT=list(omr.OPTIONS)
STYLES=("x","check","circle","faint","thin","divider","erased")
def cases(n,seed):
    rng=np.random.default_rng(seed)
    for i,kind,marks,params,fk in s.cases(n,seed):
        style=STYLES[int(rng.integers(0,len(STYLES)))]
        if kind=="fraco": style="faint"
        yield i,kind,style,[(r,c,style) for r,c,_ in marks],params,fk
def raster(page):
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(pdf_bytes([page],A4)); f.flush()
        return np.array(pdf_process.render_page(pdf.PdfDocument(f.name)[0]).to_numpy())
class Bitmap:
    def __init__(s,a): s.a=a
    def to_numpy(s): return s.a
def one(job):
    case,sheet,reader=job
    i,kind,style,marks,params,fk=case
    if sheet=="m01":
        marks=[m for m in marks if m[0]<8]
        if params["turn"] in (1,3): params=dict(params,shift=(params["shift"][0]-4,params["shift"][1]))
        form=synth01.filled(marks,**fk)
    else: form=s.filled(marks,**fk)
    img=raster(s.scan(form,**params)); t=time.perf_counter()
    r=pdf_process.read_bitmap(Bitmap(img),reader); t=time.perf_counter()-t
    out=dict(i=i,sheet=sheet,reader=reader,kind=kind,style=style,t=t,turn=params["turn"],skew=params["skew"],sx=params["sx"],sy=params["sy"],written=fk["comment"])
    if "rows" not in r: return out|dict(code=r["reason_code"])
    truth={a:OPT[c] for a,c,_ in marks}; n=8 if reader=="modelo_01" else 10
    cells=collections.Counter()
    for k,a in enumerate(r["rows"]):
        if a["state"]=="valid": cells["certo" if a["suggested"]==truth.get(k) else "ERRADO"]+=1
        elif a["state"]=="blank": cells["branco_certo" if k not in truth else "branco_perdido"]+=1
        else: cells["pendente"]+=1
    return out|dict(code="ok",rows=len(r["rows"]),cells=cells,comment=r["comment_status"])
def report(res,title):
    ok=[r for r in res if r["code"]=="ok"]; total=sum((r["cells"] for r in ok),collections.Counter())
    print(f"== {title}: {len(ok)}/{len(res)} lidas ({100*len(ok)/len(res):.2f}%)","rejeições",dict(collections.Counter(r["code"] for r in res if r["code"]!="ok")))
    if ok:
        print("  votos",dict(total),"| comentário (escrito,status)",dict(collections.Counter((r["written"],r["comment"]) for r in ok)))
        print("  errados por marca",dict(collections.Counter(r["style"] for r in ok if r["cells"]["ERRADO"])),"tempo mediano/máx",round(float(np.median([r["t"] for r in res])),2),round(max(r["t"] for r in res),2))
if __name__=="__main__":
    seed,n=int(sys.argv[1]),int(sys.argv[2]); cross=int(sys.argv[3]) if len(sys.argv)>3 else n//2
    with ProcessPoolExecutor(8) as ex:
        a=list(ex.map(one,[(c,"m02","modelo_02") for c in cases(n,seed)])); report(a,"Modelo 02 no leitor 02")
        b=list(ex.map(one,[(c,"m01","modelo_01") for c in cases(n//2,seed+1)])); report(b,"Modelo 01 no leitor 01")
        report(list(ex.map(one,[(c,"m02","modelo_01") for c in cases(cross,seed+2)])),"CRUZADO folha 02 no leitor 01")
        report(list(ex.map(one,[(c,"m01","modelo_02") for c in cases(cross,seed+3)])),"CRUZADO folha 01 no leitor 02")
    json.dump(a,open(f"/work/matrix_{seed}.json","w"))
