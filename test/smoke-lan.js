'use strict';
// Uji dua komputer di satu PC: electron test/smoke-lan.js <folder-output>
// Menyiapkan PC Gudang (server) sebagai proses Electron terpisah, lalu proses ini menjadi PC Kasir (klien).
const { app } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const out = path.resolve(process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('smoke-lan.js')) || path.join(os.tmpdir(), 'pos-smoke-lan'));
fs.mkdirSync(out, { recursive: true });
const PORT = 47850 + Math.floor(Math.random() * 100);
const KEY = '246810';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-lan-'));
const gudangDir = path.join(root, 'gudang');
const kasirDir = path.join(root, 'kasir');
fs.mkdirSync(gudangDir, { recursive: true });
fs.mkdirSync(kasirDir, { recursive: true });
fs.writeFileSync(path.join(gudangDir, 'device.json'), JSON.stringify({ mode: 'server', server_port: PORT, server_pair_key: KEY }));
// PC Kasir menyimpan alamat LAMA (PC Server pindah alamat): harus menemukan PC Server sendiri di 127.0.0.x
fs.writeFileSync(path.join(kasirDir, 'device.json'), JSON.stringify({ mode: 'client', server_host: '127.0.0.77', server_port: PORT, pair_key: KEY }));
process.env.POS_FIND_SUBNETS = '127.0.0';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function seedGudang() {
  // Database gudang disiapkan sebelum server dijalankan
  const { Database } = require('../src/db');
  const { createServices } = require('../src/services');
  const db = await Database.open(path.join(gudangDir, 'pos.db'));
  const svc = createServices(db);
  svc.importRows([{ Barcode: '4006381333931', SKU: 'BRS-001', Nama_Barang: 'Penebah Lidi @50 PCS Sima', Harga_Jual: 6000, Stok_Awal_Toko: 20, Stok_Awal_Gudang: 100 }]);
  svc.saveSettings({ store_name: 'Toko Uji LAN' });
  svc.saveUser({ name: 'Admin', role: 'admin', pin: '123456' });
  svc.saveUser({ name: 'Kasir LAN', role: 'kasir', pin: '135790' });
}

async function gudangServices() {
  const { Database } = require('../src/db');
  const { createServices } = require('../src/services');
  return createServices(await Database.open(path.join(gudangDir, 'pos.db')));
}
const readGudangStock = async () => (await gudangServices()).getProduct('BRS-001');

function startGudang() {
  return spawn(process.execPath, [path.join(__dirname, '..')], {
    env: { ...process.env, POS_DATA_DIR: gudangDir, POS_SERVER_HOST: '127.0.0.1', POS_PRINT_TO_PDF: out },
    stdio: 'ignore',
  });
}

let gudang;
process.env.POS_DATA_DIR = kasirDir;
process.env.POS_PRINT_TO_PDF = out;

(async () => {
  await seedGudang();
  gudang = startGudang();
  await wait(4000);
  require('../src/main.js');
})();

