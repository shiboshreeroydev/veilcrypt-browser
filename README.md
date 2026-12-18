<p align="center">
  <img src="assets/logo.png" alt="VeilCrypt Browser logo" width="160">
</p>

<h1 align="center">VeilCrypt Browser</h1>

<p align="center"><strong>Hard-encrypted. Tor-ready. Tracker-proof.</strong></p>

<p align="center">
  A Windows privacy browser: Chromium-based (Electron) browsing, one-click Tor routing
  with fail-closed protection, and an AES-256-GCM encrypted vault for your bookmarks,
  history, passwords and secure notes.
</p>

Built by **Shiboshree Roy**, Qodora Software Solution Service Ltd. (Banani, Dhaka, Bangladesh).

---

## ⚠️ Honest security statement — read first

VeilCrypt is a **Chromium-based browser with Tor routing and an encrypted vault**.
It is **not** the Tor Browser, and it does **not** claim stronger anonymity than Tor.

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
- There are no "unbreakable" or "military-grade" claims here. The code is open; read it.

## Features

### Browsing (real Chromium engine)
- Tabs: new / close / switch, middle-click close, `Ctrl+T`, `Ctrl+W`, `Ctrl+Tab`
- Back / forward / reload / stop, home button, loading indicator
- Address bar with smart URL detection and private search fallback
  (DuckDuckGo default; Brave / Startpage selectable)
- Page title + favicon in tabs, find-in-page (`Ctrl+F`), zoom controls
- Downloads list with progress, open file / open folder
- Right-click: open link in new tab, copy link
- New-tab page with logo, search, live privacy status cards and shortcuts

### 🧅 Tor mode (headline feature)
- One-click toggle routes **all** tabs through Tor SOCKS5 with remote DNS; `.onion` supported
- Live status pill: Off / Connecting % / Connected / Failed
- **Fail-closed kill-switch:** proxy is set the moment Tor mode turns on, so if Tor is
  unreachable pages error out instead of going direct
- **Check Tor** opens check.torproject.org; **New Identity** clears browser data and
  sends `SIGNAL NEWNYM` to our managed Tor for fresh circuits
- Bundled official **Tor Expert Bundle** (see below) — the app launches `tor.exe` itself
  on private ports (SOCKS 9150, Control 9151, cookie auth, data in your user profile)
  and shows bootstrap progress. If no bundled engine is present, it auto-detects an
  external Tor (Tor Browser / system tor) on 127.0.0.1:9050 or 9150

### 👻 Ghost (private) mode
- Separate in-memory session: no history/bookmark writes, cookies and cache wiped
  when you exit ghost mode, visually distinct purple UI with a GHOST badge

### 🔐 Encrypted vault (AES-256-GCM + scrypt)
- Master password create / unlock / lock, change password, auto-lock timer
- Stores **bookmarks, browsing history, saved passwords** (with a strong password
  generator) and **secure notes** — all encrypted at rest, fresh random salt + IV on
  every save, GCM auth tag verified (wrong password or tampering fails cleanly)
- History is recorded **only** while the vault is unlocked and history is enabled;
  otherwise it is not persisted at all. Never recorded in ghost mode

### 🛡 Tracker & privacy protection
- Built-in curated ad/tracker blocklist (150+ domains) with a live blocked counter
- One-click **EasyList** fetch/update (parsed + cached; failure keeps the old list)
- Third-party cookie blocking, Do-Not-Track + Global Privacy Control headers
- Cross-site referrer trimming, HTTPS-Only upgrade mode (except `.onion`/localhost)
- WebRTC leak protection policy (strong default: disable non-proxied UDP; restart to change)
- User-agent presets (default / generic Windows Chrome / Firefox)
- Experimental fingerprint-noise toggle (canvas jitter + coarse CPU/RAM values —
  honest limits documented in Settings)

### 🚨 Panic & wipe
- **Panic button** (`Ctrl+Shift+P`): instantly closes all tabs, clears
  cookies/cache/storage, locks the vault, shows a clean new tab
- **Wipe everything** in Settings (type `WIPE`): deletes the vault file and all data

### Hardening
- `contextIsolation`, `sandbox`, no Node integration anywhere (including guest pages)
- Strict CSP on app pages, navigation guards (http/https only; external protocols blocked)
- Permission handler default-deny with per-site allow prompt (camera/mic/location/…)
- Certificate errors always block the connection — no silent bypass, no "proceed anyway"
- Single-instance lock

## Windows: install & run

### Option A — Portable / installer (easiest)
Download `VeilCrypt-Browser-1.0.0-portable.exe` (no install, just double-click) or the
NSIS installer from the release / `dist` folder. The official Tor engine is bundled
inside, so Tor mode works out of the box.

> The build is not code-signed yet, so Windows SmartScreen may warn on first run.
> Click **More info → Run anyway** only if you got the file from a source you trust.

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
npm test          # unit tests (vault crypto, URL rules, blocklist, Tor parser, password gen)
npm start         # run in dev
npm run pack:win  # portable exe only
npm run dist:win  # NSIS installer + portable exe
```

## First-run guide
1. Double-click the portable exe (or run `run-dev.bat`).
2. Click 🔐 and **create your vault** with a strong master password (min 8 characters —
   longer is much better). Write it down somewhere safe; it cannot be recovered.
3. Click **🧅 Tor: Off** to turn Tor on. Wait until it shows **Tor: On** (bootstrap %).
4. Open the **Check Tor** shortcut — it should say you are using Tor.
5. Try a `.onion` address, Ghost mode (👻), and the Panic button (⚠) so you know them
   before you need them.

## Keyboard shortcuts
| Shortcut | Action |
|---|---|
| Ctrl+T / Ctrl+W | New tab / close tab |
| Ctrl+L | Focus address bar |
| Ctrl+F | Find in page |
| Ctrl+R / F5 | Reload |
| Alt+← / Alt+→ | Back / forward |
| Ctrl+Tab | Next tab |
| Ctrl+ + / − / 0 | Zoom |
| Ctrl+Shift+P | **Panic** — close all, clear data, lock vault |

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
  ciphertext. Settings JSON contains no secrets. No secrets are logged.
- **In memory:** while unlocked, vault contents and the master password live in the
  app's memory. Lock the vault (or use Panic) when stepping away; auto-lock helps.
- **Network (Tor off):** normal direct Chromium browsing with tracker blocking and
  HTTPS-Only upgrades. Your ISP and websites see your real IP — that is what Tor mode is for.
- **Network (Tor on):** all tab traffic via Tor SOCKS5. Downloads also go through the
  same session proxy. External apps are not routed — VeilCrypt is a browser, not a VPN.
- **Fingerprinting:** Chromium exposes more fingerprint surface than Tor Browser.
  The experimental noise toggle reduces some signals only.
- See [SECURITY.md](SECURITY.md) for reporting and the full model.

## Roadmap
- Code signing for Windows builds
- Per-site permission manager UI and site-data viewer
- Bridge / pluggable-transport configuration UI (lyrebird is already in the bundle)
- Stronger fingerprint resistance research
- Auto-update

## License
VeilCrypt Browser code: **MIT** (see [LICENSE](LICENSE)).
Electron/Chromium: BSD-style licenses. Tor: BSD-3-Clause (The Tor Project).
The VeilCrypt name and logo are original artwork for this project; no Chrome or Tor
trademark assets are used.
