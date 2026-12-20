'use strict';
const test = require('node:test');
const assert = require('node:assert');
const c = require('../src/lib/browser-core');

test('omnibox: google/bing/duckduckgo search engines', () => {
  assert.strictEqual(c.normalizeInput('hello world', 'google'), 'https://www.google.com/search?q=hello%20world');
  assert.strictEqual(c.normalizeInput('hello world', 'bing'), 'https://www.bing.com/search?q=hello%20world');
  assert.strictEqual(c.normalizeInput('hello world'), 'https://duckduckgo.com/?q=hello%20world');
  assert.strictEqual(c.normalizeInput('hello world', 'nope'), 'https://duckduckgo.com/?q=hello%20world');
});

test('omnibox: hosts, onion, localhost, blocked schemes', () => {
  assert.strictEqual(c.normalizeInput('example.com'), 'https://example.com');
  assert.strictEqual(c.normalizeInput('example.com:8443/a'), 'https://example.com:8443/a');
  assert.strictEqual(c.normalizeInput('abc.onion'), 'http://abc.onion');
  assert.strictEqual(c.normalizeInput('localhost:3000'), 'http://localhost:3000');
  assert.strictEqual(c.normalizeInput('javascript:alert(1)'), null);
  assert.strictEqual(c.normalizeInput('file:///etc/passwd'), null);
  assert.strictEqual(c.normalizeInput('data:text/html,hi'), null);
  assert.strictEqual(c.normalizeInput('veilcrypt://settings'), 'veilcrypt://settings');
  assert.strictEqual(c.normalizeInput(''), 'about:newtab');
});

test('security info classification', () => {
  assert.strictEqual(c.securityInfo('https://example.com').level, 'secure');
  assert.strictEqual(c.securityInfo('http://example.com').level, 'insecure');
  assert.strictEqual(c.securityInfo('http://abc.onion/').level, 'onion');
  assert.strictEqual(c.securityInfo('http://localhost:8000').level, 'local');
  assert.strictEqual(c.securityInfo('about:newtab').level, 'internal');
  assert.ok(c.securityInfo('https://example.com', true).label.includes('Tor'));
});

test('omnibox suggestions rank bookmarks and dedupe', () => {
  const history = [
    { title: 'GitHub', url: 'https://github.com/', visitCount: 9, lastVisitAt: '2026-12-20T00:00:00Z' },
    { title: 'GitLab', url: 'https://gitlab.com/', visitCount: 1, lastVisitAt: '2026-12-19T00:00:00Z' },
  ];
  const bookmarks = [{ title: 'GitHub Docs', url: 'https://docs.github.com/' }];
  const s = c.omniboxSuggestions('git', history, bookmarks, 'duckduckgo');
  assert.strictEqual(s[0].type, 'search');
  assert.strictEqual(s[1].type, 'bookmark');
  assert.ok(s.some((x) => x.url === 'https://github.com/'));
  assert.strictEqual(new Set(s.map((x) => x.url)).size, s.length);
  assert.deepStrictEqual(c.omniboxSuggestions('', history, bookmarks), []);
  const go = c.omniboxSuggestions('example.com', [], [], 'google');
  assert.strictEqual(go[0].type, 'go');
  assert.strictEqual(go[0].url, 'https://example.com');
});

test('command palette filter', () => {
  const cmds = [
    { id: 'new-tab', title: 'New tab', keywords: 'open' },
    { id: 'history', title: 'Open history', keywords: 'library' },
    { id: 'tor', title: 'Toggle Tor mode', keywords: 'onion privacy' },
    { id: 'pdf', title: 'Save page as PDF', keywords: 'export' },
  ];
  assert.strictEqual(c.filterCommands(cmds, '').length, 4);
  assert.strictEqual(c.filterCommands(cmds, 'tor')[0].id, 'tor');
  assert.strictEqual(c.filterCommands(cmds, 'onion')[0].id, 'tor');
  assert.strictEqual(c.filterCommands(cmds, 'svpdf')[0].id, 'pdf'); // subsequence
  assert.strictEqual(c.filterCommands(cmds, 'zzzz').length, 0);
});

