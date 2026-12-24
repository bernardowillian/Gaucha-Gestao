import json, collections
from concurrent.futures import ProcessPoolExecutor
from common import *
import matrix, synth02 as s
from satisfaction_domain import omr, omr_model02 as m
def stages(case):
    i,kind,style,marks,params,fk=case
    img=matrix.raster(s.scan(s.filled(marks,**fk),**params))
    reduced,angle,aligned,matrix_,mask=m._prepare(img)
    best=collections.Counter()
    for turn in range(4):
        ink=np.ascontiguousarray(np.rot90(mask,turn)); hor,ver=omr.line_masks(ink); h,w=ink.shape
        xs=omr.peaks(np.count_nonzero(ver,axis=0),h*0.11)
        sets=list(m._column_sets(xs,w,0.018)); best["colunas"]=max(best["colunas"],len(sets))
        for cols,err in sets:
            span=cols[-1]-cols[0]; nom=m.PITCH*span
            band=cv.dilate(hor[:,cols[0]:cols[-1]],np.ones((3,1),np.uint8)); cnt=np.count_nonzero(band,axis=1)/span
            for th in (0.45,0.3):
                ys=omr.peaks(cnt,th)
                for f in ys:
                  for l in ys:
                    p=(l-f)/11
                    if not .94*nom<=p<=1.06*nom: continue
                    rows=[min(ys,key=lambda y:abs(y-f-k*p)) for k in range(12)]
                    if len(set(rows))==12 and max(abs(y-f-k*p)/p for k,y in enumerate(rows))<=.2:
                        best[f"linhas{th}"]+=1
                        sup=min(m._continuity(ver,x,rows[0],rows[-1]) for x in cols)
                        best[f"suporte{th}"]=max(best[f"suporte{th}"],round(sup,2))
    return dict(found=bool(m._search(img,.018)[1]),angle=angle,true=params["skew"],turn=params["turn"],sx=params["sx"],sy=params["sy"],blur=params["blur"],con=params["contrast"],best=best)
if __name__=="__main__":
    with ProcessPoolExecutor(8) as ex: res=list(ex.map(stages,list(matrix.cases(120,101))))
    miss=[r for r in res if not r["found"]]
    print("perdidas",len(miss),"/",len(res))
    for r in miss[:12]:
        print(f"giro {r['turn']} skew {r['true']:.2f} est {r['angle']:.2f} sx {r['sx']:.3f} sy {r['sy']:.3f} blur {r['blur']:.1f} con {r['con']:.2f}",dict(r["best"]))
