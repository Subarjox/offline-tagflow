@echo off
setlocal enabledelayedexpansion

set "TARGET_PID=%~1"
set "APP_PORT=%~2"
if "%APP_PORT%"=="" set "APP_PORT=3000"
set "APP_MODE=%~3"
if "%APP_MODE%"=="" set "APP_MODE=dev"

cd /d "%~dp0.."
if not exist "storage\" mkdir "storage"
set "LOG_FILE=storage\self-update.log"

echo ===================================================================== > "%LOG_FILE%"
echo   Offline-Tagflow Auto Update - %DATE% %TIME% >> "%LOG_FILE%"
echo   PID=%TARGET_PID% PORT=%APP_PORT% MODE=%APP_MODE% >> "%LOG_FILE%"
echo ===================================================================== >> "%LOG_FILE%"

echo =====================================================================
echo   Offline-Tagflow — Auto Updater (GitHub Subarjox/offline-tagflow)
echo =====================================================================
echo.
echo [1/5] Menunggu respons HTTP selesai dikirim ke browser...
ping -n 3 127.0.0.1 >nul

echo [2/5] Menghentikan server Next.js (PID %TARGET_PID%, Port %APP_PORT%)...
if not "%TARGET_PID%"=="" (
    powershell -NoProfile -Command "try { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + %TARGET_PID%) -ErrorAction SilentlyContinue; if ($p -and $p.ParentProcessId) { $pp = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $p.ParentProcessId) -ErrorAction SilentlyContinue; if ($pp -and $pp.Name -ieq 'node.exe') { taskkill /PID $pp.ProcessId /T /F 2>$null | Out-Null } } } catch {}" >nul 2>nul
    taskkill /PID %TARGET_PID% /T /F >nul 2>nul
)
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort %APP_PORT% -State Listen -ErrorAction SilentlyContinue | ForEach-Object { taskkill /PID $_.OwningProcess /T /F 2>$null }" >nul 2>nul
ping -n 3 127.0.0.1 >nul

echo [3/5] Membersihkan cache dev Next.js (.next\dev)...
if exist ".next\dev" (
    rmdir /s /q ".next\dev" >nul 2>nul
)

set "OLD_LOCK_HASH="
for /f "usebackq delims=" %%H in (`powershell -NoProfile -Command "if(Test-Path 'package-lock.json'){ (Get-FileHash 'package-lock.json' -Algorithm SHA256).Hash }"`) do set "OLD_LOCK_HASH=%%H"

echo [4/5] Mengambil update terbaru dari origin/main...
where git >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Git tidak ditemukan di PATH! Silakan install Git for Windows.
    echo [ERROR] Git not found in PATH >> "%LOG_FILE%"
    ping -n 6 127.0.0.1 >nul
    goto :restart
)

if exist ".git\" (
    git -c safe.directory=* remote get-url origin >nul 2>nul
    if errorlevel 1 (
        git -c safe.directory=* remote add origin https://github.com/Subarjox/offline-tagflow.git
    )
    :: Restore Next.js auto-generated tracked files if modified by next dev
    git -c safe.directory=* checkout -- AGENTS.md next-env.d.ts >nul 2>nul
    git -c safe.directory=* pull --ff-only origin main >> "%LOG_FILE%" 2>&1
    if errorlevel 1 (
        echo.
        echo [ERROR] git pull gagal! Cek detail di %LOG_FILE%.
        echo         Aplikasi akan dinyalakan kembali tanpa perubahan baru dalam 5 detik.
        echo.
        type "%LOG_FILE%"
        ping -n 6 127.0.0.1 >nul
        goto :restart
    )
) else (
    echo       Folder belum berstatus Git (hasil ekstrak ZIP). Menyambungkan ke repo...
    git -c safe.directory=* init
    git -c safe.directory=* remote add origin https://github.com/Subarjox/offline-tagflow.git
    git -c safe.directory=* fetch origin main >> "%LOG_FILE%" 2>&1
    if errorlevel 1 (
        echo [ERROR] Gagal mengunduh dari GitHub! Cek detail di %LOG_FILE%.
        type "%LOG_FILE%"
        ping -n 6 127.0.0.1 >nul
        goto :restart
    )
    git -c safe.directory=* branch -M main
    git -c safe.directory=* reset --hard origin/main >> "%LOG_FILE%" 2>&1
    git -c safe.directory=* branch --set-upstream-to=origin/main main >nul 2>nul
)

set "NEW_LOCK_HASH="
for /f "usebackq delims=" %%H in (`powershell -NoProfile -Command "if(Test-Path 'package-lock.json'){ (Get-FileHash 'package-lock.json' -Algorithm SHA256).Hash }"`) do set "NEW_LOCK_HASH=%%H"

if not "%OLD_LOCK_HASH%"=="%NEW_LOCK_HASH%" (
    echo       package-lock.json berubah — menjalankan npm install...
    call npm.cmd install >> "%LOG_FILE%" 2>&1
) else if not exist "node_modules\" (
    echo       node_modules tidak ditemukan — menjalankan npm install...
    call npm.cmd install >> "%LOG_FILE%" 2>&1
)

:restart
echo.
echo [5/5] Menyalakan kembali server Next.js (%APP_MODE%) di port %APP_PORT%...
echo [5/5] Restarting Next.js (%APP_MODE%) on port %APP_PORT% >> "%LOG_FILE%"
if /i "%APP_MODE%"=="start" (
    call npm.cmd run build
    call npm.cmd run start
) else (
    call npm.cmd run dev
)
