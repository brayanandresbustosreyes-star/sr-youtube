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

  const TYPE_LABELS = /^(canción|cancion|song|vídeo|video|álbum|album|ep|single|sencillo|podcast|episodio|episode)$/i;
  const VIEWS_RE = /\b(views|vistas|visualizaciones|reproducciones)\b/i;

  function fromRuns(runs) {
    const parts = runs.map(r => r.text.trim()).filter(t => t && t !== '•' && t !== '·');
    const time = parts.find(isTime);
    const artistRuns = runs.filter(r => {
      const id = r.navigationEndpoint && r.navigationEndpoint.browseEndpoint && r.navigationEndpoint.browseEndpoint.browseId;
      return id && String(id).startsWith('UC');
    });
    const fallbackArtist = parts.find(p => !isTime(p) && !TYPE_LABELS.test(p) && !VIEWS_RE.test(p)) || '';
    const artist = artistRuns.map(r => r.text).join(', ') || fallbackArtist;
    return { duration: time ? toSec(time) : 0, artist };
  }

  const norm = s => String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const NOISE_WORDS = ['cover', 'remix', 'karaoke', 'instrumental', 'nightcore', 'slowed', 'reverb', '8d', 'reaction', 'reaccion', 'tutorial', 'parody', 'parodia', 'acapella', 'live', 'en vivo'];

  function scoreCandidate(item, query, index) {
    const nq = norm(query);
    if (!nq) return -index;
    const nt = norm(item.title);
    const na = norm(item.artist);
    const combined = `${na} ${nt}`.trim();
    const qTokens = nq.split(' ').filter(Boolean);

    let score = 0;
    if (item.isSongShelf) score += 25;
    if (item.isTopResult) score += 15;
    if (item.duration > 0) score += 8;
    if (na) score += 5;

    if (nt === nq || combined === nq || `${nt} ${na}` === nq) score += 120;
    else if (nt.includes(nq)) score += 60;
    else if (combined.includes(nq)) score += 45;

    if (qTokens.length) {
      let matched = 0;
      let titleMatched = 0;
      for (const tok of qTokens) {
        if (combined.includes(tok)) matched++;
        if (nt.includes(tok)) titleMatched++;
      }
      score += (matched / qTokens.length) * 55;
      score += (titleMatched / qTokens.length) * 20;
      if (matched === qTokens.length) score += 30;
    }

    for (const w of NOISE_WORDS) {
      if (!nq.includes(w) && nt.includes(w)) score -= 22;
    }

    score -= index * 0.5;
    return score;
  }

  function parseSearch(json) {
    const out = [];
    const seen = new Set();

    function addItem(it, ctx = {}) {
      const cols = it.flexColumns || [];
      const titleRuns = cols[0] && cols[0].musicResponsiveListItemFlexColumnRenderer && cols[0].musicResponsiveListItemFlexColumnRenderer.text;
      const id = (it.playlistItemData && it.playlistItemData.videoId) ||
        (((((it.overlay || {}).musicItemThumbnailOverlayRenderer || {}).content || {}).musicPlayButtonRenderer || {}).playNavigationEndpoint || {}).watchEndpoint?.videoId ||
        (titleRuns && titleRuns.runs && titleRuns.runs[0] && titleRuns.runs[0].navigationEndpoint && titleRuns.runs[0].navigationEndpoint.watchEndpoint && titleRuns.runs[0].navigationEndpoint.watchEndpoint.videoId);
      if (!id || seen.has(id)) return;
      seen.add(id);
      const title = txt(titleRuns);
      const runs = (cols[1] && cols[1].musicResponsiveListItemFlexColumnRenderer && cols[1].musicResponsiveListItemFlexColumnRenderer.text && cols[1].musicResponsiveListItemFlexColumnRenderer.text.runs) || [];
      const { duration, artist } = fromRuns(runs);
      out.push({ id, title, artist, duration, thumb: thumbOf(it.thumbnail), ...ctx });
    }

    function addCard(card) {
      const first = card.title && card.title.runs && card.title.runs[0];
      const id = (first && first.navigationEndpoint && first.navigationEndpoint.watchEndpoint && first.navigationEndpoint.watchEndpoint.videoId) ||
        (card.onTap && card.onTap.watchEndpoint && card.onTap.watchEndpoint.videoId);
      if (!id || seen.has(id)) return;
      seen.add(id);
      const { duration, artist } = fromRuns((card.subtitle && card.subtitle.runs) || []);
      out.push({ id, title: txt(card.title), artist, duration, thumb: thumbOf(card.thumbnail), isTopResult: true });
    }

    (function walk(n, ctx) {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(el => walk(el, ctx)); return; }
      if (n.musicCardShelfRenderer) addCard(n.musicCardShelfRenderer);
      if (n.musicShelfRenderer) {
        const shelfTitle = txt(n.musicShelfRenderer.title).toLowerCase();
        const isSongShelf = /\b(songs|canciones|música|musica)\b/.test(shelfTitle);
        walk(n.musicShelfRenderer.contents, { isSongShelf });
        return;
      }
      if (n.musicResponsiveListItemRenderer) addItem(n.musicResponsiveListItemRenderer, ctx);
      for (const k of Object.keys(n)) walk(n[k], ctx);
    })(json, {});

    return out;
  }

  function pickBestResult(results, query) {
    if (!results || !results.length) return null;
    let best = results[0];
    let bestScore = scoreCandidate(best, query, 0);
    for (let i = 1; i < results.length; i++) {
      const sc = scoreCandidate(results[i], query, i);
      if (sc > bestScore) {
        best = results[i];
        bestScore = sc;
      }
    }
    return best;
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

  async function searchPipedFallback(query) {
    try {
      const r = await fetch('https://api.piped.private.coffee/search?q=' + encodeURIComponent(query) + '&filter=videos');
      if (!r.ok) return [];
      const j = await r.json();
      return (j.items || [])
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
    } catch {
      return [];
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
      let results = [];
      try { results = await this.search(text); } catch {}
      if (!results.length) {
        const clean = norm(text);
        if (clean && clean !== text) {
          try { results = await this.search(clean); } catch {}
        }
      }
      if (!results.length) {
        results = await searchPipedFallback(text);
      }
      return pickBestResult(results, text);
    }
  }

  window.PearService = { PearClient, parseSearch, extractId, pickBestResult };
})();
