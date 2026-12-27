// Login de Twitch (Device Code Flow, sin servidor de callback) + chat por IRC/WebSocket
const { EventEmitter } = require('events');
const WebSocket = require('ws');

const ID = process.env.TWITCH_ID_URL || 'https://id.twitch.tv/oauth2';
const IRC = process.env.TWITCH_IRC_URL || 'wss://irc-ws.chat.twitch.tv:443';
const SCOPES = 'chat:read chat:edit';

class Twitch extends EventEmitter {
  constructor(cfg, persist) {
    super();
    this.cfg = cfg;
    this.persist = persist;
    this.ws = null;
    this.status = 'disconnected'; // disconnected | connecting | connected | needs_login
    this.pending = null;
    this.pollTimer = null;
    this.retryTimer = null;
    this.want = false;
    this.authRetried = false;
    this.channel = '';
    this.outbox = [];
    this.sending = false;
  }

  get t() { return this.cfg.twitch; }

  setStatus(s) {
    if (this.status !== s) { this.status = s; this.emit('status', s); }
  }

  // ---------- Login ----------
  async startLogin() {
    const r = await fetch(`${ID}/device`, {
      method: 'POST',
      body: new URLSearchParams({ client_id: this.t.clientId, scopes: SCOPES })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.device_code) throw new Error(j.message || 'Twitch rechazó el inicio de sesión');
    this.pending = {
      deviceCode: j.device_code,
      userCode: j.user_code,
      uri: j.verification_uri,
      expires: Date.now() + (j.expires_in || 1800) * 1000,
      interval: (j.interval || 5) * 1000
    };
    this._poll();
    return { userCode: this.pending.userCode, uri: this.pending.uri };
  }

  _poll() {
    clearTimeout(this.pollTimer);
    const p = this.pending;
    if (!p) return;
    if (Date.now() > p.expires) { this.pending = null; return; }
    this.pollTimer = setTimeout(async () => {
      try {
        const r = await fetch(`${ID}/token`, {
          method: 'POST',
          body: new URLSearchParams({
            client_id: this.t.clientId, scopes: SCOPES, device_code: p.deviceCode,
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
          })
        });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.access_token) {
          this.pending = null;
          this.t.accessToken = j.access_token;
          this.t.refreshToken = j.refresh_token || '';
          this.t.expiresAt = Date.now() + (j.expires_in || 14400) * 1000;
          this.t.login = '';
          this.authRetried = false;
          this.persist();
          await this.connect();
          return;
        }
        const msg = String(j.message || '');
        if (msg && msg !== 'authorization_pending' && msg !== 'slow_down') {
          this.pending = null; // rechazado o vencido
          return;
        }
      } catch {}
      this._poll();
    }, p.interval);
  }

  async validate() {
    try {
      const r = await fetch(`${ID}/validate`, { headers: { Authorization: `OAuth ${this.t.accessToken}` } });
      if (r.ok) {
        const j = await r.json();
        this.t.login = j.login;
        if (!this.t.channel) this.t.channel = j.login;
        this.persist();
      }
    } catch {}
  }

