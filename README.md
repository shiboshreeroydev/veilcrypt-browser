<p align="center">
  <img src="assets/logo.png" alt="VeilCrypt Browser logo" width="160">
</p>

<h1 align="center">VeilCrypt Browser</h1>

<p align="center"><strong>Professional. Powerful. Private.</strong></p>

<p align="center">
  A Chrome-class professional browser for Windows — polished tabs, omnibox with
  suggestions, bookmarks/history/downloads library, command palette, split view,
  reader with local summary — plus one-click Tor routing (fail-closed) and an
  AES-256-GCM encrypted vault. Chromium-based (Electron), original branding.
</p>

Built by **Shiboshree Roy**, Qodora Software Solution Service Ltd. (Banani, Dhaka, Bangladesh).

**Current version: v2.0.0 Professional**

---

## ⚠️ Honest security statement — read first

VeilCrypt is a **Chromium-based browser with Tor routing and an encrypted vault**.
It is **not** the Tor Browser, and it does **not** claim stronger anonymity than Tor.
It is not affiliated with Google Chrome; no Chrome branding or assets are used.

- **Tor mode** routes all tab traffic through the Tor network (SOCKS5, remote DNS),
  so websites see a Tor exit-node IP instead of yours, and `.onion` sites work.
  If Tor cannot connect, pages are **blocked** (fail-closed) — they never silently
  load directly and leak your real IP.
- Tor Browser has extra anti-fingerprinting hardening that a Chromium-based browser
  cannot fully copy. For the highest-risk anonymity needs, use the official Tor Browser.
- No browser makes you 100% anonymous. Logging into your own accounts, opening
  downloaded files, or posting identifying details can still reveal you.
- The **vault** is encrypted with AES-256-GCM and a scrypt-derived key. If you forget
  the master password, nobody can recover it — not even us.
