from pathlib import Path
import os,sys,subprocess,math,random
from functools import lru_cache
os.chdir(Path(__file__).resolve().parent)
sys.path.insert(0,'work/packages')
import numpy as np
import cv2 as cv
from PIL import Image, ImageDraw, ImageFont
cv.setNumThreads(4)
src=Path(os.environ.get('MXO_RUSHES','work/rushes'))
work=Path('work')
W,H=1920,1080
def clip(v):return max(0,min(1,v))
def ease(v):
 v=clip(v);return v*v*(3-2*v)
def fit(im,w=W,h=H):return cv.resize(im,(w,h),interpolation=cv.INTER_CUBIC)
def crop(im,cx,cy,w):
 s=W/w
 return cv.warpAffine(im,np.float32([[s,0,960-cx*s],[0,s,540-cy*s]]),(W,H),flags=cv.INTER_CUBIC,borderMode=cv.BORDER_REPLICATE)
def load(d,i):
 file=(work if (work/d).is_dir() else src)/d/f'f_{int(round(i)):05}.jpg'
 img=cv.imread(str(file))
 if img is None:raise FileNotFoundError(file)
 return img
def blend(a,b,v):return cv.addWeighted(a,1-v,b,v,0)
def gain(a,v):return cv.convertScaleAbs(a,alpha=v)
def tint(im,col,alpha):
 fill=np.full_like(im,col);return blend(im,fill,alpha)
