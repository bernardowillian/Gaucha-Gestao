import json
from common import *
import golden01
from satisfaction_domain import omr, omr_model02 as m, omr_engine
import pypdfium2 as pdf
res=json.load(open("/work/golden01.json"))
bad=[r["i"] for r in res if r["code"]=="incompatible_model"]
for i,mono,marks,img in golden01.corpus():
    if i not in bad: continue
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(pdf_bytes([img])); f.flush()
        ras=np.array(pdf_process.render_page(pdf.PdfDocument(f.name)[0]).to_numpy())
    g=omr_engine.recognize_grid(ras)
    print(i,mono,g.profile.version,g.geometry["strategy"],"linhas extras",m.exceeds_model01(g),"assinatura",m.has_signature(ras))
    print(marks); print("ys",g.ys,"xs",g.xs,ras.shape)
    cv.imwrite("/work/bad.png",ras)
    reduced,angle,aligned,mx,mask=m._prepare(ras)
    for turn in range(4):
        for c in m._candidates(mask,turn,.018):
            span=c[2][-1]-c[2][0]; left=round(c[2][0]-m.LABEL_EDGE/m.TABLE_WIDTH*span)
            ver=omr.line_masks(np.ascontiguousarray(np.rot90(mask,turn)))[1]
            print("turn",turn,"score",round(float(c[0]),3),"cols",c[2],"rows",c[3],"borda",left,
                  round(max((m._continuity(ver,left+d,c[3][0],c[3][-1]) for d in range(-int(.03*span),int(.03*span)+1,4) if left+d>=0),default=0),2))
