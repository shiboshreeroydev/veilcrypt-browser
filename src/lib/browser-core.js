'use strict';
/**
 * VeilCrypt Browser v2 — pure browser logic shared by main, renderer and tests.
 * No Node/Electron APIs here: in the renderer it is loaded as a classic script
 * (window.VeilCore), in Node it is require()d. Keep it that way.
 */
(function (global) {
  const SEARCH_ENGINES = {
    duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
    google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
    bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
    brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
    startpage: { name: 'Startpage', url: 'https://www.startpage.com/sp/search?query=%s' },
  };

  function searchUrl(query, engine) {
    const e = SEARCH_ENGINES[engine] || SEARCH_ENGINES.duckduckgo;
    return e.url.replace('%s', encodeURIComponent(String(query || '')));
  }

  function looksLikeHost(s) {
    if (/\s/.test(s)) return false;
    if (/^localhost(:\d+)?(\/.*)?$/i.test(s)) return true;
    if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(s)) return true;
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#].*)?$/i.test(s);
  }

  /** Omnibox input -> URL to load, 'about:newtab', or null (blocked scheme). */
  function normalizeInput(raw, engine) {
    const input = String(raw || '').trim();
    if (!input) return 'about:newtab';
    if (/^about:(newtab|blank)$/i.test(input)) return input.toLowerCase();
    if (/^veilcrypt:\/\/(settings|history|bookmarks|downloads|notes)$/i.test(input)) return input.toLowerCase();
    if (/^https?:\/\//i.test(input)) return input;
    if (/^[a-z][a-z0-9+.-]*:/i.test(input) && !looksLikeHost(input)) return null; // file:, javascript:, data:, ...
    if (looksLikeHost(input)) {
      const host = input.split(/[/?#]/)[0].toLowerCase();
      const isLocal = host.startsWith('localhost') || /^\d+\.\d+\.\d+\.\d+/.test(host);
      const isOnion = host.replace(/:\d+$/, '').endsWith('.onion');
      return (isLocal || isOnion ? 'http://' : 'https://') + input;
    }
    return searchUrl(input, engine);
  }

  function hostOf(url) {
    try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
  }
  function originOf(url) {
    try { return new URL(url).origin; } catch { return ''; }
  }

  /** Security classification for the omnibox site-info indicator. */
  function securityInfo(url, torModeOn) {
    const u = String(url || '');
    if (!u || u === 'about:newtab') return { level: 'internal', icon: 'shield', label: 'VeilCrypt new tab' };
    if (u.startsWith('veilcrypt://')) return { level: 'internal', icon: 'shield', label: 'VeilCrypt internal page' };
    const host = hostOf(u);
    if (host.endsWith('.onion')) return { level: 'onion', icon: 'tor', label: 'Onion service — encrypted by Tor' };
    if (u.startsWith('https://')) {
      return { level: 'secure', icon: 'lock', label: 'Connection is encrypted (HTTPS)' + (torModeOn ? ' and routed through Tor' : '') };
    }
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return { level: 'local', icon: 'monitor', label: 'Local address on this computer' };
    }
    if (u.startsWith('http://')) {
      return { level: 'insecure', icon: 'warning', label: 'Not encrypted (HTTP)' + (torModeOn ? ' — routed via Tor, but the exit-to-site leg is plain HTTP' : ' — others on the network can see this traffic') };
    }
    return { level: 'internal', icon: 'shield', label: 'VeilCrypt' };
  }

  /**
   * Omnibox suggestions from history + bookmarks. Ranked: bookmark match >
   * exact host prefix > title match > url match; recent first within a tier.
   * Always offers the raw "search / go" action first when input is non-empty.
   */
  function omniboxSuggestions(input, history, bookmarks, engine, limit) {
    const q = String(input || '').trim().toLowerCase();
    const max = limit || 8;
    if (!q) return [];
    const out = [];
    const normalized = normalizeInput(input, engine);
    const isSearch = normalized && !looksLikeHost(String(input).trim()) && !/^https?:\/\//i.test(String(input).trim());
    out.push({
      type: isSearch ? 'search' : 'go',
      title: isSearch ? 'Search ' + (SEARCH_ENGINES[engine] || SEARCH_ENGINES.duckduckgo).name + ' for “' + String(input).trim() + '”' : String(input).trim(),
      url: normalized || '',
    });
    const seen = new Set(out.map((s) => s.url));
    const score = (item, isBookmark) => {
      const title = String(item.title || '').toLowerCase();
      const url = String(item.url || '').toLowerCase();
      const host = hostOf(item.url);
      let s = -1;
      if (host.startsWith(q) || host.replace(/^www\./, '').startsWith(q)) s = 60;
      else if (title.startsWith(q)) s = 50;
      else if (title.includes(q)) s = 40;
      else if (url.includes(q)) s = 30;
      if (s < 0) return -1;
      return s + (isBookmark ? 25 : 0) + Math.min(10, item.visitCount || 0);
    };
    const pool = [
      ...(bookmarks || []).map((b) => ({ item: b, bm: true })),
      ...(history || []).map((h) => ({ item: h, bm: false })),
    ];
    pool
      .map(({ item, bm }) => ({ item, bm, s: score(item, bm) }))
      .filter((x) => x.s >= 0 && x.item.url && !seen.has(x.item.url))
      .sort((a, b) => b.s - a.s || String(b.item.lastVisitAt || b.item.createdAt || '').localeCompare(String(a.item.lastVisitAt || a.item.createdAt || '')))
      .forEach(({ item, bm }) => {
        if (seen.has(item.url) || out.length >= max) return;
        seen.add(item.url);
        out.push({ type: bm ? 'bookmark' : 'history', title: item.title || item.url, url: item.url });
      });
    return out.slice(0, max);
  }

  /** Fuzzy-ish command palette filter: substring > subsequence, title weighted. */
  function filterCommands(commands, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return commands.slice();
    const subseq = (hay, needle) => {
      let i = 0;
      for (const ch of hay) if (ch === needle[i]) i++;
      return i === needle.length;
    };
    return commands
      .map((c) => {
        const title = String(c.title || '').toLowerCase();
        const hay = (title + ' ' + String(c.keywords || '') + ' ' + String(c.hint || '')).toLowerCase();
        let s = -1;
        if (title.startsWith(q)) s = 100;
        else if (title.split(/\s+/).some((w) => w.startsWith(q))) s = 90;
        else if (title.includes(q)) s = 80;
        else if (hay.includes(q)) s = 60;
        else if (subseq(title.replace(/\s/g, ''), q.replace(/\s/g, ''))) s = 40;
        return { c, s };
      })
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.c);
  }

  /** Memory saver: which tabs may be suspended right now. Pure + testable. */
  function tabsToSuspend(tabs, opts) {
    const o = opts || {};
    if (!o.enabled) return [];
    const now = o.now || Date.now();
    const idleMs = Math.max(1, o.idleMinutes || 15) * 60000;
    return (tabs || [])
      .filter((t) => t.webviewAlive && !t.suspended && t.id !== o.activeId && t.id !== o.splitId &&
        !t.pinned && !t.loading && !t.audible && t.url && t.url !== 'about:newtab' &&
        now - (t.lastActiveAt || 0) >= idleMs)
      .map((t) => t.id);
  }

  /* ---------------- Bookmarks import / export ---------------- */
  function escHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function unescHtml(s) {
    return String(s ?? '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
  }

  /** Netscape bookmark HTML (Chrome/Firefox import format). */
  function bookmarksToHtml(bookmarks) {
    const rows = (bookmarks || [])
      .filter((b) => b && /^https?:\/\//i.test(b.url || ''))
      .map((b) => '        <DT><A HREF="' + escHtml(b.url) + '" ADD_DATE="' +
        Math.floor((Date.parse(b.createdAt) || Date.now()) / 1000) + '">' + escHtml(b.title || b.url) + '</A>')
      .join('\n');
    return '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n' +
      '<!-- VeilCrypt Browser bookmarks export -->\n' +
      '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n' +
      '<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n' +
      '    <DT><H3>VeilCrypt</H3>\n    <DL><p>\n' + rows + '\n    </DL><p>\n</DL><p>\n';
  }

  function parseBookmarksHtml(text) {
    const out = [];
    const seen = new Set();
    const re = /<A\s+[^>]*HREF\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/A>/gi;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
      const url = unescHtml(m[1].trim());
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      const title = unescHtml(m[2].replace(/<[^>]+>/g, '').trim()) || url;
      out.push({ title, url, folder: '', tags: [] });
    }
    return out;
  }

  function parseBookmarksJson(text) {
    const parsed = JSON.parse(String(text || ''));
    const list = Array.isArray(parsed) ? parsed : (parsed.bookmarks || []);
    const seen = new Set();
    const out = [];
    for (const b of list) {
      if (!b || !/^https?:\/\//i.test(b.url || '') || seen.has(b.url)) continue;
      seen.add(b.url);
      out.push({
        title: String(b.title || b.url), url: String(b.url),
        folder: String(b.folder || ''), tags: Array.isArray(b.tags) ? b.tags.map(String) : [],
      });
    }
    return out;
  }

  /* ---------------- Reader / local extractive summary ---------------- */
  function cleanText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }
  function splitSentences(text) {
    return cleanText(text)
      .split(/(?<=[.!?।])\s+(?=[A-Z0-9"“'(])/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 30 && s.length <= 600);
  }
  /**
   * Local extractive summary: score sentences by word frequency (stopwords
   * removed), keep the best N in original order. No AI, no network, honest.
   */
  function summarizeText(text, maxSentences) {
    const sentences = splitSentences(text);
    const limit = Math.max(1, Math.min(10, maxSentences || 5));
    if (!sentences.length) return { summary: '', sentences: [], wordCount: cleanText(text).split(/\s+/).filter(Boolean).length };
    const stop = new Set(('the a an and or of to in is are was were be been it its this that with for on as at by from ' +
      'you your we our they their he she his her not but have has had will would can could should may might do does did ' +
      'একটি এবং হয় করা থেকে জন্য আছে এই সেই তার করে হয়েছে').split(/\s+/));
    const freq = new Map();
    for (const w of cleanText(text).toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/)) {
      if (w.length < 3 || stop.has(w)) continue;
      freq.set(w, (freq.get(w) || 0) + 1);
    }
    const scored = sentences.map((s, i) => {
      const words = s.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter(Boolean);
      const score = words.reduce((acc, w) => acc + (freq.get(w) || 0), 0) / Math.max(6, words.length);
      const positionBonus = i < 3 ? 1.25 : 1; // lead sentences usually carry the point
      return { s, i, score: score * positionBonus };
    });
    const picked = scored.slice().sort((a, b) => b.score - a.score).slice(0, limit).sort((a, b) => a.i - b.i);
    return {
      summary: picked.map((p) => p.s).join(' '),
      sentences: picked.map((p) => p.s),
      wordCount: cleanText(text).split(/\s+/).filter(Boolean).length,
      readingMinutes: Math.max(1, Math.round(cleanText(text).split(/\s+/).filter(Boolean).length / 200)),
    };
  }

  /* ---------------- Full display / window state ---------------- */
  const DEFAULT_WINDOW_BOUNDS = { width: 1440, height: 900 };
  const MIN_WINDOW = { width: 920, height: 600 };

  /** Validate a persisted window state; returns null for anything unusable. */
  function sanitizeWindowState(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
    const width = num(raw.width);
    const height = num(raw.height);
    if (width === null || height === null) return null;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const x = num(raw.x);
    const y = num(raw.y);
    return {
      x: x === null ? null : clamp(x, -10000, 10000),
      y: y === null ? null : clamp(y, -10000, 10000),
      width: clamp(width, MIN_WINDOW.width, 10000),
      height: clamp(height, MIN_WINDOW.height, 10000),
      maximized: !!raw.maximized,
      // Fullscreen is a live display mode, never a startup state: a browser
      // that was closed in fullscreen reopens maximized (full display with
      // browser chrome visible), not trapped without a taskbar.
      fullscreen: false,
    };
  }

  /** Keep bounds visible inside a display work area (taskbar excluded). */
  function clampBoundsToWorkArea(bounds, workArea) {
    const wa = workArea && Number.isFinite(workArea.width) && Number.isFinite(workArea.height)
      ? workArea : { x: 0, y: 0, width: 1920, height: 1080 };
    const width = Math.max(Math.min(MIN_WINDOW.width, wa.width), Math.min(bounds.width, wa.width));
    const height = Math.max(Math.min(MIN_WINDOW.height, wa.height), Math.min(bounds.height, wa.height));
    let x = Number.isFinite(bounds.x) ? bounds.x : wa.x + Math.round((wa.width - width) / 2);
    let y = Number.isFinite(bounds.y) ? bounds.y : wa.y + Math.round((wa.height - height) / 2);
    x = Math.max(wa.x, Math.min(x, wa.x + wa.width - width));
    y = Math.max(wa.y, Math.min(y, wa.y + wa.height - height));
    return { x, y, width, height };
  }

  /**
   * Decide how the main window opens.
   * - startMaximized ON (default): always open maximized = full display work
   *   area, like Chrome maximized; saved bounds are kept for un-maximize.
   * - startMaximized OFF: restore the exact last state (maximized or bounds).
   * - First launch / no saved state: maximized with default restore bounds.
   */
  function resolveInitialWindow(opts) {
    const o = opts || {};
    const saved = sanitizeWindowState(o.saved);
    const workArea = o.workArea || { x: 0, y: 0, width: 1920, height: 1080 };
    const restoreBounds = clampBoundsToWorkArea(
      saved || { ...DEFAULT_WINDOW_BOUNDS }, workArea);
    const maximized = o.startMaximized !== false ? true : !!(saved && saved.maximized);
    return { maximized, fullscreen: false, bounds: restoreBounds };
  }

  /* ---------------- Page zoom (big, easy, remembered) ---------------- */
  const ZOOM_LEVELS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  const DEFAULT_PAGE_ZOOM = 1.25; // Devil: pages looked small -> big by default
  const PAGE_ZOOM_CHOICES = [1, 1.1, 1.25, 1.5];

  function sanitizeZoom(v, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback === undefined ? DEFAULT_PAGE_ZOOM : fallback;
    return Math.max(0.3, Math.min(3, Math.round(n * 100) / 100));
  }
  function sanitizeDefaultPageZoom(v) {
    const n = Number(v);
    return PAGE_ZOOM_CHOICES.includes(n) ? n : DEFAULT_PAGE_ZOOM;
  }
  /** Next Chrome-style zoom step up/down from the current factor. */
  function nextZoom(current, direction) {
    const cur = sanitizeZoom(current, 1);
    if (direction > 0) {
      for (const z of ZOOM_LEVELS) if (z > cur + 0.001) return z;
      return ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
    }
    for (let i = ZOOM_LEVELS.length - 1; i >= 0; i--) {
      if (ZOOM_LEVELS[i] < cur - 0.001) return ZOOM_LEVELS[i];
    }
    return ZOOM_LEVELS[0];
  }
  /** Validate a persisted per-site zoom map {origin: factor}, capped. */
  function sanitizeSiteZoom(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [origin, zoom] of Object.entries(raw).slice(0, 200)) {
      if (!/^https?:\/\/[^\s/]+$/i.test(origin)) continue;
      const z = sanitizeZoom(zoom, null);
      if (z !== null) out[origin.toLowerCase()] = z;
    }
    return out;
  }
  /** Zoom for a URL: per-site remembered value wins, else the big default. */
  function zoomForSite(siteZoom, url, defaultZoom) {
    const origin = originOf(url);
    const map = sanitizeSiteZoom(siteZoom);
    if (origin && map[origin.toLowerCase()] !== undefined) return map[origin.toLowerCase()];
    return sanitizeDefaultPageZoom(defaultZoom);
  }

  /** Compare dotted versions: 1 if a>b, -1 if a<b, 0 if equal. */
  function compareVersions(a, b) {
    const pa = String(a || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      if ((pa[i] || 0) > (pb[i] || 0)) return 1;
      if ((pa[i] || 0) < (pb[i] || 0)) return -1;
    }
    return 0;
  }

  function formatBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return v + ' B';
    if (v < 1048576) return (v / 1024).toFixed(1) + ' KB';
    if (v < 1073741824) return (v / 1048576).toFixed(1) + ' MB';
    return (v / 1073741824).toFixed(2) + ' GB';
  }

  const api = {
    SEARCH_ENGINES, searchUrl, looksLikeHost, normalizeInput, hostOf, originOf,
    securityInfo, omniboxSuggestions, filterCommands, tabsToSuspend,
    bookmarksToHtml, parseBookmarksHtml, parseBookmarksJson,
    cleanText, splitSentences, summarizeText, compareVersions, formatBytes,
    DEFAULT_WINDOW_BOUNDS, MIN_WINDOW, sanitizeWindowState, clampBoundsToWorkArea, resolveInitialWindow,
    ZOOM_LEVELS, DEFAULT_PAGE_ZOOM, PAGE_ZOOM_CHOICES, sanitizeZoom, sanitizeDefaultPageZoom,
    nextZoom, sanitizeSiteZoom, zoomForSite,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.VeilCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
