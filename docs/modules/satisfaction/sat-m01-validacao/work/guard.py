"""PROTÓTIPO (fora do repositório): assinatura da tabela do Modelo 02 e guarda de linhas excedentes."""
import json, collections, time, itertools
from concurrent.futures import ProcessPoolExecutor
from common import *
from satisfaction_domain import omr
import synth02 as s
W=np.array([16.55,16.13,13.8,14.44,15.28]); CUM=np.concatenate([[0],np.cumsum(W)/W.sum()])
PITCH=(72.77-22.23)/11/W.sum()      # passo das linhas / largura das opções
LABEL=100.16/W.sum()                # borda esquerda / largura das opções
def prepare(image):
    scale=min(1,1500/max(image.shape[:2])); small=cv.resize(image,None,fx=scale,fy=scale,interpolation=cv.INTER_AREA)
    angle=omr.skew_angle(small,12)
    base=omr.adaptive_ink(cv.cvtColor(small,cv.COLOR_BGR2GRAY))
    def sharp(a):
        m=cv.getRotationMatrix2D((base.shape[1]/2,base.shape[0]/2),a,1); r=cv.warpAffine(base,m,base.shape[::-1],flags=cv.INTER_NEAREST)>0
        return float(np.square(r.sum(0,dtype=float)).sum()+np.square(r.sum(1,dtype=float)).sum())
    angle=float(max(np.arange(angle-0.8,angle+0.81,0.1),key=sharp))
    aligned,_=omr.deskew_with_padding(small,angle)
    return angle,omr.adaptive_ink(cv.cvtColor(aligned,cv.COLOR_BGR2GRAY))
def signature(image,tol=0.018):
    angle,mask=prepare(image); found=[]
    for turn in range(4):
        ink=np.ascontiguousarray(np.rot90(mask,turn)); h,w=ink.shape
        hor,ver=omr.line_masks(ink)
        xs=omr.peaks(np.count_nonzero(ver,axis=0),h*0.11)
        for l,r in itertools.permutations(xs,2):
            width=r-l
            if not 0.25*w<=width<=0.60*w: continue
            cols=[min(xs,key=lambda x:abs(x-(l+c*width))) for c in CUM]
            err=max(abs(x-(l+c*width)) for x,c in zip(cols,CUM))/width
            if len(set(cols))!=6 or err>tol: continue
            pitch=PITCH*width
            prof=np.count_nonzero(cv.dilate(hor[:,l:r],np.ones((3,1),np.uint8)),axis=1)/width
            ys=omr.peaks(prof,0.45)
            for first in ys:
                m=[min(ys,key=lambda y:abs(y-(first+i*pitch))) for i in range(12)]
                dev=[abs(y-(first+i*pitch))/pitch for i,y in enumerate(m)]
                if len(set(m))<12 or max(dev)>0.22: continue
                sup=min(np.any(ver[m[0]:m[-1],max(0,x-4):x+5],axis=1).mean() for x in cols)
                if sup<0.6: continue
                def present(a,b):
                    a,b=max(0,int(a)),min(h,int(b))
                    return sum(b>a and np.any(ver[a:b,max(0,x-4):x+5],axis=1).mean()>=0.6 for x in (cols[1],cols[3],cols[4]))
                gap=0.2*pitch
                if present(m[0]-pitch+gap,m[0]-gap)>1 or present(m[-1]+gap,m[-1]+pitch-gap)>1: continue
                found.append((sup-np.mean(dev)-err,turn,cols,m,angle))
    if not found: return None
    best=max(found,key=lambda f:f[0]); return best
def extra_rows(grid_rows_ys,xs,ink):
    """Linhas no mesmo passo, com as divisórias internas, além da grade aceita pelo Modelo 01."""
    row=float(np.median(np.diff(grid_rows_ys))); hor,ver=omr.line_masks(ink); l,r=xs[0],xs[-1]
    prof=np.count_nonzero(cv.dilate(hor[:,l:r],np.ones((3,1),np.uint8)),axis=1)/(r-l)
    ys=omr.peaks(prof,0.45)
    def walk(start,step):
        n=0; y=start
        while n<4:
            near=[c for c in ys if abs(c-(y+step))<=0.2*row]
            if not near: break
            a,b=sorted((y,near[0]))
            if sum(np.any(ver[a:b,max(0,x-4):x+5],axis=1).mean()>=0.7 for x in xs[1:-1])<3: break
            y=near[0]; n+=1
        return n
    return walk(grid_rows_ys[0],-row),walk(grid_rows_ys[-1],row)
def grid_frame(grid):
    """Reprojeta a grade aceita para a máscara reduzida e alinhada."""
    g=grid.geometry; 
    full_h,full_w=grid.image.shape[:2]; k=1500/max(full_h,full_w)
    ink=omr.adaptive_ink(cv.cvtColor(cv.resize(grid.image,None,fx=k,fy=k,interpolation=cv.INTER_AREA),cv.COLOR_BGR2GRAY))
    return [int(round(y*k)) for y in grid.ys],[int(round(x*k)) for x in grid.xs],ink
