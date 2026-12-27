'use strict';
// Uji asap UI: electron test/smoke.js [folder-output]
// Menjalankan aplikasi dengan database sementara, mengisi data contoh, melakukan transaksi lewat UI,
// lalu menyimpan screenshot tiap layar ke folder output.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const out = path.resolve(process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('smoke.js')) || path.join(os.tmpdir(), 'pos-smoke'));
fs.mkdirSync(out, { recursive: true });
process.env.POS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-smoke-data-'));
process.env.POS_REPORTS_DIR = path.join(process.env.POS_DATA_DIR, 'laporan');
process.env.POS_PRINT_TO_PDF = out; // nota "dicetak" ke PDF berukuran kertas thermal
process.env.POS_NO_SHELL_OPEN = '1'; // laporan yang dibuka Admin tidak benar-benar dibuka di program lain
// Laporan dari versi lama (belum terenkripsi, bertanggal kemarin): harus dienkripsi saat aplikasi dibuka.
// Laporan tahun 2020 (lebih dari 7 hari): harus terhapus otomatis saat aplikasi dibuka.
const yesterday = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; })();
const LEGACY_REPORT = `Shift_${yesterday}_080000`;
const OLD_REPORT = 'Shift_20200101_000000';
for (const dirName of [LEGACY_REPORT, OLD_REPORT]) {
  fs.mkdirSync(path.join(process.env.POS_REPORTS_DIR, dirName), { recursive: true });
  fs.writeFileSync(path.join(process.env.POS_REPORTS_DIR, dirName, `Rekap_${dirName}.pdf`), '%PDF-1.4 laporan lama');
  fs.writeFileSync(path.join(process.env.POS_REPORTS_DIR, dirName, `Penjualan_${dirName}.csv`), 'No_Struk;Waktu\nINV-LAMA;2020');
}

