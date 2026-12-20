'use strict';
const { app, BrowserWindow, session, ipcMain, shell, Menu, clipboard, dialog, net, webContents, nativeTheme, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Vault } = require('./lib/vault');
const { TorManager } = require('./lib/tor-manager');
const utils = require('./lib/utils');
const BUILTIN_BLOCKLIST = require('./lib/blocklist');
const { LibraryStore } = require('./lib/store');
const core = require('./lib/browser-core');

// Test/portable override: keep smoke runs out of the real user profile.
if (process.env.VEILCRYPT_USER_DATA) {
  try { app.setPath('userData', process.env.VEILCRYPT_USER_DATA); } catch {}
}

const APP_NAME = 'VeilCrypt Browser';
const PARTITION_NORMAL = 'persist:veilcrypt';
const PARTITION_GHOST = 'veilcrypt-ghost'; // no "persist:" => in-memory only

const DEFAULT_SETTINGS = {
  searchEngine: 'duckduckgo',
  homepage: '',
  torSocksPort: 9150,
  blockTrackers: true,
  blockThirdPartyCookies: true,
  doNotTrack: true,
  globalPrivacyControl: true,
  referrerTrim: true,
  httpsOnly: true,
  historyEnabled: true,
  userAgentPreset: 'default', // default | chrome-win | firefox-win
  fingerprintNoise: false,
  webrtcPolicy: 'disable_non_proxied_udp', // applied at startup; change needs restart
  autoLockMinutes: 15,
  downloadDir: '',
  // v2 Professional
  theme: 'dark', // dark | light | system
  showBookmarksBar: true,
  restoreSession: true,
  memorySaver: true,
  memorySaverMinutes: 15,
  askDownloadLocation: false,
  permissionMode: 'ask', // ask | deny
  checkUpdatesOnStartup: false,
  // Full display: open maximized filling the display work area by default.
  startMaximized: true,
  windowState: null, // {x,y,width,height,maximized} last normal bounds
  // Page size: big by default (pages looked small), per-site zoom remembered.
  defaultPageZoom: core.DEFAULT_PAGE_ZOOM, // 1.25
  siteZoom: {}, // {origin: factor}
};

const SETTING_RULES = {
  bool: ['blockTrackers', 'blockThirdPartyCookies', 'doNotTrack', 'globalPrivacyControl',
    'referrerTrim', 'httpsOnly', 'historyEnabled', 'fingerprintNoise', 'showBookmarksBar',
    'restoreSession', 'memorySaver', 'askDownloadLocation', 'checkUpdatesOnStartup', 'startMaximized'],
  enum: {
    searchEngine: Object.keys(core.SEARCH_ENGINES),
    theme: ['dark', 'light', 'system'],
    userAgentPreset: ['default', 'chrome-win', 'firefox-win'],
    webrtcPolicy: ['default', 'default_public_interface_only', 'disable_non_proxied_udp'],
    permissionMode: ['ask', 'deny'],
  },
  number: { torSocksPort: [1024, 65535], autoLockMinutes: [0, 1440], memorySaverMinutes: [1, 240] },
  string: ['homepage', 'downloadDir'],
};
function sanitizeSettingsPatch(patch) {
  const clean = {};
  if (!patch || typeof patch !== 'object') return clean;
  for (const k of SETTING_RULES.bool) if (k in patch) clean[k] = !!patch[k];
  for (const [k, allowed] of Object.entries(SETTING_RULES.enum)) {
    if (k in patch && allowed.includes(patch[k])) clean[k] = patch[k];
  }
  for (const [k, [min, max]] of Object.entries(SETTING_RULES.number)) {
    if (k in patch && Number.isFinite(Number(patch[k]))) {
      clean[k] = Math.max(min, Math.min(max, Math.round(Number(patch[k]))));
    }
  }
  for (const k of SETTING_RULES.string) {
    if (k in patch && typeof patch[k] === 'string') clean[k] = patch[k].slice(0, 1000);
  }
  if (clean.homepage && !/^https?:\/\//i.test(clean.homepage)) delete clean.homepage;
  if ('defaultPageZoom' in patch) clean.defaultPageZoom = core.sanitizeDefaultPageZoom(patch.defaultPageZoom);
  if ('siteZoom' in patch) clean.siteZoom = core.sanitizeSiteZoom(patch.siteZoom);
  if ('windowState' in patch) {
    const ws = core.sanitizeWindowState(patch.windowState);
    if (ws) clean.windowState = ws; else if (patch.windowState === null) clean.windowState = null;
  }
  return clean;
}

const UA_PRESETS = {
  'chrome-win': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'firefox-win': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
};

let mainWindow = null;
let settings = { ...DEFAULT_SETTINGS };
let vault = null;
let tor = null;
let torModeOn = false;
let ghostMode = false;
let blockedCount = 0;
let blockSet = new Set(BUILTIN_BLOCKLIST);
let downloads = [];
let library = null; // LibraryStore: history/bookmarks/notes/session/download records
const downloadItems = new Map(); // id -> Electron DownloadItem (live only)
const shieldByOrigin = new Map(); // origin -> {count, hosts:Set}
let shieldSendTimer = null;
function shieldPayload() {
  const out = {};
  for (const [origin, v] of shieldByOrigin) out[origin] = { count: v.count, hosts: [...v.hosts].slice(0, 60) };
  return out;
}
function noteBlocked(details, host) {
  blockedCount++;
  let origin = '';
  try { origin = new URL(details.referrer || '').origin; } catch {}
  if (!origin || origin === 'null') {
    try {
      const wc = details.webContentsId ? webContents.fromId(details.webContentsId) : null;
      if (wc) origin = new URL(wc.getURL()).origin;
    } catch {}
  }
  if (origin && origin !== 'null') {
    const rec = shieldByOrigin.get(origin) || { count: 0, hosts: new Set() };
    rec.count++; rec.hosts.add(host);
    shieldByOrigin.set(origin, rec);
  }
  if (!shieldSendTimer) {
    shieldSendTimer = setTimeout(() => {
      shieldSendTimer = null;
      send('blocked-count', blockedCount);
      send('shield-changed', shieldPayload());
    }, 400);
  }
}
const pendingPermissions = new Map(); // id -> {callback, timer}
const allowedPermissions = new Set(); // "origin|permission" for this run

function userData() { return app.getPath('userData'); }
function settingsPath() { return path.join(userData(), 'settings.json'); }
function loadSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    settings = { ...DEFAULT_SETTINGS, ...parsed };
    settings.startMaximized = settings.startMaximized !== false;
    settings.windowState = core.sanitizeWindowState(settings.windowState);
    settings.defaultPageZoom = core.sanitizeDefaultPageZoom(settings.defaultPageZoom);
    settings.siteZoom = core.sanitizeSiteZoom(settings.siteZoom);
  } catch { settings = { ...DEFAULT_SETTINGS }; }
  return settings;
}
function saveSettings() {
  fs.mkdirSync(userData(), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2));
}

// WebRTC policy must be set before app ready. Read settings file early (best effort).
try {
  const early = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8'));
  const policy = early.webrtcPolicy || DEFAULT_SETTINGS.webrtcPolicy;
  if (['default', 'default_public_interface_only', 'disable_non_proxied_udp'].includes(policy)) {
    app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', policy);
  }
} catch {
  app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', DEFAULT_SETTINGS.webrtcPolicy);
}
app.commandLine.appendSwitch('disable-features', 'AutofillServerCommunication,Translate');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function loadEasyListCache() {
  try {
    const cached = JSON.parse(fs.readFileSync(path.join(userData(), 'easylist-domains.json'), 'utf8'));
    if (Array.isArray(cached.domains)) {
      blockSet = new Set([...BUILTIN_BLOCKLIST, ...cached.domains]);
      return { count: cached.domains.length, updatedAt: cached.updatedAt };
    }
  } catch {}
  return { count: 0, updatedAt: null };
}
let easyListInfo = { count: 0, updatedAt: null };

