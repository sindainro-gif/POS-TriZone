'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const XLSX = require('xlsx');
const { Database, isCorruptError } = require('./db');
const { createServices, TEMPLATE_HEADERS, TEMPLATE_SAMPLE, RECEPTION_TEMPLATE_HEADERS, RECEPTION_TEMPLATE_SAMPLE, OPNAME_TEMPLATE_HEADERS, localNow } = require('./services');
const reports = require('./reports');
const { buildReceiptLines, buildReceiptRows, buildShiftRows, buildOrderRows, receiptFragment, receiptPage, FONT_SCALES } = require('./receipt');
const { labelPages, labelPreview } = require('./labels');
const { loadHtml } = require('./printhtml');
const { startServer, createRemoteClient, newPairKey, findServers, DEFAULT_PORT } = require('./remote');
const { loadDevice, saveDevice, PRINTER_KEYS, MODES } = require('./device');
const { createOfflineStore } = require('./offline');
const { ROLE_LABEL } = require('./auth');
const crypto = require('crypto');
const { seedDemo, DEMO_ACCOUNTS } = require('./demo');
const { createDraftStore } = require('./drafts');
const { createMotherbase } = require('./motherbase');
const { openDrawer, createDrawerWorker } = require('./drawer');
const reportCrypt = require('./reportcrypt');
// Versi POS dari package.json (sama di aplikasi terpasang, saat dijalankan dari folder, dan saat uji otomatis)
const APP_VERSION = require('../package.json').version;
const { readPdfTable } = require('./pdftable');

// Versi DEMO (Jalankan DEMO.bat): data latihan di folder terpisah; mencetak ke printer sungguhan, tidak mengirim ke mother base
const DEMO = process.argv.includes('--demo') || process.env.POS_DEMO === '1';
if (process.env.POS_DATA_DIR) app.setPath('userData', process.env.POS_DATA_DIR);
else if (DEMO) app.setPath('userData', path.join(app.getPath('appData'), 'POS Tri-Zone DEMO'));
const DATA_DIR = app.getPath('userData');
// Kotak tanggal (mis. Tanggal Terima) memakai format Indonesia hh/bb/tttt di semua komputer. Tanpa ini, Windows
// berpengaturan Inggris (AS) memakai bb/hh/tttt: 09/12 terbaca 12 September.
app.commandLine.appendSwitch('lang', 'id-ID');
const DB_FILE = path.join(DATA_DIR, 'pos.db');
const BACKUP_DIR = path.join(DATA_DIR, 'backup');
const RECENT_BACKUP_MS = 15 * 60 * 1000; // cadangan berkala pos-terbaru-… (hanya bila ada perubahan)

let db; // hanya di mode mandiri/server
let localSvc; // layanan dengan database lokal
let svc; // = localSvc, atau proxy ke PC gudang (mode kasir)
let remote; // klien jaringan (mode kasir)
let server; // server HTTP (mode server)
let offline; // cache barang + antrian transaksi darurat (mode kasir)
let online = true; // hasil ping terakhir ke PC gudang (mode kasir)
let serverVersion = ''; // versi aplikasi di PC Server (dari ping terakhir; kosong = versi lama sebelum 1.17.2)
let session = null; // akun yang sedang login di komputer ini: { id, name, role }
let drafts; // draft penjualan yang ditahan (disimpan di komputer ini)
let mb; // pengirim data ke mother base (hanya di PC pemilik database)
let device = loadDevice(DATA_DIR);
let win;
let closingShift = false;

const isClient = () => !DEMO && device.mode === 'client'; // demo selalu Mandiri

// Laporan tutup shift disimpan di folder data aplikasi (%APPDATA%, tersembunyi), bukan di Dokumen.
// Lokasinya hanya terlihat oleh Admin (Pengaturan → Informasi); kasir tidak diberi tahu.
function reportsRoot() {
  if (process.env.POS_REPORTS_DIR) return process.env.POS_REPORTS_DIR;
  return path.join(DATA_DIR, DEMO ? 'Laporan-Demo' : 'Laporan');
}

// Kunci toko mother base dienkripsi dengan kunci akun Windows (DPAPI) bila tersedia.
const secrets = {
  encrypt: (s) => (s && safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(s).toString('base64') : s),
  decrypt: (s) => {
    if (s && s.startsWith('enc:')) {
      try { return safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')); } catch (_) { return ''; }
    }
    return s || '';
  },
};

// Kunci enkripsi file laporan (file laporan.key di folder data, isinya dienkripsi akun Windows)
let reportKeyCache;
const reportKey = () => (reportKeyCache ||= reportCrypt.loadOrCreateKey(path.join(DATA_DIR, 'laporan.key'), secrets));
// File laporan yang dibuka Admin didekripsi ke sini; dikosongkan saat aplikasi dibuka & ditutup
const OPEN_DIR = path.join(DATA_DIR, 'buka-laporan');
const clearOpenDir = () => { try { fs.rmSync(OPEN_DIR, { recursive: true, force: true }); } catch (_) { /* file masih dibuka program lain */ } };

// Folder laporan tutup shift yang lebih tua dari 7 hari dihapus (data penjualan tetap ada di mother base)
function pruneReportsNow() {
  try {
    const n = reportCrypt.pruneReports(reportsRoot(), { days: reportCrypt.REPORT_DAYS, today: localNow().slice(0, 10) });
    if (n) console.log(`[laporan] ${n} folder laporan lebih dari ${reportCrypt.REPORT_DAYS} hari dihapus`);
  } catch (err) { console.error('[laporan] hapus laporan lama gagal:', err.message); }
}

function userError(msg) {
  const e = new Error(msg);
  e.userFacing = true;
  return e;
}

// Pengaturan bersama (database) + pengaturan printer milik komputer ini
async function getSettings() {
  const shared = await viaGudang(() => svc.getSettings(), () => offline.getSettings());
  const own = {};
  for (const k of PRINTER_KEYS) own[k] = device[k];
  return { ...shared, ...own, demo: DEMO };
}

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal && !/^169\.254\./.test(i.address)) // 169.254 = adaptor tanpa router
    .map((i) => i.address);
}

async function htmlToPdf(html) {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await loadHtml(w, html);
    return await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { marginType: 'default' } });
  } finally {
    w.destroy();
  }
}

// ---------------------------------------------------------------- Cetak nota thermal
const SAMPLE_RECEIPT = {
  receipt_no: 'INV-CONTOH-0001', payment_method: 'Tunai', cashier: 'KASIR',
  lines: [
    { name: 'Penebah Lidi @50 PCS Sima', qty: 1, unit_price: 6000, line_total: 6000 },
    { name: 'Air Mineral 600ml', qty: 2, unit_price: 3500, line_total: 7000 },
  ],
  total: 13000, cash_received: 50000, change: 37000,
};

// Cetak HTML tanpa dialog ke printer tertentu dengan ukuran kertas khusus (mikron).
async function printPage(page, { deviceName, pdfName, what }) {
  // page.measure: ukur tinggi isi (mis. nota) agar panjang kertas pas — tidak terpotong, tidak boros kertas.
  // Halaman ini buatan aplikasi sendiri tanpa skrip; JavaScript hanya dipakai untuk mengukur.
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: !!page.measure } });
  try {
    await loadHtml(w, page.html);
    if (page.measure) {
      try {
        const px = await w.webContents.executeJavaScript(`Math.ceil(document.querySelector(${JSON.stringify(page.measure)}).getBoundingClientRect().bottom)`);
        if (px > 0) page = { ...page, heightMicrons: Math.max(40, Math.ceil((px * 25.4) / 96) + 2) * 1000 };
      } catch (_) { /* pakai perkiraan tinggi dari receiptPage */ }
    }
    const pdfDir = process.env.POS_PRINT_TO_PDF;
    if (pdfDir) {
      // Mode uji otomatis: simpan sebagai PDF dengan ukuran kertas yang sama, tanpa printer fisik
      const pdf = await w.webContents.printToPDF({ preferCSSPageSize: true, pageSize: { width: page.widthMicrons / 25400, height: page.heightMicrons / 25400 }, margins: { marginType: 'none' }, printBackground: true });
      fs.mkdirSync(pdfDir, { recursive: true });
      fs.writeFileSync(path.join(pdfDir, `${pdfName}.pdf`), pdf);
      return true;
    }
    await new Promise((resolve, reject) => {
      w.webContents.print({
        silent: true,
        printBackground: false,
        landscape: false,
        deviceName: deviceName || '',
        margins: { marginType: 'none' },
        pageSize: { width: page.widthMicrons, height: page.heightMicrons },
      }, (ok, reason) => {
        if (ok) resolve();
        else reject(userError(`${what} gagal dicetak${reason ? ` (${reason})` : ''}. Periksa printer: menyala, kertas terpasang, dan sudah dipilih.`));
      });
    });
    return true;
  } finally {
    w.destroy();
  }
}

// Rekap tutup shift di printer nota komputer ini (tempat shift ditutup)
// Bukti pesanan di printer nota komputer ini
async function printOrder(order, { reprint = false, added = 0 } = {}) {
  if (!order || !order.order_no) throw userError('Pesanan tidak ditemukan.');
  const s = await getSettings();
  const page = receiptPage(buildOrderRows(order, s, { reprint, added }), s.paper_width, { offsetMm: s.receipt_offset, fontScale: s.receipt_font_scale });
  // Mode uji (PDF): bukti tambah deposit disimpan terpisah dari bukti pesanan awal
  const pdfName = added > 0 ? `${order.order_no}_Tambah_Deposit_${localNow().replace(/\D/g, '')}` : order.order_no;
  return printPage(page, { deviceName: s.printer_name, pdfName, what: added > 0 ? 'Bukti tambah deposit' : 'Bukti pesanan' });
}

async function printShiftRecap(recap, { reprint = false } = {}) {
  if (!recap || typeof recap !== 'object') throw userError('Data rekap shift tidak ada.');
  const s = await getSettings();
  const page = receiptPage(buildShiftRows(recap, s, { reprint }), s.paper_width, { offsetMm: s.receipt_offset, fontScale: s.receipt_font_scale });
  return printPage(page, { deviceName: s.printer_name, pdfName: `Rekap_Shift_${String(recap.closed_at || localNow()).replace(/\D/g, '')}`, what: 'Rekap shift' });
}

