'use strict';
/* VeilCrypt Browser renderer — tabs, omnibox, panels. No Node access here;
   everything privileged goes through window.veil (preload bridge). */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let state = null;
let tabs = [];
let activeTabId = null;
let tabSeq = 0;
let panelView = null; // menu | settings | vault | downloads | help
let vaultSection = 'bookmarks';
let toastTimer = null;

const SEARCH_URLS = {
  duckduckgo: 'https://duckduckgo.com/?q=%s',
  brave: 'https://search.brave.com/search?q=%s',
  startpage: 'https://www.startpage.com/sp/search?query=%s',
};

function toast(msg, ms = 4200) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

function normalizeInput(raw) {
  const input = String(raw || '').trim();
  if (!input) return null;
  if (/^about:(newtab|blank)$/i.test(input)) return 'about:newtab';
  if (/^https?:\/\//i.test(input)) return input;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) { toast('Blocked: only http:// and https:// addresses are allowed.'); return null; }
  const hostLike = !/\s/.test(input) && (
    /^localhost(:\d+)?(\/.*)?$/i.test(input) ||
    /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(input) ||
    /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#].*)?$/i.test(input));
  if (hostLike) {
    const host = input.split(/[/?#]/)[0].toLowerCase();
    const local = host.startsWith('localhost') || /^\d+\.\d+\.\d+\.\d+/.test(host);
    const onion = host.replace(/:\d+$/, '').endsWith('.onion');
    return (local || onion ? 'http://' : 'https://') + input;
  }
  const engine = (state && state.settings.searchEngine) || 'duckduckgo';
  return (SEARCH_URLS[engine] || SEARCH_URLS.duckduckgo).replace('%s', encodeURIComponent(input));
}

function activeTab() { return tabs.find(t => t.id === activeTabId) || null; }

/* ---------------- Tabs ---------------- */
function createTab(url) {
  const tab = {
    id: ++tabSeq, title: 'New Tab', url: 'about:newtab', favicon: '',
    webview: null, loading: false, zoom: 1, ghost: !!(state && state.ghostMode),
  };
  tabs.push(tab);
  activateTab(tab.id);
  if (url) navigateTab(tab, url);
  renderTabs();
  return tab;
}

function ensureWebview(tab) {
  if (tab.webview) return tab.webview;
  const wv = document.createElement('webview');
  wv.setAttribute('partition', tab.ghost ? state.partitions.ghost : state.partitions.normal);
  wv.setAttribute('allowpopups', '');
  wv.setAttribute('webpreferences', 'contextIsolation=yes,nodeIntegration=no,sandbox=yes');
  wv.className = 'hidden';
  $('content').appendChild(wv);
  tab.webview = wv;

  wv.addEventListener('did-start-loading', () => { tab.loading = true; syncChrome(); renderTabs(); });
  wv.addEventListener('did-stop-loading', () => { tab.loading = false; syncChrome(); renderTabs(); });
  const onNav = (e) => {
    tab.url = e.url;
    if (tab.id === activeTabId) syncChrome();
  };
  wv.addEventListener('did-navigate', onNav);
  wv.addEventListener('did-navigate-in-page', onNav);
  wv.addEventListener('page-title-updated', (e) => { tab.title = e.title || tab.url; renderTabs(); });
  wv.addEventListener('page-favicon-updated', (e) => { tab.favicon = (e.favicons && e.favicons[0]) || ''; renderTabs(); });
  wv.addEventListener('did-finish-load', () => {
    try { tab.title = wv.getTitle() || tab.title; tab.url = wv.getURL(); } catch {}
    renderTabs(); syncChrome();
    // Fallback: some Electron builds do not fire page-title-updated for guests.
    wv.executeJavaScript('document.title').then((t) => {
      if (t) { tab.title = t; renderTabs(); }
    }).catch(() => {});
    recordHistory(tab);
    if (state.settings.fingerprintNoise) injectFingerprintNoise(wv);
    try { wv.setZoomFactor(tab.zoom); } catch {}
  });
  wv.addEventListener('did-fail-load', (e) => {
    if (e.errorCode === -3 || !e.isMainFrame) return; // aborted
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
    window.veil.contextMenu({ linkURL: e.params.linkURL || '', selectionText: e.params.selectionText || '' });
  });
  wv.addEventListener('found-in-page', (e) => {
    const r = e.result;
    $('find-result').textContent = r.matches ? (r.activeMatchOrdinal + ' / ' + r.matches) : 'No matches';
  });
  return wv;
}

function injectFingerprintNoise(wv) {
  // Honest, limited noise: canvas readback jitter + coarse navigator values.
  // This reduces some fingerprinting signals; it does not make you anonymous.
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

function navigateTab(tab, rawUrl) {
  const url = normalizeInput(rawUrl);
  if (!url) return;
  hideError();
  if (url === 'about:newtab') {
    tab.url = url; tab.title = 'New Tab';
    if (tab.webview) { tab.webview.remove(); tab.webview = null; }
    activateTab(tab.id); renderTabs(); syncChrome();
    return;
  }
  if (/\.onion(\/|$|:)/i.test(url) && !state.torModeOn) {
    toast('This is a .onion address — it only works with Tor mode ON. Turning Tor on…', 6000);
    toggleTor(true).then(() => navigateTab(tab, url));
    return;
  }
  const wv = ensureWebview(tab);
  tab.url = url;
  tab.title = url;
  activateTab(tab.id);
  wv.src = url;
  renderTabs(); syncChrome();
}

function activateTab(id) {
  activeTabId = id;
  for (const t of tabs) {
    if (t.webview) t.webview.classList.toggle('hidden', t.id !== id);
  }
  const tab = activeTab();
  $('newtab').classList.toggle('hidden', !(tab && !tab.webview));
  renderTabs();
  syncChrome();
}

function closeTab(id) {
  const idx = tabs.findIndex(t => t.id === id);
  if (idx < 0) return;
  const [tab] = tabs.splice(idx, 1);
  if (tab.webview) tab.webview.remove();
  if (!tabs.length) { createTab(); return; }
  if (activeTabId === id) activateTab(tabs[Math.max(0, idx - 1)].id);
  else renderTabs();
}

function renderTabs() {
  const wrap = $('tabs');
  wrap.innerHTML = '';
  for (const tab of tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === activeTabId ? ' active' : '');
    el.setAttribute('role', 'tab');
    el.title = tab.url;
    const icon = tab.loading
      ? '<span class="spinner"></span>'
      : (tab.favicon ? '<img class="tab-favicon" src="' + esc(tab.favicon) + '" alt="" onerror="this.remove()">' : '<span>🛡</span>');
    el.innerHTML = icon + '<span class="tab-title">' + esc(tab.title || 'New Tab') + '</span>' +
      '<button class="tab-close" title="Close tab (Ctrl+W)">✕</button>';
    el.addEventListener('click', () => activateTab(tab.id));
    el.querySelector('.tab-close').addEventListener('click', (e) => { e.stopPropagation(); closeTab(tab.id); });
    el.addEventListener('auxclick', (e) => { if (e.button === 1) closeTab(tab.id); });
    wrap.appendChild(el);
  }
}

function syncChrome() {
  const tab = activeTab();
  const wv = tab && tab.webview;
  let canBack = false, canForward = false;
  try { canBack = !!(wv && wv.canGoBack()); canForward = !!(wv && wv.canGoForward()); } catch {}
  $('back-btn').disabled = !canBack;
  $('forward-btn').disabled = !canForward;
  $('reload-btn').textContent = tab && tab.loading ? '✕' : '↻';
  $('loading-bar').classList.toggle('hidden', !(tab && tab.loading));
  if (document.activeElement !== $('address')) {
    $('address').value = tab && tab.url !== 'about:newtab' ? tab.url : '';
  }
  const url = tab ? tab.url : '';
  const icon = $('omni-icon');
  if (/\.onion(\/|$|:)/i.test(url)) { icon.textContent = '🧅'; icon.title = 'Onion service via Tor'; }
  else if (url.startsWith('https://')) { icon.textContent = '🔒'; icon.title = 'Encrypted connection (HTTPS)' + (state && state.torModeOn ? ' via Tor' : ''); }
  else if (url.startsWith('http://')) { icon.textContent = '⚠️'; icon.title = 'Not encrypted (HTTP)' + (state && state.torModeOn ? ' — but routed via Tor' : ''); }
  else { icon.textContent = '🛡'; icon.title = 'VeilCrypt new tab'; }
  $('star-btn').textContent = '☆';
}

async function recordHistory(tab) {
  if (!state || state.ghostMode || !state.settings.historyEnabled) return;
  if (!state.vault.unlocked) return; // history is only stored inside the encrypted vault
  if (!/^https?:\/\//.test(tab.url)) return;
  try { await window.veil.vaultAdd('history', { title: tab.title || tab.url, url: tab.url }); } catch {}
}

/* ---------------- Error page ---------------- */
function showError(title, text, url, showTorBtn) {
  $('error-title').textContent = title;
  $('error-text').textContent = text;
  $('error-url').textContent = url || '';
  $('error-tor').classList.toggle('hidden', !showTorBtn);
  $('error-page').classList.remove('hidden');
}
function hideError() { $('error-page').classList.add('hidden'); }

/* ---------------- Status / state ---------------- */
function torLabel() {
  if (!state.torModeOn) return 'Tor: Off';
  const t = state.tor || {};
  if (t.state === 'connected') return '🧅 Tor: On';
  if (t.state === 'connecting') return 'Tor: ' + (t.bootstrap || 0) + '%';
  if (t.state === 'failed') return 'Tor: Failed';
  return 'Tor: …';
}
function refreshStatus() {
  if (!state) return;
  $('blocked-count').textContent = state.blockedCount;
  $('card-blocked-value').textContent = state.blockedCount;
  const torBtn = $('tor-btn');
  torBtn.textContent = (state.torModeOn ? '' : '🧅 ') + torLabel();
  torBtn.className = 'pill ' + (!state.torModeOn ? 'tor-off'
    : state.tor.state === 'connected' ? 'tor-on'
    : state.tor.state === 'failed' ? 'tor-failed' : 'tor-connecting');
  $('card-tor-value').textContent = !state.torModeOn ? 'Off'
    : state.tor.state === 'connected' ? 'Connected ✓'
    : state.tor.state === 'connecting' ? 'Connecting ' + (state.tor.bootstrap || 0) + '%'
    : 'Failed — blocked';
  $('card-tor-btn').textContent = state.torModeOn ? 'Turn off Tor' : 'Turn on Tor';
  $('card-vault-value').textContent = !state.vault.exists ? 'Not created' : state.vault.unlocked ? 'Unlocked ✓' : 'Locked';
  $('card-mode-value').textContent = state.ghostMode ? 'Ghost 👻' : 'Normal';
  $('card-ghost-btn').textContent = state.ghostMode ? 'Exit ghost mode' : 'Ghost mode';
  document.body.classList.toggle('ghost', !!state.ghostMode);
  $('mode-badge').classList.toggle('hidden', !state.ghostMode);
  $('ghost-btn').classList.toggle('active', !!state.ghostMode);
  $('vault-btn').textContent = state.vault.unlocked ? '🔓' : '🔐';
}
async function refreshState() {
  state = await window.veil.getState();
  refreshStatus();
  return state;
}

/* ---------------- Tor / Ghost / Panic ---------------- */
async function toggleTor(force) {
  const on = typeof force === 'boolean' ? force : !state.torModeOn;
  if (on) toast('Starting Tor… pages stay blocked until Tor connects (fail-closed).', 6000);
  state = await window.veil.setTor(on);
  refreshStatus();
  if (on && state.tor.state === 'connected') {
    toast('Tor connected ✓ Your IP is hidden from websites. Use “Check Tor” to verify.');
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
async function toggleGhost(force) {
  const on = typeof force === 'boolean' ? force : !state.ghostMode;
  state = await window.veil.setGhost(on);
  for (const t of tabs) if (t.webview) t.webview.remove();
  tabs = []; activeTabId = null;
  createTab();
  refreshStatus();
  toast(on
    ? 'Ghost mode 👻 In-memory session: no history, cookies wiped when you exit ghost mode.'
    : 'Ghost mode off. Ghost session data was wiped.');
}
async function panic() {
  state = await window.veil.panic();
  if (state.ghostMode) state = await window.veil.setGhost(false);
  for (const t of tabs) if (t.webview) t.webview.remove();
  tabs = []; activeTabId = null;
  hideError();
  closePanel();
  createTab();
  refreshStatus();
  toast('Panic done: all tabs closed, cookies/cache cleared, vault locked.');
}

/* ---------------- Panels ---------------- */
function openPanel(view) {
  panelView = view;
  $('panel').classList.remove('hidden');
  renderPanel();
}
function closePanel() { panelView = null; $('panel').classList.add('hidden'); }

function toggleRow(key, label, desc) {
  const checked = state.settings[key] ? 'checked' : '';
  return '<div class="toggle-row"><div><div class="t-label">' + esc(label) + '</div>' +
    (desc ? '<div class="t-desc">' + esc(desc) + '</div>' : '') + '</div>' +
    '<label class="switch"><input type="checkbox" data-setting="' + key + '" ' + checked + '><span class="track"></span></label></div>';
}

function renderPanel() {
  const body = $('panel-body');
  const titles = { menu: 'Menu', settings: 'Settings', vault: '🔐 Encrypted Vault', downloads: 'Downloads', help: 'Help, About & Security' };
  $('panel-title').textContent = titles[panelView] || 'Menu';
  if (panelView === 'menu') body.innerHTML = menuHtml();
  else if (panelView === 'settings') body.innerHTML = settingsHtml();
  else if (panelView === 'downloads') body.innerHTML = downloadsHtml();
  else if (panelView === 'help') body.innerHTML = helpHtml();
  else if (panelView === 'vault') { body.innerHTML = '<p>Loading vault…</p>'; renderVault(); return; }
  bindPanel();
}

function menuHtml() {
  const item = (action, icon, label, hint) =>
    '<button class="menu-item" data-action="' + action + '"><span>' + icon + '</span>' + esc(label) +
    (hint ? '<span class="hint">' + esc(hint) + '</span>' : '') + '</button>';
  return item('new-tab', '＋', 'New tab', 'Ctrl+T') +
    item('tor', '🧅', state.torModeOn ? 'Turn Tor mode OFF' : 'Turn Tor mode ON', torLabel()) +
    item('check-tor', '✓', 'Check Tor (check.torproject.org)') +
    item('new-identity', '♻', 'New Tor identity (clear data + fresh circuits)') +
    item('ghost', '👻', state.ghostMode ? 'Exit ghost mode (wipes ghost data)' : 'Ghost (private) mode') +
    item('vault', '🔐', 'Encrypted vault — bookmarks, passwords, notes') +
    item('downloads', '⬇', 'Downloads') +
    item('find', '🔍', 'Find in page', 'Ctrl+F') +
    '<div class="menu-item"><span>🔎</span>Zoom<span class="hint">' +
      '<button class="btn small" data-action="zoom-out">−</button> ' +
      '<button class="btn small" data-action="zoom-reset">' + Math.round(((activeTab() || {}).zoom || 1) * 100) + '%</button> ' +
      '<button class="btn small" data-action="zoom-in">+</button></span></div>' +
    item('settings', '⚙', 'Settings') +
    item('help', '❓', 'Help, About & Security') +
    item('panic', '⚠', 'Panic — close all, clear data, lock vault', 'Ctrl+Shift+P');
}

function settingsHtml() {
  const s = state.settings;
  const sel = (key, options) => '<select data-setting-select="' + key + '">' +
    options.map(([v, l]) => '<option value="' + v + '"' + (s[key] === v ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select>';
  return '<h3>Search & home</h3>' +
    '<div class="field"><label>Search engine</label>' + sel('searchEngine', [['duckduckgo', 'DuckDuckGo (default)'], ['brave', 'Brave Search'], ['startpage', 'Startpage']]) + '</div>' +
    '<div class="field"><label>Homepage (empty = new tab page)</label><input type="text" id="set-homepage" value="' + esc(s.homepage) + '" placeholder="https://example.com"></div>' +
    '<h3>Tor</h3>' +
    '<p>' + esc(state.tor && state.tor.message ? state.tor.message : 'Tor is off.') + '</p>' +
    '<p>Bundled Tor engine: ' + (state.tor && state.tor.bundled ? 'found ✓ (official Tor Expert Bundle)' : 'not found — run scripts\\download-tor.ps1 or start Tor Browser') + '</p>' +
    '<div class="field"><label>Tor SOCKS port (bundled engine; external Tor on 9050/9150 is auto-detected)</label><input type="number" id="set-tor-port" value="' + esc(s.torSocksPort) + '" min="1024" max="65535"></div>' +
    '<div class="row"><button class="btn" data-action="check-tor">Check Tor</button><button class="btn" data-action="new-identity">New identity</button></div>' +
    '<h3>Privacy</h3>' +
    toggleRow('blockTrackers', 'Block ads & trackers', 'Built-in list: ' + state.builtinBlocklistCount + ' domains' + (state.easyList.count ? ' + EasyList: ' + state.easyList.count + ' domains (updated ' + String(state.easyList.updatedAt).slice(0, 10) + ')' : '')) +
    '<div class="row" style="margin:10px 0"><button class="btn small" id="easylist-btn">Fetch / update EasyList</button><span id="easylist-status"></span></div>' +
    toggleRow('blockThirdPartyCookies', 'Block third-party cookies', 'Stops cross-site tracking cookies.') +
    toggleRow('httpsOnly', 'HTTPS-Only mode', 'Upgrades http:// to https:// (except .onion and localhost).') +
    toggleRow('doNotTrack', 'Send Do-Not-Track header') +
    toggleRow('globalPrivacyControl', 'Send Global Privacy Control (Sec-GPC) header') +
    toggleRow('referrerTrim', 'Trim referrer cross-site', 'Other sites only see the origin, not the full page URL.') +
    toggleRow('historyEnabled', 'Save history in encrypted vault', 'History is stored only while the vault is unlocked. Never in ghost mode.') +
    toggleRow('fingerprintNoise', 'Fingerprint noise (experimental)', 'Canvas readback jitter + coarse CPU/RAM values. May break a few sites; reduces some fingerprint signals, not full anonymity.') +
    '<div class="field" style="margin-top:12px"><label>User-agent preset</label>' + sel('userAgentPreset', [['default', 'Default (Chromium, Electron tag removed)'], ['chrome-win', 'Generic Windows Chrome'], ['firefox-win', 'Generic Windows Firefox']]) + '</div>' +
    '<div class="field"><label>WebRTC leak protection (applies after restart)</label>' + sel('webrtcPolicy', [['disable_non_proxied_udp', 'Strong: disable non-proxied UDP (recommended)'], ['default_public_interface_only', 'Medium: public interface only'], ['default', 'Off: browser default']]) + '</div>' +
    '<h3>Vault</h3>' +
    '<div class="field"><label>Auto-lock vault after (minutes, 0 = never)</label><input type="number" id="set-autolock" value="' + esc(s.autoLockMinutes) + '" min="0" max="1440"></div>' +
    '<h3>Downloads</h3>' +
    '<p class="mono">' + esc(state.downloadDir) + '</p>' +
    '<div class="row"><button class="btn small" id="download-dir-btn">Choose download folder…</button></div>' +
    '<h3>Danger zone</h3>' +
    '<p>Wipe everything deletes the vault file (bookmarks, passwords, notes, history), cookies, cache and the EasyList cache. This cannot be undone.</p>' +
    '<div class="field"><label>Type WIPE to confirm</label><input type="text" id="wipe-input" placeholder="WIPE"></div>' +
    '<button class="btn danger" id="wipe-btn">Wipe everything</button>' +
    '<div class="error-msg" id="settings-error"></div>';
}

function downloadsHtml() {
  if (!state.downloads.length) return '<p class="empty">No downloads yet this session.</p>';
  return state.downloads.map(d => {
    const pct = d.total > 0 ? Math.round(100 * d.received / d.total) : 0;
    const size = d.total > 0 ? (d.received / 1048576).toFixed(1) + ' / ' + (d.total / 1048576).toFixed(1) + ' MB' : '';
    return '<div class="item"><div class="item-title">' + esc(d.filename) + '</div>' +
      '<div class="item-sub">' + esc(d.state) + (size ? ' · ' + size : '') + '<br>' + esc(d.path) + '</div>' +
      (d.state === 'progressing' ? '<div class="progress"><div style="width:' + pct + '%"></div></div>' : '') +
      '<div class="item-actions">' +
      (d.state === 'completed' ? '<button class="btn small" data-dl-open="' + esc(d.path) + '">Open file</button>' : '') +
      '<button class="btn small" data-dl-folder="' + esc(d.path) + '">Open folder</button></div></div>';
  }).join('') + '<button class="btn" id="downloads-clear">Clear finished</button>';
}

function helpHtml() {
  const rows = [
    ['Ctrl+T', 'New tab'], ['Ctrl+W', 'Close tab'], ['Ctrl+L', 'Focus address bar'],
    ['Ctrl+F', 'Find in page'], ['Ctrl+R / F5', 'Reload'], ['Alt+← / Alt+→', 'Back / forward'],
    ['Ctrl+Tab', 'Next tab'], ['Ctrl+ + / − / 0', 'Zoom in / out / reset'],
    ['Ctrl+Shift+P', 'Panic: close all, clear data, lock vault'],
  ].map(([k, v]) => '<tr><td>' + esc(k) + '</td><td>' + esc(v) + '</td></tr>').join('');
  return '<h3>About</h3>' +
    '<p><strong>VeilCrypt Browser v' + esc(state.version) + '</strong> — Hard-encrypted. Tor-ready. Tracker-proof.</p>' +
    '<p>A Chromium-based (Electron) privacy browser built by Shiboshree Roy, Qodora Software Solution Service Ltd. (Dhaka, Bangladesh).</p>' +
    '<h3>What Tor mode does</h3>' +
    '<p>All tab traffic goes through the Tor network (SOCKS5, remote DNS), so websites see a Tor exit-node IP instead of yours, and .onion sites work. If Tor cannot connect, pages are <strong>blocked</strong> (fail-closed) — they never silently load directly.</p>' +
    '<h3>Honest limits — read this</h3>' +
    '<p>• VeilCrypt is <strong>not</strong> the Tor Browser and does not claim stronger anonymity than Tor. Tor Browser has extra anti-fingerprinting hardening that a Chromium-based browser cannot fully copy.</p>' +
    '<p>• No browser makes you 100% anonymous. Logging into your own accounts, downloading and opening files, or posting identifying details can still reveal you.</p>' +
    '<p>• The vault is encrypted with AES-256-GCM + scrypt. If you forget the master password, nobody can recover it — not even us.</p>' +
    '<p>• Tracker blocking uses domain lists; some trackers will still get through. Fingerprint noise is experimental.</p>' +
    '<p>• Certificate errors are always blocked. There is no “proceed anyway” button — that is deliberate.</p>' +
    '<h3>Keyboard shortcuts</h3><table class="shortcuts">' + rows + '</table>' +
    '<h3>First steps</h3>' +
    '<p>1. Create your vault (🔐) with a strong master password.<br>2. Turn on Tor (🧅), wait for 100%, then open “Check Tor”.<br>3. Use Ghost mode (👻) for sessions that must leave no trace.<br>4. Panic button (⚠) wipes the session instantly.</p>';
}

/* ---------------- Vault panel ---------------- */
async function renderVault() {
  const body = $('panel-body');
  if (!state.vault.exists) {
    body.innerHTML = '<p>Create your encrypted vault. Bookmarks, history, passwords and secure notes are stored only inside it, encrypted with <strong>AES-256-GCM</strong> and a <strong>scrypt</strong>-derived key from your master password.</p>' +
      '<p><strong>Warning:</strong> if you forget the master password, the vault cannot be recovered.</p>' +
      '<div class="field"><label>Master password (min 8 characters)</label><input type="password" id="vault-pw" autocomplete="new-password"></div>' +
      '<div class="field"><label>Repeat master password</label><input type="password" id="vault-pw2" autocomplete="new-password"></div>' +
      '<button class="btn primary" id="vault-create-btn">Create encrypted vault</button>' +
      '<div class="error-msg" id="vault-error"></div>';
    $('vault-create-btn').onclick = async () => {
      const pw = $('vault-pw').value;
      if (pw !== $('vault-pw2').value) { $('vault-error').textContent = 'Passwords do not match.'; return; }
      try { await window.veil.vaultCreate(pw); await refreshState(); renderVault(); toast('Vault created and unlocked ✓'); }
      catch (e) { $('vault-error').textContent = cleanErr(e); }
    };
    return;
  }
  if (!state.vault.unlocked) {
    body.innerHTML = '<p>Vault is <strong>locked</strong>. Enter your master password to unlock bookmarks, history, passwords and notes.</p>' +
      '<div class="field"><label>Master password</label><input type="password" id="vault-pw" autocomplete="current-password"></div>' +
      '<button class="btn primary" id="vault-unlock-btn">Unlock vault</button>' +
      '<div class="error-msg" id="vault-error"></div>';
    const unlock = async () => {
      try { await window.veil.vaultUnlock($('vault-pw').value); await refreshState(); renderVault(); toast('Vault unlocked ✓'); }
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
  const sections = [['bookmarks', '⭐ Bookmarks'], ['history', '🕘 History'], ['passwords', '🔑 Passwords'], ['notes', '📝 Notes']];
  let html = '<div class="vault-tabs">' + sections.map(([k, l]) =>
    '<button class="vault-tab' + (vaultSection === k ? ' active' : '') + '" data-vault-section="' + k + '">' + l + ' (' + data[k].length + ')</button>').join('') + '</div>';

  if (vaultSection === 'bookmarks') {
    html += '<div class="field"><label>Title</label><input type="text" id="bm-title"></div>' +
      '<div class="field"><label>URL</label><input type="text" id="bm-url" placeholder="https://example.com"></div>' +
      '<button class="btn primary" id="bm-add">Add bookmark</button><h3>Saved</h3>' +
      (data.bookmarks.length ? data.bookmarks.map(b => itemHtml(b.title, b.url,
        '<button class="btn small" data-open-url="' + esc(b.url) + '">Open</button>' +
        '<button class="btn small" data-vault-delete="bookmarks|' + b.id + '">Delete</button>')).join('')
        : '<p class="empty">No bookmarks yet. Use ☆ in the address bar.</p>');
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
    await refreshState(); renderVault(); toast('Password saved in encrypted vault ✓');
  };
  if ($('note-add')) $('note-add').onclick = async () => {
    if (!$('note-body').value.trim()) { $('vault-error').textContent = 'Note is empty.'; return; }
    await window.veil.vaultAdd('notes', { title: $('note-title').value.trim() || 'Untitled note', body: $('note-body').value });
    await refreshState(); renderVault();
  };
  $('vault-lock-btn').onclick = async () => { await window.veil.vaultLock(); await refreshState(); renderVault(); };
  $('vault-change-btn').onclick = async () => {
    try { await window.veil.vaultChangePassword($('vault-new-pw').value); toast('Master password changed ✓'); renderVault(); }
    catch (e) { $('vault-error').textContent = cleanErr(e); }
  };
}
function itemHtml(title, sub, actions) {
  return '<div class="item"><div class="item-title">' + esc(title) + '</div>' +
    '<div class="item-sub">' + esc(sub) + '</div><div class="item-actions">' + actions + '</div></div>';
}
function cleanErr(e) {
  return String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

/* ---------------- Panel binding ---------------- */
async function handleAction(action) {
  const tab = activeTab();
  switch (action) {
    case 'new-tab': closePanel(); createTab(); $('address').focus(); break;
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
    case 'find': closePanel(); showFind(); break;
    case 'panic': await panic(); break;
    case 'zoom-in': setZoom(0.1); break;
    case 'zoom-out': setZoom(-0.1); break;
    case 'zoom-reset': setZoom(0, true); break;
  }
}
function setZoom(delta, reset) {
  const tab = activeTab();
  if (!tab) return;
  tab.zoom = reset ? 1 : Math.min(3, Math.max(0.3, Math.round((tab.zoom + delta) * 10) / 10));
  if (tab.webview) try { tab.webview.setZoomFactor(tab.zoom); } catch {}
  toast('Zoom ' + Math.round(tab.zoom * 100) + '%', 1500);
  if (panelView === 'menu') renderPanel();
}

function bindPanel() {
  const body = $('panel-body');
  body.querySelectorAll('[data-action]').forEach(b => b.onclick = (e) => { e.stopPropagation(); handleAction(b.dataset.action); });
  body.querySelectorAll('[data-setting]').forEach(input => {
    input.onchange = async () => {
      state = await window.veil.setSettings({ [input.dataset.setting]: input.checked });
      refreshStatus();
      toast('Setting saved.');
    };
  });
  body.querySelectorAll('[data-setting-select]').forEach(sel => {
    sel.onchange = async () => {
      state = await window.veil.setSettings({ [sel.dataset.settingSelect]: sel.value });
      refreshStatus();
      if (sel.dataset.settingSelect === 'webrtcPolicy') toast('WebRTC policy applies after restarting VeilCrypt.', 6000);
      else toast('Setting saved.');
    };
  });
  if ($('set-homepage')) $('set-homepage').onchange = async (e) => { state = await window.veil.setSettings({ homepage: e.target.value.trim() }); toast('Homepage saved.'); };
  if ($('set-tor-port')) $('set-tor-port').onchange = async (e) => { state = await window.veil.setSettings({ torSocksPort: Number(e.target.value) || 9150 }); toast('Tor port saved. Toggle Tor off/on to apply.'); };
  if ($('set-autolock')) $('set-autolock').onchange = async (e) => { state = await window.veil.setSettings({ autoLockMinutes: Number(e.target.value) || 0 }); toast('Auto-lock saved.'); };
  if ($('easylist-btn')) $('easylist-btn').onclick = async () => {
    $('easylist-status').textContent = 'Downloading…';
    try {
      const info = await window.veil.updateEasyList();
      await refreshState();
      $('easylist-status').textContent = '✓ ' + info.count + ' domains';
      toast('EasyList updated: ' + info.count + ' tracker domains added.');
      renderPanel();
    } catch (e) { $('easylist-status').textContent = cleanErr(e); }
  };
  if ($('download-dir-btn')) $('download-dir-btn').onclick = async () => { state = await window.veil.chooseDownloadDir(); renderPanel(); };
  if ($('wipe-btn')) $('wipe-btn').onclick = async () => {
    try {
      state = await window.veil.wipeAll($('wipe-input').value.trim());
      await panic();
      toast('Everything wiped: vault deleted, cookies/cache cleared.', 7000);
    } catch (e) { $('settings-error').textContent = cleanErr(e); }
  };
  body.querySelectorAll('[data-dl-open]').forEach(b => b.onclick = () => window.veil.openDownloadFile(b.dataset.dlOpen));
  body.querySelectorAll('[data-dl-folder]').forEach(b => b.onclick = () => window.veil.openDownloadFolder(b.dataset.dlFolder));
  if ($('downloads-clear')) $('downloads-clear').onclick = async () => { await window.veil.clearDownloads(); await refreshState(); renderPanel(); };
}

/* ---------------- Find ---------------- */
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

/* ---------------- Wiring ---------------- */
function goFromAddress() {
  const tab = activeTab() || createTab();
  navigateTab(tab, $('address').value);
  $('address').blur();
}

async function init() {
  await refreshState();
  createTab(state.settings.homepage ? normalizeInput(state.settings.homepage) : null);
  refreshStatus();

  $('new-tab-btn').onclick = () => { createTab(); $('address').focus(); };
  $('back-btn').onclick = () => { const t = activeTab(); if (t && t.webview) t.webview.goBack(); };
  $('forward-btn').onclick = () => { const t = activeTab(); if (t && t.webview) t.webview.goForward(); };
  $('reload-btn').onclick = () => {
    const t = activeTab();
    if (!t || !t.webview) return;
    if (t.loading) t.webview.stop(); else t.webview.reload();
  };
  $('home-btn').onclick = () => {
    const t = activeTab() || createTab();
    navigateTab(t, state.settings.homepage || 'about:newtab');
  };
  $('address').addEventListener('keydown', (e) => { if (e.key === 'Enter') goFromAddress(); });
  $('address').addEventListener('focus', () => $('address').select());
  $('star-btn').onclick = async () => {
    const tab = activeTab();
    if (!tab || !/^https?:\/\//.test(tab.url)) { toast('Open a web page first, then bookmark it.'); return; }
    if (state.ghostMode) { toast('Bookmarks are not saved in ghost mode.'); return; }
    if (!state.vault.unlocked) { openPanel('vault'); toast('Unlock (or create) your vault first — bookmarks are stored encrypted.'); return; }
    const res = await window.veil.vaultAdd('bookmarks', { title: tab.title || tab.url, url: tab.url });
    await refreshState();
    toast(res && res.duplicate ? 'Already bookmarked.' : 'Bookmarked in encrypted vault ⭐');
  };
  $('shield-btn').onclick = () => openPanel('settings');
  $('tor-btn').onclick = () => toggleTor();
  $('ghost-btn').onclick = () => toggleGhost();
  $('vault-btn').onclick = () => openPanel('vault');
  $('downloads-btn').onclick = () => openPanel('downloads');
  $('panic-btn').onclick = () => panic();
  $('menu-btn').onclick = () => (panelView === 'menu' ? closePanel() : openPanel('menu'));
  $('panel-close').onclick = closePanel;
  $('card-tor-btn').onclick = () => toggleTor();
  $('card-vault-btn').onclick = () => openPanel('vault');
  $('card-privacy-btn').onclick = () => openPanel('settings');
  $('card-ghost-btn').onclick = () => toggleGhost();
  $('newtab-go').onclick = () => navigateTab(activeTab() || createTab(), $('newtab-search').value);
  $('newtab-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('newtab-go').click(); });
  document.querySelectorAll('.shortcut').forEach(b => b.onclick = () => navigateTab(activeTab() || createTab(), b.dataset.url));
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
  window.veil.on('downloads-changed', (d) => { state.downloads = d; if (panelView === 'downloads') renderPanel(); });
  window.veil.on('open-tab', ({ url }) => createTab(url));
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
  window.veil.on('nav-command', (cmd) => {
    const t = activeTab();
    if (!t || !t.webview) return;
    if (cmd === 'back') t.webview.goBack();
    if (cmd === 'forward') t.webview.goForward();
    if (cmd === 'reload') t.webview.reload();
  });
  window.veil.on('shortcut', (name) => handleShortcut(name));

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); panic(); }
    else if (mod && e.key.toLowerCase() === 't') { e.preventDefault(); createTab(); $('address').focus(); }
    else if (mod && e.key.toLowerCase() === 'w') { e.preventDefault(); if (activeTabId) closeTab(activeTabId); }
    else if (mod && e.key.toLowerCase() === 'l') { e.preventDefault(); $('address').focus(); $('address').select(); }
    else if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); showFind(); }
    else if (mod && e.key.toLowerCase() === 'r') { e.preventDefault(); const t = activeTab(); if (t && t.webview) t.webview.reload(); }
    else if (e.key === 'F5') { e.preventDefault(); const t = activeTab(); if (t && t.webview) t.webview.reload(); }
    else if (mod && e.key === 'Tab') {
      e.preventDefault();
      const i = tabs.findIndex(t => t.id === activeTabId);
      activateTab(tabs[(i + (e.shiftKey ? tabs.length - 1 : 1)) % tabs.length].id);
    }
    else if (mod && (e.key === '+' || e.key === '=')) { e.preventDefault(); setZoom(0.1); }
    else if (mod && e.key === '-') { e.preventDefault(); setZoom(-0.1); }
    else if (mod && e.key === '0') { e.preventDefault(); setZoom(0, true); }
    else if (e.altKey && e.key === 'ArrowLeft') { const t = activeTab(); if (t && t.webview) t.webview.goBack(); }
    else if (e.altKey && e.key === 'ArrowRight') { const t = activeTab(); if (t && t.webview) t.webview.goForward(); }
    else if (e.key === 'Escape') { closePanel(); hideFind(); }
  });
}

function handleShortcut(name) {
  // Shortcuts pressed while a guest page has focus (forwarded from main process).
  if (name === 'new-tab') { createTab(); $('address').focus(); }
  else if (name === 'close-tab') { if (activeTabId) closeTab(activeTabId); }
  else if (name === 'address') { $('address').focus(); $('address').select(); }
  else if (name === 'find') showFind();
  else if (name === 'panic') panic();
  else if (name === 'reload') { const t = activeTab(); if (t && t.webview) t.webview.reload(); }
  else if (name === 'zoom-in') setZoom(0.1);
  else if (name === 'zoom-out') setZoom(-0.1);
  else if (name === 'zoom-reset') setZoom(0, true);
}

init().catch((e) => { document.body.innerHTML += '<pre style="padding:20px;color:#f87171">Startup error: ' + esc(e.message) + '</pre>'; });