function applyUserAgent(sess) {
  const ua = UA_PRESETS[settings.userAgentPreset];
  if (ua) sess.setUserAgent(ua);
  else sess.setUserAgent(app.userAgentFallback.replace(/\sElectron\/[\d.]+/, '').replace(/\sveilcrypt-browser\/[\d.]+/i, ''));
}

async function applyProxy() {
  const sessions = [session.fromPartition(PARTITION_NORMAL), session.fromPartition(PARTITION_GHOST), session.defaultSession];
  for (const sess of sessions) {
    if (torModeOn) {
      // Fail-closed: proxy is set the moment Tor mode turns on, even while Tor
      // is still bootstrapping or has failed — pages error out, never go direct.
      await sess.setProxy({ proxyRules: `socks5://127.0.0.1:${tor.socksPort}`, proxyBypassRules: '<-loopback>' });
    } else {
      await sess.setProxy({ mode: 'direct' });
    }
  }
}

function setupSession(sess) {
  applyUserAgent(sess);

  sess.setPermissionRequestHandler((webContents, permission, callback, details) => {
    // Fullscreen (video) never prompts in Chrome; prompting here would leave
    // requestFullscreen() hanging forever. Esc/F11 always exits.
    if (permission === 'fullscreen') return callback(true);
    if (settings.permissionMode === 'deny') return callback(false);
    const origin = (() => { try { return new URL(details.requestingUrl || webContents.getURL()).origin; } catch { return ''; } })();
    const key = origin + '|' + permission;
    if (allowedPermissions.has(key)) return callback(true);
    const id = crypto.randomUUID();
    const timer = setTimeout(() => { pendingPermissions.delete(id); callback(false); }, 30000);
    pendingPermissions.set(id, { callback, timer, key });
    send('permission-request', { id, permission, origin });
  });
  sess.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (permission === 'fullscreen') return true;
    return allowedPermissions.has(requestingOrigin + '|' + permission);
  });

  sess.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    if (!/^https?:\/\//i.test(url)) return callback({});
    let host = '';
    try { host = new URL(url).hostname; } catch { return callback({}); }

    if (settings.httpsOnly && url.startsWith('http://') && !utils.isOnionUrl(url) && !utils.isLocalUrl(url)) {
      return callback({ redirectURL: utils.upgradeToHttps(url) });
    }
    if (settings.blockTrackers && details.resourceType !== 'mainFrame' && utils.hostMatchesBlocklist(host, blockSet)) {
      noteBlocked(details, host);
      return callback({ cancel: true });
    }
    callback({});
  });

  sess.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    if (settings.doNotTrack) headers['DNT'] = '1';
    if (settings.globalPrivacyControl) headers['Sec-GPC'] = '1';
    const referrer = headers['Referer'] || headers['Referrer'] || details.referrer || '';
    if (settings.referrerTrim && referrer) {
      try {
        const r = new URL(referrer);
        if (utils.isThirdParty(details.url, referrer)) headers['Referer'] = r.origin + '/';
      } catch { delete headers['Referer']; }
    }
    if (settings.blockThirdPartyCookies && referrer && utils.isThirdParty(details.url, referrer)) {
      delete headers['Cookie'];
    }
    callback({ requestHeaders: headers });
  });

  sess.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    if (settings.blockThirdPartyCookies && details.referrer && utils.isThirdParty(details.url, details.referrer)) {
      for (const k of Object.keys(headers)) if (k.toLowerCase() === 'set-cookie') delete headers[k];
    }
    callback({ responseHeaders: headers });
  });

  sess.on('will-download', (event, item) => {
    let savePath = '';
    if (!settings.askDownloadLocation) {
      const dir = settings.downloadDir || app.getPath('downloads');
      fs.mkdirSync(dir, { recursive: true });
      savePath = path.join(dir, item.getFilename());
      if (fs.existsSync(savePath)) {
        const ext = path.extname(savePath);
        savePath = path.join(dir, path.basename(savePath, ext) + ' (' + Date.now() + ')' + ext);
      }
      item.setSavePath(savePath);
    } // else: no save path set -> Electron shows the native Save dialog
    const rec = {
      id: crypto.randomUUID(), filename: item.getFilename(), path: savePath,
      url: item.getURL(), total: item.getTotalBytes(), received: 0, state: 'progressing',
      paused: false, startedAt: new Date().toISOString(),
    };
    downloads.unshift(rec);
    downloadItems.set(rec.id, item);
    if (!ghostMode && library) library.upsertDownload(rec);
    send('downloads-changed', downloads);
    item.on('updated', (_e, state) => {
      rec.received = item.getReceivedBytes(); rec.total = item.getTotalBytes();
      rec.path = item.getSavePath() || rec.path;
      rec.paused = item.isPaused();
      rec.state = state === 'interrupted' ? 'interrupted' : 'progressing';
      send('downloads-changed', downloads);
    });
    item.once('done', (_e, state) => {
      rec.state = state; rec.paused = false;
      rec.received = item.getReceivedBytes();
      rec.path = item.getSavePath() || rec.path;
      downloadItems.delete(rec.id);
      if (!ghostMode && library) library.upsertDownload(rec);
      send('downloads-changed', downloads);
      send('notice', state === 'completed' ? 'Download complete: ' + rec.filename : 'Download ' + state + ': ' + rec.filename);
    });
  });
}

let htmlFullscreen = false; // a web page (video) requested fullscreen
let fullDisplayFallback = null; // restore bounds when WM lacks maximize (Xvfb)
let fullscreenBeforeHtml = false; // browser F11 state before page fullscreen
let windowSaveTimer = null;

function windowStatePayload() {
  if (!mainWindow || mainWindow.isDestroyed()) return { fullscreen: false, maximized: false, bounds: null };
  return {
    fullscreen: mainWindow.isFullScreen(),
    maximized: mainWindow.isMaximized(),
    bounds: mainWindow.getBounds(),
    htmlFullscreen,
  };
}
function sendWindowState() { send('window-state', windowStatePayload()); }

/** Persist last normal bounds + maximized flag (never fullscreen bounds). */
function persistWindowState() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
  if (mainWindow.isFullScreen()) return; // keep pre-fullscreen restore bounds
  try {
    if (fullDisplayFallback && !mainWindow.isMaximized()) {
      // Bounds were forced to the work area because the WM has no maximize;
      // persist the real restore bounds + maximized flag, not the forced size.
      settings.windowState = core.sanitizeWindowState({ ...fullDisplayFallback, maximized: true });
      saveSettings();
      return;
    }
    const normal = mainWindow.getNormalBounds();
    settings.windowState = core.sanitizeWindowState({ ...normal, maximized: mainWindow.isMaximized() });
    saveSettings();
  } catch {}
}
function schedulePersistWindowState() {
  clearTimeout(windowSaveTimer);
  windowSaveTimer = setTimeout(persistWindowState, 400);
}

function setBrowserFullscreen(on) {
  if (!mainWindow || mainWindow.isDestroyed()) return windowStatePayload();
  mainWindow.setFullScreen(!!on);
  // enter/leave-full-screen events also fire; send now for instant UI sync.
  setTimeout(sendWindowState, 60);
  return windowStatePayload();
}

