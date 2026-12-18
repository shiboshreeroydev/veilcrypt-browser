'use strict';
const test = require('node:test');
const assert = require('node:assert');
const u = require('../src/lib/utils');
const builtin = require('../src/lib/blocklist');

test('URL normalization: domains get https', () => {
  assert.strictEqual(u.normalizeInput('example.com'), 'https://example.com');
  assert.strictEqual(u.normalizeInput('www.example.com/path?x=1'), 'https://www.example.com/path?x=1');
  assert.strictEqual(u.normalizeInput('https://example.com/a'), 'https://example.com/a');
  assert.strictEqual(u.normalizeInput('http://example.com'), 'http://example.com');
});

test('URL normalization: onion and localhost stay http', () => {
  assert.strictEqual(u.normalizeInput('duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion'), 'http://duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion');
  assert.strictEqual(u.normalizeInput('localhost:8000/admin'), 'http://localhost:8000/admin');
  assert.strictEqual(u.normalizeInput('127.0.0.1:3000'), 'http://127.0.0.1:3000');
});

test('search fallback for phrases and single words', () => {
  assert.strictEqual(u.normalizeInput('how to fix laravel 500'), 'https://duckduckgo.com/?q=how%20to%20fix%20laravel%20500');
  assert.strictEqual(u.normalizeInput('veilcrypt'), 'https://duckduckgo.com/?q=veilcrypt');
  assert.ok(u.normalizeInput('test query', 'brave').startsWith('https://search.brave.com/'));
  assert.ok(u.normalizeInput('test query', 'startpage').startsWith('https://www.startpage.com/'));
});

test('dangerous/other schemes are rejected', () => {
  assert.strictEqual(u.normalizeInput('file:///etc/passwd'), null);
  assert.strictEqual(u.normalizeInput('javascript://alert(1)'), null);
  assert.strictEqual(u.normalizeInput(''), 'about:newtab');
});

test('HTTPS-only upgrade skips onion/localhost', () => {
  assert.strictEqual(u.upgradeToHttps('http://example.com/a'), 'https://example.com/a');
  assert.strictEqual(u.upgradeToHttps('http://abc.onion/'), 'http://abc.onion/');
  assert.strictEqual(u.upgradeToHttps('http://localhost:8000/'), 'http://localhost:8000/');
  assert.strictEqual(u.upgradeToHttps('https://example.com/'), 'https://example.com/');
});

test('blocklist matcher matches subdomains, not lookalikes', () => {
  const set = new Set(builtin);
  assert.ok(set.size > 100, 'built-in list should be substantial');
  assert.strictEqual(u.hostMatchesBlocklist('doubleclick.net', set), true);
  assert.strictEqual(u.hostMatchesBlocklist('stats.g.doubleclick.net', set), true);
  assert.strictEqual(u.hostMatchesBlocklist('www.google-analytics.com', set), true);
  assert.strictEqual(u.hostMatchesBlocklist('example.com', set), false);
  assert.strictEqual(u.hostMatchesBlocklist('notdoubleclick.net', set), false);
  assert.strictEqual(u.hostMatchesBlocklist('doubleclick.net.evil.com', set), false);
});

test('EasyList parser keeps plain domain rules only', () => {
  const sample = [
    '! comment', '[Adblock Plus 2.0]', '||ads.example.com^', '||tracker.test^$third-party',
    'example.org##.banner', '@@||allowed.example.com^', '/banner/*.gif', '||sub.domain.co.uk^',
  ].join('\n');
  const domains = u.parseEasyList(sample);
  assert.ok(domains.includes('ads.example.com'));
  assert.ok(domains.includes('tracker.test'));
  assert.ok(domains.includes('sub.domain.co.uk'));
  assert.ok(!domains.includes('allowed.example.com'));
  assert.strictEqual(domains.length, 3);
});

test('Tor bootstrap line parser', () => {
  assert.deepStrictEqual(
    u.parseBootstrap('[notice] Bootstrapped 85% (circuit_create): Establishing a Tor circuit'),
    { percent: 85, phase: 'circuit_create' });
  assert.deepStrictEqual(u.parseBootstrap('Bootstrapped 100% (done): Done'), { percent: 100, phase: 'done' });
  assert.strictEqual(u.parseBootstrap('[notice] Opening Socks listener'), null);
});

test('password generator: length, pools, uniqueness', () => {
  const pw = u.generatePassword(24, true);
  assert.strictEqual(pw.length, 24);
  assert.ok(/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /[0-9]/.test(pw) && /[^A-Za-z0-9]/.test(pw));
  const noSym = u.generatePassword(16, false);
  assert.strictEqual(noSym.length, 16);
  assert.ok(/^[A-Za-z0-9]+$/.test(noSym));
  assert.strictEqual(u.generatePassword(4, true).length, 8, 'minimum length enforced');
  const many = new Set(Array.from({ length: 50 }, () => u.generatePassword(20, true)));
  assert.strictEqual(many.size, 50);
});

test('third-party detection', () => {
  assert.strictEqual(u.isThirdParty('https://ads.tracker.com/x.js', 'https://news.example.com/page'), true);
  assert.strictEqual(u.isThirdParty('https://cdn.example.com/x.js', 'https://www.example.com/page'), false);
  assert.strictEqual(u.isThirdParty('https://example.com/x', ''), false);
});
