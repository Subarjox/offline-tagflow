# Riset Pembanding & Strategi Peningkatan Akurasi — Offline-Tagflow

Dokumen ini merangkum proyek open-source yang relevan untuk studi banding (*reverse engineering* arsitektur), komponen alternatif yang bisa diadopsi, serta peta jalan teknis untuk menekan angka *false positive* (halusinasi) dan *missed detection* pada **Offline-Tagflow** tanpa membebani *user* dengan proses *fine-tuning* manual.

---

## 1. Proyek yang Mirip dengan Offline-Tagflow (Referensi *Reverse Engineering*)

Secara umum, tidak ada aplikasi open-source *turnkey* siap pakai yang mampu melakukan deteksi P&ID lintas standar perusahaan secara akurat langsung dari *box*. Namun, repositori berikut memiliki kemiripan alur kerja dengan `Offline-Tagflow` dan layak dibedah pada bagian spesifiknya:

| Proyek / Repositori | Pendekatan Utama | Bagian yang Layak Dibedah untuk Offline-Tagflow |
| --- | --- | --- |
| **`DigitalEnergyR/pid-scanner-ocr`** | Python, Streamlit, Docker, OCR + CV + VLM | Cara merangkai output OCR dengan *prompting* VLM untuk menghasilkan *Bill of Materials* (BOM) yang terstruktur dan konsisten. |
| **`abdullah-engg/PID-Digitizer-App`** | Streamlit, Vertex AI (Gemini), Fabric.js | Pola **Human-in-the-Loop (HITL)** pada kanvas interaktif untuk koreksi *bounding box* dan relasi koneksi secara cepat setelah inferensi AI. |
| **`Azure-Samples/digitization-of-piping-and-instrument-diagrams`** | *End-to-end pipeline* (Symbol → Text → Line → Graph) | Dokumen `docs/architecture.md`: pemisahan *pipeline* menjadi tahapan independen (`PostSymbolDetection` → `PostTextDetection` → `PostGraphConstruction`) dengan penyimpanan koreksi di antara tiap tahap agar *error* tidak berantai. |
| **`mgupta70/PID_Symbol_Detection`** | 2-Tahap: YOLO *Class-Agnostic* + SAHI → *One-Shot Label Transfer* | Folder `src/`: mekanisme pemotongan gambar besar (*overlapping patches* SAHI), penggabungan *bounding box*, dan pemisahan antara **lokalisasi simbol** vs **pencocokan dengan Legend**. |

---

## 2. Proyek & Komponen Alternatif Open-Source

Jika ingin mengganti atau melengkapi komponen deteksi di dalam *pipeline* `Offline-Tagflow`, berikut alternatif open-source yang tersedia:

### A. Repositori Deteksi P&ID & Dataset
*   **`mohdahmad242/PID-detection` (Apache-2.0):** Proyek kolaborasi komunitas Omdena berbasis Detectron2 untuk deteksi simbol (*valve*, pompa, *vessel*, instrumen), OCR *tag number*, dan pemetaan garis pipa. Cocok sebagai referensi kode *pipeline* CV klasik.
*   **`ch-hristov/p-id-symbols`:** Implementasi YOLOv5 untuk ekstraksi simbol P&ID yang terhubung dengan dataset publik Kaggle. Berguna sebagai *baseline* cepat atau sumber data latih awal.
*   **`aneeshbhattacharya/Automated-PnID-Symbol-Detection-and-Labelling`:** Deteksi simbol berbasis *overlapping crop* (150×150 px) dipadukan dengan EAST (deteksi orientasi teks vertikal/horizontal) dan MMOCR.

### B. Standar Data, Graf, & Generator Data Sintetis
*   **`process-intelligence-research/pyDEXPI` & `DEXPI-Studio` (AGPL-3.0):** *Toolkit* Python dan aplikasi desktop untuk standar data P&ID **DEXPI**. Sangat berguna untuk fitur **generator P&ID sintetis** (untuk membangkitkan data latih model detektor sendiri) serta sebagai referensi skema output berbasis *graph*/XML.
*   **`jgaz/pid_reader` (GPL-3.0):** Proyek eksperimental Python untuk mengonversi P&ID menjadi struktur *graph* dan mengekspornya ke format DEXPI.