let started = false;
app.on('browser-window-created', (_e, win) => {
  if (started) return;
  started = true;
  const errors = [];
  win.webContents.on('console-message', (_ev, level, msg) => { if (level >= 3) errors.push(msg); });
  win.webContents.once('did-finish-load', async () => {
    const run = (js) => win.webContents.executeJavaScript(js);
    const shot = async (name) => { await wait(600); fs.writeFileSync(path.join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG()); console.log('screenshot', name); };
    try {
      win.setSize(1366, 820);
      await wait(1500);
      // PC Server pindah alamat: PC Kasir mencari sendiri saat start, menyimpan alamat baru, memberi tahu di layar
      let moved = null;
      for (let i = 0; i < 30 && !(moved && moved.connected); i++) {
        moved = (await run(`window.posBridge.call('app:status')`)).data;
        if (!moved.connected) await wait(500);
      }
      // Layar menanyakan status tiap 10 detik; pemberitahuan tampil 8 detik
      let movedToast = '';
      for (let i = 0; i < 30 && !/pindah alamat/.test(movedToast); i++) {
        movedToast = await run(`[...document.querySelectorAll('#toasts .toast')].map((t) => t.innerText).join(' | ')`);
        if (!/pindah alamat/.test(movedToast)) await wait(500);
      }
      const savedHost = JSON.parse(fs.readFileSync(path.join(kasirDir, 'device.json'), 'utf8')).server_host;
      console.log('PC Server pindah alamat:', JSON.stringify({ connected: moved.connected, server: moved.server, server_moved: moved.server_moved, savedHost, movedToast }));
      if (!moved.connected || savedHost !== '127.0.0.1' || !moved.server_moved || moved.server_moved.from !== '127.0.0.77' || moved.server_moved.to !== '127.0.0.1'
        || !/PC Server pindah alamat \(127\.0\.0\.77 → 127\.0\.0\.1\)/.test(movedToast)) throw new Error('PC Kasir tidak menemukan PC Server di alamat barunya');
      // Cari PC Server tanpa Pengaturan (semua pengguna, juga sebelum login): daftar, Sambungkan hanya bila kode pasangan cocok
      const cf = await run(`window.posBridge.call('conn:find')`);
      const cuBad = await run(`window.posBridge.call('conn:use', { host: '127.0.0.77' })`);
      const cuOk = await run(`window.posBridge.call('conn:use', { host: '127.0.0.1' })`);
      await run(`openFindServer()`);
      let fsText = '';
      for (let i = 0; i < 30 && !/kode pasangan cocok/.test(fsText); i++) { await wait(500); fsText = await run(`(document.querySelector('#fsList') || {}).innerText || ''`); }
      await shot('lan-00-cari-pc-server');
      await run(`document.querySelector('#modalRoot .modal-foot .btn.primary').click()`);
      console.log('cari PC Server (tanpa login):', JSON.stringify({ find: cf.ok ? cf.data.map((s) => [s.host, s.paired, s.current]) : cf.error, bad: cuBad.error, ok: cuOk.data, fsText: fsText.replace(/\s+/g, ' ') }));
      if (!cf.ok || !cf.data.some((s) => s.host === '127.0.0.1' && s.paired && s.current) || cuBad.ok || !/tidak bisa dipakai/.test(cuBad.error)
        || !cuOk.ok || !cuOk.data.connected || !/kode pasangan cocok/.test(fsText) || !/alamat yang dipakai sekarang/.test(fsText)) {
        throw new Error('Cari PC Server di luar Pengaturan tidak sesuai');
      }
      // Login kasir: akun diverifikasi di PC gudang
      const login = async () => {
        await run(`document.querySelector('#lgName').value='Kasir LAN'; document.querySelector('#lgPin').value='135790'; document.querySelector('#lgBtn').click();`);
        await wait(2500);
      };
      await login();
      await run(`if (document.querySelector('#osCash')) throw new Error('kolom modal awal laci masih ada'); document.querySelector('#osBtn').click();`);
      await wait(800);
      await run(`document.querySelector('#qtyInput').value = '3'`);
      await run(`(() => { const i = document.querySelector('#scanInput'); i.focus(); i.value = '4006381333931'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await wait(800);
      await run(`document.querySelector('#quickCash [data-v]').click()`); // Uang Pas (Tunai)
      await shot('lan-01-kasir-keranjang');
      await run(`document.querySelector('#payBtn').click()`);
      await wait(1200);
      await shot('lan-02-kasir-struk');
      await run(`document.querySelector('#modalRoot .btn.primary') && document.querySelector('#modalRoot .btn.primary').click()`);

      const p = await readGudangStock();
      console.log('stok di DB gudang setelah kasir jual 3:', p.floor_stock, p.warehouse_stock);
      if (p.floor_stock !== 17) throw new Error('stok gudang tidak berkurang');

      // Peran Kasir: menu Pengaturan & Mutasi tersembunyi, perintah admin ditolak
      const nav = await run(`[...document.querySelectorAll('.nav-btn')].filter((b) => !b.classList.contains('hidden')).map((b) => b.dataset.view).join(',')`);
      console.log('menu kasir:', nav);
      if (nav !== 'checkout,orders,products,shopee,barcode,shift') throw new Error('menu kasir tidak sesuai peran');
      const denied = await run(`window.posBridge.call('device:get')`);
      if (denied.ok) throw new Error('kasir bisa membuka pengaturan mode komputer');
      // Versi sama di PC Server & PC Kasir → tidak ada peringatan beda versi
      const ver = await run(`api('app:status').then((s) => ({ v: s.version, sv: s.server_version, mm: s.version_mismatch, warn: !!document.querySelector('#connVersion') }))`);
      console.log('versi kasir / server:', JSON.stringify(ver));
      if (!ver.v || ver.v !== ver.sv || ver.mm || ver.warn) throw new Error('versi PC Server tidak terbaca / dianggap berbeda');
      // Batal nota dari PC kasir: diteruskan ke PC server dan disetujui PIN Admin
      const lanSale = await run(`window.posBridge.call('sales:checkout', { items: [{ sku: 'BRS-001', qty: 1 }], payment_method: 'Tunai', cash_received: 6000 })`);
      const noRef = await run(`window.posBridge.call('receipt:void', { reason: 'Uji batal LAN', approver_pin: '123456', items: [] })`);
      if (!lanSale.ok || noRef.ok) throw new Error('persiapan batal nota LAN salah');
      const lanVoid2 = await run(`window.posBridge.call('receipt:void', { receipt_no: ${JSON.stringify(lanSale.data.receipt_no)}, reason: 'Uji batal LAN', approver_pin: '123456', items: [{ sku: 'BRS-001', destination: 'floor' }] })`);
      console.log('batal nota dari PC kasir:', JSON.stringify(lanVoid2.data ? [lanVoid2.data.receipt_no, lanVoid2.data.requested_by, lanVoid2.data.approved_by] : lanVoid2.error));
      if (!lanVoid2.ok || lanVoid2.data.requested_by !== 'Kasir LAN' || lanVoid2.data.approved_by !== 'Admin' || (await readGudangStock()).floor_stock !== 17) {
        throw new Error('batal nota dari PC kasir tidak diteruskan ke PC server');
      }
      // Cetak ulang nota dari PC kasir: PIN dicek di PC server (PIN kasir ditolak, PIN Admin menyetujui)
      const rpBad = await run(`window.posBridge.call('receipt:reprint', { receipt_no: ${JSON.stringify(lanSale.data.receipt_no)}, approver_pin: '135790' })`);
      const rpOk = await run(`window.posBridge.call('receipt:reprint', { receipt_no: ${JSON.stringify(lanSale.data.receipt_no)}, approver_pin: '123456' })`);
      console.log('cetak ulang dari PC kasir:', rpBad.error, '·', JSON.stringify(rpOk.data || rpOk.error));
      if (rpBad.ok || !rpOk.ok || rpOk.data.approved_by !== 'Admin' || !fs.existsSync(path.join(out, `${lanSale.data.receipt_no}.pdf`))) {
        throw new Error('cetak ulang nota dari PC kasir tidak sesuai');
      }
      // Ambil Master Barang dari PC kasir diteruskan ke PC gudang (di sana mother base belum diatur)
      const pull = await run(`window.posBridge.call('products:pullMaster')`);
      console.log('ambil master dari PC kasir:', JSON.stringify(pull));
      if (pull.ok || !/belum diatur/.test(pull.error) || /mother base/i.test(pull.error)) throw new Error('Perbarui Daftar Barang dari PC kasir tidak diteruskan ke PC gudang / pesannya tidak netral');
      await shot('lan-03-menu-kasir');
      // Pesanan dari PC kasir: tersimpan di PC server, stok belum dipotong, bisa dibatalkan dengan PIN Admin
      const tomorrow = (() => { const d = new Date(); d.setDate(d.getDate() + 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
      const lanOrder = await run(`window.posBridge.call('orders:create', { items: [{ sku: 'BRS-001', qty: 4 }], customer_name: 'Pelanggan LAN', pickup_date: '${tomorrow}', deposit: 10000 })`);
      const lanList = await run(`window.posBridge.call('orders:list', { status: 'baru' })`);
      console.log('pesanan dari PC kasir:', JSON.stringify(lanOrder.ok ? [lanOrder.data.order_no, lanOrder.data.created_by, lanOrder.data.total, lanOrder.data.deposit] : lanOrder.error));
      if (!lanOrder.ok || lanOrder.data.created_by !== 'Kasir LAN' || !lanList.ok || !lanList.data.some((o) => o.order_no === lanOrder.data.order_no)
        || (await readGudangStock()).floor_stock !== 17) {
        throw new Error('pesanan dari PC kasir tidak tersimpan di PC server / stok ikut terpotong');
      }
      const lanCancel = await run(`window.posBridge.call('orders:cancel', { order_no: '${lanOrder.data.order_no}', reason: 'Uji LAN', deposit_action: 'kembali', approver_pin: '123456' })`);
      if (!lanCancel.ok || lanCancel.data.status !== 'batal' || lanCancel.data.done_by !== 'Kasir LAN') throw new Error(`batal pesanan dari PC kasir gagal: ${JSON.stringify(lanCancel)}`);

      // Matikan PC gudang → kasir keluar lalu login lagi (login darurat dari cache akun)
      gudang.kill();
      await wait(1000);
      await run(`document.querySelector('#logoutBtn').click()`);
      await wait(2000);
      await login();
      const who = await run(`state.user && state.user.name`);
      console.log('login darurat:', who);
      if (who !== 'Kasir LAN') throw new Error('login darurat gagal');
      await run(`refreshConnection()`);
      await wait(4500);
      const badge = await run(`document.querySelector('#connBadge').innerText`);
      console.log('badge setelah gudang mati:', badge.replace(/\n/g, ' | '));
      await shot('lan-04-kasir-terputus');
      if (!/Terputus/.test(badge)) throw new Error('status terputus tidak tampil');

      // MODE DARURAT: scan dari cache, bayar → nota OFF-... tercetak, masuk antrian lokal
      const banner = await run(`document.querySelector('#emergencyBanner').innerText`);
      if (!/MODE DARURAT/.test(banner) || !/MODE DARURAT/.test(badge)) throw new Error('penanda MODE DARURAT tidak tampil');
      await run(`document.querySelector('#qtyInput').value = '2'`);
      await run(`(() => { const i = document.querySelector('#scanInput'); i.focus(); i.value = '4006381333931'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await wait(800);
      await run(`document.querySelector('#quickCash [data-v]').click()`); // Uang Pas (Tunai)
      const payDisabled = await run(`document.querySelector('#payBtn').disabled`);
      if (payDisabled) throw new Error('tombol Bayar nonaktif di mode darurat');
      // Pesanan disimpan di PC server: tidak bisa dibuat saat MODE DARURAT
      if (!(await run(`document.querySelector('#orderBtn').disabled`))) throw new Error('Jadikan Pesanan seharusnya nonaktif di mode darurat');
      await run(`document.querySelector('#payBtn').click()`);
      await wait(1500);
      const title = await run(`(document.querySelector('#modalRoot .modal-head') || {}).innerText || ''`);
      console.log('transaksi darurat:', title);
      await shot('lan-05-kasir-mode-darurat');
      const offNo = (title.match(/OFF-[\w-]+/) || [])[0];
      if (!offNo || !/MODE DARURAT/.test(title)) throw new Error('struk darurat OFF- tidak dibuat');
      if (!fs.existsSync(path.join(out, `${offNo}.pdf`))) throw new Error('nota darurat tidak tercetak');
      // PIN cetak ulang dicek di PC Server → tidak bisa saat MODE DARURAT
      const offReprint = await run(`window.posBridge.call('receipt:reprint', { receipt_no: '${offNo}', approver_pin: '123456' })`);
      if (offReprint.ok || !/MODE DARURAT/.test(offReprint.error)) throw new Error('cetak ulang saat MODE DARURAT seharusnya ditolak');
      await run(`document.querySelector('#modalRoot .btn.primary').click()`);
      const queued = await run(`api('app:status').then((s) => s.emergency.pending)`);
      if (queued !== 1) throw new Error(`antrian darurat seharusnya 1, tercatat ${queued}`);

      // Cetak barcode saat MODE DARURAT (akun Kasir): desain label & barang dari data di PC kasir
      const labelsBefore = fs.readdirSync(out).filter((f) => /^Label_.*\.pdf$/.test(f)).length;
      await run(`document.querySelector('[data-view=barcode]').click()`);
      await wait(1500);
      const lbOff = await run(`(async () => {
        const designs = await window.posBridge.call('labels:designs');
        if (!designs.ok) return { error: designs.error };
        const d = designs.data.find((x) => x.is_default) || designs.data[0];
        const pr = await window.posBridge.call('labels:print', { design_id: d.id, items: [{ sku: 'BRS-001', copies: 2 }] });
        return { designs: designs.data.length, view: state.view, reception: document.querySelector('#lbReception').innerText, print: pr.ok ? pr.data : pr.error };
      })()`);
      console.log('cetak label saat MODE DARURAT:', JSON.stringify(lbOff));
      const labelsAfter = fs.readdirSync(out).filter((f) => /^Label_.*\.pdf$/.test(f)).length;
      if (!lbOff.designs || lbOff.view !== 'barcode' || !lbOff.print || lbOff.print.labels !== 2 || labelsAfter !== labelsBefore + 1) {
        throw new Error('cetak barcode tidak berjalan saat MODE DARURAT');
      }
      await shot('lan-05b-cetak-label-darurat');
      const shpOff = await run(`window.posBridge.call('stock:shopee')`);
      if (!shpOff.ok || !Array.isArray(shpOff.data.rows) || !shpOff.data.offline_at) throw new Error(`Stok Shopee tidak terbuka saat MODE DARURAT: ${JSON.stringify(shpOff)}`);
      await run(`document.querySelector('[data-view=checkout]').click()`);

      // PC gudang menyala lagi → antrian terkirim otomatis
      gudang = startGudang();
      let st;
      for (let i = 0; i < 30; i++) {
        await wait(1000);
        st = await run(`refreshConnection().then(() => api('app:status'))`);
        if (st.connected && st.emergency.pending === 0) break;
      }
      console.log('setelah gudang menyala lagi:', JSON.stringify({ connected: st.connected, pending: st.emergency.pending }));
      await shot('lan-06-kasir-terhubung-kembali');
      if (!st.connected || st.emergency.pending !== 0) throw new Error('antrian darurat tidak terkirim');
      gudang.kill();
      await wait(1000);
      const g = await gudangServices();
      const sold = g.shiftSalesRows().filter((r) => r.receipt_no === offNo);
      console.log('stok gudang setelah sinkron:', g.getProduct('BRS-001').floor_stock, '· baris', offNo, sold.length);
      if (g.getProduct('BRS-001').floor_stock !== 15 || sold.length !== 1 || sold[0].qty_sold !== 2) throw new Error('transaksi darurat tidak tercatat benar di gudang');
    } catch (e) {
      console.error('SMOKE LAN GAGAL:', e);
      process.exitCode = 1;
    }
    if (errors.length) { console.error('Error konsol renderer:', errors); process.exitCode = 1; }
    if (gudang && !gudang.killed) gudang.kill();
    console.log('output:', out);
    app.quit();
  });
});
