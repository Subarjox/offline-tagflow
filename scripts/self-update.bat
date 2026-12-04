@echo off
setlocal enabledelayedexpansion

set "TARGET_PID=%~1"
set "APP_PORT=%~2"
if "%APP_PORT%"=="" set "APP_PORT=3000"
set "APP_MODE=%~3"
if "%APP_MODE%"=="" set "APP_MODE=dev"

cd /d "%~dp0.."

echo =====================================================================
echo   Offline-Tagflow — Auto Updater (GitHub Subarjox/offline-tagflow)
echo =====================================================================
echo.
echo [1/5] Menunggu respons HTTP selesai dikirim ke browser...
timeout /t 2 /nobreak >nul

echo [2/5] Menghentikan server Next.js (PID %TARGET_PID%, Port %APP_PORT%)...
if not "%TARGET_PID%"=="" (
    taskkill /PID %TARGET_PID% /T /F >nul 2>nul
)
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort %APP_PORT% -State Listen -ErrorAction SilentlyContinue | ForEach-Object { taskkill /PID $_.OwningProcess /T /F 2>$null }" >nul 2>nul
timeout /t 2 /nobreak >nul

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
    pause
    goto :restart
)

if exist ".git\" (
    git remote get-url origin >nul 2>nul
    if errorlevel 1 (
        git remote add origin https://github.com/Subarjox/offline-tagflow.git
    )
    git pull --ff-only origin main
    if errorlevel 1 (
        echo.
        echo [ERROR] git pull gagal! Kemungkinan ada perubahan lokal yang bentrok.
        echo         Aplikasi akan dinyalakan kembali tanpa perubahan baru.
        echo.
        pause
        goto :restart
    )
) else (
    echo       Folder belum berstatus Git (hasil ekstrak ZIP). Menyambungkan ke repo...
    git init
    git remote add origin https://github.com/Subarjox/offline-tagflow.git
    git fetch origin main
    if errorlevel 1 (
        echo [ERROR] Gagal mengunduh dari GitHub!
        pause
        goto :restart
    )
    git branch -M main
    git reset --hard origin/main
    git branch --set-upstream-to=origin/main main
)

set "NEW_LOCK_HASH="
for /f "usebackq delims=" %%H in (`powershell -NoProfile -Command "if(Test-Path 'package-lock.json'){ (Get-FileHash 'package-lock.json' -Algorithm SHA256).Hash }"`) do set "NEW_LOCK_HASH=%%H"

if not "%OLD_LOCK_HASH%"=="%NEW_LOCK_HASH%" (
    echo       package-lock.json berubah — menjalankan npm install...
    call npm.cmd install
) else if not exist "node_modules\" (
    echo       node_modules tidak ditemukan — menjalankan npm install...
    call npm.cmd install
)

:restart
echo.
echo [5/5] Menyalakan kembali server Next.js (%APP_MODE%) di port %APP_PORT%...
if /i "%APP_MODE%"=="start" (
    call npm.cmd run build
    call npm.cmd run start
) else (
    call npm.cmd run dev
)
