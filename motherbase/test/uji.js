'use strict';
// Uji mother base dari ujung ke ujung, memakai kode Trizone asli:
//   1. File Accurate "Rincian Pengiriman Pesanan" (tiruan, tata letak sama) dibaca accurate-do.js.
//   2. Database mother base dibuat dari migrasi + seed; kunci toko dibuat.
//   3. Toko Trizone di memori: import penerimaan dari file Accurate, stok opname, mutasi, penjualan, tutup shift.
//      Data dikirim dengan src/motherbase.js ke RPC terima_data (dijalankan sebagai peran anon).
//   4. Hasil dicek: penjualan, pencocokan surat jalan, stok seharusnya = stok Trizone, master barang, hak akses.
//
// Jalankan dari folder repo:
//   node motherbase/test/uji.js                      → langkah 1 saja (tanpa database)
//   MB_PSQL="psql -h <host> -p <port> -U postgres" node motherbase/test/uji.js
//      → + database: membuat database mb_uji baru, migrasi, seed, lalu semua pengecekan.
const assert = require('assert');
const path = require('path');
const { execFileSync } = require('child_process');
const XLSX = require('xlsx');

const ROOT = path.join(__dirname, '..', '..');
const { Database } = require(path.join(ROOT, 'src/db'));
const { createServices, localNow } = require(path.join(ROOT, 'src/services'));
const { createMotherbase } = require(path.join(ROOT, 'src/motherbase'));
const acc = require('../accurate/accurate-do');

