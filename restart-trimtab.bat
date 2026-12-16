@echo off
setlocal enabledelayedexpansion

title Trimtab
cd /d "%~dp0"

if /i "%~1"=="--check" (
  node distribution\restart-service.ts --check
  exit /b !errorlevel!
)

rem Read PORT from .env if configured (default: 4100).
set "TRIMTAB_PORT=4100"
if exist ".env" (
  for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do (
    if /i "%%A"=="PORT" (
      set "TRIMTAB_PORT=%%~B"
      set "TRIMTAB_PORT=!TRIMTAB_PORT: =!"
    )
  )
)

echo.
echo ============================================================
echo   Restarting Trimtab (http://127.0.0.1:%TRIMTAB_PORT%)
echo ============================================================
echo.

rem Only a confirmed missing service (1060) permits the local process fallback.
set "HAS_SERVICE=1"
"%SystemRoot%\System32\sc.exe" query trimtab >nul 2>nul
if "%errorlevel%"=="1060" (
  set "HAS_SERVICE=0"
) else (
  node distribution\restart-service.ts --check
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

rem 1. Make sure Postgres is running (if Docker is available).
where docker >nul 2>nul
if %errorlevel%==0 (
  echo [1/4] Ensuring Postgres container is running...
  docker compose up -d --wait postgres
  if errorlevel 1 (
    echo.
    echo [WARN] Could not start Postgres via Docker Compose. Continuing anyway...
    echo.
  )
) else (
  echo [1/4] Docker not found on PATH; assuming Postgres is already running.
)

rem 2. Rebuild the web console so all UI changes are active.
echo [2/4] Building console...
call npm.cmd run build
if errorlevel 1 (
  echo.
  echo [ERROR] Console build failed. Trimtab was not restarted.
  pause
  exit /b 1
)

rem Check again after building, immediately before stopping a running service.
if "%HAS_SERVICE%"=="1" (
  node distribution\restart-service.ts --restart
  if errorlevel 1 (
    pause
    exit /b 1
  )
  echo.
  echo Trimtab service restarted: http://127.0.0.1:%TRIMTAB_PORT%
  pause
  exit /b 0
)

rem 3b. Otherwise stop any running local Trimtab process (supervisor, server, or port listener).
echo [3/4] Stopping any running Trimtab server on port %TRIMTAB_PORT%...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$port = [int]'%TRIMTAB_PORT%';" ^
  "$pids = New-Object System.Collections.Generic.HashSet[int];" ^
  "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'apps[/\\]server[/\\]src[/\\](main|server)\.ts' } | ForEach-Object { [void]$pids.Add([int]$_.ProcessId) };" ^
  "Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | ForEach-Object { [void]$pids.Add([int]$_.OwningProcess) };" ^
  "foreach ($id in $pids) { if ($id -gt 0) { Write-Host \"  Stopping PID $id\"; Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } }"

timeout /t 1 /nobreak >nul

rem 4. Start Trimtab (auto-migrates Postgres, serves API + built console).
echo [4/4] Starting Trimtab...
echo.
echo Open http://127.0.0.1:%TRIMTAB_PORT% in your browser. Press Ctrl+C to stop.
echo.
call npm.cmd start
if errorlevel 1 (
  echo.
  echo [ERROR] Trimtab exited with an error.
  pause
  exit /b 1
)
