'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('veil', {
  getState: () => ipcRenderer.invoke('state:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  setTor: (on) => ipcRenderer.invoke('tor:set', on),
  torNewIdentity: () => ipcRenderer.invoke('tor:new-identity'),
  setGhost: (on) => ipcRenderer.invoke('ghost:set', on),
  panic: () => ipcRenderer.invoke('panic'),
  wipeAll: (confirm) => ipcRenderer.invoke('wipe:all', confirm),
  vaultCreate: (pw) => ipcRenderer.invoke('vault:create', pw),
  vaultUnlock: (pw) => ipcRenderer.invoke('vault:unlock', pw),
  vaultLock: () => ipcRenderer.invoke('vault:lock'),
  vaultChangePassword: (pw) => ipcRenderer.invoke('vault:change-password', pw),
  vaultData: () => ipcRenderer.invoke('vault:data'),
  vaultAdd: (kind, item) => ipcRenderer.invoke('vault:add', kind, item),
  vaultUpdate: (kind, id, patch) => ipcRenderer.invoke('vault:update', kind, id, patch),
  vaultDelete: (kind, id) => ipcRenderer.invoke('vault:delete', kind, id),
  vaultClearHistory: () => ipcRenderer.invoke('vault:clear-history'),
  generatePassword: (len, symbols) => ipcRenderer.invoke('password:generate', len, symbols),
  openDownloadFolder: (p) => ipcRenderer.invoke('downloads:open-folder', p),
  openDownloadFile: (p) => ipcRenderer.invoke('downloads:open-file', p),
  clearDownloads: () => ipcRenderer.invoke('downloads:clear'),
  copy: (text) => ipcRenderer.invoke('clipboard:copy', text),
  contextMenu: (params) => ipcRenderer.invoke('context-menu', params),
  permissionRespond: (id, allow) => ipcRenderer.invoke('permission:respond', id, allow),
  updateEasyList: () => ipcRenderer.invoke('easylist:update'),
  chooseDownloadDir: () => ipcRenderer.invoke('dialog:download-dir'),
  on: (channel, fn) => {
    const allowed = ['tor-status', 'vault-changed', 'blocked-count', 'downloads-changed',
      'open-tab', 'nav-command', 'shortcut', 'notice', 'permission-request', 'cert-error', 'tor-blocked-navigation'];
    if (!allowed.includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => fn(payload));
  },
});
