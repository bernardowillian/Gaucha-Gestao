import pypdfium2 as pdf, numpy as np, cv2 as cv
mm=25.4/300
for n in ("branco","digitalizacao_A4"):
    p=pdf.PdfDocument(f"/in/modelo_01_referencia_{n}.pdf")[0]
    img=p.render(scale=300/72).to_numpy(); cv.imwrite(f"/work/m01_{n}.png",img)
    print(n,[round(v*25.4/72,1) for v in p.get_size()],img.shape,"cromia",int((img.max(2).astype(int)-img.min(2)).max()))
img=cv.imread("/work/m01_branco.png"); ink=(cv.cvtColor(img,cv.COLOR_BGR2GRAY)<200).astype(np.uint8)*255
def runs(a):
    i=np.flatnonzero(a)
    return [float((x[0]+x[-1])/2) for x in np.split(i,np.flatnonzero(np.diff(i)>2)+1)] if i.size else []
h=cv.morphologyEx(ink,cv.MORPH_OPEN,np.ones((1,160),np.uint8)); v=cv.morphologyEx(ink,cv.MORPH_OPEN,np.ones((60,1),np.uint8))
ys=runs((h>0).any(1)); xs=runs((v>0).sum(0)>0)
print("Y",[round(y*mm,2) for y in ys]); print("X",[round(x*mm,2) for x in xs])
for x in xs:
    idx=np.flatnonzero((v[:,max(0,int(x)-2):int(x)+3]>0).any(1)); print(" x",round(x*mm,2),"de",round(idx[0]*mm,2),"a",round(idx[-1]*mm,2))
for y in ys:
    idx=np.flatnonzero((h[max(0,int(y)-2):int(y)+3]>0).any(0)); print(" y",round(y*mm,2),"de",round(idx[0]*mm,2),"a",round(idx[-1]*mm,2))
