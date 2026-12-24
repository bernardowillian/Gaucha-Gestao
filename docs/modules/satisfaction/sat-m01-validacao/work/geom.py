import cv2 as cv, numpy as np
from satisfaction_domain import omr
img=cv.imread("/work/branco.png"); g=cv.cvtColor(img,cv.COLOR_BGR2GRAY); ink=(g<200).astype(np.uint8)*255
mm=25.4/300
h=cv.morphologyEx(ink,cv.MORPH_OPEN,np.ones((1,300),np.uint8)); v=cv.morphologyEx(ink,cv.MORPH_OPEN,np.ones((45,1),np.uint8))
def runs(a):
    idx=np.flatnonzero(a); 
    if not idx.size: return []
    return [float((x[0]+x[-1])/2) for x in np.split(idx,np.flatnonzero(np.diff(idx)>2)+1)]
ys=runs((h>0).any(1)); xs=runs((v>0).sum(0)>60)
print("Y mm",[round(y*mm,2) for y in ys]); print("dy mm",[round((b-a)*mm,2) for a,b in zip(ys,ys[1:])])
print("X mm",[round(x*mm,2) for x in xs]); print("dx mm",[round((b-a)*mm,2) for a,b in zip(xs,xs[1:])])
for x in xs:
    col=runs((v[:,int(x)-2:int(x)+3]>0).any(1)); idx=np.flatnonzero((v[:,int(x)-2:int(x)+3]>0).any(1))
    print(" x",round(x*mm,2),"de",round(idx[0]*mm,2),"a",round(idx[-1]*mm,2))
a=cv.imread("/work/digitalizacao_A4.png")
b,gg,r=cv.split(a.astype(int)); print("A4 cromia max", int((np.max(a,axis=2).astype(int)-np.min(a,axis=2)).max()))
yy,xx=np.nonzero(cv.cvtColor(a,cv.COLOR_BGR2GRAY)<200); print("A4 caixa mm",[round(v*mm,2) for v in (xx.min(),yy.min(),xx.max(),yy.max())])
