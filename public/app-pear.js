// Cliente del navegador para la API Server de Pear Desktop (YouTube Music de escritorio)
(() => {
  function extractId(t) {
    const m = String(t).match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/)([\w-]{11})/);
    if (m) return m[1];
    return /^[\w-]{11}$/.test(String(t).trim()) ? String(t).trim() : null;
  }

  const toSec = s => s.split(':').reduce((a, n) => a * 60 + (+n), 0);
  const isTime = s => /^\d{1,2}(:\d{2}){1,2}$/.test(String(s).trim());
  const txt = o => ((o && o.runs) || []).map(r => r.text).join('');
  const thumbOf = o => {
    const t = (o && o.musicThumbnailRenderer && o.musicThumbnailRenderer.thumbnail && o.musicThumbnailRenderer.thumbnail.thumbnails) || (o && o.thumbnails);
    return t && t.length ? t[t.length - 1].url : '';
  };

  function fromRuns(runs) {
    const parts = runs.map(r => r.text).filter(t => t.trim() && t.trim() !== '•');
    const time = parts.find(isTime);
    const artistRuns = runs.filter(r => {
      const id = r.navigationEndpoint && r.navigationEndpoint.browseEndpoint && r.navigationEndpoint.browseEndpoint.browseId;
      return id && String(id).startsWith('UC');
    });
    const artist = artistRuns.map(r => r.text).join(', ') || (parts[1] && !isTime(parts[1]) ? parts[1] : '');
    return { duration: time ? toSec(time) : 0, artist };
  }

  function parseSearch(json) {
    const out = [];
    const seen = new Set();

    function addItem(it) {
      const id = (it.playlistItemData && it.playlistItemData.videoId) ||
        (((((it.overlay || {}).musicItemThumbnailOverlayRenderer || {}).content || {}).musicPlayButtonRenderer || {}).playNavigationEndpoint || {}).watchEndpoint?.videoId;
      if (!id || seen.has(id)) return;
      seen.add(id);
      const cols = it.flexColumns || [];
      const title = txt(cols[0] && cols[0].musicResponsiveListItemFlexColumnRenderer && cols[0].musicResponsiveListItemFlexColumnRenderer.text);
      const runs = (cols[1] && cols[1].musicResponsiveListItemFlexColumnRenderer && cols[1].musicResponsiveListItemFlexColumnRenderer.text && cols[1].musicResponsiveListItemFlexColumnRenderer.text.runs) || [];
      const { duration, artist } = fromRuns(runs);
      out.push({ id, title, artist, duration, thumb: thumbOf(it.thumbnail) });
    }

    function addCard(card) {
      const first = card.title && card.title.runs && card.title.runs[0];
      const id = first && first.navigationEndpoint && first.navigationEndpoint.watchEndpoint && first.navigationEndpoint.watchEndpoint.videoId;
      if (!id || seen.has(id)) return;
      seen.add(id);
      const { duration, artist } = fromRuns((card.subtitle && card.subtitle.runs) || []);
      out.push({ id, title: txt(card.title), artist, duration, thumb: thumbOf(card.thumbnail) });
    }

    (function walk(n) {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(walk); return; }
      if (n.musicCardShelfRenderer) addCard(n.musicCardShelfRenderer);
      if (n.musicResponsiveListItemRenderer) addItem(n.musicResponsiveListItemRenderer);
      for (const k of Object.keys(n)) walk(n[k]);
    })(json);

    return out;
  }

  async function noembed(id) {
    try {
      const url = 'https://www.youtube.com/watch?v=' + id;
      const r = await fetch('https://noembed.com/embed?url=' + encodeURIComponent(url));
      if (!r.ok) return null;
      const j = await r.json();
      if (!j || !j.title) return null;
      return { id, title: j.title, artist: j.author_name || '', duration: 0, thumb: j.thumbnail_url || `https://i.ytimg.com/vi/${id}/mqdefault.jpg` };
    } catch {
      return null;
    }
  }

  class PearClient {
    constructor(getUrl) {
      this.getUrl = getUrl;
      this.lastRaw = null;
    }

    async request(method, p, body, timeoutMs = 4000) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const opts = { method, signal: ctrl.signal };
        if (body !== undefined) {
          opts.headers = { 'Content-Type': 'application/json' };
          opts.body = JSON.stringify(body);
        }
        const r = await fetch(this.getUrl().replace(/\/$/, '') + p, opts);
        const text = await r.text();
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch {}
        return { status: r.status, json };
      } finally {
        clearTimeout(timer);
      }
    }

    async search(query) {
      const r = await this.request('POST', '/api/v1/search', { query }, 12000);
      if (r.status >= 300) throw new Error('La búsqueda de Pear respondió ' + r.status);
      this.lastRaw = r.json;
      return parseSearch(r.json);
    }

    async resolve(text) {
      const id = extractId(text);
      if (id) {
        let results = [];
        try { results = await this.search(id); } catch {}
        return results.find(s => s.id === id) || (await noembed(id)) || {
          id,
          title: `YouTube (${id})`,
          artist: '',
          duration: 0,
          thumb: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`
        };
      }
      const results = await this.search(text);
      return results[0] || null;
    }
  }

  window.PearService = { PearClient, parseSearch, extractId };
})();
