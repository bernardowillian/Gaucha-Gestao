"""Custo por página do Modelo 01, em série, sobre as mesmas folhas."""
import statistics, sys, time
from common import *
import matrix, synth01, synth02 as s
times=[]
for i,kind,style,marks,params,fk in matrix.cases(30,4321):
    params=dict(params,shift=(params["shift"][0]-4,params["shift"][1])) if params["turn"] in (1,3) else params
    img=matrix.raster(s.scan(synth01.filled([m for m in marks if m[0]<8],**fk),**params))
    t=time.perf_counter(); pdf_process.read_bitmap(matrix.Bitmap(img)); times.append(time.perf_counter()-t)
print(sys.argv[1],"mediana %.2f máx %.2f"%(statistics.median(times),max(times)))
