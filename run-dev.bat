@echo off
title VeilCrypt Browser - dev run
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Install Node.js LTS from https://nodejs.org then run this again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing dependencies first time...
  call npm install
  if errorlevel 1 ( echo [ERROR] npm install failed. & pause & exit /b 1 )
)
if not exist vendor\tor-win\tor\tor.exe (
  echo Downloading official Tor Expert Bundle for Tor mode...
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\download-tor.ps1
)
call npm start
pause
