// Cola de pedidos, sincronización con Pear Desktop y comandos del chat (100% navegador)
(() => {
  const QKEY = 'sr-pear:queue';
  const fmt = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

  function createCore({ cfg, pear, twitch, broadcast, onLog }) {
    const state = { current: null, queue: [], volume: 50, paused: false };
    try { state.queue = JSON.parse(localStorage.getItem(QKEY) || 'null')?.queue || []; } catch {}

    let pearOnline = false, lastVideoId = null, insertedId = null;
    let inserting = false, ticking = false, n = 0;
    const cooldowns = new Map();
    const recent = new Map();
    const opt = () => cfg.options;
    const log = m => { if (onLog) onLog(m); };
    const say = m => { log('Bot: ' + m); twitch.say(m); };
    const save = () => { try { localStorage.setItem(QKEY, JSON.stringify({ queue: state.queue })); } catch {} };
    const sendState = () => broadcast({ type: 'state', ...state });

    async function syncPearQueue() {
      if (inserting || insertedId || !state.queue.length || !lastVideoId) return;
      inserting = true;
      const next = state.queue[0];
      try {
        const r = await pear.request('POST', '/api/v1/queue', { videoId: next.id, insertPosition: 'INSERT_AFTER_CURRENT_VIDEO' });
        if (r.status < 300) insertedId = next.id;
        else log('Pear cola respondió ' + r.status);
      } catch (e) { log('Pear: ' + e.message); }
      inserting = false;
    }

    function queueItems(json) {
      const arr = Array.isArray(json) ? json : (json && (json.items || (json.queue && json.queue.items))) || [];
      return arr.map((it, index) => {
        let id = null, selected = false;
        (function find(n) {
          if (!n || typeof n !== 'object' || id) return;
          if (n.playlistPanelVideoRenderer) { id = n.playlistPanelVideoRenderer.videoId; selected = !!n.playlistPanelVideoRenderer.selected; return; }
          for (const k of Object.keys(n)) find(n[k]);
        })(it);
        return { index, id, selected };
      });
    }

    async function removePlayed(videoId) {
      try {
        const r = await pear.request('GET', '/api/v1/queue');
        if (r.status !== 200) return;
        const items = queueItems(r.json);
        if (!items.length) return;
        const sel = items.find(x => x.selected);
        let cands = items.filter(x => x.id === videoId && !x.selected);
        if (sel) { cands = cands.filter(x => x.index < sel.index); cands = cands.slice(-1); }
        else cands = cands.slice(-1);
        for (const c of cands) await pear.request('DELETE', '/api/v1/queue/' + c.index);
      } catch (e) { log('Pear: ' + e.message); }
    }

    async function tick() {
      if (ticking) return;
      ticking = true;
      try {
        let r = null;
        try { r = await pear.request('GET', '/api/v1/song'); } catch {}
        const online = r !== null;
        if (online !== pearOnline) {
          pearOnline = online;
          log(online ? 'Pear Desktop conectado' : 'Pear Desktop desconectado');
          sendState();
        }
        const info = r && r.status === 200 ? r.json : null;
        if (!info || !info.videoId) {
          if (state.current) { state.current = null; lastVideoId = null; insertedId = null; sendState(); }
          return;
        }
        const id = info.videoId;
        if (id !== lastVideoId) {
          const prev = state.current;
          lastVideoId = id;
          const idx = state.queue.findIndex(s => s.id === id);
          if (idx >= 0) {
            state.current = state.queue.splice(idx, 1)[0];
            if (insertedId === id) insertedId = null;
          } else {
            insertedId = null;
            state.current = {
              id, title: info.title || '', artist: info.artist || '',
              thumb: info.imageSrc || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
              duration: info.songDuration || 0, requester: '', fromPlaylist: true
            };
          }
          state.paused = !!info.isPaused;
          if (prev && !prev.fromPlaylist && prev.id !== id) removePlayed(prev.id);
          if (!state.current.fromPlaylist) recent.set(state.current.id, Date.now());
          save();
          sendState();
        } else if (state.paused !== !!info.isPaused) {
          state.paused = !!info.isPaused;
          sendState();
        }
        broadcast({ type: 'progress', id, t: info.elapsedSeconds || 0, d: info.songDuration || 0 });
        if (n++ % 5 === 0) {
          try {
            const v = await pear.request('GET', '/api/v1/volume');
            const val = v.json && (v.json.state ?? v.json.volume);
            if (v.status === 200 && typeof val === 'number' && val !== state.volume) { state.volume = val; sendState(); }
          } catch {}
        }
        syncPearQueue();
      } finally {
        ticking = false;
      }
    }

    async function control(action, value, index) {
      try {
        if (action === 'skip') await pear.request('POST', '/api/v1/next');
        else if (action === 'pause') await pear.request('POST', '/api/v1/toggle-play');
        else if (action === 'volume') {
          state.volume = Math.max(0, Math.min(100, Math.round(+value || 0)));
          await pear.request('POST', '/api/v1/volume', { volume: state.volume });
          sendState();
        } else if (action === 'remove') {
          const s = state.queue[index];
          if (!s) return { ok: false, error: 'No existe' };
          if (s.id === insertedId) return { ok: false, error: 'Esa ya es la siguiente en sonar' };
          state.queue.splice(index, 1); save(); sendState();
        } else if (action === 'clear') {
          state.queue = insertedId ? state.queue.filter(s => s.id === insertedId) : [];
          save(); sendState();
        }
      } catch (e) { return { ok: false, error: e.message }; }
      return { ok: true };
    }

    async function requestSong(arg, user, login, isMod) {
      const o = opt();
      if (!arg) return say(`@${user} uso: ${o.prefix}sr <link de YouTube o nombre de la canción>`);
      if (!pearOnline) return say(`@${user} la app de YouTube Music no está abierta en el PC del streamer.`);
      if (state.queue.length >= o.maxQueue) return say(`@${user} la cola está llena.`);
      if (!isMod) {
        const mine = state.queue.filter(s => s.requester === user).length;
        if (mine >= o.maxPerUser) return say(`@${user} ya tienes ${o.maxPerUser} canciones en la cola.`);
        const wait = o.cooldown * 1000 - (Date.now() - (cooldowns.get(login) || 0));
        if (wait > 0) return say(`@${user} espera ${Math.ceil(wait / 1000)}s para pedir otra.`);
      }
      if (/[?&]list=|\/playlist/.test(arg) && !/[?&]v=|youtu\.be\//.test(arg)) {
        return say(`@${user} las playlists no se pueden pedir, manda el link de una canción.`);
      }
      let song = null;
      try {
        song = await pear.resolve(arg);
      } catch (e) {
        log('Error buscando "' + arg + '": ' + e.message);
        return say(`@${user} no pude buscar la canción (${e.message}).`);
      }
      if (!song) return say(`@${user} no encontré esa canción.`);
      if ((o.blacklist || []).includes(song.id)) return say(`@${user} esa canción no está permitida.`);
      if (!isMod && song.duration && song.duration > o.maxDuration) return say(`@${user} máximo ${fmt(o.maxDuration)} por canción.`);
      if ((state.current && state.current.id === song.id) || state.queue.some(s => s.id === song.id)) {
        return say(`@${user} esa canción ya está en la cola.`);
      }
      const mins = o.noRepeatMinutes || 0;
      if (!isMod && mins > 0) {
        const t = recent.get(song.id);
        if (t && Date.now() - t < mins * 60000) {
          return say(`@${user} esa canción ya sonó hace ${Math.max(1, Math.round((Date.now() - t) / 60000))} min, prueba con otra.`);
        }
      }
      cooldowns.set(login, Date.now());
      song.requester = user;
      state.queue.push(song);
      save();
      sendState();
      broadcast({ type: 'added', song, position: state.queue.length });
      syncPearQueue();
      const hasArtistPrefix = song.artist && song.title.toLowerCase().startsWith(song.artist.toLowerCase() + ' - ');
      const songLabel = (song.artist && !hasArtistPrefix) ? `${song.artist} - ${song.title}` : song.title;
      say(`✅ @${user} agregó "${songLabel}" — posición #${state.queue.length}`);
    }

    async function handleChat({ user, login, text, isMod }) {
      const o = opt();
      if (!text.startsWith(o.prefix)) return;
      log(`Chat @${user}: ${text}`);
      const restText = text.slice(o.prefix.length);
      if (o.prefix.length > 1 && /[a-z]/i.test(o.prefix) && (!restText || /^\s/.test(restText))) {
        return await requestSong(restText.trim(), user, login, isMod);
      }
      const [c, ...rest] = restText.trim().split(/\s+/);
      const cmd = (c || '').toLowerCase();
      const arg = rest.join(' ').trim();
      try {
        switch (cmd) {
          case 'sr': case 'pedir': case 'mb':
            return await requestSong(arg, user, login, isMod);
          case 'skip': case 'saltar':
            if (!isMod) return;
            if (!state.current) return say('No hay nada sonando.');
            say(`⏭️ Saltada: ${state.current.title}`);
            return void (await control('skip'));
          case 'cola': case 'queue': {
            if (!state.queue.length) return say(`La cola está vacía. Pide con ${o.prefix}sr`);
            const next = state.queue.slice(0, 3).map((s, i) => `${i + 1}. ${s.title} (@${s.requester})`).join(' | ');
            return say(`📜 Siguientes (${state.queue.length}): ${next}`);
          }
          case 'cancion': case 'song': {
            const c2 = state.current;
            if (!c2) return say('No hay nada sonando.');
            const by = c2.fromPlaylist ? (c2.artist || 'del streamer') : 'pedida por @' + c2.requester;
            return say(`🎵 ${c2.title} — ${by} — https://youtu.be/${c2.id}`);
          }
          case 'quitar': case 'remove': {
            let i = -1;
            state.queue.forEach((s, k) => { if (s.requester === user) i = k; });
            if (i < 0) return say(`@${user} no tienes canciones en la cola.`);
            const title = state.queue[i].title;
            const res = await control('remove', 0, i);
            return say(res.ok ? `🗑️ @${user} quitó "${title}"` : `@${user} ${res.error}.`);
          }
          case 'volumen': case 'volume':
            if (!isMod) return;
            if (arg === '') return say(`🔊 Volumen: ${state.volume}`);
            await control('volume', arg);
            return say(`🔊 Volumen: ${state.volume}`);
          case 'pausa': case 'pause':
            if (!isMod) return;
            await control('pause');
            return say('⏯️ Listo');
          default:
            log('Comando no reconocido: ' + cmd);
        }
      } catch (e) {
        console.error(e);
        say(`@${user} ocurrió un error, intenta de nuevo.`);
      }
    }

    return {
      state,
      start() { setInterval(tick, 1000); tick(); },
      control,
      handleChat,
      requestSong,
      pearOnline: () => pearOnline
    };
  }

  window.createSongRequestCore = createCore;
})();
