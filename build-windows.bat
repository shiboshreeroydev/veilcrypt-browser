@echo off
setlocal
title VeilCrypt Browser - Windows build
cd /d "%~dp0"
echo ============================================
echo  VeilCrypt Browser - building for Windows
echo ============================================
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Install Node.js LTS from https://nodejs.org then run this again.
  pause
  exit /b 1
)
where npm >nul 2>nul
if errorlevel 1 (
  echo [ERROR] npm not found. Reinstall Node.js LTS from https://nodejs.org
  pause
  exit /b 1
)
node --version
if exist package-lock.json (
  echo Installing dependencies with npm ci...
  call npm ci
) else (
  echo Installing dependencies with npm install...
  call npm install
)
if errorlevel 1 ( echo [ERROR] Dependency install failed. & pause & exit /b 1 )

if not exist vendor\tor-win\tor\tor.exe (
  echo Bundled Tor engine not found - downloading official Tor Expert Bundle...
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\download-tor.ps1
  if errorlevel 1 echo [WARN] Tor download failed. The app will still build; Tor mode will need Tor Browser running or a later download.
)

echo Running unit tests...
call npm test
if errorlevel 1 ( echo [ERROR] Tests failed. Build stopped. & pause & exit /b 1 )

echo Building NSIS installer + portable exe...
call npm run dist:win
if errorlevel 1 ( echo [ERROR] electron-builder failed. & pause & exit /b 1 )

echo.
echo Done. Output is in the dist folder:
dir /b dist\*.exe
pause
