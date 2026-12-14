@echo off
setlocal
cd /d "%~dp0"
node start.ts --configure
pause