const { getServices } = require('../src/main.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Teks di dalam file PDF (untuk memeriksa isi PDF yang dibuat aplikasi)
function pdfText(file) {
  const PDFParser = require('pdf2json');
  return new Promise((resolve, reject) => {
    const p = new PDFParser(null, true);
    p.on('pdfParser_dataError', (e) => reject(e.parserError || e));
    p.on('pdfParser_dataReady', () => resolve(p.getRawTextContent().replace(/\s+/g, ' ')));
    p.parseBuffer(fs.readFileSync(file));
  });
}

let started = false;
app.on('browser-window-created', (_e, win) => {
  // Hanya jendela utama; jendela tersembunyi untuk PDF/cetak diabaikan
  if (started) return;
  started = true;
  const errors = [];
  win.webContents.on('console-message', (_ev, level, msg, line, src) => { if (level >= 2) errors.push(`${msg} (${path.basename(src || '')}:${line})`); });
  win.webContents.once('did-finish-load', async () => {
    const run = (js) => win.webContents.executeJavaScript(js);
    const shot = async (name) => {
      await wait(500);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(out, `${name}.png`), img.toPNG());
      console.log('screenshot', name);
    };
    try {
      win.setSize(1366, 820);
      const svc = getServices();
      svc.importRows([
        { Barcode: '8991234567890', SKU: 'MNM-001', Nama_Barang: 'Air Mineral 600ml', Merk: 'Segar', Kategori: 'Minuman', Harga_Jual: 3500, Satuan_Masuk: 'Dus', Rasio_Isi_Dus: 24, Stok_Awal_Toko: 30, Stok_Awal_Gudang: 96, Stok_Awal_BS: 2, Min_Alert_Toko: 12 },
        { Barcode: '8997654321098', SKU: 'SNK-010', Nama_Barang: 'Keripik Kentang 68g', Merk: 'Renyah', Kategori: 'Makanan Ringan', Harga_Jual: 11500, Satuan_Masuk: 'Karton', Rasio_Isi_Dus: 40, Stok_Awal_Toko: 4, Stok_Awal_Gudang: 80, Min_Alert_Toko: 10 },
        { Barcode: '8990001112223', SKU: 'SBN-005', Nama_Barang: 'Sabun Mandi 85g', Merk: 'Wangi', Kategori: 'Perawatan', Harga_Jual: 4200, Rasio_Isi_Dus: 72, Stok_Awal_Toko: 15, Stok_Awal_Gudang: 0, Stok_Awal_BS: 3, Min_Alert_Toko: 5 },
      ]);
      svc.saveSettings({ store_name: 'Toko Sumber Rejeki', store_address: 'Jl. Merdeka No. 1',
        receipt_header: 'KANO 5000 SEPANJANG\nJl. Raya Wonocolo No. 48\nTelp:085111328510', receipt_footer: 'KUMPULKAN HINGGA 200 BIJI\nDAN TUKARKAN SOUVENIR' });
      await wait(800);
      // Database baru tanpa akun → layar "Buat Akun Admin"
      const sub = await run(`document.querySelector('#lgSub').textContent`);
      if (!/ADMIN/.test(sub)) throw new Error('layar buat akun admin tidak tampil');
      await shot('00-buat-akun-admin');
      const login = async (name, pin, pin2) => {
        await run(`document.querySelector('#lgName').value=${JSON.stringify(name)}; document.querySelector('#lgPin').value=${JSON.stringify(pin)};
          document.querySelector('#lgPin2').value=${JSON.stringify(pin2 || '')}; document.querySelector('#lgBtn').click();`);
        await wait(2000); // halaman dimuat ulang setelah login
      };
      await login('Pemilik', '111111', '111111');
      await shot('01-kasir-belum-shift');

      // Ukuran tampilan: A+ dua kali → 125%; Ctrl+0 → 100%; Ctrl+= → 110% dan tetap berlaku setelah muat ulang
      const zoomOf = () => run(`({ f: window.posBridge.getZoom(), lbl: document.querySelector('#zoomCtl [data-zoom="0"]').textContent, saved: localStorage.getItem('pos-zoom'), w: window.innerWidth })`);
      const z100 = await zoomOf();
      await run(`document.querySelector('#zoomCtl [data-zoom="1"]').click(); document.querySelector('#zoomCtl [data-zoom="1"]').click();`);
      await wait(400);
      const z125 = await zoomOf();
      console.log('ukuran tampilan:', JSON.stringify({ awal: z100, besar: z125 }));
      if (Math.abs(z100.f - 1) > 0.001 || Math.abs(z125.f - 1.25) > 0.001 || z125.lbl !== '125%' || z125.saved !== '1.25' || !(z125.w < z100.w)) {
        throw new Error('tombol A+ tidak memperbesar tampilan');
      }
      await shot('01b-tampilan-125');
      await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '0', ctrlKey: true, bubbles: true }))`);
      if (Math.abs((await zoomOf()).f - 1) > 0.001) throw new Error('Ctrl+0 tidak mengembalikan tampilan ke 100%');
      await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '=', ctrlKey: true, bubbles: true }))`);
      win.webContents.reload();
      await new Promise((r) => win.webContents.once('did-finish-load', r));
      await wait(1500);
      const zReload = await zoomOf();
      if (Math.abs(zReload.f - 1.1) > 0.001 || zReload.lbl !== '110%') throw new Error(`ukuran tampilan tidak bertahan setelah muat ulang: ${JSON.stringify(zReload)}`);
      if (!win.isVisible()) throw new Error('jendela aplikasi tidak tampil (ready-to-show tidak terpicu?)');
      await run(`document.querySelector('#zoomCtl [data-zoom="0"]').click()`); // kembali 100% untuk langkah berikutnya
      await wait(300);

      // Lebar menu samping: geser garis batas (180–400 px), klik dua kali = 248, ciutkan jadi ikon; tersimpan per komputer
      const sbOf = () => run(`({ w: Math.round(document.querySelector('.sidebar').getBoundingClientRect().width), saved: localStorage.getItem('pos-sidebar-w'),
        col: document.body.classList.contains('sb-collapsed'), savedCol: localStorage.getItem('pos-sidebar-collapsed') })`);
      const sbDrag = (x) => run(`(() => { const r = document.querySelector('#sbResizer'); const o = { bubbles: true, pointerId: 1, button: 0, clientY: 300 };
        r.dispatchEvent(new PointerEvent('pointerdown', { ...o, clientX: 248 })); r.dispatchEvent(new PointerEvent('pointermove', { ...o, clientX: ${x} }));
        r.dispatchEvent(new PointerEvent('pointerup', { ...o, clientX: ${x} })); })()`);
      const sbDbl = () => run(`document.querySelector('#sbResizer').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
      await sbDrag(320);
      const sb320 = await sbOf();
      await sbDrag(50);
      const sbMin = await sbOf();
      await sbDrag(900);
      const sbMax = await sbOf();
      await sbDbl();
      const sbDef = await sbOf();
      console.log('lebar menu:', JSON.stringify({ geser: sb320, min: sbMin, max: sbMax, klikDua: sbDef }));
      if (sb320.w !== 320 || sb320.saved !== '320' || sbMin.w !== 180 || sbMax.w !== 400 || sbDef.w !== 248 || sbDef.saved !== '248') throw new Error('geser lebar menu tidak sesuai');
      await sbDrag(300);
      await run(`document.querySelector('#sbToggle').click()`);
      await wait(300);
      const sbCol = await run(`({ w: Math.round(document.querySelector('.sidebar').getBoundingClientRect().width),
        label: getComputedStyle(document.querySelector('#nav [data-view="checkout"] span:nth-child(2)')).display,
        tip: document.querySelector('#nav [data-view="checkout"]').title, saved: localStorage.getItem('pos-sidebar-collapsed'),
        resizer: getComputedStyle(document.querySelector('#sbResizer')).display, theme: getComputedStyle(document.querySelector('#themeSeg')).display,
        toggle: getComputedStyle(document.querySelector('#sbToggle')).display, settings: getComputedStyle(document.querySelector('.sidebar-foot [data-view="settings"]')).display })`);
      await run(`document.querySelector('#nav [data-view="products"]').click()`);
      await wait(400);
      const sbNav = await run('state.view');
      await run(`document.querySelector('#nav [data-view="checkout"]').click()`);
      await wait(400);
      console.log('menu ciut:', JSON.stringify({ ...sbCol, klikMenu: sbNav }));
      if (sbCol.w > 72 || sbCol.label !== 'none' || sbCol.tip !== 'Kasir / Pembayaran' || sbCol.saved !== '1' || sbCol.resizer !== 'none' || sbCol.theme !== 'none'
        || sbCol.toggle === 'none' || sbCol.settings === 'none' || sbNav !== 'products') {
        throw new Error('tombol ciutkan menu tidak sesuai');
      }
      await shot('01c-menu-ciut');
      // Bertahan setelah aplikasi dimuat ulang; dilebarkan lagi kembali ke lebar sebelumnya
      win.webContents.reload();
      await new Promise((r) => win.webContents.once('did-finish-load', r));
      await wait(1500);
      const sbReload = await sbOf();
      await run(`document.querySelector('#sbToggle').click()`);
      await wait(300);
      const sbBack = await sbOf();
      await sbDbl(); // kembali ke ukuran awal untuk langkah berikutnya
      const sbEnd = await sbOf();
      console.log('menu setelah muat ulang:', JSON.stringify({ muatUlang: sbReload, dilebarkan: sbBack, akhir: sbEnd }));
      if (!sbReload.col || sbReload.w > 72 || sbBack.col || sbBack.w !== 300 || sbEnd.w !== 248 || sbEnd.savedCol !== '0') throw new Error('pilihan lebar menu tidak bertahan / tidak kembali');

      await run(`if (document.querySelector('#osCash')) throw new Error('kolom modal awal laci masih ada'); document.querySelector('#osBtn').click();`);
      await wait(600);
      // Dropdown saran: salah ketik "minral" tetap menemukan Air Mineral
      await run(`(() => { const i = document.querySelector('#scanInput'); i.focus(); i.value = 'minral'; i.dispatchEvent(new Event('input')); })()`);
      await wait(1500); // debounce 150 ms + pencarian (bisa lambat saat komputer sibuk)
      const suggest = await run(`[...document.querySelectorAll('.picker-list:not(.hidden) .picker-item .pname')].map((e) => e.textContent).join(' | ')`);
      console.log('saran untuk "minral":', suggest);
      await shot('02a-dropdown-mirip');
      if (!/Air Mineral 600ml/.test(suggest)) throw new Error('dropdown pencarian mirip tidak muncul');
      await run(`(() => { const i = document.querySelector('#scanInput'); i.value = ''; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); })()`);
      // Kursor default di kolom scan. Enter di scan kosong → Jumlah; isi jumlah, Enter → kembali ke scan → scan barang
      const focusNow = () => run(`document.activeElement.id`);
      const scan = async (code, qty) => {
        if (qty) {
          const toQty = await run(`(() => { const i = document.querySelector('#scanInput'); i.focus(); i.value = ''; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return document.activeElement.id; })()`);
          if (toQty !== 'qtyInput') throw new Error(`Enter di scan kosong tidak pindah ke Jumlah (${toQty})`);
          const back = await run(`(() => { const q = document.querySelector('#qtyInput'); q.value = '${qty}'; q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return document.activeElement.id; })()`);
          if (back !== 'scanInput') throw new Error(`Enter di Jumlah tidak kembali ke kolom scan (${back})`);
        }
        await run(`(() => { const i = document.querySelector('#scanInput'); i.focus(); i.value = ${JSON.stringify(code)}; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
        await wait(400);
      };
      const firstFocus = await focusNow();
      if (firstFocus !== 'scanInput') throw new Error(`kursor awal seharusnya di kolom scan (${firstFocus})`);
      // Suara kasir: tombol 🔊 menyalakan (bawaan mati); teks yang dibacakan ditangkap, tanpa suara sungguhan
      const voiceOff = await run(`document.querySelector('#voiceBtn').classList.contains('on')`);
      if (voiceOff) throw new Error('suara kasir seharusnya mati secara bawaan');
      await run(`window.__spoken = []; window.speechSynthesis.speak = (u) => window.__spoken.push(u.text); document.querySelector('#voiceBtn').click();`);
      const voiceOn = await run(`({ on: document.querySelector('#voiceBtn').classList.contains('on'), saved: JSON.parse(localStorage.getItem('pos-voice')).enabled, focus: document.activeElement.id })`);
      if (!voiceOn.on || !voiceOn.saved || voiceOn.focus !== 'scanInput') throw new Error(`tombol suara tidak aktif: ${JSON.stringify(voiceOn)}`);
      await scan('8991234567890', 12);
      const qtyAfter = await run(`document.querySelector('#qtyInput').value`);
      if (qtyAfter !== '1') throw new Error(`Jumlah tidak kembali ke 1 (${qtyAfter})`);
      const afterScan = await focusNow();
      if (afterScan !== 'scanInput') throw new Error(`setelah scan kursor seharusnya tetap di kolom scan (${afterScan})`);
      // Pengaturan suara: ganti ke "Nama + harga" lewat modal
      await run(`document.querySelector('#voiceCfg').click()`);
      await wait(400);
      await shot('02b-suara-kasir');
      await run(`(() => { const m = document.querySelector('#modalRoot'); m.querySelector('#vcMode').value = 'name_price';
        [...m.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent === 'Simpan').click(); })()`);
      await wait(300);
      await scan('8997654321098');
      await scan('8997654321098', 10); // melebihi display toko → peringatan tiga zona
      const spoken = await run(`window.__spoken`);
      console.log('suara kasir:', JSON.stringify(spoken));
      if (JSON.stringify(spoken) !== JSON.stringify(['Air Mineral 600ml', 'Keripik Kentang 68g, sebelas ribu lima ratus', 'sepuluh Keripik Kentang 68g, seratus lima belas ribu'])) {
        throw new Error('teks suara kasir tidak sesuai');
      }
      // Dimatikan lagi → tidak ada yang dibacakan
      await run(`document.querySelector('#voiceBtn').click()`);
      const silent = await run(`(() => { voice.announce({ name: 'Tes' }, 1); return { n: window.__spoken.length, on: document.querySelector('#voiceBtn').classList.contains('on') }; })()`);
      if (silent.n !== 3 || silent.on) throw new Error(`suara seharusnya mati: ${JSON.stringify(silent)}`);
      // Hanya metode Tunai: tidak ada pilihan metode; F12 = fokus Uang Diterima; ketik uang lalu Enter = bayar
      if (await run(`!!document.querySelector('#payMethods') || /QRIS|Transfer/.test(document.querySelector('#view-checkout').innerText)`)) throw new Error('pilihan metode pembayaran seharusnya sudah dihapus');
      const f12 = await run(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F12', bubbles: true }));
        return { focus: document.activeElement.id, view: state.view }; })()`);
      console.log('F12:', JSON.stringify(f12));
      if (f12.focus !== 'cashInput' || f12.view !== 'checkout') throw new Error('F12 tidak mengisi Uang Diterima');
      // F12 lagi di kolom Uang Diterima = Uang Pas
      const f12Pas = await run(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F12', bubbles: true }));
        return { cash: document.querySelector('#cashInput').value.replace(/\\D/g, ''), pas: document.querySelector('#quickCash [data-v]').dataset.v, focus: document.activeElement.id }; })()`);
      console.log('F12 lagi:', JSON.stringify(f12Pas));
      if (f12Pas.cash !== f12Pas.pas || f12Pas.focus !== 'cashInput') throw new Error('F12 kedua tidak mengisi Uang Pas');
      await run(`(() => { const c = document.querySelector('#cashInput'); c.value = '200.000'; c.dispatchEvent(new Event('input')); })()`);
      await shot('02-kasir-keranjang');
      // Jumlah barang (biji) & jenis barang terlihat jelas sebelum Bayar: 11 Keripik + 12 Air Mineral
      const counts = await run(`({ qty: document.querySelector('#coQty').textContent, kinds: document.querySelector('#coKinds').textContent, text: document.querySelector('.co-counts').innerText.replace(/\\s+/g, ' ') })`);
      console.log('jumlah di kasir:', JSON.stringify(counts));
      if (counts.qty !== '23' || counts.kinds !== '2' || !/Jumlah Barang 23 Biji/.test(counts.text) || !/Jenis Barang 2 jenis/.test(counts.text)) throw new Error('jumlah barang / jenis barang di kasir tidak sesuai');
      // Buka laci (tombol & F2): perintah ESC/POS ke printer nota (mode uji = file Laci_*.bin); tekan berulang < 1 detik diabaikan
      const laciFiles = () => fs.readdirSync(out).filter((f) => /^Laci_.*\.bin$/.test(f)).sort();
      const laci0 = laciFiles().length;
      await run(`document.querySelector('#drawerBtn').click()`);
      await wait(500);
      const laciToast = await run(`[...document.querySelectorAll('#toasts .toast')].map((t) => t.innerText).join(' | ')`);
      await wait(700);
      await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true })); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));`);
      await wait(500);
      const laci = laciFiles();
      const laciState = await run(`({ focus: document.activeElement.id, cash: document.querySelector('#cashInput').value, cart: document.querySelectorAll('#cartBody tr').length })`);
      console.log('buka laci:', laci.length - laci0, 'kali ·', JSON.stringify(laciState));
      if (laci.length - laci0 !== 2 || !/Laci dibuka/.test(laciToast) || !fs.readFileSync(path.join(out, laci[laci.length - 1])).equals(require('../src/drawer').KICK)
        || laciState.focus !== 'scanInput' || laciState.cash !== '200.000' || laciState.cart !== 2) {
        throw new Error('tombol / F2 buka laci tidak bekerja');
      }
      const alertText = await run(`document.querySelector('#stockAlert').className + ' | ' + document.querySelector('#stockAlert').innerText`);
      console.log('peringatan stok:', alertText);
      // Keripik: display toko 4, di keranjang 11 → tetap masuk keranjang dengan peringatan kuning
      const keripikQty = await run(`document.querySelector('#cartBody tr[data-sku="SNK-010"] [data-act=qty]').value`);
      if (keripikQty !== '11' || !/warn/.test(alertText) || !/Tetap dijual/.test(alertText)) throw new Error(`kasir seharusnya boleh menjual melebihi stok (qty ${keripikQty})`);
      const laciBayar = laciFiles().length;
      await run(`document.querySelector('#cashInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
      await wait(700);
      if (laciFiles().length !== laciBayar + 1) throw new Error('laci tidak terbuka otomatis saat Bayar');
      const receiptTitle = await run(`(document.querySelector('#modalRoot .modal-head') || {}).innerText || ''`);
      if (!/Transaksi Berhasil/.test(receiptTitle)) throw new Error('Enter di Uang Diterima tidak membayar');
      if (await run(`document.querySelector('#coQty').textContent + '/' + document.querySelector('#coKinds').textContent`) !== '0/0') throw new Error('jumlah barang tidak kembali 0 setelah bayar');
      await shot('03-kasir-struk');
      // Nota sudah tercetak otomatis → jendela Transaksi Berhasil tanpa tombol Cetak Ulang Nota
      const paidBtns = await run(`[...document.querySelectorAll('#modalRoot .modal-foot .btn')].map((b) => b.innerText.replace(/\\s+/g, ' ').trim())`);
      if (JSON.stringify(paidBtns) !== JSON.stringify(['Transaksi Baru Enter'])) throw new Error(`jendela Transaksi Berhasil seharusnya tanpa tombol cetak: ${JSON.stringify(paidBtns)}`);
      // Scanner (ketikan sangat cepat + Enter) saat jendela Transaksi Berhasil masih terbuka: jendela tertutup dan barang
      // langsung masuk (dulu scan pertama hanya menutup jendela, barang baru masuk di scan kedua)
      const key = (keyCode, ch) => {
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
        if (ch) win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
      };
      const scanKeys = async (code) => { for (const ch of code) { key(ch, ch); await wait(2); } key('Return', '\r'); await wait(700); };
      const coState = () => run(`({ cart: [...document.querySelectorAll('#cartBody tr')].map((t) => t.dataset.sku + 'x' + t.querySelector('[data-act=qty]').value).join(','),
        focus: document.activeElement.id, modal: (document.querySelector('#modalRoot .modal-head') || {}).innerText || '',
        qty: document.querySelector('#qtyInput').value, cash: document.querySelector('#cashInput').value })`);
      win.focus();
      await scanKeys('8990001112223');
      const scanModal = await coState();
      // Barcode yang jatuh ke kolom Jumlah / Uang Diterima: pindah ke kolom scan, isi kolom tetap, tidak langsung dibayar
      await run(`document.querySelector('#qtyInput').focus()`);
      await scanKeys('8990001112223');
      const scanQty = await coState();
      await run(`(() => { const c = document.querySelector('#cashInput'); c.value = '50.000'; c.dispatchEvent(new Event('input')); c.focus(); })()`);
      await scanKeys('8991234567890');
      const scanCash = await coState();
      console.log('scan di luar kolom scan:', JSON.stringify({ scanModal, scanQty, scanCash }));
      if (scanModal.cart !== 'SBN-005x1' || scanModal.modal || scanModal.focus !== 'scanInput') throw new Error('scan saat jendela Transaksi Berhasil terbuka tidak masuk keranjang');
      if (scanQty.cart !== 'SBN-005x2' || scanQty.qty !== '1' || scanQty.focus !== 'scanInput') throw new Error('barcode yang ter-scan ke kolom Jumlah tidak dipindah ke kolom scan');
      if (scanCash.cart !== 'MNM-001x1,SBN-005x2' || scanCash.cash !== '50.000' || scanCash.modal) throw new Error('barcode yang ter-scan ke Uang Diterima tidak dipindah ke kolom scan');
      // Uang Diterima tidak wajar (kembalian > Rp 1 juta) → dialog periksa dulu, kursor di Batal
      await run(`(() => { const c = document.querySelector('#cashInput'); c.value = '8.990.001.112.223'; c.dispatchEvent(new Event('input'));
        c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await wait(300);
      const bigCash = await run(`({ title: (document.querySelector('#modalRoot .modal-head') || {}).innerText || '', focus: document.activeElement.innerText })`);
      await run(`document.querySelector('#modalRoot .modal-foot .btn.ghost').click()`);
      await wait(300);
      console.log('uang tidak wajar:', JSON.stringify(bigCash));
      if (!/Periksa Uang Diterima/.test(bigCash.title) || bigCash.focus !== 'Batal' || (await coState()).cart !== 'MNM-001x1,SBN-005x2') throw new Error('uang diterima tidak wajar seharusnya ditanyakan dulu');
      // Nama diketik cepat lalu langsung Enter (daftar saran belum muncul): satu hasil → langsung masuk, bukan "tidak ditemukan";
      // barcode angka terbaca sebagian tetap "tidak ditemukan" (tidak memilih barang lain)
      await run(`views.checkout.focusScan()`);
      for (const ch of 'kerip') { key(ch, ch); await wait(30); }
      key('Return', '\r');
      await wait(900);
      const typedName = await coState();
      await scanKeys('89912345');
      const partial = await run(`({ cart: [...document.querySelectorAll('#cartBody tr')].length, alert: document.querySelector('#stockAlert').innerText })`);
      console.log('ketik nama + Enter:', JSON.stringify({ typedName, partial }));
      if (typedName.cart !== 'SNK-010x1,MNM-001x1,SBN-005x2' || partial.cart !== 3 || !/tidak ditemukan/.test(partial.alert)) throw new Error('ketik nama lalu Enter / scan sebagian tidak sesuai');
      await run(`(() => { while (document.querySelector('#cartBody [data-act=del]')) document.querySelector('#cartBody [data-act=del]').click();
        const c = document.querySelector('#cashInput'); c.value = ''; c.dispatchEvent(new Event('input')); })()`);

      svc.createTransfer({ sku: 'MNM-001', from_zone: 'floor', to_zone: 'damaged', qty: 1, reason: 'Pecah terinjak' });
      if (svc.getProduct('SNK-010').floor_stock !== -7) throw new Error(`display toko Keripik seharusnya -7: ${svc.getProduct('SNK-010').floor_stock}`);
      await run(`document.querySelector('[data-view=transfers]').click()`);
      await wait(600);
      const restock = await run(`({ first: document.querySelector('#trLowList .low-item').className + ' | ' + document.querySelector('#trLowList .low-item').innerText.replace(/\\s+/g, ' '),
        badge: (document.querySelector('#nav [data-view="transfers"] .nav-badge:not(.hidden)') || {}).textContent || '' })`);
      console.log('saran restock teratas:', JSON.stringify(restock));
      if (!/\bout\b/.test(restock.first) || !/MINUS -7/.test(restock.first) || !/Keripik/.test(restock.first) || !restock.badge) throw new Error('barang minus tidak tampil merah paling atas / badge Mutasi tidak muncul');
      // Form Mutasi: kursor awal di Barang, Enter di Barang kosong → Jumlah, Enter di Jumlah → Barang; Satuan bawaan Biji
      const trNav = await run(`(() => { const enter = (el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const start = document.activeElement.id; enter(document.querySelector('#trPicker')); const toQty = document.activeElement.id;
        enter(document.querySelector('#trQty')); return { start, toQty, back: document.activeElement.id, unit: document.querySelector('#trUnit').value }; })()`);
      console.log('navigasi Mutasi:', JSON.stringify(trNav));
      if (trNav.start !== 'trPicker' || trNav.toQty !== 'trQty' || trNav.back !== 'trPicker' || trNav.unit !== 'Biji') throw new Error('navigasi Enter Barang/Jumlah di Mutasi salah');
      // Form Mutasi multi-barang: scan → Jumlah → Enter = masuk list; Simpan = satu nomor mutasi
      const bsBefore = svc.getProduct('SNK-010').damaged_stock;
      // "Retur Pelanggan → Gudang BS" dan "Gudang BS → Dibuang / Dimusnahkan" sudah tidak ada di pilihan arah
      const trDirs = await run(`[...document.querySelectorAll('#trDirection option')].map((o) => o.textContent)`);
      // "Gudang BS → Supplier" pindah ke menu Retur Barang
      if (trDirs.some((t) => /^Retur Pelanggan → Gudang BS|Dibuang|Supplier/.test(t)) || trDirs.length !== 9) throw new Error(`pilihan arah Mutasi tidak sesuai: ${JSON.stringify(trDirs)}`);
      await run(`(() => { const d = document.querySelector('#trDirection'); d.value = 'warehouse>damaged'; d.dispatchEvent(new Event('change')); })()`);
      const trAdd = async (code, n) => {
        await run(`(() => { const i = document.querySelector('#trPicker'); i.focus(); i.value = ${JSON.stringify(code)}; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
        await wait(400);
        // Barang terpilih: namanya tetap terlihat di kolom Barang; setelah masuk list kolom kosong lagi
        const shown = await run(`document.querySelector('#trPicker').value`);
        await run(`(() => { const q = document.querySelector('#trQty'); q.value = '${n}'; q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
        const after = await run(`document.querySelector('#trPicker').value`);
        const want = svc.findByCode({ code }).name;
        if (shown !== want || after !== '') throw new Error(`nama barang terpilih tidak tampil di kolom Barang Mutasi: ${JSON.stringify({ shown, after, want })}`);
      };
      await trAdd('8997654321098', 2);
      await trAdd('8991234567890', 1);
      await trAdd('8997654321098', 1); // barang sama → jumlah digabung
      const trList = await run(`({ rows: [...document.querySelectorAll('#trItems tr[data-i]')].map((r) => r.children[1].textContent + ':' + r.querySelector('[data-act=qty]').value), focus: document.activeElement.id, total: document.querySelector('#trTotal').textContent })`);
      console.log('list Mutasi:', JSON.stringify(trList));
      if (trList.rows.join(',') !== 'SNK-010:3,MNM-001:1' || trList.focus !== 'trPicker') throw new Error('barang tidak masuk list Mutasi dengan benar');
      await shot('04-mutasi');
      await run(`document.querySelector('#trSubmit').click()`);
      await wait(300);
      await run(`document.querySelector('#modalRoot .btn.primary').click()`);
      await wait(700);
      const trDoc = await run(`({ first: document.querySelector('#trHistory tr').innerText.replace(/\\s+/g, ' '), left: document.querySelectorAll('#trItems tr[data-i]').length })`);
      console.log('riwayat Mutasi teratas:', JSON.stringify(trDoc));
      if (!/MT-\d{8}-\d{3}/.test(trDoc.first) || !/\b2 4\b/.test(trDoc.first) || trDoc.left !== 0) throw new Error('form Mutasi tidak tersimpan sebagai satu dokumen');
      if (svc.getProduct('SNK-010').damaged_stock !== bsBefore + 3) throw new Error('stok BS Keripik tidak bertambah 3');
      await run(`document.querySelector('#trHistory [data-id]').click()`);
      await wait(400);
      const trDetail = await run(`document.querySelectorAll('#modalRoot tbody tr').length`);
      if (trDetail !== 2) throw new Error(`detail mutasi seharusnya 2 baris, bukan ${trDetail}`);
      await shot('04b-mutasi-detail');
      await run(`document.querySelector('#modalRoot .btn.primary').click()`);
      await wait(200);
      // Gudang Utama → Gudang BS melebihi stok: boleh, dengan peringatan jadi minus (di sini hanya dilihat, tidak disimpan)
      await run(`(() => { const d = document.querySelector('#trDirection'); d.value = 'warehouse>damaged'; d.dispatchEvent(new Event('change')); })()`);
      await run(`(() => { const i = document.querySelector('#trPicker'); i.focus(); i.value = '8991234567890'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await wait(400);
      await run(`(() => { const q = document.querySelector('#trQty'); q.value = '9000'; q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await wait(200);
      const bsMinus = await run(`({ row: document.querySelector('#trItems tr[data-i]').innerText })`);
      await run(`document.querySelector('#trSubmit').click()`);
      await wait(300);
      bsMinus.confirm = await run(`document.querySelector('#modalRoot').innerText`);
      await shot('04b-mutasi-bs-minus');
      await run(`[...document.querySelectorAll('#modalRoot .modal-foot .btn')].find((b) => !b.classList.contains('primary')).click()`);
      await wait(200);
      await run(`(() => { const d = document.querySelector('#trDirection'); d.value = 'warehouse>floor'; d.dispatchEvent(new Event('change')); })()`);
      bsMinus.other = await run(`document.querySelector('#trItems tr[data-i]').innerText`);
      await run(`document.querySelector('#trItems [data-act=del]').click()`);
      console.log('mutasi ke BS jadi minus:', JSON.stringify(bsMinus));
      if (!/→ jadi -/.test(bsMinus.row) || !/akan menjadi minus untuk 1 barang/.test(bsMinus.confirm) || !/KURANG/.test(bsMinus.other)) throw new Error('peringatan minus Mutasi ke Gudang BS salah');
      // Satuan Coly: tekan C di Jumlah → 2 Coly isi 24 = 48 Biji; satuan kembali ke Biji setelah masuk list
      const whMnm = svc.getProduct('MNM-001').warehouse_stock;
      const flMnm = svc.getProduct('MNM-001').floor_stock;
      await run(`(() => { const d = document.querySelector('#trDirection'); d.value = 'warehouse>floor'; d.dispatchEvent(new Event('change')); })()`);
      await run(`(() => { const i = document.querySelector('#trPicker'); i.focus(); i.value = '8991234567890'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await wait(400);
      const colyPick = await run(`(() => { const q = document.querySelector('#trQty'); q.value = '2'; q.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
        return { unit: document.querySelector('#trUnit').value, opt: document.querySelector('#trUnit option[value="Coly"]').textContent,
          hl: document.querySelector('.unit-field').classList.contains('coly'), qty: q.value, focus: document.activeElement.id }; })()`);
      await shot('04c-mutasi-coly-pilih');
      await run(`document.querySelector('#trQty').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
      await wait(200);
      const colyList = await run(`({ row: document.querySelector('#trItems tr[data-i]').innerText.replace(/\\s+/g, ' '), total: document.querySelector('#trTotal').textContent,
        unit: document.querySelector('#trUnit').value, hl: document.querySelector('.unit-field').classList.contains('coly') })`);
      console.log('mutasi coly:', JSON.stringify({ pilih: colyPick, list: colyList }));
      if (colyPick.unit !== 'Coly' || colyPick.opt !== 'Coly (isi 24)' || !colyPick.hl || colyPick.qty !== '2' || colyPick.focus !== 'trQty'
        || !/Coly \(isi 24\) = 48 Biji/.test(colyList.row) || colyList.total !== '1 baris · 48 Biji' || colyList.unit !== 'Biji' || colyList.hl) {
        throw new Error('pilihan satuan Coly di Mutasi tidak sesuai');
      }
      await run(`document.querySelector('#trSubmit').click()`);
      await wait(300);
      const colyConfirm = await run(`document.querySelector('#modalRoot').innerText`);
      await run(`document.querySelector('#modalRoot .btn.primary').click()`);
      await wait(700);
      if (!/48 Biji/.test(colyConfirm) || svc.getProduct('MNM-001').warehouse_stock !== whMnm - 48 || svc.getProduct('MNM-001').floor_stock !== flMnm + 48) {
        throw new Error('mutasi 2 Coly tidak memindahkan 48 Biji');
      }
      await run(`document.querySelector('#trHistory [data-id]').click()`);
      await wait(400);
      const colyDetail = await run(`document.querySelector('#modalRoot tbody').innerText.replace(/\\s+/g, ' ')`);
      console.log('detail mutasi coly:', colyDetail);
      if (!/2 Coly \(isi 24\) = 48 Biji/.test(colyDetail)) throw new Error('detail mutasi tidak menampilkan Coly');
      await shot('04c-mutasi-coly-detail');
      // Batalkan mutasi Coly: PIN salah ditolak; PIN Admin → stok kembali, lencana Dibatalkan di riwayat
      await run(`[...document.querySelectorAll('#modalRoot .modal-foot .btn')].find((b) => b.textContent === 'Batalkan Mutasi').click()`);
      await wait(400);
      await run(`(() => { const m = document.querySelector('#modalRoot'); m.querySelector('#dcReason').value = 'Salah input jumlah'; m.querySelector('#dcPin').value = '000000';
        m.querySelector('.modal-foot .btn.danger').click(); })()`);
      await wait(1500);
      if (svc.getProduct('MNM-001').warehouse_stock !== whMnm - 48) throw new Error('PIN salah seharusnya tidak membatalkan mutasi');
      await shot('04d-batal-mutasi');
      await run(`(() => { const m = document.querySelector('#modalRoot'); m.querySelector('#dcPin').value = '111111'; m.querySelector('.modal-foot .btn.danger').click(); })()`);
      await wait(1200);
      const trCancel = await run(`({ row: document.querySelector('#trHistory tr').innerText.replace(/\\s+/g, ' '), cls: document.querySelector('#trHistory tr').className, modal: document.querySelectorAll('#modalRoot .modal').length })`);
      console.log('batal mutasi:', JSON.stringify(trCancel), svc.getProduct('MNM-001').warehouse_stock, svc.getProduct('MNM-001').floor_stock);
      if (!/Dibatalkan/.test(trCancel.row) || trCancel.cls !== 'cancelled' || trCancel.modal !== 0
        || svc.getProduct('MNM-001').warehouse_stock !== whMnm || svc.getProduct('MNM-001').floor_stock !== flMnm) {
        throw new Error('batal mutasi dari layar tidak sesuai');
      }
      await run(`document.querySelector('#trHistory [data-id]').click()`);
      await wait(400);
      const trCancelDetail = await run(`({ info: document.querySelector('#modalRoot .alert.danger') ? document.querySelector('#modalRoot .alert.danger').innerText : '',
        btn: [...document.querySelectorAll('#modalRoot .modal-foot .btn')].map((b) => b.textContent).join(',') })`);
      if (!/Dibatalkan/.test(trCancelDetail.info) || !/Salah input jumlah/.test(trCancelDetail.info) || /Batalkan Mutasi/.test(trCancelDetail.btn)) throw new Error('detail mutasi batal tidak sesuai');
      await shot('04e-mutasi-dibatalkan');
      await run(`document.querySelector('#modalRoot .btn.primary').click()`);
      await wait(200);

      // Retur Barang (menu sendiri): Gudang BS → supplier, dokumen RB-..., stok BS berkurang; tidak muncul di riwayat Mutasi
      const bsRetur = svc.getProduct('SNK-010').damaged_stock;
      await run(`document.querySelector('#nav [data-view="returns"]').click()`);
      await wait(700);
      const rtForm = await run(`({ view: state.view, from: [...document.querySelectorAll('#rtFrom option')].map((o) => o.value).join(','), focus: document.activeElement.id })`);
      if (rtForm.view !== 'returns' || rtForm.from !== 'damaged,warehouse' || rtForm.focus !== 'rtPicker') throw new Error(`menu Retur Barang tidak terbuka dengan benar: ${JSON.stringify(rtForm)}`);
      await run(`(() => { document.querySelector('#rtSupplier').value = 'PT Renyah Abadi'; document.querySelector('#rtRef').value = 'SR-0001';
        const i = document.querySelector('#rtPicker'); i.focus(); i.value = '8997654321098'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await wait(400);
      const rtPicked = await run(`({ name: document.querySelector('#rtPicker').value, focus: document.activeElement.id })`);
      await run(`(() => { const q = document.querySelector('#rtQty'); q.value = '2'; q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await run(`[...document.querySelectorAll('#rtReasonChips .chip')].find((c) => c.textContent === 'Cacat pabrik').click()`);
      const rtList = await run(`({ rows: [...document.querySelectorAll('#rtItems tr[data-i]')].map((r) => r.children[1].textContent + ':' + r.querySelector('[data-act=qty]').value).join(','),
        picker: document.querySelector('#rtPicker').value, total: document.querySelector('#rtTotal').textContent })`);
      console.log('form Retur:', JSON.stringify({ rtPicked, rtList }));
      if (rtPicked.name !== 'Keripik Kentang 68g' || rtPicked.focus !== 'rtQty' || rtList.rows !== 'SNK-010:2' || rtList.picker !== '') throw new Error('barang tidak masuk list Retur dengan benar');
      await shot('04f-retur-barang');
      await run(`document.querySelector('#rtSubmit').click()`);
      await wait(300);
      await run(`document.querySelector('#modalRoot .btn.primary').click()`);
      await wait(800);
      // Setelah tersimpan: tawaran Unduh PDF Surat Retur → PDF A4 tersimpan (uji: folder unduhan, tanpa dialog)
      process.env.POS_SAVE_DIR = path.join(out, 'unduhan');
      const rtPdfAsk = await run(`(document.querySelector('#modalRoot .modal-head') || {}).innerText || ''`);
      await run(`document.querySelector('#modalRoot .btn.primary').click()`);
      await wait(2500);
      const rtPdfFile = fs.readdirSync(process.env.POS_SAVE_DIR).find((n) => /^Surat_Retur_RB-\d{8}-001\.pdf$/.test(n));
      const rtPdfText = rtPdfFile ? await pdfText(path.join(process.env.POS_SAVE_DIR, rtPdfFile)) : '';
      console.log('PDF Surat Retur:', rtPdfAsk, rtPdfFile, JSON.stringify(rtPdfText.slice(0, 300)));
      if (!/Unduh PDF Surat Retur/.test(rtPdfAsk) || !rtPdfFile || !/SURAT RETUR BARANG/.test(rtPdfText) || !/PT Renyah Abadi/.test(rtPdfText) || !/SR-0001/.test(rtPdfText)
        || !/Keripik Kentang 68g/.test(rtPdfText) || !/Diterima oleh/.test(rtPdfText)) throw new Error('PDF Surat Retur tidak terbentuk / isinya tidak sesuai');
      const rtDoc = await run(`({ first: document.querySelector('#rtHistory tr').innerText.replace(/\\s+/g, ' '), left: document.querySelectorAll('#rtItems tr[data-i]').length })`);
      console.log('riwayat Retur teratas:', JSON.stringify(rtDoc));
      if (!/RB-\d{8}-001/.test(rtDoc.first) || !/PT Renyah Abadi/.test(rtDoc.first) || !/SR-0001/.test(rtDoc.first) || !/Cacat pabrik/.test(rtDoc.first) || rtDoc.left !== 0
        || svc.getProduct('SNK-010').damaged_stock !== bsRetur - 2) throw new Error('Retur Barang tidak tersimpan / stok BS tidak berkurang');
      await run(`document.querySelector('#rtHistory [data-id]').click()`);
      await wait(400);
      const rtDetail = await run(`({ title: document.querySelector('#modalRoot .modal-head').innerText, btn: [...document.querySelectorAll('#modalRoot .modal-foot .btn')].map((b) => b.textContent).join(',') })`);
      if (!/^Retur RB-/.test(rtDetail.title) || !/Ubah Retur/.test(rtDetail.btn) || !/Hapus Retur/.test(rtDetail.btn)) throw new Error(`detail Retur tidak sesuai: ${JSON.stringify(rtDetail)}`);
      await shot('04g-retur-detail');
      await run(`document.querySelector('#modalRoot .btn.primary').click()`);
      await wait(200);
      // Stok Gudang BS tidak cukup (Sabun: BS 3, diretur 5): tetap bisa disimpan, stok jadi minus, dicatat
      const bsSabun = svc.getProduct('SBN-005').damaged_stock;
      await run(`(() => { const i = document.querySelector('#rtPicker'); i.focus(); i.value = '8990001112223'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await wait(400);
      await run(`(() => { const q = document.querySelector('#rtQty'); q.value = '${bsSabun + 2}'; q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await wait(200);
      const rtShortForm = await run(`({ note: document.querySelector('#rtShortNote').classList.contains('hidden') ? '' : document.querySelector('#rtShortNote').innerText,
        cell: document.querySelector('#rtItems tr[data-i] td:nth-child(6)').innerText })`);
      await run(`document.querySelector('#rtSubmit').click()`);
      await wait(300);
      const rtShortConfirm = await run(`({ text: document.querySelector('#modalRoot .modal-body').innerText, ok: document.querySelector('#modalRoot .btn.primary').innerText })`);
      await shot('04h-retur-stok-kurang');
      await run(`document.querySelector('#modalRoot .btn.primary').click()`);
      await wait(900);
      await run(`document.querySelector('#modalRoot .btn.ghost').click()`); // tidak unduh PDF
      await wait(300);
      const rtShort = await run(`({ first: document.querySelector('#rtHistory tr').innerText.replace(/\\s+/g, ' '), shorts: [...document.querySelectorAll('#rtShorts tr')].map((r) => r.innerText.replace(/\\s+/g, ' ')) })`);
      console.log('retur stok kurang:', JSON.stringify({ rtShortForm, rtShortConfirm, rtShort }));
      if (!/1 barang stok Gudang BS-nya tidak cukup/.test(rtShortForm.note) || !/KURANG/.test(rtShortForm.cell) || !/Sabun Mandi 85g: stok 3, diretur 5/.test(rtShortConfirm.text)
        || rtShortConfirm.ok !== 'Tetap Simpan' || !/Stok kurang 1/.test(rtShort.first) || rtShort.shorts.length !== 1 || !/SBN-005 Sabun Mandi 85g 3 5 2$/.test(rtShort.shorts[0])
        || svc.getProduct('SBN-005').damaged_stock !== bsSabun - 5) throw new Error('retur dengan stok Gudang BS tidak cukup seharusnya tetap tersimpan dan dicatat');
      await shot('04i-retur-catatan-stok-kurang');
      // Status kirim (centang per dokumen): RB-…-001 dicentang dimuat / dikirim → filter "Masih di toko" hanya RB-…-002
      const rtRow = (no) => `[...document.querySelectorAll('#rtHistory tr')].find((r) => r.innerText.includes(${JSON.stringify(no)}))`;
      const rb1 = svc.listTransferDocs({ returns: true }).find((d) => /-001$/.test(d.doc_no));
      const rb2 = svc.listTransferDocs({ returns: true }).find((d) => /-002$/.test(d.doc_no));
      const tokoCount0 = await run(`document.querySelector('#rtTokoCount').innerText`);
      await run(`${rtRow(rb1.doc_no)}.querySelector('input[data-ship]').click()`);
      await wait(300);
      const shipAsk = await run(`({ title: document.querySelector('#modalRoot .modal-head').innerText, box: ${rtRow(rb1.doc_no)}.querySelector('input[data-ship]').checked })`);
      await run(`document.querySelector('#modalRoot .btn.primary').click()`);
      await wait(800);
      const shipRow = await run(`${rtRow(rb1.doc_no)}.innerText.replace(/\\s+/g, ' ')`);
      await run(`(() => { const s = document.querySelector('#rtKirim'); s.value = 'toko'; s.dispatchEvent(new Event('change')); })()`);
      await wait(600);
      const tokoRows = await run(`[...document.querySelectorAll('#rtHistory tr')].map((r) => r.innerText.replace(/\\s+/g, ' '))`);
      const tokoCount = await run(`document.querySelector('#rtTokoCount').innerText`);
      await run(`(() => { const s = document.querySelector('#rtKirim'); s.value = ''; s.dispatchEvent(new Event('change')); })()`);
      await wait(500);
      await run(`${rtRow(rb1.doc_no)}.querySelector('[data-id]').click()`);
      await wait(500);
      const shipDetail = await run(`({ body: document.querySelector('#modalRoot .modal-body').innerText.replace(/\\s+/g, ' '), btn: [...document.querySelectorAll('#modalRoot .modal-foot .btn')].map((b) => b.textContent).join(',') })`);
      await shot('04j-retur-status-kirim');
      await run(`document.querySelector('#modalRoot .btn.primary').click()`);
      await wait(200);
      console.log('status kirim retur:', JSON.stringify({ tokoCount0, shipAsk, shipRow, tokoRows, tokoCount, shipDetail: shipDetail.btn }));
      if (!/2 retur barangnya masih di toko/.test(tokoCount0) || !/Tandai Sudah Dikirim/.test(shipAsk.title) || shipAsk.box || !/Dikirim .*Pemilik/.test(shipRow)
        || tokoRows.length !== 1 || !tokoRows[0].includes(rb2.doc_no) || !/1 retur barangnya masih di toko/.test(tokoCount)
        || !/Sudah dimuat \/ dikirim/.test(shipDetail.body) || /Hapus Retur|Ubah Retur/.test(shipDetail.btn) || !/Batalkan Tanda Dikirim/.test(shipDetail.btn)
        || !svc.getTransferDoc({ id: rb1.id }).shipped_at) throw new Error('centang status kirim retur tidak sesuai');
      // Batal centang perlu PIN Admin / PIN Pembatalan: PIN salah ditolak (tetap dikirim), PIN Admin menyetujui
      await run(`${rtRow(rb1.doc_no)}.querySelector('input[data-ship]').click()`);
      await wait(300);
      const unshipAsk = await run(`({ title: (document.querySelector('#modalRoot .modal-head') || {}).innerText || '', pin: !!document.querySelector('#shipPin'),
        box: ${rtRow(rb1.doc_no)}.querySelector('input[data-ship]').checked })`);
      await run(`(() => { document.querySelector('#shipPin').value = '000000'; document.querySelector('#modalRoot .modal-foot .btn.danger').click(); })()`);
      await wait(1600);
      const unshipWrong = { shipped: !!svc.getTransferDoc({ id: rb1.id }).shipped_at, open: await run(`!!document.querySelector('#shipPin')`) };
      await run(`(() => { document.querySelector('#shipPin').value = '111111'; document.querySelector('#modalRoot .modal-foot .btn.danger').click(); })()`);
      await wait(1000);
      const unshipRow = await run(`${rtRow(rb1.doc_no)}.innerText.replace(/\\s+/g, ' ')`);
      const unshipToast = await run(`[...document.querySelectorAll('#toasts .toast')].map((t) => t.innerText).join(' | ')`);
      console.log('batal centang kirim:', JSON.stringify({ unshipAsk, unshipWrong, unshipRow }));
      if (!/Batalkan Tanda Dikirim/.test(unshipAsk.title) || !unshipAsk.pin || !unshipAsk.box || !unshipWrong.shipped || !unshipWrong.open
        || !/PIN Admin \/ PIN Pembatalan salah/.test(unshipToast) || !/disetujui Pemilik/.test(unshipToast)
        || svc.getTransferDoc({ id: rb1.id }).shipped_at || !/Masih di toko/.test(unshipRow)) throw new Error('batal centang kirim retur seharusnya perlu PIN');
      // Ubah retur (belum dikirim) dengan PIN: RB-…-002 dimuat ke form, Sabun diubah 5 → 3, PIN salah ditolak, PIN Admin menyetujui
      const btnByText = (t) => `[...document.querySelectorAll('#modalRoot .modal-foot .btn')].find((b) => b.textContent === ${JSON.stringify(t)})`;
      await run(`${rtRow(rb2.doc_no)}.querySelector('[data-id]').click()`);
      await wait(500);
      await run(`${btnByText('Ubah Retur')}.click()`);
      await wait(800);
      const rtEditForm = await run(`({ title: document.querySelector('#rtFormTitle').innerText, note: document.querySelector('#rtEditNote').innerText, submit: document.querySelector('#rtSubmit').innerText,
        rows: [...document.querySelectorAll('#rtItems tr[data-i]')].map((r) => r.querySelector('td:nth-child(2)').innerText + ':' + r.querySelector('input[data-act="qty"]').value + ':' + r.querySelector('td:nth-child(6)').innerText) })`);
      await run(`(() => { const q = document.querySelector('#rtItems input[data-act="qty"]'); q.value = '3'; q.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await wait(200);
      const rtEditCell = await run(`document.querySelector('#rtItems tr[data-i] td:nth-child(6)').innerText`);
      await shot('04k-retur-ubah');
      await run(`document.querySelector('#rtSubmit').click()`);
      await wait(400);
      const rtEditAsk = await run(`({ title: (document.querySelector('#modalRoot .modal-head') || {}).innerText || '', pin: !!document.querySelector('#rtePin') })`);
      await run(`(() => { document.querySelector('#rtePin').value = '000000'; document.querySelector('#modalRoot .modal-foot .btn.primary').click(); })()`);
      await wait(1600);
      const rtEditWrong = { cancelled: !!svc.getTransferDoc({ id: rb2.id }).cancelled_at, open: await run(`!!document.querySelector('#rtePin')`) };
      await run(`(() => { document.querySelector('#rtePin').value = '111111'; document.querySelector('#modalRoot .modal-foot .btn.primary').click(); })()`);
      await wait(1000);
      const rtEditPdfAsk = await run(`(document.querySelector('#modalRoot .modal-head') || {}).innerText || ''`);
      await run(`document.querySelector('#modalRoot .btn.ghost').click()`); // tidak unduh PDF
      await wait(500);
      const rb3 = svc.listTransferDocs({ returns: true })[0];
      const rtEdited = await run(`({ title: document.querySelector('#rtFormTitle').innerText, newRow: ${rtRow(rb3.doc_no)}.innerText.replace(/\\s+/g, ' '),
        oldRow: [...document.querySelectorAll('#rtHistory tr')].find((r) => (r.querySelector('.mono b') || {}).textContent === ${JSON.stringify(rb2.doc_no)}).innerText.replace(/\\s+/g, ' '), toast: [...document.querySelectorAll('#toasts .toast')].map((t) => t.innerText).join(' | ') })`);
      console.log('ubah retur:', JSON.stringify({ rtEditForm, rtEditCell, rtEditAsk, rtEditWrong, rtEditPdfAsk, rtEdited, rb3: [rb3.doc_no, rb3.replaces_doc] }));
      if (rtEditForm.title !== `Ubah Retur ${rb2.doc_no}` || !/PIN Admin/.test(rtEditForm.note) || rtEditForm.submit !== 'Simpan Perubahan'
        || rtEditForm.rows.length !== 1 || !/^SBN-005:5:3 — KURANG$/.test(rtEditForm.rows[0]) || !/^3$/.test(rtEditCell)
        || !/Simpan Perubahan Retur/.test(rtEditAsk.title) || !rtEditAsk.pin || rtEditWrong.cancelled || !rtEditWrong.open || !/PIN Admin \/ PIN Pembatalan salah/.test(rtEdited.toast)
        || !/Unduh PDF Surat Retur/.test(rtEditPdfAsk) || rb3.replaces_doc !== rb2.doc_no || svc.getTransferDoc({ id: rb2.id }).cancel_reason !== `Diubah menjadi ${rb3.doc_no}`
        || rtEdited.title !== 'Dokumen Retur Baru' || !rtEdited.newRow.includes(`Pengganti ${rb2.doc_no}`) || !rtEdited.oldRow.includes(`Diubah → ${rb3.doc_no}`)
        || !new RegExp(`diubah menjadi ${rb3.doc_no} \\(disetujui Pemilik\\)`).test(rtEdited.toast)
        || svc.getProduct('SBN-005').damaged_stock !== bsSabun - 3) throw new Error('ubah retur tidak sesuai');
      // Hapus retur: alasan + PIN → stok BS kembali, riwayat bertanda Dihapus, catatan stok kurang ikut hilang
      await run(`${rtRow(rb3.doc_no)}.querySelector('[data-id]').click()`);
      await wait(500);
      await run(`${btnByText('Hapus Retur')}.click()`);
      await wait(400);
      const rtDelAsk = await run(`(document.querySelector('#modalRoot .modal-head') || {}).innerText || ''`);
      await run(`(() => { document.querySelector('#dcReason').value = 'Tidak jadi retur'; document.querySelector('#dcPin').value = '111111'; document.querySelector('#modalRoot .modal-foot .btn.danger').click(); })()`);
      await wait(1000);
      const rtDeleted = await run(`({ row: ${rtRow(rb3.doc_no)}.innerText.replace(/\\s+/g, ' '), shorts: document.querySelector('#rtShorts').innerText })`);
      console.log('hapus retur:', JSON.stringify({ rtDelAsk, rtDeleted }));
      if (rtDelAsk !== `Hapus Retur ${rb3.doc_no}` || !/Dihapus/.test(rtDeleted.row) || !/Belum ada retur dengan stok tidak cukup/.test(rtDeleted.shorts)
        || svc.getTransferDoc({ id: rb3.id }).cancel_reason !== 'Tidak jadi retur' || svc.getProduct('SBN-005').damaged_stock !== bsSabun) throw new Error('hapus retur tidak sesuai');
      await shot('04l-retur-hapus');
      if (svc.listTransferDocs().some((d) => d.to_zone === 'supplier')) throw new Error('retur seharusnya tidak muncul di riwayat Mutasi');
      await run(`go('transfers')`);
      await wait(500);
      const f12View = await run(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F12', bubbles: true })); return state.view + '/' + document.activeElement.id; })()`);
      if (f12View !== 'checkout/cashInput') throw new Error(`F12 dari layar lain seharusnya ke Uang Diterima Kasir, bukan ${f12View}`);
      await run(`document.querySelector('[data-view=receiving]').click()`);
      await shot('05-penerimaan');

      // Import penerimaan via Excel: tombol tampil, baris file → penerimaan baru di riwayat
      const rcBtns = await run(`['#rcTemplate', '#rcImport'].every((s) => document.querySelector(s).offsetParent !== null)`);
      if (!rcBtns) throw new Error('Tombol Unduh Template / Import Excel di Penerimaan tidak tampil');
      svc.importRows([{ Barcode: '7770000000059', SKU: 'IMP-SMK', Nama_Barang: 'Barang Import Smoke', Harga_Jual: 2000, Rasio_Isi_Dus: 10 }]);
      const rcImp = await run(`window.posBridge.call('receptions:import', { rows: [
        { No_Surat_Jalan: 'SJ-IMPORT', Supplier: 'PT Excel', Kode: 'IMP-SMK', Jumlah: 2, Satuan: 'Dus', Tujuan: 'Gudang Utama' },
        { No_Surat_Jalan: 'SJ-IMPORT', Kode: 'BELUM-ADA', Jumlah: 1 },
      ] }).then((r) => r.data)`);
      console.log('import penerimaan:', JSON.stringify(rcImp));
      if (rcImp.created.length !== 1 || rcImp.created[0].total_items_count !== 20 || rcImp.errors.length !== 1) throw new Error('hasil import penerimaan salah');
      await run(`document.querySelector('#rcSearch').dispatchEvent(new Event('input'))`);
      await wait(500);
      const rcHist = await run(`document.querySelector('#rcHistory').innerText`);
      if (!/SJ-IMPORT/.test(rcHist)) throw new Error('SJ-IMPORT tidak tampil di Riwayat Penerimaan');

      // Kode BELUM-ADA masuk Draft Barang Belum Terdaftar + angka merah di menu Penerimaan
      await run(`document.querySelector('[data-view=checkout]').click()`);
      await run(`document.querySelector('[data-view=receiving]').click()`);
      await wait(600);
      const dr1 = await run(`({ card: !document.querySelector('#rcDraftCard').classList.contains('hidden'), rows: document.querySelectorAll('#rcDrafts tr').length,
        badge: document.querySelector('#nav [data-view=receiving] .nav-badge')?.textContent, text: document.querySelector('#rcDrafts').innerText })`);
      console.log('draft penerimaan:', JSON.stringify(dr1));
      if (!dr1.card || dr1.rows !== 1 || dr1.badge !== '1' || !/Belum terdaftar/.test(dr1.text)) throw new Error('Draft barang belum terdaftar tidak tampil');
      await shot('05a-draft-belum-terdaftar');

      // Scan kode tidak dikenal di form manual → modal Catat sebagai Draft
      await run(`(() => { document.querySelector('#rcRef').value = 'SJ-MANUAL'; const p = document.querySelector('#rcPicker'); p.value = 'KODE-ASING-9'; p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await wait(800);
      const dfTitle = await run(`document.querySelector('#modalRoot .modal-head')?.textContent`);
      if (dfTitle !== 'Barang Belum Terdaftar') throw new Error(`modal draft tidak muncul untuk kode tidak dikenal (${dfTitle})`);
      await run(`document.querySelector('#dfName').value = 'Barang Asing'; document.querySelector('#modalRoot .btn.primary').click()`);
      await wait(600);
      const badge2 = await run(`document.querySelector('#nav [data-view=receiving] .nav-badge').textContent`);
      if (badge2 !== '2') throw new Error(`badge draft seharusnya 2 (${badge2})`);
      await run(`document.querySelector('#rcRef').value = ''`);

      // Form Penerimaan: tanpa Nama Supplier; Enter = pindah ke kolom berikutnya, Enter di Tujuan = Tambah
      if (await run(`!!document.querySelector('#rcSupplier')`)) throw new Error('kolom Nama Supplier seharusnya sudah dihapus');
      const enterOn = (sel) => run(`(() => { const el = document.querySelector('${sel}'); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return document.activeElement.id; })()`);
      const flow = [];
      await run(`document.querySelector('#rcRef').value = 'SJ-ENTER'`);
      flow.push(await enterOn('#rcRef'));
      flow.push(await enterOn('#rcDate'));
      flow.push(await enterOn('#rcNotes'));
      await run(`document.querySelector('#rcPicker').value = ${JSON.stringify(svc.getProduct('SBN-005').barcode)}`);
      await enterOn('#rcPicker');
      await wait(700);
      flow.push(await run('document.activeElement.id'));
      await run(`document.querySelector('#rcQty').value = '3'`);
      flow.push(await enterOn('#rcQty'));
      await run(`document.querySelector('#rcUnit').value = 'Biji'`);
      flow.push(await enterOn('#rcUnit'));
      await run(`document.querySelector('#rcDest').value = 'floor'`);
      flow.push(await enterOn('#rcDest'));
      const enterItems = await run(`document.querySelector('#rcItems').innerText`);
      console.log('Enter di form penerimaan:', flow.join(' → '), '·', enterItems.replace(/\s+/g, ' '));
      if (flow.join(',') !== 'rcDate,rcNotes,rcPicker,rcQty,rcUnit,rcDest,rcPicker' || !/Sabun Mandi 85g/.test(enterItems) || !/Display Toko/.test(enterItems) || !/\b3\b/.test(enterItems)) {
        throw new Error('Enter di form Penerimaan tidak berpindah kolom / tidak menambah barang');
      }
      await shot('05b-penerimaan-enter');
      // Tanggal Terima wajib: tanpa tanggal ditolak; dengan tanggal kemarin → tersimpan bertanggal kemarin
      await run(`document.querySelector('#rcSave').click()`);
      await wait(400);
      const noDate = await run(`({ toast: [...document.querySelectorAll('#toasts .toast')].map((t) => t.innerText).join(' | '), focus: document.activeElement.id, modal: document.querySelectorAll('#modalRoot .modal').length })`);
      if (!/Tanggal terima barang wajib/.test(noDate.toast) || noDate.focus !== 'rcDate' || noDate.modal) throw new Error('penerimaan tanpa tanggal seharusnya ditolak');
      const hariLalu = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
      const kemarin = hariLalu(1);
      // 20 hari lalu: tanggal ditulis lengkap (merah) dan Simpan meminta konfirmasi; Batal → tidak tersimpan
      await run(`(() => { const i = document.querySelector('#rcDate'); i.value = '${hariLalu(20)}'; i.dispatchEvent(new Event('input')); })()`);
      const oldDate = await run(`({ text: document.querySelector('#rcDateText').innerText, red: document.querySelector('#rcDateText').classList.contains('diff-neg'), lang: navigator.language })`);
      await run(`document.querySelector('#rcSave').click()`);
      await wait(400);
      const oldAsk = await run(`({ title: (document.querySelector('#modalRoot .modal-head') || {}).innerText || '', body: (document.querySelector('#modalRoot .modal-body') || {}).innerText || '' })`);
      await run(`document.querySelector('#modalRoot .modal-foot .btn.ghost').click()`);
      await wait(300);
      console.log('tanggal terima lama:', JSON.stringify({ oldDate, oldAsk: oldAsk.title }));
      // macOS mengabaikan opsi bahasa aplikasi (selalu bahasa sistem), jadi bahasa hanya dicek di luar Mac
      if ((process.platform !== 'darwin' && !/^id/.test(oldDate.lang)) || !/\(20 hari lalu\)$/.test(oldDate.text) || !/(Senin|Selasa|Rabu|Kamis|Jumat|Sabtu|Minggu)/.test(oldDate.text) || !oldDate.red
        || oldAsk.title !== 'Periksa Tanggal Terima' || !/20 hari/.test(oldAsk.body) || svc.listReceptions({ q: 'SJ-ENTER' }).length) throw new Error('tanggal terima lama seharusnya ditulis lengkap & dikonfirmasi');
      await run(`document.querySelector('#rcDate').value = '${kemarin}'`);
      await run(`document.querySelector('#rcSave').click()`);
      await wait(400);
      await run(`document.querySelector('#modalRoot .modal-foot .btn.primary').click()`); // konfirmasi Simpan
      await wait(900);
      await run(`(() => { const b = [...document.querySelectorAll('#modalRoot .modal-foot .btn')].find((x) => x.textContent === 'Batal'); if (b) b.click(); })()`); // tidak cetak barcode
      await wait(300);
      const rcEnter = svc.listReceptions({ q: 'SJ-ENTER' })[0];
      console.log('penerimaan bertanggal:', rcEnter && rcEnter.received_at, rcEnter && rcEnter.entered_at);
      if (!rcEnter || !rcEnter.received_at.startsWith(kemarin) || !rcEnter.entered_at) throw new Error('tanggal terima tidak tersimpan');
      await run(`(() => { document.querySelector('#rcDest').value = 'warehouse'; document.querySelector('#rcUnit').value = 'Dus'; document.querySelector('#rcReset').click(); })()`);
      await wait(400);
      await run(`(() => { const b = document.querySelector('#modalRoot .modal-foot .btn.danger'); if (b) b.click(); })()`); // konfirmasi Ya, Batalkan (bila form masih berisi)
      if (await run(`document.querySelector('#modalRoot').children.length + document.querySelectorAll('#rcItems [data-i]').length`)) throw new Error('form penerimaan tidak kosong setelah Batal');
      await wait(300);

      // Barang didaftarkan → Proses → stok masuk, draft hilang
      svc.importRows([{ Barcode: '7770000000080', SKU: 'BELUM-ADA', Nama_Barang: 'Barang Susulan', Harga_Jual: 2500, Rasio_Isi_Dus: 6 }]);
      await run(`document.querySelector('[data-view=checkout]').click()`);
      await run(`document.querySelector('[data-view=receiving]').click()`);
      await wait(600);
      await run(`[...document.querySelectorAll('#rcDrafts tr')].find((r) => /BELUM-ADA/.test(r.innerText)).querySelector('[data-act=process]').click()`);
      await wait(600);
      await run(`document.querySelector('#modalRoot .btn.primary').click()`); // konfirmasi Proses
      await wait(800);
      await run(`document.querySelector('#modalRoot .btn.ghost')?.click()`); // tawaran cetak barcode → Batal
      await wait(400);
      const dr2 = await run(`({ rows: document.querySelectorAll('#rcDrafts tr').length, badge: document.querySelector('#nav [data-view=receiving] .nav-badge').textContent, hist: document.querySelector('#rcHistory').innerText })`);
      if (dr2.rows !== 1 || dr2.badge !== '1' || !/SJ-IMPORT-S\d+/.test(dr2.hist)) throw new Error(`proses draft gagal: ${JSON.stringify(dr2)}`);
      if (svc.getProduct('BELUM-ADA').warehouse_stock !== 6) throw new Error('stok draft yang diproses tidak masuk');
      const asing = svc.listReceptionDrafts()[0];
      svc.deleteReceptionDraft({ id: asing.id });

      // Tombol F untuk pindah menu sudah dihapus: F1/F3/F4/F5/F6/F7/F10 tidak memindah layar, label F di menu tidak ada
      const fKeys = await run(`(() => { const before = state.view;
        for (const key of ['F1', 'F3', 'F4', 'F5', 'F6', 'F7', 'F10']) document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        return { before, after: state.view, kbd: document.querySelectorAll('#nav kbd').length }; })()`);
      console.log('tombol F menu:', JSON.stringify(fKeys));
      if (fKeys.after !== fKeys.before || fKeys.kbd !== 0) throw new Error('tombol F pindah menu seharusnya sudah tidak ada');
      // Stok Opname (klik menu): scan barang + jumlah fisik → Simpan → stok zona = hitungan fisik
      await run(`document.querySelector('#nav [data-view=opname]').click()`);
      await wait(500);
      const opView = await run(`state.view + '/' + document.activeElement.id + (document.querySelector('#view-opname').offsetParent && document.querySelector('#nav [data-view=opname]').classList.contains('active') ? '' : '/tersembunyi')`);
      if (opView !== 'opname/opPicker') throw new Error(`menu Stok Opname seharusnya terbuka dengan kursor di Barang (${opView})`);
      await run(`(() => { const d = document.querySelector('#opZone'); d.value = 'warehouse'; d.dispatchEvent(new Event('change')); })()`);
      await wait(200);
      const opAdd = async (code, n) => {
        await run(`(() => { const i = document.querySelector('#opPicker'); i.focus(); i.value = ${JSON.stringify(code)}; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
        await wait(400);
        await run(`(() => { const q = document.querySelector('#opQty'); q.value = '${n}'; q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      };
      const whBefore = svc.getProduct('IMP-SMK').warehouse_stock;
      await opAdd('7770000000059', 5);
      await opAdd('7770000000059', 2); // hitung dua tumpukan → dijumlahkan
      await opAdd('7770000000080', -2); // hitungan minus boleh
      const opList = await run(`({ rows: [...document.querySelectorAll('#opItems tr[data-i]')].map((r) => r.children[1].textContent + ':' + r.querySelector('[data-act=qty]').value + ':' + r.children[5].textContent), total: document.querySelector('#opTotal').textContent })`);
      console.log('list Opname:', JSON.stringify(opList));
      if (opList.rows.join(',') !== `IMP-SMK:7:${7 - whBefore > 0 ? '+' : '−'}${Math.abs(7 - whBefore)},BELUM-ADA:-2:−8`) throw new Error('list Stok Opname salah');
      await shot('05d-stok-opname');
      await run(`document.querySelector('#opSubmit').click()`);
      await wait(300);
      await run(`document.querySelector('#modalRoot .btn.primary').click()`);
      await wait(700);
      const opDoc = await run(`({ first: document.querySelector('#opHistory tr').innerText.replace(/\\s+/g, ' '), left: document.querySelectorAll('#opItems tr[data-i]').length })`);
      console.log('riwayat Opname teratas:', JSON.stringify(opDoc));
      if (!/OP-\d{8}-001/.test(opDoc.first) || !/Gudang Utama/.test(opDoc.first) || opDoc.left !== 0) throw new Error('Stok Opname tidak tersimpan');
      if (svc.getProduct('IMP-SMK').warehouse_stock !== 7 || svc.getProduct('BELUM-ADA').warehouse_stock !== -2) throw new Error('stok Gudang Utama tidak sesuai hitungan fisik');
      // Import Excel 3 zona: Fisik Display Toko & Gudang BS terisi → dua dokumen OP
      const opImp = await run(`window.posBridge.call('opname:import', { notes: 'Import smoke', rows: [
        { Kode: 'IMP-SMK', 'Fisik Display Toko': 4, 'Fisik Gudang Utama': '', 'Fisik Gudang BS': 1 },
      ] }).then((r) => r.data.created.map((d) => d.zone + ':' + d.doc_no))`);
      console.log('import Opname:', JSON.stringify(opImp));
      const imp = svc.getProduct('IMP-SMK');
      if (opImp.length !== 2 || imp.floor_stock !== 4 || imp.warehouse_stock !== 7 || imp.damaged_stock !== 1) throw new Error('import opname 3 zona salah');
      // Tanggal_Stok: template diunduh (Gudang Utama 7), lalu diterima 3 lagi (→ 10); fisik 5 → selisih −2 → stok 8
      const tpl = svc.opnameSheet().find((r) => r[0] === 'IMP-SMK');
      svc.createReception({ reference_no: 'SJ-SETELAH-OPNAME', items: [{ sku: 'IMP-SMK', qty: 3, pack_type: 'Biji', destination: 'warehouse' }] });
      const opDated = await run(`window.posBridge.call('opname:import', { rows: [
        { Kode: 'IMP-SMK', 'Display Toko': ${tpl[2]}, 'Fisik Display Toko': '', 'Gudang Utama': ${tpl[4]}, 'Fisik Gudang Utama': 5, 'Gudang BS': ${tpl[6]}, 'Fisik Gudang BS': '', Tanggal_Stok: '${tpl[10]}' },
      ] }).then((r) => r.data.created[0])`);
      console.log('import Opname bertanggal:', JSON.stringify({ doc: opDated.doc_no, count_at: opDated.count_at, items: opDated.items }));
      if (svc.getProduct('IMP-SMK').warehouse_stock !== 8 || opDated.items[0].diff !== -2 || !opDated.count_at) throw new Error('selisih opname bertanggal tidak diterapkan ke stok sekarang');
      // Stok di file sudah lama (1 Jan) dan stoknya sudah berubah sejak itu: peringatan merah + centang konfirmasi wajib
      const csvLama = path.join(out, 'opname-lama.csv');
      fs.writeFileSync(csvLama, 'Kode,Nama_Barang,Display Toko,Fisik Display Toko,Gudang Utama,Fisik Gudang Utama,Gudang BS,Fisik Gudang BS,Tanggal_Stok\n'
        + `IMP-SMK,,${svc.getProduct('IMP-SMK').floor_stock + 5},${svc.getProduct('IMP-SMK').floor_stock + 6},,,,,2026-01-01 08:00\n`);
      const floorLama = svc.getProduct('IMP-SMK').floor_stock;
      await run(`go('opname')`);
      await wait(500);
      process.env.POS_OPEN_FILE = csvLama;
      await run(`document.querySelector('#opImport').click()`);
      await wait(1200);
      delete process.env.POS_OPEN_FILE;
      const stale = await run(`({ body: document.querySelector('#modalRoot .modal-body').innerText.replace(/\\s+/g, ' '), box: !!document.querySelector('#opStaleOk') })`);
      await shot('06c-opname-stok-file-lama');
      await run(`document.querySelector('#modalRoot .modal-foot .btn.primary').click()`); // tanpa centang → ditolak
      await wait(500);
      const staleNo = { stock: svc.getProduct('IMP-SMK').floor_stock, open: await run(`!!document.querySelector('#opStaleOk')`),
        toast: await run(`[...document.querySelectorAll('#toasts .toast')].map((t) => t.innerText).join(' | ')`) };
      await run(`(() => { document.querySelector('#opStaleOk').checked = true; document.querySelector('#modalRoot .modal-foot .btn.primary').click(); })()`);
      await wait(900);
      console.log('opname stok file lama:', JSON.stringify({ box: stale.box, stockNo: staleNo.stock, after: svc.getProduct('IMP-SMK').floor_stock }));
      if (!/Stok di file sudah lama/.test(stale.body) || !/1 barang sudah berubah stoknya/.test(stale.body) || !stale.box
        || staleNo.stock !== floorLama || !staleNo.open || !/Centang dulu konfirmasi/.test(staleNo.toast)
        || svc.getProduct('IMP-SMK').floor_stock !== floorLama + 1) throw new Error('opname dengan stok di file lama seharusnya meminta konfirmasi');

      // Barang masuk → antrian label → cetak (PDF ukuran 106×20 mm)
      svc.importRows([{ Barcode: '4006381333931', SKU: 'BRS-001', Nama_Barang: 'Penebah Lidi @50 PCS Sima', Merk: 'Sima', Harga_Jual: 6000, Rasio_Isi_Dus: 50 }]);
      const rec = svc.createReception({ reference_no: 'SJ-SMOKE', supplier_name: 'PT Sima', items: [
        { sku: 'BRS-001', qty: 3, pack_type: 'Biji', destination: 'warehouse' },
        { sku: 'MNM-001', qty: 2, pack_type: 'Biji', destination: 'warehouse' },
      ] });
      await run(`views.barcode.openWith({ receptionId: ${rec.id} })`);
      await wait(1200);
      const lbFirst = await run(`document.activeElement.id`);
      if (lbFirst !== 'lbQty') throw new Error(`kursor awal Cetak Barcode seharusnya di Jumlah label (${lbFirst})`);
      // Kolom Jumlah label: Enter di scan kosong → Jumlah; isi 5, Enter → scan; scan Air Mineral → +5 label
      const lbFlow = await run(`(() => {
        const p = document.querySelector('#lbPicker'); const q = document.querySelector('#lbQty');
        p.focus(); p.value = ''; p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const toQty = document.activeElement.id;
        q.value = '5'; q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        return toQty + '>' + document.activeElement.id; })()`);
      if (lbFlow !== 'lbQty>lbPicker') throw new Error(`Enter Jumlah ⇄ scan di Cetak Barcode salah (${lbFlow})`);
      await run(`(() => { const p = document.querySelector('#lbPicker'); p.value = '8991234567890'; p.dispatchEvent(new Event('input')); p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await wait(800);
      const lbAfter = await run(`({ copies: [...document.querySelectorAll('#lbQueue tr, #lbBody tr')].map((r) => r.innerText.replace(/\\s+/g, ' ')).join(' | '), qty: document.querySelector('#lbQty').value, focus: document.activeElement.id })`);
      console.log('antrian label setelah scan ×5:', JSON.stringify(lbAfter));
      if (lbAfter.qty !== '1' || lbAfter.focus !== 'lbQty') throw new Error('Jumlah label tidak kembali ke 1 / kursor tidak kembali ke Jumlah label');
      await shot('05b-cetak-barcode');
      const queueText = await run(`document.querySelector('#lbTotal').textContent`);
      console.log('antrian label:', queueText);
      if (!/10 label/.test(queueText)) throw new Error(`total label seharusnya 5 (penerimaan) + 5 (manual) = 10: ${queueText}`);

      // Bagian desain (Desain Label, Pratinjau, Designer) tersembunyi; Kertas = desain default
      const lbInit = await run(`({ setup: document.querySelector('#lbSetup').classList.contains('hidden'), papers: document.querySelectorAll('#lbPaper option').length,
        paper: document.querySelector('#lbPaper').selectedOptions[0].textContent, info: document.querySelector('#lbPaperInfo').textContent })`);
      console.log('cetak barcode awal:', JSON.stringify(lbInit));
      if (!lbInit.setup || lbInit.papers < 1 || !/\(default\)/.test(lbInit.paper) || !/kolom/.test(lbInit.info)) throw new Error('bagian desain seharusnya tersembunyi & Kertas default terpilih');
      await run(`document.querySelector('#lbSetupToggle').click()`);
      await wait(600);
      if (await run(`document.querySelector('#lbSetup').classList.contains('hidden')`)) throw new Error('tombol Atur Desain Label tidak membuka bagian desain');
      // Designer tersembunyi sampai tombol "Buka Designer Label" ditekan
      const dzHidden = await run(`document.querySelector('#lbDesigner').classList.contains('hidden')`);
      if (!dzHidden) throw new Error('Designer Label seharusnya tersembunyi saat layar dibuka');
      await run(`document.querySelector('#lbDesignerToggle').click()`);
      await wait(900);
      const dzOpen = await run(`({ open: !document.querySelector('#lbDesigner').classList.contains('hidden'), btn: document.querySelector('#lbDesignerToggle').textContent, boxes: document.querySelectorAll('#dzOverlay .dz-el').length })`);
      console.log('buka designer:', JSON.stringify(dzOpen));
      if (!dzOpen.open || !dzOpen.boxes) throw new Error('Designer Label tidak tampil setelah tombol ditekan');
      // Designer label: pilih Harga di kanvas → 14 pt, tarik sisi kiri 10 mm, tambah Kotak, simpan
      const dz = await run(`(() => {
        const boxes = [...document.querySelectorAll('#dzOverlay .dz-el')];
        const price = boxes.find((b) => b.querySelector('.tag').textContent === 'Harga');
        const r = price.getBoundingClientRect();
        const opt = (x, y) => ({ bubbles: true, pointerId: 1, clientX: x, clientY: y });
        price.dispatchEvent(new PointerEvent('pointerdown', opt(r.left + r.width / 2, r.top + r.height / 2)));
        document.querySelector('#dzOverlay').dispatchEvent(new PointerEvent('pointerup', opt(r.left + r.width / 2, r.top + r.height / 2)));
        const size = document.querySelector('#dzProps [data-p="size"]');
        size.value = '14'; size.dispatchEvent(new Event('input', { bubbles: true }));
        return { types: boxes.map((b) => b.querySelector('.tag').textContent), title: document.querySelector('#dzProps h3').textContent };
      })()`);
      console.log('designer:', JSON.stringify(dz));
      if (dz.title !== 'Harga') throw new Error('elemen Harga tidak terpilih di kanvas');
      await wait(700);
      const big = await run(`({ canvas: document.querySelector('#dzRender').innerHTML.includes('font-size:14pt'), row: document.querySelector('#lbPreviewPaper').innerHTML.includes('font-size:14pt') })`);
      if (!big.canvas || !big.row) throw new Error(`ukuran harga 14 pt tidak tampil di kanvas/pratinjau: ${JSON.stringify(big)}`);
      const dragged = await run(`(() => {
        const S = views.barcode.designerScale;
        const h = document.querySelector('#dzOverlay .dz-el.sel .dz-h[data-h="w"]');
        const r = h.getBoundingClientRect();
        const x0 = r.left + 4; const y0 = r.top + 4;
        const ov = document.querySelector('#dzOverlay');
        const opt = (x, y) => ({ bubbles: true, pointerId: 1, clientX: x, clientY: y });
        h.dispatchEvent(new PointerEvent('pointerdown', opt(x0, y0)));
        ov.dispatchEvent(new PointerEvent('pointermove', opt(x0 + 10 * S, y0)));
        ov.dispatchEvent(new PointerEvent('pointerup', opt(x0 + 10 * S, y0)));
        return { x: document.querySelector('#dzProps [data-p="x"]').value, w: document.querySelector('#dzProps [data-p="w"]').value };
      })()`);
      console.log('setelah tarik sisi kiri 10 mm:', JSON.stringify(dragged));
      if (Number(dragged.x) !== 10) throw new Error('drag di designer tidak menggeser sisi kiri 10 mm');
      await run(`document.querySelector('#dzAdd [data-add="box"]').click()`);
      await wait(700);
      await run(`document.querySelector('#lbDesigner').scrollIntoView()`);
      await shot('05c-designer-label');
      await run(`document.querySelector('#lbSave').click()`);
      await wait(900);
      const saved = svc.listLabelDesigns().find((x) => x.is_default).config.elements;
      const savedPrice = saved.find((e) => e.type === 'price');
      console.log('desain tersimpan:', saved.map((e) => e.type).join(','), '· harga', savedPrice.size, 'pt di x', savedPrice.x);
      if (savedPrice.size !== 14 || savedPrice.x !== 10 || !saved.some((e) => e.type === 'box')) throw new Error('desain dari designer tidak tersimpan');
      // Desain kedua (kertas lain), lalu tutup bagian desain dan pilih Kertas saat cetak
      await run(`document.querySelector('#lbNew').click()`);
      await wait(300);
      await run(`(() => { const set = (k, v) => { const el = document.querySelector('#view-barcode [data-k="' + k + '"]'); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
        document.querySelector('#lbName').value = 'Rol 2 kolom'; set('columns', '2'); set('paper_width_mm', '70'); })()`);
      await run(`document.querySelector('#lbSave').click()`);
      await wait(900);
      await run(`document.querySelector('#lbSetupToggle').click()`);
      await wait(300);
      const mediaW = (file) => { const m = /MediaBox\s*\[\s*0\s+0\s+([\d.]+)/.exec(fs.readFileSync(path.join(out, file)).toString('latin1')); return m ? Math.round(Number(m[1]) * 25.4 / 72) : null; };
      const printWith = async (label) => {
        await run(`(() => { const s = document.querySelector('#lbPaper'); s.value = [...s.options].find((o) => o.textContent.startsWith(${JSON.stringify(label)})).value; s.dispatchEvent(new Event('change')); })()`);
        const before = new Set(fs.readdirSync(out).filter((x) => x.startsWith('Label_')));
        await wait(1100); // nama PDF label per detik
        await run(`document.querySelector('#lbPrint').click()`);
        await wait(2500);
        const pdf = fs.readdirSync(out).find((x) => x.startsWith('Label_') && !before.has(x));
        return { pdf, w: pdf ? mediaW(pdf) : null };
      };
      const lbClosed = await run(`({ setup: document.querySelector('#lbSetup').classList.contains('hidden'), papers: [...document.querySelectorAll('#lbPaper option')].map((o) => o.textContent) })`);
      const defName = svc.listLabelDesigns().find((x) => x.is_default).name;
      const p2 = await printWith('Rol 2 kolom');
      const p1 = await printWith(defName);
      const remembered = await run(`localStorage.getItem('pos-label-paper')`);
      console.log('pilihan kertas:', JSON.stringify({ lbClosed, rol2: p2, default: p1, remembered }));
      if (!lbClosed.setup || lbClosed.papers.length !== 2 || !p2.pdf || !p1.pdf || p2.w !== 70 || p1.w === 70 || remembered !== String(svc.listLabelDesigns().find((x) => x.is_default).id)) {
        throw new Error('pilihan Kertas saat cetak label tidak sesuai');
      }
      // Antrian besar (halaman > 2 MB): dulu gagal ERR_INVALID_URL
      {
        const { labelPages } = require('../src/labels');
        const design = svc.listLabelDesigns().find((x) => x.is_default);
        const prod = svc.listProducts({}).find((x) => x.barcode);
        const want = labelPages(design.config, [{ product: prod, copies: 1500 }]);
        if (encodeURIComponent(want.html).length < 2 * 1024 * 1024) throw new Error('uji label banyak: halaman seharusnya > 2 MB');
        const before = new Set(fs.readdirSync(out).filter((x) => x.startsWith('Label_')));
        await wait(1100); // nama PDF label per detik
        const r = await run(`window.posBridge.call('labels:print', ${JSON.stringify({ design_id: design.id, items: [{ sku: prod.sku, copies: 1500 }] })})`);
        const pdf = fs.readdirSync(out).find((x) => x.startsWith('Label_') && !before.has(x));
        const pages = pdf ? (fs.readFileSync(path.join(out, pdf)).toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length : 0;
        console.log('cetak 1500 label:', JSON.stringify({ r, pages, want: want.pageCount }));
        if (!r.ok || r.data.labels !== 1500 || pages !== want.pageCount) throw new Error('mencetak 1500 label sekaligus gagal');
      }
      await shot('05b2-cetak-barcode-kertas');
      await run(`document.querySelector('[data-view=products]').click()`);
      await shot('06-daftar-barang');
      // Unduh Laporan Stok (Excel): semua barang, lalu sesuai pencarian; baris TOTAL & lembar Ringkasan
      process.env.POS_SAVE_DIR = path.join(out, 'unduhan');
      const XLSX = require('xlsx');
      const stockFile = async () => {
        await run(`document.querySelector('#pdStockReport').click()`);
        await wait(1500);
        const f = fs.readdirSync(process.env.POS_SAVE_DIR).filter((n) => /^Laporan_Stok_\d{8}_\d{4}\.xlsx$/.test(n)).sort().pop();
        const wb = XLSX.readFile(path.join(process.env.POS_SAVE_DIR, f));
        return { f, sheets: wb.SheetNames, rows: XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }), sum: XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[1]], { header: 1 }) };
      };
      const all = svc.listProducts();
      const repAll = await stockFile();
      const totRow = repAll.rows[repAll.rows.length - 1];
      const sumZone = (k) => all.reduce((s, p) => s + p[k], 0);
      console.log('laporan stok:', repAll.f, JSON.stringify(repAll.sheets), JSON.stringify(repAll.rows[0]), JSON.stringify(totRow));
      if (JSON.stringify(repAll.sheets) !== '["Laporan Stok","Ringkasan"]' || repAll.rows[0][1] !== 'Kode Item' || repAll.rows.length !== all.length + 2
        || totRow[1] !== 'TOTAL' || totRow[7] !== sumZone('floor_stock') || totRow[8] !== sumZone('warehouse_stock') || totRow[9] !== sumZone('damaged_stock')
        || !repAll.rows.some((r) => r[1] === 'SNK-010' && r[2] === '8997654321098' && r[13] === 'MINUS')
        || !repAll.sum.some((r) => r[0] === 'Jumlah barang' && r[1] === all.length)) throw new Error('isi laporan stok tidak sesuai');
      await run(`(() => { const s = document.querySelector('#pdSearch'); s.value = 'sabun'; s.dispatchEvent(new Event('input')); })()`);
      await wait(500);
      const repQ = await stockFile();
      console.log('laporan stok "sabun":', repQ.rows.slice(1).map((r) => r[1]).join(','), JSON.stringify(repQ.sum.find((r) => r[0] === 'Pencarian')));
      if (repQ.rows.length !== 3 || repQ.rows[1][1] !== 'SBN-005' || !repQ.sum.some((r) => r[0] === 'Pencarian' && r[1] === 'sabun')) throw new Error('laporan stok tidak mengikuti pencarian');
      await run(`(() => { const s = document.querySelector('#pdSearch'); s.value = ''; s.dispatchEvent(new Event('input')); })()`);
      await wait(400);
      await run(`document.querySelector('[data-view=shift]').click()`);
      await wait(400);
      await shot('07-shift');
      await run(`document.querySelector('[data-view=settings]').click()`);
      await wait(600);
      await run(`document.querySelector('#stPreview').scrollIntoView()`);
      await shot('08-pengaturan');
      const printers = await run(`window.posBridge.call('printer:list')`);
      console.log('printer terdeteksi:', JSON.stringify(printers.data && printers.data.map((p) => p.name)));
      if (!fs.existsSync(path.join(out, 'INV-' + require('../src/services').localNow().slice(0, 10).replace(/-/g, '') + '-0001.pdf'))) throw new Error('nota otomatis tidak tercetak');

      // Tutup shift saat mother base belum diatur: shift TETAP ditutup, file laporan dibuat di komputer ini,
      // penjualan masuk Riwayat Shift dan antrean mother base (dikirim otomatis setelah diatur / internet tersambung)
      const salesBefore = svc.shiftSalesRows().length;
      const res = await run(`window.posBridge.call('shift:close', {})`);
      console.log('tutup shift (mother base belum diatur):', JSON.stringify(res));
      // Rekap tutup shift tercetak otomatis di printer nota (uji: PDF di folder output)
      const recapPdf = fs.readdirSync(out).filter((f) => /^Rekap_Shift_\d+\.pdf$/.test(f));
      console.log('rekap shift tercetak:', recapPdf.join(', '), '·', JSON.stringify(res.data.recap));
      if (!recapPdf.length || !res.data.recap || res.data.recap.cashier !== 'Pemilik' || res.data.recap_print_error) throw new Error('rekap tutup shift tidak tercetak');
      const dirs = fs.readdirSync(process.env.POS_REPORTS_DIR).filter((d) => d !== LEGACY_REPORT);
      const files = fs.readdirSync(path.join(process.env.POS_REPORTS_DIR, dirs[0]));
      console.log('file laporan:', files.join(', '));
      if (!res.ok || 'emailed' in res.data || svc.getShift() || svc.shiftSalesRows().length) throw new Error('shift seharusnya tetap ditutup walau mother base belum diatur');
      // Laporan disimpan terenkripsi: nama .enc, isinya bukan PDF / CSV yang terbaca
      if (!files.some((f) => /^Rekap_Shift_.*\.pdf\.enc$/.test(f)) || files.filter((f) => f.endsWith('.csv.enc')).length !== 2 || files.some((f) => !f.endsWith('.enc'))) {
        throw new Error('file laporan tidak terenkripsi / tidak lengkap');
      }
      for (const f of files) {
        const head = fs.readFileSync(path.join(process.env.POS_REPORTS_DIR, dirs[0], f)).toString('latin1');
        if (!head.startsWith('POSTZ-LAP1') || /%PDF|No_Struk|Nama_Barang/.test(head)) throw new Error(`isi ${f} masih bisa dibaca`);
      }
      if (fs.existsSync(path.join(process.env.POS_REPORTS_DIR, OLD_REPORT))) throw new Error('laporan lebih dari 7 hari seharusnya terhapus otomatis');
      const legacy = fs.readdirSync(path.join(process.env.POS_REPORTS_DIR, LEGACY_REPORT));
      console.log('laporan lama setelah aplikasi dibuka:', legacy.join(', '));
      if (legacy.length !== 2 || legacy.some((f) => !f.endsWith('.enc'))) throw new Error('laporan lama belum dienkripsi saat aplikasi dibuka');
      // Admin membuka laporan lewat Pengaturan: didekripsi ke folder sementara
      const repList = await run(`window.posBridge.call('reports:list')`);
      if (!repList.ok || repList.data.length !== 2 || repList.data[0].folder !== dirs[0] || repList.data[0].files.length !== 3) throw new Error(`daftar laporan salah: ${JSON.stringify(repList)}`);
      const openRep = (file) => run(`window.posBridge.call('reports:open', ${JSON.stringify({ folder: dirs[0], file })})`);
      const openedPdf = await openRep(files.find((f) => f.endsWith('.pdf.enc')));
      const openedCsv = await openRep(files.find((f) => f.startsWith('Penjualan_')));
      if (!openedPdf.ok || fs.readFileSync(openedPdf.data.path).subarray(0, 5).toString() !== '%PDF-') throw new Error(`Rekap PDF tidak bisa dibuka Admin: ${JSON.stringify(openedPdf)}`);
      if (!openedCsv.ok || !fs.readFileSync(openedCsv.data.path, 'utf8').includes('No_Struk')) throw new Error('CSV penjualan tidak bisa dibuka Admin');
      fs.copyFileSync(openedPdf.data.path, path.join(out, 'rekap.pdf'));
      const badOpen = await Promise.all([
        run(`window.posBridge.call('reports:open', { folder: '..', file: 'pos.db.enc' })`),
        run(`window.posBridge.call('reports:open', ${JSON.stringify({ folder: dirs[0], file: '..\\..\\pos.db.enc' })})`),
        run(`window.posBridge.call('reports:open', ${JSON.stringify({ folder: dirs[0], file: files[0].replace(/\.enc$/, '') })})`),
      ]);
      if (badOpen.some((r) => r.ok)) throw new Error('nama laporan yang aneh seharusnya ditolak');
      await run(`document.querySelector('[data-view=settings]').click()`);
      await wait(600);
      await run(`document.querySelector('#stOpenReports').scrollIntoView(); document.querySelector('#stOpenReports').click()`);
      await wait(700);
      const repModal = await run(`document.querySelector('#modalRoot').innerText`);
      if (!/Laporan Tutup Shift/.test(repModal) || !/Rekap PDF/.test(repModal) || !/Stok CSV/.test(repModal)) throw new Error('modal Lihat Laporan tidak sesuai');
      await shot('08b-lihat-laporan-terenkripsi');
      await run(`document.querySelector('#modalRoot .modal-foot .btn.primary').click()`);
      await wait(300);
      const outbox = svc.mbStatus();
      const hist = svc.listShiftHistory();
      console.log('antrean mother base:', outbox.pending_shifts, '· baris riwayat:', salesBefore);
      if (outbox.pending_shifts !== 1 || hist[0].mb_terkirim !== 0) throw new Error('antrean mother base tidak tercatat');
      if ('motherbase' in res.data) throw new Error('status mother base seharusnya tidak dikirim ke layar');
      if (hist[0].cashier_name !== 'Pemilik') throw new Error('nama kasir shift tidak diambil dari akun login');
      await wait(800);
      await shot('09-shift-ditutup-mother-base-menunggu');
      // Lokasi file laporan tidak boleh tampil di layar tutup shift; hanya Admin yang bisa melihatnya di Pengaturan
      const doneText = await run(`document.querySelector('#modalRoot').innerText`);
      if ('dir' in res.data || doneText.includes(dirs[0]) || /Buka Folder|tersimpan di/.test(doneText)) throw new Error('lokasi file laporan masih tampil setelah tutup shift');
      const adminDir = await run(`window.posBridge.call('app:reportsDir')`);
      const pubInfo = await run(`window.posBridge.call('app:info')`);
      if (!adminDir.ok || adminDir.data !== process.env.POS_REPORTS_DIR || 'reportsDir' in pubInfo.data) throw new Error('lokasi laporan untuk Admin salah / bocor lewat app:info');
      await run(`document.querySelector('#modalRoot .modal-foot .btn.primary') && document.querySelector('#modalRoot .modal-foot .btn.primary').click()`);
      await wait(600);
      await run(`document.querySelector('[data-view=shift]').click()`);
      await wait(800);
      // Laporan Shift tidak menyebut mother base / cadangan dan tidak ada kartu kiriman
      const shiftPage = await run(`document.querySelector('#view-shift').innerText`);
      if (/mother base|cadangan|4 hari/i.test(shiftPage) || await run(`!!document.querySelector('#shMbCard')`)) throw new Error('halaman Laporan Shift masih menyebut mother base / cadangan');
      await shot('09b-laporan-shift-netral');
      const hidden = await run(`Promise.all(['shift:history', 'shift:sendMotherbase'].map((c) => window.posBridge.call(c).then((r) => r.ok)))`);
      if (hidden.some(Boolean)) throw new Error('perintah riwayat / kirim mother base seharusnya sudah dihapus');
      const gone = await run(`window.posBridge.call('shift:resendReport', { shift_uid: 'x' })`);
      if (gone.ok) throw new Error('kirim ulang email seharusnya sudah dihapus');
      const opened = await run(`window.posBridge.call('shift:open', {})`);
      if (!opened.ok) throw new Error(`buka shift lagi gagal: ${JSON.stringify(opened)}`);
      await run('refreshShift()');
      await wait(300);

      const p = svc.getProduct('MNM-001');
      console.log('stok MNM-001 setelah jual 12 & mutasi 1 ke BS:', p.floor_stock, p.warehouse_stock, p.damaged_stock);
      console.log('ringkasan shift:', JSON.stringify(svc.shiftSummary().totals));

      // Draft penjualan: tahan pelanggan A, layani pelanggan B, lanjutkan A lalu bayar
      const receiptsBefore = svc.shiftSummary().totals.receipts;
      const sabunBefore = svc.getProduct('SBN-005').floor_stock;
      await run(`go('checkout')`);
      await wait(500);
      await scan('8990001112223', 3); // Sabun Mandi × 3 (pelanggan A)
      await run(`document.querySelector('#draftHoldBtn').click()`);
      await wait(300);
      await run(`document.querySelector('#drLabel').value = 'Bu Ani'; document.querySelector('#modalRoot .modal-foot .btn.primary').click();`);
      await wait(800);
      const afterHold = await run(`({ rows: document.querySelectorAll('#cartBody tr').length, btn: document.querySelector('#draftListBtn').innerText, focus: document.activeElement.id })`);
      console.log('setelah tahan draft:', JSON.stringify(afterHold));
      if (afterHold.rows !== 0 || !/1/.test(afterHold.btn)) throw new Error('keranjang tidak ditahan sebagai draft');
      if (svc.getProduct('SBN-005').floor_stock !== sabunBefore) throw new Error('draft tidak boleh mengurangi stok');
      const payCash = async () => {
        await run(`document.querySelector('#quickCash [data-v]').click()`);
        await run(`document.querySelector('#payBtn').click()`);
        await wait(900);
        await run(`document.querySelector('#modalRoot .modal-foot .btn.primary').click()`);
        await wait(300);
      };
      await scan('8991234567890'); // pelanggan B
      await payCash();
      await run(`document.querySelector('#draftListBtn').click()`);
      await wait(600);
      await shot('12-daftar-draft');
      await run(`document.querySelector('#modalRoot [data-resume]').click()`);
      await wait(1200);
      const resumed = await run(`[...document.querySelectorAll('#cartBody tr')].map((r) => r.dataset.sku + ':' + r.querySelector('[data-act=qty]').value).join(',')`);
      console.log('draft dilanjutkan:', resumed);
      if (resumed !== 'SBN-005:3') throw new Error('isi draft tidak kembali ke keranjang');
      await payCash();
      const draftsLeft = await run(`window.posBridge.call('drafts:list').then((r) => r.data.length)`);
      if (draftsLeft !== 0 || svc.shiftSummary().totals.receipts !== receiptsBefore + 2 || svc.getProduct('SBN-005').floor_stock !== sabunBefore - 3) {
        throw new Error('alur draft → bayar tidak sesuai');
      }

      // Tutup shift dengan mother base (tiruan lokal): data langsung dikirim, ditunggu, dan layar menyatakan terkirim
      const received = [];
      let fakeProduk = []; // master barang yang dikirim mother base tiruan
      const fakeMb = require('http').createServer((req, resp) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          const p = JSON.parse(body || '{}').p || {};
          if (req.url.endsWith('/rpc/terima_data')) received.push(...(p.shifts || []).map((s) => s.shift.shift_uid));
          const reply = req.url.endsWith('/rpc/terima_data')
            ? { ok: true, kode_toko: p.kode_toko, shift_diterima: (p.shifts || []).map((s) => s.shift.shift_uid), dokumen: {} }
            : { ok: true, kode_toko: p.kode_toko, produk: p.sejak && p.sejak.startsWith('2999') ? [] : fakeProduk, server_at: new Date().toISOString() };
          resp.writeHead(200, { 'Content-Type': 'application/json' });
          resp.end(JSON.stringify(reply));
        });
      });
      await new Promise((r) => fakeMb.listen(0, '127.0.0.1', r));
      svc.mbSaveConfig({ url: `http://127.0.0.1:${fakeMb.address().port}`, anon_key: 'eyJuji.uji.uji', kode_toko: 'UJI', kunci: 'kunci-toko-uji' });
      const closingUid = svc.getShift().shift_uid;
      await run(`go('shift')`);
      await wait(800);
      if (await run(`document.querySelector('#shClose').innerText`) !== 'Tutup Shift') throw new Error('tombol tutup shift masih menyebut mother base');
      await run(`document.querySelector('#shClose').click()`);
      await wait(400);
      const confirmText = await run(`document.querySelector('#modalRoot').innerText`);
      if (/mother base|cadangan|4 hari/i.test(confirmText)) throw new Error(`konfirmasi tutup shift masih menyebut mother base / cadangan: ${confirmText}`);
      await run(`document.querySelector('#modalRoot .modal-foot .btn.primary').click()`); // konfirmasi Tutup Shift
      await wait(4000);
      // Data tetap langsung terkirim & dikonfirmasi, tetapi layar tidak menyebutnya
      const doneShown = await run(`document.querySelector('#modalRoot').innerText`);
      console.log('tutup shift (layar):', doneShown.replace(/\s+/g, ' '), '· diterima mother base:', received.length, 'shift');
      if (!/Shift Berhasil Ditutup/.test(doneShown) || !/Cetak Ulang Rekap/.test(doneShown) || /mother base|cadangan|4 hari/i.test(doneShown)) throw new Error('layar hasil tutup shift tidak netral');
      if (svc.mbStatus().pending_shifts !== 0 || !received.includes(closingUid) || svc.listShiftHistory().some((h) => !h.mb_terkirim)) {
        throw new Error('tutup shift tidak langsung mengirim ke mother base');
      }
      await shot('09c-tutup-shift-netral');
      await run(`document.querySelector('#modalRoot .modal-foot .btn.primary').click()`);
      await wait(1000);
      // Perbarui Daftar Barang: barang baru dari kantor langsung masuk, pesannya tidak menyebut mother base
      fakeProduk = [{ sku: 'MB-001', barcode: '2000000000017', name: 'Barang Dari Kantor', brand: 'Pusat', category: 'Kantor', unit_price: 9900, pack_unit: 'Dus', pack_ratio: 12, aktif: true }];
      await run(`go('products')`);
      await wait(800);
      await run(`document.querySelector('#pdPull').click()`);
      await wait(2500);
      const pullToast = await run(`[...document.querySelectorAll('#toasts .toast')].map((t) => t.innerText).join(' | ')`);
      if (!/Daftar barang diperbarui/.test(pullToast) || /mother base/i.test(pullToast)) throw new Error(`pesan Perbarui Daftar Barang tidak netral: ${pullToast}`);
      const pulled = svc.getProduct('MB-001');
      const pdText = await run(`document.querySelector('#pdBody').innerText`);
      console.log('ambil master barang (Daftar Barang):', pulled && pulled.name, pulled && pulled.unit_price, '· tampil di tabel:', /Barang Dari Kantor/.test(pdText));
      if (!pulled || pulled.unit_price !== 9900 || !/Barang Dari Kantor/.test(pdText)) throw new Error('Ambil Master Barang di Daftar Barang tidak memasukkan barang baru');
      await shot('09e-ambil-master-barang');
      // Buka shift (daftar barang dikunci): harga terbaru dari kantor diambil otomatis di latar
      svc.mbSaveConfig({ kunci_master: true });
      fakeProduk = [{ ...fakeProduk[0], unit_price: 12500 }];
      await run(`window.posBridge.call('shift:open', {})`);
      for (let i = 0; i < 20 && svc.getProduct('MB-001').unit_price !== 12500; i++) await wait(250);
      console.log('buka shift → harga dari kantor:', svc.getProduct('MB-001').unit_price);
      if (svc.getProduct('MB-001').unit_price !== 12500) throw new Error('buka shift tidak mengambil daftar barang terbaru');
      svc.mbSaveConfig({ kunci_master: false });
      fakeMb.close();
      svc.mbSaveConfig({ url: '' });
      await run('refreshShift()');
      await wait(300);

      // Tema Terang: tombol di sidebar, disimpan di komputer ini, lalu kembali ke Gelap
      await run(`document.querySelector('#themeSeg [data-theme=light]').click()`);
      const lightState = await run(`({ theme: document.documentElement.dataset.theme, saved: localStorage.getItem('pos-theme'), bg: getComputedStyle(document.body).backgroundColor })`);
      console.log('tema terang:', JSON.stringify(lightState));
      if (lightState.theme !== 'light' || lightState.saved !== 'light' || lightState.bg !== 'rgb(243, 245, 249)') throw new Error('tema terang tidak diterapkan');
      for (const [view, name] of [['checkout', '13a-terang-kasir'], ['transfers', '13b-terang-mutasi'], ['products', '13c-terang-daftar-barang']]) {
        await run(`go('${view}')`);
        await shot(name);
      }
      await run(`document.querySelector('#themeSeg [data-theme=dark]').click()`);
      if ((await run(`document.documentElement.dataset.theme + ':' + localStorage.getItem('pos-theme')`)) !== 'dark:dark') throw new Error('tema gelap tidak kembali');

      // Akun Gudang & Kasir: menu dibatasi sesuai peran
      svc.saveUser({ name: 'Budi', role: 'gudang', pin: '333333' });
      svc.saveUser({ name: 'Rina', role: 'kasir', pin: '222222' });
      await run(`document.querySelector('[data-view=settings]').click()`);
      await wait(800);
      await shot('10-pengaturan-pengguna');
      // PIN Pembatalan: beberapa pemegang (nama & PIN masing-masing), diisi Admin di Pengaturan, bisa ditampilkan lagi
      const addHolder = async (name, pin) => {
        await run(`document.querySelector('#vpCard').scrollIntoView(); document.querySelector('#vpAdd').click()`);
        await wait(300);
        await run(`(() => { const m = document.querySelector('#modalRoot'); m.querySelector('#vhName').value = ${JSON.stringify(name)};
          m.querySelector('#vhPin').value = ${JSON.stringify(pin)}; m.querySelector('#vhPin2').value = ${JSON.stringify(pin)}; m.querySelector('.modal-foot .btn.primary').click(); })()`);
        await wait(700);
      };
      await addHolder('Kepala Toko', '765432');
      await addHolder('Wakil - Dedi', '765123');
      await addHolder('Dobel', '765432'); // PIN sama dengan pemegang lain → ditolak
      const vpDup = await run(`({ modal: !!document.querySelector('#modalRoot .modal-back'), toast: [...document.querySelectorAll('#toasts .toast')].map((t) => t.innerText).join(' | ') })`);
      await run(`document.querySelector('#modalRoot .modal-foot .btn.ghost').click()`);
      await run(`document.querySelector('#vpReveal').click()`);
      await wait(600);
      const vp = await run(`({ rows: [...document.querySelectorAll('#vpBody tr')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim()), badge: document.querySelector('#vpBadge').textContent })`);
      console.log('PIN Pembatalan:', JSON.stringify({ vp, vpDup }));
      if (vp.rows.length !== 2 || !/^Kepala Toko 765432 Aktif/.test(vp.rows[0]) || !/^Wakil - Dedi 765123 Aktif/.test(vp.rows[1]) || vp.badge !== '2 pemegang aktif'
        || !vpDup.modal || !/sudah dipakai pemegang PIN Pembatalan lain/.test(vpDup.toast)) throw new Error('PIN Pembatalan (beberapa pemegang) tidak tersimpan / tidak bisa ditampilkan');
      // Persetujuan tercatat atas nama pemegang PIN-nya
      if (svc.checkApprover({ approver_pin: '765123' }).approved_by !== 'Wakil - Dedi (PIN Pembatalan)' || svc.checkApprover({ approver_pin: '765432' }).approved_by !== 'Kepala Toko (PIN Pembatalan)') {
        throw new Error('persetujuan PIN Pembatalan tidak memakai nama pemegang');
      }
      await shot('10c-pin-pembatalan');
      await run(`document.querySelector('#vpReveal').click()`);
      // Kartu Mother Base: belum diatur → isi lewat layar → tersimpan (kunci tidak tampil); kirim gagal tanpa server
      const mb0 = await run(`({ badge: document.querySelector('#mbBadge').textContent, pending: document.querySelector('#mbPending').innerText })`);
      console.log('kartu mother base:', JSON.stringify(mb0));
      if (mb0.badge !== 'Belum diatur' || !/0 shift/.test(mb0.pending)) throw new Error('kartu Mother Base tidak menampilkan status');
      await run(`document.querySelector('#mbUrl').value = 'http://127.0.0.1:9'; document.querySelector('#mbKode').value = 'krp';
        document.querySelector('#mbAnon').value = 'anon-uji'; document.querySelector('#mbKunci').value = 'kunci-uji'; document.querySelector('#mbSave').click();`);
      await wait(800);
      const cfg = svc.mbStatus();
      if (!cfg.ready || cfg.kode_toko !== 'KRP' || JSON.stringify(cfg).includes('kunci-uji')) throw new Error(`pengaturan mother base tidak tersimpan: ${JSON.stringify(cfg)}`);
      const sent = await run(`window.posBridge.call('mb:sendNow')`);
      console.log('kirim tanpa server:', JSON.stringify(sent.error));
      if (sent.ok || !/terhubung|habis waktu/.test(sent.error) || svc.mbStatus().pending_shifts !== 0) throw new Error('kirim tanpa server seharusnya gagal dan data tetap menunggu');
      await run(`document.querySelector('[data-view=settings]').click()`);
      await wait(800);
      await run(`document.querySelector('#mbCard').scrollIntoView()`);
      await shot('10b-pengaturan-mother-base');
      // Stok Shopee: halaman biasa (menu samping tetap tampil), stok di bawah 3 diperingatkan
      const shopeePage = () => run(`(() => ({ view: state.view, sidebar: getComputedStyle(document.querySelector('.sidebar')).display,
        items: [...document.querySelectorAll('.shp-item')].map((x) => x.dataset.sku + ':' + x.querySelector('.shp-qty').innerText + (x.classList.contains('warn-low') ? '!' : '')),
        warn: document.querySelector('#shpWarn').classList.contains('hidden') ? '' : document.querySelector('#shpWarn').innerText }))()`);
      const shopeeCheck = async (who, warnRe, shotName) => {
        const before = await run('state.view');
        await run(`document.querySelector('[data-view=shopee]').click()`);
        await wait(1500);
        const pg = await shopeePage();
        console.log(`stok Shopee (${who}):`, JSON.stringify(pg));
        if (pg.view !== 'shopee' || pg.sidebar === 'none' || win.isFullScreen()) throw new Error(`Stok Shopee tidak terbuka sebagai halaman biasa untuk ${who}`);
        if (pg.items.join() !== 'SHP-T1:1!,SHP-T2:2!,SHP-T3:3' || !/2 barang/.test(pg.warn) || !warnRe.test(pg.warn)) throw new Error(`isi / peringatan Stok Shopee salah untuk ${who}`);
        if (shotName) await shot(shotName);
        for (const q of ['tiga', 'shopeetiga', 'shopee-tiga', 'shpt3', 'tiga barang']) { // - dan spasi diabaikan; kata boleh acak
          await run(`(() => { const s = document.querySelector('#shpSearch'); s.value = ${JSON.stringify(q)}; s.dispatchEvent(new Event('input')); })()`);
          if ((await shopeePage()).items.join() !== 'SHP-T3:3') throw new Error(`pencarian Stok Shopee salah: ${q}`);
        }
        await run(`go(${JSON.stringify(before)})`);
        await wait(500);
      };
      svc.importRows([1, 2, 3].map((n) => ({ Barcode: `899777000000${n}`, SKU: `SHP-T${n}`, Nama_Barang: `Barang Shopee ${['Satu', 'Dua', 'Tiga'][n - 1]}`, Harga_Jual: 1000, Stok_Awal_Shopee: n })));
      await shopeeCheck('Admin', /pindahkan ke Gudang BS lewat menu Mutasi/, '10c-stok-shopee');
      const navOf = () => run(`[...document.querySelectorAll('.nav-btn')].filter((b) => !b.classList.contains('hidden')).map((b) => b.dataset.view).join(',')`);
      // Peran Manukan = Gudang tanpa menu Retur Barang
      svc.saveUser({ name: 'Mira', role: 'manukan', pin: '444444' });
      await run(`document.querySelector('#logoutBtn').click()`);
      await wait(1500);
      await login('Mira', '444444');
      const mNav = await navOf();
      const mAcc = await run(`(async () => {
        const call = (ch, a) => window.posBridge.call(ch, a);
        const deny = (r) => !r.ok && /Akses ditolak/.test(r.error);
        return { badge: document.querySelector('#userBadge') ? document.querySelector('#userBadge').innerText : '',
          returns: deny(await call('returns:list', {})), returnsMake: deny(await call('returns:create', { from_zone: 'damaged', items: [] })),
          transfers: (await call('transfers:list', {})).ok, receptions: (await call('receptions:list', {})).ok, opname: (await call('opname:list', {})).ok,
          imp: !document.querySelector('#pdImport').classList.contains('hidden'), cancel: !deny(await call('transfers:cancel', { id: 0, reason: 'uji', approver_pin: '0' })),
          drawer: deny(await call('drawer:open')), order: deny(await call('orders:create', { items: [] })), settings: deny(await call('settings:save', { store_name: 'X' })),
          // Printer label di Cetak Barcode: boleh diganti (bukan hanya Admin); printer nota tetap Admin
          label: (await call('printer:setLabel', { name: 'Printer Label Mira' })).ok && (await call('settings:get')).data.label_printer_name === 'Printer Label Mira'
            && (await call('printer:setLabel', { name: '' })).ok,
          receiptPrinter: deny(await call('settings:save', { printer_name: 'X' })),
          view: (go('returns'), state.view) };
      })()`);
      console.log('menu Mira (Manukan):', mNav, JSON.stringify(mAcc));
      if (mNav !== 'orders,transfers,receiving,opname,products,shopee,barcode' || !mAcc.returns || !mAcc.returnsMake || !mAcc.transfers || !mAcc.receptions || !mAcc.opname
        || !mAcc.imp || !mAcc.cancel || !mAcc.drawer || !mAcc.order || !mAcc.settings || !mAcc.label || !mAcc.receiptPrinter || mAcc.view === 'returns') {
        throw new Error('peran Manukan seharusnya sama dengan Gudang tanpa Retur Barang');
      }
      await shot('11-login-mira-manukan');
      await shopeeCheck('Manukan', /pindahkan ke Gudang BS lewat menu Mutasi/);
      for (const [name, pin, want] of [['Rina', '222222', 'checkout,orders,products,shopee,barcode,shift'], ['Budi', '333333', 'orders,transfers,returns,receiving,opname,products,shopee,barcode']]) {
        await run(`document.querySelector('#logoutBtn').click()`);
        await wait(1500);
        await run(`document.querySelector('#lgPin').value='999999'; document.querySelector('#lgName').value=${JSON.stringify(name)}; document.querySelector('#lgBtn').click();`);
        await wait(1500);
        const errText = await run(`document.querySelector('#lgErr').innerText`);
        if (!/PIN salah/.test(errText)) throw new Error('PIN salah tidak ditolak');
        await login(name, pin);
        const nav = await navOf();
        console.log(`menu ${name}:`, nav);
        if (nav !== want) throw new Error(`menu ${name} seharusnya ${want}`);
        await shopeeCheck(name, name === 'Rina' ? /minta bagian Gudang/ : /pindahkan ke Gudang BS lewat menu Mutasi/);
        const denied = await run(`window.posBridge.call('settings:save', { store_name: 'X' })`);
        if (denied.ok || !/Akses ditolak/.test(denied.error)) throw new Error('pengaturan tidak terlindungi');
        // Lokasi file laporan hanya untuk Admin; membuka folder sembarang sudah tidak bisa
        const repDir = await run(`window.posBridge.call('app:reportsDir')`);
        const openPath = await run(`window.posBridge.call('app:openPath', { dir: '.' })`);
        if (repDir.ok || openPath.ok) throw new Error(`lokasi laporan bisa dilihat / dibuka oleh ${name}`);
        const repL = await run(`window.posBridge.call('reports:list')`);
        const repO = await run(`window.posBridge.call('reports:open', { folder: 'Shift_x', file: 'a.enc' })`);
        if (repL.ok || repO.ok || !/Akses ditolak/.test(repL.error) || !/Akses ditolak/.test(repO.error)) throw new Error(`laporan bisa dibuka oleh ${name}`);
        // Batal penerimaan / mutasi: Admin & Gudang (Kasir ditolak); Gudang membatalkan dengan PIN Pembatalan
        const rcDeny = await run(`window.posBridge.call('receptions:cancel', { id: 1, reason: 'uji akses', approver_pin: '000000' })`);
        if ((name === 'Rina') !== (!rcDeny.ok && /Akses ditolak/.test(rcDeny.error))) throw new Error(`akses batal penerimaan untuk ${name} salah: ${JSON.stringify(rcDeny)}`);
        if (name === 'Budi') {
          const rcB = svc.createReception({ reference_no: 'SJ-BUDI-BATAL', items: [{ sku: 'SBN-005', qty: 4, pack_type: 'Biji', destination: 'warehouse' }] });
          const whB = svc.getProduct('SBN-005').warehouse_stock;
          const cB = await run(`window.posBridge.call('receptions:cancel', { id: ${rcB.id}, reason: 'Salah surat jalan', approver_pin: '765432' })`);
          console.log('batal penerimaan (Gudang):', JSON.stringify(cB.ok ? [cB.data.cancelled_by, cB.data.cancel_approved_by] : cB.error));
          if (!cB.ok || cB.data.cancelled_by !== 'Budi' || svc.getProduct('SBN-005').warehouse_stock !== whB - 4) throw new Error('Gudang tidak bisa membatalkan penerimaan dengan PIN Pembatalan');
        }
        // Cetak Barcode: Kasir boleh mencetak (dari Daftar Barang → Barcode), tapi tidak bisa mengubah desain label
        if (name === 'Rina') {
          await run(`go('products')`);
          await wait(800);
          const sku = await run(`document.querySelector('#pdBody [data-label]').dataset.label`);
          await run(`document.querySelector('#pdBody [data-label]').click()`);
          await wait(1200);
          const kLb = await run(`(async () => {
            const sku = ${JSON.stringify(sku)};
            const call = (ch, a) => window.posBridge.call(ch, a);
            const deny = (r) => !r.ok && /Akses ditolak/.test(r.error);
            return { view: state.view, queue: [...document.querySelectorAll('#lbQueue tr[data-i]')].some((r) => r.innerText.includes(sku)),
              setup: !document.querySelector('#lbSetupToggle').classList.contains('hidden'), papers: document.querySelectorAll('#lbPaper option').length,
              recs: (await call('labels:receptions', {})).ok, recList: deny(await call('receptions:list', {})),
              save: deny(await call('labels:saveDesign', { name: 'X' })), del: deny(await call('labels:deleteDesign', { id: 1 })), def: deny(await call('labels:setDefault', { id: 1 })) };
          })()`);
          const beforeK = new Set(fs.readdirSync(out).filter((x) => x.startsWith('Label_')));
          await wait(1100); // nama PDF label per detik
          await run(`document.querySelector('#lbPrint').click()`);
          await wait(2500);
          const kPdf = fs.readdirSync(out).find((x) => x.startsWith('Label_') && !beforeK.has(x));
          console.log('Cetak Barcode (Kasir):', JSON.stringify({ ...kLb, kPdf }));
          await shot('11b-kasir-cetak-barcode');
          if (kLb.view !== 'barcode' || !kLb.queue || kLb.setup || !kLb.papers || !kLb.recs || !kLb.recList || !kLb.save || !kLb.del || !kLb.def || !kPdf) {
            throw new Error('Kasir seharusnya bisa mencetak barcode tanpa mengubah desain label');
          }
        }
        // Buka laci: Kasir & Admin saja
        const drw = await run(`window.posBridge.call('drawer:open')`);
        if ((name === 'Budi') !== (!drw.ok && /Akses ditolak/.test(drw.error))) throw new Error(`akses buka laci untuk ${name} salah: ${JSON.stringify(drw)}`);
        // Pesanan: semua peran boleh melihat; membuat / mengambil / membatalkan hanya Kasir & Admin
        const orList = await run(`window.posBridge.call('orders:list', {})`);
        const orMake = await run(`window.posBridge.call('orders:create', { items: [{ sku: 'MNM-001', qty: 1 }], customer_name: 'X', pickup_date: '2099-01-01' })`);
        if (!orList.ok || (name === 'Budi') !== (!orMake.ok && /Akses ditolak/.test(orMake.error))) throw new Error(`akses Pesanan untuk ${name} salah: ${JSON.stringify(orMake)}`);
        if (orMake.ok) svc.cancelOrder({ order_no: orMake.data.order_no, reason: 'uji akses', deposit_action: null, approver_pin: '111111' });
        if (name === 'Budi') {
          // Gudang: stok opname hanya lewat Excel — form manual tersembunyi & ditolak, import tetap bisa
          await run(`go('opname')`);
          await wait(600);
          const opUi = await run(`({ form: document.querySelector('#opFormCard').offsetParent !== null, note: document.querySelector('#opGudangNote').offsetParent !== null, imp: document.querySelector('#opImport').offsetParent !== null, tpl: document.querySelector('#opTemplate').offsetParent !== null })`);
          const opManual = await run(`window.posBridge.call('opname:create', { zone: 'warehouse', items: [{ sku: 'IMP-SMK', counted: 1 }] })`);
          const whBefore = svc.getProduct('IMP-SMK').warehouse_stock;
          const opExcel = await run(`window.posBridge.call('opname:import', { notes: 'Opname gudang', rows: [{ Kode: 'IMP-SMK', 'Fisik Gudang Utama': ${whBefore + 1} }] })`);
          console.log('opname akun Gudang:', JSON.stringify({ ...opUi, manual: opManual.error, excel: opExcel.ok }));
          if (opUi.form || !opUi.note || !opUi.imp || !opUi.tpl || opManual.ok || !/Akses ditolak/.test(opManual.error) || !opExcel.ok || svc.getProduct('IMP-SMK').warehouse_stock !== whBefore + 1) {
            throw new Error('akses stok opname Gudang tidak sesuai (seharusnya hanya lewat Excel)');
          }
          await shot('11c-opname-gudang-excel');
          // Gudang juga bisa memilih PDF hasil "Save as PDF" Excel dari template opname
          process.env.POS_OPEN_FILE = path.join(__dirname, 'fixtures', 'opname-excel.pdf');
          const opPdf = await run(`window.posBridge.call('opname:importFile')`);
          process.env.POS_OPEN_FILE = path.join(__dirname, 'fixtures', 'tidak-ada.txt.pdf');
          const opPdfBad = await run(`window.posBridge.call('opname:importFile')`);
          delete process.env.POS_OPEN_FILE;
          console.log('opname PDF (Gudang):', JSON.stringify(opPdf.ok ? [opPdf.data.file, opPdf.data.rows.length, opPdf.data.rows[1]] : opPdf.error), '· PDF rusak:', opPdfBad.error);
          if (!opPdf.ok || opPdf.data.rows.length !== 74 || opPdf.data.rows[1].Kode !== 'SNK-010' || opPdf.data.rows[1]['Fisik Gudang Utama'] !== '75' || opPdfBad.ok) {
            throw new Error('import opname PDF tidak terbaca');
          }
        }
        const vpSeen = await run(`window.posBridge.call('settings:voidPin', { reveal: true })`);
        if (vpSeen.ok || !/Akses ditolak/.test(vpSeen.error)) throw new Error(`PIN Pembatalan bisa dilihat oleh ${name}`);
        // Perbarui Daftar Barang boleh untuk semua peran (mother base sengaja tidak terjangkau → pesan netral, bukan Akses ditolak)
        const pull = await run(`window.posBridge.call('products:pullMaster')`);
        if (pull.ok || /Akses ditolak|mother base/i.test(pull.error) || !/belum bisa diperbarui/.test(pull.error)) throw new Error(`Ambil Master Barang untuk ${name} salah: ${JSON.stringify(pull)}`);
        await run(`go('products')`);
        await wait(800);
        const pullShown = await run(`(() => { const b = document.querySelector('#pdPull'); return !!b && b.offsetParent !== null; })()`);
        if (!pullShown) throw new Error(`tombol Perbarui Daftar Barang tidak terlihat oleh ${name}`);
        if (/mother base/i.test(await run(`document.querySelector('#view-products').innerText`))) throw new Error(`Daftar Barang menyebut mother base untuk ${name}`);
        const edits = await run(`document.querySelectorAll('#pdBody [data-edit]').length`);
        // Tambah Barang & Unduh Template hanya Admin; Import untuk Gudang
        const pdBtns = await run(`['#pdAdd', '#pdTemplate', '#pdImport'].map((s) => document.querySelector(s).classList.contains('hidden') ? 0 : 1).join('')`);
        const addNew = await run(`window.posBridge.call('products:save', { isNew: true, product: { sku: 'X-BARU', barcode: '1234', name: 'Baru', unit_price: 1000 } })`);
        const editOld = await run(`window.posBridge.call('products:save', { product: { sku: 'MNM-001', name: 'Ubah' } })`);
        const delOld = await run(`window.posBridge.call('products:delete', { sku: 'MNM-001' })`);
        if (editOld.ok || !/Akses ditolak/.test(editOld.error) || delOld.ok || !/Akses ditolak/.test(delOld.error)) throw new Error(`ubah / hapus barang untuk ${name} seharusnya ditolak`);
        const tpl = await run(`window.posBridge.call('products:template')`);
        if (pdBtns !== (name === 'Budi' ? '001' : '000') || addNew.ok || !/Akses ditolak/.test(addNew.error) || tpl.ok || !/Akses ditolak/.test(tpl.error)) throw new Error(`tambah barang / template untuk ${name} salah: ${pdBtns} ${addNew.error} ${tpl.error}`);
        if (edits !== 0) throw new Error(`tombol Ubah barang seharusnya tidak tampil untuk ${name}`);
        await shot(`11-login-${name.toLowerCase()}`);
        if (name === 'Rina') {
          // Batal nota: kasir meminta, Admin menyetujui dengan PIN; nota asli tidak hilang
          const sale = svc.checkout({ items: [{ sku: 'MNM-001', qty: 2 }], payment_method: 'Tunai', cash_received: 10000 });
          const floorBefore = svc.getProduct('MNM-001').floor_stock;
          await run(`go('shift')`);
          await wait(900);
          await run(`[...document.querySelectorAll('#shReceipts [data-r]')].find((b) => b.dataset.r === ${JSON.stringify(sale.receipt_no)}).click()`);
          await wait(600);
          await run(`[...document.querySelectorAll('#modalRoot .modal-foot .btn')].find((b) => b.textContent === 'Batalkan Nota').click()`);
          await wait(500);
          // PIN kasir sendiri ditolak
          await run(`(() => { document.querySelector('#vdReason').value = 'Salah input barang'; document.querySelector('#vdPin').value = '222222'; document.querySelector('#modalRoot .modal-foot .btn.danger').click(); })()`);
          await wait(1600);
          const wrongPin = await run(`[...document.querySelectorAll('#toasts .toast')].map((t) => t.innerText).join(' | ')`);
          if (!/PIN Admin \/ PIN Pembatalan salah/.test(wrongPin) || svc.shiftSummary().voids.count !== 0) throw new Error(`PIN kasir seharusnya tidak bisa menyetujui pembatalan: ${wrongPin}`);
          await shot('11a-batal-nota-pin-admin');
          // Disetujui kepala toko dengan PIN Pembatalan (tanpa mengetahui PIN Admin)
          await run(`(() => { document.querySelector('#vdPin').value = '765432'; document.querySelector('#modalRoot .modal-foot .btn.danger').click(); })()`);
          await wait(1500);
          const vsum = svc.shiftSummary();
          const listText = await run(`document.querySelector('#shReceipts').innerText`);
          console.log('batal nota:', JSON.stringify(vsum.voids.list.map((v) => [v.void_no, v.receipt_no, v.requested_by, v.approved_by, v.total])));
          if (vsum.voids.count !== 1 || vsum.voids.list[0].receipt_no !== sale.receipt_no || vsum.voids.list[0].requested_by !== 'Rina'
            || vsum.voids.list[0].approved_by !== 'Kepala Toko (PIN Pembatalan)' || svc.getProduct('MNM-001').floor_stock !== floorBefore + 2
            || svc.receiptDetail({ receipt_no: sale.receipt_no }).length !== 1 || !/Dibatalkan/.test(listText) || !/Pembatalan/.test(listText)) {
            throw new Error('batal nota tidak tercatat dengan benar');
          }
          await shot('11b-nota-dibatalkan');

          // Pesanan: keranjang → Jadikan Pesanan (stok BELUM dipotong, bukti tercetak) → menu Pesanan → Ambil dari Gudang Utama → nota
          const today = require('../src/services').localNow().slice(0, 10);
          const st0 = { fl: svc.getProduct('SNK-010').floor_stock, wh: svc.getProduct('SNK-010').warehouse_stock };
          await run(`go('checkout')`);
          await wait(800);
          await scan('8997654321098', 3);
          if (await run(`document.querySelector('#orderBtn').disabled`)) throw new Error('tombol Jadikan Pesanan tidak aktif');
          await run(`document.querySelector('#orderBtn').click()`);
          await wait(500);
          await run(`(() => { const m = document.querySelector('#modalRoot');
            m.querySelector('#odName').value = 'Bu Ani'; m.querySelector('#odPhone').value = '0812-1111';
            [...m.querySelectorAll('#odQuick [data-v]')].find((b) => b.textContent === '50%').click();
            m.querySelector('#odNotes').value = 'Rasa balado'; })()`);
          const odForm = await run(`({ date: document.querySelector('#odDate').value, rest: document.querySelector('#odRest').innerText })`);
          await shot('13a-jadikan-pesanan');
          await run(`document.querySelector('#modalRoot .modal-foot .btn.primary').click()`);
          await wait(1500);
          const ordTitle = await run(`(document.querySelector('#modalRoot .modal-head') || {}).innerText || ''`);
          const ord = svc.listOrders().find((o) => o.customer_name === 'Bu Ani');
          console.log('pesanan:', ordTitle, JSON.stringify(odForm), JSON.stringify(ord && [ord.order_no, ord.total, ord.deposit, ord.pickup_date, ord.notes]));
          if (!/Pesanan Tersimpan/.test(ordTitle) || !ord || ord.total !== 34500 || ord.deposit !== 18000 || ord.pickup_date <= today || ord.notes !== 'Rasa balado'
            || !/16\.500/.test(odForm.rest) || svc.getProduct('SNK-010').floor_stock !== st0.fl || svc.getProduct('SNK-010').warehouse_stock !== st0.wh) {
            throw new Error('pesanan tidak tersimpan dengan benar / stok ikut terpotong');
          }
          if (!fs.existsSync(path.join(out, `${ord.order_no}.pdf`))) throw new Error('bukti pesanan tidak tercetak');
          if (await run(`document.querySelectorAll('#cartBody tr').length`)) throw new Error('keranjang tidak dikosongkan setelah pesanan');
          await shot('13b-pesanan-tersimpan');
          // Bukti sudah tercetak otomatis → jendela Pesanan Tersimpan tanpa tombol cetak
          const savedBtns = await run(`[...document.querySelectorAll('#modalRoot .modal-foot .btn')].map((b) => b.innerText.replace(/\\s+/g, ' ').trim())`);
          if (JSON.stringify(savedBtns) !== JSON.stringify(['Transaksi Baru Enter'])) throw new Error(`jendela Pesanan Tersimpan seharusnya tanpa tombol cetak: ${JSON.stringify(savedBtns)}`);
          await run(`document.querySelector('#modalRoot .btn.primary').click()`);
          await wait(300);
          // Cetak ulang bukti pesanan (akun Kasir) lewat menu Pesanan perlu PIN: tombol → kotak PIN; PIN kasir ditolak; PIN Pembatalan menyetujui
          const buktiPdf = path.join(out, `${ord.order_no}.pdf`);
          const bk0 = fs.statSync(buktiPdf).mtimeMs;
          await run(`go('orders')`);
          await wait(1000);
          await run(`document.querySelector('#orBody tr[data-no="${ord.order_no}"] [data-act=detail]').click()`);
          await wait(800);
          await run(`[...document.querySelectorAll('#modalRoot .modal-foot .btn')].find((b) => b.textContent === 'Cetak Ulang Bukti').click()`);
          await wait(800);
          const bkTitle = await run(`(document.querySelector('#modalRoot .modal-head') || {}).innerText || ''`);
          if (!/Cetak Ulang Bukti Pesanan/.test(bkTitle) || !(await run(`!!document.querySelector('#rpPin')`)) || fs.statSync(buktiPdf).mtimeMs !== bk0) {
            throw new Error(`cetak ulang bukti pesanan tidak meminta PIN (${bkTitle})`);
          }
          await run(`(() => { document.querySelector('#rpPin').value = '222222'; document.querySelector('#modalRoot .modal-foot .btn.primary').click(); })()`);
          await wait(1600);
          if (fs.statSync(buktiPdf).mtimeMs !== bk0 || !(await run(`!!document.querySelector('#rpPin')`))) throw new Error('PIN kasir seharusnya tidak bisa menyetujui cetak ulang bukti pesanan');
          await run(`(() => { document.querySelector('#rpPin').value = '765432'; document.querySelector('#modalRoot .modal-foot .btn.primary').click(); })()`);
          await wait(1500);
          if (fs.statSync(buktiPdf).mtimeMs === bk0 || await run(`!!document.querySelector('#modalRoot .modal-back')`)) throw new Error('cetak ulang bukti pesanan dengan PIN Pembatalan gagal');
          // Perintah langsung juga ditolak tanpa PIN
          const bkAgain = await run(`window.posBridge.call('orders:print', { order_no: ${JSON.stringify(ord.order_no)}, reprint: false })`);
          const bkNoPin = await run(`window.posBridge.call('orders:reprint', { order_no: ${JSON.stringify(ord.order_no)} })`);
          console.log('cetak ulang bukti tanpa PIN:', bkAgain.error, '·', bkNoPin.error);
          if (bkAgain.ok || !/sudah dicetak/.test(bkAgain.error) || bkNoPin.ok || !/PIN Admin \/ PIN Pembatalan salah/.test(bkNoPin.error)) throw new Error('bukti pesanan bisa dicetak ulang tanpa PIN');
          // Pesanan lain jatuh tempo hari ini → angka di menu Pesanan
          const ord2 = svc.createOrder({ items: [{ sku: 'MNM-001', qty: 6 }], customer_name: 'Pak Joko', customer_phone: '0899', pickup_date: today, deposit: 10000, created_by: 'Rina' });
          await run(`go('orders')`);
          await wait(1000);
          const orText = await run(`document.querySelector('#orBody').innerText`);
          const badge = await run(`(document.querySelector('#nav [data-view="orders"] .nav-badge') || {}).textContent || ''`);
          if (!orText.includes(ord.order_no) || !orText.includes(ord2.order_no) || !/Hari ini/.test(orText) || badge !== '1') throw new Error(`menu Pesanan tidak sesuai (badge ${badge})`);
          await shot('13c-menu-pesanan');
          await run(`document.querySelector('#orBody tr[data-no="${ord.order_no}"] [data-act=take]').click()`);
          await wait(1200);
          await run(`(() => { const m = document.querySelector('#modalRoot'); const z = m.querySelector('#tkZone'); z.value = 'warehouse'; z.dispatchEvent(new Event('change'));
            m.querySelector('#tkQuick [data-v]').click(); })()`);
          await shot('13d-ambil-pesanan');
          await run(`document.querySelector('#modalRoot .modal-foot .btn.primary').click()`);
          await wait(1500);
          const takeTitle = await run(`(document.querySelector('#modalRoot .modal-head') || {}).innerText || ''`);
          const done = svc.getOrder({ order_no: ord.order_no });
          console.log('ambil pesanan:', takeTitle, JSON.stringify([done.status, done.pickup_zone, done.receipt_no]));
          if (!/Pesanan Diambil/.test(takeTitle) || done.status !== 'diambil' || done.pickup_zone !== 'warehouse'
            || svc.getProduct('SNK-010').warehouse_stock !== st0.wh - 3 || svc.getProduct('SNK-010').floor_stock !== st0.fl) {
            throw new Error('pengambilan pesanan dari Gudang Utama tidak sesuai');
          }
          if (!fs.existsSync(path.join(out, `${done.receipt_no}.pdf`))) throw new Error('nota pengambilan pesanan tidak tercetak');
          // Nota sudah tercetak otomatis → jendela Pesanan Diambil tanpa tombol cetak
          const takenBtns = await run(`[...document.querySelectorAll('#modalRoot .modal-foot .btn')].map((b) => b.innerText.trim())`);
          if (JSON.stringify(takenBtns) !== JSON.stringify(['Selesai'])) throw new Error(`jendela Pesanan Diambil seharusnya tanpa tombol cetak: ${JSON.stringify(takenBtns)}`);
          await run(`document.querySelector('#modalRoot .btn.primary').click()`);
          await wait(300);
          // Cetak ulang nota lewat Laporan Shift perlu PIN: tombol → kotak PIN; PIN kasir ditolak; PIN Pembatalan menyetujui
          const notaPdf = path.join(out, `${done.receipt_no}.pdf`);
          const mt0 = fs.statSync(notaPdf).mtimeMs;
          await run(`go('shift')`);
          await wait(1000);
          await run(`[...document.querySelectorAll('#shReceipts [data-r]')].find((b) => b.dataset.r === ${JSON.stringify(done.receipt_no)}).click()`);
          await wait(800);
          await run(`[...document.querySelectorAll('#modalRoot .modal-foot .btn')].find((b) => b.textContent === 'Cetak Ulang Nota').click()`);
          await wait(800);
          const rpTitle = await run(`(document.querySelector('#modalRoot .modal-head') || {}).innerText || ''`);
          if (!/Cetak Ulang Nota/.test(rpTitle) || !(await run(`!!document.querySelector('#rpPin')`)) || fs.statSync(notaPdf).mtimeMs !== mt0) {
            throw new Error(`cetak ulang nota tidak meminta PIN (${rpTitle})`);
          }
          await run(`(() => { document.querySelector('#rpPin').value = '222222'; document.querySelector('#modalRoot .modal-foot .btn.primary').click(); })()`);
          await wait(1600);
          const rpWrong = await run(`[...document.querySelectorAll('#toasts .toast')].map((t) => t.innerText).join(' | ')`);
          if (fs.statSync(notaPdf).mtimeMs !== mt0 || !/PIN Admin \/ PIN Pembatalan salah/.test(rpWrong)) throw new Error('PIN kasir seharusnya tidak bisa menyetujui cetak ulang');
          await shot('13d2-cetak-ulang-perlu-pin');
          await run(`(() => { document.querySelector('#rpPin').value = '765432'; document.querySelector('#modalRoot .modal-foot .btn.primary').click(); })()`);
          await wait(1500);
          if (fs.statSync(notaPdf).mtimeMs === mt0 || await run(`!!document.querySelector('#rpPin')`)) throw new Error('cetak ulang dengan PIN Pembatalan gagal');
          // Perintah langsung juga ditolak tanpa PIN: cetak kedua lewat receipt:print, atau cetak ulang tanpa / dengan PIN salah
          const again = await run(`window.posBridge.call('receipt:print', { receipt_no: ${JSON.stringify(done.receipt_no)}, lines: [], total: 0 })`);
          const noPin = await run(`window.posBridge.call('receipt:reprint', { receipt_no: ${JSON.stringify(done.receipt_no)} })`);
          console.log('cetak ulang tanpa PIN:', again.error, '·', noPin.error);
          if (again.ok || !/sudah dicetak/.test(again.error) || noPin.ok || !/PIN Admin \/ PIN Pembatalan salah/.test(noPin.error)) throw new Error('nota bisa dicetak ulang tanpa PIN');
          await wait(300);
          // Detail pesanan: tombol cetak bukti = cetak ulang (kotak PIN), tidak langsung mencetak
          await run(`go('orders')`);
          await wait(1000);
          await run(`document.querySelector('#orBody tr[data-no="${ord2.order_no}"] [data-act=detail]').click()`);
          await wait(800);
          await run(`[...document.querySelectorAll('#modalRoot .modal-foot .btn')].find((b) => b.textContent === 'Cetak Ulang Bukti').click()`);
          await wait(500);
          const listBk = await run(`({ title: (document.querySelector('#modalRoot .modal-head') || {}).innerText || '', pin: !!document.querySelector('#rpPin') })`);
          if (!/Cetak Ulang Bukti Pesanan/.test(listBk.title) || !listBk.pin || fs.existsSync(path.join(out, `${ord2.order_no}.pdf`))) throw new Error(`Cetak Ulang Bukti di daftar Pesanan tidak meminta PIN (${listBk.title})`);
          await run(`document.querySelector('#modalRoot .modal-foot .btn.ghost').click()`);
          await wait(300);
          // Tambah deposit (barang belum diambil): tombol + Deposit → Rp 5.000 → deposit 15.000, sisa 6.000, bukti tercetak, laci terbuka
          const laciDep = fs.readdirSync(out).filter((f) => /^Laci_/.test(f)).length;
          await run(`document.querySelector('#orBody tr[data-no="${ord2.order_no}"] [data-act=deposit]').click()`);
          await wait(800);
          const adForm = await run(`({ title: (document.querySelector('#modalRoot .modal-head') || {}).innerText || '', focus: document.activeElement.id,
            quick: [...document.querySelectorAll('#adQuick [data-v]')].map((b) => b.textContent).join(',') })`);
          await run(`(() => { const a = document.querySelector('#adAmt'); a.value = '20000'; a.dispatchEvent(new Event('input')); a.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
          await wait(500);
          const adOver = { open: await run(`!!document.querySelector('#adAmt')`), deposit: svc.getOrder({ order_no: ord2.order_no }).deposit };
          await run(`(() => { const a = document.querySelector('#adAmt'); a.value = '5000'; a.dispatchEvent(new Event('input')); a.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
          await wait(1500);
          const adDone = svc.getOrder({ order_no: ord2.order_no });
          const adPdf = fs.readdirSync(out).find((f) => f.startsWith(`${ord2.order_no}_Tambah_Deposit_`));
          const adRow = await run(`document.querySelector('#orBody tr[data-no="${ord2.order_no}"]').innerText.replace(/\\s+/g, ' ')`);
          console.log('tambah deposit:', JSON.stringify({ adForm, adOver, deposit: adDone.deposit, remaining: adDone.remaining, adPdf, adRow }));
          if (!/Tambah Deposit/.test(adForm.title) || adForm.focus !== 'adAmt' || !/Lunas/.test(adForm.quick) || !adOver.open || adOver.deposit !== 10000
            || adDone.deposit !== 15000 || adDone.remaining !== 6000 || adDone.deposits.length !== 2 || !adPdf
            || fs.readdirSync(out).filter((f) => /^Laci_/.test(f)).length !== laciDep + 1 || !/Rp 15\.000/.test(adRow) || !/Rp 6\.000/.test(adRow)) {
            throw new Error('tambah deposit pesanan tidak sesuai');
          }
          const adPdfText = await pdfText(path.join(out, adPdf));
          // Angka di PDF nota tidak terbaca pdf2json (font nota); angka sudah diuji di test/orders.test.js
          if (!/TAMBAH DEPOSIT/.test(adPdfText) || !/Deposit lalu/.test(adPdfText) || !/Total deposit/.test(adPdfText)) throw new Error(`bukti tambah deposit tidak sesuai: ${adPdfText.slice(0, 200)}`);
          await shot('13d3-tambah-deposit');
          // Batalkan pesanan kedua: PIN kasir ditolak; PIN Pembatalan menyetujui; deposit (awal + tambahan) dikembalikan dari laci
          await run(`document.querySelector('#orBody tr[data-no="${ord2.order_no}"] [data-act=detail]').click()`);
          await wait(800);
          await run(`[...document.querySelectorAll('#modalRoot .modal-foot .btn')].find((b) => b.textContent === 'Batalkan Pesanan').click()`);
          await wait(500);
          await run(`(() => { const m = document.querySelector('#modalRoot'); m.querySelector('#ocDep').value = 'kembali'; m.querySelector('#ocReason').value = 'Pelanggan tidak jadi';
            m.querySelector('#ocPin').value = '222222'; m.querySelector('.modal-foot .btn.danger').click(); })()`);
          await wait(1600);
          if (svc.getOrder({ order_no: ord2.order_no }).status !== 'baru') throw new Error('PIN kasir seharusnya tidak bisa membatalkan pesanan');
          await shot('13e-batal-pesanan');
          await run(`(() => { const m = document.querySelector('#modalRoot'); m.querySelector('#ocPin').value = '765432'; m.querySelector('.modal-foot .btn.danger').click(); })()`);
          await wait(1500);
          const c2 = svc.getOrder({ order_no: ord2.order_no });
          const oSum = svc.shiftSummary().orders;
          console.log('batal pesanan:', JSON.stringify([c2.status, c2.cancel_deposit, c2.cancel_approved_by]), 'uang pesanan shift:', JSON.stringify(oSum));
          if (c2.status !== 'batal' || c2.cancel_deposit !== 'kembali' || oSum.deposit_in !== 33000 || oSum.deposit_used !== 18000 || oSum.refunded !== 15000) {
            throw new Error('pembatalan pesanan tidak sesuai');
          }
          // Tab daftar pesanan: Dibatalkan / Sudah diambil / Semua / Belum diambil
          const tabRows = async (st) => {
            await run(`document.querySelector('#orTabs [data-st="${st}"]').click()`);
            await wait(700);
            return run(`({ rows: [...document.querySelectorAll('#orBody tr[data-no]')].map((r) => r.dataset.no), active: document.querySelector('#orTabs .active').dataset.st })`);
          };
          const tabs = { batal: await tabRows('batal'), diambil: await tabRows('diambil'), semua: await tabRows('semua'), baru: await tabRows('baru') };
          console.log('tab pesanan:', JSON.stringify(tabs));
          if (!tabs.batal.rows.includes(ord2.order_no) || tabs.batal.rows.includes(ord.order_no) || tabs.batal.active !== 'batal'
            || !tabs.diambil.rows.includes(ord.order_no) || tabs.diambil.rows.includes(ord2.order_no)
            || !tabs.semua.rows.includes(ord.order_no) || !tabs.semua.rows.includes(ord2.order_no)
            || tabs.baru.rows.includes(ord.order_no) || tabs.baru.rows.includes(ord2.order_no) || tabs.baru.active !== 'baru') {
            throw new Error('tab daftar pesanan tidak berfungsi');
          }
          await run(`go('shift')`);
          await wait(1000);
          const shText = await run(`document.querySelector('#shiftContent').innerText`);
          if (!/Deposit pesanan masuk/.test(shText) || !/Uang tunai di laci/.test(shText)) throw new Error('kartu Tutup Shift tidak menampilkan uang pesanan');
          await shot('13f-shift-uang-pesanan');
        }
      }

      // Reset Program (Admin): pengaman dulu, lalu semua data toko terhapus & dicadangkan; kembali ke Buat Akun Admin
      await run(`document.querySelector('#logoutBtn').click()`);
      await wait(1500);
      await login('Pemilik', '111111');
      const reset = (a) => run(`window.posBridge.call('app:reset', ${JSON.stringify(a)})`);
      const rShift = await reset({ confirm: 'RESET', pin: '111111' });
      svc.archiveShift({});
      const rPending = await reset({ confirm: 'RESET', pin: '111111' }); // mother base diatur (alamat uji) & ada data belum terkirim
      svc.mbSaveConfig({ url: '' });
      const rWord = await reset({ confirm: 'hapus', pin: '111111' });
      const rPin = await reset({ confirm: 'RESET', pin: '222222' });
      console.log('reset ditolak:', JSON.stringify([rShift.error, rPending.error, rWord.error, rPin.error]));
      if (rShift.ok || !/Shift masih berjalan/.test(rShift.error) || rPending.ok || !/belum terkirim/.test(rPending.error)
        || rWord.ok || !/Ketik RESET/.test(rWord.error) || rPin.ok || !/PIN Admin salah/.test(rPin.error) || svc.needsSetup()) {
        throw new Error('pengaman Reset Program tidak bekerja');
      }
      await run(`document.querySelector('[data-view=settings]').click()`);
      await wait(700);
      await run(`(() => { document.querySelector('#stReset').scrollIntoView(); document.querySelector('#stReset').click(); })()`);
      await wait(500);
      await shot('12-reset-program');
      await run(`(() => { document.querySelector('#rsConfirm').value = 'RESET'; document.querySelector('#rsPin').value = '111111'; document.querySelector('#modalRoot .modal-foot .btn.danger').click(); })()`);
      await wait(3000);
      const backups = fs.readdirSync(path.join(process.env.POS_DATA_DIR, 'backup')).filter((f) => /^sebelum-reset-\d{14}\.db$/.test(f));
      const repLeft = fs.readdirSync(process.env.POS_REPORTS_DIR).filter((d) => /^Shift_/.test(d));
      const afterSub = await run(`document.querySelector('#lgSub').textContent`);
      const fresh = getServices();
      console.log('setelah reset:', JSON.stringify({ setup: fresh.needsSetup(), barang: fresh.listProducts({}).length, backup: backups.length, laporan: repLeft.length, layar: afterSub }));
      if (!fresh.needsSetup() || fresh.listProducts({}).length || backups.length !== 1 || repLeft.length || !/ADMIN/.test(afterSub)
        || fs.existsSync(path.join(process.env.POS_DATA_DIR, 'drafts.json'))) {
        throw new Error('Reset Program tidak menghapus semua data / tidak membuat cadangan');
      }
      await shot('12b-setelah-reset');
    } catch (e) {
      console.error('SMOKE GAGAL:', e);
      process.exitCode = 1;
    }
    if (errors.length) { console.error('Error konsol renderer:', errors); process.exitCode = 1; }
    console.log('output:', out);
    app.quit();
  });
});