function createWindow() {
  const saved = core.sanitizeWindowState(settings.windowState);
  let workArea = screen.getPrimaryDisplay().workArea;
  if (saved && saved.x !== null && saved.y !== null) {
    try { workArea = screen.getDisplayMatching(saved).workArea; } catch {}
  }
  const initial = core.resolveInitialWindow({
    startMaximized: settings.startMaximized, saved, workArea,
  });
  mainWindow = new BrowserWindow({
    ...initial.bounds,
    minWidth: core.MIN_WINDOW.width, minHeight: core.MIN_WINDOW.height,
    show: false,
    fullscreenable: true,
    title: APP_NAME,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    backgroundColor: '#0b1220',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  });
  // Full display by default: maximize into the work area before first paint
  // is shown, so there is no small-window flash (Chrome maximized behaviour).
  const ensureFullDisplay = () => {
    if (!initial.maximized || !mainWindow || mainWindow.isDestroyed() || mainWindow.isFullScreen()) return;
    if (!mainWindow.isMaximized()) mainWindow.maximize();
    if (!mainWindow.isMaximized()) {
      // No window manager maximize support (e.g. bare Xvfb): fill the work
      // area directly so full display still holds. On Windows maximize()
      // succeeds above and normal restore bounds are preserved natively.
      fullDisplayFallback = initial.bounds;
      mainWindow.setBounds(workArea);
    }
  };
  if (initial.maximized) mainWindow.maximize();
  mainWindow.once('ready-to-show', () => {
    ensureFullDisplay();
    mainWindow.show();
    ensureFullDisplay();
    sendWindowState();
  });
  setTimeout(ensureFullDisplay, 700);
  // Safety: never leave the user with an invisible window if ready-to-show
  // is delayed by a slow first paint.
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      if (initial.maximized) mainWindow.maximize();
      mainWindow.show();
    }
  }, 3000);
  mainWindow.on('maximize', () => { schedulePersistWindowState(); sendWindowState(); });
  mainWindow.on('unmaximize', () => { schedulePersistWindowState(); sendWindowState(); });
  mainWindow.on('resize', schedulePersistWindowState);
  mainWindow.on('move', schedulePersistWindowState);
  mainWindow.on('enter-full-screen', sendWindowState);
  mainWindow.on('leave-full-screen', () => { schedulePersistWindowState(); sendWindowState(); });
  mainWindow.on('close', persistWindowState);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
  // Harden every guest before it attaches: no Node, no preload, known partitions only.
  mainWindow.webContents.on('will-attach-webview', (e, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    if (![PARTITION_NORMAL, PARTITION_GHOST].includes(params.partition)) {
      params.partition = PARTITION_GHOST;
    }
  });
}

// Guest (<webview>) hardening + navigation guards.
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'webview') return;
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) send('open-tab', { url });
    return { action: 'deny' };
  });
  const guard = (e, url) => {
    if (/^(https?|about|data|blob):/i.test(url)) {
      if (torModeOn && tor.state !== 'connected' && /^https?:\/\//i.test(url) && !utils.isLocalUrl(url)) {
        e.preventDefault();
        send('tor-blocked-navigation', { url });
      }
      return;
    }
    e.preventDefault();
    send('notice', 'Blocked external protocol link: ' + String(url).split(':')[0] + ':');
  };
  contents.on('will-navigate', guard);
  // Web-page fullscreen (video etc.): put the whole window fullscreen;
  // exiting returns to the previous browser state (F11 stays if it was on).
  contents.on('enter-html-full-screen', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    fullscreenBeforeHtml = mainWindow.isFullScreen();
    htmlFullscreen = true;
    if (!fullscreenBeforeHtml) mainWindow.setFullScreen(true);
    sendWindowState();
  });
  contents.on('leave-html-full-screen', () => {
    htmlFullscreen = false;
    if (mainWindow && !mainWindow.isDestroyed() && !fullscreenBeforeHtml && mainWindow.isFullScreen()) {
      mainWindow.setFullScreen(false);
    }
    fullscreenBeforeHtml = false;
    sendWindowState();
  });
  // Ctrl+mouse-wheel / pinch zoom inside the page: Electron reports the
  // direction; renderer steps the tab zoom and remembers it per site.
  contents.on('zoom-changed', (_e, zoomDirection) => {
    send('guest-zoom', { webContentsId: contents.id, direction: zoomDirection === 'in' ? 1 : -1 });
  });
  contents.on('will-redirect', (e, url) => {
    if (!/^(https?|about|data|blob):/i.test(url)) e.preventDefault();
  });
  // Forward browser shortcuts pressed while the guest page has focus.
  contents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const mod = input.control || input.meta;
    const key = (input.key || '').toLowerCase();
    let name = null;
    if (mod && input.shift && key === 'p') name = 'panic';
    else if (mod && input.shift && key === 't') name = 'restore-tab';
    else if (mod && input.shift && key === 'n') name = 'ghost';
    else if (mod && key === 't') name = 'new-tab';
    else if (mod && key === 'w') name = 'close-tab';
    else if (mod && key === 'l') name = 'address';
    else if (mod && key === 'k') name = 'palette';
    else if (mod && key === 'd') name = 'bookmark';
    else if (mod && key === 'h') name = 'history';
    else if (mod && key === 'j') name = 'downloads';
    else if (mod && key === 'p') name = 'print';
    else if (mod && key === 's') name = 'save-pdf';
    else if (key === 'f11') name = 'fullscreen';
    else if (key === 'escape' && mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen() && !htmlFullscreen) name = 'exit-fullscreen';
    else if (key === 'f5') name = 'reload';
    else if (mod && key === 'f') name = 'find';
    else if (mod && key === 'r') name = 'reload';
    else if (input.alt && key === 'arrowleft') name = 'back';
    else if (input.alt && key === 'arrowright') name = 'forward';
    else if (mod && key === 'tab') name = input.shift ? 'prev-tab' : 'next-tab';
    else if (mod && /^[1-9]$/.test(key)) name = 'tab-' + key;
    else if (mod && (key === '+' || key === '=')) name = 'zoom-in';
    else if (mod && key === '-') name = 'zoom-out';
    else if (mod && key === '0') name = 'zoom-reset';
    if (name) { e.preventDefault(); send('shortcut', name); }
  });
});

// Certificate errors: block, never silently bypass.
app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  event.preventDefault();
  callback(false); // always block, never bypass
  // Only surface the full error page for guest page navigations — a failed
  // favicon/subresource in the app chrome must not cover the browser UI.
  if (webContents && webContents.getType && webContents.getType() === 'webview') {
    send('cert-error', { url, error, subject: certificate && certificate.subjectName });
  }
});

function statePayload() {
  return {
    settings, torModeOn, ghostMode, blockedCount,
    tor: tor ? tor.status() : null,
    vault: vault ? vault.summary() : { exists: false, unlocked: false },
    easyList: easyListInfo,
    builtinBlocklistCount: BUILTIN_BLOCKLIST.length,
    downloads,
    version: app.getVersion(),
    partitions: { normal: PARTITION_NORMAL, ghost: PARTITION_GHOST },
    downloadDir: settings.downloadDir || app.getPath('downloads'),
    shield: shieldPayload(),
    systemDark: nativeTheme.shouldUseDarkColors,
    window: windowStatePayload(),
    libraryCounts: library ? {
      history: library.data.history.length, bookmarks: library.data.bookmarks.length,
      notes: library.data.notes.length,
    } : { history: 0, bookmarks: 0, notes: 0 },
  };
}

async function clearBrowsingData(includeGhost = true) {
  const normal = session.fromPartition(PARTITION_NORMAL);
  await normal.clearCache();
  await normal.clearStorageData();
  if (includeGhost) {
    const ghost = session.fromPartition(PARTITION_GHOST);
    await ghost.clearCache();
    await ghost.clearStorageData();
  }
}

