import pypdfium2 as pdf, numpy as np, cv2 as cv, sys
for n in ("branco","digitalizacao_A4"):
    d=pdf.PdfDocument(f"/in/modelo_02_referencia_{n}.pdf")
    p=d[0]; print(n,len(d),"pt",p.get_size(),"mm",[round(v*25.4/72,1) for v in p.get_size()],"rot",p.get_rotation())
    print(" objects",[o.type for o in p.get_objects()][:6], len(list(p.get_objects())))
    img=p.render(scale=300/72).to_numpy()
    cv.imwrite(f"/work/{n}.png",img); print(" px",img.shape)
