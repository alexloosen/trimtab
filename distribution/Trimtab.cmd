@echo off
setlocal
cd /d "%~dp0"
node start.ts
if errorlevel 1 pause
