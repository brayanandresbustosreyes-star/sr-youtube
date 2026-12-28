// Utilidades del estilo "cristal": conexión, colores de la portada, relleno automático y modo demo
const Glass = (() => {
  const params = new URLSearchParams(location.search);
  const THEMES = { neon: '00c8ff', sunny: 'ffb02e', mint: '37e6b0' };
  const forced = (() => {
    const a = params.get('accent');
    if (a && /^[0-9a-f]{3,8}$/i.test(a)) return '#' + a;
    return THEMES[params.get('theme')] ? '#' + THEMES[params.get('theme')] : null;
  })();
  const $$ = s => document.querySelectorAll(s);
  const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  // ---------- colores ----------
  function rgbToHsl(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2; let h = 0, s = 0;
    if (mx !== mn) {
      const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60;
    }
    return [h, s, l];
  }
  function hexToRgb(h) { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map(c => c + c).join(''); return [0, 2, 4].map(i => parseInt(h.substr(i, 2), 16) / 255); }
  const hsl = (h, s, l) => `hsl(${Math.round(((h % 360) + 360) % 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
  function derive(r, g, b, exact) {
    const [h, s0] = rgbToHsl(r, g, b), s = Math.min(.95, Math.max(.55, s0)), t = Math.max(.25, Math.min(.6, s0 * .7));
    return {
      '--accent': exact ? forced : hsl(h, s, .64), '--accent2': hsl(h + 45, s, .66),
      '--tint': hsl(h, t, .15), '--tintm': hsl(h, t, .27), '--tintd': hsl(h, t * .8, .08), '--ttl': hsl(h, .75, .9)
    };
  }
  function sample(src) {
    return new Promise(res => {
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const c = document.createElement('canvas'); c.width = c.height = 32;
          const x = c.getContext('2d'); x.drawImage(img, 0, 0, 32, 32);
          const d = x.getImageData(0, 0, 32, 32).data; let R = 0, G = 0, B = 0, W = 0;
          for (let i = 0; i < d.length; i += 4) {
            const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255, [, s, l] = rgbToHsl(r, g, b);
            const w = s * s * (1 - Math.abs(l - .5) * 1.6) + .02; R += r * w; G += g * w; B += b * w; W += w;
          }
          res(W ? [R / W, G / W, B / W] : null);
        } catch { res(null); }   // la imagen no permite leer sus colores
      };
      img.onerror = () => res(null); img.src = src;
    });
  }
  const KEYS = ['--accent', '--accent2', '--tint', '--tintm', '--tintd', '--ttl'];
  async function setCover(src) {
    document.body.style.setProperty('--cover', src ? 'url("' + src + '")' : 'none');
    let v = null;
    if (forced) { const [r, g, b] = hexToRgb(forced); v = derive(r, g, b, true); }
    else if (src) { const px = await sample(src); if (px) v = derive(...px); }
    const st = document.documentElement.style;
    KEYS.forEach(k => (v ? st.setProperty(k, v[k]) : st.removeProperty(k)));
  }

  // ---------- texto ----------
  function marquee(span) {
    span.classList.remove('scroll');
    const box = span.parentElement, over = span.scrollWidth - box.clientWidth + 6;
    if (over > 4) { span.style.setProperty('--shift', -(over + 10) + 'px'); span.classList.add('scroll'); }
  }
  const setText = (sel, t) => $$(sel).forEach(e => { e.textContent = t; if (e.classList.contains('mq')) requestAnimationFrame(() => marquee(e)); });

  // ---------- relleno automático ([data-f]) ----------
  function fillSong(c) {
    $$('[data-f="cover"]').forEach(i => (i.src = c.thumb || ''));
    setText('[data-f="title"]', c.title || '');
    setText('[data-f="artist"]', c.artist || '');
    const req = c.fromPlaylist ? '' : 'Pedida por ' + (c.requester || '');
    setText('[data-f="req"]', req);
    setText('[data-f="sub"]', [c.artist, req].filter(Boolean).join(' · '));
    setText('[data-f="dur"]', fmt(c.duration || 0)); setText('[data-f="cur"]', '0:00');
    $$('[data-f="bar"]').forEach(b => { b.style.transition = 'none'; b.style.width = '0%'; void b.offsetWidth; b.style.transition = ''; });
    setRing(0, true);
  }
  function setRing(p, instant) {
    $$('[data-f="ring"]').forEach(r => {
      const C = 2 * Math.PI * (+r.getAttribute('r'));
      r.style.strokeDasharray = C; if (instant) r.style.transition = 'none';
      r.style.strokeDashoffset = C * (1 - p / 100); if (instant) { void r.getBoundingClientRect(); r.style.transition = ''; }
    });
  }
  function fillProgress(t, d) {
    const p = d ? Math.min(100, t / d * 100) : 0;
    $$('[data-f="bar"]').forEach(b => (b.style.width = p + '%'));
    setRing(p);
    setText('[data-f="cur"]', fmt(t)); if (d) setText('[data-f="dur"]', fmt(d));
  }

  // Siguiente canción de la cola: [data-f="nexttitle"] y [data-f="nextartist"]
  function fillNext(queue) {
    const n = (queue || [])[0];
    setText('[data-f="nexttitle"]', n ? n.title : 'sin pedidos');
    setText('[data-f="nextartist"]', n ? (n.artist || '@' + n.requester) : '');
  }

  // ---------- ejecución ----------
  function run(o) {
    const root = document.querySelector(o.root || '.enter');
    let currentId = null, token = 0;
    start({
      async state(m) {
        document.body.classList.toggle('paused', !!m.paused);
        fillNext(m.queue);
        $$('[data-f="playicon"]').forEach(e => (e.textContent = m.paused ? '❚❚' : '▶'));
        o.onPause && o.onPause(!!m.paused);
        const c = m.current;
        if (!c) { root.classList.add('out'); currentId = null; return; }
        if (c.id !== currentId) {
          currentId = c.id; const my = ++token;
          await setCover(c.thumb);
          if (my !== token) return;
          fillSong(c); o.onSong && o.onSong(c);
          root.classList.remove('out');
        }
      },
      progress(m) { if (m.id === currentId && m.d) { fillProgress(m.t, m.d); o.onProgress && o.onProgress(m.t, m.d); } }
    });
  }

  // ---------- conexión y demo ----------
  const demoMode = params.has('demo');
  function art(a, b, kind) {
    const shapes = {
      sun: '<circle cx="120" cy="105" r="52" fill="#ffd36e"/><g fill="' + b + '" opacity=".55"><rect y="150" width="240" height="6"/><rect y="168" width="240" height="8"/><rect y="190" width="240" height="10"/></g>',
      moon: '<circle cx="120" cy="90" r="36" fill="#eaf6ff"/><path d="M0 170 Q60 140 120 170 T240 170 V240 H0Z" fill="#082b4a" opacity=".6"/>',
      flower: '<g fill="#fff" opacity=".9"><circle cx="120" cy="86" r="26"/><circle cx="148" cy="116" r="26"/><circle cx="92" cy="116" r="26"/><circle cx="120" cy="140" r="26"/></g><circle cx="120" cy="115" r="16" fill="#ffd36e"/>',
      face: '<circle cx="120" cy="100" r="46" fill="#f2c7a8" opacity=".9"/><path d="M60 240 Q120 120 180 240Z" fill="#12060a" opacity=".8"/><rect x="80" y="92" width="80" height="10" fill="#12060a" opacity=".7"/>',
      leaf: '<path d="M120 40 Q200 110 120 200 Q40 110 120 40Z" fill="#e6ff9a" opacity=".85"/><path d="M120 60 V200" stroke="' + a + '" stroke-width="4"/>'
    };
    const s = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + a + '"/><stop offset="1" stop-color="' + b + '"/></linearGradient></defs><rect width="240" height="240" fill="url(#g)"/>' + shapes[kind] + '</svg>';
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(s);
  }
  const DEMOS = [
    { id: 'g1', title: 'Midnight Drive', artist: 'Neon Skyline', fromPlaylist: true, requester: '', duration: 229, thumb: art('#ff6a3d', '#5b1fa8', 'sun') },
    { id: 'g2', title: 'Blue Hour', artist: 'Harbor Lights', requester: 'Ana', duration: 247, thumb: art('#3aa0d8', '#0d3b66', 'moon') },
    { id: 'g3', title: 'Lime Light', artist: 'Juniper', requester: 'Beto', duration: 193, thumb: art('#a8d63c', '#2d6a1f', 'leaf') },
    { id: 'g4', title: 'Soft Static (extended club mix con un título muy largo)', artist: 'Velvet Hours', requester: 'Camila', duration: 214, thumb: art('#ff9ec3', '#c23c82', 'flower') },
    { id: 'g5', title: 'gods', artist: 'League of Legends, NewJeans', requester: 'Dani', duration: 220, thumb: art('#e0485f', '#2a0a12', 'face') }
  ];
  function start(h) { demoMode ? runDemo(h) : connect(h); }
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
    let i = +params.get('start') || 0, t = +params.get('at') || 0;
    const play = () => { const c = DEMOS[i % DEMOS.length]; h.state({ type: 'state', current: c, paused: false, queue: DEMOS.filter(d => !d.fromPlaylist && d.id !== c.id).slice(0, 2) }); };
    setTimeout(play, 300);
    setInterval(() => {
      t += 1; const c = DEMOS[i % DEMOS.length]; h.progress({ type: 'progress', id: c.id, t: t + 20, d: c.duration });
      if (t >= 25) { t = 0; i++; play(); }
    }, 1000);
    if (params.has('paused')) setTimeout(() => h.state({ type: 'state', current: DEMOS[i % DEMOS.length], paused: true, queue: [] }), 900);
  }
  return { params, fmt, run, setCover, marquee, forced };
})();
