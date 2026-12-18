'use strict';
const crypto = require('crypto');

const SEARCH_ENGINES = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/sp/search?query=%s' },
};

function searchUrl(query, engine) {
  const e = SEARCH_ENGINES[engine] || SEARCH_ENGINES.duckduckgo;
  return e.url.replace('%s', encodeURIComponent(query));
}

function looksLikeHost(s) {
  if (/\s/.test(s)) return false;
  if (/^localhost(:\d+)?(\/.*)?$/i.test(s)) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(s)) return true;
  // domain.tld or something.onion, optional port/path
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#].*)?$/i.test(s);
}

function normalizeInput(raw, engine) {
  const input = String(raw || '').trim();
  if (!input) return 'about:newtab';
  if (/^about:(newtab|blank)$/i.test(input)) return input.toLowerCase();
  if (/^https?:\/\//i.test(input)) return input;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) return null; // other schemes blocked by caller
  if (looksLikeHost(input)) {
    const host = input.split(/[/?#]/)[0].toLowerCase();
    const isLocal = host.startsWith('localhost') || /^\d+\.\d+\.\d+\.\d+/.test(host);
    const isOnion = host.replace(/:\d+$/, '').endsWith('.onion');
    // .onion services are usually http (Tor provides the encryption); localhost http.
    return (isLocal || isOnion ? 'http://' : 'https://') + input;
  }
  return searchUrl(input, engine);
}

function isOnionUrl(u) {
  try { return new URL(u).hostname.toLowerCase().endsWith('.onion'); } catch { return false; }
}
function isLocalUrl(u) {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local');
  } catch { return false; }
}
function upgradeToHttps(u) {
  try {
    const url = new URL(u);
    if (url.protocol !== 'http:') return u;
    if (isOnionUrl(u) || isLocalUrl(u)) return u;
    url.protocol = 'https:';
    return url.toString();
  } catch { return u; }
}

// Registrable-ish domain: last two labels (good enough for cookie/referrer decisions;
// does not handle co.uk-style suffixes perfectly — documented limit).
function baseDomain(host) {
  const parts = String(host || '').toLowerCase().split('.').filter(Boolean);
  return parts.length <= 2 ? parts.join('.') : parts.slice(-2).join('.');
}
function isThirdParty(requestUrl, referrerUrl) {
  if (!referrerUrl) return false;
  try {
    return baseDomain(new URL(requestUrl).hostname) !== baseDomain(new URL(referrerUrl).hostname);
  } catch { return false; }
}

function hostMatchesBlocklist(host, blockSet) {
  let h = String(host || '').toLowerCase();
  while (h) {
    if (blockSet.has(h)) return true;
    const i = h.indexOf('.');
    if (i < 0) break;
    h = h.slice(i + 1);
  }
  return false;
}

// Parse EasyList/Adblock-Plus style rules, keep plain domain rules: ||example.com^
function parseEasyList(text) {
  const domains = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.trim().match(/^\|\|([a-z0-9.-]+\.[a-z]{2,})\^/i);
    if (m) domains.add(m[1].toLowerCase().replace(/^\.+|\.+$/g, ''));
  }
  return [...domains];
}

// Tor bootstrap log line -> percent or null. e.g. "[notice] Bootstrapped 85% (circuit_create): ..."
function parseBootstrap(line) {
  const m = String(line).match(/Bootstrapped\s+(\d{1,3})%/);
  if (!m) return null;
  const pct = Math.min(100, parseInt(m[1], 10));
  const phase = (String(line).match(/Bootstrapped\s+\d+%\s*\(([^)]+)\)/) || [])[1] || '';
  return { percent: pct, phase };
}

function generatePassword(length = 20, symbols = true) {
  const len = Math.max(8, Math.min(128, Math.floor(length) || 20));
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const upper = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const digits = '23456789';
  const syms = '!@#$%^&*()-_=+[]{}<>?';
  const pools = [lower, upper, digits, ...(symbols ? [syms] : [])];
  const all = pools.join('');
  const pick = (pool) => pool[crypto.randomInt(pool.length)];
  const chars = pools.map(pick); // guarantee one from each pool
  while (chars.length < len) chars.push(pick(all));
  // Fisher-Yates with crypto randomness
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

module.exports = {
  SEARCH_ENGINES, searchUrl, looksLikeHost, normalizeInput,
  isOnionUrl, isLocalUrl, upgradeToHttps, baseDomain, isThirdParty,
  hostMatchesBlocklist, parseEasyList, parseBootstrap, generatePassword,
};
