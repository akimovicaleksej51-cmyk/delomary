/* Новогоднее оформление сайта (20.12.2026).
   Подключено в index.html и loonyroom.html одной строкой:
     <script src="/assets/newyear.js" defer></script>
   Само выключается после NY_UNTIL. Чтобы убрать раньше — удалите эту строку
   из обеих страниц (или этот файл).

   Что делает:
   - падающий снег (canvas поверх страницы, не мешает нажатиям);
   - гирлянда под шапкой сайта, лампочки мерцают;
   - снежные шапки на кнопках «Забронировать», плашках и карточках;
   - новогодний колпак на логотипе;
   - сугроб у нижнего края первого экрана;
   - строка «С наступающим» / «С Новым годом» в первом экране.
   При «уменьшить движение» в настройках телефона снег не падает и лампочки
   не мигают — остаются только шапки, колпак, гирлянда и сугроб. */
(function () {
  'use strict';
  var NY_FROM = '2026-12-01';
  var NY_UNTIL = '2027-01-15';

  function minskISO(d) {
    return new Date(d.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10);
  }
  var today = minskISO(new Date());
  if (today < NY_FROM || today > NY_UNTIL) return;

  var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var doc = document.documentElement;
  doc.classList.add('ny');

  var css = [
    /* снег */
    '#nySnow{position:fixed; inset:0; width:100%; height:100%; pointer-events:none; z-index:60;}',
    /* гирлянда */
    'html.ny header{position:sticky;}',
    '.ny-garland{position:absolute; left:0; right:0; bottom:-15px; height:22px; pointer-events:none; z-index:2; overflow:visible;}',
    '.ny-garland svg{display:block; width:100%; height:22px; overflow:visible;}',
    '.ny-bulb{transform-box:fill-box; transform-origin:center;}',
    '.ny-bulb.on{animation:nyTw 2.4s ease-in-out infinite;}',
    '@keyframes nyTw{0%,100%{opacity:1} 50%{opacity:.35}}',
    /* снежные шапки */
    '.ny-capped{position:relative;}',
    '.ny-cap{position:absolute; left:-4px; right:-4px; top:-8px; height:16px; pointer-events:none; z-index:3; filter:drop-shadow(0 2px 2px rgba(0,0,0,.35));}',
    '.ny-cap svg{display:block; width:100% !important; height:100% !important; overflow:visible; stroke:none !important; margin:0 !important;}',
    '.ny-cap svg *{stroke:none !important;}',
    '.ny-hat svg{width:100% !important; height:100% !important; stroke:none !important; margin:0 !important;}',
    '.ny-greet svg{stroke:#cfe3ff !important; fill:none !important;}',
    '.ny-cap.inner{left:0; right:0; top:-1px; height:12px;}',
    /* колпак на логотипе */
    '.brand{position:relative;}',
    '.ny-hat{position:absolute; left:-14px; top:-16px; width:46px; height:44px; pointer-events:none; transform:rotate(-22deg); filter:drop-shadow(0 3px 4px rgba(0,0,0,.5)); z-index:3;}',
    '@media (max-width:760px){.ny-hat{width:34px; height:32px; left:-10px; top:-11px;}}',
    /* сугроб */
    '.ny-drift{position:absolute; left:0; right:0; bottom:-1px; height:64px; pointer-events:none; z-index:1;}',
    '.ny-drift svg{display:block; width:100%; height:100%;}',
    '@media (max-width:760px){.ny-drift{height:38px;}}',
    /* поздравление */
    '.lr-foot .ny-greet{margin:0; background:rgba(8,8,10,.6);}',
    '@media (max-width:860px),(max-aspect-ratio:9/10){.lr-foot .ny-greet{position:absolute; bottom:calc(100% + 10px); left:50%; transform:translateX(-50%); white-space:nowrap;}}',
    '.ny-greet{display:inline-flex; align-items:center; gap:10px; margin:0 0 14px; padding:7px 14px 7px 10px; border-radius:999px;',
    '  background:rgba(255,255,255,.06); border:1px solid rgba(255,255,255,.16); color:#f3efe6; font-weight:700; font-size:13.5px; letter-spacing:.02em;',
    '  backdrop-filter:blur(8px); -webkit-backdrop-filter:blur(8px);}',
    '.ny-greet svg{width:18px; height:18px; flex:none;}',
    '.ny-greet b{color:#F5C518;}',
  ].join('\n');
  var st = document.createElement('style');
  st.id = 'nyStyle';
  st.textContent = css;
  document.head.appendChild(st);

  /* ---------- маленький генератор случайных чисел (одинаковые шапки при каждом заходе) ---------- */
  function rng(seed) {
    var s = seed >>> 0 || 1;
    return function () { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 10000) / 10000; };
  }
  var SVGNS = 'http://www.w3.org/2000/svg';

  /* ---------- снежная шапка: неровный верх + пара сосулек-капель ---------- */
  function capPath(w, h, r) {
    // верхний край — несколько бугорков; низ — волна с 2–3 «каплями»
    var top = 'M0,' + (h * 0.62).toFixed(1);
    var n = Math.max(3, Math.round(w / 26));
    for (var i = 0; i < n; i++) {
      var x1 = (w * (i + 0.5)) / n, x2 = (w * (i + 1)) / n;
      var y1 = h * (0.05 + r() * 0.25);
      top += ' Q' + x1.toFixed(1) + ',' + y1.toFixed(1) + ' ' + x2.toFixed(1) + ',' + (h * (0.3 + r() * 0.2)).toFixed(1);
    }
    var drips = [];
    var nd = w > 120 ? 3 : 2;
    for (var k = 0; k < nd; k++) drips.push(w * (0.15 + 0.7 * ((k + 0.3 + r() * 0.4) / nd)));
    drips.sort(function (a, b) { return b - a; });
    var bottom = ' L' + w + ',' + (h * 0.62).toFixed(1);
    var x = w;
    drips.forEach(function (dx) {
      var dw = 5 + r() * 5, dh = h * (0.95 + r() * 0.5);
      bottom += ' L' + (dx + dw).toFixed(1) + ',' + (h * 0.62).toFixed(1);
      bottom += ' Q' + (dx + dw * 0.6).toFixed(1) + ',' + dh.toFixed(1) + ' ' + dx.toFixed(1) + ',' + dh.toFixed(1);
      bottom += ' Q' + (dx - dw * 0.6).toFixed(1) + ',' + dh.toFixed(1) + ' ' + (dx - dw).toFixed(1) + ',' + (h * 0.62).toFixed(1);
      x = dx - dw;
    });
    bottom += ' L0,' + (h * 0.62).toFixed(1) + ' Z';
    return top + bottom;
  }
  function addCap(el, seed, inner) {
    if (!el || el.querySelector(':scope > .ny-cap')) return;
    var w = Math.max(40, el.getBoundingClientRect().width + (inner ? 0 : 8));
    // (ширина нужна только для формы бугорков — растягивается под элемент)
    var h = inner ? 12 : 16;
    var r = rng(seed);
    var box = document.createElement('span');
    box.className = 'ny-cap' + (inner ? ' inner' : '');
    box.setAttribute('aria-hidden', 'true');
    var svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + w.toFixed(0) + ' ' + h);
    svg.setAttribute('preserveAspectRatio', 'none');
    var gid = 'nyCapG' + seed;
    svg.innerHTML = '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dfe8f2"/></linearGradient></defs>' +
      '<path d="' + capPath(w, h, r) + '" fill="url(#' + gid + ')"/>';
    box.appendChild(svg);
    // у «таблеток» (сильно скруглённых) шапка уже — лежит на плоской части
    var rad = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    var hgt = el.getBoundingClientRect().height || 0;
    if (!inner && rad > 18) { var ins = Math.min(rad, hgt / 2) * 0.7; box.style.left = ins + 'px'; box.style.right = ins + 'px'; }
    el.classList.add('ny-capped');
    el.insertBefore(box, el.firstChild);
  }

  /* ---------- колпак на логотипе ---------- */
  var HAT = '<svg viewBox="0 0 46 44" aria-hidden="true">' +
    '<path d="M6 34 C10 20 20 6 33 4 C38 3 41 8 38 12 C34 10 30 14 30 20 L34 34 Z" fill="#c8202e"/>' +
    '<path d="M14 17 C20 10 27 6 33 5" stroke="#e8414e" stroke-width="2.4" fill="none" stroke-linecap="round" opacity=".7"/>' +
    '<rect x="3" y="31" width="34" height="9" rx="4.5" fill="#f7f7f7"/>' +
    '<circle cx="39" cy="12" r="5.2" fill="#f7f7f7"/></svg>';
  function addHat(brand) {
    if (!brand || brand.querySelector('.ny-hat')) return;
    var s = document.createElement('span');
    s.className = 'ny-hat';
    s.innerHTML = HAT;
    brand.appendChild(s);
  }

  /* ---------- гирлянда под шапкой ---------- */
  var COLORS = ['#F5C518', '#ff4d5e', '#4fd1a5', '#ffffff', '#ff9a3c'];
  function buildGarland(header) {
    var old = header.querySelector('.ny-garland');
    if (old) old.remove();
    var w = header.getBoundingClientRect().width;
    if (!w) return;
    var span = w < 600 ? 54 : 74;
    var n = Math.max(4, Math.round(w / span));
    var step = w / n;
    var wire = 'M0,2';
    var bulbs = '';
    for (var i = 0; i < n; i++) {
      var x0 = i * step, xm = x0 + step / 2, x1 = x0 + step;
      wire += ' Q' + xm.toFixed(1) + ',16 ' + x1.toFixed(1) + ',2';
      var c = COLORS[i % COLORS.length];
      var delay = ((i * 0.37) % 2.4).toFixed(2);
      bulbs += '<g class="ny-bulb' + (reduced ? '' : ' on') + '" style="animation-delay:-' + delay + 's">' +
        '<circle cx="' + xm.toFixed(1) + '" cy="15" r="7" fill="' + c + '" opacity=".22"/>' +
        '<rect x="' + (xm - 1.6).toFixed(1) + '" y="7.4" width="3.2" height="2.6" rx=".6" fill="#3b3b3b"/>' +
        '<ellipse cx="' + xm.toFixed(1) + '" cy="14.2" rx="3.3" ry="4.6" fill="' + c + '"/>' +
        '<ellipse cx="' + (xm - 1).toFixed(1) + '" cy="12.6" rx="1" ry="1.5" fill="#fff" opacity=".6"/></g>';
    }
    var g = document.createElement('div');
    g.className = 'ny-garland';
    g.setAttribute('aria-hidden', 'true');
    g.innerHTML = '<svg viewBox="0 0 ' + w.toFixed(0) + ' 22" preserveAspectRatio="none"><path d="' + wire + '" stroke="#2c3a2c" stroke-width="1.4" fill="none"/>' + bulbs + '</svg>';
    header.appendChild(g);
  }

  /* ---------- сугроб внизу первого экрана ---------- */
  function addDrift(hero) {
    if (!hero || hero.querySelector('.ny-drift')) return;
    if (getComputedStyle(hero).position === 'static') hero.style.position = 'relative';
    var d = document.createElement('div');
    d.className = 'ny-drift';
    d.setAttribute('aria-hidden', 'true');
    d.innerHTML = '<svg viewBox="0 0 1200 64" preserveAspectRatio="none">' +
      '<defs><linearGradient id="nyDriftG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity=".95"/><stop offset="1" stop-color="#d7e2ee" stop-opacity=".9"/></linearGradient></defs>' +
      '<path d="M0,40 C90,18 170,30 250,34 C340,38 400,14 500,22 C600,30 660,44 760,32 C850,22 930,12 1020,26 C1090,36 1150,30 1200,22 L1200,64 L0,64 Z" fill="url(#nyDriftG)" opacity=".18"/>' +
      '<path d="M0,50 C110,34 200,44 300,46 C400,48 470,30 580,36 C690,42 760,54 870,46 C960,40 1060,34 1200,42 L1200,64 L0,64 Z" fill="url(#nyDriftG)"/>' +
      '</svg>';
    hero.appendChild(d);
  }

  /* ---------- поздравление ---------- */
  var FLAKE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="#cfe3ff" stroke-width="1.6" stroke-linecap="round">' +
    '<path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7"/><path d="M9.5 3.5 12 6l2.5-2.5M9.5 20.5 12 18l2.5 2.5"/></svg>';
  function addGreeting(anchor) {
    if (!anchor || document.querySelector('.ny-greet')) return;
    var g = document.createElement('div');
    g.className = 'ny-greet';
    var after = today >= '2027-01-01';
    g.innerHTML = FLAKE_SVG + '<span>' + (after ? 'С <b>Новым годом!</b>' : 'С <b>наступающим</b> Новым годом!') + '</span>';
    anchor.parentNode.insertBefore(g, anchor);
  }

  /* ---------- снег ---------- */
  function startSnow() {
    if (reduced) return;
    var cv = document.createElement('canvas');
    cv.id = 'nySnow';
    cv.setAttribute('aria-hidden', 'true');
    document.body.appendChild(cv);
    var ctx = cv.getContext('2d');
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var W = 0, H = 0, flakes = [];
    var sprite = document.createElement('canvas');
    sprite.width = sprite.height = 32;
    var sc = sprite.getContext('2d');
    var grd = sc.createRadialGradient(16, 16, 0, 16, 16, 16);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.45, 'rgba(255,255,255,.75)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    sc.fillStyle = grd;
    sc.fillRect(0, 0, 32, 32);

    function make(fresh) {
      var depth = Math.random();             // 0 — далеко, 1 — близко
      return {
        x: Math.random() * W,
        y: fresh ? Math.random() * H : -10 - Math.random() * 40,
        r: 1 + depth * depth * 3.2,
        vy: 18 + depth * 48,                  // px/с
        sway: 8 + Math.random() * 22,
        ph: Math.random() * Math.PI * 2,
        f: 0.3 + Math.random() * 0.7,
        a: 0.35 + depth * 0.6,
      };
    }
    function resize() {
      W = window.innerWidth; H = window.innerHeight;
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var target = Math.round(Math.min(150, Math.max(45, W * H / 9000)));
      while (flakes.length < target) flakes.push(make(true));
      flakes.length = target;
    }
    resize();
    window.addEventListener('resize', resize);

    var last = 0, running = true, t = 0, wind = 0;
    function frame(now) {
      if (!running) return;
      var dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
      last = now; t += dt;
      wind = Math.sin(t * 0.15) * 12;
      ctx.clearRect(0, 0, W, H);
      for (var i = 0; i < flakes.length; i++) {
        var p = flakes[i];
        p.y += p.vy * dt;
        p.x += (Math.sin(t * p.f + p.ph) * p.sway * 0.6 + wind) * dt;
        if (p.y > H + 10) { flakes[i] = make(false); continue; }
        if (p.x < -10) p.x = W + 10; else if (p.x > W + 10) p.x = -10;
        var s = p.r * 2.6;
        ctx.globalAlpha = p.a;
        ctx.drawImage(sprite, p.x - s / 2, p.y - s / 2, s, s);
      }
      ctx.globalAlpha = 1;
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { running = false; }
      else if (!running) { running = true; last = 0; requestAnimationFrame(frame); }
    });
  }

  /* ---------- сборка ---------- */
  function init() {
    var header = document.querySelector('header');
    if (header) {
      buildGarland(header);
      var rt;
      window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { buildGarland(header); }, 200); });
      addHat(header.querySelector('.brand'));
    }
    var seed = 7;
    // кнопки с overflow:hidden — шапка внутри; плашки и карточки — шапка сверху
    document.querySelectorAll('.nav-cta, .btn-solid, .btn-yellow, .submit-btn').forEach(function (el) {
      addCap(el, seed++, getComputedStyle(el).overflow === 'hidden');
    });
    document.querySelectorAll('.stat, .fact, .tile').forEach(function (el, i) {
      if (i % 2 === 0 || el.classList.contains('stat')) addCap(el, seed++, getComputedStyle(el).overflow === 'hidden');
    });
    var hero = document.querySelector('.hero');
    addDrift(hero);
    var anchor = document.querySelector('.pre .case-tag') || document.querySelector('.hero .case-tag') || document.querySelector('.hero .kicker') || document.querySelector('.hero h1') || document.querySelector('.room-fx .lr-foot .facts');
    addGreeting(anchor);
    startSnow();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
