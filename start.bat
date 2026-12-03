@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
title Offline-Tagflow Launcher

echo =====================================================================
echo                 OFFLINE-TAGFLOW SYSTEM LAUNCHER
echo =====================================================================
echo.

:: 1. Check Node.js & npm
echo [1/6] Memeriksa instalasi Node.js dan npm...
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js tidak ditemukan!
    echo Silakan install Node.js ^(v20 atau lebih baru^) dari https://nodejs.org/
    echo.
    pause
    exit /b 1
)
where npm.cmd >nul 2>nul
if errorlevel 1 (
    echo [ERROR] npm.cmd tidak ditemukan di PATH!
    echo Silakan reinstall Node.js ^(v20+^).
    echo.
    pause
    exit /b 1
)
for /f "usebackq tokens=*" %%v in (`node -v 2^>nul`) do set "NODE_VER=%%v"
echo       Node.js terdeteksi: %NODE_VER% ^(OK^)
echo.

:: 2. Check .env.local & read PORT / DATABASE_URL host:port
echo [2/6] Memeriksa konfigurasi .env.local...
if not exist ".env.local" (
    if exist ".env.example" (
        copy /y ".env.example" ".env.local" >nul
        echo       .env.local belum ada, disalin otomatis dari .env.example ^(OK^)
        echo       [CATATAN] Pastikan DATABASE_URL dan AUTH_SECRET di .env.local sudah sesuai.
    ) else (
        echo [ERROR] File .env.local dan .env.example tidak ditemukan!
        pause
        exit /b 1
    )
) else (
    echo       File .env.local ditemukan ^(OK^)
)

set "APP_PORT=3000"
set "DB_HOST=localhost"
set "DB_PORT=5433"
for /f "usebackq tokens=1,2,3 delims=|" %%a in (`powershell -NoProfile -Command "$lines = Get-Content '.env.local'; $port='3000'; $h='localhost'; $p='5433'; foreach($l in $lines){ if($l -match '^\s*PORT\s*=\s*(\d+)'){ $port=$matches[1] }; if($l -match '^\s*DATABASE_URL\s*=\s*postgres(?:ql)?://[^@]+@([^:/]+):(\d+)/'){ $h=$matches[1]; $p=$matches[2] } }; Write-Output ($port + '|' + $h + '|' + $p)"`) do (
    set "APP_PORT=%%a"
    set "DB_HOST=%%b"
    set "DB_PORT=%%c"
)
echo       Target Web Port: %APP_PORT% ^| Database: %DB_HOST%:%DB_PORT%
echo.

:: 3. Check Antigravity CLI (agy)
echo [3/6] Memeriksa instalasi Antigravity CLI ^(agy^)...
set "AGY_FOUND=0"
where agy >nul 2>nul
if not errorlevel 1 (
    set "AGY_FOUND=1"
) else (
    if exist "%LOCALAPPDATA%\agy\bin\agy.exe" (
        set "PATH=%LOCALAPPDATA%\agy\bin;%PATH%"
        set "AGY_FOUND=1"
    )
)

if "!AGY_FOUND!"=="0" (
    echo.
    echo =====================================================================
    echo [PERINGATAN] Antigravity CLI ^(agy^) BELUM TERINSTAL di sistem ini!
    echo Offline-Tagflow memerlukan 'agy' untuk proses penalaran dan deteksi.
    echo =====================================================================
    echo.
    echo Pilihan instalasi:
    echo 1. Jalankan perintah instalasi otomatis sekarang
    echo 2. Keluar dan install manual
    echo.
    set /p "INSTALL_CHOICE=Pilih opsi (1/2): "
    if "!INSTALL_CHOICE!"=="1" (
        echo.
        echo Menjalankan instalasi Antigravity CLI via PowerShell...
        powershell -ExecutionPolicy Bypass -Command "irm https://antigravity.google/install.ps1 | iex"
        echo.
        echo Memeriksa kembali setelah instalasi...
        if exist "%LOCALAPPDATA%\agy\bin\agy.exe" (
            set "PATH=%LOCALAPPDATA%\agy\bin;%PATH%"
            set "AGY_FOUND=1"
            echo [OK] Antigravity CLI berhasil diinstal!
        ) else (
            where agy >nul 2>nul
            if not errorlevel 1 (
                set "AGY_FOUND=1"
                echo [OK] Antigravity CLI berhasil diinstal!
            ) else (
                echo [GAGAL] Instalasi otomatis belum selesai. Silakan restart terminal atau install manual.
                pause
                exit /b 1
            )
        )
    ) else (
        echo Silakan kunjungi dokumentasi Antigravity untuk panduan instalasi.
        pause
        exit /b 1
    )
)

set "AGY_VER=unknown"
for /f "usebackq tokens=*" %%v in (`agy --version 2^>nul`) do set "AGY_VER=%%v"
echo       Antigravity CLI terdeteksi: %AGY_VER% ^(OK^)
echo.

