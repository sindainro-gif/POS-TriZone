'use strict';
// Uji logika bisnis tanpa Electron: node test/services.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Database } = require('../src/db');
const { createServices, localNow } = require('../src/services');

let passed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (e) { console.error('  ✗', name, '\n   ', e.message); process.exitCode = 1; }
}
const throwsMsg = (fn, re) => assert.throws(fn, (e) => re.test(e.message), `harus gagal dengan ${re}`);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-test-'));
  const file = path.join(dir, 'pos.db');
  const db = await Database.open(file);
  const svc = createServices(db);

  await t('import produk dari baris template', () => {
    const r = svc.importRows([
      { Barcode: 8991234567890, SKU: 'MNM-001', Nama_Barang: 'Air Mineral 600ml', Merk: 'Segar', Kategori: 'Minuman', Harga_Jual: 3500, Satuan_Masuk: 'Dus', Rasio_Isi_Dus: 24, Stok_Awal_Toko: 10, Stok_Awal_Gudang: 48, Stok_Awal_BS: 1, Min_Alert_Toko: 12 },
      { Barcode: '8997654321098', SKU: 'SNK-010', Nama_Barang: 'Keripik', Harga_Jual: 'Rp 11.500', Rasio_Isi_Dus: 40 },
      { Barcode: '8991234567890', SKU: 'DUP-1', Nama_Barang: 'Duplikat', Harga_Jual: 1 },
      { Barcode: '123', SKU: 'BAD-1', Nama_Barang: 'Harga salah', Harga_Jual: 'abc' },
      { Barcode: '', SKU: '', Nama_Barang: '', Harga_Jual: '' },
    ]);
    assert.strictEqual(r.inserted, 2);
    assert.strictEqual(r.errors.length, 2, r.errors.join('; '));
    const p = svc.findByCode({ code: '8991234567890' });
    assert.strictEqual(p.sku, 'MNM-001');
    assert.deepStrictEqual([p.floor_stock, p.warehouse_stock, p.damaged_stock, p.min_floor_alert], [10, 48, 1, 12]);
    assert.strictEqual(svc.getProduct('SNK-010').unit_price, 11500);
  });

  await t('import ulang memperbarui master tanpa mengubah stok', () => {
    const r = svc.importRows([{ Barcode: '8991234567890', SKU: 'MNM-001', Nama_Barang: 'Air Mineral 600 ml', Harga_Jual: 4000, Stok_Awal_Toko: 999 }]);
    assert.strictEqual(r.updated, 1);
    const p = svc.getProduct('MNM-001');
    assert.strictEqual(p.unit_price, 4000);
    assert.strictEqual(p.floor_stock, 10);
  });

  await t('kasir tidak bisa jual tanpa shift', () => {
    throwsMsg(() => svc.checkout({ items: [{ sku: 'MNM-001', qty: 1 }], payment_method: 'Tunai', cash_received: 5000 }), /Shift belum dibuka/);
  });

  await t('buka shift & jual memotong hanya display toko', () => {
    svc.openShift({ cashier_name: 'Rina', initial_cash: '200.000' });
    const r = svc.checkout({ items: [{ sku: 'MNM-001', qty: 3 }, { sku: 'MNM-001', qty: 2 }], payment_method: 'Tunai', cash_received: 50000 });
    assert.strictEqual(r.total, 20000);
    assert.deepStrictEqual(r.short, []); // stok cukup → tidak masuk daftar habis
    assert.strictEqual(r.change, 30000);
    assert.match(r.receipt_no, /^INV-\d{8}-0001$/);
    const p = svc.getProduct('MNM-001');
    assert.deepStrictEqual([p.floor_stock, p.warehouse_stock, p.damaged_stock], [5, 48, 1]);
  });

  await t('display toko kurang tetap boleh dijual: display toko minus, Gudang & BS tidak tersentuh', () => {
    svc.importRows([{ Barcode: '555', SKU: 'BS-ONLY', Nama_Barang: 'Gelas Kaca', Harga_Jual: 1000, Stok_Awal_Gudang: 6, Stok_Awal_BS: 10 }]);
    const r = svc.checkout({ items: [{ sku: 'BS-ONLY', qty: 1 }], payment_method: 'QRIS' });
    assert.deepStrictEqual(r.short, [{ sku: 'BS-ONLY', name: 'Gelas Kaca', floor_stock: -1 }]);
    const p = svc.getProduct('BS-ONLY');
    assert.deepStrictEqual([p.floor_stock, p.warehouse_stock, p.damaged_stock], [-1, 6, 10]);
  });

  await t('Saran Restock: merah & paling atas hanya untuk barang habis/minus karena terjual', () => {
    svc.importRows([{ Barcode: '556', SKU: 'ZERO', Nama_Barang: 'Aaa Belum Dipajang', Harga_Jual: 500, Stok_Awal_Gudang: 3 }]);
    const low = svc.lowStock({});
    assert.deepStrictEqual([low[0].sku, low[0].floor_stock, low[0].sold_out], ['BS-ONLY', -1, true]);
    const zero = low.find((p) => p.sku === 'ZERO');
    assert.strictEqual(zero.sold_out, false); // display toko 0 dari import, belum pernah terjual → tidak merah
    assert.strictEqual(low.filter((p) => p.sold_out).length, 1);
    // Isi rak → tanda habis hilang
    svc.createTransfer({ sku: 'BS-ONLY', from_zone: 'warehouse', to_zone: 'floor', qty: 3 });
    assert.ok(!svc.lowStock({}).some((p) => p.sold_out));
    // Habis lagi karena terjual (sampai tepat 0) → merah lagi
    svc.checkout({ items: [{ sku: 'BS-ONLY', qty: 2 }], payment_method: 'QRIS' });
    assert.deepStrictEqual(svc.lowStock({}).filter((p) => p.sold_out).map((p) => [p.sku, p.floor_stock]), [['BS-ONLY', 0]]);
  });

  await t('import format "data item": Kode Item = SKU & barcode, Jenis = kategori, Stok → Gudang Utama (boleh minus)', () => {
    const rows = [
      { 'Kode Item': 'YY0312', 'Nama Item': 'Tempat Nasi Yoyo', Jenis: 'SPECIAL', Rak: '', Stok: '10', __EMPTY: '', Satuan: 'PCS', 'Harga Jual': '7500' },
      { 'Kode Item': 'AL0002', 'Nama Item': 'Celengan L AL', Jenis: 'HOUSEWARE', Rak: '', Stok: '-3', __EMPTY: '', Satuan: 'PCS', 'Harga Jual': '0' },
    ];
    const r = svc.importRows(rows);
    assert.deepStrictEqual([r.format, r.inserted, r.updated, r.errors], ['data item', 2, 0, []]);
    const a = svc.getProduct('YY0312');
    assert.deepStrictEqual([a.barcode, a.name, a.category, a.unit_price, a.floor_stock, a.warehouse_stock], ['YY0312', 'Tempat Nasi Yoyo', 'SPECIAL', 7500, 0, 10]);
    const b = svc.getProduct('AL0002');
    assert.deepStrictEqual([b.unit_price, b.warehouse_stock], [0, -3]);
    assert.strictEqual(svc.findByCode({ code: 'YY0312' }).sku, 'YY0312'); // bisa langsung di-scan
    // Import ulang: nama/harga diperbarui, stok & barcode yang sudah diganti tetap
    svc.saveProduct({ product: { ...a, barcode: '8990000000017' } });
    const r2 = svc.importRows([{ ...rows[0], 'Nama Item': 'Tempat Nasi Yoyo Besar', Stok: '99', 'Harga Jual': '8000' }]);
    assert.deepStrictEqual([r2.inserted, r2.updated], [0, 1]);
    const a2 = svc.getProduct('YY0312');
    assert.deepStrictEqual([a2.name, a2.unit_price, a2.warehouse_stock, a2.barcode], ['Tempat Nasi Yoyo Besar', 8000, 10, '8990000000017']);
    throwsMsg(() => svc.importRows([{ Kode: 'X', Nama: 'Y' }]), /Kode Item, Nama Item, dan Harga Jual/);
  });

  await t('uang tunai kurang ditolak', () => {
    throwsMsg(() => svc.checkout({ items: [{ sku: 'MNM-001', qty: 1 }], payment_method: 'Tunai', cash_received: 100 }), /kurang/);
  });

  await t('mutasi gudang → toko, toko → BS; retur BS → supplier', () => {
    svc.createTransfer({ sku: 'MNM-001', from_zone: 'warehouse', to_zone: 'floor', qty: 24, reason: 'Restock harian' });
    svc.createTransfer({ sku: 'MNM-001', from_zone: 'floor', to_zone: 'damaged', qty: 2, reason: 'Pecah terinjak' });
    svc.createReturnDoc({ from_zone: 'damaged', supplier_name: 'PT Segar', items: [{ sku: 'MNM-001', qty: 3 }], reason: 'Retur pabrik' });
    const p = svc.getProduct('MNM-001');
    assert.deepStrictEqual([p.floor_stock, p.warehouse_stock, p.damaged_stock], [27, 24, 0]);
    assert.strictEqual(svc.listTransfers().length, 4); // + 1 mutasi isi rak di tes Saran Restock
  });

  await t('mutasi Display Toko / Gudang Utama → Gudang BS boleh membuat stok asal minus; batal mengembalikan stok', async () => {
    const s = createServices(await Database.open(null));
    s.saveUser({ name: 'Bos', role: 'admin', pin: '121212' });
    s.importRows([{ Barcode: '8990000000017', SKU: 'BS-M', Nama_Barang: 'Barang Minus', Harga_Jual: 1000, Stok_Awal_Toko: 2, Stok_Awal_Gudang: 3, Stok_Awal_Shopee: 1 }]);
    const stok = () => { const p = s.getProduct('BS-M'); return [p.floor_stock, p.warehouse_stock, p.damaged_stock, p.shopee_stock]; };
    const d = s.createTransferDoc({ from_zone: 'floor', to_zone: 'damaged', items: [{ sku: 'BS-M', qty: 5 }] });
    assert.deepStrictEqual(stok(), [-3, 3, 5, 1]);
    s.createTransferDoc({ from_zone: 'warehouse', to_zone: 'damaged', items: [{ sku: 'BS-M', qty: 4 }] });
    assert.deepStrictEqual(stok(), [-3, -1, 9, 1]);
    s.createTransferDoc({ from_zone: 'floor', to_zone: 'damaged', items: [{ sku: 'BS-M', qty: 1 }] }); // sudah minus pun tetap boleh
    assert.deepStrictEqual(stok(), [-4, -1, 10, 1]);
    throwsMsg(() => s.createTransferDoc({ from_zone: 'shopee', to_zone: 'damaged', items: [{ sku: 'BS-M', qty: 2 }] }), /tidak cukup/); // arah lain tetap ditolak
    s.cancelTransferDoc({ id: d.id, reason: 'uji', approver_pin: '121212' });
    assert.deepStrictEqual(stok(), [1, -1, 5, 1]);
  });

  await t('mutasi melebihi stok asal ditolak & arah tidak valid ditolak', () => {
    throwsMsg(() => svc.createTransfer({ sku: 'MNM-001', from_zone: 'warehouse', to_zone: 'floor', qty: 99999 }), /tidak cukup/);
    throwsMsg(() => svc.createTransfer({ sku: 'MNM-001', from_zone: 'floor', to_zone: 'warehouse', qty: 99999 }), /tidak cukup/);
    // Gudang BS → Supplier pindah ke menu Retur Barang: tidak bisa lewat Mutasi
    throwsMsg(() => svc.createTransfer({ sku: 'MNM-001', from_zone: 'damaged', to_zone: 'supplier', qty: 1 }), /Arah mutasi tidak valid/);
    throwsMsg(() => svc.createTransfer({ sku: 'MNM-001', from_zone: 'damaged', to_zone: 'floor', qty: 1 }), /Arah mutasi tidak valid/);
    // Arah yang sudah dihapus dari menu Mutasi juga ditolak
    throwsMsg(() => svc.createTransfer({ sku: 'MNM-001', from_zone: 'customer', to_zone: 'damaged', qty: 1 }), /Arah mutasi tidak valid/);
    throwsMsg(() => svc.createTransfer({ sku: 'MNM-001', from_zone: 'damaged', to_zone: 'disposed', qty: 1 }), /Arah mutasi tidak valid/);
    assert.ok(!svc.meta().directions.some((d) => (d.from === 'customer' && d.to === 'damaged') || d.to === 'disposed' || d.to === 'supplier'));
    assert.strictEqual(svc.getProduct('MNM-001').damaged_stock, 0);
  });

  await t('form mutasi multi-barang: satu nomor, SKU sama digabung', () => {
    svc.importRows([
      { Barcode: '7770000000011', SKU: 'TF-A', Nama_Barang: 'Mutasi Uji A', Harga_Jual: 1000, Stok_Awal_Gudang: 20 },
      { Barcode: '7770000000028', SKU: 'TF-B', Nama_Barang: 'Mutasi Uji B', Harga_Jual: 1000, Stok_Awal_Gudang: 5 },
    ]);
    const d = svc.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', reason: 'Restock pagi', items: [
      { sku: 'TF-A', qty: 3 }, { sku: 'TF-B', qty: 2 }, { sku: 'TF-A', qty: 1 },
    ] });
    assert.match(d.doc_no, /^MT-\d{8}-\d{3}$/);
    assert.deepStrictEqual([d.line_count, d.total_qty, d.items.length], [2, 6, 2]);
    assert.deepStrictEqual(d.items.map((i) => [i.sku, i.qty]), [['TF-A', 4], ['TF-B', 2]]);
    const [a, b] = [svc.getProduct('TF-A'), svc.getProduct('TF-B')];
    assert.deepStrictEqual([a.warehouse_stock, a.floor_stock, b.warehouse_stock, b.floor_stock], [16, 4, 3, 2]);
    const d2 = svc.createTransferDoc({ from_zone: 'floor', to_zone: 'damaged', items: [{ sku: 'TF-A', qty: 1 }] });
    assert.strictEqual(Number(d2.doc_no.slice(-3)), Number(d.doc_no.slice(-3)) + 1);
    assert.strictEqual(svc.listTransferDocs({ q: 'Mutasi Uji B' })[0].id, d.id);
    assert.strictEqual(svc.getTransferDoc({ id: d.id }).reason, 'Restock pagi');
  });

  await t('form mutasi: satuan Coly (qty tetap Biji; coly disimpan sebagai keterangan)', () => {
    svc.importRows([{ Barcode: '7770000000097', SKU: 'TF-C', Nama_Barang: 'Mutasi Coly', Harga_Jual: 1000, Rasio_Isi_Dus: 24, Stok_Awal_Gudang: 500 }]);
    const rows = (d) => d.items.map((i) => [i.sku, i.qty, i.pack_type, i.pack_qty]);
    // 2 Coly isi 24 = 48 Biji berpindah
    const d = svc.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', items: [{ sku: 'TF-C', qty: 48, pack_type: 'Coly', pack_qty: 2 }] });
    assert.deepStrictEqual(rows(d), [['TF-C', 48, 'Coly', 2]]);
    assert.strictEqual(d.total_qty, 48);
    assert.deepStrictEqual([svc.getProduct('TF-C').warehouse_stock, svc.getProduct('TF-C').floor_stock], [452, 48]);
    // Barang sama, satuan sama → coly dijumlahkan; satuan campur → dicatat dalam Biji
    assert.deepStrictEqual(rows(svc.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', items: [
      { sku: 'TF-C', qty: 24, pack_type: 'Coly', pack_qty: 1 }, { sku: 'TF-C', qty: 48, pack_type: 'Coly', pack_qty: 2 }] })), [['TF-C', 72, 'Coly', 3]]);
    assert.deepStrictEqual(rows(svc.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', items: [
      { sku: 'TF-C', qty: 24, pack_type: 'Coly', pack_qty: 1 }, { sku: 'TF-C', qty: 5 }] })), [['TF-C', 29, 'Biji', 29]]);
    // Isi per coly tidak cocok (data barang di layar sudah usang) → jumlah Biji yang tampil tetap dipakai, dicatat Biji
    assert.deepStrictEqual(rows(svc.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', items: [{ sku: 'TF-C', qty: 30, pack_type: 'Coly', pack_qty: 1 }] })), [['TF-C', 30, 'Biji', 30]]);
    // Tanpa keterangan satuan (versi lama / proses internal) → Biji
    assert.deepStrictEqual(rows(svc.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', items: [{ sku: 'TF-C', qty: 7 }] })), [['TF-C', 7, 'Biji', 7]]);
    throwsMsg(() => svc.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', items: [{ sku: 'TF-C', qty: 24, pack_type: 'Coly', pack_qty: 0 }] }), /Jumlah coly/);
    assert.strictEqual(svc.getProduct('TF-C').warehouse_stock, 500 - 48 - 72 - 29 - 30 - 7);
  });

  await t('form mutasi: satu barang kurang stok = seluruh form batal', () => {
    const docs = svc.listTransferDocs().length;
    throwsMsg(() => svc.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', items: [{ sku: 'TF-A', qty: 1 }, { sku: 'TF-B', qty: 999 }] }), /Mutasi Uji B.*tidak cukup/);
    assert.strictEqual(svc.getProduct('TF-A').warehouse_stock, 16);
    assert.strictEqual(svc.listTransferDocs().length, docs);
    throwsMsg(() => svc.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', items: [] }), /minimal satu barang/);
  });

  await t('retur barang ke supplier: dokumen RB-, asal BS / Gudang Utama, riwayat terpisah dari Mutasi, ikut ke kantor', async () => {
    const d3 = await Database.open(null);
    const s = createServices(d3);
    s.importRows([{ Barcode: '7880000000028', SKU: 'RB-A', Nama_Barang: 'Retur Uji', Harga_Jual: 1000, Rasio_Isi_Dus: 12, Stok_Awal_Gudang: 50, Stok_Awal_BS: 30 }]);
    const st = () => { const p = s.getProduct('RB-A'); return [p.warehouse_stock, p.damaged_stock]; };
    const r1 = s.createReturnDoc({ from_zone: 'damaged', supplier_name: ' PT Plastik Jaya ', ref_no: 'SR-001', reason: 'Cacat pabrik',
      items: [{ sku: 'RB-A', qty: 24, pack_type: 'Coly', pack_qty: 2 }, { sku: 'RB-A', qty: 1 }] });
    assert.match(r1.doc_no, /^RB-\d{8}-001$/);
    assert.deepStrictEqual([r1.from_zone, r1.to_zone, r1.supplier_name, r1.ref_no, r1.line_count, r1.total_qty], ['damaged', 'supplier', 'PT Plastik Jaya', 'SR-001', 1, 25]);
    const r2 = s.createReturnDoc({ from_zone: 'warehouse', items: [{ sku: 'RB-A', qty: 10 }] });
    assert.match(r2.doc_no, /-002$/);
    assert.deepStrictEqual(st(), [40, 5]);
    throwsMsg(() => s.createReturnDoc({ from_zone: 'floor', items: [{ sku: 'RB-A', qty: 1 }] }), /Gudang BS atau Gudang Utama/);
    throwsMsg(() => s.createReturnDoc({ from_zone: 'damaged', items: [] }), /minimal satu barang/);
    // Mutasi biasa tetap bernomor MT-, riwayat Mutasi tanpa retur; riwayat Retur hanya dokumen ke Supplier
    const mt = s.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', items: [{ sku: 'RB-A', qty: 1 }] });
    assert.match(mt.doc_no, /^MT-/);
    assert.deepStrictEqual(s.listTransferDocs().map((d) => d.doc_no), [mt.doc_no]);
    assert.deepStrictEqual(s.listTransferDocs({ returns: true }).map((d) => d.doc_no), [r2.doc_no, r1.doc_no]);
    assert.deepStrictEqual(s.listTransferDocs({ returns: true, q: 'plastik' }).map((d) => d.doc_no), [r1.doc_no]);
    assert.deepStrictEqual(s.listTransferDocs({ returns: true, q: 'SR-001' }).map((d) => d.doc_no), [r1.doc_no]);
    assert.deepStrictEqual(s.returnSuppliers(), ['PT Plastik Jaya']);
    // Kantor: supplier & nomor tag karung ikut di alasan, tetap ke zona supplier
    const sent = s.mbBatch({ force: true }).dokumen.transfers.find((d) => d.doc_no === r1.doc_no);
    assert.deepStrictEqual([sent.to_zone, sent.reason, sent.supplier_name], ['supplier', 'Supplier: PT Plastik Jaya · Tag karung: SR-001 · Cacat pabrik', undefined]);
    assert.deepStrictEqual(sent.lines.map((l) => [l.sku, l.qty]), [['RB-A', 25]]);
    assert.deepStrictEqual([r1.short, s.listReturnShorts()], [[], []]);
    // Stok asal tidak cukup tetap boleh diretur: stok jadi minus, barangnya dicatat (yang cukup tidak ikut)
    s.importRows([{ Barcode: '7880000000042', SKU: 'RB-B', Nama_Barang: 'Retur Uji B', Harga_Jual: 1000, Stok_Awal_BS: 2 }]);
    const r3 = s.createReturnDoc({ from_zone: 'damaged', items: [{ sku: 'RB-A', qty: 6 }, { sku: 'RB-B', qty: 2 }] });
    assert.deepStrictEqual([st(), s.getProduct('RB-B').damaged_stock], [[39, -1], 0]);
    assert.deepStrictEqual(r3.short, [{ sku: 'RB-A', name: 'Retur Uji', stock: 5, qty: 6, short: 1 }]);
    assert.strictEqual(s.listTransferDocs({ returns: true })[0].short_count, 1);
    // Stok sudah minus: seluruh jumlah dicatat kurang; dari Gudang Utama juga boleh
    const r4 = s.createReturnDoc({ from_zone: 'damaged', items: [{ sku: 'RB-A', qty: 2 }] });
    assert.deepStrictEqual(r4.short.map((x) => [x.stock, x.qty, x.short]), [[-1, 2, 2]]);
    const r5 = s.createReturnDoc({ from_zone: 'warehouse', items: [{ sku: 'RB-B', qty: 3 }] });
    assert.deepStrictEqual([r5.short.map((x) => x.short), s.getProduct('RB-B').warehouse_stock], [[3], -3]);
    assert.deepStrictEqual(s.listReturnShorts().map((x) => [x.doc_no, x.sku, x.from_zone, x.short]),
      [[r5.doc_no, 'RB-B', 'warehouse', 3], [r4.doc_no, 'RB-A', 'damaged', 2], [r3.doc_no, 'RB-A', 'damaged', 1]]);
    // Retur yang dibatalkan tidak ikut di catatan
    d3.tx(() => d3.run("UPDATE stock_transfer_docs SET cancelled_at = '2026-01-01 10:00:00' WHERE id = ?", [r4.id]));
    assert.deepStrictEqual(s.listReturnShorts().map((x) => x.doc_no), [r5.doc_no, r3.doc_no]);
    // PDF Surat Retur (HTML A4): kop toko, supplier, barang, satuan Coly, tanda dibatalkan
    const { returnDocHtml } = require('../src/reports');
    const rc = s.createReturnDoc({ from_zone: 'warehouse', supplier_name: 'PT <Coly>', items: [{ sku: 'RB-A', qty: 24, pack_type: 'Coly', pack_qty: 2 }] });
    const html = returnDocHtml({ store: { store_name: 'Toko Uji', store_address: 'Jl. A\nKota B' }, doc: s.getTransferDoc({ id: rc.id }) });
    for (const re of [/SURAT RETUR BARANG/, /Toko Uji/, /Jl\. A<br>Kota B/, new RegExp(rc.doc_no), /PT &lt;Coly&gt;/, /Gudang Utama/, /Retur Uji/, /2 Coly/, /isi 12/, /Diterima oleh/]) assert.match(html, re);
    assert.doesNotMatch(html, /DIBATALKAN/);
    assert.match(returnDocHtml({ doc: { ...s.getTransferDoc({ id: rc.id }), cancelled_at: '2026-01-01 10:00:00', cancel_reason: 'salah' } }), /DIBATALKAN/);
    // Status kirim per dokumen: masih di toko → dicentang dikirim (waktu & nama) → batal centang; stok tidak berubah
    const stockBefore = st();
    const kirimOf = () => s.mbBatch({ force: true }).snapshot.retur_dikirim.find((x) => x.no_dokumen === rc.doc_no);
    assert.deepStrictEqual(kirimOf(), { no_dokumen: rc.doc_no, dikirim_at: null, dikirim_oleh: null });
    assert.ok(s.listTransferDocs({ returns: true, kirim: 'toko' }).some((d) => d.id === rc.id));
    const shipped = s.markReturnShipped({ id: rc.id, shipped: true, by: 'Budi' });
    assert.ok(shipped.shipped_at && shipped.shipped_by === 'Budi');
    assert.deepStrictEqual(st(), stockBefore);
    assert.deepStrictEqual([kirimOf().dikirim_at, kirimOf().dikirim_oleh], [shipped.shipped_at, 'Budi']);
    assert.ok(!s.listTransferDocs({ returns: true, kirim: 'toko' }).some((d) => d.id === rc.id));
    assert.deepStrictEqual(s.listTransferDocs({ returns: true, kirim: 'dikirim' }).map((d) => d.id), [rc.id]);
    assert.match(s.getTransferDoc({ id: rc.id }).cancel_block, /sudah dimuat \/ dikirim/);
    throwsMsg(() => s.cancelTransferDoc({ id: rc.id, reason: 'salah', approver_pin: '000000' }), /sudah dimuat \/ dikirim/);
    assert.match(returnDocHtml({ doc: s.getTransferDoc({ id: rc.id }) }), /Sudah dimuat \/ dikirim .*\(Budi\)/);
    // Batal centang perlu PIN Admin / PIN Pembatalan; PIN kasir / tanpa PIN ditolak (tanda tetap)
    s.saveUser({ name: 'Bos', role: 'admin', pin: '111111', active: true });
    s.saveUser({ name: 'Rina', role: 'kasir', pin: '222222', active: true });
    s.setVoidPin({ pin: '765432' });
    throwsMsg(() => s.markReturnShipped({ id: rc.id, shipped: false, by: 'Budi' }), /PIN Admin \/ PIN Pembatalan salah/);
    throwsMsg(() => s.markReturnShipped({ id: rc.id, shipped: false, by: 'Budi', approver_pin: '222222' }), /PIN Admin \/ PIN Pembatalan salah/);
    assert.ok(s.getTransferDoc({ id: rc.id }).shipped_at);
    assert.strictEqual(s.markReturnShipped({ id: rc.id, shipped: false, by: 'Budi', approver_pin: '765432' }).approved_by, 'Kepala Toko (PIN Pembatalan)');
    // Belum dicentang: batal centang tanpa PIN tidak mengubah apa-apa; centang ulang lalu batal dengan PIN Admin
    assert.strictEqual(s.markReturnShipped({ id: rc.id, shipped: false }).approved_by, '');
    s.markReturnShipped({ id: rc.id, shipped: true, by: 'Budi' });
    assert.strictEqual(s.markReturnShipped({ id: rc.id, shipped: false, approver_pin: '111111' }).approved_by, 'Bos');
    assert.deepStrictEqual(kirimOf(), { no_dokumen: rc.doc_no, dikirim_at: null, dikirim_oleh: null });
    assert.ok(!s.getTransferDoc({ id: rc.id }).cancel_block || !/dimuat/.test(s.getTransferDoc({ id: rc.id }).cancel_block));
    // Bukan retur / retur batal → ditolak; mutasi biasa tidak punya status kirim
    throwsMsg(() => s.markReturnShipped({ id: mt.id, shipped: true }), /Dokumen retur tidak ditemukan/);
    throwsMsg(() => s.markReturnShipped({ id: r4.id, shipped: true }), /sudah dibatalkan/);
    assert.ok(!s.mbBatch({ force: true }).snapshot.retur_dikirim.some((x) => x.no_dokumen === r4.doc_no || x.no_dokumen === mt.doc_no));
  });
  await t('retur barang: ubah & hapus dengan PIN selama barang belum dikirim (tanpa batas hari)', async () => {
    const d4 = await Database.open(null);
    const s = createServices(d4, { encrypt: (x) => `enc:${x}`, decrypt: (x) => (String(x).startsWith('enc:') ? String(x).slice(4) : '') });
    s.importRows([{ Barcode: '7880000000051', SKU: 'RU-A', Nama_Barang: 'Ubah Uji A', Harga_Jual: 1000, Rasio_Isi_Dus: 12, Stok_Awal_Gudang: 50, Stok_Awal_BS: 10 },
      { Barcode: '7880000000052', SKU: 'RU-B', Nama_Barang: 'Ubah Uji B', Harga_Jual: 1000, Stok_Awal_BS: 4 }]);
    s.saveUser({ name: 'Bos', role: 'admin', pin: '111111', active: true });
    s.saveUser({ name: 'Budi', role: 'gudang', pin: '333333', active: true });
    s.setVoidPin({ pin: '765432' });
    const st = (sku) => { const p = s.getProduct(sku); return [p.warehouse_stock, p.damaged_stock]; };
    const r1 = s.createReturnDoc({ from_zone: 'damaged', supplier_name: 'PT Lama', ref_no: 'TK-1', reason: 'Rusak', items: [{ sku: 'RU-A', qty: 8 }] });
    assert.deepStrictEqual(st('RU-A'), [50, 2]);
    const edit = (extra) => s.editReturnDoc({ id: r1.id, from_zone: 'damaged', supplier_name: 'PT Baru', ref_no: 'TK-2', reason: 'Cacat',
      items: [{ sku: 'RU-A', qty: 10 }, { sku: 'RU-B', qty: 6 }], approver_pin: '765432', requested_by: 'Budi', ...extra });
    // PIN gudang / kosong ditolak, isi salah ditolak; data tidak berubah
    throwsMsg(() => edit({ approver_pin: '333333' }), /PIN Admin \/ PIN Pembatalan salah/);
    throwsMsg(() => edit({ approver_pin: '' }), /PIN/);
    throwsMsg(() => edit({ items: [] }), /minimal satu barang/);
    throwsMsg(() => edit({ from_zone: 'floor' }), /Gudang BS atau Gudang Utama/);
    assert.deepStrictEqual([st('RU-A'), st('RU-B'), !!s.getTransferDoc({ id: r1.id }).cancelled_at], [[50, 2], [0, 4], false]);
    // Ubah: retur lama ditandai "Diubah menjadi RB-…" (stoknya kembali), retur baru mengurangi stok sesuai isi baru
    const r2 = edit();
    assert.notStrictEqual(r2.doc_no, r1.doc_no);
    assert.deepStrictEqual([r2.replaces_doc, r2.supplier_name, r2.ref_no, r2.reason, r2.approved_by], [r1.doc_no, 'PT Baru', 'TK-2', 'Cacat', 'Kepala Toko (PIN Pembatalan)']);
    assert.deepStrictEqual(r2.items.map((i) => [i.sku, i.qty]), [['RU-A', 10], ['RU-B', 6]]);
    assert.deepStrictEqual([st('RU-A'), st('RU-B')], [[50, 0], [0, -2]]);
    // Stok tidak cukup dihitung setelah stok retur lama dikembalikan: RU-A 10 dari 10 cukup, RU-B 6 dari 4 kurang 2
    assert.deepStrictEqual(r2.short.map((x) => [x.sku, x.stock, x.qty, x.short]), [['RU-B', 4, 6, 2]]);
    const old = s.getTransferDoc({ id: r1.id });
    assert.deepStrictEqual([old.cancel_reason, old.cancelled_by, old.cancel_approved_by], [`Diubah menjadi ${r2.doc_no}`, 'Budi', 'Kepala Toko (PIN Pembatalan)']);
    assert.match(old.cancel_block, new RegExp(`sudah diubah menjadi ${r2.doc_no}`));
    throwsMsg(() => edit(), /sudah diubah menjadi/);
    assert.deepStrictEqual(s.listReturnShorts().map((x) => [x.doc_no, x.sku]), [[r2.doc_no, 'RU-B']]);
    // Pindah asal ke Gudang Utama (Coly): BS kembali, gudang berkurang
    const r3 = s.editReturnDoc({ id: r2.id, from_zone: 'warehouse', items: [{ sku: 'RU-A', qty: 24, pack_type: 'Coly', pack_qty: 2 }], approver_pin: '111111', requested_by: 'Bos' });
    assert.deepStrictEqual([st('RU-A'), st('RU-B'), r3.approved_by, r3.replaces_doc, r3.short], [[26, 10], [0, 4], 'Bos', r2.doc_no, []]);
    assert.deepStrictEqual(r3.items.map((i) => [i.pack_type, i.pack_qty, i.qty]), [['Coly', 2, 24]]);
    assert.deepStrictEqual(s.listReturnShorts(), []);
    // Kantor: retur lama batal (snapshot), retur baru terkirim dengan "Pengganti RB-…" di alasan
    const b = s.mbBatch({ force: true });
    assert.deepStrictEqual(b.snapshot.dokumen_batal.map((x) => [x.no_dokumen, x.cancel_reason]), [[r1.doc_no, `Diubah menjadi ${r2.doc_no}`], [r2.doc_no, `Diubah menjadi ${r3.doc_no}`]]);
    assert.match(b.dokumen.transfers.find((x) => x.doc_no === r3.doc_no).reason, new RegExp(`^Pengganti ${r2.doc_no}$`));
    assert.match(b.dokumen.transfers.find((x) => x.doc_no === r2.doc_no).reason, new RegExp(`^Supplier: PT Baru · Tag karung: TK-2 · Pengganti ${r1.doc_no} · Cacat$`));
    assert.deepStrictEqual(b.snapshot.retur_dikirim.map((x) => x.no_dokumen), [r3.doc_no]);
    // Sudah dikirim → tidak bisa diubah / dihapus; setelah tanda dikirim dibatalkan (PIN) bisa lagi
    s.markReturnShipped({ id: r3.id, shipped: true, by: 'Budi' });
    throwsMsg(() => s.editReturnDoc({ id: r3.id, from_zone: 'warehouse', items: [{ sku: 'RU-A', qty: 1 }], approver_pin: '111111' }), /sudah dimuat \/ dikirim/);
    throwsMsg(() => s.cancelTransferDoc({ id: r3.id, reason: 'salah', approver_pin: '111111' }), /sudah dimuat \/ dikirim/);
    s.markReturnShipped({ id: r3.id, shipped: false, approver_pin: '111111' });
    // Retur lebih dari 7 hari tetap bisa dihapus selama belum dikirim; stok kembali
    d4.tx(() => d4.run("UPDATE stock_transfer_docs SET created_at = '2020-01-01 10:00:00' WHERE id = ?", [r3.id]));
    assert.strictEqual(s.getTransferDoc({ id: r3.id }).cancel_block, null);
    const del = s.cancelTransferDoc({ id: r3.id, reason: 'Tidak jadi retur', approver_pin: '765432', requested_by: 'Budi' });
    assert.deepStrictEqual([!!del.cancelled_at, st('RU-A')], [true, [50, 10]]);
    assert.match(del.cancel_block, /sudah dihapus/);
    throwsMsg(() => s.editReturnDoc({ id: r3.id, from_zone: 'warehouse', items: [{ sku: 'RU-A', qty: 1 }], approver_pin: '111111' }), /sudah dihapus/);
    // Mutasi biasa tetap 7 hari dan tidak bisa diubah lewat retur
    const mt = s.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', items: [{ sku: 'RU-A', qty: 1 }] });
    throwsMsg(() => s.editReturnDoc({ id: mt.id, from_zone: 'warehouse', items: [{ sku: 'RU-A', qty: 1 }], approver_pin: '111111' }), /Dokumen retur tidak ditemukan/);
    d4.tx(() => d4.run("UPDATE stock_transfer_docs SET created_at = '2020-01-01 10:00:00' WHERE id = ?", [mt.id]));
    assert.match(s.getTransferDoc({ id: mt.id }).cancel_block, /7 hari terakhir/);
    // PDF: keterangan retur pengganti & tanda diganti
    const { returnDocHtml } = require('../src/reports');
    assert.match(returnDocHtml({ doc: s.getTransferDoc({ id: r2.id }) }), new RegExp(`Pengganti retur</span><b>${r1.doc_no}`));
    assert.match(returnDocHtml({ doc: s.getTransferDoc({ id: r1.id }) }), /DIGANTI — retur ini tidak berlaku/);
  });

  await t('batal mutasi & penerimaan: PIN Admin / Pembatalan, stok dikembalikan (boleh minus), 7 hari, dokumen otomatis ditolak', async () => {
    const d2 = await Database.open(null);
    const s = createServices(d2, { encrypt: (x) => `enc:${x}`, decrypt: (x) => (String(x).startsWith('enc:') ? String(x).slice(4) : '') });
    s.importRows([{ Barcode: '7880000000011', SKU: 'BT-A', Nama_Barang: 'Batal Uji', Harga_Jual: 1000, Rasio_Isi_Dus: 24, Stok_Awal_Gudang: 100, Stok_Awal_BS: 5 }]);
    s.saveUser({ name: 'Bos', role: 'admin', pin: '111111', active: true });
    s.saveUser({ name: 'Rina', role: 'kasir', pin: '222222', active: true });
    s.saveUser({ name: 'Budi', role: 'gudang', pin: '333333', active: true });
    s.setVoidPin({ pin: '765432' });
    const st = () => { const p = s.getProduct('BT-A'); return [p.floor_stock, p.warehouse_stock, p.damaged_stock]; };
    const req = (extra) => ({ reason: 'Salah input', approver_pin: '765432', requested_by: 'Budi', ...extra });
    // Mutasi gudang → toko 30, lalu 10 terjual: batal → gudang kembali 100, toko −10 (boleh minus)
    const mt = s.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', items: [{ sku: 'BT-A', qty: 30 }] });
    s.openShift({ cashier_name: 'Rina' });
    s.checkout({ items: [{ sku: 'BT-A', qty: 40 }], payment_method: 'Tunai', cash_received: 40000 });
    assert.deepStrictEqual(st(), [-10, 70, 5]);
    throwsMsg(() => s.cancelTransferDoc({ id: mt.id, ...req({ approver_pin: '222222' }) }), /PIN Admin \/ PIN Pembatalan salah/);
    throwsMsg(() => s.cancelTransferDoc({ id: mt.id, ...req({ approver_pin: '333333' }) }), /PIN Admin \/ PIN Pembatalan salah/);
    throwsMsg(() => s.cancelTransferDoc({ id: mt.id, ...req({ reason: 'ab' }) }), /minimal 3/);
    assert.ok(!s.getTransferDoc({ id: mt.id }).cancel_block);
    const c = s.cancelTransferDoc({ id: mt.id, ...req() });
    assert.deepStrictEqual([c.cancel_reason, c.cancelled_by, c.cancel_approved_by, !!c.cancelled_at], ['Salah input', 'Budi', 'Kepala Toko (PIN Pembatalan)', true]);
    assert.deepStrictEqual(st(), [-40, 100, 5]);
    throwsMsg(() => s.cancelTransferDoc({ id: mt.id, ...req() }), /sudah dibatalkan/);
    assert.match(s.getTransferDoc({ id: mt.id }).cancel_block, /sudah dibatalkan/);
    // Retur Barang BS → Supplier 3, batal → BS kembali 5 (PIN Admin juga berlaku)
    const ret = s.createReturnDoc({ from_zone: 'damaged', items: [{ sku: 'BT-A', qty: 3 }] });
    assert.strictEqual(s.cancelTransferDoc({ id: ret.id, ...req({ approver_pin: '111111' }) }).cancel_approved_by, 'Bos');
    assert.deepStrictEqual(st(), [-40, 100, 5]);
    // Penerimaan 2 Dus (48) ke gudang + 5 ke toko; 60 keluar dari gudang → batal: gudang −48 (boleh minus), toko −5
    const rc = s.createReception({ reference_no: 'SJ-BATAL', items: [{ sku: 'BT-A', qty: 2, pack_type: 'Dus', destination: 'warehouse' }, { sku: 'BT-A', qty: 5, pack_type: 'Biji', destination: 'floor' }] });
    s.createTransferDoc({ from_zone: 'warehouse', to_zone: 'floor', items: [{ sku: 'BT-A', qty: 148 }] });
    assert.deepStrictEqual(st(), [113, 0, 5]);
    const rcc = s.cancelReception({ id: rc.id, ...req() });
    assert.ok(rcc.cancelled_at && rcc.cancel_block);
    assert.deepStrictEqual(st(), [108, -48, 5]);
    throwsMsg(() => s.cancelReception({ id: rc.id, ...req() }), /sudah dibatalkan/);
    throwsMsg(() => s.createReception({ reference_no: 'SJ-BATAL', items: [{ sku: 'BT-A', qty: 1, destination: 'floor' }] }), /sudah pernah dicatat/);
    // Lebih dari 7 hari → ditolak
    const old = s.createTransferDoc({ from_zone: 'floor', to_zone: 'warehouse', items: [{ sku: 'BT-A', qty: 1 }] });
    d2.tx(() => d2.run("UPDATE stock_transfer_docs SET created_at = '2020-01-01 10:00:00' WHERE id = ?", [old.id]));
    throwsMsg(() => s.cancelTransferDoc({ id: old.id, ...req() }), /7 hari terakhir/);
    const oldRc = s.createReception({ reference_no: 'SJ-LAMA', items: [{ sku: 'BT-A', qty: 1, destination: 'floor' }] });
    d2.tx(() => d2.run("UPDATE stock_receptions SET received_at = '2020-01-01 10:00:00', entered_at = '2020-01-01 10:00:00' WHERE id = ?", [oldRc.id]));
    throwsMsg(() => s.cancelReception({ id: oldRc.id, ...req() }), /7 hari terakhir/);
    // Tanggal terima mundur: received_at = tanggal itu (jam saat dicatat); batas 7 hari dihitung dari waktu dicatat
    const mundur = (() => { const x = new Date(`${localNow().slice(0, 10)}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - 10); return x.toISOString().slice(0, 10); })();
    const back = s.createReception({ reference_no: 'SJ-MUNDUR', received_date: mundur, items: [{ sku: 'BT-A', qty: 1, destination: 'floor' }] });
    assert.ok(back.received_at.startsWith(`${mundur} `) && back.entered_at.slice(0, 10) === localNow().slice(0, 10));
    assert.ok(!back.cancel_block);
    throwsMsg(() => s.createReception({ reference_no: 'SJ-NANTI', received_date: '2999-01-01', items: [{ sku: 'BT-A', qty: 1, destination: 'floor' }] }), /setelah hari ini/);
    throwsMsg(() => s.createReception({ reference_no: 'SJ-SALAH', received_date: '05-01-2026', items: [{ sku: 'BT-A', qty: 1, destination: 'floor' }] }), /Tanggal terima tidak valid/);
    // Tanggal & bulan tertukar (09-12 terbaca 12 September): lebih dari 45 hari ke belakang ditolak, 45 hari masih boleh
    const daysAgo = (n) => { const x = new Date(`${localNow().slice(0, 10)}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - n); return x.toISOString().slice(0, 10); };
    throwsMsg(() => s.createReception({ reference_no: 'SJ-TERTUKAR', received_date: daysAgo(46), items: [{ sku: 'BT-A', qty: 1, destination: 'floor' }] }), /46 hari yang lalu\. Periksa lagi tanggal dan bulannya/);
    assert.ok(s.createReception({ reference_no: 'SJ-45HARI', received_date: daysAgo(45), items: [{ sku: 'BT-A', qty: 1, destination: 'floor' }] }).received_at.startsWith(daysAgo(45)));
    // Dokumen otomatis (pesanan / batal nota) tidak bisa dibatalkan di sini
    const auto = s.createTransferDoc({ from_zone: 'floor', to_zone: 'damaged', reason: 'Pesanan PSN-20261123-0001 diambil pelanggan', items: [{ sku: 'BT-A', qty: 1 }] });
    throwsMsg(() => s.cancelTransferDoc({ id: auto.id, ...req() }), /pesanan diambil/);
    // Kantor diberi tahu lewat snapshot
    const batal = s.mbBatch({ force: true }).snapshot.dokumen_batal.map((x) => [x.jenis, x.no_dokumen, x.cancel_approved_by]);
    assert.deepStrictEqual(batal, [['mutasi', mt.doc_no, 'Kepala Toko (PIN Pembatalan)'], ['mutasi', ret.doc_no, 'Bos'], ['penerimaan', 'SJ-BATAL', 'Kepala Toko (PIN Pembatalan)']]);
  });

  await t('mutasi lama tanpa dokumen dibuatkan dokumen MT-LAMA saat database dibuka', async () => {
    db.tx(() => db.run("INSERT INTO stock_transfers(sku, from_zone, to_zone, qty, reason) VALUES('TF-A', 'floor', 'damaged', 1, 'versi lama')"));
    const db2 = await Database.open(file);
    const row = db2.get("SELECT d.doc_no, d.total_qty FROM stock_transfers t JOIN stock_transfer_docs d ON d.id = t.doc_id WHERE t.reason = 'versi lama'");
    assert.match(row.doc_no, /^MT-LAMA-\d+$/);
    assert.strictEqual(row.total_qty, 1);
    assert.strictEqual(db2.get('SELECT COUNT(*) AS n FROM stock_transfers WHERE doc_id IS NULL').n, 0);
  });

  await t('penerimaan Dus dikalikan rasio, tujuan per baris', () => {
    const r = svc.createReception({
      reference_no: 'SJ-001', supplier_name: 'PT Segar',
      items: [
        { sku: 'MNM-001', qty: 2, pack_type: 'Dus', destination: 'warehouse' },
        { sku: 'MNM-001', qty: 5, pack_type: 'Biji', destination: 'damaged' },
        { sku: 'SNK-010', qty: 1, pack_type: 'Dus', destination: 'floor' },
      ],
    });
    assert.strictEqual(r.total_items_count, 48 + 5 + 40);
    const p = svc.getProduct('MNM-001');
    assert.deepStrictEqual([p.warehouse_stock, p.damaged_stock], [72, 5]);
    assert.strictEqual(svc.getProduct('SNK-010').floor_stock, 40);
    throwsMsg(() => svc.createReception({ reference_no: 'SJ-001', items: [{ sku: 'MNM-001', qty: 1, destination: 'floor' }] }), /sudah pernah dicatat/);
  });

  await t('import penerimaan Excel: per surat jalan, kode tidak dikenal dilewati', () => {
    svc.importRows([
      { Barcode: '7770000000035', SKU: 'RC-A', Nama_Barang: 'Terima Uji A', Harga_Jual: 1000, Satuan_Masuk: 'Karton', Rasio_Isi_Dus: 12 },
      { Barcode: '7770000000042', SKU: 'RC-B', Nama_Barang: 'Terima Uji B', Harga_Jual: 1000, Rasio_Isi_Dus: 6 },
    ]);
    const rows = [
      { 'No Surat Jalan': 'IMP-1', Supplier: 'PT Uji', Kode: 'RC-A', Jumlah: 2, Satuan: 'Karton', Tujuan: '' },
      { 'No Surat Jalan': 'IMP-1', Supplier: '', Kode: 7770000000042, Jumlah: '5', Satuan: 'pcs', Tujuan: 'display toko' },
      { 'No Surat Jalan': 'IMP-1', Kode: 'TIDAK-ADA', Jumlah: 1 },
      { 'No Surat Jalan': 'IMP-2', Catatan: 'sore', Kode: 'RC-B', Jumlah: 1, Satuan: '', Tujuan: 'BS' },
      { 'No Surat Jalan': 'IMP-2', Kode: 'RC-B', Jumlah: 0 },
      { 'No Surat Jalan': 'SJ-001', Kode: 'RC-B', Jumlah: 1 },
      { 'No Surat Jalan': '', Kode: '', Jumlah: '' },
    ];
    const plan = svc.importReceptions({ rows, dry_run: true });
    assert.deepStrictEqual(plan.docs.map((d) => [d.reference_no, d.supplier_name, d.lines, d.total]), [['IMP-1', 'PT Uji', 2, 29], ['IMP-2', '', 1, 6]]);
    assert.strictEqual(plan.errors.length, 3);
    assert.match(plan.errors.join('\n'), /Baris 4: Kode "TIDAK-ADA" tidak ditemukan/);
    assert.match(plan.errors.join('\n'), /Baris 6: Jumlah/);
    assert.match(plan.errors.join('\n'), /SJ-001.*sudah pernah dicatat/);
    assert.strictEqual(svc.getProduct('RC-A').warehouse_stock, 0); // dry run tidak mengubah stok

    const r = svc.importReceptions({ rows });
    assert.deepStrictEqual(r.created.map((c) => [c.reference_no, c.lines, c.total_items_count]), [['IMP-1', 2, 29], ['IMP-2', 1, 6]]);
    const [a, b] = [svc.getProduct('RC-A'), svc.getProduct('RC-B')];
    assert.deepStrictEqual([a.warehouse_stock, b.floor_stock, b.damaged_stock], [24, 5, 6]);
    assert.strictEqual(svc.getReception({ id: r.created[1].id }).notes, 'sore');
    // Import ulang file yang sama: semua surat jalan sudah tercatat
    assert.deepStrictEqual(svc.importReceptions({ rows }).created, []);
    throwsMsg(() => svc.importReceptions({ rows: [{ Kode: 'RC-A', Jumlah: 1 }] }), /No_Surat_Jalan/);
  });

  await t('draft barang belum terdaftar: dari import & manual, proses setelah didaftarkan', () => {
    // Import sebelumnya mencatat TIDAK-ADA (IMP-1) sebagai draft; import ulang tidak membuat draft ganda
    let drafts = svc.listReceptionDrafts();
    assert.deepStrictEqual(drafts.map((d) => [d.reference_no, d.supplier_name, d.code, d.qty, d.pack_type, d.source, d.product]), [['IMP-1', 'PT Uji', 'TIDAK-ADA', 1, 'Dus', 'import', null]]);
    assert.strictEqual(svc.importReceptions({ rows: [{ No_Surat_Jalan: 'IMP-1', Kode: 'TIDAK-ADA', Jumlah: 1 }], dry_run: true }).drafts, 0);

    const m = svc.createReceptionDraft({ reference_no: 'SJ-BARU', supplier_name: 'CV Baru', code: 'BARU-1', name: 'Sabun Baru', qty: 4, pack_type: 'Biji', destination: 'floor' });
    assert.strictEqual(m.source, 'manual');
    throwsMsg(() => svc.createReceptionDraft({ reference_no: 'SJ-X', code: 'RC-A', qty: 1, destination: 'warehouse' }), /sudah terdaftar/);
    assert.strictEqual(svc.countReceptionDrafts(), 2);
    throwsMsg(() => svc.processReceptionDraft({ id: m.id }), /belum terdaftar/);

    // Barang didaftarkan → status berubah, Proses menambah stok
    svc.importRows([
      { Barcode: '7770000000066', SKU: 'BARU-1', Nama_Barang: 'Sabun Baru', Harga_Jual: 3000, Rasio_Isi_Dus: 24 },
      { Barcode: '7770000000073', SKU: 'TIDAK-ADA', Nama_Barang: 'Sudah Ada Sekarang', Harga_Jual: 3000, Rasio_Isi_Dus: 10 },
    ]);
    drafts = svc.listReceptionDrafts();
    assert.ok(drafts.every((d) => d.product));
    const r1 = svc.processReceptionDraft({ id: m.id });
    assert.deepStrictEqual([r1.reference_no, r1.total_items_count], ['SJ-BARU', 4]);
    assert.strictEqual(svc.getProduct('BARU-1').floor_stock, 4);
    const old = drafts.find((d) => d.code === 'TIDAK-ADA');
    const r2 = svc.processReceptionDraft({ id: old.id }); // IMP-1 sudah ada → No SJ diberi akhiran -S<id>
    assert.strictEqual(r2.reference_no, `IMP-1-S${old.id}`);
    assert.strictEqual(svc.getProduct('TIDAK-ADA').warehouse_stock, 10);
    assert.strictEqual(svc.countReceptionDrafts(), 0);
    throwsMsg(() => svc.processReceptionDraft({ id: m.id }), /sudah diproses/);

    const d3 = svc.createReceptionDraft({ reference_no: 'SJ-HAPUS', code: 'HAPUS-1', qty: 1, destination: 'warehouse' });
    svc.deleteReceptionDraft({ id: d3.id });
    assert.strictEqual(svc.countReceptionDrafts(), 0);
  });

  await t('ringkasan shift & uang laci seharusnya', () => {
    svc.checkout({ items: [{ sku: 'SNK-010', qty: 2 }], payment_method: 'QRIS' });
    const s = svc.shiftSummary();
    assert.strictEqual(s.totals.receipts, 4);
    assert.strictEqual(s.totals.revenue, 20000 + 1000 + 2000 + 23000);
    assert.strictEqual(s.cashSales, 20000);
    assert.strictEqual(s.expectedCash, undefined); // tidak ada hitung uang laci
    assert.strictEqual(s.shift.initial_cash, 0); // initial_cash yang dikirim diabaikan
  });

  await t('hapus barang ber-riwayat ditolak', () => {
    throwsMsg(() => svc.deleteProduct({ sku: 'MNM-001' }), /tidak bisa dihapus/);
  });

  await t('barcode bentrok saat ubah produk ditolak', () => {
    const p = svc.getProduct('SNK-010');
    throwsMsg(() => svc.saveProduct({ product: { ...p, barcode: '8991234567890' } }), /sudah dipakai/);
  });

  await t('tutup shift memindahkan penjualan ke Riwayat Shift (tidak dihapus), stok & master tetap', () => {
    const before = svc.shiftSummary();
    const uid = svc.getShift().shift_uid;
    assert.strictEqual(svc.archiveShift({ notes: 'tutup uji', report_dir: 'C:\\Laporan\\Shift_X' }).shift_uid, uid);
    assert.strictEqual(svc.getShift(), null);
    assert.strictEqual(svc.shiftSalesRows().length, 0);
    assert.strictEqual(svc.getProduct('MNM-001').floor_stock, 27);
    // Daftar riwayat untuk layar hanya kasir & waktu: omset, struk, dan barang tidak bisa dilihat
    const hist = svc.listShiftHistory();
    assert.strictEqual(hist.length, 1);
    assert.deepStrictEqual(Object.keys(hist[0]).sort(), ['cashier_name', 'closed_at', 'mb_terkirim', 'shift_start', 'shift_uid']);
    assert.deepStrictEqual([hist[0].shift_uid, hist[0].cashier_name, hist[0].mb_terkirim], [uid, 'Rina', 0]);
    // Data lengkap tetap tersimpan sebagai cadangan (dikirim ke mother base), tidak untuk layar
    const row = db.get('SELECT receipts, revenue, cash_sales, notes, report_dir, by_method FROM shift_history WHERE shift_uid = ?', [uid]);
    assert.deepStrictEqual([row.receipts, row.revenue, row.cash_sales, row.notes, row.report_dir],
      [before.totals.receipts, before.totals.revenue, before.cashSales, 'tutup uji', 'C:\\Laporan\\Shift_X']);
    assert.deepStrictEqual(JSON.parse(row.by_method).map((m) => m.method).sort(), before.byMethod.map((m) => m.method).sort());
    const sales = db.all('SELECT receipt_no, line_total FROM shift_history_sales WHERE shift_uid = ?', [uid]);
    assert.strictEqual(sales.reduce((s, l) => s + l.line_total, 0), before.totals.revenue);
    assert.strictEqual(new Set(sales.map((l) => l.receipt_no)).size, before.totals.receipts);
    // Struk shift yang sudah ditutup tidak bisa dicetak ulang lagi
    throwsMsg(() => svc.receiptForReprint({ receipt_no: sales[0].receipt_no }), /tidak ditemukan/);
    assert.strictEqual(svc.historyReceiptDetail, undefined);
    assert.strictEqual(svc.shiftHistoryDetail, undefined);
    assert.strictEqual(svc.shiftHistoryReport, undefined);
  });

  await t('riwayat shift: 4 hari disimpan, yang lebih lama dihapus otomatis', () => {
    const dayOf = (n) => {
      const d = new Date(`${localNow().slice(0, 10)}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    const add = (uid, closed) => db.tx(() => {
      db.run(`INSERT INTO shift_history(shift_uid, cashier_name, shift_start, closed_at, receipts, qty, revenue, cash_sales, by_method)
              VALUES(?, 'Lama', ?, ?, 1, 1, 1000, 1000, '[]')`, [uid, closed, closed]);
      db.run(`INSERT INTO shift_history_sales(shift_uid, receipt_no, sku, product_name, qty_sold, unit_price, line_total, payment_method, created_at)
              VALUES(?, 'INV-LAMA-1', 'MNM-001', 'Air', 1, 1000, 1000, 'Tunai', ?)`, [uid, closed]);
    });
    add('kemarin', `${dayOf(-3)} 00:00:00`);
    add('dua-hari-lalu', `${dayOf(-4)} 23:59:59`);
    assert.strictEqual(svc.pruneShiftHistory(), 1);
    let uids = svc.listShiftHistory().map((h) => h.shift_uid);
    assert.ok(uids.includes('kemarin') && !uids.includes('dua-hari-lalu'));
    assert.strictEqual(db.get("SELECT COUNT(*) AS n FROM shift_history_sales WHERE shift_uid = 'dua-hari-lalu'").n, 0);
    // Besok: riwayat 3 hari lalu (jadi 4 hari lalu) dihapus, shift yang ditutup hari ini tetap ada
    assert.strictEqual(svc.pruneShiftHistory({ today: dayOf(1) }), 1);
    uids = svc.listShiftHistory().map((h) => h.shift_uid);
    assert.deepStrictEqual(uids.length, 1);
    assert.notStrictEqual(uids[0], 'kemarin');
    assert.strictEqual(db.get("SELECT COUNT(*) AS n FROM shift_history WHERE shift_uid = 'kemarin'").n, 0);
  });

  await t('data tersimpan ke file & terbaca ulang', async () => {
    const db2 = await Database.open(file);
    const svc2 = createServices(db2);
    assert.strictEqual(svc2.getProduct('MNM-001').warehouse_stock, 72);
    assert.strictEqual(svc2.listReceptions().length, 5); // SJ-001 + IMP-1 + IMP-2 + 2 dari draft
    assert.strictEqual(svc2.countReceptionDrafts(), 0);
  });

  await t('stok opname: set stok ke hitungan fisik, catat selisih, zona & barang lain tidak berubah', () => {
    svc.importRows([
      { Barcode: '7001', SKU: 'OP-A', Nama_Barang: 'Opname A', Harga_Jual: 1000, Stok_Awal_Toko: 10, Stok_Awal_Gudang: 20 },
      { Barcode: '7002', SKU: 'OP-B', Nama_Barang: 'Opname B', Harga_Jual: 1000, Stok_Awal_Toko: 5 },
      { Barcode: '7003', SKU: 'OP-C', Nama_Barang: 'Opname C', Harga_Jual: 1000, Stok_Awal_Toko: 7 },
    ]);
    // Display toko minus karena terjual → ditandai habis
    db.run("UPDATE inventory SET floor_stock = -2, sold_out_at = '2026-01-01 10:00:00' WHERE sku = 'OP-B'");
    const d = svc.createOpname({ zone: 'floor', notes: 'Rak 1', items: [{ sku: 'OP-A', counted: 4 }, { sku: 'OP-A', counted: 4 }, { sku: 'OP-B', counted: 3 }] });
    assert.match(d.doc_no, /^OP-\d{8}-001$/);
    assert.deepStrictEqual([d.zone, d.line_count, d.plus_qty, d.minus_qty], ['floor', 2, 5, 2]);
    assert.deepStrictEqual(d.items.map((i) => [i.sku, i.system_qty, i.counted_qty, i.diff]), [['OP-A', 10, 8, -2], ['OP-B', -2, 3, 5]]);
    const a = svc.getProduct('OP-A');
    assert.deepStrictEqual([a.floor_stock, a.warehouse_stock], [8, 20]);
    assert.strictEqual(svc.getProduct('OP-C').floor_stock, 7);
    assert.ok(!svc.lowStock({ limit: 500 }).some((p) => p.sku === 'OP-B' && p.sold_out));
    // Gudang Utama, nomor berurutan, fisik 0 boleh
    const d2 = svc.createOpname({ zone: 'warehouse', items: [{ sku: 'OP-A', counted: 0 }] });
    assert.match(d2.doc_no, /^OP-\d{8}-002$/);
    assert.strictEqual(svc.getProduct('OP-A').warehouse_stock, 0);
    throwsMsg(() => svc.createOpname({ zone: 'customer', items: [{ sku: 'OP-A', counted: 1 }] }), /Zona opname tidak valid/);
    throwsMsg(() => svc.createOpname({ zone: 'floor', items: [{ sku: 'OP-A', counted: 'abc' }] }), /angka bulat/);
    throwsMsg(() => svc.createOpname({ zone: 'floor', items: [{ sku: 'OP-A', counted: 1.5 }] }), /angka bulat/);
    throwsMsg(() => svc.createOpname({ zone: 'floor', items: [] }), /minimal satu barang/);
    assert.deepStrictEqual(svc.listOpnames({ q: 'Opname B' }).map((x) => x.doc_no), [d.doc_no]);
    throwsMsg(() => svc.deleteProduct({ sku: 'OP-A' }), /opname/);
  });

  await t('stok opname: template & import hasil hitung 3 zona', () => {
    const sheet = svc.opnameSheet();
    assert.deepStrictEqual(sheet.find((r) => r[0] === 'OP-A').slice(0, 8), ['OP-A', 'Opname A', 8, '', 0, '', 0, '']);
    assert.match(sheet[0][10], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/); // Tanggal_Stok = waktu unduh
    // Seperti sheet_to_json(defval ''): semua kolom ada di tiap baris
    const row = (Kode, fd, fg, fb) => ({ Kode, Nama_Barang: '', 'Display Toko': 0, 'Fisik Display Toko': fd, 'Gudang Utama': 0, 'Fisik Gudang Utama': fg, 'Gudang BS': 0, 'Fisik Gudang BS': fb });
    const rows = [
      row('OP-A', 9, '', 2),
      row('7002', '', '', ''), // tidak dihitung → dilewati
      row('KODE-ASING-OP', 1, '', ''),
      row('op-a', 1, '', ''), // kode sama di zona sama → dijumlahkan
      row('OP-C', 'x', '', 1),
    ];
    const plan = svc.importOpname({ rows, dry_run: true });
    assert.deepStrictEqual(plan.zones, [
      { zone: 'floor', line_count: 1, plus_qty: 2, minus_qty: 0, count_at: null, age_hours: 0, moved: 0, stale: false },
      { zone: 'damaged', line_count: 2, plus_qty: 3, minus_qty: 0, count_at: null, age_hours: 0, moved: 0, stale: false },
    ]);
    assert.strictEqual(plan.stale, false);
    assert.strictEqual(plan.errors.length, 2);
    assert.match(plan.errors[0], /Baris 4: .*KODE-ASING-OP/);
    assert.match(plan.errors[1], /Baris 6: Fisik Display Toko "Opname C"/);
    assert.strictEqual(svc.getProduct('OP-A').floor_stock, 8); // dry run tidak mengubah stok
    const r = svc.importOpname({ rows, notes: 'Import tes.xlsx' });
    assert.deepStrictEqual(r.created.map((d) => [d.zone, d.line_count, d.notes]), [['floor', 1, 'Import tes.xlsx'], ['damaged', 2, 'Import tes.xlsx']]);
    const a = svc.getProduct('OP-A');
    assert.deepStrictEqual([a.floor_stock, a.warehouse_stock, a.damaged_stock], [10, 0, 2]);
    const c = svc.getProduct('OP-C');
    assert.deepStrictEqual([c.floor_stock, c.damaged_stock], [7, 1]);
    throwsMsg(() => svc.planOpnameImport([{ Kode: 'OP-A', Stok_Sistem: 8, Fisik: 1 }]), /template opname terbaru/);
  });

  await t('stok opname: hitungan minus boleh (form manual & import Excel / CSV / PDF)', () => {
    svc.importRows([
      { Barcode: '7101', SKU: 'OP-M1', Nama_Barang: 'Opname Minus 1', Harga_Jual: 1000, Stok_Awal_Toko: 4, Stok_Awal_Gudang: 6 },
      { Barcode: '7102', SKU: 'OP-M2', Nama_Barang: 'Opname Minus 2', Harga_Jual: 1000, Stok_Awal_Toko: 0 },
    ]);
    // Form manual: stok di-set ke angka minus, selisih tercatat
    const d = svc.createOpname({ zone: 'floor', items: [{ sku: 'OP-M1', counted: -3 }, { sku: 'OP-M2', counted: '-2' }] });
    assert.deepStrictEqual(d.items.map((i) => [i.sku, i.system_qty, i.counted_qty, i.diff]), [['OP-M1', 4, -3, -7], ['OP-M2', 0, -2, -2]]);
    assert.deepStrictEqual([d.plus_qty, d.minus_qty], [0, 9]);
    assert.deepStrictEqual([svc.getProduct('OP-M1').floor_stock, svc.getProduct('OP-M2').floor_stock], [-3, -2]);
    // Scan barang yang sama lagi: jumlah dijumlahkan (−3 + 5 = 2)
    svc.createOpname({ zone: 'floor', items: [{ sku: 'OP-M1', counted: -3 }, { sku: 'OP-M1', counted: 5 }] });
    assert.strictEqual(svc.getProduct('OP-M1').floor_stock, 2);
    // Import: angka minus dari Excel (angka), CSV/PDF (teks "-4"), dan tanda minus Unicode "−1"
    const row = (Kode, fd, fg) => ({ Kode, Nama_Barang: '', 'Display Toko': 0, 'Fisik Display Toko': fd, 'Gudang Utama': 0, 'Fisik Gudang Utama': fg, 'Gudang BS': 0, 'Fisik Gudang BS': '' });
    const plan = svc.importOpname({ rows: [row('OP-M1', -5, '-4'), row('OP-M2', '−1', '')], dry_run: true });
    assert.deepStrictEqual(plan.errors, []);
    svc.importOpname({ rows: [row('OP-M1', -5, '-4'), row('OP-M2', '−1', '')], notes: 'Opname minus' });
    const m1 = svc.getProduct('OP-M1');
    assert.deepStrictEqual([m1.floor_stock, m1.warehouse_stock, svc.getProduct('OP-M2').floor_stock], [-5, -4, -1]);
  });

  await t('stok opname: Tanggal_Stok → selisih terhadap stok di file, diterapkan ke stok sekarang', () => {
    // Template diunduh: OP-A Display Toko 10 / BS 2, OP-C Display Toko 7, OP-B Display Toko 3
    const sheet = svc.opnameSheet();
    const stamp = sheet[0][10];
    const at = (sku, zoneIdx) => sheet.find((r) => r[0] === sku)[zoneIdx];
    assert.deepStrictEqual([at('OP-A', 2), at('OP-A', 6), at('OP-C', 2), at('OP-B', 2)], [10, 2, 7, 3]);
    // Setelah unduh: OP-A diterima 5 ke Display Toko (→ 15), OP-C pindah 3 ke BS (→ 4)
    svc.createReception({ reference_no: 'SJ-OPNAME', items: [{ sku: 'OP-A', qty: 5, pack_type: 'Biji', destination: 'floor' }] });
    svc.createTransfer({ sku: 'OP-C', from_zone: 'floor', to_zone: 'damaged', qty: 3 });
    const excelSerial = Date.UTC(2026, 0, 1, 8, 30) / 86400000 + 25569; // 2026-01-01 08:30 sebagai tanggal Excel
    const row = (Kode, stockFloor, fisikFloor, tgl, extra = {}) => ({
      Kode, Nama_Barang: '', 'Display Toko': stockFloor, 'Fisik Display Toko': fisikFloor, 'Gudang Utama': 0, 'Fisik Gudang Utama': '', 'Gudang BS': 2, 'Fisik Gudang BS': '', Tanggal_Stok: tgl, ...extra,
    });
    const rows = [
      row('OP-A', 10, 8, stamp, { 'Fisik Gudang BS': 2 }), // −2 di toko, BS cocok
      row('OP-C', 7, 0, stamp), // −7 → hasil 4 − 7 = −3 (boleh minus)
      row('OP-B', 3, 3, excelSerial), // tanggal Excel diterima, selisih 0
      row('OP-A', 10, 1, '2999-01-01 00:00'), // tanggal belum terjadi
      row('OP-A', 10, 1, 'kemarin'), // tanggal tidak terbaca
      row('OP-C', '', 1, stamp), // stok di file kosong
    ];
    const plan = svc.importOpname({ rows, dry_run: true });
    assert.strictEqual(plan.dated, true);
    const pick = (z) => ({ zone: z.zone, line_count: z.line_count, plus_qty: z.plus_qty, minus_qty: z.minus_qty, count_at: z.count_at, moved: z.moved, stale: z.stale });
    assert.deepStrictEqual(plan.zones.map(pick), [
      // Display Toko: Tanggal_Stok terlama 2026-01-01 dan 2 barang sudah berubah stoknya sejak itu → stok di file "lama"
      { zone: 'floor', line_count: 3, plus_qty: 0, minus_qty: 9, count_at: '2026-01-01 08:30:00', moved: 2, stale: true },
      { zone: 'damaged', line_count: 1, plus_qty: 0, minus_qty: 0, count_at: `${stamp}:00`, moved: 0, stale: false },
    ]);
    assert.ok(plan.stale && plan.zones[0].age_hours > 24 && plan.zones[1].age_hours < 1 && plan.stale_hours === 6);
    assert.strictEqual(plan.errors.length, 3);
    assert.match(plan.errors[0], /Baris 5: .*belum terjadi/);
    assert.match(plan.errors[1], /Baris 6: .*tidak terbaca/);
    assert.match(plan.errors[2], /Baris 7: Stok Display Toko di file/);
    // Tanpa konfirmasi ditolak (stok tidak berubah); dengan konfirmasi (fisik memang dihitung saat itu) tersimpan
    throwsMsg(() => svc.importOpname({ rows, notes: 'Import tanggal' }), /sudah lama dan 2 barang sudah berubah/);
    assert.strictEqual(svc.getProduct('OP-A').floor_stock, 15);
    const r = svc.importOpname({ rows, notes: 'Import tanggal', confirm_old: true });
    const floor = r.created.find((d) => d.zone === 'floor');
    assert.strictEqual(floor.count_at, '2026-01-01 08:30:00');
    assert.deepStrictEqual(floor.items.map((i) => [i.sku, i.system_qty, i.before_qty, i.counted_qty, i.diff]), [
      ['OP-A', 10, 15, 8, -2], ['OP-C', 7, 4, 0, -7], ['OP-B', 3, 3, 3, 0],
    ]);
    assert.deepStrictEqual([svc.getProduct('OP-A').floor_stock, svc.getProduct('OP-A').damaged_stock], [13, 2]);
    assert.deepStrictEqual([svc.getProduct('OP-C').floor_stock, svc.getProduct('OP-C').damaged_stock], [-3, 4]);
    assert.strictEqual(svc.getProduct('OP-B').floor_stock, 3);
  });

  await t('Gudang Shopee: stok terpisah, penerimaan, mutasi, terjual, opname; kasir tidak menyentuh', () => {
    svc.saveProduct({ isNew: true, product: { sku: 'SHP-1', barcode: 'SHP-1', name: 'Barang Online', unit_price: 1000 }, initial: { floor: 5, warehouse: 20, shopee: 3 } });
    let p = svc.getProduct('SHP-1');
    assert.deepStrictEqual([p.floor_stock, p.warehouse_stock, p.shopee_stock], [5, 20, 3]);
    svc.createReception({ reference_no: 'SJ-SHP', items: [{ sku: 'SHP-1', qty: 4, pack_type: 'Biji', destination: 'shopee' }] });
    svc.createTransfer({ sku: 'SHP-1', from_zone: 'warehouse', to_zone: 'shopee', qty: 10, reason: 'isi stok online' });
    svc.createTransfer({ sku: 'SHP-1', from_zone: 'shopee', to_zone: 'shopee_sold', qty: 6, reason: 'pesanan' });
    throwsMsg(() => svc.createTransfer({ sku: 'SHP-1', from_zone: 'shopee', to_zone: 'shopee_sold', qty: 99 }), /Gudang Shopee untuk .* tidak cukup/);
    if (!svc.getShift()) svc.openShift({ cashier_name: 'Rina', initial_cash: 0 });
    svc.checkout({ items: [{ sku: 'SHP-1', qty: 2 }], payment_method: 'Tunai', cash_received: 2000 });
    p = svc.getProduct('SHP-1');
    assert.deepStrictEqual([p.floor_stock, p.warehouse_stock, p.shopee_stock], [3, 10, 11]);
    svc.createOpname({ zone: 'shopee', items: [{ sku: 'SHP-1', counted: 9 }] });
    assert.strictEqual(svc.getProduct('SHP-1').shopee_stock, 9);
    assert.strictEqual(svc.listProducts({ filter: 'shopee' }).map((x) => x.sku).join(), 'SHP-1');
    const row = svc.opnameSheet().find((r) => r[0] === 'SHP-1');
    assert.deepStrictEqual(row.slice(8, 10), [9, '']);
    const plan = svc.importOpname({ dry_run: true, rows: [{ Kode: 'SHP-1', 'Fisik Gudang Shopee': 7 }] });
    assert.deepStrictEqual(plan.zones.map((z) => [z.zone, z.minus_qty]), [['shopee', 2]]);
  });

  await t('database versi lama (tanpa zona Shopee) dimigrasi tanpa kehilangan data', async () => {
    const SQL = await require('sql.js')({ locateFile: (f) => path.join(path.dirname(require.resolve('sql.js')), f) });
    const old = new SQL.Database();
    old.exec(`CREATE TABLE products (sku TEXT PRIMARY KEY, barcode TEXT UNIQUE NOT NULL, name TEXT NOT NULL, brand TEXT DEFAULT '-', category TEXT DEFAULT 'Umum',
        unit_price INTEGER NOT NULL, base_unit TEXT DEFAULT 'Biji', pack_unit TEXT DEFAULT 'Dus', pack_ratio INTEGER DEFAULT 1, created_at DATETIME);
      CREATE TABLE inventory (sku TEXT PRIMARY KEY, floor_stock INTEGER DEFAULT 0, warehouse_stock INTEGER DEFAULT 0, damaged_stock INTEGER DEFAULT 0, min_floor_alert INTEGER DEFAULT 5);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE stock_transfers (id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT NOT NULL,
        from_zone TEXT NOT NULL CHECK(from_zone IN ('floor', 'warehouse', 'damaged', 'customer')),
        to_zone TEXT NOT NULL CHECK(to_zone IN ('floor', 'warehouse', 'damaged', 'supplier', 'disposed')),
        qty INTEGER NOT NULL, reason TEXT, created_at DATETIME DEFAULT (datetime('now','localtime')));
      INSERT INTO products(sku, barcode, name, unit_price) VALUES('OLD-1', 'OLD-1', 'Barang Lama', 500);
      INSERT INTO inventory(sku, floor_stock, warehouse_stock) VALUES('OLD-1', 2, 30);
      INSERT INTO stock_transfers(sku, from_zone, to_zone, qty, reason) VALUES('OLD-1', 'warehouse', 'floor', 2, 'lama');`);
    const oldFile = path.join(dir, 'lama.db');
    fs.writeFileSync(oldFile, Buffer.from(old.export()));
    const db3 = await Database.open(oldFile);
    const s3 = createServices(db3);
    assert.strictEqual(db3.get("SELECT COUNT(*) AS n FROM stock_transfers WHERE reason = 'lama' AND doc_id IS NOT NULL").n, 1);
    s3.createTransfer({ sku: 'OLD-1', from_zone: 'warehouse', to_zone: 'shopee', qty: 5 });
    s3.createTransfer({ sku: 'OLD-1', from_zone: 'shopee', to_zone: 'shopee_sold', qty: 1 });
    const p = s3.getProduct('OLD-1');
    assert.deepStrictEqual([p.floor_stock, p.warehouse_stock, p.shopee_stock], [2, 25, 4]);
    // Dibuka ulang: tidak dimigrasi dua kali
    const db4 = await Database.open(oldFile);
    assert.strictEqual(db4.get('SELECT COUNT(*) AS n FROM stock_transfers').n, 3);
  });

  await t('pengaturan: email laporan (SMTP) sudah tidak ada; sisa akun SMTP lama dibersihkan', async () => {
    const SMTP_LEFT = "SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'smtp%' OR key = 'owner_email'";
    const pub = svc.saveSettings({ store_name: 'Toko Maju', owner_email: 'a@b.co', smtp_host: 'smtp.gmail.com', smtp_pass: 'rahasia' });
    assert.strictEqual(pub.store_name, 'Toko Maju');
    for (const k of ['smtp_host', 'smtp_pass', 'has_smtp_pass', 'owner_email']) assert.strictEqual(pub[k], undefined);
    assert.strictEqual(db.get(SMTP_LEFT).n, 0);
    assert.strictEqual(svc.getSettingsRaw, undefined);
    // Database versi lama yang masih menyimpan akun & password SMTP: dibersihkan saat dibuka
    db.tx(() => {
      db.run("INSERT OR REPLACE INTO settings(key, value) VALUES('smtp_pass', 'enc:lama')");
      db.run("INSERT OR REPLACE INTO settings(key, value) VALUES('owner_email', 'a@b.co')");
    });
    assert.strictEqual(db.get(SMTP_LEFT).n, 2);
    const db2 = await Database.open(file);
    assert.strictEqual(db2.get(SMTP_LEFT).n, 0);
    assert.strictEqual(createServices(db2).getSettings().store_name, 'Toko Maju');
  });

  console.log(`\n${passed} tes lulus${process.exitCode ? ', ada yang GAGAL' : ''}.`);
  fs.rmSync(dir, { recursive: true, force: true });
})();
