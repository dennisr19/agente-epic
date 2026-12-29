"""La foto del manglar y de El Cocal: junta unas 36 pasadas despejadas de Sentinel-2 (Copernicus, uso libre con mención)
y las suma con desplazamientos de fracciones de píxel para ganar nitidez. Deja data/foto.webp en Web Mercator.
Pasos: elegir pasadas, leer la zona, alinear y sumar, y proyectar. Requiere numpy, scipy, rasterio y pillow."""

# 1. Pasadas con menos nubes
import urllib.request as u,re,json,concurrent.futures as c
B="https://sentinel-cogs.s3.us-west-2.amazonaws.com/"
def ls(p):return re.findall(r"<Prefix>([^<]+/)</Prefix>",u.urlopen(B+"?list-type=2&delimiter=/&prefix="+p,timeout=30).read().decode())[1:]
S=[]
for t in ("16/P/HR","17/P/KL"):
  ms=[m for y in (2024,2025,2026) for m in ls(f"sentinel-s2-l2a-cogs/{t}/{y}/")]
  with c.ThreadPoolExecutor(16) as e:
    for l in e.map(ls,ms): S+=l
def info(p):
  n=p.split("/")[-2]
  try:
    j=json.load(u.urlopen(B+p+n+".json",timeout=30)); return (j["properties"].get("eo:cloud_cover",101),n,p,j["bbox"])
  except Exception as e: return (999,n,p,str(e))
with c.ThreadPoolExecutor(24) as e: I=sorted(e.map(info,S))
print(len(I))
for i in I[:25]: print(i[0],i[1],[round(x,2) for x in i[3]] if isinstance(i[3],list) else i[3])
json.dump([i for i in I if i[0]<45 and "16PHR" in i[1]],open("s2.json","w"))

# 2. Leer la zona
import json,os,numpy as np,rasterio,concurrent.futures as c
from rasterio.warp import transform_bounds
from rasterio.windows import from_bounds
os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif")
I=json.load(open("s2.json")); BB=(-84.198,9.418,-84.138,9.462)
def lee(i):
  try:
    o=[]
    for b in ("B04","B03","B02","SCL"):
      with rasterio.open("https://sentinel-cogs.s3.us-west-2.amazonaws.com/"+i[2]+b+".tif") as r:
        w=from_bounds(*transform_bounds("EPSG:4326",r.crs,*BB),r.transform).round_offsets().round_lengths()
        o.append(r.read(1,window=w)); tr=r.window_transform(w) if b=="B04" else tr
        crs=r.crs
    s=np.repeat(np.repeat(o[3],2,0),2,1)[:o[0].shape[0],:o[0].shape[1]]
    return i[1],np.stack([x.astype("f4") for x in o[:3]]),s,tr,str(crs)
  except Exception as e: return i[1],None,str(e),0,0
with c.ThreadPoolExecutor(12) as e: R=list(e.map(lee,I[:90]))
ok=[]
for n,a,s,t,k in R:
  if a is None: print(n,s[:80]); continue
  nub=np.isin(s,[0,1,3,8,9,10]).mean(); ok.append((nub,n,a,s,t,k))
ok.sort(key=lambda x:x[0]); print(len(ok),[(round(float(x[0]),3),x[1][4:],x[2].shape) for x in ok[:30]])
import pickle; pickle.dump(ok[:40],open("s2.pkl","wb"))

# 3. Alinear, sumar y afinar
import pickle,numpy as np
from scipy import ndimage as nd
from PIL import Image
ok=pickle.load(open("s2.pkl","rb"))[:36]; K=4
ref=ok[0][2]; tr,crs=ok[0][4],ok[0][5]
def corr(a,b):
  a=a-nd.gaussian_filter(a,6);b=b-nd.gaussian_filter(b,6);w=np.outer(np.hanning(a.shape[0]),np.hanning(a.shape[1]))
  C=np.fft.fft2(a*w)*np.conj(np.fft.fft2(b*w));C/=np.abs(C)**.6+1e-6
  c=np.real(np.fft.ifft2(C));p=np.array(np.unravel_index(c.argmax(),c.shape));o=[]
  for d in (0,1):
    q=[p.copy(),p.copy()];q[0][d]-=1;q[1][d]+=1;l,r=[c[tuple(z%c.shape)] for z in q];m=c[tuple(p)]
    o.append(p[d]+.5*(l-r)/(l-2*m+r)); 
  return [v-s if v>s/2 else v for v,s in zip(o,c.shape)]