  async ensureToken(force = false) {
    const t = this.t;
    if (!t.accessToken && !t.refreshToken) return false;
    if (!force && t.accessToken && Date.now() < t.expiresAt - 300000) return true;
    if (!t.refreshToken) return !!t.accessToken && Date.now() < t.expiresAt;
    try {
      const r = await fetch(`${ID}/token`, {
        method: 'POST',
        body: new URLSearchParams({ client_id: t.clientId, grant_type: 'refresh_token', refresh_token: t.refreshToken })
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.access_token) {
        t.accessToken = j.access_token;
        t.refreshToken = j.refresh_token || t.refreshToken;
        t.expiresAt = Date.now() + (j.expires_in || 14400) * 1000;
        this.persist();
        return true;
      }
      if (r.status === 400 || r.status === 401) { t.accessToken = ''; t.refreshToken = ''; this.persist(); }
      return false;
    } catch {
      return !!t.accessToken && Date.now() < t.expiresAt; // sin internet: reintenta luego
    }
  }

  // ---------- Chat ----------
  async connect() {
    this.want = true;
    clearTimeout(this.retryTimer);
    if (!(await this.ensureToken())) { this.setStatus('needs_login'); return; }
    if (!this.t.login) await this.validate();
    const channel = String(this.t.channel || this.t.login || '').toLowerCase().replace(/^#/, '');
    if (!channel || !this.t.login) { this.setStatus('needs_login'); return; }
    this.channel = channel;
    this._open();
  }

  _open() {
    if (this.ws) { const old = this.ws; this.ws = null; try { old.close(); } catch {} }
    this.setStatus('connecting');
    const ws = new WebSocket(IRC);
    this.ws = ws;
    ws.on('open', () => {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send(`PASS oauth:${this.t.accessToken}`);
      ws.send(`NICK ${this.t.login}`);
    });
    ws.on('message', data => {
      String(data).split('\r\n').filter(Boolean).forEach(l => this._line(ws, l));
    });
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.setStatus('disconnected');
      if (this.want) this.retryTimer = setTimeout(() => this.connect(), 5000);
    });
    ws.on('error', () => {});
  }

  _line(ws, line) {
    let rest = line;
    const tags = {};
    if (rest[0] === '@') {
      const i = rest.indexOf(' ');
      rest.slice(1, i).split(';').forEach(kv => { const [k, v] = kv.split('='); tags[k] = v || ''; });
      rest = rest.slice(i + 1);
    }
    let prefix = '';
    if (rest[0] === ':') {
      const i = rest.indexOf(' ');
      prefix = rest.slice(1, i);
      rest = rest.slice(i + 1);
    }
    const sp = rest.indexOf(' ');
    const cmd = sp < 0 ? rest : rest.slice(0, sp);
    const params = sp < 0 ? '' : rest.slice(sp + 1);

    if (cmd === 'PING') return ws.send('PONG :tmi.twitch.tv');
    if (cmd === '001') {
      ws.send(`JOIN #${this.channel}`);
      this.authRetried = false;
      this.setStatus('connected');
      return;
    }
    if (cmd === 'RECONNECT') return ws.close();
    if (cmd === 'NOTICE' && /authentication failed|improperly formatted auth/i.test(params)) {
      this.want = false;
      try { ws.close(); } catch {}
      if (this.authRetried) { this.setStatus('needs_login'); return; }
      this.authRetried = true;
      this.ensureToken(true).then(ok => (ok ? this.connect() : this.setStatus('needs_login')));
      return;
    }
    if (cmd === 'PRIVMSG') {
      const m = params.match(/^#(\S+) :([\s\S]*)$/);
      if (!m) return;
      const login = prefix.split('!')[0];
      const badges = tags.badges || '';
      this.emit('message', {
        login,
        user: tags['display-name'] || login,
        text: m[2],
        isMod: tags.mod === '1' || /(^|,)(broadcaster|moderator)\//.test(badges)
      });
    }
  }

  // Envío con límite de velocidad
  say(text) {
    this.outbox.push(String(text).replace(/[\r\n]+/g, ' ').slice(0, 450));
    if (!this.sending) this._drain();
  }
  _drain() {
    const msg = this.outbox.shift();
    if (!msg) { this.sending = false; return; }
    this.sending = true;
    if (this.ws && this.ws.readyState === 1 && this.status === 'connected') {
      this.ws.send(`PRIVMSG #${this.channel} :${msg}`);
    }
    setTimeout(() => this._drain(), 1200);
  }

  disconnect() {
    this.want = false;
    clearTimeout(this.retryTimer);
    if (this.ws) { const w = this.ws; this.ws = null; try { w.close(); } catch {} }
    this.setStatus('disconnected');
  }

  logout() {
    this.disconnect();
    this.pending = null;
    clearTimeout(this.pollTimer);
    Object.assign(this.t, { login: '', accessToken: '', refreshToken: '', expiresAt: 0 });
    this.persist();
    this.setStatus('needs_login');
  }
}

module.exports = Twitch;
