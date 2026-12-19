# POS Tri-Zone — panduan kerja untuk Claude

Aplikasi kasir & stok toko (Electron 32 + sql.js) dengan 4 zona stok (Display Toko, Gudang Utama, Gudang BS,
Gudang Shopee), mode LAN (PC Server + PC Kasir, mode darurat), dan pengiriman data ke **homebase / mother base**
(Supabase + web kantor di folder `motherbase/`). Pemilik berbahasa Indonesia: jawab dan tulis teks aplikasi
dalam **bahasa Indonesia** yang sederhana.

## Alur kerja (wajib)
- Kerja di branch **`motherbase`**. Sebelum mulai dan sebelum push: `git fetch` lalu `git pull --ff-only`
  (atau rebase). Sesi lain (komputer lain / sesi homebase) juga push ke branch ini.
- Selesai satu permintaan yang mengubah kode → **langsung commit + push** ke `motherbase` tanpa bertanya.
  Satu tugas = satu commit, pesan commit **bahasa Indonesia** mengikuti gaya commit sebelumnya
  (judul `Fitur: ringkas (versi)`, lalu poin-poin). Jangan commit kode setengah jadi.
- Perubahan aplikasi toko → naikkan versi **patch** di `package.json` **dan** `package-lock.json`
  (mis. 1.23.27 → 1.23.28). Perubahan yang hanya menyentuh `motherbase/` atau dokumen tidak perlu naik versi.
- **Installer hanya bila diminta** ("buat installer"). Jangan menjalankan `npm run dist` atau menawarkan rilis
  setiap selesai tugas.
  - Installer dibuat di **PC Windows**: `npm run dist` → `dist\POS Tri-Zone Setup <versi>.exe`.
    Di Mac / Linux butuh Wine, jadi lebih baik dikerjakan di PC Windows.
  - Periksa versi & isi `dist\win-unpacked`, lalu jalankan sebentar dengan `POS_DATA_DIR` sementara.
  - Setelah installer jadi, tanyakan dulu apakah perlu **ditandai rilis**. Bila ya: majukan `main`
    fast-forward ke `motherbase` (`git push origin HEAD:main`), buat tag beranotasi `v<versi>`, lalu push tag.
    `main` = versi yang terpasang di toko.

## Tes (jalankan sebelum commit)
- `npm test`: semua tes unit (Node).
- `npx electron test/smoke.js <folder-output>`: uji layar lengkap (nota & laci dicetak ke file).
  Juga `test/smoke-lan.js` (PC Server + PC Kasir, mode darurat) dan `test/smoke-demo.js`.
  - Pengecekan "dropdown pencarian mirip" di awal smoke kadang gagal karena waktu: ulangi sekali.
  - Smoke yang gagal mencetak `SMOKE GAGAL`.
- Tambahkan tes untuk perilaku baru: unit test di `test/*.test.js` dan, untuk alur layar, di `test/smoke.js`.
  Uji tombol keyboard / scanner dengan `win.webContents.sendInputEvent`.
- Uji laci kasir sungguhan hanya jalan di Windows (otomatis dilewati di Mac).
- `motherbase/test/uji.js` butuh Postgres (`MB_PSQL`); tanpa itu hanya bagian tanpa database yang jalan.

## Peta kode
- `src/main.js`: proses utama Electron, perintah IPC (map `handlers`), cetak nota / label / PDF, laci, mother base.
  - Hak akses per perintah di map **`ACCESS`**: `ALL`, `GUDANG` (admin, gudang, manukan), `KASIR` (admin, kasir),
    `RETUR` (admin, gudang). Perintah yang tidak tercantum = **Admin saja**.
  - Mode LAN: operasi yang harus jalan di PC Server lewat `runMain('main.xxx')` + `SERVER_MAIN`;
    fungsi layanan yang tidak boleh dipanggil langsung dari PC Kasir masuk `REMOTE_BLOCKED`.
- `src/services.js`: semua logika data (barang, kasir, shift, pesanan, mutasi, retur, penerimaan, opname,
  pengguna, PIN, mother base `mbBatch` / `snapshotData`).
- `src/db.js`: skema SQLite. **Kolom baru lewat `ADDED_COLUMNS`**; CHECK yang berubah lewat `ZONE_CHECK_FIXES`.
- `src/renderer/` (`index.html`, `app.js`, `common.js`, `style.css`): tampilan. Menu per peran di `ROLE_VIEWS`.
- `src/receipt.js` (nota thermal), `src/reports.js` (PDF A4 / laporan), `src/printhtml.js` (muat halaman cetak / PDF), `src/drawer.js` (laci kasir),
  `src/remote.js` (LAN), `src/offline.js` (mode darurat PC Kasir), `src/motherbase.js` (kiriman ke kantor).
- Peran: `admin`, `gudang`, `manukan` (= gudang tanpa Retur Barang), `kasir`.
- Variabel uji: `POS_DATA_DIR`, `POS_PRINT_TO_PDF` (nota / laci ke file), `POS_SAVE_DIR` (simpan tanpa dialog),
  `POS_OPEN_FILE` (buka file tanpa dialog), `POS_NO_SHELL_OPEN`, `POS_FIND_SUBNETS` (awalan jaringan yang dipindai
  saat PC Kasir mencari PC Server, mis. `127.0.0` di uji LAN), `POS_NO_AUTO_FIND=1` (matikan pencarian otomatis).
  `POS_AUTO_RECOVER=1` (database rusak saat dibuka: langsung pulih dari cadangan terbaru tanpa dialog).

## Aturan isi
- Layar pegawai **tidak menyebut "mother base"**; pakai kata "kantor".
- Jangan menulis PIN asli pemilik / pengguna di kode, tes, atau pesan. Jaga data pribadi (email dsb.).
- Persetujuan sensitif (batal nota, cetak ulang, batal dokumen, batal centang dikirim, dll.) memakai
  **PIN Admin / PIN Pembatalan** (`approverAdmin` / `checkApprover` di `services.js`).
- Database lama di toko harus tetap terbuka setelah update (migrasi otomatis, data tidak hilang).

## Homebase (`motherbase/`)
- Migrasi Supabase bernomor di `motherbase/supabase/migrations/`. Terapkan ke Supabase **hanya dengan persetujuan
  pemilik**. Validasi dulu dalam transaksi yang dibatalkan (`DO` block yang diakhiri `raise exception`).
  Bila mendefinisikan ulang `mb.terapkan_snapshot`, salin versi terbaru persis lalu tambahkan bagian baru.
- Web kantor (`motherbase/web`) di-upload pemilik secara manual ke hosting; ingatkan bila ada perubahan web.
- Aplikasi toko lama mengabaikan kunci data baru, dan homebase lama mengabaikan kunci yang belum dikenal.
  Jaga agar urutan pasang tetap aman ke dua arah.

## Tips mengedit
- Banyak file memakai CRLF. Saat mengganti teks lewat skrip Node, pakai `split/join`, **bukan**
  `String.replace` dengan string pengganti (pola `$$` / `$&` dianggap khusus).
- Skrip bantu sekali pakai simpan di folder sementara, bukan di repo.
