# Panduan Push & Instalasi Offline-Tagflow (Divisi Lain)

Dokumen ini berisi panduan lengkap untuk mendorong kode **Offline-Tagflow** ke repository Git serta cara instalasi di PC divisi lain menggunakan **WSL2 + Docker Desktop (PostgreSQL + `pgvector`) + `start.bat`**.

---

## Akun Login Awal (`SUPERADMIN`)

Karena halaman registrasi publik (`/register`) sengaja dinonaktifkan oleh sistem, instalasi database baru otomatis membuatkan 1 akun **SUPERADMIN** awal lewat `sql/seed-superadmin.sql`:

| Field | Nilai |
| --- | --- |
| **Email / Username Login** | `superadmin@tagflow.local` |
| **Password** | `Tagflow@2026!` |
| **Role** | `SUPERADMIN` |


---

## Bagian 1 — Persiapan & Push dari PC Pengembang (Sumber)

### 1.1 Rapikan Container Lama (`Asset-Detection`)
`Offline-Tagflow` memakai antrean tugas in-process (`p-queue`), sehingga **tidak lagi memakai** container aplikasi, worker, maupun Redis dari folder `Asset-Detection` lama.

- **Aman dihapus** (jika tidak memakai `Asset-Detection` lama lagi):
  ```powershell
  docker rm -f asset_detection_app asset_detection_worker asset_detection_redis
  ```
- **Hati-hati dengan `asset_detection_db`:**
  - Jika masih butuh data proyek/legend lama di PC kamu, **jangan hapus `asset_detection_db`** sebelum di-backup dulu (`pg_dump -U postgres -d asset_detection > backup.sql`).
  - `start.bat` di `Offline-Tagflow` sudah mendukung memakai `asset_detection_db` yang ada (jika masih terpasang) **atau** membuat container baru `offline_tagflow_db` lewat `docker-compose.yml`.
  - Jika ingin benar-benar bersih di PC kamu dengan container baru `offline_tagflow_db`:
    ```powershell
    # Opsional — jalankan hanya jika sudah backup atau memang ingin database baru yang kosong
    docker rm -f asset_detection_db
    ```

### 1.2 Inisialisasi Git & Push ke Repository
Folder `Offline-Tagflow` belum memiliki `.git`. Pastikan file sensitif dan folder berat tidak ikut ter-push (`.gitignore` sudah memblokir `.env.local`, `node_modules/`, `.next/`, `storage/`, `scratch/`).

Jalankan di PowerShell dari dalam folder `Offline-Tagflow`:

```powershell
cd "C:\Users\User25\Projects\MagangHub - Fahreza\Offline-Tagflow"

git init
git status
```

Periksa output `git status` — **pastikan TIDAK ADA `.env.local`, `node_modules/`, atau `storage/`** di daftar file yang akan di-commit. Lalu commit dan push ke repository Git perusahaan/tim kamu:

```powershell
git add .
git commit -m "chore: prepare Offline-Tagflow with docker-compose DB bootstrap, superadmin seed, and install guide"
git branch -M main
git remote add origin <URL_REPO_GIT_KAMU>
git push -u origin main
```

---

## Bagian 2 — Cara Install di PC Divisi Lain (Windows)

### Prasyarat Awal
1. **Windows 10/11** dengan **Virtualization (VT-x / AMD-V)** aktif di BIOS.
2. **Hak akses Administrator** untuk instalasi WSL2 & Docker Desktop.
3. **Koneksi internet** saat setup awal dan pemakaian **Antigravity CLI (`agy`)** (OAuth Google + inference vision).

---

### Langkah 1 — Install WSL2
Buka **PowerShell sebagai Administrator**, lalu jalankan:

```powershell
wsl --install
```

Setelah selesai, **restart PC**. Jika diminta membuat username/password Linux Ubuntu setelah restart, isi saja bebas dan tutup terminal Ubuntu tersebut.

> Jika muncul error virtualisasi, masuk ke BIOS/UEFI lalu aktifkan **Intel Virtualization Technology (VT-x)** atau **AMD SVM Mode**.

---

### Langkah 2 — Install Docker Desktop
1. Unduh dan install **Docker Desktop for Windows** dari situs resmi Docker.
2. Saat instalasi, pastikan opsi **Use WSL 2 instead of Hyper-V** dicentang.
3. Buka aplikasi **Docker Desktop**, selesaikan persetujuan awal, dan tunggu hingga indikator di pojok kiri bawah berstatus **Engine running** (ikon hijau).

> **Catatan:** Jangan menutup total Docker Desktop sebelum menjalankan `Offline-Tagflow`, karena container database PostgreSQL + `pgvector` berjalan di dalamnya.

---

