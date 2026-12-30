/* Страница комнаты: 3D-модель -> пролёт по фото -> выбор вечера. Нужен flight.js */
(function(){
'use strict';
const A=document.getElementById('room-top'),B=document.getElementById('evening');if(!A||!B||!window.Flight)return;
const D='/assets/depth/',R='/assets/loonyroom/3d/',calm=FX.REDUCED,de=document.documentElement;
const tallQ=matchMedia('(max-aspect-ratio:9/10)'),T=()=>tallQ.matches;
const model=m=>T()?{c:R+m[0]+'-tall.webp',lights:m.map(x=>R+x+'-tall.webp'),d:D+'room-tall.webp',asp:.72}:{c:R+m[0]+'.webp',lights:m.map(x=>R+x+'.webp'),d:D+'room.webp',asp:1.7778};
const r=(n,o)=>Object.assign({c:'/assets/loonyroom/'+n+'.webp',d:D+n+'.webp',torch:.4,fog:.3},o);

/* ---- первый экран: темно, горит только экран -> включается свет ---- */
const M0=['kino','blue'],s0=Object.assign({fit:.90,fitw:.93,hm:.70,fillm:false,fx:.5,fxm:.45,fy:.5,oy:-.07,oym:-.01,l:'#5a35ff',edge:.03,torch:.35,fog:.12,dust:.35,T:.55,steps:40},model(M0));
let fa;const rail=flightRail(A,()=>fa,['Комната','ТВ и приставки','Сцена','Проектор','Кухня','Стол']);
const spots=[...A.querySelectorAll('.spot')],stA=A.querySelector('.fl-stage');
fa=Flight(A,[s0,
 r('room-1',{asp:1.3333,full:1,fx:.60,fxm:.70,fy:.50,ox:.10,oym:.10,l:'#3b3cff'}),
 r('room-3',{asp:1.3333,full:1,fx:.66,fxm:.68,fy:.46,ox:.14,oym:.12,l:'#c32bff'}),
 r('room-2',{asp:1.3333,full:1,fx:.60,fxm:.60,fy:.40,ox:.12,oy:.03,oym:.16,l:'#2a6bff'}),
 r('room-4',{asp:1.3333,full:1,fx:.62,fxm:.60,fy:.50,ox:.12,oym:.10,l:'#ff2fa0'}),
 r('room-5',{asp:.75,h:1.62,hm:1.08,fx:.50,fy:.50,ox:.20,oym:.12,l:'#6a3bff',edge:.15,T:.25})
],{per:115,perTall:85,onshot:rail,onframe:(g,api)=>{if(g<.6)spots.forEach(h=>{const t=T(),p=api.project(0,+h.dataset[t?'mu':'u'],+h.dataset[t?'mv':'v']);h.style.left=(p[0]*innerWidth).toFixed(1)+'px';h.style.top=(p[1]*stA.clientHeight).toFixed(1)+'px';});}});
spots.forEach(h=>h.addEventListener('click',()=>{buzz();fa.goto(+h.dataset.go);}));
if(calm)fa.setLight(1);else setTimeout(()=>{fa.setLight(1);},1500);

/* ---- «Какой будет вечер»: прокрутка или кнопки переводят свет и камеру ---- */
const EV=['feast','karaoke','play','kino'],COL=['#ffa23a','#ff3fb4','#5b8cff','#a06bff'],AMB=['#c9701c','#d61f8c','#2a50ff','#6a35ff'];
//            широкий экран: куда смотрим и увеличение       вертикальный
const VIEW=[{fx:.20,fy:.52,k:1.75,ox:.17,oy:0},{fx:.466,fy:.36,k:1.75,ox:.17,oy:.04},{fx:.70,fy:.38,k:1.65,ox:.15,oy:.03},{fx:.86,fy:.46,k:1.55,ox:.17,oy:.02}];
const VIEWM=[{fx:.55,fy:.68,k:1.5},{fx:.27,fy:.44,k:1.75},{fx:.33,fy:.33,k:1.75},{fx:.60,fy:.27,k:1.6}];
const s1=Object.assign({fit:.93,fitw:.96,hm:.70,fillm:false,fx:.5,fxm:.45,fy:.5,l:AMB[0],edge:.03,torch:.35,fog:.10,dust:.4,steps:36},model(EV));
const pans=[...B.querySelectorAll('.ev-pan')],tabs=[...B.querySelectorAll('.ev-tabs button')];let now=-1,V=null,fb,pt=0;
const mixN=(a,b,t)=>a+(b-a)*t;
fb=Flight(B,[s1],{per:T()?80:95,still:true,hold:3.45,onframe:(g,api,mx,my,t)=>{
  const dt=Math.min(120,pt?t-pt:16);pt=t;const n=Math.max(0,Math.min(3,Math.floor(g+.08)));
  if(n!==now){now=n;fb&&fb.setLight(n);s1.l=AMB[n];pans.forEach((p,i)=>p.classList.toggle('on',i===n));tabs.forEach((b,i)=>b.setAttribute('aria-pressed',i===n));de.style.setProperty('--amb',AMB[n]);if(!fb)setTimeout(()=>fb.setLight(n),0);}
  const w=T()?VIEWM[n]:VIEW[n],o=T()?{fx:w.fx,fy:w.fy,k:w.k,ox:0,oy:0,oym:.12}:{fx:w.fx,fy:w.fy,k:w.k,ox:w.ox,oy:w.oy,oym:0};
  if(!V||calm)V=Object.assign({t:1},o);else for(const q in o)V[q]=mixN(V[q],o[q],1-Math.exp(-dt/330));
  api.view=V;}});
tabs.forEach((b,i)=>b.addEventListener('click',()=>{buzz(12);fb.goto(i);}));
tallQ.addEventListener&&tallQ.addEventListener('change',()=>{Object.assign(s0,model(M0));Object.assign(s1,model(EV));V=null;});

/* ---- цвет блоков, меню ---- */
const amb={inside:'#6a3bff',games:'#d0182a',prices:'#e0901a','room-booking':'#c32bff'};
if('IntersectionObserver'in window){const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting)de.style.setProperty('--amb',amb[e.target.id]);}),{rootMargin:'-45% 0px -45% 0px'});Object.keys(amb).forEach(k=>{const e=document.getElementById(k);e&&io.observe(e);});}
function jump(id){const el=document.getElementById(id);de.style.scrollBehavior='auto';if(id==='top')scrollTo(0,0);else if(el)el.scrollIntoView({behavior:'instant'});de.style.scrollBehavior='';}
document.addEventListener('click',e=>{const a=e.target.closest&&e.target.closest('a[href^="#"]');if(!a)return;const id=a.getAttribute('href').slice(1)||'top',el=document.getElementById(id);if(!el)return;e.preventDefault();
  lightsOut(()=>{jump(id);try{history.replaceState(null,'','#'+id);}catch(_){}});},true);
landOn(jump);
window.__f=[fa,fb];
})();
