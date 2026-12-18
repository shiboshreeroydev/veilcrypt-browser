'use strict';
/**
 * Encrypted Vault — AES-256-GCM with scrypt KDF.
 * File format (JSON): { app, v, kdf:{name,N,r,p,keylen,salt(b64)}, iv(b64), tag(b64), data(b64) }
 * A fresh random salt + IV are generated on every save. The GCM auth tag is
 * verified on unlock: a wrong password or any tampering fails cleanly.
 * Plaintext secrets are never written to disk and never logged.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 32, maxmem: 128 * 1024 * 1024 };

function deriveKey(password, salt, params) {
  return crypto.scryptSync(String(password), salt, params.keylen, {
    N: params.N, r: params.r, p: params.p, maxmem: SCRYPT.maxmem,
  });
}

function encryptVault(password, obj) {
  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(password, salt, SCRYPT);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(obj), 'utf8');
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  key.fill(0);
  return JSON.stringify({
    app: 'veilcrypt-vault', v: 1,
    kdf: { name: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, keylen: SCRYPT.keylen, salt: salt.toString('base64') },
    cipher: 'aes-256-gcm',
    iv: iv.toString('base64'), tag: tag.toString('base64'), data: data.toString('base64'),
  }, null, 2);
}

function decryptVault(password, fileText) {
  let parsed;
  try { parsed = JSON.parse(fileText); } catch { throw new Error('Vault file is corrupted (not valid JSON).'); }
  if (!parsed || parsed.app !== 'veilcrypt-vault' || parsed.cipher !== 'aes-256-gcm' || !parsed.kdf) {
    throw new Error('This is not a VeilCrypt vault file.');
  }
  const params = { N: parsed.kdf.N, r: parsed.kdf.r, p: parsed.kdf.p, keylen: parsed.kdf.keylen };
  // Sanity-bound KDF params so a hostile file cannot exhaust memory.
  if (!(params.N >= 1024 && params.N <= 1048576 && params.r >= 1 && params.r <= 32 && params.p >= 1 && params.p <= 16 && params.keylen === 32)) {
    throw new Error('Vault file has invalid key-derivation parameters.');
  }
  const salt = Buffer.from(parsed.kdf.salt, 'base64');
  const iv = Buffer.from(parsed.iv, 'base64');
  const tag = Buffer.from(parsed.tag, 'base64');
  const data = Buffer.from(parsed.data, 'base64');
  const key = deriveKey(password, salt, params);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  } catch {
    throw new Error('Wrong master password, or the vault file was tampered with.');
  } finally {
    key.fill(0);
  }
}

function emptyVaultData() {
  return { bookmarks: [], history: [], passwords: [], notes: [], createdAt: new Date().toISOString() };
}

class Vault {
  constructor(filePath) {
    this.filePath = filePath;
    this.password = null; // held in memory only while unlocked
    this.data = null;
    this.lastActivity = 0;
  }
  exists() { return fs.existsSync(this.filePath); }
  get unlocked() { return this.data !== null; }
  create(password) {
    if (this.exists()) throw new Error('A vault already exists. Unlock it instead.');
    if (!password || String(password).length < 8) throw new Error('Master password must be at least 8 characters.');
    this.password = String(password);
    this.data = emptyVaultData();
    this.save();
    this.touch();
    return true;
  }
  unlock(password) {
    if (!this.exists()) throw new Error('No vault yet. Create one first.');
    const text = fs.readFileSync(this.filePath, 'utf8');
    this.data = decryptVault(password, text); // throws on wrong password / tamper
    this.password = String(password);
    this.touch();
    return true;
  }
  lock() {
    this.password = null;
    this.data = null;
  }
  touch() { this.lastActivity = Date.now(); }
  save() {
    if (!this.unlocked) throw new Error('Vault is locked.');
    const text = encryptVault(this.password, this.data);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
    this.touch();
  }
  changePassword(newPassword) {
    if (!this.unlocked) throw new Error('Vault is locked.');
    if (!newPassword || String(newPassword).length < 8) throw new Error('Master password must be at least 8 characters.');
    this.password = String(newPassword);
    this.save();
    return true;
  }
  destroy() {
    this.lock();
    if (this.exists()) fs.unlinkSync(this.filePath);
  }
  summary() {
    if (!this.unlocked) return { exists: this.exists(), unlocked: false };
    return {
      exists: true, unlocked: true,
      counts: {
        bookmarks: this.data.bookmarks.length, history: this.data.history.length,
        passwords: this.data.passwords.length, notes: this.data.notes.length,
      },
    };
  }
}

module.exports = { Vault, encryptVault, decryptVault, emptyVaultData, SCRYPT };
