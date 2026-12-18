'use strict';
const { app, BrowserWindow, session, ipcMain, shell, Menu, clipboard, dialog, net } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Vault } = require('./lib/vault');
const { TorManager } = require('./lib/tor-manager');
const utils = require('./lib/utils');
const BUILTIN_BLOCKLIST = require('./lib/blocklist');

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
};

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
const pendingPermissions = new Map(); // id -> {callback, timer}
const allowedPermissions = new Set(); // "origin|permission" for this run

function userData() { return app.getPath('userData'); }
function settingsPath() { return path.join(userData(), 'settings.json'); }
function loadSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    settings = { ...DEFAULT_SETTINGS, ...parsed };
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
    const origin = (() => { try { return new URL(details.requestingUrl || webContents.getURL()).origin; } catch { return ''; } })();
    const key = origin + '|' + permission;
    if (allowedPermissions.has(key)) return callback(true);
    const id = crypto.randomUUID();
    const timer = setTimeout(() => { pendingPermissions.delete(id); callback(false); }, 30000);
    pendingPermissions.set(id, { callback, timer, key });
    send('permission-request', { id, permission, origin });
  });
  sess.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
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
      blockedCount++;
      send('blocked-count', blockedCount);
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
    const dir = settings.downloadDir || app.getPath('downloads');
    fs.mkdirSync(dir, { recursive: true });
    let savePath = path.join(dir, item.getFilename());
    if (fs.existsSync(savePath)) {
      const ext = path.extname(savePath);
      savePath = path.join(dir, path.basename(savePath, ext) + ' (' + Date.now() + ')' + ext);
    }
    item.setSavePath(savePath);
    const rec = {
      id: crypto.randomUUID(), filename: item.getFilename(), path: savePath,
      url: item.getURL(), total: item.getTotalBytes(), received: 0, state: 'progressing',
      startedAt: new Date().toISOString(),
    };
    downloads.unshift(rec);
    send('downloads-changed', downloads);
    item.on('updated', () => { rec.received = item.getReceivedBytes(); rec.total = item.getTotalBytes(); send('downloads-changed', downloads); });
    item.once('done', (_e, state) => { rec.state = state; rec.received = item.getReceivedBytes(); send('downloads-changed', downloads); });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320, height: 860, minWidth: 900, minHeight: 600,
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
    else if (mod && key === 't') name = 'new-tab';
    else if (mod && key === 'w') name = 'close-tab';
    else if (mod && key === 'l') name = 'address';
    else if (mod && key === 'f') name = 'find';
    else if (mod && key === 'r') name = 'reload';
    else if (mod && (key === '+' || key === '=')) name = 'zoom-in';
    else if (mod && key === '-') name = 'zoom-out';
    else if (mod && key === '0') name = 'zoom-reset';
    if (name) { e.preventDefault(); send('shortcut', name); }
  });
});

