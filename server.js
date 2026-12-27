const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');

const config = require('./src/config');
const Twitch = require('./src/twitch');
const { Pear } = require('./src/pear');
const { createCore } = require('./src/core');

const cfg = config.load();
const PORT = +process.env.PORT || cfg.options.port || 3000;
const persist = () => config.save(cfg);

// ---------- Piezas ----------
const wss = new WebSocketServer({ noServer: true });
const broadcast = msg => {
  const s = JSON.stringify(msg);
  wss.clients.forEach(c => c.readyState === 1 && c.send(s));
};
const twitch = new Twitch(cfg, persist);
const pear = new Pear(() => cfg.options.pearUrl);
const core = createCore({ cfg, pear, twitch, broadcast, dataDir: config.DIR });

twitch.on('message', m => core.handleChat(m));
twitch.on('status', s => console.log('Twitch:', s));

// ---------- Seguridad: solo este PC ----------
const hostOk = h => h === `localhost:${PORT}` || h === `127.0.0.1:${PORT}`;
const originOk = o => !o || o === `http://localhost:${PORT}` || o === `http://127.0.0.1:${PORT}`;

const app = express();
app.use((req, res, next) => {
  if (!hostOk(req.headers.host) || !originOk(req.headers.origin)) return res.status(403).send('Prohibido');
  next();
});
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- API del panel ----------
const publicConfig = () => {
  const o = cfg.options;
  return {
    channel: cfg.twitch.channel || cfg.twitch.login || '',
    options: {
      prefix: o.prefix, maxDuration: o.maxDuration, maxPerUser: o.maxPerUser, maxQueue: o.maxQueue,
      cooldown: o.cooldown, noRepeatMinutes: o.noRepeatMinutes, blacklist: o.blacklist, pearUrl: o.pearUrl
    }
  };
};

app.get('/api/status', (req, res) => {
  res.json({
    pear: core.pearOnline(),
    twitch: {
      status: twitch.status,
      login: cfg.twitch.login,
      channel: cfg.twitch.channel || cfg.twitch.login,
      pending: twitch.pending ? { userCode: twitch.pending.userCode, uri: twitch.pending.uri } : null
    },
    state: core.state,
    config: publicConfig(),
    port: PORT
  });
});

app.post('/api/twitch/login', async (req, res) => {
  try { res.json(await twitch.startLogin()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/twitch/logout', (req, res) => { twitch.logout(); res.json({ ok: true }); });

app.post('/api/config', (req, res) => {
  const b = req.body || {};
  const o = cfg.options;
  const num = (v, min, max, def) => { v = Math.round(+v); return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : def; };
  if (b.options) {
    const x = b.options;
    if (typeof x.prefix === 'string' && x.prefix.trim()) o.prefix = x.prefix.trim().slice(0, 3);
    o.maxDuration = num(x.maxDuration, 30, 7200, o.maxDuration);
    o.maxPerUser = num(x.maxPerUser, 1, 50, o.maxPerUser);
    o.maxQueue = num(x.maxQueue, 1, 500, o.maxQueue);
    o.cooldown = num(x.cooldown, 0, 600, o.cooldown);
    o.noRepeatMinutes = num(x.noRepeatMinutes, 0, 1440, o.noRepeatMinutes);
    if (Array.isArray(x.blacklist)) o.blacklist = x.blacklist.map(s => String(s).trim()).filter(Boolean).slice(0, 500);
    if (typeof x.pearUrl === 'string' && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(x.pearUrl.trim())) o.pearUrl = x.pearUrl.trim();
  }
  if (typeof b.channel === 'string') {
    const ch = b.channel.trim().toLowerCase().replace(/^#/, '');
    if (/^[a-z0-9_]{1,25}$/.test(ch) && ch !== cfg.twitch.channel) {
      cfg.twitch.channel = ch;
      persist();
      if (cfg.twitch.accessToken) twitch.connect();
    }
  }
  persist();
  res.json({ ok: true, config: publicConfig() });
});

app.post('/api/control', async (req, res) => {
  const { action, value, index } = req.body || {};
  res.json(await core.control(action, value, index));
});

// Para probar la búsqueda desde el panel
app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ results: [] });
  try {
    const { extractId } = require('./src/pear');
    const id = extractId(q);
    const results = await pear.search(id || q);
    if (req.query.raw) return res.json(pear.lastRaw);
    res.json({ results: results.slice(0, 8) });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// Diagnóstico: cómo se ve la cola de Pear (por si algo no coincide)
app.get('/api/pear/queue', async (req, res) => {
  try {
    const r = await pear.request('GET', '/api/v1/queue');
    if (req.query.raw) return res.json(r.json);
    res.json({ status: r.status, items: core.queueItems(r.json) });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// ---------- Servidor ----------
const server = http.createServer(app);
server.on('upgrade', (req, socket, head) => {
  if (!hostOk(req.headers.host) || !originOk(req.headers.origin)) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => {
    ws.send(JSON.stringify({ type: 'state', ...core.state }));
    wss.emit('connection', ws, req);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Song Request listo → abre el panel: http://localhost:${PORT}\n`);
  console.log(`  Overlays para OBS:`);
  console.log(`    Sonando ahora:  http://localhost:${PORT}/nowplaying.html`);
  console.log(`    Cola:           http://localhost:${PORT}/queue.html\n`);
  core.start();
  if (cfg.twitch.accessToken || cfg.twitch.refreshToken) twitch.connect();
});