// Buka laci lewat printer nota KOMPUTER INI (PC Kasir tidak lewat PC Server, jadi tetap jalan saat MODE DARURAT).
// Printer nota kosong = printer default Windows. Mode uji (POS_PRINT_TO_PDF): perintahnya ditulis ke file.
// Pekerja PowerShell yang tetap menyala: laci terbuka seketika (cara lama: ±0,3–3 detik per buka)
let drawerWorker = null;
const getDrawerWorker = () => (drawerWorker ||= createDrawerWorker({ dataDir: DATA_DIR }));
let defaultPrinterCache = null; // nama printer default Windows (dibuang saat pengaturan printer disimpan)
async function openDrawerHere() {
  const testDir = process.env.POS_PRINT_TO_PDF || '';
  if (testDir) return openDrawer({ testDir });
  let printerName = (await getSettings()).printer_name;
  if (!printerName) {
    if (defaultPrinterCache === null) {
      const def = (await win.webContents.getPrintersAsync()).find((p) => p.isDefault);
      defaultPrinterCache = def ? def.name : '';
    }
    printerName = defaultPrinterCache;
  }
  return getDrawerWorker().open({ printerName });
}
// Dinyalakan lebih dulu agar transaksi pertama pun langsung cepat
function warmDrawer() {
  if (process.platform !== 'win32' || process.env.POS_PRINT_TO_PDF) return;
  try { getDrawerWorker().warm(); } catch (err) { console.error('[laci] pemanasan', err.message); }
}
// Transaksi tunai: laci terbuka otomatis (Pengaturan → "Buka laci otomatis"). Tidak menunggu, gagal tidak mengganggu transaksi.
function autoDrawer() {
  getSettings().then((s) => (s.drawer_auto !== '0' ? openDrawerHere() : null))
    .catch((err) => console.error('[laci otomatis]', err.message));
}

// PIN persetujuan salah → jeda sebentar (memperlambat tebak-tebakan PIN)
async function withPinDelay(fn) {
  try {
    return await fn();
  } catch (err) {
    if (/PIN Admin \/ PIN Pembatalan salah/.test(err.message)) await new Promise((r) => setTimeout(r, 800));
    throw err;
  }
}

async function printReceipt(receipt, { reprint = false } = {}) {
  const s = await getSettings();
  const page = receiptPage(buildReceiptRows(receipt, s, { reprint }), s.paper_width, { offsetMm: s.receipt_offset, fontScale: s.receipt_font_scale });
  return printPage(page, { deviceName: s.printer_name, pdfName: receipt.receipt_no, what: 'Nota' });
}

// Nota hanya boleh tercetak SEKALI tanpa izin. Cetak berikutnya = cetak ulang (receipt:reprint) yang perlu
// PIN Admin / PIN Pembatalan. Dicatat di komputer ini sejak aplikasi dibuka; bila cetak gagal (printer mati,
// kertas habis) nota dianggap belum tercetak sehingga boleh dicoba lagi.
const printedReceipts = new Set();
const REPRINT_NEEDS_PIN = 'Nota ini sudah dicetak. Cetak ulang perlu PIN Admin / PIN Pembatalan.';
async function printReceiptOnce(receipt) {
  const no = String((receipt && receipt.receipt_no) || '');
  if (!no) throw userError('Data nota tidak lengkap.');
  if (printedReceipts.has(no)) throw userError(REPRINT_NEEDS_PIN);
  printedReceipts.add(no);
  try {
    return await printReceipt(receipt);
  } catch (err) {
    printedReceipts.delete(no);
    throw err;
  }
}

// Cetak ulang nota: disetujui PIN Admin / PIN Pembatalan (dicek di PC Server), tercetak dengan tanda CETAK ULANG.
// receipt (opsional) = data nota dari layar transaksi berhasil (memuat nota MODE DARURAT yang belum terkirim).
async function reprintReceipt({ receipt_no, approver_pin, receipt } = {}) {
  const no = String(receipt_no || (receipt && receipt.receipt_no) || '').trim();
  if (!no) throw userError('Nomor nota tidak ada.');
  if (isClient() && !online) throw userError('Cetak ulang nota tidak bisa saat MODE DARURAT: PIN persetujuan dicek di PC Server.');
  let approved;
  try {
    approved = await svc.checkApprover({ approver_pin });
  } catch (err) {
    if (/PIN Admin \/ PIN Pembatalan salah/.test(err.message)) await new Promise((r) => setTimeout(r, 800)); // memperlambat tebak-tebakan PIN
    throw err;
  }
  const data = receipt && String(receipt.receipt_no) === no ? receipt : await svc.receiptForReprint({ receipt_no: no });
  await printReceipt(data, { reprint: true });
  printedReceipts.add(no);
  return { receipt_no: no, approved_by: approved.approved_by };
}

// Bukti pesanan: sama seperti nota. Cetak pertama (otomatis saat pesanan dibuat / tombol Cetak Bukti bila cetak
// otomatis mati) bebas; cetak berikutnya = cetak ulang yang perlu PIN Admin / PIN Pembatalan, bertanda CETAK ULANG.
const printedOrders = new Set();
async function printOrderOnce(order) {
  const no = String((order && order.order_no) || '');
  if (!no) throw userError('Pesanan tidak ditemukan.');
  if (printedOrders.has(no)) throw userError('Bukti pesanan ini sudah dicetak. Cetak ulang perlu PIN Admin / PIN Pembatalan.');
  printedOrders.add(no);
  try {
    return await printOrder(order);
  } catch (err) {
    printedOrders.delete(no);
    throw err;
  }
}
async function reprintOrder({ order_no, approver_pin } = {}) {
  const no = String(order_no || '').trim();
  if (!no) throw userError('Nomor pesanan tidak ada.');
  const approved = await withPinDelay(() => svc.checkApprover({ approver_pin }));
  await printOrder(await svc.getOrder({ order_no: no }), { reprint: true });
  printedOrders.add(no);
  return { order_no: no, approved_by: approved.approved_by };
}

// ---------------------------------------------------------------- Cetak label barcode
const SAMPLE_PRODUCT = { sku: 'MNM-001', barcode: '8991234567890', name: 'Air Mineral 600ml', brand: 'Segar', unit_price: 3500 };

// Ambil data barang terbaru dari database; jumlah label dari antrian
async function resolveLabelItems(items) {
  const out = [];
  for (const it of items || []) {
    const sku = it.sku || (it.product && it.product.sku);
    const product = await viaGudang(() => svc.getProduct(sku), () => offline.getProduct(sku)); // MODE DARURAT: data barang di PC ini
    if (!product) throw userError(`Barang ${it.sku} tidak ditemukan.`);
    const copies = Number(it.copies);
    if (!Number.isInteger(copies) || copies < 0 || copies > 5000) throw userError(`Jumlah label "${product.name}" harus angka bulat 0–5000.`);
    out.push({ product, copies });
  }
  return out;
}

async function printLabels({ design_id, items, config }) {
  const design = config || (await viaGudang(() => svc.getLabelDesign(design_id), () => offline.getLabelDesign(design_id))).config;
  const page = labelPages(design, await resolveLabelItems(items));
  await printPage(page, { deviceName: device.label_printer_name, pdfName: `Label_${localNow().replace(/\D/g, '')}`, what: 'Label' });
  return { labels: page.labelCount, rows: page.pageCount };
}

// ---------------------------------------------------------------- Operasi yang selalu dijalankan di PC pemilik database
function checkoutLocal(a) {
  if (closingShift) throw userError('Sedang proses tutup shift. Transaksi ditahan.');
  return localSvc.checkout(a);
}

// Tutup shift tanpa menghitung uang laci (tidak ada uang tunai seharusnya / uang fisik / selisih).
// Shift ditutup TANPA menunggu internet: penjualan dipindah ke Riwayat Shift dan masuk antrean mother base
// dalam satu transaksi, lalu langsung dikirim ke mother base. File laporan (PDF/CSV) disimpan di komputer ini.
async function closeShiftLocal({ notes } = {}) {
  if (closingShift) throw userError('Proses tutup shift sedang berjalan.');
  const settings = localSvc.getSettings();
  const summary = localSvc.shiftSummary();
  if (!summary.shift) throw userError('Tidak ada shift aktif.');

  closingShift = true;
  let ctx;
  let dir;
  let uid;
  const closedAt = localNow();
  try {
    const stamp = closedAt.replace(/[-:]/g, '').replace(' ', '_');
    dir = path.join(reportsRoot(), `Shift_${stamp}`);
    fs.mkdirSync(dir, { recursive: true });

    ctx = { store: settings, summary, closedAt, notes: String(notes || '').trim(), lowStock: localSvc.lowStock({ limit: 100 }) };
    const files = {
      [`Rekap_Shift_${stamp}.pdf`]: await htmlToPdf(reports.summaryHtml(ctx)),
      [`Penjualan_Shift_${stamp}.csv`]: reports.salesCsv(localSvc.shiftSalesRows()),
      [`Snapshot_Stok_${stamp}.csv`]: reports.stockCsv(localSvc.stockSnapshot()),
    };
    // Isi asli tidak pernah ditulis ke disk: langsung terenkripsi (hanya Admin yang bisa membuka lewat Pengaturan)
    const key = reportKey();
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name + reportCrypt.EXT), reportCrypt.encrypt(key, content));
    uid = localSvc.archiveShift({ closed_at: closedAt, notes: ctx.notes, report_dir: dir }).shift_uid;
  } finally {
    closingShift = false;
  }
  pruneReportsNow();
  backupRecentNow(); // cadangan setelah tutup shift

  // Kirim ke mother base SEKARANG dan tunggu jawabannya (bukan hanya dijadwalkan). Gagal = shift tetap tertutup,
  // datanya aman di antrean dan dicoba lagi otomatis tiap 30 menit (atau Kirim Sekarang di Pengaturan).
  const motherbase = await sendShiftToMotherbase(uid);

  // Lokasi file laporan sengaja TIDAK dikirim ke layar (tersimpan di shift_history.report_dir)
  // Hasil kiriman tidak ditampilkan ke pegawai (Admin memantaunya di Pengaturan → Mother Base)
  if (!motherbase.sent && motherbase.configured) console.error('[mother base] shift belum terkirim:', motherbase.error);
  // Rekap ringkas untuk dicetak di printer nota komputer yang menutup shift (lihat 'shift:close')
  const recap = {
    cashier: summary.shift.cashier_name, shift_start: summary.shift.shift_start, closed_at: closedAt,
    receipts: summary.totals.receipts, qty: summary.totals.qty, revenue: summary.totals.revenue, cash_sales: summary.cashSales,
    voids: { count: summary.voids ? summary.voids.count : 0, total: summary.voids ? summary.voids.total : 0 }, notes: ctx ? ctx.notes : '',
    orders: summary.orders || null,
  };
  return { revenue: summary.totals.revenue, receipts: summary.totals.receipts, recap };
}