### Langkah 3 — Install Node.js & Git
1. Install **Node.js v20 LTS atau lebih baru** (disarankan v20 / v22 LTS) dari [nodejs.org](https://nodejs.org/).
2. Install **Git for Windows** dari [git-scm.com](https://git-scm.com/).
3. Verifikasi cepat di Command Prompt / PowerShell baru:
   ```powershell
   node -v
   npm -v
   git --version
   docker --version
   ```

---

### Langkah 4 — Clone Project
Buka PowerShell di folder kerja yang diinginkan (mis. `C:\Projects`), lalu clone:

```powershell
git clone https://github.com/Subarjox/offline-tagflow.git Offline-Tagflow
cd Offline-Tagflow
```
git add start.bat
    git commit -m "chore: extend DB readiness timeout to 60s in start.bat"
    git push origin main
    git push upstream main:refs/heads/offline-tagflow
---

### Langkah 5 — Jalankan Aplikasi (Klik Ganda `start.bat`)
1. Pastikan **Docker Desktop sudah terbuka dan Engine running**.
2. Klik ganda file **`start.bat`** di dalam folder `Offline-Tagflow`.
3. Skrip `start.bat` akan menjalankan 6 tahap otomatis:
   - **[1/6]** Cek Node.js & npm.
   - **[2/6]** Menyalin `.env.example` menjadi `.env.local` secara otomatis jika belum ada.
   - **[3/6]** Cek **Antigravity CLI (`agy`)**. Jika belum terpasang, pilih opsi **`1`** untuk instalasi otomatis via PowerShell.
   - **[4/6]** Cek login OAuth **`agy`**. Jika belum login, jendela login browser akan terbuka — login dengan **Akun Google** masing-masing lalu tekan tombol apa saja di terminal setelah selesai.
   - **[5/6]** Mengecek database port `5433`. Jika container belum ada, `start.bat` otomatis menjalankan `docker compose up -d` untuk membuat container `offline_tagflow_db` (`pgvector/pgvector:pg16`), menjalankan `sql/docker-init/00-bootstrap.sql` (seluruh skema + 35 migrasi + validasi `migrate-check.sql`), dan membuat akun `SUPERADMIN` awal dari `sql/seed-superadmin.sql`.
   - **[6/6]** Mengunduh dependensi `npm install` (hanya pada run pertama, ~1–2 menit), memastikan `public\pdf.worker.min.mjs` & folder `storage\` siap, menyalakan server Next.js (`npm run dev`), dan otomatis membuka browser saat server siap.

---

### Langkah 6 — Login Pertama Kali
Saat browser membuka `http://localhost:3000/login`, masuk menggunakan akun awal:

- **Email**: `admin@tagflow.ai`
- **Password**: `SuperAdmin123!`

---

## Bagian 3 — Jika Ingin Diakses Ramai-Ramai Lewat LAN (1 PC Host)

Jika hanya 1 PC divisi yang menginstall aplikasi di atas dan rekan lainnya cukup mengakses lewat browser jaringan kantor:

1. Di PC host, tambahkan IP LAN PC tersebut ke `allowedDevOrigins` di `next.config.ts` (jika menjalankan `npm run dev`), **atau** jalankan mode production:
   ```powershell
   npm run build
   npm run start
   ```
2. Pastikan Windows Firewall di PC host mengizinkan port TCP `3000` (inbound rule) untuk jaringan internal/LAN.
3. Rekan lain cukup membuka `http://<IP-PC-HOST>:3000` dari browser tanpa perlu menginstall WSL, Docker, Node.js, maupun `agy`.

---

## Troubleshooting Umum

| Masalah | Penyebab | Solusi |
| --- | --- | --- |
| **`Database PostgreSQL di localhost:5433 tidak dapat dihubungi`** | Docker Desktop belum dinyalakan atau gagal start | Buka Docker Desktop sampai status hijau, lalu jalankan ulang `start.bat`. Untuk cek log DB: `docker logs offline_tagflow_db`. |
| **Database terlanjur error/korup saat inisialisasi pertama** | Container DB sempat berhenti sebelum `00-bootstrap.sql` selesai | Reset container & volume lalu ulangi `start.bat`:<br>`docker compose down -v` |
| **Port `5433` bentrok dengan instalasi lain** | Sudah ada PostgreSQL atau container lain di port `5433` | Ubah `POSTGRES_PORT=5434` (contoh) di `.env` / shell dan perbarui port pada `DATABASE_URL` di `.env.local`, lalu jalankan `docker compose up -d`. |
| **Gagal login `superadmin@tagflow.local` pada container yang pernah dibuat sebelumnya** | Volume `postgres_data` lama sudah ada sebelum `seed-superadmin.sql` ditambahkan | Jalankan manual seed user ke container yang sedang jalan:<br>`docker exec -i offline_tagflow_db psql -U postgres -d asset_detection < sql/seed-superadmin.sql` |
| **`agy` tidak terdeteksi setelah install otomatis** | Terminal belum membaca `PATH` baru | Tutup jendela terminal/launcher, lalu klik ganda `start.bat` lagi. |
