/* Loony Games — «пролёт одним кадром» (30.12.2026).

   Обычные фотографии + карта глубины к каждой (assets/depth). Прокрутка двигает камеру
   внутрь кадра: ближнее уходит за края быстрее дальнего, следующий кадр проступает из
   глубины. Библиотек нет: один WebGL2-шейдер и обычные картинки.

   Три уровня, выбираются сами (FX.tier):
     high — полная картинка, пылинки, туман, резкость под экран;
     mid  — меньше шагов в шейдере, ниже разрешение;
     lite — без WebGL: те же фото, плавное приближение и смена кадров (слабые телефоны,
            «экономия трафика», старые браузеры).
   Если на ходу кадров мало, качество само понижается: high -> ниже разрешение -> lite.
   Проверить вручную: ?fx=high | mid | lite

   Flight(section, scenes, options)   — сам пролёт
   Sequence(canvas, options)          — ролик из кадров, которым управляет прокрутка
   lightsOut(fn)                      — «свет погас, свет зажёгся» для переходов */
(function(){
'use strict';
const mm=q=>!!(window.matchMedia&&matchMedia(q).matches);
const REDUCED=mm('(prefers-reduced-motion:reduce)'), COARSE=mm('(hover:none),(pointer:coarse)');
const nav=navigator, net=nav.connection||{}, mem=nav.deviceMemory||0, cores=nav.hardwareConcurrency||4;
const forced=(/[?&]fx=(high|mid|lite)/.exec(location.search)||[])[1];
let tier=forced||((net.saveData||/(^|-)2g$/.test(net.effectiveType||'')||(mem&&mem<=2)||cores<=2)?'lite':((mem&&mem<=3)||(COARSE&&cores<=4&&mem&&mem<=4))?'mid':'high');
const FX=window.FX={tier,REDUCED,COARSE};
const clamp=(x,a,b)=>x<a?a:x>b?b:x, ss=(a,b,x)=>{x=clamp((x-a)/(b-a),0,1);return x*x*(3-2*x)}, mix=(a,b,t)=>a+(b-a)*t;
const hex=h=>[1,3,5].map(i=>parseInt(h.substr(i,2),16)/255);
const isTall=()=>innerWidth/innerHeight<.9;

/* ---- очередь загрузки: на телефонах картинки распаковываются по одной (iPhone не любит пачками) ---- */
const queue=[];let busy=0;const LANES=COARSE?2:4;
function fetchImg(url,pri){if(failed(url))return Promise.reject(new Error(url));return new Promise((ok,no)=>{const job={url,ok,no};pri?queue.unshift(job):queue.push(job);pump();});}
/* файл не пришёл: повторяем не чаще раза в 4 с, 12 с и больше не трогаем — чтобы не долбить сервер по кругу */
const fails={},FBK=[0,4e3,12e3];
function failed(u){const f=fails[u];return!!f&&(f.n>2||Date.now()-f.t<FBK[f.n]);}
function pump(){while(busy<LANES&&queue.length){const j=queue.shift();busy++;const im=new Image();im.decoding='async';
  const done=()=>{busy--;pump();};
  im.onload=()=>{(im.decode?im.decode():Promise.resolve()).catch(()=>{}).then(()=>{j.ok(im);done();});};im.onerror=()=>{fails[j.url]={n:(fails[j.url]?fails[j.url].n:0)+1,t:Date.now()};j.no(new Error(j.url));done();};im.src=j.url;}}

/* ---- указатель: мышь, палец (фонарик под пальцем) или наклон телефона ---- */
const P={x:0,y:0,tx:0,ty:0,on:0};
if(!COARSE)addEventListener('pointermove',e=>{P.tx=e.clientX/innerWidth*2-1;P.ty=1-e.clientY/innerHeight*2;P.on=1;},{passive:true});
else{
  const touch=e=>{const t=e.touches[0];if(!t)return;P.tx=t.clientX/innerWidth*2-1;P.ty=1-t.clientY/innerHeight*2;P.on=1;};
  addEventListener('touchstart',touch,{passive:true});addEventListener('touchmove',touch,{passive:true});addEventListener('touchend',()=>{P.on=0;P.tx*=.3;P.ty*=.3;},{passive:true});
  // наклон: на Android работает сразу; на iPhone нужен системный запрос, поэтому там его не просим
  if(!REDUCED&&window.DeviceOrientationEvent&&!DeviceOrientationEvent.requestPermission){let b0=null,g0=0;addEventListener('deviceorientation',e=>{if(e.gamma==null||P.on)return;if(b0===null){b0=e.beta;g0=e.gamma;}b0+=(e.beta-b0)*.01;g0+=(e.gamma-g0)*.01;P.tx=clamp((e.gamma-g0)/18,-1,1);P.ty=clamp((e.beta-b0)/18,-1,1);},{passive:true});}
}

const VS=`#version 300 es
in vec2 a;out vec2 v;void main(){v=a;gl_Position=vec4(a,0.,1.);}`;
const FS=`#version 300 es
precision highp float;in vec2 v;out vec4 o;
uniform vec2 res,mouse;uniform float time,mixT,steps,torch,fogK,vel,dust;
uniform sampler2D ca,da,cb,db,ca2;uniform float ca2k;
uniform vec4 A,B,Ap,Bp;uniform vec3 Al,Bl;
float h(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*n(p);p=p*2.03+7.1;a*=.5;}return s;}
float izf(float d){return mix(.26,1.,d);}
vec2 toUv(vec2 p,vec4 S){return S.xy+vec2(p.x/(S.z*S.w),-p.y/S.z);}
vec4 layer(sampler2D c,sampler2D d,vec2 s0,vec4 S,vec4 Q,vec3 L,out float iz){
  vec2 s=s0-Q.xy;vec2 M=mouse*.035;float T=Q.z;float st=1./steps;vec2 uv=toUv(s,S);iz=.26;
  for(float i=0.;i<=1.0001;i+=st){
    float z=mix(1.,.26,i);vec2 q=toUv(s*(1.-T*z)+M*(z-.45),S);
    if(izf(textureLod(d,clamp(q,.002,.998),0.).r)>=z){
      float lo=z,hi=min(1.,z+st*.74);
      for(int b=0;b<4;b++){z=.5*(lo+hi);if(izf(textureLod(d,clamp(toUv(s*(1.-T*z)+M*(z-.45),S),.002,.998),0.).r)>=z)lo=z;else hi=z;}
      iz=lo;uv=toUv(s*(1.-T*lo)+M*(lo-.45),S);break;}
    uv=q;iz=z;
  }
  vec2 e=smoothstep(vec2(0.),vec2(Q.w),uv)*smoothstep(vec2(0.),vec2(Q.w),1.-uv);float m=e.x*e.y;
  vec2 cu=clamp(uv,.001,.999),ch=v*.0011*(1.+8.*max(T,0.)*mixT+vel*9.);
  vec3 col=vec3(texture(c,cu+ch).r,texture(c,cu).g,texture(c,cu-ch).b);
  col=mix(textureLod(c,clamp(cu,.04,.96),6.5).rgb*.32,col,m);
  float fl=.9+.1*sin(time*1.7)+.08*(n(vec2(time*7.,3.))-.5);
  col+=L*fogK*(.055+.05*(1.-iz))*fl*(.35+dot(col,vec3(.9)));
  return vec4(col,m);
}
float motes(vec2 s,float sc,float sp){vec2 p=s*sc+vec2(time*sp,-time*sp*.6)+mouse*sc*.05;vec2 i=floor(p),f=fract(p)-.5;float r=h(i+sc);vec2 c=.34*vec2(sin(r*40.+time*.5),cos(r*70.+time*.4));return smoothstep(.055*r+.012,0.,length(f-c))*step(.72,r);}
void main(){
  float asp=res.x/res.y;vec2 s=v*.5*vec2(asp,1.);float ia,ib=.3;
  vec4 a=layer(ca,da,s,A,Ap,Al,ia);
  if(ca2k>.001){float t;vec4 q=layer(ca2,da,s,A,Ap,Al,t);a=mix(a,q,ca2k);}
  vec3 col=a.rgb,L=Al;float f=fbm(s*2.6+vec2(time*.05,-time*.035));
  if(mixT>.001){
    vec4 b=layer(cb,db,s,B,Bp,Bl,ib);
    float k=smoothstep(0.,.42,mixT*2.05-ia*.72-f*.55-length(s-Ap.xy)*.32);
    L=mix(Al,Bl,mixT);col=mix(col*(1.-.55*mixT),b.rgb*smoothstep(.1,.85,mixT),k);
    col+=L*sin(mixT*3.14159)*smoothstep(.35,.85,f)*.30*fogK;
  }
  col+=L*pow(f,2.4)*.20*fogK*smoothstep(.6,-.5,s.y);
  vec2 mp=mouse*.5*vec2(asp,1.);float sp=exp(-dot(s-mp,s-mp)*7.);
  if(dust>.01)col+=(L*.6+.35)*dust*(motes(s,9.,.10)+.7*motes(s+3.7,16.,.14))*(.25+sp*torch*1.4+dot(col,vec3(.6)));
  col*=1.+torch*(sp*1.05-.16);
  col*=mix(.45,1.,smoothstep(1.25,.35,length(v*vec2(.82,.95))));
  col+=(h(v*res+fract(time)*61.)-.5)*.028;
  o=vec4(pow(max(col,0.),vec3(.96)),1.);
}`;

window.Flight=function(root,shots,opt){
  opt=opt||{};
  const N=shots.length, IN=opt.intro||0, HOLD=opt.hold==null?.55:opt.hold;
  const stage=root.querySelector('.fl-stage'), cv=root.querySelector('canvas.fl-gl'), caps=[...root.querySelectorAll('.fl-cap:not(.pre)')];
  // размеры меряем только при изменении: чтение раскладки на каждом кадре дорого для слабых телефонов
  let sw=0,sh=0,rh=0,rtop=0;const measure=()=>{sw=stage.clientWidth||innerWidth;sh=stage.clientHeight||innerHeight;rh=root.offsetHeight;rtop=root.getBoundingClientRect().top+scrollY;caps.forEach(c=>{c._h=0;});};
  const H=()=>sh, W=()=>sw, asp=()=>sw/sh;
  const setH=()=>{root.style.height='calc(var(--lvh,1vh)*'+(100+(IN+N-1+HOLD)*(isTall()?(opt.perTall||opt.per):opt.per)).toFixed(0)+')';};
  setH();
  const per=()=>(rh-sh)/(IN+N-1+HOLD);measure();
  if(window.ResizeObserver){const ro=new ResizeObserver(measure);ro.observe(stage);ro.observe(root);ro.observe(document.body);}
  let lightTo=0,lightFrom=0,lightK=1,cur=-1,alive=false,shown=0,first=true,vel=0,lt=0,lastMove=0,skip=0,pan=0,tor=0;
  const api={root,shots,IN,HOLD,p:-IN,view:null,setLight(i){lightTo=i;kick();},toLite,
    goto(i,jump){measure();const r=root.getBoundingClientRect();scrollTo({top:scrollY+r.top+per()*(IN+i+(i?.12:.02)),behavior:jump||REDUCED?'instant':'smooth'});if(jump)first=true;}};
  const src=x=>x.lights?x.lights[lightFrom]:x.c;

  /* ---------- WebGL ---------- */
  let gl=null,U={},tex={},q=1,slow=0,calmF=0;
  if(FX.tier!=='lite'){try{gl=cv.getContext('webgl2',{antialias:false,alpha:false,powerPreference:COARSE?'default':'high-performance',failIfMajorPerformanceCaveat:!forced&&!opt.anyGpu});}catch(e){}}
  if(gl){
    const sh=(t,s)=>{const x=gl.createShader(t);gl.shaderSource(x,s);gl.compileShader(x);return x;};
    const pr=gl.createProgram();gl.attachShader(pr,sh(gl.VERTEX_SHADER,VS));gl.attachShader(pr,sh(gl.FRAGMENT_SHADER,FS));gl.linkProgram(pr);
    if(!gl.getProgramParameter(pr,gl.LINK_STATUS))gl=null;
    else{gl.useProgram(pr);const b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);const l=gl.getAttribLocation(pr,'a');gl.enableVertexAttribArray(l);gl.vertexAttribPointer(l,2,gl.FLOAT,false,0,0);
      const c=gl.getProgramParameter(pr,gl.ACTIVE_UNIFORMS);for(let i=0;i<c;i++){const n=gl.getActiveUniform(pr,i).name;U[n]=gl.getUniformLocation(pr,n);}
      ['ca','da','cb','db','ca2'].forEach((n,i)=>gl.uniform1i(U[n],i));
      cv.addEventListener('webglcontextlost',e=>{e.preventDefault();toLite();});}
  }
  function T(url){
    if(tex[url])return tex[url];const t=tex[url]={ok:false,id:gl.createTexture()};
    gl.bindTexture(gl.TEXTURE_2D,t.id);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([4,4,5,255]));
    fetchImg(url,true).then(im=>{if(!gl||tex[url]!==t)return;gl.bindTexture(gl.TEXTURE_2D,t.id);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,im);gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);t.ok=true;kick();}).catch(()=>{delete tex[url];});
    return t;
  }
  const bind=(u,url)=>{const t=T(url);gl.activeTexture(gl.TEXTURE0+u);gl.bindTexture(gl.TEXTURE_2D,t.id);return t.ok;};
  // видеопамять телефона: держим только соседние кадры
  function evict(i){const keep=new Set();for(let k=i-1;k<=i+2;k++){const s=shots[k];if(!s)continue;keep.add(s.d);keep.add(src(s));if(s.lights)s.lights.forEach(x=>keep.add(x));}
    for(const u in tex)if(!keep.has(u)&&tex[u].ok){gl.deleteTexture(tex[u].id);delete tex[u];}}

  /* ---------- lite: те же кадры обычными картинками ---------- */
  let lite=null;
  function toLite(){
    if(lite)return;FX.tier=tier='lite';document.documentElement.classList.add('fx-lite');
    if(gl){const e=gl.getExtension('WEBGL_lose_context');gl=null;e&&setTimeout(()=>e.loseContext(),0);} cv.style.display='none';
    lite=shots.map(s=>{const d=document.createElement('div');d.className='fl-ph';stage.insertBefore(d,cv);return {d,im:null,k:-1};}); kick();
  }
  function liteImg(i){const L=lite[i],s=shots[i];if(!s)return;const k=lightTo,u=s.lights?s.lights[k]:s.c;if(L.k===k&&L.im)return;L.k=k;
    fetchImg(u,true).then(im=>{if(L.k!==k)return;const x=im.cloneNode();x.alt='';const old=L.im;L.im=x;L.w=im.naturalWidth;L.h=im.naturalHeight;x.style.opacity=old?0:1;L.d.append(x);if(old){requestAnimationFrame(()=>requestAnimationFrame(()=>{x.style.opacity=1;}));setTimeout(()=>old.remove(),700);}kick();}).catch(()=>{L.k=-1;});}
  function drawLite(g,i,u,m){
    lite.forEach((L,k)=>{const near=k>=i-1&&k<=i+1;if(L.n!==near){L.n=near;L.d.style.display=near?'':'none';}if(!near)return;liteImg(k);if(!L.im)return;
      const G=geo(shots[k]),h=G.S[2]*H(),w=h*G.S[3],x=W()/2+G.O[0]*H()-G.S[0]*w,y=H()/2-G.O[1]*H()-G.S[1]*h;
      const z=REDUCED?1:k===i?1+Math.max(0,u)*.34:k===i+1?mix(.9,1,m):1, op=k===i?1-ss(.08,.58,m):k===i+1?ss(.42,.95,m):0;
      if(L.g!==w+'|'+x){L.g=w+'|'+x;L.d.style.cssText+=';width:'+w+'px;height:'+h+'px;transform-origin:'+(G.S[0]*100)+'% '+(G.S[1]*100)+'%';}
      L.d.style.transform='translate3d('+x.toFixed(1)+'px,'+y.toFixed(1)+'px,0) scale('+z.toFixed(4)+')';L.d.style.opacity=op.toFixed(3);L.d.classList.toggle('soft',!shots[k].full&&(shots[k].edge||.14)>.05);});
  }

  /* ---------- раскладка кадра: h — высота фото в экранах, fx/fy — куда летим, ox/oy — где это место на экране ---------- */
  function geo(s){
    const a=asp(),tall=a<.9;
    let hh=tall?Math.max(s.hm||1,s.fillm===false?0:a/s.asp):Math.max(s.h||0,s.fit?Math.min(s.fit,a/s.asp*(s.fitw||1)):0,s.full?Math.max(1,a/s.asp)*(s.over||1.04):0);
    let ox=tall?(s.oxm||0):(s.ox||0)*a, oy=tall?(s.oym==null?.08:s.oym):(s.oy||0), fx=tall&&s.fxm!=null?s.fxm:s.fx, fy=tall&&s.fym!=null?s.fym:s.fy;
    if(tall&&s.pan)fx+=pan*s.pan;
    const w=api.view;if(w&&s===shots[0]){hh*=w.k;fx=mix(fx,w.fx,w.t);fy=mix(fy,w.fy,w.t);ox*=1-w.t;ox+=(w.ox||0)*(tall?0:a)*w.t;oy=mix(oy,tall?(w.oym||0):(w.oy||0),w.t);}
    if(s.full&&!tall){const hw=a/(2*hh*s.asp);fx=clamp(fx-ox/(hh*s.asp),hw,Math.max(hw,1-hw))+ox/(hh*s.asp);}
    return {S:[fx,fy,hh,s.asp],O:[ox,oy]};
  }
  Object.defineProperty(api,'capK',{get(){return sh/(caps[0]&&(caps[0]._h||(caps[0]._h=caps[0].offsetHeight))||sh);}});
  api.project=(i,u,v)=>{const g=geo(shots[i]);return [.5+(g.O[0]+(u-g.S[0])*g.S[2]*g.S[3])/asp(),.5-(g.O[1]-(v-g.S[1])*g.S[2])];};

  function size(){const top=FX.tier==='high'?(COARSE?2:1.5):1.1,d=Math.min(devicePixelRatio||1,top)*q*(asp()>2.1?.85:1);const w=Math.round(W()*d),h=Math.round(H()*d);if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h;gl.viewport(0,0,w,h);}}
  function kick(){lastMove=performance.now();}
  new IntersectionObserver(e=>{const on=e[0].isIntersecting;if(on&&!alive){alive=true;lt=0;measure();kick();requestAnimationFrame(frame);}else if(!on)alive=false;},{rootMargin:'20% 0px'}).observe(root);
  addEventListener('scroll',kick,{passive:true});
  let rw=innerWidth;addEventListener('resize',()=>{if(innerWidth!==rw){rw=innerWidth;const keep=api.p;setH();measure();first=true;if(alive&&keep>-IN+.05){const r=root.getBoundingClientRect();scrollTo({top:scrollY+r.top+per()*(IN+keep),behavior:'instant'});}}kick();},{passive:true});

  function frame(t){
    if(!alive)return;requestAnimationFrame(frame);
    const idle=t-lastMove>1200;if(COARSE&&idle&&(skip=(skip+1)%2))return;   // телефон лежит без дела — рисуем вдвое реже
    const dt=lt?Math.min(120,t-lt):16;
    if(!forced&&lt&&gl&&!document.hidden&&!(COARSE&&idle)){if(t-lt>34)slow+=1.4;else slow=Math.max(0,slow-.5);if(slow>16){slow=0;if(q>.55)q*=.78;else if(++calmF>2)toLite();}}
    lt=t;
    const pp=per(),target=clamp((scrollY-rtop)/pp,0,IN+N-1+HOLD)-IN;
    shown=first||REDUCED?target:shown+(target-shown)*(1-Math.exp(-dt/(COARSE?70:110)));first=false;if(Math.abs(target-shown)<.0004)shown=target;else kick();
    vel+=(Math.min(1,Math.abs(target-shown)*1.6)-vel)*.2;
    const g=shown,i=clamp(Math.floor(g),0,N-1),u=opt.still?0:g-i,last=i===N-1;api.p=g;
    const m=last||u<0?0:ss(.56,1,u),Ta=REDUCED?0:u*(u<0?.32:shots[i].T||.62),Tb=REDUCED?0:mix(-.42,0,ss(.5,1,u)*.6+clamp((u-.5)*2,0,1)*.4);
    P.x+=(P.tx-P.x)*(1-Math.exp(-dt/260));P.y+=(P.ty-P.y)*(1-Math.exp(-dt/260));tor+=((COARSE?P.on:P.on)-tor)*.05;pan=isTall()?Math.sin(t*.00035):0;
    caps.forEach((c,k)=>{const d=g-k;let op,sc;if(d<0){op=ss(-.24,-.02,d);sc=mix(.8,1,ss(-.3,0,d));}else{const lim=k===N-1?9:1;op=1-ss(.36,.58,d/lim);sc=1+Math.pow(clamp(d/lim,0,1),2)*(COARSE?.8:1.5);}
      if(c._o===op&&op===0)return;c._o=op;c.style.opacity=op.toFixed(3);c.style.visibility=op<.01?'hidden':'visible';c.style.transform=REDUCED?'':'scale('+sc.toFixed(4)+')';
      if(!COARSE&&!REDUCED&&k)c.style.filter=op>.01&&op<.98&&d<0?'blur('+((1-op)*9).toFixed(1)+'px)':'';c.style.pointerEvents=op>.6?'auto':'none';});
    const near=Math.round(clamp(g+.12,0,N-1));if(near!==cur){cur=near;document.documentElement.style.setProperty('--amb',shots[near].l);opt.onshot&&opt.onshot(near);if(gl&&COARSE)evict(near);}
    opt.onframe&&opt.onframe(g,api,P.x,P.y,t);
    if(lightTo!==lightFrom&&lightK>=1){lightK=0;api._to=lightTo;}if(lightK<1){lightK=Math.min(1,lightK+dt/650);kick();if(lightK>=1)lightFrom=api._to;}
    if(opt.solid&&g<opt.solid){if(g>-1.25&&gl){T(src(shots[0]));T(shots[0].d);if(g>-.7&&N>1){T(src(shots[1]));T(shots[1].d);}}else if(g>-1.25&&lite)liteImg(0);return;}
    if(lite)return drawLite(g,i,u,m);if(!gl)return;
    size();const s=shots[i],n=shots[Math.min(N-1,i+1)],ga=geo(s),gb=geo(n),tall=asp()<.9,ef=tall?.09:.004;
    bind(0,src(s));bind(1,s.d);bind(2,src(n));bind(3,n.d);let k2=0;if(s.lights&&lightK<1&&bind(4,s.lights[api._to]))k2=ss(0,1,lightK);
    if(i+2<N&&u>.2){T(src(shots[i+2]));T(shots[i+2].d);}
    const hi=FX.tier==='high';
    gl.uniform2f(U.res,cv.width,cv.height);gl.uniform2f(U.mouse,P.x,P.y);gl.uniform1f(U.time,REDUCED?0:t*.001%1000);gl.uniform1f(U.mixT,m);gl.uniform1f(U.steps,(hi?(COARSE?20:(s.steps||26)):13));
    gl.uniform1f(U.torch,tor*(s.torch==null?1:s.torch));gl.uniform1f(U.fogK,mix(s.fog==null?1:s.fog,n.fog==null?1:n.fog,m));gl.uniform1f(U.ca2k,k2);gl.uniform1f(U.vel,REDUCED?0:vel);gl.uniform1f(U.dust,hi&&!REDUCED?(s.dust==null?.5:s.dust):0);
    gl.uniform4f(U.A,...ga.S);gl.uniform4f(U.B,...gb.S);gl.uniform4f(U.Ap,ga.O[0],ga.O[1],Ta,s.full?ef:(s.edge||.14));gl.uniform4f(U.Bp,gb.O[0],gb.O[1],Tb,n.full?ef:(n.edge||.14));
    gl.uniform3f(U.Al,...hex(s.l));gl.uniform3f(U.Bl,...hex(n.l));gl.drawArrays(gl.TRIANGLES,0,3);
  }
  if(!gl)toLite();
  return api;
};

