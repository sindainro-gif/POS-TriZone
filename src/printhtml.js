'use strict';
// Muat HTML buatan aplikasi (nota, label, laporan) ke jendela cetak lewat file sementara.
// Bukan lewat alamat "data:": Chromium menolak alamat di atas 2 MB (ERR_INVALID_URL), mis. ±600 label barcode sekaligus.
const fs = require('fs');
const os = require('os');
const path = require('path');

async function loadHtml(w, html, tmpRoot = os.tmpdir()) {
  let dir;
  try {
    dir = fs.mkdtempSync(path.join(tmpRoot, 'pos-cetak-'));
    const file = path.join(dir, 'cetak.html');
    fs.writeFileSync(file, html, 'utf8');
    await w.loadFile(file);
  } catch (err) {
    console.error('[cetak] halaman gagal dibuka:', err);
    const e = new Error(`Halaman cetak gagal dibuka (${err.code || 'tidak dikenal'}). Coba lagi; bila masih gagal, tutup lalu buka aplikasi.`);
    e.userFacing = true;
    throw e;
  } finally {
    // Isi sudah di memori jendela; file dihapus karena bisa memuat data penjualan / pelanggan
    if (dir) try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch (_) { /* dibersihkan Windows */ }
  }
}

module.exports = { loadHtml };
