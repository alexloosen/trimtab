@echo off
setlocal
cd /d "%~dp0"
echo Trimtab  -  Share this server on your local network
echo On a desktop PC open Pair Trimtab.exe instead.
where.exe node.exe >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 24 or newer on the server.
  pause
  exit /b 1
)
node share.ts
if errorlevel 1 pause
