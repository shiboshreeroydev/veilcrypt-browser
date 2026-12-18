# Changelog — VeilCrypt Browser

## v1.0.0 — 2026-12-19
First release. Hard-encrypted. Tor-ready. Tracker-proof.

- Real Chromium (Electron) browsing: tabs, omnibox with private search fallback
  (DuckDuckGo/Brave/Startpage), find-in-page, zoom, downloads, context menu,
  new-tab page with live privacy status cards.
- Tor mode: one-click SOCKS5 routing for all tabs with remote DNS and `.onion`
  support, live bootstrap status, fail-closed kill-switch, Check Tor, and
  New Identity (data clear + `SIGNAL NEWNYM` on the managed engine).
  Bundled official Tor Expert Bundle 16.0.4 (Windows x86_64), SHA-256 verified
  against the official signed-build sums; external Tor auto-detection (9050/9150)
  and a pinned-hash `scripts/download-tor.ps1` as fallback.
- Ghost (private) mode: in-memory session, no history/bookmark writes, wiped on exit.
- Encrypted vault: AES-256-GCM + scrypt (fresh salt/IV per save, auth-tag verified),
  master password, auto-lock, bookmarks, history, saved passwords with generator,
  secure notes. History stored only while unlocked; never in ghost mode.
- Tracker protection: built-in blocklist + live counter, one-click EasyList update,
  third-party cookie blocking, DNT + Sec-GPC, referrer trimming, HTTPS-Only mode,
  WebRTC leak policy, user-agent presets, experimental fingerprint noise.
- Panic button (`Ctrl+Shift+P`) and type-to-confirm Wipe Everything.
- Hardening: context isolation, sandbox, no Node in guests, strict CSP, navigation
  guards, default-deny permissions with per-site prompt, certificate errors always
  blocked, single-instance lock.
- Original VeilCrypt logo (SVG + 1024px PNG + multi-size ICO), Windows NSIS +
  portable packaging via electron-builder, `build-windows.bat` / `run-dev.bat`.
- Unit tests: vault crypto round-trip / wrong-password / tamper detection, URL
  normalization, blocklist matcher, EasyList parser, Tor bootstrap parser,
  password generator.