test('memory saver suspender logic', () => {
  const now = 100 * 60000;
  const tabs = [
    { id: 1, webviewAlive: true, url: 'https://a.com', lastActiveAt: 0 },
    { id: 2, webviewAlive: true, url: 'https://b.com', lastActiveAt: 0, pinned: true },
    { id: 3, webviewAlive: true, url: 'https://c.com', lastActiveAt: now },
    { id: 4, webviewAlive: true, url: 'https://d.com', lastActiveAt: 0, loading: true },
    { id: 5, webviewAlive: false, url: 'https://e.com', lastActiveAt: 0 },
    { id: 6, webviewAlive: true, url: 'about:newtab', lastActiveAt: 0 },
  ];
  assert.deepStrictEqual(
    c.tabsToSuspend(tabs, { enabled: true, idleMinutes: 15, now, activeId: 3 }), [1]);
  assert.deepStrictEqual(c.tabsToSuspend(tabs, { enabled: false, now, activeId: 3 }), []);
  assert.deepStrictEqual(
    c.tabsToSuspend(tabs, { enabled: true, idleMinutes: 15, now, activeId: 1 }), []);
});

test('bookmark HTML export/import round-trip with escaping', () => {
  const html = c.bookmarksToHtml([
    { title: 'A & B <Test>', url: 'https://example.com/?a=1&b=2', createdAt: '2026-12-20T00:00:00Z' },
    { title: 'Bad', url: 'javascript:alert(1)' },
  ]);
  assert.ok(html.includes('NETSCAPE-Bookmark-file-1'));
  assert.ok(!html.includes('javascript:'));
  const back = c.parseBookmarksHtml(html);
  assert.strictEqual(back.length, 1);
  assert.strictEqual(back[0].title, 'A & B <Test>');
  assert.strictEqual(back[0].url, 'https://example.com/?a=1&b=2');
});

test('bookmark HTML import parses Chrome-style file and dedupes', () => {
  const sample = '<DL><p><DT><H3>Bar</H3><DL><p>' +
    '<DT><A HREF="https://one.example/" ADD_DATE="1">One</A>' +
    '<DT><A HREF="https://one.example/">One again</A>' +
    '<DT><A HREF="chrome://settings">Settings</A></DL></DL>';
  const out = c.parseBookmarksHtml(sample);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].title, 'One');
});

test('bookmark JSON import validates urls', () => {
  const out = c.parseBookmarksJson(JSON.stringify({ bookmarks: [
    { title: 'Ok', url: 'https://ok.example', folder: 'Work', tags: ['a'] },
    { title: 'Bad', url: 'file:///etc/passwd' },
  ] }));
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].folder, 'Work');
  assert.deepStrictEqual(c.parseBookmarksJson('[]'), []);
});

test('extractive summary picks topical sentences, keeps order', () => {
  const text = [
    'Dhaka traffic is getting worse every year for commuters.',
    'The cat sat quietly on the warm windowsill all afternoon long.',
    'Traffic congestion in Dhaka costs the economy billions each year.',
    'Officials say new metro lines will reduce Dhaka traffic congestion.',
    'She baked a chocolate cake with strawberries for the birthday party.',
    'Commuters in Dhaka lose hours daily because of traffic congestion.',
  ].join(' ');
  const r = c.summarizeText(text, 3);
  assert.strictEqual(r.sentences.length, 3);
  assert.ok(r.summary.toLowerCase().includes('traffic'));
  assert.ok(r.wordCount > 40);
  assert.ok(r.readingMinutes >= 1);
  assert.strictEqual(c.summarizeText('', 5).summary, '');
  assert.strictEqual(c.summarizeText('Too short.', 5).sentences.length, 0);
});

test('version compare for update check', () => {
  assert.strictEqual(c.compareVersions('2.0.0', '1.0.0'), 1);
  assert.strictEqual(c.compareVersions('v2.0.1', '2.0.0'), 1);
  assert.strictEqual(c.compareVersions('2.0.0', '2.0.0'), 0);
  assert.strictEqual(c.compareVersions('1.9.9', '2.0.0'), -1);
});

test('formatBytes', () => {
  assert.strictEqual(c.formatBytes(512), '512 B');
  assert.strictEqual(c.formatBytes(1536), '1.5 KB');
  assert.strictEqual(c.formatBytes(5 * 1048576), '5.0 MB');
});

test('full display: first launch opens maximized with default restore bounds', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 }; // 1080p minus taskbar
  const r = c.resolveInitialWindow({ startMaximized: true, saved: null, workArea: wa });
  assert.strictEqual(r.maximized, true);
  assert.strictEqual(r.fullscreen, false);
  assert.deepStrictEqual(r.bounds, { x: 240, y: 70, width: 1440, height: 900 });
  // Default (setting absent) is also full display.
  assert.strictEqual(c.resolveInitialWindow({ saved: null, workArea: wa }).maximized, true);
});

