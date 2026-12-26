"""Amostras preenchidas sobre a referência aprovada do Modelo 01. Sem dados reais."""
import cv2 as cv, numpy as np
import synth02 as s
PX=300/25.4
XS=[51.82,79.93,106.17,132.93,159.43,187.79]
YS=[37.63,42.8,47.96,53.13,58.29,63.46,68.62,73.79,78.99]
BLANK=cv.imread("/work/m01_branco.png")
def filled(marks,comment=False,seed=0):
    rng=np.random.default_rng(seed); im=BLANK.copy(); old=(s.XS,s.YS); s.XS,s.YS=XS,YS
    for row,col,style in marks: s.mark(im,row,col,style,rng)
    s.XS,s.YS=old
    if comment:
        for base in (87.0,91.0):
            pts=np.array([s.p(20+i*3.1,base+(1.2 if i%2 else -1.2)) for i in range(45)])
            cv.polylines(im,[pts],False,(50,50,50),4,cv.LINE_AA)
    return im
def cases(n,seed):
    for i,kind,marks,params,fk in s.cases(n,seed):
        marks=[(r,c,st) for r,c,st in marks if r<8]
        params=dict(params); 
        if params["turn"] in (1,3): params["shift"]=(params["shift"][0]-4,params["shift"][1])
        yield i,kind,marks,params,fk
