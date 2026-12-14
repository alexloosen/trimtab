@echo off
setlocal
cd /d "%~dp0"
echo Trimtab server
echo On a workstation, use the server's link in a browser. Run this file only on the server.
where.exe node.exe >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 24 or newer on the server, then reopen this file.
  pause
  exit /b 1
)
node start.ts
if errorlevel 1 pause
