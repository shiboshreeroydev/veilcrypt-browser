'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LibraryStore } = require('../src/lib/store');

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veilcrypt-store-'));
  return { dir, file: path.join(dir, 'library.json') };
}

test('history: add, dedupe with visit count, search, delete, clear', () => {
  const { dir, file } = tmpStore();
  const s = new LibraryStore(file);
  s.addHistory({ title: 'Example', url: 'https://example.com/' });
  s.addHistory({ title: 'Example Domain', url: 'https://example.com/' });
  s.addHistory({ title: 'Other', url: 'https://other.example/' });
  assert.strictEqual(s.addHistory({ title: 'x', url: 'javascript:alert(1)' }), null);
  assert.strictEqual(s.data.history.length, 2);
  assert.strictEqual(s.data.history.find((h) => h.url.includes('example.com')).visitCount, 2);
  assert.strictEqual(s.searchHistory('other').length, 1);
  assert.strictEqual(s.searchHistory('').length, 2);
  const id = s.data.history[0].id;
  s.deleteHistory(id);
  assert.strictEqual(s.data.history.length, 1);
  // persisted
  const s2 = new LibraryStore(file);
  assert.strictEqual(s2.data.history.length, 1);
  s2.clearHistory();
  assert.strictEqual(new LibraryStore(file).data.history.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('bookmarks: add/dedupe/update/import/delete with validation', () => {
  const { dir, file } = tmpStore();
  const s = new LibraryStore(file);
  const a = s.addBookmark({ title: 'GitHub', url: 'https://github.com/', folder: 'Dev', tags: ['code'] });
  assert.strictEqual(a.duplicate, false);
  assert.strictEqual(s.addBookmark({ title: 'GH', url: 'https://github.com/' }).duplicate, true);
  assert.throws(() => s.addBookmark({ title: 'x', url: 'file:///etc/passwd' }), /http/);
  const upd = s.updateBookmark(a.bookmark.id, { title: 'GitHub Home', folder: 'Work' });
  assert.strictEqual(upd.title, 'GitHub Home');
  assert.strictEqual(upd.folder, 'Work');
  const imp = s.importBookmarks([
    { title: 'New', url: 'https://new.example/' },
    { title: 'Dup', url: 'https://github.com/' },
    { title: 'Bad', url: 'data:text/html,x' },
  ]);
  assert.deepStrictEqual(imp, { added: 1, skipped: 2, total: 2 });
  s.deleteBookmark(a.bookmark.id);
  assert.strictEqual(s.data.bookmarks.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('notes + session snapshot sanitizes urls and clamps', () => {
  const { dir, file } = tmpStore();
  const s = new LibraryStore(file);
  s.setNotes([{ id: 'n1', title: 'Idea', body: 'hello' }, { title: 'No id', body: 'x' }]);
  assert.strictEqual(s.data.notes.length, 2);
  assert.ok(s.data.notes[1].id);
  s.setSession({
    cleanExit: false, activeIndex: 99,
    tabs: [
      { url: 'https://example.com/', title: 'Example', pinned: true, zoom: 1.2 },
      { url: 'javascript:alert(1)', title: 'bad' },
      { url: 'about:newtab', title: 'New Tab' },
    ],
  });
  assert.strictEqual(s.data.session.tabs.length, 2);
  assert.strictEqual(s.data.session.activeIndex, 2); // clamped to tabs.length-1 pre-filter bound
  assert.strictEqual(s.data.session.tabs[0].pinned, true);
  s.clearSession();
  assert.strictEqual(s.data.session, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('panicClear keeps bookmarks, wipes history/session; wipe removes file', () => {
  const { dir, file } = tmpStore();
  const s = new LibraryStore(file);
  s.addHistory({ title: 'A', url: 'https://a.example/' });
  s.addBookmark({ title: 'B', url: 'https://b.example/' });
  s.setSession({ tabs: [{ url: 'https://a.example/' }] });
  s.panicClear();
  assert.strictEqual(s.data.history.length, 0);
  assert.strictEqual(s.data.session, null);
  assert.strictEqual(s.data.bookmarks.length, 1);
  s.wipe();
  assert.strictEqual(fs.existsSync(file), false);
  assert.strictEqual(s.data.bookmarks.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('corrupt library file falls back to empty, never throws', () => {
  const { dir, file } = tmpStore();
  fs.writeFileSync(file, '{not json');
  const s = new LibraryStore(file);
  assert.deepStrictEqual(s.data.history, []);
  s.addHistory({ title: 'A', url: 'https://a.example/' });
  assert.strictEqual(new LibraryStore(file).data.history.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('download records upsert + clear keeps progressing', () => {
  const { dir, file } = tmpStore();
  const s = new LibraryStore(file);
  s.upsertDownload({ id: '1', filename: 'a.zip', path: '/tmp/a.zip', url: 'https://x/a.zip', total: 100, received: 10, state: 'progressing' });
  s.upsertDownload({ id: '1', filename: 'a.zip', path: '/tmp/a.zip', url: 'https://x/a.zip', total: 100, received: 100, state: 'completed' });
  s.upsertDownload({ id: '2', filename: 'b.zip', path: '/tmp/b.zip', url: 'https://x/b.zip', total: 5, received: 1, state: 'progressing' });
  assert.strictEqual(s.data.downloads.length, 2);
  s.clearDownloads();
  assert.strictEqual(s.data.downloads.length, 1);
  assert.strictEqual(s.data.downloads[0].id, '2');
  fs.rmSync(dir, { recursive: true, force: true });
});
