from common import *
import matrix, synth02 as s
from satisfaction_domain import omr, omr_model02 as m
n=0
for case in matrix.cases(120,101):
    i,kind,style,marks,params,fk=case
    if params["turn"]!=1 or abs(params["skew"])<1.9: continue
    img=matrix.raster(s.scan(s.filled(marks,**fk),**params))
    reduced,angle,aligned,mx,mask=m._prepare(img)
    if m._search(img,.018)[1]: continue
    print("case",i,"angle",angle,"true",params["skew"])
    for turn in (3,1):
        ink=np.ascontiguousarray(np.rot90(mask,turn)); hor,ver=omr.line_masks(ink); h,w=ink.shape
        xs=omr.peaks(np.count_nonzero(ver,axis=0),h*0.11); sets=list(m._column_sets(xs,w,0.018))
        print(" turn",turn,(h,w),"nsets",len(sets))
        for cols,err in sets[:2]:
            span=cols[-1]-cols[0]
            band=cv.dilate(hor[:,cols[0]:cols[-1]],np.ones((3,1),np.uint8)); cnt=np.count_nonzero(band,axis=1)/span
            ys=omr.peaks(cnt,.3)
            print("  cols",cols,"span",span,"nom",round(m.PITCH*span,2),"ys",[(y,round(float(cnt[y]),2)) for y in ys])
        cv.imwrite(f"/work/dbg_h{turn}.png",hor); cv.imwrite(f"/work/dbg_i{turn}.png",ink)
    break
