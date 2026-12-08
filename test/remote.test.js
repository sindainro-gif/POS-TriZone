'use strict';
// Uji jaringan PC Gudang (server) ↔ PC Kasir (klien): node test/remote.test.js
const assert = require('assert');
const { Database } = require('../src/db');
const { createServices } = require('../src/services');
const { startServer, createRemoteClient, newPairKey, findServers, lanSubnets } = require('../src/remote');

let passed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (e) { console.error('  ✗', name, '\n   ', e.message); process.exitCode = 1; }
}

(async () => {
  const gudang = createServices(await Database.open(null));
  const key = newPairKey();
  const blocked = new Set(['mbConfig', 'archiveShift']);
  const server = await startServer({
    port: 0,
    host: '127.0.0.1',
    getKey: () => key,
    call: (m, args) => {
      if (blocked.has(m) || typeof gudang[m] !== 'function') { const e = new Error(`Perintah tidak dikenal: ${m}`); e.userFacing = true; throw e; }
      return gudang[m](...args);
    },
    info: () => ({ store_name: 'Toko Uji', version: '9.9.9' }),
  });
  const port = server.address().port;
  const kasir = createRemoteClient({ host: '127.0.0.1', port, key });
  const svc = kasir.services;

  await t('kode pasangan 6 digit', () => assert.match(newPairKey(), /^\d{6}$/));

  await t('ping mengembalikan nama toko & versi aplikasi PC Server', async () => {
    const p = await kasir.ping();
    assert.strictEqual(p.store_name, 'Toko Uji');
    assert.strictEqual(p.version, '9.9.9');
  });

  await t('gudang input barang → kasir melihat stok yang sama', async () => {
    gudang.importRows([{ Barcode: '4006381333931', SKU: 'A-1', Nama_Barang: 'Barang A', Harga_Jual: 5000, Stok_Awal_Gudang: 50 }]);
    gudang.createTransfer({ sku: 'A-1', from_zone: 'warehouse', to_zone: 'floor', qty: 10 });
    const p = await svc.findByCode({ code: '4006381333931' });
    assert.strictEqual(p.floor_stock, 10);
    assert.strictEqual(p.warehouse_stock, 40);
  });

  await t('kasir jual → stok di gudang langsung berkurang', async () => {
    await svc.openShift({ cashier_name: 'Rina', initial_cash: 0 });
    const r = await svc.checkout({ items: [{ sku: 'A-1', qty: 3 }], payment_method: 'QRIS' });
    assert.strictEqual(r.total, 15000);
    assert.strictEqual(gudang.getProduct('A-1').floor_stock, 7);
  });

  await t('error bisnis dari server diteruskan apa adanya', async () => {
    await assert.rejects(svc.checkout({ items: [{ sku: 'A-1', qty: 1 }], payment_method: 'Bitcoin' }), /Metode pembayaran tidak dikenal/);
    await assert.rejects(svc.checkout({ items: [{ sku: 'TIDAK-ADA', qty: 1 }], payment_method: 'QRIS' }), /tidak ditemukan/);
  });

  await t('perintah terlarang & tidak dikenal ditolak', async () => {
    await assert.rejects(svc.mbConfig(), /belum ada di PC Server/);
    await assert.rejects(svc.archiveShift(), /belum ada di PC Server/);
    await assert.rejects(kasir.rpc('hapusSemua', []), /belum ada di PC Server/);
    assert.strictEqual(gudang.shiftSalesRows().length, 1);
  });

  await t('PC Server versi lama tidak mengenal fitur baru → pesan jelas berisi versi kedua PC (tanpa nama perintah internal)', async () => {
    const baru = createRemoteClient({ host: '127.0.0.1', port, key, version: '9.9.10' });
    await baru.ping();
    await assert.rejects(baru.services['main.createOrder']({}), (e) => {
      assert.strictEqual(e.message, 'Fitur ini belum ada di PC Server karena aplikasinya masih versi lama (9.9.9). Perbarui aplikasi POS di PC Server ke versi 9.9.10 (sama dengan komputer ini), lalu coba lagi.');
      assert.ok(e.outdated && e.userFacing);
      return true;
    });
    // Galat biasa dari PC Server tetap diteruskan apa adanya
    await assert.rejects(baru.services.checkout({ items: [{ sku: 'TIDAK-ADA', qty: 1 }], payment_method: 'Tunai' }), /tidak ditemukan/);
  });

  await t('kode pasangan salah ditolak', async () => {
    const salah = createRemoteClient({ host: '127.0.0.1', port, key: '000000' === key ? '111111' : '000000' });
    await assert.rejects(salah.services.listProducts({}), /Kode pasangan salah/);
  });

  await t('svc proxy tidak dianggap Promise', async () => {
    const same = await Promise.resolve(svc);
    assert.strictEqual(same, svc);
  });

  // ---- PC Server pindah alamat IP: cari di jaringan, yang kode pasangannya cocok dipakai
  const LOOP = [{ prefix: '127.0.0', own: [] }]; // 127.0.0.1–254 (server hanya di 127.0.0.1)

  await t('cari PC Server: ketemu, nama toko & versi, kode pasangan cocok / beda', async () => {
    const found = await findServers({ port, key, subnets: LOOP, timeout: 600 });
    assert.deepStrictEqual(found, [{ host: '127.0.0.1', port, store_name: 'Toko Uji', version: '9.9.9', paired: true }]);
    const other = await findServers({ port, key: key === '000000' ? '111111' : '000000', subnets: LOOP, timeout: 600 });
    assert.deepStrictEqual(other.map((s) => [s.host, s.paired]), [['127.0.0.1', false]]);
    assert.deepStrictEqual(await findServers({ port: port + 1 === 65536 ? port - 1 : port + 1, key, subnets: LOOP, timeout: 300 }), []);
  });

  await t('cari PC Server: alamat lama dicoba dulu, alamat sendiri dilewati, berhenti setelah ketemu', async () => {
    const asked = [];
    const probe = async (h) => { asked.push(h); if (h === '10.0.0.7') return { ok: true, app: 'POS Tri-Zone', store_name: 'X', version: '1' }; throw new Error('tidak ada'); };
    const r = await findServers({ port, subnets: [{ prefix: '10.0.0', own: ['10.0.0.20'] }], preferHost: '10.0.0.99', concurrency: 1, probe });
    assert.strictEqual(asked[0], '10.0.0.99');
    assert.ok(!asked.includes('10.0.0.20') && asked.length === 253); // 254 − alamat sendiri; alamat lama tidak dicoba dua kali
    assert.deepStrictEqual(r.map((s) => s.host), ['10.0.0.7']);
    // Bukan aplikasi POS (mis. printer jaringan di port yang sama) → diabaikan
    const notPos = await findServers({ port, subnets: [{ prefix: '10.0.1', own: [] }], probe: async () => ({ ok: true, app: 'Lain' }) });
    assert.deepStrictEqual(notPos, []);
  });

  await t('jaringan komputer ini: awalan /24, tanpa 169.254 / loopback / IPv6', () => {
    const ifaces = {
      'Wi-Fi': [{ family: 'IPv4', address: '192.168.1.16', internal: false }, { family: 'IPv6', address: 'fe80::1', internal: false }],
      Ethernet: [{ family: 'IPv4', address: '192.168.1.5', internal: false }],
      'Ethernet 2': [{ family: 'IPv4', address: '169.254.181.247', internal: false }],
      Loopback: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
      VPN: [{ family: 'IPv4', address: '10.8.0.2', internal: false }],
    };
    assert.deepStrictEqual(lanSubnets(ifaces), [{ prefix: '192.168.1', own: ['192.168.1.16', '192.168.1.5'] }, { prefix: '10.8.0', own: ['10.8.0.2'] }]);
  });

  await t('klien bisa pindah alamat tanpa dibuat ulang (setHost)', async () => {
    const c = createRemoteClient({ host: '127.0.0.9', port, key, timeout: 1000 });
    await assert.rejects(c.ping(1000), /Tidak terhubung/);
    c.setHost('127.0.0.1');
    assert.strictEqual(c.host, '127.0.0.1');
    assert.strictEqual((await c.ping()).store_name, 'Toko Uji');
    assert.ok(Array.isArray(await c.services.listProducts({})));
  });

  await t('server mati → pesan "Tidak terhubung"', async () => {
    await new Promise((r) => server.close(r));
    await assert.rejects(svc.listProducts({}), /Tidak terhubung ke PC Server/);
    await assert.rejects(kasir.ping(), /Tidak terhubung/);
  });

  console.log(`\n${passed} tes jaringan lulus${process.exitCode ? ', ada yang GAGAL' : ''}.`);
})();