function registerIpc() {
  ipcMain.handle('state:get', () => statePayload());

  ipcMain.handle('settings:set', async (_e, patch) => {
    Object.assign(settings, sanitizeSettingsPatch(patch));
    saveSettings();
    for (const p of [PARTITION_NORMAL, PARTITION_GHOST]) applyUserAgent(session.fromPartition(p));
    return statePayload();
  });

  ipcMain.handle('window:toggle-fullscreen', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return windowStatePayload();
    return setBrowserFullscreen(!mainWindow.isFullScreen());
  });
  ipcMain.handle('window:set-fullscreen', (_e, on) => setBrowserFullscreen(!!on));
  ipcMain.handle('window:get-state', () => windowStatePayload());
  ipcMain.handle('window:maximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.maximize(); sendWindowState(); }
    return windowStatePayload();
  });

  ipcMain.handle('tor:set', async (_e, on) => {
    torModeOn = !!on;
    if (torModeOn) {
      tor.socksPort = Number(settings.torSocksPort) || 9150; // fail-closed proxy target
      await applyProxy();
      send('tor-status', tor.status());
      await tor.start(Number(settings.torSocksPort) || 9150);
      await applyProxy(); // external Tor may use a different port (9050)
    } else {
      tor.stop();
      await applyProxy();
    }
    send('tor-status', tor.status());
    return statePayload();
  });

  ipcMain.handle('tor:new-identity', async () => {
    await clearBrowsingData(true);
    const res = await tor.newIdentity();
    send('notice', res.message);
    return res;
  });

  ipcMain.handle('ghost:set', async (_e, on) => {
    ghostMode = !!on;
    if (!ghostMode) {
      const ghost = session.fromPartition(PARTITION_GHOST);
      await ghost.clearCache();
      await ghost.clearStorageData();
    }
    return statePayload();
  });

  ipcMain.handle('panic', async () => {
    if (vault) vault.lock();
    await clearBrowsingData(true);
    if (library) library.panicClear();
    downloads = downloads.filter((d) => d.state === 'progressing');
    shieldByOrigin.clear();
    blockedCount = 0;
    send('blocked-count', 0);
    send('vault-changed', vault.summary());
    return statePayload();
  });

  ipcMain.handle('wipe:all', async (_e, confirmText) => {
    if (confirmText !== 'WIPE') throw new Error('Type WIPE to confirm.');
    if (vault) vault.destroy();
    if (library) library.wipe();
    downloads = [];
    shieldByOrigin.clear();
    await clearBrowsingData(true);
    try { fs.unlinkSync(path.join(userData(), 'easylist-domains.json')); } catch {}
    blockSet = new Set(BUILTIN_BLOCKLIST);
    easyListInfo = { count: 0, updatedAt: null };
    blockedCount = 0;
    send('vault-changed', vault.summary());
    return statePayload();
  });

  // ---- Vault ----
  const needUnlocked = () => { if (!vault.unlocked) throw new Error('Vault is locked.'); vault.touch(); };
  ipcMain.handle('vault:create', (_e, password) => { vault.create(password); send('vault-changed', vault.summary()); return vault.summary(); });
  ipcMain.handle('vault:unlock', (_e, password) => { vault.unlock(password); send('vault-changed', vault.summary()); return vault.summary(); });
  ipcMain.handle('vault:lock', () => { vault.lock(); send('vault-changed', vault.summary()); return vault.summary(); });
  ipcMain.handle('vault:change-password', (_e, pw) => { vault.changePassword(pw); return vault.summary(); });
  ipcMain.handle('vault:data', () => {
    needUnlocked();
    return JSON.parse(JSON.stringify(vault.data));
  });
  ipcMain.handle('vault:add', (_e, kind, item) => {
    needUnlocked();
    if (!['bookmarks', 'history', 'passwords', 'notes'].includes(kind)) throw new Error('Unknown vault section.');
    if (kind === 'history' && (ghostMode || !settings.historyEnabled)) return { skipped: true };
    const rec = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), ...item };
    if (kind === 'history') {
      vault.data.history = vault.data.history.filter(h => h.url !== rec.url);
      vault.data.history.unshift(rec);
      vault.data.history = vault.data.history.slice(0, 1000);
    } else if (kind === 'bookmarks') {
      if (vault.data.bookmarks.some(b => b.url === rec.url)) return { duplicate: true };
      vault.data.bookmarks.unshift(rec);
    } else {
      vault.data[kind].unshift(rec);
    }
    vault.save();
    send('vault-changed', vault.summary());
    return rec;
  });
  ipcMain.handle('vault:update', (_e, kind, id, patch) => {
    needUnlocked();
    const rec = vault.data[kind].find(x => x.id === id);
    if (!rec) throw new Error('Item not found.');
    Object.assign(rec, patch, { id: rec.id });
    vault.save();
    return rec;
  });
  ipcMain.handle('vault:delete', (_e, kind, id) => {
    needUnlocked();
    vault.data[kind] = vault.data[kind].filter(x => x.id !== id);
    vault.save();
    send('vault-changed', vault.summary());
    return true;
  });
  ipcMain.handle('vault:clear-history', () => { needUnlocked(); vault.data.history = []; vault.save(); return true; });
  ipcMain.handle('password:generate', (_e, length, symbols) => utils.generatePassword(length, symbols));

  // ---- Downloads / shell ----
  ipcMain.handle('downloads:open-folder', (_e, filePath) => {
    if (filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
    else shell.openPath(settings.downloadDir || app.getPath('downloads'));
    return true;
  });
  ipcMain.handle('downloads:open-file', (_e, filePath) => shell.openPath(filePath));
  ipcMain.handle('downloads:clear', () => {
    downloads = downloads.filter(d => d.state === 'progressing');
    if (library) library.clearDownloads();
    send('downloads-changed', downloads); return downloads;
  });
  ipcMain.handle('downloads:control', (_e, id, action) => {
    const item = downloadItems.get(String(id));
    const rec = downloads.find((d) => d.id === id);
    if (!rec) throw new Error('Download not found.');
    if (action === 'pause' && item && !item.isPaused()) { item.pause(); rec.paused = true; }
    else if (action === 'resume' && item && item.isPaused()) { item.resume(); rec.paused = false; }
    else if (action === 'cancel' && item) { item.cancel(); }
    else if (action === 'remove') {
      downloads = downloads.filter((d) => d.id !== id);
      if (library) { library.data.downloads = library.data.downloads.filter((d) => d.id !== id); library.save(); }
    } else if (!['pause', 'resume', 'cancel', 'remove'].includes(action)) {
      throw new Error('Unknown download action.');
    }
    send('downloads-changed', downloads);
    return downloads;
  });
  ipcMain.handle('clipboard:copy', (_e, text) => { clipboard.writeText(String(text)); return true; });

  // ---- Context menu for guest pages ----
  ipcMain.handle('context-menu', (_e, params) => {
    const items = [];
    if (params.linkURL) {
      items.push({ label: 'Open link in new tab', click: () => send('open-tab', { url: params.linkURL }) });
      items.push({ label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) });
      items.push({ type: 'separator' });
    }
    if (params.selectionText) {
      items.push({ label: 'Copy', role: 'copy' });
      items.push({ label: 'Search selection', click: () => send('search-selection', String(params.selectionText).slice(0, 300)) });
    }
    if (params.srcURL && /^https?:\/\//i.test(params.srcURL)) {
      items.push({ label: 'Open image in new tab', click: () => send('open-tab', { url: params.srcURL }) });
      items.push({ label: 'Copy image address', click: () => clipboard.writeText(params.srcURL) });
    }
    items.push({ type: 'separator' });
    items.push({ label: mainWindow && mainWindow.isFullScreen() ? 'Exit full display (F11)' : 'Full display (F11)', click: () => send('shortcut', 'fullscreen') });
    items.push({ label: 'Reader / summary view', click: () => send('shortcut', 'reader') });
    items.push({ label: 'Screenshot page', click: () => send('shortcut', 'screenshot') });
    items.push({ label: 'Save as PDF', click: () => send('shortcut', 'save-pdf') });
    items.push({ label: 'Print…', click: () => send('shortcut', 'print') });
    items.push({ type: 'separator' });
    items.push({ label: 'Back', click: () => send('nav-command', 'back') });
    items.push({ label: 'Forward', click: () => send('nav-command', 'forward') });
    items.push({ label: 'Reload', click: () => send('nav-command', 'reload') });
    Menu.buildFromTemplate(items).popup({ window: mainWindow });
    return true;
  });

  ipcMain.handle('permission:respond', (_e, id, allow) => {
    const pending = pendingPermissions.get(id);
    if (!pending) return false;
    clearTimeout(pending.timer);
    pendingPermissions.delete(id);
    if (allow) allowedPermissions.add(pending.key);
    pending.callback(!!allow);
    return true;
  });

  // ---- v2 Library: history / bookmarks / notes / session ----
  ipcMain.handle('library:get', () => library.snapshot());
  ipcMain.handle('history:add', (_e, item) => {
    if (ghostMode || !settings.historyEnabled) return { skipped: true };
    const rec = library.addHistory({ title: String(item && item.title || ''), url: String(item && item.url || '') });
    return rec || { skipped: true };
  });
  ipcMain.handle('history:search', (_e, q) => library.searchHistory(String(q || '')));
  ipcMain.handle('history:delete', (_e, id) => { library.deleteHistory(String(id)); return true; });
  ipcMain.handle('history:clear', () => { library.clearHistory(); return true; });
  ipcMain.handle('bookmarks:add', (_e, item) => {
    if (ghostMode) return { skipped: true };
    return library.addBookmark({
      title: String(item && item.title || ''), url: String(item && item.url || ''),
      folder: String(item && item.folder || ''),
      tags: Array.isArray(item && item.tags) ? item.tags.map(String) : [],
    });
  });
  ipcMain.handle('bookmarks:update', (_e, id, patch) => library.updateBookmark(String(id), patch || {}));
  ipcMain.handle('bookmarks:delete', (_e, id) => { library.deleteBookmark(String(id)); return true; });
  ipcMain.handle('bookmarks:export-data', (_e, format) => {
    if (format === 'json') return JSON.stringify({ app: 'veilcrypt-browser', exportedAt: new Date().toISOString(), bookmarks: library.data.bookmarks }, null, 2);
    return core.bookmarksToHtml(library.data.bookmarks);
  });
  ipcMain.handle('bookmarks:import-data', (_e, text, format) => {
    const body = String(text || '');
    if (body.length > 5 * 1024 * 1024) throw new Error('Bookmark file too large (max 5 MB).');
    const list = format === 'json' ? core.parseBookmarksJson(body) : core.parseBookmarksHtml(body);
    if (!list.length) throw new Error('No http(s) bookmarks found in that file.');
    return { ...library.importBookmarks(list), library: library.snapshot() };
  });
  ipcMain.handle('bookmarks:export-file', async (_e, format) => {
    const isJson = format === 'json';
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Export bookmarks',
      defaultPath: 'veilcrypt-bookmarks.' + (isJson ? 'json' : 'html'),
      filters: [{ name: isJson ? 'JSON' : 'Bookmark HTML', extensions: [isJson ? 'json' : 'html'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const data = isJson
      ? JSON.stringify({ app: 'veilcrypt-browser', exportedAt: new Date().toISOString(), bookmarks: library.data.bookmarks }, null, 2)
      : core.bookmarksToHtml(library.data.bookmarks);
    fs.writeFileSync(res.filePath, data);
    return { canceled: false, path: res.filePath, count: library.data.bookmarks.length };
  });
  ipcMain.handle('bookmarks:import-file', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Import bookmarks (Chrome/Firefox HTML or VeilCrypt JSON)',
      properties: ['openFile'],
      filters: [{ name: 'Bookmarks', extensions: ['html', 'htm', 'json'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    const body = fs.readFileSync(res.filePaths[0], 'utf8');
    if (body.length > 5 * 1024 * 1024) throw new Error('Bookmark file too large (max 5 MB).');
    const isJson = res.filePaths[0].toLowerCase().endsWith('.json') || body.trim().startsWith('{') || body.trim().startsWith('[');
    const list = isJson ? core.parseBookmarksJson(body) : core.parseBookmarksHtml(body);
    if (!list.length) throw new Error('No http(s) bookmarks found in that file.');
    return { canceled: false, ...library.importBookmarks(list), library: library.snapshot() };
  });
  ipcMain.handle('notes:set', (_e, notes) => {
    if (ghostMode) return { skipped: true, notes: [] };
    return { notes: library.setNotes(notes) };
  });
  ipcMain.handle('session:save', (_e, sess) => {
    if (ghostMode) return null;
    return library.setSession(sess);
  });
  ipcMain.on('session:save-sync', (e, sess) => {
    try { if (!ghostMode && library) library.setSession(sess); e.returnValue = true; }
    catch { e.returnValue = false; }
  });
  ipcMain.handle('session:clear', () => { library.clearSession(); return true; });

  // ---- Clear browsing data (dialog-driven from renderer) ----
  ipcMain.handle('data:clear', async (_e, opts) => {
    const o = opts && typeof opts === 'object' ? opts : {};
    const normal = session.fromPartition(PARTITION_NORMAL);
    const ghost = session.fromPartition(PARTITION_GHOST);
    if (o.cache) { await normal.clearCache(); await ghost.clearCache(); }
    if (o.cookies) {
      await normal.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'websql', 'serviceworkers', 'cachestorage'] });
      await ghost.clearStorageData();
    }
    if (o.history) {
      library.clearHistory();
      if (vault && vault.unlocked) { vault.data.history = []; vault.save(); }
    }
    if (o.downloads) {
      downloads = downloads.filter((d) => d.state === 'progressing');
      library.clearDownloads();
      send('downloads-changed', downloads);
    }
    if (o.shield) { shieldByOrigin.clear(); blockedCount = 0; send('blocked-count', 0); send('shield-changed', {}); }
    return statePayload();
  });

  // ---- Permissions management ----
  ipcMain.handle('permissions:list', () => [...allowedPermissions]);
  ipcMain.handle('permissions:reset', () => { allowedPermissions.clear(); return true; });

  // ---- Page power tools (screenshot / PDF / print on the guest) ----
  const guestContents = (id) => {
    const wc = webContents.fromId(Number(id));
    if (!wc || wc.getType() !== 'webview') throw new Error('No active web page.');
    return wc;
  };
  const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  ipcMain.handle('page:screenshot', async (_e, id) => {
    const wc = guestContents(id);
    const img = await wc.capturePage();
    const dir = settings.downloadDir || app.getPath('downloads');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'veilcrypt-screenshot-' + stamp() + '.png');
    fs.writeFileSync(file, img.toPNG());
    return { path: file };
  });
  ipcMain.handle('page:pdf', async (_e, id) => {
    const wc = guestContents(id);
    const buf = await wc.printToPDF({ printBackground: true, pageSize: 'A4' });
    const dir = settings.downloadDir || app.getPath('downloads');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'veilcrypt-page-' + stamp() + '.pdf');
    fs.writeFileSync(file, buf);
    return { path: file, bytes: buf.length };
  });
  ipcMain.handle('page:print', async (_e, id) => {
    const wc = guestContents(id);
    await new Promise((resolve) => wc.print({ printBackground: true }, () => resolve()));
    return true;
  });

  // ---- Update check (check + open release page only; never silent install) ----
  ipcMain.handle('update:check', async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const res = await net.fetch('https://api.github.com/repos/shiboshreeroydev/veilcrypt-browser/releases/latest', {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'VeilCrypt-Browser' },
        signal: ctrl.signal,
      });
      if (res.status === 404) return { ok: true, current: app.getVersion(), latest: null, updateAvailable: false, message: 'No GitHub release published yet.' };
      if (!res.ok) throw new Error('GitHub returned HTTP ' + res.status);
      const data = await res.json();
      const latest = String(data.tag_name || '').replace(/^v/i, '');
      const url = String(data.html_url || '');
      return {
        ok: true, current: app.getVersion(), latest,
        updateAvailable: !!latest && core.compareVersions(latest, app.getVersion()) > 0,
        url: url.startsWith('https://github.com/shiboshreeroydev/veilcrypt-browser/') ? url : '',
        message: latest ? '' : 'Release has no version tag.',
      };
    } finally { clearTimeout(timer); }
  });
  ipcMain.handle('update:open', async (_e, url) => {
    const u = String(url || '');
    if (!u.startsWith('https://github.com/shiboshreeroydev/veilcrypt-browser/')) throw new Error('Blocked external link.');
    await shell.openExternal(u);
    return true;
  });

  // ---- EasyList fetch ----
  ipcMain.handle('easylist:update', async () => {
    const url = 'https://easylist.to/easylist/easylist.txt';
    const res = await net.fetch(url);
    if (!res.ok) throw new Error('EasyList download failed (HTTP ' + res.status + '). Built-in list still active.');
    const text = await res.text();
    const domains = utils.parseEasyList(text);
    if (domains.length < 100) throw new Error('EasyList response looked wrong; keeping previous list.');
    easyListInfo = { count: domains.length, updatedAt: new Date().toISOString() };
    fs.writeFileSync(path.join(userData(), 'easylist-domains.json'), JSON.stringify({ ...easyListInfo, domains }));
    blockSet = new Set([...BUILTIN_BLOCKLIST, ...domains]);
    return easyListInfo;
  });

  ipcMain.handle('dialog:download-dir', async () => {
    const res = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
    if (!res.canceled && res.filePaths[0]) {
      settings.downloadDir = res.filePaths[0];
      saveSettings();
    }
    return statePayload();
  });
}