### C. *Stack* Modular Modern (Rekomendasi Pengganti *Single-Pass* VLM)
*   **Detektor Lokasi (Stage 1):** **RF-DETR** (Apache-2.0) atau **YOLOv8/v11** + **SAHI** (*Slicing Aided Hyper Inference*).
*   **Pencocok Visual Legend (Stage 2a):** **DINOv2** (*vision encoder* lokal) + **PostgreSQL `pgvector`** (langsung menyatu dengan database `Offline-Tagflow` saat ini).
*   **Verifikator & Pembaca Konteks (Stage 2b):** **Gemini 4 Hydrogen** (via `agy` CLI yang sudah terintegrasi).

---

## 3. Metode Peningkatan Akurasi untuk Offline-Tagflow

### A. Diagnosis Masalah Saat Ini
Berdasarkan hasil pengujian pada PDF hasil *scan* (non-vektor):
*   **Legend:** `149 / 149` konsisten (layout tabel bersih, ruang kosong jelas).
*   **P&ID Sheet A:** 208 terdeteksi → 111 benar (~53% presisi), 51 salah/terlewat, 46 halusinasi.
*   **P&ID Sheet B:** 309 terdeteksi → 224 benar, sisanya salah/halusinasi.

**Akar masalah di jalur PDF (`lib/agy-detection-runner.ts`):**
1.  **Pencocokan Berbasis Teks (Context Rot):** Mengubah 149 simbol grafis menjadi deskripsi teks (`visual_fingerprint` & `Visual Contrast Guide`) lalu menjejalinya ke dalam *prompt* membuat VLM kebingungan dan memaksakan *noise* garis agar cocok dengan salah satu deskripsi.
2.  **Beban Multi-Tugas dalam Satu *Pass*:** Satu panggilan VLM per *tile* dipaksa mencari aset bertag, katup tanpa tag, peralatan besar, sekaligus `Piping Line`.
3.  **Kepadatan *Tile* & *Overlap* Terlalu Mepet:** Grid `4×3` dengan `overlap = 0.08` membuat satu *tile* pada lembar padat masih berisi 25–30 aset dan rawan memotong objek di tepi.

---

### B. Perbaikan Cepat (*Quick Wins* Tanpa Ubah Arsitektur)
Eksperimen ini bisa langsung diuji memanfaatkan tabel `settings.tuning` yang sudah ada di `Offline-Tagflow`:

1.  **Perbanyak Grid & Perlebar *Overlap*:**
    *   Ubah grid dari `4×3` menjadi **`6×4`** atau **`6×5`** agar jumlah aset per *tile* turun drastis (fokus spasial VLM lebih tajam).
    *   Naikkan `DETECTION_REGION_OVERLAP` dari `0.08` menjadi **`0.15`–`0.20`** agar simbol dan *tag* di tepi potongan tidak terbelah.
2.  **Pisahkan Ekstraksi `Piping Line`:**
    *   Keluarkan `Piping Line` dari *pass* deteksi simbol aset. VLM *bounding box* tidak cocok mendeteksi garis panjang dan sering memicu *false positive* yang mengganggu deteksi katup.
3.  **Tambahkan Kelas Penolakan Eksplisit:**
    *   Pada skema output JSON deteksi, wajibkan model menyaring kandidat meragukan dan jangan memaksa setiap garis persimpangan dipetakan ke daftar *legend*.

---

### C. Arsitektur Target: *Zero-Training UX* (Upload Legend → Deteksi P&ID)
Agar *user* tidak pernah perlu melakukan *fine-tuning* sendiri meskipun simbol antar perusahaan berbeda-beda, ubah jalur PDF menjadi arsitektur **2-Tahap (*Class-Agnostic* + *Visual Retrieval* + *VLM Verifier*)**:

#### Tahap Persiapan (Dilakukan Developer Cukup Sekali)
*   Latih satu model detektor **Class-Agnostic** (YOLO atau RF-DETR dengan **1 kelas tunggal: `symbol`**) menggunakan gabungan dataset P&ID publik + sampel *scan* (tambahkan augmentasi *blur*, rotasi kecil, *noise*, dan variasi ketebalan garis).
*   Simpan model dalam format ringan (misal **ONNX** atau *microservice* Python FastAPI lokal). Karena hanya mendeteksi "ada simbol vs bukan simbol", model ini tidak terpengaruh variasi standar simbol antar perusahaan.