/* Ролик из кадров: сначала редкая сетка, потом все; на слабых устройствах — каждый третий кадр. */
window.Sequence=function(cv,o){
  const c=cv.getContext('2d'),im=[],S={ready:0},step=FX.tier==='lite'?3:FX.tier==='mid'?2:1;let last=-1,lw=-1,dead=false;
  const order=[o.n-1];for(let st=8;st>=step;st=Math.floor(st/2))for(let i=0;i<o.n;i+=st)if(!order.includes(i))order.push(i);
  if(o.first)fetchImg(o.first,true).then(m=>{S.first=m;last=-1;}).catch(()=>{});
  S.start=()=>{if(S.on||net.saveData)return;S.on=1;order.forEach(i=>fetchImg(o.url(i)).then(m=>{if(dead)return;im[i]=m;S.ready++;}).catch(()=>{}));};
  S.stop=()=>{dead=true;im.length=0;};
  const near=x=>{let b=-1,d=1e9;for(let i=0;i<o.n;i++)if(im[i]&&Math.abs(i-x)<d){d=Math.abs(i-x);b=i;}return b;};
  S.draw=(t,dx,dy)=>{const d=Math.min(devicePixelRatio||1,1.5),w=Math.round(cv.clientWidth*d),h=Math.round(cv.clientHeight*d);if(!w)return;if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h;last=-1;}
    const x=t*(o.n-1),key=x*40+dx*6+dy*11;if(Math.abs(key-last)<.08&&lw===S.ready)return;last=key;lw=S.ready;
    const k=near(Math.round(x)),m=x<.6&&S.first?S.first:im[k]||S.first;if(!m)return;
    const z=Math.max(w/m.naturalWidth,h/m.naturalHeight)*(1+.018*(1-t)),mw=m.naturalWidth*z,mh=m.naturalHeight*z,ax=o.ax==null?.5:o.ax+(.5-o.ax)*t;
    c.drawImage(m,(w-mw)*ax+dx*w*.006*(1-t),(h-mh)*(o.ay==null?.5:o.ay+(.5-o.ay)*t)+dy*h*.006*(1-t),mw,mh);};
  return S;
};