// Kirim antrean ke mother base sekarang juga dan pastikan shift `uid` (atau semua shift) sudah diterima.
// Tidak pernah melempar: hasilnya { sent, configured, error, pending } (dicatat, tidak ditampilkan ke pegawai).
async function sendShiftToMotherbase(uid) {
  if (!mb || DEMO) return { sent: false, configured: false, error: DEMO ? 'Versi DEMO tidak mengirim ke mother base.' : 'Mother base tidak tersedia.' };
  if (!localSvc.mbConfig().ready) {
    return { sent: false, configured: false, error: 'Mother base belum diatur (Pengaturan → Mother Base). Data shift menunggu di antrean.' };
  }
  try {
    if (mb.isRunning()) await mb.kirim().catch(() => {}); // kiriman berkala yang sedang jalan belum memuat shift ini
    await mb.kirim();
  } catch (err) {
    return { sent: false, configured: true, error: err.message, pending: localSvc.mbStatus().pending_shifts };
  }
  const sent = uid ? localSvc.mbShiftSent(uid) : true;
  return { sent, configured: true, error: sent ? '' : 'Mother base belum mengonfirmasi shift ini.', pending: localSvc.mbStatus().pending_shifts };
}

// Ambil master barang dari mother base sekarang (tombol Perbarui Daftar Barang, semua peran, juga dari PC kasir).
// Pesannya netral: pegawai tidak perlu tahu ada mother base. Detail error tersimpan di status untuk Admin.
const MB_SEND_EVERY_MS = 30 * 60 * 1000; // kiriman berkala ke mother base: tiap 30 menit
const MB_CEK_PERMINTAAN_MS = 5 * 60 * 1000; // cek tombol "Update penjualan" di homebase: tiap 5 menit

// Tombol "Kirim Penjualan ke Kantor" (Kasir & Admin, juga dari PC kasir): kirim keadaan terkini sekarang.
// Pesannya netral seperti Perbarui Daftar Barang; detail error tersimpan di status untuk Admin.
async function sendSalesLocal() {
  if (!mb || DEMO) throw userError('Versi DEMO tidak mengirim data ke kantor.');
  if (!localSvc.mbConfig().ready) throw userError('Pengiriman ke kantor belum diatur. Hubungi Admin.');
  try {
    if (mb.isRunning()) await mb.kirim().catch(() => {}); // kiriman yang sedang jalan mungkin belum memuat data terbaru
    await mb.kirim({ force: true });
  } catch (err) {
    console.error('[mother base] kirim manual:', err.message);
    throw userError('Data penjualan belum terkirim. Periksa internet, lalu coba lagi. Data tetap aman dan dikirim otomatis nanti.');
  }
  return { sent_at: localNow(), pending_shifts: localSvc.mbStatus().pending_shifts };
}

// Buka shift: ambil daftar barang & harga terbaru (yang berubah sejak terakhir) dari mother base di latar,
// kasir tidak menunggu. Hanya bila daftar barang dikunci ke mother base (sama seperti dulu ambil berkala).
function pullMasterOnShiftOpen() {
  if (!mb || DEMO || !localSvc.mbConfig().ready || !localSvc.masterLocked()) return false;
  mb.ambilMaster().catch((err) => console.error('[mother base] ambil master saat buka shift:', err.message));
  return true;
}

async function pullMasterLocal() {
  if (!mb || DEMO) throw userError('Versi DEMO tidak memperbarui daftar barang.');
  if (!localSvc.mbConfig().ready) throw userError('Pembaruan daftar barang belum diatur. Hubungi Admin.');
  try {
    return await mb.ambilMaster({ full: true });
  } catch (err) {
    console.error('[mother base] ambil master:', err.message);
    throw userError('Daftar barang belum bisa diperbarui. Periksa internet, lalu coba lagi.');
  }
}

// Perintah yang boleh dipanggil PC kasir lewat jaringan
// Pesanan: ditahan selama proses tutup shift (deposit & penjualannya masuk laci shift yang sedang ditutup)
function createOrderLocal(a) {
  if (closingShift) throw userError('Sedang proses tutup shift. Pesanan ditahan.');
  return localSvc.createOrder(a);
}
function addOrderDepositLocal(a) {
  if (closingShift) throw userError('Sedang proses tutup shift. Tambah deposit ditahan.');
  return localSvc.addOrderDeposit(a);
}
function completeOrderLocal(a) {
  if (closingShift) throw userError('Sedang proses tutup shift. Pengambilan pesanan ditahan.');
  return localSvc.completeOrder(a);
}

const SERVER_MAIN = {
  'main.checkout': checkoutLocal,
  'main.createOrder': createOrderLocal,
  'main.completeOrder': completeOrderLocal,
  'main.addOrderDeposit': addOrderDepositLocal,
  'main.voidReceipt': (a) => localSvc.voidReceipt(a),
  'main.closeShift': closeShiftLocal,
  'main.pullMaster': pullMasterLocal,
  'main.sendSales': sendSalesLocal,
  'main.masterOnShiftOpen': pullMasterOnShiftOpen,
};
const REMOTE_BLOCKED = new Set([
  'archiveShift', 'pruneShiftHistory', 'checkout', 'shiftData', 'createOrder', 'completeOrder', 'addOrderDeposit',
  // Mother base: kunci toko & antrean kiriman hanya di PC pemilik database (mbStatus boleh, tanpa rahasia)
  'mbConfig', 'mbSaveConfig', 'mbState', 'mbSetState', 'mbQueueHistory', 'mbBatch', 'mbAck', 'mbApplyMaster', 'mbMasterSince',
  'mbApplyKantorOpname', 'mbCancelKantorOpname',
]);

function serverCall(method, args) {
  if (SERVER_MAIN[method]) return SERVER_MAIN[method](...args);
  if (!REMOTE_BLOCKED.has(method) && typeof localSvc[method] === 'function') return localSvc[method](...args);
  throw userError(`Perintah tidak dikenal: ${method}`);
}

// Di PC kasir diteruskan ke PC gudang; selain itu dijalankan di sini
const runMain = (name, ...args) => (isClient() ? svc[name](...args) : SERVER_MAIN[name](...args));

// ---------------------------------------------------------------- Mode darurat PC kasir
const CACHE_MAX_AGE = 60 * 1000;
let maintaining = null;

// Mode kasir: ambil dari PC gudang; bila tidak terjangkau pakai data darurat (cache) di komputer ini.
// Saat sudah diketahui terputus, langsung pakai cache agar scan tidak menunggu timeout jaringan.
async function viaGudang(fn, fallback) {
  if (!isClient()) return fn();
  if (!online && offline.hasCache()) return fallback();
  try {
    return await fn();
  } catch (err) {
    if (!err.network || !offline.hasCache()) throw err;
    online = false;
    return fallback();
  }
}

// Kirim antrian darurat (berurutan) lalu perbarui cache barang. Hanya satu proses berjalan sekaligus.
function maintainOffline({ forceRefresh = false } = {}) {
  if (!isClient() || !online) return Promise.resolve();
  if (!maintaining) {
    const run = async () => {
      try {
        if (offline.pending().length) {
          const r = await offline.sync(svc);
          if (r.stopped) { online = false; return; }
        }
        if (forceRefresh || offline.cacheAgeMs() > CACHE_MAX_AGE) await offline.refresh(svc);
      } catch (err) {
        if (err.network) online = false;
        else console.error('[offline]', err);
      }
    };
    // .finally selalu asinkron: penanda tidak tertimpa bila run() selesai tanpa menunggu apa pun
    maintaining = run().finally(() => { maintaining = null; });
  }
  return maintaining;
}

async function pingGudang(timeout = 3000) {
  try {
    const r = await remote.ping(timeout);
    serverVersion = String(r.version || '');
    online = true;
  } catch (_) { online = false; }
  if (online) offlineSince = 0;
  else {
    if (!offlineSince) offlineSince = Date.now();
    if (Date.now() - offlineSince >= AUTO_FIND_AFTER_MS) autoFindServer();
  }
  if (online) maintainOffline();
  return online;
}

// ---------------------------------------------------------------- PC Server pindah alamat IP
// Alamat IP PC Server bisa berubah (mati lampu / router dinyalakan ulang). Bila PC Kasir terputus ≥ 20 detik, jaringan
// toko dipindai (lihat findServers di remote.js). PC Server yang menerima KODE PASANGAN komputer ini = PC Server toko
// ini → alamat barunya disimpan & dipakai tanpa perlu diketik ulang. Paling sering sekali per menit selama terputus.
const AUTO_FIND_AFTER_MS = 20 * 1000;
const AUTO_FIND_EVERY_MS = 60 * 1000;
let offlineSince = 0;
let finding = null;
let lastFindAt = 0;
let serverMoved = null; // { from, to, at } — ditampilkan sekali sebagai pemberitahuan di layar
const isLoopback = (h) => /^(127\.|localhost$|::1$)/i.test(String(h || ''));
// Uji otomatis: POS_FIND_SUBNETS='127.0.0' → yang dipindai awalan itu (juga alamat loopback)
const testSubnets = () => (process.env.POS_FIND_SUBNETS ? process.env.POS_FIND_SUBNETS.split(',').map((p) => ({ prefix: p.trim(), own: [] })) : null);
function autoFindServer({ force = false } = {}) {
  if (!isClient() || DEMO || process.env.POS_NO_AUTO_FIND === '1' || (isLoopback(device.server_host) && !testSubnets())) return null;
  if (finding) return finding;
  if (!force && Date.now() - lastFindAt < AUTO_FIND_EVERY_MS) return null;
  lastFindAt = Date.now();
  finding = (async () => {
    try {
      const port = Number(device.server_port) || DEFAULT_PORT;
      const hit = (await findServers({ port, key: device.pair_key, preferHost: device.server_host, stopWhenPaired: true, ...(testSubnets() ? { subnets: testSubnets() } : {}) }))
        .find((s) => s.paired);
      if (!hit) return null;
      if (hit.host !== device.server_host) {
        const from = device.server_host;
        device = saveDevice(DATA_DIR, { server_host: hit.host });
        remote.setHost(hit.host);
        serverMoved = { from, to: hit.host, at: localNow() };
        console.log(`[jaringan] PC Server pindah alamat: ${from} → ${hit.host}`);
      }
      return hit;
    } catch (err) {
      console.error('[jaringan] cari PC Server:', err.message);
      return null;
    } finally {
      finding = null;
    }
  })();
  finding.then((hit) => { if (hit) pingGudang(); });
  return finding;
}

// Cari & pakai PC Server dari kotak status koneksi / layar login (semua pengguna, juga sebelum login).
// Memakai port & kode pasangan yang tersimpan di komputer ini; hanya PC Server yang MENERIMA kode itu yang bisa dipakai,
// jadi pengguna biasa tidak bisa menyambungkan PC Kasir ke komputer lain. Mode & kode pasangan tetap diatur Admin.
function requireClientMode() {
  if (!isClient()) throw userError('Cari PC Server hanya untuk komputer yang terhubung ke PC Server (PC Kasir / PC Gudang).');
}
async function findServersHere() {
  requireClientMode();
  const list = await findServers({ port: Number(device.server_port) || DEFAULT_PORT, key: device.pair_key, preferHost: device.server_host,
    ...(testSubnets() ? { subnets: testSubnets() } : {}) });
  return list.map((s) => ({ ...s, current: s.host === device.server_host }));
}
async function useServerHere({ host } = {}) {
  requireClientMode();
  const h = normalizeHost(host);
  const port = Number(device.server_port) || DEFAULT_PORT;
  try {
    const c = createRemoteClient({ host: h, port, key: device.pair_key, timeout: 5000 });
    await c.ping();
    await c.rpc('meta', []);
  } catch (err) {
    throw userError(`PC Server di ${h} tidak bisa dipakai: ${err.message}`);
  }
  if (h !== device.server_host) {
    const from = device.server_host;
    device = saveDevice(DATA_DIR, { server_host: h });
    remote.setHost(h);
    serverMoved = { from, to: h, at: localNow() };
    console.log(`[jaringan] PC Server dipilih pengguna: ${from} → ${h}`);
  }
  await pingGudang();
  return { host: h, connected: online };
}

