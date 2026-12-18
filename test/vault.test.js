'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Vault, encryptVault, decryptVault, emptyVaultData } = require('../src/lib/vault');

test('vault encrypt/decrypt round-trip', () => {
  const data = emptyVaultData();
  data.passwords.push({ id: '1', site: 'example.com', username: 'devil', password: 's3cret!', note: '' });
  data.notes.push({ id: '2', title: 'hello', body: 'বাংলা note ✓' });
  const text = encryptVault('correct horse battery', data);
  assert.ok(!text.includes('s3cret!'), 'ciphertext must not contain plaintext secret');
  assert.ok(!text.includes('বাংলা'), 'ciphertext must not contain plaintext note');
  const back = decryptVault('correct horse battery', text);
  assert.deepStrictEqual(back.passwords, data.passwords);
  assert.deepStrictEqual(back.notes, data.notes);
});

test('wrong password fails cleanly', () => {
  const text = encryptVault('right-password', emptyVaultData());
  assert.throws(() => decryptVault('wrong-password', text), /Wrong master password/);
});

test('tampered ciphertext is detected (GCM auth tag)', () => {
  const obj = JSON.parse(encryptVault('right-password', emptyVaultData()));
  const buf = Buffer.from(obj.data, 'base64');
  buf[0] ^= 0xff;
  obj.data = buf.toString('base64');
  assert.throws(() => decryptVault('right-password', JSON.stringify(obj)), /Wrong master password|tampered/);
});

test('tampered auth tag is detected', () => {
  const obj = JSON.parse(encryptVault('right-password', emptyVaultData()));
  const tag = Buffer.from(obj.tag, 'base64'); tag[0] ^= 1;
  obj.tag = tag.toString('base64');
  assert.throws(() => decryptVault('right-password', JSON.stringify(obj)));
});

test('each save uses fresh salt and IV', () => {
  const a = JSON.parse(encryptVault('pw12345678', emptyVaultData()));
  const b = JSON.parse(encryptVault('pw12345678', emptyVaultData()));
  assert.notStrictEqual(a.kdf.salt, b.kdf.salt);
  assert.notStrictEqual(a.iv, b.iv);
  assert.strictEqual(a.kdf.name, 'scrypt');
  assert.strictEqual(a.cipher, 'aes-256-gcm');
});

test('Vault file lifecycle: create, lock, unlock, wrong password, destroy', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veilcrypt-test-'));
  const file = path.join(dir, 'vault.json');
  const v = new Vault(file);
  assert.strictEqual(v.exists(), false);
  assert.throws(() => v.create('short'), /at least 8/);
  v.create('master-password-1');
  assert.strictEqual(v.unlocked, true);
  v.data.bookmarks.push({ id: 'b1', title: 'Example', url: 'https://example.com' });
  v.save();
  const onDisk = fs.readFileSync(file, 'utf8');
  assert.ok(!onDisk.includes('example.com'), 'no plaintext URLs on disk');
  v.lock();
  assert.strictEqual(v.unlocked, false);
  assert.throws(() => v.unlock('not-the-password'), /Wrong master password/);
  assert.strictEqual(v.unlocked, false);
  v.unlock('master-password-1');
  assert.strictEqual(v.data.bookmarks.length, 1);
  v.changePassword('master-password-2');
  v.lock();
  assert.throws(() => v.unlock('master-password-1'));
  v.unlock('master-password-2');
  v.destroy();
  assert.strictEqual(v.exists(), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
