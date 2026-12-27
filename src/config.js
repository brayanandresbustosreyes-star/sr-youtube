const fs = require('fs');
const path = require('path');

const DIR = process.env.SR_DATA_DIR || path.join(__dirname, '..');
const FILE = path.join(DIR, 'config.json');

const DEFAULTS = {
  twitch: {
    clientId: 'ygwqfi6shcryy4yea779sfoq5cvkdz',
    login: '', channel: '', accessToken: '', refreshToken: '', expiresAt: 0
  },
  options: {
    port: 3000, prefix: '!', maxDuration: 420, maxPerUser: 3, maxQueue: 50,
    cooldown: 10, noRepeatMinutes: 20, blacklist: [], pearUrl: 'http://127.0.0.1:26538'
  }
};

function merge(base, extra) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const k of Object.keys(extra || {})) {
    const v = extra[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') out[k] = merge(base[k], v);
    else out[k] = v;
  }
  return out;
}

function load() {
  const base = structuredClone(DEFAULTS);
  try { return merge(base, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch { return base; }
}
function save(cfg) { fs.writeFileSync(FILE, JSON.stringify(cfg, null, 2)); }

module.exports = { load, save, DIR };
