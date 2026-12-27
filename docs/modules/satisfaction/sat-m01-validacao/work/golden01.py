"""Referência de regressão do Modelo 01: saída da main em amostras determinísticas."""
import json, hashlib, collections
from concurrent.futures import ProcessPoolExecutor
from common import *
from synthetic_pdf import form, BLUE, BLACK
def corpus(n=192, seed=11):
    rng=np.random.default_rng(seed)
    for i in range(n):
        mono=bool(i%2); blank=i%16==0
        marks=[] if blank else [(r,int(rng.integers(0,5)),(BLUE,BLACK)[(r+i)%2],("x","check","tiny","erased","boundary","long")[int(rng.integers(0,6)) if i%3==0 else 0]) for r in range(8)]
        img=form(marks,mono=mono,rotation=(i//2)%4,skew=float(rng.uniform(-6,6)),shift=(int(rng.integers(-10,11)),int(rng.integers(-15,11))),comment=(i//8)%2==0)
        yield i,mono,marks,img
def on_a4(img):
    page=np.full((3508,2481,3),255,np.uint8)
    f=img if img.shape[1]<img.shape[0] else np.ascontiguousarray(np.rot90(img,-1))
    scale=(210*300/25.4)/max(f.shape[:2]); f=cv.resize(f,None,fx=scale,fy=scale,interpolation=cv.INTER_LINEAR)
    h,w=min(f.shape[0],3400),min(f.shape[1],2000); page[40:40+h,300:300+w]=f[:h,:w]; return page
def one(a):
    (i,mono,marks,img),family=a
    r=read(img if family=="nativo" else on_a4(img)) if family=="a4" else read_native(img)
    rows=r.get("rows")
    core=dict(i=i,family=family,code=r.get("reason_code"),profile=(r.get("profile") or {}).get("version"),
      rows=None if rows is None else [[x["state"],x["suggested"],x["reason_code"],x["confirmed"],x["rule"]] for x in rows],
      grid=None if rows is None else [r["geometry_details"]["strategy"],r["geometry_details"]["quarter_turns"]],comment=r.get("comment_status"),
      crops=None if rows is None else hashlib.sha256("".join(x["crop"] or "" for x in rows).encode()+(r.get("comment_crop") or "").encode()).hexdigest()[:16])
    return core
def read_native(img):
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(pdf_bytes([img])); f.flush()
        return pdf_process.run(Path(f.name),1)
if __name__=="__main__":
    jobs=[(c,fam) for fam in ("nativo","a4") for c in corpus()]
    with ProcessPoolExecutor(8) as ex: res=list(ex.map(one,jobs))
    data=json.dumps(res,sort_keys=True).encode(); Path("/work/golden01.json").write_bytes(data)
    print("sha256",hashlib.sha256(data).hexdigest())
    for fam in ("nativo","a4"):
        sub=[r for r in res if r["family"]==fam]; acc=[r for r in sub if r["rows"]]
        print(fam,"amostras",len(sub),"aceitas",len(acc),"rejeições",dict(collections.Counter(r["code"] for r in sub if not r["rows"])),
          "estados",dict(collections.Counter(x[0] for r in acc for x in r["rows"])),"perfis",dict(collections.Counter(r["profile"] for r in acc)))
