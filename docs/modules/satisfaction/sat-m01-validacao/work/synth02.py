"""Amostras sintéticas do Modelo 02 sobre a referência aprovada. Sem dados reais."""
import cv2 as cv, numpy as np
PX=300/25.4
XS=[106.68,123.23,139.36,153.16,167.6,182.88]
YS=[26.92,31.58,36.03,40.72,45.38,49.83,54.53,59.18,63.63,68.33,72.77]
PATTERN=[0,1,2,3,4,0,2,4,1,3]
BLANK=cv.imread("/work/branco.png")
def p(x,y): return (int(round(x*PX)),int(round(y*PX)))
def mark(im,row,col,style,rng):
    x=(XS[col]+XS[col+1])/2+rng.uniform(-1.5,1.5); y=(YS[row]+YS[row+1])/2+rng.uniform(-.4,.4)
    ink={"x":40,"check":40,"circle":60,"faint":175,"thin":110,"divider":40,"erased":40}[style]
    t={"x":5,"check":5,"circle":4,"faint":3,"thin":2,"divider":5,"erased":5}[style]
    c=(ink,)*3
    if style=="divider": x=XS[col+1]-1.2 if col<4 else XS[col]+1.2
    if style=="check":
        cv.polylines(im,[np.array([p(x-2.5,y),p(x-.8,y+1.4),p(x+2.6,y-1.7)])],False,c,t,cv.LINE_AA)
    elif style=="circle": cv.ellipse(im,p(x,y),(int(3*PX),int(1.6*PX)),0,0,360,c,t,cv.LINE_AA)
    else:
        for s in (1,-1): cv.line(im,p(x-2.6,y-1.6*s),p(x+2.6,y+1.6*s),c,t,cv.LINE_AA)
    if style=="erased":
        for k in range(9): cv.line(im,p(x-3,y-1.6+k*.4),p(x+3,y-1.2+k*.4),c,4,cv.LINE_AA)
def filled(marks,comment=False,overflow=False,seed=0,header=False):
    rng=np.random.default_rng(seed); im=BLANK.copy()
    for row,col,style in marks: mark(im,row,col,style,rng)
    if comment:
        for base in ([80.0,85.0]+([93.0] if overflow else [])):
            pts=np.array([p(20+i*3.1,base+(1.5 if i%2 else -1.5)*rng.uniform(.3,1)) for i in range(45)])
            cv.polylines(im,[pts],False,(50,50,50),4,cv.LINE_AA)
    return im
def scan(form,turn=1,skew=0.0,shift=(0.0,0.0),sx=1.0,sy=1.0,blur=0.0,noise=0.0,contrast=1.0,persp=0.0,seed=0):
    """Folha 210x105 sobre A4; turn=1 reproduz a referência digitalizada."""
    page=np.full((3508,2481,3),255,np.uint8)
    f=cv.resize(form,None,fx=sx,fy=sy,interpolation=cv.INTER_AREA)
    f=np.ascontiguousarray(np.rot90(f,-turn % 4))
    ox,oy={1:(48.9,2.9),3:(48.9,2.9),0:(0.0,20.0),2:(0.0,20.0)}[turn]
    ox=max(0,int((ox+shift[0])*PX)); oy=max(0,int((oy+shift[1])*PX))
    h=min(f.shape[0],3508-oy); w=min(f.shape[1],2481-ox); page[oy:oy+h,ox:ox+w]=f[:h,:w]
    center=(ox+w/2,oy+h/2)
    if skew:
        M=cv.getRotationMatrix2D(center,skew,1); page=cv.warpAffine(page,M,(2481,3508),borderValue=(255,)*3)
    if persp:
        src=np.float32([[0,0],[2481,0],[2481,3508],[0,3508]]); d=persp*PX
        dst=np.float32([[d,0],[2481-d,0],[2481,3508],[0,3508]])
        page=cv.warpPerspective(page,cv.getPerspectiveTransform(src,dst),(2481,3508),borderValue=(255,)*3)
    if contrast!=1: page=np.clip(255-(255-page.astype(float))*contrast,0,255).astype(np.uint8)
    if blur: page=cv.GaussianBlur(page,(0,0),blur)
    if noise:
        g=np.random.default_rng(seed).normal(0,noise,page.shape[:2])
        page=np.clip(page.astype(float)+g[...,None],0,255).astype(np.uint8)
    return page
def cases(n,seed=7):
    """n digitalizações variadas com respostas conhecidas e preenchimentos distintos."""
    rng=np.random.default_rng(seed)
    for i in range(n):
        kind=("padrao","branco","aleatorio","esparso","fraco")[i%5]
        cols=PATTERN if kind in("padrao","fraco") else list(rng.integers(0,5,10))
        style="faint" if kind=="fraco" else ("x","check","x","thin","x")[i%5]
        rows=[] if kind=="branco" else (range(10) if kind!="esparso" else sorted(rng.choice(10,3,replace=False)))
        marks=[(int(r),int(cols[r]),style) for r in rows]
        params=dict(turn=(1,1,1,3,0,2)[i%6],skew=float(rng.uniform(-3,3)),shift=(float(rng.uniform(-6,6)),float(rng.uniform(-2,8))),
            sx=float(rng.uniform(.985,1.015)),sy=float(rng.uniform(.985,1.015)),blur=float(rng.uniform(0,1.6)),
            noise=float(rng.uniform(0,8)),contrast=float(rng.uniform(.75,1.0)),seed=i)
        yield i,kind,marks,params,dict(comment=i%3==0,seed=i)