- History, bookmarks and sidebar notes are stored locally in your profile (like
  Chrome's History/Bookmarks). Passwords and secure notes belong in the vault.
- There are no "unbreakable" or "military-grade" claims here. The code is open; read it.

## Features (v2.0.0 Professional)

### Professional browsing (real Chromium engine)
- **Tabs:** favicons, loading spinner, pinned tabs, duplicate, close others/right,
  reopen closed tab (`Ctrl+Shift+T`), drag to reorder, middle-click close,
  tab search (`Ctrl+Shift+A`), right-click tab menu
- **Omnibox:** URL/search detection, live suggestions from history + bookmarks,
  search-engine choice (**DuckDuckGo default, Google, Bing, Brave, Startpage**),
  site-information indicator (HTTPS / HTTP / .onion / localhost), zoom badge
- **New-tab page:** search, live privacy status cards, shortcuts, recent history
  and bookmarks
- **Bookmarks bar** (`Ctrl+B`) with folders; **bookmarks manager** with
  add/edit/delete, folders, tags, search, and **import/export** (Chrome/Firefox
  Netscape HTML + JSON)
- **History** manager: search, delete one, clear all
- **Downloads** manager: progress, **pause / resume / cancel**, open file/folder,
  remove, clear finished, optional "ask where to save each file"
- **Full display:** opens **maximized filling the full display** work area by
  default (like Chrome maximized, no small-window flash); **F11** (or the ⛶
  toolbar button, menu, or command palette) toggles true fullscreen, **Esc**
  exits, and web-page/video fullscreen works and returns to the browser UI.
  Settings → *Start maximized (full display)* (default ON); turn it off to
  restore the exact last window size/position instead. Last bounds are
  remembered either way for un-maximize. Web pages fill 100% of the content
  area (beside the sidebar when open, half each in split view).
- **Big page zoom:** pages open at **125% by default** so websites look big,
  not small. Toolbar **− / 125% / +** controls, `Ctrl+Plus` / `Ctrl+Minus` /
  `Ctrl+0`, and `Ctrl+mouse-wheel` on the page. **Per-site zoom is
  remembered**; Settings → *Default page zoom* offers 100/110/125/150%.
- **Real SVG icons:** professional inline icon set (original paths, consistent
  stroke style) across toolbar, tabs, menus, command palette and new-tab
  cards — no emoji UI icons. Site favicons show in tabs with a globe fallback.
- **Themes:** dark / light / system
- **Session restore** on launch + **crash recovery prompt**; **memory saver**
  suspends inactive tabs (pinned/playing/split tabs exempt)

### Power tools
- **Command palette** (`Ctrl+K`): every action, open tab and bookmark, fuzzy search
- **Split view:** two panes side by side, click the other tab to swap
- **Sidebar notes:** auto-saving quick notes (secure notes stay in the vault)
- **Reader & local summary:** clean article text + extractive summary computed
  on your PC — no AI model, no API key, nothing leaves the machine
- **Screenshot page (PNG), save as PDF, print**, find-in-page, zoom controls,
  copy/share page link, full keyboard shortcuts (also inside web pages)

### 🧅 Tor mode
- One-click toggle routes **all** tabs through Tor SOCKS5 with remote DNS; `.onion` supported
- Live status pill: Off / Connecting % / Connected / Failed
- **Fail-closed kill-switch:** proxy is set the moment Tor mode turns on, so if Tor is
  unreachable pages error out instead of going direct
- **Check Tor** and **New Identity** (data clear + `SIGNAL NEWNYM` on the managed engine)
- Bundled official **Tor Expert Bundle** (see below); external Tor auto-detection
  (Tor Browser / system tor on 127.0.0.1:9050 or 9150)

### 👻 Ghost (private) mode
- Separate in-memory session: no history/bookmark/note writes, cookies and cache
  wiped when you exit ghost mode, visually distinct purple UI with a GHOST badge

### 🔐 Encrypted vault (AES-256-GCM + scrypt)
- Master password create / unlock / lock, change password, auto-lock timer
- Saved **passwords** (with a strong generator) and **secure notes**; bookmarks and
  history are mirrored into the vault while it is unlocked
- Fresh random salt + IV on every save, GCM auth tag verified (wrong password or
  tampering fails cleanly); plaintext secrets are never written to disk or logged

### 🛡 Shield & privacy
- **Per-site shield panel:** trackers blocked on the current site, blocked-domain list
- Built-in ad/tracker blocklist + one-click **EasyList** fetch/update
- Third-party cookie blocking, Do-Not-Track + Global Privacy Control headers
- Cross-site referrer trimming, **HTTPS upgrade** (except `.onion`/localhost)
- **Clear browsing data** dialog (cache / cookies / history / download records)
- Site permissions (camera, microphone, location, notifications…): ask with
  default-deny, or always-deny mode; reset allowed permissions anytime
- WebRTC leak protection policy, user-agent presets, experimental fingerprint noise
- **Update check** against GitHub releases — check + open release page only,
  never a silent install

### 🚨 Panic & wipe
- **Panic** (`Ctrl+Shift+P`): closes all tabs, clears cookies/cache/history/session,
  locks the vault, shows a clean new tab
- **Wipe everything** in Settings (type `WIPE`): deletes vault + library + all data

### Hardening
- `contextIsolation`, `sandbox`, no Node integration anywhere (including guest pages),
  validated IPC with settings whitelisting
- Strict CSP on app pages, navigation guards (http/https only; external protocols blocked)
- Certificate errors always block the connection — no silent bypass, no "proceed anyway"
- Single-instance lock

## Windows: install & run

### Option A — Portable / installer (easiest)
Download `VeilCrypt-Browser-2.0.0-portable.exe` (no install, just double-click) or the
NSIS installer from the GitHub release. The official Tor engine is bundled
inside, so Tor mode works out of the box.

> The build is **not code-signed yet**, so Windows SmartScreen may warn on first run.
> Click **More info → Run anyway** only if you got the file from the official release
> and its SHA-256 matches `SHA256SUMS.txt`.

### Option B — Run from source
Requirements: [Node.js LTS](https://nodejs.org) on Windows.

```bat
run-dev.bat
```
This installs dependencies, downloads the official Tor Expert Bundle (SHA-256 verified),
and starts the browser.

### Option C — Build the installer yourself
```bat
build-windows.bat
```
Checks Node, installs dependencies (`npm ci`), fetches Tor if missing, runs the unit
tests, then builds the NSIS installer + portable exe into `dist\` with electron-builder.

Manual equivalents:
```bash
npm install
npm test          # unit tests (vault, omnibox, library store, palette, suspender, …)
npm start         # run in dev
npm run pack:win  # portable exe only
npm run dist:win  # NSIS installer + portable exe
```

## First-run guide
1. Double-click the portable exe (or run `run-dev.bat`).
2. Press **Ctrl+K** to see every power command.
3. Click 🔐 and **create your vault** with a strong master password. Write it down
   somewhere safe; it cannot be recovered.
4. Click **🧅 Tor: Off** to turn Tor on. Wait until it shows **Tor: On** (bootstrap %).
5. Open the **Check Tor** shortcut — it should say you are using Tor.
6. Try a `.onion` address, Ghost mode (👻), split view (◫), full display (⛶ / F11) and the Panic button (⚠).

## Keyboard shortcuts
| Shortcut | Action |
|---|---|
| Ctrl+T / Ctrl+W | New tab / close tab |
| Ctrl+Shift+T | Reopen closed tab |
| Ctrl+K | Command palette |
| Ctrl+Shift+A | Search tabs |
| Ctrl+L | Focus address bar |
| Ctrl+D | Bookmark / unbookmark page |
| Ctrl+H / Ctrl+J | History / downloads |
| Ctrl+B | Bookmarks bar on/off |
| Ctrl+F | Find in page |
| Ctrl+P / Ctrl+S | Print / save as PDF |
| Ctrl+R / F5 | Reload |
| Alt+← / Alt+→ | Back / forward |
| Ctrl+Tab / Ctrl+1–9 | Switch tabs |
| Ctrl+ + / − / 0 | Page zoom in / out / reset to default (125%) |
| Ctrl+mouse-wheel | Page zoom in / out |
| Ctrl+Shift+N | Ghost (private) mode |
| Ctrl+Shift+P | **Panic** — close all, clear data, lock vault |
| F11 / Esc | Full display (fullscreen) on / off |

## Tor engine & verification
The bundled Tor engine is the **official Tor Expert Bundle 16.0.4 for Windows x86_64**
from `dist.torproject.org`, SHA-256
`a604c095282582fb7a466a47c945715f0ea148cbe8bbfe71a070970c702dbbd9`,
verified against the official `sha256sums-signed-build.txt`.
`scripts/download-tor.ps1` re-downloads it from the official source only and refuses
to use it if the hash does not match. Tor is free software by The Tor Project
(BSD-3-Clause); its license texts ship inside the bundle (`vendor/tor-win/docs/`).
VeilCrypt is not affiliated with or endorsed by The Tor Project, Google, or Mozilla.

## Security model & limits
- **At rest:** vault file (`%APPDATA%\VeilCrypt Browser\vault.json`) contains only
  ciphertext. Library file (`library.json`) holds history/bookmarks/notes/session
  in plain JSON like Chrome — use Ghost mode or Panic when that matters, and keep
  secrets in the vault. Settings JSON contains no secrets. No secrets are logged.
- **In memory:** while unlocked, vault contents and the master password live in the
  app's memory. Lock the vault (or use Panic) when stepping away; auto-lock helps.
- **Network (Tor off):** normal direct Chromium browsing with tracker blocking and
  HTTPS upgrades. Your ISP and websites see your real IP — that is what Tor mode is for.
- **Network (Tor on):** all tab traffic via Tor SOCKS5. Downloads also go through the
  same session proxy. External apps are not routed — VeilCrypt is a browser, not a VPN.
- **Fingerprinting:** Chromium exposes more fingerprint surface than Tor Browser.
  The experimental noise toggle reduces some signals only.
- See [SECURITY.md](SECURITY.md) for reporting and the full model.

## Roadmap
- Code signing for Windows builds
- Bridge / pluggable-transport configuration UI (lyrebird is already in the bundle)
- Stronger fingerprint resistance research
- Tab groups, vertical tabs

## License
VeilCrypt Browser code: **MIT** (see [LICENSE](LICENSE)).
Electron/Chromium: BSD-style licenses. Tor: BSD-3-Clause (The Tor Project).
The VeilCrypt name and logo are original artwork for this project; no Chrome or Tor
trademark assets are used.