#### Alur *Runtime* di Sisi User (Tanpa *Fine-Tuning*)
1.  **Pemindaian Legend (Ekstraksi + Embedding Visual):**
    *   Pertahankan alur `lib/legend-extract.ts` yang sudah akurat 100%.
    *   Selain menyimpan metadata teks, potong gambar (*crop*) setiap simbol *legend*, ubah menjadi vektor fitur menggunakan **DINOv2**, lalu simpan ke PostgreSQL menggunakan ekstensi **`pgvector`** pada tabel `legend_symbols`.
2.  **Stage 1 — Lokalisasi Kandidat (*Class-Agnostic* + SAHI):**
    *   Gambar *scan* P&ID dari `mupdf` disapu oleh model *Class-Agnostic* + SAHI untuk menghasilkan koordinat *bounding box* semua kandidat simbol.
    *   Target utama tahap ini adalah ***High Recall* (>90%)**—pastikan hampir semua aset asli tertangkap kotaknya.
3.  **Stage 2a — Penyaringan Kandidat Lokal (Top-K *Retrieval*):**
    *   Setiap potongan kandidat dari Stage 1 diubah menjadi vektor DINOv2 dan dicocokkan (*cosine similarity*) ke `pgvector` milik *legend* yang baru di-*upload* user.
    *   Ambil hanya **Top-5 gambar *legend* paling mirip** (bukan 149 teks *legend*).
4.  **Stage 2b — Verifikasi & Pembacaan Tag oleh Gemini 4 Hydrogen:**
    *   Kirim potongan simbol kandidat dengan ***padding* ekstra** (agar *tag number* di sekitar simbol ikut terbaca) beserta **5 gambar kandidat *legend*** ke Gemini 4 Hydrogen.
    *   Berikan pilihan eksplisit: pilih salah satu dari 5 kandidat, atau pilih **`BUKAN_ASET / NOISE`**.
    *   Hasil yang lolos langsung masuk ke `lib/legend-binding.ts`, `lib/detection/duplicate-detection.ts`, dan `lib/mdo-enrichment.ts` yang sudah matang.

---

### D. Peta Jalan Eksekusi & Validasi Bertahap

| Fase                              | Aksi Teknis                                                                                                                                                                                 | Target Metrik Keberhasilan (Uji di Sheet A)                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Fase 1 (Tuning Cepat)**         | Uji grid `6×4`, `overlap = 0.18`, dan pisahkan `Piping Line` lewat `settings.tuning`.                                                                                                       | Angka *missed detection* turun signifikan dari 51 aset.                                                                |
| **Fase 2 (Validasi Stage 1)**     | Jalankan skrip Python terpisah: YOLO/RF-DETR *Class-Agnostic* + SAHI pada Sheet A.                                                                                                          | *Recall* deteksi kotak kandidat menembus **≥ 90%**.                                                                    |
| **Fase 3 (Validasi Stage 2)**     | Uji manual 20 potongan sulit dari Stage 1 + Top-5 gambar *legend* + opsi `BUKAN_ASET` ke Gemini 4 Hydrogen.                                                                                 | Halusinasi turun dari 46 kasus menjadi **< 5%**; klasifikasi simbol kembar (*Gate* vs *Ball* vs *Globe Valve*) akurat. |
| **Fase 4 (Integrasi & Flywheel)** | Integrasikan Stage 1 & DINOv2 ke `Offline-Tagflow` (`pgvector`). Manfaatkan koreksi manual *user* di halaman `/detection` untuk memperbarui model Stage 1 secara berkala di belakang layar. | *User* cukup *upload legend* → *upload* P&ID → hasil siap *review* tanpa *fine-tuning*.                                |

---

## 4. DETECTION FEATURE — *Smart Re-Detection* & Verifikasi Ulang (*In-Place*)

### A. Latar Belakang & Prinsip Dasar
Saat *user* melakukan deteksi bertahap (misalnya scan penuh, *review* & **Approve** satu per satu, lalu melakukan *re-detect* penuh atau **Region-Screenshot** pada area yang diragukan), sistem harus bersifat **saling melengkapi**, bukan menumpuk duplikat maupun mengabaikan perbedaan temuan.

