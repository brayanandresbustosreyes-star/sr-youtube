// Cola de pedidos, reproducción en YouTube y comandos del chat (100% navegador)
(() => {
  const QKEY = 'sr-pear:queue';
  const fmt = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

  function createCore({ cfg, yt, player, twitch, broadcast, onLog }) {
    const state = { current: null, queue: [], volume: 50, paused: false };
    try { state.queue = JSON.parse(localStorage.getItem(QKEY) || 'null')?.queue || []; } catch {}

    const cooldowns = new Map();
    const recent = new Map();
    const opt = () => cfg.options;
    const log = m => { if (onLog) onLog(m); };
    const say = m => { log('Bot: ' + m); twitch.say(m); };
    const save = () => { try { localStorage.setItem(QKEY, JSON.stringify({ queue: state.queue })); } catch {} };
    const sendState = () => broadcast({ type: 'state', ...state });

    function playNext() {
      if (!state.queue.length) {
        state.current = null;
        state.paused = false;
        player.stop();
        save();
        sendState();
        return;
      }
      const next = state.queue.shift();
      state.current = next;
      state.paused = false;
      recent.set(next.id, Date.now());
      player.loadAndPlay(next.id);
      save();
      sendState();
    }

    function tick() {
      if (!state.current) return;
      const snap = player.getSnapshot();
      if (!snap.ready) return;

      let changed = false;
      if (snap.videoId === state.current.id) {
        if (snap.title && (!state.current.title || state.current.title.startsWith('YouTube ('))) {
          state.current.title = snap.title;
          changed = true;
        }
        if (snap.artist && !state.current.artist) {
          state.current.artist = snap.artist;
          changed = true;
        }
        if (snap.duration && !state.current.duration) {
          state.current.duration = Math.round(snap.duration);
          changed = true;
        }
      }
      if (state.paused !== snap.paused) {
        state.paused = snap.paused;
        changed = true;
      }
      if (changed) sendState();

      broadcast({
        type: 'progress',
        id: state.current.id,
        t: snap.elapsed || 0,
        d: snap.duration || state.current.duration || 0
      });
    }

    async function control(action, value, index) {
      if (action === 'skip') {
        playNext();
      } else if (action === 'pause') {
        if (!state.current) return { ok: false, error: 'No hay nada sonando' };
        state.paused = player.togglePause();
        sendState();
      } else if (action === 'volume') {
        state.volume = Math.max(0, Math.min(100, Math.round(+value || 0)));
        player.setVolume(state.volume);
        sendState();
      } else if (action === 'remove') {
        const s = state.queue[index];
        if (!s) return { ok: false, error: 'No existe' };
        state.queue.splice(index, 1);
        save();
        sendState();
      } else if (action === 'clear') {
        state.queue = [];
        save();
        sendState();
      }
      return { ok: true };
    }

    async function requestSong(arg, user, login, isMod) {
      const o = opt();
      if (!arg) return say(`@${user} uso: ${o.prefix}sr <link de YouTube o nombre de la canción>`);
      if (state.queue.length >= o.maxQueue) return say(`@${user} la cola está llena.`);
      if (!isMod) {
        const mine = state.queue.filter(s => s.requester === user).length;
        if (mine >= o.maxPerUser) return say(`@${user} ya tienes ${o.maxPerUser} canciones en la cola.`);
        const wait = o.cooldown * 1000 - (Date.now() - (cooldowns.get(login) || 0));
        if (wait > 0) return say(`@${user} espera ${Math.ceil(wait / 1000)}s para pedir otra.`);
      }
      cooldowns.set(login, Date.now());
      if (/[?&]list=|\/playlist/.test(arg) && !/[?&]v=|youtu\.be\//.test(arg)) {
        return say(`@${user} las playlists no se pueden pedir, manda el link de una canción.`);
      }

      let song = null;
      try {
        song = await yt.resolve(arg, o.ytApiKey);
      } catch (e) {
        log('Error buscando "' + arg + '": ' + e.message);
        return say(`@${user} no pude buscar la canción (${e.message}).`);
      }
      if (!song) return say(`@${user} no encontré esa canción.`);
      if ((o.blacklist || []).includes(song.id)) return say(`@${user} esa canción no está permitida.`);
      if (!isMod && song.duration && song.duration > o.maxDuration) {
        return say(`@${user} máximo ${fmt(o.maxDuration)} por canción.`);
      }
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

      song.requester = user;
      state.queue.push(song);
      save();

      if (!state.current) {
        const pos = state.queue.length;
        broadcast({ type: 'added', song, position: pos });
        playNext();
        say(`✅ @${user} agregó "${song.title}" — sonando ahora`);
      } else {
        sendState();
        broadcast({ type: 'added', song, position: state.queue.length });
        say(`✅ @${user} agregó "${song.title}" — posición #${state.queue.length}`);
      }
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
      start() {
        setInterval(tick, 500);
        if (!state.current && state.queue.length) playNext();
        else sendState();
      },
      playNext,
      control,
      handleChat,
      requestSong
    };
  }

  window.createSongRequestCore = createCore;
})();