test('full display: startMaximized ON overrides a saved windowed state', () => {
  const saved = { x: 100, y: 80, width: 1200, height: 800, maximized: false };
  const r = c.resolveInitialWindow({ startMaximized: true, saved, workArea: { x: 0, y: 0, width: 1920, height: 1040 } });
  assert.strictEqual(r.maximized, true);
  assert.deepStrictEqual(r.bounds, { x: 100, y: 80, width: 1200, height: 800 }); // un-maximize target kept
});

test('full display: startMaximized OFF restores exact last state', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  const win = c.resolveInitialWindow({ startMaximized: false, saved: { x: 50, y: 40, width: 1100, height: 700, maximized: false }, workArea: wa });
  assert.strictEqual(win.maximized, false);
  assert.deepStrictEqual(win.bounds, { x: 50, y: 40, width: 1100, height: 700 });
  const max = c.resolveInitialWindow({ startMaximized: false, saved: { x: 50, y: 40, width: 1100, height: 700, maximized: true }, workArea: wa });
  assert.strictEqual(max.maximized, true);
  // Toggle off is respected even with no saved state: default-size window.
  assert.strictEqual(c.resolveInitialWindow({ startMaximized: false, saved: null, workArea: wa }).maximized, false);
});

test('window state sanitizer rejects junk and never restores fullscreen', () => {
  assert.strictEqual(c.sanitizeWindowState(null), null);
  assert.strictEqual(c.sanitizeWindowState('x'), null);
  assert.strictEqual(c.sanitizeWindowState({ width: 'wide', height: 800 }), null);
  const ws = c.sanitizeWindowState({ x: 10.6, y: -5, width: 100, height: 99999, maximized: 1, fullscreen: true });
  assert.deepStrictEqual(ws, { x: 11, y: -5, width: 920, height: 10000, maximized: true, fullscreen: false });
});

test('bounds are clamped into the work area (smaller display / off-screen)', () => {
  const wa = { x: 0, y: 0, width: 1366, height: 728 };
  assert.deepStrictEqual(
    c.clampBoundsToWorkArea({ x: 1800, y: 900, width: 1440, height: 900 }, wa),
    { x: 0, y: 0, width: 1366, height: 728 });
  assert.deepStrictEqual(
    c.clampBoundsToWorkArea({ x: -400, y: -200, width: 1000, height: 650 }, wa),
    { x: 0, y: 0, width: 1000, height: 650 });
  const centred = c.clampBoundsToWorkArea({ width: 1000, height: 650 }, wa);
  assert.strictEqual(centred.x, 183);
  assert.strictEqual(centred.y, 39);
});

test('page zoom: big default, Chrome-style steps, choices validated', () => {
  assert.strictEqual(c.DEFAULT_PAGE_ZOOM, 1.25);
  assert.strictEqual(c.sanitizeDefaultPageZoom(1.5), 1.5);
  assert.strictEqual(c.sanitizeDefaultPageZoom(1), 1);
  assert.strictEqual(c.sanitizeDefaultPageZoom(9), 1.25);
  assert.strictEqual(c.sanitizeDefaultPageZoom(undefined), 1.25);
  assert.strictEqual(c.nextZoom(1.25, 1), 1.5);
  assert.strictEqual(c.nextZoom(1.25, -1), 1.1);
  assert.strictEqual(c.nextZoom(1, 1), 1.1);
  assert.strictEqual(c.nextZoom(3, 1), 3);
  assert.strictEqual(c.nextZoom(0.5, -1), 0.5);
  assert.strictEqual(c.sanitizeZoom(99), 3);
  assert.strictEqual(c.sanitizeZoom('x'), 1.25);
});

test('per-site zoom remembered, default applies elsewhere, junk dropped', () => {
  const map = { 'https://example.com': 1.5, 'file:///etc': 2, 'https://bad.example': 'x' };
  assert.deepStrictEqual(c.sanitizeSiteZoom(map), { 'https://example.com': 1.5 });
  assert.strictEqual(c.zoomForSite(map, 'https://example.com/page', 1.25), 1.5);
  assert.strictEqual(c.zoomForSite(map, 'https://other.example/', 1.25), 1.25);
  assert.strictEqual(c.zoomForSite(map, 'https://other.example/', 1), 1);
  assert.strictEqual(c.zoomForSite(null, 'about:newtab', undefined), 1.25);
});
