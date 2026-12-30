/* Loony Games — первый экран: папка раскрывается, камера летит в фото (30.12.2026).

   Кадры отрисованы в Blender, но это только опорные точки. Поза камеры и угол обложки
   в каждый момент известны (pose() ниже повторяет расчёт из Blender), поэтому между
   соседними кадрами шейдер достраивает точный промежуточный вид: движение непрерывное
   на любой частоте экрана, сколько бы кадров ни загрузилось.

   Скорость: ход прокрутки пересчитан так, чтобы картинка двигалась ровно, без рывка в
   середине и без остановки в конце, — в следующую сцену камера влетает на ходу.

   Без WebGL — те же кадры с мягким наплывом друг в друга.   Нужен flight.js */
(function(){
'use strict';
const FX=window.FX;if(!FX)return;
const clamp=(x,a,b)=>x<a?a:x>b?b:x,ss=(a,b,x)=>{x=clamp((x-a)/(b-a),0,1);return x*x*(3-2*x)},mix=(a,b,t)=>a+(b-a)*t;
const ease=(a,b,x)=>{x=clamp((x-a)/(b-a),0,1);return x*x*x*(x*(6*x-15)+10)};
/* ---- геометрия сцены: числа из hero2.py ---- */
const FR=-6*Math.PI/180,W=3.1,H=2.24,PW=2.56,PH=PW/1.779,PY=.03,PZ=.078,CR=Math.cos(FR),SR=Math.sin(FR);
const rot=p=>[p[0]*CR-p[1]*SR,p[0]*SR+p[1]*CR,p[2]],unrot=p=>[p[0]*CR+p[1]*SR,-p[0]*SR+p[1]*CR,p[2]];
const add=(a,b,k)=>[a[0]+b[0]*k,a[1]+b[1]*k,a[2]+b[2]*k],sub=(a,b)=>add(a,b,-1),dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2],cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],norm=a=>{const l=Math.hypot(a[0],a[1],a[2]);return [a[0]/l,a[1]/l,a[2]/l]},lerp=(a,b,t)=>add(a,sub(b,a),t);
function quat(x,y,z){const t=x[0]+y[1]+z[2];let q;
  if(t>0){const s=Math.sqrt(t+1)*2;q=[s/4,(y[2]-z[1])/s,(z[0]-x[2])/s,(x[1]-y[0])/s];}
  else if(x[0]>y[1]&&x[0]>z[2]){const s=Math.sqrt(1+x[0]-y[1]-z[2])*2;q=[(y[2]-z[1])/s,s/4,(y[0]+x[1])/s,(z[0]+x[2])/s];}
  else if(y[1]>z[2]){const s=Math.sqrt(1+y[1]-x[0]-z[2])*2;q=[(z[0]-x[2])/s,(y[0]+x[1])/s,s/4,(z[1]+y[2])/s];}
  else{const s=Math.sqrt(1+z[2]-x[0]-y[1])*2;q=[(x[1]-y[0])/s,(z[0]+x[2])/s,(z[1]+y[2])/s,s/4];}return q;}
