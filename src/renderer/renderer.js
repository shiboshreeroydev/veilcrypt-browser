'use strict';
/* VeilCrypt Browser v2 Professional renderer — tabs, omnibox, library,
   command palette, split view, panels. No Node access here; everything
   privileged goes through window.veil (preload bridge). Pure logic is in
   window.VeilCore (src/lib/browser-core.js, shared with tests). */
const $ = (id) => document.getElementById(id);
const Core = window.VeilCore;
const Icon = (name, cls) => window.VeilIcons.icon(name, cls);
window.VeilIcons.hydrate(document); // real SVG toolbar/card icons, no emoji
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let state = null;
let library = { history: [], bookmarks: [], notes: [], session: null, downloads: [] };
let tabs = [];
let activeTabId = null;
let splitPartnerId = null;
let closedTabs = [];
let tabSeq = 0;
let panelView = null; // menu|settings|vault|downloads|help|history|bookmarks|notes|shield|site|reader
let vaultSection = 'bookmarks';
let toastTimer = null;
let suggItems = [];
let suggIndex = -1;
let paletteItems = [];
let paletteIndex = 0;
let sessionSaveTimer = null;
let libraryTimer = null;
let readerData = null;
let editingBookmarkId = null;

const DEFAULT_SHORTCUTS = [
  ['DuckDuckGo', 'https://duckduckgo.com/'],
  ['Check Tor', 'https://check.torproject.org/'],
  ['Wikipedia', 'https://www.wikipedia.org/'],
  ['GitHub', 'https://github.com/'],
  ['YouTube', 'https://www.youtube.com/'],
  ['Proton Mail', 'https://proton.me/mail'],
];

function toast(msg, ms = 4200) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}
function cleanErr(e) {
  return String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
function faviconFor(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return '';
    return u.origin + '/favicon.ico';
  } catch { return ''; }
}
function normalizeInput(raw) {
  const engine = (state && state.settings.searchEngine) || 'duckduckgo';
  const url = Core.normalizeInput(raw, engine);
  if (url === null) toast('Blocked: only http:// and https:// addresses are allowed.');
  return url;
}
function activeTab() { return tabs.find((t) => t.id === activeTabId) || null; }
function tabById(id) { return tabs.find((t) => t.id === id) || null; }

/* ================= Tabs ================= */
function createTab(url, opts = {}) {
  const tab = {
    id: ++tabSeq, title: 'New Tab', url: 'about:newtab', favicon: '',
    webview: null, loading: false,
    zoom: opts.zoom || (state ? Core.zoomForSite(state.settings.siteZoom, url || '', state.settings.defaultPageZoom) : Core.DEFAULT_PAGE_ZOOM),
    zoomOrigin: '',
    ghost: !!(state && state.ghostMode), pinned: !!opts.pinned,
    suspended: false, audible: false, lastActiveAt: Date.now(),
  };
  if (opts.title) tab.title = opts.title;
  if (opts.index !== undefined) tabs.splice(opts.index, 0, tab);
  else if (tab.pinned) {
    const firstUnpinned = tabs.findIndex((t) => !t.pinned);
    if (firstUnpinned < 0) tabs.push(tab); else tabs.splice(firstUnpinned, 0, tab);
  } else tabs.push(tab);
  if (opts.activate !== false) activateTab(tab.id);
  if (url) navigateTab(tab, url, { keepActive: opts.activate === false });
  renderTabs();
  scheduleSessionSave();
  return tab;
}

function ensureWebview(tab) {
  if (tab.webview) return tab.webview;
  const wv = document.createElement('webview');
  wv.setAttribute('partition', tab.ghost ? state.partitions.ghost : state.partitions.normal);
  wv.setAttribute('allowpopups', '');
  wv.setAttribute('allowfullscreen', ''); // video/page fullscreen -> window fullscreen (main handles enter-html-full-screen)
  wv.setAttribute('webpreferences', 'contextIsolation=yes,nodeIntegration=no,sandbox=yes');
  wv.className = 'hidden';
  $('content').appendChild(wv);
  tab.webview = wv;
  tab.suspended = false;

  wv.addEventListener('did-start-loading', () => { tab.loading = true; syncChrome(); renderTabs(); });
  wv.addEventListener('did-stop-loading', () => { tab.loading = false; syncChrome(); renderTabs(); });
  const onNav = (e) => {
    if (e.url && e.url !== 'about:blank') tab.url = e.url;
    tab.lastActiveAt = Date.now();
    if (tab.id === activeTabId) syncChrome();
    scheduleSessionSave();
  };
  wv.addEventListener('did-navigate', onNav);
  wv.addEventListener('did-navigate-in-page', onNav);
  wv.addEventListener('page-title-updated', (e) => { tab.title = e.title || tab.url; renderTabs(); scheduleSessionSave(); });
  wv.addEventListener('page-favicon-updated', (e) => { tab.favicon = (e.favicons && e.favicons[0]) || ''; renderTabs(); });
  wv.addEventListener('media-started-playing', () => { tab.audible = true; });
  wv.addEventListener('media-paused', () => { tab.audible = false; });
  wv.addEventListener('did-finish-load', () => {
    try { tab.title = wv.getTitle() || tab.title; tab.url = wv.getURL() || tab.url; } catch {}
    if (!tab.favicon) tab.favicon = faviconFor(tab.url);
    renderTabs(); syncChrome();
    wv.executeJavaScript('document.title').then((t) => { if (t) { tab.title = t; renderTabs(); } }).catch(() => {});
    recordHistory(tab);
    if (state.settings.fingerprintNoise) injectFingerprintNoise(wv);
    try { wv.setZoomFactor(tab.zoom); } catch {}
    scheduleSessionSave();
  });
  wv.addEventListener('did-fail-load', (e) => {
    if (e.errorCode === -3 || !e.isMainFrame) return;
    if (tab.id !== activeTabId) return;
    const torBlocked = state.torModeOn && state.tor && state.tor.state !== 'connected';
    showError(
      torBlocked ? 'Tor is not connected — page blocked (fail-closed)' : 'Page could not load',
      torBlocked
        ? 'Tor mode is ON but the Tor engine is not connected, so VeilCrypt blocked this page instead of loading it directly and leaking your real IP. Wait for Tor to connect, or turn Tor mode off.'
        : 'The page failed to load (' + e.errorDescription + '). Check the address and your connection, then try again.',
      e.validatedURL || tab.url, torBlocked);
  });
  wv.addEventListener('context-menu', (e) => {
    window.veil.contextMenu({
      linkURL: e.params.linkURL || '', selectionText: e.params.selectionText || '',
      srcURL: e.params.srcURL || '',
    });
  });
  wv.addEventListener('found-in-page', (e) => {
    const r = e.result;
    $('find-result').textContent = r.matches ? (r.activeMatchOrdinal + ' / ' + r.matches) : 'No matches';
  });
  return wv;
}

function injectFingerprintNoise(wv) {
  const script = `(() => { try {
    const orig = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (...a) {
      try { const c = this.getContext('2d'); if (c && this.width > 16) { const d = c.getImageData(0,0,Math.min(8,this.width),Math.min(8,this.height)); for (let i=0;i<d.data.length;i+=4){ d.data[i]=d.data[i]^1; } c.putImageData(d,0,0);} } catch(e){}
      return orig.apply(this, a);
    };
    Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 4 });
    Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });
  } catch(e){} })();`;
  wv.executeJavaScript(script).catch(() => {});
}

function navigateTab(tab, rawUrl, opts = {}) {
  const url = normalizeInput(rawUrl);
  if (!url) return;
  hideError();
  hideSuggestions();
  if (url.startsWith('veilcrypt://')) {
    const view = url.replace('veilcrypt://', '');
    openPanel(view === 'notes' ? 'notes' : view);
    return;
  }
  if (url === 'about:newtab' || url === 'about:blank') {
    tab.url = 'about:newtab'; tab.title = 'New Tab'; tab.favicon = ''; tab.suspended = false;
    if (tab.webview) { tab.webview.remove(); tab.webview = null; }
    if (!opts.keepActive) activateTab(tab.id);
    renderTabs(); syncChrome(); scheduleSessionSave();
    return;
  }
  if (/\.onion(\/|$|:)/i.test(url) && !state.torModeOn) {
    toast('This is a .onion address — it only works with Tor mode ON. Turning Tor on…', 6000);
    toggleTor(true).then(() => navigateTab(tab, url, opts));
    return;
  }
  const wv = ensureWebview(tab);
  const origin = Core.originOf(url);
  if (origin && origin !== tab.zoomOrigin) {
    tab.zoom = Core.zoomForSite(state.settings.siteZoom, url, state.settings.defaultPageZoom);
    tab.zoomOrigin = origin;
  }
  tab.url = url;
  if (!tab.title || tab.title === 'New Tab') tab.title = Core.hostOf(url) || url;
  tab.favicon = faviconFor(url);
  tab.suspended = false;
  tab.lastActiveAt = Date.now();
  if (!opts.keepActive) activateTab(tab.id);
  try { wv.src = url; } catch { wv.setAttribute('src', url); }
  renderTabs(); syncChrome(); scheduleSessionSave();
}

function activateTab(id) {
  const prev = activeTab();
  if (prev) prev.lastActiveAt = Date.now();
  // Split: activating the partner swaps panes instead of collapsing split.
  if (splitPartnerId && id === splitPartnerId && prev && prev.id !== id) {
    splitPartnerId = prev.id;
  }
  activeTabId = id;
  const tab = activeTab();
  if (tab) {
    tab.lastActiveAt = Date.now();
    if (tab.suspended && tab.url && tab.url !== 'about:newtab') {
      tab.suspended = false;
      navigateTab(tab, tab.url);
      toast('Tab restored from memory saver ', 1800);
    }
  }
  updateLayout();
  renderTabs();
  syncChrome();
  scheduleSessionSave();
}

function updateLayout() {
  const partner = splitPartnerId ? tabById(splitPartnerId) : null;
  const splitOn = !!(partner && partner.id !== activeTabId && (partner.webview || partner.suspended));
  if (!splitOn && splitPartnerId && !partner) splitPartnerId = null;
  $('content').classList.toggle('split', splitOn);
  $('split-divider').classList.toggle('hidden', !splitOn);
  $('split-btn').classList.toggle('active', splitOn);
  for (const t of tabs) {
    if (!t.webview) continue;
    const isMain = t.id === activeTabId;
    const isSplit = splitOn && t.id === splitPartnerId;
    t.webview.classList.toggle('hidden', !(isMain || isSplit));
    t.webview.classList.toggle('pane-main', splitOn && isMain);
    t.webview.classList.toggle('pane-split', !!isSplit);
  }
  const tab = activeTab();
  $('newtab').classList.toggle('hidden', !(tab && !tab.webview));
}

function closeTab(id, opts = {}) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const [tab] = tabs.splice(idx, 1);
  if (!opts.skipClosedStack && /^https?:\/\//.test(tab.url)) {
    closedTabs.unshift({ url: tab.url, title: tab.title, pinned: tab.pinned });
    closedTabs = closedTabs.slice(0, 25);
  }
  if (tab.webview) tab.webview.remove();
  if (splitPartnerId === id) splitPartnerId = null;
  if (!tabs.length) { createTab(); return; }
  if (activeTabId === id) activateTab(tabs[Math.max(0, idx - 1)].id);
  else { updateLayout(); renderTabs(); }
  scheduleSessionSave();
}
function closeOtherTabs(id) {
  for (const t of tabs.filter((x) => x.id !== id && !x.pinned)) closeTab(t.id);
  activateTab(id);
}
function closeTabsToRight(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  for (const t of tabs.slice(idx + 1).filter((x) => !x.pinned)) closeTab(t.id);
}
function duplicateTab(id) {
  const src = tabById(id) || activeTab();
  if (!src) return null;
  const idx = tabs.findIndex((t) => t.id === src.id);
  return createTab(src.url === 'about:newtab' ? null : src.url, { index: idx + 1, zoom: src.zoom, title: src.title });
}
function togglePin(id) {
  const tab = tabById(id);
  if (!tab) return;
  tab.pinned = !tab.pinned;
  tabs = [...tabs.filter((t) => t.pinned), ...tabs.filter((t) => !t.pinned)];
  renderTabs(); scheduleSessionSave();
  toast(tab.pinned ? 'Tab pinned ' : 'Tab unpinned', 1600);
}
function restoreClosedTab() {
  const item = closedTabs.shift();
  if (!item) { toast('No closed tab to restore.'); return; }
  createTab(item.url, { pinned: item.pinned, title: item.title });
}
function toggleSplit() {
  if (splitPartnerId) {
    splitPartnerId = null;
    updateLayout(); renderTabs();
    toast('Split view off', 1600);
    return;
  }
  const tab = activeTab();
  if (!tab || !tab.webview) { toast('Open a web page first, then split view duplicates it into a second pane.'); return; }
  const partner = createTab(tab.url, { activate: false, title: tab.title, zoom: tab.zoom });
  splitPartnerId = partner.id;
  updateLayout(); renderTabs();
  toast('Split view  — click the other tab to swap panes,  again to exit.', 3200);
}