**Prinsip arsitektur utama:** Jangan membuat baris baru di `detections` pada koordinat yang sudah memiliki aset `APPROVED`. Gunakan update *in-place* pada kolom `validation_status` (`VALID` | `NEEDS_REVIEW` | `CONFLICT`) dan `evidence` yang sudah tersedia di skema PostgreSQL (`sql/migrate-validation-status.sql`).

### B. Aturan Pembandingan (4 Skenario)
Sebelum menyimpan kandidat hasil *scan* baru dari `lib/agy-detection-runner.ts`, sistem membandingkan tiap kandidat terhadap aset existing (`review_status <> 'REJECTED'`) di halaman yang sama:

| Kondisi Lokasi di Database | Hasil *Scan* Ulang | Aksi Sistem |
| --- | --- | --- |
| **Ada aset `APPROVED`** di koordinat tersebut | **Jenis / label SAMA** (mis. `GLOBE VALVE` = `GLOBE VALVE`) | **Skip total** — tidak menulis baris baru dan tidak mengubah aset existing. |
| **Ada aset `APPROVED`** di koordinat tersebut | **Jenis BERBEDA secara eksplisit** (mis. `GLOBE VALVE` vs `GATE VALVE`) | **Jangan insert baris baru.** Update aset existing *in-place*: ubah `validation_status = 'CONFLICT'` (atau `'NEEDS_REVIEW'`), simpan saran jenis baru & koordinat/confidence di `evidence` / metadata agar muncul tanda **"Perlu Verifikasi Ulang"**, tanpa mengubah `review_status = 'APPROVED'` atau `asset_type` secara paksa. |
| **Ada aset `PENDING`** di koordinat tersebut | Sama atau tumpang tindih kuat | Pertahankan aset existing (tidak membuat baris kembar) atau perbarui skor jika relevan. |
| **Belum ada aset** di koordinat tersebut | Aset baru valid | **Insert normal** sebagai baris baru dengan status `PENDING`. |

### C. Penjaga Agar Tidak Memicu *False Conflict*
1. **Aktif penuh pada Region-Screenshot, konservatif pada Full Re-detect:**
   * Saat *user* menjalankan **Region-Screenshot**, *user* memang sengaja menyorot area tersebut untuk diperiksa ulang, sehingga pengecekan konflik **"Perlu Verifikasi Ulang"** terhadap aset `APPROVED` aktif penuh.
   * Saat *user* menjalankan **Full Re-detect**, tujuannya biasanya mencari simbol lain yang terlewat di seluruh halaman—aset `APPROVED` dikunci agar tidak terus diprotes ulang oleh variasi minor VLM.
2. **Deteksi Konflik Berbasis Subtipe Eksplisit (Bukan String `!==` Polos):**
   * Perbedaan tingkat detail atau sinonim (mis. `"Control Valve"` vs `"CONTROL VALVE WITH HAND WHEEL"`, atau `"Instrument"` vs `"PRESSURE GAUGE"`) **tidak** boleh memicu konflik.
   * Konflik hanya dipicu jika kedua tipe bertentangan secara eksplisit pada level subtipe/fungsi (mis. `GLOBE VALVE` vs `GATE VALVE` vs `BALL VALVE` vs `CHECK VALVE`, atau perbedaan `legend_symbol_id` untuk subtipe berbeda dengan tag/posisi identik).

### D. Rencana Implementasi di UI (`/detection`) & Backend
* **Backend (`lib/agy-detection-runner.ts`):**
  * Memuat seluruh aset existing non-rejected per halaman sebelum AI berjalan (*pre-scan context*) dan menyuntikkannya ke prompt per region.
  * Pada tahap *post-scan dedupe*, memisahkan kasus **match identik** (buang kandidat baru) vs **konflik subtipe eksplisit pada Region-Screenshot** (update `validation_status` + `evidence` pada row existing).
* **Frontend (`app/detection/page.tsx` & `app/api/detections/[id]/route.ts`):**
  * Menampilkan badge **"Perlu Verifikasi Ulang"** pada kartu aset yang `validation_status`-nya `'CONFLICT'` / `'NEEDS_REVIEW'`.
  * Menyediakan 2 aksi cepat pada kartu konflik:
    1. **Terapkan Saran** (ubah `asset_type`/`legend_symbol_id` ke hasil temuan baru + set `validation_status = 'VALID'`).
    2. **Pertahankan & Tandai Valid** (set `validation_status = 'VALID'`, abaikan peringatan konflik).
