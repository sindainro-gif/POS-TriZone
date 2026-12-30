'use strict';
// Uji aplikasi web mother base di browser (Playwright + Chromium) terhadap server dev
// dengan database contoh baru. Tidak memakai internet: supabase-js & SheetJS dilayani lokal,
// asisten AI memakai Claude tiruan.
//
//   MB_DATABASE_URL=postgres://.../mb_web_uji node motherbase/test/web.test.js [folder-tangkapan-layar]
// Database di MB_DATABASE_URL DIBUAT ULANG.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');
const XLSX = require('xlsx');
const { chromium } = require('playwright');
const { createServer, signJwt } = require('../dev/server');
const { buatDataDemo } = require('../dev/data-demo');

const OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'mb-web-uji'));
fs.mkdirSync(OUT, { recursive: true });
let lulus = 0;
const ok = (n) => { lulus++; console.log('  ✓', n); };

function fileAccurate() {
  const W = 20;
  const baris = (isi) => { const r = new Array(W).fill(null); for (const [i, v] of Object.entries(isi)) r[i] = v; return r; };
  const tgl = (d) => (Date.UTC(...d.split('-').map((x, i) => (i === 1 ? Number(x) - 1 : Number(x)))) - Date.UTC(1899, 11, 30)) / 864e5;
  const h = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const rows = [
    baris({ 1: 'PT CONTOH KANTOR' }), baris({ 1: 'Rincian Pengiriman Pesanan' }), baris({ 1: 'Dari 01 Nov 2026 s/d 16 Nov 2026' }), baris({ 1: 'Cabang : [Semua Cabang]' }),
    baris({ 2: 'Nomor #', 4: ':', 5: 'DO.UJI.WEB.1', 9: 'Pelanggan', 11: ':', 13: 'Malang Special' }), baris({ 2: 'Tanggal', 4: ':', 5: tgl(h) }),
    baris({ 3: 'Kode #', 7: 'Nama Barang', 12: 'Kuantitas', 15: 'Satuan' }),
    baris({ 3: 'PLJ-003', 7: 'Keranjang Cucian', 12: 1, 15: 'Coly' }), baris({ 3: 'RTN-002', 7: 'Keset Zig Zag', 12: 10, 15: 'Pcs' }), baris({ 12: 11 }),
    baris({}), baris({ 1: 'ACCURATE Accounting System Report' }), baris({ 1: 'Halaman 1', 17: ' dari 1' }),
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Rincian');
  const f = path.join(OUT, 'Rincian_Pengiriman_uji.xlsx');
  XLSX.writeFile(wb, f);
  return f;
}

// PDF teks sederhana: halaman = [[[str, x, y], ...]] (Helvetica 8pt, tiap teks di posisi pasti)
function pdfTeks(halaman) {
  const obj = [];
  const tambah = (s) => { obj.push(s); return obj.length; };
  tambah('<< /Type /Catalog /Pages 2 0 R >>');
  tambah(''); // Pages, diisi nanti
  const font = tambah('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const items of halaman) {
    const isi = items.map(([s, x, y]) => `BT /F1 8 Tf 1 0 0 1 ${x} ${y} Tm (${String(s).replace(/[\\()]/g, (c) => `\\${c}`)}) Tj ET`).join('\n');
    const c = tambah(`<< /Length ${Buffer.byteLength(isi, 'latin1')} >>\nstream\n${isi}\nendstream`);
    kids.push(tambah(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  obj[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const off = [];
  obj.forEach((o, i) => { off.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${obj.length + 1}\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${obj.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

(async () => {
  const dbUrl = process.env.MB_DATABASE_URL;
  if (!dbUrl) { console.log('Isi MB_DATABASE_URL (database ini dibuat ulang).'); process.exit(2); }
  const demo = { toko: {} }; // Trizone contoh per toko: dipakai untuk menjawab permintaan homebase
  await buatDataDemo(dbUrl, demo);
  const pool = new Pool({ connectionString: dbUrl });
  const jwtSecret = crypto.randomBytes(32).toString('hex');
  const anonKey = signJwt({ role: 'anon' }, jwtSecret);
  const Anthropic = require('@anthropic-ai/sdk');
  const server = createServer({ pool, jwtSecret, anonKey, anthropicFactory: () => new Anthropic({ apiKey: 'tiruan', fetch: require('../dev/claude-tiruan').fetchTiruan }) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const kesalahan = [];
  let page;
  const baru = async (opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true, ...opts });
    const p = await ctx.newPage();
    p.on('console', (m) => { if (m.type() === 'error') kesalahan.push(`${m.text()}`); });
    p.on('pageerror', (e) => kesalahan.push(`pageerror: ${e.message}`));
    p.on('response', async (r) => {
      if (r.status() >= 400 && !/favicon/.test(r.url())) kesalahan.push(`HTTP ${r.status()} ${r.request().method()} ${r.url().replace(BASE, '')} ${(await r.text().catch(() => '')).slice(0, 300)}`);
    });
    return p;
  };
  const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`), fullPage: true });
  const tunggu = (ms) => page.waitForTimeout(ms);
  const db = (sql, p) => pool.query(sql, p).then((r) => r.rows);
  const masuk = async (email, pass) => {
    await page.goto(BASE);
    await page.fill('#lgEmail', email);
    await page.fill('#lgPass', pass);
    await page.click('#lgBtn');
    await page.waitForSelector('#isi .page-head', { timeout: 10000 });
  };
  const buka = async (hal) => {
    await page.click(`.nav a[data-h="${hal}"]`);
    await page.waitForFunction(() => !document.querySelector('#isi > .kosong'));
    await tunggu(400);
  };
  // Tunggu sampai satu baris di database berisi nilai yang diharapkan (notifikasi lama bisa masih tampil)
  const tungguDb = async (sql, harap, ms = 10000) => {
    const akhir = Date.now() + ms;
    let isi;
    while (Date.now() < akhir) {
      isi = Object.values((await db(sql))[0] || {});
      if (JSON.stringify(isi) === JSON.stringify(harap)) return;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.deepStrictEqual(isi, harap);
  };
  // Tunggu notifikasi yang cocok (notifikasi lama bisa masih tampil)
  const toastCocok = async (re) => {
    await page.waitForFunction((src) => [...document.querySelectorAll('.toast')].some((t) => new RegExp(src).test(t.textContent)), re.source, { timeout: 10000 })
      .catch(async () => { throw new Error(`Notifikasi /${re.source}/ tidak muncul. Ada: ${await page.$$eval('.toast', (x) => x.map((e) => e.textContent).join(' | '))}`); });
  };

  try {
    page = await baru();
    await page.goto(BASE);
    await page.fill('#lgEmail', 'owner@contoh.local');
    await page.fill('#lgPass', 'salah');
    await page.click('#lgBtn');
    await page.waitForSelector('#lgErr:not(.hidden)');
    assert.match(await page.textContent('#lgErr'), /salah/);
    await shot('00-login-salah');
    ok('login dengan kata sandi salah ditolak dengan pesan jelas');

    await masuk('owner@contoh.local', 'owner123');
    await page.waitForSelector('#rkStat .stat');
    await page.waitForSelector('#rkPerhatian li a');
    const stat = await page.$$eval('#rkStat .nilai', (x) => x.map((e) => e.textContent));
    assert.match(stat[0], /^Rp [\d.]+$/);
    assert.ok(await page.$('#rkChart svg rect.bar'));
    const perhatian = await page.textContent('#rkPerhatian');
    assert.match(perhatian, /surat jalan perlu dicek/);
    assert.match(perhatian, /stok opname menunggu review/);
    assert.match(perhatian, /usulan PO menunggu persetujuan Anda/);
    assert.match(perhatian, /3 nota dibatalkan dalam 7 hari terakhir/);
    assert.match(perhatian, /1 pesanan pelanggan lewat tanggal ambil/);
    assert.strictEqual((await page.$$('#rkToko tbody tr')).length, 10);
    // Per toko: tanpa QRIS & Transfer; Omzet Special + Houseware (+ Lainnya) = Total Omzet
    const kepalaToko = await page.$$eval('#rkToko thead th', (x) => x.map((th) => th.textContent.trim()));
    assert.deepStrictEqual(kepalaToko, ['Toko', 'Transaksi', 'Tunai', 'Pembatalan', 'Omzet Special', 'Omzet Houseware', 'Omzet Lainnya', 'Total Omzet', 'Data terakhir masuk']);
    const rpAngka = (x) => Number(x.replace(/[^0-9-]/g, '') || 0);
    const barisToko = await page.$$eval('#rkToko tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    assert.ok(barisToko.every((r) => rpAngka(r[4]) + rpAngka(r[5]) + rpAngka(r[6]) === rpAngka(r[7])), barisToko.map((r) => r.join('|')).join('; '));
    await shot('01-ringkasan');
    await page.selectOption('#perPilih', '30');
    await page.waitForTimeout(600);
    await shot('01b-ringkasan-30-hari');
    ok('ringkasan: omzet, grafik harian, perlu perhatian (SJ, SO, PO), 10 toko');

    await buka('penjualan');
    for (const t of ['produk', 'tren', 'abc', 'kasir', 'harian', 'batal']) {
      await page.click(`#pjTab [data-t="${t}"]`);
      await page.waitForFunction(() => !document.querySelector('#pjIsi .kosong') || /Tidak ada/.test(document.querySelector('#pjIsi').textContent));
      await tunggu(250);
      assert.ok((await page.$$('#pjIsi tbody tr')).length > 0, `tab ${t} kosong`);
      if (t === 'tren') await shot('02-penjualan-tren');
      if (t === 'harian') {
        assert.match(await page.textContent('#pjIsi'), /Pembatalan[\s\S]*1 nota/);
        // Demo: kategori Plastik / Rotan → semua masuk Omzet Lainnya; Special + Houseware + Lainnya = Total Omzet
        const kepalaHari = await page.$$eval('#pjIsi thead th', (x) => x.map((th) => th.textContent.trim()));
        assert.deepStrictEqual(kepalaHari, ['Tanggal', 'Transaksi', 'Pembatalan', 'Omzet Special', 'Omzet Houseware', 'Omzet Lainnya', 'Total Omzet']);
        const angkaRp = (x) => Number(x.replace(/[^\d-]/g, '') || 0);
        const barisHari = await page.$$eval('#pjIsi tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
        assert.ok(barisHari.every((r) => angkaRp(r[3]) + angkaRp(r[4]) + angkaRp(r[5]) === angkaRp(r[6])), barisHari.map((r) => r.join('|')).join('\n'));
        await shot('02c-penjualan-per-hari');
      }
    }
    // Pembatalan: Malang (5 hari lalu), Tropodo (2 hari lalu, shift tertutup) dan hari ini (shift berjalan)
    const batal = await page.$$eval('#pjBatalNota tbody tr', (x) => x.map((tr) => tr.textContent));
    assert.strictEqual(batal.length, 3);
    assert.ok(batal.every((b) => /BTL-\d{8}-\d{4}/.test(b) && /Rina/.test(b) && /Bu Sari/.test(b)), batal.join('\n'));
    assert.ok(batal.some((b) => /Salah ambil barang/.test(b)) && batal.some((b) => /Pelanggan batal beli/.test(b)));
    await shot('02b-penjualan-pembatalan');
    await page.click('#pjBatalNota tbody tr.klik');
    await page.waitForSelector('.modal');
    const rinci = await page.textContent('.modal');
    assert.match(rinci, /Disetujui oleh \(PIN\)\s*Bu Sari/);
    assert.match(rinci, /Diminta oleh\s*Rina/);
    assert.match(rinci, /Toples 2 Liter/);
    await shot('02c-rincian-pembatalan');
    await page.click('.modal-kaki .btn.primary');
    assert.strictEqual(await page.$('.modal'), null);
    await page.selectOption('#pjToko', 'TRP');
    await tunggu(500);
    assert.strictEqual((await page.$$('#pjBatalNota tbody tr')).length, 2);
    const [{ n: struk }] = await db("select count(distinct no_struk)::int n from penjualan where no_struk like 'BTL-%'");
    assert.strictEqual(struk, 3);
    ok('penjualan: per produk, naik/turun, ABC, per kasir, per hari, pembatalan (rincian & penyetuju); filter toko');

    // Pembatalan per toko & per nota di Penjualan → Pembatalan (menu Pembatalan Nota sudah dihapus)
    assert.ok(!(await page.$$eval('.nav a[data-h]', (a) => a.map((x) => x.dataset.h))).includes('pembatalan'), 'menu Pembatalan Nota dihapus');
    await page.selectOption('#pjToko', '');
    await page.waitForFunction(() => document.querySelectorAll('#pjBatalNota tbody tr').length === 3);
    const perToko = await page.$$eval('#pjBatalToko tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    assert.deepStrictEqual(perToko.map((r) => [r[0].slice(0, 3), r[1]]).sort(), [['MLG', '1'], ['TRP', '2']]);
    assert.ok(perToko.every((r) => /%/.test(r[4]) && r[5] !== '-'), JSON.stringify(perToko));
    assert.match(await page.textContent('#pjBatalRingkas'), /3 nota dibatalkan/);
    await shot('02d-penjualan-pembatalan-per-toko');
    const [csvToko] = await Promise.all([page.waitForEvent('download'), page.click('#pjCsvBatalToko')]);
    assert.match(csvToko.suggestedFilename(), /^pembatalan_per_toko_/);
    await page.click('#pjBatalToko tr.klik:has-text("TRP")');
    await page.waitForFunction(() => document.querySelectorAll('#pjBatalNota tbody tr').length === 2);
    assert.strictEqual(await page.$eval('#pjToko', (x) => x.value), 'TRP');
    assert.match(await page.textContent('#pjBatalJudulNota'), /TRP \(2\)/);
    const [csvNota] = await Promise.all([page.waitForEvent('download'), page.click('#pjCsv')]);
    const fNota = path.join(OUT, csvNota.suggestedFilename());
    await csvNota.saveAs(fNota);
    const isiCsv = fs.readFileSync(fNota, 'utf8');
    assert.match(isiCsv, /Nota asal;.*Diminta oleh;Disetujui oleh/);
    assert.strictEqual(isiCsv.trim().split(/\r?\n/).length, 3);
    await page.selectOption('#pjToko', '');
    // Alamat lama #pembatalan membuka Penjualan → Pembatalan
    await page.click('.nav a[data-h="ringkasan"]');
    await page.waitForSelector('#rkToko tbody tr');
    await page.evaluate(() => { S.tabPenjualan = 'produk'; location.hash = 'pembatalan'; });
    await page.waitForSelector('#pjBatalNota');
    assert.strictEqual(await page.$eval('.nav a.aktif', (a) => a.dataset.h), 'penjualan');
    assert.strictEqual(await page.$eval('#pjTab .aktif', (b) => b.dataset.t), 'batal');
    await page.evaluate(() => { S.tabPenjualan = 'produk'; });
    ok('pembatalan nota di Penjualan: per toko (jumlah, nilai, % batal) & per nota, klik toko = filter, CSV per toko & per nota; menu Pembatalan Nota dihapus, #pembatalan diarahkan');

    // Penjualan → Per nota: semua nota periode ini, status batal, cari, rincian, CSV rincian barang
    await buka('penjualan');
    await page.click('#pjTab [data-t="nota"]');
    await page.waitForSelector('#pjNotaRingkas');
    const perNota = await page.evaluate(() => periode());
    const [{ n: jumlahNota, total: totalNota, baris: barisNotaDb }] = await db(`select count(distinct (kode_toko, shift_uid, no_struk))::int n, sum(subtotal)::bigint total, count(*)::int baris
      from penjualan where tanggal between '${perNota.dari}' and '${perNota.sampai}'`);
    assert.ok(jumlahNota > 3, String(jumlahNota));
    assert.strictEqual((await page.$$('#pjNota tbody tr')).length, jumlahNota);
    const ringNota = await page.textContent('#pjNotaRingkas');
    assert.strictEqual(Number(ringNota.match(/^\s*([\d.]+) nota/)[1].replace(/\./g, '')), jumlahNota);
    assert.strictEqual(Number(ringNota.match(/total Rp\s*([\d.]+)/)[1].replace(/\./g, '')), Number(totalNota));
    const notaTeks = await page.$$eval('#pjNota tbody tr', (x) => x.map((tr) => tr.textContent));
    assert.strictEqual(notaTeks.filter((t) => /Dibatalkan/.test(t)).length, 3, notaTeks.join('\n'));
    assert.strictEqual(notaTeks.filter((t) => /Pembatalan/.test(t)).length, 3);
    assert.deepStrictEqual(await page.$$eval('#pjNota thead th', (x) => x.map((th) => th.textContent.trim())),
      ['Waktu', 'Toko', 'No. nota', 'Kasir', 'Bayar', 'Barang', 'Qty (Biji)', 'Total', 'Status']);
    await shot('02f-penjualan-per-nota');
    // Cari nomor BTL- → satu nota; klik = rincian barang
    const noBtl = notaTeks.find((t) => /Pembatalan/.test(t)).match(/BTL-\d{8}-\d{4}/)[0];
    await page.fill('#pjCari', noBtl.toLowerCase());
    await page.waitForFunction(() => document.querySelectorAll('#pjNota tbody tr').length === 1);
    await page.click('#pjNota tbody tr.klik');
    await page.waitForSelector('.modal');
    const rinciNota = await page.textContent('.modal');
    assert.match(rinciNota, new RegExp(`Nota ${noBtl}`));
    assert.match(rinciNota, /Status\s*Pembatalan nota INV-/);
    assert.match(rinciNota, /Disetujui oleh \(PIN\)\s*Bu Sari/);
    assert.match(rinciNota, /barang minus/);
    await shot('02g-rincian-nota');
    await page.click('.modal-kaki .btn.primary');
    // Cari barang: semua nota yang berisi Toples
    await page.fill('#pjCari', 'toples');
    await page.waitForFunction(() => /berisi "toples"/.test(document.querySelector('#pjNotaRingkas')?.textContent || ''));
    const [{ n: notaToples }] = await db(`select count(distinct (kode_toko, shift_uid, no_struk))::int n from penjualan
      where tanggal between '${perNota.dari}' and '${perNota.sampai}' and nama ilike '%toples%'`);
    assert.ok(notaToples > 0);
    assert.strictEqual((await page.$$('#pjNota tbody tr')).length, notaToples);
    await page.fill('#pjCari', '');
    await page.waitForFunction((n) => document.querySelectorAll('#pjNota tbody tr').length === n, jumlahNota);
    const [csvBaris] = await Promise.all([page.waitForEvent('download'), page.click('#pjCsvBarisNota')]);
    const fBaris = path.join(OUT, csvBaris.suggestedFilename());
    await csvBaris.saveAs(fBaris);
    const barisCsv = fs.readFileSync(fBaris, 'utf8').trim().split(/\r?\n/);
    assert.match(barisCsv[0], /Waktu;Toko;No\. nota;Kasir;Bayar;Baris;SKU;Nama;Qty \(Biji\);Harga;Subtotal;Status nota/);
    assert.strictEqual(barisCsv.length - 1, barisNotaDb);
    assert.ok(barisCsv.some((r) => /^.*;BTL-\d{8}-\d{4};.*;-\d/.test(r) && /Pembatalan nota INV-/.test(r)), 'baris minus nota pembatalan');
    const [csvDaftar] = await Promise.all([page.waitForEvent('download'), page.click('#pjCsv')]);
    assert.match(csvDaftar.suggestedFilename(), /^penjualan_nota_/);
    await page.evaluate(() => { S.tabPenjualan = 'produk'; });
    ok('penjualan per nota: semua nota & total periode ini, status dibatalkan / pembatalan, cari nomor & nama barang, rincian nota, CSV rincian barang = baris penjualan');

    // Pesanan pelanggan dari toko
    await buka('pesanan');
    await page.waitForFunction(() => document.querySelectorAll('#psIsi tbody tr').length === 2);
    const belumDiambil = await page.$$eval('#psIsi tbody tr', (x) => x.map((tr) => tr.textContent));
    assert.ok(belumDiambil.every((r) => /TRP/.test(r)) && belumDiambil.some((r) => /Pak Joko/.test(r) && /lewat/.test(r)), belumDiambil.join('|'));
    assert.match(await page.textContent('#psRingkas'), /2 belum diambil, 1 lewat tanggal ambil · deposit tertahan Rp 150\.000/);
    await shot('02e-pesanan-pelanggan');
    await page.selectOption('#psStatus', '');
    await page.waitForFunction(() => document.querySelectorAll('#psIsi tbody tr').length === 4);
    await page.selectOption('#psToko', 'MLG');
    await page.waitForFunction(() => document.querySelectorAll('#psIsi tbody tr').length === 1);
    assert.match(await page.textContent('#psIsi'), /Bu Dewi[\s\S]*Diambil/);
    await page.selectOption('#psToko', '');
    await page.fill('#psCari', 'sri');
    await page.waitForFunction(() => document.querySelectorAll('#psIsi tbody tr').length === 1);
    await page.click('#psIsi tr.klik');
    await page.waitForSelector('.modal');
    const rincianPs = await page.textContent('.modal');
    assert.match(rincianPs, /Tidak jadi beli/);
    assert.match(rincianPs, /Dikembalikan ke pelanggan/);
    assert.match(rincianPs, /Bu Sari/);
    assert.match(rincianPs, /PLJ-002/);
    await page.click('.modal .tutup');
    const [csvPs] = await Promise.all([page.waitForEvent('download'), page.click('#psCsv')]);
    assert.match(csvPs.suggestedFilename(), /^pesanan_semua_/);
    await page.fill('#psCari', '');
    await page.selectOption('#psStatus', 'baru');
    ok('pesanan pelanggan: belum diambil (tanda lewat, deposit tertahan), semua status, filter toko & cari, rincian batal, CSV');

    const menuKantor = await page.$$eval('.nav a[data-h]', (a) => a.map((x) => x.dataset.h));
    assert.ok(menuKantor.includes('stok') && menuKantor.indexOf('shopee') === menuKantor.indexOf('stok') + 1 && menuKantor.indexOf('penyesuaian') === menuKantor.indexOf('stok') + 2 && !menuKantor.includes('opname'), 'Stock Opname ada di menu Penyesuaian');
    // Alamat lama #opname membuka tab Opname dari kantor di menu Penyesuaian
    await page.evaluate(() => { location.hash = 'opname'; });
    await page.waitForSelector('#okToko');
    assert.strictEqual(await page.$eval('.nav a.aktif', (a) => a.dataset.h), 'penyesuaian');
    assert.match(await page.textContent('#isi h1'), /Penyesuaian/);
    assert.strictEqual(await page.$eval('#stTab .aktif', (b) => b.dataset.t), 'kantor');
    assert.deepStrictEqual(await page.$$eval('#stTab [data-t]', (b) => b.map((x) => x.dataset.t)), ['kantor', 'sesuai', 'so', 'selisih']);
    await shot('03-stok-tab-opname');
    await page.click('#stTab [data-t="so"]');
    await page.waitForSelector('[data-so] [data-aksi="DISETUJUI"]');
    await shot('03-review-so');
    await page.click('[data-so] [data-aksi="DISETUJUI"]');
    await page.fill('#soCat', 'Sudah dicek ulang');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/disetujui/);
    await tunggu(500);
    assert.strictEqual((await db("select count(*)::int n from stok_opname_review where status = 'DISETUJUI' and catatan = 'Sudah dicek ulang' and direview_oleh is not null"))[0].n, 1);
    await page.click('#stTab [data-t="selisih"]');
    await tunggu(500);
    await shot('03b-selisih-trizone');
    ok('stock opname: SO disetujui dengan catatan (tercatat penyetujunya), selisih vs Trizone');

    // Opname dari kantor: tarik stok → unduh template → hitung → upload → kirim → toko menerapkan
    const trp = demo.toko.TRP;
    await page.evaluate(() => { PANTAU.ms = 300; });
    await page.click('#stTab [data-t="kantor"]');
    await page.waitForSelector('#okToko');
    await page.selectOption('#okToko', 'TRP');
    await page.waitForFunction(() => /Stok di template/.test(document.querySelector('#okStokPer').textContent));
    await page.click('#okTarik');
    await toastCocok(/Permintaan dikirim ke TRP/);
    await tungguDb("select minta_update_at is not null from toko_status where kode_toko = 'TRP'", [true]);
    assert.match(await page.textContent('#okTarik'), /Menunggu toko/);
    const tarik = await trp.mb.cekPermintaan(); // Trizone TRP memeriksa permintaan (tiap 5 menit di toko)
    assert.ok(tarik.minta && tarik.kirim, JSON.stringify(tarik));
    await toastCocok(/Data terbaru TRP sudah masuk/);
    await page.waitForFunction(() => /Tarik stok terbaru/.test(document.querySelector('#okTarik').textContent));
    await page.waitForFunction(() => /Stok di template/.test(document.querySelector('#okStokPer').textContent));

    await page.selectOption('#okKategori', 'Plastik');
    const [tpl] = await Promise.all([page.waitForEvent('download'), page.click('#okUnduh')]);
    assert.match(tpl.suggestedFilename(), /^Opname_TRP_\d{12}_Plastik\.xlsx$/);
    const isiTpl = XLSX.utils.sheet_to_json(XLSX.readFile(await tpl.path()).Sheets.Opname, { defval: '' });
    assert.deepStrictEqual(Object.keys(isiTpl[0]), ['Kategori', 'Satuan_Masuk', 'Isi_Coly', 'Kode', 'Nama_Barang', 'Display Toko', 'Fisik Display Toko',
      'Gudang Utama', 'Fisik Gudang Utama', 'Gudang BS', 'Fisik Gudang BS', 'Gudang Shopee', 'Fisik Gudang Shopee', 'Tanggal_Stok', 'Toko']);
    // Tampilan: kolom Fisik kuning muda, Nama_Barang & jumlah stok tebal (dicek dari isi file xlsx)
    {
      const { execFileSync } = require('child_process');
      const gaya = execFileSync('unzip', ['-p', await tpl.path(), 'xl/styles.xml']).toString();
      const lembar = execFileSync('unzip', ['-p', await tpl.path(), 'xl/worksheets/sheet1.xml']).toString();
      const fonts = [...gaya.match(/<fonts[^>]*>([\s\S]*?)<\/fonts>/)[1].matchAll(/<font>[\s\S]*?<\/font>|<font\/>/g)].map((m) => m[0]);
      const fills = [...gaya.match(/<fills[^>]*>([\s\S]*?)<\/fills>/)[1].matchAll(/<fill>[\s\S]*?<\/fill>|<fill\/>/g)].map((m) => m[0]);
      const xfs = [...gaya.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)[1].matchAll(/<xf [^>]*>/g)].map((m) => m[0]);
      const gayaSel = (ref) => {
        const m = new RegExp(`<c r="${ref}"[^>]* s="(\\d+)"`).exec(lembar);
        if (!m) return { tebal: false, kuning: false };
        const xf = xfs[Number(m[1])];
        const f = Number((/fontId="(\d+)"/.exec(xf) || [])[1] || 0);
        const fi = Number((/fillId="(\d+)"/.exec(xf) || [])[1] || 0);
        return { tebal: /<b\/>/.test(fonts[f] || ''), kuning: /FFF2CC/i.test(fills[fi] || '') };
      };
      assert.deepStrictEqual(gayaSel('A1'), { tebal: true, kuning: false }, 'judul kolom tebal');
      assert.deepStrictEqual(gayaSel('E2'), { tebal: true, kuning: false }, 'Nama_Barang tebal');
      assert.deepStrictEqual(gayaSel('C2'), { tebal: false, kuning: false }, 'Isi_Coly biasa');
      assert.deepStrictEqual(gayaSel('F2'), { tebal: true, kuning: false }, 'stok Display Toko tebal');
      assert.deepStrictEqual(gayaSel('G2'), { tebal: false, kuning: true }, 'Fisik Display Toko kuning');
      assert.deepStrictEqual(gayaSel('M2'), { tebal: false, kuning: true }, 'Fisik Gudang Shopee kuning');
      assert.deepStrictEqual(gayaSel('A2'), { tebal: false, kuning: false }, 'Kategori biasa');
    }
    assert.ok(isiTpl.every((r) => /^PLJ-/.test(r.Kode) && r.Toko === 'TRP' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(r.Tanggal_Stok)), 'hanya kategori Plastik');
    const pTrp = (sku) => trp.svc.getProduct(sku);
    const ember = isiTpl.find((r) => r.Kode === 'PLJ-001');
    const gayung = isiTpl.find((r) => r.Kode === 'PLJ-002');
    assert.strictEqual(ember['Display Toko'], pTrp('PLJ-001').floor_stock);
    assert.deepStrictEqual([ember.Kategori, ember.Satuan_Masuk, ember.Isi_Coly], ['Plastik', 'Coly', 6]);
    assert.strictEqual(gayung['Gudang Utama'], pTrp('PLJ-002').warehouse_stock);
    const tulisHasil = (rows, nama) => {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Opname');
      const f = path.join(OUT, nama);
      XLSX.writeFile(wb, f);
      return f;
    };
    // File salah: kode yang tidak ada di toko → ditahan
    const salah = isiTpl.map((r) => ({ ...r }));
    salah[0]['Fisik Display Toko'] = 1;
    salah.push({ ...salah[0], Kode: 'TIDAK-ADA', 'Fisik Display Toko': 3 });
    await page.setInputFiles('#okFile', tulisHasil(salah, 'opname_salah.xlsx'));
    await page.waitForSelector('#okPratinjau .alert.bad');
    assert.match(await page.textContent('#okPratinjau'), /TIDAK-ADA tidak ada di Daftar Barang toko TRP/);
    assert.strictEqual(await page.$('#okKirim'), null);
    // Hasil hitung: Ember di display kurang 2, Gayung di gudang lebih 1
    const hasilHitung = isiTpl.map((r) => ({ ...r }));
    hasilHitung.find((r) => r.Kode === 'PLJ-001')['Fisik Display Toko'] = ember['Display Toko'] - 2;
    hasilHitung.find((r) => r.Kode === 'PLJ-002')['Fisik Gudang Utama'] = gayung['Gudang Utama'] + 1;
    const fileHasil = tulisHasil(hasilHitung, 'opname_hasil.xlsx');
    await page.setInputFiles('#okFile', fileHasil);
    await page.waitForSelector('#okKirim');
    const pratinjau = await page.textContent('#okPratinjau');
    assert.match(pratinjau, /Display Toko[\s\S]*Gudang Utama/);
    assert.match(pratinjau, /PLJ-001[\s\S]*-2/);
    await shot('03c-opname-kantor-pratinjau');
    await page.fill('#okCatatan', 'Opname rak plastik');
    await page.click('#okKirim');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/OPK-\d{8}-\d{3}, OPK-\d{8}-\d{3} dikirim ke TRP/);
    const dokOpk = await db("select no_dok, zona, status from opname_kantor where kode_toko = 'TRP' order by id");
    assert.deepStrictEqual(dokOpk.map((d) => [d.zona, d.status]), [['floor', 'dikirim'], ['warehouse', 'dikirim']]);
    // Toko menjual 1 Ember setelah stok ditarik, sebelum opname masuk: tetap terhitung
    const sebelum = pTrp('PLJ-001').floor_stock;
    trp.svc.checkout({ items: [{ sku: 'PLJ-001', qty: 1 }], payment_method: 'QRIS' });
    const gudangGayung = pTrp('PLJ-002').warehouse_stock;
    const jawab = await trp.mb.cekPermintaan();
    assert.strictEqual(jawab.opname.length, 2, JSON.stringify(jawab));
    assert.strictEqual(pTrp('PLJ-001').floor_stock, sebelum - 1 - 2);
    assert.strictEqual(pTrp('PLJ-002').warehouse_stock, gudangGayung + 1);
    const terapan = await db("select o.status, o.no_op_toko, r.status as review, r.catatan from opname_kantor o join stok_opname_review r on r.kode_toko = o.kode_toko and r.no_op = o.no_op_toko where o.kode_toko = 'TRP' order by o.id");
    assert.strictEqual(terapan.length, 2);
    assert.ok(terapan.every((x) => x.status === 'diterapkan' && x.review === 'DISETUJUI' && /^Opname dari kantor OPK-/.test(x.catatan)), JSON.stringify(terapan));
    await page.waitForFunction(() => [...document.querySelectorAll('#okDaftar tbody tr')].filter((tr) => /Diterapkan/.test(tr.textContent)).length === 2, null, { timeout: 15000 });
    await shot('03d-opname-kantor-diterapkan');
    await page.click('#okDaftar tr.klik');
    await page.waitForSelector('.modal');
    assert.match(await page.textContent('.modal'), /Diterapkan di toko[\s\S]*OP-/);
    await page.click('.modal .tutup');
    // File yang sama dikirim lagi: ditolak (selisih tidak boleh dihitung dua kali)
    await page.setInputFiles('#okFile', fileHasil);
    await page.waitForSelector('#okKirim');
    // Stok sudah berubah sejak stok di file → peringatan stok lama; tanpa centang tidak bisa dikirim
    if (await page.$('#okLamaOk')) {
      await page.click('#okKirim');
      await toastCocok(/Centang dulu konfirmasi waktu hitung fisik/);
      await page.check('#okLamaOk');
    }
    await page.click('#okKirim');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/sudah diopname kantor setelah stok di file/);

    // Stok per jam yang dipilih (riwayat 7 hari): mis. lupa unduh saat menghitung pagi tadi
    const lama = (await db(`insert into toko_snapshot_waktu values ('TRP', date_trunc('second', now() - interval '2 days')) returning
      to_char(per_waktu at time zone 'Asia/Jakarta', 'YYYY-MM-DD"T"HH24:MI:SS') as jam, to_char(per_waktu at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') as teks`))[0];
    await db(`insert into stok_toko_riwayat values ('TRP', 'PLJ-001', (select min(per_waktu) from toko_snapshot_waktu where kode_toko = 'TRP'), 99, 5, 0, 0)`);
    await page.click('#stTab [data-t="kantor"]'); // muat ulang pilihan Stok per
    await page.waitForFunction(() => document.querySelectorAll('#okWaktu option').length >= 2);
    const pilihanWaktu = await page.$$eval('#okWaktu option', (o) => o.map((x) => ({ v: x.value, t: x.textContent })));
    assert.match(pilihanWaktu[0].t, /^Stok terbaru \(update /);
    const opsiLama = pilihanWaktu[pilihanWaktu.length - 1];
    assert.match(opsiLama.t, /update terakhir \d\d\.\d\d$/);
    await page.selectOption('#okWaktu', opsiLama.v);
    await page.waitForFunction(() => /stok akhir hari itu/.test(document.querySelector('#okStokPer').textContent));
    await page.selectOption('#okKategori', 'Plastik');
    const [tplLama] = await Promise.all([page.waitForEvent('download'), page.click('#okUnduh')]);
    const isiLama = XLSX.utils.sheet_to_json(XLSX.readFile(await tplLama.path()).Sheets.Opname, { defval: '' });
    const emberLama = isiLama.find((r) => r.Kode === 'PLJ-001');
    assert.deepStrictEqual([emberLama['Display Toko'], emberLama['Gudang Utama'], emberLama.Tanggal_Stok], [99, 5, lama.teks]);
    await shot('03e-opname-kantor-stok-lama');
    await page.selectOption('#okWaktu', '');
    await page.waitForFunction(() => /update terakhir toko/.test(document.querySelector('#okStokPer').textContent));
    ok('opname dari kantor: tarik stok, template per kategori (stok Coly & isi), upload (kode salah ditahan), kirim, toko menerapkan dengan patokan, review SO otomatis, kirim ulang ditolak, stok per jam yang dipilih');

    // Batalkan opname kantor yang sudah diterapkan → toko mengembalikan stok
    const gudangSebelumBatal = pTrp('PLJ-002').warehouse_stock;
    await page.waitForSelector('#okDaftar tr.klik');
    await page.click('#okDaftar tr.klik:has-text("Gudang Utama")');
    await page.waitForSelector('.modal');
    await page.click('.modal-kaki button:has-text("Batalkan & kembalikan stok")');
    await page.waitForSelector('#okAlasan');
    assert.match(await page.textContent('.modal'), /sudah diterapkan[\s\S]*dikembalikan/);
    await page.fill('#okAlasan', 'Salah hitung gudang');
    await page.click('.modal-kaki .btn.danger');
    await toastCocok(/permintaan batal dikirim ke toko TRP/);
    assert.deepStrictEqual((await db("select status, batal_alasan from opname_kantor where kode_toko = 'TRP' and zona = 'warehouse'"))[0], { status: 'minta_batal', batal_alasan: 'Salah hitung gudang' });
    await page.waitForFunction(() => /Menunggu toko membatalkan/.test(document.querySelector('#okDaftar').textContent));
    const jawabBatal = await trp.mb.cekPermintaan();
    assert.strictEqual(jawabBatal.opnameBatal.length, 1, JSON.stringify(jawabBatal));
    assert.strictEqual(pTrp('PLJ-002').warehouse_stock, gudangSebelumBatal - 1, 'selisih +1 dibalik');
    const dibatalkanOpk = (await db("select status, no_balik_toko from opname_kantor where kode_toko = 'TRP' and zona = 'warehouse'"))[0];
    assert.strictEqual(dibatalkanOpk.status, 'dibatalkan');
    assert.match(dibatalkanOpk.no_balik_toko, /^OP-/);
    await page.selectOption('#okStatus', 'dibatalkan');
    await page.waitForFunction(() => /Dibatalkan, stok dikembalikan/.test(document.querySelector('#okDaftar').textContent));
    await page.click('#okDaftar tr.klik');
    await page.waitForSelector('.modal');
    assert.match(await page.textContent('.modal'), /Stok dikembalikan di toko[\s\S]*dokumen pembalik OP-/);
    await shot('03e2-opname-kantor-dibatalkan');
    await page.click('.modal .tutup');
    await page.selectOption('#okStatus', '');
    ok('opname dari kantor: yang sudah diterapkan bisa dibatalkan, toko mengembalikan stok (selisih dibalik), status & dokumen pembalik tercatat');

    // Penyesuaian persediaan: per barang & lokasi, tambah / kurang atau stok jadi, kirim, toko menerapkan, batal
    await page.click('#stTab [data-t="sesuai"]');
    await page.waitForSelector('#pyToko');
    await page.selectOption('#pyToko', 'TRP');
    await page.waitForFunction(() => /update terakhir toko/.test(document.querySelector('#pyStokPer').textContent));
    // Stok terbaru dulu (kiriman baru sesudah opname / pembatalan tadi)
    await new Promise((r) => setTimeout(r, 1100));
    await page.click('#pyTarik');
    await toastCocok(/Permintaan dikirim ke TRP/);
    await tungguDb("select minta_update_at is not null from toko_status where kode_toko = 'TRP'", [true]);
    assert.ok((await trp.mb.cekPermintaan()).kirim);
    await page.waitForFunction(() => /Tarik stok terbaru/.test(document.querySelector('#pyTarik').textContent));
    const angkaPy = (v) => Number(String(v).replace(/\./g, '').replace('−', '-').replace('+', ''));
    // Barang yang belum pernah diopname kantor di uji ini (mesin uji berjam UTC, toko dianggap WIB: stok toko tampak 7 jam lebih lama,
    // jadi barang yang baru diopname selalu ditahan). Ketik nama → pilihan; Tambah / kurang mengisi Stok jadi
    await page.fill('#pyBarang', 'keranjang');
    await page.waitForFunction(() => [...document.querySelectorAll('#pyBarangList option')].some((o) => o.value === 'PLJ-003'));
    await page.fill('#pyBarang', 'plj-003');
    const kiniEmber = angkaPy(await page.inputValue('#pyKini'));
    assert.strictEqual(kiniEmber, pTrp('PLJ-003').floor_stock, 'stok sekarang = stok Trizone');
    await page.fill('#pySelisih', '-2');
    assert.strictEqual(await page.inputValue('#pyJadi'), String(kiniEmber - 2));
    await page.click('#pyTambah');
    // Stok jadi mengisi Tambah / kurang; lokasi lain
    await page.fill('#pyBarang', 'PLJ-004');
    await page.selectOption('#pyZona', 'warehouse');
    const kiniGayung = angkaPy(await page.inputValue('#pyKini'));
    assert.strictEqual(kiniGayung, pTrp('PLJ-004').warehouse_stock);
    await page.fill('#pyJadi', String(kiniGayung + 3));
    assert.strictEqual(await page.inputValue('#pySelisih'), '3');
    await page.click('#pyTambah');
    // Ditolak: barang tak dikenal, penyesuaian 0; baris yang sama diganti; Hapus
    await page.fill('#pyBarang', 'TIDAK-ADA');
    await page.fill('#pySelisih', '1');
    await page.click('#pyTambah');
    await toastCocok(/tidak ada di Daftar Barang toko TRP/);
    await page.fill('#pyBarang', 'PLJ-005');
    await page.fill('#pySelisih', '0');
    await page.click('#pyTambah');
    await toastCocok(/Penyesuaian 0/);
    await page.fill('#pySelisih', '4');
    await page.click('#pyTambah');
    await page.fill('#pyBarang', 'PLJ-005');
    await page.selectOption('#pyZona', 'warehouse');
    await page.fill('#pySelisih', '1');
    await page.click('#pyTambah');
    await toastCocok(/sudah ada di daftar: penyesuaiannya diganti/);
    assert.strictEqual(await page.$$eval('#pyDaftarBaru tbody tr', (x) => x.length), 3);
    await page.click('#pyDaftarBaru tr:has-text("PLJ-005") [data-hapus]');
    const daftarPy = await page.$$eval('#pyDaftarBaru tbody tr', (x) => x.map((tr) => [...tr.children].slice(0, 6).map((td) => td.textContent.trim())));
    assert.deepStrictEqual(daftarPy.map((r) => [r[0], r[2], angkaPy(r[3]), angkaPy(r[4]), angkaPy(r[5])]),
      [['PLJ-003', 'Display Toko', kiniEmber, -2, kiniEmber - 2], ['PLJ-004', 'Gudang Utama', kiniGayung, 3, kiniGayung + 3]]);
    await shot('03e3-penyesuaian-persediaan');
    // Alasan wajib; kirim
    await page.click('#pyKirim');
    await toastCocok(/Isi alasan penyesuaian/);
    await page.fill('#pyAlasan', 'Hasil SO rak depan');
    await page.click('#pyKirim');
    assert.match(await page.textContent('.modal'), /Display Toko 1 barang, Gudang Utama 1 barang[\s\S]*tambah 3, kurang 2 Biji[\s\S]*Hasil SO rak depan/);
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Penyesuaian OPK-\d{8}-\d{3}, OPK-\d{8}-\d{3} dikirim ke TRP/);
    const dokPy = await db(`select o.id, o.zona, o.status, o.catatan, b.sku, b.patokan::int as patokan, b.fisik::int as fisik
      from opname_kantor o join opname_kantor_baris b on b.opname_id = o.id where o.catatan like 'Penyesuaian:%' order by o.id`);
    assert.deepStrictEqual(dokPy.map((d) => [d.zona, d.status, d.catatan, d.sku, d.patokan, d.fisik]),
      [['floor', 'dikirim', 'Penyesuaian: Hasil SO rak depan', 'PLJ-003', kiniEmber, kiniEmber - 2],
        ['warehouse', 'dikirim', 'Penyesuaian: Hasil SO rak depan', 'PLJ-004', kiniGayung, kiniGayung + 3]]);
    assert.strictEqual(await page.$$eval('#pyDaftarBaru tbody tr', (x) => x.length), 0, 'daftar dikosongkan setelah kirim');
    // Toko menjual 1 Ember sebelum penyesuaian masuk: tetap terhitung
    trp.svc.checkout({ items: [{ sku: 'PLJ-003', qty: 1 }], payment_method: 'Tunai', cash_received: 100000 });
    const jawabPy = await trp.mb.cekPermintaan();
    assert.strictEqual(jawabPy.opname.length, 2, JSON.stringify(jawabPy));
    assert.strictEqual(pTrp('PLJ-003').floor_stock, kiniEmber - 1 - 2);
    assert.strictEqual(pTrp('PLJ-004').warehouse_stock, kiniGayung + 3);
    await page.waitForFunction(() => [...document.querySelectorAll('#pyRiwayat tbody tr')].filter((tr) => /Diterapkan/.test(tr.textContent)).length === 2, null, { timeout: 15000 });
    assert.match(await page.textContent('#pyRiwayat'), /Hasil SO rak depan/);
    assert.doesNotMatch(await page.textContent('#pyRiwayat'), /Opname rak plastik/, 'opname biasa tidak masuk riwayat penyesuaian');
    // Rincian & batal dari riwayat penyesuaian → toko mengembalikan stok
    await page.click('#pyRiwayat tr.klik:has-text("Gudang Utama")');
    await page.waitForSelector('.modal');
    const modalPy = await page.textContent('.modal');
    assert.match(modalPy, /Penyesuaian OPK-[\s\S]*Alasan[\s\S]*Hasil SO rak depan[\s\S]*Stok sebelum[\s\S]*Stok jadi[\s\S]*Penyesuaian/);
    assert.doesNotMatch(modalPy, /Penyesuaian: Hasil/);
    await page.click('.modal-kaki button:has-text("Batalkan & kembalikan stok")');
    await page.waitForSelector('#okAlasan');
    assert.match(await page.textContent('.modal'), /Penyesuaian ini sudah diterapkan/);
    await page.fill('#okAlasan', 'Salah barang');
    await page.click('.modal-kaki .btn.danger');
    await toastCocok(/permintaan batal dikirim ke toko TRP/);
    await page.waitForFunction(() => /Menunggu toko membatalkan/.test(document.querySelector('#pyRiwayat').textContent));
    assert.strictEqual((await trp.mb.cekPermintaan()).opnameBatal.length, 1);
    assert.strictEqual(pTrp('PLJ-004').warehouse_stock, kiniGayung, 'penyesuaian +3 dibalik');
    // Juga tampil di riwayat Opname dari kantor (dokumen yang sama)
    await page.click('#stTab [data-t="kantor"]');
    await page.waitForFunction(() => /OPK-/.test(document.querySelector('#okDaftar')?.textContent || ''));
    assert.strictEqual(await page.$$eval('#okDaftar tbody tr', (x) => x.length), 4);
    ok('penyesuaian persediaan: cari barang, tambah / kurang ↔ stok jadi, lokasi, validasi & hapus, alasan wajib, kirim per lokasi, toko menerapkan selisihnya (penjualan sesudahnya tetap terhitung), riwayat & rincian, batal mengembalikan stok');

    // Laporan → Stok (satu toko per zona; semua toko ringkasan + per toko)
    await buka('laporan');
    await page.waitForFunction(() => document.querySelectorAll('#skToko option').length > 1);
    await page.selectOption('#skToko', 'TRP');
    await page.waitForFunction(() => /Stok terbaru \(update/.test(document.querySelector('#skWaktu').textContent));
    await page.click('#skLihat');
    await page.waitForSelector('#skRingkas');
    const stokDbTrp = await db("select sku, display::int as d, gudang::int as g, bs::int as b, shopee::int as s from stok_toko where kode_toko = 'TRP'");
    const angkaSk = (x) => Number(String(x).replace(/\./g, '') || 0);
    const kepalaSk = await page.$$eval('#skIsi thead th', (x) => x.map((th) => th.textContent.trim()));
    assert.deepStrictEqual(kepalaSk, ['Kode Item', 'Nama Item', 'Kategori', 'Display', 'Gudang Utama', 'Gudang BS', 'Gudang Shopee', 'Total (Biji)', 'Total (Coly)']);
    const barisSk = await page.$$eval('#skIsi tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    for (const r of barisSk.slice(0, -1)) {
      const d = stokDbTrp.find((x) => x.sku === r[0]);
      assert.deepStrictEqual([3, 4, 5, 6, 7].map((i) => angkaSk(r[i])), [d.d, d.g, d.b, d.s, d.d + d.g + d.b + d.s], r.join('|'));
    }
    assert.strictEqual(barisSk.length - 1, stokDbTrp.filter((x) => x.d + x.g + x.b + x.s !== 0).length);
    assert.strictEqual(angkaSk(barisSk[barisSk.length - 1][7]), stokDbTrp.reduce((a, x) => a + x.d + x.g + x.b + x.s, 0));
    await shot('03a-laporan-stok');
    // Satu gudang: kolom zona itu saja
    await page.selectOption('#skZona', 'warehouse');
    await page.click('#skLihat');
    await page.waitForFunction(() => document.querySelectorAll('#skIsi thead th').length === 6);
    const [xlsSk1] = await Promise.all([page.waitForEvent('download'), page.click('#skUnduh')]);
    assert.match(xlsSk1.suggestedFilename(), /^Stok_TRP_\d{4}-\d\d-\d\d\.xlsx$/);
    const bukuSk1 = XLSX.readFile(await xlsSk1.path());
    assert.deepStrictEqual(bukuSk1.SheetNames, ['TRP']);
    const aoaSk1 = XLSX.utils.sheet_to_json(bukuSk1.Sheets.TRP, { header: 1, defval: '' });
    assert.deepStrictEqual(aoaSk1[3], ['Kode Item', 'Nama Item', 'Kategori', 'Merk', 'Gudang Utama', 'Total (Biji)', 'Satuan Masuk', 'Isi', 'Total (Coly)']);
    assert.strictEqual(aoaSk1[aoaSk1.length - 1][5], stokDbTrp.reduce((a, x) => a + x.g, 0));
    // Semua toko: ringkasan per toko di layar; Excel "Semua Toko" + satu sheet per toko yang punya stok
    await page.selectOption('#skZona', '');
    await page.selectOption('#skToko', '');
    await page.click('#skLihat');
    await page.waitForFunction(() => /Semua toko/.test(document.querySelector('#skRingkas')?.textContent || ''));
    const stokSemua = await db('select kode_toko, sum(display + gudang + bs + shopee)::int as n from stok_toko group by 1');
    const barisSkS = await page.$$eval('#skIsi tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    assert.strictEqual(angkaSk(barisSkS[barisSkS.length - 1][6]), stokSemua.reduce((a, x) => a + x.n, 0));
    const [xlsSkS] = await Promise.all([page.waitForEvent('download'), page.click('#skUnduh')]);
    const bukuSkS = XLSX.readFile(await xlsSkS.path());
    assert.deepStrictEqual(bukuSkS.SheetNames, ['Semua Toko', ...stokSemua.filter((x) => x.n !== 0).map((x) => x.kode_toko)
      .sort((a, b) => ['KRP', 'MNK', 'SDA', 'TRP', 'MLG', 'SPJ', 'BKS', 'DPK', 'CLD', 'PAM'].indexOf(a) - ['KRP', 'MNK', 'SDA', 'TRP', 'MLG', 'SPJ', 'BKS', 'DPK', 'CLD', 'PAM'].indexOf(b))]);
    const aoaSkS = XLSX.utils.sheet_to_json(bukuSkS.Sheets['Semua Toko'], { header: 1, defval: '' });
    const akhirSkS = aoaSkS[aoaSkS.length - 1];
    assert.strictEqual(akhirSkS[akhirSkS.length - 1], stokSemua.reduce((a, x) => a + x.n, 0));
    ok('laporan: Stok per barang & gudang (satu toko = stok Trizone), satu gudang, Semua toko (ringkasan & sheet per toko), Excel tanpa harga');

    // Laporan → Mutasi Item (lihat & unduh Excel)
    await page.selectOption('#lmToko', 'TRP');
    await page.fill('#lmDari', '2000-01-01');
    await page.click('#lmLihat');
    await page.waitForSelector('#lmRingkas');
    const barisMutasi = await page.$$eval('#lmIsi tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    const emberMutasi = barisMutasi.find((r) => r[0] === 'PLJ-001');
    const pEmber = trp.svc.getProduct('PLJ-001');
    assert.strictEqual(emberMutasi[7], String(pEmber.floor_stock + pEmber.warehouse_stock + pEmber.damaged_stock + pEmber.shopee_stock), emberMutasi.join('|'));
    assert.strictEqual(barisMutasi[barisMutasi.length - 1][1], 'Total');
    await shot('03f-laporan-mutasi-item');
    const [xlsMutasi] = await Promise.all([page.waitForEvent('download'), page.click('#lmUnduh')]);
    assert.match(xlsMutasi.suggestedFilename(), /^Mutasi_Item_TRP_2000-01-01_\d{4}-\d\d-\d\d\.xlsx$/);
    const bukuMutasi = XLSX.readFile(await xlsMutasi.path());
    assert.deepStrictEqual(bukuMutasi.SheetNames, ['TRP']);
    const aoaMutasi = XLSX.utils.sheet_to_json(bukuMutasi.Sheets.TRP, { header: 1, defval: '' });
    assert.strictEqual(aoaMutasi[0][0], 'Laporan Mutasi Item');
    assert.deepStrictEqual(aoaMutasi[6], ['Kode Item', 'Nama Item', 'Satuan', 'Awal', 'Masuk', 'Penjualan', 'Barang Keluar', 'Akhir']);
    const isiMutasi = aoaMutasi.slice(7, -1);
    const totalMutasi = aoaMutasi[aoaMutasi.length - 1];
    assert.strictEqual(totalMutasi[0], 'Total');
    assert.strictEqual(isiMutasi.length, barisMutasi.length - 1);
    assert.strictEqual(totalMutasi[7], isiMutasi.reduce((a, r) => a + r[7], 0));
    assert.ok(isiMutasi.every((r) => r[3] + r[4] - r[5] - r[6] === r[7]), 'Awal + Masuk − Penjualan − Barang Keluar = Akhir');

    // Kartu Stok: klik barang di Mutasi Item → saldo awal / akhir sama, saldo berjalan per dokumen, Excel
    await page.click('#lmIsi tr.klik:has-text("PLJ-001")');
    await page.waitForFunction(() => /PLJ-001/.test(document.querySelector('#ksRingkas')?.textContent || ''));
    assert.strictEqual(await page.$eval('#ksSku', (x) => x.value), 'PLJ-001');
    assert.strictEqual(await page.$eval('#ksToko', (x) => x.value), 'TRP');
    const barisKs = await page.$$eval('#ksIsi tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    const angkaKs = (v) => Number(String(v).replace(/\./g, '').replace(',', '.') || 0);
    assert.match(barisKs[0][2], /^Saldo awal/);
    assert.strictEqual(angkaKs(barisKs[0][5]), angkaKs(emberMutasi[3]));
    assert.match(barisKs[barisKs.length - 1][2], /^Saldo akhir/);
    assert.strictEqual(barisKs[barisKs.length - 1][5], emberMutasi[7]);
    let saldoKs = angkaKs(barisKs[0][5]);
    for (const r of barisKs.slice(1, -1)) {
      saldoKs += angkaKs(r[3]) - angkaKs(r[4]);
      assert.strictEqual(angkaKs(r[5]), saldoKs, r.join('|'));
    }
    assert.ok(barisKs.some((r) => /^INV-/.test(r[1]) && r[2] === 'Penjualan kasir'), barisKs.map((r) => r.join('|')).join('\n'));
    assert.ok(barisKs.length > 3);
    await shot('03f1-laporan-kartu-stok');
    const [xlsKs] = await Promise.all([page.waitForEvent('download'), page.click('#ksUnduh')]);
    assert.match(xlsKs.suggestedFilename(), /^Kartu_Stok_TRP_PLJ-001_2000-01-01_\d{4}-\d\d-\d\d\.xlsx$/);
    const aoaKs = XLSX.utils.sheet_to_json(XLSX.readFile(await xlsKs.path()).Sheets['Kartu Stok'], { header: 1, defval: '' });
    assert.strictEqual(aoaKs[0][0], 'Kartu Stok');
    assert.deepStrictEqual(aoaKs[8], ['Waktu', 'Dokumen', 'Keterangan', 'Masuk', 'Keluar', 'Saldo']);
    assert.strictEqual(aoaKs.length - 9, barisKs.length);
    assert.strictEqual(aoaKs[aoaKs.length - 1][5], angkaKs(emberMutasi[7]));
    // Satu gudang: Display Toko saja; barang tidak dikenal ditolak
    await page.selectOption('#ksZona', 'floor');
    await page.click('#ksLihat');
    await page.waitForFunction(() => /Display Toko/.test(document.querySelector('#ksRingkas')?.textContent || ''));
    await page.fill('#ksSku', 'TIDAK-ADA-123');
    await page.click('#ksLihat');
    await page.waitForFunction(() => /tidak ada di daftar barang/.test(document.querySelector('#ksIsi')?.textContent || ''));
    // Ketik nama → pilihan barang toko
    await page.fill('#ksSku', 'Toples');
    await page.waitForFunction(() => [...document.querySelectorAll('#ksSkuList option')].some((o) => o.value === 'PLJ-004'));
    await page.fill('#ksSku', 'PLJ-004');
    await page.selectOption('#ksZona', '');
    await page.click('#ksLihat');
    await page.waitForFunction(() => /PLJ-004/.test(document.querySelector('#ksRingkas')?.textContent || ''));
    assert.ok((await page.$$eval('#ksIsi tbody tr', (x) => x.map((tr) => tr.textContent))).some((t) => /Pembatalan nota INV-/.test(t)), 'pembatalan nota di kartu stok');
    ok('laporan: Kartu Stok dari klik Mutasi Item (saldo awal & akhir sama, saldo berjalan per dokumen, nota & pembatalan), satu gudang, cari barang, Excel');

    // Mutasi per Barang, Semua toko: ringkasan per toko, rumus cocok, total, klik toko → rincian, Excel
    const akhirTrp004 = angkaKs((await page.$$eval('#ksIsi tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())))).pop()[5]);
    await page.selectOption('#ksToko', '');
    await page.fill('#ksSku', 'plj-004');
    await page.click('#ksLihat');
    await page.waitForFunction(() => /Semua toko/.test(document.querySelector('#ksRingkas')?.textContent || ''));
    assert.strictEqual(await page.$eval('#ksSku', (x) => x.value), 'PLJ-004');
    assert.deepStrictEqual(await page.$$eval('#ksPerToko thead th', (x) => x.map((th) => th.textContent.trim())),
      ['Toko', 'Awal', 'Penerimaan', 'Penjualan', 'Mutasi / retur', 'Selisih opname', 'Akhir', 'Dokumen']);
    const barisSt = await page.$$eval('#ksPerToko tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    const tokoSt = barisSt.slice(0, -1);
    const totalSt = barisSt[barisSt.length - 1];
    assert.ok(tokoSt.length >= 2, barisSt.map((r) => r.join('|')).join('\n'));
    assert.strictEqual(totalSt[0], 'Total');
    for (const r of tokoSt) assert.strictEqual(angkaKs(r[1]) + angkaKs(r[2]) - angkaKs(r[3]) + angkaKs(r[4].replace('+', '')) + angkaKs(r[5].replace('+', '')), angkaKs(r[6]), r.join('|'));
    for (const i of [1, 2, 3, 6, 7]) assert.strictEqual(angkaKs(totalSt[i]), tokoSt.reduce((a, r) => a + angkaKs(r[i]), 0), `total kolom ${i}`);
    const trpSt = tokoSt.find((r) => /^TRP/.test(r[0]));
    assert.strictEqual(angkaKs(trpSt[6]), akhirTrp004, 'akhir TRP = kartu stok TRP');
    assert.ok(angkaKs(trpSt[3]) > 0, 'penjualan TRP');
    // Kartu stok semua toko: semua dokumen digabung urut waktu, saldo semua toko berjalan dari total awal ke total akhir
    assert.deepStrictEqual(await page.$$eval('#ksRinci thead th', (x) => x.map((th) => th.textContent.trim())),
      ['Waktu', 'Toko', 'Dokumen', 'Keterangan', 'Masuk', 'Keluar', 'Saldo toko', 'Saldo semua toko']);
    const rinciSt = await page.$$eval('#ksRinci tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    assert.strictEqual(rinciSt.length - 2, angkaKs(totalSt[7]), 'jumlah dokumen semua toko');
    assert.match(rinciSt[0][3], /^Saldo awal/);
    assert.strictEqual(angkaKs(rinciSt[0][7]), angkaKs(totalSt[1]));
    assert.match(rinciSt[rinciSt.length - 1][3], /^Saldo akhir/);
    assert.strictEqual(angkaKs(rinciSt[rinciSt.length - 1][7]), angkaKs(totalSt[6]));
    let saldoSt = angkaKs(rinciSt[0][7]);
    const saldoToko = Object.fromEntries(tokoSt.map((r) => [r[0].slice(0, 3), angkaKs(r[1])]));
    for (const r of rinciSt.slice(1, -1)) {
      saldoSt += angkaKs(r[4]) - angkaKs(r[5]);
      saldoToko[r[1]] += angkaKs(r[4]) - angkaKs(r[5]);
      assert.strictEqual(angkaKs(r[7]), saldoSt, r.join('|'));
      assert.strictEqual(angkaKs(r[6]), saldoToko[r[1]], r.join('|'));
    }
    assert.deepStrictEqual([...new Set(rinciSt.slice(1, -1).map((r) => r[1]))].sort(), tokoSt.map((r) => r[0].slice(0, 3)).sort());
    assert.strictEqual(saldoToko.TRP, akhirTrp004);
    await shot('03f2-laporan-mutasi-barang-semua-toko');
    const [xlsSt] = await Promise.all([page.waitForEvent('download'), page.click('#ksUnduh')]);
    assert.match(xlsSt.suggestedFilename(), /^Mutasi_Barang_Semua_PLJ-004_2000-01-01_\d{4}-\d\d-\d\d\.xlsx$/);
    const wbSt = XLSX.readFile(await xlsSt.path());
    assert.deepStrictEqual(wbSt.SheetNames, ['Ringkasan', 'Semua Toko', ...tokoSt.map((r) => r[0].slice(0, 3))]);
    const aoaGb = XLSX.utils.sheet_to_json(wbSt.Sheets['Semua Toko'], { header: 1, defval: '' });
    assert.deepStrictEqual(aoaGb[6], ['Waktu', 'Toko', 'Dokumen', 'Keterangan', 'Masuk', 'Keluar', 'Saldo toko', 'Saldo semua toko']);
    assert.strictEqual(aoaGb.length - 7, rinciSt.length);
    assert.strictEqual(aoaGb[aoaGb.length - 1][7], angkaKs(totalSt[6]));
    const aoaSt = XLSX.utils.sheet_to_json(wbSt.Sheets.Ringkasan, { header: 1, defval: '' });
    assert.deepStrictEqual(aoaSt[7], ['Kode', 'Toko', 'Awal', 'Penerimaan', 'Penjualan', 'Mutasi / retur', 'Selisih opname', 'Akhir', 'Dokumen']);
    assert.strictEqual(aoaSt[aoaSt.length - 1][7], angkaKs(totalSt[6]));
    assert.strictEqual(XLSX.utils.sheet_to_json(wbSt.Sheets.TRP, { header: 1, defval: '' })[0][0], 'Kartu Stok');
    // Barang tidak dikenal di semua toko; ketik nama → pilihan dari semua toko
    await page.fill('#ksSku', 'TIDAK-ADA-123');
    await page.click('#ksLihat');
    await page.waitForFunction(() => /tidak ada di daftar barang/.test(document.querySelector('#ksIsi')?.textContent || ''));
    await page.fill('#ksSku', 'Toples');
    await page.waitForFunction(() => [...document.querySelectorAll('#ksSkuList option')].some((o) => o.value === 'PLJ-004'));
    await page.fill('#ksSku', 'PLJ-004');
    await page.click('#ksLihat');
    await page.waitForFunction(() => /Semua toko/.test(document.querySelector('#ksRingkas')?.textContent || ''));
    // Klik toko → kartu stok toko itu
    await page.click('#ksIsi tr.klik:has-text("TRP")');
    await page.waitForFunction(() => /TRP ·/.test(document.querySelector('#ksRingkas')?.textContent || '') && !/Semua toko/.test(document.querySelector('#ksRingkas').textContent));
    assert.strictEqual(await page.$eval('#ksToko', (x) => x.value), 'TRP');
    assert.match(await page.$eval('#ksIsi tbody tr:first-child', (x) => x.textContent), /Saldo awal/);
    ok('laporan: Mutasi per Barang semua toko (ringkasan per toko, Awal + Penerimaan − Penjualan + Mutasi + Opname = Akhir, total, akhir = kartu stok toko; kartu stok gabungan semua toko per dokumen dengan saldo toko & saldo semua toko), cari barang semua toko, klik toko → rincian, Excel ringkasan + semua toko + lembar per toko');

    // Beberapa kode barang (dipisah koma), satu toko: ringkasan per barang, kode tak dikenal dilewati, klik barang → kartu stoknya
    await page.fill('#ksSku', 'plj-004, PLJ-001; TIDAK-ADA-9, plj-004');
    await page.click('#ksLihat');
    await page.waitForFunction(() => /2 barang/.test(document.querySelector('#ksRingkasBanyak')?.textContent || ''));
    assert.match(await page.$eval('#ksRingkasBanyak', (x) => x.textContent), /TRP · Tropodo/);
    assert.strictEqual(await page.$eval('#ksSku', (x) => x.value), 'PLJ-004, PLJ-001, TIDAK-ADA-9');
    assert.match(await page.$eval('#ksTakAda', (x) => x.textContent), /TIDAK-ADA-9/);
    assert.deepStrictEqual(await page.$$eval('#ksPerBarang thead th', (x) => x.map((th) => th.textContent.trim())),
      ['Kode', 'Nama Barang', 'Awal', 'Penerimaan', 'Penjualan', 'Mutasi / retur', 'Selisih opname', 'Akhir', 'Dokumen']);
    const barisBb = await page.$$eval('#ksPerBarang tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    assert.deepStrictEqual(barisBb.map((r) => r[0]), ['PLJ-004', 'PLJ-001', 'Total']);
    const rumusBb = (r) => angkaKs(r[2]) + angkaKs(r[3]) - angkaKs(r[4]) + angkaKs(r[5].replace('+', '')) + angkaKs(r[6].replace('+', ''));
    for (const r of barisBb) assert.strictEqual(rumusBb(r), angkaKs(r[7]), r.join('|'));
    assert.strictEqual(angkaKs(barisBb[0][7]), akhirTrp004);
    assert.strictEqual(barisBb[1][7], emberMutasi[7], 'akhir PLJ-001 = Mutasi Item');
    assert.strictEqual(angkaKs(barisBb[2][7]), angkaKs(barisBb[0][7]) + angkaKs(barisBb[1][7]));
    assert.strictEqual(await page.$eval('#ksDetail', (x) => x.textContent.trim()), '');
    await page.click('#ksPerBarang tr.klik:has-text("PLJ-001")');
    await page.waitForFunction(() => /PLJ-001/.test(document.querySelector('#ksRingkas')?.textContent || ''));
    assert.match(await page.$eval('#ksDetail h3', (x) => x.textContent), /Kartu stok PLJ-001 Ember/);
    assert.match(await page.$eval('#ksDetail tbody tr:first-child', (x) => x.textContent), /Saldo awal/);
    assert.strictEqual(await page.$$eval('#ksPerBarang tbody tr', (x) => x.length), 3, 'ringkasan tetap tampil');
    const [xlsBb] = await Promise.all([page.waitForEvent('download'), page.click('#ksUnduh')]);
    assert.match(xlsBb.suggestedFilename(), /^Mutasi_Barang_TRP_2_barang_2000-01-01_\d{4}-\d\d-\d\d\.xlsx$/);
    const wbBb = XLSX.readFile(await xlsBb.path());
    assert.deepStrictEqual(wbBb.SheetNames, ['Ringkasan', 'PLJ-004', 'PLJ-001']);
    const aoaBb = XLSX.utils.sheet_to_json(wbBb.Sheets.Ringkasan, { header: 1, defval: '' });
    assert.deepStrictEqual(aoaBb[6].slice(0, 3), ['Kode', 'Nama Barang', 'Awal']);
    assert.deepStrictEqual([aoaBb[7][0], aoaBb[8][0], aoaBb[9][0]], ['PLJ-004', 'PLJ-001', 'Total']);
    assert.strictEqual(aoaBb[9][7], angkaKs(barisBb[2][7]));
    assert.match(aoaBb[aoaBb.length - 1].join('|'), /TIDAK-ADA-9/);
    assert.strictEqual(XLSX.utils.sheet_to_json(wbBb.Sheets['PLJ-001'], { header: 1, defval: '' })[0][0], 'Kartu Stok');
    // Beberapa barang, semua toko: angka = jumlah semua toko; klik barang → per toko + kartu stok gabungan; klik toko → toko itu, barang tetap terbuka
    await page.selectOption('#ksToko', '');
    await page.fill('#ksSku', 'PLJ-004, PLJ-001');
    await page.click('#ksLihat');
    await page.waitForFunction(() => /2 barang · Semua toko/.test(document.querySelector('#ksRingkasBanyak')?.textContent || ''));
    const barisBs = await page.$$eval('#ksPerBarang tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    assert.strictEqual(angkaKs(barisBs[0][7]), angkaKs(totalSt[6]), 'PLJ-004 semua toko = total ringkasan per toko');
    assert.strictEqual(angkaKs(barisBs[0][8]), angkaKs(totalSt[7]));
    for (const r of barisBs) assert.strictEqual(rumusBb(r), angkaKs(r[7]), r.join('|'));
    await page.click('#ksPerBarang tr.klik:has-text("PLJ-004")');
    await page.waitForFunction(() => /PLJ-004/.test(document.querySelector('#ksRingkas')?.textContent || '') && document.querySelector('#ksDetail #ksRinci'));
    assert.strictEqual(await page.$$eval('#ksDetail #ksPerToko tbody tr', (x) => x.length), barisSt.length);
    await shot('03f3-laporan-mutasi-beberapa-barang');
    const [xlsBs] = await Promise.all([page.waitForEvent('download'), page.click('#ksUnduh')]);
    assert.match(xlsBs.suggestedFilename(), /^Mutasi_Barang_Semua_2_barang_/);
    const wbBs = XLSX.readFile(await xlsBs.path());
    assert.deepStrictEqual(wbBs.SheetNames, ['Ringkasan', 'Per Toko', 'PLJ-004', 'PLJ-001']);
    const aoaPt = XLSX.utils.sheet_to_json(wbBs.Sheets['Per Toko'], { header: 1, defval: '' });
    assert.deepStrictEqual(aoaPt[6].slice(0, 5), ['Kode', 'Nama Barang', 'Toko', 'Nama Toko', 'Awal']);
    assert.strictEqual(aoaPt.slice(7).filter((r) => r[0] === 'PLJ-004').reduce((a, r) => a + r[9], 0), angkaKs(totalSt[6]));
    assert.strictEqual(XLSX.utils.sheet_to_json(wbBs.Sheets['PLJ-004'], { header: 1, defval: '' })[0][0], 'Kartu Stok Semua Toko');
    await page.click('#ksDetail #ksPerToko tr.klik:has-text("TRP")');
    await page.waitForFunction(() => /2 barang · TRP/.test(document.querySelector('#ksRingkasBanyak')?.textContent || '') && /PLJ-004/.test(document.querySelector('#ksRingkas')?.textContent || ''));
    assert.strictEqual(await page.$eval('#ksToko', (x) => x.value), 'TRP');
    assert.match(await page.$eval('#ksDetail tbody tr:first-child', (x) => x.textContent), /Saldo awal/);
    // Ketik nama untuk kode kedua → pilihan mempertahankan kode pertama; terlalu banyak kode ditolak
    await page.fill('#ksSku', 'PLJ-001, Toples');
    await page.waitForFunction(() => [...document.querySelectorAll('#ksSkuList option')].some((o) => o.value === 'PLJ-001, PLJ-004'));
    await page.fill('#ksSku', Array.from({ length: 31 }, (_, i) => `X-${i}`).join(','));
    await page.click('#ksLihat');
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /Maksimal 30 kode barang/.test(t.textContent)));
    await page.fill('#ksSku', 'SALAH-1, SALAH-2');
    await page.click('#ksLihat');
    await page.waitForFunction(() => /Tidak ada kode yang dikenal \(SALAH-1, SALAH-2\)/.test(document.querySelector('#ksIsi')?.textContent || ''));
    ok('laporan: Mutasi per Barang beberapa kode (ringkasan per barang satu toko & semua toko, rumus & total, kode dobel / tak dikenal, klik barang → kartu stok, klik toko → toko itu dengan barang tetap terbuka, cari kode kedua, batas 30 kode, Excel ringkasan + per toko + lembar per barang)');
    assert.ok(isiMutasi.some((r) => r[5] > 0), 'ada penjualan');
    await page.selectOption('#lmToko', '');
    const [xlsSemua] = await Promise.all([page.waitForEvent('download'), page.click('#lmUnduh')]);
    assert.match(xlsSemua.suggestedFilename(), /^Mutasi_Item_Semua_/);
    const sheetSemua = XLSX.readFile(await xlsSemua.path()).SheetNames;
    assert.ok(sheetSemua.includes('TRP') && sheetSemua.includes('MLG') && sheetSemua.length > 2, sheetSemua.join(','));
    ok('laporan: menu Laporan, Mutasi Item per toko (akhir = stok Trizone, total), unduh Excel satu toko & semua toko (sheet per toko)');

    // Laporan → Penjualan (omzet per toko: Houseware, Special, Total, %)
    await db("update produk set kategori = case kategori when 'Plastik' then 'HOUSEWARE' when 'Rotan' then 'SPECIAL' else kategori end");
    try {
      await page.fill('#loDari', '2000-01-01');
      await page.click('#loLihat');
      await page.waitForSelector('#loRingkas');
      const kepalaLo = await page.$$eval('#loIsi thead th', (x) => x.map((th) => th.textContent.trim()));
      assert.deepStrictEqual(kepalaLo, ['TOKO', 'Houseware', 'Special', 'Total', '%']);
      const barisLo = await page.$$eval('#loIsi tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
      const angkaLo = (x) => Number(x.replace(/[^0-9-]/g, '') || 0);
      assert.deepStrictEqual(barisLo.map((r) => r[0]), ['Krampung', 'Manukan', 'Sidoarjo', 'Tropodo', 'Malang', 'Sepanjang', 'Bekasi', 'Depok', 'Ciledug', 'Pamulang', 'Total']);
      assert.ok(barisLo.every((r) => angkaLo(r[1]) + angkaLo(r[2]) === angkaLo(r[3])), barisLo.map((r) => r.join('|')).join('; '));
      const totalLo = barisLo[barisLo.length - 1];
      assert.strictEqual(angkaLo(totalLo[3]), barisLo.slice(0, -1).reduce((a, r) => a + angkaLo(r[3]), 0));
      assert.strictEqual(totalLo[4], '100%');
      const omzetDb = Number((await db('select coalesce(sum(subtotal), 0) as n from penjualan'))[0].n);
      assert.strictEqual(angkaLo(totalLo[3]), omzetDb);
      await shot('03f2-laporan-penjualan-omzet-toko');
      const [xlsLo] = await Promise.all([page.waitForEvent('download'), page.click('#loUnduh')]);
      assert.match(xlsLo.suggestedFilename(), /^Penjualan_2000-01-01_\d{4}-\d\d-\d\d\.xlsx$/);
      const bukuLo = XLSX.readFile(await xlsLo.path(), { cellNF: true });
      const wsLo = bukuLo.Sheets.Penjualan;
      const aoaLo = XLSX.utils.sheet_to_json(wsLo, { header: 1, defval: '' });
      assert.strictEqual(aoaLo[0][0], 'Laporan Penjualan');
      assert.deepStrictEqual(aoaLo[3], ['TOKO', 'Houseware', 'Special', 'Total', '%']);
      const akhirLo = aoaLo[aoaLo.length - 1];
      assert.deepStrictEqual([akhirLo[0], akhirLo[3], akhirLo[4]], ['Total', omzetDb, 1]);
      assert.ok(aoaLo.slice(4, -1).every((r) => r[1] + r[2] === r[3]));
      assert.strictEqual(wsLo.D5.z, '#,##0');
      assert.strictEqual(wsLo.E5.z, '0%');
    } finally {
      await db("update produk set kategori = case kategori when 'HOUSEWARE' then 'Plastik' when 'SPECIAL' then 'Rotan' else kategori end");
    }
    ok('laporan: Penjualan per toko (Houseware, Special, Total, %), urutan toko, total = omzet bersih, unduh Excel (format angka & persen)');

    // Laporan → Penjualan per Toko per Item (periode & kategori)
    await page.fill('#lpDari', '2000-01-01');
    await page.waitForFunction(() => document.querySelectorAll('#lpKategori option').length > 1);
    await page.click('#lpLihat');
    await page.waitForSelector('#lpRingkas');
    const kepalaPti = await page.$$eval('#lpIsi thead th', (x) => x.map((th) => th.textContent.trim()));
    assert.deepStrictEqual(kepalaPti.slice(0, 7), ['SKU', 'Nama Barang', 'Total Terjual', 'Krampung', 'Manukan', 'Sidoarjo', 'Tropodo']);
    const barisPti = await page.$$eval('#lpIsi tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    const iTrp = kepalaPti.indexOf('Tropodo');
    const harapPti = async (sku, kode) => Number((await db(`select coalesce(sum(qty), 0) as n from penjualan where kode_toko = '${kode}' and sku = '${sku}'`))[0].n)
      + Number((await db(`select coalesce(sum(b.qty), 0) as n from mutasi_toko m join mutasi_toko_baris b using (kode_toko, no_dok)
                          where m.kode_toko = '${kode}' and b.sku = '${sku}' and m.ke = 'shopee_sold' and m.dibatalkan_at is null`))[0].n);
    const isiPti = barisPti.slice(0, -1);
    assert.ok(isiPti.length > 0);
    for (const r of isiPti.slice(0, 3)) assert.strictEqual(Number(r[iTrp].replace(/\./g, '')), await harapPti(r[0], 'TRP'), r.join('|'));
    assert.strictEqual(barisPti[barisPti.length - 1][1], 'Total');
    await shot('03g-laporan-penjualan-toko-item');
    const katPti = await page.$$eval('#lpKategori option', (x) => x.map((o) => o.value).filter(Boolean));
    await page.selectOption('#lpKategori', katPti[0]);
    const [xlsPti] = await Promise.all([page.waitForEvent('download'), page.click('#lpUnduh')]);
    assert.match(xlsPti.suggestedFilename(), /^Penjualan_per_Toko_per_Item_.+_2000-01-01_\d{4}-\d\d-\d\d\.xlsx$/);
    const bukuPti = XLSX.readFile(await xlsPti.path());
    const aoaPti = XLSX.utils.sheet_to_json(bukuPti.Sheets[bukuPti.SheetNames[0]], { header: 1, defval: '' });
    assert.strictEqual(aoaPti[0][0], 'Laporan Penjualan per Toko per Item');
    assert.deepStrictEqual(aoaPti[2], ['Kategori', katPti[0], ...Array(aoaPti[2].length - 2).fill('')]);
    assert.deepStrictEqual(aoaPti[4].slice(0, 4), ['SKU', 'Nama Barang', 'Total Terjual', 'Toko']);
    assert.deepStrictEqual(aoaPti[5].slice(3, 7), ['Krampung', 'Manukan', 'Sidoarjo', 'Tropodo']);
    const dataPti = aoaPti.slice(6, -1);
    assert.ok(dataPti.length > 0);
    assert.ok(dataPti.every((r) => r[2] === r.slice(3).reduce((a, v) => a + Number(v || 0), 0)), 'Total Terjual = jumlah semua toko');
    const katDb = await db(`select p.sku from produk p where upper(p.kategori) = upper('${katPti[0]}')`);
    assert.ok(dataPti.every((r) => katDb.some((x) => x.sku === r[0])), 'hanya kategori terpilih');
    assert.strictEqual(aoaPti[aoaPti.length - 1][2], dataPti.reduce((a, r) => a + r[2], 0));
    ok('laporan: Penjualan per Toko per Item (kolom toko berurutan, jumlah per toko = kasir − batal + Shopee), filter kategori, unduh Excel');

    // Stok menipis: angka merah bila stok bisa dijual di toko < 10 (HOUSEWARE) / < 5 (SPECIAL)
    await db("update produk set kategori = case kategori when 'Plastik' then 'HOUSEWARE' when 'Rotan' then 'SPECIAL' else kategori end");
    const stokAsli = await db("select kode_toko, sku, display, gudang, shopee from stok_toko where kode_toko = 'MLG' and sku in ('PLJ-002', 'RTN-002')");
    await db("update stok_toko set display = case sku when 'PLJ-002' then 6 else 3 end, gudang = 2, shopee = 1 where kode_toko = 'MLG' and sku in ('PLJ-002', 'RTN-002')");
    try {
      await page.selectOption('#lpKategori', '');
      await page.click('#lpLihat');
      await page.waitForFunction(() => /semua kategori/i.test(document.querySelector('#lpRingkas')?.textContent || ''));
      const sel = await page.$$eval('#lpIsi tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => ({ t: td.textContent.trim(), merah: !!td.querySelector('.stok-menipis') }))));
      const kepala = await page.$$eval('#lpIsi thead th', (x) => x.map((th) => th.textContent.trim()));
      const stokDb = Object.fromEntries((await db("select kode_toko || '|' || sku as k, display + gudang + shopee as n from stok_toko")).map((x) => [x.k, Number(x.n)]));
      const adaStok = new Set((await db('select distinct kode_toko from stok_toko')).map((x) => x.kode_toko));
      const kodeToko = Object.fromEntries((await db('select kode, nama from toko')).map((x) => [x.nama, x.kode]));
      const katSku = Object.fromEntries((await db('select sku, kategori from produk')).map((x) => [x.sku, x.kategori]));
      let merah = 0;
      for (const baris of sel.slice(0, -1)) {
        for (let c = 3; c < kepala.length; c++) {
          const kode = kodeToko[kepala[c]];
          const batas = { HOUSEWARE: 10, SPECIAL: 5 }[katSku[baris[0].t]];
          const harap = adaStok.has(kode) && (stokDb[`${kode}|${baris[0].t}`] || 0) < batas;
          assert.strictEqual(baris[c].merah, harap, `${baris[0].t} ${kode} stok ${stokDb[`${kode}|${baris[0].t}`]}`);
          if (harap) merah++;
        }
      }
      assert.ok(merah >= 1, 'ada angka merah');
      assert.ok(sel.find((b) => b[0].t === 'PLJ-002')[kepala.indexOf('Malang')].merah, 'PLJ-002 Malang stok 9 < 10');
      assert.ok(!sel.find((b) => b[0].t === 'RTN-002')[kepala.indexOf('Malang')].merah, 'RTN-002 Malang stok 6 ≥ 5');
      assert.ok(sel[sel.length - 1].every((x) => !x.merah), 'baris Total tidak merah');
      await shot('03h-laporan-penjualan-stok-menipis');
      const [xlsMerah] = await Promise.all([page.waitForEvent('download'), page.click('#lpUnduh')]);
      const fileMerah = await xlsMerah.path();
      const bukuMerah = XLSX.readFile(fileMerah);
      assert.deepStrictEqual(bukuMerah.SheetNames, ['Penjualan per Toko', 'Keterangan']);
      const { execFileSync } = require('child_process');
      const gaya = execFileSync('unzip', ['-p', fileMerah, 'xl/styles.xml']).toString();
      const lembar = execFileSync('unzip', ['-p', fileMerah, 'xl/worksheets/sheet1.xml']).toString();
      // Indeks font merah → indeks gaya sel (cellXfs) → jumlah sel dengan gaya itu = jumlah angka merah di layar
      const fonts = [...gaya.match(/<fonts[^>]*>([\s\S]*?)<\/fonts>/)[1].matchAll(/<font>([\s\S]*?)<\/font>|<font\/>/g)].map((m) => m[0]);
      const fontMerah = fonts.findIndex((f) => /FF0000/i.test(f));
      assert.ok(fontMerah >= 0, 'font merah ada di styles.xml');
      const xfs = [...gaya.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)[1].matchAll(/<xf [^>]*>/g)].map((m) => m[0]);
      const xfMerah = new Set(xfs.map((x, i) => (new RegExp(`fontId="${fontMerah}"`).test(x) ? i : -1)).filter((i) => i >= 0));
      const selMerah = [...lembar.matchAll(/<c r="[A-Z]+\d+"[^>]* s="(\d+)"/g)].filter((m) => xfMerah.has(Number(m[1]))).length;
      assert.strictEqual(selMerah, merah, 'jumlah sel merah di Excel = di layar');
    } finally {
      await db("update produk set kategori = case kategori when 'HOUSEWARE' then 'Plastik' when 'SPECIAL' then 'Rotan' else kategori end");
      for (const x of stokAsli) await db('update stok_toko set display = $3, gudang = $4, shopee = $5 where kode_toko = $1 and sku = $2', [x.kode_toko, x.sku, x.display, x.gudang, x.shopee]);
    }
    ok('laporan: Penjualan per Toko per Item — angka merah bila stok bisa dijual di toko < 10 (HOUSEWARE) / < 5 (SPECIAL), di layar & Excel');

    // Laporan → Penerimaan Barang (per surat jalan di layar; Excel rincian per barang + per surat jalan)
    await page.selectOption('#ptToko', '');
    await page.fill('#ptDari', '2000-01-01');
    await page.click('#ptLihat');
    await page.waitForSelector('#ptRingkas');
    const sjSah = await db('select h.kode_toko, h.no_sj, sum(b.qty)::int as qty, count(*)::int as n from penerimaan_toko h join penerimaan_toko_baris b using (kode_toko, no_sj) where h.dibatalkan_at is null group by 1, 2');
    const barisPt = await page.$$eval('#ptIsi tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    assert.strictEqual(barisPt.length, sjSah.length + 1, barisPt.map((r) => r.join('|')).join('; '));
    assert.strictEqual(barisPt[barisPt.length - 1][2], 'Total');
    assert.strictEqual(Number(barisPt[barisPt.length - 1][5].replace(/\./g, '')), sjSah.reduce((a, x) => a + x.qty, 0));
    assert.ok(!barisPt.some((r) => /Dibatalkan/.test(r[6])), 'yang dibatalkan tidak tampil di status bawaan');
    await shot('03i-laporan-penerimaan');
    await page.selectOption('#ptStatus', 'batal');
    await page.click('#ptLihat');
    await page.waitForFunction(() => /Dibatalkan/.test(document.querySelector('#ptIsi tbody')?.textContent || ''));
    await page.selectOption('#ptStatus', 'sah');
    const [xlsPt] = await Promise.all([page.waitForEvent('download'), page.click('#ptUnduh')]);
    assert.match(xlsPt.suggestedFilename(), /^Penerimaan_Barang_Semua_2000-01-01_\d{4}-\d\d-\d\d\.xlsx$/);
    const bukuPt = XLSX.readFile(await xlsPt.path());
    assert.deepStrictEqual(bukuPt.SheetNames, ['Rincian', 'Per Surat Jalan']);
    const rinciPt = XLSX.utils.sheet_to_json(bukuPt.Sheets.Rincian, { header: 1, defval: '' });
    assert.deepStrictEqual(rinciPt[3].slice(0, 8), ['Tanggal Terima', 'Toko', 'No. Surat Jalan', 'Supplier', 'Kode Item', 'Nama Item', 'Kategori', 'Qty (Biji)']);
    const isiRinci = rinciPt.slice(4, -1);
    assert.strictEqual(isiRinci.length, sjSah.reduce((a, x) => a + x.n, 0));
    assert.strictEqual(rinciPt[rinciPt.length - 1][7], sjSah.reduce((a, x) => a + x.qty, 0));
    assert.ok(isiRinci.some((r) => /Coly/.test(r[10])), 'ada qty dalam Coly');
    const perSjPt = XLSX.utils.sheet_to_json(bukuPt.Sheets['Per Surat Jalan'], { header: 1, defval: '' });
    assert.strictEqual(perSjPt.length - 5, sjSah.length);
    ok('laporan: Penerimaan Barang per surat jalan (yang dibatalkan terpisah), Excel rincian per barang (Biji & Coly) + per surat jalan, total = database');

    // Laporan → Retur Barang (toko → supplier)
    await page.selectOption('#rbToko', '');
    await page.fill('#rbDari', '2000-01-01');
    await page.click('#rbLihat');
    await page.waitForSelector('#rbRingkas');
    const dokRb = await db("select m.kode_toko, m.no_dok, sum(b.qty)::int as qty, count(*)::int as n, (m.alasan like '%Supplier:%') as ada_supplier from mutasi_toko m join mutasi_toko_baris b using (kode_toko, no_dok) where m.ke = 'supplier' and m.dibatalkan_at is null group by 1, 2, 5");
    assert.ok(dokRb.length > 0, 'data demo punya retur');
    const barisRb = await page.$$eval('#rbIsi tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    assert.strictEqual(barisRb.length, dokRb.length + 1, barisRb.map((r) => r.join('|')).join('; '));
    assert.strictEqual(Number(barisRb[barisRb.length - 1][6].replace(/\./g, '')), dokRb.reduce((a, x) => a + x.qty, 0));
    // Retur contoh dibuat lewat menu Retur Barang Trizone: dokumen RB-… dengan supplier & tag karung terpisah dari alasan
    const rbDemo = barisRb.find((r) => /^TRP/.test(r[1]));
    assert.ok(rbDemo, 'retur contoh TRP tampil');
    assert.deepStrictEqual([/^RB-\d{8}-\d{3}$/.test(rbDemo[2]), rbDemo[3], rbDemo[4], rbDemo[5], rbDemo[6], /Masih di toko/.test(rbDemo[7])],
      [true, 'PT Contoh Kantor', 'TAG-01', '2', '5', true], rbDemo.join('|'));
    await shot('03j-laporan-retur');
    const [xlsRb] = await Promise.all([page.waitForEvent('download'), page.click('#rbUnduh')]);
    assert.match(xlsRb.suggestedFilename(), /^Retur_Barang_Semua_2000-01-01_/);
    const bukuRb = XLSX.readFile(await xlsRb.path());
    assert.deepStrictEqual(bukuRb.SheetNames, ['Rincian', 'Per Dokumen']);
    const rinciRb = XLSX.utils.sheet_to_json(bukuRb.Sheets.Rincian, { header: 1, defval: '' });
    assert.deepStrictEqual(rinciRb[3].slice(0, 5), ['Tanggal', 'Toko', 'No. Dokumen', 'Supplier', 'Tag Karung']);
    assert.strictEqual(rinciRb.length - 5, dokRb.reduce((a, x) => a + x.n, 0));
    assert.ok(rinciRb.slice(4, -1).every((r) => /^RB-/.test(r[2]) && r[3] === 'PT Contoh Kantor' && r[4] === 'TAG-01'), JSON.stringify(rinciRb.slice(4, -1)));
    assert.strictEqual(rinciRb[rinciRb.length - 1][8], dokRb.reduce((a, x) => a + x.qty, 0));
    ok('laporan: Retur Barang per dokumen (supplier, tag karung, status kirim), Excel rincian per barang + per dokumen, total = database');

    // Retur barang: retur toko (BS → Supplier) vs Retur Penjualan Accurate
    // Menu Surat Jalan & Retur (Retur Barang digabung); alamat lama #retur membuka tab Retur dari toko
    const menuSj = await page.$$eval('.nav a[data-h]', (a) => a.map((x) => x.dataset.h));
    assert.ok(menuSj.includes('kiriman') && !menuSj.includes('retur'), menuSj.join(','));
    assert.strictEqual(await page.textContent('.nav a[data-h="kiriman"]').then((t) => t.trim()).then((t) => /Surat Jalan & Retur/.test(t)), true);
    await page.evaluate(() => { location.hash = 'retur'; });
    await page.waitForSelector('#rtDaftar tbody tr');
    assert.strictEqual(await page.$eval('.nav a.aktif', (a) => a.dataset.h), 'kiriman');
    assert.deepStrictEqual(await page.$$eval('#kjTab [data-t]', (b) => b.map((x) => x.dataset.t)), ['sj', 'toko', 'cocok']);
    assert.strictEqual(await page.$eval('#kjTab .aktif', (b) => b.dataset.t), 'toko');
    assert.match(await page.textContent('#rtDaftar'), /TRP[\s\S]*Retur BS ke kantor[\s\S]*Belum di Accurate/);
    await page.click('#kjTab [data-t="cocok"]');
    await page.waitForSelector('#rtFile');
    const fileReturWeb = (() => {
      const r = (isi) => { const x = new Array(19).fill(''); for (const [k, v] of Object.entries(isi)) x[k] = v; return x; };
      const aoa = [r({ 1: 'PT CONTOH KANTOR' }), r({ 1: 'Rincian Retur Penjualan' }), r({ 1: 'Dari 01 Nov 2026 s/d 30 Nov 2026' }), r({ 1: 'Cabang : [Semua Cabang]' }),
        r({ 1: 'Nomor #', 3: 'Kode #', 5: 'Nama Barang', 7: 'Kuantitas', 9: '@Harga', 11: 'Total Harga', 13: 'Pelanggan', 15: 'Keterangan Retur Penjualan' }),
        r({ 1: 'SRT.WEB.0001', 3: 'RTN-004', 5: 'Pail Ukir 40', 7: 3, 9: 1000, 11: 3000, 13: 'Tropodo', 15: 'BS rotan' }),
        r({ 1: 'SRT.WEB.0001', 3: 'PLJ-005', 5: 'Rak Sepatu', 7: 1, 9: 1000, 11: 1000, 13: 'Tropodo', 15: 'BS rotan' }),
        r({ 1: 'SRT.WEB.0002', 3: 'RTN-001', 5: 'Kursi Rotan', 7: 2, 9: 1000, 11: 2000, 13: 'Malang', 15: 'BS' }),
        r({}), r({ 1: 'ACCURATE Accounting System Report' }), r({ 1: 'Halaman 1', 2: ' dari 1' })];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Rincian Retur Penjualan');
      const f = path.join(OUT, 'Rincian_Retur_uji.xlsx');
      XLSX.writeFile(wb, f);
      return f;
    })();
    await page.setInputFiles('#rtFile', fileReturWeb);
    await page.waitForSelector('#rtSimpan');
    assert.match(await page.textContent('#rtPratinjau'), /2 retur, 3 baris barang/);
    await shot('04c-retur-pratinjau');
    await page.click('#rtSimpan');
    await toastCocok(/2 retur baru/);
    await page.waitForFunction(() => /Rak Sepatu|PLJ-005/.test(document.querySelector('#rtCocok')?.textContent || ''));
    const cocokRows = await page.$$eval('#rtCocok tbody tr', (x) => x.map((tr) => tr.textContent));
    assert.ok(cocokRows.some((t) => /PLJ-005/.test(t) && /Belum diinput Accurate/.test(t)), cocokRows.join('|'));
    assert.ok(cocokRows.some((t) => /RTN-001/.test(t) && /Lebih di Accurate/.test(t)), cocokRows.join('|'));
    assert.ok(!cocokRows.some((t) => /RTN-004/.test(t)), 'yang cocok tidak tampil di Perlu dicek');
    await page.selectOption('#rtStatusC', 'COCOK');
    await page.waitForFunction(() => /RTN-004/.test(document.querySelector('#rtCocok')?.textContent || ''));
    await shot('04d-retur-pencocokan');
    const [xlsRetur] = await Promise.all([page.waitForEvent('download'), page.click('#rtExcel')]);
    assert.match(xlsRetur.suggestedFilename(), /^Pencocokan_Retur_Semua_/);
    await page.selectOption('#rtStatusC', 'masalah');
    await page.click('#kjTab [data-t="toko"]');
    await page.waitForFunction(() => /Sebagian di Accurate/.test(document.querySelector('#rtDaftar')?.textContent || ''));
    await page.click('#rtDaftar tr.klik');
    await page.waitForSelector('.modal');
    assert.match(await page.textContent('.modal'), /PLJ-005[\s\S]*2[\s\S]*1[\s\S]*1/);
    await page.click('.modal .tutup');
    assert.strictEqual((await db("select count(*)::int n from retur_accurate"))[0].n, 2);
    ok('retur barang: daftar retur toko, upload Rincian Retur Penjualan Accurate, pencocokan per barang (cocok, belum diinput, lebih), status dokumen, Excel');

    await buka('stok');
    assert.deepStrictEqual(await page.$$eval('#stTab [data-t]', (b) => b.map((x) => x.dataset.t)), ['cari', 'lambat', 'dok', 'barang']);
    assert.ok(!(await page.$$eval('.nav a[data-h]', (a) => a.map((x) => x.dataset.h))).includes('barang'), 'Master Barang digabung ke Stok & Barang');
    await page.click('#stTab [data-t="cari"]');
    await page.fill('#stCari', 'keset');
    await tunggu(700);
    assert.ok((await page.$$('#stHasil tbody tr')).length >= 3);
    // Filter: kondisi stok, kategori, merk, toko; jumlah barang; reset
    await page.fill('#stCari', '');
    await page.selectOption('#stToko', 'TRP');
    await tunggu(700);
    const semuaTrp = await page.$$eval('#stHasil tbody tr', (x) => x.length);
    assert.match(await page.textContent('#stJumlah'), new RegExp(`^${semuaTrp} barang`));
    const kategori = await page.$$eval('#stKategori option', (o) => o.map((x) => x.value).filter(Boolean));
    assert.ok(kategori.includes('Rotan') && kategori.includes('Plastik'), kategori.join(','));
    await page.selectOption('#stKategori', 'Rotan');
    await tunggu(700);
    const rotan = await page.$$eval('#stHasil tbody tr', (x) => x.map((tr) => tr.textContent));
    assert.ok(rotan.length > 0 && rotan.length < semuaTrp && rotan.every((r) => /RTN-/.test(r) && /TRP/.test(r)), rotan.join('|'));
    await page.selectOption('#stKondisi', 'habis');
    await tunggu(700);
    const habis = await db(`select count(*)::int n from stok_toko s join produk_toko p using (kode_toko, sku)
      where s.kode_toko = 'TRP' and p.kategori = 'Rotan' and s.display + s.gudang + s.shopee <= 0`);
    assert.strictEqual(await page.locator('#stHasil tbody tr').count(), habis[0].n);
    await shot('03c-filter-stok');
    await page.click('#stReset');
    await tunggu(700);
    assert.deepStrictEqual(await page.$$eval('#stKondisi, #stKategori, #stMerk', (x) => x.map((e) => e.value)), ['', '', '']);
    await page.click('#stTab [data-t="lambat"]');
    await tunggu(500);
    ok('stok: cari stok dengan filter kondisi / kategori / merk / toko, stok lambat (menu terpisah dari Stock Opname)');

    // Mutasi & penerimaan: dokumen yang dibatalkan di toko (PIN) bertanda Dibatalkan dan tidak dihitung di total
    await page.click('#stTab [data-t="dok"]');
    await page.waitForSelector('#dkHasil tbody tr');
    await page.selectOption('#perPilih', '30');
    await tunggu(700);
    const dokBatal = await page.$$eval('#dkHasil tbody tr', (x) => x.map((tr) => tr.textContent).filter((t) => /Dibatalkan/.test(t)));
    assert.strictEqual(dokBatal.length, 2, dokBatal.join('\n'));
    assert.ok(dokBatal.some((t) => /SDA/.test(t) && /DO\.2026\.11\.00103/.test(t) && /Salah input jumlah/.test(t) && /disetujui Pak Budi/.test(t)), dokBatal.join('\n'));
    assert.ok(dokBatal.some((t) => /TRP/.test(t) && /MT-/.test(t) && /Display Toko → Gudang Utama/.test(t) && /Salah arah/.test(t) && /disetujui Bu Sari/.test(t)), dokBatal.join('\n'));
    const dokDb = await db(`select coalesce(sum(total_biji) filter (where dibatalkan_at is null), 0)::int sah, count(*) filter (where dibatalkan_at is not null)::int batal
      from penerimaan_toko where diterima_at >= now() - interval '30 days'`);
    assert.strictEqual(dokDb[0].batal, 1);
    assert.match(await page.textContent('#dkJumlah'), new RegExp(`penerimaan ${dokDb[0].sah.toLocaleString('id-ID')} Biji · 2 dibatalkan tidak dihitung`));
    await shot('03d-mutasi-penerimaan');
    await page.selectOption('#dkStatus', 'batal');
    await tunggu(600);
    assert.strictEqual(await page.locator('#dkHasil tbody tr').count(), 2);
    await page.selectOption('#dkJenis', 'penerimaan');
    await tunggu(600);
    assert.strictEqual(await page.locator('#dkHasil tbody tr').count(), 1);
    assert.match(await page.textContent('#dkJumlah'), /penerimaan 0 Biji · 1 dibatalkan/);
    await page.selectOption('#dkJenis', '');
    await page.selectOption('#dkStatus', '');
    await tunggu(600);
    ok('stok: mutasi & penerimaan toko; yang dibatalkan dengan PIN bertanda Dibatalkan (alasan, penyetuju) dan tidak dihitung di total');

    await buka('kiriman');
    await page.click('#kjTab [data-t="sj"]');
    await page.waitForSelector('#kjFile');
    await page.setInputFiles('#kjFile', fileAccurate());
    await page.waitForSelector('#kjSimpan');
    assert.match(await page.textContent('#kjPratinjau'), /1 DO, 2 baris/);
    assert.match(await page.textContent('#kjPratinjau'), /MLG/);
    const [unduh] = await Promise.all([page.waitForEvent('download'), page.click('[data-unduh="0"]')]);
    const fImport = path.join(OUT, unduh.suggestedFilename());
    await unduh.saveAs(fImport);
    const isiImport = XLSX.utils.sheet_to_json(XLSX.readFile(fImport).Sheets.Penerimaan);
    assert.deepStrictEqual(isiImport.map((r) => [r.No_Surat_Jalan, r.Kode, r.Jumlah, r.Satuan]), [['DO.UJI.WEB.1', 'PLJ-003', 1, 'Dus'], ['DO.UJI.WEB.1', 'RTN-002', 10, 'Biji']]);
    await shot('04-upload-accurate');
    await page.click('#kjSimpan');
    await toastCocok(/1 surat jalan baru/);
    await page.selectOption('#kjStatus', '');
    await tunggu(600);
    assert.match(await page.textContent('#kjDaftar'), /DO\.UJI\.WEB\.1/);
    await page.click('#kjDaftar tr.klik:has-text("DO.2026.11.00102")');
    await page.waitForSelector('.modal');
    assert.match(await page.textContent('.modal'), /Selisih qty/);
    await shot('04b-detail-surat-jalan');
    await page.click('.modal .tutup');
    ok('surat jalan: upload Accurate di browser, unduh file import Trizone (Coly→Dus, Pcs→Biji), simpan, detail selisih');

    await buka('pembelian');
    await page.click('#pbIsi tr.klik');
    await page.waitForSelector('.modal [data-qty]');
    await shot('05-po-usulan');
    const qtyInput = await page.$('.modal [data-qty]');
    const sku = await qtyInput.getAttribute('data-qty');
    await qtyInput.fill('48');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/disetujui/);
    await tunggu(500);
    const [po] = await db('select no_po, status, disetujui_oleh from po');
    assert.strictEqual(po.status, 'DISETUJUI');
    assert.ok(po.disetujui_oleh);
    assert.strictEqual(Number((await db('select qty_disetujui from po_baris where no_po = $1 and sku = $2', [po.no_po, sku]))[0].qty_disetujui), 48);
    await page.click('#pbIsi tr.klik');
    await page.waitForSelector('#poAcc');
    await page.fill('#poAcc', 'PO/ACC/2026/0001');
    await page.click('.modal-kaki button:has-text("Tandai sudah dikirim")');
    await tunggu(600);
    await page.click('#pbIsi tr.klik');
    await page.click('.modal-kaki button:has-text("Terima barang")');
    await page.waitForSelector('#trNo');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Selesai/);
    await tunggu(500);
    const [po2] = await db('select status, no_po_accurate from po');
    assert.deepStrictEqual([po2.status, po2.no_po_accurate], ['SELESAI', 'PO/ACC/2026/0001']);
    const masuk1 = await db("select sum(qty)::int n from gudang_mutasi where jenis = 'TERIMA_PRINCIPAL' and referensi like 'TR-%'");
    assert.ok(masuk1[0].n > 0);
    await page.click('#pbTab [data-t="usulan"]');
    await tunggu(600);
    assert.strictEqual((await page.locator('#pbIsi .card').count()), 1, 'usulan beli satu daftar, tidak per principal');
    await page.click('#pbAtur');
    await page.fill('#atLead', '10');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Pengaturan usulan disimpan/);
    await tunggu(600);
    assert.match(await page.textContent('#pbAturTeks'), /Lead time 10 hari/);
    assert.strictEqual(Number((await db("select nilai from pengaturan where kunci = 'usulan_lead_time_hari'"))[0].nilai), 10);
    await shot('05b-usulan-beli');
    ok('pembelian: owner mengubah qty & menyetujui PO, ditandai dikirim (no. Accurate), barang diterima → stok gudang & status Selesai; usulan beli satu daftar, lead time diatur owner');

    // Master Barang = tab di menu Stok & Barang; alamat lama #barang membuka tab itu
    await page.evaluate(() => { location.hash = 'barang'; });
    await page.waitForSelector('#brIsiTabel tbody tr');
    assert.strictEqual(await page.$eval('.nav a.aktif', (a) => a.dataset.h), 'stok');
    assert.strictEqual(await page.$eval('#stTab .aktif', (b) => b.dataset.t), 'barang');
    await shot('06-stok-barang-master');
    await page.click('#brIsiTabel tr.klik:has-text("RTN-001")');
    assert.deepStrictEqual(await page.$$eval('#fSatuan option', (o) => o.map((x) => x.value)), ['Coly', 'Biji']);
    assert.strictEqual(await page.inputValue('#fSatuan'), 'Coly');
    await page.selectOption('#fSatuan', 'Biji');
    assert.deepStrictEqual([await page.inputValue('#fRasio'), await page.$eval('#fRasio', (e) => e.disabled)], ['1', true]);
    await page.click('.modal-kaki .btn.primary');
    await tungguDb("select satuan_masuk, rasio_isi from produk where sku = 'RTN-001'", ['Biji', 1]);
    await tunggu(400);
    await page.click('#brIsiTabel tr.klik:has-text("RTN-001")');
    await page.selectOption('#fSatuan', 'Coly');
    assert.strictEqual(await page.$eval('#fRasio', (e) => e.disabled), false);
    await page.fill('#fRasio', '2');
    await page.click('.modal-kaki .btn.primary');
    await tungguDb("select satuan_masuk, rasio_isi from produk where sku = 'RTN-001'", ['Coly', 2]);
    await tunggu(400);
    await page.click('#brIsiTabel tr.klik:has-text("RTN-002")');
    await page.fill('#fHarga', '27500');
    await page.click('.modal-kaki .btn.primary');
    await tungguDb("select harga_jual_konsumen::int as h from produk where sku = 'RTN-002'", [27500]);
    await page.click('#brMarkup');
    await page.fill('#mkNilai', '7');
    await page.click('.modal-kaki .btn.primary');
    await tunggu(600);
    assert.strictEqual(Number((await db("select nilai from pengaturan where kunci = 'markup_jual_ke_toko'"))[0].nilai), 0.07);
    await shot('06-master-barang');
    ok('master barang: satuan masuk pilihan Coly / Biji (Biji → isi 1 dikunci), ubah harga jual, markup 7% (owner)');

    // Tambah barang: Merk & Kategori dropdown dari daftar yang sudah ada, plus "baru…" (huruf besar/kecil beda = yang sudah ada)
    const [{ m: merkAda, k: katAda }] = await db("select (select min(merk) from produk_toko where nullif(btrim(merk), '') is not null and merk <> '-') as m, (select min(kategori) from produk_toko where nullif(btrim(kategori), '') is not null) as k");
    await page.click('#brTambah');
    await page.waitForSelector('#fMerk');
    const opsiMerk = await page.$$eval('#fMerk option', (o) => o.map((x) => x.value));
    const opsiKat = await page.$$eval('#fKat option', (o) => o.map((x) => x.value));
    assert.ok(opsiMerk.includes(merkAda) && opsiMerk.at(-1) === '__baru' && opsiMerk[0] === '', opsiMerk.join(','));
    assert.ok(opsiKat.includes(katAda) && opsiKat.at(-1) === '__baru', opsiKat.join(','));
    assert.strictEqual(await page.$eval('#fMerkBaru', (e) => e.classList.contains('hidden')), true);
    await page.fill('#fSku', 'UJI-DROP-1');
    await page.fill('#fBarcode', '8990000000991');
    await page.fill('#fNama', 'Barang uji dropdown');
    await page.selectOption('#fKat', katAda);
    await page.selectOption('#fMerk', '__baru');
    assert.strictEqual(await page.$eval('#fMerkBaru', (e) => e.classList.contains('hidden')), false);
    await page.fill('#fMerkBaru', '  Merk   Uji Baru ');
    await page.fill('#fHarga', '10000');
    await shot('06b-tambah-barang-dropdown');
    await page.click('.modal-kaki .btn.primary');
    await tungguDb("select merk, kategori from produk where sku = 'UJI-DROP-1'", ['Merk Uji Baru', katAda]);
    await tunggu(400);
    await page.click('#brTambah');
    await page.waitForSelector('#fMerk');
    await page.fill('#fSku', 'UJI-DROP-2');
    await page.fill('#fBarcode', '8990000000992');
    await page.fill('#fNama', 'Barang uji dropdown 2');
    await page.selectOption('#fMerk', merkAda);
    await page.selectOption('#fKat', '__baru');
    await page.fill('#fKatBaru', katAda.toLowerCase());
    await page.fill('#fHarga', '10000');
    await page.click('.modal-kaki .btn.primary');
    await tungguDb("select merk, kategori from produk where sku = 'UJI-DROP-2'", [merkAda, katAda]);
    await db("delete from produk where sku in ('UJI-DROP-1', 'UJI-DROP-2')");
    ok('tambah barang: Merk & Kategori pilihan dropdown dari daftar yang ada, merk / kategori baru lewat "baru…", ketikan beda huruf besar/kecil memakai yang sudah ada');

    // Harga HOUSEWARE per toko: owner mengisi dua toko, ringkasan muncul, dikosongkan = kembali harga master
    await page.click('#brHargaToko');
    await page.waitForSelector('.htHarga[data-kode="PAM"]');
    const urutModal = await page.$$eval('.htHarga', (i) => i.map((x) => x.dataset.kode));
    assert.ok(urutModal.indexOf('KRP') < urutModal.indexOf('PAM') && urutModal.indexOf('BKS') < urutModal.indexOf('DPK'), urutModal.join(','));
    await page.fill('.htHarga[data-kode="PAM"]', '5000');
    await page.fill('.htHarga[data-kode="BKS"]', '5000');
    await page.click('.modal-kaki .btn.primary');
    await tungguDb("select string_agg(kode_toko || ':' || kategori || ':' || harga::int, ',' order by kode_toko) as a from harga_kategori_toko", ['BKS:HOUSEWARE:5000,PAM:HOUSEWARE:5000']);
    await page.waitForFunction(() => /HOUSEWARE Rp\s5\.000 di Bekasi, Pamulang/.test(document.querySelector('#brJumlah')?.textContent || ''));
    await shot('06c-harga-per-toko');
    await page.click('#brHargaToko');
    await page.waitForSelector('.htHarga[data-kode="PAM"]');
    assert.deepStrictEqual([await page.inputValue('.htHarga[data-kode="PAM"]'), await page.inputValue('.htHarga[data-kode="KRP"]')], ['5000', '']);
    await page.fill('.htHarga[data-kode="BKS"]', '');
    await page.click('.modal-kaki .btn.primary');
    await tungguDb("select string_agg(kode_toko || ':' || coalesce(harga::int::text, 'master'), ',' order by kode_toko) as a from harga_kategori_toko", ['BKS:master,PAM:5000']);
    await page.waitForFunction(() => /HOUSEWARE Rp\s5\.000 di Pamulang$/.test(document.querySelector('#brJumlah')?.textContent || ''));
    await page.click('#brHargaToko');
    await page.waitForSelector('.htHarga[data-kode="PAM"]');
    await page.fill('.htHarga[data-kode="PAM"]', '');
    await page.click('.modal-kaki .btn.primary');
    await tungguDb("select count(*)::int as n from harga_kategori_toko where harga is not null", [0]);
    ok('harga HOUSEWARE per toko (owner): urut toko, simpan dua toko, ringkasan di Master Barang, dikosongkan = harga master');

    // Import Excel: unduh master → ubah di "Excel" → import → pratinjau → simpan
    await page.click('#brImport');
    await page.waitForSelector('#imFile');
    const [dlTpl] = await Promise.all([page.waitForEvent('download'), page.click('#imTemplate')]);
    const fTpl = path.join(OUT, dlTpl.suggestedFilename());
    await dlTpl.saveAs(fTpl);
    assert.deepStrictEqual(XLSX.utils.sheet_to_json(XLSX.readFile(fTpl).Sheets.Barang, { header: 1 })[0].slice(0, 8),
      ['Barcode', 'SKU', 'Nama_Barang', 'Merk', 'Kategori', 'Harga_Jual', 'Satuan_Masuk', 'Rasio_Isi_Dus']);
    const [dlMaster] = await Promise.all([page.waitForEvent('download'), page.click('#imMaster')]);
    const fMaster = path.join(OUT, dlMaster.suggestedFilename());
    await dlMaster.saveAs(fMaster);
    const master = XLSX.utils.sheet_to_json(XLSX.readFile(fMaster).Sheets.Barang, { defval: '' });
    assert.strictEqual(master.length, Number((await db('select count(*) n from produk'))[0].n));
    const rtn = master.find((r) => r.SKU === 'RTN-002');
    assert.strictEqual(rtn.Harga_Jual, 27500);
    rtn.Harga_Jual = 28000;
    assert.ok(!('Principal' in master[0]), 'file master tanpa kolom principal');
    master.push({ Barcode: '2999000000017', SKU: 'IMP-WEB-1', Nama_Barang: 'Barang Import Web', Merk: 'Uji', Kategori: 'Uji', Harga_Jual: 15000,
      Satuan_Masuk: 'Dus', Rasio_Isi_Dus: 6, Harga_Beli: 9000, Aktif: 'Ya' });
    const fUbah = path.join(OUT, 'Master_diubah.xlsx');
    const wbUbah = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wbUbah, XLSX.utils.json_to_sheet(master), 'Barang');
    XLSX.writeFile(wbUbah, fUbah);
    await page.setInputFiles('#imFile', fUbah);
    await page.waitForSelector('#imHasil .alert.ok');
    const ringkas = await page.textContent('#imHasil');
    assert.match(ringkas, /1 baru/);
    assert.match(ringkas, /1 diubah/);
    assert.match(ringkas, /harga jual: 27\.500 → 28\.000/);
    assert.match(ringkas, /harga jual 15\.000 · 1 Coly = 6 Biji · harga beli 9\.000/);
    await shot('06b-import-barang-pratinjau');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Import selesai: 1 barang baru, 1 diubah/);
    assert.strictEqual(Number((await db("select harga_jual_konsumen from produk where sku = 'RTN-002'"))[0].harga_jual_konsumen), 28000);
    const [impBaru] = await db(`select rasio_isi, satuan_masuk from produk where sku = 'IMP-WEB-1'`);
    assert.deepStrictEqual([impBaru.rasio_isi, impBaru.satuan_masuk], [6, 'Coly']);
    // File bermasalah: pratinjau menampilkan kesalahan per baris, tombol simpan mati
    const fSalah = path.join(OUT, 'Import_salah.xlsx');
    const wbSalah = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wbSalah, XLSX.utils.aoa_to_sheet([['SKU', 'Nama_Barang', 'Barcode', 'Harga_Jual'],
      ['IMP-WEB-2', '', '2999000000024', 1000], ['IMP-WEB-3', 'Barcode dobel', '2999000000017', 'seribu']]), 'Barang');
    XLSX.writeFile(wbSalah, fSalah);
    await page.click('#brImport');
    await page.setInputFiles('#imFile', fSalah);
    await page.waitForSelector('#imHasil .alert.bad');
    const teksSalah = await page.textContent('#imHasil');
    assert.match(teksSalah, /wajib ada nama/);
    assert.match(teksSalah, /sudah dipakai SKU IMP-WEB-1/);
    assert.match(teksSalah, /bukan angka/);
    assert.strictEqual(await page.$eval('.modal-kaki .btn.primary', (b) => b.disabled), true);
    await shot('06c-import-barang-salah');
    await page.click('.modal .tutup');
    ok('master barang: import Excel (unduh template & master, ubah, pratinjau, simpan; kesalahan per baris menahan simpan)');

    // Keuangan (owner): Tropodo diaktifkan sejak penjualan / pesanan pertama supaya ada jurnal otomatis
    await db(`insert into keuangan_toko (kode_toko, tanggal_mulai)
      select 'TRP', least(min(p.tanggal), (select min(mb.tgl_wib(dibuat_at)) from pesanan_toko where kode_toko = 'TRP')) from penjualan p where p.kode_toko = 'TRP'`);
    const angkaRp = (s) => Number(String(s).replace(/[^\d-]/g, ''));
    const nilaiAkun = async (kode) => angkaRp(await page.textContent(`#kuIsi tr[data-akun="${kode}"] td.num`));
    const saldoDb = async (kode, per) => Number((await db("select coalesce(sum(debit - kredit), 0) as n from mb.jurnal_baris_toko('TRP', $1) where akun = $2", [per, kode]))[0].n);
    await buka('keuangan');
    await page.waitForSelector('#kuToko');
    assert.deepStrictEqual(await page.$$eval('#kuToko option', (o) => o.map((x) => x.value)), ['TRP', 'PAM'], 'toko keuangan aktif, urut toko');
    assert.deepStrictEqual(await page.$$eval('#kuTab [data-t]', (b) => b.map((x) => x.dataset.t)), ['neraca', 'labarugi', 'jurnal', 'bukubesar', 'bank', 'faktur', 'persediaan', 'aset', 'pengaturan']);
    await page.waitForSelector('#kuIsi .alert.ok');
    assert.match(await page.textContent('#kuInfo'), /Saldo awal Tropodo .* belum diisi/);
    // Saldo awal: Kas Besar + Bank BTN − Utang Usaha → selisih ke Ekuitas Saldo Awal
    await page.click('#kuTab [data-t="pengaturan"]');
    await page.waitForSelector('#kuSa tr[data-akun="1101"] .saD');
    await page.fill('#kuSa tr[data-akun="1101"] .saD', '1.000.000');
    await page.fill('#kuSa tr[data-akun="1104"] .saD', '2.500.000');
    await page.fill('#kuSa tr[data-akun="2101"] .saK', '1500000');
    assert.strictEqual(angkaRp(await page.textContent('#kuSaEqK')), 2000000);
    assert.strictEqual(await page.textContent('#kuSaTD'), await page.textContent('#kuSaTK'));
    await page.click('#kuSimpanSa');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Saldo awal disimpan/);
    await tungguDb(`select string_agg(b.akun || ':' || b.debit::int || ':' || b.kredit::int, ',' order by b.baris_ke) as s
      from jurnal j join jurnal_baris b on b.jurnal_id = j.id where j.kode_toko = 'TRP' and j.jenis = 'saldo_awal' and j.dibatalkan_at is null`,
    ['1101:1000000:0,1104:2500000:0,2101:0:1500000,3102:0:2000000']);
    assert.strictEqual((await page.textContent('#kuInfo')).trim(), '');
    // Neraca: seimbang, Kas Besar = saldo awal + jurnal penjualan & deposit, Ekuitas Saldo Awal terisi; unduh Excel
    await page.click('#kuTab [data-t="neraca"]');
    await page.waitForSelector('#kuIsi tr[data-akun="3102"]');
    const perKu = await page.inputValue('#kuPer');
    assert.match(await page.textContent('#kuIsi .alert'), /Neraca seimbang/);
    const kasKu = await saldoDb('1101', perKu);
    // Bank BTN = saldo awal + penjualan Transfer (rekening penerima Transfer bawaan)
    const btnKu = await saldoDb('1104', perKu);
    const transferTrp = Number((await db("select coalesce(sum(subtotal), 0) as n from penjualan where kode_toko = 'TRP' and mb.kelompok_metode(metode_bayar) = 'TRANSFER' and tanggal <= $1", [perKu]))[0].n);
    assert.ok(kasKu > 1000000, `kas ${kasKu}`);
    assert.strictEqual(btnKu, 2500000 + transferTrp);
    assert.deepStrictEqual([await nilaiAkun('1101'), await nilaiAkun('1104'), await nilaiAkun('2101'), await nilaiAkun('3102')], [Math.round(kasKu), Math.round(btnKu), 1500000, 2000000]);
    await shot('13-keuangan-neraca');
    const [xlsNer] = await Promise.all([page.waitForEvent('download'), page.click('#kuUnduh')]);
    assert.match(xlsNer.suggestedFilename(), /^Neraca_TRP_\d{4}-\d{2}-\d{2}\.xlsx$/);
    const aoaNer = XLSX.utils.sheet_to_json(XLSX.readFile(await xlsNer.path()).Sheets.Neraca, { header: 1, defval: '' });
    assert.strictEqual(aoaNer.find((r) => r[0] === '1101')[2], kasKu);
    const jmlNer = (judul) => aoaNer.find((r) => r[1] === judul)[2];
    assert.strictEqual(jmlNer('JUMLAH ASET'), jmlNer('JUMLAH LIABILITAS DAN EKUITAS'));
    // Jurnal manual: tidak seimbang ditolak, seimbang disimpan
    await page.click('#kuTab [data-t="jurnal"]');
    await page.click('#kuBaru');
    await page.waitForSelector('#jBaris .jAkun');
    await page.fill('#jKet', 'Bayar listrik Desember');
    await page.locator('#jBaris tr').nth(0).locator('.jAkun').selectOption('6103');
    await page.locator('#jBaris tr').nth(0).locator('.jD').fill('350.000');
    await page.locator('#jBaris tr').nth(1).locator('.jAkun').selectOption('1101');
    await page.locator('#jBaris tr').nth(1).locator('.jK').fill('300000');
    assert.match(await page.textContent('#jTotal'), /selisih/);
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/belum sama/);
    await page.locator('#jBaris tr').nth(1).locator('.jK').fill('350000');
    assert.match(await page.textContent('#jTotal'), /seimbang/);
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Jurnal JM-\d{5} disimpan/);
    await tungguDb("select count(*)::int as n from jurnal where kode_toko = 'TRP' and jenis = 'memorial' and keterangan = 'Bayar listrik Desember' and dibatalkan_at is null", [1]);
    // Laba Rugi: penjualan di jurnal = omzet menu Penjualan; klik akun → Buku Besar
    await page.click('#kuTab [data-t="labarugi"]');
    await page.waitForSelector('#kuIsi tr[data-akun="6103"]');
    assert.match(await page.textContent('#kuIsi .alert'), /\(sama\)/);
    assert.strictEqual(await nilaiAkun('6103'), 350000);
    await page.click('#kuIsi tr[data-akun="6103"]');
    await page.waitForFunction(() => /Buku Besar 6103/.test(document.querySelector('#kuJudul')?.textContent || ''));
    await page.waitForSelector('#kuIsi tbody tr:has-text("Bayar listrik Desember")');
    assert.strictEqual(await page.$eval('#kuTab button.aktif', (b) => b.dataset.t), 'bukubesar');
    // Batal jurnal manual (owner, dengan alasan): tetap tampil dengan tanda dibatalkan
    await page.click('#kuTab [data-t="jurnal"]');
    await page.selectOption('#kuSumber', 'manual');
    await page.waitForSelector('#kuIsi [data-batal]');
    await page.click('#kuIsi [data-batal]');
    await page.click('.modal-kaki .btn.danger');
    await toastCocok(/Isi alasannya/);
    await page.fill('#kuAlasan', 'Salah tanggal');
    await page.click('.modal-kaki .btn.danger');
    await toastCocok(/Jurnal dibatalkan/);
    await page.waitForSelector('#kuIsi .pill.bad:has-text("Dibatalkan")');
    await tungguDb("select alasan_batal from jurnal where kode_toko = 'TRP' and jenis = 'memorial'", ['Salah tanggal']);
    await shot('13b-keuangan-jurnal');
    ok('keuangan (owner): toko aktif, saldo awal (selisih ke Ekuitas Saldo Awal), neraca seimbang & Excel, jurnal manual (harus seimbang), laba rugi = omzet Penjualan, klik akun → buku besar, batal jurnal dengan alasan');

    // Keuangan → Bank (owner): upload e-statement BTN (PDF) & mutasi BCA (Excel), akun otomatis, pilih akun + aturan, rekonsiliasi cocok
    assert.ok(transferTrp > 0, 'data contoh punya penjualan Transfer');
    const [thK, blK, hrK] = perKu.split('-').map(Number);
    const akhirBln = new Date(Date.UTC(thK, blK, 0)).getUTCDate();
    const dmyK = `${String(hrK).padStart(2, '0')}/${String(blK).padStart(2, '0')}/${thK}`;
    const idr = (v) => v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const BLN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    const kepalaBtn = (y) => [['Tgl & Waktu', 54, y], ['Date & Time', 63, y - 14], ['Jenis Transaksi', 207, y], ['Debit (IDR)', 358, y], ['Debit (IDR)', 366, y - 14],
      ['Kredit (IDR)', 427, y], ['Credit (IDR)', 435, y - 14], ['Saldo(IDR)', 500, y], ['Balance (IDR)', 502, y - 14]];
    const saldoBtn = [2500000 + transferTrp, 2610000 + transferTrp, 2110000 + transferTrp, 2107500 + transferTrp];
    const trxBtn = (y, jam, ket, d, k, s) => [[`${dmyK} ${jam}`, 41, y], ...ket.map((t, i) => [t, 138, y - 4 - i * 10]), [idr(d), 355, y], [idr(k), 427, y], [idr(s), 492, y]];
    const fileBtn = path.join(OUT, 'estatement_btn_uji.pdf');
    fs.writeFileSync(fileBtn, pdfTeks([
      [['Mutasi Rekening', 34, 735], ['Account Statement', 34, 721], ['TOKO TROPODO', 36, 694], ['5801999000001', 36, 677],
        [`01 ${BLN[blK - 1]} ${thK} s/d ${akhirBln} ${BLN[blK - 1]} ${thK}`, 391, 677], ...kepalaBtn(634),
        ['Saldo Awal', 41, 584], ['Begining Balance', 41, 575], ['2.500.000,00', 492, 580],
        ...trxBtn(554, '08:00:00', ['TRANSFER MASUK', 'SITI PEMBELI'], 0, transferTrp, saldoBtn[0]),
        ...trxBtn(514, '09:00:00', ['POST GL SA CA CA', 'SETTLEQRS 405801 4791242055'], 0, 110000, saldoBtn[1]),
        ...trxBtn(474, '10:00:00', ['BIFAST Outgoing', 'PT PEMASOK JAYA 0099'], 500000, 0, saldoBtn[2]),
        ...trxBtn(434, '10:00:01', ['BIFAST Outgoing', 'Biaya'], 2500, 0, saldoBtn[3]), ['1', 566, 52]],
      [...kepalaBtn(634), ['Total', 41, 600], [idr(502500), 355, 595], [idr(transferTrp + 110000), 427, 595],
        ['Saldo akhir', 41, 560], ['Ending Balance', 41, 551], [idr(saldoBtn[3]), 492, 555], ['2', 566, 52]],
    ]));
    const BLS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    const fileBca = (nama, ubah = (r) => r) => {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ubah([
        ['Tanggal', 'Keterangan', 'Cabang', 'Mutasi', 'Jenis Transaksi', 'Saldo'],
        [dmyK, 'SETORAN TUNAI VIA CDM 0101 TOKO TROPODO', '0000', 1000000, 'CR', 1000000],
        [dmyK, 'KR OTOMATIS - MID : 885000000001 TOKO UJI TGH:     207500.00 DDR:        311.25  ', '0000', 207188.75, 'CR', 1207188.75],
        [], ['Saldo Awal :', '0.0'], ['Total Kredit :', '1207188.75'], ['Total Debit :', '0.0'], ['Saldo Akhir :', '1207188.75'],
      ])), `01234567890_1${BLS[blK - 1]}${thK}-${akhirBln}${BLS[blK - 1]}${thK}`);
      const fx = path.join(OUT, nama);
      XLSX.writeFile(wb, fx);
      return fx;
    };
    const bukaUpload = async (file) => {
      await page.click('#kuUpload');
      await page.waitForSelector('#buFile');
      await page.setInputFiles('#buFile', file);
      await page.waitForSelector('#buPrev .alert');
    };
    const simpanUpload = async () => {
      await page.click('.modal-kaki .btn.primary:has-text("Simpan mutasi")');
      await page.waitForSelector('.modal:has-text("Mutasi disimpan")');
      const teks = await page.innerText('.modal .modal-isi');
      await page.click('.modal-kaki .btn.primary:has-text("Tutup")');
      await page.waitForSelector('#kuIsi [data-rek]');
      return teks.replace(/\s+/g, ' ');
    };
    await page.click('#kuTab [data-t="bank"]');
    await page.waitForSelector('#kuIsi [data-rek="1104"]');
    assert.match(await page.textContent('#kuIsi'), /Belum ada mutasi yang diupload/);
    await bukaUpload(fileBtn);
    const prevBtn = (await page.innerText('#buPrev')).replace(/\s+/g, ' ');
    assert.match(prevBtn, /Saldo tiap baris cocok\. Siap disimpan ke 1104 Bank BTN/);
    assert.match(prevBtn, /Bank BTN 5801999000001 · TOKO TROPODO/);
    assert.match(prevBtn, /4 · masuk Rp [\d.,]+ · keluar Rp 502\.500/);
    await shot('13c-keuangan-bank-upload');
    let hasilUp = await simpanUpload();
    assert.match(hasilUp, /4 transaksi baru disimpan\./);
    assert.match(hasilUp, /2 diberi akun otomatis .* 1 transfer pembeli .* 1 belum diberi akun.*Nomor rekening 5801999000001 disimpan/);
    // Hanya baris yang belum diberi akun: BIFAST ke pemasok (biaya BIFAST 2.500 kena aturan bawaan)
    await page.waitForSelector('#bkBaris tr');
    assert.deepStrictEqual(await page.$$eval('#bkBaris tr', (r) => r.map((x) => x.cells[2].textContent.trim())), ['BIFAST Outgoing PT PEMASOK JAYA 0099']);
    await page.click('#bkBaris [data-atur="0"]');
    await page.waitForSelector('#baLawan');
    assert.strictEqual(await page.locator('#baLawan option[value="KASIR"]').count(), 0, 'uang keluar tidak bisa ditandai dari kasir');
    await page.selectOption('#baLawan', '2101');
    await page.check('#baAturan');
    await page.fill('#baKunci', 'PT PEMASOK');
    assert.match(await page.textContent('#baJml'), /cocok dengan 0 mutasi lain/);
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Akun dan aturan disimpan/);
    await page.waitForSelector('#kuIsi .kosong:has-text("sudah diberi akun")');
    await tungguDb("select string_agg(coalesce(lawan, '-') || ':' || kasir || ':' || (diatur_at is not null), ',' order by tanggal, waktu) from bank_mutasi where kode_toko = 'TRP' and akun = '1104' and not batal",
      ['-:true:false,1102:false:false,2101:false:true,6107:false:false']);
    assert.deepStrictEqual(await db("select lawan, arah from bank_aturan where kata_kunci = 'PT PEMASOK'"), [{ lawan: '2101', arah: 'keluar' }]);
    // Rekonsiliasi BTN: saldo buku = rekening koran
    const kartuBtn = (await page.innerText('#kuIsi [data-rek="1104"]')).replace(/\s+/g, ' ');
    assert.match(kartuBtn, /rek\. 5801999000001/);
    assert.match(kartuBtn, /Selisih Rp 0 Cocok/);
    assert.strictEqual(await page.locator('#kuIsi [data-rek="1104"] .pill.warn').count(), 0);
    // Upload ulang file yang sama: semua dilewati
    await bukaUpload(fileBtn);
    hasilUp = await simpanUpload();
    assert.match(hasilUp, /0 transaksi baru disimpan, 4 sudah pernah diupload \(dilewati\)/);
    // File salah ditolak sebelum disimpan
    await bukaUpload(fileBca('bca_salah.xlsx', (r) => { r[2][5] = 1207188.70; return r; }));
    assert.match(await page.textContent('#buPrev .alert.bad'), /Saldo baris 2 .*tidak cocok/);
    await page.setInputFiles('#buFile', fileAccurate());
    await page.waitForSelector('#buPrev .alert.bad:has-text("bukan mutasi rekening BCA")');
    await page.click('.modal .tutup');
    // BCA: setoran tunai (aturan → Kas Besar) dan KR OTOMATIS (masuk bersih, potongan MDR ke 6107)
    await bukaUpload(fileBca('mutasi_bca_uji.xlsx'));
    assert.match(await page.textContent('#buPrev'), /Siap disimpan ke 1103 Bank BCA/);
    hasilUp = await simpanUpload();
    assert.match(hasilUp, /2 transaksi baru disimpan\..*2 diberi akun otomatis.*Semua transaksi sudah diberi akun/);
    assert.strictEqual(await page.inputValue('#kuRek'), '1103');
    assert.strictEqual(await page.inputValue('#kuStatus'), 'semua');
    await page.waitForSelector('#bkBaris tr');
    const barisBca = await page.$$eval('#bkBaris tr', (r) => r.map((x) => x.innerText.replace(/\s+/g, ' ').trim()));
    assert.strictEqual(barisBca.length, 2);
    assert.match(barisBca[0], /SETORAN TUNAI .*Rp 1\.000\.000 .*1101 Kas Besar · aturan “SETORAN TUNAI”/);
    assert.match(barisBca[1], /kotor Rp 207\.500, potongan Rp 311,25 → 6107 .*Rp 207\.188,75 .*1102/);
    assert.match((await page.innerText('#kuIsi [data-rek="1103"]')).replace(/\s+/g, ' '), /Saldo rekening koran Rp 1\.207\.188,75 Saldo buku 1103 Rp 1\.207\.188,75 Selisih Rp 0 Cocok/);
    const [xlsBank] = await Promise.all([page.waitForEvent('download'), page.click('#kuUnduh')]);
    assert.match(xlsBank.suggestedFilename(), /^Mutasi_BankBCA_TRP_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.xlsx$/);
    const aoaBank = XLSX.utils.sheet_to_json(XLSX.readFile(await xlsBank.path()).Sheets.Mutasi, { header: 1, defval: '' });
    assert.deepStrictEqual(aoaBank.slice(1).map((r) => [r[3], r[5], r[7]]), [[1000000, 0, '1101'], [207188.75, 311.25, '1102']]);
    await shot('13d-keuangan-bank');
    // Aturan akun: daftar dengan jumlah pemakaian
    await page.click('#kuAturan');
    await page.waitForSelector('#arIsi tbody tr');
    const sel = await page.$$eval('#arIsi tbody tr', (r) => r.map((x) => [...x.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim())));
    const aturanKu = (k) => sel.find((c) => c[0] === k);
    assert.deepStrictEqual(aturanKu('berisi PT PEMASOK').slice(1, 6), ['Uang keluar', '', '2101 Utang Usaha', '100', '0']);
    assert.deepStrictEqual(aturanKu('berisi SETTLEQRS').slice(1, 6).filter((_, i) => i !== 2), ['Uang masuk', '', '30', '1']);
    await page.click('.modal-kaki .btn.primary:has-text("Tutup")');
    // Batal upload BCA (owner, dengan alasan), lalu file yang sama boleh diupload ulang
    await page.click('#kuIsi tr:has-text("1103 · BCA") [data-batal-up]');
    await page.fill('#buAlasan', 'Salah rekening');
    await page.click('.modal-kaki .btn.danger');
    await toastCocok(/Upload dibatalkan/);
    await page.waitForSelector('#kuIsi .pill.bad:has-text("Dibatalkan")');
    await tungguDb("select count(*) filter (where batal)::int as batal, count(*) filter (where not batal)::int as aktif from bank_mutasi where kode_toko = 'TRP' and akun = '1103'", [2, 0]);
    await bukaUpload(fileBca('mutasi_bca_uji.xlsx'));
    hasilUp = await simpanUpload();
    assert.match(hasilUp, /2 transaksi baru disimpan\./);
    // Neraca tetap seimbang; Bank BCA & BTN = rekening koran, setoran tunai mengurangi Kas Besar
    await page.click('#kuTab [data-t="neraca"]');
    await page.waitForSelector('#kuIsi tr[data-akun="1103"]');
    assert.match(await page.textContent('#kuIsi .alert'), /Neraca seimbang/);
    assert.deepStrictEqual([await nilaiAkun('1103'), await nilaiAkun('1104'), await nilaiAkun('1101')],
      [1207189, Math.round(saldoBtn[3]), Math.round(await saldoDb('1101', perKu))]);
    assert.strictEqual(await saldoDb('1101', perKu), kasKu - 1000000);
    await page.click('#kuTab [data-t="jurnal"]');
    await page.selectOption('#kuSumber', 'otomatis');
    await page.waitForSelector(`#kuIsi .mono:has-text("BTN-${perKu.replace(/-/g, '')}")`);
    assert.ok(await page.locator('#kuIsi .pill:has-text("Mutasi bank")').count() > 0);
    ok('keuangan bank (owner): upload e-statement BTN (PDF) & mutasi BCA (Excel) dengan pratinjau, file salah ditolak, upload ulang dilewati, akun otomatis (aturan, transfer pembeli dari kasir, potongan MDR), pilih akun + aturan baru, rekonsiliasi cocok, Excel, batal upload lalu upload ulang, neraca seimbang');
    // Keuangan → Faktur & Pembayaran (owner): upload Rincian Faktur Penjualan Accurate, catat pembayaran dari mutasi bank & tunai, bagi ke faktur
    const fileFakturUji = (nama) => {
      const r = (isi) => { const a = new Array(20).fill(null); for (const [i, v] of Object.entries(isi)) a[i] = v; return a; };
      const blok = (no, pel, items, pajak = 0, jt = null) => {
        const sub = items.reduce((s, [, , q, , h]) => s + q * h, 0);
        return [r({ 2: 'Nomor #', 4: ':', 5: no, 9: 'Pelanggan', 11: ':', 13: pel }), r({ 2: 'Tanggal', 4: ':', 5: dmyK, ...(jt ? { 9: 'Tgl Jatuh Tempo', 11: ':', 13: jt } : {}) }),
          r({ 3: 'Kode #', 7: 'Nama Barang', 12: 'Kuantitas', 15: 'Satuan', 17: '@Harga', 19: 'Total Harga' }),
          ...items.map(([k, n, q, s, h]) => r({ 3: k, 7: n, 12: q, 15: s, 17: h, 19: q * h })),
          r({ 15: 'Sub Total', 17: ':', 19: sub }), ...(pajak ? [r({ 15: 'PPN', 17: ':', 19: pajak })] : []), r({ 15: 'Total', 17: ':', 19: sub + pajak })];
      };
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([r({ 1: 'PT Pemasok Jaya' }), r({ 1: 'Rincian Faktur Penjualan' }),
        ...blok('FJ-UJI-001', 'Tropodo', [['PLJ-001', 'Ember Plastik 20L', 2, 'Coly', 150000]], 0, dmyK),
        ...blok('FJ-UJI-002', 'Tropodo Special', [['RTN-001', 'Kursi Rotan Olive', 4, '', 100000]], 44000),
        ...blok('FJ-UJI-003', 'Malang', [['PLJ-001', 'Ember Plastik 20L', 1, 'Coly', 100000]]),
        ...blok('FJ-UJI-004', 'Toko Baru Uji', [['ZZ-999', 'Barang Lain', 1, 'Pcs', 50000]]),
        r({ 1: 'ACCURATE Accounting System Report' })]), 'Rincian');
      const p = path.join(OUT, nama);
      XLSX.writeFile(wb, p);
      return p;
    };
    const ringkasAp = async () => {
      await page.waitForSelector('#apRingkas tr.klik');
      return page.$$eval('#apRingkas tr.klik', (r) => r.map((x) => [...x.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim())));
    };
    await page.click('#kuTab [data-t="faktur"]');
    await page.waitForSelector('#apLihat');
    await page.waitForSelector('#kuIsi .alert.warn:has-text("1 transfer keluar")');
    assert.match(await page.textContent('#kuIsi'), /Belum ada faktur pemasok/);
    // Upload: pratinjau, lalu simpan; Malang = toko lain, nama baru = belum dipetakan
    await page.click('#apUpload');
    await page.setInputFiles('#fuFile', fileAccurate());
    await page.waitForSelector('#fuPrev .alert.bad:has-text("bukan laporan Rincian Faktur")');
    await page.setInputFiles('#fuFile', fileFakturUji('Rincian_Faktur_uji.xlsx'));
    await page.waitForSelector('#fuPrev .alert.ok');
    assert.match((await page.innerText('#fuPrev')).replace(/\s+/g, ' '), /Rincian Faktur Penjualan · PT Pemasok Jaya .*4 faktur · 4 baris barang · total Rp 894\.000 \(PPN Rp 44\.000\)/);
    await shot('13e-keuangan-faktur-upload');
    await page.click('.modal-kaki .btn.primary');
    await page.waitForSelector('.modal h3:has-text("Faktur disimpan")');
    const hasilFk = (await page.innerText('.modal')).replace(/\s+/g, ' ');
    assert.match(hasilFk, /2 faktur baru disimpan untuk TRP Tropodo\./);
    assert.match(hasilFk, /1 faktur untuk toko lain/);
    assert.match(hasilFk, /Pelanggan belum dipetakan ke toko .*Toko Baru Uji/);
    await page.click('.modal-kaki .btn.primary');
    assert.deepStrictEqual((await ringkasAp()).map((c) => [c[0], c[1], c[2], c[9]]), [['PT Pemasok Jaya', '2', 'Rp 744.000', 'Rp 744.000']]);
    assert.deepStrictEqual(await db("select nomor, total::int, pajak::int from faktur where kode_toko = 'TRP' order by nomor"),
      [{ nomor: 'FJ-UJI-001', total: 300000, pajak: 0 }, { nomor: 'FJ-UJI-002', total: 444000, pajak: 44000 }]);
    // Pembayaran dari baris mutasi BTN (berakun Utang Usaha): tanggal & jumlah ikut mutasi, isi otomatis terlama dulu
    await page.click('#apDariBank');
    await page.waitForSelector('#byAkun');
    assert.match(await page.inputValue('#byAkun'), /^M:\d+$/);
    assert.deepStrictEqual([await page.inputValue('#byJml'), await page.$eval('#byJml', (i) => i.disabled)], ['500.000', true]);
    await page.selectOption('#byPemasok', { label: 'PT Pemasok Jaya' });
    await page.waitForSelector('#byFaktur .apBagi');
    await page.click('#byFaktur [data-otomatis]');
    assert.deepStrictEqual(await page.$$eval('#byFaktur .apBagi', (x) => x.map((i) => i.value)), ['300.000', '200.000']);
    assert.match(await page.textContent('#byFaktur [data-info]'), /habis dibagi/);
    await shot('13f-keuangan-bayar');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Pembayaran dicatat dan dibagi ke faktur/);
    await page.waitForFunction(() => !document.querySelector('#kuIsi .alert.warn'));
    // Pembayaran tunai lebih dari sisa tagihan: sisanya belum dibagi (hutang bersih minus)
    await page.click('#apBayar');
    await page.waitForSelector('#byAkun');
    await page.selectOption('#byAkun', '1101');
    await page.selectOption('#byPemasok', { label: 'PT Pemasok Jaya' });
    await page.fill('#byJml', '300.000');
    await page.waitForSelector('#byFaktur .apBagi');
    assert.strictEqual(await page.locator('#byFaktur .apBagi').count(), 1, 'hanya faktur yang belum lunas');
    await page.fill('#byFaktur .apBagi', '250.000');
    assert.match(await page.textContent('#byFaktur [data-info]'), /melebihi sisa tagihan/);
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/melebihi sisa tagihannya/);
    await page.click('#byFaktur [data-otomatis]');
    assert.strictEqual(await page.inputValue('#byFaktur .apBagi'), '244.000');
    assert.match(await page.textContent('#byFaktur [data-info]'), /sisa belum dibagi Rp 56\.000/);
    await page.fill('#byKet', 'Tunai ke sales');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Rp 56\.000 belum dibagi ke faktur/);
    await page.waitForFunction(() => /-Rp|Rp\s?-|−/.test(document.querySelector('#apRingkas')?.innerText || ''));
    const rkAp = (await ringkasAp())[0];
    assert.deepStrictEqual([rkAp[1], rkAp[2], rkAp[8]], ['0', '-', 'Rp 56.000']);
    assert.match(rkAp[9], /-Rp\s?56\.000|Rp\s?-56\.000/);
    assert.match(await page.textContent('#kuIsi'), /Cocokkan dengan buku/);
    assert.deepStrictEqual(await db(`select y.akun, y.jumlah::int, (y.bank_mutasi_id is not null) as bank, coalesce(sum(g.jumlah) filter (where g.dibatalkan_at is null), 0)::int as dibagi
      from pembayaran y left join pembayaran_bagi g on g.pembayaran_id = y.id where y.kode_toko = 'TRP' group by y.id order by y.id`),
    [{ akun: '1104', jumlah: 500000, bank: true, dibagi: 500000 }, { akun: '1101', jumlah: 300000, bank: false, dibagi: 244000 }]);
    // Daftar faktur → rincian: barang & pembayaran; batalkan pembagian yang salah
    await page.selectOption('#apLihat', 'faktur');
    await page.selectOption('#apStatus', 'semua');
    await page.waitForSelector('#apDaftar tbody tr:has-text("FJ-UJI-002")');
    assert.deepStrictEqual(await page.$$eval('#apDaftar tbody tr', (r) => r.map((x) => [x.cells[1].innerText.trim(), x.cells[7].innerText.trim()])),
      [['FJ-UJI-001', 'Lunas'], ['FJ-UJI-002', 'Lunas']]);
    const [xlsFk] = await Promise.all([page.waitForEvent('download'), page.click('#kuUnduh')]);
    assert.strictEqual(xlsFk.suggestedFilename(), 'Faktur_pemasok_TRP_semua.xlsx');
    assert.deepStrictEqual(XLSX.utils.sheet_to_json(XLSX.readFile(await xlsFk.path()).Sheets.Faktur, { header: 1 }).slice(1).map((x) => [x[1], x[9], x[11]]),
      [['FJ-UJI-001', 300000, 0], ['FJ-UJI-002', 444000, 0]]);
    await page.click('#apDaftar tbody tr:has-text("FJ-UJI-002")');
    await page.waitForSelector('.modal h3:has-text("Faktur FJ-UJI-002")');
    const rinciFk = (await page.innerText('.modal')).replace(/\s+/g, ' ');
    assert.match(rinciFk, /RTN-001 Kursi Rotan Olive 4 Coly \(master\)/);
    assert.match(rinciFk, /Bank BTN Rp 200\.000 .*Kas Besar \(tunai\) Rp 244\.000/);
    await page.click('.modal [data-batal-bagi] >> nth=1');
    await page.fill('#apAlasan', 'Salah faktur');
    await page.click('.modal-kaki .btn.danger');
    await toastCocok(/Pembagian dibatalkan/);
    await page.waitForSelector('#apDaftar tbody tr:has-text("Dibayar sebagian")');
    // Daftar pembayaran → bagi lagi sisa pembayaran tunai
    await page.selectOption('#apLihat', 'bayar');
    await page.selectOption('#perPilih', '30');
    await page.waitForSelector('#apBayarBaris [data-bagi]');
    assert.strictEqual(await page.locator('#apBayarBaris [data-hubung]').count(), 0, 'pembayaran dari mutasi tidak perlu dicocokkan lagi');
    await page.click('#apBayarBaris [data-bagi]');
    await page.waitForSelector('.modal #bgFaktur .apBagi');
    await page.click('#bgFaktur [data-otomatis]');
    assert.strictEqual(await page.inputValue('#bgFaktur .apBagi'), '244.000');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Pembagian disimpan/);
    await tungguDb("select count(*)::int, sum(jumlah)::int from pembayaran_bagi where dibatalkan_at is null", [3, 744000]);
    await shot('13g-keuangan-pembayaran');
    // Jurnal: faktur (Persediaan + PPN Masukan / Utang Usaha) & bayar tunai; neraca tetap seimbang
    await page.click('#kuTab [data-t="neraca"]');
    await page.waitForSelector('#kuIsi tr[data-akun="1402"]');
    assert.match(await page.textContent('#kuIsi .alert'), /Neraca seimbang/);
    assert.strictEqual(await nilaiAkun('1402'), 44000);
    await page.click('#kuTab [data-t="jurnal"]');
    await page.selectOption('#kuSumber', 'otomatis');
    await page.waitForSelector('#kuIsi .pill:has-text("Faktur pemasok")');
    assert.ok(await page.locator('#kuIsi .pill:has-text("Bayar pemasok")').count() === 1, 'pembayaran dari bank tidak dijurnal dua kali');
    ok('keuangan faktur & pembayaran (owner): upload Rincian Faktur Penjualan Accurate (pratinjau, file salah ditolak, toko lain & pelanggan belum dipetakan dilewati), bayar dari mutasi bank & tunai, isi otomatis terlama dulu, isian melebihi sisa ditolak, hutang bersih minus, rincian faktur, batal & bagi ulang, Excel, jurnal & neraca seimbang');

    // Keuangan → Faktur & Pembayaran: centang Lunas per nota & pembulatan sisa kecil (akun Pembulatan), lalu keadaan dikembalikan
    const bukaFk1 = async () => {
      await page.selectOption('#apLihat', 'faktur');
      await page.selectOption('#apStatus', 'semua');
      await page.waitForSelector('#apDaftar tbody tr:has-text("FJ-UJI-001")');
      await page.click('#apDaftar tbody tr:has-text("FJ-UJI-001")');
      await page.waitForSelector('.modal h3:has-text("Faktur FJ-UJI-001")');
    };
    const batalBagiFk1 = async (teks, alasan) => {
      await bukaFk1();
      await page.click(`.modal tr:has-text("${teks}") [data-batal-bagi]`);
      await page.fill('#apAlasan', alasan);
      await page.click('.modal-kaki .btn.danger');
      await page.waitForFunction(() => !document.querySelector('.modal'));
    };
    const bagiBankFk1 = async () => {
      await page.selectOption('#apLihat', 'bayar');
      await page.waitForSelector('#apBayarBaris tr:has-text("Bank BTN") [data-bagi]');
      await page.click('#apBayarBaris tr:has-text("Bank BTN") [data-bagi]');
      await page.waitForSelector('.modal #bgFaktur .apBagi');
      assert.strictEqual(await page.locator('#bgFaktur .apBagi').count(), 1);
    };
    const sqlFk1 = "select (f.total - mb.faktur_dibayar(f.id))::float from faktur f where f.nomor = 'FJ-UJI-001'";
    const sqlBulat = "select count(*)::int, coalesce(sum(jumlah), 0)::float from pembayaran where akun = '4203' and dibatalkan_at is null";
    await page.click('#kuTab [data-t="faktur"]');
    await page.waitForSelector('#apLihat');
    await batalBagiFk1('Bank BTN', 'Uji pembulatan');
    await tungguDb(sqlFk1, [300000]);
    await bagiBankFk1();
    // Centang Lunas = isian sebesar sisa tagihan; dilepas = kosong; isian sendiri yang pas juga mencentang
    assert.strictEqual(await page.locator('#bgFaktur .apBulatL:not(.hidden)').count(), 0);
    await page.check('#bgFaktur .apLunas');
    assert.strictEqual(await page.inputValue('#bgFaktur .apBagi'), '300.000');
    assert.match(await page.textContent('#bgFaktur [data-info]'), /habis dibagi/);
    await page.uncheck('#bgFaktur .apLunas');
    assert.strictEqual(await page.inputValue('#bgFaktur .apBagi'), '');
    await page.fill('#bgFaktur .apBagi', '300.000');
    assert.strictEqual(await page.isChecked('#bgFaktur .apLunas'), true);
    // Kurang Rp 2.000: di atas batas, tanpa pilihan pembulatan. Kurang Rp 500: pilihan "bulatkan sisa" muncul
    await page.fill('#bgFaktur .apBagi', '298.000');
    assert.strictEqual(await page.isChecked('#bgFaktur .apLunas'), false);
    assert.strictEqual(await page.locator('#bgFaktur .apBulatL:not(.hidden)').count(), 0);
    await page.fill('#bgFaktur .apBagi', '299.500');
    assert.match((await page.innerText('#bgFaktur .apBulatL:not(.hidden)')).replace(/\s+/g, ' '), /bulatkan sisa Rp 500/);
    await page.check('#bgFaktur .apBulat');
    assert.match(await page.textContent('#bgFaktur [data-info]'), /pembulatan Rp 500/);
    await shot('13i-keuangan-pembulatan');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Sisa 1 nota dibulatkan/);
    await tungguDb(sqlBulat, [1, 500]);
    await tungguDb(sqlFk1, [0]);
    await page.waitForSelector('#apBayarBaris tr:has-text("sisa kecil, tidak ditransfer")');
    assert.match((await page.innerText('#apBayarBaris tr:has-text("sisa kecil, tidak ditransfer")')).replace(/\s+/g, ' '), /Pembulatan .*Rp 500 .*FJ-UJI-001/);
    // Batal pembagian pembulatan dari rincian faktur: pembulatannya ikut batal, faktur ditandai "bisa dibulatkan"
    await bukaFk1();
    assert.match((await page.innerText('.modal')).replace(/\s+/g, ' '), /Pembulatan Rp 500/);
    assert.strictEqual(await page.locator('.modal-kaki button:has-text("Bulatkan sisa")').count(), 0, 'faktur lunas tanpa tombol bulatkan');
    await page.click('.modal-kaki button:has-text("Tutup")');
    await batalBagiFk1('Pembulatan', 'Salah bulat');
    await tungguDb(sqlBulat, [0, 0]);
    await page.waitForSelector('#apDaftar tbody tr:has-text("FJ-UJI-001"):has-text("bisa dibulatkan")');
    // Tombol "Bulatkan sisa" di rincian faktur
    await bukaFk1();
    await page.click('.modal-kaki button:has-text("Bulatkan sisa Rp 500")');
    await page.waitForSelector('.modal h3:has-text("Bulatkan sisa faktur FJ-UJI-001")');
    await page.click('.modal-kaki button:text-is("Bulatkan")');
    await toastCocok(/Sisa faktur FJ-UJI-001 dibulatkan/);
    await tungguDb(sqlBulat, [1, 500]);
    await tungguDb(sqlFk1, [0]);
    // Kembalikan: batalkan pembulatan & pembagian Rp 299.500, lalu bagi penuh dengan centang Lunas
    await batalBagiFk1('Pembulatan', 'Selesai uji');
    await tungguDb(sqlBulat, [0, 0]);
    await batalBagiFk1('299.500', 'Selesai uji');
    await tungguDb(sqlFk1, [300000]);
    await bagiBankFk1();
    await page.check('#bgFaktur .apLunas');
    await page.click('.modal-kaki .btn.primary');
    await tungguDb("select count(*)::int, sum(jumlah)::int from pembayaran_bagi where dibatalkan_at is null", [3, 744000]);
    await tungguDb(sqlFk1, [0]);
    ok('keuangan faktur & pembayaran: centang Lunas per nota (isi = sisa tagihan), pilihan "bulatkan sisa" hanya untuk sisa kecil, pembulatan jadi pembayaran akun Pembulatan & nota lunas, batal pembagian = pembulatan ikut batal, tombol Bulatkan sisa di rincian faktur');

    // Keuangan → Aset Tetap (owner): tambah aset (pratinjau penyusutan), daftar & pembanding buku, jadwal, lepas, batal lepas, Excel, batal
    const mulaiTrp = (await db("select tanggal_mulai::text as t from keuangan_toko where kode_toko = 'TRP'"))[0].t;
    const tglAset = (await db("select (date_trunc('month', $1::date) - interval '14 months' + interval '9 days')::date::text as t", [mulaiTrp]))[0].t;
    const lamaAset = (await db(`select count(*)::int as n from generate_series(1, 24) i
      where (date_trunc('month', $1::date) + make_interval(months => i) - interval '1 day')::date < $2::date`, [tglAset, mulaiTrp]))[0].n;
    const barisAset = async () => (await page.$$eval('#atDaftar tbody tr', (r) => r.map((x) => [...x.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim()))))[0];
    const bukaAset = async () => {
      await page.click('#atDaftar tbody tr');
      await page.waitForSelector('.modal h3:has-text("Aset · Rak gondola uji")');
    };
    await page.click('#kuTab [data-t="aset"]');
    await page.waitForSelector('#atBaru');
    await page.waitForSelector('#kuIsi .kosong:has-text("Belum ada aset tetap")');
    await page.click('#atBaru');
    await page.waitForSelector('.modal #atNama');
    assert.deepStrictEqual(await page.$$eval('#atAkun option', (o) => o.map((x) => x.textContent)), ['1501 · Inventaris Toko', '1502 · Renovasi Toko', '1503 · Kendaraan']);
    assert.match(await page.textContent('#atPrev'), /Isi harga perolehan, umur manfaat, dan tanggal/);
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Isi nama asetnya dulu/);
    await page.fill('#atNama', 'Rak gondola uji');
    await page.fill('#atHarga', '12.000.000');
    await page.fill('#atUmur', '24');
    assert.match((await page.innerText('#atPrev')).replace(/\s+/g, ' '), /Penyusutan Rp 500\.000 per bulan selama 24 bulan \(2 tahun\)/);
    assert.doesNotMatch(await page.textContent('#atPrev'), /Dibeli sebelum pembukuan/);
    await page.fill('#atTgl', tglAset);
    assert.match((await page.innerText('#atPrev')).replace(/\s+/g, ' '), new RegExp(`Dibeli sebelum pembukuan mulai .*akumulasi penyusutan ${lamaAset} bulan \\(Rp ${(lamaAset * 500000).toLocaleString('id-ID').replace(/\./g, '\\.')}\\) di Saldo awal`));
    await page.fill('#atKet', 'Dibeli sebelum buka');
    await shot('13m-keuangan-aset-form');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Aset tetap disimpan/);
    await page.waitForSelector('#atDaftar tbody tr');
    const akmAset = (await db("select coalesce(sum(nilai), 0)::float as n, count(*)::int as b from mb.aset_jadwal('TRP', mb.tgl_wib(now()))"))[0];
    assert.ok(akmAset.b >= lamaAset && akmAset.b < 24);
    const rpUji = (n) => `Rp ${n.toLocaleString('id-ID')}`;
    let ba = await barisAset();
    assert.deepStrictEqual([ba[0], ba[1], ba[3], ba[5], ba[6], ba[7], ba[8]],
      ['Rak gondola uji Dibeli sebelum buka', 'Inventaris Toko', 'Rp 12.000.000', 'Rp 500.000', rpUji(akmAset.n), rpUji(12000000 - akmAset.n), 'Disusutkan']);
    assert.deepStrictEqual(await page.$$eval('#kuIsi .stat .nilai', (x) => x.map((e) => e.textContent)), ['Rp 12.000.000', rpUji(akmAset.n), rpUji(12000000 - akmAset.n), 'Rp 500.000']);
    // Pembelian "sudah dicatat" tetapi saldo awal belum memuat aset ini → pembanding buku belum cocok
    assert.match((await page.innerText('#atCocok')).replace(/\s+/g, ' '), /Harga perolehan aset tetap Rp 12\.000\.000 .*Belum cocok/);
    await shot('13n-keuangan-aset-tetap');
    // Jadwal: 24 bulan, bulan sebelum pembukuan tidak dijurnal
    await bukaAset();
    assert.strictEqual(await page.locator('#atJadwal tbody tr').count(), 24);
    assert.strictEqual(await page.locator('#atJadwal tbody tr:has-text("sebelum pembukuan (saldo awal)")').count(), lamaAset);
    assert.match((await page.innerText('#atJadwal tbody tr >> nth=23')).replace(/\s+/g, ' '), /^24 .*Rp 500\.000 Rp 12\.000\.000 Rp 0/);
    // Lepas aset: keluar dari neraca (jurnal "Aset tetap"), neraca tetap seimbang
    await page.click('.modal-kaki button:has-text("Lepas / jual aset")');
    await page.waitForSelector('.modal #atLepasKet');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Isi keterangannya dulu/);
    await page.fill('#atLepasKet', 'Rusak');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Aset dilepas/);
    await page.waitForSelector('#atDaftar tbody tr:has-text("Dilepas")');
    assert.deepStrictEqual(await page.$$eval('#kuIsi .stat .nilai', (x) => x.map((e) => e.textContent)), ['Rp 0', 'Rp 0', 'Rp 0', 'Rp 0']);
    await page.click('#kuTab [data-t="jurnal"]');
    await page.selectOption('#kuSumber', 'otomatis');
    await page.waitForSelector('#kuIsi .pill:has-text("Aset tetap")');
    assert.match((await page.innerText('#kuIsi')).replace(/\s+/g, ' '), /ATL-\d{5} .*Pelepasan aset: Rak gondola uji/);
    await page.click('#kuTab [data-t="neraca"]');
    await page.waitForSelector('#kuIsi .alert:has-text("Neraca")');
    assert.match(await page.textContent('#kuIsi .alert'), /Neraca seimbang/);
    // Batal pelepasan → disusutkan lagi; Excel; batal aset (salah input) → jurnalnya hilang
    await page.click('#kuTab [data-t="aset"]');
    await page.waitForSelector('#atDaftar tbody tr:has-text("Dilepas")');
    await bukaAset();
    assert.strictEqual(await page.locator('.modal-kaki button:has-text("Lepas / jual aset")').count(), 0);
    await page.click('.modal-kaki button:has-text("Batalkan pelepasan")');
    await page.waitForSelector('.modal h3:has-text("Batalkan pelepasan aset?")');
    await page.click('.modal-kaki .btn.primary:text-is("Batalkan pelepasan")');
    await toastCocok(/Pelepasan dibatalkan/);
    await page.waitForSelector('#atDaftar tbody tr:has-text("Disusutkan")');
    const [xlsAt] = await Promise.all([page.waitForEvent('download'), page.click('#kuUnduh')]);
    assert.match(xlsAt.suggestedFilename(), /^Aset_tetap_TRP_\d{4}-\d\d-\d\d\.xlsx$/);
    assert.deepStrictEqual(XLSX.utils.sheet_to_json(XLSX.readFile(await xlsAt.path()).Sheets['Aset tetap'], { header: 1 }).slice(1).map((x) => [x[0], x[1], x[3], x[5], x[6], x[8], x[10]]),
      [['Rak gondola uji', 'Inventaris Toko', 12000000, 24, 500000, akmAset.n, 'Disusutkan']]);
    await bukaAset();
    await page.click('.modal-kaki button:has-text("Batalkan aset")');
    await page.fill('#apAlasan', 'Uji selesai');
    await page.click('.modal-kaki .btn.danger');
    await toastCocok(/Aset dibatalkan/);
    await page.waitForSelector('#atDaftar tbody tr:has-text("Dibatalkan")');
    await tungguDb("select count(*)::int from aset_tetap where dibatalkan_at is null", [0]);
    assert.deepStrictEqual(await db("select count(*)::int as n from mb.jurnal_baris_toko('TRP', mb.tgl_wib(now())) where sumber = 'aset'"), [{ n: 0 }]);
    ok('keuangan aset tetap (owner): tambah aset dengan pratinjau penyusutan (petunjuk saldo awal untuk aset lama), daftar & ringkasan = hitungan database, pembanding buku, jadwal per bulan, lepas aset (jurnal Aset tetap, neraca seimbang), batal pelepasan, Excel, batal aset');

    // Keuangan → Persediaan (owner): hitungan nilai stok & HPP, harga pokok per barang, surat jalan faktur, jurnal HPP otomatis
    const hariDb = (await db('select mb.tgl_wib(now())::text as h'))[0].h;
    const targetDb = async () => (await db("select dagang::float, rusak::float, perjalanan::float, belum_ditagih::float from mb.persediaan_target('TRP', $1) order by n desc limit 1", [hariDb]))[0];
    await page.click('#kuTab [data-t="persediaan"]');
    await page.waitForSelector('#psBulan tr');
    assert.match(await page.textContent('#kuIsi .alert.warn'), /Jurnal HPP otomatis belum menyala/);
    const tgt = await targetDb();
    const statPs = await page.$$eval('#kuIsi .stat', (x) => x.map((s) => [s.querySelector('.label').textContent, s.querySelector('.nilai').textContent]));
    assert.deepStrictEqual(statPs.map(([l, v]) => [l, angkaRp(v)]), [['Persediaan dagang', Math.round(tgt.dagang)], ['Persediaan rusak', Math.round(tgt.rusak)],
      ['Dalam perjalanan', Math.round(tgt.perjalanan)], ['Belum ditagih', Math.round(tgt.belum_ditagih)]]);
    assert.ok(tgt.belum_ditagih > 0, 'surat jalan Tropodo belum ada fakturnya');
    await shot('13j-keuangan-persediaan');
    // Harga pokok per barang: dari faktur (Coly → Biji, PPN tidak ikut) atau pricelist kantor; Excel
    await page.selectOption('#psLihat', 'barang');
    await page.waitForSelector('#psBarang tr');
    const barisPs = async () => page.$$eval('#psBarang tbody tr', (r) => Object.fromEntries(r.map((x) => [x.cells[0].innerText.trim(), [...x.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim())])));
    let bp = await barisPs();
    assert.deepStrictEqual([bp['PLJ-001'][4], bp['PLJ-001'][5]], ['Rp 25.000', 'Faktur']); // 2 Coly × 6 Biji, Rp 300.000
    assert.deepStrictEqual([bp['RTN-001'][4], bp['RTN-001'][5]], ['Rp 50.000', 'Faktur']); // 4 Coly × 2 Biji, Rp 444.000 − PPN 44.000
    assert.ok(Object.values(bp).some((x) => x[5] === 'Pricelist kantor'));
    await page.fill('#psCari', 'rtn-001');
    assert.deepStrictEqual(Object.keys(await barisPs()), ['RTN-001']);
    await page.fill('#psCari', '');
    const [xlsPs] = await Promise.all([page.waitForEvent('download'), page.click('#kuUnduh')]);
    assert.strictEqual(xlsPs.suggestedFilename(), `Harga_pokok_TRP_${hariDb}.xlsx`);
    const aoaPs = XLSX.utils.sheet_to_json(XLSX.readFile(await xlsPs.path()).Sheets['Harga pokok'], { header: 1 });
    assert.deepStrictEqual(aoaPs.find((x) => x[0] === 'PLJ-001').slice(5, 7), [25000, 'Faktur']);
    await shot('13k-keuangan-harga-pokok');
    // Dokumen: faktur tanpa No. Pengiriman dihubungkan ke surat jalan yang diterima toko → tidak lagi "belum ditagih"
    await page.selectOption('#psLihat', 'dokumen');
    await page.waitForSelector('#kuIsi h3:has-text("Faktur tanpa surat jalan")');
    assert.match(await page.textContent('#kuIsi'), /DO\.2026\.11\.00101/);
    const idFj1 = (await db("select id from faktur where nomor = 'FJ-UJI-001'"))[0].id;
    await page.click(`#kuIsi [data-sj="${idFj1}"]`);
    await page.waitForSelector('.modal #sjNo');
    await page.fill('#sjNo', 'DO.2026.11.99999');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/DO\.2026\.11\.99999 belum ada di Penerimaan Barang/);
    await page.fill('#sjNo', 'DO.2026.11.00101');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Surat jalan faktur disimpan/);
    await tungguDb(`select no_sj from faktur_sj where faktur_id = ${idFj1}`, ['DO.2026.11.00101']);
    await page.waitForFunction(() => { const t = document.querySelector('#kuIsi'); return t.querySelector('h3') && !/DO\.2026\.11\.00101|FJ-UJI-001/.test(t.textContent); });
    await shot('13l-keuangan-persediaan-dokumen');
    // Owner menyalakan jurnal HPP otomatis: Persediaan di neraca = hitungan, neraca tetap seimbang; lalu dimatikan lagi
    await page.selectOption('#psLihat', 'ringkas');
    await page.waitForSelector('#psOtomatis');
    await page.click('#psOtomatis');
    await page.click('.modal-kaki .btn.primary');
    await page.waitForSelector('#kuIsi .alert.ok:has-text("menyala")');
    const tgt2 = await targetDb();
    await page.click('#kuTab [data-t="neraca"]');
    await page.waitForSelector('#kuIsi tr[data-akun="2102"]');
    assert.match(await page.textContent('#kuIsi .alert'), /Neraca seimbang/);
    assert.deepStrictEqual([await nilaiAkun('1301'), await nilaiAkun('2102')], [Math.round(tgt2.dagang), Math.round(tgt2.belum_ditagih)]);
    assert.match(await page.textContent('#kuIsi'), /Persediaan mengikuti hitungan di tab Persediaan/);
    await page.click('#kuTab [data-t="jurnal"]');
    await page.selectOption('#kuSumber', 'otomatis');
    await page.waitForSelector('#kuIsi .pill:has-text("HPP & persediaan")');
    await page.click('#kuTab [data-t="persediaan"]');
    await page.waitForSelector('#psOtomatis');
    await page.click('#psOtomatis');
    await page.click('.modal-kaki .btn.primary');
    await page.waitForSelector('#kuIsi .alert.warn:has-text("belum menyala")');
    assert.deepStrictEqual(await db("select hpp_otomatis from keuangan_toko where kode_toko = 'TRP'"), [{ hpp_otomatis: false }]);
    ok('keuangan persediaan (owner): nilai dagang / BS / dalam perjalanan / belum ditagih = hitungan database, harga pokok dari faktur (Coly → Biji, tanpa PPN) & pricelist, cari & Excel, pilih surat jalan faktur (nomor salah ditolak), jurnal HPP otomatis dinyalakan → neraca = hitungan & seimbang, dimatikan lagi');

    // Stok Shopee (owner): stok Gudang Shopee per toko dengan jam datanya, kolom per toko, perlu dicek, cari, pilih toko, Excel, data lama ditandai
    const mlgAsli = await db("select sku, shopee, per_waktu from stok_toko where kode_toko = 'MLG'");
    await db("update stok_toko set per_waktu = now() where kode_toko = 'MLG'");
    await db("update stok_toko set shopee = 2 where kode_toko = 'MLG' and sku = 'PLJ-002'");
    const shDb = await db('select s.kode_toko, s.sku, s.shopee::int as n from stok_toko s where s.shopee <> 0 order by s.sku, s.kode_toko');
    const shTrp = shDb.filter((x) => x.kode_toko === 'TRP');
    const shMlg = shDb.filter((x) => x.kode_toko === 'MLG');
    assert.ok(shTrp.length >= 1 && shMlg.length >= 1, JSON.stringify(shDb));
    const tokoSh = async () => Object.fromEntries(await page.$$eval('#shToko tr[data-toko]', (r) => r.map((x) => [x.dataset.toko, [...x.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim())])));
    const barisSh = async () => page.$$eval('#shDaftar tbody tr', (r) => r.map((x) => [...x.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim())));
    const kepalaSh = async () => page.$$eval('#shDaftar thead th', (h) => h.map((x) => x.textContent.trim()));
    await buka('shopee');
    await page.waitForSelector('#shDaftar tbody tr');
    let tk = await tokoSh();
    assert.deepStrictEqual([tk.TRP[1], tk.TRP[2]], [String(shTrp.length), String(shTrp.reduce((n, x) => n + x.n, 0))]);
    assert.deepStrictEqual([tk.MLG[1], tk.MLG[2], tk.MLG[3]], [String(shMlg.length), String(shMlg.reduce((n, x) => n + x.n, 0)), String(shMlg.filter((x) => x.n < 3).length)]);
    assert.match(tk.MLG[4], /baru$/);
    assert.deepStrictEqual(await kepalaSh(), ['SKU', 'Barang', 'Merk', 'MLG', 'TRP', 'Total']);
    const skuSh = [...new Set(shDb.map((x) => x.sku))];
    const qSh = (sku, kode) => { const x = shDb.find((y) => y.sku === sku && y.kode_toko === kode); return x ? String(x.n) : '-'; };
    assert.deepStrictEqual((await barisSh()).map((r) => [r[0], r[3], r[4], r[5]]).sort(),
      skuSh.map((k) => [k, qSh(k, 'MLG'), qSh(k, 'TRP'), String(shDb.filter((x) => x.sku === k).reduce((n, x) => n + x.n, 0))]).sort());
    assert.strictEqual(await page.locator('#shDaftar tr[data-sku="PLJ-002"] .pill.warn').count(), 1, 'stok di bawah 3 ditandai');
    assert.match(await page.textContent('#shDimuat'), /^Dimuat \d\d[.:]\d\d$/);
    await shot('14a-stok-shopee');
    // Perlu dicek; cari tanpa tanda hubung
    await page.selectOption('#shSaring', 'cek');
    assert.deepStrictEqual((await barisSh()).map((r) => r[0]).sort(), [...new Set(shDb.filter((x) => x.n < 3).map((x) => x.sku))].sort());
    await page.selectOption('#shSaring', 'semua');
    await page.fill('#shCari', 'plj002');
    assert.deepStrictEqual((await barisSh()).map((r) => r[0]), ['PLJ-002']);
    await page.fill('#shCari', 'tidak ada barang ini');
    assert.match(await page.textContent('#shDaftar'), /Tidak ada barang yang cocok/);
    await page.fill('#shCari', '');
    // Pilih satu toko: hanya barang toko itu, satu kolom stok; Excel
    await page.click('#shToko tr[data-toko="TRP"]');
    assert.match(await page.textContent('#shJudul'), /Gudang Shopee TRP Tropodo/);
    assert.strictEqual(await page.inputValue('#shPilihToko'), 'TRP');
    assert.deepStrictEqual(await kepalaSh(), ['SKU', 'Barang', 'Merk', 'Stok Shopee']);
    assert.deepStrictEqual((await barisSh()).map((r) => [r[0], r[3]]).sort(), shTrp.map((x) => [x.sku, String(x.n)]).sort());
    const [xlsSh] = await Promise.all([page.waitForEvent('download'), page.click('#shUnduh')]);
    assert.match(xlsSh.suggestedFilename(), /^Stok_Shopee_TRP_\d{4}-\d\d-\d\d\.xlsx$/);
    const wbSh = XLSX.readFile(await xlsSh.path());
    assert.deepStrictEqual(wbSh.SheetNames, ['Stok Shopee', 'Data per']);
    assert.deepStrictEqual(XLSX.utils.sheet_to_json(wbSh.Sheets['Stok Shopee'], { header: 1 }).slice(1).map((x) => [x[0], x[5]]).sort(), shTrp.map((x) => [x.sku, x.n]).sort());
    await page.selectOption('#shPilihToko', '');
    assert.deepStrictEqual(await kepalaSh(), ['SKU', 'Barang', 'Merk', 'MLG', 'TRP', 'Total']);
    // Data toko yang sudah lama ditandai & diperingatkan setelah Muat ulang
    await db("update stok_toko set per_waktu = now() - interval '5 hours' where kode_toko = 'MLG'");
    await page.click('#shMuat');
    await page.waitForSelector('#shPeringatan .alert.warn:has-text("Malang")');
    assert.match((await tokoSh()).MLG[4], /5 jam lalu$/);
    assert.match(await page.textContent('#shPeringatan'), /Tarik data terbaru/);
    assert.strictEqual(await page.locator('#shTarik').count(), 1);
    for (const x of mlgAsli) await db("update stok_toko set shopee = $2, per_waktu = $3 where kode_toko = 'MLG' and sku = $1", [x.sku, x.shopee, x.per_waktu]);
    await page.click('#shMuat');
    await tunggu(600);
    ok('stok Shopee (owner): ringkasan per toko dengan jam data, kolom stok per toko = database, stok di bawah 3 ditandai & bisa disaring, cari tanpa tanda hubung, pilih satu toko, Excel, data lama diperingatkan');
    await buka('keuangan');
    await page.waitForSelector('#kuTab');

    // AR: hanya Keuangan → Faktur & Pembayaran; tanpa pencocokan buku & tombol batal pembayaran
    await page.click('#btnKeluar');
    await page.waitForSelector('#lgEmail');
    await masuk('ar@contoh.local', 'ar12345');
    assert.deepStrictEqual(await page.$$eval('.nav a', (x) => x.map((a) => a.dataset.h)), ['shopee', 'keuangan']);
    await page.waitForSelector('#apLihat');
    assert.deepStrictEqual(await page.$$eval('#kuTab [data-t]', (b) => b.map((x) => x.dataset.t)), ['faktur']);
    assert.strictEqual(await page.textContent('#kuInfo'), '', 'AR tanpa peringatan saldo awal');
    await page.selectOption('#apLihat', 'ringkas');
    await ringkasAp();
    assert.doesNotMatch(await page.textContent('#kuIsi'), /Cocokkan dengan buku/);
    await page.selectOption('#apLihat', 'bayar');
    await page.waitForSelector('#apBayarBaris tr');
    assert.strictEqual(await page.locator('#apBayarBaris [data-batal-bayar]').count(), 0);
    for (const h of ['ringkasan', 'penjualan', 'stok']) {
      await page.goto(`${BASE}/#${h}`);
      await page.waitForSelector('#apLihat');
      assert.match(await page.textContent('#isi h1'), /^Keuangan$/, `AR: #${h} dialihkan`);
    }
    await page.click('.nav a[data-h="shopee"]');
    await page.waitForSelector('#shToko tr[data-toko="TRP"]');
    assert.match(await page.textContent('#isi h1'), /^Stok Shopee$/);
    assert.strictEqual(await page.locator('#shTarik').count(), 0, 'AR tanpa tombol tarik data');
    await page.goto(`${BASE}/#keuangan`);
    await page.waitForSelector('#apLihat');
    await shot('13h-keuangan-ar');
    await page.click('#btnKeluar');
    await page.waitForSelector('#lgEmail');
    await masuk('owner@contoh.local', 'owner123');
    await buka('keuangan');
    await page.click('#kuTab [data-t="jurnal"]');
    await page.waitForSelector('#kuBaru');
    ok('AR: hanya menu Keuangan tab Faktur & Pembayaran, tanpa pencocokan buku & batal pembayaran, halaman lain dialihkan');

    // Admin kantor: tanpa Ringkasan, Penjualan, Keuangan; halaman pertama & alamat yang tidak boleh = Stok & Barang
    await page.click('#btnKeluar');
    await page.waitForSelector('#lgEmail');
    await masuk('admin@contoh.local', 'admin123');
    assert.match(await page.textContent('#isi h1'), /Stok & Barang/, 'admin kantor: halaman pertama');
    assert.deepStrictEqual(await page.$$eval('.nav a[data-h]', (x) => x.map((a) => a.dataset.h)), ['pesanan', 'stok', 'shopee', 'penyesuaian', 'laporan', 'kiriman', 'pembelian', 'toko', 'asisten']);
    for (const hal of ['keuangan', 'ringkasan', 'penjualan', 'pembatalan', 'pengguna']) {
      await page.goto(`${BASE}/#laporan`);
      await page.waitForFunction(() => /Laporan/.test(document.querySelector('#isi h1')?.textContent || ''));
      await page.goto(`${BASE}/#${hal}`);
      await page.waitForFunction(() => /Stok & Barang/.test(document.querySelector('#isi h1')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
      assert.match(await page.textContent('#isi h1'), /Stok & Barang/, `admin kantor: #${hal} dialihkan`);
    }
    // Pekerjaan kantor tetap bisa: Master Barang di Stok & Barang, opname & penyesuaian di menu Penyesuaian
    assert.deepStrictEqual(await page.$$eval('#stTab [data-t]', (x) => x.map((b) => b.dataset.t)), ['cari', 'lambat', 'dok', 'barang']);
    await buka('penyesuaian');
    await page.waitForSelector('#stTab');
    assert.deepStrictEqual(await page.$$eval('#stTab [data-t]', (x) => x.map((b) => b.dataset.t)), ['kantor', 'sesuai', 'so', 'selisih']);
    // Angka penjualan juga disembunyikan: Laporan tanpa kartu Penjualan, Pesanan tanpa nilai uang, Asisten tanpa contoh omzet
    await buka('laporan');
    assert.deepStrictEqual(await page.$$eval('#isi .card h2', (x) => x.map((h) => h.textContent.trim())),
      ['Stok', 'Mutasi Item', 'Mutasi per Barang (Kartu Stok)', 'Penerimaan Barang', 'Retur Barang']);
    await buka('pesanan');
    await page.selectOption('#psStatus', '');
    await page.waitForSelector('#psIsi tbody tr');
    assert.deepStrictEqual(await page.$$eval('#psIsi thead th', (x) => x.map((th) => th.textContent.trim())),
      ['Toko', 'No. pesanan', 'Pelanggan', 'Tanggal ambil', 'Barang', 'Status', 'Dibuat']);
    assert.doesNotMatch(await page.textContent('#isi'), /Rp|[Dd]eposit/);
    await page.click('#psIsi tbody tr.klik');
    await page.waitForSelector('.modal table');
    assert.doesNotMatch(await page.textContent('.modal'), /Rp|Total|Sisa bayar|Harga|Subtotal|Deposit \(uang muka\)/);
    assert.match(await page.textContent('.modal'), /Qty \(Biji\)/);
    await page.click('.modal-kaki .btn.primary');
    const [csvAdm] = await Promise.all([page.waitForEvent('download'), page.click('#psCsv')]);
    assert.doesNotMatch(fs.readFileSync(await csvAdm.path(), 'utf8').split('\n')[0], /Total|Deposit,|Sisa bayar/);
    await buka('asisten');
    await page.waitForSelector('#aiSaran button');
    assert.doesNotMatch(await page.textContent('#aiSaran'), /omzet|naik minggu ini/i);
    assert.doesNotMatch(await page.textContent('#isi .page-head'), /penjualan/i);
    await shot('08z-admin-kantor-tanpa-ringkasan');
    await page.click('#btnKeluar');
    await page.waitForSelector('#lgEmail');
    await masuk('owner@contoh.local', 'owner123');
    ok('admin kantor: menu tanpa Ringkasan, Penjualan & Keuangan, halaman pertama Stok & Barang, alamat yang tidak boleh dialihkan, tab kantor di Stok & Barang tetap ada; Laporan tanpa kartu Penjualan, Pesanan tanpa nilai uang (layar, rincian, CSV), Asisten tanpa contoh penjualan');

    assert.strictEqual(await page.locator('.nav a[data-h="principal"]').count(), 0, 'menu Principal sudah dihapus');
    await buka('asisten');
    await page.click('#aiBaru');
    await page.click('#aiSaran button:first-child');
    await page.waitForFunction(() => document.querySelectorAll('.msg.asisten:not(#aiTunggu)').length >= 1 && !document.querySelector('#aiTunggu'), null, { timeout: 15000 });
    assert.ok(await page.$('.msg.asisten table'));
    assert.match(await page.textContent('.msg.asisten .alat'), /tren produk/);
    assert.strictEqual(await page.locator('#aiList [data-id]').count(), 1);
    await shot('08-asisten');
    ok('asisten: pertanyaan contoh dijawab dengan tabel dari data; percakapan tersimpan');

    await buka('toko');
    await page.click('[data-kunci="KRP"]');
    await page.waitForSelector('#kunciBox');
    assert.match(await page.textContent('#kunciBox'), /^[0-9a-f]{48}$/);
    await shot('09-kunci-toko');
    await page.click('.modal-kaki .btn.primary');
    await page.selectOption('[data-pel="Utama"]', 'KRP');
    await toastCocok(/Utama → KRP/);
    assert.strictEqual((await db("select kode_toko from pelanggan_accurate where nama = 'Utama'"))[0].kode_toko, 'KRP');
    await shot('09b-toko');
    ok('toko: owner membuat kunci (tampil sekali), memetakan pelanggan Accurate');

    await buka('pengguna');
    assert.strictEqual((await page.$$('#pgDaftar tbody tr')).length, 6);
    assert.match(await page.innerText('#pgDaftar tr:has-text("shopee@contoh.local")'), /Shopee \(cek stok & stok Shopee\)/);
    assert.match(await page.innerText('#pgDaftar tr:has-text("ar@contoh.local")'), /AR \(faktur & pembayaran pemasok\)/);
    await page.click('#pgDaftar tr.klik:has-text("admin@contoh.local")');
    await page.fill('#uNama', 'Admin Kantor Pusat');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/disimpan/);
    ok('pengguna: owner mengubah nama pengguna');

    // Tambah pengguna dengan kata sandi sementara → login pertama wajib membuat kata sandi sendiri
    const loginSebagai = async (email, sandi) => {
      await page.fill('#lgEmail', email);
      await page.fill('#lgPass', sandi);
      await page.click('#lgBtn');
    };
    // Tunggu daftar "perlu perhatian" di Ringkasan selesai dimuat, supaya tidak ada permintaan yang terkirim setelah keluar
    const keluar = async () => {
      await page.waitForFunction(() => !/Memuat/.test(document.querySelector('#rkPerhatian')?.textContent || ''));
      await page.click('#btnKeluar');
      await page.waitForSelector('#lgEmail');
    };
    await page.click('#pgTambah');
    assert.match(await page.inputValue('#uSandi'), /^[a-z2-9]{10}$/);
    await page.fill('#uEmail', 'Gudang.Baru@contoh.local');
    await page.fill('#uNama', 'Gudang Baru');
    await page.selectOption('#uPeran', 'gudang');
    await page.fill('#uSandi', 'sementara123');
    await page.click('.modal-kaki .btn.primary');
    await page.waitForSelector('#infoLogin');
    const info = await page.textContent('#infoLogin');
    assert.match(info, /Email: gudang\.baru@contoh\.local/);
    assert.match(info, /Kata sandi sementara: sementara123/);
    await shot('09c-pengguna-baru');
    await page.click('.modal-kaki .btn.primary');
    await page.waitForFunction(() => /gudang\.baru@contoh\.local[\s\S]*Belum ganti sandi/.test(document.querySelector('#pgDaftar').textContent));
    await page.click('#pgTambah');
    await page.fill('#uEmail', 'gudang.baru@contoh.local');
    await page.fill('#uNama', 'Dobel');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/sudah terdaftar/);
    await page.click('.modal .tutup');
    assert.strictEqual((await db("select count(*)::int n from auth.users where email = 'gudang.baru@contoh.local'"))[0].n, 1);

    await keluar();
    await loginSebagai('gudang.baru@contoh.local', 'sementara123');
    await page.waitForSelector('#sbForm');
    await shot('09d-buat-kata-sandi');
    await page.fill('#sbBaru1', 'rahasia-baru-1');
    await page.fill('#sbBaru2', 'beda-sekali');
    await page.click('#sbBtn');
    await page.waitForFunction(() => /tidak sama/.test(document.querySelector('#sbErr').textContent));
    await page.fill('#sbBaru2', 'rahasia-baru-1');
    await page.click('#sbBtn');
    await page.waitForSelector('#isi .page-head');
    // Gudang: tanpa Ringkasan, Penjualan, Keuangan; halaman pertama & alamat yang tidak boleh = Stok & Barang
    assert.match(await page.textContent('#isi h1'), /Stok & Barang/, 'gudang: halaman pertama');
    assert.strictEqual(await page.$eval('.nav a.aktif', (a) => a.dataset.h), 'stok');
    const menuGudang = await page.$$eval('.nav a[data-h]', (x) => x.map((a) => a.dataset.h));
    assert.deepStrictEqual(menuGudang, ['pesanan', 'stok', 'shopee', 'penyesuaian', 'laporan', 'kiriman', 'pembelian', 'toko', 'asisten'], menuGudang.join(','));
    for (const hal of ['keuangan', 'ringkasan', 'penjualan', 'pembatalan', 'pengguna']) {
      await page.goto(`${BASE}/#laporan`);
      await page.waitForFunction(() => /Laporan/.test(document.querySelector('#isi h1')?.textContent || ''));
      await page.goto(`${BASE}/#${hal}`);
      await page.waitForFunction(() => /Stok & Barang/.test(document.querySelector('#isi h1')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
      assert.match(await page.textContent('#isi h1'), /Stok & Barang/, `gudang: #${hal} dialihkan`);
    }
    await shot('09e-gudang-tanpa-ringkasan');
    await keluar();
    await loginSebagai('gudang.baru@contoh.local', 'sementara123');
    await page.waitForFunction(() => /salah/.test(document.querySelector('#lgErr').textContent));
    await masuk('gudang.baru@contoh.local', 'rahasia-baru-1');
    await page.click('#btnSandi');
    await page.fill('#gsBaru1', 'rahasia-baru-2');
    await page.fill('#gsBaru2', 'rahasia-baru-2');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/Kata sandi diganti/);
    await keluar();
    await masuk('gudang.baru@contoh.local', 'rahasia-baru-2');
    await keluar();

    // Owner mereset kata sandi yang lupa → wajib membuat kata sandi lagi
    await masuk('owner@contoh.local', 'owner123');
    await buka('pengguna');
    await page.click('#pgDaftar tr.klik:has-text("gudang.baru@contoh.local")');
    await page.click('.modal-kaki button:has-text("Reset kata sandi")');
    await page.fill('#rsSandi', 'reset12345');
    await page.click('.modal-kaki .btn.danger');
    await page.waitForSelector('#infoLogin');
    assert.match(await page.textContent('#infoLogin'), /Kata sandi sementara: reset12345/);
    await page.click('.modal-kaki .btn.primary');
    await keluar();
    await loginSebagai('gudang.baru@contoh.local', 'reset12345');
    await page.waitForSelector('#sbForm');
    await page.click('#sbKeluar');
    await page.waitForSelector('#lgEmail');
    await masuk('owner@contoh.local', 'owner123');
    ok('pengguna: owner menambah pengguna dengan kata sandi sementara (sekali tampil), email dobel ditolak, login pertama wajib membuat kata sandi, ganti kata sandi, reset oleh owner');

    // Hapus pengguna: tanpa riwayat → terhapus; punya riwayat → ditolak, tawarkan Nonaktifkan; nonaktif disembunyikan
    await buka('pengguna');
    await page.click('#pgDaftar tr.klik:has-text("gudang.baru@contoh.local")');
    await page.click('.modal-kaki button:has-text("Hapus")');
    await page.click('.modal-kaki .btn.danger:has-text("Hapus")');
    await toastCocok(/dihapus/);
    await page.waitForFunction(() => !/gudang\.baru@contoh\.local/.test(document.querySelector('#pgDaftar').textContent));
    assert.strictEqual((await db("select count(*)::int n from auth.users where email = 'gudang.baru@contoh.local'"))[0].n, 0);
    const [{ id: idAdmin }] = await db("select id from auth.users where email = 'admin@contoh.local'");
    const [{ ctid: barisSo, asal }] = await db('select ctid::text, direview_oleh::text as asal from stok_opname_review where direview_oleh is not null limit 1');
    await db('update stok_opname_review set direview_oleh = $1 where ctid = $2::tid', [idAdmin, barisSo]);
    try {
      await page.click('#pgDaftar tr.klik:has-text("admin@contoh.local")');
      await page.click('.modal-kaki button:has-text("Hapus")');
      await page.click('.modal-kaki .btn.danger:has-text("Hapus")');
      await page.waitForSelector('#pgAlasan');
      assert.match(await page.textContent('#pgAlasan'), /1 riwayat[\s\S]*Nonaktifkan/);
      await shot('09c-pengguna-tidak-bisa-dihapus');
      await page.click('.modal-kaki .btn.danger:has-text("Nonaktifkan")');
      await toastCocok(/dinonaktifkan/);
      assert.deepStrictEqual(await db("select p.aktif from pengguna p join auth.users u on u.id = p.id where u.email = 'admin@contoh.local'"), [{ aktif: false }]);
      await page.waitForFunction(() => !/admin@contoh\.local/.test(document.querySelector('#pgDaftar').textContent));
      assert.match(await page.textContent('#pgJumlah'), /1 nonaktif \(disembunyikan\)/);
      await page.check('#pgNonaktif');
      await page.waitForFunction(() => /admin@contoh\.local[\s\S]*Nonaktif/.test(document.querySelector('#pgDaftar').textContent));
      await page.uncheck('#pgNonaktif');
    } finally {
      await db('update stok_opname_review set direview_oleh = $1 where ctid = $2::tid', [asal, barisSo]);
      await db('update pengguna set aktif = true where id = $1', [idAdmin]);
    }
    ok('pengguna: hapus pengguna tanpa riwayat (akun hilang); yang punya riwayat ditolak lalu dinonaktifkan; nonaktif disembunyikan kecuali dicentang');

    await page.setViewportSize({ width: 390, height: 844 });
    await buka('ringkasan').catch(async () => { await page.click('#btnMenu'); await buka('ringkasan'); });
    await tunggu(500);
    const lebarBody = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(lebarBody <= 392, `halaman melebar ${lebarBody}px di HP`);
    await shot('10-hp-ringkasan');
    ok('tampilan HP: tanpa geser horizontal');

    // Pemilik toko: hanya tokonya, menu terbatas
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.click('#btnKeluar');
    await page.waitForSelector('#lgEmail');
    await masuk('tropodo@contoh.local', 'toko123');
    const menu = await page.$$eval('.nav a', (x) => x.map((a) => a.dataset.h));
    assert.deepStrictEqual(menu, ['ringkasan', 'penjualan', 'pesanan', 'stok', 'shopee', 'laporan', 'asisten']);
    await page.click('.nav a[data-h="stok"]');
    await page.waitForSelector('#stTab');
    assert.deepStrictEqual(await page.$$eval('#stTab [data-t]', (b) => b.map((x) => x.dataset.t)), ['cari', 'lambat', 'dok'], 'pemilik toko tanpa stock opname & Master Barang');
    await page.click('.nav a[data-h="ringkasan"]');
    await page.waitForSelector('#rkToko tbody tr');
    assert.deepStrictEqual(await page.$$eval('#rkToko tbody tr td:first-child b', (x) => x.map((e) => e.textContent)), ['TRP']);
    for (const h of ['pembelian', 'keuangan']) {
      await page.goto(`${BASE}/#${h}`);
      await page.waitForSelector('#isi .page-head');
      assert.match(await page.textContent('#isi h1'), /Ringkasan/, `pemilik toko: #${h} dialihkan`);
    }
    await shot('11-pemilik-toko');
    ok('pemilik toko: menu terbatas, hanya data TRP, halaman kantor tidak bisa dibuka');

    // Staf toko: hanya Stok & Barang dan Laporan barang (tanpa penjualan / uang)
    await page.click('#btnKeluar');
    await page.waitForSelector('#lgEmail');
    await masuk('staf.tropodo@contoh.local', 'staf123');
    assert.deepStrictEqual(await page.$$eval('.nav a', (x) => x.map((a) => a.dataset.h)), ['stok', 'shopee', 'laporan']);
    const shStaf = (await db("select shopee from stok_toko where kode_toko = 'MLG' and sku = 'PLJ-002'"))[0].shopee;
    await db("update stok_toko set shopee = 2 where kode_toko = 'MLG' and sku = 'PLJ-002'");
    await page.click('.nav a[data-h="shopee"]');
    await page.waitForSelector('#shToko tr[data-toko="MLG"]');
    assert.match(await page.innerText('#shToko tr[data-toko="TRP"]'), /toko saya/);
    assert.doesNotMatch(await page.innerText('#shToko tr[data-toko="MLG"]'), /toko saya/);
    await page.waitForSelector('#shDaftar tr[data-sku="PLJ-002"]');
    assert.strictEqual((await page.textContent('#shTarik')).trim(), 'Tarik data toko saya');
    await db("update stok_toko set shopee = $1 where kode_toko = 'MLG' and sku = 'PLJ-002'", [shStaf]);
    for (const h of ['ringkasan', 'penjualan', 'pesanan', 'asisten', 'pembelian', 'keuangan']) {
      await page.goto(`${BASE}/#${h}`);
      await page.waitForSelector('#isi .page-head');
      assert.match(await page.textContent('#isi h1'), /^Stok$/, `#${h} dialihkan`);
    }
    assert.deepStrictEqual(await page.$$eval('#stTab [data-t]', (b) => b.map((x) => x.dataset.t)), ['cari', 'lambat', 'dok']);
    await page.click('#stTab [data-t="lambat"]');
    await tunggu(600);
    await page.click('.nav a[data-h="laporan"]');
    await page.waitForSelector('#rbKartu');
    assert.deepStrictEqual(await page.$$eval('#isi .card h2', (x) => x.map((h) => h.textContent.trim())), ['Stok', 'Mutasi Item', 'Mutasi per Barang (Kartu Stok)', 'Penerimaan Barang', 'Retur Barang']);
    assert.deepStrictEqual((await page.$$eval('#skToko option', (o) => o.map((x) => x.value))).filter(Boolean), ['TRP'], 'staf toko: hanya tokonya');
    assert.strictEqual(await page.$eval('#skToko', (x) => x.value), 'TRP');
    await page.click('#skLihat');
    await page.waitForSelector('#skRingkas');
    assert.match(await page.textContent('#skRingkas'), /^TRP/);
    await page.selectOption('#lmToko', 'TRP');
    await page.fill('#lmDari', '2000-01-01');
    await page.click('#lmLihat');
    await page.waitForSelector('#lmRingkas');
    assert.deepStrictEqual(await page.$$eval('#lmIsi thead th', (x) => x.map((th) => th.textContent.trim())), ['Kode Item', 'Nama Item', 'Satuan', 'Awal', 'Masuk', 'Barang Keluar', 'Akhir']);
    const [xlsStaf] = await Promise.all([page.waitForEvent('download'), page.click('#lmUnduh')]);
    const aoaStaf = XLSX.utils.sheet_to_json(XLSX.readFile(await xlsStaf.path()).Sheets.TRP, { header: 1, defval: '' });
    assert.deepStrictEqual(aoaStaf[6], ['Kode Item', 'Nama Item', 'Satuan', 'Awal', 'Masuk', 'Barang Keluar', 'Akhir']);
    assert.ok(aoaStaf.slice(7, -1).every((r) => r[3] + r[4] - r[5] === r[6]), 'Awal + Masuk − Barang Keluar = Akhir');
    await page.click('#lmIsi tr.klik:has-text("PLJ-001")');
    await page.waitForFunction(() => /PLJ-001/.test(document.querySelector('#ksRingkas')?.textContent || ''));
    const ksStaf = await page.$$eval('#ksIsi tbody tr', (x) => x.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
    assert.ok(ksStaf.some((r) => /^Barang keluar di kasir \(\d+ nota\)$/.test(r[2]) && r[1] === ''), ksStaf.map((r) => r.join('|')).join('\n'));
    assert.ok(!ksStaf.some((r) => /INV-|BTL-/.test(r.join('|'))), 'staf toko: tanpa nomor nota');
    assert.strictEqual(ksStaf[ksStaf.length - 1][5], barisKs[barisKs.length - 1][5]);
    await page.click('#ptLihat');
    await page.waitForSelector('#ptRingkas');
    await page.click('#rbLihat');
    await page.waitForSelector('#rbRingkas');
    assert.ok((await page.$$eval('#ptIsi tbody tr td:nth-child(2), #rbIsi tbody tr td:nth-child(2)', (x) => x.map((e) => e.textContent.trim()).filter(Boolean)))
      .every((t) => /^TRP/.test(t)), 'hanya Tropodo');
    await shot('12-staf-toko-laporan');
    ok('staf toko: menu hanya Stok & Barang dan Laporan, halaman lain dialihkan, Mutasi Item tanpa kolom Penjualan (layar & Excel), Kartu Stok tanpa nomor nota, Penerimaan & Retur hanya tokonya');

    // Pemilik toko + Keuangan dengan dua toko: owner menambah akun (toko utama PAM + toko lain TRP)
    await page.click('#btnKeluar');
    await page.waitForSelector('#lgEmail');
    await masuk('owner@contoh.local', 'owner123');
    await buka('pengguna');
    await page.click('#pgTambah');
    await page.fill('#uEmail', 'pk.baru@contoh.local');
    await page.fill('#uNama', 'Pemilik Keuangan Baru');
    await page.selectOption('#uPeran', 'admin_kantor');
    assert.deepStrictEqual([await page.isVisible('#uTokoL'), await page.isVisible('#uTokoLainL')], [false, false]);
    await page.selectOption('#uPeran', 'pemilik_keuangan');
    assert.deepStrictEqual([await page.isVisible('#uTokoL'), await page.isVisible('#uTokoLainL')], [true, true]);
    await page.selectOption('#uToko', 'PAM');
    assert.strictEqual(await page.isVisible('#uTokoLainL label[data-kode="PAM"]'), false, 'toko utama tidak bisa dicentang lagi');
    await page.check('.uTokoLain[value="TRP"]');
    await page.fill('#uSandi', 'sementara123');
    await shot('13a-pengguna-beberapa-toko');
    await page.click('.modal-kaki .btn.primary');
    await page.waitForSelector('#infoLogin');
    await page.click('.modal-kaki .btn.primary');
    await page.waitForFunction(() => /pk\.baru@contoh\.local[\s\S]*Pemilik toko \+ Keuangan[\s\S]*PAM \+ TRP/.test(document.querySelector('#pgDaftar').textContent));
    assert.deepStrictEqual(await db("select p.peran::text, p.kode_toko, (select array_agg(kode_toko::text) from pengguna_toko t where t.pengguna_id = p.id) as lain from pengguna p join auth.users u on u.id = p.id where u.email = 'pk.baru@contoh.local'"),
      [{ peran: 'pemilik_keuangan', kode_toko: 'PAM', lain: ['TRP'] }]);
    // Ubah: centang toko lain tampil sesuai data, toko lain dicabut lalu dikembalikan
    await page.click('#pgDaftar tr.klik:has-text("pk.baru@contoh.local")');
    assert.strictEqual(await page.isChecked('.uTokoLain[value="TRP"]'), true);
    await page.uncheck('.uTokoLain[value="TRP"]');
    await page.click('.modal-kaki .btn.primary');
    await toastCocok(/disimpan/);
    await tungguDb("select count(*)::int as n from pengguna_toko t join auth.users u on u.id = t.pengguna_id where u.email = 'pk.baru@contoh.local'", [0]);
    await tunggu(400);
    await page.click('#pgDaftar tr.klik:has-text("pk.baru@contoh.local")');
    await page.check('.uTokoLain[value="TRP"]');
    await page.click('.modal-kaki .btn.primary');
    await tungguDb("select count(*)::int as n from pengguna_toko t join auth.users u on u.id = t.pengguna_id where u.email = 'pk.baru@contoh.local'", [1]);
    await keluar();
    await loginSebagai('pk.baru@contoh.local', 'sementara123');
    await page.waitForSelector('#sbForm');
    await page.fill('#sbBaru1', 'rahasia-pk-1');
    await page.fill('#sbBaru2', 'rahasia-pk-1');
    await page.click('#sbBtn');
    await page.waitForSelector('#isi .page-head');
    assert.deepStrictEqual(await page.$$eval('.nav a', (x) => x.map((a) => a.dataset.h)), ['ringkasan', 'penjualan', 'pesanan', 'stok', 'shopee', 'laporan', 'keuangan', 'asisten']);
    assert.match(await page.textContent('.side-foot'), /Pemilik toko \+ Keuangan · PAM, TRP/);
    await page.waitForSelector('#rkToko tbody tr');
    assert.deepStrictEqual(await page.$$eval('#rkToko tbody tr td:first-child b', (x) => x.map((e) => e.textContent)), ['TRP', 'PAM'], 'data dua tokonya');
    for (const h of ['pembelian', 'pengguna', 'toko', 'kiriman']) {
      await page.goto(`${BASE}/#${h}`);
      await page.waitForSelector('#isi .page-head');
      assert.match(await page.textContent('#isi h1'), /Ringkasan/, `pemilik toko + keuangan: #${h} dialihkan`);
    }
    // Keuangan dua tokonya, saldo awal bisa diubah, batal jurnal tersedia; aturan bank semua toko tidak bisa diubah
    await buka('keuangan');
    await page.waitForSelector('#kuToko');
    assert.deepStrictEqual(await page.$$eval('#kuToko option', (o) => o.map((x) => x.value)), ['TRP', 'PAM']);
    await page.waitForSelector('#kuIsi tr[data-akun]');
    await page.click('#kuTab [data-t="pengaturan"]');
    await page.waitForSelector('#kuSa tr[data-akun="1101"] .saD');
    assert.deepStrictEqual([await page.$eval('#kuSa tr[data-akun="1101"] .saD', (i) => i.disabled), await page.locator('#kuSimpanSa').count(), await page.locator('#kuSimpanAtur').count()], [false, 1, 1]);
    await page.click('#kuTab [data-t="jurnal"]');
    await page.waitForSelector('#kuBaru');
    await page.click('#kuTab [data-t="bank"]');
    await page.waitForSelector('#kuAturan');
    await page.click('#kuAturan');
    await page.waitForSelector('#arIsi table');
    assert.deepStrictEqual([await page.locator('.modal-kaki button:has-text("Aturan baru")').count(), await page.locator('#arIsi [data-ubah]').count()], [0, 0]);
    assert.match(await page.textContent('.modal'), /Aturan diubah oleh owner\./);
    await page.click('.modal-kaki .btn.primary');
    await shot('13b-pemilik-keuangan');
    ok('pemilik toko + keuangan: owner memberi toko utama + toko lain (centang, cabut, kembalikan), menu toko + Keuangan, data dua tokonya, Keuangan dua toko dengan saldo awal & pengaturan bisa diubah, aturan bank semua toko tidak bisa diubah, halaman kantor dialihkan');

    // Peran shopee: hanya Stok (Cari stok semua toko) dan Stok Shopee; boleh menarik data terbaru semua toko
    await page.click('#btnKeluar');
    await page.waitForSelector('#lgEmail');
    await masuk('shopee@contoh.local', 'shopee123');
    assert.deepStrictEqual(await page.$$eval('.nav a', (x) => x.map((a) => a.dataset.h)), ['stok', 'shopee']);
    assert.match(await page.textContent('.side-foot'), /Shopee \(cek stok & stok Shopee\)/);
    await page.waitForSelector('#stHasil tbody tr');
    assert.match(await page.textContent('#isi h1'), /^Stok$/);
    assert.deepStrictEqual(await page.$$eval('#stTab [data-t]', (b) => b.map((x) => x.dataset.t)), ['cari']);
    const tokoStokSh = (await db('select distinct kode_toko from stok_toko order by 1')).map((x) => x.kode_toko);
    assert.ok(tokoStokSh.length >= 2);
    assert.deepStrictEqual(await page.$$eval('#stToko option', (o) => o.map((x) => x.value).filter(Boolean).sort()), (await db('select kode from toko order by 1')).map((x) => x.kode));
    await page.fill('#stCari', 'RTN-002');
    await page.waitForFunction((n) => document.querySelectorAll('#stHasil tbody tr').length === n, (await db("select count(*)::int as n from stok_toko where sku ilike '%RTN-002%'"))[0].n);
    assert.deepStrictEqual([...new Set(await page.$$eval('#stHasil tbody tr', (r) => r.map((x) => x.cells[0].innerText.trim())))].sort(),
      (await db("select distinct kode_toko from stok_toko where sku ilike '%RTN-002%' order by 1")).map((x) => x.kode_toko));
    await page.fill('#stCari', '');
    for (const h of ['ringkasan', 'penjualan', 'pesanan', 'laporan', 'penyesuaian', 'keuangan', 'pembelian', 'pengguna', 'asisten']) {
      await page.goto(`${BASE}/#${h}`);
      await page.waitForSelector('#stTab');
      assert.match(await page.textContent('#isi h1'), /^Stok$/, `shopee: #${h} dialihkan`);
    }
    await page.click('.nav a[data-h="shopee"]');
    await page.waitForSelector('#shToko tr[data-toko="TRP"]');
    assert.doesNotMatch(await page.innerText('#shToko'), /toko saya/);
    assert.strictEqual((await page.textContent('#shTarik')).trim(), 'Tarik data terbaru');
    await page.click('#shTarik');
    await toastCocok(/Permintaan dikirim ke \d+ toko/);
    await tungguDb("select bool_and(s.minta_update_oleh = 'Admin Shopee') from toko t join toko_status s on s.kode_toko = t.kode where t.aktif", [true]);
    await shot('14b-peran-shopee');
    ok('peran shopee: menu hanya Stok & Stok Shopee, Cari stok semua toko (tanpa tab lain), halaman lain dialihkan, tarik data terbaru semua toko');

    // Login dengan kata sandi salah memang dibalas 400 (disengaja di awal uji)
    const nyata = kesalahan.filter((k) => !/favicon/.test(k) && !/invalid_credentials/.test(k) && !/status of 400/.test(k) && !/sudah diopname kantor/.test(k) && !/sudah terdaftar|status of 409|tercatat di \d+ riwayat/.test(k) && !/belum ada di Penerimaan Barang/.test(k) && !/(TIDAK-ADA-123|TIDAK-ADA-9|SALAH-[12]) tidak ada di daftar barang/.test(k));
    assert.deepStrictEqual(nyata, [], `error di konsol browser:\n${nyata.join('\n')}`);
    ok('tidak ada error JavaScript di konsol browser');
    console.log(`\n${lulus} uji browser lulus · tangkapan layar: ${OUT}`);
  } catch (e) {
    if (page) await page.screenshot({ path: path.join(OUT, 'GAGAL.png'), fullPage: true }).catch(() => {});
    console.error('\n✗', e.stack || e.message);
    if (kesalahan.length) console.error('Konsol browser:\n' + kesalahan.join('\n'));
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
    await pool.end();
    if (demo.tutup) await demo.tutup();
  }
})();