F=[]
for nub,n,a,s,t,k in ok:
  sh=corr(ref[1],a[1]); mal=nd.binary_dilation(np.isin(s,[0,1,3,8,9,10]),iterations=4)
  if max(map(abs,sh))<3: F.append((sh,~mal,a))
H,W=ref.shape[1:]; m=[]
yy,xx=np.mgrid[0:H*K,0:W*K].astype("f4")
for b in range(3):
  S=np.full((len(F),H*K,W*K),np.nan,"f4")
  for i,(sh,bien,a) in enumerate(F):
    x=a[b]; p,q=np.percentile(x[bien],[5,95]);u,v=np.percentile(ref[b][bien],[5,95]); x=(x-p)/(q-p)*(v-u)+u
    c=[(yy+.5)/K-.5-sh[0],(xx+.5)/K-.5-sh[1]]
    y=nd.map_coordinates(x,c,order=3,mode="nearest",output="f4"); y[nd.map_coordinates(bien.astype("f4"),c,order=1)<.95]=np.nan; S[i]=y
  o=np.zeros((H*K,W*K),"f4")
  for r in range(0,H*K,120):
    B=S[:,r:r+120]; med=np.nanmedian(B,0); d=np.abs(B-med); mad=np.nanmedian(d,0)+20; w=d<2*mad
    o[r:r+120]=np.where(w,np.nan_to_num(B),0).sum(0)/np.maximum(w.sum(0),1)
  m.append(o); del S
m=np.stack(m); np.save("sr.npy",m); pickle.dump((tuple(tr),crs,K),open("sr.pkl","wb"))
# deconvolucion RL con PSF gaussiana ~ 0.45 px nativo... 
def rl(x,sig,n):
  x=np.maximum(x,1);e=x.copy()
  for _ in range(n): e*=nd.gaussian_filter(x/np.maximum(nd.gaussian_filter(e,sig),1e-3),sig)
  return e
D=np.stack([rl(b,2.6,18) for b in m]);np.save("srd.npy",D)

# 4. Proyectar y dar color
import numpy as np,pickle,json,re
from PIL import Image,ImageDraw
from rasterio.warp import reproject,Resampling,transform
from rasterio.transform import Affine,from_bounds
m=np.load("srd.npy"); tr,crs,K=pickle.load(open("sr.pkl","rb")); T=Affine(*tr[:6])*Affine.scale(1/K)
R=6378137; mx=lambda lo:np.radians(lo)*R; my=lambda la:np.log(np.tan(np.pi/4+np.radians(la)/2))*R
W,S,E,N=-84.194,9.4195,-84.142,9.4605
w=2320; h=round(w*(my(N)-my(S))/(mx(E)-mx(W))); D=from_bounds(mx(W),my(S),mx(E),my(N),w,h)
o=np.zeros((3,h,w),"f4")
for i in range(3): reproject(m[i],o[i],src_transform=T,src_crs=crs,dst_transform=D,dst_crs="EPSG:3857",resampling=Resampling.cubic)
print(w,h,(o<=0).mean()); np.save("merc.npy",o)
c=[]
for b in o:
  a,z=np.percentile(b,[.3,99.0]); x=np.clip((b-a)/(z-a),0,1.6)**.55; c.append(np.where(x>.8,.8+.2*np.tanh((x-.8)/.2),x)*250)
im=Image.fromarray(np.clip(np.stack(c,-1),0,255).astype("u1")); im.save("foto.png")
im.save("foto.webp",quality=82,method=6); import os; print(os.path.getsize("foto.webp"))
