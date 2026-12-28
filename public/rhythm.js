// Utilidades compartidas: conexión con el bot, colores por URL, modo demo y efectos
const Rhythm = (() => {
  const params = new URLSearchParams(location.search);
  if (params.get('theme')) document.body.dataset.theme = params.get('theme');
  ['ink', 'c1', 'c2', 'c3', 'c4'].forEach(k => {
    const v = params.get(k);
    if (v && /^[0-9a-f]{3,8}$/i.test(v)) document.documentElement.style.setProperty('--' + k, '#' + v);
  });

  const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  function svgCover(a, b) {
    const s = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + a + '"/><stop offset="1" stop-color="' + b + '"/></linearGradient></defs><rect width="240" height="240" fill="url(#g)"/><text x="120" y="160" font-size="130" text-anchor="middle" fill="white">♪</text></svg>';
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(s);
  }

  const DEMOS = [
    { id: 'd1', title: 'Candy Pop Parade', artist: 'DJ Sakura & Los Probadores del Ritmo Eterno feat. Mochi y Kiri', fromPlaylist: true, requester: '', duration: 150, thumb: svgCover('#ff7ac8', '#7a4bff') },
    { id: 'd2', title: 'Cielo de neón (Extended Mix)', artist: 'Nova', requester: 'Ana', duration: 200, thumb: svgCover('#3de0ff', '#2f8cff') },
    { id: 'd3', title: 'Una canción con un título larguísimo para probar el desplazamiento del texto', artist: 'Los Probadores del Ritmo Eterno feat. Mochi y Kiri', requester: 'Beto', duration: 180, thumb: svgCover('#ffd84a', '#ff5c7a') },
    { id: 'd4', title: 'Starlight Run', artist: 'Kiri', requester: 'Camila', duration: 170, thumb: svgCover('#37e6b0', '#2f8cff') },
    { id: 'd5', title: 'Dulce Ritmo', artist: 'Mochi', requester: 'Dani', duration: 190, thumb: svgCover('#ffb02e', '#ff5c7a') }
  ];

  const demoMode = params.has('demo');

  function start(h) {
    if (demoMode) runDemo(h); else connect(h);
  }

  function showHint(msg, autoHideMs) {
    let el = document.getElementById('sr-hint');
    if (!el) {
      el = document.createElement('div');
      el.id = 'sr-hint';
      el.style.cssText = 'position:fixed;left:12px;top:12px;z-index:9999;background:rgba(20,18,31,.88);color:#f2f0ff;border:1px solid rgba(255,79,163,.6);border-radius:10px;padding:8px 12px;font:600 13px/1.35 system-ui,Segoe UI,sans-serif;pointer-events:none;transition:opacity .4s';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(el._t);
    if (autoHideMs) el._t = setTimeout(() => { el.style.opacity = '0'; }, autoHideMs);
  }

  function connect(h) {
    const dispatch = m => {
      if (!m) return;
      if (m.type === 'state' && m.current) showHint('', 1);
      if (m.type === 'state' && h.state) h.state(m);
      else if (m.type === 'progress' && h.progress) h.progress(m);
      else if (m.type === 'added' && h.added) h.added(m);
    };
    let hasState = false;
    try {
      const saved = JSON.parse(localStorage.getItem('sr-pear:state') || 'null');
      if (saved) { hasState = !!saved.current; setTimeout(() => dispatch(saved), 50); }
    } catch {}
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel('sr-pear');
      ch.onmessage = e => dispatch(e.data);
    }
    window.addEventListener('storage', e => {
      if (e.key === 'sr-pear:state' && e.newValue) {
        try { dispatch(JSON.parse(e.newValue)); } catch {}
      }
    });
    const room = params.get('room') || (() => { try { return localStorage.getItem('sr-pear:room'); } catch { return ''; } })();
    if (room) {
      const startRelay = () => window.SrSync && window.SrSync.createRelay({
        room,
        onMessage: dispatch,
        onStatus: s => {
          if (s === 'connected' && !hasState) showHint('🟢 Conectado (sala ' + room + ') · Esperando canción…', 4500);
          else if (s === 'error' || s === 'disconnected') showHint('🔴 Reconectando sincronización OBS…', 0);
        }
      });
      if (window.SrSync) startRelay();
      else {
        const s = document.createElement('script');
        s.src = 'app-sync.js';
        s.onload = startRelay;
        document.head.appendChild(s);
      }
    } else if (!hasState) {
      showHint('⚠ Falta ?room=... en la URL (copia el enlace desde "Usar este overlay")', 0);
    }
  }

  function runDemo(h) {
    let i = +params.get('start') || 0, t = 0;
    const play = () => {
      const c = DEMOS[i % DEMOS.length]; t = 0;
      h.state && h.state({ type: 'state', current: c, paused: false, queue: DEMOS.filter(d => !d.fromPlaylist && d.id !== c.id) });
    };
    setTimeout(play, 400);
    setInterval(() => {
      t += 1; const c = DEMOS[i % DEMOS.length];
      h.progress && h.progress({ type: 'progress', id: c.id, t, d: c.duration });
      if (t >= 25) { i++; play(); }
    }, 1000);
    if (h.added) {
      const fire = () => { const s = DEMOS[1 + Math.floor(Math.random() * 4)]; h.added({ type: 'added', song: s, position: 1 + Math.floor(Math.random() * 4) }); };
      setTimeout(fire, 1500); setInterval(fire, 9000);
    }
    if (params.has('paused')) setTimeout(() => h.state && h.state({ type: 'state', current: DEMOS[1], paused: true, queue: [] }), 800);
  }

  // Texto largo -> se desplaza dentro de su caja
  function marquee(span) {
    span.classList.remove('scroll');
    const over = span.scrollWidth - span.parentElement.clientWidth + 6;
    if (over > 4) { span.style.setProperty('--shift', -(over + 10) + 'px'); span.classList.add('scroll'); }
  }

  // "PEDIDA POR [Ana]"  o el artista si es música del streamer (se desplaza si es muy largo)
  function byLine(el, c) {
    el.textContent = '';
    const inner = document.createElement('span'); inner.className = 'mq';
    if (c.fromPlaylist) inner.textContent = c.artist || 'De la playlist';
    else {
      const p = document.createElement('span'); p.className = 'pill'; p.textContent = 'PEDIDA POR';
      inner.append(p, document.createTextNode(c.requester || ''));
    }
    el.appendChild(inner);
    requestAnimationFrame(() => marquee(inner));
  }

  const WORDS = ['NEW TRACK!', 'PERFECT!', 'GREAT!', 'COMBO!'];
  function burst(el) {
    el.textContent = WORDS[Math.floor(Math.random() * WORDS.length)];
    el.classList.remove('go'); void el.offsetWidth; el.classList.add('go');
  }

  // Notitas y estrellas flotantes. o = { x:[min,max], y:[min,max], active:()=>bool, every:ms }
  function floaty(container, o) {
    const G = ['♪', '♫', '★', '♥'], C = ['--c1', '--c3', '--c4'];
    setInterval(() => {
      if (!o.active()) return;
      const p = document.createElement('div'); p.className = 'fxp';
      p.textContent = G[Math.floor(Math.random() * G.length)];
      p.style.color = 'var(' + C[Math.floor(Math.random() * C.length)] + ')';
      p.style.left = (o.x[0] + Math.random() * (o.x[1] - o.x[0])) + 'px';
      p.style.top = (o.y[0] + Math.random() * (o.y[1] - o.y[0])) + 'px';
      p.style.fontSize = (18 + Math.random() * 14) + 'px';
      p.style.setProperty('--rot', (Math.random() * 60 - 30) + 'deg');
      container.appendChild(p);
      p.addEventListener('animationend', () => p.remove());
    }, o.every || 650);
  }

  return { params, fmt, start, marquee, byLine, burst, floaty, demoMode };
})();
