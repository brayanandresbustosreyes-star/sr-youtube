// Cliente de la API Server de Pear Desktop (la app de escritorio de YouTube Music)
const http = require('http');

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

// Extrae canciones de la respuesta cruda de búsqueda de YouTube Music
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

async function oembed(id) {
  try {
    const url = 'https://www.youtube.com/watch?v=' + id;
    const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url));
    if (!r.ok) return null;
    const j = await r.json();
    return { id, title: j.title, artist: j.author_name || '', duration: 0, thumb: j.thumbnail_url || '' };
  } catch { return null; }
}

class Pear {
  constructor(getUrl) { this.getUrl = getUrl; this.lastRaw = null; }

  // Una conexión nueva por pedido: el servidor de Pear cierra las conexiones inactivas
  request(method, p, body, timeout = 4000) {
    return new Promise((resolve, reject) => {
      const u = new URL(this.getUrl() + p);
      const data = body ? JSON.stringify(body) : null;
      const headers = {};
      if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
      const req = http.request({
        hostname: u.hostname, port: u.port, path: u.pathname + u.search,
        method, agent: false, headers, timeout
      }, res => {
        let b = '';
        res.on('data', c => (b += c));
        res.on('end', () => {
          let j = null;
          try { j = b ? JSON.parse(b) : null; } catch {}
          resolve({ status: res.statusCode, json: j });
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  }

  async search(query) {
    const r = await this.request('POST', '/api/v1/search', { query }, 12000);
    if (r.status >= 300) throw new Error('La búsqueda de Pear respondió ' + r.status);
    this.lastRaw = r.json;
    return parseSearch(r.json);
  }

  // Link o texto -> canción (con título, artista y duración)
  async resolve(text) {
    const id = extractId(text);
    if (id) {
      let results = [];
      try { results = await this.search(id); } catch {}
      return results.find(s => s.id === id) || (await oembed(id));
    }
    const results = await this.search(text);
    return results[0] || null;
  }
}

module.exports = { Pear, parseSearch, extractId };
