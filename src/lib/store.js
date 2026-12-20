'use strict';
/**
 * VeilCrypt v2 local library store (history, bookmarks, sidebar notes,
 * session snapshot, download records).
 *
 * This is the Chrome-class "library" layer: plain JSON in the user profile,
 * like Chrome's History/Bookmarks files. It deliberately never holds
 * passwords or secure notes — those stay in the AES-256-GCM vault.
 * Ghost mode never writes here. Panic clears history + session.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_HISTORY = 5000;
const MAX_DOWNLOADS = 200;

function emptyLibrary() {
  return { v: 2, history: [], bookmarks: [], notes: [], session: null, downloads: [] };
}

class LibraryStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = emptyLibrary();
    this.load();
  }
  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      this.data = { ...emptyLibrary(), ...parsed };
      for (const k of ['history', 'bookmarks', 'notes', 'downloads']) {
        if (!Array.isArray(this.data[k])) this.data[k] = [];
      }
    } catch { this.data = emptyLibrary(); }
    return this.data;
  }
  save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }
  snapshot() { return JSON.parse(JSON.stringify(this.data)); }

  /* History */
  addHistory({ title, url }) {
    if (!/^https?:\/\//i.test(String(url || ''))) return null;
    const now = new Date().toISOString();
    const existing = this.data.history.find((h) => h.url === url);
    if (existing) {
      existing.title = title || existing.title;
      existing.visitCount = (existing.visitCount || 1) + 1;
      existing.lastVisitAt = now;
      this.data.history = [existing, ...this.data.history.filter((h) => h !== existing)];
    } else {
      this.data.history.unshift({
        id: crypto.randomUUID(), title: title || url, url,
        visitCount: 1, createdAt: now, lastVisitAt: now,
      });
    }
    this.data.history = this.data.history.slice(0, MAX_HISTORY);
    this.save();
    return this.data.history[0];
  }
  searchHistory(query, limit = 200) {
    const q = String(query || '').trim().toLowerCase();
    const list = q
      ? this.data.history.filter((h) => (h.title + ' ' + h.url).toLowerCase().includes(q))
      : this.data.history;
    return list.slice(0, limit);
  }
  deleteHistory(id) {
    this.data.history = this.data.history.filter((h) => h.id !== id);
    this.save();
  }
  clearHistory() { this.data.history = []; this.save(); }

  /* Bookmarks */
  addBookmark({ title, url, folder = '', tags = [] }) {
    if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('Bookmark URL must start with http:// or https://');
    const dup = this.data.bookmarks.find((b) => b.url === url);
    if (dup) return { duplicate: true, bookmark: dup };
    const rec = {
      id: crypto.randomUUID(), title: String(title || url), url: String(url),
      folder: String(folder || ''), tags: Array.isArray(tags) ? tags.map(String).slice(0, 12) : [],
      createdAt: new Date().toISOString(),
    };
    this.data.bookmarks.unshift(rec);
    this.save();
    return { duplicate: false, bookmark: rec };
  }
  updateBookmark(id, patch) {
    const rec = this.data.bookmarks.find((b) => b.id === id);
    if (!rec) throw new Error('Bookmark not found.');
    if (patch.title !== undefined) rec.title = String(patch.title);
    if (patch.url !== undefined) {
      if (!/^https?:\/\//i.test(String(patch.url))) throw new Error('Bookmark URL must start with http:// or https://');
      rec.url = String(patch.url);
    }
    if (patch.folder !== undefined) rec.folder = String(patch.folder);
    if (patch.tags !== undefined) rec.tags = Array.isArray(patch.tags) ? patch.tags.map(String).slice(0, 12) : [];
    this.save();
    return rec;
  }
  deleteBookmark(id) {
    this.data.bookmarks = this.data.bookmarks.filter((b) => b.id !== id);
    this.save();
  }
  importBookmarks(list) {
    let added = 0; let skipped = 0;
    for (const b of list || []) {
      try {
        const r = this.addBookmark(b);
        if (r.duplicate) skipped++; else added++;
      } catch { skipped++; }
    }
    return { added, skipped, total: this.data.bookmarks.length };
  }

  /* Sidebar notes (quick notes; secure notes live in the vault) */
  setNotes(notes) {
    this.data.notes = (Array.isArray(notes) ? notes : []).slice(0, 200).map((n) => ({
      id: String(n.id || crypto.randomUUID()),
      title: String(n.title || 'Untitled').slice(0, 200),
      body: String(n.body || '').slice(0, 50000),
      updatedAt: String(n.updatedAt || new Date().toISOString()),
    }));
    this.save();
    return this.data.notes;
  }

  /* Session snapshot for restore-on-launch / crash recovery */
  setSession(session) {
    if (!session || !Array.isArray(session.tabs)) { this.data.session = null; this.save(); return null; }
    this.data.session = {
      savedAt: new Date().toISOString(),
      cleanExit: !!session.cleanExit,
      activeIndex: Math.max(0, Math.min(session.tabs.length - 1, session.activeIndex | 0)),
      tabs: session.tabs.slice(0, 60).map((t) => ({
        url: String(t.url || 'about:newtab'), title: String(t.title || 'New Tab').slice(0, 300),
        pinned: !!t.pinned, zoom: Number(t.zoom) || 1,
      })).filter((t) => t.url === 'about:newtab' || /^https?:\/\//i.test(t.url)),
    };
    this.save();
    return this.data.session;
  }
  clearSession() { this.data.session = null; this.save(); }

  /* Download records (live items stay in main; this is the history of them) */
  upsertDownload(rec) {
    const i = this.data.downloads.findIndex((d) => d.id === rec.id);
    const clean = {
      id: String(rec.id), filename: String(rec.filename || ''), path: String(rec.path || ''),
      url: String(rec.url || ''), total: Number(rec.total) || 0, received: Number(rec.received) || 0,
      state: String(rec.state || 'progressing'), startedAt: String(rec.startedAt || new Date().toISOString()),
    };
    if (i >= 0) this.data.downloads[i] = clean; else this.data.downloads.unshift(clean);
    this.data.downloads = this.data.downloads.slice(0, MAX_DOWNLOADS);
    this.save();
    return clean;
  }
  clearDownloads() {
    this.data.downloads = this.data.downloads.filter((d) => d.state === 'progressing');
    this.save();
  }

  /** Panic: history + session + download records gone, bookmarks/notes kept. */
  panicClear() {
    this.data.history = [];
    this.data.session = null;
    this.data.downloads = this.data.downloads.filter((d) => d.state === 'progressing');
    this.save();
  }
  wipe() {
    this.data = emptyLibrary();
    try { fs.unlinkSync(this.filePath); } catch {}
  }
}

module.exports = { LibraryStore, emptyLibrary, MAX_HISTORY };