function slerp(a,b,t){let d=a[0]*b[0]+a[1]*b[1]+a[2]*b[2]+a[3]*b[3],s=1;if(d<0){d=-d;s=-1;}let u=1-t,v=t;if(d<.9999){const o=Math.acos(d),n=Math.sin(o);u=Math.sin(u*o)/n;v=Math.sin(v*o)/n;}return a.map((x,i)=>x*u+b[i]*v*s);}
function axes(q){const [w,x,y,z]=q;return [[1-2*(y*y+z*z),2*(x*y+w*z),2*(x*z-w*y)],[2*(x*y-w*z),1-2*(x*x+z*z),2*(y*z+w*x)],[2*(x*z+w*y),2*(y*z-w*x),1-2*(x*x+y*y)]];}
const Q1=[Math.cos(FR/2),0,0,Math.sin(FR/2)];
/* камера и обложка в момент t (0 — папка закрыта, 1 — фото во весь кадр) */
function pose(t,tall){
  const F=tall?40/24:43/36*16/9,A=tall?.5625:16/9,p0=tall?[.22,-7.9,8.8]:[.10,-7.15,4.95],g0=tall?[.25,.1,.1]:[.42,.42,.10];
  const tg=rot([tall?.112*PW:0,PY,PZ]),d1=tall?PH*.985*40/24:PW*.985*43/36,p1=add(tg,[0,0,1],d1),c=ease(.06,1,t),w=Math.sin(Math.PI*c)*.5;
  const p=add(lerp(p0,p1,c),[0,-.2,1.1],w),look=lerp(g0,tg,ease(.05,.7,t));
  const z=norm(sub(p,look));let x=cross([0,0,1],z);x=Math.hypot(...x)<1e-5?[1,0,0]:norm(x);const q=slerp(quat(x,cross(z,x),z),Q1,ease(.45,1,t));
  const k=1-ease(.05,.72,t),k2=1-ease(.05,.7,t);
  return {p,q,R:axes(q),F,A,sx:tall?0:-.222*k*16/9,sy:tall?-.275*k2:.046*k2*16/9,h:176*Math.PI/180*ease(.10,.62,t),hz:.112-.07*ease(.4,.62,t),c};
}
/* всё — в осях папки, так шейдеру проще */
function local(o){return Object.assign({},o,{p:unrot(o.p),R:o.R.map(unrot)});}
const proj=(o,P)=>{const d=sub(P,o.p),z=-dot(d,o.R[2]);return [o.F*dot(d,o.R[0])/z-o.sx,o.F*dot(d,o.R[1])/z-o.sy];};
/* ровный ход: сколько картинка реально проходит по экрану к моменту t */
function pace(tall,vEnd,at0){
  const n=300,cum=[0];let a=null;
  for(let i=0;i<=n;i++){const o=local(at0(i/n)),c=proj(o,[.29,.03,.08]),q=proj(o,[-.5,-.3,.08]),r=proj(o,[.5,.3,.08]),b=[c[0],c[1],Math.log(Math.hypot(q[0]-r[0],q[1]-r[1])),o.h];
    if(a)cum.push(cum[i-1]+.6*Math.hypot(b[0]-a[0],b[1]-a[1])+.55*Math.abs(b[2]-a[2])+(tall?.42:.3)*Math.abs(b[3]-a[3]));a=b;}
  const T=cum[n];
  const at=s=>{let lo=0,hi=n;while(hi-lo>1){const m=(lo+hi)>>1;cum[m]<=s?lo=m:hi=m;}return (lo+(cum[hi]>cum[lo]?(s-cum[lo])/(cum[hi]-cum[lo]):0))/n;};
  // скорость: мягкий старт, ровный полёт, плавное торможение до скорости следующей сцены
  const m=400,v=[],S=[0];const f=(k,V)=>mix(mix(.12,1,ss(0,.16,k))*V,vEnd,ss(.62,1,k));
  let lo=0,hi=20;for(let j=0;j<40;j++){const V=(lo+hi)/2;let s=0;for(let i=0;i<m;i++)s+=f((i+.5)/m,V)/m;s<T?lo=V:hi=V;}
  for(let i=0;i<m;i++)S.push(S[i]+f((i+.5)/m,lo)/m);
  return {T,at,cum:t=>{const x=clamp(t,0,1)*n,i=Math.min(n-1,x|0);return mix(cum[i],cum[i+1],x-i);},time:k=>{const x=clamp(k,0,1)*m,i=Math.min(m-1,x|0);return at(Math.min(T,mix(S[i],S[i+1],x-i)*T/S[m]));}};
}
const VS='attribute vec2 a;varying vec2 v;void main(){v=a*.5;gl_Position=vec4(a,0.,1.);}';
const FS=`precision highp float;varying vec2 v;
uniform float hpx;uniform vec2 scr;                      // ширина экрана в высотах; масштаб кадра
uniform vec4 V;uniform mat3 VR;uniform vec3 VC;uniform vec2 VO,VH;        // F,sin,cos,hz · оси · место · сдвиги
uniform vec4 A,B;uniform mat3 AR,BR;uniform vec3 AC,BC;uniform vec4 AS,BS; // F,sin,cos,hz · сдвиг,ширина,вес
uniform sampler2D ta,tb,tp;uniform float ph,torch,flame;uniform vec2 mp;uniform vec3 fl;uniform vec3 cn;
const float W=3.1,HH=1.12;
vec3 hinge(float z){return vec3(-W*.5,0.,z);}
// луч и обложка: x — расстояние, yz — точка на обложке, w — сторона
vec4 cover(vec3 o,vec3 d,vec4 K){vec3 n=vec3(-K.y,0.,K.z);float dn=dot(n,d);if(abs(dn)<1e-5)return vec4(-1.);
  float t=dot(n,hinge(K.w)-o)/dn;vec3 p=o+t*d-hinge(K.w);return vec4(t,dot(p,vec3(K.z,0.,K.y)),p.y,sign(dn));}
float box(vec2 p,float a,float b){vec2 q=smoothstep(vec2(a),vec2(b),vec2(p.x,HH-abs(p.y)));return q.x*q.y*smoothstep(a,b,W-p.x);}
// закрывает ли обложка (пластина с толщиной) точку от камеры опорного кадра
float block(vec3 o,vec3 d,vec4 K){vec3 q=o-hinge(K.w),x=vec3(K.z,0.,K.y),n=vec3(-K.y,0.,K.z);
  vec3 a=vec3(dot(q,x),q.y,dot(q,n)),b=vec3(dot(d,x),d.y,dot(d,n));b+=step(abs(b),vec3(1e-5))*1e-5;
  vec3 u=(vec3(.05,-HH-.07,-.05)-a)/b,v2=(vec3(W+.10,HH+.07,.06)-a)/b,lo=min(u,v2),hi=max(u,v2);
  float t1=max(max(lo.x,lo.y),lo.z),t2=min(min(hi.x,hi.y),min(hi.z,.995));return smoothstep(0.,.004,t2-t1);}
vec3 see(vec3 P,float isC,float side,vec4 K,mat3 R,vec3 C,vec4 S){
  vec3 d=P-C;vec3 q=d*R;vec2 s=K.x*q.xy/max(1e-4,-q.z)-S.xy;vec2 uv=vec2(.5+s.x/S.z,.5-s.y);
  vec2 e=smoothstep(vec2(-.004),vec2(.012),uv)*smoothstep(vec2(-.004),vec2(.012),1.-uv);float w=e.x*e.y;
  if(isC>.5){vec3 n=vec3(-K.y,0.,K.z);float f=dot(n,d);w*=smoothstep(.0,.12,f*side/length(d));}
  else w*=1.-block(C,d,K);
  return vec3(uv,w);}
vec3 pull(vec3 Pa,vec3 Pb,float isC,float sd){vec3 a=see(Pa,isC,sd,A,AR,AC,AS),b=see(Pb,isC,sd,B,BR,BC,BS);
  float wa=(a.z+1e-4)*(1.-BS.w),wb=(b.z+1e-4)*BS.w;
  vec3 c=(texture2D(ta,clamp(a.xy,.001,.999)).rgb*wa+texture2D(tb,clamp(b.xy,.001,.999)).rgb*wb)/(wa+wb+1e-6);
  return isC>.5?mix(sd<0.?vec3(.50,.36,.19):vec3(.20,.085,.02),c,smoothstep(0.,.03,wa+wb)):c;}
void main(){
  vec2 s=v*vec2(scr.x,1.),q=(s-VO)/scr.y+VH;vec3 d=VR*vec3(q/V.x,-1.);
  float t0=(.045-VC.z)/d.z;vec3 P=VC+t0*d;
  // свеча стоит вертикально: для неё своя плоскость
  vec2 nn=normalize(VC.xy-cn.xy);float tb0=dot(cn.xy-VC.xy,nn)/dot(d.xy,nn);
  vec3 Q=VC+tb0*d;float side=dot(Q.xy-cn.xy,vec2(-nn.y,nn.x));
  float cw=tb0>0.?(1.-smoothstep(.26,.62,abs(side)))*smoothstep(0.,.12,Q.z)*smoothstep(1.75,1.35,Q.z):0.;P=mix(P,Q,cw);
  vec3 col=pull(P,P,0.,1.);
  if(ph>.001){vec3 F=VC+(.086-VC.z)/d.z*d;vec2 u=vec2(F.x/${PW.toFixed(3)}+.5,.5-(F.y-${PY.toFixed(3)})/${PH.toFixed(5)});
    vec2 e=smoothstep(vec2(0.),vec2(.004),u)*smoothstep(vec2(0.),vec2(.004),1.-u);col=mix(col,texture2D(tp,clamp(u,0.,1.)).rgb,ph*e.x*e.y);}
  vec4 c=cover(VC,d,V);
  if(c.x>0.&&c.x<t0*1.002){float px=1.3*c.x/(V.x*scr.y*hpx),dn=abs(dot(vec3(-V.y,0.,V.z),d))/length(d);float al=box(c.yz,-px/max(dn,.12),px/max(dn,.12)*.4);
    if(al>.002){vec2 m=vec2(clamp(c.y,.012,W-.014),clamp(c.z,-HH+.014,HH-.014));
      col=mix(col,pull(hinge(A.w)+vec3(A.z*m.x,m.y,A.y*m.x),hinge(B.w)+vec3(B.z*m.x,m.y,B.y*m.x),1.,c.w),al);}}
  if(flame>.001){vec2 g=s-fl.xy;col+=(1.-col)*vec3(1.,.50,.16)*flame*exp(-dot(g,g)/(fl.z*fl.z));}
  if(torch>.001){vec2 g=s-mp;col+=(1.-col)*col*vec3(1.,.88,.67)*torch*exp(-dot(g,g)*7.);}
  gl_FragColor=vec4(col,1.);
}`;