// Certificate errors: block, never silently bypass.
app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  event.preventDefault();
  callback(false);
  send('cert-error', { url, error, subject: certificate && certificate.subjectName });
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
    const allowed = Object.keys(DEFAULT_SETTINGS);
    for (const k of allowed) if (k in patch) settings[k] = patch[k];
    saveSettings();
    for (const p of [PARTITION_NORMAL, PARTITION_GHOST]) applyUserAgent(session.fromPartition(p));
    return statePayload();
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
    blockedCount = 0;
    send('blocked-count', 0);
    send('vault-changed', vault.summary());
    return statePayload();
  });

  ipcMain.handle('wipe:all', async (_e, confirmText) => {
    if (confirmText !== 'WIPE') throw new Error('Type WIPE to confirm.');
    if (vault) vault.destroy();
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
  ipcMain.handle('downloads:clear', () => { downloads = downloads.filter(d => d.state === 'progressing'); send('downloads-changed', downloads); return downloads; });
  ipcMain.handle('clipboard:copy', (_e, text) => { clipboard.writeText(String(text)); return true; });

  // ---- Context menu for guest pages ----
  ipcMain.handle('context-menu', (_e, params) => {
    const items = [];
    if (params.linkURL) {
      items.push({ label: 'Open link in new tab', click: () => send('open-tab', { url: params.linkURL }) });
      items.push({ label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) });
      items.push({ type: 'separator' });
    }
    if (params.selectionText) items.push({ label: 'Copy', role: 'copy' });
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


  // Headless smoke test: VEILCRYPT_SMOKE=1 electron .  (used in CI / VM checks)
  if (process.env.VEILCRYPT_SMOKE === '1') {
    const wc = mainWindow.webContents;
    wc.once('did-finish-load', async () => {
      const results = {};
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      try {
        await sleep(1200);
        results.renderer = await wc.executeJavaScript(`({
          title: document.title,
          newtabVisible: !document.getElementById('newtab').classList.contains('hidden'),
          tabs: document.querySelectorAll('.tab').length,
          logoLoaded: (() => { const i = document.getElementById('newtab-logo'); return i.complete && i.naturalWidth > 0; })(),
          bridge: typeof window.veil === 'object',
          nodeLeak: typeof window.require !== 'undefined' || typeof window.process !== 'undefined',
        })`);
        try { const img = await wc.capturePage(); fs.writeFileSync(process.env.VEILCRYPT_SMOKE_SHOT || '/tmp/veilcrypt-smoke.png', img.toPNG()); results.screenshot = true; } catch {}
        results.vault = await wc.executeJavaScript(`(async () => {
          const out = {};
          try { await window.veil.vaultCreate('smoke-test-password'); out.created = true; }
          catch (e) { out.createError = String(e.message || e); }
          await window.veil.vaultAdd('bookmarks', { title: 'Example', url: 'https://example.com/' });
          await window.veil.vaultAdd('passwords', { site: 'example.com', username: 'smoke', password: 'x' });
          await window.veil.vaultLock();
          try { await window.veil.vaultUnlock('wrong-password'); out.wrongAccepted = true; }
          catch (e) { out.wrongRejected = true; }
          await window.veil.vaultUnlock('smoke-test-password');
          const data = await window.veil.vaultData();
          out.bookmarks = data.bookmarks.length; out.passwords = data.passwords.length;
          out.generated = (await window.veil.generatePassword(20, true)).length;
          return out;
        })()`);
        // Real navigation in a guest tab.
        await wc.executeJavaScript(`document.getElementById('address').value = 'localhost:18099';
          document.getElementById('address').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));`);
        for (let i = 0; i < 30; i++) {
          await sleep(1000);
          const t = await wc.executeJavaScript(`document.querySelector('.tab.active .tab-title')?.textContent`);
          if (t && t !== 'localhost:18099' && t !== 'New Tab') break;
        }
        results.navigation = await wc.executeJavaScript(`(() => {
          const wv = document.querySelector('webview');
          let loading = null; try { loading = wv.isLoading(); } catch {}
          let gt=null; try{gt=wv.getTitle();}catch(e){gt='ERR '+e.message} return { webview: !!wv, url: wv ? wv.getURL() : null, guestTitle: gt, loading, title: document.querySelector('.tab.active .tab-title')?.textContent };
        })()`);
        // Tor toggle: on Linux CI there is no bundled tor.exe, so this must fail
        // closed (state failed, proxy still set), never silently go direct.
        results.guestDom = await wc.executeJavaScript(`(async () => { const wv=document.querySelector('webview'); try { return await wv.executeJavaScript('document.title + " | " + location.href + " | " + document.body.innerText.slice(0,120)'); } catch(e){ return 'ERR '+e.message; } })()`);
        results.tor = await wc.executeJavaScript(`(async () => {
          const st = await window.veil.setTor(true);
          const proxy = st.torModeOn;
          await window.veil.setTor(false);
          return { torModeOn: proxy, state: st.tor.state, bundled: st.tor.bundled, message: st.tor.message };
        })()`);
        results.ok = !!(results.renderer.newtabVisible && results.renderer.logoLoaded &&
          results.renderer.bridge && !results.renderer.nodeLeak &&
          results.vault.wrongRejected && results.vault.bookmarks === 1);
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

  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (tor) tor.stop();
  if (vault) vault.lock();
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => { if (tor) tor.stop(); if (vault) vault.lock(); });
