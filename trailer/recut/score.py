"""Hardline. Original 120 bpm score and foley, rendered without samples."""
from pathlib import Path
import os
import numpy as np
from scipy import signal as sig
from scipy.io.wavfile import write
os.chdir(Path(__file__).resolve().parent)
sr=48000
rng=np.random.default_rng(20050731)
pi=np.pi*2
def T(s):return np.arange(round(s*sr))/sr
def osc(freq,t,p=0):return np.sin(pi*freq*t+p)
def pitch(n):return 440*2**((n-69)/12)
def ramp(t,a,b):return np.clip((t-a)/(b-a),0,1)
def env(t,attack=.001,release=.025):return ramp(t,0,attack)*ramp(t,t[-1],t[-1]-release)
def noise(t):return rng.standard_normal(t.size)
def filt(x,band,typ='low',o=2):
 return sig.sosfilt(sig.butter(o,band,typ,fs=sr,output='sos'),x,axis=0)
def band(x,l,h):return filt(x,[l,h],'bandpass')
def norm(x):return x/(np.sqrt(np.mean(x*x))+.00001)
mix=np.zeros((40*sr,2))
send=mix.copy()
def add(at,s,level=1,pan=0,wet=0):
 a=round(at*sr);m=min(len(s),len(mix)-a)
 if m<=0:return
 x=s[:m,None]*np.array([1-pan,1+pan])**.5*level
 mix[a:a+m]+=x
 if wet:send[a:a+m]+=wet*x
def bell(at,n,v=.12,length=2.8,pan=.08):
 t=T(length);f=pitch(n)
 z=osc(f,t,.95*osc(f*2.003,t)*np.exp(-10*t))+.24*osc(2.01*f,t)*np.exp(-3*t)+.16*osc(4.17*f,t)*np.exp(-8*t)+.13*osc(f*.996,t)
 z*=env(t,.004,.18)*np.exp(-2.3*t)
 add(at,z,v,pan,.58)
 for i in range(1,4):add(at+.375*i,z,v*.32**i,(-1)**i*.57)
def air(at,dur,g=.04,f0=260,f1=3600,pan=.6):
 t=T(dur);u=t/dur
 for ch in (-1,1):
  z=noise(t)
  a=norm(band(z,f0,f0*2.2));b=norm(band(z,f1,f1*1.7))
  add(at,((1-u)*a+u*b)*np.sin(np.pi*u)**2*(1+pan*ch*(u*2-1)),g,ch*.85,.18)
def chord(at,notes,dur,vol=.05,atk=.4,rel=.6):
 t=T(dur)
 for k,n in enumerate(notes):
  for side in [-1,1]:
   f=pitch(n)*(1+side*.0018)
   p=pi*f*t+.055*np.sin(31*t+k)+rng.uniform(0,6)
   wave=sum(np.sin(i*p)*i**-1.45 for i in range(1,8))
   add(at,wave*env(t,atk,rel)*(.85+.15*np.sin(pi*.6*t+k)),vol,side*.81,.3)
def boom(at,v=1,d=2.4):
 t=T(d);z=osc(46.25,t,-6.4*np.exp(-23*t))*np.exp(-2.5*t)+.37*osc(92.5,t)*np.exp(-3*t)
 add(at,z*env(t),v*.44,0,.09)
 for side in (-1,1):
  r=norm(band(noise(t),60,315))*np.exp(-3.8*t)+.1*noise(t)*np.exp(-6*t)
  add(at,r*env(t),v*.1,side*.8,.42)
def tick(at,f=1700,v=.11,pan=0):
 t=T(.16)
 add(at,(osc(f,t)*np.exp(-50*t)+noise(t)*np.exp(-270*t))*env(t),v,pan,.26)
def kick(at,v=.46):
 t=T(.46)
 s=osc(48,t,-4.9*np.exp(-45*t)-1.2*np.exp(-615*t))+.13*noise(t)*np.exp(-265*t)
 add(at,np.tanh(s*1.55)*np.exp(-10*t)*env(t,.0004),v)
def snare(at,v=.20):
 t=T(.32)
 z=norm(band(noise(t),850,8800))
 claps=sum(np.exp(-np.maximum(0,t-k)*68)*(t>=k) for k in [0,.007,.018])
 s=osc(172,t,-1.8*np.exp(-60*t))*np.exp(-21*t)+z*(claps*.305+.26*np.exp(-14*t))
 add(at,s*env(t),v,.03,.22)
