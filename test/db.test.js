'use strict';
// Uji cadangkan / pulihkan database: node test/db.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Database } = require('../src/db');
const { createServices } = require('../src/services');

let passed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (e) { console.error('  ✗', name, '\n   ', e.message); process.exitCode = 1; }
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-dbtest-'));

  // Database "lama" dengan 1 barang, tanpa tabel label_designs (meniru versi sebelumnya)
  const old = await Database.open(null);
  createServices(old).importRows([{ Barcode: '111', SKU: 'BK30', Nama_Barang: 'BK 30', Harga_Jual: 5000, Stok_Awal_Toko: 7 }]);
  old.db.exec('DROP TABLE label_designs');
  const backupBuf = old.exportBuffer();

  await t('validateFile menerima cadangan POS & menghitung isinya', async () => {
    const info = await Database.validateFile(backupBuf);
    assert.strictEqual(info.products, 1);
  });

  await t('validateFile menolak file bukan database / database lain', async () => {
    await assert.rejects(Database.validateFile(Buffer.from('bukan database')), /bukan database POS/);
    const other = await Database.open(null);
    other.db.exec('DROP TABLE inventory');
    await assert.rejects(Database.validateFile(other.exportBuffer()), /bukan database POS/);
  });

  await t('replaceWith: cadangan otomatis, data baru tersimpan, tabel baru ditambahkan', async () => {
    const file = path.join(dir, 'pos.db');
    const cur = await Database.open(file);
    createServices(cur).importRows([{ Barcode: '222', SKU: 'LAMA', Nama_Barang: 'Data lama', Harga_Jual: 1 }]);
    const res = await cur.replaceWith(backupBuf, path.join(dir, 'backup'));
    assert.ok(fs.existsSync(res.backupFile), 'cadangan sebelum pulih harus ada');
    const before = await Database.open(res.backupFile);
    assert.ok(createServices(before).getProduct('LAMA'));

    const reopened = createServices(await Database.open(file));
    assert.strictEqual(reopened.getProduct('BK30').floor_stock, 7);
    assert.strictEqual(reopened.getProduct('LAMA'), null);
    assert.strictEqual(reopened.listLabelDesigns().length, 1); // tabel label_designs dibuat ulang
  });

  await t('database versi lama mendapat kolom baru (sold_out_at) saat dibuka & dipulihkan', async () => {
    // Tabel inventory versi lama tanpa kolom sold_out_at
    const legacy = await Database.open(null);
    legacy.db.exec(`CREATE TABLE inv_old AS SELECT sku, floor_stock, warehouse_stock, damaged_stock, min_floor_alert FROM inventory;
      DROP TABLE inventory; ALTER TABLE inv_old RENAME TO inventory;`);
    const file = path.join(dir, 'lama.db');
    fs.writeFileSync(file, legacy.exportBuffer());
    const cols = (d) => d.all('PRAGMA table_info(inventory)').map((c) => c.name);
    assert.ok(!cols(legacy).includes('sold_out_at'));
    const opened = await Database.open(file);
    assert.ok(cols(opened).includes('sold_out_at'));
    createServices(opened).importRows([{ Barcode: '444', SKU: 'MIG', Nama_Barang: 'Migrasi', Harga_Jual: 1 }]);
    assert.strictEqual(createServices(opened).lowStock({}).find((p) => p.sku === 'MIG').sold_out, false);
    const target = await Database.open(path.join(dir, 'pos3.db'));
    await target.replaceWith(legacy.exportBuffer(), null);
    assert.ok(cols(target).includes('sold_out_at'));
  });

  await t('replaceWith menolak file rusak tanpa mengubah data', async () => {
    const file = path.join(dir, 'pos2.db');
    const cur = await Database.open(file);
    createServices(cur).importRows([{ Barcode: '333', SKU: 'TETAP', Nama_Barang: 'Tetap', Harga_Jual: 1 }]);
    await assert.rejects(cur.replaceWith(Buffer.from('rusak'), path.join(dir, 'backup')), /bukan database POS/);
    assert.ok(createServices(await Database.open(file)).getProduct('TETAP'));
  });

  await t('simpan tahan mati listrik: tanpa file .tmp tersisa, file selalu utuh', async () => {
    const file = path.join(dir, 'aman.db');
    const cur = await Database.open(file);
    const v0 = cur.version;
    createServices(cur).importRows([{ Barcode: '444', SKU: 'AMAN', Nama_Barang: 'Aman', Harga_Jual: 1 }]);
    assert.ok(cur.version > v0);
    assert.ok(!fs.existsSync(`${file}.tmp`));
    assert.ok(await Database.isHealthy(fs.readFileSync(file)));
  });

  await t('file kosong / berisi nol / terpotong ditolak (tidak dibuka sebagai database baru yang kosong)', async () => {
    const good = fs.readFileSync(path.join(dir, 'aman.db'));
    for (const [name, buf] of [['nol.db', Buffer.alloc(good.length)], ['kosong.db', Buffer.alloc(0)], ['potong.db', good.subarray(0, good.length - 4096)]]) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, buf);
      await assert.rejects(Database.open(file), /not a database/, name);
      assert.strictEqual(await Database.isHealthy(buf), false, name);
      assert.strictEqual(fs.readFileSync(file).length, buf.length, `${name} tidak boleh ditimpa`);
    }
    assert.ok(require('../src/db').isCorruptError(new Error('file is not a database')));
    assert.ok(!require('../src/db').isCorruptError(new Error('EACCES: permission denied')));
  });

  await t('cadangan berkala pos-terbaru: hanya bila ada perubahan, disimpan N terakhir', async () => {
    const file = path.join(dir, 'berkala.db');
    const bdir = path.join(dir, 'cadangan-berkala');
    const cur = await Database.open(file);
    const svc = createServices(cur);
    svc.importRows([{ Barcode: '555', SKU: 'B1', Nama_Barang: 'Satu', Harga_Jual: 1 }]);
    const a = cur.backupRecent(bdir, { keep: 2 });
    assert.ok(a && /pos-terbaru-\d{8}-\d{6}\.db$/.test(a));
    assert.strictEqual(cur.backupRecent(bdir, { keep: 2 }), null, 'tanpa perubahan tidak dicadangkan lagi');
    const names = [];
    for (let i = 2; i <= 4; i += 1) {
      await new Promise((r) => setTimeout(r, 1100)); // nama file per detik
      svc.importRows([{ Barcode: `55${i}`, SKU: `B${i}`, Nama_Barang: `Barang ${i}`, Harga_Jual: 1 }]);
      names.push(path.basename(cur.backupRecent(bdir, { keep: 2 })));
    }
    assert.deepStrictEqual(fs.readdirSync(bdir).sort(), names.slice(-2).sort());
    assert.ok(await Database.isHealthy(fs.readFileSync(path.join(bdir, names[2]))));
  });

  await t('database rusak: cadangan utuh terbaru dipilih, file rusak disimpan, data kembali', async () => {
    const file = path.join(dir, 'toko.db');
    const bdir = path.join(dir, 'cadangan-toko');
    const cur = await Database.open(file);
    const svc = createServices(cur);
    svc.importRows([{ Barcode: '666', SKU: 'PAGI', Nama_Barang: 'Pagi', Harga_Jual: 1 }]);
    cur.backup(bdir); // cadangan harian
    const old = path.join(bdir, fs.readdirSync(bdir)[0]);
    fs.utimesSync(old, new Date(Date.now() - 3600e3), new Date(Date.now() - 3600e3));
    svc.importRows([{ Barcode: '667', SKU: 'SIANG', Nama_Barang: 'Siang', Harga_Jual: 1 }]);
    const recent = cur.backupRecent(bdir);
    // cadangan terbaru yang rusak dilewati; sebelum-pulih tidak ikut
    const bad = path.join(bdir, 'pos-terbaru-29991231-235959.db');
    fs.writeFileSync(bad, Buffer.alloc(8192));
    fs.writeFileSync(path.join(bdir, 'sebelum-pulih-29991231235959.db'), fs.readFileSync(file));
    const cands = await Database.recoveryCandidates(bdir, { max: 3 });
    assert.deepStrictEqual(cands.map((c) => c.name), [path.basename(recent), path.basename(old)]);
    // listrik padam: file utama berisi nol
    fs.writeFileSync(file, Buffer.alloc(fs.statSync(file).size));
    await assert.rejects(Database.open(file), /not a database/);
    const { broken } = Database.restoreFrom(file, cands[0].file);
    assert.ok(/pos-rusak-\d{8}-\d{6}\.db$/.test(broken) && fs.readFileSync(broken).every((x) => x === 0));
    const back = createServices(await Database.open(file));
    assert.ok(back.getProduct('PAGI') && back.getProduct('SIANG'));
    assert.deepStrictEqual(await Database.recoveryCandidates(path.join(dir, 'tidak-ada')), []);
  });

  console.log(`\n${passed} tes database lulus${process.exitCode ? ', ada yang GAGAL' : ''}.`);
  fs.rmSync(dir, { recursive: true, force: true });
})();