app.whenReady().then(async () => {
  loadSettings();
  easyListInfo = loadEasyListCache();
  vault = new Vault(path.join(userData(), 'vault.json'));
  library = new LibraryStore(path.join(userData(), 'library.json'));
  downloads = library.data.downloads.map((d) => ({ ...d, paused: false }));
  tor = new TorManager({
    userDataDir: userData(),
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    onStatus: (s) => send('tor-status', s),
  });
  for (const p of [PARTITION_NORMAL, PARTITION_GHOST]) setupSession(session.fromPartition(p));
  setupSession(session.defaultSession);
  registerIpc();
  createWindow();


  // Headless smoke test: VEILCRYPT_SMOKE=1 electron .  (VM / CI checks)
  // Expects a local page at VEILCRYPT_SMOKE_URL (default http://localhost:18099/)
  // with a download link #dl -> /file.bin. Screenshots the v2 new-tab UI.
  if (process.env.VEILCRYPT_SMOKE === '1') {
    const wc = mainWindow.webContents;
    wc.once('did-finish-load', async () => {
      const results = {};
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const smokeUrl = process.env.VEILCRYPT_SMOKE_URL || 'http://localhost:18099/';
      try {
        await sleep(1500);
        // Seed library so bookmarks bar / new-tab library render for screenshot.
        results.seed = await wc.executeJavaScript(`(async () => {
          await window.veil.bookmarkAdd({ title: 'GitHub', url: 'https://github.com/', folder: 'Dev' });
          await window.veil.bookmarkAdd({ title: 'Wikipedia', url: 'https://www.wikipedia.org/' });
          await window.veil.historyAdd({ title: 'Example Domain', url: 'https://example.com/' });
          await window.veil.notesSet([{ id: 'smoke-note', title: 'Smoke note', body: 'hello', updatedAt: new Date().toISOString() }]);
          await refreshLibrary();
          return { bookmarks: library.bookmarks.length, history: library.history.length };
        })()`);
        await sleep(600);
        results.renderer = await wc.executeJavaScript(`({
          title: document.title,
          version: state.version,
          newtabVisible: !document.getElementById('newtab').classList.contains('hidden'),
          tabs: document.querySelectorAll('.tab').length,
          bookmarksBarVisible: !document.getElementById('bookmarks-bar').classList.contains('hidden'),
          bookmarkChips: document.querySelectorAll('.bm-chip').length,
          recentItems: document.querySelectorAll('#newtab-recent .nt-item').length,
          logoLoaded: (() => { const i = document.getElementById('newtab-logo'); return i.complete && i.naturalWidth > 0; })(),
          bridge: typeof window.veil === 'object',
          core: typeof window.VeilCore === 'object',
          nodeLeak: typeof window.require !== 'undefined' || typeof window.process !== 'undefined',
        })`);
        // Full display: window must open maximized filling the work area,
        // UI must stretch with no horizontal overflow, F11 toggle must work.
        results.fullDisplay = await wc.executeJavaScript(`(async () => {
          const out = {};
          out.innerWidth = window.innerWidth;
          out.innerHeight = window.innerHeight;
          out.noOverflow = document.documentElement.scrollWidth <= window.innerWidth + 1 &&
            document.body.scrollWidth <= window.innerWidth + 1;
          out.startMaximizedSetting = state.settings.startMaximized;
          out.toolbarButton = !!document.getElementById('fullscreen-btn');
          out.windowState = await window.veil.windowGetState();
          return out;
        })()`);
        results.fullDisplay.maximized = mainWindow.isMaximized();
        results.fullDisplay.bounds = mainWindow.getBounds();
        results.fullDisplay.workArea = screen.getPrimaryDisplay().workArea;
        results.fullDisplay.displaySize = screen.getPrimaryDisplay().size;
        try {
          const img = await wc.capturePage();
          fs.writeFileSync(process.env.VEILCRYPT_SMOKE_SHOT || '/tmp/veilcrypt-smoke.png', img.toPNG());
          results.screenshot = true;
        } catch (e) { results.screenshotError = String(e.message || e); }
        // Fullscreen toggle on/off through the same IPC the F11 key uses.
        results.fullscreenToggle = await wc.executeJavaScript(`(async () => {
          const out = {};
          await window.veil.windowToggleFullscreen();
          await new Promise(r => setTimeout(r, 900));
          out.on = await window.veil.windowGetState();
          out.btnActive = document.getElementById('fullscreen-btn').classList.contains('active');
          out.btnTitle = document.getElementById('fullscreen-btn').title;
          await window.veil.windowSetFullscreen(false);
          await new Promise(r => setTimeout(r, 900));
          out.off = await window.veil.windowGetState();
          out.btnActiveAfter = document.getElementById('fullscreen-btn').classList.contains('active');
          return out;
        })()`);
        results.fullscreenToggle.mainOn = results.fullscreenToggle.on.fullscreen;
        // Command palette + tab ops (duplicate / close / restore / pin / split)
        results.ui = await wc.executeJavaScript(`(async () => {
          const out = {};
          openPalette();
          out.paletteItems = document.querySelectorAll('.palette-item').length;
          document.getElementById('palette-input').value = 'tor';
          renderPalette('tor');
          out.paletteTorFirst = paletteItems[0] && paletteItems[0].id;
          closePalette();
          const t1 = createTab('${smokeUrl}');
          out.tabsAfterCreate = tabs.length;
          const dup = duplicateTab(t1.id);
          out.tabsAfterDuplicate = tabs.length;
          togglePin(dup.id);
          out.pinnedFirst = tabs[0].pinned === true;
          closeTab(dup.id);
          out.tabsAfterClose = tabs.length;
          restoreClosedTab();
          out.tabsAfterRestore = tabs.length;
          // omnibox suggestions
          document.getElementById('address').value = 'git';
          showSuggestions();
          out.suggestions = suggItems.map(s => s.type);
          hideSuggestions();
          // theme switch round-trip
          await setSetting('theme', 'light');
          out.lightTheme = document.documentElement.dataset.theme;
          await setSetting('theme', 'dark');
          out.darkTheme = document.documentElement.dataset.theme;
          return out;
        })()`);
        // Wait for the smoke page guest to load.
        for (let i = 0; i < 30; i++) {
          await sleep(1000);
          const t = await wc.executeJavaScript(`(() => { const wv = document.querySelector('webview'); try { return wv && wv.getTitle(); } catch { return null; } })()`);
          if (t && /Smoke/i.test(t)) break;
        }
        results.navigation = await wc.executeJavaScript(`(() => {
          const wv = document.querySelector('webview');
          let gt = null; try { gt = wv.getTitle(); } catch (e) { gt = 'ERR ' + e.message; }
          return { webview: !!wv, url: wv ? wv.getURL() : null, guestTitle: gt,
                   historyRecorded: library.history.some(h => h.url.includes('localhost')) };
        })()`);
        // Website page must fill the full content area BIG (Devil: page was
        // showing small). Measure guest rect vs content, default zoom, then
        // zoom in to 150% and verify, then reset to the 125% default.
        results.pageDisplay = await wc.executeJavaScript(`(async () => {
          const out = {};
          const tab = tabs.find(t => t.webview);
          activateTab(tab.id);
          document.getElementById('toast').classList.add('hidden');
          await new Promise(r => setTimeout(r, 700));
          const content = document.getElementById('content').getBoundingClientRect();
          const rect = tab.webview.getBoundingClientRect();
          out.content = { width: content.width, height: content.height };
          out.webviewRect = { width: rect.width, height: rect.height, left: rect.left, top: rect.top };
          out.fillsWidth = rect.width >= content.width - 2;
          out.fillsHeight = rect.height >= content.height - 2;
          out.defaultZoomSetting = state.settings.defaultPageZoom;
          out.tabZoom = tab.zoom;
          out.zoomFactor = tab.webview.getZoomFactor();
          out.zoomLevelText = document.getElementById('zoom-level-btn').textContent;
          out.zoomControlsVisible = !!document.getElementById('zoom-in-btn') && !!document.getElementById('zoom-out-btn');
          out.guest = await tab.webview.executeJavaScript(
            "({ innerWidth: window.innerWidth, innerHeight: window.innerHeight, dpr: window.devicePixelRatio, bodyWidth: document.body.scrollWidth })");
          return out;
        })()`);
        try {
          const pageImg = await wc.capturePage();
          fs.writeFileSync(process.env.VEILCRYPT_SMOKE_PAGE_SHOT || '/tmp/veilcrypt-page-smoke.png', pageImg.toPNG());
          results.pageScreenshot = true;
          results.pageScreenshotSize = pageImg.getSize();
        } catch (e) { results.pageScreenshotError = String(e.message || e); }
        results.zoomProof = await wc.executeJavaScript(`(async () => {
          const out = {};
          const tab = tabs.find(t => t.webview);
          setZoom(1); // 125% -> 150%
          await new Promise(r => setTimeout(r, 700));
          out.zoomedTabZoom = tab.zoom;
          out.zoomedFactor = tab.webview.getZoomFactor();
          out.zoomedLevelText = document.getElementById('zoom-level-btn').textContent;
          out.zoomedGuest = await tab.webview.executeJavaScript(
            "({ innerWidth: window.innerWidth, h1: getComputedStyle(document.querySelector('h1')).fontSize })");
          out.siteZoomRemembered = (state.settings.siteZoom || {})[new URL(tab.url).origin];
          setZoom(0, true); // Ctrl+0 reset to default
          await new Promise(r => setTimeout(r, 500));
          out.resetTabZoom = tab.zoom;
          out.resetFactor = tab.webview.getZoomFactor();
          return out;
        })()`);
        // Layout regression (Devil's blank-band bug): guest must fill the
        // content area after bookmarks-bar toggle, sidebar open, split view.
        results.layoutRegression = await wc.executeJavaScript(`(async () => {
          const out = {};
          const tab = tabs.find(t => t.webview);
          activateTab(tab.id);
          const measure = async () => {
            await new Promise(r => setTimeout(r, 650));
            const c = document.getElementById('content').getBoundingClientRect();
            const r = tab.webview.getBoundingClientRect();
            const guest = await tab.webview.executeJavaScript(
              "({ innerWidth: window.innerWidth, innerHeight: window.innerHeight })");
            return { contentW: c.width, contentH: c.height, rectW: r.width, rectH: r.height,
                     guestH: guest.innerHeight, zoom: tab.zoom,
                     fills: r.width >= c.width - 2 && r.height >= c.height - 2 &&
                            Math.abs(guest.innerHeight - c.height / tab.zoom) < 6 };
          };
          out.base = await measure();
          await setSetting('showBookmarksBar', false);
          out.bookmarksOff = await measure();
          await setSetting('showBookmarksBar', true);
          out.bookmarksOn = await measure();
          openPanel('notes');
          out.sidebarOpen = await measure();
          closePanel();
          out.sidebarClosed = await measure();
          toggleSplit();
          await new Promise(r => setTimeout(r, 800));
          const c2 = document.getElementById('content').getBoundingClientRect();
          const panes = [...document.querySelectorAll('webview')].filter(w => !w.classList.contains('hidden'))
            .map(w => { const r = w.getBoundingClientRect(); return { w: r.width, h: r.height }; });
          out.split = { contentW: c2.width, contentH: c2.height, panes,
            fills: panes.length === 2 && panes.every(pn => pn.h >= c2.height - 2 && pn.w >= c2.width / 2 - 8) };
          toggleSplit();
          out.afterSplit = await measure();
          out.svgIcons = document.querySelectorAll('#toolbar svg.vc-icon').length;
          out.emojiInToolbar = /[\u{1F300}-\u{1FAFF}]/u.test(document.getElementById('toolbar').textContent);
          return out;
        })()`);
        // Window resize: shrink, guest must follow; restore full display.
        mainWindow.setSize(1280, 800);
        await sleep(900);
        results.layoutRegression.resized = await wc.executeJavaScript(`(async () => {
          const tab = tabs.find(t => t.webview);
          const c = document.getElementById('content').getBoundingClientRect();
          const r = tab.webview.getBoundingClientRect();
          const guest = await tab.webview.executeJavaScript(
            "({ innerWidth: window.innerWidth, innerHeight: window.innerHeight })");
          return { contentW: c.width, contentH: c.height, rectW: r.width, rectH: r.height,
                   guestH: guest.innerHeight,
                   fills: r.width >= c.width - 2 && r.height >= c.height - 2 &&
                          Math.abs(guest.innerHeight - c.height / tab.zoom) < 6 };
        })()`);
        mainWindow.setBounds(screen.getPrimaryDisplay().workArea);
        await sleep(700);
        // Web-page (video) fullscreen: guest request must fullscreen the
        // window, exiting must return to the browser UI state.
        results.htmlFullscreen = await wc.executeJavaScript(`(async () => {
          const out = {};
          const wv = document.querySelector('webview');
          try {
            out.request = await Promise.race([
              wv.executeJavaScript("document.getElementById('fsbox').requestFullscreen().then(() => 'ok').catch(e => 'err:' + e.message)", true),
              new Promise(r => setTimeout(() => r('timeout'), 3500)),
            ]);
            await new Promise(r => setTimeout(r, 1000));
            out.during = await window.veil.windowGetState();
            out.exit = await Promise.race([
              wv.executeJavaScript("document.exitFullscreen().then(() => 'ok').catch(e => 'err:' + e.message)", true),
              new Promise(r => setTimeout(() => r('timeout'), 3500)),
            ]);
            await new Promise(r => setTimeout(r, 1000));
            out.after = await window.veil.windowGetState();
          } catch (e) { out.error = String(e.message || e); }
          return out;
        })()`);
        // Split view + reader extraction on the loaded page.
        results.power = await wc.executeJavaScript(`(async () => {
          const out = {};
          const pageTab = tabs.find(t => t.webview);
          activateTab(pageTab.id);
          toggleSplit();
          await new Promise(r => setTimeout(r, 800));
          out.splitOn = document.getElementById('content').classList.contains('split');
          out.visiblePanes = [...document.querySelectorAll('webview')].filter(w => !w.classList.contains('hidden')).length;
          toggleSplit();
          out.splitOff = !document.getElementById('content').classList.contains('split');
          await openReader();
          out.readerWords = readerData ? readerData.wordCount : 0;
          out.readerSummary = readerData ? readerData.summary.slice(0, 80) : '';
          closePanel();
          // screenshot + PDF via main-process page tools
          const shot = await window.veil.pageScreenshot(pageTab.webview.getWebContentsId());
          out.pageScreenshot = shot.path;
          const pdf = await window.veil.pagePdf(pageTab.webview.getWebContentsId());
          out.pagePdfBytes = pdf.bytes;
          return out;
        })()`);
        // Real download through the guest page link.
        await wc.executeJavaScript(`(async () => {
          const wv = document.querySelector('webview');
          await wv.executeJavaScript("document.getElementById('dl').click()");
        })()`);
        for (let i = 0; i < 20; i++) {
          await sleep(700);
          const done = await wc.executeJavaScript(`state.downloads.some(d => d.state === 'completed')`);
          if (done) break;
        }
        results.download = await wc.executeJavaScript(`(() => {
          const d = state.downloads[0] || {};
          return { filename: d.filename, state: d.state, received: d.received, path: d.path };
        })()`);
        // Vault lifecycle (create or unlock) + wrong password rejection.
        results.vault = await wc.executeJavaScript(`(async () => {
          const out = {};
          const st = await window.veil.getState();
          if (!st.vault.exists) { await window.veil.vaultCreate('smoke-test-password'); out.created = true; }
          else if (!st.vault.unlocked) { await window.veil.vaultUnlock('smoke-test-password'); out.unlocked = true; }
          await window.veil.vaultAdd('passwords', { site: 'example.com', username: 'smoke', password: 'x' });
          await window.veil.vaultLock();
          try { await window.veil.vaultUnlock('wrong-password'); out.wrongAccepted = true; }
          catch (e) { out.wrongRejected = true; }
          await window.veil.vaultUnlock('smoke-test-password');
          const data = await window.veil.vaultData();
          out.passwords = data.passwords.length;
          out.generated = (await window.veil.generatePassword(20, true)).length;
          return out;
        })()`);
        // Bookmark import/export round-trip via bridge.
        results.bookmarkIo = await wc.executeJavaScript(`(async () => {
          const html = await window.veil.bookmarksExportData('html');
          const imp = await window.veil.bookmarksImportData(
            '<DL><DT><A HREF="https://imported.example/">Imported</A></DL>', 'html');
          return { exportedHasGithub: html.includes('github.com'), imported: imp.added };
        })()`);
        // Tor toggle must fail closed on Linux VM (no bundled tor.exe).
        results.tor = await wc.executeJavaScript(`(async () => {
          const st = await window.veil.setTor(true);
          const on = st.torModeOn;
          await window.veil.setTor(false);
          return { torModeOn: on, state: st.tor.state, bundled: st.tor.bundled, message: st.tor.message };
        })()`);
        results.ok = !!(
          results.renderer.newtabVisible && results.renderer.logoLoaded && results.renderer.bridge &&
          results.renderer.core && !results.renderer.nodeLeak && results.renderer.version === '2.0.0' &&
          results.renderer.bookmarksBarVisible && results.renderer.bookmarkChips >= 2 &&
          results.ui.paletteItems > 10 && results.ui.paletteTorFirst === 'tor' &&
          results.ui.tabsAfterRestore === results.ui.tabsAfterDuplicate &&
          results.ui.suggestions.includes('bookmark') &&
          results.ui.lightTheme === 'light' && results.ui.darkTheme === 'dark' &&
          results.navigation.guestTitle && /Smoke/i.test(results.navigation.guestTitle) &&
          results.power.splitOn && results.power.visiblePanes >= 2 && results.power.splitOff &&
          results.power.readerWords > 30 && results.power.pagePdfBytes > 1000 &&
          results.download.state === 'completed' && results.download.received > 0 &&
          results.vault.wrongRejected && results.vault.passwords >= 1 &&
          results.bookmarkIo.exportedHasGithub && results.bookmarkIo.imported === 1 &&
          (results.fullDisplay.maximized === true || results.fullDisplay.bounds.width >= results.fullDisplay.workArea.width - 2) &&
          results.fullDisplay.bounds.width >= results.fullDisplay.workArea.width - 2 &&
          results.fullDisplay.bounds.height >= results.fullDisplay.workArea.height - 2 &&
          results.fullDisplay.noOverflow && results.fullDisplay.toolbarButton &&
          results.fullDisplay.startMaximizedSetting === true &&
          results.fullscreenToggle.on.fullscreen === true &&
          results.fullscreenToggle.btnActive === true &&
          results.fullscreenToggle.off.fullscreen === false &&
          results.fullscreenToggle.btnActiveAfter === false &&
          results.pageDisplay.fillsWidth && results.pageDisplay.fillsHeight &&
          results.pageDisplay.guest.innerHeight > 600 &&
          Math.abs(results.pageDisplay.guest.innerHeight - results.pageDisplay.content.height / 1.25) < 4 &&
          results.pageDisplay.defaultZoomSetting === 1.25 &&
          Math.abs(results.pageDisplay.zoomFactor - 1.25) < 0.01 &&
          results.pageDisplay.zoomLevelText === '125%' &&
          results.pageDisplay.zoomControlsVisible &&
          results.zoomProof.zoomedTabZoom === 1.5 &&
          Math.abs(results.zoomProof.zoomedFactor - 1.5) < 0.01 &&
          results.zoomProof.zoomedGuest.innerWidth < results.pageDisplay.guest.innerWidth &&
          results.zoomProof.siteZoomRemembered === 1.5 &&
          results.zoomProof.resetTabZoom === 1.25 &&
          results.htmlFullscreen.request === 'ok' &&
          results.htmlFullscreen.during.fullscreen === true &&
          results.htmlFullscreen.during.htmlFullscreen === true &&
          results.htmlFullscreen.exit === 'ok' &&
          results.htmlFullscreen.after.fullscreen === false &&
          results.layoutRegression.base.fills &&
          results.layoutRegression.bookmarksOff.fills &&
          results.layoutRegression.bookmarksOn.fills &&
          results.layoutRegression.sidebarOpen.fills &&
          results.layoutRegression.sidebarClosed.fills &&
          results.layoutRegression.split.fills &&
          results.layoutRegression.afterSplit.fills &&
          results.layoutRegression.resized.fills &&
          results.layoutRegression.svgIcons >= 12 &&
          results.layoutRegression.emojiInToolbar === false &&
          results.tor.torModeOn === true);
      } catch (e) {
        results.ok = false; results.error = String(e && e.message || e);
      }
      console.log('VEILCRYPT_SMOKE_RESULT ' + JSON.stringify(results));
      app.exit(results.ok ? 0 : 1);
    });
  }

  // Auto-lock watcher.
  setInterval(() => {
    if (vault && vault.unlocked && settings.autoLockMinutes > 0) {
      if (Date.now() - vault.lastActivity > settings.autoLockMinutes * 60000) {
        vault.lock();
        send('vault-changed', vault.summary());
        send('notice', 'Vault auto-locked after inactivity.');
      }
    }
  }, 15000);

  nativeTheme.on('updated', () => send('system-theme', nativeTheme.shouldUseDarkColors));
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (tor) tor.stop();
  if (vault) vault.lock();
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => { if (tor) tor.stop(); if (vault) vault.lock(); });