function renderTabs() {
  const wrap = $('tabs');
  wrap.innerHTML = '';
  for (const tab of tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === activeTabId ? ' active' : '') +
      (tab.pinned ? ' pinned' : '') + (tab.suspended ? ' suspended' : '') +
      (tab.id === splitPartnerId ? ' split-partner' : '');
    el.setAttribute('role', 'tab');
    el.dataset.tabId = tab.id;
    el.draggable = true;
    el.title = (tab.pinned ? 'Pinned: ' : '') + (tab.title || 'New Tab') + '\n' + tab.url +
      (tab.suspended ? '\n(suspended by memory saver — click to restore)' : '');
    const icon = tab.loading
      ? '<span class="spinner"></span>'
      : (tab.favicon
        ? '<img class="tab-favicon" src="' + esc(tab.favicon) + '" alt="" data-fallback-icon="globe">'
        : '<span class="tab-favicon-fallback">' + Icon('globe', 'icon-sm') + '</span>');
    el.innerHTML = icon +
      (tab.pinned ? '<span class="tab-pin">' + Icon('pin', 'icon-xs') + '</span>' : '') +
      '<span class="tab-title">' + esc(tab.title || 'New Tab') + '</span>' +
      '<button class="tab-close" aria-label="Close tab" title="Close tab (Ctrl+W)">' + Icon('close', 'icon-xs') + '</button>';
    const favImg = el.querySelector('img[data-fallback-icon]');
    if (favImg) favImg.onerror = () => { favImg.outerHTML = '<span class="tab-favicon-fallback">' + Icon('globe', 'icon-sm') + '</span>'; };
    el.addEventListener('click', () => activateTab(tab.id));
    el.querySelector('.tab-close').addEventListener('click', (e) => { e.stopPropagation(); closeTab(tab.id); });
    el.addEventListener('auxclick', (e) => { if (e.button === 1 && !tab.pinned) closeTab(tab.id); });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); showTabContext(tab.id, e.clientX, e.clientY); });
    el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/veil-tab', String(tab.id)); });
    el.addEventListener('dragover', (e) => e.preventDefault());
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      const dragId = Number(e.dataTransfer.getData('text/veil-tab'));
      const from = tabs.findIndex((t) => t.id === dragId);
      const to = tabs.findIndex((t) => t.id === tab.id);
      if (from < 0 || to < 0 || from === to) return;
      const [moved] = tabs.splice(from, 1);
      tabs.splice(to, 0, moved);
      renderTabs(); scheduleSessionSave();
    });
    wrap.appendChild(el);
  }
}

function showTabContext(id, x, y) {
  const tab = tabById(id);
  if (!tab) return;
  const pop = $('tab-context');
  const item = (action, label, hint, iconName) =>
    '<button class="pop-item" data-tab-action="' + action + '">' + Icon(iconName || 'globe', 'icon-sm') + '<span class="grow">' + esc(label) + '</span>' +
    (hint ? '<span class="hint">' + esc(hint) + '</span>' : '') + '</button>';
  pop.innerHTML =
    item('duplicate', 'Duplicate tab', '', 'duplicate') +
    item('pin', tab.pinned ? 'Unpin tab' : 'Pin tab', '', 'pin') +
    item('reload', 'Reload', 'Ctrl+R', 'reload') +
    item('split', splitPartnerId ? 'Exit split view' : 'Split view with this tab', '', 'split') +
    item('copy-url', 'Copy page URL', '', 'link') +
    '<div class="context-sep"></div>' +
    item('close', 'Close tab', 'Ctrl+W', 'close') +
    item('close-others', 'Close other tabs', '', 'close') +
    item('close-right', 'Close tabs to the right', '', 'close') +
    item('restore', 'Reopen closed tab', 'Ctrl+Shift+T', 'undo');
  pop.style.left = Math.min(x, window.innerWidth - 285) + 'px';
  pop.style.top = Math.min(y, window.innerHeight - 340) + 'px';
  pop.classList.remove('hidden');
  pop.querySelectorAll('[data-tab-action]').forEach((b) => {
    b.onclick = () => {
      pop.classList.add('hidden');
      const a = b.dataset.tabAction;
      if (a === 'duplicate') duplicateTab(id);
      else if (a === 'pin') togglePin(id);
      else if (a === 'reload') { activateTab(id); const t = activeTab(); if (t && t.webview) t.webview.reload(); }
      else if (a === 'split') { activateTab(id); toggleSplit(); }
      else if (a === 'copy-url') { window.veil.copy(tab.url); toast('URL copied.'); }
      else if (a === 'close') closeTab(id);
      else if (a === 'close-others') closeOtherTabs(id);
      else if (a === 'close-right') closeTabsToRight(id);
      else if (a === 'restore') restoreClosedTab();
    };
  });
}

/* Tab search (Ctrl+Shift+A) */
function toggleTabSearch(force) {
  const pop = $('tab-search-pop');
  const show = typeof force === 'boolean' ? force : pop.classList.contains('hidden');
  pop.classList.toggle('hidden', !show);
  if (show) { $('tab-search-input').value = ''; renderTabSearch(''); $('tab-search-input').focus(); }
}
function renderTabSearch(q) {
  const query = String(q || '').toLowerCase();
  const list = tabs.filter((t) => !query || (t.title + ' ' + t.url).toLowerCase().includes(query));
  $('tab-search-list').innerHTML = list.length ? list.map((t) =>
    '<button class="pop-item" data-goto-tab="' + t.id + '">' +
    (t.favicon ? '<img class="tab-favicon" width="16" height="16" src="' + esc(t.favicon) + '" onerror="this.remove()">' : Icon('globe', 'icon-sm')) +
    '<span class="grow"><span class="t">' + esc(t.title) + (t.pinned ? ' (pinned)' : '') + (t.suspended ? ' (suspended)' : '') + '</span>' +
    '<div class="sub">' + esc(t.url) + '</div></span>' +
    (t.id === activeTabId ? '<span class="hint">active</span>' : '') + '</button>').join('')
    : '<p class="empty">No matching tab.</p>';
  $('tab-search-list').querySelectorAll('[data-goto-tab]').forEach((b) => {
    b.onclick = () => { toggleTabSearch(false); activateTab(Number(b.dataset.gotoTab)); };
  });
}

/* ================= Chrome sync ================= */
function shieldFor(url) {
  const origin = Core.originOf(url);
  return (state && state.shield && origin && state.shield[origin]) || { count: 0, hosts: [] };
}
function syncChrome() {
  const tab = activeTab();
  const wv = tab && tab.webview;
  let canBack = false; let canForward = false;
  try { canBack = !!(wv && wv.canGoBack()); canForward = !!(wv && wv.canGoForward()); } catch {}
  $('back-btn').disabled = !canBack;
  $('forward-btn').disabled = !canForward;
  $('reload-btn').innerHTML = Icon(tab && tab.loading ? 'stop' : 'reload');
  $('reload-btn').title = tab && tab.loading ? 'Stop loading' : 'Reload (Ctrl+R)';
  $('reload-btn').setAttribute('aria-label', tab && tab.loading ? 'Stop loading' : 'Reload');
  $('loading-bar').classList.toggle('hidden', !(tab && tab.loading));
  if (document.activeElement !== $('address')) {
    $('address').value = tab && tab.url !== 'about:newtab' ? tab.url : '';
  }
  const info = Core.securityInfo(tab ? tab.url : '', state && state.torModeOn);
  $('omni-icon').innerHTML = Icon(info.icon, 'icon-sm');
  $('omni-icon').title = info.label + ' — click for site information';
  const bookmarked = tab && library.bookmarks.some((b) => b.url === tab.url);
  $('star-btn').innerHTML = Icon(bookmarked ? 'star-filled' : 'star', 'icon-sm');
  $('star-btn').style.color = bookmarked ? 'var(--warn)' : '';
  const zoom = tab ? tab.zoom : Core.DEFAULT_PAGE_ZOOM;
  const defZoom = state ? Core.sanitizeDefaultPageZoom(state.settings.defaultPageZoom) : Core.DEFAULT_PAGE_ZOOM;
  $('zoom-badge').classList.toggle('hidden', zoom === defZoom);
  $('zoom-badge').textContent = Math.round(zoom * 100) + '%';
  $('zoom-badge').title = 'Zoom ' + Math.round(zoom * 100) + '% — click to reset to ' + Math.round(defZoom * 100) + '%';
  const zl = $('zoom-level-btn');
  if (zl) {
    zl.textContent = Math.round(zoom * 100) + '%';
    zl.classList.toggle('zoom-custom', zoom !== defZoom);
    zl.title = 'Page zoom ' + Math.round(zoom * 100) + '% — click to reset to default ' +
      Math.round(defZoom * 100) + '% (Ctrl+0). Ctrl+Plus bigger, Ctrl+Minus smaller, Ctrl+wheel on page.';
  }
  const siteShield = tab ? shieldFor(tab.url) : { count: 0 };
  $('blocked-count').textContent = siteShield.count || 0;
  $('shield-btn').title = 'Shield: ' + (siteShield.count || 0) + ' trackers blocked on this site · ' +
    (state ? state.blockedCount : 0) + ' total this session';
  document.title = (tab && tab.title && tab.title !== 'New Tab' ? tab.title + ' — ' : '') + 'VeilCrypt Browser';
}