/* Свет мигнул, погас и зажёгся уже в другом месте */
let dark;
window.lightsOut=function(go,leave){
  if(!dark){dark=document.createElement('div');dark.className='fl-dark';document.body.append(dark);}
  if(REDUCED||!dark.animate){go();return;}
  dark.animate([{opacity:0},{opacity:.75,offset:.3},{opacity:.25,offset:.5},{opacity:1}],{duration:330,fill:'forwards'}).onfinish=()=>{go();if(!leave)window.lightsOn();};
};
window.lightsOn=function(){if(!dark){dark=document.createElement('div');dark.className='fl-dark';document.body.append(dark);}if(REDUCED||!dark.animate)return;
  dark.animate([{opacity:1},{opacity:1,offset:.3},{opacity:.35,offset:.55},{opacity:.6,offset:.7},{opacity:0}],{duration:760,fill:'forwards'});};
/* между страницами сайта — тем же приёмом: гаснет здесь, зажигается там */
document.addEventListener('click',e=>{if(e.defaultPrevented||e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;const a=e.target.closest&&e.target.closest('a[href]');if(!a||a.target||a.origin!==location.origin)return;
  const pth=a.pathname.replace(/\/$/,'')||'/';if((pth!=='/'&&pth!=='/loonyroom')||pth===(location.pathname.replace(/\/$/,'')||'/'))return;
  e.preventDefault();try{sessionStorage.setItem('flDark','1');}catch(_){}const go=()=>{location.href=a.href;};window.lightsOut(go,true);});
addEventListener('pageshow',e=>{if(e.persisted&&dark){dark.getAnimations&&dark.getAnimations().forEach(x=>x.cancel());dark.style.opacity=0;}});
try{if(sessionStorage.getItem('flDark')){sessionStorage.removeItem('flDark');window.lightsOn();}}catch(_){}
/* ссылка сразу на блок (/#booking): высоты пролёта появляются после скриптов, поэтому доводим сами */
window.landOn=function(jump){const id=decodeURIComponent(location.hash.slice(1));if(!id)return;let moved=false;const stop=()=>{moved=true;};['wheel','touchstart','keydown'].forEach(t=>addEventListener(t,stop,{once:true,passive:true}));
  const go=()=>{if(!moved)jump(id);};go();setTimeout(go,250);document.readyState==='complete'?0:addEventListener('load',()=>setTimeout(go,60));};
window.buzz=function(ms){try{COARSE&&nav.vibrate&&nav.vibrate(ms||8);}catch(e){}};
/* точки-сцены сбоку */
window.flightRail=function(root,get,names){const b=root.querySelector('.fl-rail');names.forEach((n,i)=>{const x=document.createElement('button');x.type='button';x.title=n;x.setAttribute('aria-label',n);x.onclick=()=>get().goto(i);b.append(x);});return i=>[...b.children].forEach((x,k)=>x.setAttribute('aria-current',k===i));};
})();
