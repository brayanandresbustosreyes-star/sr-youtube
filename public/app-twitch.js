// Cliente de Twitch en el navegador: OAuth Implicit Flow / Token + Chat por IRC/WebSocket
(() => {
  const IRC_URL = 'wss://irc-ws.chat.twitch.tv:443';
  const SCOPES = 'chat:read chat:edit';

  class TwitchClient {
    constructor(cfg, persist) {
      this.cfg = cfg;
      this.persist = persist;
      this.ws = null;
      this.status = 'disconnected'; // disconnected | connecting | connected | needs_login
      this.retryTimer = null;
      this.want = false;
      this.channel = '';
      this.outbox = [];
      this.sending = false;
      this.listeners = { message: [], status: [] };
    }

    get t() { return this.cfg.twitch; }

    on(ev, fn) {
      if (this.listeners[ev]) this.listeners[ev].push(fn);
    }

    emit(ev, data) {
      (this.listeners[ev] || []).forEach(fn => { try { fn(data); } catch (e) { console.error(e); } });
    }

    setStatus(s) {
      if (this.status !== s) {
        this.status = s;
        this.emit('status', s);
      }
    }

    getAuthorizeUrl() {
      const redirectUri = location.href.split('#')[0].split('?')[0];
      const u = new URL('https://id.twitch.tv/oauth2/authorize');
      u.searchParams.set('client_id', this.t.clientId);
      u.searchParams.set('redirect_uri', redirectUri);
      u.searchParams.set('response_type', 'token');
      u.searchParams.set('scope', SCOPES);
      return u.toString();
    }

    async handleRedirectHash() {
      if (!location.hash || !location.hash.includes('access_token=')) return false;
      const params = new URLSearchParams(location.hash.slice(1));
      const token = params.get('access_token');
      history.replaceState(null, '', location.pathname + location.search);
      if (!token) return false;
      return this.loginWithToken(token);
    }

    async loginWithToken(rawToken) {
      const token = String(rawToken || '').trim().replace(/^oauth:/i, '');
      if (!token) throw new Error('Token vacío');
      const info = await this.validate(token);
      if (!info) throw new Error('Token inválido o vencido');
      if (Array.isArray(info.scopes) && !info.scopes.includes('chat:read')) {
        throw new Error('El token no tiene permiso chat:read (tiene: ' + (info.scopes.join(', ') || 'ninguno') + ')');
      }
      this.t.accessToken = token;
      this.t.login = info.login;
      if (!this.t.channel) this.t.channel = info.login;
      this.t.expiresAt = info.expiresIn ? Date.now() + info.expiresIn * 1000 : 0;
      this.persist();
      await this.connect();
      return info;
    }

    async validate(token = this.t.accessToken) {
      if (!token) return null;
      try {
        const r = await fetch('https://id.twitch.tv/oauth2/validate', {
          headers: { Authorization: `OAuth ${token}` }
        });
        if (!r.ok) return null;
        const j = await r.json();
        return { login: j.login, expiresIn: j.expires_in || 0, scopes: j.scopes || [] };
      } catch {
        return null;
      }
    }

    async connect() {
      this.want = true;
      clearTimeout(this.retryTimer);
      if (!this.t.accessToken) { this.setStatus('needs_login'); return; }
      if (!this.t.login) {
        const info = await this.validate();
        if (!info) {
          this.t.accessToken = '';
          this.persist();
          this.setStatus('needs_login');
          return;
        }
        this.t.login = info.login;
        if (!this.t.channel) this.t.channel = info.login;
        this.persist();
      }
      const channel = String(this.t.channel || this.t.login || '').toLowerCase().replace(/^#/, '');
      if (!channel || !this.t.login) { this.setStatus('needs_login'); return; }
      this.channel = channel;
      this._open();
    }

    _open() {
      if (this.ws) { const old = this.ws; this.ws = null; try { old.close(); } catch {} }
      this.setStatus('connecting');
      const ws = new WebSocket(IRC_URL);
      this.ws = ws;
      let authed = false;
      ws.onopen = () => {
        ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
        ws.send(`PASS oauth:${this.t.accessToken}`);
        ws.send(`NICK ${this.t.login}`);
      };
      ws.onmessage = ev => {
        String(ev.data).split('\r\n').filter(Boolean).forEach(l => {
          if (l.includes(' 001 ')) authed = true;
          this._line(ws, l);
        });
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        if (!authed) {
          this.want = false;
          this.setStatus('needs_login');
          return;
        }
        this.setStatus('disconnected');
        if (this.want) this.retryTimer = setTimeout(() => this.connect(), 5000);
      };
      ws.onerror = () => {};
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
        this.setStatus('connected');
        return;
      }
      if (cmd === 'RECONNECT') return ws.close();
      if (cmd === 'NOTICE' && /authentication failed|improperly formatted auth/i.test(params)) {
        this.want = false;
        try { ws.close(); } catch {}
        this.t.accessToken = '';
        this.t.login = '';
        this.persist();
        this.setStatus('needs_login');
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
      Object.assign(this.t, { login: '', accessToken: '', expiresAt: 0 });
      this.persist();
      this.setStatus('needs_login');
    }
  }

  window.TwitchClient = TwitchClient;
})();
