// Búsqueda de YouTube sin servidor + Reproductor IFrame integrado
(() => {
  const PIPED_INSTANCES = [
    'https://api.piped.private.coffee',
    'https://pipedapi.kavin.rocks'
  ];
  const INVIDIOUS_INSTANCES = [];

  function extractId(t) {
    const m = String(t).match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/)([\w-]{11})/);
    if (m) return m[1];
    return /^[\w-]{11}$/.test(String(t).trim()) ? String(t).trim() : null;
  }

  function parseIsoDuration(iso) {
    const m = String(iso || '').match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!m) return 0;
    return (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + (+(m[3] || 0));
  }

  async function fetchJson(url, timeoutMs = 4500) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url, { signal: ctrl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function searchWithApiKey(query, apiKey) {
    const u = new URL('https://www.googleapis.com/youtube/v3/search');
    u.searchParams.set('part', 'snippet');
    u.searchParams.set('type', 'video');
    u.searchParams.set('maxResults', '8');
    u.searchParams.set('q', query);
    u.searchParams.set('key', apiKey);
    const s = await fetchJson(u.toString(), 6000);
    const ids = (s.items || []).map(i => i.id && i.id.videoId).filter(Boolean);
    if (!ids.length) return [];

    const vu = new URL('https://www.googleapis.com/youtube/v3/videos');
    vu.searchParams.set('part', 'contentDetails,snippet');
    vu.searchParams.set('id', ids.join(','));
    vu.searchParams.set('key', apiKey);
    const v = await fetchJson(vu.toString(), 6000);
    return (v.items || []).map(it => ({
      id: it.id,
      title: it.snippet.title,
      artist: it.snippet.channelTitle || '',
      duration: parseIsoDuration(it.contentDetails && it.contentDetails.duration),
      thumb: (it.snippet.thumbnails && (it.snippet.thumbnails.medium || it.snippet.thumbnails.default)?.url) || `https://i.ytimg.com/vi/${it.id}/mqdefault.jpg`
    }));
  }

  async function searchPiped(base, query) {
    const j = await fetchJson(`${base}/search?q=${encodeURIComponent(query)}&filter=videos`, 4500);
    const items = Array.isArray(j.items) ? j.items : [];
    return items
      .filter(it => it.url && it.url.includes('/watch?v='))
      .map(it => {
        const id = extractId(it.url);
        return id ? {
          id,
          title: it.title || '',
          artist: it.uploaderName || '',
          duration: Math.max(0, Number(it.duration) || 0),
          thumb: it.thumbnail || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`
        } : null;
      })
      .filter(Boolean);
  }

  async function searchInvidious(base, query) {
    const items = await fetchJson(`${base}/api/v1/search?q=${encodeURIComponent(query)}&type=video`, 4500);
    if (!Array.isArray(items)) return [];
    return items.map(it => ({
      id: it.videoId,
      title: it.title || '',
      artist: it.author || '',
      duration: Math.max(0, Number(it.lengthSeconds) || 0),
      thumb: `https://i.ytimg.com/vi/${it.videoId}/mqdefault.jpg`
    })).filter(it => it.id);
  }

  async function search(query, apiKey) {
    if (apiKey) {
      try {
        const res = await searchWithApiKey(query, apiKey);
        if (res.length) return res;
      } catch (e) { console.warn('YouTube Data API:', e.message); }
    }
    for (const base of PIPED_INSTANCES) {
      try {
        const res = await searchPiped(base, query);
        if (res.length) return res;
      } catch {}
    }
    for (const base of INVIDIOUS_INSTANCES) {
      try {
        const res = await searchInvidious(base, query);
        if (res.length) return res;
      } catch {}
    }
    throw new Error('No se pudo buscar (prueba con un link directo de YouTube o agrega una API key de YouTube en Ajustes)');
  }

  async function noembed(id) {
    try {
      const url = 'https://www.youtube.com/watch?v=' + id;
      const j = await fetchJson('https://noembed.com/embed?url=' + encodeURIComponent(url), 4000);
      if (j && j.title) {
        return {
          id,
          title: j.title,
          artist: j.author_name || '',
          duration: 0,
          thumb: j.thumbnail_url || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`
        };
      }
    } catch {}
    return null;
  }

  async function resolve(text, apiKey) {
    const id = extractId(text);
    if (id) {
      if (apiKey) {
        try {
          const res = await searchWithApiKey(id, apiKey);
          const found = res.find(s => s.id === id);
          if (found) return found;
        } catch {}
      }
      return (await noembed(id)) || {
        id,
        title: `YouTube (${id})`,
        artist: '',
        duration: 0,
        thumb: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`
      };
    }
    const results = await search(text, apiKey);
    return results[0] || null;
  }

  class YouTubePlayer {
    constructor(elementId, handlers = {}) {
      this.elementId = elementId;
      this.handlers = handlers;
      this.player = null;
      this.ready = false;
      this.volume = 50;
      this.pendingId = null;
      this._loadApi();
    }

    _loadApi() {
      if (window.YT && window.YT.Player) {
        this._init();
        return;
      }
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (prev) prev();
        this._init();
      };
      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        const tag = document.createElement('script');
        tag.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(tag);
      }
    }

    _init() {
      this.player = new YT.Player(this.elementId, {
        height: '180',
        width: '100%',
        playerVars: { autoplay: 1, controls: 1, rel: 0, modestbranding: 1, origin: location.origin },
        events: {
          onReady: () => {
            this.ready = true;
            this.player.setVolume(this.volume);
            if (this.pendingId) {
              const id = this.pendingId;
              this.pendingId = null;
              this.player.loadVideoById(id);
              this.player.playVideo();
            }
            this.handlers.onReady && this.handlers.onReady();
          },
          onStateChange: e => {
            if (e.data === YT.PlayerState.ENDED) this.handlers.onEnded && this.handlers.onEnded();
            this.handlers.onStateChange && this.handlers.onStateChange(e.data);
          },
          onError: e => {
            this.handlers.onError && this.handlers.onError(e.data);
          }
        }
      });
    }

    loadAndPlay(videoId) {
      if (!this.ready || !this.player) {
        this.pendingId = videoId;
        return;
      }
      this.player.loadVideoById(videoId);
      if (this.player.playVideo) this.player.playVideo();
    }

    stop() {
      if (this.ready && this.player && this.player.stopVideo) {
        try { this.player.stopVideo(); } catch {}
      }
    }

    togglePause() {
      if (!this.ready || !this.player) return false;
      const st = this.player.getPlayerState();
      if (st === YT.PlayerState.PLAYING || st === YT.PlayerState.BUFFERING) {
        this.player.pauseVideo();
        return true;
      }
      this.player.playVideo();
      return false;
    }

    setVolume(v) {
      this.volume = Math.max(0, Math.min(100, Math.round(+v || 0)));
      if (this.ready && this.player) this.player.setVolume(this.volume);
    }

    getSnapshot() {
      if (!this.ready || !this.player || typeof this.player.getPlayerState !== 'function') {
        return { ready: false, paused: false, elapsed: 0, duration: 0, volume: this.volume, title: '', artist: '' };
      }
      const st = this.player.getPlayerState();
      const data = (this.player.getVideoData && this.player.getVideoData()) || {};
      return {
        ready: true,
        paused: st === YT.PlayerState.PAUSED,
        elapsed: this.player.getCurrentTime ? (this.player.getCurrentTime() || 0) : 0,
        duration: this.player.getDuration ? (this.player.getDuration() || 0) : 0,
        volume: this.player.getVolume ? this.player.getVolume() : this.volume,
        videoId: data.video_id || '',
        title: data.title || '',
        artist: data.author || ''
      };
    }
  }

  window.YouTubeService = { extractId, search, resolve, YouTubePlayer };
})();