def hat(at,v=.05,op=False,pan=.35):
 t=T(.23)
 s=norm(filt(noise(t),6950,'high'))+.38*np.sign(osc(5693,t)*osc(4113,t))
 add(at,s*env(t,.0006)*np.exp(-(17 if op else 72)*t),v,pan,.06)
def hit(at,v=1,pan=0):
 air(at-.142,.175,.047*v,1100,195,pan)
 t=T(.49)
 z=osc(89,t,-3.7*np.exp(-47*t))*np.exp(-16*t)+.62*norm(band(noise(t),120,810))*np.exp(-31*t)
 z+=.64*band(noise(t),1550,8800)*np.exp(-65*t)
 add(at,np.tanh(z*1.45)*env(t,.0007),.43*v,pan,.24)
def bass(at,n,dur,g):
 t=T(dur);f=pitch(n)
 amp=env(t,.011,.045)
 add(at,osc(f,t)*amp,g,0)
 for side in [-1,1]:
  p=pi*t*(f+side*.32)
  z=sum(np.sin(p*i)*i**-.83 for i in range(2,14))
  s=np.tanh(z*(2+osc(3,t)))*(.6+np.exp(-10*t))
  add(at,filt(s,650)*amp,g*.47,side*.55,.07)
def arp(at,n,g,pan):
 f=pitch(n);t=T(.34)
 s=osc(f,t,2.85*osc(f*1.003,t)*np.exp(-15*t))
 s+=.36*osc(f*2.007,t)+.25*osc(f*.995,t)
 s*=env(t,.004,.05)*np.exp(-11*t)
 add(at,s,g,pan,.18);add(at+.375,s,g*.26,-pan,.05)
# Deserted street. Wide air, a transformer hum, three notes recalled on the end card.
for side in (-1,1):
 t=T(7.4)
 z=.011*norm(band(noise(t),140,590))+.005*norm(band(noise(t),2650,7100))
 add(0,z*env(t,.23,.14),1,side)
 add(0,osc(46.25+side*.12,t)*env(t,.7,.15),.078,side*.7)
chord(0,[42,49,57,61,68],4.67,.042,.85,1.4)
chord(3.24,[38,45,57,61,64],4.16,.047,1.32,.22)
for i,n in enumerate([73,68,69]):bell(.46+[0,1.5,2.25][i],n,.127-i*.016,4,.17-i*.18)
bell(4.15,61,.14,2.94);bell(5.15,57,.09,1.9,-.38)
boom(.22,.51);boom(4.0,.43)
air(5.22,2.2,.036,95,780)
for i in range(7):tick(.43+i,2850,.037,(-1)**i*.52)
# CRT drop. Cut the room return as well.
t=T(.265)
add(7.27,osc(98,t,-33*np.exp(-31*t))*np.exp(-10*t)*env(t),.28)
tick(7.42,3810,.11)
# Alternating bells of a mechanical telephone with a faint metal rattle.
for start in [7.81,8.09,8.37,8.65]:
 for k in range(5):
  t=T(.41);f=848 if k%2 else 1052
  z=osc(f,t)+.45*osc(f*1.509,t)+.58*osc(f*2.47,t)+.18*osc(f*3.11,t)
  add(start+.048*k,(z*.066+noise(t)*.011)*env(t,.001)*np.exp(-18*t),.86,.2,.46)
tick(8.99,690,.17);tick(9.045,1380,.07)
air(9.03,1.56,.073,145,2750)
chord(8,[42,49,57,68],2.61,.046,.29,.23)
for i,n in enumerate([54,61,66,68,69,73]):arp(9.5+.125*i,n,.078,.35*(-1)**i)
# A broken beat with changing drum fills and a gated bass line.
roots=[30,26,33,28,30,26,33,28,30,30,26,25,30]
harmony={30:[54,57,61,68],26:[50,57,61,66],33:[52,57,61,71],28:[52,59,64,68],25:[49,56,59,65]}
for bar,root in enumerate(roots):
 a=10+bar*2
 chord(a,harmony[root],2.32,.027 if bar<11 else .051,.21,.37)
 if bar==10:continue
 if bar==12:break
 for k in [0,3,7,8,10,14] if bar%2 else [0,6,9,10,14]:
  if bar==0 and k<4 or bar==7 and k>6 or bar==9 and k>13:continue
  kick(a+k*.125,.45 if k in [0,8,10] else .32)
 for k in [4,12]:
  if not (bar==7 and k>5 or bar==0 and k==4):snare(a+.125*k)
 for k in [3,7,13,15]:
  if (k+bar)%4<2 and bar!=7:snare(a+.125*k+.009,.061)
 for k in range(16):
  if bar==7 and k>=8:break
  if k%4==0:continue
  hat(a+k*.125+(.011 if k%2 else 0),(.040 if k%2==0 else .016)*rng.uniform(.72,1.14),k%8==2,(-1)**k*.49)
 for k,off,d in [(0,0,.33),(3,12,.16),(6,0,.28),(9,0,.218),(11,7,.19),(14,12,.19)]:
  if bar==7 and k>6:break
  bass(a+.125*k+.026,root+off,d,.23 if not off else .148)
 for k,ix in enumerate([0,2,3,1,2,1,3,2]):
  if bar in (7,8,9) and k%2 or bar==7 and k>3:continue
  arp(a+.25*k,harmony[root][ix]+(12 if bar in (3,4,5,11) else 0),.075 if bar>1 else .054,(-1)**k*.38)