async function recordHistory(tab) {
  if (!state || state.ghostMode || !state.settings.historyEnabled) return;
  if (!/^https?:\/\//.test(tab.url)) return;
  try {
    await window.veil.historyAdd({ title: tab.title || tab.url, url: tab.url });
    if (state.vault.unlocked) {
      await window.veil.vaultAdd('history', { title: tab.title || tab.url, url: tab.url });
    }
    scheduleLibraryRefresh();
  } catch {}
}
function scheduleLibraryRefresh() {
  clearTimeout(libraryTimer);
  libraryTimer = setTimeout(refreshLibrary, 600);
}
async function refreshLibrary() {
  try {
    library = await window.veil.libraryGet();
    renderBookmarksBar();
    renderNewTabLibrary();
    syncChrome();
  } catch {}
}

/* Session restore / crash recovery */
function sessionSnapshot(cleanExit) {
  return {
    cleanExit: !!cleanExit,
    activeIndex: Math.max(0, tabs.findIndex((t) => t.id === activeTabId)),
    tabs: tabs.map((t) => ({ url: t.url, title: t.title, pinned: t.pinned, zoom: t.zoom })),
  };
}
function scheduleSessionSave() {
  if (!state || state.ghostMode || !state.settings.restoreSession) return;
  clearTimeout(sessionSaveTimer);
  sessionSaveTimer = setTimeout(() => {
    window.veil.sessionSave(sessionSnapshot(false)).catch(() => {});
  }, 800);
}
function restoreSessionTabs(sess) {
  const list = (sess && sess.tabs || []).filter((t) => /^https?:\/\//.test(t.url) || t.url === 'about:newtab');
  if (!list.length) return false;
  for (const t of tabs) if (t.webview) t.webview.remove();
  tabs = []; activeTabId = null; splitPartnerId = null;
  list.forEach((t, i) => {
    createTab(t.url === 'about:newtab' ? null : t.url, {
      pinned: t.pinned, zoom: t.zoom, title: t.title, activate: i === (sess.activeIndex || 0),
    });
  });
  if (!activeTab()) activateTab(tabs[0].id);
  return true;
}

/* Memory saver */
function runMemorySaver() {
  if (!state || !state.settings.memorySaver) return;
  const ids = Core.tabsToSuspend(
    tabs.map((t) => ({ ...t, webviewAlive: !!t.webview })),
    { enabled: true, idleMinutes: state.settings.memorySaverMinutes, activeId: activeTabId, splitId: splitPartnerId });
  for (const id of ids) {
    const tab = tabById(id);
    if (tab && tab.webview) {
      tab.webview.remove();
      tab.webview = null;
      tab.suspended = true;
      tab.loading = false;
    }
  }
  if (ids.length) { renderTabs(); updateLayout(); }
}

/* ================= Status / theme ================= */
function applyTheme() {
  const pref = (state && state.settings.theme) || 'dark';
  const resolved = pref === 'system' ? (state && state.systemDark ? 'dark' : 'light') : pref;
  document.documentElement.dataset.theme = resolved;
}
function torLabel() {
  if (!state.torModeOn) return 'Tor: Off';
  const t = state.tor || {};
  if (t.state === 'connected') return 'Tor: On';
  if (t.state === 'connecting') return 'Tor: ' + (t.bootstrap || 0) + '%';
  if (t.state === 'failed') return 'Tor: Failed';
  return 'Tor: …';
}
function syncWindowState(win) {
  if (!state) return;
  if (win) state.window = win;
  const fs = !!(state.window && state.window.fullscreen);
  const btn = $('fullscreen-btn');
  if (btn) {
    btn.classList.toggle('active', fs);
    btn.innerHTML = Icon(fs ? 'fullscreen-exit' : 'fullscreen');
    btn.title = fs ? 'Exit full display (F11 or Esc)' : 'Full display (F11)';
    btn.setAttribute('aria-pressed', fs ? 'true' : 'false');
  }
  document.body.classList.toggle('fullscreen', fs);
}
async function toggleFullscreen() {
  try {
    const win = await window.veil.windowToggleFullscreen();
    syncWindowState(win);
    // Main also broadcasts window-state on enter/leave; re-sync shortly
    // after in case the OS transition finished after the IPC reply.
    setTimeout(async () => { try { syncWindowState(await window.veil.windowGetState()); } catch {} }, 350);
  } catch (e) { toast(cleanErr(e), 6000); }
}
function refreshStatus() {
  if (!state) return;
  applyTheme();
  syncWindowState();
  $('card-blocked-value').textContent = state.blockedCount;
  const torBtn = $('tor-btn');
  $('tor-label').textContent = torLabel();
  torBtn.className = 'pill ' + (!state.torModeOn ? 'tor-off'
    : state.tor.state === 'connected' ? 'tor-on'
    : state.tor.state === 'failed' ? 'tor-failed' : 'tor-connecting');
  $('card-tor-value').textContent = !state.torModeOn ? 'Off'
    : state.tor.state === 'connected' ? 'Connected'
    : state.tor.state === 'connecting' ? 'Connecting ' + (state.tor.bootstrap || 0) + '%'
    : 'Failed — blocked';
  $('card-tor-btn').textContent = state.torModeOn ? 'Turn off Tor' : 'Turn on Tor';
  $('card-vault-value').textContent = !state.vault.exists ? 'Not created' : state.vault.unlocked ? 'Unlocked' : 'Locked';
  $('card-mode-value').textContent = state.ghostMode ? 'Ghost' : 'Normal';
  $('card-ghost-btn').textContent = state.ghostMode ? 'Exit ghost mode' : 'Ghost mode';
  document.body.classList.toggle('ghost', !!state.ghostMode);
  $('mode-badge').classList.toggle('hidden', !state.ghostMode);
  $('ghost-btn').classList.toggle('active', !!state.ghostMode);
  $('vault-btn').innerHTML = Icon(state.vault.unlocked ? 'unlock' : 'lock');
  $('newtab-version').textContent = 'v' + state.version;
  renderBookmarksBar();
  syncChrome();
}
async function refreshState() {
  state = await window.veil.getState();
  refreshStatus();
  return state;
}

/* ================= Bookmarks bar + new tab ================= */
function renderBookmarksBar() {
  const bar = $('bookmarks-bar');
  const show = !!(state && state.settings.showBookmarksBar && library.bookmarks.length);
  bar.classList.toggle('hidden', !show);
  if (!show) { bar.innerHTML = ''; return; }
  const folders = [...new Set(library.bookmarks.map((b) => b.folder).filter(Boolean))];
  let html = '';
  const chip = (b) =>
    '<button class="bm-chip" data-bm-url="' + esc(b.url) + '" title="' + esc(b.title + '\n' + b.url) + '">' +
    '<img src="' + esc(faviconFor(b.url)) + '" alt="" onerror="this.remove()">' +
    '<span class="t">' + esc(b.title) + '</span></button>';
  html += library.bookmarks.filter((b) => !b.folder).slice(0, 24).map(chip).join('');
  for (const f of folders.slice(0, 8)) {
    html += '<span class="bm-folder">' + Icon('folder', 'icon-xs') + esc(f) + '</span>' +
      library.bookmarks.filter((b) => b.folder === f).slice(0, 10).map(chip).join('');
  }
  bar.innerHTML = html;
  bar.querySelectorAll('[data-bm-url]').forEach((b) => {
    b.onclick = (e) => {
      if (e.ctrlKey || e.metaKey) createTab(b.dataset.bmUrl);
      else navigateTab(activeTab() || createTab(), b.dataset.bmUrl);
    };
    b.onauxclick = (e) => { if (e.button === 1) createTab(b.dataset.bmUrl); };
  });
}
function renderShortcuts() {
  $('shortcuts').innerHTML = DEFAULT_SHORTCUTS.map(([label, url]) =>
    '<button class="shortcut" data-url="' + esc(url) + '">' +
    '<img src="' + esc(faviconFor(url)) + '" alt="" onerror="this.remove()">' + esc(label) + '</button>').join('');
  document.querySelectorAll('.shortcut').forEach((b) => {
    b.onclick = () => navigateTab(activeTab() || createTab(), b.dataset.url);
  });
}
function ntItem(item) {
  return '<button class="nt-item" data-nt-url="' + esc(item.url) + '">' +
    '<img src="' + esc(faviconFor(item.url)) + '" alt="" onerror="this.remove()">' +
    '<span class="grow"><span class="t">' + esc(item.title || item.url) + '</span>' +
    '<div class="sub">' + esc(Core.hostOf(item.url) || item.url) + '</div></span></button>';
}
function renderNewTabLibrary() {
  const recent = library.history.slice(0, 6);
  const bms = library.bookmarks.slice(0, 6);
  $('newtab-recent').innerHTML = recent.length ? recent.map(ntItem).join('')
    : '<p class="empty">No history yet.</p>';
  $('newtab-bookmarks').innerHTML = bms.length ? bms.map(ntItem).join('')
    : '<p class="empty">No bookmarks yet — press Ctrl+D on a page.</p>';
  document.querySelectorAll('[data-nt-url]').forEach((b) => {
    b.onclick = () => navigateTab(activeTab() || createTab(), b.dataset.ntUrl);
  });
}

/* ================= Omnibox suggestions ================= */
function hideSuggestions() {
  $('omni-suggestions').classList.add('hidden');
  suggItems = []; suggIndex = -1;
}
function showSuggestions() {
  const input = $('address').value;
  suggItems = Core.omniboxSuggestions(input, library.history, library.bookmarks,
    state.settings.searchEngine, 8);
  if (!suggItems.length) { hideSuggestions(); return; }
  suggIndex = 0;
  const icons = { search: 'find', go: 'globe', bookmark: 'star', history: 'history' };
  $('omni-suggestions').innerHTML = suggItems.map((s, i) =>
    '<button class="sugg-item' + (i === suggIndex ? ' sel' : '') + '" data-sugg="' + i + '">' +
    Icon(icons[s.type] || 'globe', 'icon-sm') + '<span class="grow"><span class="t">' + esc(s.title) + '</span>' +
    (s.url && s.type !== 'search' ? '<div class="sub">' + esc(s.url) + '</div>' : '') + '</span></button>').join('');
  $('omni-suggestions').classList.remove('hidden');
  $('omni-suggestions').querySelectorAll('[data-sugg]').forEach((b) => {
    b.onmousedown = (e) => { e.preventDefault(); pickSuggestion(Number(b.dataset.sugg)); };
  });
}
function moveSuggestion(delta) {
  if (!suggItems.length) return;
  suggIndex = (suggIndex + delta + suggItems.length) % suggItems.length;
  document.querySelectorAll('.sugg-item').forEach((el, i) => el.classList.toggle('sel', i === suggIndex));
}
function pickSuggestion(i) {
  const s = suggItems[i];
  hideSuggestions();
  if (!s) return;
  if (s.type === 'search') navigateTab(activeTab() || createTab(), $('address').value);
  else navigateTab(activeTab() || createTab(), s.url);
  $('address').blur();
}
function goFromAddress() {
  if (suggItems.length && suggIndex > 0) { pickSuggestion(suggIndex); return; }
  hideSuggestions();
  navigateTab(activeTab() || createTab(), $('address').value);
  $('address').blur();
}

/* ================= Error page ================= */
function showError(title, text, url, showTorBtn) {
  $('error-title').textContent = title;
  $('error-text').textContent = text;
  $('error-url').textContent = url || '';
  $('error-tor').classList.toggle('hidden', !showTorBtn);
  $('error-page').classList.remove('hidden');
}
function hideError() { $('error-page').classList.add('hidden'); }

/* ================= Tor / Ghost / Panic ================= */
async function toggleTor(force) {
  const on = typeof force === 'boolean' ? force : !state.torModeOn;
  if (on) toast('Starting Tor… pages stay blocked until Tor connects (fail-closed).', 6000);
  state = await window.veil.setTor(on);
  refreshStatus();
  if (on && state.tor.state === 'connected') {
    toast('Tor connected  Your IP is hidden from websites. Use “Check Tor” to verify.');
    const tab = activeTab();
    if (tab && tab.webview) tab.webview.reload();
  } else if (on && state.tor.state === 'failed') {
    toast(state.tor.message, 9000);
  } else if (!on) {
    toast('Tor mode off. Tabs now connect directly.');
    const tab = activeTab();
    if (tab && tab.webview) tab.webview.reload();
  }
}
function resetAllTabs() {
  for (const t of tabs) if (t.webview) t.webview.remove();
  tabs = []; activeTabId = null; splitPartnerId = null; closedTabs = [];
  createTab();
}
async function toggleGhost(force) {
  const on = typeof force === 'boolean' ? force : !state.ghostMode;
  state = await window.veil.setGhost(on);
  resetAllTabs();
  refreshStatus();
  toast(on
    ? 'Ghost mode  In-memory session: no history, cookies wiped when you exit ghost mode.'
    : 'Ghost mode off. Ghost session data was wiped.');
}
async function panic() {
  state = await window.veil.panic();
  if (state.ghostMode) state = await window.veil.setGhost(false);
  hideError();
  closePanel();
  hideSuggestions();
  resetAllTabs();
  await refreshLibrary();
  refreshStatus();
  toast('Panic done: all tabs closed, cookies/cache/history cleared, vault locked.');
}
async function bookmarkCurrent() {
  const tab = activeTab();
  if (!tab || !/^https?:\/\//.test(tab.url)) { toast('Open a web page first, then bookmark it.'); return; }
  if (state.ghostMode) { toast('Bookmarks are not saved in ghost mode.'); return; }
  const existing = library.bookmarks.find((b) => b.url === tab.url);
  if (existing) {
    await window.veil.bookmarkDelete(existing.id);
    await refreshLibrary();
    toast('Bookmark removed.');
    return;
  }
  await window.veil.bookmarkAdd({ title: tab.title || tab.url, url: tab.url });
  if (state.vault.unlocked) {
    try { await window.veil.vaultAdd('bookmarks', { title: tab.title || tab.url, url: tab.url }); } catch {}
  }
  await refreshLibrary();
  toast('Bookmarked  (Ctrl+D again to remove, Bookmarks panel to organise)');
}

/* ================= Panels ================= */
function openPanel(view) {
  panelView = view;
  $('panel').classList.remove('hidden');
  document.body.classList.add('panel-open'); // page shrinks beside sidebar, not under it
  renderPanel();
}
function closePanel() {
  panelView = null;
  $('panel').classList.add('hidden');
  document.body.classList.remove('panel-open');
}
function togglePanel(view) {
  if (panelView === view) closePanel(); else openPanel(view);
}

function toggleRow(key, label, desc) {
  const checked = state.settings[key] ? 'checked' : '';
  return '<div class="toggle-row"><div><div class="t-label">' + esc(label) + '</div>' +
    (desc ? '<div class="t-desc">' + esc(desc) + '</div>' : '') + '</div>' +
    '<label class="switch"><input type="checkbox" data-setting="' + key + '" ' + checked + '><span class="track"></span></label></div>';
}
function itemHtml(title, sub, actions) {
  return '<div class="item"><div class="item-title">' + esc(title) + '</div>' +
    '<div class="item-sub">' + esc(sub) + '</div><div class="item-actions">' + actions + '</div></div>';
}

function renderPanel() {
  const body = $('panel-body');
  const titles = {
    menu: 'Menu', settings: 'Settings', vault: 'Encrypted Vault', downloads: 'Downloads',
    help: 'Help, About & Security', history: 'History', bookmarks: 'Bookmarks',
    notes: 'Sidebar Notes', shield: 'Shield', site: 'Site information', reader: 'Reader & Summary',
  };
  $('panel-title').textContent = titles[panelView] || 'Menu';
  if (panelView === 'menu') body.innerHTML = menuHtml();
  else if (panelView === 'settings') body.innerHTML = settingsHtml();
  else if (panelView === 'downloads') body.innerHTML = downloadsHtml();
  else if (panelView === 'help') body.innerHTML = helpHtml();
  else if (panelView === 'history') body.innerHTML = historyHtml();
  else if (panelView === 'bookmarks') body.innerHTML = bookmarksHtml();
  else if (panelView === 'notes') body.innerHTML = notesHtml();
  else if (panelView === 'shield') body.innerHTML = shieldHtml();
  else if (panelView === 'site') { body.innerHTML = '<p>Loading site information…</p>'; renderSitePanel(); return; }
  else if (panelView === 'reader') { body.innerHTML = readerHtml(); }
  else if (panelView === 'vault') { body.innerHTML = '<p>Loading vault…</p>'; renderVault(); return; }
  bindPanel();
}

function menuHtml() {
  const item = (action, icon, label, hint) =>
    '<button class="menu-item" data-action="' + action + '">' + Icon(icon, 'icon-md') + '<span>' + esc(label) + '</span>' +
    (hint ? '<span class="hint">' + esc(hint) + '</span>' : '') + '</button>';
  const tab = activeTab();
  return item('new-tab', 'plus', 'New tab', 'Ctrl+T') +
    item('restore-tab', 'undo', 'Reopen closed tab', 'Ctrl+Shift+T') +
    item('palette', 'command', 'Command palette', 'Ctrl+K') +
    item('tab-search', 'layers', 'Search tabs', 'Ctrl+Shift+A') +
    '<div class="menu-sep"></div>' +
    item('history', 'history', 'History', 'Ctrl+H') +
    item('bookmarks', 'star', 'Bookmarks manager') +
    item('downloads', 'download', 'Downloads', 'Ctrl+J') +
    item('notes', 'notes', 'Sidebar notes') +
    item('vault', 'lock', 'Encrypted vault — passwords & secure notes') +
    '<div class="menu-sep"></div>' +
    item('reader', 'reader', 'Reader & local summary') +
    item('split', 'split', splitPartnerId ? 'Exit split view' : 'Split view (two panes)') +
    item('fullscreen', 'fullscreen', state.window && state.window.fullscreen ? 'Exit full display' : 'Full display', 'F11') +
    item('screenshot', 'camera', 'Screenshot page (PNG)') +
    item('save-pdf', 'doc', 'Save page as PDF', 'Ctrl+S') +
    item('print', 'print', 'Print…', 'Ctrl+P') +
    item('copy-link', 'link', 'Copy page link') +
    item('find', 'find', 'Find in page', 'Ctrl+F') +
    '<div class="menu-item">' + Icon('zoom-in', 'icon-md') + '<span>Zoom</span><span class="hint">' +
      '<button class="btn small" data-action="zoom-out" aria-label="Zoom out">' + Icon('minus', 'icon-sm') + '</button> ' +
      '<button class="btn small" data-action="zoom-reset">' + Math.round(((tab || {}).zoom || 1) * 100) + '%</button> ' +
      '<button class="btn small" data-action="zoom-in" aria-label="Zoom in">' + Icon('plus', 'icon-sm') + '</button></span></div>' +
    '<div class="menu-sep"></div>' +
    item('tor', 'tor', state.torModeOn ? 'Turn Tor mode OFF' : 'Turn Tor mode ON', torLabel()) +
    item('check-tor', 'check', 'Check Tor (check.torproject.org)') +
    item('new-identity', 'refresh', 'New Tor identity (clear data + fresh circuits)') +
    item('ghost', 'ghost', state.ghostMode ? 'Exit ghost mode (wipes ghost data)' : 'Ghost (private) mode', 'Ctrl+Shift+N') +
    item('shield', 'shield', 'Shield — trackers on this site', String(tab ? shieldFor(tab.url).count : 0)) +
    '<div class="menu-sep"></div>' +
    item('settings', 'settings', 'Settings') +
    item('update-check', 'update', 'Check for updates', 'v' + state.version) +
    item('help', 'help', 'Help, About & Security') +
    item('panic', 'warning', 'Panic — close all, clear data, lock vault', 'Ctrl+Shift+P');
}

function settingsHtml() {
  const s = state.settings;
  const sel = (key, options) => '<select data-setting-select="' + key + '">' +
    options.map(([v, l]) => '<option value="' + v + '"' + (String(s[key]) === String(v) ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select>';
  return '<h3>Appearance</h3>' +
    '<div class="field"><label>Theme</label>' + sel('theme', [['dark', 'Dark'], ['light', 'Light'], ['system', 'System']]) + '</div>' +
    toggleRow('showBookmarksBar', 'Show bookmarks bar', 'Ctrl+B toggles it quickly.') +
    '<div class="field"><label>Default page zoom (web pages big)</label>' + sel('defaultPageZoom', [['1', '100% — normal'], ['1.1', '110% — a bit bigger'], ['1.25', '125% — big (default)'], ['1.5', '150% — very big']]) +
      '<div class="t-desc">Applies to every site unless you zoom that site yourself (Ctrl+Plus / Ctrl+wheel) — per-site zoom is remembered. Ctrl+0 resets a site to this default.</div></div>' +
    toggleRow('startMaximized', 'Start maximized (full display)', 'Open filling the full display work area, like Chrome maximized. Turn off to restore the exact last window size and position. Press F11 anytime for true fullscreen.') +
    '<h3>Search & home</h3>' +
    '<div class="field"><label>Search engine (omnibox)</label>' + sel('searchEngine', [
      ['duckduckgo', 'DuckDuckGo (private default)'], ['google', 'Google'], ['bing', 'Bing'],
      ['brave', 'Brave Search'], ['startpage', 'Startpage']]) + '</div>' +
    '<div class="field"><label>Homepage (empty = new tab page)</label><input type="text" id="set-homepage" value="' + esc(s.homepage) + '" placeholder="https://example.com"></div>' +
    '<h3>Startup & performance</h3>' +
    toggleRow('restoreSession', 'Restore previous session on launch', 'Tabs are saved locally. After a crash you get a restore prompt instead of silent reopening.') +
    toggleRow('memorySaver', 'Memory saver (suspend inactive tabs)', 'Suspended tabs keep their title/URL and reload when clicked. Pinned, playing and split tabs are exempt.') +
    '<div class="field"><label>Suspend after (minutes inactive)</label><input type="number" id="set-memsaver" value="' + esc(s.memorySaverMinutes) + '" min="1" max="240"></div>' +
    toggleRow('checkUpdatesOnStartup', 'Check GitHub for updates on startup', 'Check only — VeilCrypt never installs silently. You open the release page yourself.') +
    '<div class="row"><button class="btn small" id="update-check-btn">Check for updates now</button><span id="update-status"></span></div>' +
    '<h3>Tor</h3>' +
    '<p>' + esc(state.tor && state.tor.message ? state.tor.message : 'Tor is off.') + '</p>' +
    '<p>Bundled Tor engine: ' + (state.tor && state.tor.bundled ? 'found  (official Tor Expert Bundle)' : 'not found — run scripts\\download-tor.ps1 or start Tor Browser') + '</p>' +
    '<div class="field"><label>Tor SOCKS port (bundled engine; external Tor on 9050/9150 is auto-detected)</label><input type="number" id="set-tor-port" value="' + esc(s.torSocksPort) + '" min="1024" max="65535"></div>' +
    '<div class="row"><button class="btn" data-action="check-tor">Check Tor</button><button class="btn" data-action="new-identity">New identity</button></div>' +
    '<h3>Privacy</h3>' +
    toggleRow('blockTrackers', 'Block ads & trackers', 'Built-in list: ' + state.builtinBlocklistCount + ' domains' + (state.easyList.count ? ' + EasyList: ' + state.easyList.count + ' domains (updated ' + String(state.easyList.updatedAt).slice(0, 10) + ')' : '')) +
    '<div class="row" style="margin:10px 0"><button class="btn small" id="easylist-btn">Fetch / update EasyList</button><span id="easylist-status"></span></div>' +
    toggleRow('blockThirdPartyCookies', 'Block third-party cookies', 'Stops cross-site tracking cookies.') +
    toggleRow('httpsOnly', 'HTTPS upgrade (HTTPS-Only mode)', 'Upgrades http:// to https:// (except .onion and localhost).') +
    toggleRow('doNotTrack', 'Send Do-Not-Track header') +
    toggleRow('globalPrivacyControl', 'Send Global Privacy Control (Sec-GPC) header') +
    toggleRow('referrerTrim', 'Trim referrer cross-site', 'Other sites only see the origin, not the full page URL.') +
    toggleRow('historyEnabled', 'Save browsing history', 'Stored in the local library (and mirrored into the encrypted vault while it is unlocked). Never in ghost mode.') +
    toggleRow('fingerprintNoise', 'Fingerprint noise (experimental)', 'Canvas readback jitter + coarse CPU/RAM values. May break a few sites; reduces some fingerprint signals, not full anonymity.') +
    '<div class="field" style="margin-top:12px"><label>Site permissions (camera, microphone, location, notifications…)</label>' +
      sel('permissionMode', [['ask', 'Ask each site (default deny until you allow)'], ['deny', 'Always deny']]) + '</div>' +
    '<div class="row"><button class="btn small" id="permissions-reset-btn">Reset allowed permissions</button></div>' +
    '<div class="field" style="margin-top:12px"><label>User-agent preset</label>' + sel('userAgentPreset', [['default', 'Default (Chromium, Electron tag removed)'], ['chrome-win', 'Generic Windows Chrome'], ['firefox-win', 'Generic Windows Firefox']]) + '</div>' +
    '<div class="field"><label>WebRTC leak protection (applies after restart)</label>' + sel('webrtcPolicy', [['disable_non_proxied_udp', 'Strong: disable non-proxied UDP (recommended)'], ['default_public_interface_only', 'Medium: public interface only'], ['default', 'Off: browser default']]) + '</div>' +
    '<h3>Clear browsing data</h3>' +
    '<label class="check-row"><input type="checkbox" id="clear-cache" checked> Cached images and files</label>' +
    '<label class="check-row"><input type="checkbox" id="clear-cookies" checked> Cookies and site data</label>' +
    '<label class="check-row"><input type="checkbox" id="clear-history" checked> Browsing history</label>' +
    '<label class="check-row"><input type="checkbox" id="clear-downloads"> Download records (files stay on disk)</label>' +
    '<div class="row" style="margin-top:8px"><button class="btn danger" id="clear-data-btn">Clear selected data</button></div>' +
    '<h3>Vault</h3>' +
    '<div class="field"><label>Auto-lock vault after (minutes, 0 = never)</label><input type="number" id="set-autolock" value="' + esc(s.autoLockMinutes) + '" min="0" max="1440"></div>' +
    '<h3>Downloads</h3>' +
    '<p class="mono">' + esc(state.downloadDir) + '</p>' +
    toggleRow('askDownloadLocation', 'Ask where to save each file') +
    '<div class="row"><button class="btn small" id="download-dir-btn">Choose download folder…</button></div>' +
    '<h3>Danger zone</h3>' +
    '<p>Wipe everything deletes the vault file (passwords, secure notes), history, bookmarks, sidebar notes, cookies, cache and the EasyList cache. This cannot be undone.</p>' +
    '<div class="field"><label>Type WIPE to confirm</label><input type="text" id="wipe-input" placeholder="WIPE"></div>' +
    '<button class="btn danger" id="wipe-btn">Wipe everything</button>' +
    '<div class="error-msg" id="settings-error"></div>';
}

function historyHtml() {
  return '<div class="field"><input class="search-box" id="history-search" type="text" placeholder="Search history…" autocomplete="off"></div>' +
    '<div class="row" style="margin-bottom:12px"><button class="btn danger small" id="history-clear-all">Clear all history</button>' +
    '<span class="mono">' + library.history.length + ' entries</span></div>' +
    '<div id="history-list">' + historyListHtml(library.history) + '</div>';
}
function historyListHtml(list) {
  if (!list.length) return '<p class="empty">No history entries.</p>';
  return list.slice(0, 200).map((h) => itemHtml(h.title || h.url,
    h.url + ' · ' + String(h.lastVisitAt || h.createdAt || '').slice(0, 16).replace('T', ' ') +
    (h.visitCount > 1 ? ' · ' + h.visitCount + ' visits' : ''),
    '<button class="btn small" data-open-url="' + esc(h.url) + '">Open</button>' +
    '<button class="btn small" data-history-delete="' + h.id + '">Delete</button>')).join('');
}

function bookmarksHtml() {
  const editing = editingBookmarkId ? library.bookmarks.find((b) => b.id === editingBookmarkId) : null;
  return '<h3>' + (editing ? 'Edit bookmark' : 'Add bookmark') + '</h3>' +
    '<div class="field"><label>Title</label><input type="text" id="bm-title" value="' + esc(editing ? editing.title : '') + '"></div>' +
    '<div class="field"><label>URL</label><input type="text" id="bm-url" placeholder="https://example.com" value="' + esc(editing ? editing.url : '') + '"></div>' +
    '<div class="field"><label>Folder (optional)</label><input type="text" id="bm-folder" placeholder="Work / Study / …" value="' + esc(editing ? editing.folder : '') + '"></div>' +
    '<div class="field"><label>Tags (comma separated)</label><input type="text" id="bm-tags" value="' + esc(editing ? (editing.tags || []).join(', ') : '') + '"></div>' +
    '<div class="row"><button class="btn primary" id="bm-save">' + (editing ? 'Save changes' : 'Add bookmark') + '</button>' +
    (editing ? '<button class="btn" id="bm-cancel-edit">Cancel</button>' : '') + '</div>' +
    '<div class="error-msg" id="bm-error"></div>' +
    '<h3>Import / export</h3>' +
    '<div class="row"><button class="btn small" id="bm-import">Import (Chrome/Firefox HTML or JSON)…</button>' +
    '<button class="btn small" id="bm-export-html">Export HTML</button>' +
    '<button class="btn small" id="bm-export-json">Export JSON</button></div>' +
    '<div class="ok-msg" id="bm-status"></div>' +
    '<h3>Saved (' + library.bookmarks.length + ')</h3>' +
    '<div class="field"><input class="search-box" id="bm-search" type="text" placeholder="Search bookmarks…" autocomplete="off"></div>' +
    '<div id="bm-list">' + bookmarkListHtml(library.bookmarks) + '</div>';
}
function bookmarkListHtml(list) {
  if (!list.length) return '<p class="empty">No bookmarks yet. Press Ctrl+D on a page.</p>';
  return list.map((b) => itemHtml(b.title,
    b.url + (b.folder ? ' ·  ' + b.folder : ''),
    '<button class="btn small" data-open-url="' + esc(b.url) + '">Open</button>' +
    '<button class="btn small" data-bm-edit="' + b.id + '">Edit</button>' +
    '<button class="btn small" data-bm-delete="' + b.id + '">Delete</button>' +
    (b.tags || []).map((t) => '<span class="tag">' + esc(t) + '</span>').join(''))).join('');
}

function downloadsHtml() {
  if (!state.downloads.length) return '<p class="empty">No downloads yet.</p>';
  return state.downloads.map((d) => {
    const pct = d.total > 0 ? Math.round(100 * d.received / d.total) : 0;
    const size = d.total > 0 ? Core.formatBytes(d.received) + ' / ' + Core.formatBytes(d.total) + ' (' + pct + '%)' : Core.formatBytes(d.received);
    const status = d.state === 'progressing' ? (d.paused ? 'paused' : 'downloading') : d.state;
    return '<div class="item"><div class="item-title">' + esc(d.filename) + '</div>' +
      '<div class="item-sub">' + esc(status) + ' · ' + size + '<br>' + esc(d.path || d.url) + '</div>' +
      (d.state === 'progressing' ? '<div class="progress"><div style="width:' + pct + '%"></div></div>' : '') +
      '<div class="item-actions">' +
      (d.state === 'progressing' && !d.paused ? '<button class="btn small" data-dl-control="pause|' + d.id + '">Pause</button>' : '') +
      (d.state === 'progressing' && d.paused ? '<button class="btn small" data-dl-control="resume|' + d.id + '">Resume</button>' : '') +
      (d.state === 'progressing' ? '<button class="btn small" data-dl-control="cancel|' + d.id + '">Cancel</button>' : '') +
      (d.state === 'completed' ? '<button class="btn small" data-dl-open="' + esc(d.path) + '">Open file</button>' : '') +
      '<button class="btn small" data-dl-folder="' + esc(d.path) + '">Open folder</button>' +
      (d.state !== 'progressing' ? '<button class="btn small" data-dl-control="remove|' + d.id + '">Remove</button>' : '') +
      '</div></div>';
  }).join('') + '<button class="btn" id="downloads-clear">Clear finished</button>';
}

function notesHtml() {
  if (state.ghostMode) return '<p class="empty">Sidebar notes are disabled in ghost mode (nothing is saved).</p>';
  const notes = library.notes;
  return '<p>Quick notes, saved locally on this PC. For secrets use <strong>Vault → Secure notes</strong> (encrypted).</p>' +
    '<div class="row" style="margin-bottom:12px"><button class="btn primary small" id="note-new">+ New note</button></div>' +
    (notes.length ? notes.map((n) =>
      '<div class="item note-card"><div class="item-title">' + esc(n.title) + '</div>' +
      '<div class="item-sub">' + esc(String(n.updatedAt || '').slice(0, 16).replace('T', ' ')) + '</div>' +
      '<textarea rows="4" data-note-body="' + n.id + '" placeholder="Write… (auto-saves)">' + esc(n.body) + '</textarea>' +
      '<div class="item-actions"><button class="btn small" data-note-copy="' + n.id + '">Copy</button>' +
      '<button class="btn small" data-note-delete="' + n.id + '">Delete</button></div></div>').join('')
      : '<p class="empty">No notes yet.</p>');
}

function shieldHtml() {
  const tab = activeTab();
  const site = tab ? shieldFor(tab.url) : { count: 0, hosts: [] };
  const host = tab ? Core.hostOf(tab.url) : '';
  return '<p><strong>' + esc(host || 'New tab') + '</strong></p>' +
    '<div class="card" style="margin-bottom:14px"><div class="card-title">Trackers blocked on this site</div>' +
    '<div class="card-value">' + site.count + '</div>' +
    '<p style="margin:0">' + state.blockedCount + ' blocked total this session</p></div>' +
    toggleRow('blockTrackers', 'Block ads & trackers') +
    toggleRow('httpsOnly', 'HTTPS upgrade') +
    toggleRow('blockThirdPartyCookies', 'Block third-party cookies') +
    '<h3>Blocked domains here</h3>' +
    (site.hosts.length ? site.hosts.map((h) =>
      '<div class="shield-host"><span class="mono">' + esc(h) + '</span><span>blocked</span></div>').join('')
      : '<p class="empty">Nothing blocked on this site yet.</p>') +
    '<h3>Connection</h3><p>' + esc(Core.securityInfo(tab ? tab.url : '', state.torModeOn).label) + '</p>' +
    '<div class="row"><button class="btn small" data-action="site-info">Site information</button>' +
    '<button class="btn small" data-action="settings">All privacy settings</button></div>';
}

async function renderSitePanel() {
  const tab = activeTab();
  const body = $('panel-body');
  if (!tab || !/^https?:\/\//.test(tab.url)) {
    body.innerHTML = '<p class="empty">Open a web page to see site information.</p>';
    return;
  }
  const info = Core.securityInfo(tab.url, state.torModeOn);
  const origin = Core.originOf(tab.url);
  let allowed = [];
  try { allowed = (await window.veil.permissionsList()).filter((k) => k.startsWith(origin + '|')); } catch {}
  body.innerHTML =
    '<p class="site-info-icon">' + Icon(info.icon, 'icon-xl') + '</p>' +
    '<p><strong>' + esc(Core.hostOf(tab.url)) + '</strong></p>' +
    '<p>' + esc(info.label) + '</p>' +
    '<p class="mono">' + esc(tab.url) + '</p>' +
    '<div class="row" style="margin:12px 0"><button class="btn small" id="site-copy">Copy link</button>' +
    '<button class="btn small" id="site-bookmark">' + (library.bookmarks.some((b) => b.url === tab.url) ? 'Remove bookmark' : 'Bookmark') + '</button></div>' +
    '<h3>Tor</h3><p>' + (state.torModeOn
      ? 'Tor mode ON (' + esc(state.tor.state) + ') — this site sees a Tor exit IP, not yours.'
      : 'Tor mode OFF — this site sees your real IP. Turn Tor on for IP hiding.') + '</p>' +
    '<h3>Trackers</h3><p>' + shieldFor(tab.url).count + ' blocked on this site this session.</p>' +
    '<h3>Permissions allowed this run</h3>' +
    (allowed.length ? allowed.map((k) => '<div class="shield-host"><span class="mono">' + esc(k.split('|')[1]) + '</span><span>allowed</span></div>').join('')
      : '<p>None. Camera/mic/location/notifications are denied unless you allow them.</p>') +
    '<div class="row"><button class="btn small" id="site-perm-reset">Reset permissions</button>' +
    '<button class="btn small" data-action="shield">Open Shield</button></div>';
  bindPanel();
  if ($('site-copy')) $('site-copy').onclick = async () => { await window.veil.copy(tab.url); toast('Link copied.'); };
  if ($('site-bookmark')) $('site-bookmark').onclick = async () => { await bookmarkCurrent(); renderSitePanel(); };
  if ($('site-perm-reset')) $('site-perm-reset').onclick = async () => { await window.veil.permissionsReset(); toast('Permissions reset — sites must ask again.'); renderSitePanel(); };
}

function readerHtml() {
  if (!readerData) return '<p class="empty">Loading reader…</p>';
  const r = readerData;
  return '<p><strong>' + esc(r.title) + '</strong></p>' +
    '<p class="mono">' + esc(r.url) + '</p>' +
    '<p>' + r.wordCount + ' words · ~' + r.readingMinutes + ' min read · summary is local extractive (no AI, no network)</p>' +
    '<div class="summary-box"><strong>Summary</strong><br>' + esc(r.summary || 'Not enough text to summarise.') + '</div>' +
    '<div class="row" style="margin-bottom:14px"><button class="btn small" id="reader-copy-summary">Copy summary</button>' +
    '<button class="btn small" id="reader-copy-text">Copy full text</button>' +
    '<button class="btn small" id="reader-save-note">Save summary to notes</button></div>' +
    '<div class="reader-body">' + r.paragraphs.map((p) => '<p>' + esc(p) + '</p>').join('') + '</div>';
}
async function openReader() {
  const tab = activeTab();
  if (!tab || !tab.webview) { toast('Open a web page first, then Reader.'); return; }
  readerData = null;
  openPanel('reader');
  try {
    const extracted = await tab.webview.executeJavaScript(`(() => {
      const pick = (sel) => [...document.querySelectorAll(sel)]
        .map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim())
        .filter((t) => t.length > 40);
      let paras = pick('article p, main p, [role="main"] p');
      if (paras.join(' ').length < 400) paras = pick('p');
      const seen = new Set(); paras = paras.filter((t) => !seen.has(t) && seen.add(t));
      return { title: document.title || location.href, url: location.href, paragraphs: paras.slice(0, 120) };
    })()`);
    const text = extracted.paragraphs.join('\n\n');
    const sum = Core.summarizeText(text, 5);
    readerData = { ...extracted, ...sum };
  } catch (e) {
    readerData = { title: tab.title, url: tab.url, paragraphs: [], summary: '', wordCount: 0, readingMinutes: 1 };
    toast('Reader could not extract this page: ' + cleanErr(e), 6000);
  }
  if (panelView === 'reader') renderPanel();
}

function helpHtml() {
  const rows = [
    ['Ctrl+T / Ctrl+W', 'New tab / close tab'], ['Ctrl+Shift+T', 'Reopen closed tab'],
    ['Ctrl+K', 'Command palette'], ['Ctrl+Shift+A', 'Search tabs'],
    ['Ctrl+L', 'Focus address bar'], ['Ctrl+D', 'Bookmark / unbookmark'],
    ['Ctrl+H / Ctrl+J', 'History / downloads'], ['Ctrl+B', 'Bookmarks bar on/off'],
    ['Ctrl+F', 'Find in page'], ['Ctrl+R / F5', 'Reload'],
    ['Alt+← / Alt+→', 'Back / forward'], ['Ctrl+Tab / Ctrl+1–9', 'Switch tabs'],
    ['Ctrl+P / Ctrl+S', 'Print / save as PDF'], ['Ctrl+ + / − / 0', 'Page zoom (default 125%)'], ['Ctrl+wheel', 'Page zoom in / out'],
    ['Ctrl+Shift+N', 'Ghost (private) mode'],
    ['F11 / Esc', 'Full display (fullscreen) on / off'],
    ['Ctrl+Shift+P', 'Panic: close all, clear data, lock vault'],
  ].map(([k, v]) => '<tr><td>' + esc(k) + '</td><td>' + esc(v) + '</td></tr>').join('');
  return '<h3>About</h3>' +
    '<p><strong>VeilCrypt Browser v' + esc(state.version) + ' Professional</strong> — Professional. Powerful. Private.</p>' +
    '<p>A Chromium-based (Electron) professional browser built by Shiboshree Roy, Qodora Software Solution Service Ltd. (Dhaka, Bangladesh). Original branding — not affiliated with Google Chrome.</p>' +
    '<div class="row"><button class="btn small" id="help-update-btn">Check for updates</button><span id="help-update-status"></span></div>' +
    '<h3>What Tor mode does</h3>' +
    '<p>All tab traffic goes through the Tor network (SOCKS5, remote DNS), so websites see a Tor exit-node IP instead of yours, and .onion sites work. If Tor cannot connect, pages are <strong>blocked</strong> (fail-closed) — they never silently load directly.</p>' +
    '<h3>Honest limits — read this</h3>' +
    '<p>• VeilCrypt is <strong>not</strong> the Tor Browser and does not claim stronger anonymity than Tor. Tor Browser has extra anti-fingerprinting hardening a Chromium-based browser cannot fully copy.</p>' +
    '<p>• No browser makes you 100% anonymous. Logging into your own accounts, downloading and opening files, or posting identifying details can still reveal you.</p>' +
    '<p>• History, bookmarks and sidebar notes are stored locally in your profile (like Chrome). Passwords and secure notes belong in the <strong>encrypted vault</strong> (AES-256-GCM + scrypt). If you forget the master password, nobody can recover it.</p>' +
    '<p>• Reader summary is local extractive summarisation — no AI model, no API key, nothing leaves your PC.</p>' +
    '<p>• Certificate errors are always blocked. There is no “proceed anyway” button — that is deliberate.</p>' +
    '<p>• The Windows build is unsigned, so SmartScreen may warn on first run. Verify the SHA-256 from the release before running.</p>' +
    '<h3>Keyboard shortcuts</h3><table class="shortcuts">' + rows + '</table>' +
    '<h3>First steps</h3>' +
    '<p>1. Create your vault (lock icon) with a strong master password.<br>2. Turn on Tor (Tor button), wait for 100%, then open “Check Tor”.<br>3. Press Ctrl+K to see every power command.<br>4. Use Ghost mode (ghost icon) for sessions that must leave no trace.<br>5. Panic button (warning icon) wipes the session instantly.</p>';
}

/* ================= Vault panel (preserved from v1) ================= */
async function renderVault() {
  const body = $('panel-body');
  if (!state.vault.exists) {
    body.innerHTML = '<p>Create your encrypted vault. Passwords and secure notes are stored only inside it, encrypted with <strong>AES-256-GCM</strong> and a <strong>scrypt</strong>-derived key from your master password.</p>' +
      '<p><strong>Warning:</strong> if you forget the master password, the vault cannot be recovered.</p>' +
      '<div class="field"><label>Master password (min 8 characters)</label><input type="password" id="vault-pw" autocomplete="new-password"></div>' +
      '<div class="field"><label>Repeat master password</label><input type="password" id="vault-pw2" autocomplete="new-password"></div>' +
      '<button class="btn primary" id="vault-create-btn">Create encrypted vault</button>' +
      '<div class="error-msg" id="vault-error"></div>';
    $('vault-create-btn').onclick = async () => {
      const pw = $('vault-pw').value;
      if (pw !== $('vault-pw2').value) { $('vault-error').textContent = 'Passwords do not match.'; return; }
      try { await window.veil.vaultCreate(pw); await refreshState(); renderVault(); toast('Vault created and unlocked '); }
      catch (e) { $('vault-error').textContent = cleanErr(e); }
    };
    return;
  }
  if (!state.vault.unlocked) {
    body.innerHTML = '<p>Vault is <strong>locked</strong>. Enter your master password to unlock passwords and secure notes.</p>' +
      '<div class="field"><label>Master password</label><input type="password" id="vault-pw" autocomplete="current-password"></div>' +
      '<button class="btn primary" id="vault-unlock-btn">Unlock vault</button>' +
      '<div class="error-msg" id="vault-error"></div>';
    const unlock = async () => {
      try { await window.veil.vaultUnlock($('vault-pw').value); await refreshState(); renderVault(); toast('Vault unlocked '); }
      catch (e) { $('vault-error').textContent = cleanErr(e); }
    };
    $('vault-unlock-btn').onclick = unlock;
    $('vault-pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') unlock(); });
    $('vault-pw').focus();
    return;
  }
  let data;
  try { data = await window.veil.vaultData(); }
  catch (e) { body.innerHTML = '<p class="error-msg">' + esc(cleanErr(e)) + '</p>'; return; }
  const sections = [['bookmarks', 'Bookmarks', 'star'], ['history', 'History', 'history'], ['passwords', 'Passwords', 'key'], ['notes', 'Notes', 'pencil']];
  let html = '<div class="vault-tabs">' + sections.map(([k, l, ic]) =>
    '<button class="vault-tab' + (vaultSection === k ? ' active' : '') + '" data-vault-section="' + k + '">' + Icon(ic, 'icon-sm') + l + ' (' + data[k].length + ')</button>').join('') + '</div>';

  if (vaultSection === 'bookmarks') {
    html += '<div class="field"><label>Title</label><input type="text" id="bm-title"></div>' +
      '<div class="field"><label>URL</label><input type="text" id="bm-url" placeholder="https://example.com"></div>' +
      '<button class="btn primary" id="bm-add">Add bookmark</button><h3>Saved</h3>' +
      (data.bookmarks.length ? data.bookmarks.map(b => itemHtml(b.title, b.url,
        '<button class="btn small" data-open-url="' + esc(b.url) + '">Open</button>' +
        '<button class="btn small" data-vault-delete="bookmarks|' + b.id + '">Delete</button>')).join('')
        : '<p class="empty">No bookmarks yet. Use the star button in the address bar.</p>');
  } else if (vaultSection === 'history') {
    html += '<p>History lives only inside this encrypted vault' + (state.settings.historyEnabled ? '' : ' (currently disabled in Settings)') + '.</p>' +
      '<button class="btn danger" id="history-clear">Clear all history</button><h3>Recent</h3>' +
      (data.history.length ? data.history.slice(0, 100).map(h => itemHtml(h.title, h.url + ' · ' + String(h.createdAt).slice(0, 16).replace('T', ' '),
        '<button class="btn small" data-open-url="' + esc(h.url) + '">Open</button>' +
        '<button class="btn small" data-vault-delete="history|' + h.id + '">Delete</button>')).join('')
        : '<p class="empty">No history recorded.</p>');
  } else if (vaultSection === 'passwords') {
    html += '<div class="field"><label>Site</label><input type="text" id="pw-site" placeholder="example.com"></div>' +
      '<div class="field"><label>Username / email</label><input type="text" id="pw-user"></div>' +
      '<div class="field"><label>Password</label><input type="text" id="pw-pass"></div>' +
      '<div class="row"><label>Length <input type="number" id="pw-len" value="20" min="8" max="64" style="width:64px"></label>' +
      '<label><input type="checkbox" id="pw-symbols" checked> Symbols</label>' +
      '<button class="btn small" id="pw-generate">Generate</button>' +
      '<button class="btn small" id="pw-copy-gen">Copy</button></div>' +
      '<div style="margin-top:10px"><button class="btn primary" id="pw-add">Save password</button></div><h3>Saved</h3>' +
      (data.passwords.length ? data.passwords.map(p => itemHtml(p.site, p.username,
        '<button class="btn small" data-pw-show="' + p.id + '">Show</button>' +
        '<button class="btn small" data-pw-copy="' + p.id + '">Copy password</button>' +
        '<button class="btn small" data-vault-delete="passwords|' + p.id + '">Delete</button>' +
        '<span class="mono" id="pw-shown-' + p.id + '"></span>')).join('')
        : '<p class="empty">No saved passwords yet.</p>');
  } else if (vaultSection === 'notes') {
    html += '<div class="field"><label>Title</label><input type="text" id="note-title"></div>' +
      '<div class="field"><label>Note</label><textarea id="note-body" rows="5"></textarea></div>' +
      '<button class="btn primary" id="note-add">Save secure note</button><h3>Saved</h3>' +
      (data.notes.length ? data.notes.map(n => itemHtml(n.title, n.body,
        '<button class="btn small" data-note-copy="' + n.id + '">Copy</button>' +
        '<button class="btn small" data-vault-delete="notes|' + n.id + '">Delete</button>')).join('')
        : '<p class="empty">No secure notes yet.</p>');
  }
  html += '<h3>Vault controls</h3>' +
    '<div class="field"><label>New master password</label><input type="password" id="vault-new-pw"></div>' +
    '<div class="row"><button class="btn" id="vault-change-btn">Change password</button>' +
    '<button class="btn danger" id="vault-lock-btn">Lock vault now</button></div>' +
    '<div class="error-msg" id="vault-error"></div>';
  body.innerHTML = html;

  body.querySelectorAll('[data-vault-section]').forEach(b => b.onclick = () => { vaultSection = b.dataset.vaultSection; renderVault(); });
  body.querySelectorAll('[data-open-url]').forEach(b => b.onclick = () => { closePanel(); createTab(b.dataset.openUrl); });
  body.querySelectorAll('[data-vault-delete]').forEach(b => b.onclick = async () => {
    const [kind, id] = b.dataset.vaultDelete.split('|');
    await window.veil.vaultDelete(kind, id); await refreshState(); renderVault();
  });
  const byId = (id) => data.passwords.find(p => p.id === id);
  body.querySelectorAll('[data-pw-show]').forEach(b => b.onclick = () => {
    const el = $('pw-shown-' + b.dataset.pwShow);
    el.textContent = el.textContent ? '' : byId(b.dataset.pwShow).password;
  });
  body.querySelectorAll('[data-pw-copy]').forEach(b => b.onclick = async () => { await window.veil.copy(byId(b.dataset.pwCopy).password); toast('Password copied.'); });
  body.querySelectorAll('[data-note-copy]').forEach(b => b.onclick = async () => {
    const n = data.notes.find(x => x.id === b.dataset.noteCopy);
    await window.veil.copy(n.body); toast('Note copied.');
  });
  if ($('bm-add')) $('bm-add').onclick = async () => {
    const url = normalizeInput($('bm-url').value);
    if (!url) return;
    await window.veil.vaultAdd('bookmarks', { title: $('bm-title').value || url, url });
    await refreshState(); renderVault();
  };
  if ($('history-clear')) $('history-clear').onclick = async () => { await window.veil.vaultClearHistory(); await refreshState(); renderVault(); };
  if ($('pw-generate')) $('pw-generate').onclick = async () => {
    $('pw-pass').value = await window.veil.generatePassword(Number($('pw-len').value) || 20, $('pw-symbols').checked);
  };
  if ($('pw-copy-gen')) $('pw-copy-gen').onclick = async () => { await window.veil.copy($('pw-pass').value); toast('Copied.'); };
  if ($('pw-add')) $('pw-add').onclick = async () => {
    if (!$('pw-site').value.trim() || !$('pw-pass').value) { $('vault-error').textContent = 'Site and password are required.'; return; }
    await window.veil.vaultAdd('passwords', { site: $('pw-site').value.trim(), username: $('pw-user').value.trim(), password: $('pw-pass').value });
    await refreshState(); renderVault(); toast('Password saved in encrypted vault ');
  };
  if ($('note-add')) $('note-add').onclick = async () => {
    if (!$('note-body').value.trim()) { $('vault-error').textContent = 'Note is empty.'; return; }
    await window.veil.vaultAdd('notes', { title: $('note-title').value.trim() || 'Untitled note', body: $('note-body').value });
    await refreshState(); renderVault();
  };
  $('vault-lock-btn').onclick = async () => { await window.veil.vaultLock(); await refreshState(); renderVault(); };
  $('vault-change-btn').onclick = async () => {
    try { await window.veil.vaultChangePassword($('vault-new-pw').value); toast('Master password changed '); renderVault(); }
    catch (e) { $('vault-error').textContent = cleanErr(e); }
  };
}

/* ================= Actions ================= */
let siteZoomSaveTimer = null;
function persistSiteZoom(tab) {
  const origin = Core.originOf(tab && tab.url);
  if (!origin || !state || state.ghostMode) return;
  state.settings.siteZoom = { ...(state.settings.siteZoom || {}), [origin]: tab.zoom };
  clearTimeout(siteZoomSaveTimer);
  siteZoomSaveTimer = setTimeout(() => {
    window.veil.setSettings({ siteZoom: state.settings.siteZoom })
      .then((st) => { state.settings.siteZoom = st.settings.siteZoom; })
      .catch(() => {});
  }, 350);
}
function applyTabZoom(tab) {
  if (tab && tab.webview) try { tab.webview.setZoomFactor(tab.zoom); } catch {}
}
function setZoom(delta, reset, targetTab) {
  const tab = targetTab || activeTab();
  if (!tab) return;
  const defZoom = Core.sanitizeDefaultPageZoom(state && state.settings.defaultPageZoom);
  tab.zoom = reset ? defZoom : Core.nextZoom(tab.zoom, delta > 0 ? 1 : -1);
  tab.zoomOrigin = Core.originOf(tab.url) || tab.zoomOrigin;
  applyTabZoom(tab);
  persistSiteZoom(tab);
  toast('Page zoom ' + Math.round(tab.zoom * 100) + '%', 1500);
  syncChrome();
  if (panelView === 'menu') renderPanel();
  scheduleSessionSave();
}
function setZoomAbsolute(factor, targetTab) {
  const tab = targetTab || activeTab();
  if (!tab) return;
  tab.zoom = Core.sanitizeZoom(factor);
  tab.zoomOrigin = Core.originOf(tab.url) || tab.zoomOrigin;
  applyTabZoom(tab);
  persistSiteZoom(tab);
  syncChrome();
  scheduleSessionSave();
}
function guestId() {
  const tab = activeTab();
  if (!tab || !tab.webview) return null;
  try { return tab.webview.getWebContentsId(); } catch { return null; }
}
async function pageTool(kind) {
  const id = guestId();
  if (!id) { toast('Open a web page first.'); return; }
  try {
    if (kind === 'screenshot') {
      const r = await window.veil.pageScreenshot(id);
      toast('Screenshot saved  ' + r.path, 7000);
    } else if (kind === 'pdf') {
      toast('Saving PDF…', 2500);
      const r = await window.veil.pagePdf(id);
      toast('PDF saved  ' + r.path + ' (' + Core.formatBytes(r.bytes) + ')', 7000);
    } else if (kind === 'print') {
      await window.veil.pagePrint(id);
    }
  } catch (e) { toast(cleanErr(e), 7000); }
}
async function checkForUpdates(statusEl) {
  const set = (t) => { if (statusEl) statusEl.textContent = t; };
  set('Checking GitHub…');
  try {
    const r = await window.veil.updateCheck();
    if (r.updateAvailable) {
      set('Update available: v' + r.latest + ' (you have v' + r.current + ')');
      toast('Update available: VeilCrypt v' + r.latest + ' — opening the release page. Nothing installs automatically.', 8000);
      if (r.url) await window.veil.updateOpen(r.url);
    } else {
      set(r.message || ('You are up to date (v' + r.current + ').'));
      toast(r.message || 'VeilCrypt is up to date  v' + r.current);
    }
    return r;
  } catch (e) {
    set('Update check failed: ' + cleanErr(e));
    toast('Update check failed: ' + cleanErr(e), 7000);
    return null;
  }
}

async function handleAction(action) {
  const tab = activeTab();
  switch (action) {
    case 'new-tab': closePanel(); createTab(); $('address').focus(); break;
    case 'restore-tab': closePanel(); restoreClosedTab(); break;
    case 'palette': closePanel(); openPalette(); break;
    case 'tab-search': closePanel(); toggleTabSearch(true); break;
    case 'history': openPanel('history'); break;
    case 'bookmarks': openPanel('bookmarks'); break;
    case 'notes': openPanel('notes'); break;
    case 'shield': openPanel('shield'); break;
    case 'site-info': openPanel('site'); break;
    case 'reader': closePanel(); await openReader(); break;
    case 'split': closePanel(); toggleSplit(); break;
    case 'fullscreen': closePanel(); await toggleFullscreen(); break;
    case 'screenshot': closePanel(); await pageTool('screenshot'); break;
    case 'save-pdf': closePanel(); await pageTool('pdf'); break;
    case 'print': closePanel(); await pageTool('print'); break;
    case 'copy-link':
      if (tab && /^https?:\/\//.test(tab.url)) { await window.veil.copy(tab.url); toast('Link copied '); }
      else toast('No page link to copy.');
      break;
    case 'tor': await toggleTor(); if (panelView) renderPanel(); break;
    case 'check-tor':
      closePanel();
      if (!state.torModeOn) toast('Tor is OFF — the check page will show your real connection. Turn Tor on first for a true test.', 7000);
      createTab('https://check.torproject.org/');
      break;
    case 'new-identity': {
      const res = await window.veil.torNewIdentity();
      toast(res.message, 8000);
      if (tab && tab.webview) tab.webview.reload();
      break;
    }
    case 'ghost': closePanel(); await toggleGhost(); break;
    case 'vault': openPanel('vault'); break;
    case 'downloads': openPanel('downloads'); break;
    case 'settings': openPanel('settings'); break;
    case 'help': openPanel('help'); break;
    case 'update-check': await checkForUpdates($('update-status') || $('help-update-status')); break;
    case 'find': closePanel(); showFind(); break;
    case 'panic': await panic(); break;
    case 'zoom-in': setZoom(0.1); break;
    case 'zoom-out': setZoom(-0.1); break;
    case 'zoom-reset': setZoom(0, true); break;
  }
}

/* ================= Command palette (Ctrl+K) ================= */
function buildCommands() {
  const cmd = (id, icon, title, hint, keywords, run) => ({ id, icon, title, hint, keywords, run });
  const list = [
    cmd('new-tab', 'plus', 'New tab', 'Ctrl+T', 'open blank', () => handleAction('new-tab')),
    cmd('restore-tab', 'undo', 'Reopen closed tab', 'Ctrl+Shift+T', 'undo close', () => handleAction('restore-tab')),
    cmd('duplicate', 'duplicate', 'Duplicate current tab', '', 'copy tab', () => duplicateTab(activeTabId)),
    cmd('pin', 'pin', 'Pin / unpin current tab', '', 'pin', () => togglePin(activeTabId)),
    cmd('close-tab', 'close', 'Close current tab', 'Ctrl+W', '', () => closeTab(activeTabId)),
    cmd('tab-search', 'layers', 'Search open tabs', 'Ctrl+Shift+A', 'switch find tab', () => toggleTabSearch(true)),
    cmd('history', 'history', 'Open history', 'Ctrl+H', 'library recent', () => openPanel('history')),
    cmd('bookmarks', 'star', 'Open bookmarks manager', '', 'favorites folders tags import export', () => openPanel('bookmarks')),
    cmd('bookmark-page', 'star', 'Bookmark / unbookmark this page', 'Ctrl+D', 'save star', () => bookmarkCurrent()),
    cmd('downloads', 'download', 'Open downloads', 'Ctrl+J', 'files', () => openPanel('downloads')),
    cmd('notes', 'notes', 'Open sidebar notes', '', 'write memo', () => openPanel('notes')),
    cmd('vault', 'lock', 'Open encrypted vault', '', 'passwords secure notes lock', () => openPanel('vault')),
    cmd('reader', 'reader', 'Reader & local summary', '', 'summarize extract article text', () => openReader()),
    cmd('split', 'split', 'Toggle split view', '', 'two panes side by side', () => toggleSplit()),
    cmd('zoom-in', 'zoom-in', 'Zoom in — make page bigger', 'Ctrl+Plus', 'zoom bigger larger text page size', () => setZoom(1)),
    cmd('zoom-out', 'zoom-out', 'Zoom out — make page smaller', 'Ctrl+Minus', 'zoom smaller page size', () => setZoom(-1)),
    cmd('zoom-reset', 'find', 'Reset page zoom to default', 'Ctrl+0', 'zoom reset default size', () => setZoom(0, true)),
    cmd('fullscreen', 'fullscreen', state.window && state.window.fullscreen ? 'Exit full display' : 'Full display (fullscreen)', 'F11', 'fullscreen full screen display maximize window', () => toggleFullscreen()),
    cmd('screenshot', 'camera', 'Screenshot page (PNG)', '', 'capture image', () => pageTool('screenshot')),
    cmd('pdf', 'doc', 'Save page as PDF', 'Ctrl+S', 'export print pdf', () => pageTool('pdf')),
    cmd('print', 'print', 'Print page', 'Ctrl+P', '', () => pageTool('print')),
    cmd('copy-link', 'link', 'Copy page link', '', 'share url', () => handleAction('copy-link')),
    cmd('find', 'find', 'Find in page', 'Ctrl+F', 'search text', () => showFind()),
    cmd('tor', 'tor', state.torModeOn ? 'Turn Tor mode OFF' : 'Turn Tor mode ON', '', 'onion anonymity ip', () => toggleTor()),
    cmd('check-tor', 'check', 'Check Tor connection', '', 'verify ip exit', () => handleAction('check-tor')),
    cmd('new-identity', 'refresh', 'New Tor identity', '', 'circuit fresh', () => handleAction('new-identity')),
    cmd('ghost', 'ghost', state.ghostMode ? 'Exit ghost mode' : 'Ghost (private) mode', 'Ctrl+Shift+N', 'incognito private', () => toggleGhost()),
    cmd('shield', 'shield', 'Shield — trackers on this site', '', 'privacy blocked ads', () => openPanel('shield')),
    cmd('site', 'lock', 'Site information & permissions', '', 'certificate https connection', () => openPanel('site')),
    cmd('theme-dark', 'moon', 'Theme: Dark', '', 'appearance', () => setSetting('theme', 'dark')),
    cmd('theme-light', 'sun', 'Theme: Light', '', 'appearance', () => setSetting('theme', 'light')),
    cmd('theme-system', 'monitor', 'Theme: System', '', 'appearance auto', () => setSetting('theme', 'system')),
    cmd('bookmarks-bar', 'star', 'Toggle bookmarks bar', 'Ctrl+B', '', () => setSetting('showBookmarksBar', !state.settings.showBookmarksBar)),
    cmd('clear-data', 'trash', 'Clear browsing data…', '', 'cache cookies history delete', () => openPanel('settings')),
    cmd('settings', 'settings', 'Open settings', '', 'preferences options', () => openPanel('settings')),
    cmd('update', 'update', 'Check for updates', '', 'github release version', () => checkForUpdates(null)),
    cmd('help', 'help', 'Help, shortcuts & security', '', 'about limits', () => openPanel('help')),
    cmd('panic', 'warning', 'Panic — close all, clear data, lock vault', 'Ctrl+Shift+P', 'wipe emergency', () => panic()),
  ];
  for (const t of tabs) {
    list.push(cmd('tab-' + t.id, 'layers', 'Go to tab: ' + t.title, Core.hostOf(t.url), t.url, () => activateTab(t.id)));
  }
  for (const b of library.bookmarks.slice(0, 30)) {
    list.push(cmd('bm-' + b.id, '', 'Open bookmark: ' + b.title, Core.hostOf(b.url), b.url + ' ' + (b.folder || ''), () => createTab(b.url)));
  }
  return list;
}
async function setSetting(key, value) {
  state = await window.veil.setSettings({ [key]: value });
  refreshStatus();
  toast('Setting saved.');
}
function openPalette() {
  $('palette').classList.remove('hidden');
  $('palette-input').value = '';
  renderPalette('');
  $('palette-input').focus();
}
function closePalette() { $('palette').classList.add('hidden'); }
function renderPalette(q) {
  paletteItems = Core.filterCommands(buildCommands(), q);
  paletteIndex = 0;
  $('palette-list').innerHTML = paletteItems.length ? paletteItems.slice(0, 40).map((c, i) =>
    '<button class="palette-item' + (i === paletteIndex ? ' sel' : '') + '" data-palette="' + i + '">' +
    Icon(c.icon, 'icon-md') + '<span class="grow">' + esc(c.title) + '</span>' +
    (c.hint ? '<span class="hint">' + esc(c.hint) + '</span>' : '') + '</button>').join('')
    : '<p class="empty">No matching command.</p>';
  $('palette-list').querySelectorAll('[data-palette]').forEach((b) => {
    b.onclick = () => runPalette(Number(b.dataset.palette));
  });
}
function runPalette(i) {
  const c = paletteItems[i];
  closePalette();
  if (c) c.run();
}

/* ================= Panel binding ================= */
function bindPanel() {
  const body = $('panel-body');
  body.querySelectorAll('[data-action]').forEach((b) => {
    b.onclick = (e) => { e.stopPropagation(); handleAction(b.dataset.action); };
  });
  body.querySelectorAll('[data-setting]').forEach((input) => {
    input.onchange = async () => {
      state = await window.veil.setSettings({ [input.dataset.setting]: input.checked });
      refreshStatus();
      toast('Setting saved.');
      if (panelView === 'shield') renderPanel();
    };
  });
  body.querySelectorAll('[data-setting-select]').forEach((sel) => {
    sel.onchange = async () => {
      const key = sel.dataset.settingSelect;
      const value = key === 'defaultPageZoom' ? Number(sel.value) : sel.value;
      state = await window.veil.setSettings({ [key]: value });
      if (key === 'defaultPageZoom') {
        // Apply the new big default to every tab without a per-site zoom.
        for (const t of tabs) {
          const origin = Core.originOf(t.url);
          if (!origin || !(state.settings.siteZoom || {})[origin]) {
            t.zoom = state.settings.defaultPageZoom;
            applyTabZoom(t);
          }
        }
        toast('Default page zoom ' + Math.round(state.settings.defaultPageZoom * 100) + '% — pages are bigger now.', 4000);
      } else if (key === 'webrtcPolicy') toast('WebRTC policy applies after restarting VeilCrypt.', 6000);
      else toast('Setting saved.');
      refreshStatus();
    };
  });
  body.querySelectorAll('[data-open-url]').forEach((b) => {
    b.onclick = () => { closePanel(); createTab(b.dataset.openUrl); };
  });
  // Settings fields
  if ($('set-homepage')) $('set-homepage').onchange = async (e) => { state = await window.veil.setSettings({ homepage: e.target.value.trim() }); toast('Homepage saved.'); };
  if ($('set-tor-port')) $('set-tor-port').onchange = async (e) => { state = await window.veil.setSettings({ torSocksPort: Number(e.target.value) || 9150 }); toast('Tor port saved. Toggle Tor off/on to apply.'); };
  if ($('set-autolock')) $('set-autolock').onchange = async (e) => { state = await window.veil.setSettings({ autoLockMinutes: Number(e.target.value) || 0 }); toast('Auto-lock saved.'); };
  if ($('set-memsaver')) $('set-memsaver').onchange = async (e) => { state = await window.veil.setSettings({ memorySaverMinutes: Number(e.target.value) || 15 }); toast('Memory saver timing saved.'); };
  if ($('update-check-btn')) $('update-check-btn').onclick = () => checkForUpdates($('update-status'));
  if ($('help-update-btn')) $('help-update-btn').onclick = () => checkForUpdates($('help-update-status'));
  if ($('permissions-reset-btn')) $('permissions-reset-btn').onclick = async () => { await window.veil.permissionsReset(); toast('Allowed permissions reset.'); };
  if ($('clear-data-btn')) $('clear-data-btn').onclick = async () => {
    state = await window.veil.clearData({
      cache: $('clear-cache').checked, cookies: $('clear-cookies').checked,
      history: $('clear-history').checked, downloads: $('clear-downloads').checked, shield: true,
    });
    await refreshLibrary();
    refreshStatus();
    toast('Browsing data cleared ');
  };
  if ($('easylist-btn')) $('easylist-btn').onclick = async () => {
    $('easylist-status').textContent = 'Downloading…';
    try {
      const info = await window.veil.updateEasyList();
      await refreshState();
      toast('EasyList updated: ' + info.count + ' tracker domains added.');
      renderPanel();
    } catch (e) { $('easylist-status').textContent = cleanErr(e); }
  };
  if ($('download-dir-btn')) $('download-dir-btn').onclick = async () => { state = await window.veil.chooseDownloadDir(); renderPanel(); };
  if ($('wipe-btn')) $('wipe-btn').onclick = async () => {
    try {
      state = await window.veil.wipeAll($('wipe-input').value.trim());
      editingBookmarkId = null;
      await panic();
      toast('Everything wiped: vault deleted, library cleared, cookies/cache gone.', 7000);
    } catch (e) { $('settings-error').textContent = cleanErr(e); }
  };
  // History
  if ($('history-search')) $('history-search').oninput = async (e) => {
    const list = await window.veil.historySearch(e.target.value);
    $('history-list').innerHTML = historyListHtml(list);
    bindPanelDynamic();
  };
  if ($('history-clear-all')) $('history-clear-all').onclick = async () => {
    await window.veil.historyClear();
    if (state.vault.unlocked) { try { await window.veil.vaultClearHistory(); } catch {} }
    await refreshLibrary();
    renderPanel();
    toast('History cleared.');
  };
  // Bookmarks manager
  if ($('bm-save')) $('bm-save').onclick = async () => {
    const payload = {
      title: $('bm-title').value.trim(), url: normalizeInput($('bm-url').value),
      folder: $('bm-folder').value.trim(),
      tags: $('bm-tags').value.split(',').map((t) => t.trim()).filter(Boolean),
    };
    if (!payload.url || !/^https?:\/\//.test(payload.url)) { $('bm-error').textContent = 'Enter a valid http(s) URL.'; return; }
    try {
      if (editingBookmarkId) await window.veil.bookmarkUpdate(editingBookmarkId, payload);
      else await window.veil.bookmarkAdd(payload);
      editingBookmarkId = null;
      await refreshLibrary();
      renderPanel();
      toast('Bookmark saved ');
    } catch (e) { $('bm-error').textContent = cleanErr(e); }
  };
  if ($('bm-cancel-edit')) $('bm-cancel-edit').onclick = () => { editingBookmarkId = null; renderPanel(); };
  if ($('bm-search')) $('bm-search').oninput = (e) => {
    const q = e.target.value.toLowerCase();
    const list = library.bookmarks.filter((b) =>
      (b.title + ' ' + b.url + ' ' + (b.folder || '') + ' ' + (b.tags || []).join(' ')).toLowerCase().includes(q));
    $('bm-list').innerHTML = bookmarkListHtml(list);
    bindPanelDynamic();
  };
  if ($('bm-import')) $('bm-import').onclick = async () => {
    try {
      const r = await window.veil.bookmarksImportFile();
      if (r.canceled) return;
      await refreshLibrary();
      renderPanel();
      toast('Imported ' + r.added + ' bookmarks (' + r.skipped + ' skipped/duplicates).');
    } catch (e) { $('bm-status').textContent = cleanErr(e); }
  };
  const exportBm = (format) => async () => {
    try {
      const r = await window.veil.bookmarksExportFile(format);
      if (!r.canceled) toast('Exported ' + r.count + ' bookmarks → ' + r.path, 7000);
    } catch (e) { toast(cleanErr(e), 6000); }
  };
  if ($('bm-export-html')) $('bm-export-html').onclick = exportBm('html');
  if ($('bm-export-json')) $('bm-export-json').onclick = exportBm('json');
  // Notes
  if ($('note-new')) $('note-new').onclick = async () => {
    const notes = [{ id: 'n' + Date.now(), title: 'Note ' + new Date().toLocaleString(), body: '', updatedAt: new Date().toISOString() }, ...library.notes];
    await window.veil.notesSet(notes);
    await refreshLibrary();
    renderPanel();
    const first = document.querySelector('[data-note-body]');
    if (first) first.focus();
  };
  body.querySelectorAll('[data-note-body]').forEach((ta) => {
    let timer = null;
    ta.oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const notes = library.notes.map((n) => n.id === ta.dataset.noteBody
          ? { ...n, body: ta.value, title: (ta.value.split('\n')[0] || n.title).slice(0, 60), updatedAt: new Date().toISOString() }
          : n);
        await window.veil.notesSet(notes);
        library.notes = notes;
      }, 500);
    };
  });
  body.querySelectorAll('[data-note-copy]').forEach((b) => {
    b.onclick = async () => {
      const n = library.notes.find((x) => x.id === b.dataset.noteCopy);
      if (n) { await window.veil.copy(n.body); toast('Note copied.'); }
    };
  });
  body.querySelectorAll('[data-note-delete]').forEach((b) => {
    b.onclick = async () => {
      await window.veil.notesSet(library.notes.filter((n) => n.id !== b.dataset.noteDelete));
      await refreshLibrary();
      renderPanel();
    };
  });
  // Reader
  if ($('reader-copy-summary')) $('reader-copy-summary').onclick = async () => { await window.veil.copy(readerData.summary); toast('Summary copied.'); };
  if ($('reader-copy-text')) $('reader-copy-text').onclick = async () => { await window.veil.copy(readerData.paragraphs.join('\n\n')); toast('Full text copied.'); };
  if ($('reader-save-note')) $('reader-save-note').onclick = async () => {
    const notes = [{
      id: 'n' + Date.now(), title: 'Summary: ' + readerData.title,
      body: readerData.summary + '\n\nSource: ' + readerData.url, updatedAt: new Date().toISOString(),
    }, ...library.notes];
    await window.veil.notesSet(notes);
    await refreshLibrary();
    toast('Summary saved to sidebar notes ');
  };
  bindPanelDynamic();
}
function bindPanelDynamic() {
  const body = $('panel-body');
  body.querySelectorAll('[data-open-url]').forEach((b) => {
    b.onclick = () => { closePanel(); createTab(b.dataset.openUrl); };
  });
  body.querySelectorAll('[data-history-delete]').forEach((b) => {
    b.onclick = async () => { await window.veil.historyDelete(b.dataset.historyDelete); await refreshLibrary(); renderPanel(); };
  });
  body.querySelectorAll('[data-bm-edit]').forEach((b) => {
    b.onclick = () => { editingBookmarkId = b.dataset.bmEdit; renderPanel(); };
  });
  body.querySelectorAll('[data-bm-delete]').forEach((b) => {
    b.onclick = async () => {
      if (editingBookmarkId === b.dataset.bmDelete) editingBookmarkId = null;
      await window.veil.bookmarkDelete(b.dataset.bmDelete);
      await refreshLibrary();
      renderPanel();
    };
  });
  body.querySelectorAll('[data-dl-open]').forEach((b) => { b.onclick = () => window.veil.openDownloadFile(b.dataset.dlOpen); });
  body.querySelectorAll('[data-dl-folder]').forEach((b) => { b.onclick = () => window.veil.openDownloadFolder(b.dataset.dlFolder); });
  body.querySelectorAll('[data-dl-control]').forEach((b) => {
    b.onclick = async () => {
      const [action, id] = b.dataset.dlControl.split('|');
      try { state.downloads = await window.veil.downloadControl(id, action); renderPanel(); }
      catch (e) { toast(cleanErr(e)); }
    };
  });
  if ($('downloads-clear')) $('downloads-clear').onclick = async () => { await window.veil.clearDownloads(); await refreshState(); renderPanel(); };
}

/* ================= Find ================= */
function showFind() {
  $('findbar').classList.remove('hidden');
  $('find-input').focus();
  $('find-input').select();
}
function hideFind() {
  $('findbar').classList.add('hidden');
  const tab = activeTab();
  if (tab && tab.webview) try { tab.webview.stopFindInPage('clearSelection'); } catch {}
}
function doFind(forward) {
  const tab = activeTab();
  const text = $('find-input').value;
  if (!tab || !tab.webview || !text) return;
  tab.webview.findInPage(text, { forward, findNext: true });
}

/* ================= Shortcuts ================= */
function handleShortcut(name) {
  if (name === 'new-tab') { createTab(); $('address').focus(); }
  else if (name === 'restore-tab') restoreClosedTab();
  else if (name === 'close-tab') { if (activeTabId) closeTab(activeTabId); }
  else if (name === 'address') { $('address').focus(); $('address').select(); }
  else if (name === 'palette') openPalette();
  else if (name === 'bookmark') bookmarkCurrent();
  else if (name === 'history') openPanel('history');
  else if (name === 'downloads') openPanel('downloads');
  else if (name === 'print') pageTool('print');
  else if (name === 'save-pdf') pageTool('pdf');
  else if (name === 'screenshot') pageTool('screenshot');
  else if (name === 'reader') openReader();
  else if (name === 'ghost') toggleGhost();
  else if (name === 'find') showFind();
  else if (name === 'panic') panic();
  else if (name === 'reload') { const t = activeTab(); if (t && t.webview) t.webview.reload(); }
  else if (name === 'back') { const t = activeTab(); if (t && t.webview) t.webview.goBack(); }
  else if (name === 'forward') { const t = activeTab(); if (t && t.webview) t.webview.goForward(); }
  else if (name === 'next-tab' || name === 'prev-tab') {
    const i = tabs.findIndex((t) => t.id === activeTabId);
    activateTab(tabs[(i + (name === 'prev-tab' ? tabs.length - 1 : 1)) % tabs.length].id);
  } else if (/^tab-[1-9]$/.test(name)) {
    const n = Number(name.slice(4));
    const target = n === 9 ? tabs[tabs.length - 1] : tabs[n - 1];
    if (target) activateTab(target.id);
  }
  else if (name === 'zoom-in') setZoom(0.1);
  else if (name === 'zoom-out') setZoom(-0.1);
  else if (name === 'zoom-reset') setZoom(0, true);
  else if (name === 'fullscreen') toggleFullscreen();
  else if (name === 'exit-fullscreen') window.veil.windowSetFullscreen(false).then(syncWindowState).catch(() => {});
}

/* ================= Init ================= */
async function init() {
  await refreshState();
  await refreshLibrary();
  renderShortcuts();

  // Session restore / crash recovery
  let restored = false;
  const sess = library.session;
  const sessTabs = sess && Array.isArray(sess.tabs) ? sess.tabs.filter((t) => /^https?:\/\//.test(t.url)) : [];
  if (state.settings.restoreSession && sessTabs.length) {
    if (sess.cleanExit) {
      restored = restoreSessionTabs(sess);
      if (restored) toast('Previous session restored (' + sessTabs.length + ' tabs).', 3500);
    } else {
      createTab(state.settings.homepage ? normalizeInput(state.settings.homepage) : null);
      $('restore-text').textContent = 'VeilCrypt did not close cleanly last time. Restore ' + sessTabs.length + ' tab(s)?';
      $('restore-bar').classList.remove('hidden');
      $('restore-yes').onclick = () => { $('restore-bar').classList.add('hidden'); restoreSessionTabs(sess); };
      $('restore-no').onclick = async () => { $('restore-bar').classList.add('hidden'); await window.veil.sessionClear(); };
      restored = true; // placeholder tab already created
    }
  }
  if (!restored) createTab(state.settings.homepage ? normalizeInput(state.settings.homepage) : null);
  refreshStatus();
  renderNewTabLibrary();

  $('new-tab-btn').onclick = () => { createTab(); $('address').focus(); };
  $('tab-search-btn').onclick = () => toggleTabSearch();
  $('tab-search-input').addEventListener('input', (e) => renderTabSearch(e.target.value));
  $('tab-search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = document.querySelector('[data-goto-tab]');
      if (first) first.click();
    }
    if (e.key === 'Escape') toggleTabSearch(false);
  });
  $('back-btn').onclick = () => { const t = activeTab(); if (t && t.webview) t.webview.goBack(); };
  $('forward-btn').onclick = () => { const t = activeTab(); if (t && t.webview) t.webview.goForward(); };
  $('reload-btn').onclick = () => {
    const t = activeTab();
    if (!t || !t.webview) return;
    if (t.loading) t.webview.stop(); else t.webview.reload();
  };
  $('home-btn').onclick = () => navigateTab(activeTab() || createTab(), state.settings.homepage || 'about:newtab');
  $('address').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') goFromAddress();
    else if (e.key === 'ArrowDown') { e.preventDefault(); if (!suggItems.length) showSuggestions(); else moveSuggestion(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveSuggestion(-1); }
    else if (e.key === 'Escape') { hideSuggestions(); $('address').blur(); syncChrome(); }
  });
  $('address').addEventListener('input', showSuggestions);
  $('address').addEventListener('focus', () => { $('address').select(); if ($('address').value) showSuggestions(); });
  $('address').addEventListener('blur', () => setTimeout(hideSuggestions, 150));
  $('omni-icon').onclick = () => openPanel('site');
  $('star-btn').onclick = bookmarkCurrent;
  $('zoom-badge').onclick = () => setZoom(0, true);
  $('shield-btn').onclick = () => togglePanel('shield');
  $('tor-btn').onclick = () => toggleTor();
  $('split-btn').onclick = toggleSplit;
  $('fullscreen-btn').onclick = toggleFullscreen;
  $('zoom-in-btn').onclick = () => setZoom(1);
  $('zoom-out-btn').onclick = () => setZoom(-1);
  $('zoom-level-btn').onclick = () => setZoom(0, true);
  document.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); setZoom(e.deltaY < 0 ? 1 : -1); }
  }, { passive: false });
  $('notes-btn').onclick = () => togglePanel('notes');
  $('ghost-btn').onclick = () => toggleGhost();
  $('vault-btn').onclick = () => togglePanel('vault');
  $('downloads-btn').onclick = () => togglePanel('downloads');
  $('panic-btn').onclick = () => panic();
  $('menu-btn').onclick = () => togglePanel('menu');
  $('panel-close').onclick = closePanel;
  $('card-tor-btn').onclick = () => toggleTor();
  $('card-vault-btn').onclick = () => openPanel('vault');
  $('card-privacy-btn').onclick = () => openPanel('settings');
  $('card-ghost-btn').onclick = () => toggleGhost();
  $('newtab-go').onclick = () => navigateTab(activeTab() || createTab(), $('newtab-search').value);
  $('newtab-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('newtab-go').click(); });
  $('error-retry').onclick = () => { hideError(); const t = activeTab(); if (t && t.webview) t.webview.reload(); else if (t) navigateTab(t, t.url); };
  $('error-home').onclick = () => { hideError(); navigateTab(activeTab() || createTab(), 'about:newtab'); };
  $('error-tor').onclick = async () => { await toggleTor(true); hideError(); const t = activeTab(); if (t && t.webview) t.webview.reload(); };
  $('find-close').onclick = hideFind;
  $('find-next').onclick = () => doFind(true);
  $('find-prev').onclick = () => doFind(false);
  $('find-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doFind(!e.shiftKey);
    if (e.key === 'Escape') hideFind();
  });
  $('find-input').addEventListener('input', () => doFind(true));
  $('palette-input').addEventListener('input', (e) => renderPalette(e.target.value));
  $('palette-input').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); paletteIndex = Math.min(paletteItems.length - 1, paletteIndex + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); paletteIndex = Math.max(0, paletteIndex - 1); }
    else if (e.key === 'Enter') { runPalette(paletteIndex); return; }
    else if (e.key === 'Escape') { closePalette(); return; }
    else return;
    document.querySelectorAll('.palette-item').forEach((el, i) => el.classList.toggle('sel', i === paletteIndex));
    const sel = document.querySelector('.palette-item.sel');
    if (sel) sel.scrollIntoView({ block: 'nearest' });
  });
  $('palette').addEventListener('mousedown', (e) => { if (e.target === $('palette')) closePalette(); });
  document.addEventListener('mousedown', (e) => {
    if (!$('tab-context').contains(e.target)) $('tab-context').classList.add('hidden');
    if (!$('tab-search-pop').contains(e.target) && e.target !== $('tab-search-btn')) toggleTabSearch(false);
  });

  let pendingPermission = null;
  window.veil.on('permission-request', (p) => {
    pendingPermission = p;
    $('permission-text').textContent = '“' + p.origin + '” wants permission: ' + p.permission + '. Default is Block.';
    $('permission-bar').classList.remove('hidden');
  });
  const answerPermission = (allow) => {
    if (pendingPermission) window.veil.permissionRespond(pendingPermission.id, allow);
    pendingPermission = null;
    $('permission-bar').classList.add('hidden');
  };
  $('permission-allow').onclick = () => answerPermission(true);
  $('permission-deny').onclick = () => answerPermission(false);

  window.veil.on('tor-status', (s) => { state.tor = s; refreshStatus(); });
  window.veil.on('vault-changed', (v) => { state.vault = v; refreshStatus(); if (panelView === 'vault') renderVault(); });
  window.veil.on('blocked-count', (n) => { state.blockedCount = n; refreshStatus(); });
  window.veil.on('shield-changed', (shield) => { state.shield = shield; syncChrome(); if (panelView === 'shield') renderPanel(); });
  window.veil.on('downloads-changed', (d) => { state.downloads = d; if (panelView === 'downloads') renderPanel(); });
  window.veil.on('open-tab', ({ url }) => createTab(url));
  window.veil.on('search-selection', (text) => createTab(Core.searchUrl(text, state.settings.searchEngine)));
  window.veil.on('system-theme', (dark) => { state.systemDark = dark; applyTheme(); });
  window.veil.on('notice', (msg) => toast(msg, 7000));
  window.veil.on('cert-error', ({ url, error }) => {
    showError('Certificate error — connection blocked',
      'The site’s TLS certificate could not be verified (' + error + '). VeilCrypt blocked the connection and offers no “proceed anyway” option, because that is how man-in-the-middle attacks succeed.',
      url, false);
  });
  window.veil.on('tor-blocked-navigation', ({ url }) => {
    showError('Tor is not connected — page blocked (fail-closed)',
      'Tor mode is ON but Tor is not connected yet, so this page was blocked instead of loading directly and leaking your real IP.',
      url, false);
  });
  window.veil.on('nav-command', (cmd) => handleShortcut(cmd));
  window.veil.on('shortcut', (name) => handleShortcut(name));
  window.veil.on('window-state', (win) => syncWindowState(win));
  window.veil.on('guest-zoom', ({ webContentsId, direction }) => {
    const tab = tabs.find((t) => {
      try { return t.webview && t.webview.getWebContentsId() === webContentsId; } catch { return false; }
    });
    if (tab) setZoom(direction, false, tab);
  });

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && e.shiftKey && key === 'p') { e.preventDefault(); panic(); }
    else if (mod && e.shiftKey && key === 't') { e.preventDefault(); restoreClosedTab(); }
    else if (mod && e.shiftKey && key === 'n') { e.preventDefault(); toggleGhost(); }
    else if (mod && e.shiftKey && key === 'a') { e.preventDefault(); toggleTabSearch(); }
    else if (mod && key === 't') { e.preventDefault(); createTab(); $('address').focus(); }
    else if (mod && key === 'w') { e.preventDefault(); if (activeTabId) closeTab(activeTabId); }
    else if (mod && key === 'l') { e.preventDefault(); $('address').focus(); $('address').select(); }
    else if (mod && key === 'k') { e.preventDefault(); openPalette(); }
    else if (mod && key === 'd') { e.preventDefault(); bookmarkCurrent(); }
    else if (mod && key === 'h') { e.preventDefault(); openPanel('history'); }
    else if (mod && key === 'j') { e.preventDefault(); openPanel('downloads'); }
    else if (mod && key === 'b') { e.preventDefault(); setSetting('showBookmarksBar', !state.settings.showBookmarksBar); }
    else if (mod && key === 'f') { e.preventDefault(); showFind(); }
    else if (mod && key === 'p') { e.preventDefault(); pageTool('print'); }
    else if (mod && key === 's') { e.preventDefault(); pageTool('pdf'); }
    else if (mod && key === 'r') { e.preventDefault(); const t = activeTab(); if (t && t.webview) t.webview.reload(); }
    else if (e.key === 'F5') { e.preventDefault(); const t = activeTab(); if (t && t.webview) t.webview.reload(); }
    else if (mod && e.key === 'Tab') { e.preventDefault(); handleShortcut(e.shiftKey ? 'prev-tab' : 'next-tab'); }
    else if (mod && /^[1-9]$/.test(e.key)) { e.preventDefault(); handleShortcut('tab-' + e.key); }
    else if (mod && (e.key === '+' || e.key === '=')) { e.preventDefault(); setZoom(0.1); }
    else if (mod && e.key === '-') { e.preventDefault(); setZoom(-0.1); }
    else if (mod && e.key === '0') { e.preventDefault(); setZoom(0, true); }
    else if (e.key === 'F11') { e.preventDefault(); toggleFullscreen(); }
    else if (e.altKey && e.key === 'ArrowLeft') handleShortcut('back');
    else if (e.altKey && e.key === 'ArrowRight') handleShortcut('forward');
    else if (e.key === 'Escape') {
      if (state && state.window && state.window.fullscreen) {
        window.veil.windowSetFullscreen(false).then(syncWindowState).catch(() => {});
      }
      closePanel(); hideFind(); closePalette(); toggleTabSearch(false); $('tab-context').classList.add('hidden');
    }
  });

  window.addEventListener('beforeunload', () => {
    try {
      if (state && !state.ghostMode && state.settings.restoreSession) {
        window.veil.sessionSaveSync(sessionSnapshot(true));
      }
    } catch {}
  });

  setInterval(runMemorySaver, 30000);
  if (state.settings.checkUpdatesOnStartup) {
    setTimeout(() => checkForUpdates(null), 4000);
  }
}

init().catch((e) => {
  document.body.innerHTML += '<pre style="padding:20px;color:#f87171">Startup error: ' + esc(e.message) + '</pre>';
});