def screen(im,add):return cv.add(im,add)
def blur(im,r=9):
 return cv.resize(cv.GaussianBlur(cv.resize(im,(im.shape[1]//4,im.shape[0]//4)),(0,0),r/4),im.shape[1::-1])
def mult(im,mask):
 return cv.multiply(im,mask,scale=1/255)
def mk(v):return cv.cvtColor(np.clip(v*255,0,255).astype('uint8'),cv.COLOR_GRAY2BGR)
x,y=np.meshgrid(np.linspace(-1,1,W,dtype='f'),np.linspace(-1,1,H,dtype='f'))
vig=mk(1-.125*(x*x+y*y)**1.4)
op=mk((1-.22*(x*x+y*y)**1.15)*(1-.58*np.exp(-((y-.62)/.45)**2))*(1-.8*np.clip((-y-.18)*1.55,0,1)))
floor=mk(1-.34*np.maximum(0,y)**2)
# Values in the camera originals are full-range JPEG. Keep the web UI's neutral whites.
@lru_cache(None)
def lut(mode):
 settings={'night':(1.29,1.45,1.18,5),'intro':(1.18,1.54,1.09,8),'fight':(1.25,1.45,1.28,6),'sky':(1.18,1.38,1.13,5),'screen':(1.16,1.21,1.12,3)}
 b,g,r,ped=settings[mode]
 v=np.arange(256)[:,None].astype(float)
 out=np.maximum(0,v-ped)*[b,g,r]+[5,6,2]
 out=np.where(out>165,165+90*(1-np.exp(-(out-165)/90)),out)
 return np.uint8(out.reshape(256,1,3))
def grade(im,mode='night'):
 if mode in ('fight','intro','sky','night'):
  # Mix red and blue into the green shadows, roll off the highlights.
  im=cv.transform(im,np.float32([[.73,.22,.05],[.11,.76,.13],[.09,.21,.70]]))
 return cv.LUT(im,lut(mode))
def font(fn,s):return ImageFont.truetype('C:/Windows/Fonts/'+fn,s)
def zeros():return np.zeros((H,W,3),'uint8')
def words(items,baseline=870,start=115):
 im=Image.new('RGB',(W,H));d=ImageDraw.Draw(im)
 for t,f,s,col in items:
  face=font(f,s);d.text((start,baseline),t,font=face,fill=col,anchor='ls')
  start+=face.getlength(t)
 return cv.cvtColor(np.array(im),cv.COLOR_RGB2BGR)
white='#eef7ec'; jade='#88ffc1'
opening=[words([('The Matrix Online','georgiai.ttf',74,white),(' went live in ','georgia.ttf',70,white),('2005.','georgia.ttf',70,jade)]),words([('In ','georgia.ttf',70,white),('2009','georgia.ttf',70,jade),(', the servers shut down.','georgia.ttf',70,white)])]
revival=words([('Jack in from your ', 'georgia.ttf',68,white),('browser.', 'georgiai.ttf',70,jade)])
def type_line(t,f,size,tracking,cy,color):
 im=Image.new('RGB',(W,H));d=ImageDraw.Draw(im)
 face=font(f,size); width=sum(face.getlength(c) for c in t)+tracking*(len(t)-1)
 xx=(W-width)/2
 for c in t:
  d.text((xx,cy),c,font=face,fill=color,anchor='lm')
  xx+=face.getlength(c)+tracking
 return cv.cvtColor(np.array(im),cv.COLOR_RGB2BGR)
logo=type_line('THE MATRIX ONLINE','FELIXTI.TTF',118,19,467,'#ebfff2')
cta=type_line('Join the browser playtest','CascadiaMono.ttf',45,2,647,'#96ffbf')
glow=blur(logo,15)
def overlay(im,layer,a=1):
 dark=cv.dilate(layer,np.ones((5,5),np.uint8))
 im=cv.subtract(im,gain(blur(dark,6),.68*a))
 return cv.add(im,gain(layer,a))
# A field of terminal characters, seeded once so trails persist between frames.
random.seed(82)
symbols='0123456789ABCDEF<>/+*=-アイウエオカキクケコサシスセソタンリホレヲ'
glyphs=[]
for c in symbols:
 z=Image.new('L',(22,26)); ImageDraw.Draw(z).text((11,13),c,font=font('msgothic.ttc',20),anchor='mm',fill=255)
 glyphs.append(np.fliplr(np.array(z)))
trails=[(i*23,random.randrange(97),random.uniform(.15,.66),random.randint(7,30),random.uniform(.12,.66),random.choices(glyphs,k=98)) for i in range(83)]
rainmask=mk((.29+.71*np.minimum(1,(x*x+.65*y*y)*1.7))*(1-.7*np.exp(-y*y*12)))
def rain(n):
 buf=np.zeros((H+26,W),'uint8')
 for px,pos,speed,length,a,seq in trails:
  head=int(pos+n*speed)%97
  for k in range(length):
   j=(head-k)%97
   if j>=42:continue
   v=a*(1-k/length)**1.3*(1.75 if not k else .76)
   buf[j*26:j*26+26,px:px+22]=cv.convertScaleAbs(seq[(j+n//(3 if k<2 else 41))%98],alpha=v)
 g=buf[:H];im=cv.merge((gain(g,.51),g,gain(g,.17)))
 return mult(cv.add(im,blur(im,5)),rainmask)
browser=cv.imread(str(src/'v2_chrome_frame.png'))
phone=cv.imread(str(src/'v2_phone_frame.png'),-1)
def chrome(im):
 out=browser.copy()
 out[118:1058,80:1840]=im
 return out
def flash(im,t,strength=.28):
 if t>=6:return im
 return tint(im,(184,252,204),strength*(1-t/6)**3)
def phone_shot(j):
 u=j/89;im=load('v3p_mobile',123+184*u)
 m=grade(fit(im,1584,760),'screen')
 out=phone[:,:,:3].copy()
 roi=out[128:888,168:1752]
 mask=mk(phone[128:888,168:1752,3].astype('f')/255)
 roi[:]=cv.add(mult(roi,mask),mult(m,cv.bitwise_not(mask)))
 bg=rain(270+j)
 bg[103:915,138:1782]=0
 out=cv.add(out,gain(bg,.46))
 return crop(out,960,511+29*(1-u),1920-114*ease(j/16)-24*u)
def mission(j):
 # Enlarge the real mission panes over a moving clean section of the same scene.
 u=j/104;idx=round(2+54*u)
 im=load('v3g_story1',idx)
 im=grade(crop(im,1080-22*u,570,982-60*u))
 im=mult(im,vig)
 if j<53:
  k=round(282+j*1.36)
  pane=load('rc_story_frames',k)[560:1016,1587:1919]
 else:pane=load('v3g_story1',idx)[560:1016,1587:1919]
 pw=640;ph=879;pane=fit(pane,pw,ph)
 x0=1130+int((1-ease(j/8))*120);y0=100
 dark=np.zeros((H,W),'uint8')
 dark[y0:y0+ph,x0:x0+pw]=int(210*ease(j/6))
 im=mult(im,cv.cvtColor(255-blur(dark,35),cv.COLOR_GRAY2BGR))
 roi=im[y0:y0+ph,x0:x0+pw];roi[:]=blend(roi,pane,ease((j+1)/6))
 return im
def performance(j):
 raw=load('rc_perf_clean_frames',72+j*1.18)
 im=grade(mult(crop(raw,895,704,1200),vig))
 # Preserve only the captured FPS and display-resolution line, at 2x.
 counter=fit(raw[36:65,1529:1876],694,58)
 im[66:132,1156:1858]=(16,20,11)
 im[70:128,1160:1854]=counter
 return im
shots=[(750,'stare'),(770,'guard'),(791,'guard2'),(824,'strikes'),(872,'strikes2'),(896,'rise2'),(914,'roll'),(944,'landing')]
def frame(n):
 if n<225:
  j=n
  im=grade(load('clip1_frames',15+1.92*j),'intro')
  im=mult(im,op)
  if n<111:a=ease((j-7)/15)*ease((110-j)/12);k=0
  else:a=ease((j-116)/14)*ease((218-j)/10);k=1
  if a:im=overlay(im,opening[k],a)
  if n>=220:
   h=[936,505,123,9,2][n-220];tmp=zeros()
   tmp[540-h//2:540-h//2+h]=fit(im,W,h)
   if n>=223:cv.line(tmp,(140,540),(1780,540),(142,255,187),h)
   im=tmp
  return gain(im,.50+.50*ease(j/14))
 if n<240:return zeros()
 if n<315:
  j=n-240;raw=load('v3a_char',2+j*1.96)
  # Push in on the selection as Kestrel steps forward.
  u=ease((j-39)/33);im=chrome(raw)
  return flash(crop(im,960,540+48*u,1920-920*u),j,.19)
 if n<390:
  j=n-315;u=ease((j-15)/58)
  raw=load('clip4_frames',7+j)
  im=chrome(grade(fit(raw[27:1053],1760,940)))
  return flash(crop(im,960,540+131*u,1920-604*u),j,.48)
 if n<495:return mission(n-390)
 if n<546:
  j=n-495
  return flash(grade(load('v3g_story2',5+j)),j,.24)
 if n<600:return performance(n-546)
 if n<660:
  im=mult(grade(load('bridge',n-600),'sky'),vig)
  return overlay(im,revival,ease((n-599)/7)*ease((660-n)/7))
 if n<750:return phone_shot(n-660)
 if n<956:
  s,d=next((s,d) for s,d in reversed(shots) if s<=n)
  im=mult(grade(load(d,n-s),'fight'),vig)
  for impact in (784,830,847,865,889,948):
   if 0<=n-impact<3:im=flash(im,(n-impact)*2,.078)
  return im
 if n<960:return zeros()
 if n<1065:
  j=n-960
  return flash(mult(grade(load('rise',j*1.15),'sky'),vig),j,.45)
 j=n-1065
 im=grade(load('vista',j),'sky')
 im=mult(im,mk((.03+.19*(y*y+x*x))*(.7+.3*ease(j/22))))
 im=cv.add(im,rain(j+10))
 u=ease((j+1)/13)
 if j<13:
  z=logo.copy();r=random.Random(j)
  for _ in range(14-j):
   yy=r.randint(410,510); z[yy:yy+6]=np.roll(z[yy:yy+6],r.randint(-85,85),axis=1)
 else:z=logo
 im=cv.add(im,gain(glow,(.38+.7*(1-u))*u))
 im=cv.add(im,gain(z,u))
 im=cv.add(im,gain(cta,ease((j-13)/12)))
 return gain(im,ease((1199-n)/15))
if __name__=='__main__':
 if 'check' in sys.argv:
  inds=[24,170,253,300,325,380,414,450,480,523,570,630,708,761,784,822,850,880,932,990,1048,1110]
  pics=[]
  for i in inds:
   f=frame(i);cv.imwrite(f'work/test_{i}.jpg',f)
   pics.append(fit(f,512,288))
  for i in range(0,len(pics),12):
   ps=pics[i:i+12]
   while len(ps)%3:ps.append(ps[-1]*0)
   cv.imwrite(f'work/view{i}.jpg',np.vstack([np.hstack(ps[j:j+3]) for j in range(0,len(ps),3)]))
 else:
  proc=subprocess.Popen(['ffmpeg','-loglevel','error','-y','-f','rawvideo','-pix_fmt','bgr24','-s','1920x1080','-r','30','-i','-','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:v','libx264','-threads','8','-preset','medium','-crf','15','work/picture.mp4'],stdin=subprocess.PIPE)
  for n in range(1200):
   if n%100==0:print(n,flush=True)
   proc.stdin.write(frame(n).tobytes())
  proc.stdin.close()
  assert proc.wait()==0
