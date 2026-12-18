'use strict';
/**
 * Tor engine manager.
 * Strategy (in order):
 *  1. Bundled official Tor Expert Bundle (vendor/tor-win in dev, resources/tor-win
 *     when packaged) — app launches tor.exe itself on private ports
 *     (SocksPort 9150, ControlPort 9151, cookie auth, DataDirectory in userData)
 *     and parses bootstrap progress from stdout.
 *  2. A tor.exe the user placed in <userData>/tor/ (see scripts/download-tor.ps1).
 *  3. An already-running external Tor (Tor Browser / system tor) auto-detected
 *     on 127.0.0.1:9050 or 127.0.0.1:9150.
 * The browser points its proxy at the SOCKS port the moment Tor mode is turned
 * on, so if Tor is unreachable, pages fail closed instead of going direct.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { parseBootstrap } = require('./utils');

function tcpReachable(port, host = '127.0.0.1', timeoutMs = 1200) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host });
    const done = (v) => { try { sock.destroy(); } catch {} resolve(v); };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

class TorManager {
  constructor({ userDataDir, resourcesPath, appPath, onStatus }) {
    this.userDataDir = userDataDir;
    this.resourcesPath = resourcesPath || '';
    this.appPath = appPath || '';
    this.onStatus = onStatus || (() => {});
    this.proc = null;
    this.managed = false;       // true when we launched tor ourselves
    this.socksPort = 9150;
    this.controlPort = 9151;
    this.state = 'off';         // off | connecting | connected | failed
    this.bootstrap = 0;
    this.message = '';
  }

  status() {
    return {
      state: this.state, bootstrap: this.bootstrap, socksPort: this.socksPort,
      controlPort: this.controlPort, managed: this.managed, message: this.message,
      bundled: !!this.findTorExe(),
    };
  }
  emit() { this.onStatus(this.status()); }

  candidateDirs() {
    return [
      path.join(this.resourcesPath, 'tor-win'),               // packaged (extraResources)
      path.join(this.appPath, 'vendor', 'tor-win'),           // dev checkout
      path.join(this.userDataDir, 'tor'),                     // download-tor.ps1 target
    ];
  }
  findTorExe() {
    const names = process.platform === 'win32' ? ['tor.exe'] : ['tor'];
    for (const dir of this.candidateDirs()) {
      for (const rel of [path.join('tor', names[0]), names[0]]) {
        const p = path.join(dir, rel);
        try { if (fs.statSync(p).isFile()) return { exe: p, baseDir: dir }; } catch {}
      }
    }
    return null;
  }

  async start(preferredSocksPort) {
    if (this.state === 'connected' || this.state === 'connecting') return this.status();
    this.state = 'connecting'; this.bootstrap = 0; this.message = 'Starting Tor…'; this.emit();

    const found = this.findTorExe();
    if (found) {
      try {
        await this.launchManaged(found, preferredSocksPort || 9150);
        return this.status();
      } catch (err) {
        this.message = 'Bundled Tor failed to start: ' + err.message + ' Trying external Tor…';
        this.emit();
      }
    }
    // External Tor auto-detect: 9050 (system tor) then 9150 (Tor Browser).
    for (const port of [9050, 9150]) {
      if (await tcpReachable(port)) {
        this.managed = false;
        this.socksPort = port;
        this.controlPort = port === 9050 ? 9051 : 9151;
        this.state = 'connected'; this.bootstrap = 100;
        this.message = 'Connected to external Tor on 127.0.0.1:' + port;
        this.emit();
        return this.status();
      }
    }
    this.state = 'failed'; this.bootstrap = 0;
    this.message = found
      ? 'Tor could not start. Pages stay blocked (fail-closed) until Tor works.'
      : 'No Tor engine found. Run scripts\\download-tor.ps1 once, or start Tor Browser / system Tor, then try again. Pages stay blocked (fail-closed) meanwhile.';
    this.emit();
    return this.status();
  }

  launchManaged(found, socksPort) {
    return new Promise((resolve, reject) => {
      const dataDir = path.join(this.userDataDir, 'tor-data');
      fs.mkdirSync(dataDir, { recursive: true });
      this.socksPort = socksPort;
      this.controlPort = socksPort + 1;
      const geoip = path.join(found.baseDir, 'data', 'geoip');
      const geoip6 = path.join(found.baseDir, 'data', 'geoip6');
      const args = [
        '--SocksPort', '127.0.0.1:' + this.socksPort,
        '--ControlPort', '127.0.0.1:' + this.controlPort,
        '--CookieAuthentication', '1',
        '--DataDirectory', dataDir,
        '--AvoidDiskWrites', '1',
        '--Log', 'notice stdout',
      ];
      if (fs.existsSync(geoip)) args.push('--GeoIPFile', geoip);
      if (fs.existsSync(geoip6)) args.push('--GeoIPv6File', geoip6);
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; reject(new Error('Tor bootstrap timed out after 120s.')); }
      }, 120000);
      try {
        this.proc = spawn(found.exe, args, { windowsHide: true });
      } catch (e) { clearTimeout(timer); return reject(e); }
      this.managed = true;
      const onLine = (chunk) => {
        for (const line of String(chunk).split(/\r?\n/)) {
          const b = parseBootstrap(line);
          if (b) {
            this.bootstrap = b.percent;
            this.message = 'Bootstrapping Tor… ' + b.percent + '%' + (b.phase ? ' (' + b.phase + ')' : '');
            this.emit();
            if (b.percent >= 100 && !settled) {
              settled = true; clearTimeout(timer);
              this.state = 'connected';
              this.message = 'Tor connected (bundled engine, SOCKS 127.0.0.1:' + this.socksPort + ')';
              this.emit();
              resolve();
            }
          }
        }
      };
      this.proc.stdout.on('data', onLine);
      this.proc.stderr.on('data', onLine);
      this.proc.on('error', (e) => { if (!settled) { settled = true; clearTimeout(timer); reject(e); } });
      this.proc.on('exit', (code) => {
        const wasConnected = this.state === 'connected';
        this.proc = null;
        if (!settled) { settled = true; clearTimeout(timer); reject(new Error('tor exited early (code ' + code + ').')); }
        else if (wasConnected) {
          this.state = 'failed';
          this.message = 'Tor engine stopped unexpectedly. Pages are blocked (fail-closed), not sent direct.';
          this.emit();
        }
      });
    });
  }

  /** Send NEWNYM on the control port (only possible for our managed Tor). */
  async newIdentity() {
    if (!this.managed || !this.proc) {
      return { ok: false, reason: 'external', message: 'External Tor: browser data was cleared. For a fully new Tor circuit, use "New Identity" in Tor Browser, or restart your Tor service.' };
    }
    const cookiePath = path.join(this.userDataDir, 'tor-data', 'control_auth_cookie');
    let cookieHex = '';
    try { cookieHex = fs.readFileSync(cookiePath).toString('hex'); } catch {}
    return new Promise((resolve) => {
      const sock = net.connect({ port: this.controlPort, host: '127.0.0.1' });
      let buf = '';
      const finish = (r) => { try { sock.destroy(); } catch {} resolve(r); };
      sock.setTimeout(5000, () => finish({ ok: false, message: 'Tor control port timed out.' }));
      sock.on('error', (e) => finish({ ok: false, message: 'Tor control error: ' + e.message }));
      sock.on('data', (d) => {
        buf += d.toString();
        if (buf.includes('250 OK') && buf.includes('SIGNAL')) finish({ ok: true, message: 'New Tor identity requested (fresh circuits).' });
        else if (/^5\d\d/m.test(buf)) finish({ ok: false, message: 'Tor control refused: ' + buf.trim().split('\n')[0] });
      });
      sock.on('connect', () => {
        sock.write('AUTHENTICATE ' + cookieHex + '\r\nSIGNAL NEWNYM\r\nQUIT\r\n');
      });
    });
  }

  stop() {
    if (this.proc) { try { this.proc.kill(); } catch {} this.proc = null; }
    this.managed = false;
    this.state = 'off'; this.bootstrap = 0; this.message = '';
    this.emit();
  }
}

module.exports = { TorManager, tcpReachable };
