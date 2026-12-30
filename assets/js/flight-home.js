/* Главная: папка «Дело Мэри» -> пролёт по Дредвуду -> бронь -> скважина -> комната. Нужен flight.js */
(function(){
'use strict';
const A=document.getElementById('about'),B=document.getElementById('loonyroom');if(!A||!B||!window.Flight)return;
const calm=FX.REDUCED,D='/assets/depth/',R='/assets/loonyroom/3d/';
const q=(n,o)=>Object.assign({c:'/assets/photo-'+n+'.webp',d:D+n+'.webp'},o),r=(n,o)=>Object.assign({c:'/assets/loonyroom/'+n+'.webp',d:D+n+'.webp'},o);
const tallQ=matchMedia('(max-aspect-ratio:9/10)'),pad=i=>String(i).padStart(2,'0');

/* ---- первый экран ---- */
const PRE=1.9,pre=A.querySelector('.pre'),seqs=A.querySelector('.seq'),poster=A.querySelector('.seq-poster'),hint=A.querySelector('.fl-hint');
let cv=seqs,seq;
const mk=()=>{const tall=tallQ.matches,o={tall,ax:tall?.5:.62,n:tall?36:54,url:i=>'/assets/hero/'+(tall?'m':'d')+pad(i)+'.webp',first:'/assets/hero/first'+(tall?'-m':'')+'.webp',photo:'/assets/photo-exit-light.webp',join:.89,T:.7,z:.5,geo:()=>fa.geo(fa.shots[0]),onready:()=>fa.warm()};
  // у каждой раскладки свой холст: из старого контекст уже не переделать
  const c=cv.cloneNode();c.style.display='';cv.replaceWith(c);cv=c;let q=Folder(cv,o);
  if(q.mode==='none'){const c3=cv.cloneNode();cv.replaceWith(c3);cv=c3;}
  return q;};
// остальные кадры грузим, когда страница уже показана
const later=()=>setTimeout(()=>{seq.start();setTimeout(()=>fa.warm(),2500);},FX.COARSE?500:200);
let fa,shownSeq=null;const railA=flightRail(A,()=>fa,['Дредвуд','Практиканты','Мэри','Подвал','Кто болен','Один час','Начать']);
fa=Flight(A,[
 q('exit-light',{asp:1.779,full:1,over:1.015,fx:.612,fy:.42,ox:.11,oy:.081,hm:1.015,oym:.081,l:'#2f8fe0',T:.7}),
 q('doctors',{asp:.75,h:1.6,hm:.78,fillm:false,fx:.5,fy:.50,fym:.42,ox:.235,oy:-.02,oym:.17,l:'#e09a3a',edge:.17}),
 q('armchair',{asp:1.333,h:1.22,hm:1.08,fx:.40,fy:.42,ox:-.17,oym:.14,l:'#b99a3c',edge:.12}),
 q('piano',{asp:.75,h:1.62,hm:1.06,fx:.46,fy:.52,ox:.20,oym:.12,l:'#ff3a1c',edge:.16}),
 q('corner-cry',{asp:1.779,h:1.25,hm:1.12,fx:.55,fy:.55,ox:-.18,oym:.14,l:'#8a4bff',edge:.12}),
 q('actor-grab',{asp:.75,h:1.66,hm:1.12,fx:.50,fy:.36,ox:.21,oy:.08,oym:.16,l:'#25b4ff',edge:.16}),
 q('under-light',{asp:.728,h:1.5,hm:1.14,fx:.5,fy:.42,ox:-.19,oy:.02,oym:.17,l:'#cfe3d2',edge:.16,T:.22})
],{per:115,perTall:88,intro:PRE,solid:-.22,flow:true,onshot:railA,onframe:(g,api,mx,my,t)=>{
  let k=Math.min(1,Math.max(0,(g+PRE)/PRE));const on=g<-.02;hint.style.opacity=k<.03?1:0;
  const o=k<.03?1:Math.max(0,1-(k-.03)/.2);pre.style.opacity=o;pre.style.visibility=o<.01?'hidden':'visible';pre.style.pointerEvents=o>.6?'auto':'none';
  pre.style.transform=calm?'':'translateY('+(-k*90).toFixed(1)+'px) scale('+(1+k*.3).toFixed(3)+')';
  if(on!==shownSeq){shownSeq=on;cv.style.visibility=on?'':'hidden';}
  if(!on){poster.style.visibility='hidden';return;}if(k>0)seq.start();if(calm)k=k<.55?0:1;
  const ok=seq.draw(k,mx,my,t,calm?-0:g);poster.style.visibility=ok?'hidden':'';if(!ok)poster.style.opacity=1-Math.min(1,k*1.2);
  // последняя пятая экрана: сцена с дверью проступает на том же месте и на той же скорости
  const a=Math.min(1,Math.max(0,(g+.21)/.17)),f=1-a*a*(3-2*a);if(cv._o!==f){cv._o=f;cv.style.opacity=f.toFixed(3);}
}});

seq=mk();tallQ.addEventListener&&tallQ.addEventListener('change',()=>{seq.stop();seq=mk();seq.start();});
document.readyState==='complete'?later():addEventListener('load',later);

/* ---- комната ---- */
let fb;const railB=flightRail(B,()=>fb,['Комната','ТВ и приставки','Сцена','Проектор','Стол']);
const hots=[...B.querySelectorAll('.spot')],K=B.querySelector('.key'),kp=K.querySelectorAll('path'),kt=K.querySelector('p');
function keyhole(g){if(g>=-.02){if(!K.hidden)K.hidden=true;return;}K.hidden=false;
  const t=Math.min(1,Math.max(0,(g+1.05)/1)),s=(tallQ.matches?.8:.95)*Math.exp(t*t*4.4),n=v=>(v*s).toFixed(1);
  const d='M'+n(-34)+' '+n(20)+'A'+n(74)+' '+n(74)+' 0 1 1 '+n(34)+' '+n(20)+'L'+n(62)+' '+n(150)+'L'+n(-62)+' '+n(150)+'Z';
  kp[0].setAttribute('d','M-3000 -3000H3000V3000H-3000Z'+d);kp[1].setAttribute('d',d);kp[1].setAttribute('stroke-width',Math.min(13,4.5*s).toFixed(1));kt.style.opacity=Math.max(0,1-t*2.6);}
const MODES=['blue','magenta','warm'];
const room=()=>tallQ.matches?{c:R+'blue-tall.webp',lights:MODES.map(m=>R+m+'-tall.webp'),d:D+'room-tall.webp',asp:.72}:{c:R+'blue.webp',lights:MODES.map(m=>R+m+'.webp'),d:D+'room.webp',asp:1.7778};
const s0=Object.assign({fit:.93,fitw:.96,hm:.71,fillm:false,fx:.5,fxm:.45,fy:.5,oy:-.062,oym:-.045,l:'#5a35ff',edge:.03,torch:.35,fog:.12,dust:.3,T:.55,steps:40},room());
tallQ.addEventListener&&tallQ.addEventListener('change',()=>Object.assign(s0,room()));
fb=Flight(B,[s0,
 r('room-1',{asp:1.3333,full:1,fx:.60,fxm:.70,fy:.50,ox:.10,oym:.10,l:'#3b3cff',torch:.4,fog:.3}),
 r('room-3',{asp:1.3333,full:1,fx:.66,fxm:.68,fy:.46,ox:.14,oym:.12,l:'#c32bff',torch:.4,fog:.3}),
 r('room-2',{asp:1.3333,full:1,fx:.60,fxm:.60,fy:.40,ox:.12,oy:.03,oym:.16,l:'#2a6bff',torch:.4,fog:.3}),
 r('room-5',{asp:.75,h:1.62,hm:1.08,fx:.50,fy:.50,ox:.20,oym:.12,l:'#6a3bff',edge:.15,torch:.4,fog:.3,T:.25})
],{per:120,perTall:88,intro:1.05,onshot:railB,onframe:(g,api)=>{keyhole(g);
  if(g>-.4&&g<.6){const tall=tallQ.matches;hots.forEach(h=>{const p=api.project(0,+h.dataset[tall?'mu':'u'],+h.dataset[tall?'mv':'v']);h.style.left=(p[0]*100).toFixed(2)+'%';h.style.top=(p[1]*100*api.capK).toFixed(2)+'%';});}}});
hots.forEach(h=>h.addEventListener('click',()=>{buzz();fb.goto(+h.dataset.go);}));
const lb=[...B.querySelectorAll('.lights button')],lc=['#5a35ff','#ff2fa0','#ff9a3a'];
lb.forEach((b,i)=>b.addEventListener('click',()=>{buzz(12);lb.forEach((x,k)=>x.setAttribute('aria-pressed',k===i));fb.setLight(i);s0.l=lc[i];document.documentElement.style.setProperty('--amb',lc[i]);}));

/* ---- цвет остальных блоков и переходы по меню ---- */
const amb={booking:'#e09a3a',faq:'#25b4ff',rating:'#e0701a',reviews:'#8a4bff',location:'#ff3a1c'};
if('IntersectionObserver'in window){const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting)document.documentElement.style.setProperty('--amb',amb[e.target.id]);}),{rootMargin:'-45% 0px -45% 0px'});Object.keys(amb).forEach(k=>{const e=document.getElementById(k);e&&io.observe(e);});}
function jump(id){const de=document.documentElement;de.style.scrollBehavior='auto';
  if(id==='loonyroom')fb.goto(0,true);else if(id==='story'||id==='gallery')fa.goto(1,true);else if(id==='top'||id==='about')scrollTo(0,0);else{const e=document.getElementById(id);e&&e.scrollIntoView({behavior:'instant'});}
  de.style.scrollBehavior='';}
document.addEventListener('click',e=>{const a=e.target.closest&&e.target.closest('a[href^="#"]');if(!a||e.defaultPrevented&&0)return;const id=a.getAttribute('href').slice(1)||'top';if(!document.getElementById(id))return;e.preventDefault();lightsOut(()=>{jump(id);try{history.replaceState(null,'','#'+id);}catch(_){}});},true);
landOn(jump);
window.__f=[fa,fb];
})();