:: 4. Check agy OAuth Authentication
echo [4/6] Memeriksa status login OAuth Antigravity CLI...
agy models >nul 2>nul
if errorlevel 1 (
    echo.
    echo [PERHATIAN] Antigravity CLI belum terotentikasi ^(OAuth Login^)!
    echo Membuka sesi login interaktif di jendela baru...
    echo Silakan selesaikan login Akun Google di browser yang terbuka.
    echo.
    start "Antigravity OAuth Login" cmd /c "agy & if errorlevel 1 pause"
    echo Tekan tombol apa saja setelah Anda berhasil login di browser...
    pause >nul
    agy models >nul 2>nul
    if errorlevel 1 (
        echo [ERROR] OAuth Antigravity CLI masih gagal diverifikasi.
        echo Coba jalankan 'agy' dan 'agy models' manual di terminal untuk cek detail error.
        pause
        exit /b 1
    )
)
echo       Status OAuth: Terotentikasi ^(OK^)
echo.

:: 5. Check PostgreSQL / Docker DB Availability
echo [5/6] Memeriksa koneksi Database PostgreSQL ^(%DB_HOST%:%DB_PORT%^)...
powershell -NoProfile -Command "$c = New-Object System.Net.Sockets.TcpClient; try { $ar = $c.BeginConnect('%DB_HOST%', %DB_PORT%, $null, $null); if($ar.AsyncWaitHandle.WaitOne(1500, $false) -and $c.Connected){ exit 0 } else { exit 1 } } catch { exit 1 } finally { $c.Close() }" >nul 2>nul
if errorlevel 1 (
    echo       Port %DB_PORT% belum aktif. Mencoba menyalakan container database...
    where docker >nul 2>nul
    if not errorlevel 1 (
        docker info >nul 2>nul
        if not errorlevel 1 (
            set "STARTED_LEGACY=0"
            for /f "usebackq tokens=*" %%n in (`docker ps -a --format "{{.Names}}" 2^>nul`) do (
                if /i "%%n"=="asset_detection_db" (
                    docker ps -a --format "{{.Names}}" | findstr /x /i "offline_tagflow_db" >nul 2>nul
                    if errorlevel 1 (
                        docker start asset_detection_db >nul 2>nul
                        set "STARTED_LEGACY=1"
                    )
                )
            )
            if "!STARTED_LEGACY!"=="0" (
                if exist "docker-compose.yml" (
                    echo       Menjalankan docker compose up -d ^(unduh image / init awal dapat memakan waktu^)...
                    docker compose up -d
                ) else (
                    docker start offline_tagflow_db >nul 2>nul
                )
            )
        ) else (
            echo       [INFO] Docker Desktop terpasang tetapi belum berjalan.
        )
    )
    echo       Menunggu database siap menerima koneksi ^(maks. 60 detik^)...
    powershell -NoProfile -Command "for($i=0;$i -lt 60;$i++){ $c = New-Object System.Net.Sockets.TcpClient; try { $ar = $c.BeginConnect('%DB_HOST%', %DB_PORT%, $null, $null); if($ar.AsyncWaitHandle.WaitOne(500, $false) -and $c.Connected){ $c.Close(); exit 0 } } catch {} finally { $c.Close() }; Start-Sleep -Seconds 1 }; exit 1" >nul 2>nul
    if errorlevel 1 (
        echo.
        echo [ERROR] Database PostgreSQL di %DB_HOST%:%DB_PORT% tidak dapat dihubungi
        echo Pastikan salah satu dari hal berikut sudah berjalan:
        echo   1. Docker Desktop sudah dibuka dan menyala ^(Engine running^), ATAU
        echo   2. Service PostgreSQL lokal aktif di port %DB_PORT% sesuai DATABASE_URL di .env.local.
        echo.
        pause
        exit /b 1
    )
)
echo       Koneksi PostgreSQL %DB_HOST%:%DB_PORT% aktif ^(OK^)
echo.

:: 6. Check dependencies, worker file, storage dir & launch
echo [6/6] Memeriksa dependensi proyek ^(node_modules^)...
if not exist "node_modules\" (
    echo       Mengunduh dan menginstal dependensi npm ^(ini membutuhkan 1-2 menit^)...
    call npm.cmd install
    if errorlevel 1 (
        echo [ERROR] Gagal menginstal dependensi npm!
        pause
        exit /b 1
    )
)
if not exist "public\pdf.worker.min.mjs" (
    if exist "node_modules\pdfjs-dist\build\pdf.worker.min.mjs" (
        copy /y "node_modules\pdfjs-dist\build\pdf.worker.min.mjs" "public\pdf.worker.min.mjs" >nul
    )
)
if not exist "storage\" mkdir "storage"
echo       Dependensi dan direktori storage siap ^(OK^)
echo.

echo =====================================================================
echo Memulai server Next.js di http://localhost:%APP_PORT% ...
echo Browser akan terbuka otomatis setelah server siap.
echo =====================================================================
echo.

start "" /min powershell -NoProfile -WindowStyle Hidden -Command "for($i=0;$i -lt 60;$i++){ try { $r = Invoke-WebRequest -Uri 'http://localhost:%APP_PORT%/api/health' -UseBasicParsing -TimeoutSec 2; if($r.StatusCode -ge 200){ Start-Process 'http://localhost:%APP_PORT%'; break } } catch {}; Start-Sleep -Seconds 1 }"

call npm.cmd run dev
set "DEV_EXIT=!errorlevel!"
if not "!DEV_EXIT!"=="0" (
    echo.
    echo [ERROR] Server Next.js berhenti dengan error ^(exit code !DEV_EXIT!^).
    pause
    exit /b !DEV_EXIT!
)