/* o: tall, n, url(i), first, photo, ax, onready; стык со следующей сценой: geo(), T, z, join — где путь закончен */
window.Folder=function(cv,o){
  const tall=o.tall,N=o.n,END=pose(1,tall).p;
  // конец пути — та же траектория, по которой уже летит следующая сцена (T и средняя глубина z — как у неё)
  const finish=(vo,t,g,z)=>{const G=o.geo(),n=ease(.40,.97,t);if(!n)return vo;
    const D=PH*vo.F*z/G.S[2]*(1-o.T*Math.min(0,g)*o.z),e=rot([(G.S[0]-.5)*PW-G.O[0]*D/(vo.F*z),PY+(.5-G.S[1])*PH-G.O[1]*D/(vo.F*z),.086]);e[2]+=D;vo.p=add(vo.p,sub(e,END),n);return vo;};
  const P=pace(tall,.03,t=>finish(pose(t,tall),t,-1.5*(1-t),1)),S={ready:0,ok:false,total:0},TIER=FX.tier;let dead=false,gl=null,U={},c2=null,last='';
  // опорные кадры берём через равные отрезки движения
  const want=TIER==='lite'?14:TIER==='mid'?20:FX.COARSE?28:44,pick=[0];
  for(let i=1;i<N-1;i++)if(P.cum(i/(N-1))-P.cum(pick[pick.length-1]/(N-1))>=P.T/want*.8)pick.push(i);
  pick.push(N-1);const K=pick.map(i=>({i,t:i/(N-1),o:local(pose(i/(N-1),tall)),tex:null}));S.total=K.length;
  const order=[0,K.length-1];for(let st=16;st>=1;st>>=1)for(let i=0;i<K.length;i+=st)if(!order.includes(i))order.push(i);
  const forced=/[?&]fx=/.test(location.search);
  try{const q={antialias:false,alpha:false,depth:false,stencil:false,powerPreference:FX.COARSE?'default':'high-performance',failIfMajorPerformanceCaveat:!forced};gl=cv.getContext('webgl',q);}catch(e){}
  if(gl){const sh=(t,s)=>{const x=gl.createShader(t);gl.shaderSource(x,s);gl.compileShader(x);return x;},pr=gl.createProgram();
    gl.attachShader(pr,sh(gl.VERTEX_SHADER,VS));gl.attachShader(pr,sh(gl.FRAGMENT_SHADER,FS));gl.linkProgram(pr);
    if(!gl.getProgramParameter(pr,gl.LINK_STATUS)){if(forced)console.error(gl.getProgramInfoLog(pr)||gl.getShaderInfoLog(gl.getAttachedShaders(pr)[1]));gl=null;S.fail=1;}
    else{gl.useProgram(pr);gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);const l=gl.getAttribLocation(pr,'a');gl.enableVertexAttribArray(l);gl.vertexAttribPointer(l,2,gl.FLOAT,false,0,0);
      for(let i=0,c=gl.getProgramParameter(pr,gl.ACTIVE_UNIFORMS);i<c;i++){const n=gl.getActiveUniform(pr,i).name;U[n]=gl.getUniformLocation(pr,n);}
      gl.uniform1i(U.ta,0);gl.uniform1i(U.tb,1);gl.uniform1i(U.tp,2);
      cv.addEventListener('webglcontextlost',e=>{e.preventDefault();S.ok=false;S.lost=1;gl=null;});}
  }
  if(!gl&&!S.fail)c2=cv.getContext('2d');
  S.mode=gl?'gl':c2?'2d':'none';
  function up(im){const t=gl.createTexture();gl.activeTexture(gl.TEXTURE3);gl.bindTexture(gl.TEXTURE_2D,t);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,im);
    [[gl.TEXTURE_MIN_FILTER,gl.LINEAR],[gl.TEXTURE_MAG_FILTER,gl.LINEAR],[gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE]].forEach(x=>gl.texParameteri(gl.TEXTURE_2D,x[0],x[1]));return t;}
  function get(url,pri){return FX.bitmap(url,pri).then(im=>FX.slot().then(()=>{if(dead||(S.mode==='gl'&&!gl))return null;if(!gl)return im;const t=up(im);im.close&&im.close();return t;}));}
  let photo=null;
  if(S.mode!=='none')get(o.first,true).then(t=>{if(t){K[0].tex=t;S.ok=true;last='';}}).catch(()=>{});
  S.start=()=>{if(S.on||S.mode==='none')return;S.on=1;let left=K.length;const done=()=>{if(--left===0&&o.onready)o.onready();};
    order.forEach(j=>{if(!j){done();return;}get(o.url(K[j].i)).then(t=>{if(t){K[j].tex=t;S.ready++;last='';}done();}).catch(done);});
    if(gl)get(o.photo).then(t=>{photo=t;last='';}).catch(()=>{});};
  S.stop=()=>{dead=true;if(gl){K.forEach(k=>k.tex&&gl.deleteTexture(k.tex));photo&&gl.deleteTexture(photo);}K.forEach(k=>{k.tex=null;});S.ok=false;};
  
  /* k — ход прокрутки 0..1 */
  S.draw=(k,mx,my,time,g)=>{
    if(!S.ok)return false;const t=P.time(k/o.join),cw=cv.clientWidth,ch=cv.clientHeight;if(!cw)return false;
    const cap=gl?(FX.tier==='lite'?1:FX.COARSE?1.75:1.5):1.25,d=Math.min(devicePixelRatio||1,cap),w=Math.round(cw*d),h=Math.round(ch*d);if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h;last='';}
    // ближе .70 опорные кадры не нужны: фото к этому времени уже настоящее, а поля вокруг него видны только издалека
    const ts=gl&&photo?Math.min(t,.70):t;let a=0,b=-1;for(let i=0;i<K.length;i++){if(!K[i].tex)continue;if(K[i].t<=ts)a=i;else{b=i;break;}}
    if(b<0)b=a;const f=a===b?0:(ts-K[a].t)/(K[b].t-K[a].t);
    const asp=w/h,sa=tall?.5625:16/9,z=Math.max(asp/sa,1)*(1+.018*(1-t)),ax=o.ax==null?.5:mix(o.ax,.5,t),off=(sa*z-asp)*(.5-ax);
    if(!gl){const key=t.toFixed(4)+'|'+a+'|'+b;if(key===last)return true;last=key;const dw=sa*z*h,dh=z*h,x=w/2+off*h-dw/2,y=(h-dh)/2;
      c2.globalAlpha=1;c2.drawImage(K[a].tex,x,y,dw,dh);if(f>.01){c2.globalAlpha=ss(.25,.75,f);c2.drawImage(K[b].tex,x,y,dw,dh);c2.globalAlpha=1;}return true;}
    const vo=pose(t,tall),q=1-vo.c;
    finish(vo,t,g,z);
    // лёгкий живой сдвиг камеры за мышью или наклоном
    vo.p=add(add(vo.p,vo.R[0],mx*.16*q),vo.R[1],my*.10*q);
    const v=local(vo),flat=r=>[...r[0],...r[1],...r[2]],A=K[a].o,B=K[b].o,cn=unrot([1.05,2.75,0]);
    if(gl.drawingBufferWidth)gl.viewport(0,0,w,h);
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,K[a].tex);gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,K[b].tex);gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,photo||K[a].tex);
    gl.uniform2f(U.scr,asp,z);gl.uniform1f(U.hpx,h);gl.uniform4f(U.V,v.F,Math.sin(v.h),Math.cos(v.h),v.hz);gl.uniformMatrix3fv(U.VR,false,flat(v.R));gl.uniform3f(U.VC,...v.p);gl.uniform2f(U.VO,off,0);gl.uniform2f(U.VH,v.sx,v.sy);
    gl.uniform4f(U.A,A.F,Math.sin(A.h),Math.cos(A.h),A.hz);gl.uniformMatrix3fv(U.AR,false,flat(A.R));gl.uniform3f(U.AC,...A.p);gl.uniform4f(U.AS,A.sx,A.sy,A.A,0);
    gl.uniform4f(U.B,B.F,Math.sin(B.h),Math.cos(B.h),B.hz);gl.uniformMatrix3fv(U.BR,false,flat(B.R));gl.uniform3f(U.BC,...B.p);gl.uniform4f(U.BS,B.sx,B.sy,B.A,ss(0,1,f));
    gl.uniform3f(U.cn,cn[0],cn[1],1);gl.uniform1f(U.ph,photo?ss(.50,.70,t):0);
    const fp=proj(v,unrot([1.05,2.75,1.12]));gl.uniform3f(U.fl,fp[0]*z+off,fp[1]*z,tall?.34:.42);
    gl.uniform1f(U.flame,FX.REDUCED?.12:Math.max(0,1-k*2.2)*(.20+.05*Math.sin(time*.011)+.04*Math.sin(time*.0237)+.025*Math.sin(time*.041)));
    gl.uniform1f(U.torch,FX.COARSE?0:Math.max(0,1-k*2.5)*.55);gl.uniform2f(U.mp,mx*.5*asp,my*.5);
    gl.drawArrays(gl.TRIANGLES,0,3);return true;};
  S._=({pose,P,K});return S;
};
window.Folder.pose=pose;
})();