for a in (10.50,16.5,20,22,25,26,32,35.5):boom(a,.64 if a not in (32,35.5) else 1)
for a,n in [(10.5,73),(11.5,68),(12.25,69),(16.5,76),(17.5,73),(20,73),(21.5,69),(22,68),(24,64)]:bell(a,n,.088,2.25)
for a in [13.08,14.76,22.06,23.02]:
 tick(a,940,.15,-.12);tick(a+.072,1410,.091,.25)
for a in [10.76,11.08,11.4,11.72,12.04,12.36,12.68,16.64,16.91,18.11,18.41,18.71,19.01,19.31,19.61]:
 t=T(.16);add(a,norm(band(noise(t),130,820))*env(t)*np.exp(-33*t),.092,.15,.08)
air(15.75,1.06,.04);air(16.95,1.18,.038,670,135);air(19.1,1.37,.056);air(20.02,2.14,.026,400,1090);air(24.18,1.24,.043)
# Distorted, syncopated low strings behind the run and the fight.
def drive(at,n,len_s,g):
 t=T(len_s);f=pitch(n)
 for side in [-1,1]:
  p=f+side*.36
  s=osc(p,t,.54*osc(2*p,t))+.39*osc(1.5*p,t)+.31*osc(2*p,t)
  grit=band(np.tanh(4*s),113,1630)
  z=(grit+.115*norm(band(noise(t),170,950)))*env(t,.008,.058)*(.53+.47*np.exp(-9*t))
  add(at,z,g,.72*side,.15)
for a,n in [(10.5,42),(12,38),(16.5,40),(18,42),(20,38),(22,45),(25,40),(26,42),(28,42),(32,37)]:
 drive(a,n,.86,.128 if a<25 else .19)
 if a>=25:
  for pos,key in [(.875,0),(1.25,7),(1.5,0),(1.75,1)]:drive(a+pos,n+key,.228,.135)
 elif a!=10.5:drive(a+1.22,n,.42,.09)
# Contact sounds are laid against the picture, in frames.
for i,(n,v) in enumerate([(784,.91),(801,.53),(815,.53),(830,.88),(838,.58),(847,.98),(856,.8),(865,.92),(876,.63),(889,1),(948,1.14),(954,.82)]):hit(n/30,v,(-1)**i*.2)
air(29.77,.91,.07,310,1230)
air(30.04,1.61,.051,1480,110,-.98)
t=T(1.6);add(30,osc(46.25,t,-7*osc(.5,t))*env(t,.38,.23),.126,0,.21)
bell(30.4,80,.12,1.47)
for j in range(12):hat(34+.125*j,.026+j*.003,False,(-1)**j*.43)
air(33.71,1.93,.063,120,3300)
chord(32,[42,49,57,73],3.69,.046,.41,.36)
chord(35.5,[30,42,49,57,61,68],4.5,.056,.085,2.1)
for at,n in [(32,73),(32.75,76),(33.5,80),(34.75,76),(35.5,73),(36.25,68),(37,69),(38,61)]:bell(at,n,.114,3.2)
for i in range(9):tick(35.5+i*.047,rng.uniform(680,3100),.061,(-1)**i*.6)
# Stereo room impulse and final bus.
for side in (0,1):
 t=T(2.54);ir=band(noise(t),160,7000)*np.exp(-3.28*t)*ramp(t,.019,.044)
 ir/=np.linalg.norm(ir)
 mix[:,side]+=sig.fftconvolve(send[:,side],ir)[:len(mix)]
t=T(40);mix*=((1-ramp(t,7.36,7.53)+ramp(t,7.765,7.81))*ramp(t,40,39.05))[:,None]
mix=filt(mix,29,'high')
mix=np.tanh(mix*1.37)*.86
write('work/score.wav',sr,np.int16(mix*32767))
