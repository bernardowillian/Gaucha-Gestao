from common import *; import synth02 as s
ref=cv.imread('/work/digitalizacao_A4.png'); me=s.scan(s.filled([]))
for n,im in (("ref",ref),("meu",me)):
    g=im[...,0]<200
    for ax,L in ((0,g.shape[1]),(1,g.shape[0])):
        prof=g.sum(ax); idx=np.flatnonzero(prof>600); 
        grp=np.split(idx,np.flatnonzero(np.diff(idx)>2)+1)
        print(n,"xs" if ax==0 else "ys",[int(np.mean(x)) for x in grp])