async function checkoutClient(a) {
  // Antrian lama dikirim dulu supaya urutan transaksi di PC gudang tetap
  if (online && offline.pending().length) await maintainOffline();
  const req = { ...a, client_ref: crypto.randomUUID() };
  if (online || !offline.hasCache()) {
    try {
      return await svc['main.checkout'](req);
    } catch (err) {
      if (!err.network || !offline.hasCache()) throw err;
      online = false;
    }
  }
  // client_ref yang sama: bila ternyata sudah masuk di gudang, tidak tercatat dua kali saat sinkron
  return offline.checkout(req);
}

async function closeShiftClient(a) {
  const n = offline.pending().length;
  if (n) {
    await pingGudang();
    await maintainOffline();
    const left = offline.pending().length;
    if (left) throw userError(`Masih ada ${left} transaksi MODE DARURAT yang belum terkirim ke PC Server. Pastikan PC Server terhubung, tunggu sampai terkirim, lalu tutup shift.`);
  }
  const r = await runMain('main.closeShift', a);
  offline.setShift(null);
  return r;
}

// ---------------------------------------------------------------- Import / template Excel
// Dialog buka file Excel/CSV → baris sheet pertama (null bila dibatalkan)
// pdf = { headers, keyHeader }: juga menerima PDF hasil "Save as PDF" Excel dari template (lihat src/pdftable.js).
// POS_OPEN_FILE = uji otomatis tanpa dialog.
async function pickSheetRows(title, { pdf = null } = {}) {
  let file = process.env.POS_OPEN_FILE || '';
  if (!file) {
    const r = await dialog.showOpenDialog(win, {
      title,
      filters: [pdf ? { name: 'Excel / CSV / PDF', extensions: ['xlsx', 'xls', 'csv', 'pdf'] } : { name: 'Excel / CSV', extensions: ['xlsx', 'xls', 'csv'] }],
      properties: ['openFile'],
    });
    if (r.canceled || !r.filePaths.length) return null;
    file = r.filePaths[0];
  }
  if (/\.pdf$/i.test(file)) {
    if (!pdf) throw userError('File PDF tidak didukung di sini. Gunakan Excel / CSV.');
    try {
      return { file: path.basename(file), rows: await readPdfTable(fs.readFileSync(file), pdf) };
    } catch (err) { throw userError(err.message); }
  }
  const wb = XLSX.readFile(file, { raw: false, cellText: false });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  return { file: path.basename(file), rows: XLSX.utils.sheet_to_json(sheet, { raw: true, defval: '' }) };
}

async function importProducts() {
  const f = await pickSheetRows('Pilih file import barang');
  if (!f) return null;
  return { file: f.file, ...(await svc.importRows(f.rows)) };
}

// Simpan beberapa lembar ke satu file Excel (CSV: hanya lembar pertama). POS_SAVE_DIR = uji otomatis tanpa dialog.
async function saveWorkbook({ title, fileName, sheets, csv = true }) {
  let filePath;
  if (process.env.POS_SAVE_DIR) {
    fs.mkdirSync(process.env.POS_SAVE_DIR, { recursive: true });
    filePath = path.join(process.env.POS_SAVE_DIR, fileName);
  } else {
    const r = await dialog.showSaveDialog(win, {
      title,
      defaultPath: path.join(app.getPath('documents'), fileName),
      filters: [{ name: 'Excel', extensions: ['xlsx'] }, ...(csv ? [{ name: 'CSV', extensions: ['csv'] }] : [])],
    });
    if (r.canceled || !r.filePath) return null;
    filePath = r.filePath;
  }
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const ws = XLSX.utils.aoa_to_sheet([s.headers, ...s.rows]);
    // Kolom kode (barcode, SKU, no. surat jalan) sebagai teks agar angka panjang tidak berubah jadi notasi ilmiah
    for (let row = 1; row <= s.rows.length; row++) {
      for (const col of s.textCols || []) {
        const c = ws[`${col}${row + 1}`];
        if (c) { c.t = 's'; c.z = '@'; }
      }
    }
    // Lebar kolom mengikuti isi terpanjang (min 12, maks 50 karakter) agar nama barang tidak terpotong
    ws['!cols'] = s.headers.map((h, ci) => ({
      wch: Math.min(50, s.rows.reduce((w, r) => Math.max(w, String((r && r[ci]) ?? '').length + 2), Math.max(12, String(h).length + 2))),
    }));
    XLSX.utils.book_append_sheet(wb, ws, String(s.name).slice(0, 31));
  }
  XLSX.writeFile(wb, filePath, filePath.toLowerCase().endsWith('.csv') ? { bookType: 'csv', FS: ';' } : undefined);
  return filePath;
}

// Unduh PDF Surat Retur Barang (A4) untuk dicetak toko. Setelah disimpan, PDF langsung dibuka (siap dicetak).
// POS_SAVE_DIR = uji otomatis tanpa dialog; POS_NO_SHELL_OPEN = tidak membuka program lain.
async function saveReturnPdf({ id } = {}) {
  const doc = await svc.getTransferDoc({ id: Number(id) || 0 });
  if (!doc || doc.to_zone !== 'supplier') throw userError('Dokumen retur tidak ditemukan.');
  const fileName = `Surat_Retur_${doc.doc_no}.pdf`;
  let filePath;
  if (process.env.POS_SAVE_DIR) {
    fs.mkdirSync(process.env.POS_SAVE_DIR, { recursive: true });
    filePath = path.join(process.env.POS_SAVE_DIR, fileName);
  } else {
    const r = await dialog.showSaveDialog(win, {
      title: `Simpan PDF Surat Retur ${doc.doc_no}`,
      defaultPath: path.join(app.getPath('documents'), fileName),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (r.canceled || !r.filePath) return null;
    filePath = r.filePath;
  }
  const store = await getSettings();
  const pdf = await htmlToPdf(reports.returnDocHtml({ store, doc, printedAt: localNow().slice(0, 16) }));
  try {
    fs.writeFileSync(filePath, pdf);
  } catch (err) {
    throw userError(`PDF tidak bisa disimpan (${err.code === 'EBUSY' || err.code === 'EPERM' ? 'file sedang dibuka program lain' : err.message}). Tutup file itu atau pilih nama lain.`);
  }
  if (process.env.POS_NO_SHELL_OPEN !== '1') shell.openPath(filePath).catch(() => {});
  return { path: filePath, doc_no: doc.doc_no };
}

// Laporan stok (Daftar Barang → Unduh Laporan Stok): Excel stok per zona sesuai pencarian / filter yang tampil.
// Lembar 1 = rincian per barang + baris TOTAL; lembar 2 = ringkasan (toko, waktu, filter, total per zona, nilai stok).
const STOCK_FILTER_LABEL = { all: 'Semua barang', low: 'Display toko menipis', empty: 'Display toko habis', damaged: 'Ada barang BS', shopee: 'Ada stok Shopee' };
async function stockReport({ q = '', filter = 'all' } = {}) {
  const rows = await svc.listProducts({ q, filter, limit: 100000 });
  if (!rows.length) throw userError('Tidak ada barang untuk dilaporkan (periksa pencarian / filter).');
  const now = localNow();
  const status = (p) => (p.floor_stock < 0 ? 'MINUS' : p.floor_stock === 0 ? 'HABIS' : p.floor_stock <= p.min_floor_alert ? 'MENIPIS' : 'AMAN');
  const zones = ['floor_stock', 'warehouse_stock', 'damaged_stock', 'shopee_stock'];
  const sum = (k) => rows.reduce((s, p) => s + (Number(p[k]) || 0), 0);
  const totalOf = (p) => zones.reduce((s, k) => s + (Number(p[k]) || 0), 0);
  const detail = rows.map((p, i) => [i + 1, p.sku, p.barcode, p.name, p.brand, p.category, p.unit_price,
    p.floor_stock, p.warehouse_stock, p.damaged_stock, p.shopee_stock, totalOf(p), p.min_floor_alert, status(p)]);
  detail.push(['', 'TOTAL', '', `${rows.length} barang`, '', '', '', ...zones.map(sum), rows.reduce((s, p) => s + totalOf(p), 0), '', '']);
  const store = await getSettings();
  const value = (k) => rows.reduce((s, p) => s + (Number(p[k]) || 0) * (Number(p.unit_price) || 0), 0);
  const ZN = [['Display Toko', 'floor_stock'], ['Gudang Utama', 'warehouse_stock'], ['Gudang BS', 'damaged_stock'], ['Gudang Shopee', 'shopee_stock']];
  const summary = [
    ['Toko', store.store_name || '-'],
    ['Waktu laporan', now.slice(0, 16)],
    ['Filter', STOCK_FILTER_LABEL[filter] || filter],
    ['Pencarian', String(q || '').trim() || '-'],
    ['Jumlah barang', rows.length],
    ['Display toko minus / habis / menipis', `${rows.filter((p) => status(p) === 'MINUS').length} / ${rows.filter((p) => status(p) === 'HABIS').length} / ${rows.filter((p) => status(p) === 'MENIPIS').length}`],
    [],
    ['Zona', 'Total Biji', 'Nilai (Harga Jual, Rp)'],
    ...ZN.map(([label, k]) => [label, sum(k), value(k)]),
    ['Total', zones.reduce((s, k) => s + sum(k), 0), zones.reduce((s, k) => s + value(k), 0)],
  ];
  const stamp = now.slice(0, 16).replace(/[-:]/g, '').replace(' ', '_');
  const filePath = await saveWorkbook({
    title: 'Simpan laporan stok',
    fileName: `Laporan_Stok_${stamp}.xlsx`,
    sheets: [
      { name: 'Laporan Stok', textCols: ['B', 'C'],
        headers: ['No', 'Kode Item', 'Barcode', 'Nama Barang', 'Merk', 'Kategori', 'Harga Jual', 'Display Toko', 'Gudang Utama', 'Gudang BS', 'Gudang Shopee', 'Total Stok', 'Min Display Toko', 'Status Display Toko'],
        rows: detail },
      { name: 'Ringkasan', headers: ['Laporan Stok', ''], rows: summary },
    ],
  });
  return filePath ? { path: filePath, count: rows.length } : null;
}

function saveTemplate({ title, fileName, sheet, headers, sample, textCols }) {
  return saveWorkbook({ title, fileName, sheets: [{ name: sheet, headers, rows: sample, textCols }] });
}

// ---------------------------------------------------------------- Cadangkan / pulihkan database
function requireLocalReports() {
  if (isClient()) throw userError('Laporan tutup shift ada di PC Server. Buka dari Pengaturan di PC Server.');
}

// Buka satu file laporan: didekripsi ke folder sementara lalu dibuka dengan program bawaan Windows
async function openReport({ folder, file } = {}) {
  requireLocalReports();
  const plainName = (s) => typeof s === 'string' && s !== '' && !/[\\/]|\.\./.test(s);
  if (!plainName(folder) || !plainName(file) || !/^Shift_/.test(folder) || !file.endsWith(reportCrypt.EXT)) throw userError('Nama laporan tidak valid.');
  const src = path.join(reportsRoot(), folder, file);
  if (!fs.existsSync(src)) throw userError('File laporan tidak ditemukan.');
  let data;
  try { data = reportCrypt.decrypt(reportKey(), fs.readFileSync(src)); } catch (err) { throw userError(err.message); }
  const out = path.join(OPEN_DIR, folder, file.slice(0, -reportCrypt.EXT.length));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, data);
  if (process.env.POS_NO_SHELL_OPEN !== '1') {
    const err = await shell.openPath(out);
    if (err) throw userError(`Tidak bisa membuka laporan: ${err}`);
  }
  return { path: out };
}

function requireLocalDb() {
  if (isClient()) throw userError('Komputer ini terhubung ke PC Server. Cadangkan / pulihkan database dilakukan di PC Server.');
}

async function backupDatabase() {
  requireLocalDb();
  const d = localNow().slice(0, 16).replace(/[-: ]/g, '');
  const r = await dialog.showSaveDialog(win, {
    title: 'Cadangkan database POS',
    defaultPath: path.join(app.getPath('documents'), `POS-Cadangan-${d}.db`),
    filters: [{ name: 'Database POS', extensions: ['db'] }],
  });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, db.exportBuffer());
  return r.filePath;
}