let lulus = 0;
const ok = (nama) => { lulus++; console.log('  ✓', nama); };
const tidur = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// ---------------------------------------------------------------- 1. File Accurate tiruan
function fileAccurate() {
  const W = 20;
  const baris = (isi) => { const r = new Array(W).fill(null); for (const [i, v] of Object.entries(isi)) r[i] = v; return r; };
  const kepala = () => [baris({ 1: 'PT CONTOH KANTOR' }), baris({ 1: 'Rincian Pengiriman Pesanan' }),
    baris({ 1: 'Dari 01 Nov 2026 s/d 16 Nov 2026' }), baris({ 1: 'Cabang : [Semua Cabang]' })];
  const kaki = (h) => [baris({}), baris({ 1: 'ACCURATE Accounting System Report' }), baris({}),
    baris({ 1: 'Tercetak pada 16 November 2026 - 12:11' }), baris({ 1: `Halaman ${h}`, 17: ' dari 4' })];
  const tgl = (s) => { const [y, m, d] = s.split('-').map(Number); return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 864e5; };
  const blok = (no, tanggal, pelanggan, items) => [
    baris({ 2: 'Nomor #', 4: ':', 5: no, 9: 'Pelanggan', 11: ':', 13: pelanggan }),
    baris({ 2: 'Tanggal', 4: ':', 5: tgl(tanggal) }),
    baris({ 3: 'Kode #', 7: 'Nama Barang', 12: 'Kuantitas', 15: 'Satuan' }),
    ...items.map(([k, n, q, s]) => baris({ 3: k, 7: n, 12: q, 15: s })),
    baris({ 12: items.reduce((a, i) => a + i[2], 0) }),
  ];
  const kemarin3 = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);
  const hariIni = new Date().toISOString().slice(0, 10);
  const rows = [
    ...kepala(), ...blok('DO.UJI.0001', kemarin3, 'Tropodo', [['UJ-KESET', 'Keset Uji', 150, 'Pcs'], ['UJ-KURSI', 'Kursi Uji', 2, 'Coly']]), ...kaki(1),
    ...kepala(), ...blok('DO.UJI.0002', kemarin3, 'Tropodo Special', [['UJ-EMBER', 'Ember Uji', 1, 'Coly']]), ...kaki(2),
    ...kepala(), ...blok('DO.UJI.0003', hariIni, 'Utama', [['UJ-KESET', 'Keset Uji', 10, 'Pcs']]), ...kaki(3),
    ...kepala(), ...blok('DO.UJI.0004', hariIni, 'Tropodo', [['UJ-EMBER', 'Ember Uji', 2, 'Coly']]), ...kaki(4),
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Rincian Pengiriman Pesanan');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

(async () => {
  console.log('Accurate');
  const hasil = acc.bacaFile(fileAccurate());
  assert.deepStrictEqual(hasil.masalah, []);
  assert.strictEqual(hasil.do.length, 4);
  assert.strictEqual(hasil.perusahaan, 'PT CONTOH KANTOR');
  assert.deepStrictEqual(hasil.do[0].items[1], { kode: 'UJ-KURSI', nama: 'Kursi Uji', qty: 2, satuan: 'Coly' });
  assert.match(hasil.do[0].tanggal, /^\d{4}-\d{2}-\d{2}$/);
  ok('laporan Accurate terbaca: 4 DO, total cocok, tanggal dari nomor seri Excel');
  assert.strictEqual(acc.keTanggal('02/11/2026'), '2026-11-02');
  assert.strictEqual(acc.keTanggal('2 Nov 2026'), '2026-11-02');
  assert.strictEqual(acc.satuanTrizone('Pcs'), 'Biji');
  assert.strictEqual(acc.satuanTrizone('Coly'), 'Dus');
  const rusak = acc.bacaRincianPengiriman([[null, 'PT X'], [null, null, 'Nomor #', null, ':', 'DO.1', null, null, null, 'Pelanggan', null, ':', null, 'A'],
    [null, null, null, 'Kode #', null, null, null, 'Nama Barang', null, null, null, null, 'Kuantitas', null, null, 'Satuan'],
    [null, null, null, 'K1', null, null, null, 'B', null, null, null, null, 3, null, null, 'Pcs'], [null, null, null, null, null, null, null, null, null, null, null, null, 4]]);
  assert.ok(rusak.masalah.some((m) => /total 4/.test(m)));
  ok('total DO yang tidak cocok dilaporkan');


  // ---------------------------------------------------------------- 1b. Keuangan (tanpa database): susun neraca & laba rugi, cek jurnal
  const KU = require('../web/lib/keuangan');
  assert.deepStrictEqual(['1.500.000', '1500000', '1.500.000,50', '2500.5', '', 'Rp 7.000', 'abc'].map(KU.angka), [1500000, 1500000, 1500000.5, 2500.5, 0, 7000, NaN]);
  const akunUji = (kode, nama, kelompok, jenis, saldo_normal, saldo) => ({ kode, nama, kelompok, jenis, saldo_normal, saldo });
  const ner = KU.susunNeraca({ akun: [akunUji('1101', 'Kas Besar', 'Kas dan Setara Kas', 'aset', 'D', 700000), akunUji('1104', 'Bank BTN', 'Kas dan Setara Kas', 'aset', 'D', 0),
    akunUji('1501', 'Inventaris', 'Aset Tidak Lancar', 'aset', 'D', 1200000), akunUji('1509', 'Akumulasi Penyusutan', 'Aset Tidak Lancar', 'aset', 'K', 200000),
    akunUji('2101', 'Utang Usaha', 'Utang Usaha', 'liabilitas', 'K', 400000), akunUji('2201', 'Uang Muka Pelanggan', 'Liabilitas Jangka Pendek Lainnya', 'liabilitas', 'K', 0),
    akunUji('3102', 'Ekuitas Saldo Awal', 'Ekuitas', 'ekuitas', 'K', 1000000)], laba_tahun_ini: 300000, laba_tahun_lalu: 0 });
  assert.deepStrictEqual([ner.totalAset, ner.totalLiabilitas, ner.totalEkuitas, ner.totalKanan, ner.selisih], [1700000, 400000, 1300000, 1700000, 0]);
  assert.deepStrictEqual(ner.aset.map((g) => [g.kelompok, g.akun.map((a) => a.kode), g.total]), [['Kas dan Setara Kas', ['1101'], 700000], ['Aset Tidak Lancar', ['1501', '1509'], 1000000]]);
  assert.deepStrictEqual(ner.ekuitas[0].akun.map((a) => [a.nama, a.nilai]), [['Ekuitas Saldo Awal', 1000000], ['Laba Tahun Berjalan', 300000]]);
  assert.strictEqual(KU.susunNeraca({ akun: [akunUji('1101', 'Kas', 'Kas', 'aset', 'D', 5)], laba_tahun_ini: 0 }).selisih, 5);
  assert.strictEqual(KU.susunNeraca({ akun: [akunUji('1104', 'BTN', 'Kas', 'aset', 'D', 0)] }, { tampilNol: true }).aset[0].akun.length, 1);
  const lr = KU.susunLabaRugi({ omzet_penjualan: 1000000, akun: [
    { kode: '4101', nama: 'Penjualan Toko', kelompok: 'Pendapatan', jenis: 'pendapatan', nilai: 1000000 },
    { kode: '4201', nama: 'Pendapatan Lain', kelompok: 'Pendapatan Lain', jenis: 'pendapatan', nilai: 50000 },
    { kode: '5101', nama: 'HPP', kelompok: 'Harga Pokok Penjualan', jenis: 'hpp', nilai: 600000 },
    { kode: '6102', nama: 'Sewa', kelompok: 'Biaya Operasional', jenis: 'biaya', nilai: 150000 },
    { kode: '7101', nama: 'Pajak Penghasilan', kelompok: 'Pajak Penghasilan', jenis: 'biaya', nilai: 5000 },
    { kode: '6103', nama: 'Listrik', kelompok: 'Biaya Operasional', jenis: 'biaya', nilai: 0 }] });
  assert.deepStrictEqual([lr.labaKotor, lr.labaUsaha, lr.labaSebelumPajak, lr.labaBersih, lr.cocok, lr.biaya.akun.length], [400000, 250000, 300000, 295000, true, 1]);
  const jr = KU.cekJurnal([{ akun: '6102', debit: '150.000' }, { akun: '1101', kredit: '150000' }, { akun: '', debit: '' }]);
  assert.deepStrictEqual([jr.error, jr.baris.length, jr.debit, jr.seimbang], ['', 2, 150000, true]);
  assert.match(KU.cekJurnal([{ akun: '6102', debit: '150.000' }, { akun: '1101', kredit: '100000' }]).error, /belum sama/);
  assert.match(KU.cekJurnal([{ akun: '6102', debit: '1', kredit: '1' }, { akun: '1101', kredit: '1' }]).error, /Baris 1/);
  assert.match(KU.cekJurnal([{ akun: '', debit: '5' }, { akun: '1101', kredit: '5' }]).error, /pilih akun/);
  assert.strictEqual(KU.cekJurnal([{ akun: '1101', debit: '500000' }], { harusSeimbang: false }).selisih, 500000);
  // Form saldo awal: akun yang dibiarkan kosong dilewati, pesan menyebut nama akun
  const saForm = [{ akun: '1101', debit: '1.000.000', kredit: '' }, { akun: '1102', debit: '', kredit: '' }, { akun: '2101', debit: '', kredit: '400000' }];
  assert.match(KU.cekJurnal(saForm, { harusSeimbang: false }).error, /Baris 2: nilainya belum diisi/);
  const saOk = KU.cekJurnal(saForm, { harusSeimbang: false, lewatiKosong: true });
  assert.deepStrictEqual([saOk.error, saOk.baris.map((b) => b.akun), saOk.selisih], ['', ['1101', '2101'], 600000]);
  assert.match(KU.cekJurnal([{ akun: '1102', label: 'Akun 1102 QRIS', debit: '5', kredit: '5' }], { harusSeimbang: false, lewatiKosong: true }).error, /^Akun 1102 QRIS: isi debit atau kredit saja/);
  assert.deepStrictEqual(KU.saldoBerjalan({ akun: { saldo_normal: 'K' }, saldo_awal: 100, baris: [{ debit: 0, kredit: 50 }, { debit: 30, kredit: 0 }] }).map((b) => b.saldo), [150, 120]);
  const aoa = KU.aoaNeraca(ner, { toko: 'PAM Pamulang', per: '31 Des 2026' });
  assert.deepStrictEqual(aoa[aoa.length - 1], ['', 'JUMLAH LIABILITAS DAN EKUITAS', 1700000]);
  assert.ok(KU.aoaLabaRugi(lr, { toko: 'PAM', dari: 'a', sampai: 'b' }).some((r) => r[1] === 'LABA BERSIH' && r[2] === 295000));
  ok('keuangan: neraca seimbang (akumulasi penyusutan mengurangi aset, laba berjalan di ekuitas), laba rugi bertingkat, cek jurnal manual, angka 1.500.000');

  // ---------------------------------------------------------------- 1c. Mutasi bank (tanpa database): baca BCA Excel & e-statement BTN (data tiruan)
  const BK = require('../web/lib/bank');
  // BCA: bentuk sama dengan unduhan mutasi BCA (sheet "<nomor>_<dari>-<sampai>", Saldo Awal di bawah tabel sebagai teks)
  const bcaAoa = (ubah = (r) => r) => ubah([
    ['Tanggal', 'Keterangan', 'Cabang', 'Mutasi', 'Jenis Transaksi', 'Saldo'],
    ['01/12/2026', 'TRSF E-BANKING DB - 0112/FTSCY/WS95321 BCA2612 bayar sewa PEMILIK RUKO  ', '0000', 1500000, 'DB', 8500000],
    ['01/12/2026', 'KR OTOMATIS - MID : 885000000001 TOKO UJI TGH:     207500.00 DDR:        311.25  ', '0000', 207188.75, 'CR', 8707188.75],
    ['02/12/2026', 'KARTU KREDIT - MID:000000001 TOKO UJI TGH:00000100000.00 ADM:00000002000.00  ', '0000', 98000, 'CR', 8805188.75],
    ['PEND', 'BI-FAST DB - TRANSFER   KE 002 CONTOH', '0000', 5000, 'DB', 8800188.75],
    ['Saldo Awal :', '1.0E7', null, null, null, null],
    ['Total Kredit :', '305188.75', null, null, null, null],
    ['Total Debit :', '1500000.0', null, null, null, null],
    ['Saldo Akhir :', '8805188.75', null, null, null, null],
  ]);
  const bca = BK.bacaBCA(bcaAoa(), '01234567890_1Des2026-31Des2026');
  assert.deepStrictEqual([bca.bank, bca.nomor, bca.dari, bca.sampai, bca.saldo_awal, bca.saldo_akhir, bca.baris.length], ['BCA', '1234567890', '2026-12-01', '2026-12-31', 10000000, 8805188.75, 3]);
  assert.deepStrictEqual(bca.baris.map((b) => [b.tanggal, b.masuk, b.keluar, b.biaya]), [['2026-12-01', 0, 1500000, 0], ['2026-12-01', 207188.75, 0, 311.25], ['2026-12-02', 98000, 0, 2000]]);
  assert.strictEqual(bca.baris[0].keterangan, 'TRSF E-BANKING DB - 0112/FTSCY/WS95321 BCA2612 bayar sewa PEMILIK RUKO');
  assert.match(bca.catatan[0], /1 transaksi PEND/);
  assert.throws(() => BK.bacaBCA(bcaAoa((r) => { r[2][5] = 8707188.5; return r; })), /Saldo baris 2 .*tidak cocok/);
  assert.throws(() => BK.bacaBCA(bcaAoa((r) => { r[6][1] = '305188.70'; return r; })), /Total uang masuk/);
  assert.throws(() => BK.bacaBCA(bcaAoa((r) => r.filter((x) => x[0] !== 'Saldo Awal :'))), /Saldo Awal tidak ada/);
  assert.strictEqual(BK.bacaBCA([['SKU', 'Nama'], ['A', 'B']]), null);
  // BTN: item teks PDF per halaman (y makin kecil makin ke bawah); keterangan transaksi kedua bersambung ke halaman 2
  const kepala = (y) => [['Tgl & Waktu', 54, y], ['Date & Time', 63, y - 14], ['Jenis Transaksi', 207, y], ['Debit (IDR)', 358, y], ['Debit (IDR)', 366, y - 14],
    ['Kredit (IDR)', 427, y], ['Credit (IDR)', 435, y - 14], ['Saldo(IDR)', 500, y], ['Balance (IDR)', 502, y - 14]];
  const it = (rows) => rows.map(([str, x, y]) => ({ str, x, y }));
  const btnHal = (ubah = (h) => h) => ubah([
    it([['Mutasi Rekening', 34, 735], ['Account Statement', 34, 721], ['TOKO UJI', 36, 694], ['5801000000001', 36, 677], [' ', 99, 677],
      ['01 Desember 2026 s/d 31 Desember 2026', 391, 677], ...kepala(634), ['Saldo Awal', 41, 584], ['Begining Balance', 41, 575], ['1.000.000,00', 492, 580],
      ['12/12/2026 07:18:36', 41, 554], ['POST GL SA CA CA', 138, 550], ['SETTLEQRS 405801 4791242055', 138, 540], ['0,00', 355, 554], ['110.000,00', 427, 554], ['1.110.000,00', 492, 554],
      ['12/12/2026 09:00:00', 41, 480], ['0,00', 355, 480], ['200.000,00', 427, 480], ['1.310.000,00', 492, 480], ['1', 566, 52]]),
    it([...kepala(634), ['TRANSFER MASUK', 138, 590], ['BUDI SANTOSO', 138, 580],
      ['13/12/2026 20:00:00', 41, 554], ['Biaya Adm Kartu Atm', 138, 550], ['7.500,00', 355, 554], ['0,00', 427, 554], ['1.302.500,00', 492, 554],
      ['Total', 41, 500], ['Total', 41, 490], ['7.500,00', 355, 495], ['310.000,00', 427, 495], ['Karena Hidup Gak Cuma Tentang', 41, 300], ['2', 566, 52]]),
    it([...kepala(634), ['Saldo akhir', 41, 584], ['Ending Balance', 41, 575], ['1.302.500,00', 492, 580]]),
  ]);
  const btn = BK.bacaBTN(btnHal());
  assert.deepStrictEqual([btn.bank, btn.nomor, btn.nama, btn.dari, btn.sampai, btn.saldo_awal, btn.saldo_akhir], ['BTN', '5801000000001', 'TOKO UJI', '2026-12-01', '2026-12-31', 1000000, 1302500]);
  assert.deepStrictEqual(btn.baris.map((b) => [b.tanggal, b.waktu, b.keterangan, b.masuk, b.keluar, b.saldo]), [
    ['2026-12-12', '07:18:36', 'POST GL SA CA CA SETTLEQRS 405801 4791242055', 110000, 0, 1110000],
    ['2026-12-12', '09:00:00', 'TRANSFER MASUK BUDI SANTOSO', 200000, 0, 1310000],
    ['2026-12-13', '20:00:00', 'Biaya Adm Kartu Atm', 0, 7500, 1302500]]);
  assert.throws(() => BK.bacaBTN(btnHal((h) => { h[1][15].str = '1.302.000,00'; return h; })), /Saldo baris 3 .*tidak cocok/);
  assert.throws(() => BK.bacaBTN(btnHal((h) => { h[1][19].str = '310.000,01'; return h; })), /Total uang masuk/);
  assert.throws(() => BK.bacaBTN(btnHal((h) => h.slice(0, 1))), /Saldo akhir tidak ditemukan/);
  assert.throws(() => BK.bacaBCA(bcaAoa((r) => r.filter((x) => x[0] !== 'Saldo Akhir :'))), /Saldo Akhir tidak ada/);
  assert.strictEqual(BK.bacaBTN([it([['Faktur', 10, 10]])]), null);
  assert.deepStrictEqual(BK.ringkas(btn), { jumlah: 3, masuk: 310000, keluar: 7500 });
  assert.deepStrictEqual(['53.799.161,19', '0,00', '1.000', 'x'].map(BK.angkaId), [53799161.19, 0, NaN, NaN]);
  ok('mutasi bank: baca BCA (nomor & periode dari nama sheet, potongan MDR, transaksi PEND dilewati) dan e-statement BTN (keterangan bersambung antarhalaman), saldo & total diperiksa');

  // ---------------------------------------------------------------- 1d. Faktur Accurate (tanpa database): bentuk blok & tabel datar
  const FK = require('../web/lib/faktur');
  const _ = null;
  const blokFaktur = (ubah = (r) => r) => ubah([
    [_, 'Karya Kita Bersama'], [_, 'Rincian Faktur Penjualan'], [_, 'Dari 08 Des 2026 s/d 10 Des 2026'], [_, 'Cabang : [Semua Cabang]'],
    [_, _, 'Nomor #', _, ':', 'SI.2026.12.00001', _, _, _, 'Pelanggan', _, ':', _, 'Pamulang'],
    [_, _, 'Tanggal', _, ':', 46365, _, _, _, 'Tgl Jatuh Tempo', _, ':', _, 46395],
    [_, _, _, 'Kode #', _, _, _, 'Nama Barang', _, _, _, _, 'Kuantitas', _, _, 'Satuan', _, '@Harga', _, 'Total Harga'],
    [_, _, _, 'SS0001', _, _, _, 'Barang A', _, _, _, _, 2, _, _, 'Coly', _, 120000, _, 240000],
    [_, _, _, 'SS0002', _, _, _, 'Barang B', _, _, _, _, 10, _, _, 'Pcs', _, 5000.5, _, 50005],
    [_, _, _, _, _, _, _, _, _, _, _, _, 12, _, _, _, _, _, _, 290005],
    [_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 'Sub Total', _, ':', _, 290005],
    [_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 'Biaya Tambahan', _, ':', _, 10000],
    [_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 'Total', _, ':', _, 300005],
    [_, 'ACCURATE Accounting System Report'], [_, 'Halaman 1'], [_, 'Karya Kita Bersama'], [_, 'Rincian Faktur Penjualan'],
    [_, _, 'Nomor #', _, ':', 'SI.2026.12.00002', _, _, _, 'Pelanggan', _, ':', _, 'Pamulang Special'],
    [_, _, 'Tanggal', _, ':', '09/12/2026'],
    [_, _, _, 'Kode #', _, _, _, 'Nama Barang', _, _, _, _, 'Kuantitas', _, _, 'Satuan', _, '@Harga', _, 'Total Harga'],
    [_, _, _, 'OW0001', _, _, _, 'Barang C', _, _, _, _, 1, _, _, _, _, '1.000.000', _, '1.000.000'],
    [_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 'Sub Total', _, ':', _, '1.000.000'],
    [_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 'PPN', _, ':', _, '110.000'],
    [_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 'Total', _, ':', _, '1.110.000']]);
  const fb = FK.bacaRincianFaktur(blokFaktur());
  assert.deepStrictEqual(fb.masalah, []);
  assert.deepStrictEqual([fb.jenis, fb.perusahaan, fb.dari, fb.sampai, fb.faktur.length], ['penjualan', 'Karya Kita Bersama', '2026-12-08', '2026-12-10', 2]);
  assert.deepStrictEqual(fb.faktur.map((f) => [f.no, f.tanggal, f.jatuh_tempo, f.pelanggan, f.pemasok, f.subtotal, f.biaya, f.pajak, f.total, f.items.length]),
    [['SI.2026.12.00001', '2026-12-09', '2027-01-08', 'Pamulang', 'Karya Kita Bersama', 290005, 10000, 0, 300005, 2],
      ['SI.2026.12.00002', '2026-12-09', null, 'Pamulang Special', 'Karya Kita Bersama', 1000000, 0, 110000, 1110000, 1]]);
  assert.deepStrictEqual(fb.faktur[0].items[1], { kode: 'SS0002', nama: 'Barang B', qty: 10, satuan: 'Pcs', harga: 5000.5, diskon: 0, total: 50005 });
  assert.strictEqual(fb.faktur[1].items[0].satuan, ''); // satuan kosong → homebase memakai satuan master
  // Angka yang tidak cocok dilaporkan
  const fbSalah = FK.bacaRincianFaktur(blokFaktur((r) => { r[12][19] = 300010; r[20][19] = '999.000'; return r; }));
  assert.deepStrictEqual(fbSalah.masalah.map((m) => m.split(':')[0]), ['SI.2026.12.00001', 'SI.2026.12.00002']);
  assert.match(fbSalah.masalah[1], /sub total 1\.000\.000 tidak sama dengan jumlah barang 999\.000/);
  assert.match(FK.bacaRincianFaktur([[_, 'Rincian Pengiriman Pesanan']]).masalah[0], /Bukan laporan "Rincian Faktur/);
  const bukanFaktur = FK.bacaRincianFaktur(blokFaktur((r) => { r[1][1] = 'Rincian Pengiriman Pesanan'; r[16][1] = r[1][1]; return r; }));
  assert.deepStrictEqual([bukanFaktur.faktur.length, bukanFaktur.masalah.length], [0, 1]);
  // Tabel datar (seperti Rincian Retur Penjualan), laporan pembelian: pemasok per faktur
  const fd = FK.bacaRincianFaktur([[_, 'PT Toko Uji'], [_, 'Rincian Faktur Pembelian'],
    [_, 'Nomor #', 'Tanggal', 'Pemasok', 'Kode #', 'Nama Barang', 'Kuantitas', 'Satuan', '@Harga', 'Total Harga'],
    [_, 'PI-01', '01/12/2026', 'PT Pemasok Lain', 'AA01', 'X', 3, 'Pcs', 1000, 3000],
    [_, 'PI-01', '01/12/2026', 'PT Pemasok Lain', 'AA02', 'Y', 1, 'Pcs', 500, _],
    [_, 'PI-02', '02/12/2026', 'PT Pemasok Lain', 'AA01', 'X', 1, 'Pcs', 1000, 1000],
    [_, _, _, _, _, _, 5, _, _, 4500]]);
  assert.deepStrictEqual(fd.masalah, []);
  assert.deepStrictEqual(fd.faktur.map((f) => [f.no, f.tanggal, f.pemasok, f.total, f.items.length]), [['PI-01', '2026-12-01', 'PT Pemasok Lain', 3500, 2], ['PI-02', '2026-12-02', 'PT Pemasok Lain', 1000, 1]]);
  assert.deepStrictEqual(FK.payload(fd, 'beli.xlsx').faktur[0].items[1], { kode: 'AA02', nama: 'Y', qty: 1, satuan: 'Pcs', harga: 500, diskon: 0, total: 500 });
  // Usulan bagi: jatuh tempo / tanggal terlama dulu, faktur lunas dilewati; umur hutang
  assert.deepStrictEqual(FK.usulBagi(1500, [{ id: 1, tanggal: '2026-12-02', no: 'b', sisa: 1000 }, { id: 2, tanggal: '2026-12-01', no: 'a', sisa: 700 },
    { id: 3, tanggal: '2026-11-01', no: 'c', sisa: 0 }]), { bagi: [{ faktur_id: 2, jumlah: 700 }, { faktur_id: 1, jumlah: 800 }], sisa: 0 });
  assert.deepStrictEqual(FK.usulBagi(100.5, [{ id: 9, tanggal: '2026-12-01', no: 'a', sisa: 50.25 }]), { bagi: [{ faktur_id: 9, jumlah: 50.25 }], sisa: 50.25 });
  assert.deepStrictEqual(['2026-11-10', '2026-11-09', '2026-10-10', '2026-09-10'].map((t) => FK.kelompokUmur(t, '2026-12-10')), ['0_30', '31_60', '61_90', '90']);
  assert.deepStrictEqual(['1.234.567', '1.234,50', '(5.000)', 'Rp 2.500', '12'].map(FK.keAngka), [1234567, 1234.5, -5000, 2500, 12]);
  ok('faktur Accurate: baca Rincian Faktur Penjualan (blok per faktur, kepala halaman berulang, jatuh tempo, biaya tambahan, PPN) dan Rincian Faktur Pembelian (tabel datar), angka tidak cocok dilaporkan, usulan bagi terlama dulu, umur hutang');

  // ---------------------------------------------------------------- 1e. Opname kantor: stok di file sudah lama
  {
    const OKT = require('../web/lib/opname-kantor');
    const dok = [
      { zona: 'floor', stok_per: '2026-11-27 09:50:00', baris: [{ sku: 'A', patokan: 10 }, { sku: 'B', patokan: 5 }, { sku: 'C', patokan: 0 }] },
      { zona: 'warehouse', stok_per: '2026-11-27 09:50:00', baris: [{ sku: 'A', patokan: 24 }] },
      { zona: 'damaged', stok_per: '2026-12-10 20:00:00', baris: [{ sku: 'B', patokan: 1 }] },
    ];
    const terbaru = new Map([['A', { display: 4, gudang: 24, bs: 0 }], ['B', { display: 5, gudang: 0, bs: 3 }]]);
    const now = new Date('2026-12-10T15:20:00Z'); // 10 Des 22.20 WIB
    // Display: 13 hari & 1 barang bergerak → lama; Gudang: tidak bergerak → aman; BS: baru 2 jam 20 menit → aman
    assert.deepStrictEqual(OKT.stokLama(dok, terbaru, now), [{ zona: 'floor', label: 'Display Toko', stok_per: '2026-11-27 09:50:00', jam: 324.5, bergerak: 1 }]);
    assert.deepStrictEqual(OKT.stokLama(dok, terbaru, new Date('2026-12-11T05:00:00Z')).map((z) => [z.zona, z.bergerak]), [['floor', 1], ['damaged', 1]]);
    assert.deepStrictEqual(OKT.stokLama([], terbaru, now), []);
    ok('opname kantor: stok di file lama & barang sudah bergerak dikenali (fisik harus dihitung pada Tanggal_Stok)');
  }

  const PSQL = process.env.MB_PSQL;
  if (!PSQL) { console.log(`\n${lulus} uji lulus (database dilewati; isi MB_PSQL untuk uji lengkap)`); return; }

  // ---------------------------------------------------------------- 2. Database mother base
  console.log('Database');
  const [bin, ...args] = PSQL.split(' ');
  const DB = 'mb_uji';
  const run = (db, sqlArgs, input) => execFileSync(bin, [...args, '-d', db, '-v', 'ON_ERROR_STOP=1', '-q', '-tA', ...sqlArgs],
    { encoding: 'utf8', input, maxBuffer: 64e6, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  run('postgres', ['-c', `drop database if exists ${DB}`]);
  run('postgres', ['-c', `create database ${DB}`]);
  const dir = path.join(__dirname, '..', 'supabase');
  for (const f of ['tests/stub_supabase.sql', 'migrations/20261116000001_mother_base.sql', 'migrations/20261116000002_aplikasi.sql', 'migrations/20261116000003_import_barang.sql', 'migrations/20261119000004_satuan_masuk.sql', 'migrations/20261119000005_tanpa_principal.sql', 'migrations/20261119000006_pembatalan_nota.sql', 'migrations/20261120000007_filter_stok.sql', 'migrations/20261120000008_pesanan_toko.sql', 'migrations/20261120000009_minta_update.sql', 'migrations/20261122000010_opname_kantor.sql', 'migrations/20261123000011_riwayat_stok.sql', 'migrations/20261123000012_dokumen_batal.sql', 'migrations/20261123000013_kata_sandi.sql', 'migrations/20261123000014_laporan_mutasi.sql', 'migrations/20261123000015_mutasi_penjualan.sql', 'migrations/20261124000016_retur_barang.sql', 'migrations/20261124000017_penjualan_toko_item.sql', 'migrations/20261124000018_stok_penjualan_toko_item.sql', 'migrations/20261124000019_omzet_kategori_harian.sql', 'migrations/20261124000020_omzet_kategori_toko.sql', 'migrations/20261127000021_retur_dikirim.sql', 'migrations/20261130000022_hapus_pengguna.sql', 'migrations/20261202000023_laporan_penerimaan.sql', 'migrations/20261203000024_peran_staf_toko.sql', 'migrations/20261203000025_staf_toko_laporan_retur.sql', 'migrations/20261203000026_batal_opname_diterapkan.sql', 'migrations/20261210000027_harga_kategori_toko.sql', 'migrations/20261210000028_keuangan.sql', 'migrations/20261211000029_keuangan_bank.sql', 'migrations/20261211000030_peran_ar.sql', 'migrations/20261211000031_keuangan_faktur.sql', 'migrations/20261211000032_keuangan_persediaan.sql', 'migrations/20261212000033_nota_kartu_stok.sql', 'migrations/20261213000034_penerimaan_dicatat.sql', 'migrations/20261213000035_peran_pemilik_keuangan.sql', 'migrations/20261213000036_toko_per_akun_keuangan.sql', 'migrations/20261215000037_opname_waktu_hitung.sql', 'migrations/20261221000038_keuangan_pembulatan.sql', 'migrations/20261221000039_keuangan_aset_tetap.sql', 'migrations/20261230000040_stok_shopee.sql', 'migrations/20261230000041_peran_shopee.sql', 'migrations/20261230000042_peran_shopee_akses.sql', 'seed.sql']) run(DB, ['-f', path.join(dir, f)]);
  const q = (sql) => run(DB, [], sql + ';');
  const lit = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;
  // Seperti Supabase: anon & authenticated punya hak tabel, RLS yang membatasi
  q('grant select on all tables in schema public to anon, authenticated; grant update on po, stok_opname_review to authenticated');

  const kunci = q(`select public.buat_kunci_toko('TRP')`);
  assert.match(kunci, /^[0-9a-f]{48}$/);
  assert.strictEqual(q('select count(*) from toko_kunci where kunci_hash = $$' + kunci + '$$'), '0'); // hanya hash yang disimpan

  // fetch tiruan: RPC PostgREST dijalankan sebagai peran anon, error SQL → HTTP 400 {message}
  const fetchFn = async (url, opt) => {
    const fn = url.split('/rest/v1/rpc/')[1];
    const p = JSON.parse(opt.body).p;
    try {
      const out = run(DB, [], `set role anon; select public.${fn}(${lit(p)});`);
      return { ok: true, status: 200, text: async () => out };
    } catch (e) {
      const m = /ERROR:\s+(.*)/.exec(String(e.stderr || e.message));
      return { ok: false, status: 400, text: async () => JSON.stringify({ message: m ? m[1] : String(e.message) }) };
    }
  };
  ok('kunci toko dibuat (hanya hash yang disimpan)');

  // ---------------------------------------------------------------- 3. Toko Trizone
  console.log('Trizone → mother base');
  const dbT = await Database.open(null);
  const T = createServices(dbT);
  T.saveSettings({ store_name: 'Tropodo (uji)' });
  T.importRows([
    { Barcode: '2000000000101', SKU: 'UJ-KESET', Nama_Barang: 'Keset Uji', Harga_Jual: 15000, Satuan_Masuk: 'Pcs', Rasio_Isi_Dus: 1, Stok_Awal_Toko: 5 },
    { Barcode: '2000000000118', SKU: 'UJ-KURSI', Nama_Barang: 'Kursi Uji', Harga_Jual: 85000, Satuan_Masuk: 'Coly', Rasio_Isi_Dus: 6, Stok_Awal_Toko: 2 },
    { Barcode: '2000000000125', SKU: 'UJ-EMBER', Nama_Barang: 'Ember Uji', Harga_Jual: 25000, Satuan_Masuk: 'Coly', Rasio_Isi_Dus: 12, Stok_Awal_Toko: 4 },
  ]);
  T.mbSaveConfig({ url: 'http://127.0.0.1:54321', anon_key: 'anon-uji', kode_toko: 'TRP', kunci });
  const mb = createMotherbase({ svc: T, appVersion: 'uji', fetchFn });

  // DO.UJI.0001 diterima persis lewat file import buatan accurate-do.js
  const imp1 = T.importReceptions({ rows: acc.barisImportTrizone({ ...hasil, do: [hasil.do[0]] }) });
  assert.deepStrictEqual(imp1.errors, []);
  assert.strictEqual(T.getReception({ id: imp1.created[0].id }).total_items_count, 150 + 2 * 6);
  tidur(1100);
  const stok = () => Object.fromEntries(T.listProducts({}).map((p) => [p.sku, p]));
  const s = stok();
  T.createOpname({ zone: 'floor', notes: 'SO awal', items: [{ sku: 'UJ-KESET', counted: s['UJ-KESET'].floor_stock - 1 },
    { sku: 'UJ-KURSI', counted: s['UJ-KURSI'].floor_stock }, { sku: 'UJ-EMBER', counted: s['UJ-EMBER'].floor_stock }] });
  T.createOpname({ zone: 'warehouse', notes: 'SO awal', items: Object.values(s).map((p) => ({ sku: p.sku, counted: p.warehouse_stock })) });
  tidur(1100);
  T.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', reason: 'Isi rak', items: [{ sku: 'UJ-KESET', qty: 20 }, { sku: 'UJ-KURSI', qty: 6 }] });
  T.createTransferDoc({ from_zone: 'warehouse', to_zone: 'shopee', reason: 'Stok online', items: [{ sku: 'UJ-KESET', qty: 10 }] });
  T.createTransferDoc({ from_zone: 'shopee', to_zone: 'shopee_sold', reason: 'Pesanan', items: [{ sku: 'UJ-KESET', qty: 3 }] });
  // Dokumen lama "Retur Pelanggan → Gudang BS": arah ini sudah dihapus dari Trizone (1.23.14), tetapi dokumennya masih
  // tersimpan di database toko dan ikut dikirim ulang. Disisipkan langsung seperti yang ditulis versi lama
  // (dokumen + baris + stok Gudang BS bertambah), untuk membuktikan kantor tetap membaca & menghitungnya.
  dbT.tx(() => {
    const now = localNow();
    const awalan = `MT-${now.slice(0, 10).replace(/-/g, '')}-`;
    const akhir = dbT.get('SELECT doc_no FROM stock_transfer_docs WHERE doc_no LIKE ? ORDER BY doc_no DESC LIMIT 1', [`${awalan}%`]);
    dbT.run("INSERT INTO stock_transfer_docs(doc_no, from_zone, to_zone, reason, created_at, line_count, total_qty) VALUES(?, 'customer', 'damaged', 'Retur rusak', ?, 1, 1)",
      [awalan + String((akhir ? Number(akhir.doc_no.slice(awalan.length)) : 0) + 1).padStart(3, '0'), now]);
    dbT.run("INSERT INTO stock_transfers(sku, from_zone, to_zone, qty, reason, created_at, doc_id, pack_type, pack_qty) VALUES('UJ-KURSI', 'customer', 'damaged', 1, 'Retur rusak', ?, ?, 'Biji', 1)",
      [now, dbT.lastId()]);
    dbT.run("UPDATE inventory SET damaged_stock = damaged_stock + 1 WHERE sku = 'UJ-KURSI'");
  });
  assert.throws(() => T.createTransferDoc({ from_zone: 'customer', to_zone: 'damaged', reason: 'Retur rusak', items: [{ sku: 'UJ-KURSI', qty: 1 }] }), /Arah mutasi tidak valid/);
  assert.deepStrictEqual([T.getProduct('UJ-KURSI').damaged_stock, T.listTransferDocs({}).filter((d) => d.reason === 'Retur rusak').map((d) => `${d.from_zone}>${d.to_zone}`)], [1, ['customer>damaged']]);
  T.openShift({ cashier_name: 'Rina' });
  T.checkout({ items: [{ sku: 'UJ-KESET', qty: 4 }, { sku: 'UJ-KURSI', qty: 1 }], payment_method: 'Tunai', cash_received: 1e6 });
  T.checkout({ items: [{ sku: 'UJ-KESET', qty: 2 }], payment_method: 'QRIS' });
  T.checkout({ items: [{ sku: 'UJ-EMBER', qty: 1 }], payment_method: 'Transfer' });
  const rows4 = acc.barisImportTrizone({ ...hasil, do: [hasil.do[3]] }).map((r) => ({ ...r, Jumlah: 1, Satuan: 'Dus' }));
  rows4.push({ ...rows4[0], Jumlah: 11, Satuan: 'Biji' });          // 1 Coly + 11 Biji = 23 Biji, dikirim 24
  assert.deepStrictEqual(T.importReceptions({ rows: rows4 }).errors, []);

  // Kunci salah ditolak; data tetap menunggu
  T.mbSaveConfig({ kunci: 'salah' });
  await assert.rejects(mb.kirim(), /kunci toko salah/);
  T.mbSaveConfig({ kunci });
  ok('kunci salah ditolak mother base; data tetap menunggu di toko');

  // Shift masih berjalan: omzet sudah terlihat di mother base
  let r = await mb.kirim();
  assert.deepStrictEqual([r.shift, r.penerimaan, r.mutasi, r.opname, r.snapshot], [0, 2, 4, 2, true]);
  const ring = () => q("select jumlah_transaksi || '|' || omzet || '|' || tunai || '|' || qris || '|' || transfer from v_ringkasan_harian where kode_toko='TRP'");
  const harap = `3|${4 * 15000 + 85000 + 30000 + 25000}.00|${4 * 15000 + 85000}.00|30000.00|25000.00`;
  assert.strictEqual(ring(), harap);
  assert.strictEqual(q("select tutup_at is null from shift where kode_toko='TRP'"), 't');
  ok('dikirim langsung lewat RPC (peran anon): dokumen, stok, dan shift berjalan; omzet Tunai/QRIS/Transfer');

  // Tutup shift → antrean → terkirim; shift tertutup menggantikan potongan shift berjalan
  tidur(1100);
  T.archiveShift({ notes: 'tutup uji' });
  r = await mb.kirim();
  assert.strictEqual(r.shift, 1);
  assert.strictEqual(q("select tutup_at is not null from shift where kode_toko='TRP'"), 't');
  assert.strictEqual(ring(), harap);
  assert.strictEqual(T.mbStatus().pending_shifts, 0);
  assert.strictEqual(q(`select qty from v_permintaan_harian where kode_toko='TRP' and sku='UJ-KESET' and kanal='SHOPEE'`), '3.000');
  ok('tutup shift terkirim; shift berjalan diganti data tutup shift, tidak dobel');

  // Kirim ulang semuanya (mis. database toko dipulihkan): tidak ada yang dobel
  const db0 = q('select (select count(*) from penjualan) || ' + "'|'" + ' || (select count(*) from penerimaan_toko_baris) || ' + "'|'" + ' || (select count(*) from mutasi_toko_baris)');
  T.mbSaveConfig({ kode_toko: 'KRP' }); T.mbSaveConfig({ kode_toko: 'TRP' }); // reset penanda → kirim ulang semua dokumen & stok
  T.mbQueueHistory();
  r = await mb.kirim();
  assert.ok(r.mutasi === 4 && r.snapshot);
  assert.strictEqual(q('select (select count(*) from penjualan) || ' + "'|'" + ' || (select count(*) from penerimaan_toko_baris) || ' + "'|'" + ' || (select count(*) from mutasi_toko_baris)'), db0);
  assert.strictEqual(ring(), harap);
  ok('kiriman ulang aman: tidak ada penjualan, penerimaan, atau mutasi yang dobel');

  // Batal nota (PIN Admin): nota asli tetap, nota BTL- berisi barang minus; rinciannya ikut shift ke pembatalan_nota
  T.saveUser({ name: 'Bu Admin', role: 'admin', pin: '246810', active: true });
  T.openShift({ cashier_name: 'Dewi' });
  const notaBatal = T.checkout({ items: [{ sku: 'UJ-KESET', qty: 2 }, { sku: 'UJ-EMBER', qty: 1 }], payment_method: 'Tunai', cash_received: 1e5 });
  T.checkout({ items: [{ sku: 'UJ-KESET', qty: 1 }], payment_method: 'Tunai', cash_received: 1e5 });
  const vb = T.voidReceipt({ receipt_no: notaBatal.receipt_no, reason: 'Pelanggan batal beli', requested_by: 'Dewi', approver_pin: '246810',
    items: [{ sku: 'UJ-KESET', destination: 'floor' }, { sku: 'UJ-EMBER', destination: 'damaged' }] });
  const uidBatal = T.getShift().shift_uid;
  await mb.kirim();
  const batalRow = () => q("select no_batal || '|' || no_struk_asal || '|' || alasan || '|' || diminta_oleh || '|' || disetujui_oleh || '|' || total from pembatalan_nota where kode_toko = 'TRP'");
  const harapBatal = `${vb.receipt_no}|${notaBatal.receipt_no}|Pelanggan batal beli|Dewi|Bu Admin|55000.00`;
  assert.strictEqual(batalRow(), harapBatal); // dari shift berjalan (snapshot)
  // Nota BTL- bukan transaksi (nota asal tetap dihitung, sama seperti Trizone); omzet bersih; nilai pembatalan terpisah
  const omzetBatal = 4 * 15000 + 85000 + 30000 + 25000 + 15000;
  assert.strictEqual(q("select jumlah_transaksi || '|' || omzet || '|' || pembatalan || '|' || jumlah_pembatalan from v_ringkasan_harian where kode_toko='TRP'"),
    `5|${omzetBatal}.00|55000.00|1`);
  assert.strictEqual(q("select jumlah_transaksi || '|' || pembatalan || '|' || jumlah_pembatalan from public.laporan_harian(mb.tgl_wib(now()), mb.tgl_wib(now()), 'TRP')"), '5|55000.00|1');
  // Omzet per kategori: SPECIAL + HOUSEWARE + lainnya = omzet (bersih)
  const katAsli = q("select coalesce(json_agg(json_build_object('t', 'produk_toko', 'k', kode_toko, 's', sku, 'v', kategori)), '[]') from produk_toko where sku in ('UJ-KESET', 'UJ-EMBER')");
  const katProduk = q("select coalesce(json_agg(json_build_object('s', sku, 'v', kategori)), '[]') from produk where sku in ('UJ-KESET', 'UJ-EMBER')");
  for (const t of ['produk', 'produk_toko']) {
    q(`update ${t} set kategori = 'special' where sku = 'UJ-KESET'`);
    q(`update ${t} set kategori = 'HOUSEWARE' where sku = 'UJ-EMBER'`);
  }
  const [oTotal, oSp, oHw, oLain] = q("select omzet || '|' || omzet_special || '|' || omzet_houseware || '|' || omzet_lain from public.laporan_harian(mb.tgl_wib(now()), mb.tgl_wib(now()), 'TRP')").split('|').map(Number);
  const omzetSku = (sku) => Number(q(`select coalesce(sum(subtotal), 0) from penjualan where kode_toko = 'TRP' and sku = '${sku}' and tanggal = mb.tgl_wib(now())`));
  assert.deepStrictEqual([oSp, oHw, oSp + oHw + oLain], [omzetSku('UJ-KESET'), omzetSku('UJ-EMBER'), oTotal]);
  const [tTotal, tSp, tHw, tLain] = q("select omzet || '|' || omzet_special || '|' || omzet_houseware || '|' || omzet_lain from public.laporan_ringkasan(mb.tgl_wib(now()), mb.tgl_wib(now())) where kode_toko = 'TRP'").split('|').map(Number);
  assert.deepStrictEqual([tTotal, tSp, tHw, tLain], [oTotal, oSp, oHw, oLain], 'ringkasan per toko = per hari (satu toko, satu hari)');
  for (const x of JSON.parse(katAsli)) q(`update produk_toko set kategori = ${x.v === null ? 'null' : `'${x.v}'`} where kode_toko = '${x.k}' and sku = '${x.s}'`);
  for (const x of JSON.parse(katProduk)) q(`update produk set kategori = ${x.v === null ? 'null' : `'${x.v}'`} where sku = '${x.s}'`);
  assert.strictEqual(q("select jumlah_transaksi || '|' || pembatalan from public.laporan_ringkasan(mb.tgl_wib(now()), mb.tgl_wib(now())) where kode_toko = 'TRP'"), '5|55000.00');
  assert.strictEqual(q("select jumlah_struk || '|' || nilai || '|' || pembatalan || '|' || jumlah_pembatalan from v_penjualan_kasir where kode_toko='TRP' and kasir='Dewi'"), '2|15000.00|55000.00|1');

  tidur(1100);
  T.archiveShift({ notes: 'tutup uji batal' });
  r = await mb.kirim();
  assert.strictEqual(r.shift, 1);
  assert.strictEqual(batalRow(), harapBatal); // diganti data tutup shift, tidak dobel
  const lap = JSON.parse(q("select json_agg(x) from public.laporan_pembatalan(mb.tgl_wib(now()) - 1, mb.tgl_wib(now()), 'TRP') x"));
  assert.deepStrictEqual([lap.length, lap[0].no_batal, lap[0].no_struk_asal, lap[0].kasir, lap[0].qty, lap[0].total, lap[0].alasan, lap[0].diminta_oleh, lap[0].disetujui_oleh],
    [1, vb.receipt_no, notaBatal.receipt_no, 'Dewi', 3, 55000, 'Pelanggan batal beli', 'Dewi', 'Bu Admin']);
  assert.ok(lap[0].waktu_struk_asal && lap[0].waktu_struk_asal <= lap[0].waktu);
  // Kiriman ulang dari Trizone versi lama (tanpa daftar pembatalan) tidak menghapus rincian; daftar kosong mengganti (dicoba lalu rollback)
  const kirimLama = (extra) => q(`begin;
    select public.terima_data(${lit({ protokol: 1, kode_toko: 'TRP', kunci, shifts: [{ shift: { shift_uid: uidBatal, cashier_name: 'Dewi', closed_at: '2099-12-31 23:59:59' }, sales: [], ...extra }] })})->>'ok';
    select count(*) from pembatalan_nota where shift_uid = '${uidBatal}'; rollback`).split('\n');
  assert.deepStrictEqual(kirimLama({}), ['true', '1']);
  assert.deepStrictEqual(kirimLama({ pembatalan: [] }), ['true', '0']);
  assert.strictEqual(batalRow(), harapBatal);
  assert.strictEqual(q("select max((jumlah->>'pembatalan')::int) from kiriman_log where kode_toko = 'TRP'"), '1');
  ok('batal nota: rincian (nota asal, alasan, peminta, Admin penyetuju) masuk mother base; BTL- bukan transaksi, tampil sebagai pembatalan');

  // Pesanan pelanggan: dibuat, diambil, dibatalkan di Trizone → ikut snapshot → tersimpan di mother base
  T.openShift({ cashier_name: 'Dewi' });
  const besok = new Date(Date.now() + 31 * 3600e3).toISOString().slice(0, 10);
  const ps1 = T.createOrder({ items: [{ sku: 'UJ-KESET', qty: 2 }, { sku: 'UJ-EMBER', qty: 1 }], customer_name: 'Ibu Ani', customer_phone: '081234', pickup_date: besok, deposit: 10000, notes: 'warna biru' });
  const ps2 = T.createOrder({ items: [{ sku: 'UJ-KESET', qty: 1 }], customer_name: 'Pak Joko', pickup_date: besok });
  const ambil = T.completeOrder({ order_no: ps2.order_no, zone: 'floor', cash_received: 50000, done_by: 'Dewi' });
  const ps3 = T.createOrder({ items: [{ sku: 'UJ-EMBER', qty: 2 }], customer_name: 'Mbak Sri', pickup_date: besok, deposit: 5000 });
  T.cancelOrder({ order_no: ps3.order_no, reason: 'Tidak jadi beli', deposit_action: 'kembali', approver_pin: '246810', requested_by: 'Dewi' });
  await mb.kirim();
  const pesanan = () => JSON.parse(q(`select json_agg(x order by x.no_pesanan) from public.laporan_pesanan(null, 'TRP') x`));
  let ps = pesanan();
  assert.deepStrictEqual(ps.map((p) => [p.no_pesanan, p.status]), [[ps1.order_no, 'baru'], [ps2.order_no, 'diambil'], [ps3.order_no, 'batal']]);
  assert.deepStrictEqual([ps[0].nama_pelanggan, ps[0].hp, ps[0].catatan, ps[0].deposit, ps[0].sisa, ps[0].jumlah_barang, ps[0].lewat, ps[0].tanggal_ambil],
    ['Ibu Ani', '081234', 'warna biru', 10000, ps1.total - 10000, 2, false, besok]);
  assert.deepStrictEqual([ps[1].no_nota, ps[1].zona_ambil, ps[1].selesai_oleh, ps[1].sisa], [ambil.receipt.receipt_no, 'floor', 'Dewi', 0]);
  assert.deepStrictEqual([ps[2].alasan_batal, ps[2].deposit_batal, ps[2].batal_disetujui_oleh], ['Tidak jadi beli', 'kembali', 'Bu Admin']);
  assert.strictEqual(q(`select string_agg(sku || 'x' || qty::int, ',' order by baris_ke) from pesanan_toko_baris where no_pesanan = '${ps1.order_no}'`), 'UJ-KESETx2,UJ-EMBERx1');
  // Kiriman ulang (force) tidak dobel; pesanan yang diambil belakangan ikut berubah
  T.completeOrder({ order_no: ps1.order_no, zone: 'floor', cash_received: ps1.total, done_by: 'Dewi' });
  await mb.kirim({ force: true });
  ps = pesanan();
  assert.deepStrictEqual(ps.map((p) => p.status), ['diambil', 'diambil', 'batal']);
  assert.strictEqual(q(`select count(*) from pesanan_toko_baris where no_pesanan = '${ps1.order_no}'`), '2');
  assert.strictEqual(q("select count(*) from public.laporan_pesanan('baru', 'TRP')"), '0');
  T.archiveShift({ notes: 'tutup uji pesanan' });
  await mb.kirim();
  ok('pesanan pelanggan: baru / diambil / batal dengan deposit, nota, alasan & penyetuju, dan barangnya masuk mother base; kiriman ulang tidak dobel');

  // Surat jalan Accurate
  const imp = JSON.parse(q(`select public.import_surat_jalan(${lit(acc.payloadMotherBase(hasil, 'uji.xlsx'))})`));
  assert.strictEqual(imp.do_baru, 4);
  assert.deepStrictEqual(imp.pelanggan_belum_dipetakan, ['Utama']);
  const status = Object.fromEntries(q('select no_sj, status from v_pencocokan_sj').split('\n').map((l) => l.split('|')));
  assert.deepStrictEqual(status, {
    'DO.UJI.0001': 'COCOK', 'DO.UJI.0002': 'BELUM_DIINPUT', 'DO.UJI.0003': 'PELANGGAN_BELUM_DIPETAKAN', 'DO.UJI.0004': 'SELISIH_QTY',
  });
  assert.strictEqual(q(`select qty_biji from v_sj_baris_biji where no_sj='DO.UJI.0001' and kode='UJ-KURSI'`), '12.000');
  assert.strictEqual(JSON.parse(q(`select public.import_surat_jalan(${lit(acc.payloadMotherBase(hasil, 'uji.xlsx'))})`)).do_diganti, 4);
  assert.strictEqual(q('select count(*) from surat_jalan_baris'), '5');
  ok('surat jalan: Cocok, Belum diinput, Pelanggan belum dipetakan, Selisih qty; Coly dikali isi; impor ulang tidak dobel');

  // Stok seharusnya vs Trizone setelah SO disetujui
  assert.strictEqual(q("select count(*) from stok_opname_review where status='BARU'"), '2');
  q("update stok_opname_review set status='DISETUJUI'");
  assert.strictEqual(q('select count(*) from v_selisih_snapshot'), '0', 'selisih:\n' + q('select * from v_selisih_snapshot'));
  assert.strictEqual(q(`select stok_seharusnya from v_stok_seharusnya where kode_toko='TRP' and sku='UJ-KESET' and zona='floor'`),
    `${T.getProduct('UJ-KESET').floor_stock}.000`);
  ok('stok seharusnya per zona (SO + penerimaan − jual ± mutasi) sama persis dengan stok Trizone');

  // Batal mutasi & penerimaan di toko (PIN Admin): dokumen tetap, ditandai batal, stok dikembalikan saat dibatalkan.
  // Dokumen yang dibuat sesudah SO patokan: dokumen + pembaliknya = nol.
  const docMt = (alasan) => T.listTransferDocs({}).find((d) => d.reason === alasan);
  const batalMt = (alasan, why) => T.cancelTransferDoc({ id: docMt(alasan).id, reason: why, requested_by: 'Dewi', approver_pin: '246810' });
  batalMt('Pesanan', 'Pesanan Shopee dibatalkan pembeli');
  batalMt('Stok online', 'Salah pilih zona');
  const rc4 = T.listReceptions({}).find((x) => x.reference_no === 'DO.UJI.0004');
  T.cancelReception({ id: rc4.id, reason: 'Barang dikembalikan ke kantor', requested_by: 'Dewi', approver_pin: '246810' });
  assert.deepStrictEqual(T.mbBatch({ force: true }).snapshot.dokumen_batal.map((d) => [d.jenis, d.no_dokumen]),
    [['mutasi', docMt('Stok online').doc_no], ['mutasi', docMt('Pesanan').doc_no], ['penerimaan', 'DO.UJI.0004']]);
  tidur(1100);
  r = await mb.kirim();
  assert.ok(r.snapshot);
  const batalDb = () => q(`select string_agg(no_dok || '|' || alasan_batal || '|' || batal_diminta_oleh || '|' || batal_disetujui_oleh, ';' order by no_dok)
    from mutasi_toko where kode_toko = 'TRP' and dibatalkan_at is not null`);
  assert.strictEqual(batalDb(), [docMt('Stok online'), docMt('Pesanan')].sort((a, b) => a.doc_no.localeCompare(b.doc_no))
    .map((d) => `${d.doc_no}|${d.cancel_reason}|Dewi|Bu Admin`).join(';'));
  assert.strictEqual(q("select alasan_batal || '|' || batal_disetujui_oleh || '|' || (dibatalkan_at > diterima_at) from penerimaan_toko where no_sj = 'DO.UJI.0004'"),
    'Barang dikembalikan ke kantor|Bu Admin|true');
  assert.strictEqual(q("select count(*) from penerimaan_toko where kode_toko = 'TRP' and dibatalkan_at is null"), '1');
  const stokSama = (pesan) => {
    assert.strictEqual(q('select count(*) from v_selisih_snapshot'), '0', `${pesan}:\n` + q('select * from v_selisih_snapshot'));
    for (const [zona, kolom] of [['floor', 'floor_stock'], ['warehouse', 'warehouse_stock'], ['shopee', 'shopee_stock']]) {
      assert.strictEqual(q(`select stok_seharusnya from v_stok_seharusnya where kode_toko='TRP' and sku='UJ-KESET' and zona='${zona}'`),
        `${T.getProduct('UJ-KESET')[kolom]}.000`, `${pesan} (${zona})`);
    }
  };
  stokSama('selisih setelah batal');
  // Laporan: Shopee terjual tidak dihitung; SJ DO.UJI.0004 kembali belum diinput; daftar dokumen bertanda batal
  assert.strictEqual(q(`select count(*) from v_permintaan_harian where kode_toko='TRP' and kanal='SHOPEE'`), '0');
  assert.match(q("select status from v_pencocokan_sj where no_sj = 'DO.UJI.0004'"), /^(BELUM_DIINPUT|MENUNGGU)$/);
  assert.strictEqual(q("select status from v_pencocokan_sj where no_sj = 'DO.UJI.0001'"), 'COCOK');
  assert.strictEqual(q("select count(*) from v_sj_banding where no_sj = 'DO.UJI.0004' and terima_biji is not null"), '0');
  const dokLap = JSON.parse(q("select json_agg(x) from public.laporan_dokumen_toko(mb.tgl_wib(now()) - 1, mb.tgl_wib(now()), 'TRP') x"));
  assert.strictEqual(dokLap.filter((d) => d.dibatalkan_at).length, 3);
  assert.deepStrictEqual(dokLap.filter((d) => d.jenis === 'penerimaan').map((d) => [d.no_dokumen, !!d.dibatalkan_at]).sort(),
    [['DO.UJI.0001', false], ['DO.UJI.0004', true]]);
  assert.strictEqual(q("select count(*) from public.laporan_dokumen_toko(mb.tgl_wib(now()) - 1, mb.tgl_wib(now()), 'TRP', 'mutasi')"), q("select count(*) from mutasi_toko where kode_toko = 'TRP'"));
  // SO disetujui DI ANTARA mutasi dan pembatalannya: mutasinya sudah termasuk di SO, hanya pembaliknya yang dihitung
  T.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', reason: 'Antara SO', items: [{ sku: 'UJ-KESET', qty: 1 }] });
  tidur(1100);
  T.createOpname({ zone: 'floor', notes: 'SO antara', items: [{ sku: 'UJ-KESET', counted: T.getProduct('UJ-KESET').floor_stock }] });
  tidur(1100);
  await mb.kirim();
  q("update stok_opname_review set status='DISETUJUI'");
  stokSama('selisih sebelum batal (SO antara)');
  tidur(1100);
  batalMt('Antara SO', 'Uji SO di antara');
  await mb.kirim();
  stokSama('selisih setelah batal (SO antara)');
  // Kiriman ulang (semua dokumen + snapshot) tidak dobel dan tidak menghapus tanda batal
  const tandaBatal = () => q("select string_agg(no_dok || dibatalkan_at, ',' order by no_dok) from mutasi_toko where dibatalkan_at is not null")
    + q("select string_agg(no_sj || dibatalkan_at, ',') from penerimaan_toko where dibatalkan_at is not null");
  const tanda0 = tandaBatal();
  const nDok = () => q('select (select count(*) from mutasi_toko) || \'|\' || (select count(*) from mutasi_toko_baris) || \'|\' || (select count(*) from penerimaan_toko_baris)');
  const nDok0 = nDok();
  T.mbSaveConfig({ kode_toko: 'KRP' }); T.mbSaveConfig({ kode_toko: 'TRP' });
  r = await mb.kirim({ force: true });
  assert.ok(r.mutasi >= 4 && r.snapshot);
  assert.deepStrictEqual([tandaBatal(), nDok()], [tanda0, nDok0]);
  assert.strictEqual(q("select mb.terapkan_dokumen_batal('TRP', " + lit(T.mbBatch({ force: true }).snapshot.dokumen_batal) + ')'), '0'); // isi sama → tidak ditulis ulang
  // Pembatalan yang sampai sebelum dokumennya dilewati; dokumen tidak dikenal tidak membuat baris baru
  assert.strictEqual(q(`select mb.terapkan_dokumen_batal('TRP', ${lit([{ jenis: 'mutasi', no_dokumen: 'MT-TIDAK-ADA', cancelled_at: '2026-11-20 10:00:00' }])})`), '0');
  ok('batal mutasi & penerimaan (PIN): ditandai batal dengan alasan/peminta/penyetuju, stok seharusnya tetap = Trizone, Shopee & SJ tidak menghitungnya, kiriman ulang tidak dobel');

  // Master barang: kantor mengisi dari toko, mengubah harga & menambah barang; toko yang terkunci mengambilnya
  assert.strictEqual(q(`select public.isi_master_dari_toko('TRP')`), '3');
  q(`update produk set harga_jual_konsumen = 16000 where sku = 'UJ-KESET'`);
  q(`insert into produk (sku, nama, barcode, merk, kategori, harga_jual_konsumen, satuan_masuk, rasio_isi)
     values ('UJ-BARU', 'Barang Baru Uji', '2000000000132', 'M', 'K', 7000, 'Coly', 4)`);
  T.mbSaveConfig({ kunci_master: true });
  assert.throws(() => T.saveProduct({ product: { ...T.getProduct('UJ-KESET'), unit_price: 1 } }), /dikunci/);
  const m = await mb.ambilMaster({ full: true });
  assert.deepStrictEqual([m.baru, m.diubah, m.dilewati.length], [1, 1, 0]);
  assert.strictEqual(T.getProduct('UJ-KESET').unit_price, 16000);
  assert.deepStrictEqual([T.getProduct('UJ-BARU').pack_unit, T.getProduct('UJ-BARU').pack_ratio, T.getProduct('UJ-BARU').floor_stock], ['Coly', 4, 0]);
  const m2 = await mb.ambilMaster();
  assert.strictEqual(m2.jumlah, 0); // tidak ada perubahan sejak pengambilan terakhir
  assert.strictEqual((await mb.tes()).kode_toko, 'TRP');
  ok('master barang & harga diambil toko yang terkunci; hanya perubahan yang diambil berikutnya');

  // Hak akses
  q(`insert into auth.users values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b')`);
  q(`insert into pengguna values ('00000000-0000-0000-0000-00000000000a','Pemilik Malang','pemilik_toko','MLG',true),
                                 ('00000000-0000-0000-0000-00000000000b','Admin','admin_kantor',null,true)`);
  const sebagai = (uid, sql) => q(`set role authenticated; set request.jwt.claim.sub = '${uid}'; ${sql}`);
  assert.strictEqual(sebagai('00000000-0000-0000-0000-00000000000a', 'select count(*) from penjualan'), '0');
  assert.notStrictEqual(sebagai('00000000-0000-0000-0000-00000000000b', 'select count(*) from penjualan'), '0');
  assert.strictEqual(sebagai('00000000-0000-0000-0000-00000000000b', 'select count(*) from toko_kunci'), '0');
  assert.strictEqual(sebagai('00000000-0000-0000-0000-00000000000a', 'select count(*) from pembatalan_nota'), '0');
  assert.strictEqual(sebagai('00000000-0000-0000-0000-00000000000a', 'select count(*) from public.laporan_dokumen_toko(current_date - 30, current_date + 1)'), '0');
  assert.notStrictEqual(sebagai('00000000-0000-0000-0000-00000000000b', 'select count(*) from public.laporan_dokumen_toko(current_date - 30, current_date + 1)'), '0');
  assert.throws(() => q('set role anon; select count(*) from public.laporan_dokumen_toko(current_date, current_date)'), /permission denied/);
  assert.strictEqual(sebagai('00000000-0000-0000-0000-00000000000b', 'select count(*) from public.laporan_pembatalan(mb.tgl_wib(now()) - 30, mb.tgl_wib(now()))'), '1');
  assert.strictEqual(q('set role anon; select count(*) from pembatalan_nota'), '0');
  assert.throws(() => q('set role anon; select count(*) from public.laporan_pembatalan(current_date, current_date)'), /permission denied/);
  assert.strictEqual(q('set role anon; select count(*) from penjualan'), '0');
  assert.strictEqual(q('set role anon; select count(*) from toko_kunci'), '0');
  assert.throws(() => q("set role anon; select public.buat_kunci_toko('TRP')"), /permission denied/);
  q(`insert into principal (nama) values ('P'); insert into po (no_po, principal_id) values ('PO-1', 1)`);
  assert.throws(() => sebagai('00000000-0000-0000-0000-00000000000b', "update po set status='DISETUJUI'"), /Hanya owner/);
  assert.strictEqual(sebagai('00000000-0000-0000-0000-00000000000a', 'select count(*) from pesanan_toko'), '0');
  assert.notStrictEqual(sebagai('00000000-0000-0000-0000-00000000000b', 'select count(*) from pesanan_toko'), '0');
  assert.strictEqual(q('set role anon; select count(*) from pesanan_toko'), '0');
  ok('anon hanya bisa memanggil RPC toko; pemilik toko lain tidak melihat data Tropodo (termasuk pesanan); kunci tidak terbaca; hanya owner menyetujui PO');

  // Import master barang dari Excel: dibaca seperti di browser, diperiksa & disimpan oleh import_produk
  const IB = require('../web/lib/import-barang');
  const buku = (aoa) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Data'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };
  const ADMIN = '00000000-0000-0000-0000-00000000000b';
  const impor = (baris, simpan, uid = ADMIN) => JSON.parse(sebagai(uid, `select public.import_produk(${lit(baris)}, ${simpan}, '2026-11-10')`));
  const barisBaru = q("select barcode from produk where sku = 'UJ-BARU'");
  const diubahLama = q("select diubah_at from produk where sku = 'UJ-BARU'");
  const kesetLama = q("select nama, satuan_masuk, barcode from produk where sku = 'UJ-KESET'").split('|');
  const f1 = IB.bacaFile(buku([
    ['DAFTAR BARANG KANTOR'], [],
    ['sku', 'Nama Barang', 'BARCODE', 'Harga Jual', 'Satuan_Masuk', 'Rasio Isi Dus', 'Principal', 'Isi_Dus_Principal', 'Harga_Beli', 'Aktif', 'Stok_Awal_Toko'],
    ['UJ-KESET', null, null, 'Rp 17.500', null, null, null, null, null, null, 5],
    ['UJ-BARU', 'Barang Baru Uji', Number(barisBaru), 7000, 'Coly', 4, null, null, null, 'Ya', null],
    ['UJ-IMP1', 'Barang Import Satu', '2000000000200', 12500, 'Dus', 12, 'PT Uji Principal', 24, '9.250', 'ya', null],
    ['UJ-IMP2', null, '2000000000217', 5000, null, null, null, null, null, null, null],
    ['UJ-IMP3', 'Barcode Bentrok', barisBaru, 5000, null, null, null, null, null, null, null],
    ['UJ-IMP4', 'Harga Salah', '2000000000231', 'tiga ribu', null, null, null, null, null, 'mungkin', null],
    [null, 'Baris tanpa SKU', null, 1000],
  ]));
  assert.strictEqual(f1.format, 'template');
  assert.strictEqual(f1.barisJudul, 3);
  assert.deepStrictEqual(f1.tanpaSku, [10]);
  assert.deepStrictEqual(f1.masalah.map((m) => m.baris), [9, 9]);
  assert.strictEqual(f1.baris.find((r) => r.sku === 'UJ-KESET').harga_jual, 17500);
  assert.strictEqual(f1.baris.find((r) => r.sku === 'UJ-BARU').barcode, barisBaru);
  const cek1 = impor(f1.baris, false);
  assert.strictEqual(cek1.ok, false);
  assert.deepStrictEqual(cek1.error.map((e) => [e.baris, e.pesan.replace(/\d{13}/, 'B')]), [
    [5, 'Barcode B ada di lebih dari satu baris (5, 8)'], [7, 'Barang baru wajib ada nama'],
    [8, 'Barcode B ada di lebih dari satu baris (5, 8)'], [8, 'Barcode B sudah dipakai SKU UJ-BARU']]);
  assert.strictEqual(q("select count(*) from produk where sku like 'UJ-IMP%'"), '0');
  // Gagal disimpan bila masih ada kesalahan
  assert.strictEqual(impor(f1.baris, true).disimpan, false);
  assert.strictEqual(q("select count(*) from principal where nama = 'PT Uji Principal'"), '0');

  const bersih = f1.baris.filter((r) => ['UJ-KESET', 'UJ-BARU', 'UJ-IMP1'].includes(r.sku));
  const cek2 = impor(bersih, false);
  assert.deepStrictEqual([cek2.ok, cek2.jumlah, cek2.baru, cek2.diubah, cek2.sama, cek2.harga_beli], [true, 3, 1, 1, 1, 1]);
  assert.deepStrictEqual(cek2.principal_baru, []); // kolom Principal di file lama diabaikan
  assert.match(cek2.perubahan.find((x) => x.sku === 'UJ-KESET').detail, /harga jual: 16\.000 → 17\.500|harga jual: 16000 → 17500/);
  assert.throws(() => impor(bersih, true, '00000000-0000-0000-0000-00000000000a'), /Hanya pengguna kantor/);
  const simpan = impor(bersih, true);
  assert.strictEqual(simpan.disimpan, true);
  assert.deepStrictEqual(q("select harga_jual_konsumen, nama, satuan_masuk, barcode from produk where sku = 'UJ-KESET'").split('|'), ['17500.00', ...kesetLama]);
  assert.strictEqual(q("select diubah_at from produk where sku = 'UJ-BARU'"), diubahLama); // tidak berubah → tidak disentuh
  assert.deepStrictEqual(q(`select p.barcode, p.rasio_isi, p.principal_id is null, h.harga, h.berlaku_at, h.sumber from produk p
    join harga_beli h on h.sku = p.sku where p.sku = 'UJ-IMP1'`).split('|'),
    ['2000000000200', '12', 't', '9250.00', '2026-11-10', 'PRICELIST']);
  // Import ulang file yang sama: tidak ada perubahan, harga beli tidak dicatat dobel
  const ulang = impor(bersih, true);
  assert.deepStrictEqual([ulang.baru, ulang.diubah, ulang.sama, ulang.harga_beli], [0, 0, 3, 0]);
  assert.strictEqual(q("select count(*) from harga_beli where sku = 'UJ-IMP1'"), '1');
  // Toko yang terkunci hanya mengambil barang yang berubah
  const m3 = await mb.ambilMaster();
  assert.deepStrictEqual([m3.baru, m3.diubah], [1, 1]);
  assert.strictEqual(T.getProduct('UJ-KESET').unit_price, 17500);
  assert.strictEqual(T.getProduct('UJ-IMP1').pack_ratio, 12);

  // Format "data item" program lama: Kode Item jadi barcode barang baru
  const f2 = IB.bacaFile(buku([['Kode Item', 'Nama Item', 'Jenis', 'Rak', 'Stok', 'Satuan', 'Harga Jual'],
    ['UJ-DI1', 'Barang Data Item', 'Plastik', 'A1', 10, 'Pcs', 4500], ['UJ-KESET', '', '', '', 0, 'Pcs', 17500]]));
  assert.strictEqual(f2.format, 'data item');
  const s2 = impor(f2.baris, true);
  assert.deepStrictEqual([s2.disimpan, s2.baru, s2.sama], [true, 1, 1]);
  assert.deepStrictEqual(q("select barcode, kategori, harga_jual_konsumen from produk where sku = 'UJ-DI1'").split('|'), ['UJ-DI1', 'Plastik', '4500.00']);
  assert.strictEqual(q("select barcode from produk where sku = 'UJ-KESET'"), kesetLama[2]); // barang lama tetap barcode-nya
  ok('import barang Excel: template Trizone & data item, pratinjau, kesalahan per baris, simpan semua-atau-tidak, sel kosong = nilai lama, toko mengambil yang berubah saja');

  // Satuan masuk hanya Coly / Biji
  const f3 = IB.bacaFile(buku([['SKU', 'Nama_Barang', 'Barcode', 'Harga_Jual', 'Satuan_Masuk', 'Rasio_Isi_Dus'],
    ['UJ-SAT1', 'Satuan Karton', '2000000000301', 1000, 'karton', 6], ['UJ-SAT2', 'Satuan Pcs', '2000000000318', 1000, 'PCS', 1],
    ['UJ-SAT3', 'Satuan Aneh', '2000000000325', 1000, 'Bal', 10], ['UJ-SAT4', 'Biji Isi 12', '2000000000332', 1000, 'Biji', 12]]));
  const c3 = impor(f3.baris, false);
  assert.deepStrictEqual(c3.error.map((e) => e.baris), [4, 5]);
  assert.match(c3.error[0].pesan, /"Bal" tidak dikenal/);
  assert.match(c3.error[1].pesan, /Biji: isi per satuan masuk harus 1/);
  assert.strictEqual(impor(f3.baris.slice(0, 2), true).disimpan, true);
  assert.strictEqual(q("select string_agg(sku || '=' || satuan_masuk || '/' || rasio_isi, ',' order by sku) from produk where sku like 'UJ-SAT%'"), 'UJ-SAT1=Coly/6,UJ-SAT2=Biji/1');
  assert.throws(() => q("insert into produk (sku, nama, satuan_masuk) values ('UJ-SALAH', 'x', 'Dus')"), /produk_satuan_masuk_cek/);
  assert.throws(() => q("update produk set rasio_isi = 5 where sku = 'UJ-SAT2'"), /produk_satuan_masuk_cek/);
  assert.strictEqual(q("select count(*) from produk where satuan_masuk not in ('Coly', 'Biji')"), '0');
  ok('satuan masuk hanya Coly / Biji: Karton → Coly, Pcs → Biji, sebutan lain ditolak, Biji wajib isi 1');

  // Usulan beli tanpa principal: semua barang aktif, dibulatkan ke isi 1 Coly, lead time dari pengaturan
  q(`insert into shift (kode_toko, shift_uid, kasir, mulai_at, data_at) values ('MLG', 'UJI-USULAN', 'Uji', now(), now());
     insert into penjualan (kode_toko, shift_uid, no_struk, baris_ke, waktu, tanggal, sku, nama, qty, harga, subtotal, metode_bayar)
     values ('MLG', 'UJI-USULAN', 'U1', 1, now() - interval '1 day', current_date - 1, 'UJ-SAT1', 'Satuan Karton', 28, 1000, 28000, 'Tunai')`);
  const usul = (sku) => q(`select usulan_qty || '/' || isi_kemasan from public.laporan_usulan_beli() where sku = '${sku}'`);
  // 1 Biji/hari × (7 + 7) + 3 = 17 → dibulatkan ke isi 1 Coly (6) = 18
  assert.strictEqual(usul('UJ-SAT1'), '18/6');
  q(`update pengaturan set nilai = '10' where kunci = 'usulan_lead_time_hari'`);
  assert.strictEqual(usul('UJ-SAT1'), '24/6'); // 1 × (10 + 7) + 3 = 20 → 24
  const noPo = sebagai(ADMIN, 'select public.buat_po_dari_usulan()');
  assert.deepStrictEqual(q(`select coalesce(principal_id::text, '-'), status from po where no_po = '${noPo}'`).split('|'), ['-', 'USULAN']);
  assert.match(q(`select qty_usulan || ' ' || alasan from po_baris where no_po = '${noPo}' and sku = 'UJ-SAT1'`), /^24\.000 .*lead time 10 \+ periode 7 hari.*dibulatkan ke isi 1 Coly \(6 Biji\)/);
  assert.strictEqual(usul('UJ-SAT1'), '24/6'); // PO usulan belum dihitung sampai disetujui owner
  q(`update po set status = 'DISETUJUI' where no_po = '${noPo}'`);
  assert.strictEqual(usul('UJ-SAT1'), ''); // PO yang disetujui & belum datang mengurangi kebutuhan
  assert.throws(() => sebagai('00000000-0000-0000-0000-00000000000a', 'select public.buat_po_dari_usulan()'), /Hanya pengguna kantor/);
  ok('usulan beli tanpa principal: semua barang, lead time dari pengaturan, dibulatkan ke isi 1 Coly, satu PO');

  // ---------------------------------------------------------------- Tarik data & stock opname dari kantor
  const OWNER = '00000000-0000-0000-0000-00000000000c';
  const PURCH = '00000000-0000-0000-0000-00000000000d';
  const PTRP = '00000000-0000-0000-0000-00000000000e';
  const PMLG = '00000000-0000-0000-0000-00000000000a';
  q(`insert into auth.users values ('${OWNER}'), ('${PURCH}'), ('${PTRP}')`);
  q(`insert into pengguna values ('${OWNER}','Owner Uji','owner',null,true), ('${PURCH}','Purchasing Uji','purchasing',null,true),
                                 ('${PTRP}','Pemilik Tropodo','pemilik_toko','TRP',true)`);
  await mb.kirim({ force: true });
  const cek = (p) => JSON.parse(q(`set role anon; select public.cek_permintaan(${lit(p)})`));
  assert.throws(() => sebagai(PMLG, "select public.minta_update_toko('TRP')"), /hanya untuk toko Anda/);
  assert.throws(() => q("set role anon; select public.minta_update_toko('TRP')"), /permission denied/);
  assert.strictEqual(sebagai(ADMIN, 'select public.minta_update_toko()'), q('select count(*) from toko where aktif'));
  assert.strictEqual(sebagai(PTRP, 'select public.minta_update_toko()'), '1'); // pemilik toko: tokonya sendiri
  assert.strictEqual(sebagai(PTRP, "select minta_update_oleh from public.status_koneksi_toko() where kode = 'TRP'"), 'Pemilik Tropodo');
  assert.strictEqual(cek({ kode_toko: 'TRP', kunci }).minta, true);
  assert.throws(() => cek({ kode_toko: 'TRP', kunci: 'salah' }), /kunci toko salah/);
  tidur(1100);
  let jawab = await mb.cekPermintaan();
  assert.ok(jawab.minta && jawab.kirim, JSON.stringify(jawab));
  assert.strictEqual(cek({ kode_toko: 'TRP', kunci }).minta, false); // terjawab oleh kiriman yang lebih baru
  assert.strictEqual(sebagai(ADMIN, "select coalesce(minta_update_at::text, '-') from public.status_koneksi_toko() where kode = 'TRP'"), '-');

  const stokPer = q("select to_char(max(per_waktu) at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') from stok_toko where kode_toko = 'TRP'");
  const kesetDisplay = Number(q("select display from stok_toko where kode_toko = 'TRP' and sku = 'UJ-KESET'"));
  const kursiDisplay = Number(q("select display from stok_toko where kode_toko = 'TRP' and sku = 'UJ-KURSI'"));
  assert.strictEqual(kesetDisplay, T.getProduct('UJ-KESET').floor_stock);
  const dok = [{ zona: 'floor', stok_per: stokPer, baris: [{ sku: 'UJ-KESET', patokan: kesetDisplay, fisik: kesetDisplay - 3 }, { sku: 'UJ-KURSI', patokan: kursiDisplay, fisik: kursiDisplay }] }];
  const buatOpk = (uid, d, cat = 'Uji kantor') => JSON.parse(sebagai(uid, `select public.buat_opname_kantor('TRP', '${cat}', ${lit(d)})`));
  assert.throws(() => buatOpk(PURCH, dok), /hanya owner dan admin kantor/);
  assert.throws(() => buatOpk(PTRP, dok), /hanya owner dan admin kantor/);
  assert.throws(() => buatOpk(OWNER, [{ ...dok[0], baris: [{ sku: 'TIDAK-ADA', patokan: 1, fisik: 1 }] }]), /tidak ada di Daftar Barang toko TRP: TIDAK-ADA/);
  assert.throws(() => buatOpk(OWNER, [{ ...dok[0], baris: [{ sku: 'UJ-KESET', patokan: 1, fisik: 1.5 }] }]), /bilangan bulat/);
  assert.throws(() => buatOpk(OWNER, [{ ...dok[0], zona: 'kasir' }]), /Zona opname "kasir" tidak dikenal/);
  const dibuat = buatOpk(OWNER, dok);
  assert.strictEqual(dibuat.length, 1);
  assert.match(dibuat[0].no_dok, /^OPK-\d{8}-001$/);
  assert.throws(() => buatOpk(ADMIN, dok), /masih menunggu toko: OPK-\d{8}-001 \(UJ-KESET\)/);
  assert.strictEqual(sebagai(PTRP, 'select count(*) from opname_kantor'), '0');
  assert.strictEqual(cek({ kode_toko: 'TRP', kunci }).opname[0].baris.length, 2);
  // Toko memindah 1 Keset dari display setelah stok ditarik, sebelum opname masuk: tetap terhitung
  T.createTransferDoc({ from_zone: 'floor', to_zone: 'warehouse', reason: 'Uji', items: [{ sku: 'UJ-KESET', qty: 1 }] });
  const kesetSebelum = T.getProduct('UJ-KESET').floor_stock;
  tidur(1100);
  jawab = await mb.cekPermintaan();
  assert.strictEqual(jawab.opname.length, 1, JSON.stringify(jawab));
  assert.strictEqual(T.getProduct('UJ-KESET').floor_stock, kesetSebelum - 3);
  const opk = q(`select o.status || '|' || o.no_op_toko || '|' || r.status || '|' || r.catatan || '|' || (r.direview_oleh = '${OWNER}')
                 from opname_kantor o join stok_opname_review r on r.kode_toko = o.kode_toko and r.no_op = o.no_op_toko`).split('|');
  assert.deepStrictEqual([opk[0], opk[2], opk[4]], ['diterapkan', 'DISETUJUI', 'true']);
  assert.match(opk[1], /^OP-/);
  assert.strictEqual(opk[3], `Opname dari kantor ${dibuat[0].no_dok}`);
  assert.strictEqual(T.listOpnames({}).find((d) => d.doc_no === opk[1]).notes, `Opname kantor ${dibuat[0].no_dok} · Uji kantor`);
  assert.deepStrictEqual(sebagai(ADMIN, 'select jumlah_barang || \'|\' || jumlah_selisih || \'|\' || minus_qty || \'|\' || status from public.laporan_opname_kantor()').split('|'), ['2', '1', '3.000', 'diterapkan']);
  assert.throws(() => buatOpk(OWNER, dok), /sudah diopname kantor setelah stok di file/); // file lama dikirim lagi
  jawab = await mb.cekPermintaan();
  assert.strictEqual(jawab.opname.length, 0);
  assert.strictEqual(T.getProduct('UJ-KESET').floor_stock, kesetSebelum - 3);
  // Batal sebelum toko menerapkan
  const per2 = q("select to_char(max(per_waktu) at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') from stok_toko where kode_toko = 'TRP'");
  const dok2 = buatOpk(ADMIN, [{ zona: 'warehouse', stok_per: per2, baris: [{ sku: 'UJ-EMBER', patokan: 0, fisik: 5 }] }], 'Salah');
  assert.throws(() => sebagai(PURCH, `select public.batal_opname_kantor(${dok2[0].id}, 'salah hitung')`), /hanya owner dan admin kantor/);
  assert.throws(() => sebagai(ADMIN, `select public.batal_opname_kantor(${dok2[0].id}, 'x')`), /minimal 3 huruf/);
  sebagai(ADMIN, `select public.batal_opname_kantor(${dok2[0].id}, 'salah hitung')`);
  assert.throws(() => sebagai(ADMIN, `select public.batal_opname_kantor(${dok2[0].id}, 'salah hitung')`), /sudah dibatalkan/);
  assert.strictEqual(cek({ kode_toko: 'TRP', kunci }).opname.length, 0);
  assert.strictEqual(q('set role anon; select count(*) from opname_kantor'), '0');
  assert.throws(() => q("set role anon; select public.buat_opname_kantor('TRP', null, '[]')"), /permission denied/);
  assert.throws(() => sebagai(ADMIN, `select public.opname_diterapkan(${lit({ kode_toko: 'TRP', kunci, hasil: [] })})`), /permission denied/);
  ok('tarik data: kantor semua toko / pemilik hanya tokonya, toko menjawab lalu permintaan selesai; opname kantor: hanya owner & admin, diterapkan dengan patokan, review SO otomatis, tidak dobel, batal');

  // ---------------------------------------------------------------- Riwayat stok 7 hari (stok per jam untuk opname kantor)
  const snapTerakhir = () => q("select max(per_waktu) from toko_snapshot_waktu where kode_toko = 'TRP'");
  const snap1 = snapTerakhir();
  const kesetS1 = Number(q("select display from stok_toko where kode_toko = 'TRP' and sku = 'UJ-KESET'"));
  T.createTransferDoc({ from_zone: 'floor', to_zone: 'warehouse', reason: 'Uji riwayat', items: [{ sku: 'UJ-KESET', qty: 2 }] });
  tidur(1100);
  await mb.kirim({ force: true });
  const snap2 = snapTerakhir();
  assert.notStrictEqual(snap2, snap1);
  assert.strictEqual(q(`select string_agg(sku, ',' order by sku) from stok_toko_riwayat where kode_toko = 'TRP' and per_waktu = '${snap2}'`), 'UJ-KESET'); // hanya yang berubah
  const stokPada = (uid, w) => JSON.parse(sebagai(uid, `select public.stok_toko_per('TRP', ${w ? `'${w}'` : 'null'})`));
  const barisSku = (r, sku) => r.baris.find((b) => b.sku === sku);
  const lamaS1 = stokPada(ADMIN, snap1);
  assert.strictEqual(Date.parse(lamaS1.per_waktu), Date.parse(snap1.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')));
  assert.strictEqual(Number(barisSku(lamaS1, 'UJ-KESET').display), kesetS1);
  const kini = stokPada(ADMIN, null);
  assert.strictEqual(Number(barisSku(kini, 'UJ-KESET').display), kesetS1 - 2);
  assert.strictEqual(Number(barisSku(kini, 'UJ-KESET').gudang), T.getProduct('UJ-KESET').warehouse_stock);
  assert.deepStrictEqual([barisSku(kini, 'UJ-KURSI').satuan_masuk, barisSku(kini, 'UJ-KURSI').isi], ['Coly', 6]);
  assert.deepStrictEqual([barisSku(kini, 'UJ-KESET').satuan_masuk, barisSku(kini, 'UJ-KESET').isi], ['Biji', 1]);
  const sebelumRiwayat = stokPada(ADMIN, '2000-01-01T00:00:00Z');
  assert.deepStrictEqual([sebelumRiwayat.per_waktu, sebelumRiwayat.baris.length, !!sebelumRiwayat.paling_awal], [null, 0, true]);
  assert.strictEqual(sebagai(PMLG, "select count(*) from stok_toko_riwayat where kode_toko = 'TRP'"), '0');
  assert.strictEqual(stokPada(PMLG, null).baris.length, 0);
  assert.throws(() => q("set role anon; select public.stok_toko_per('TRP', null)"), /permission denied/);

  // Stok lama sebagai patokan ditolak bila toko sudah membuat SO barang itu sesudahnya
  T.createOpname({ zone: 'floor', notes: 'Opname toko', items: [{ sku: 'UJ-EMBER', counted: T.getProduct('UJ-EMBER').floor_stock + 1 }] });
  tidur(1100);
  await mb.kirim();
  const s1Teks = q(`select to_char('${snap1}'::timestamptz at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS')`);
  const emberS1 = Number(barisSku(lamaS1, 'UJ-EMBER').display);
  assert.throws(() => buatOpk(OWNER, [{ zona: 'floor', stok_per: s1Teks, baris: [{ sku: 'UJ-EMBER', patokan: emberS1, fisik: emberS1 }] }]),
    /Toko sudah membuat stok opname untuk barang ini setelah stok di file: OP-\d{8}-\d{3} \(UJ-EMBER\)/);
  const baruS1 = Number(barisSku(lamaS1, 'UJ-BARU').display);
  const opkLama = buatOpk(OWNER, [{ zona: 'floor', stok_per: s1Teks, baris: [{ sku: 'UJ-BARU', patokan: baruS1, fisik: baruS1 }] }]);
  assert.strictEqual(q(`select to_char(stok_per at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') from opname_kantor where id = ${opkLama[0].id}`), s1Teks);
  sebagai(OWNER, `select public.batal_opname_kantor(${opkLama[0].id}, 'uji selesai')`);

  // Lebih dari 7 hari: waktu snapshot lama dihapus; tiap barang tetap punya satu baris dasar sebelum batas
  q(`update toko_snapshot_waktu set per_waktu = per_waktu - interval '8 days' where kode_toko = 'TRP';
     update stok_toko_riwayat set per_waktu = per_waktu - interval '8 days' where kode_toko = 'TRP'`);
  assert.ok(Number(q("select count(*) from stok_toko_riwayat where kode_toko = 'TRP' and sku = 'UJ-KESET'")) >= 3);
  T.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', reason: 'Uji riwayat', items: [{ sku: 'UJ-KESET', qty: 1 }] });
  tidur(1100);
  await mb.kirim({ force: true });
  assert.strictEqual(q("select count(*) from toko_snapshot_waktu where kode_toko = 'TRP'"), '1');
  assert.strictEqual(q("select max(n) from (select count(*) n from stok_toko_riwayat where kode_toko = 'TRP' and per_waktu < now() - interval '7 days' group by sku) x"), '1');
  const setelahBersih = stokPada(ADMIN, null);
  for (const sku of ['UJ-KESET', 'UJ-KURSI', 'UJ-EMBER']) {
    assert.deepStrictEqual([Number(barisSku(setelahBersih, sku).display), Number(barisSku(setelahBersih, sku).gudang)],
      [T.getProduct(sku).floor_stock, T.getProduct(sku).warehouse_stock], sku);
  }
  ok('riwayat stok 7 hari: hanya barang yang berubah dicatat, stok per jam dipilih (Coly & isi), sebelum riwayat kosong, hak akses, SO toko sesudahnya menolak stok lama, pembersihan > 7 hari');

  // ---------------------------------------------------------------- Pengguna: kata sandi sementara, wajib ganti
  const BARU = '00000000-0000-0000-0000-00000000000f';
  q(`insert into auth.users (id, email) values ('${BARU}', 'baru@uji.local')`);
  sebagai(OWNER, "select public.atur_pengguna('baru@uji.local', 'Gudang Baru', 'gudang', null, true)");
  assert.strictEqual(JSON.parse(sebagai(BARU, 'select public.saya()')).wajib_ganti_sandi, false);
  assert.throws(() => sebagai(ADMIN, "select public.wajibkan_ganti_sandi('baru@uji.local')"), /Hanya owner/);
  assert.throws(() => sebagai(OWNER, "select public.wajibkan_ganti_sandi('tidak@ada.local')"), /tidak ditemukan/);
  sebagai(OWNER, "select public.wajibkan_ganti_sandi('BARU@uji.local')");
  assert.strictEqual(JSON.parse(sebagai(BARU, 'select public.saya()')).wajib_ganti_sandi, true);
  assert.strictEqual(sebagai(OWNER, "select wajib_ganti_sandi from public.daftar_pengguna() where email = 'baru@uji.local'"), 't');
  assert.strictEqual(sebagai(ADMIN, 'select count(*) from public.daftar_pengguna()'), '0'); // hanya owner
  sebagai(BARU, 'select public.selesai_ganti_sandi()');
  assert.strictEqual(JSON.parse(sebagai(BARU, 'select public.saya()')).wajib_ganti_sandi, false);
  q(`update auth.users set email = 'owner@uji.local' where id = '${OWNER}'`);
  assert.throws(() => sebagai(OWNER, "select public.wajibkan_ganti_sandi('owner@uji.local')"), /akun sendiri/);
  assert.throws(() => q("set role anon; select public.selesai_ganti_sandi()"), /permission denied/);
  ok('pengguna: wajib ganti sandi hanya diatur owner (bukan untuk diri sendiri), tampil di saya() & daftar, selesai oleh pengguna sendiri');

  // Hapus pengguna: riwayat sebagai pelaku (FK non-cascade ke pengguna) dihitung; percakapan asisten tidak
  const riwayat = (email) => JSON.parse(sebagai(OWNER, `select public.riwayat_pengguna('${email}')`) || 'null');
  assert.strictEqual(riwayat('baru@uji.local').total, 0);
  assert.strictEqual(riwayat('tidak@ada.local'), null);
  const rOwner = riwayat('OWNER@uji.local');
  assert.ok(rOwner.total > 0, JSON.stringify(rOwner));
  assert.ok(rOwner.rincian.some((x) => x.kolom === 'direview_oleh' && x.n > 0), JSON.stringify(rOwner)); // menyetujui SO
  assert.ok(rOwner.rincian.every((x) => !/asisten/.test(x.tabel)));
  assert.throws(() => sebagai(ADMIN, "select public.riwayat_pengguna('baru@uji.local')"), /Hanya owner/);
  assert.throws(() => q("set role anon; select public.riwayat_pengguna('baru@uji.local')"), /permission denied/);
  ok('pengguna: riwayat_pengguna menghitung riwayat pelaku (mis. penyetuju SO) sebelum hapus, hanya owner');

  // ---------------------------------------------------------------- Laporan Mutasi Item
  await mb.kirim({ force: true });
  const mutasiItem = (uid, dari, sampai, zona) =>
    JSON.parse(sebagai(uid, `select public.laporan_mutasi_item('TRP', '${dari}', '${sampai}', ${zona ? `'${zona}'` : 'null'})`));
  const KOLOM_ZONA = { floor: 'floor_stock', warehouse: 'warehouse_stock', damaged: 'damaged_stock', shopee: 'shopee_stock' };
  const awalImport = { 'UJ-KESET': 5, 'UJ-KURSI': 2, 'UJ-EMBER': 4, 'UJ-BARU': 0 }; // Stok_Awal_Toko saat import (Display Toko)
  const angkaMutasi = (r, sku) => {
    const b = r.baris.find((x) => x.kode === sku) || { awal: 0, masuk: 0, penjualan: 0, keluar: 0, akhir: 0 };
    return { awal: Number(b.awal), masuk: Number(b.masuk), penjualan: Number(b.penjualan), keluar: Number(b.keluar), akhir: Number(b.akhir) };
  };
  // Sejak awal riwayat: Awal = stok import, Akhir = stok Trizone (semua alur di atas: penerimaan, jual, batal nota,
  // mutasi, opname toko & kantor, pesanan, batal mutasi / penerimaan)
  for (const zona of [null, 'floor', 'warehouse', 'damaged', 'shopee']) {
    const r = mutasiItem(ADMIN, '2000-01-01', '2100-12-31', zona);
    for (const sku of Object.keys(awalImport)) {
      const p = T.getProduct(sku);
      const akhir = zona ? p[KOLOM_ZONA[zona]] : Object.values(KOLOM_ZONA).reduce((a, k) => a + p[k], 0);
      const awal = !zona || zona === 'floor' ? awalImport[sku] : 0;
      const m = angkaMutasi(r, sku);
      assert.deepStrictEqual([m.awal, m.akhir], [awal, akhir], `${sku} ${zona || 'semua zona'}`);
      assert.strictEqual(m.awal + m.masuk - m.penjualan - m.keluar, m.akhir);
      // Penjualan = jual di kasir dikurangi pembatalan (+ Shopee terjual); hanya di Display Toko / Shopee
      const jualKasir = Number(q(`select coalesce(sum(qty), 0) from penjualan where kode_toko = 'TRP' and sku = '${sku}'`));
      const jualShopee = Number(q(`select coalesce(sum(b.qty), 0) from mutasi_toko m join mutasi_toko_baris b using (kode_toko, no_dok)
                                   where m.kode_toko = 'TRP' and b.sku = '${sku}' and m.ke = 'shopee_sold' and m.dibatalkan_at is null`));
      const jualHarap = !zona ? jualKasir + jualShopee : zona === 'floor' ? jualKasir : zona === 'shopee' ? jualShopee : 0;
      assert.strictEqual(m.penjualan, jualHarap, `penjualan ${sku} ${zona || 'semua zona'}`);
    }
  }
  // Mutasi antar zona: tidak dihitung di semua zona, tercatat keluar / masuk di zona masing-masing
  const hariDb = q('select mb.tgl_wib(now())');
  const kemarinDb = q("select mb.tgl_wib(now()) - 1");
  const sebelumSemua = angkaMutasi(mutasiItem(ADMIN, kemarinDb, hariDb, null), 'UJ-KESET');
  const sebelumFloor = angkaMutasi(mutasiItem(ADMIN, kemarinDb, hariDb, 'floor'), 'UJ-KESET');
  const sebelumGudang = angkaMutasi(mutasiItem(ADMIN, kemarinDb, hariDb, 'warehouse'), 'UJ-KESET');
  T.createTransferDoc({ from_zone: 'floor', to_zone: 'warehouse', reason: 'Uji laporan', items: [{ sku: 'UJ-KESET', qty: 1 }] });
  tidur(1100);
  await mb.kirim({ force: true });
  const sesudahSemua = angkaMutasi(mutasiItem(ADMIN, kemarinDb, hariDb, null), 'UJ-KESET');
  assert.deepStrictEqual([sesudahSemua.masuk, sesudahSemua.penjualan, sesudahSemua.keluar, sesudahSemua.akhir],
    [sebelumSemua.masuk, sebelumSemua.penjualan, sebelumSemua.keluar, sebelumSemua.akhir]);
  assert.strictEqual(angkaMutasi(mutasiItem(ADMIN, kemarinDb, hariDb, 'floor'), 'UJ-KESET').keluar, sebelumFloor.keluar + 1);
  assert.strictEqual(angkaMutasi(mutasiItem(ADMIN, kemarinDb, hariDb, 'warehouse'), 'UJ-KESET').masuk, sebelumGudang.masuk + 1);
  // Periode lampau (sebelum ada gerak): Awal = Akhir, tanpa masuk / keluar
  const lampau = angkaMutasi(mutasiItem(ADMIN, '2001-01-01', '2001-01-31', null), 'UJ-KESET');
  assert.deepStrictEqual([lampau.awal, lampau.masuk, lampau.penjualan, lampau.keluar, lampau.akhir], [5, 0, 0, 0, 5]);
  assert.throws(() => mutasiItem(PMLG, '2000-01-01', '2100-12-31', null), /Akses ditolak/); // toko lain
  assert.strictEqual(mutasiItem(PTRP, '2000-01-01', '2100-12-31', null).baris.length > 0, true);
  assert.throws(() => mutasiItem(ADMIN, '2026-11-10', '2026-11-01', null), /Periode tidak valid/);
  assert.throws(() => mutasiItem(ADMIN, '2026-11-01', '2026-11-10', 'kasir'), /tidak dikenal/);
  assert.throws(() => q("set role anon; select public.laporan_mutasi_item('TRP', '2026-11-01', '2026-11-10', null)"), /permission denied/);
  ok('laporan mutasi item: Awal = stok import & Akhir = stok Trizone per zona dan semua zona, penjualan (kasir − batal + Shopee) terpisah dari barang keluar, mutasi antar zona tidak dihitung di semua zona, hak akses');

  // ---------------------------------------------------------------- Laporan Penerimaan Barang
  const lapTerima = (uid, dari, sampai, toko, status, kat) => JSON.parse(sebagai(uid,
    `select public.laporan_penerimaan('${dari}', '${sampai}', ${toko ? `'${toko}'` : 'null'}, ${status ? `'${status}'` : 'null'}, ${kat ? `'${kat}'` : 'null'})`)).baris;
  const PERIODE = ['2000-01-01', '2100-12-31'];
  const sah = lapTerima(ADMIN, ...PERIODE, 'TRP');
  const harapSah = q("select count(*) || '|' || coalesce(sum(b.qty), 0) from penerimaan_toko h join penerimaan_toko_baris b using (kode_toko, no_sj) where h.kode_toko = 'TRP' and h.dibatalkan_at is null");
  assert.strictEqual(`${sah.length}|${sah.reduce((a, r) => a + Number(r.qty), 0).toFixed(3)}`, harapSah.replace(/\|(\d+)$/, '|$1.000'));
  assert.ok(sah.length > 0 && sah.every((r) => !r.dibatalkan_at && r.kode_toko === 'TRP' && r.no_sj && r.sku && r.tanggal && Number(r.isi) >= 1));
  const batalP = lapTerima(ADMIN, ...PERIODE, 'TRP', 'batal');
  assert.ok(batalP.length > 0 && batalP.every((r) => r.dibatalkan_at), 'penerimaan yang dibatalkan hanya di status batal');
  assert.strictEqual(lapTerima(ADMIN, ...PERIODE, 'TRP', 'semua').length, sah.length + batalP.length);
  assert.ok(!sah.some((r) => batalP.some((x) => x.no_sj === r.no_sj)));
  // Periode mengikuti tanggal terima; di luar periode kosong
  assert.strictEqual(lapTerima(ADMIN, '2000-01-01', '2000-01-31', 'TRP').length, 0);
  const hariTerima = sah[0].tanggal;
  assert.ok(lapTerima(ADMIN, hariTerima, hariTerima, 'TRP').every((r) => r.tanggal === hariTerima));
  // Kategori (tanpa beda huruf besar/kecil)
  const katP = sah.find((r) => r.kategori);
  if (katP) assert.ok(lapTerima(ADMIN, ...PERIODE, 'TRP', null, katP.kategori.toLowerCase()).every((r) => r.kategori === katP.kategori));
  assert.strictEqual(lapTerima(ADMIN, ...PERIODE, 'TRP', null, 'TIDAK-ADA').length, 0);
  // Pemilik toko: hanya tokonya; anon ditolak; parameter salah ditolak
  assert.ok(lapTerima(PTRP, ...PERIODE, null).every((r) => r.kode_toko === 'TRP'));
  assert.strictEqual(lapTerima(PTRP, ...PERIODE, 'KRP').length, 0);
  assert.throws(() => lapTerima(ADMIN, '2026-11-10', '2026-11-01'), /Periode tidak valid/);
  assert.throws(() => lapTerima(ADMIN, ...PERIODE, null, 'aneh'), /Status tidak dikenal/);
  assert.throws(() => q("set role anon; select public.laporan_penerimaan('2026-11-01', '2026-11-10')"), /permission denied/);
  ok('laporan penerimaan barang: rincian per barang = penerimaan Trizone, dibatalkan terpisah, periode tanggal terima, kategori, pemilik toko hanya tokonya, hak akses');

  // ---------------------------------------------------------------- Laporan Penjualan per Toko per Item
  const jualTokoItem = (uid, dari, sampai, kat) =>
    JSON.parse(sebagai(uid, `select public.laporan_penjualan_toko_item('${dari}', '${sampai}', ${kat ? `'${kat}'` : 'null'})`));
  const pti = jualTokoItem(ADMIN, '2000-01-01', '2100-12-31', null);
  assert.deepStrictEqual(pti.toko.map((x) => x.kode), ['KRP', 'MNK', 'SDA', 'TRP', 'MLG', 'SPJ', 'BKS', 'DPK', 'CLD', 'PAM']);
  assert.ok(pti.baris.length > 0);
  for (const b of pti.baris) {
    for (const kode of ['KRP', 'TRP']) {
      const harap = Number(q(`select coalesce(sum(qty), 0) from penjualan where kode_toko = '${kode}' and sku = '${b.sku}'`))
        + Number(q(`select coalesce(sum(b.qty), 0) from mutasi_toko m join mutasi_toko_baris b using (kode_toko, no_dok)
                    where m.kode_toko = '${kode}' and b.sku = '${b.sku}' and m.ke = 'shopee_sold' and m.dibatalkan_at is null`));
      assert.strictEqual(Number(b.toko[kode] || 0), harap, `${b.sku} ${kode}`);
    }
    assert.strictEqual(Number(b.total), Object.values(b.toko).reduce((a, v) => a + Number(v), 0), `total ${b.sku}`);
  }
  for (let i = 1; i < pti.baris.length; i++) assert.ok(Number(pti.baris[i - 1].total) >= Number(pti.baris[i].total), 'urut dari yang paling laku');
  // Periode di luar penjualan → kosong; filter kategori (huruf besar/kecil sama)
  assert.strictEqual(jualTokoItem(ADMIN, '2000-01-01', '2000-01-31', null).baris.length, 0);
  const katUji = pti.baris.find((b) => b.kategori).kategori;
  const ptiKat = jualTokoItem(ADMIN, '2000-01-01', '2100-12-31', katUji.toLowerCase());
  assert.deepStrictEqual(ptiKat.baris.map((b) => b.sku), pti.baris.filter((b) => (b.kategori || '').toUpperCase() === katUji.toUpperCase()).map((b) => b.sku));
  assert.strictEqual(jualTokoItem(ADMIN, '2000-01-01', '2100-12-31', 'TIDAK-ADA').baris.length, 0);
  // Stok bisa dijual per toko (Display + Gudang Utama + Gudang Shopee) & waktu stok
  for (const b of pti.baris) {
    for (const kode of ['KRP', 'TRP']) {
      const s = q(`select display + gudang + shopee from stok_toko where kode_toko = '${kode}' and sku = '${b.sku}'`);
      assert.strictEqual(b.stok[kode] === undefined ? '' : String(Number(b.stok[kode])), s === '' ? '' : String(Number(s)), `stok ${b.sku} ${kode}`);
    }
  }
  assert.ok(pti.toko.find((x) => x.kode === 'TRP').stok_per);
  assert.strictEqual(pti.toko.find((x) => x.kode === 'MNK').stok_per, null);
  // Pemilik toko: hanya tokonya
  const ptiP = jualTokoItem(PTRP, '2000-01-01', '2100-12-31', null);
  assert.deepStrictEqual(ptiP.toko.map((x) => x.kode), ['TRP']);
  assert.ok(ptiP.baris.every((b) => Object.keys(b.toko).every((k) => k === 'TRP')));
  assert.throws(() => jualTokoItem(ADMIN, '2026-11-10', '2026-11-01', null), /Periode tidak valid/);
  assert.throws(() => q("set role anon; select public.laporan_penjualan_toko_item('2026-11-01', '2026-11-10', null)"), /permission denied/);
  // Urutan toko juga dipakai daftar toko
  assert.deepStrictEqual(JSON.parse(sebagai(ADMIN, 'select json_agg(kode) from public.status_koneksi_toko()')).slice(0, 4), ['KRP', 'MNK', 'SDA', 'TRP']);
  ok('laporan penjualan per toko per item: terjual = kasir − batal + Shopee per toko, total, urutan toko, filter kategori, pemilik toko hanya tokonya, hak akses');

  // ---------------------------------------------------------------- Retur barang ke supplier vs Retur Penjualan Accurate
  const AR = require('../web/lib/accurate.js');
  // File tiruan "Rincian Retur Penjualan" (tata letak sama dengan ekspor Accurate; kepala tabel berulang di halaman 2)
  const fileRetur = (dari, sampai, baris) => {
    const W = 19;
    const r = (isi) => { const x = new Array(W).fill(''); for (const [i, v] of Object.entries(isi)) x[i] = v; return x; };
    const kepalaTabel = r({ 1: 'Nomor #', 3: 'Kode #', 5: 'Nama Barang', 7: 'Kuantitas', 9: '@Harga', 11: 'Total Harga', 13: 'Pelanggan', 15: 'Keterangan Retur Penjualan' });
    const isi = baris.map(([no, kode, qty, pel, ket]) => r({ 1: no, 3: kode, 5: `Barang ${kode}`, 7: qty, 9: 1000, 11: qty * 1000, 13: pel, 15: ket || 'BS' }));
    const aoa = [r({ 1: 'PT CONTOH KANTOR' }), r({ 1: 'Rincian Retur Penjualan' }), r({ 1: `Dari ${dari} s/d ${sampai}` }), r({ 1: 'Cabang : [Semua Cabang]' }),
      kepalaTabel, ...isi.slice(0, 2), r({}), r({ 1: 'ACCURATE Accounting System Report' }), r({ 1: 'Halaman 1', 2: ' dari 2' }), kepalaTabel, ...isi.slice(2),
      r({}), r({ 1: 'ACCURATE Accounting System Report' }), r({}), r({ 1: 'Tercetak pada 24 November 2026 - 13:08' }), r({ 1: 'Halaman 2', 2: ' dari 2' })];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Rincian Retur Penjualan');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  };
  const tglId = (iso) => { const [y, m, d] = iso.split('-'); return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'][Number(m) - 1]} ${y}`; };
  const awalRetur = q('select mb.tgl_wib(now()) - 10');
  const akhirRetur = q('select mb.tgl_wib(now())');

  // Toko: BS diisi lewat opname, lalu 3 retur ke supplier (yang ketiga dibatalkan)
  T.createOpname({ zone: 'damaged', notes: 'Hitung BS', items: [{ sku: 'UJ-KESET', counted: 10 }, { sku: 'UJ-EMBER', counted: 5 }] });
  // Trizone 1.23.16+: retur lewat menu Retur Barang (dokumen RB-…, tetap mutasi ke 'supplier' di mother base)
  T.createReturnDoc({ from_zone: 'damaged', reason: 'Retur BS 1', items: [{ sku: 'UJ-KESET', qty: 2 }, { sku: 'UJ-EMBER', qty: 2 }] });
  tidur(1100);
  T.createReturnDoc({ from_zone: 'damaged', reason: 'Retur BS 2', items: [{ sku: 'UJ-KESET', qty: 1 }] });
  tidur(1100);
  T.createReturnDoc({ from_zone: 'damaged', reason: 'Retur BS salah', items: [{ sku: 'UJ-KESET', qty: 1 }] });
  const docRt = (alasan) => T.listTransferDocs({ returns: true }).find((d) => d.reason === alasan);
  T.cancelTransferDoc({ id: docRt('Retur BS salah').id, reason: 'Salah catat', requested_by: 'Dewi', approver_pin: '246810' });
  await mb.kirim({ force: true });

  const retur1 = AR.bacaFileRetur(fileRetur(tglId(awalRetur), tglId(akhirRetur), [
    ['SRT.UJI.0001', 'UJ-KESET', 2, 'Tropodo'], ['SRT.UJI.0002', 'UJ-KURSI', 1, 'Tropodo Special'],
    ['SRT.UJI.0001', 'UJ-EMBER', 1, 'Tropodo'], ['SRT.UJI.0002', 'TIDAK-ADA', 3, 'Tropodo Special'], ['SRT.UJI.0003', 'UJ-KESET', 1, 'Pelanggan Baru Uji'],
  ]));
  assert.deepStrictEqual([retur1.dari, retur1.sampai, retur1.dokumen.length, retur1.baris, retur1.masalah], [awalRetur, akhirRetur, 3, 5, []]);
  assert.strictEqual(retur1.perusahaan, 'PT CONTOH KANTOR');
  assert.deepStrictEqual(AR.bacaFileRetur(fileAccurate()).masalah.slice(0, 1), ['Bukan laporan "Rincian Retur Penjualan" Accurate.']);
  const imporRetur = (uid, h) => JSON.parse(sebagai(uid, `select public.import_retur_accurate(${lit(AR.payloadRetur(h, 'retur.xlsx'))})`));
  assert.throws(() => imporRetur(PMLG, retur1), /Hanya pengguna kantor/);
  const hasilImpor = imporRetur(ADMIN, retur1);
  assert.deepStrictEqual([hasilImpor.dokumen_baru, hasilImpor.dokumen_diganti, hasilImpor.baris, hasilImpor.pelanggan_belum_dipetakan, hasilImpor.mulai],
    [3, 0, 5, ['Pelanggan Baru Uji'], awalRetur]);
  const cocokRetur = (uid = ADMIN, toko = null) => JSON.parse(sebagai(uid, `select coalesce(json_agg(r), '[]') from public.laporan_pencocokan_retur(${toko ? `'${toko}'` : 'null'}) r`));
  const ringkasCocok = (rows) => Object.fromEntries(rows.map((r) => [`${r.kode_toko || '-'}:${r.sku}`, [Number(r.qty_toko), Number(r.qty_accurate), r.status]]));
  assert.deepStrictEqual(ringkasCocok(cocokRetur()), {
    '-:UJ-KESET': [0, 1, 'PELANGGAN_BELUM_DIPETAKAN'],
    'TRP:UJ-KESET': [3, 2, 'BELUM_DI_ACCURATE'], // retur yang dibatalkan tidak dihitung
    'TRP:UJ-EMBER': [2, 1, 'BELUM_DI_ACCURATE'],
    'TRP:UJ-KURSI': [0, 1, 'LEBIH_DI_ACCURATE'],
    'TRP:TIDAK-ADA': [0, 3, 'BARANG_TIDAK_DIKENAL'],
  });
  const dokRetur = () => Object.fromEntries(JSON.parse(sebagai(ADMIN, "select coalesce(json_agg(r), '[]') from public.laporan_retur_toko(null, null) r"))
    .map((r) => [r.alasan, [Number(r.qty), Number(r.qty_accurate), r.status]]));
  assert.deepStrictEqual(dokRetur(), { 'Retur BS 1': [4, 3, 'SEBAGIAN'], 'Retur BS 2': [1, 0, 'BELUM'] }); // FIFO: yang lama dulu
  assert.strictEqual(sebagai(ADMIN, "select count(*) from public.laporan_retur_toko('TRP', 'BELUM')"), '1');
  // Status kirim (dicentang toko per dokumen) ikut snapshot retur_dikirim; dibatalkan centang → kembali "masih di toko"
  const kirimRetur = () => Object.fromEntries(JSON.parse(sebagai(ADMIN, "select coalesce(json_agg(r), '[]') from public.laporan_retur_toko(null, null) r"))
    .map((r) => [r.alasan, [!!r.dikirim_at, r.dikirim_oleh]]));
  assert.deepStrictEqual(kirimRetur(), { 'Retur BS 1': [false, null], 'Retur BS 2': [false, null] });
  T.markReturnShipped({ id: docRt('Retur BS 1').id, shipped: true, by: 'Dewi' });
  tidur(1100);
  await mb.kirim();
  assert.deepStrictEqual(kirimRetur(), { 'Retur BS 1': [true, 'Dewi'], 'Retur BS 2': [false, null] });
  assert.deepStrictEqual([sebagai(ADMIN, "select count(*) from public.laporan_retur_toko(null, null, 'TOKO')"), sebagai(ADMIN, "select count(*) from public.laporan_retur_toko(null, null, 'DIKIRIM')")], ['1', '1']);
  assert.strictEqual(q("select mb.terapkan_retur_dikirim('TRP', " + lit(T.mbBatch({ force: true }).snapshot.retur_dikirim) + ')'), '0'); // isi sama → tidak ditulis ulang
  T.markReturnShipped({ id: docRt('Retur BS 1').id, shipped: false, by: 'Dewi', approver_pin: '246810' }); // batal centang perlu PIN Admin / PIN Pembatalan
  tidur(1100);
  await mb.kirim();
  assert.deepStrictEqual(kirimRetur(), { 'Retur BS 1': [false, null], 'Retur BS 2': [false, null] });
  T.markReturnShipped({ id: docRt('Retur BS 2').id, shipped: true, by: 'Dewi' });
  tidur(1100);
  await mb.kirim();
  assert.deepStrictEqual(kirimRetur()['Retur BS 2'], [true, 'Dewi']);

  // Kantor menginput sisanya; impor ulang file yang sama tidak dobel
  const retur2 = AR.bacaFileRetur(fileRetur(tglId(awalRetur), tglId(akhirRetur), [
    ['SRT.UJI.0001', 'UJ-KESET', 2, 'Tropodo'], ['SRT.UJI.0001', 'UJ-EMBER', 1, 'Tropodo'], ['SRT.UJI.0004', 'UJ-KESET', 1, 'Tropodo'],
    ['SRT.UJI.0004', 'UJ-EMBER', 1, 'Tropodo'],
  ]));
  assert.deepStrictEqual([imporRetur(ADMIN, retur2).dokumen_diganti, imporRetur(ADMIN, retur2).dokumen_diganti], [1, 2]);
  const cocok2 = ringkasCocok(cocokRetur(ADMIN, 'TRP'));
  assert.deepStrictEqual([cocok2['TRP:UJ-KESET'], cocok2['TRP:UJ-EMBER']], [[3, 3, 'COCOK'], [2, 2, 'COCOK']]);
  assert.deepStrictEqual(dokRetur(), { 'Retur BS 1': [4, 4, 'SUDAH'], 'Retur BS 2': [1, 1, 'SUDAH'] });
  // Tanggal mulai: retur toko sebelum tanggal itu tidak dihitung
  sebagai(ADMIN, `select public.atur_mulai_pencocokan_retur('${q('select mb.tgl_wib(now()) + 1')}')`);
  assert.deepStrictEqual(dokRetur(), {});
  sebagai(ADMIN, `select public.atur_mulai_pencocokan_retur('${awalRetur}')`);
  assert.throws(() => sebagai(PMLG, `select public.atur_mulai_pencocokan_retur('${awalRetur}')`), /Hanya pengguna kantor/);
  assert.strictEqual(cocokRetur(PMLG).length, 0);
  assert.strictEqual(sebagai(PMLG, 'select count(*) from retur_accurate'), '0');
  assert.throws(() => q("set role anon; select count(*) from public.laporan_pencocokan_retur(null)"), /permission denied/);
  ok('retur barang: retur toko (BS → Supplier) vs Retur Penjualan Accurate per barang (cocok, belum diinput, lebih, barang tak dikenal, pelanggan belum dipetakan), status dokumen FIFO, retur batal tidak dihitung, impor ulang tidak dobel, tanggal mulai, hak akses');

  // ---------------------------------------------------------------- Laporan Retur Barang
  // Retur baru dengan supplier & tag karung (Trizone mengirimnya di kolom alasan), lalu dicentang dikirim
  T.createReturnDoc({ from_zone: 'damaged', supplier_name: 'PT Plastik Jaya', ref_no: 'TAG-07', reason: 'Pecah', items: [{ sku: 'UJ-EMBER', qty: 1 }] });
  T.markReturnShipped({ id: docRt('Pecah').id, shipped: true, by: 'Dewi' });
  tidur(1100);
  await mb.kirim({ force: true });
  const lapRetur = (uid, toko, status, kat) => JSON.parse(sebagai(uid,
    `select public.laporan_retur('2000-01-01', '2100-12-31', ${toko ? `'${toko}'` : 'null'}, ${status ? `'${status}'` : 'null'}, ${kat ? `'${kat}'` : 'null'})`)).baris;
  const rtSah = lapRetur(ADMIN, 'TRP');
  const harapRt = q("select count(*) || '|' || sum(b.qty)::int from mutasi_toko m join mutasi_toko_baris b using (kode_toko, no_dok) where m.kode_toko = 'TRP' and m.ke = 'supplier' and m.dibatalkan_at is null");
  assert.strictEqual(`${rtSah.length}|${rtSah.reduce((a, r) => a + Number(r.qty), 0)}`, harapRt);
  const pecah = rtSah.find((r) => r.alasan === 'Pecah');
  assert.deepStrictEqual([pecah.supplier, pecah.tag, pecah.dari, pecah.dikirim_oleh, Boolean(pecah.dikirim_at), /^RB-/.test(pecah.no_dok)],
    ['PT Plastik Jaya', 'TAG-07', 'damaged', 'Dewi', true, true]);
  assert.ok(rtSah.some((r) => r.alasan === 'Retur BS 1' && r.supplier === null && r.tag === null), 'dokumen tanpa supplier: alasan utuh');
  const rtBatal = lapRetur(ADMIN, 'TRP', 'batal');
  assert.ok(rtBatal.length > 0 && rtBatal.every((r) => r.dibatalkan_at && r.alasan === 'Retur BS salah'));
  assert.strictEqual(lapRetur(ADMIN, 'TRP', 'semua').length, rtSah.length + rtBatal.length);
  assert.ok(lapRetur(PTRP, null).every((r) => r.kode_toko === 'TRP'));
  assert.throws(() => lapRetur(ADMIN, 'TRP', 'aneh'), /Status tidak dikenal/);
  assert.throws(() => q("set role anon; select public.laporan_retur('2026-11-01', '2026-11-10')"), /permission denied/);
  ok('laporan retur barang: retur ke supplier per barang, supplier & tag karung dipisah dari alasan, status kirim, dibatalkan terpisah, pemilik toko hanya tokonya, hak akses');

  // ---------------------------------------------------------------- Staf toko: laporan barang tanpa uang
  const STRP = '00000000-0000-0000-0000-000000000010';
  q(`insert into auth.users (id, email) values ('${STRP}', 'staf.trp@uji.local')`);
  assert.throws(() => sebagai(OWNER, "select public.atur_pengguna('staf.trp@uji.local', 'Staf Tropodo', 'staf_toko', null, true)"), /Kode toko wajib/);
  sebagai(OWNER, "select public.atur_pengguna('staf.trp@uji.local', 'Staf Tropodo', 'staf_toko', 'TRP', true)");
  // Tabel berisi uang tertutup; stok, mutasi, penerimaan tokonya terbuka
  for (const t of ['penjualan', 'shift', 'pembatalan_nota', 'pesanan_toko', 'pesanan_toko_baris', 'transaksi_darurat', 'v_ringkasan_harian']) {
    assert.strictEqual(sebagai(STRP, `select count(*) from ${t}`), '0', t);
  }
  assert.notStrictEqual(sebagai(PTRP, 'select count(*) from penjualan'), '0', 'pemilik toko tetap melihat penjualan');
  for (const t of ['stok_toko', 'mutasi_toko', 'penerimaan_toko']) {
    assert.notStrictEqual(sebagai(STRP, `select count(*) from ${t}`), '0', t);
    assert.strictEqual(sebagai(STRP, `select count(*) from ${t} where kode_toko <> 'TRP'`), '0', t);
  }
  assert.strictEqual(JSON.parse(sebagai(STRP, "select public.laporan_ringkasan('2000-01-01', '2100-12-31')::text") || '[]').length || 0, 0);
  // Mutasi Item: angka sama dengan kantor, Penjualan digabung ke Barang Keluar
  const mKantor = mutasiItem(ADMIN, '2000-01-01', '2100-12-31', null);
  const mStaf = JSON.parse(sebagai(STRP, "select public.laporan_mutasi_item('TRP', '2000-01-01', '2100-12-31', null)"));
  assert.strictEqual(mStaf.tanpa_penjualan, true);
  assert.strictEqual(mKantor.tanpa_penjualan, false);
  assert.ok(mStaf.baris.every((b) => !('penjualan' in b)));
  for (const b of mKantor.baris) {
    const x = mStaf.baris.find((y) => y.kode === b.kode);
    assert.deepStrictEqual([x.awal, x.masuk, x.keluar, x.akhir].map(Number), [b.awal, b.masuk, Number(b.penjualan) + Number(b.keluar), b.akhir].map(Number), b.kode);
  }
  assert.throws(() => sebagai(STRP, "select public.laporan_mutasi_item('KRP', '2000-01-01', '2100-12-31', null)"), /Akses ditolak/);
  // Penerimaan & retur hanya tokonya; stok lambat tetap jalan
  assert.ok(lapTerima(STRP, ...PERIODE, null).length > 0 && lapTerima(STRP, ...PERIODE, null).every((r) => r.kode_toko === 'TRP'));
  assert.strictEqual(lapRetur(STRP, null).length, rtSah.length);
  assert.strictEqual(sebagai(STRP, "select count(*) from public.laporan_stok_lambat(1, null, 1000) where kode_toko <> 'TRP'"), '0');
  assert.strictEqual(sebagai(STRP, 'select count(*) from public.laporan_stok_lambat(1, null, 1000)'), sebagai(ADMIN, "select count(*) from public.laporan_stok_lambat(1, 'TRP', 1000)"));
  assert.strictEqual(JSON.parse(sebagai(STRP, 'select public.saya()')).peran, 'staf_toko');
  ok('staf toko: penjualan / shift / pembatalan / pesanan tertutup (pemilik toko tetap bisa), stok-mutasi-penerimaan-retur tokonya, Mutasi Item tanpa kolom Penjualan (digabung ke Barang Keluar), stok lambat, toko lain ditolak');

  // ---------------------------------------------------------------- Batalkan opname kantor yang sudah diterapkan
  const idOpk = dibuat[0].id;
  const statusOpk = () => q(`select status from opname_kantor where id = ${idOpk}`);
  assert.strictEqual(statusOpk(), 'diterapkan');
  assert.throws(() => sebagai(PTRP, `select public.batal_opname_kantor(${idOpk}, 'salah hitung')`), /hanya owner dan admin kantor/);
  assert.throws(() => sebagai(STRP, `select public.batal_opname_kantor(${idOpk}, 'salah hitung')`), /hanya owner dan admin kantor/);
  sebagai(OWNER, `select public.batal_opname_kantor(${idOpk}, 'Hitungan salah rak')`);
  assert.strictEqual(statusOpk(), 'minta_batal');
  assert.throws(() => sebagai(OWNER, `select public.batal_opname_kantor(${idOpk}, 'Hitungan salah rak')`), /menunggu toko/);
  assert.deepStrictEqual(cek({ kode_toko: 'TRP', kunci }).opname_batal.map((x) => [x.id, x.no_dok]), [[idOpk, dibuat[0].no_dok]]);
  assert.strictEqual(cek({ kode_toko: 'TRP', kunci }).opname.length, 0);
  // Urungkan selama toko belum memproses, lalu minta lagi
  sebagai(ADMIN, `select public.urungkan_batal_opname_kantor(${idOpk})`);
  assert.strictEqual(statusOpk(), 'diterapkan');
  assert.throws(() => sebagai(ADMIN, `select public.urungkan_batal_opname_kantor(${idOpk})`), /belum diproses toko/);
  sebagai(ADMIN, `select public.batal_opname_kantor(${idOpk}, 'Hitungan salah rak')`);
  // Selama menunggu, opname kantor baru untuk barang yang sama ditahan
  const perBaru = q("select to_char(max(per_waktu) at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') from stok_toko where kode_toko = 'TRP'");
  assert.throws(() => buatOpk(OWNER, [{ zona: 'floor', stok_per: perBaru, baris: [{ sku: 'UJ-KESET', patokan: 1, fisik: 1 }] }]), /masih menunggu toko/);
  // Toko memproses: selisih (−3 Keset) dibalik, dilaporkan, stok dikirim
  const kesetSebelumBatal = T.getProduct('UJ-KESET').floor_stock;
  tidur(1100);
  jawab = await mb.cekPermintaan();
  assert.strictEqual(jawab.opnameBatal.length, 1, JSON.stringify(jawab));
  assert.strictEqual(T.getProduct('UJ-KESET').floor_stock, kesetSebelumBatal + 3);
  const btl = q(`select o.status || '|' || o.no_balik_toko || '|' || r.status || '|' || r.catatan || '|' || (r.direview_oleh = '${ADMIN}') || '|' || (o.dibatalkan_at is not null)
                 from opname_kantor o join stok_opname_review r on r.kode_toko = o.kode_toko and r.no_op = o.no_balik_toko where o.id = ${idOpk}`).split('|');
  assert.deepStrictEqual([btl[0], btl[2], btl[3], btl[4], btl[5]], ['dibatalkan', 'DISETUJUI', `Pembatalan opname dari kantor ${dibuat[0].no_dok}`, 'true', 'true']);
  assert.match(btl[1], /^OP-/);
  assert.strictEqual(cek({ kode_toko: 'TRP', kunci }).opname_batal.length, 0);
  assert.deepStrictEqual(sebagai(ADMIN, `select status || '|' || batal_alasan || '|' || no_balik_toko || '|' || (dibatalkan_at is not null) from public.laporan_opname_kantor() where id = ${idOpk}`).split('|'),
    ['dibatalkan', 'Hitungan salah rak', btl[1], 'true']);
  // Stok seharusnya mother base tetap sama dengan stok Trizone
  const harusKeset = q("select stok_seharusnya from v_stok_seharusnya where kode_toko = 'TRP' and sku = 'UJ-KESET' and zona = 'floor'");
  assert.strictEqual(Number(harusKeset), T.getProduct('UJ-KESET').floor_stock);
  // Laporan ulang (mis. jaringan putus) tidak dobel; anon tanpa kunci ditolak
  jawab = await mb.cekPermintaan();
  assert.strictEqual(T.getProduct('UJ-KESET').floor_stock, kesetSebelumBatal + 3);
  assert.throws(() => q(`set role anon; select public.opname_dibatalkan(${lit({ kode_toko: 'TRP', kunci: 'salah', hasil: [{ id: idOpk }] })})`), /kunci toko salah/);
  assert.throws(() => sebagai(ADMIN, `select public.opname_dibatalkan(${lit({ kode_toko: 'TRP', kunci, hasil: [] })})`), /permission denied/);
  ok('batal opname kantor yang sudah diterapkan: hanya owner & admin, menunggu toko (bisa diurungkan), toko membalik selisih, review OP pembalik otomatis, stok seharusnya = Trizone, tidak dobel, hak akses');

  // ---------------------------------------------------------------- Harga per toko (satu harga untuk satu kategori)
  const KAT = q("select upper(btrim(kategori)) from produk where sku = 'UJ-KESET'");
  const skuLain = q(`select sku from produk where barcode is not null and harga_jual_konsumen is not null and upper(btrim(coalesce(kategori, ''))) <> '${KAT}' order by sku limit 1`);
  assert.ok(KAT && skuLain && T.getProduct(skuLain), `${KAT} / ${skuLain}`);
  const masterHarga = (sku) => Number(q(`select harga_jual_konsumen from produk where sku = '${sku}'`));
  const skuKat = q(`select string_agg(sku, ',' order by sku) from produk where barcode is not null and harga_jual_konsumen is not null and upper(btrim(kategori)) = '${KAT}'`).split(',');
  const kunciMlg = q(`select public.buat_kunci_toko('MLG')`);
  const ambilMs = (kode, k, sejak = null) => JSON.parse(q(`set role anon; select public.ambil_master(${lit({ kode_toko: kode, kunci: k, sejak })})`));
  const aturHt = (uid, baris) => sebagai(uid, `select public.atur_harga_kategori_toko(${lit(baris)})`);
  const hargaDi = (r, sku) => Number(r.produk.find((x) => x.sku === sku).unit_price);
  // Hanya owner & admin kantor
  for (const uid of [PURCH, PTRP, STRP]) assert.throws(() => aturHt(uid, [{ kode_toko: 'TRP', kategori: KAT, harga: 5000 }]), /hanya owner dan admin kantor/);
  assert.throws(() => q(`set role anon; select public.atur_harga_kategori_toko(${lit([])})`), /permission denied/);
  for (const [b, pesan] of [[{ kode_toko: 'TRP', kategori: KAT, harga: -1 }, /tidak minus/], [{ kode_toko: 'TRP', kategori: KAT, harga: 4999.5 }, /bilangan bulat/],
    [{ kode_toko: 'TRP', kategori: KAT, harga: 'lima ribu' }, /tidak terbaca/], [{ kode_toko: 'XXX', kategori: KAT, harga: 5000 }, /tidak ditemukan/],
    [{ kode_toko: 'TRP', kategori: ' ', harga: 5000 }, /Kategori wajib/]]) assert.throws(() => aturHt(ADMIN, [b]), pesan, JSON.stringify(b));
  // Atur TRP: kategori ini 5.000 (huruf kecil & spasi dirapikan); simpan ulang tanpa beda = 0 perubahan
  await mb.ambilMaster(); // toko sudah sinkron sebelum aturan dibuat
  const sebelumAtur = ambilMs('TRP', kunci).server_at;
  assert.strictEqual(aturHt(ADMIN, [{ kode_toko: 'trp', kategori: ` ${KAT.toLowerCase()} `, harga: '5000' }]), '1');
  assert.strictEqual(aturHt(OWNER, [{ kode_toko: 'TRP', kategori: KAT, harga: 5000 }]), '0');
  assert.deepStrictEqual(q("select kode_toko || '|' || kategori || '|' || harga || '|' || diubah_oleh_nama from harga_kategori_toko").split('|'), ['TRP', KAT, '5000.00', 'Admin']);
  assert.strictEqual(sebagai(PTRP, 'select count(*) from harga_kategori_toko'), '0'); // pemilik toko tidak melihat aturan
  // ambil_master: toko itu 5.000 untuk kategori ini, kategori skuLain & toko skuLain tetap harga master
  const penuhTrp = ambilMs('TRP', kunci);
  assert.ok(skuKat.every((s) => hargaDi(penuhTrp, s) === 5000), 'semua barang kategori 5.000');
  assert.strictEqual(hargaDi(penuhTrp, skuLain), masterHarga(skuLain));
  assert.strictEqual(hargaDi(ambilMs('MLG', kunciMlg), 'UJ-KESET'), masterHarga('UJ-KESET'));
  // Toko yang sudah sinkron: barang kategori itu dikirim ulang (karena aturannya berubah), barang lain tidak
  assert.deepStrictEqual(ambilMs('TRP', kunci, sebelumAtur).produk.map((x) => x.sku).sort(), [...skuKat].sort());
  assert.strictEqual(ambilMs('MLG', kunciMlg, sebelumAtur).produk.length, 0);
  const hrgLain = T.getProduct(skuLain).unit_price;
  const mH = await mb.ambilMaster();
  assert.strictEqual(mH.jumlah, skuKat.length);
  assert.strictEqual(T.getProduct('UJ-KESET').unit_price, 5000);
  assert.strictEqual(T.getProduct(skuLain).unit_price, hrgLain);
  assert.strictEqual((await mb.ambilMaster()).jumlah, 0); // tidak dikirim ulang lagi
  // Ubah harga master barang ini: toko itu tetap 5.000
  q(`update produk set harga_jual_konsumen = harga_jual_konsumen + 500 where sku = 'UJ-KESET'`);
  assert.strictEqual(hargaDi(ambilMs('TRP', kunci), 'UJ-KESET'), 5000);
  assert.strictEqual(hargaDi(ambilMs('MLG', kunciMlg), 'UJ-KESET'), masterHarga('UJ-KESET'));
  await mb.ambilMaster();
  assert.strictEqual(T.getProduct('UJ-KESET').unit_price, 5000);
  // Dikosongkan = kembali ke harga master, ikut terkirim ulang ke toko
  assert.strictEqual(aturHt(OWNER, [{ kode_toko: 'TRP', kategori: KAT, harga: '' }]), '1');
  assert.strictEqual(q(`select count(*) from harga_kategori_toko where harga is null`), '1');
  const mKembali = await mb.ambilMaster();
  assert.strictEqual(mKembali.jumlah, skuKat.length);
  assert.strictEqual(T.getProduct('UJ-KESET').unit_price, masterHarga('UJ-KESET'));
  ok('harga per toko: satu harga untuk satu kategori di toko itu (toko & kategori lain tetap harga master), dikirim ulang ke toko yang sudah sinkron hanya saat aturan berubah, dikosongkan = harga master, hanya owner & admin kantor, isian salah ditolak');

  // ---------------------------------------------------------------- Keuangan: jurnal otomatis, saldo awal, jurnal manual, neraca
  const mulaiKu = q(`select least(min(p.tanggal), (select min(mb.tgl_wib(dibuat_at)) from pesanan_toko where kode_toko = 'TRP')) from penjualan p where p.kode_toko = 'TRP'`);
  const hariKu = q('select mb.tgl_wib(now()) + 1');
  const PEMILIK_MLG = '00000000-0000-0000-0000-00000000000a';
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_neraca('TRP', '${hariKu}')`), /belum aktif/);
  q(`insert into keuangan_toko (kode_toko, tanggal_mulai) values ('TRP', '${mulaiKu}')`);
  const ku = (uid, fn, ...a) => JSON.parse(sebagai(uid, `select public.${fn}(${a.join(', ')})`));
  assert.throws(() => sebagai(PEMILIK_MLG, `select public.keuangan_neraca('TRP', '${hariKu}')`), /owner dan admin kantor/);
  assert.throws(() => sebagai(PEMILIK_MLG, 'select public.keuangan_toko_aktif()'), /owner dan admin kantor/);
  assert.strictEqual(sebagai(PEMILIK_MLG, 'select count(*) from jurnal'), '0'); // RLS tanpa policy
  assert.deepStrictEqual(ku(ADMIN, 'keuangan_toko_aktif').map((t) => [t.kode_toko, t.tanggal_mulai, t.saldo_awal_ada]).sort(), [['PAM', '2026-12-12', false], ['TRP', mulaiKu, false]]);
  // Saldo awal: hanya owner, hanya akun neraca, selisih otomatis ke 3102
  const saBaris = [{ akun: '1101', debit: 500000 }, { akun: '1301', debit: 2000000 }, { akun: '2101', kredit: 1500000 }];
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_simpan_saldo_awal('TRP', ${lit(saBaris)})`), /Hanya owner/);
  assert.throws(() => sebagai(OWNER, `select public.keuangan_simpan_saldo_awal('TRP', ${lit([{ akun: '4101', kredit: 5 }])})`), /akun laba rugi/);
  assert.throws(() => sebagai(OWNER, `select public.keuangan_simpan_saldo_awal('TRP', ${lit([{ akun: '1101', debit: 5, kredit: 5 }])})`), /salah satu/);
  sebagai(OWNER, `select public.keuangan_simpan_saldo_awal('TRP', ${lit([{ akun: '1101', debit: 1 }])})`);
  sebagai(OWNER, `select public.keuangan_simpan_saldo_awal('TRP', ${lit(saBaris)})`); // mengganti yang lama
  assert.strictEqual(q("select count(*) || '|' || count(*) filter (where dibatalkan_at is null) from jurnal where kode_toko = 'TRP' and jenis = 'saldo_awal'"), '2|1');
  const sa = ku(ADMIN, 'keuangan_saldo_awal', "'TRP'");
  assert.deepStrictEqual(sa.baris.map((b) => [b.akun, Number(b.debit), Number(b.kredit)]), [['1101', 500000, 0], ['1301', 2000000, 0], ['2101', 0, 1500000], ['3102', 0, 1000000]]);
  // Jurnal manual (admin boleh), harus seimbang dan tidak sebelum tanggal mulai
  const sewa = [{ akun: '6102', debit: 300000, catatan: 'Sewa Desember' }, { akun: '1101', kredit: 300000 }];
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_buat_jurnal('TRP', '${hariKu}', 'Sewa', ${lit([sewa[0], { akun: '1101', kredit: 1 }])})`), /belum sama/);
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_buat_jurnal('TRP', date '${mulaiKu}' - 1, 'Sewa', ${lit(sewa)})`), /sebelum tanggal mulai/);
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_buat_jurnal('TRP', '${hariKu}', ' ', ${lit(sewa)})`), /Keterangan/);
  sebagai(ADMIN, `select public.keuangan_buat_jurnal('TRP', '${hariKu}', 'Bayar sewa', ${lit(sewa)})`);
  const idSalah = sebagai(ADMIN, `select public.keuangan_buat_jurnal('TRP', '${hariKu}', 'Salah catat', ${lit([{ akun: '6103', debit: 99000 }, { akun: '1101', kredit: 99000 }])})`);
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_batal_jurnal(${idSalah}, 'salah')`), /Hanya owner/);
  assert.throws(() => sebagai(OWNER, `select public.keuangan_batal_jurnal(${idSalah}, '')`), /Alasan/);
  sebagai(OWNER, `select public.keuangan_batal_jurnal(${idSalah}, 'Salah akun')`);
  assert.throws(() => sebagai(OWNER, `select public.keuangan_batal_jurnal(${idSalah}, 'lagi')`), /sudah dibatalkan/);
  // Neraca seimbang; Kas Besar = saldo awal + penjualan tunai − sewa (deposit masuk lalu dipakai / dikembalikan = 0); Uang Muka Pelanggan 0
  const nerKu = ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${hariKu}'`);
  const saldo = Object.fromEntries(nerKu.akun.map((a) => [a.kode, Number(a.saldo)]));
  const tunai = Number(q("select coalesce(sum(subtotal), 0) from penjualan where kode_toko = 'TRP' and mb.kelompok_metode(metode_bayar) = 'TUNAI'"));
  const qris = Number(q("select coalesce(sum(subtotal), 0) from penjualan where kode_toko = 'TRP' and mb.kelompok_metode(metode_bayar) = 'QRIS'"));
  const transfer = Number(q("select coalesce(sum(subtotal), 0) from penjualan where kode_toko = 'TRP' and mb.kelompok_metode(metode_bayar) = 'TRANSFER'"));
  assert.deepStrictEqual([saldo['1101'], saldo['1102'], saldo['1104'], saldo['2201'], saldo['1301'], saldo['3102']], [500000 + tunai - 300000, qris, transfer, 0, 2000000, 1000000]);
  const NK = require('../web/lib/keuangan');
  const susun = NK.susunNeraca(nerKu);
  assert.strictEqual(susun.selisih, 0, JSON.stringify(susun));
  const omzetTrp = Number(q("select sum(omzet) from public.laporan_harian('2000-01-01', '2100-01-01', 'TRP')"));
  assert.strictEqual(Number(nerKu.laba_tahun_ini) + Number(nerKu.laba_tahun_lalu), omzetTrp - 300000);
  // Laba rugi: Penjualan Toko = omzet menu Penjualan (pembatalan nota sudah mengurangi)
  const lrKu = ku(ADMIN, 'keuangan_laba_rugi', "'TRP'", `'${mulaiKu}'`, `'${hariKu}'`);
  const lrS = NK.susunLabaRugi(lrKu);
  assert.deepStrictEqual([lrS.penjualanJurnal, lrS.omzetPenjualan, lrS.cocok, lrS.labaBersih], [omzetTrp, omzetTrp, true, omzetTrp - 300000]);
  // Buku besar Uang Muka Pelanggan: 2 deposit masuk, 1 dipakai, 1 dikembalikan
  const bb = ku(ADMIN, 'keuangan_buku_besar', "'TRP'", "'2201'", `'${mulaiKu}'`, `'${hariKu}'`);
  assert.deepStrictEqual(bb.baris.map((b) => [Number(b.debit), Number(b.kredit)]).sort(), [[0, 10000], [0, 5000], [10000, 0], [5000, 0]].sort());
  assert.ok(bb.baris.some((b) => /dikembalikan/.test(b.keterangan)) && bb.baris.some((b) => /diambil/.test(b.keterangan)));
  // Daftar jurnal: yang dibatalkan ikut tampil dengan tanda batal, debit = kredit per jurnal
  const jrn = ku(ADMIN, 'keuangan_jurnal', "'TRP'", `'${mulaiKu}'`, `'${hariKu}'`);
  assert.ok(jrn.some((j) => j.jurnal_id === Number(idSalah) && j.batal && j.alasan_batal === 'Salah akun'));
  assert.ok(jrn.some((j) => j.sumber === 'penjualan') && jrn.some((j) => j.sumber === 'saldo_awal'));
  for (const j of jrn) assert.strictEqual(j.baris.reduce((s, b) => s + Number(b.debit) - Number(b.kredit), 0), 0, JSON.stringify(j));
  // Pengaturan: transfer ke BCA; tanggal mulai tidak boleh melewati jurnal manual
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_atur_toko('TRP', '${mulaiKu}', '1103')`), /Hanya owner/);
  assert.throws(() => sebagai(OWNER, `select public.keuangan_atur_toko('TRP', date '${hariKu}' + 1, '1103')`), /jurnal manual sebelum/);
  assert.throws(() => sebagai(OWNER, `select public.keuangan_atur_toko('TRP', '${mulaiKu}', '1101')`), /BCA atau Bank BTN/);
  sebagai(OWNER, `select public.keuangan_atur_toko('TRP', '${mulaiKu}', '1103')`);
  const ner2 = Object.fromEntries(ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${hariKu}'`).akun.map((a) => [a.kode, Number(a.saldo)]));
  assert.deepStrictEqual([ner2['1103'], ner2['1104']], [transfer, 0]);
  assert.match(sebagai(ADMIN, 'select public.keuangan_daftar_akun()'), /"kode": "1101"/);
  // Riwayat stok toko yang keuangannya aktif tidak dibersihkan setelah 7 hari
  q(`insert into stok_toko_riwayat (kode_toko, sku, per_waktu, display, gudang, bs, shopee) values
     ('TRP', 'UJ-KESET', now() - interval '40 days', 1, 0, 0, 0), ('TRP', 'UJ-KESET', now() - interval '30 days', 2, 0, 0, 0)`);
  q("select mb.catat_riwayat_stok('TRP', now())");
  assert.strictEqual(q("select count(*) from stok_toko_riwayat where kode_toko = 'TRP' and per_waktu < now() - interval '20 days'"), '2');
  ok('keuangan: hanya owner & admin, jurnal penjualan & deposit otomatis, saldo awal (selisih ke ekuitas), jurnal manual & batal, neraca seimbang, penjualan = menu Penjualan, riwayat stok permanen');

  // ---------------------------------------------------------------- Keuangan Fase 2: mutasi bank BCA & BTN
  sebagai(OWNER, `select public.keuangan_atur_toko('TRP', '${mulaiKu}', '1104')`); // transfer pembeli kembali ke BTN
  const sebelumKu = q(`select date '${mulaiKu}' - 1`);
  const fileBtn = (ubah = (f) => f) => ubah({ bank: 'BTN', nomor: '5801000000001', nama_file: 'estatement_uji.pdf', dari: sebelumKu, sampai: mulaiKu,
    saldo_awal: 1000000, saldo_akhir: 854000, baris: [
      { tanggal: sebelumKu, waktu: '20:00:00', keterangan: 'POST GL SA CA CA SETTLEQRS 405801 1', masuk: 50000, keluar: 0, saldo: 1050000 },
      { tanggal: mulaiKu, waktu: '07:00:00', keterangan: 'POST GL SA CA CA SETTLEQRS 405801 2', masuk: 110000, keluar: 0, saldo: 1160000 },
      { tanggal: mulaiKu, waktu: '08:00:00', keterangan: 'TRANSFER MASUK BUDI', masuk: 200000, keluar: 0, saldo: 1360000 },
      { tanggal: mulaiKu, waktu: '09:00:00', keterangan: 'BIFAST Outgoing SA TRF 000123 PT PEMASOK JAYA', masuk: 0, keluar: 500000, saldo: 860000 },
      { tanggal: mulaiKu, waktu: '09:00:00', keterangan: 'BIFAST Outgoing SA TRF 000123 PT PEMASOK JAYA', masuk: 0, keluar: 2500, saldo: 857500 },
      { tanggal: mulaiKu, waktu: '23:59:59', keterangan: 'Biaya Adm Kartu Atm ADM ATM CARD 0001', masuk: 0, keluar: 7500, saldo: 850000 },
      { tanggal: mulaiKu, waktu: '23:59:59', keterangan: 'Pajak', masuk: 0, keluar: 1000, saldo: 849000 },
      { tanggal: mulaiKu, waktu: '23:59:59', keterangan: 'Bunga Rekening', masuk: 5000, keluar: 0, saldo: 854000 }] });
  const upBank = (uid, akun, file) => JSON.parse(sebagai(uid, `select public.keuangan_bank_upload('TRP', '${akun}', ${lit(file)})`));
  assert.throws(() => upBank(PEMILIK_MLG, '1104', fileBtn()), /owner dan admin kantor/);
  assert.throws(() => upBank(ADMIN, '1103', fileBtn()), /mutasi BTN, bukan Bank BCA/);
  assert.throws(() => upBank(ADMIN, '1104', fileBtn((f) => { f.baris[3].saldo = 860001; return f; })), /Saldo baris 4 tidak cocok/);
  const hasilUp = upBank(ADMIN, '1104', fileBtn());
  assert.deepStrictEqual([hasilUp.jumlah, hasilUp.baru, hasilUp.dilewati, hasilUp.diberi_akun, hasilUp.kasir, hasilUp.belum, hasilUp.sebelum_mulai, hasilUp.nomor_disimpan, hasilUp.peringatan],
    [8, 8, 0, 6, 1, 1, 1, true, null]);
  assert.strictEqual(q("select nomor from bank_rekening where kode_toko = 'TRP' and akun = '1104'"), '5801000000001');
  // Upload ulang: semua dilewati; rekening lain ditolak
  assert.deepStrictEqual(upBank(ADMIN, '1104', fileBtn()), { upload_id: null, jumlah: 8, baru: 0, dilewati: 8 });
  assert.throws(() => upBank(ADMIN, '1104', fileBtn((f) => { f.nomor = '5801000000099'; return f; })), /rekening 5801000000099, bukan rekening Bank BTN toko ini/);
  assert.strictEqual(sebagai(ADMIN, 'select count(*) from bank_mutasi'), '0'); // RLS tanpa policy
  // Akun otomatis dari aturan; biaya BI-FAST Rp 2.500 → biaya bank, transfer ke pemasok belum diberi akun
  const mutasiBtn = (status = 'semua') => ku(ADMIN, 'keuangan_bank_mutasi', "'TRP'", "'1104'", `'${sebelumKu}'`, `'${mulaiKu}'`, `'${status}'`);
  assert.deepStrictEqual(mutasiBtn().map((m) => [m.lawan, m.kasir, m.sebelum_mulai]), [['1102', false, true], ['1102', false, false], [null, true, false], [null, false, false],
    ['6107', false, false], ['6107', false, false], ['4202', false, false], ['4202', false, false]]);
  const idPemasok = mutasiBtn('belum')[0].id;
  // Neraca: BTN = penjualan transfer + mutasi mulai tanggal mulai (kecuali transfer pembeli); 1199 menampung yang belum diberi akun
  const nerB = () => Object.fromEntries(ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${hariKu}'`).akun.map((a) => [a.kode, Number(a.saldo)]));
  let nb = nerB();
  assert.deepStrictEqual([nb['1104'], nb['1199'], nb['1102']], [transfer + 110000 - 500000 - 2500 - 7500 - 1000 + 5000, 500000, qris - 110000]);
  assert.strictEqual(NK.susunNeraca(ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${hariKu}'`)).selisih, 0);
  const lrB = Object.fromEntries(ku(ADMIN, 'keuangan_laba_rugi', "'TRP'", `'${mulaiKu}'`, `'${hariKu}'`).akun.map((a) => [a.kode, Number(a.nilai)]));
  assert.deepStrictEqual([lrB['6107'], lrB['4202']], [10000, 4000]);
  // Jurnal bank: satu jurnal per hari per rekening, seimbang
  const jrB = ku(ADMIN, 'keuangan_jurnal', "'TRP'", `'${mulaiKu}'`, `'${mulaiKu}'`).filter((j) => j.sumber === 'bank');
  assert.deepStrictEqual(jrB.map((j) => j.rujukan), [`BTN-${mulaiKu.replace(/-/g, '')}`]);
  assert.strictEqual(jrB[0].baris.reduce((s, b) => s + Number(b.debit) - Number(b.kredit), 0), 0);
  // Rekonsiliasi: selisih = saldo rekening sebelum mulai (belum ada di saldo awal) + transfer pembeli di mutasi − penjualan transfer di kasir
  // (per tanggal mutasi terakhir; penjualan transfer kasir dihitung sampai tanggal itu)
  const trfMulai = Number(q(`select coalesce(sum(subtotal), 0) from penjualan where kode_toko = 'TRP' and tanggal = '${mulaiKu}' and mb.kelompok_metode(metode_bayar) = 'TRANSFER'`));
  let rk = ku(ADMIN, 'keuangan_bank_ringkas', "'TRP'").rekening.find((r) => r.akun === '1104');
  assert.deepStrictEqual([rk.per, Number(rk.saldo_rekening), Number(rk.saldo_buku), Number(rk.saldo_rekening_awal), Number(rk.saldo_awal_buku), Number(rk.kasir_masuk), Number(rk.transfer_kasir), rk.belum, rk.nomor],
    [mulaiKu, 854000, trfMulai - 396000, 1050000, 0, 200000, trfMulai, 1, '5801000000001']);
  assert.strictEqual(Number(rk.selisih), 1050000 + 200000 - trfMulai);
  // Aturan baru → baris yang belum diberi akun ikut; diubah → ikut berubah; dinonaktifkan → kembali belum
  assert.throws(() => sebagai(PEMILIK_MLG, `select public.keuangan_bank_simpan_aturan(${lit({ kata_kunci: 'PEMASOK', lawan: '2101' })})`), /owner dan admin/);
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_bank_simpan_aturan(${lit({ kata_kunci: 'PEMASOK', lawan: '1199' })})`), /bukan 1199/);
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_bank_simpan_aturan(${lit({ kata_kunci: 'PEMASOK', lawan: 'KASIR' })})`), /hanya untuk uang masuk/);
  const at = JSON.parse(sebagai(ADMIN, `select public.keuangan_bank_simpan_aturan(${lit({ kata_kunci: 'pt pemasok', arah: 'keluar', lawan: '2101' })})`));
  assert.strictEqual(at.diterapkan, 1); // baris biaya Rp 2.500 tetap ke biaya bank (aturan urutan lebih kecil)
  assert.deepStrictEqual(mutasiBtn().filter((m) => /PEMASOK/.test(m.keterangan)).map((m) => [m.lawan, m.aturan]), [['2101', 'pt pemasok'], ['6107', 'BIFAST Outgoing']]);
  sebagai(ADMIN, `select public.keuangan_bank_simpan_aturan(${lit({ id: at.id, kata_kunci: 'pt pemasok', arah: 'keluar', lawan: '6199' })})`);
  assert.strictEqual(mutasiBtn().find((m) => m.id === idPemasok).lawan, '6199');
  sebagai(ADMIN, `select public.keuangan_bank_simpan_aturan(${lit({ id: at.id, kata_kunci: 'pt pemasok', arah: 'keluar', lawan: '6199', aktif: false })})`);
  assert.strictEqual(mutasiBtn().find((m) => m.id === idPemasok).lawan, null);
  assert.ok(ku(ADMIN, 'keuangan_bank_daftar_aturan').some((a) => a.kata_kunci === 'SETTLEQRS' && a.dipakai === 2));
  // Pilih akun sendiri: tidak diubah aturan; rekening itu sendiri / 1199 ditolak; kembali otomatis
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_bank_atur('TRP', array[${idPemasok}]::bigint[], '1104')`), /rekening itu sendiri/);
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_bank_atur('TRP', array[${idPemasok}]::bigint[], '1199')`), /akun yang sebenarnya/);
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_bank_atur('TRP', array[${idPemasok}]::bigint[], 'KASIR')`), /hanya untuk uang masuk/);
  sebagai(ADMIN, `select public.keuangan_bank_atur('TRP', array[${idPemasok}]::bigint[], '2101')`);
  sebagai(ADMIN, "select public.keuangan_bank_terapkan_aturan('TRP')");
  assert.deepStrictEqual((({ lawan, manual }) => [lawan, manual])(mutasiBtn().find((m) => m.id === idPemasok)), ['2101', true]);
  const idTransfer = mutasiBtn('kasir')[0].id;
  sebagai(ADMIN, `select public.keuangan_bank_atur('TRP', array[${idTransfer}]::bigint[], '3101')`); // ternyata kiriman kantor pusat
  nb = nerB();
  assert.deepStrictEqual([nb['1199'], nb['2101'], nb['3101'], nb['1104']], [0, 1500000 - 500000, 200000, transfer + 110000 - 500000 - 2500 - 7500 - 1000 + 5000 + 200000]);
  sebagai(ADMIN, `select public.keuangan_bank_atur('TRP', array[${idTransfer}]::bigint[], null)`); // kembali otomatis
  assert.deepStrictEqual((({ lawan, kasir, manual }) => [lawan, kasir, manual])(mutasiBtn().find((m) => m.id === idTransfer)), [null, true, false]);
  // Saldo awal BTN diisi sesuai rekening koran → selisih tinggal transfer pembeli vs penjualan transfer
  const saLama = ku(OWNER, 'keuangan_saldo_awal', "'TRP'").baris.filter((b) => b.akun !== '3102').map((b) => ({ akun: b.akun, debit: b.debit, kredit: b.kredit }));
  sebagai(OWNER, `select public.keuangan_simpan_saldo_awal('TRP', ${lit([...saLama, { akun: '1104', debit: 1050000 }])})`);
  rk = ku(ADMIN, 'keuangan_bank_ringkas', "'TRP'").rekening.find((r) => r.akun === '1104');
  assert.deepStrictEqual([Number(rk.saldo_awal_buku), Number(rk.selisih)], [1050000, 200000 - trfMulai]);
  // BCA: potongan MDR ke biaya bank; saldo awal file tidak sama dengan saldo sebelumnya → peringatan
  const fileBca = (awal, baris) => ({ bank: 'BCA', nomor: '1234567890', nama_file: 'mutasi_bca.xlsx', dari: mulaiKu, sampai: mulaiKu, saldo_awal: awal,
    saldo_akhir: baris[baris.length - 1].saldo, baris: baris.map((b) => ({ tanggal: mulaiKu, waktu: null, ...b })) });
  upBank(ADMIN, '1103', fileBca(300000, [{ keterangan: 'KR OTOMATIS - MID : 885 TOKO TGH: 207500.00 DDR: 311.25', masuk: 207188.75, keluar: 0, biaya: 311.25, saldo: 507188.75 }]));
  nb = nerB();
  const lrB2 = Object.fromEntries(ku(ADMIN, 'keuangan_laba_rugi', "'TRP'", `'${mulaiKu}'`, `'${hariKu}'`).akun.map((a) => [a.kode, Number(a.nilai)]));
  assert.deepStrictEqual([nb['1103'], nb['1102'], lrB2['6107']], [207188.75, qris - 110000 - 207500, 10311.25]);
  const bcaDua = upBank(ADMIN, '1103', fileBca(999, [{ keterangan: 'BIAYA ADM', masuk: 0, keluar: 30000, saldo: -29001 }]));
  assert.strictEqual(bcaDua.peringatan, null); // tanggal sama dengan baris sebelumnya: tidak dibandingkan
  // Batal upload: hanya owner, barisnya tidak dijurnal dan boleh diupload ulang
  const idUp = q("select id from bank_upload where akun = '1104' and dibatalkan_at is null");
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_bank_batal_upload(${idUp}, 'salah file')`), /Hanya owner/);
  assert.throws(() => sebagai(OWNER, `select public.keuangan_bank_batal_upload(${idUp}, ' ')`), /Alasan/);
  sebagai(OWNER, `select public.keuangan_bank_batal_upload(${idUp}, 'salah file')`);
  assert.strictEqual(nerB()['1104'], 1050000 + transfer);
  assert.strictEqual(upBank(ADMIN, '1104', fileBtn()).baru, 8);
  const bcaTiga = upBank(ADMIN, '1103', { ...fileBca(5000, [{ keterangan: 'SETORAN TUNAI', masuk: 100000, keluar: 0, saldo: 105000 }]),
    dari: hariKu, sampai: hariKu, baris: [{ tanggal: hariKu, waktu: null, keterangan: 'SETORAN TUNAI', masuk: 100000, keluar: 0, saldo: 105000 }] });
  assert.match(bcaTiga.peringatan, /tidak sama dengan saldo terakhir sebelum .* Mungkin ada mutasi yang belum diupload/);
  // Nomor rekening: hanya owner
  assert.throws(() => sebagai(ADMIN, "select public.keuangan_bank_atur_rekening('TRP', '1103', '123456789')"), /Hanya owner/);
  assert.throws(() => sebagai(OWNER, "select public.keuangan_bank_atur_rekening('TRP', '1103', '12ab')"), /hanya angka/);
  sebagai(OWNER, "select public.keuangan_bank_atur_rekening('TRP', '1103', '0123-456-789')");
  assert.strictEqual(q("select nomor from bank_rekening where kode_toko = 'TRP' and akun = '1103'"), '123456789');
  assert.strictEqual(NK.susunNeraca(ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${hariKu}'`)).selisih, 0);
  ok('mutasi bank: upload hanya owner & admin, saldo diperiksa ulang, baris yang sudah ada dilewati, rekening lain ditolak, akun otomatis (aturan, transfer pembeli dari kasir), aturan baru / diubah / nonaktif ikut menghitung ulang, akun pilihan sendiri tetap, jurnal per hari seimbang, potongan MDR, rekonsiliasi, batal upload (owner) lalu upload ulang');

  // ---------------------------------------------------------------- Keuangan Fase 3a: faktur pemasok, pembayaran, pembagian (UAR)
  const UAR = '00000000-0000-0000-0000-0000000000a7';
  q(`insert into auth.users values ('${UAR}')`);
  q(`insert into pengguna values ('${UAR}','AR Uji','ar',null,true)`);
  // UAR: hanya Faktur & Pembayaran (dan daftar toko keuangan); data toko lain tertutup
  assert.throws(() => sebagai(UAR, `select public.keuangan_neraca('TRP', '${hariKu}')`), /owner dan admin kantor/);
  assert.throws(() => sebagai(UAR, `select public.keuangan_bank_mutasi('TRP', '1104', '${mulaiKu}', '${hariKu}', 'semua')`), /owner dan admin kantor/);
  assert.throws(() => sebagai(UAR, `select public.keuangan_buat_jurnal('TRP', '${hariKu}', 'x', ${lit(sewa)})`), /owner dan admin kantor/);
  assert.strictEqual(sebagai(UAR, 'select count(*) from penjualan'), '0');
  assert.strictEqual(sebagai(UAR, 'select count(*) from stok_toko'), '0');
  assert.ok(ku(UAR, 'keuangan_toko_aktif').some((t) => t.kode_toko === 'TRP'));
  assert.throws(() => sebagai(PEMILIK_MLG, "select public.keuangan_ap_ringkas('TRP')"), /owner, admin kantor, dan AR/);
  const n0 = nerB();
  // Upload Rincian Faktur Penjualan kantor: Tropodo & Tropodo Special → TRP, Malang → toko lain, nama baru → belum dipetakan
  const fileFaktur = (ubah = (f) => f) => ubah({ jenis: 'penjualan', perusahaan: 'Karya Kita Bersama', nama_file: 'faktur_uji.xlsx', faktur: [
    { no: 'SI.UJ.001', tanggal: sebelumKu, pelanggan: 'Tropodo', subtotal: 300000, total: 300000, items: [{ kode: 'UJ-SAT1', nama: 'Uji', qty: 1, satuan: 'Coly', harga: 300000, total: 300000 }] },
    { no: 'SI.UJ.002', tanggal: mulaiKu, jatuh_tempo: hariKu, pelanggan: 'Tropodo Special', subtotal: 1000000, pajak: 110000, total: 1110000,
      items: [{ kode: 'uj-sat1', qty: 2, satuan: '', harga: 500000, total: 1000000 }] },
    { no: 'SI.UJ.003', tanggal: mulaiKu, pelanggan: 'Tropodo', subtotal: 250000, biaya: 10000, total: 260000, items: [{ kode: 'UJ-SAT1', qty: 1, total: 250000 }] },
    { no: 'SI.UJ.004', tanggal: mulaiKu, pelanggan: 'Malang', total: 50000, items: [{ kode: 'X', qty: 1, total: 50000 }] },
    { no: 'SI.UJ.005', tanggal: mulaiKu, pelanggan: 'Pelanggan Baru Uji', total: 70000, items: [{ kode: 'X', qty: 1, total: 70000 }] }] });
  const upF = (uid, file) => JSON.parse(sebagai(uid, `select public.keuangan_faktur_upload('TRP', ${lit(file)})`));
  assert.throws(() => upF(PEMILIK_MLG, fileFaktur()), /owner, admin kantor, dan AR/);
  assert.throws(() => upF(UAR, fileFaktur((f) => { f.faktur[1].total = 0; return f; })), /SI\.UJ\.002: total harus lebih dari 0/);
  assert.throws(() => upF(UAR, fileFaktur((f) => { f.faktur[2].no = 'SI.UJ.001'; return f; })), /lebih dari sekali/);
  assert.throws(() => upF(UAR, fileFaktur((f) => { f.faktur[0].tanggal = q(`select date '${hariKu}' + 5`); return f; })), /belum terjadi/);
  assert.throws(() => upF(UAR, fileFaktur((f) => { f.faktur[0].items = []; return f; })), /tidak ada barang/);
  const hf = upF(UAR, fileFaktur());
  assert.deepStrictEqual([hf.jumlah, hf.baru, hf.sudah_ada, hf.toko_lain, hf.belum_dipetakan, hf.berbeda, hf.sebelum_mulai], [5, 3, 0, 1, ['Pelanggan Baru Uji'], [], 1]);
  assert.strictEqual(q("select count(*) from pelanggan_accurate where nama = 'Pelanggan Baru Uji' and kode_toko is null"), '1');
  assert.strictEqual(sebagai(ADMIN, 'select count(*) from faktur'), '0'); // RLS tanpa policy
  // Upload ulang dilewati; faktur yang berubah di Accurate dilaporkan, tidak ditimpa
  assert.deepStrictEqual((({ baru, sudah_ada, upload_id }) => [baru, sudah_ada, upload_id])(upF(ADMIN, fileFaktur())), [0, 3, null]);
  const ubah003 = (f) => { f.faktur[2].total = 270000; f.faktur[2].biaya = 20000; return f; };
  assert.deepStrictEqual(upF(ADMIN, fileFaktur(ubah003)).berbeda.map((b) => [b.no, Number(b.total_lama), Number(b.total_baru)]), [['SI.UJ.003', 260000, 270000]]);
  // Rincian Faktur Pembelian pemasok lain: semua untuk toko yang dipilih; nama pemasok dirapikan
  const fileBeli = { jenis: 'pembelian', nama_file: 'beli.xlsx', faktur: [{ no: 'PI-1', tanggal: mulaiKu, pemasok: '  PT   Pemasok  Jaya ', total: 400000, items: [{ kode: 'AB1', qty: 4, total: 400000 }] }] };
  assert.strictEqual(upF(ADMIN, fileBeli).baru, 1);
  assert.throws(() => upF(ADMIN, { ...fileBeli, faktur: [{ ...fileBeli.faktur[0], no: 'PI-2', pemasok: '' }] }), /pemasok kosong/);
  // Jurnal faktur sejak tanggal mulai: Persediaan + PPN Masukan / Utang Usaha; faktur sebelum mulai = saldo awal
  let nf = nerB();
  assert.deepStrictEqual(['2101', '1301', '1402'].map((a) => nf[a] - n0[a]), [1770000, 1660000, 110000]);
  assert.strictEqual(NK.susunNeraca(ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${hariKu}'`)).selisih, 0);
  const rkAP = (uid = ADMIN) => ku(uid, 'keuangan_ap_ringkas', "'TRP'", `'${hariKu}'`);
  let ra = rkAP(UAR);
  const kkb = ra.pemasok.find((p) => p.nama === 'Karya Kita Bersama');
  const pj = ra.pemasok.find((p) => p.nama === 'PT Pemasok Jaya');
  assert.deepStrictEqual([kkb.faktur_terbuka, Number(kkb.sisa), Number(kkb.u0_30), Number(kkb.total_faktur), pj.faktur_terbuka], [3, 1670000, 1670000, 1670000, 1]);
  assert.deepStrictEqual([ra.keuangan, ra.utang_buku, ra.utang_per_mulai], [false, null, null]); // UAR tidak melihat saldo buku
  ra = rkAP(OWNER);
  assert.deepStrictEqual([ra.keuangan, Number(ra.utang_buku), Number(ra.utang_per_mulai), ra.bank_belum_dicatat], [true, nf['2101'], 300000, 0]);
  const fk = (status = 'terbuka') => ku(UAR, 'keuangan_ap_faktur', "'TRP'", `'${status}'`);
  const idF = Object.fromEntries(fk('semua').map((f) => [f.nomor, f.id]));
  const det = ku(UAR, 'keuangan_ap_faktur_detail', idF['SI.UJ.002']);
  assert.deepStrictEqual([det.pemasok, det.barang[0].sku, det.barang[0].satuan_master, det.barang[0].dikenal], ['Karya Kita Bersama', 'UJ-SAT1', true, true]);
  // Pembayaran tunai oleh UAR, dibagi dengan usulan (terlama dulu)
  const bayar = (uid, p) => Number(sebagai(uid, `select public.keuangan_ap_catat_bayar('TRP', ${lit(p)})`));
  assert.throws(() => bayar(UAR, { pemasok_id: kkb.id, tanggal: mulaiKu, jumlah: 500000, akun: '6101' }), /Pilih sumber pembayaran/);
  assert.throws(() => bayar(UAR, { pemasok_id: kkb.id, tanggal: hariKu, jumlah: 500000, akun: '1101' }), /belum terjadi/);
  assert.throws(() => bayar(UAR, { pemasok_id: kkb.id, tanggal: mulaiKu, jumlah: 500000, akun: '1101', bagi: [{ faktur_id: idF['SI.UJ.001'], jumlah: 300001 }] }), /melebihi sisa tagihannya/);
  assert.throws(() => bayar(UAR, { pemasok_id: kkb.id, tanggal: mulaiKu, jumlah: 100, akun: '1101', bagi: [{ faktur_id: idF['PI-1'], jumlah: 100 }] }), /bukan dari pemasok/);
  assert.throws(() => bayar(UAR, { pemasok_id: kkb.id, tanggal: mulaiKu, jumlah: 100, akun: '1101', bagi: [{ faktur_id: idF['SI.UJ.001'], jumlah: 101 }] }), /melebihi sisa pembayaran/);
  const usulan = FK.usulBagi(500000, fk().filter((f) => f.pemasok_id === kkb.id).map((f) => ({ id: f.id, tanggal: f.tanggal, jatuh_tempo: f.jatuh_tempo, no: f.nomor, sisa: f.sisa })));
  assert.deepStrictEqual(usulan.bagi.map((b) => [b.faktur_id, b.jumlah]), [[idF['SI.UJ.001'], 300000], [idF['SI.UJ.003'], 200000]]);
  const by1 = bayar(UAR, { pemasok_id: kkb.id, tanggal: mulaiKu, jumlah: 500000, akun: '1101', keterangan: 'Tunai ke sales', bagi: usulan.bagi });
  const statusF = () => Object.fromEntries(fk('semua').map((f) => [f.nomor, [f.status, Number(f.sisa)]]));
  assert.deepStrictEqual(statusF(), { 'SI.UJ.001': ['lunas', 0], 'SI.UJ.002': ['belum', 1110000], 'SI.UJ.003': ['sebagian', 60000], 'PI-1': ['belum', 400000] });
  assert.deepStrictEqual(fk('lunas').map((f) => f.nomor), ['SI.UJ.001']);
  // Pembayaran dari baris transfer keluar di mutasi bank (admin memberi akun Utang Usaha dulu)
  const idBank = mutasiBtn().find((m) => Number(m.keluar) === 500000).id;
  assert.deepStrictEqual(ku(UAR, 'keuangan_ap_bank_calon', "'TRP'"), []);
  sebagai(ADMIN, `select public.keuangan_bank_atur('TRP', array[${idBank}]::bigint[], '2101')`);
  assert.deepStrictEqual(ku(UAR, 'keuangan_ap_bank_calon', "'TRP'").map((c) => [c.id, Number(c.jumlah), c.bank]), [[idBank, 500000, 'BTN']]);
  assert.throws(() => bayar(UAR, { pemasok_id: pj.id, bank_mutasi_id: idBank, jumlah: 1 }), /sama dengan transfer/);
  const by2 = bayar(UAR, { pemasok_id: pj.id, bank_mutasi_id: idBank, bagi: [{ faktur_id: idF['PI-1'], jumlah: 400000 }] });
  assert.throws(() => bayar(UAR, { pemasok_id: pj.id, bank_mutasi_id: idBank }), /sudah dicatat/);
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_bank_atur('TRP', array[${idBank}]::bigint[], '6199')`), /sudah dicatat sebagai pembayaran pemasok/);
  const idUpBtn = q("select id from bank_upload where akun = '1104' and dibatalkan_at is null");
  assert.throws(() => sebagai(OWNER, `select public.keuangan_bank_batal_upload(${idUpBtn}, 'salah')`), /sudah dicatat sebagai pembayaran pemasok/);
  // Neraca: pembayaran tunai dijurnal (Utang Usaha / Kas Besar); pembayaran dari bank tidak dijurnal lagi (baris bank sudah)
  const nb3 = nerB();
  assert.deepStrictEqual(['2101', '1101', '1104', '1199'].map((a) => nb3[a] - nf[a]), [-1000000, -500000, 0, -500000]);
  assert.strictEqual(NK.susunNeraca(ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${hariKu}'`)).selisih, 0);
  const jrF = ku(ADMIN, 'keuangan_jurnal', "'TRP'", `'${mulaiKu}'`, `'${mulaiKu}'`).filter((j) => ['faktur', 'pembayaran'].includes(j.sumber));
  assert.deepStrictEqual(jrF.map((j) => [j.sumber, j.rujukan, Number(j.total)]).sort(),
    [['faktur', 'PI-1', 400000], ['faktur', 'SI.UJ.002', 1110000], ['faktur', 'SI.UJ.003', 260000], ['pembayaran', `BYR-${String(by1).padStart(5, '0')}`, 500000]].sort());
  for (const j of jrF) assert.strictEqual(j.baris.reduce((s, b) => s + Number(b.debit) - Number(b.kredit), 0), 0);
  // Sisa pembayaran yang belum dibagi = uang muka (hutang bersih minus)
  ra = rkAP(OWNER);
  const pj2 = ra.pemasok.find((p) => p.id === pj.id);
  assert.deepStrictEqual([Number(pj2.sisa), Number(pj2.belum_dibagi), Number(pj2.hutang_bersih)], [0, 100000, -100000]);
  // Faktur lama yang dibayar setelah tanggal mulai tidak mengubah utang per tanggal mulai (pembanding saldo awal)
  assert.deepStrictEqual([Number(ra.utang_buku), Number(ra.utang_per_mulai)], [nb3['2101'], 300000]);
  // Salah bagi: UAR membatalkan pembagian lalu membagi ulang; neraca tidak berubah
  const p1 = ku(UAR, 'keuangan_ap_pembayaran', "'TRP'", `'${sebelumKu}'`, `'${hariKu}'`).find((p) => p.id === by1);
  assert.deepStrictEqual([Number(p1.dibagi), Number(p1.belum), p1.akun_nama, p1.oleh], [500000, 0, 'Kas Besar', 'AR Uji']);
  const bagi003 = p1.bagi.find((b) => b.nomor === 'SI.UJ.003');
  assert.throws(() => sebagai(UAR, `select public.keuangan_ap_batal_bagi(${bagi003.id}, ' ')`), /Alasan/);
  sebagai(UAR, `select public.keuangan_ap_batal_bagi(${bagi003.id}, 'salah faktur')`);
  assert.throws(() => sebagai(UAR, `select public.keuangan_ap_batal_bagi(${bagi003.id}, 'lagi')`), /sudah dibatalkan/);
  sebagai(UAR, `select public.keuangan_ap_bagi(${by1}, ${lit([{ faktur_id: idF['SI.UJ.002'], jumlah: 200000 }])})`);
  assert.throws(() => sebagai(UAR, `select public.keuangan_ap_bagi(${by1}, ${lit([{ faktur_id: idF['SI.UJ.002'], jumlah: 1 }])})`), /melebihi sisa pembayaran/);
  assert.deepStrictEqual(statusF(), { 'SI.UJ.001': ['lunas', 0], 'SI.UJ.002': ['sebagian', 910000], 'SI.UJ.003': ['belum', 260000], 'PI-1': ['lunas', 0] });
  assert.deepStrictEqual(nerB(), nb3);
  assert.strictEqual(ku(UAR, 'keuangan_ap_faktur_detail', idF['SI.UJ.003']).bagi[0].alasan_batal, 'salah faktur');
  // Batal faktur: owner & admin, hanya bila belum dibayar; faktur yang diubah di Accurate lalu masuk lagi
  assert.throws(() => sebagai(UAR, `select public.keuangan_ap_batal_faktur(${idF['SI.UJ.003']}, 'x')`), /Hanya owner dan admin kantor/);
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_ap_batal_faktur(${idF['SI.UJ.002']}, 'x')`), /Batalkan dulu pembagian/);
  sebagai(ADMIN, `select public.keuangan_ap_batal_faktur(${idF['SI.UJ.003']}, 'diubah di Accurate')`);
  assert.deepStrictEqual(fk('batal').map((f) => [f.nomor, f.alasan_batal]), [['SI.UJ.003', 'diubah di Accurate']]);
  const hf3 = upF(ADMIN, fileFaktur(ubah003));
  assert.deepStrictEqual([hf3.baru, hf3.berbeda.length], [1, 0]);
  assert.strictEqual(nerB()['2101'], nb3['2101'] + 10000);
  // Batal pembayaran (owner & admin): pembagian ikut batal, baris bank bisa dicatat lagi
  assert.throws(() => sebagai(UAR, `select public.keuangan_ap_batal_bayar(${by2}, 'x')`), /Hanya owner dan admin kantor/);
  sebagai(ADMIN, `select public.keuangan_ap_batal_bayar(${by2}, 'salah pemasok')`);
  assert.deepStrictEqual(statusF()['PI-1'], ['belum', 400000]);
  assert.strictEqual(ku(UAR, 'keuangan_ap_bank_calon', "'TRP'").length, 1);
  // Pembayaran diinput dulu (transfer BTN), lalu dihubungkan ke baris mutasi: tidak dijurnal dua kali
  const by3 = bayar(UAR, { pemasok_id: pj.id, tanggal: mulaiKu, jumlah: 500000, akun: '1104', bagi: [{ faktur_id: idF['PI-1'], jumlah: 400000 }] });
  assert.strictEqual(nerB()['1104'], nb3['1104'] - 500000);
  assert.throws(() => sebagai(UAR, `select public.keuangan_ap_hubung_bank(${by1}, ${idBank})`), /Rekening berbeda/);
  sebagai(UAR, `select public.keuangan_ap_hubung_bank(${by3}, ${idBank})`);
  assert.deepStrictEqual([nerB()['1104'], nerB()['2101']], [nb3['1104'], nb3['2101'] + 10000]);
  assert.throws(() => sebagai(UAR, `select public.keuangan_ap_hubung_bank(${by3}, ${idBank})`), /sudah terhubung/);
  assert.strictEqual(NK.susunNeraca(ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${hariKu}'`)).selisih, 0);
  ok('faktur & pembayaran: AR hanya tab ini, upload faktur (pelanggan → toko, toko lain & belum dipetakan dilewati, ulang tidak dobel, berubah dilaporkan), jurnal faktur & pembayaran, bayar dari baris bank tidak dobel, bagi tidak melebihi sisa, usulan terlama dulu, batal bagi / bayar / faktur, hubungkan ke mutasi, neraca seimbang');

  // ---------------------------------------------------------------- Keuangan Fase 3b: harga pokok, nilai persediaan, HPP (PAM)
  // Pembukuan PAM mulai 1 Okt 2026 (tanggal tetap supaya angka bisa dihitung tangan); stok, penerimaan, opname tiruan
  q("update keuangan_toko set tanggal_mulai = '2026-10-01' where kode_toko = 'PAM'");
  q(`insert into produk (sku, nama, satuan_masuk, rasio_isi) values ('UJ-HP1', 'Ember Uji', 'Coly', 12), ('UJ-HP2', 'Gayung Uji', 'Biji', 1),
     ('UJ-HP3', 'Sapu Uji', 'Biji', 1), ('UJ-HP4', 'Lap Uji', 'Biji', 1)`);
  q("insert into harga_beli (sku, berlaku_at, harga, sumber) values ('UJ-HP3', '2026-09-01', 700, 'PRICELIST')");
  const stokPam = (waktu, rows) => q(`insert into stok_toko_riwayat (kode_toko, sku, per_waktu, display, gudang, bs, shopee) values ${rows.map(([sku, d, g = 0, b = 0]) => `('PAM', '${sku}', '${waktu}+07', ${d}, ${g}, ${b}, 0)`).join(', ')}`);
  const terimaPam = (no, waktu, rows) => {
    q(`insert into penerimaan_toko (kode_toko, no_sj, supplier, diterima_at, total_biji) values ('PAM', '${no}', 'Uji', '${waktu}+07', ${rows.reduce((s, r) => s + r[1], 0)})`);
    q(`insert into penerimaan_toko_baris (kode_toko, no_sj, baris_ke, sku, qty, satuan_input, zona) values ${rows.map(([sku, qty], i) => `('PAM', '${no}', ${i + 1}, '${sku}', ${qty}, 'Biji', 'warehouse')`).join(', ')}`);
  };
  const fBeli = (no, tanggal, items, lain = {}) => ({ no, tanggal, pemasok: 'PT Persediaan Uji', total: items.reduce((s, i) => s + i.total, 0) + (lain.pajak || 0),
    subtotal: items.reduce((s, i) => s + i.total, 0), items, ...lain });
  const upPam = (...fs) => JSON.parse(sebagai(ADMIN, `select public.keuangan_faktur_upload('PAM', ${lit({ jenis: 'pembelian', nama_file: 'hp.xlsx', faktur: fs })})`));
  // Sebelum mulai: 2 Coly (24 Biji) Rp 240.000 = Rp 10.000 / Biji, diterima 27 Sep
  upPam(fBeli('PI-HP-0', '2026-09-25', [{ kode: 'UJ-HP1', qty: 2, satuan: 'Coly', total: 240000 }], { no_pengiriman: 'DO.UJ.0' }));
  terimaPam('DO.UJ.0', '2026-09-27 09:00', [['UJ-HP1', 24]]);
  stokPam('2026-09-27 10:00', [['UJ-HP1', 24]]);
  stokPam('2026-10-01 08:00', [['UJ-HP4', 3]]); // barang tanpa faktur & tanpa pricelist
  sebagai(OWNER, `select public.keuangan_simpan_saldo_awal('PAM', ${lit([{ akun: '1301', debit: 240000 }, { akun: '2101', kredit: 240000 }])})`);
  // Oktober: faktur (dengan PPN, dua barang, satuan kosong = master) diterima 6 Okt; terjual 6 Ember + 1 Gayung, 1 Gayung ke BS;
  // opname: Ember kurang 2; Sapu diterima tanpa faktur (pricelist 700); faktur 30 Okt masih di jalan sampai 2 Nov
  upPam(fBeli('PI-HP-1', '2026-10-05', [{ kode: 'UJ-HP1', qty: 1, satuan: 'Coly', total: 150000 }, { kode: 'UJ-HP2', qty: 10, satuan: 'Pcs', total: 50000 }],
    { pajak: 22000, no_pengiriman: 'do.uj.1' }));
  terimaPam('DO.UJ.1', '2026-10-06 11:00', [['UJ-HP1', 12], ['UJ-HP2', 10]]);
  stokPam('2026-10-06 12:00', [['UJ-HP1', 36], ['UJ-HP2', 0, 10]]);
  stokPam('2026-10-20 18:00', [['UJ-HP1', 30], ['UJ-HP2', 0, 8, 1]]);
  q("insert into stok_opname (kode_toko, no_op, zona, dibuat_at, hitung_at, jumlah_baris, plus_qty, minus_qty) values ('PAM', 'OP-UJ-HP', 'floor', '2026-10-25 20:00+07', '2026-10-25 19:00+07', 1, 0, 2)");
  q("insert into stok_opname_baris (kode_toko, no_op, baris_ke, sku, stok_sistem, fisik, selisih) values ('PAM', 'OP-UJ-HP', 1, 'UJ-HP1', 30, 28, -2)");
  stokPam('2026-10-25 20:00', [['UJ-HP1', 28]]);
  terimaPam('DO.UJ.3', '2026-10-28 10:00', [['UJ-HP3', 5]]);
  stokPam('2026-10-28 10:00', [['UJ-HP3', 5]]);
  upPam(fBeli('PI-HP-2', '2026-10-30', [{ kode: 'UJ-HP1', qty: 1, total: 156000 }], { no_pengiriman: 'DO.UJ.4' }));
  // Hak akses: owner & admin kantor saja
  assert.throws(() => sebagai(UAR, "select public.keuangan_persediaan('PAM', '2026-10-31')"), /owner dan admin kantor/);
  assert.throws(() => sebagai(PEMILIK_MLG, "select public.keuangan_persediaan_barang('PAM', '2026-10-31')"), /owner dan admin kantor/);
  assert.throws(() => sebagai(ADMIN, "select public.keuangan_persediaan_atur('PAM', true)"), /Hanya owner/);
  const psd = (per) => ku(ADMIN, 'keuangan_persediaan', "'PAM'", `'${per}'`);
  const r2 = (x) => Math.round(x * 100) / 100;
  const hp1 = Math.round((240000 + 150000) / 36 * 1e4) / 1e4; // 10833.3333: faktur di jalan belum ikut rata-rata
  let p = psd('2026-10-31');
  assert.deepStrictEqual([p.hpp_otomatis, Number(p.awal_hitung), Number(p.awal_saldo), p.bulan.length], [false, 240000, 240000, 1]);
  const okt = p.bulan[0];
  const dagangOkt = r2(28 * hp1 + 8 * 5000 + 5 * 700);
  assert.deepStrictEqual(['dagang', 'rusak', 'perjalanan', 'belum_ditagih', 'awal', 'pembelian'].map((x) => Number(okt[x])),
    [dagangOkt, 5000, 156000, 3500, 240000, 356000]);
  const akhirOkt = r2(dagangOkt + 5000 + 156000 - 3500);
  const opOkt = r2(2 * hp1);
  assert.deepStrictEqual([Number(okt.akhir), Number(okt.hpp), Number(okt.selisih_opname), Number(okt.hpp_jual), okt.akhir_bulan],
    [akhirOkt, r2(596000 - akhirOkt), opOkt, r2(596000 - akhirOkt - opOkt), true]);
  assert.strictEqual(Number(okt.hpp_jual), 70000); // 6 Ember × harga pokok + 1 Gayung × 5.000
  // Daftar barang: harga pokok & sumbernya
  const brg = Object.fromEntries(ku(ADMIN, 'keuangan_persediaan_barang', "'PAM'", "'2026-10-31'").map((b) => [b.sku, b]));
  assert.deepStrictEqual(['UJ-HP1', 'UJ-HP2', 'UJ-HP3', 'UJ-HP4'].map((s) => [Number(brg[s].harga), brg[s].sumber, Number(brg[s].dagang), Number(brg[s].rusak)]),
    [[hp1, 'faktur', 28, 0], [5000, 'faktur', 8, 1], [700, 'pricelist', 5, 0], [0, 'tanpa_harga', 3, 0]]);
  assert.strictEqual(brg['UJ-HP4'].harga, null);
  // Dokumen: faktur di jalan, Sapu belum ditagih, nilai opname
  let dk = ku(ADMIN, 'keuangan_persediaan_dokumen', "'PAM'", "'2026-10-31'");
  assert.deepStrictEqual(dk.perjalanan.map((f) => [f.nomor, Number(f.nilai), f.sj.map((s) => [s.no_sj, s.diterima])]), [['PI-HP-2', 156000, [['DO.UJ.4', null]]]]);
  assert.deepStrictEqual(dk.belum_ditagih.map((x) => [x.no_sj, Number(x.biji), Number(x.nilai)]), [['DO.UJ.3', 5, 3500]]);
  assert.deepStrictEqual(dk.opname.map((o) => [o.no_op, Number(o.nilai)]), [['OP-UJ-HP', -opOkt]]);
  assert.deepStrictEqual(dk.tanpa_sj, []);
  // November: barang di jalan tiba, faktur Sapu datang, faktur dengan No. Pengiriman salah, faktur tanpa surat jalan
  terimaPam('DO.UJ.4', '2026-11-02 09:00', [['UJ-HP1', 12]]);
  stokPam('2026-11-02 09:00', [['UJ-HP1', 40]]);
  upPam(fBeli('PI-HP-3', '2026-11-05', [{ kode: 'UJ-HP3', qty: 5, total: 4000 }], { no_pengiriman: 'DO.UJ.3' }),
    fBeli('PI-HP-5', '2026-11-08', [{ kode: 'UJ-HP2', qty: 10, total: 60000 }], { no_pengiriman: 'DO.UJ.55' }),
    fBeli('PI-HP-6', '2026-11-12', [{ kode: 'UJ-HP4', qty: 3, total: 9000 }]));
  terimaPam('DO.UJ.5', '2026-11-09 09:00', [['UJ-HP2', 10]]);
  stokPam('2026-11-09 09:00', [['UJ-HP2', 0, 18, 1]]);
  dk = ku(ADMIN, 'keuangan_persediaan_dokumen', "'PAM'", "'2026-11-15'");
  assert.deepStrictEqual(dk.perjalanan.map((f) => [f.nomor, Number(f.nilai)]), [['PI-HP-5', 60000]]);
  assert.deepStrictEqual(dk.belum_ditagih.map((x) => x.no_sj), ['DO.UJ.5']);
  assert.deepStrictEqual(dk.tanpa_sj.map((f) => [f.nomor, Number(f.nilai)]), [['PI-HP-6', 9000]]);
  assert.ok(dk.penerimaan.some((x) => x.no_sj === 'DO.UJ.5'));
  // Admin memilih surat jalan yang benar untuk faktur dengan nomor salah
  const idPI5 = dk.perjalanan[0].id;
  assert.throws(() => sebagai(UAR, `select public.keuangan_persediaan_atur_sj(${idPI5}, array['DO.UJ.5'])`), /owner dan admin kantor/);
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_persediaan_atur_sj(${idPI5}, array['DO.UJ.99'])`), /DO\.UJ\.99 belum ada/);
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_persediaan_atur_sj(${idPI5}, array['-', 'DO.UJ.5'])`), /tidak keduanya/);
  sebagai(ADMIN, `select public.keuangan_persediaan_atur_sj(${idPI5}, array[' do.uj.5 '])`);
  dk = ku(ADMIN, 'keuangan_persediaan_dokumen', "'PAM'", "'2026-11-15'");
  assert.deepStrictEqual([dk.perjalanan.length, dk.belum_ditagih.length], [0, 0]);
  // Per 15 Nov (sementara): harga pokok baru dari barang yang masuk November; tidak ada penjualan → HPP ± 0
  p = psd('2026-11-15');
  assert.strictEqual(p.bulan.length, 2);
  const nov = p.bulan[1];
  const hp1n = Math.round((28 * hp1 + 156000) / 40 * 1e4) / 1e4;
  const hp2n = Math.round((9 * 5000 + 60000) / 19 * 1e4) / 1e4;
  assert.deepStrictEqual([nov.akhir_bulan, nov.dari, Number(nov.awal), Number(nov.pembelian), Number(nov.perjalanan), Number(nov.belum_ditagih)],
    [false, '2026-11-01', akhirOkt, 73000, 0, 0]);
  assert.deepStrictEqual([Number(nov.dagang), Number(nov.rusak)], [r2(40 * hp1n + 18 * hp2n + 5 * 800 + 3 * 3000), r2(hp2n)]);
  assert.ok(Math.abs(Number(nov.hpp)) <= 0.05, nov.hpp);
  // Jurnal HPP otomatis: sebelum dinyalakan tidak ada jurnal persediaan; sesudahnya Persediaan di neraca = hitungan
  const nerPam = (per) => Object.fromEntries(ku(ADMIN, 'keuangan_neraca', "'PAM'", `'${per}'`).akun.map((a) => [a.kode, Number(a.saldo)]));
  assert.strictEqual(nerPam('2026-11-15')['1301'], 240000 + 200000 + 156000 + 4000 + 60000 + 9000);
  sebagai(OWNER, "select public.keuangan_persediaan_atur('PAM', true)");
  const nP = nerPam('2026-11-15');
  assert.deepStrictEqual(['1301', '1302', '1303', '2102'].map((a) => nP[a]), [Number(nov.dagang), Number(nov.rusak), 0, 0]);
  assert.strictEqual(NK.susunNeraca(ku(ADMIN, 'keuangan_neraca', "'PAM'", "'2026-11-15'")).selisih, 0);
  const nO = nerPam('2026-10-31');
  assert.deepStrictEqual(['1301', '1302', '1303', '2102'].map((a) => nO[a]), [dagangOkt, 5000, 156000, 3500]);
  const lrOkt = Object.fromEntries(ku(ADMIN, 'keuangan_laba_rugi', "'PAM'", "'2026-10-01'", "'2026-10-31'").akun.map((a) => [a.kode, Number(a.nilai)]));
  assert.deepStrictEqual([lrOkt['5101'], lrOkt['5102'], lrOkt['5103']], [70000, opOkt, 0]);
  const jrP = ku(ADMIN, 'keuangan_jurnal', "'PAM'", "'2026-10-01'", "'2026-11-15'").filter((j) => j.sumber === 'persediaan');
  assert.deepStrictEqual(jrP.map((j) => [j.tanggal, j.rujukan]), [['2026-10-31', 'HPP-202610'], ['2026-11-15', 'HPP-20261115']]);
  for (const j of jrP) assert.ok(Math.abs(j.baris.reduce((s, b) => s + Number(b.debit) - Number(b.kredit), 0)) < 0.005, JSON.stringify(j));
  assert.ok(jrP[0].baris.some((b) => b.akun === '5101' && /Oktober 2026/.test(b.keterangan)));
  assert.ok(jrP[1].baris.every((b) => /sementara s\.d\. 15-11-2026/.test(b.keterangan)));
  // Kembali ke No. Pengiriman faktur; jurnal HPP dimatikan lagi; toko lain tidak terpengaruh
  const nerTrp = JSON.stringify(ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${hariKu}'`));
  sebagai(ADMIN, `select public.keuangan_persediaan_atur_sj(${idPI5}, array[]::text[])`); // kembali ke No. Pengiriman
  assert.strictEqual(ku(ADMIN, 'keuangan_persediaan_dokumen', "'PAM'", "'2026-11-15'").perjalanan.length, 1);
  sebagai(OWNER, "select public.keuangan_persediaan_atur('PAM', false)");
  assert.strictEqual(nerPam('2026-11-15')['1302'], 0);
  assert.strictEqual(JSON.stringify(ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${hariKu}'`)), nerTrp);
  ok('persediaan: harga pokok rata-rata per bulan dari faktur yang barangnya sudah masuk (Coly → Biji, PPN tidak ikut), pricelist & tanpa harga ditandai, nilai dagang / BS / dalam perjalanan / belum ditagih, surat jalan dipilih admin, HPP = awal + beli − akhir dengan selisih opname terpisah, jurnal HPP otomatis (owner) membuat neraca = hitungan dan seimbang');

  // ---------------------------------------------------------------- Penjualan per nota & Kartu Stok
  const nota = (uid, toko, cari, batas) => JSON.parse(sebagai(uid, `select coalesce(json_agg(x), '[]') from public.laporan_nota('2000-01-01', '2100-12-31',
    ${toko ? `'${toko}'` : 'null'}, ${cari ? `'${cari}'` : 'null'}, ${batas || 2000}) x`));
  const nTrp = nota(ADMIN, 'TRP');
  assert.strictEqual(nTrp.length, Number(q("select count(distinct (shift_uid, no_struk)) from penjualan where kode_toko = 'TRP'")));
  assert.strictEqual(nTrp.reduce((a, r) => a + Number(r.total), 0), Number(q("select sum(subtotal) from penjualan where kode_toko = 'TRP'")));
  assert.ok(nTrp.every((r, i) => i === 0 || r.waktu <= nTrp[i - 1].waktu), 'terbaru dulu');
  assert.ok(nTrp.every((r) => r.kasir && r.metode_bayar && r.jumlah_barang > 0));
  const nBtl = nTrp.find((r) => r.no_struk.startsWith('BTL-'));
  const nAsal = nTrp.find((r) => r.no_struk === nBtl.no_terkait);
  assert.deepStrictEqual([nBtl.jenis, nAsal.jenis, nAsal.no_terkait], ['pembatalan', 'dibatalkan', nBtl.no_struk]);
  assert.ok(Number(nBtl.total) < 0 && nBtl.alasan && nAsal.alasan === nBtl.alasan && nAsal.waktu_terkait);
  assert.ok(nTrp.filter((r) => r.jenis === 'jual').length >= nTrp.length - 2);
  // Cari: nomor nota, kode atau nama barang
  assert.deepStrictEqual(nota(ADMIN, 'TRP', nAsal.no_struk.toLowerCase()).map((r) => r.no_struk), [nAsal.no_struk]);
  const notaKeset = Number(q("select count(distinct (shift_uid, no_struk)) from penjualan where kode_toko = 'TRP' and sku = 'UJ-KESET'"));
  assert.ok(notaKeset > 0);
  assert.strictEqual(nota(ADMIN, 'TRP', 'uj-keset').length, notaKeset);
  assert.strictEqual(nota(ADMIN, null, null, 1).length, 1);
  // Hak akses: pemilik toko hanya tokonya, staf toko tidak melihat nota
  assert.strictEqual(nota(PTRP, 'TRP').length, nTrp.length);
  assert.strictEqual(nota(PMLG, 'TRP').length, 0);
  assert.strictEqual(nota(STRP, 'TRP').length, 0);
  assert.throws(() => q("set role anon; select * from public.laporan_nota('2000-01-01', '2100-12-31', null, null, 10)"), /permission denied/);

  const kartu = (uid, sku, dari, sampai, zona, toko = 'TRP') => JSON.parse(sebagai(uid,
    `select public.kartu_stok('${toko}', '${sku}', '${dari}', '${sampai}', ${zona ? `'${zona}'` : 'null'})`));
  // Saldo awal / akhir sama dengan Mutasi Item; saldo berjalan tiap baris
  for (const zona of [null, 'floor', 'warehouse', 'damaged', 'shopee']) {
    for (const [dari, sampai] of [PERIODE, [kemarinDb, hariDb], ['2001-01-01', '2001-01-31']]) {
      const mi = mutasiItem(ADMIN, dari, sampai, zona);
      for (const sku of Object.keys(awalImport)) {
        const k = kartu(ADMIN, sku, dari, sampai, zona);
        const m = angkaMutasi(mi, sku);
        const label = `${sku} ${zona || 'semua'} ${dari}`;
        // Kartu mencatat tiap dokumen (nota batal = masuk); Mutasi Item menjumlah bersih ke kolom Penjualan
        assert.deepStrictEqual([k.saldo_awal, Number(k.masuk) - Number(k.keluar), k.saldo_akhir].map(Number), [m.awal, m.masuk - m.penjualan - m.keluar, m.akhir], label);
        assert.ok(Number(k.masuk) >= m.masuk && Number(k.keluar) >= m.keluar, label);
        let saldo = Number(k.saldo_awal);
        for (const b of k.baris) {
          saldo += Number(b.masuk) - Number(b.keluar);
          assert.strictEqual(Number(b.saldo), saldo, label);
          assert.ok(Number(b.masuk) > 0 !== Number(b.keluar) > 0, label);
        }
        assert.strictEqual(saldo, Number(k.saldo_akhir), label);
      }
    }
  }
  // Isi baris: nota penjualan, pembatalan (nota asal), mutasi (dari → ke) hanya di zona masing-masing
  const skuBtl = q(`select sku from penjualan where kode_toko = 'TRP' and no_struk = '${nBtl.no_struk}' limit 1`);
  const kBtl = kartu(ADMIN, skuBtl, ...PERIODE, null);
  assert.strictEqual(kBtl.nama, T.getProduct(skuBtl).name);
  assert.ok(kBtl.baris.some((b) => b.sumber === 'PENJUALAN' && b.referensi === nAsal.no_struk && Number(b.keluar) > 0));
  assert.ok(kBtl.baris.some((b) => b.sumber === 'PENJUALAN' && b.referensi === nBtl.no_struk && b.nota_asal === nAsal.no_struk && Number(b.masuk) > 0));
  const mutUji = (k) => k.baris.filter((b) => b.sumber === 'MUTASI' && b.alasan === 'Uji laporan');
  assert.strictEqual(mutUji(kartu(ADMIN, 'UJ-KESET', ...PERIODE, null)).length, 0);
  const mFloor = mutUji(kartu(ADMIN, 'uj-keset', ...PERIODE, 'floor'));
  assert.deepStrictEqual(mFloor.map((b) => [b.dari, b.ke, Number(b.keluar), b.zona]), [['floor', 'warehouse', 1, 'floor']]);
  assert.strictEqual(mutUji(kartu(ADMIN, 'UJ-KESET', ...PERIODE, 'warehouse'))[0].masuk, 1);
  assert.ok(kartu(ADMIN, 'UJ-KESET', ...PERIODE, null).baris.some((b) => b.sumber === 'PENERIMAAN' || b.sumber === 'OPNAME'));
  // Staf toko: penjualan kasir digabung per hari tanpa nomor nota, saldo sama
  const kStaf = kartu(STRP, skuBtl, ...PERIODE, null);
  assert.strictEqual(kStaf.tanpa_nota, true);
  assert.ok(!kStaf.baris.some((b) => b.sumber === 'PENJUALAN') && kStaf.baris.some((b) => b.sumber === 'KASIR' && /^\d{4}-\d{2}-\d{2}$/.test(b.referensi)));
  assert.deepStrictEqual([kStaf.saldo_awal, kStaf.saldo_akhir], [kBtl.saldo_awal, kBtl.saldo_akhir]);
  assert.strictEqual(kartu(PTRP, skuBtl, ...PERIODE, null).baris.length, kBtl.baris.length);
  assert.throws(() => kartu(PMLG, 'UJ-KESET', ...PERIODE, null), /Akses ditolak/);
  assert.throws(() => kartu(STRP, 'UJ-KESET', ...PERIODE, null, 'KRP'), /Akses ditolak/);
  assert.throws(() => kartu(ADMIN, 'TIDAK-ADA', ...PERIODE, null), /tidak ada di daftar barang/);
  assert.throws(() => kartu(ADMIN, ' ', ...PERIODE, null), /Pilih barang/);
  assert.throws(() => kartu(ADMIN, 'UJ-KESET', '2026-11-10', '2026-11-01', null), /Periode tidak valid/);
  assert.throws(() => q("set role anon; select public.kartu_stok('TRP', 'UJ-KESET', '2026-11-01', '2026-11-10', null)"), /permission denied/);
  ok('penjualan per nota: semua nota & total = baris penjualan, kasir & metode, nota dibatalkan ↔ pembatalan, cari nomor / barang, hak akses; kartu stok: saldo awal & akhir = Mutasi Item per zona, saldo berjalan, nota / pembatalan / mutasi / penerimaan per baris, staf toko tanpa nomor nota, hak akses');

  // Penerimaan: stok memakai waktu dicatat di toko (entered_at), Tanggal Terima Barang hanya patokan kantor
  assert.strictEqual(q("select count(*) from penerimaan_toko where kode_toko = 'TRP' and dicatat_at is null"), '0', 'Trizone mengirim waktu dicatat');
  const dicatat = q("select to_char(now() at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS')");
  const rcTgl = (entered) => lit({ receptions: [{ reference_no: 'DO.UJI.TGL', supplier_name: 'PT Uji', notes: '', received_at: '2026-09-12 10:00:00',
    ...(entered ? { entered_at: entered } : {}), total_items_count: 7, items: [{ line_no: 1, sku: 'UJ-KESET', qty: 7, pack_type: 'Biji', destination: 'floor' }] }] });
  const hasilTgl = q(`begin;
    select mb.terapkan_dokumen('TRP', ${rcTgl(dicatat)}) is not null;
    select mb.tgl_wib(diterima_at) || '|' || mb.tgl_wib(dicatat_at) from penerimaan_toko where no_sj = 'DO.UJI.TGL';
    select mb.tgl_wib(waktu) from v_ledger_toko where referensi = 'DO.UJI.TGL';
    select mb.terapkan_dokumen('TRP', ${rcTgl(null)}) is not null;
    select (dicatat_at is not null)::text from penerimaan_toko where no_sj = 'DO.UJI.TGL';
    select count(*) from public.laporan_dokumen_toko(mb.tgl_wib(now()), mb.tgl_wib(now()), 'TRP', 'penerimaan') where no_dokumen = 'DO.UJI.TGL';
    select count(*) from public.laporan_dokumen_toko('2026-09-12', '2026-09-12', 'TRP', 'penerimaan') where no_dokumen = 'DO.UJI.TGL';
    select tgl_terima from mb.terima_sj_toko('TRP') where no_sj = 'DO.UJI.TGL';
    set role authenticated; set request.jwt.claim.sub = '${ADMIN}';
    select (x->>'masuk') from jsonb_array_elements(public.kartu_stok('TRP', 'UJ-KESET', mb.tgl_wib(now()), mb.tgl_wib(now()), 'floor')->'baris') x where x->>'referensi' = 'DO.UJI.TGL';
    select count(*) from jsonb_array_elements(public.laporan_penerimaan('2026-09-12', '2026-09-12', 'TRP')->'baris') x where x->>'no_sj' = 'DO.UJI.TGL';
    reset role; rollback`).split('\n');
  const hari = dicatat.slice(0, 10);
  assert.deepStrictEqual(hasilTgl, ['t', `2026-09-12|${hari}`, hari, 't', 'true', '1', '0', hari, '7.000', '1'], hasilTgl.join(' / '));
  assert.strictEqual(q("select count(*) from penerimaan_toko where no_sj = 'DO.UJI.TGL'"), '0');
  ok('penerimaan: Mutasi Item / Kartu Stok / daftar dokumen / persediaan memakai waktu dicatat di toko (bukan Tanggal Terima Barang yang tertukar), kiriman tanpa waktu dicatat tidak menghapusnya; Laporan Penerimaan tetap menurut tanggal terima');

  // ---------------------------------------------------------------- Opname di laporan stok memakai Tanggal_Stok
  // Opname kantor yang dibatalkan: hasil & pembaliknya di Kartu Stok pada Tanggal_Stok opname itu (saling menghapus)
  const opkB = q(`select no_op_toko || '|' || no_balik_toko || '|' || to_char(diterapkan_at at time zone 'Asia/Jakarta' + interval '1 second', 'YYYY-MM-DD HH24:MI:SS')
                  || '|' || (dibatalkan_at - diterapkan_at > interval '1 second') from opname_kantor where id = ${idOpk}`).split('|');
  assert.strictEqual(opkB[3], 'true');
  assert.strictEqual(q(`select string_agg((mb.waktu_opname(o.kode_toko, o.no_op, o.dibuat_at, o.hitung_at) = k.stok_per)::text, ',' order by o.no_op)
                        from opname_kantor k join stok_opname o on o.kode_toko = k.kode_toko and o.no_op in (k.no_op_toko, k.no_balik_toko) where k.id = ${idOpk}`), 'true,true');
  const kOp = kartu(ADMIN, 'UJ-KESET', '2000-01-01', '2100-12-31', 'floor').baris.filter((b) => b.sumber === 'OPNAME');
  const wOp = (no) => kOp.filter((b) => b.referensi === no).map((b) => [b.waktu, Number(b.masuk) - Number(b.keluar)]);
  assert.strictEqual(wOp(opkB[0]).length, 1);
  assert.deepStrictEqual(wOp(opkB[1]), wOp(opkB[0]).map(([w, n]) => [w, -n]));
  assert.strictEqual(q(`select (hitung_at is null)::text from stok_opname where kode_toko = 'TRP' and no_op = '${opkB[1]}'`), 'true', 'pembalik tanpa Tanggal_Stok');
  // Opname biasa tanpa Tanggal_Stok tetap pada waktu dibuat
  assert.strictEqual(q("select count(*) from stok_opname where hitung_at is null and mb.waktu_opname(kode_toko, no_op, dibuat_at, hitung_at) <> dibuat_at and not exists (select 1 from opname_kantor k where k.kode_toko = stok_opname.kode_toko and k.no_balik_toko = stok_opname.no_op)"), '0');
  // Opname kantor baru dengan Tanggal_Stok sebelum opname yang sudah diterapkan & dibalik: diterima (stok bersih tidak berubah)
  const opkLamaBaru = (per) => q(`begin; set local role authenticated; set local request.jwt.claim.sub = '${OWNER}';
    select jsonb_array_length(public.buat_opname_kantor('TRP', 'Stok awal', ${lit([{ zona: 'floor', stok_per: per, baris: [{ sku: 'UJ-KESET', patokan: 0, fisik: 0 }] }])})); rollback`);
  assert.strictEqual(opkLamaBaru(stokPer), '1');
  // ... tetapi bila patokan di file sudah memuat opname itu (diterapkan sebelum, dibalik sesudah Tanggal_Stok): ditolak
  assert.throws(() => opkLamaBaru(opkB[2]), /sudah diopname kantor setelah stok di file/);
  assert.strictEqual(q("select count(*) from opname_kantor where catatan = 'Stok awal'"), '0');
  ok('opname di laporan stok: Kartu Stok & Mutasi Item memakai Tanggal_Stok (opname biasa tetap waktu dibuat), pembalik opname kantor di waktu opname asal; opname kantor baru boleh memakai Tanggal_Stok sebelum opname yang sudah dibalik, ditolak bila patokan memuat opname yang dibalik sesudahnya');

  // ---------------------------------------------------------------- Beberapa toko per akun & pemilik toko + keuangan
  const PK = '00000000-0000-0000-0000-0000000000a8';
  q(`insert into auth.users (id, email) values ('${PK}', 'pk@uji.local')`);
  q(`insert into keuangan_toko (kode_toko, tanggal_mulai) values ('PAM', '${mulaiKu}') on conflict (kode_toko) do nothing`);
  const aturPK = (lain, peran = 'pemilik_keuangan', utama = "'MLG'") => sebagai(OWNER,
    `select public.atur_pengguna('pk@uji.local', 'Pemilik Keuangan', '${peran}', ${utama}, true, ${lain === null ? 'null' : `array[${lain.map((k) => `'${k}'`).join(',')}]::text[]`})`);
  assert.throws(() => aturPK(['TRP'], 'pemilik_keuangan', 'null'), /Kode toko wajib/);
  assert.throws(() => aturPK(['TRP', 'ZZZ']), /Toko ZZZ tidak dikenal/);
  assert.throws(() => sebagai(ADMIN, "select public.atur_pengguna('pk@uji.local', 'X', 'pemilik_toko', 'MLG', true, array['TRP']::text[])"), /Hanya owner/);
  aturPK(['TRP', 'MLG', 'TRP']);   // toko utama & dobel diabaikan
  const tokoLainPK = () => q(`select coalesce(string_agg(kode_toko, ',' order by kode_toko), '') from pengguna_toko where pengguna_id = '${PK}'`);
  assert.strictEqual(tokoLainPK(), 'TRP');
  assert.deepStrictEqual(JSON.parse(sebagai(OWNER, "select json_agg(toko_lain) from public.daftar_pengguna() where email = 'pk@uji.local'")), [['TRP']]);
  assert.deepStrictEqual(ku(PK, 'saya').toko_lain, ['TRP']);
  // Data dua toko terbuka (termasuk uang), toko lain tertutup
  for (const t of ['penjualan', 'stok_toko', 'penerimaan_toko', 'pesanan_toko', 'shift']) {
    assert.strictEqual(sebagai(PK, `select count(*) from ${t} where kode_toko = 'TRP'`), q(`select count(*) from ${t} where kode_toko = 'TRP'`), t);
    assert.strictEqual(sebagai(PK, `select count(*) from ${t} where kode_toko not in ('TRP', 'MLG')`), '0', t);
  }
  assert.deepStrictEqual(sebagai(PK, 'select string_agg(kode, \',\' order by kode) from public.status_koneksi_toko()'), 'MLG,TRP');
  assert.deepStrictEqual(sebagai(PMLG, 'select string_agg(kode, \',\' order by kode) from public.status_koneksi_toko()'), 'MLG');
  assert.strictEqual(sebagai(PK, 'select public.minta_update_toko()'), '2');
  assert.strictEqual(sebagai(PK, "select public.minta_update_toko('TRP')"), '1');
  assert.throws(() => sebagai(PK, "select public.minta_update_toko('PAM')"), /hanya untuk toko Anda/);
  assert.notStrictEqual(JSON.parse(sebagai(PK, `select public.laporan_mutasi_item('TRP', '${mulaiKu}', '${hariKu}')`)).baris.length, 0);
  assert.throws(() => sebagai(PK, `select public.laporan_mutasi_item('PAM', '${mulaiKu}', '${hariKu}')`), /Akses ditolak/);
  // Keuangan: hanya tokonya, termasuk yang khusus owner; pengaturan semua toko tetap kantor
  assert.deepStrictEqual(ku(PK, 'keuangan_toko_aktif').map((t) => t.kode_toko), ['TRP']);
  assert.deepStrictEqual(ku(OWNER, 'keuangan_toko_aktif').map((t) => t.kode_toko).sort(), ['PAM', 'TRP']);
  assert.strictEqual(NK.susunNeraca(ku(PK, 'keuangan_neraca', "'TRP'", `'${hariKu}'`)).selisih, 0);
  assert.throws(() => sebagai(PK, `select public.keuangan_neraca('PAM', '${hariKu}')`), /keuangan toko PAM bukan toko Anda/);
  assert.throws(() => sebagai(PK, "select public.keuangan_ap_ringkas('PAM')"), /bukan toko Anda/);
  assert.throws(() => sebagai(PMLG, `select public.keuangan_neraca('TRP', '${hariKu}')`), /owner dan admin kantor/);
  const akunTrf = q("select akun_transfer from keuangan_toko where kode_toko = 'TRP'");
  sebagai(PK, `select public.keuangan_atur_toko('TRP', '${mulaiKu}', '${akunTrf}')`);   // khusus owner → boleh untuk tokonya
  assert.throws(() => sebagai(ADMIN, `select public.keuangan_atur_toko('TRP', '${mulaiKu}', '${akunTrf}')`), /Hanya owner/);
  const jPK = Number(sebagai(PK, `select public.keuangan_buat_jurnal('TRP', '${mulaiKu}', 'Uji pemilik keuangan', ${lit([{ akun: '6101', debit: 1000 }, { akun: '1101', kredit: 1000 }])})`));
  assert.ok(jPK > 0);
  sebagai(PK, `select public.keuangan_batal_jurnal(${jPK}, 'uji batal')`);
  assert.ok(ku(PK, 'keuangan_ap_ringkas', "'TRP'").keuangan);
  assert.ok(Array.isArray(ku(PK, 'keuangan_bank_daftar_aturan')));
  assert.throws(() => sebagai(PK, `select public.keuangan_bank_simpan_aturan(${lit({ kata_kunci: 'UJI PK', arah: 'keluar', lawan: '6101' })})`), /semua toko/);
  assert.ok(ku(PK, 'keuangan_daftar_akun').length > 0);
  // Toko tambahan dicabut: TRP tertutup lagi
  aturPK([]);
  assert.strictEqual(tokoLainPK(), '');
  assert.strictEqual(sebagai(PK, "select count(*) from penjualan where kode_toko = 'TRP'"), '0');
  assert.throws(() => sebagai(PK, `select public.keuangan_neraca('TRP', '${hariKu}')`), /bukan toko Anda/);
  assert.deepStrictEqual(ku(PK, 'keuangan_toko_aktif'), []);
  // Tanpa p_toko_lain (web / fungsi lama) = toko tambahan tidak diubah
  aturPK(['TRP']);
  sebagai(OWNER, "select public.atur_pengguna('pk@uji.local', 'Pemilik Keuangan', 'pemilik_toko', 'MLG', true)");
  assert.strictEqual(tokoLainPK(), 'TRP');
  // Pemilik toko biasa dengan dua toko: data uang kedua toko, tanpa Keuangan
  assert.strictEqual(sebagai(PK, "select count(*) from penjualan where kode_toko = 'TRP'"), q("select count(*) from penjualan where kode_toko = 'TRP'"));
  assert.throws(() => sebagai(PK, `select public.keuangan_neraca('TRP', '${hariKu}')`), /owner dan admin kantor/);
  // Staf toko dengan toko tambahan: stok terbuka, uang tetap tertutup
  sebagai(OWNER, "select public.atur_pengguna('staf.trp@uji.local', 'Staf Tropodo', 'staf_toko', 'TRP', true, array['MLG']::text[])");
  assert.strictEqual(sebagai(STRP, 'select string_agg(kode, \',\' order by kode) from public.status_koneksi_toko()'), 'MLG,TRP');
  assert.strictEqual(sebagai(STRP, 'select count(*) from penjualan'), '0');
  // Peran kantor: toko tambahan dihapus
  aturPK(['TRP'], 'admin_kantor', 'null');
  assert.strictEqual(tokoLainPK(), '');
  sebagai(OWNER, "select public.atur_pengguna('staf.trp@uji.local', 'Staf Tropodo', 'staf_toko', 'TRP', true, '{}'::text[])");
  ok('beberapa toko per akun: toko tambahan diatur owner (dobel & toko utama diabaikan, toko tak dikenal ditolak, kosong = dicabut, tanpa isian = tetap, peran kantor = dihapus), data & laporan semua tokonya terbuka, toko lain tertutup; pemilik toko + keuangan: Keuangan hanya tokonya termasuk yang khusus owner (pengaturan, jurnal & batal), aturan bank semua toko tetap kantor; staf toko tetap tanpa uang');

  // ---------------------------------------------------------------- Keuangan: pembulatan sisa faktur (migrasi 38)
  {
  const bulat = (uid, id, tgl) => Number(sebagai(uid, `select public.keuangan_ap_pembulatan(${id}${tgl ? `, '${tgl}'` : ''})`));
  const fkNo = (no) => fk('semua').find((f) => f.nomor === no);
  const f002 = fkNo('SI.UJ.002');
  const f003 = fkNo('SI.UJ.003');
  assert.deepStrictEqual([f002.status, f003.status], ['sebagian', 'belum']);
  const sisa002 = Number(f002.sisa);
  assert.strictEqual(q("select nama || '|' || jenis || '|' || saldo_normal from akun where kode = '4203'"), 'Pembulatan|pendapatan|K');
  // Ditolak: belum dibayar, sisa di atas batas, peran lain; akun Pembulatan tidak bisa dipilih di pembayaran biasa
  assert.throws(() => bulat(UAR, f003.id), /belum dibayar/);
  assert.throws(() => bulat(UAR, f002.id), /lebih dari batas pembulatan/);
  assert.throws(() => bulat(PEMILIK_MLG, f002.id), /owner, admin kantor, dan AR/);
  assert.throws(() => bayar(UAR, { pemasok_id: kkb.id, tanggal: mulaiKu, jumlah: 1, akun: '4203' }), /Pilih sumber pembayaran/);
  // "bulatkan" saat membagi tetapi sisanya masih besar → seluruhnya ditolak (pembayaran tidak tersimpan)
  const nBayar = () => Number(q('select count(*) from pembayaran'));
  const nSebelum = nBayar();
  assert.throws(() => bayar(UAR, { pemasok_id: kkb.id, tanggal: mulaiKu, jumlah: 1000, akun: '1101', bagi: [{ faktur_id: f002.id, jumlah: 1000, bulatkan: true }] }), /lebih dari batas pembulatan/);
  assert.strictEqual(nBayar(), nSebelum);
  // Bayar kurang Rp 0,40 dengan "bulatkan" → lunas; pembulatan = pembayaran akun 4203 sebesar sisa, dibagi ke faktur itu
  const lrKini = () => Object.fromEntries(ku(ADMIN, 'keuangan_laba_rugi', "'TRP'", `'${mulaiKu}'`, `'${hariKu}'`).akun.map((x) => [x.kode, Number(x.nilai)]));
  const nP = nerB();
  const lrP = lrKini();
  const jmlB = r2(sisa002 - 0.4);
  bayar(UAR, { pemasok_id: kkb.id, tanggal: mulaiKu, jumlah: jmlB, akun: '1101', bagi: [{ faktur_id: f002.id, jumlah: jmlB, bulatkan: true }] });
  assert.deepStrictEqual(statusF()['SI.UJ.002'], ['lunas', 0]);
  const pembulatanAktif = () => ku(UAR, 'keuangan_ap_pembayaran', "'TRP'", `'${sebelumKu}'`, `'${hariKu}'`).filter((p) => p.akun === '4203' && !p.dibatalkan_at);
  const pb = pembulatanAktif()[0];
  assert.deepStrictEqual([Number(pb.jumlah), pb.akun_nama, pb.keterangan, pb.tanggal, Number(pb.belum), pb.bagi.map((g) => [g.nomor, Number(g.jumlah)])],
    [0.4, 'Pembulatan', 'Pembulatan faktur SI.UJ.002', mulaiKu, 0, [['SI.UJ.002', 0.4]]]);
  // Jurnal: Utang Usaha / Pembulatan; utang turun sebesar seluruh sisa faktur, kas hanya sebesar yang dibayar; neraca seimbang
  const nQ = nerB();
  assert.deepStrictEqual([r2(nQ['2101'] - nP['2101']), r2(nQ['1101'] - nP['1101'])], [-sisa002, -jmlB]);
  assert.strictEqual(r2(lrKini()['4203'] - lrP['4203']), 0.4);
  assert.strictEqual(NK.susunNeraca(ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${hariKu}'`)).selisih, 0);
  const jrB = ku(ADMIN, 'keuangan_jurnal', "'TRP'", `'${mulaiKu}'`, `'${mulaiKu}'`).find((j) => j.rujukan === `BYR-${String(pb.id).padStart(5, '0')}`);
  assert.deepStrictEqual(jrB.baris.map((b) => [b.akun, Number(b.debit), Number(b.kredit)]).sort(), [['2101', 0.4, 0], ['4203', 0, 0.4]]);
  // Batal pembagian pembulatan (AR): pembayaran pembulatannya ikut batal, faktur kembali sebagian Rp 0,40
  sebagai(UAR, `select public.keuangan_ap_batal_bagi(${pb.bagi[0].id}, 'salah bulat')`);
  assert.deepStrictEqual(statusF()['SI.UJ.002'], ['sebagian', 0.4]);
  assert.strictEqual(q(`select (dibatalkan_at is not null)::text || '|' || alasan_batal from pembayaran where id = ${pb.id}`), 'true|salah bulat');
  assert.strictEqual(pembulatanAktif().length, 0);
  assert.strictEqual(r2(nerB()['2101'] - nP['2101']), -jmlB);
  // Tombol "Bulatkan sisa": tanggal ke depan ditolak; tanpa tanggal = tanggal pembayaran terakhir faktur itu; yang lunas ditolak
  assert.throws(() => bulat(UAR, f002.id, hariKu), /belum terjadi/);
  const pb2 = bulat(UAR, f002.id);
  assert.strictEqual(q(`select tanggal || '|' || jumlah || '|' || akun || '|' || keterangan from pembayaran where id = ${pb2}`), `${mulaiKu}|0.40|4203|Pembulatan faktur SI.UJ.002`);
  assert.deepStrictEqual(statusF()['SI.UJ.002'], ['lunas', 0]);
  assert.throws(() => bulat(UAR, f002.id), /sudah lunas/);
  // "bulatkan" pada faktur yang dibayar penuh tidak membuat pembulatan; pembagian tanpa "bulatkan" tetap seperti dulu
  bayar(UAR, { pemasok_id: kkb.id, tanggal: mulaiKu, jumlah: Number(f003.sisa), akun: '1101', bagi: [{ faktur_id: f003.id, jumlah: Number(f003.sisa), bulatkan: true }] });
  assert.deepStrictEqual(statusF()['SI.UJ.003'], ['lunas', 0]);
  assert.strictEqual(pembulatanAktif().length, 1);
  assert.strictEqual(NK.susunNeraca(ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${hariKu}'`)).selisih, 0);
  ok('pembulatan sisa faktur: akun 4203 Pembulatan, hanya sisa kecil dari faktur yang sudah dibayar, "bulatkan" saat membagi (satu transaksi) atau tombol sendiri, jurnal Utang Usaha / Pembulatan, neraca seimbang, batal pembagian = pembulatan ikut batal, hak akses');
  }

  // ---------------------------------------------------------------- Keuangan: aset tetap & penyusutan (migrasi 39)
  {
  const hariIniKu = q('select mb.tgl_wib(now())');
  const iso = (d) => d.toISOString().slice(0, 10);
  // akhir bulan ke-n sesudah bulan tanggal s (n = 0: bulan itu sendiri)
  const akhirBulan = (s, n = 0) => { const d = new Date(`${s}T00:00:00Z`); return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0))); };
  // banyaknya bulan penyusutan (perolehan p, umur u) yang akhir bulannya di antara dari..sampai dan sebelum tanggal lepas
  const bulanSusut = (p, u, dari, sampai, lepas) => Array.from({ length: u }, (_, i) => akhirBulan(p, i))
    .filter((t) => t >= dari && t <= sampai && (!lepas || t < lepas)).length;
  const perJauh = akhirBulan(hariKu, 3);
  const daftarAset = (uid = ADMIN, per = perJauh) => ku(uid, 'keuangan_aset', "'TRP'", `'${per}'`);
  const simpanAset = (uid, d, toko = 'TRP') => Number(sebagai(uid, `select public.keuangan_aset_simpan('${toko}', ${lit(d)})`));
  const lepasAset = (uid, id, tgl, ket) => sebagai(uid, `select public.keuangan_aset_lepas(${id}, ${tgl ? `'${tgl}'` : 'null'}, ${ket === null ? 'null' : `'${ket}'`})`);
  const batalAset = (uid, id, alasan) => sebagai(uid, `select public.keuangan_aset_batal(${id}, '${alasan}')`);
  const nerJauh = () => { const n = ku(ADMIN, 'keuangan_neraca', "'TRP'", `'${perJauh}'`); return { akun: Object.fromEntries(n.akun.map((a) => [a.kode, Number(a.saldo)])), selisih: NK.susunNeraca(n).selisih }; };
  const lrJauh = () => Object.fromEntries(ku(ADMIN, 'keuangan_laba_rugi', "'TRP'", `'${mulaiKu}'`, `'${perJauh}'`).akun.map((x) => [x.kode, Number(x.nilai)]));
  const jurnalAset = () => ku(ADMIN, 'keuangan_jurnal', "'TRP'", `'${mulaiKu}'`, `'${perJauh}'`).filter((j) => j.sumber === 'aset');
  const barisJ = (j) => j.baris.map((b) => [b.akun, Number(b.debit), Number(b.kredit)]).sort();
  const beda = (a, b, kode) => r2(a[kode] - b[kode]);
  assert.strictEqual(q("select string_agg(kode || ' ' || nama || ' ' || jenis, ', ' order by kode) from akun where kode in ('1503', '6113')"), '1503 Kendaraan aset, 6113 Rugi Pelepasan Aset biaya');
  const n0 = nerJauh();
  const lr0 = lrJauh();
  const d0 = daftarAset();
  assert.deepStrictEqual([d0.aset, d0.tanggal_mulai, d0.per], [[], mulaiKu, perJauh]);

  // Hak akses & isian yang ditolak
  const tglA = q(`select (date '${mulaiKu}' - interval '14 months')::date`);
  const asetA = { nama: ' Rak gondola ', akun: '1501', tanggal_perolehan: tglA, harga: 12000000, umur_bulan: 24, keterangan: 'beli sebelum buka' };
  assert.throws(() => simpanAset(UAR, asetA), /owner dan admin kantor/);
  assert.throws(() => simpanAset(PEMILIK_MLG, asetA), /owner dan admin kantor/);
  assert.throws(() => daftarAset(UAR), /owner dan admin kantor/);
  assert.throws(() => simpanAset(ADMIN, asetA, 'ZZZ'), /belum aktif/);
  assert.throws(() => simpanAset(ADMIN, { ...asetA, nama: ' ' }), /Nama aset/);
  assert.throws(() => simpanAset(ADMIN, { ...asetA, akun: '1101' }), /Pilih jenis aset/);
  assert.throws(() => simpanAset(ADMIN, { ...asetA, akun: '1509' }), /Pilih jenis aset/);
  assert.throws(() => simpanAset(ADMIN, { ...asetA, tanggal_perolehan: hariKu }), /belum terjadi/);
  assert.throws(() => simpanAset(ADMIN, { ...asetA, harga: 0 }), /Harga perolehan/);
  assert.throws(() => simpanAset(ADMIN, { ...asetA, nilai_sisa: 12000000 }), /Nilai sisa/);
  for (const u of [0, 2.5, 601]) assert.throws(() => simpanAset(ADMIN, { ...asetA, umur_bulan: u }), /1 sampai 600/);
  assert.throws(() => simpanAset(ADMIN, { ...asetA, akun_bayar: '1103' }), /tidak dikenal/);
  assert.throws(() => simpanAset(ADMIN, { ...asetA, akun_bayar: '1101' }), /sebelum tanggal mulai pembukuan/);

  // Aset A: dibeli 14 bulan sebelum pembukuan (pembelian tidak dijurnal), Rp 12 juta ÷ 24 bulan = Rp 500.000 per bulan
  const idA = simpanAset(ADMIN, asetA);
  const jurnalA = bulanSusut(tglA, 24, mulaiKu, perJauh);
  assert.ok(jurnalA >= 3 && jurnalA < 24);
  const dA = daftarAset();
  const a1 = dA.aset[0];
  assert.deepStrictEqual([a1.id, a1.nama, a1.akun_nama, a1.akun_bayar, Number(a1.per_bulan), a1.selesai, a1.bulan_jalan, Number(a1.akumulasi), Number(a1.sebelum_mulai), a1.dibuat_oleh !== null],
    [idA, 'Rak gondola', 'Inventaris Toko', null, 500000, akhirBulan(tglA, 23), bulanSusut(tglA, 24, '0000', perJauh), bulanSusut(tglA, 24, '0000', perJauh) * 500000,
      bulanSusut(tglA, 24, '0000', sebelumKu) * 500000, true]);
  assert.strictEqual(r2(Number(dA.buku_akumulasi) - Number(d0.buku_akumulasi)), jurnalA * 500000);
  assert.strictEqual(Number(dA.buku_harga), Number(d0.buku_harga));
  const nA = nerJauh();
  const lrA = lrJauh();
  assert.deepStrictEqual([beda(nA.akun, n0.akun, '1509'), beda(nA.akun, n0.akun, '1501'), beda(lrA, lr0, '6109'), nA.selisih], [jurnalA * 500000, 0, jurnalA * 500000, 0]);
  const jA = jurnalAset();
  assert.strictEqual(jA.length, jurnalA);
  const bulanMulai = akhirBulan(tglA, Array.from({ length: 24 }, (_, i) => akhirBulan(tglA, i)).findIndex((t) => t >= mulaiKu));
  assert.deepStrictEqual([jA[0].tanggal, jA[0].rujukan, jA[0].jurnal_id, barisJ(jA[0])],
    [bulanMulai, `SST-${bulanMulai.slice(0, 4)}${bulanMulai.slice(5, 7)}`, null, [['1509', 0, 500000], ['6109', 500000, 0]]]);
  assert.match(jA[0].baris[0].keterangan, /^Penyusutan aset tetap /);
  // Per tanggal sebelum akhir bulan berjalan: bulan itu belum disusutkan
  assert.strictEqual(daftarAset(ADMIN, hariIniKu).aset[0].bulan_jalan, bulanSusut(tglA, 24, '0000', hariIniKu));
  // Jadwal: 24 bulan, akumulasi akhir = harga, bulan sebelum pembukuan tidak dijurnal
  const jdA = ku(ADMIN, 'keuangan_aset_jadwal', idA);
  assert.deepStrictEqual([jdA.length, jdA[0].tanggal, jdA[0].dijurnal, Number(jdA[23].akumulasi), Number(jdA[23].nilai_buku), jdA[23].dijurnal, jdA.filter((x) => x.dijurnal)[0].tanggal],
    [24, akhirBulan(tglA), false, 12000000, 0, true, bulanMulai]);
  assert.throws(() => ku(UAR, 'keuangan_aset_jadwal', idA), /owner dan admin kantor/);

  // Aset B: dibeli tunai pada hari pertama pembukuan, ada nilai sisa & pecahan → bulan terakhir mengambil sisa pembagian
  const idB = simpanAset(OWNER, { nama: 'Motor antar', akun: '1503', tanggal_perolehan: mulaiKu, harga: 3600000.5, nilai_sisa: 600000, umur_bulan: 36, akun_bayar: '1101' });
  const jdB = ku(ADMIN, 'keuangan_aset_jadwal', idB);
  assert.deepStrictEqual([jdB.length, Number(jdB[0].nilai), Number(jdB[35].nilai), Number(jdB[35].akumulasi), Number(jdB[35].nilai_buku), jdB[0].dijurnal],
    [36, 83333.34, r2(3000000.5 - 83333.34 * 35), 3000000.5, 600000, true]);
  const jurnalB = bulanSusut(mulaiKu, 36, mulaiKu, perJauh);
  const nB = nerJauh();
  assert.deepStrictEqual([beda(nB.akun, nA.akun, '1503'), beda(nB.akun, nA.akun, '1101'), beda(nB.akun, nA.akun, '1509'), nB.selisih], [3600000.5, -3600000.5, r2(jurnalB * 83333.34), 0]);
  const jBeli = jurnalAset().find((j) => j.rujukan === `AT-${String(idB).padStart(5, '0')}`);
  assert.deepStrictEqual([jBeli.tanggal, barisJ(jBeli), jBeli.baris[0].keterangan], [mulaiKu, [['1101', 0, 3600000.5], ['1503', 3600000.5, 0]], 'Perolehan aset: Motor antar']);
  const dB = daftarAset();
  assert.strictEqual(r2(Number(dB.buku_harga) - Number(d0.buku_harga)), 3600000.5);
  assert.deepStrictEqual(dB.aset.map((x) => x.id), [idA, idB]);

  // Pelepasan: berhenti disusutkan mulai bulan itu; akumulasi & harga keluar dari neraca, nilai buku menjadi rugi pelepasan
  assert.throws(() => lepasAset(UAR, idB, hariIniKu, 'Dijual'), /owner dan admin kantor/);
  assert.throws(() => lepasAset(ADMIN, idB, hariKu, 'Dijual'), /belum terjadi/);
  assert.throws(() => lepasAset(ADMIN, idB, sebelumKu, 'Dijual'), /sebelum tanggal perolehan/);
  assert.throws(() => lepasAset(ADMIN, idA, sebelumKu, 'Dijual'), /sebelum tanggal mulai pembukuan/);
  assert.throws(() => lepasAset(ADMIN, idB, hariIniKu, ' '), /Keterangan pelepasan/);
  assert.throws(() => lepasAset(OWNER, idB, null, null), /belum dilepas/);
  lepasAset(ADMIN, idB, hariIniKu, 'Dijual');
  const akmB = r2(bulanSusut(mulaiKu, 36, mulaiKu, perJauh, hariIniKu) * 83333.34);
  const nL = nerJauh();
  const lrL = lrJauh();
  assert.deepStrictEqual([beda(nL.akun, nA.akun, '1503'), beda(nL.akun, nA.akun, '1509'), beda(nL.akun, nA.akun, '1101'), beda(lrL, lrA, '6109'), beda(lrL, lrA, '6113'), nL.selisih],
    [0, 0, -3600000.5, akmB, r2(3600000.5 - akmB), 0]);
  const jLepas = jurnalAset().find((j) => j.rujukan === `ATL-${String(idB).padStart(5, '0')}`);
  assert.deepStrictEqual([jLepas.tanggal, barisJ(jLepas).filter((b) => b[0] !== '1509')], [hariIniKu, [['1503', 0, 3600000.5], ['6113', r2(3600000.5 - akmB), 0]]]);
  const bL = daftarAset().aset.find((x) => x.id === idB);
  assert.deepStrictEqual([bL.tanggal_lepas, bL.keterangan_lepas, Number(bL.akumulasi)], [hariIniKu, 'Dijual', akmB]);
  assert.throws(() => lepasAset(ADMIN, idB, hariIniKu, 'Dijual'), /sudah dilepas/);
  // Batal pelepasan hanya owner: aset kembali disusutkan
  assert.throws(() => lepasAset(ADMIN, idB, null, null), /Hanya owner/);
  lepasAset(OWNER, idB, null, null);
  assert.deepStrictEqual(nerJauh(), nB);

  // Batal aset (salah input) hanya owner, dengan alasan: semua jurnalnya hilang dari laporan
  assert.throws(() => batalAset(ADMIN, idB, 'salah'), /Hanya owner/);
  assert.throws(() => batalAset(OWNER, idB, ' '), /Alasan pembatalan/);
  batalAset(OWNER, idB, 'salah input');
  assert.deepStrictEqual(nerJauh(), nA);
  assert.throws(() => batalAset(OWNER, idB, 'lagi'), /sudah dibatalkan/);
  assert.throws(() => lepasAset(ADMIN, idB, hariIniKu, 'Dijual'), /sudah dibatalkan/);
  const bX = daftarAset().aset.find((x) => x.id === idB);
  assert.deepStrictEqual([bX.alasan_batal, Number(bX.akumulasi), bX.bulan_jalan, jurnalAset().length], ['salah input', 0, 0, jurnalA]);
  ok('aset tetap & penyusutan: garis lurus per bulan mulai bulan perolehan (bulan terakhir mengambil sisa pembagian, nilai sisa), jurnal Penyusutan / Akumulasi per akhir bulan sejak pembukuan, perolehan tunai dijurnal & yang sudah dicatat tidak, pelepasan → rugi pelepasan, batal pelepasan & batal aset (owner), pembanding saldo buku, isian & hak akses');
  }

  // ---------------------------------------------------------------- Stok Shopee untuk semua pengguna (migrasi 40)
  {
  const shp = (uid) => JSON.parse(sebagai(uid, 'select public.stok_shopee()'));
  // Dua toko punya stok Shopee, satu barang minus; barang 0 tidak ikut
  const skuS = q("select string_agg(sku, ',' order by sku) from (select sku from produk order by sku limit 2) x").split(',');
  q('update stok_toko set shopee = 0');
  q(`delete from stok_toko where kode_toko = 'MLG' and sku in ('${skuS[0]}', '${skuS[1]}')`);
  q(`insert into stok_toko (kode_toko, sku, shopee, per_waktu) values ('MLG', '${skuS[0]}', 4, now()), ('MLG', '${skuS[1]}', -1, now())`);
  q("update stok_toko set shopee = 7 where kode_toko = 'TRP' and sku = (select min(sku) from stok_toko where kode_toko = 'TRP')");
  const skuTrp = q("select min(sku) from stok_toko where kode_toko = 'TRP'");
  const d = shp(OWNER);
  assert.deepStrictEqual(d.baris.map((b) => [b.kode_toko, b.sku, Number(b.shopee)]).sort(), [['MLG', skuS[0], 4], ['MLG', skuS[1], -1], ['TRP', skuTrp, 7]].sort());
  assert.deepStrictEqual(Object.keys(d.baris[0]).sort(), ['barcode', 'kategori', 'kode_toko', 'merk', 'nama', 'shopee', 'sku']);   // tanpa harga & stok lokasi lain
  assert.strictEqual(d.baris.find((b) => b.kode_toko === 'TRP').nama, q(`select coalesce(nullif(pt.nama, ''), p.nama) from stok_toko s left join produk_toko pt on pt.kode_toko = s.kode_toko and pt.sku = s.sku
    left join produk p on p.sku = s.sku where s.kode_toko = 'TRP' and s.sku = '${skuTrp}'`));
  // Semua toko aktif tercantum dengan waktu stoknya (toko tanpa kiriman = kosong)
  assert.deepStrictEqual(d.toko.map((t) => t.kode), q("select string_agg(kode, ',' order by kode) from toko where aktif").split(','));
  const tTrp = d.toko.find((t) => t.kode === 'TRP');
  assert.strictEqual(q(`select (max(per_waktu) = '${tTrp.per_waktu}'::timestamptz)::text from stok_toko where kode_toko = 'TRP'`), 'true');
  assert.ok(d.toko.some((t) => t.per_waktu === null) || Number(q('select count(*) from toko t where t.aktif and not exists (select 1 from stok_toko s where s.kode_toko = t.kode)')) === 0);
  // Semua peran melihat data yang sama, termasuk toko lain; stok_toko sendiri tetap tertutup untuk toko lain
  for (const uid of [ADMIN, PURCH, PEMILIK_MLG, STRP, UAR, PK]) assert.deepStrictEqual(shp(uid), d);
  assert.strictEqual(Number(sebagai(STRP, "select count(*) from stok_toko where kode_toko = 'MLG'")), 0);
  assert.strictEqual(Number(sebagai(UAR, 'select count(*) from stok_toko')), 0);
  // Tanpa akun aktif ditolak; toko nonaktif tidak ikut
  assert.throws(() => shp('00000000-0000-0000-0000-0000000000ff'), /Akses ditolak/);
  assert.throws(() => q('set role anon; select public.stok_shopee()'), /permission denied/);
  q("update toko set aktif = false where kode = 'MLG'");
  assert.deepStrictEqual(shp(STRP).baris.map((b) => b.kode_toko), ['TRP']);
  assert.ok(!shp(STRP).toko.some((t) => t.kode === 'MLG'));
  q("update toko set aktif = true where kode = 'MLG'");
  ok('stok Shopee: semua peran (owner, admin, purchasing, pemilik toko, staf toko, AR) melihat stok Gudang Shopee semua toko aktif dengan waktu datanya, hanya jumlah (tanpa harga), barang 0 tidak ikut, tanpa akun ditolak, stok_toko tetap tertutup untuk toko lain');
  }

  // ---------------------------------------------------------------- Peran shopee: hanya cek stok & stok Shopee (migrasi 41-42)
  {
  const USH = '00000000-0000-0000-0000-0000000000a9';
  q(`insert into auth.users (id, email) values ('${USH}', 'shopee@uji.local')`);
  assert.throws(() => sebagai(ADMIN, "select public.atur_pengguna('shopee@uji.local', 'Admin Shopee', 'shopee', null, true)"), /Hanya owner/);
  sebagai(OWNER, "select public.atur_pengguna('shopee@uji.local', 'Admin Shopee', 'shopee', null, true)");
  const sy = JSON.parse(sebagai(USH, 'select public.saya()'));
  assert.deepStrictEqual([sy.peran, sy.kode_toko], ['shopee', null]);
  const hitung = (uid, sql) => Number(sebagai(uid, sql));
  // Terbuka: stok & daftar barang semua toko, cari stok, daftar toko, stok Shopee, minta data terbaru
  const nStok = Number(q('select count(*) from stok_toko'));
  assert.ok(Number(q('select count(distinct kode_toko) from stok_toko')) >= 2 && nStok > 0);
  assert.strictEqual(hitung(USH, 'select count(*) from stok_toko'), nStok);
  assert.strictEqual(hitung(USH, 'select count(*) from produk_toko'), Number(q('select count(*) from produk_toko')));
  assert.strictEqual(hitung(USH, 'select count(*) from public.laporan_stok_produk(null, null, 5000)'), Math.min(nStok, 5000));
  assert.strictEqual(hitung(USH, "select count(*) from public.laporan_stok_produk(null, 'TRP', 5000)"), Number(q("select count(*) from stok_toko where kode_toko = 'TRP'")));
  assert.ok(JSON.parse(sebagai(USH, 'select public.pilihan_filter_stok()')).kategori.length > 0);
  assert.strictEqual(hitung(USH, 'select count(*) from public.status_koneksi_toko()'), Number(q('select count(*) from toko')));
  assert.deepStrictEqual(JSON.parse(sebagai(USH, 'select public.stok_shopee()')), JSON.parse(sebagai(OWNER, 'select public.stok_shopee()')));
  assert.strictEqual(hitung(USH, 'select public.minta_update_toko()'), Number(q('select count(*) from toko where aktif')));
  assert.strictEqual(hitung(USH, "select public.minta_update_toko('MLG')"), 1);
  assert.strictEqual(q("select minta_update_oleh from toko_status where kode_toko = 'MLG'"), 'Admin Shopee');
  // Tertutup: penjualan, uang, harga beli, dokumen stok, master kantor, pengguna lain, keuangan; tidak bisa mengubah stok
  for (const t of ['penjualan', 'shift', 'pembatalan_nota', 'pesanan_toko', 'mutasi_toko', 'penerimaan_toko', 'stok_opname', 'stok_toko_riwayat', 'toko_status',
    'produk', 'harga_beli', 'opname_kantor', 'faktur', 'pembayaran', 'jurnal', 'aset_tetap']) {
    assert.ok(Number(q(`select count(*) from ${t}`)) >= 0);
    let n;
    try { n = hitung(USH, `select count(*) from ${t}`); } catch (e) { assert.match(String(e.message || e), /permission denied/, t); n = 0; }
    assert.strictEqual(n, 0, `peran shopee tidak boleh membaca ${t}`);
  }
  assert.strictEqual(hitung(USH, 'select count(*) from pengguna'), 1);
  assert.throws(() => sebagai(USH, `select public.keuangan_neraca('TRP', '${q('select mb.tgl_wib(now())')}')`), /owner dan admin kantor/);
  assert.throws(() => sebagai(USH, "select public.buat_opname_kantor('TRP', 'x', '[]'::jsonb)"), /./);
  const stokSblm = q("select md5(string_agg(kode_toko || sku || display || gudang || bs || shopee, ',' order by kode_toko, sku)) from stok_toko");
  try { sebagai(USH, 'update stok_toko set shopee = 99, display = 99'); } catch (e) { assert.match(String(e.message || e), /permission denied|row-level security/); }
  try { sebagai(USH, "delete from stok_toko where kode_toko = 'TRP'"); } catch (e) { assert.match(String(e.message || e), /permission denied|row-level security/); }
  assert.strictEqual(q("select md5(string_agg(kode_toko || sku || display || gudang || bs || shopee, ',' order by kode_toko, sku)) from stok_toko"), stokSblm);
  // Peran lain tidak berubah: staf toko hanya tokonya, AR tanpa toko dan tidak boleh minta data
  assert.strictEqual(hitung(STRP, "select count(*) from stok_toko where kode_toko = 'MLG'"), 0);
  assert.strictEqual(hitung(STRP, 'select count(*) from public.status_koneksi_toko()'), JSON.parse(sebagai(STRP, 'select public.saya()')).toko_lain.length + 1);
  assert.strictEqual(hitung(UAR, 'select count(*) from public.status_koneksi_toko()'), 0);
  assert.throws(() => sebagai(UAR, 'select public.minta_update_toko()'), /hanya untuk toko Anda sendiri/);
  assert.strictEqual(hitung(OWNER, 'select public.minta_update_toko()'), Number(q('select count(*) from toko where aktif')));
  ok('peran shopee: dibuat owner tanpa toko; membaca stok & daftar barang semua toko, cari stok, daftar toko, stok Shopee, minta data terbaru; penjualan, uang, harga beli, dokumen stok, master kantor & keuangan tertutup; tidak bisa mengubah stok; staf toko & AR tidak berubah');
  }

  console.log(`\n${lulus} uji lulus`);
})().catch((e) => { console.error('\n✗', e && (e.stack || e.message)); process.exit(1); });
