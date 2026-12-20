# Security Policy — VeilCrypt Browser

## Reporting a vulnerability
Please open a private security advisory on the GitHub repository
(`shiboshreeroydev/veilcrypt-browser`) or contact the maintainer through the
repository. Do not post exploit details publicly before a fix is available.
Include: version, Windows version, steps to reproduce, and impact.

## Security model
- **Vault:** AES-256-GCM, key derived with scrypt (N=32768, r=8, p=1, 32-byte key,
  32-byte random salt, 12-byte random IV, fresh on every save). GCM authentication
  tag is verified on unlock; a wrong password or any file tampering fails cleanly.
  KDF parameters read from the file are sanity-bounded so a hostile vault file
  cannot exhaust memory. Plaintext secrets are never written to disk or logged.
- **Tor mode:** all tab sessions (normal + ghost) are pointed at a SOCKS5 proxy the
  moment Tor mode is enabled, before bootstrap finishes — fail-closed by design.
  The managed Tor engine runs with cookie-authenticated control port on loopback
  only, data directory inside the user's profile, `AvoidDiskWrites` enabled.
  The bundled engine is the official Tor Expert Bundle from dist.torproject.org,
  pinned by SHA-256 in `scripts/download-tor.ps1`.
- **Renderer/guest isolation:** `contextIsolation: true`, `sandbox: true`,
  `nodeIntegration: false` for the UI and enforced on every guest webview at attach
  time (preload stripped, unknown partitions forced to the in-memory ghost session).
  Strict CSP on app pages. Only http/https/about navigation is allowed; external
  protocols are blocked. Window-open requests become new tabs, never popups with
  Node access.
- **Permissions:** default-deny with a per-site, per-run allow prompt
  (camera, microphone, location, notifications, etc.).
- **TLS:** certificate errors always block the connection. There is deliberately
  no user bypass.
- **Privacy defaults:** tracker blocking on, third-party cookies blocked,
  HTTPS-Only upgrades on, DNT + Sec-GPC headers on, cross-site referrer trimming
  on, WebRTC non-proxied UDP disabled (startup policy).

- **Library store (v2):** history, bookmarks, sidebar notes, session snapshot and
  download records live in `library.json` in the user profile as plain JSON (the
  same trade-off as Chrome's History/Bookmarks files). Passwords and secure notes
  never go there — they stay in the encrypted vault. Ghost mode writes nothing to
  the library; Panic clears history/session/download records; Wipe deletes it.
- **IPC (v2):** settings writes are whitelisted and type-checked in the main
  process; page screenshot/PDF/print only act on guest webview contents; the only
  external URL the app will open in the system browser is this project's GitHub
  release page (update check). Update checks never download or install code.

## Known limits (honest list)
- VeilCrypt is Chromium-based and is **not** a replacement for Tor Browser's
  anti-fingerprinting hardening. It does not claim stronger anonymity than Tor.
- While the vault is unlocked, its contents exist in process memory. Malware
  running as your Windows user can read memory, keylog the master password, or
  screenshot pages — no browser can defend against a compromised OS.
- Tracker blocking is domain-list based; first-party tracking and CNAME-cloaked
  trackers can still get through. Fingerprint noise is experimental and partial.
- Builds are currently unsigned; verify downloads by SHA-256 when provided.
- VeilCrypt routes only its own tabs through Tor. It is not a system-wide VPN/Tor
  gateway, and files you download and open can phone home outside the browser.

## Supported versions
The latest release on the `main` branch is supported. Older versions should be
upgraded, especially for Electron/Chromium and Tor engine updates.
