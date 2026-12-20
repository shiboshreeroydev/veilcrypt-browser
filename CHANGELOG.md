# Changelog — VeilCrypt Browser

## v2.0.0 Professional — 2026-12-20
Chrome-class professional upgrade. Original VeilCrypt branding kept; Tor
fail-closed routing, Ghost mode, encrypted vault, tracker blocking and Panic
all preserved from v1.

- Professional UI: polished tab strip (favicons, loading state, pinned tabs,
  duplicate, close others/right, reopen closed tab Ctrl+Shift+T, drag reorder,
  tab search Ctrl+Shift+A, tab context menu), bookmarks bar, light/dark/system
  themes, richer new-tab page (shortcuts + recent + bookmarks).
- Omnibox: URL/search detection, live suggestions from history + bookmarks,
  search engines DuckDuckGo (default) / Google / Bing / Brave / Startpage,
  site-information indicator + panel (HTTPS/HTTP/.onion, permissions, Tor state).
- Library: history manager (search/delete/clear), bookmarks manager
  (folders/tags/edit/search, import/export Netscape HTML + JSON), downloads
  manager (progress, pause/resume/cancel, open file/folder, clear, ask-where).
- Power tools: command palette (Ctrl+K), split view (two panes), sidebar notes
  (auto-save), page screenshot (PNG), save as PDF, print, find-in-page, zoom,
  reader view with local extractive summary (no AI/API key), copy page link,
  full keyboard shortcuts including inside web pages.
- Privacy/power: per-site Shield panel (blocked count + domains), HTTPS upgrade
  toggle, clear-browsing-data dialog (cache/cookies/history/downloads),
  permission ask/always-deny modes + reset, Do Not Track + GPC (kept),
  memory saver tab suspender, session restore + crash-recovery prompt,
  persisted settings (theme, engine, homepage, download behaviour, restore,
  memory saver, HTTPS upgrade, tracker blocking, permission mode).
- Update check against GitHub releases (check + open release page only;
  no silent install).
- Security: context isolation + sandbox kept, validated/whitelisted IPC and
  settings, safe external-link handling (GitHub release URL only), certificate
  errors always blocked (favicon/subresource failures no longer cover the UI),
  no plaintext passwords or secret logging.
- Full display: opens maximized filling the display work area by default
  (Settings → "Start maximized (full display)", default ON; off restores the
  exact last window size/position, bounds always remembered for
  un-maximize). F11 / Esc, ⛶ toolbar button, menu and command-palette
  command toggle true fullscreen with live UI state; web-page/video
  fullscreen enters window fullscreen and exits back to the browser UI
  (preserving a prior F11 state). UI stretches 100% at large and small
  sizes; split view, sidebar, bookmarks bar and tab strip resize with it.
- Big pages: fixed guest viewport sizing (Electron `<webview>` needs
  `display:flex`; without it pages rendered as a small strip at the top with
  white space below). Pages now fill 100% of the content area, beside the
  sidebar when open and half each in split view. Default page zoom is
  **125%** (Settings choices 100/110/125/150%), with always-visible toolbar
  − / % / + controls, Ctrl+Plus/Minus/0, Ctrl+mouse-wheel, and per-site zoom
  remembered. Fullscreen permission no longer prompts (video fullscreen
  works and exits back to the browser UI).
- Real icons: professional inline SVG icon set (original paths, currentColor,
  consistent 18-20px stroke, hover/active states, tooltips + aria-labels) for
  toolbar, tabs, menus, command palette, new-tab cards and vault sections —
  emoji UI icons removed everywhere. App icon verified multi-size
  (16/24/32/48/64/128/256 in icon.ico, 1024px icon.png/logo).
- Tests expanded to 41 (omnibox, suggestions, command filter, suspender,
  bookmark import/export, extractive summary, library store, vault, blocklist,
  full-display window-state/settings and page-zoom logic).
- Honest limits unchanged: Electron/Chromium-based, unsigned Windows build
  (SmartScreen may warn), Tor routing is not stronger anonymity than Tor Browser.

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