async function restoreDatabase() {
  requireLocalDb();
  const r = await dialog.showOpenDialog(win, {
    title: 'Pilih file cadangan database POS',
    filters: [{ name: 'Database POS', extensions: ['db'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const buffer = fs.readFileSync(r.filePaths[0]);
  const info = await Database.validateFile(buffer);
  const ok = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Pulihkan Database',
    message: 'Ganti seluruh data aplikasi dengan isi file cadangan ini?',
    detail: `${path.basename(r.filePaths[0])}\nBerisi ${info.products} barang, ${info.receptions} penerimaan, ${info.sales} baris penjualan shift.\n\nData saat ini akan disimpan dulu ke folder backup sebelum diganti.${device.mode === 'server' ? '\n\nKomputer yang terhubung ke server ini akan langsung memakai data ini.' : ''}`,
    buttons: ['Batal', 'Ya, Pulihkan'],
    defaultId: 0,
    cancelId: 0,
  });
  if (ok.response !== 1) return null;
  const res = await db.replaceWith(buffer, BACKUP_DIR);
  localSvc = createServices(db, secrets);
  svc = localSvc;
  session = null; // akun di data cadangan bisa berbeda → login ulang
  setTimeout(() => win.reload(), 300);
  return { file: r.filePaths[0], ...info, ...res };
}

// ---------------------------------------------------------------- Versi DEMO
function requireDemo() {
  if (!DEMO) throw userError('Hanya tersedia di versi DEMO.');
}

// Kembalikan data latihan ke kondisi awal (database dibuat ulang lalu diisi data contoh)
// Reset Program (hanya Admin, di PC Server / Mandiri): semua data toko dihapus seperti baru dipasang —
// barang, stok, transaksi, akun, pengaturan toko, mother base, draft penjualan, dan file laporan.
// Database dicadangkan dulu ke backup\sebelum-reset-*.db (bisa dipulihkan lewat "Pulihkan dari Cadangan").
// Pengaturan komputer ini (mode jaringan & printer di device.json) tetap.
async function resetProgram({ confirm, pin } = {}) {
  if (isClient()) throw userError('Komputer ini terhubung ke PC Server. Reset program dilakukan di PC Server.');
  if (DEMO) throw userError('Versi DEMO: gunakan tombol Reset Data Demo di layar login.');
  if (String(confirm || '').trim().toUpperCase() !== 'RESET') throw userError('Ketik RESET untuk melanjutkan.');
  let u = null;
  try { u = localSvc.verifyLogin({ name: session && session.name, pin }); } catch (_) { u = null; }
  if (!u || u.role !== 'admin') {
    await new Promise((r) => setTimeout(r, 800)); // memperlambat tebak-tebakan PIN
    throw userError('PIN Admin salah.');
  }
  if (localSvc.getShift()) throw userError('Shift masih berjalan. Tutup shift dulu agar penjualannya tersimpan dan terkirim.');
  const st = localSvc.mbStatus();
  const docs = Object.values(st.pending_docs || {}).reduce((a, b) => a + Number(b || 0), 0);
  if (st.ready && (st.pending_shifts || docs)) {
    throw userError(`Masih ada data yang belum terkirim ke kantor (${st.pending_shifts} shift, ${docs} dokumen). Tekan Kirim Sekarang di kartu Mother Base, lalu coba lagi.`);
  }
  const fresh = await Database.open(null);
  const res = await db.replaceWith(fresh.exportBuffer(), BACKUP_DIR, { prefix: 'sebelum-reset' });
  localSvc = createServices(db, secrets);
  svc = localSvc;
  // Data toko lain di komputer ini: draft penjualan & file laporan tutup shift
  try { fs.rmSync(path.join(DATA_DIR, 'drafts.json'), { force: true }); } catch (_) { /* dibiarkan */ }
  drafts = createDraftStore(DATA_DIR);
  const repRoot = reportsRoot();
  for (const d of fs.existsSync(repRoot) ? fs.readdirSync(repRoot) : []) {
    if (/^Shift_/.test(d)) { try { fs.rmSync(path.join(repRoot, d), { recursive: true, force: true }); } catch (_) { /* dicoba lagi saat pembersihan 7 hari */ } }
  }
  clearOpenDir();
  session = null;
  setTimeout(() => win && win.reload(), 300);
  return { backupFile: res.backupFile };
}

async function resetDemo() {
  requireDemo();
  const fresh = await Database.open(null);
  seedDemo(createServices(fresh));
  await db.replaceWith(fresh.exportBuffer(), null);
  localSvc = createServices(db, secrets);
  svc = localSvc;
  session = null;
  setTimeout(() => win.reload(), 300);
  return true;
}

// ---------------------------------------------------------------- Mode komputer & jaringan
async function connectionStatus() {
  const base = {
    mode: device.mode,
    port: Number(device.server_port) || DEFAULT_PORT,
    addresses: device.mode === 'server' ? lanAddresses() : [],
    server: device.mode === 'client' ? `${device.server_host}:${device.server_port}` : '',
    connected: true,
  };
  if (isClient()) {
    base.connected = await pingGudang();
    base.emergency = offline.summary();
    // Setelah update, PC Server & PC Kasir harus memakai versi yang sama
    base.version = APP_VERSION;
    base.server_version = serverVersion;
    base.version_mismatch = base.connected && serverVersion !== APP_VERSION;
    base.finding = !!finding;
    base.server_moved = serverMoved;
  }
  return base;
}

function deviceInfo() {
  return {
    mode: device.mode,
    server_host: device.server_host,
    server_port: Number(device.server_port) || DEFAULT_PORT,
    pair_key: device.pair_key,
    server_pair_key: device.server_pair_key,
    addresses: lanAddresses(),
  };
}

function normalizeHost(h) {
  const host = String(h || '').trim().replace(/^https?:\/\//, '').replace(/[:/].*$/, '');
  if (!/^[A-Za-z0-9.-]+$/.test(host)) throw userError('Alamat IP PC Server tidak valid. Contoh: 192.168.1.10');
  return host;
}

function normalizePort(p) {
  const port = Number(p || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw userError('Port harus angka 1024–65535.');
  return port;
}

async function testConnection({ host, port, key }) {
  const c = createRemoteClient({ host: normalizeHost(host), port: normalizePort(port), key: String(key || '').trim(), timeout: 5000 });
  const p = await c.ping();
  await c.rpc('meta', []); // memastikan kode pasangan benar
  return { store_name: p.store_name || '-' };
}

async function saveDeviceMode({ mode, host, port, key }) {
  if (DEMO) throw userError('Versi DEMO selalu berjalan Mandiri. Mode komputer diatur di aplikasi asli.');
  if (!MODES.includes(mode)) throw userError('Mode tidak dikenal.');
  const patch = { mode };
  if (mode === 'client') {
    patch.server_host = normalizeHost(host);
    patch.server_port = normalizePort(port);
    patch.pair_key = String(key || '').trim();
    if (!/^\d{6}$/.test(patch.pair_key)) throw userError('Kode pasangan harus 6 digit (lihat di Pengaturan PC Server).');
    await testConnection({ host: patch.server_host, port: patch.server_port, key: patch.pair_key });
  }
  if (mode === 'server') {
    patch.server_port = normalizePort(port);
    if (!device.server_pair_key) patch.server_pair_key = newPairKey();
  }
  device = saveDevice(DATA_DIR, patch);
  setTimeout(() => { app.relaunch(); app.exit(0); }, 400);
  return true;
}

// ---------------------------------------------------------------- Login & hak akses
async function authStatus() {
  const needsSetup = isClient()
    ? await viaGudang(() => svc.needsSetup(), () => false).catch(() => false)
    : svc.needsSetup();
  return { user: session, needsSetup, roles: ROLE_LABEL, demo: DEMO ? { accounts: DEMO_ACCOUNTS } : null };
}

async function login(a) {
  let u;
  try {
    u = isClient() ? await viaGudang(() => svc.verifyLogin(a), () => offline.verifyLogin(a)) : svc.verifyLogin(a);
  } catch (err) {
    await new Promise((r) => setTimeout(r, 800)); // memperlambat tebak-tebakan PIN
    throw err;
  }
  session = { id: u.id, name: u.name, role: u.role };
  return session;
}

// Akun pertama (database belum punya akun) selalu Admin
async function setupAdmin({ name, pin }) {
  if (!(await svc.needsSetup())) throw userError('Akun admin sudah dibuat. Silakan login.');
  await svc.saveUser({ name, pin, role: 'admin', active: true });
  if (isClient()) maintainOffline({ forceRefresh: true });
  return login({ name, pin });
}

async function saveUser(a) {
  const u = await svc.saveUser(a);
  if (isClient()) maintainOffline({ forceRefresh: true }); // PIN baru juga berlaku saat MODE DARURAT
  if (session && session.id === u.id) session = { id: u.id, name: u.name, role: u.role };
  return u;
}

const ALL = ['admin', 'gudang', 'manukan', 'kasir'];
const GUDANG = ['admin', 'gudang', 'manukan']; // Manukan = hak akses Gudang
const RETUR = ['admin', 'gudang']; // Retur Barang: tanpa Manukan
const KASIR = ['admin', 'kasir'];
// Bisa dipanggil tanpa login
const PUBLIC = new Set(['auth:status', 'auth:setup', 'auth:login', 'auth:logout', 'meta', 'app:status', 'app:info', 'demo:reset',
  'conn:find', 'conn:use']); // Cari PC Server: juga di layar login (PC Server tak terjangkau = login biasa mungkin gagal)
// Perintah yang tidak tercantum hanya untuk Admin
const ACCESS = {
  'settings:get': ALL, 'printer:list': ALL, 'stock:low': ALL, 'stock:shopee': ALL, 'window:fullscreen': ALL, 'shift:get': ALL,
  'products:list': ALL, 'products:categories': ALL, 'products:get': ALL, 'products:findByCode': ALL, 'products:search': ALL,
  'products:pullMaster': ALL,
  'products:stockReport': ALL, // Unduh Laporan Stok (Excel) dari Daftar Barang
  'mb:sendSales': KASIR,
  // Tambah / ubah / hapus barang & unduh template: hanya Admin (tidak tercantum = Admin). Gudang hanya lewat Import
  'products:import': GUDANG,
  'transfers:create': GUDANG, 'transfers:list': GUDANG, 'transfers:get': GUDANG,
  'returns:create': RETUR, 'returns:list': RETUR, 'returns:suppliers': RETUR, 'returns:shorts': RETUR, 'returns:pdf': RETUR, 'returns:ship': RETUR, 'returns:edit': RETUR, // Retur Barang ke supplier
  'receptions:create': GUDANG, 'receptions:list': GUDANG, 'receptions:get': GUDANG,
  'transfers:cancel': GUDANG, 'receptions:cancel': GUDANG, // batal dokumen dengan PIN Admin / PIN Pembatalan
  'receptions:template': GUDANG, 'receptions:importFile': GUDANG, 'receptions:import': GUDANG,
  // Stok opname manual (form scan) hanya Admin; Gudang hanya lewat template Excel (unduh → isi Fisik → import)
  'opname:list': GUDANG, 'opname:get': GUDANG, 'opname:template': GUDANG, 'opname:importFile': GUDANG, 'opname:import': GUDANG,
  'rcDrafts:list': GUDANG, 'rcDrafts:count': GUDANG, 'rcDrafts:create': GUDANG, 'rcDrafts:process': GUDANG, 'rcDrafts:delete': GUDANG,
  // Cetak Barcode: semua peran boleh mencetak (Kasir juga); mengubah desain label hanya Admin & Gudang
  'labels:designs': ALL, 'labels:saveDesign': GUDANG, 'labels:deleteDesign': GUDANG, 'labels:setDefault': GUDANG,
  'labels:fromReception': ALL, 'labels:receptions': ALL, 'labels:preview': ALL, 'labels:print': ALL,
  'printer:setLabel': ALL, // pilih printer label di Cetak Barcode (semua pengguna menu itu, bukan hanya Admin)
  'drafts:list': KASIR, 'drafts:save': KASIR, 'drafts:take': KASIR, 'drafts:delete': KASIR,
  'shift:open': KASIR, 'shift:summary': KASIR, 'shift:receipt': KASIR, 'shift:close': KASIR, 'shift:printRecap': KASIR,
  // Pesanan: semua peran boleh melihat (Gudang tahu barang yang perlu dipesan); membuat/mengambil/membatalkan = Kasir & Admin
  'orders:list': ALL, 'orders:get': ALL, 'orders:due': ALL,
  'orders:create': KASIR, 'orders:complete': KASIR, 'orders:cancel': KASIR, 'orders:print': KASIR, 'orders:reprint': KASIR, 'orders:addDeposit': KASIR,
  'sales:checkout': KASIR, 'receipt:print': KASIR, 'receipt:reprint': KASIR, 'receipt:void': KASIR,
  'drawer:open': KASIR, // buka laci kasir (tanpa transaksi, tidak dicatat)
};

function checkAccess(channel) {
  if (PUBLIC.has(channel)) return;
  if (!session) throw userError('Silakan login terlebih dahulu.');
  const allowed = ACCESS[channel] || ['admin'];
  if (!allowed.includes(session.role)) throw userError(`Akses ditolak untuk peran ${ROLE_LABEL[session.role]}.`);
}

// ---------------------------------------------------------------- IPC
const handlers = {
  'auth:status': () => authStatus(),
  'demo:reset': () => resetDemo(),
  'auth:setup': (a) => setupAdmin(a),
  'auth:login': (a) => login(a),
  'auth:logout': () => { session = null; return true; },
  'users:list': () => svc.listUsers(),
  'users:save': (a) => saveUser(a),
  'users:delete': (a) => svc.deleteUser(a),
  'drafts:list': () => drafts.list(),
  'drafts:save': (a) => drafts.save({ ...a, cashier: session.name }),
  'drafts:take': ({ id }) => drafts.take(id),
  'drafts:delete': ({ id }) => drafts.remove(id),

  'app:info': () => ({
    version: APP_VERSION,
    dbFile: isClient() ? `Di PC Server (${device.server_host}:${device.server_port})` : DB_FILE,
    mode: device.mode,
  }),
  // Hanya Admin (tidak tercantum di ACCESS): lokasi file laporan tidak boleh diketahui kasir
  'app:reportsDir': () => (isClient() ? 'Di PC Server (laporan tutup shift dibuat di sana)' : reportsRoot()),
  'app:status': () => connectionStatus(),
  // Laporan tutup shift terenkripsi: hanya Admin (tidak tercantum di ACCESS), hanya di PC pemilik database
  'reports:list': () => { requireLocalReports(); return reportCrypt.listReports(reportsRoot()); },
  'reports:open': (a) => openReport(a),
  'db:backup': () => backupDatabase(),
  'db:restore': () => restoreDatabase(),
  'app:reset': (a) => resetProgram(a), // hanya Admin (tidak tercantum di ACCESS)
  'db:openFolder': () => shell.openPath(DATA_DIR),

  // Mother base (hanya Admin; pengiriman berjalan di PC pemilik database)
  'mb:status': async () => ({ ...(await svc.mbStatus()), client: isClient(), demo: DEMO }),
  'mb:save': (a) => { requireLocalDb(); return { ...localSvc.mbSaveConfig(a), client: false, demo: DEMO }; },
  'mb:test': () => { requireLocalDb(); return mb.tes(); },
  'mb:sendNow': async () => {
    requireLocalDb();
    const result = await mb.kirim({ force: true });
    return { result, status: { ...localSvc.mbStatus(), client: false, demo: DEMO } };
  },
  'mb:pullMaster': async () => {
    requireLocalDb();
    const result = await mb.ambilMaster({ full: true });
    return { result, status: { ...localSvc.mbStatus(), client: false, demo: DEMO } };
  },
  'device:get': () => deviceInfo(),
  'device:test': (a) => testConnection(a),
  // Cari PC Server di jaringan toko (Pengaturan → Terhubung ke Server)
  'device:findServers': async ({ port, key } = {}) => findServers({
    port: normalizePort(port || device.server_port), key: String(key || device.pair_key || '').trim(), preferHost: device.server_host,
    ...(testSubnets() ? { subnets: testSubnets() } : {}),
  }),
  'device:save': (a) => saveDeviceMode(a),
  'conn:find': () => findServersHere(),
  'conn:use': (a) => useServerHere(a),
  'device:newKey': () => { device = saveDevice(DATA_DIR, { server_pair_key: newPairKey() }); return deviceInfo(); },
  meta: () => viaGudang(() => svc.meta(), () => offline.meta()),

  'settings:get': () => getSettings(),
  // PIN Pembatalan (hanya Admin): PIN untuk kepala toko menyetujui batal nota tanpa mengetahui PIN Admin
  'settings:voidPin': (a = {}) => svc.voidPinInfo({ reveal: !!a.reveal }),
  'settings:setVoidPin': (a) => svc.setVoidPin(a),
  'settings:clearVoidPin': () => svc.clearVoidPin(),
  // Beberapa pemegang PIN Pembatalan (nama & PIN masing-masing)
  'settings:saveVoidHolder': (a) => svc.saveVoidHolder(a),
  'settings:deleteVoidHolder': (a) => svc.deleteVoidHolder(a),
  'settings:save': async (a) => {
    defaultPrinterCache = null;
    const own = {};
    for (const k of PRINTER_KEYS) if (a[k] !== undefined) own[k] = ['auto_print', 'drawer_auto'].includes(k) ? (a[k] === true || a[k] === '1' ? '1' : '0') : String(a[k]);
    if (own.paper_width && !['58', '80'].includes(own.paper_width)) throw userError('Lebar kertas harus 58 mm atau 80 mm.');
    if (own.receipt_font_scale !== undefined && !FONT_SCALES.includes(own.receipt_font_scale)) throw userError('Ukuran huruf nota tidak dikenal.');
    if (own.receipt_offset !== undefined) {
      const o = Number(String(own.receipt_offset).replace(',', '.'));
      if (!Number.isFinite(o) || o < 0 || o > 10) throw userError('Geser cetakan nota harus 0–10 mm.');
      own.receipt_offset = String(o);
    }
    if (Object.keys(own).length) device = saveDevice(DATA_DIR, own);
    const shared = { ...a };
    for (const k of PRINTER_KEYS) delete shared[k];
    if (Object.keys(shared).length) await svc.saveSettings(shared);
    return getSettings();
  },

  'products:list': (a) => svc.listProducts(a),
  'products:stockReport': (a) => stockReport(a),
  'products:categories': () => svc.categories(),
  'products:get': ({ sku }) => viaGudang(() => svc.getProduct(sku), () => offline.getProduct(sku)),
  'products:findByCode': (a) => viaGudang(() => svc.findByCode(a), () => offline.findByCode(a)),
  'products:search': (a) => viaGudang(() => svc.searchProducts(a), () => offline.searchProducts(a)),
  'products:save': (a) => svc.saveProduct(a),
  'products:delete': (a) => svc.deleteProduct(a),
  'products:import': () => importProducts(),
  'products:template': () => saveTemplate({
    title: 'Simpan template import', fileName: 'Template_Import_Barang.xlsx', sheet: 'Barang',
    headers: TEMPLATE_HEADERS, sample: TEMPLATE_SAMPLE, textCols: ['A', 'B'],
  }),
  'receptions:template': () => saveTemplate({
    title: 'Simpan template import penerimaan', fileName: 'Template_Import_Penerimaan.xlsx', sheet: 'Penerimaan',
    headers: RECEPTION_TEMPLATE_HEADERS, sample: RECEPTION_TEMPLATE_SAMPLE, textCols: ['A', 'C'],
  }),
  'receptions:importFile': () => pickSheetRows('Pilih file import penerimaan'),
  'receptions:import': (a) => svc.importReceptions(a),
  'rcDrafts:list': () => svc.listReceptionDrafts(),
  'rcDrafts:count': () => svc.countReceptionDrafts(),
  'rcDrafts:create': (a) => svc.createReceptionDraft(a),
  'rcDrafts:process': (a) => svc.processReceptionDraft(a),
  'rcDrafts:delete': (a) => svc.deleteReceptionDraft(a),
  'stock:low': (a) => svc.lowStock(a),
  'window:fullscreen': ({ on } = {}) => { win.setFullScreen(!!on); },
  // Halaman Stok Shopee: saat MODE DARURAT memakai stok terakhir yang tersimpan di PC ini
  'stock:shopee': () => viaGudang(
    async () => ({ rows: await svc.listProducts({ filter: 'shopee', limit: 20000 }) }),
    () => ({ rows: offline.listShopee(), offline_at: offline.summary().cache_at }),
  ),

  'shift:get': async () => {
    if (!isClient()) return svc.getShift();
    if (!online && offline.hasCache()) return offline.getShift();
    const shift = await viaGudang(() => svc.getShift(), () => offline.getShift());
    if (online) offline.setShift(shift);
    return shift;
  },
  'shift:open': async (a) => {
    // Nama kasir di shift & nota = akun yang sedang login
    const shift = await svc.openShift({ ...a, cashier_name: session.name });
    if (isClient()) { offline.setShift(shift); maintainOffline({ forceRefresh: true }); }
    // Daftar barang & harga terbaru diambil di PC Server (tanpa menunggu; PC Server versi lama = dilewati)
    Promise.resolve().then(() => runMain('main.masterOnShiftOpen')).catch(() => {});
    return shift;
  },
  'shift:summary': () => svc.shiftSummary(),
  'shift:receipt': (a) => svc.receiptDetail(a),
  'shift:close': async (a) => {
    const r = await (isClient() ? closeShiftClient(a) : runMain('main.closeShift', a));
    // Rekap tercetak otomatis (ikut "Cetak nota otomatis"); gagal cetak tidak membatalkan tutup shift
    if (r && r.recap && (await getSettings()).auto_print !== '0') {
      try { await printShiftRecap(r.recap); } catch (err) { r.recap_print_error = err.message; }
    }
    return r;
  },
  'shift:printRecap': ({ recap } = {}) => printShiftRecap(recap, { reprint: true }),

  // Pesanan pelanggan (data di PC Server; cetak di printer komputer ini)
  'orders:list': (a) => svc.listOrders(a),
  'orders:get': (a) => svc.getOrder(a),
  'orders:due': () => svc.ordersDue(),
  'orders:create': async (a = {}) => {
    const o = await runMain('main.createOrder', { ...a, created_by: session.name });
    if ((await getSettings()).auto_print !== '0') {
      try { await printOrderOnce(o); } catch (err) { o.print_error = err.message; }
    }
    if (o.deposit > 0) autoDrawer(); // deposit masuk laci
    return o;
  },
  'orders:complete': async (a = {}) => {
    const r = await runMain('main.completeOrder', { ...a, done_by: session.name });
    if ((await getSettings()).auto_print !== '0') {
      try { await printReceiptOnce(r.receipt); } catch (err) { r.print_error = err.message; }
    }
    autoDrawer(); // sisa bayar pesanan
    return r;
  },
  // Tambah deposit (pesanan belum diambil): bukti tambah deposit tercetak (ikut "Cetak nota otomatis"), laci terbuka
  'orders:addDeposit': async (a = {}) => {
    const o = await runMain('main.addOrderDeposit', { ...a, by: session.name });
    if ((await getSettings()).auto_print !== '0') {
      try { await printOrder(o, { added: o.added }); } catch (err) { o.print_error = err.message; }
    }
    autoDrawer(); // uang deposit masuk laci
    return o;
  },
  'orders:cancel': async (a = {}) => {
    try {
      const o = await svc.cancelOrder({ ...a, requested_by: session.name });
      if (o && o.cancel_deposit === 'kembali') autoDrawer(); // deposit dikembalikan dari laci
      return o;
    } catch (err) {
      if (/PIN Admin \/ PIN Pembatalan salah/.test(err.message)) await new Promise((r) => setTimeout(r, 800)); // memperlambat tebak-tebakan PIN
      throw err;
    }
  },
  'orders:print': async ({ order_no } = {}) => printOrderOnce(await svc.getOrder({ order_no })), // cetak pertama saja
  'orders:reprint': (a) => reprintOrder(a), // perlu PIN Admin / PIN Pembatalan
  'products:pullMaster': () => runMain('main.pullMaster'),
  'mb:sendSales': () => runMain('main.sendSales'),
  'sales:checkout': async (a) => {
    const r = await (isClient() ? checkoutClient(a) : runMain('main.checkout', a));
    autoDrawer(); // uang tunai masuk laci
    return r;
  },
  'offline:markChecked': (a) => svc.markOfflineChecked(a),

  'printer:list': async () => (await win.webContents.getPrintersAsync()).map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault })),
  'receipt:print': (receipt) => printReceiptOnce(receipt), // cetak pertama; berikutnya harus lewat receipt:reprint
  'receipt:reprint': (a) => reprintReceipt(a),
  // Batal nota: kasir meminta, Admin menyetujui dengan PIN. Peminta diambil dari akun yang login, bukan dari layar.
  'receipt:void': async (a = {}) => {
    try {
      const v = await runMain('main.voidReceipt', { ...a, requested_by: session.name });
      autoDrawer(); // uang dikembalikan dari laci
      return v;
    } catch (err) {
      if (/PIN Admin \/ PIN Pembatalan salah/.test(err.message)) await new Promise((r) => setTimeout(r, 800)); // memperlambat tebak-tebakan PIN
      throw err;
    }
  },
  'receipt:test': () => printReceipt({ ...SAMPLE_RECEIPT, created_at: localNow() }),
  'drawer:open': () => openDrawerHere(),
  // Pratinjau nota di Pengaturan: tampilan sama dengan hasil cetak (font, ukuran huruf, geser)
  'receipt:preview': async ({ settings }) => {
    const s = { ...(await getSettings()), ...(settings || {}) };
    const rows = buildReceiptRows({ ...SAMPLE_RECEIPT, created_at: localNow() }, s);
    return { lines: buildReceiptLines({ ...SAMPLE_RECEIPT, created_at: localNow() }, s), ...receiptFragment(rows, s.paper_width, { offsetMm: s.receipt_offset, fontScale: s.receipt_font_scale }) };
  },

  'labels:designs': () => viaGudang(() => svc.listLabelDesigns(), () => offline.listLabelDesigns()),
  // PC Kasir: data darurat ikut diperbarui agar desain terbaru tetap bisa dicetak saat MODE DARURAT
  'labels:saveDesign': async (a) => { const r = await svc.saveLabelDesign(a); if (isClient()) maintainOffline({ forceRefresh: true }); return r; },
  'labels:deleteDesign': async (a) => { const r = await svc.deleteLabelDesign(a); if (isClient()) maintainOffline({ forceRefresh: true }); return r; },
  'labels:setDefault': async (a) => { const r = await svc.setDefaultLabelDesign(a); if (isClient()) maintainOffline({ forceRefresh: true }); return r; },
  'labels:fromReception': (a) => svc.labelItemsFromReception(a),
  'labels:preview': async ({ config, items, single }) => {
    const products = (await resolveLabelItems((items || []).map((i) => ({ ...i, copies: 1 })))).map((i) => i.product);
    return labelPreview(config, products.length ? products : [SAMPLE_PRODUCT], { single: !!single });
  },
  'labels:print': (a) => printLabels(a),
  // Printer label komputer ini (device.json). Hanya kunci ini — pengaturan lain tetap lewat settings:save (Admin)
  'printer:setLabel': async ({ name } = {}) => {
    const n = String(name ?? '').trim();
    if (n.length > 200) throw userError('Nama printer terlalu panjang.');
    device = saveDevice(DATA_DIR, { label_printer_name: n });
    return getSettings();
  },

  'transfers:create': (a) => svc.createTransferDoc(a),
  'transfers:list': (a) => svc.listTransferDocs(a),
  'transfers:get': (a) => svc.getTransferDoc(a),
  // Retur Barang ke supplier (dokumen RB-); detail & batal memakai transfers:get / transfers:cancel
  'returns:create': (a) => svc.createReturnDoc(a),
  'returns:list': (a = {}) => svc.listTransferDocs({ ...a, returns: true }),
  'returns:suppliers': () => svc.returnSuppliers(),
  'returns:shorts': (a) => svc.listReturnShorts(a),
  'returns:pdf': (a) => saveReturnPdf(a), // PDF Surat Retur Barang (A4) untuk dicetak
  // centang sudah dimuat / dikirim; batal centang perlu PIN Admin / PIN Pembatalan (PIN salah dijeda)
  'returns:ship': (a = {}) => withPinDelay(() => svc.markReturnShipped({ ...a, by: session.name })),
  // Ubah retur yang belum dikirim (PIN Admin / PIN Pembatalan); hapus = transfers:cancel
  'returns:edit': (a = {}) => withPinDelay(() => svc.editReturnDoc({ ...a, requested_by: session.name })),
  'transfers:cancel': (a = {}) => withPinDelay(() => svc.cancelTransferDoc({ ...a, requested_by: session.name })),
  'receptions:cancel': (a = {}) => withPinDelay(() => svc.cancelReception({ ...a, requested_by: session.name })),

  'receptions:create': (a = {}) => {
    if (!String(a.received_date || '').trim()) throw userError('Tanggal terima barang wajib diisi.');
    return svc.createReception(a);
  },
  'receptions:list': (a) => svc.listReceptions(a),
  // Pilihan "dari dokumen penerimaan" di Cetak Barcode (juga untuk Kasir, tanpa membuka menu Penerimaan)
  'labels:receptions': (a = {}) => svc.listReceptions({ limit: Math.min(Number(a.limit) || 50, 100) }),
  'receptions:get': (a) => svc.getReception(a),

  'opname:create': (a) => svc.createOpname(a),
  'opname:list': (a) => svc.listOpnames(a),
  'opname:get': (a) => svc.getOpname(a),
  'opname:template': async () => saveTemplate({
    title: 'Simpan template stok opname', fileName: `Opname_${localNow().slice(0, 10)}.xlsx`,
    sheet: 'Opname', headers: OPNAME_TEMPLATE_HEADERS, sample: await svc.opnameSheet(), textCols: ['A'],
  }),
  // Hasil opname boleh Excel / CSV, atau PDF hasil "Save as PDF" Excel dari template opname
  'opname:importFile': () => pickSheetRows('Pilih file hasil stok opname (Excel / CSV / PDF)', { pdf: { headers: OPNAME_TEMPLATE_HEADERS, keyHeader: 'Kode' } }),
  'opname:import': (a) => svc.importOpname(a),
};

ipcMain.handle('api', async (_e, channel, args) => {
  const h = handlers[channel];
  if (!h) return { ok: false, error: `Perintah tidak dikenal: ${channel}` };
  try {
    checkAccess(channel);
    return { ok: true, data: await h(args || {}) };
  } catch (err) {
    if (!err.userFacing) console.error(`[${channel}]`, err);
    let msg = err.message || String(err);
    if (/UNIQUE constraint failed: products\.barcode/.test(msg)) msg = 'Barcode sudah dipakai barang lain.';
    else if (/UNIQUE constraint failed/.test(msg)) msg = 'Data sudah ada (duplikat).';
    return { ok: false, error: msg, network: !!err.network };
  }
});

// ---------------------------------------------------------------- Jendela
function createWindow() {
  win = new BrowserWindow({
    width: 1366,
    height: 820,
    minWidth: 1100,
    minHeight: 680,
    backgroundColor: '#0f1115',
    title: DEMO ? 'POS Tri-Zone — DEMO (data latihan)' : 'POS Tri-Zone',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // Tampilkan jendela sekali saja. Cadangan bila ready-to-show tidak terpicu (mis. zoom halaman diubah sebelum
  // gambar pertama): setelah halaman selesai dimuat, atau paling lambat 5 detik setelah dibuat.
  let shown = false;
  const showWindow = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    win.maximize();
    win.show();
  };
  win.once('ready-to-show', showWindow);
  win.webContents.once('did-finish-load', () => setTimeout(showWindow, 300));
  setTimeout(showWindow, 5000);
  win.webContents.on('before-input-event', (_e, input) => {
    // Alat pengembang: Ctrl+Shift+I (F12 dipakai kasir untuk Uang Diterima)
    if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') win.webContents.toggleDevTools();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Hanya muat ulang halaman aplikasi sendiri (setelah login / keluar) yang diizinkan
  win.webContents.on('will-navigate', (e, url) => { if (url !== win.webContents.getURL()) e.preventDefault(); });
  // Halaman dimuat ulang (login / keluar) saat Stok Shopee terbuka: kembali ke ukuran jendela biasa
  win.webContents.on('did-finish-load', () => { if (win.isFullScreen()) win.setFullScreen(false); });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// Cadangan berkala: bila database rusak (mis. listrik padam), data yang hilang paling banyak sejak cadangan ini
function backupRecentNow(opts) {
  if (!db) return;
  try { db.backupRecent(BACKUP_DIR, opts); } catch (err) { console.error('[cadangan]', err.message); }
}

const pad2 = (n) => String(n).padStart(2, '0');
const fmtFileTime = (d) => `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}-${d.getFullYear()} ${pad2(d.getHours())}.${pad2(d.getMinutes())}`;

// Database tidak bisa dibuka karena rusak (mis. listrik padam saat menyimpan di versi lama): tawarkan pulih dari
// cadangan terbaru yang utuh. File rusak tidak dihapus (pos-rusak-….db). Hasil: true = dipulihkan & terbuka,
// 'closed' = pengguna memilih menutup aplikasi, false = tidak ada yang bisa dilakukan (tampilkan galat biasa).
// POS_AUTO_RECOVER=1 (uji): langsung pulihkan tanpa dialog.
async function offerDbRecovery(err) {
  if (isClient() || !isCorruptError(err) || !fs.existsSync(DB_FILE)) return false;
  const [c] = await Database.recoveryCandidates(BACKUP_DIR, { max: 1 });
  if (!c) return false;
  const when = fmtFileTime(c.time);
  const auto = process.env.POS_AUTO_RECOVER === '1';
  const pick = auto ? 0 : dialog.showMessageBoxSync({
    type: 'warning',
    title: 'Database rusak',
    message: 'Data toko di komputer ini rusak dan tidak bisa dibuka.',
    detail: 'Biasanya karena komputer mati mendadak (listrik padam) saat aplikasi sedang menyimpan.\n\n'
      + `Cadangan terbaru yang utuh: ${when} (${c.name}).\n`
      + 'Transaksi setelah waktu itu tidak ikut kembali: cek dan input ulang bila perlu. Jangan tutup shift sebelum dicek.\n\n'
      + 'File yang rusak tidak dihapus: disimpan sebagai pos-rusak-….db di folder data.',
    buttons: ['Pulihkan dari Cadangan', 'Tutup Aplikasi'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (pick !== 0) return 'closed';
  const { broken } = Database.restoreFrom(DB_FILE, c.file);
  console.error(`[pulihkan] database rusak disimpan sebagai ${broken}; dipulihkan dari ${c.name}`);
  await startup();
  if (!auto) {
    dialog.showMessageBoxSync({ type: 'info', title: 'Database dipulihkan', message: `Data dipulihkan dari cadangan ${when}.`,
      detail: 'Periksa transaksi, stok, dan shift setelah waktu itu.', buttons: ['OK'], noLink: true });
  }
  return true;
}

async function openLocalDatabase() {
  db = await Database.open(DB_FILE);
  db.backup(BACKUP_DIR);
  localSvc = createServices(db, secrets);
  svc = localSvc;
  if (DEMO && localSvc.needsSetup()) seedDemo(localSvc);
  mb = createMotherbase({ svc: localSvc, appVersion: APP_VERSION, demo: DEMO });
  localSvc.mbQueueHistory(); // shift di Riwayat Shift yang ditutup sebelum ada mother base
  // Migrasi sekali: pengaturan printer lama di database → device.json komputer ini
  if (!device._exists) {
    const old = localSvc.getSettings();
    const patch = {};
    for (const k of PRINTER_KEYS) if (old[k] !== undefined && old[k] !== '') patch[k] = old[k];
    device = saveDevice(DATA_DIR, patch);
  }
}

async function startup() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  drafts = createDraftStore(DATA_DIR);
  if (isClient()) {
    remote = createRemoteClient({ host: device.server_host, port: Number(device.server_port) || DEFAULT_PORT, key: device.pair_key, version: APP_VERSION });
    svc = remote.services;
    offline = createOfflineStore(DATA_DIR);
    // Cek cepat sebelum jendela dibuka: bila gudang mati, aplikasi langsung memakai data darurat
    await pingGudang(2000);
    if (!online) autoFindServer({ force: true }); // mungkin PC Server pindah alamat saat komputer mati
    setInterval(() => pingGudang(), 15000);
    return;
  }
  await openLocalDatabase();
  clearOpenDir();
  setInterval(backupRecentNow, RECENT_BACKUP_MS);
  // Laporan tutup shift disimpan 7 hari terakhir; yang lebih lama dihapus (saat start, tiap jam, dan setiap tutup shift)
  pruneReportsNow();
  // Laporan dari versi sebelumnya (belum terenkripsi) ikut diamankan
  try {
    const n = reportCrypt.encryptExisting(reportsRoot(), reportKey());
    if (n) console.log(`[laporan] ${n} file laporan lama dienkripsi`);
  } catch (err) { console.error('[laporan] enkripsi file lama gagal:', err.message); }
  // Riwayat shift lebih lama dari 4 hari dihapus saat start & tiap jam (juga setiap tutup shift).
  const pruneHistory = () => {
    try { localSvc.pruneShiftHistory(); } catch (err) { console.error('[riwayat shift]', err); }
    pruneReportsNow();
  };
  pruneHistory();
  setInterval(pruneHistory, 60 * 60 * 1000);
  // Mother base: kirim data yang menunggu / berubah sekali setelah aplikasi dibuka, lalu tiap 30 menit
  // (tutup shift mengirim langsung). Master barang TIDAK diambil berkala: hanya saat buka shift
  // (pullMasterOnShiftOpen) atau tombol manual. Semua berjalan di latar dan tidak menghentikan kasir.
  const mbTick = () => mb.tick({ pullMaster: false }).catch((err) => console.error('[mother base]', err));
  setTimeout(mbTick, 20 * 1000);
  setInterval(mbTick, MB_SEND_EVERY_MS);
  // Permintaan dari homebase (Tarik data terbaru / stock opname dari kantor): dicek tiap 5 menit (satu RPC kecil)
  const mbCekPermintaan = () => mb.cekPermintaan()
    .then((r) => {
      for (const o of r.opname || []) if (o.baru) console.log(`[mother base] opname kantor ${o.no_dok} diterapkan: ${o.no_op || 'tidak ada barang yang dikenal'}`);
      const err = r.opnameError || r.laporError || r.kirimError;
      if (err) console.error('[mother base] permintaan kantor:', err);
    })
    .catch((err) => console.error('[mother base] cek permintaan:', err.message));
  setInterval(mbCekPermintaan, MB_CEK_PERMINTAAN_MS);
  if (device.mode === 'server' && !DEMO) {
    if (!device.server_pair_key) device = saveDevice(DATA_DIR, { server_pair_key: newPairKey() });
    const port = Number(process.env.POS_SERVER_PORT || device.server_port) || DEFAULT_PORT;
    try {
      server = await startServer({
        port,
        host: process.env.POS_SERVER_HOST || '0.0.0.0',
        getKey: () => device.server_pair_key,
        call: serverCall,
        info: () => ({ store_name: localSvc.getSettings().store_name, version: APP_VERSION }),
      });
    } catch (err) {
      dialog.showErrorBox('Server jaringan gagal dijalankan', `${err.message}\n\nAplikasi tetap berjalan, tetapi komputer lain belum bisa terhubung.`);
    }
  }
}

if (!app.requestSingleInstanceLock()) {
  // Satu file database hanya boleh dibuka oleh satu jendela aplikasi
  app.quit();
} else {
  app.on('second-instance', () => {
    // Dibuka lagi saat sudah berjalan: tampilkan jendela yang ada (juga bila masih tersembunyi)
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) { win.maximize(); win.show(); }
      win.focus();
    }
  });
  app.whenReady().then(async () => {
    try {
      await startup();
    } catch (err) {
      const recovered = await offerDbRecovery(err).catch((e) => { console.error('[pulihkan]', e); return false; });
      if (recovered !== true) {
        if (recovered !== 'closed') dialog.showErrorBox('Database gagal dibuka', `${DB_FILE}\n\n${err.message}`);
        app.quit();
        return;
      }
    }
    Menu.setApplicationMenu(null);
    createWindow();
    setTimeout(warmDrawer, 3000);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    backupRecentNow(); // cadangan saat aplikasi ditutup
    if (drawerWorker) drawerWorker.stop();
    if (server) server.close();
    clearOpenDir();
  });
}

module.exports = { getServices: () => localSvc || svc, getMotherbase: () => mb };
