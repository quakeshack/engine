"""Renders the buy menu's icon sheet (one PNG with a region per item) from LibreQuake's item models.

  python3 render-icons.py <LibreQuake pak0.pak> <output directory>

Needs numpy and Pillow. Writes buymenu.png and buymenu.png.json (the settings file of docs/sprites.md).
A plain software rasterizer: textured triangles, a depth buffer, one key light and one rim light, 4x4 samples.
"""
import json
import struct
import sys

import numpy as np
from PIL import Image


def pak(path):
    d = open(path, 'rb').read()
    _, o, l = struct.unpack('<4sii', d[:12])
    files = {}
    for i in range(l // 64):
        n, a, b = struct.unpack('<56sii', d[o + i * 64:o + i * 64 + 64])
        files[n.split(b'\0')[0].decode('latin1').lower()] = d[a:a + b]
    return files


P = pak(sys.argv[1])
PAL = np.frombuffer(P['gfx/palette.lmp'],np.uint8).reshape(256,3).astype(float)
def mdl(n,skin=0):
    d=P[n]; h=struct.unpack('<4si3f3ff3f8if',d[:84]); sc=np.array(h[2:5]);tr=np.array(h[5:8])
    ns,sw,sh,nv,nt,nf=h[12:18]; o=84; skins=[]
    for _ in range(ns):
        g,=struct.unpack_from('<i',d,o);o+=4;c=1
        if g: c,=struct.unpack_from('<i',d,o);o+=4+4*c
        skins.append(np.frombuffer(d,np.uint8,sw*sh,o).reshape(sh,sw));o+=sw*sh*c
    st=np.frombuffer(d,'<i4',nv*3,o).reshape(-1,3);o+=nv*12
    t=np.frombuffer(d,'<i4',nt*4,o).reshape(-1,4);o+=nt*16
    ty,=struct.unpack_from('<i',d,o);o+=4
    if ty: c,=struct.unpack_from('<i',d,o);o+=4+8+4*c
    v=np.frombuffer(d,np.uint8,nv*4,o+24).reshape(-1,4)[:,:3]*sc+tr
    tri=v[t[:,1:]]; uv=st[t[:,1:]][:,:,1:].astype(float).copy()
    back=(t[:,0]==0)[:,None]&(st[t[:,1:]][:,:,0]!=0); uv[:,:,0]+=back*(sw/2)
    print(n,'skins',ns,'tris',nt,'bbox',v.min(0).round(),v.max(0).round())
    # smooth normals
    fn=np.cross(tri[:,1]-tri[:,0],tri[:,2]-tri[:,0]); N=np.zeros_like(v);
    for k in range(3): np.add.at(N,t[:,1+k],fn)
    N/=np.linalg.norm(N,axis=1)[:,None]+1e-9
    return tri,uv,[skins[min(skin,ns-1)]]*nt,N[t[:,1:]]
def bsp(n):
    d=P[n]; L=struct.unpack_from('<30i',d,4); lump=lambda i:d[L[2*i]:L[2*i]+L[2*i+1]]
    print(n,'ver',d[:4]); b2=d[:4]==b'BSP2'
    V=np.frombuffer(lump(3),'<f4').reshape(-1,3); T=lump(2); nt,=struct.unpack_from('<i',T); off=struct.unpack_from(f'<{nt}i',T,4)
    tx=[]
    for a in off:
        w,h,m=struct.unpack_from('<3i',T,a+16); tx.append(np.frombuffer(T,np.uint8,w*h,a+m).reshape(h,w))
    ti=[struct.unpack_from('<8f2i',lump(6),i*40) for i in range(len(lump(6))//40)]
    E=np.frombuffer(lump(12),'<u4' if b2 else '<u2').reshape(-1,2); SE=np.frombuffer(lump(13),'<i4')
    F=lump(7); fs=28 if b2 else 20; tris=[];uvs=[];sk=[];ns=[]
    for i in range(len(F)//fs):
        fe,ne,t=struct.unpack_from('<3i',F,i*fs+8) if b2 else struct.unpack_from('<ihh',F,i*fs+4)
        p=[V[E[e][0]] if e>=0 else V[E[-e][1]] for e in SE[fe:fe+ne]]; I=ti[t]
        u=[(q@np.array(I[:3])+I[3],q@np.array(I[4:7])+I[7]) for q in p]
        for k in range(1,ne-1):
            tris.append([p[0],p[k],p[k+1]]);uvs.append([u[0],u[k],u[k+1]]);sk.append(tx[I[8]])
            m=np.cross(p[k]-p[0],p[k+1]-p[0]); m=m/(np.linalg.norm(m)+1e-9); ns.append([m]*3)
    return np.array(tris,float),np.array(uvs,float),sk,np.array(ns,float)
def R(yaw,pitch,roll):
    y,p,r=np.radians([yaw,pitch,roll]);c,s=np.cos,np.sin
    Z=np.array([[c(y),-s(y),0],[s(y),c(y),0],[0,0,1]]);X=np.array([[1,0,0],[0,c(p),-s(p)],[0,s(p),c(p)]]);Y=np.array([[c(r),0,s(r)],[0,1,0],[-s(r),0,c(r)]])
    return Y@X@Z   # camera looks along +y; x right, z up; Y = in-plane roll
def render(m,ang,W=384,H=240,ss=4,fill=.9):
    tri,uv,sk,nr=m; M=R(*ang); t=tri@M.T; n=nr@M.T; w,h=W*ss,H*ss
    lo=t.reshape(-1,3).min(0);hi=t.reshape(-1,3).max(0);c=(lo+hi)/2; s=min(w*fill/(hi[0]-lo[0]),h*fill/(hi[2]-lo[2]))
    q=np.stack([(t[:,:,0]-c[0])*s+w/2,h/2-(t[:,:,2]-c[2])*s,t[:,:,1]],-1)
    zb=np.full((h,w),1e9);img=np.zeros((h,w,4)); key=np.array([-.45,-.65,.75]);key/=np.linalg.norm(key); rim=np.array([.7,.25,.6]);rim/=np.linalg.norm(rim)
    for a,u,k,nn in zip(q,uv,sk,n):
        x0,y0=np.maximum(np.floor(a[:,:2].min(0)).astype(int),0);x1=min(int(a[:,0].max())+2,w);y1=min(int(a[:,1].max())+2,h)
        ar=(a[1,0]-a[0,0])*(a[2,1]-a[0,1])-(a[2,0]-a[0,0])*(a[1,1]-a[0,1])
        if abs(ar)<1e-9 or x1<=x0 or y1<=y0: continue
        X,Y=np.meshgrid(np.arange(x0,x1)+.5,np.arange(y0,y1)+.5)
        b1=((X-a[0,0])*(a[2,1]-a[0,1])-(a[2,0]-a[0,0])*(Y-a[0,1]))/ar; b2=((a[1,0]-a[0,0])*(Y-a[0,1])-(X-a[0,0])*(a[1,1]-a[0,1]))/ar; b0=1-b1-b2
        z=b0*a[0,2]+b1*a[1,2]+b2*a[2,2]; sub=zb[y0:y1,x0:x1]; ok=(b0>=-1e-6)&(b1>=-1e-6)&(b2>=-1e-6)&(z<sub)
        if not ok.any(): continue
        B=np.stack([b0[ok],b1[ok],b2[ok]],1); U=B@u; col=PAL[k[U[:,1].astype(int)%k.shape[0],U[:,0].astype(int)%k.shape[1]]]
        nm=B@nn; nm/=np.linalg.norm(nm,axis=1)[:,None]+1e-9; nm*=np.where(nm[:,1:2]>0,-1,1)
        l=.55+1.0*np.clip(nm@key,0,1)+.6*np.clip(nm@rim,0,1)**2
        sub[ok]=z[ok]; img[y0:y1,x0:x1][ok]=np.concatenate([np.clip((col/255)**.8*l[:,None],0,1)*255,np.full((ok.sum(),1),255)],1)
    im=img; im[:,:,:3]*=im[:,:,3:]/255; im=im.reshape(H,ss,W,ss,4).mean((1,3)); im[:,:,:3]/=np.maximum(im[:,:,3:]/255,1e-6)
    return Image.fromarray(im.clip(0,255).astype(np.uint8),'RGBA')

# region name: (model, camera yaw, pitch, roll)
CELL_WIDTH, CELL_HEIGHT = 384, 160
ITEMS = {
    'heavy_armor': (lambda: mdl('progs/armor.mdl', 2), (70, 14, 0)),
    'shotgun': (lambda: mdl('progs/g_shot1.mdl'), (33, 20, 0)),
    'super_shotgun': (lambda: mdl('progs/g_shot.mdl'), (33, 20, 0)),
    'nailgun': (lambda: mdl('progs/g_nail.mdl'), (33, 20, 0)),
    'super_nailgun': (lambda: mdl('progs/g_nail2.mdl'), (33, 20, 0)),
    'grenade_launcher': (lambda: mdl('progs/g_rock.mdl'), (28, 18, 0)),
    'rocket_launcher': (lambda: mdl('progs/g_rock2.mdl'), (33, 20, 0)),
    'thunderbolt': (lambda: mdl('progs/g_light.mdl'), (35, 24, 0)),
    'megahealth': (lambda: bsp('maps/b_bh100.bsp'), (45, 24, 0)),
}

sheet = Image.new('RGBA', (CELL_WIDTH * 3, CELL_HEIGHT * 3))
regions = {}
for i, (name, (load, angles)) in enumerate(ITEMS.items()):
    x, y = i % 3 * CELL_WIDTH, i // 3 * CELL_HEIGHT
    sheet.paste(render(load(), angles, CELL_WIDTH, CELL_HEIGHT, 4, .94), (x, y))
    regions[name] = [x, y, CELL_WIDTH, CELL_HEIGHT]
sheet.save(sys.argv[2] + '/buymenu.png', optimize=True)
with open(sys.argv[2] + '/buymenu.png.json', 'w') as f:
    json.dump({'filter': 'linear', 'regions': regions}, f, indent=2)
    f.write('\n')
