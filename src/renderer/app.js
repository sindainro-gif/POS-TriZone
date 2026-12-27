'use strict';
/* global window, document */
// Aplikasi POS. Utilitas bersama ($, esc, api, toast, modal, badge zona, tema) ada di common.js yang dimuat lebih dulu.

// ================================================================ Utilitas khusus POS
function bindMoney(input) {
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
    input.value = digits ? Number(digits).toLocaleString('id-ID') : '';
  });
}
const moneyVal = (input) => Number(String(input.value).replace(/\D/g, '')) || 0;
const setMoney = (input, n) => { input.value = n ? Number(n).toLocaleString('id-ID') : ''; };

// Batal dokumen (mutasi / penerimaan): alasan + PIN Admin / PIN Pembatalan. Stok dikembalikan (boleh minus),
// dokumen tetap di riwayat bertanda Dibatalkan. submit(reason, pin) → Promise.
function openDocCancelForm({ title, okLabel, changes, submit, note, reasonLabel = 'Alasan pembatalan' }) {
  modal({
    title,
    wide: true,
    body: `<div class="alert warn" style="margin-bottom:10px">${note || `Dokumen tidak dihapus: tetap ada di riwayat dengan tanda <b>Dibatalkan</b>.
        Stok dikembalikan seperti sebelum dokumen dibuat (boleh menjadi <b>minus</b> bila barangnya sudah terpakai).`}
        Perlu persetujuan <b>PIN Admin</b> atau <b>PIN Pembatalan</b> (kepala toko).</div>
      <div class="tbl-wrap" style="max-height:220px"><table class="tbl"><thead><tr><th>Barang</th><th>Perubahan stok</th></tr></thead><tbody>
        ${changes.map((c) => `<tr><td>${esc(c.name)}</td><td>${c.text}</td></tr>`).join('')}</tbody></table></div>
      <div class="row-2" style="margin-top:12px">
        <div class="field"><label>${esc(reasonLabel)} *</label><input id="dcReason" maxlength="200" placeholder="Contoh: salah input jumlah / salah barang"></div>
        <div class="field"><label>PIN Admin / PIN Pembatalan *</label><input id="dcPin" type="password" inputmode="numeric" maxlength="12" autocomplete="off"></div>
      </div>`,
    actions: [
      { label: 'Batal', kind: 'ghost' },
      {
        label: okLabel,
        kind: 'danger',
        onClick: async ({ close, el, btn }) => {
          btn.disabled = true;
          try {
            await submit($('#dcReason', el).value, $('#dcPin', el).value);
            close();
          } catch (err) {
            btn.disabled = false;
            sound('err');
            toast(err.message, 'err', 7000);
            if (/PIN/.test(err.message)) { $('#dcPin', el).value = ''; $('#dcPin', el).focus(); }
          }
        },
      },
    ],
    onOpen: (el) => {
      $('#dcReason', el).focus();
      $('#dcReason', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#dcPin', el).focus(); } });
      $('#dcPin', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('.modal-foot .btn.danger', el).click(); } });
    },
  });
}
// Keterangan dokumen yang sudah dibatalkan (di Detail)
const cancelInfo = (d) => (d.cancelled_at
  ? `<div class="alert danger" style="margin-bottom:10px"><b>Dibatalkan</b> ${fmtTime(d.cancelled_at)} · ${esc(d.cancel_reason || '-')}
      · disetujui ${esc(d.cancel_approved_by || '-')}${d.cancelled_by ? ` · diminta ${esc(d.cancelled_by)}` : ''}</div>`
  : '');
const cancelledTag = (d) => (d.cancelled_at ? ' <span class="badge bs">Dibatalkan</span>' : '');

// Cetak ulang nota / bukti pesanan: perlu PIN Admin / PIN Pembatalan (kepala toko), tercetak dengan tanda CETAK ULANG.
// what = 'Nota' / 'Bukti pesanan'; submit(pin) → Promise.
function reprintDialog({ title, what, submit, done }) {
  modal({
    title,
    body: `<p class="muted small" style="margin-top:0">${what} ini sudah pernah dicetak. Cetak ulang perlu persetujuan <b>PIN Admin</b> atau
        <b>PIN Pembatalan</b> (kepala toko), dan ${what.toLowerCase()} tercetak dengan tanda <b>CETAK ULANG</b>.</p>
      <div class="field"><label>PIN Admin / PIN Pembatalan *</label><input id="rpPin" type="password" inputmode="numeric" maxlength="12" autocomplete="off"></div>`,
    actions: [
      { label: 'Batal', kind: 'ghost' },
      {
        label: 'Cetak Ulang',
        kind: 'primary',
        onClick: async ({ close, el, btn }) => {
          btn.disabled = true;
          try {
            await submit($('#rpPin', el).value);
            close();
            toast(done, 'ok');
          } catch (err) {
            btn.disabled = false;
            sound('err');
            toast(err.message, 'err', 8000);
            if (/PIN/.test(err.message)) { $('#rpPin', el).value = ''; $('#rpPin', el).focus(); }
          }
        },
      },
    ],
    onOpen: (el) => $('#rpPin', el).addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); $('.modal-foot .btn.primary', el).click(); }
    }),
  });
}

// receipt (opsional) = data nota dari layar transaksi berhasil
const reprintNota = (receipt_no, receipt) => reprintDialog({
  title: `Cetak Ulang Nota ${receipt_no}`,
  what: 'Nota',
  submit: (approver_pin) => api('receipt:reprint', { receipt_no, approver_pin, receipt }),
  done: `Nota ${receipt_no} dicetak ulang.`,
});
const reprintProof = (order_no) => reprintDialog({
  title: `Cetak Ulang Bukti Pesanan ${order_no}`,
  what: 'Bukti pesanan',
  submit: (approver_pin) => api('orders:reprint', { order_no, approver_pin }),
  done: `Bukti pesanan ${order_no} dicetak ulang.`,
});

// Tombol cetak di layar transaksi berhasil / pesanan tersimpan: cetak pertama langsung (mis. cetak otomatis mati /
// printer tadi gagal); setelah tercetak tombolnya hilang (cetak ulang lewat Laporan Shift / menu Pesanan, perlu PIN).
async function printFirstOrPin(print, reprint, okMsg, close, btn) {
  try {
    await print();
    toast(okMsg, 'ok');
    if (btn && btn.isConnected) {
      const foot = btn.parentElement;
      btn.remove();
      const primary = foot.querySelector('.btn.primary');
      if (primary) primary.focus();
    }
  } catch (e) {
    if (/sudah dicetak/.test(e.message)) {
      if (close) close();
      reprint();
      return;
    }
    sound('err');
    toast(e.message, 'err', 8000);
  }
}
// Cetak otomatis gagal setelah jendela transaksi tampil: tambahkan tombol cetak ke jendela itu (bila masih terbuka)
function addPrintButton(m, label, onClick) {
  if (!m || !m.el.isConnected) return;
  const foot = $('.modal-foot', m.el);
  if (!foot || foot.querySelector('[data-print-btn]')) return;
  const b = document.createElement('button');
  b.className = 'btn ghost';
  b.dataset.printBtn = '1';
  b.textContent = label;
  b.addEventListener('click', () => onClick(m.close, b));
  foot.insertBefore(b, foot.firstChild);
}
const printNota = (r, close, btn) => printFirstOrPin(() => api('receipt:print', r), () => reprintNota(r.receipt_no, r), 'Nota dicetak.', close, btn);
const printProofFirst = (order_no, close, btn) => printFirstOrPin(() => api('orders:print', { order_no }), () => reprintProof(order_no), 'Bukti pesanan dicetak.', close, btn);

// Tanggal lokal komputer ini (YYYY-MM-DD), bisa digeser beberapa hari
function ymd(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
// '2026-11-20' → 'Jum, 20 Nov 2026'
function fmtYmd(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  if (!m) return esc(s || '-');
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString('id-ID', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
}

const zoneTag = (z) => `<span class="badge ${ZONE_CLASS[z]}">${esc(state.meta.zones[z] || z)}</span>`;

// Tebalkan bagian teks yang sama dengan kata yang diketik (aman: setiap potongan di-escape)
function highlight(text, q) {
  const tokens = String(q || '').toLowerCase().split(/[^a-z0-9]+/i).filter((t) => t.length >= 2);
  if (!tokens.length) return esc(text);
  const re = new RegExp(`(${tokens.join('|')})`, 'ig'); // token hanya huruf/angka, aman untuk regex
  return String(text ?? '').split(re).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join('');
}

// Komponen pencarian barang (scan barcode / ketik nama) dengan daftar saran
function makePicker(input, { onPick, onEnter, onNotFound, queryOf = (v) => v, limit = 8 }) {
  const box = document.createElement('div');
  box.className = 'picker-list hidden';
  input.after(box);
  let items = [];
  let idx = -1;
  let timer;
  let seq = 0;
  let shownQ = '';

  const hide = () => { box.classList.add('hidden'); idx = -1; };
  const render = () => {
    if (!items.length) { box.innerHTML = '<div class="picker-empty">Barang tidak ditemukan.</div>'; }
    else {
      box.innerHTML = items.map((p, i) => `<div class="picker-item ${i === idx ? 'active' : ''}" data-i="${i}">
        <div><div class="pname">${highlight(p.name, shownQ)}</div><div class="psub mono">${highlight(p.sku, shownQ)} · ${highlight(p.barcode, shownQ)} · ${rp(p.unit_price)}</div></div>
        <div class="zone-badges">${floorBadge(p)}${whBadge(p)}${bsBadge(p)}</div></div>`).join('');
    }
    box.classList.remove('hidden');
  };
  async function load() {
    const q = queryOf(input.value).trim();
    if (q.length < 2) { hide(); return; }
    const my = ++seq;
    const res = await api('products:search', { q, limit }).catch(() => []);
    if (my !== seq) return;
    items = res;
    shownQ = q;
    idx = items.length ? 0 : -1;
    render();
  }
  function pick(p) { hide(); seq++; onPick(p); }

  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 150); });
  input.addEventListener('keydown', async (e) => {
    const open = !box.classList.contains('hidden');
    if (e.key === 'ArrowDown' && open && items.length) { e.preventDefault(); idx = (idx + 1) % items.length; render(); }
    else if (e.key === 'ArrowUp' && open && items.length) { e.preventDefault(); idx = (idx - 1 + items.length) % items.length; render(); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); hide(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(timer);
      const raw = input.value.trim();
      if (!raw) return;
      // Prioritas: kecocokan persis barcode/SKU (hasil scan) — baru kemudian pilihan di daftar
      const q = queryOf(raw).trim();
      const exact = await api('products:findByCode', { code: q }).catch(() => null);
      if (exact) { pick(exact); return; }
      // Daftar yang tampil harus untuk teks yang sama (bukan sisa ketikan sebelumnya)
      if (open && shownQ === q && idx >= 0 && items[idx]) { pick(items[idx]); return; }
      // Nama diketik lalu Enter sebelum daftar saran sempat muncul: cari dulu. Satu hasil = langsung dipilih;
      // beberapa hasil = daftar ditampilkan (pilih dengan panah lalu Enter); tidak ada = "tidak ditemukan".
      // Kasir (onEnter): hanya teks berhuruf, supaya barcode angka yang tidak dikenal / terbaca sebagian tidak memilih barang lain.
      const byName = q.length >= 2 && (!onEnter || /[a-z]/i.test(q));
      if (byName) await load();
      if (input.value.trim() !== raw) return; // kasir sudah mengetik lagi
      if (byName && items.length === 1 && shownQ === q) { pick(items[0]); return; }
      if (byName && items.length > 1 && shownQ === q) return;
      hide();
      if (onEnter) { onEnter(raw); return; }
      sound('err');
      if (onNotFound) onNotFound(q); else toast(`Barang "${raw}" tidak ditemukan.`, 'err');
    }
  });
  box.addEventListener('mousedown', (e) => {
    const row = e.target.closest('[data-i]');
    if (row) { e.preventDefault(); pick(items[Number(row.dataset.i)]); }
  });
  input.addEventListener('blur', () => setTimeout(hide, 120));
  return { hide, open: load };
}

// ================================================================ State & navigasi
const state = {
  view: 'checkout',
  meta: { directions: [], zones: {}, paymentMethods: [] },
  settings: {},
  shift: null,
  connected: true,
  mode: 'standalone', // mode komputer ini: standalone / server / client
  emergency: null, // ringkasan mode darurat (khusus PC kasir)
  user: null, // akun login: { id, name, role }
};

// Menu yang boleh dibuka per peran (Admin: semua)
const ROLE_VIEWS = {
  admin: ['checkout', 'orders', 'transfers', 'returns', 'receiving', 'opname', 'products', 'shopee', 'barcode', 'shift', 'settings'],
  gudang: ['transfers', 'returns', 'receiving', 'opname', 'products', 'shopee', 'barcode', 'orders'], // Pesanan: Gudang hanya melihat
  manukan: ['transfers', 'receiving', 'opname', 'products', 'shopee', 'barcode', 'orders'], // = Gudang tanpa Retur Barang
  kasir: ['checkout', 'orders', 'shift', 'products', 'shopee', 'barcode'], // Cetak Barcode: Kasir hanya mencetak
};
const ROLE_LABEL = { admin: 'Admin', gudang: 'Gudang', manukan: 'Manukan', kasir: 'Kasir' };
const role = () => (state.user ? state.user.role : '');
const canView = (v) => !!state.user && ROLE_VIEWS[role()].includes(v);
const canEditProducts = () => role() === 'admin'; // ubah / hapus barang: hanya Admin
const canImportProducts = () => ['admin', 'gudang', 'manukan'].includes(role()); // Gudang: Import barang
const canEditLabels = () => ['admin', 'gudang', 'manukan'].includes(role()); // Cetak Barcode: Kasir mencetak saja, tanpa ubah desain label
const canManualOpname = () => role() === 'admin'; // Gudang: stok opname hanya lewat template Excel

// PC kasir terputus dari PC gudang tetapi data darurat siap → transaksi masuk antrian lokal
const emergencyMode = () => state.connected === false && !!(state.emergency && state.emergency.ready);

const views = {};

function go(view) {
  if (!views[view] || !canView(view)) return;
  const prev = state.view;
  state.view = view;
  if (prev === 'shopee' && view !== 'shopee') views.shopee.hide();
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  views[view].show();
}

// Kasir: setelah modal ditutup, kursor kembali ke kolom scan
function afterModalClose(prevFocus) {
  if (state.view === 'checkout' && !$('#modalRoot').children.length) views.checkout.focusScan();
  else if (prevFocus && prevFocus.isConnected) prevFocus.focus();
}
modalHooks.afterClose = afterModalClose;

async function refreshShift() {
  state.shift = await api('shift:get');
  const b = $('#shiftBadge');
  if (state.shift) {
    b.className = 'shift-badge on';
    b.innerHTML = `<b>Shift aktif</b> · ${esc(state.shift.cashier_name)}<br><span class="small">Mulai ${fmtTime(state.shift.shift_start)}</span>`;
  } else {
    b.className = 'shift-badge off';
    b.textContent = 'Shift belum dibuka';
  }
  return state.shift;
}

function openShiftForm(container, onDone) {
  container.innerHTML = `
    <h2>Buka Shift Kasir</h2>
    <p class="muted">Shift harus dibuka sebelum melakukan transaksi penjualan.</p>
    <div class="field"><label>Kasir</label><div class="big-input" id="osName" style="padding:10px 12px;text-align:left">${esc(state.user ? state.user.name : '-')}</div></div>
    <button class="btn primary" id="osBtn" style="width:100%">Buka Shift <kbd>Enter</kbd></button>`;
  const btn = $('#osBtn', container);
  const submit = async () => {
    try {
      await api('shift:open', {});
      toast('Shift dibuka. Selamat bekerja!', 'ok');
      await refreshShift();
      onDone();
    } catch (e) { toast(e.message, 'err'); }
  };
  btn.addEventListener('click', submit);
  setTimeout(() => btn.focus(), 30); // Enter pada tombol = buka shift
}

// ================================================================ Suara kasir: bacakan barang yang di-scan
// Pengaturan per komputer (localStorage, sama seperti tema). Memakai suara Windows lewat speechSynthesis (offline);
// suara Bahasa Indonesia (Microsoft Andika) dipakai otomatis bila sudah dipasang di Windows.
const voice = (() => {
  const KEY = 'pos-voice';
  const DEF = { enabled: false, mode: 'name', voiceURI: '', rate: 1, volume: 1 };
  const supported = typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined';
  let cfg = { ...DEF };
  try { cfg = { ...DEF, ...JSON.parse(window.localStorage.getItem(KEY) || '{}') }; } catch (_) { /* pakai bawaan */ }
  const listeners = [];

  function save(patch) {
    cfg = { ...cfg, ...patch };
    try { window.localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (_) { /* penyimpanan tidak tersedia */ }
    listeners.forEach((fn) => fn(cfg));
    return { ...cfg };
  }
  const isIndonesian = (v) => /^id([-_]|$)/i.test(v.lang || '') || /indonesia/i.test(v.name || '');
  // Daftar suara Windows, Bahasa Indonesia paling atas
  function voices() {
    if (!supported) return [];
    return window.speechSynthesis.getVoices().slice()
      .sort((a, b) => Number(isIndonesian(b)) - Number(isIndonesian(a)) || a.name.localeCompare(b.name));
  }
  function pick(c = cfg) {
    const list = voices();
    return (c.voiceURI && list.find((v) => v.voiceURI === c.voiceURI)) || list.find(isIndonesian) || null;
  }
  // "name": nama barang · "name_price": nama + harga (jumlah > 1: "dua belas Air Mineral, empat puluh dua ribu")
  function itemText(p, qty = 1, mode = cfg.mode) {
    const name = String(p.name || p.sku || '').trim();
    if (mode !== 'name_price') return name;
    const price = Number(p.unit_price) || 0;
    return qty > 1 ? `${terbilang(qty)} ${name}, ${terbilang(price * qty)}` : `${name}, ${terbilang(price)}`;
  }
  function speak(text, c = cfg) {
    if (!supported || !text) return false;
    const synth = window.speechSynthesis;
    synth.cancel(); // scan beruntun: barang terbaru yang dibacakan, tidak menumpuk
    const u = new window.SpeechSynthesisUtterance(text);
    const v = pick(c);
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'id-ID';
    u.rate = Number(c.rate) || 1;
    const vol = Number(c.volume);
    u.volume = Number.isFinite(vol) ? Math.min(1, Math.max(0, vol)) : 1;
    synth.speak(u);
    return true;
  }
  const announce = (p, qty) => (cfg.enabled ? speak(itemText(p, qty)) : false);
  // Daftar suara Windows bisa baru tersedia setelah halaman dimuat
  if (supported) window.speechSynthesis.addEventListener('voiceschanged', () => listeners.forEach((fn) => fn(cfg)));
  return {
    get: () => ({ ...cfg }), save, voices, pick, isIndonesian, itemText, speak, announce,
    supported: () => supported, onChange: (fn) => listeners.push(fn),
  };
})();

// ================================================================ 1. KASIR
views.checkout = (() => {
  const cart = []; // {sku, name, barcode, unit_price, qty, floor_stock, warehouse_stock, damaged_stock, min_floor_alert}
  const METHOD = 'Tunai'; // satu-satunya metode pembayaran di kasir
  const BIG_CHANGE = 1000000; // kembalian di atas ini perlu dipastikan kasir
  let busy = false;
  const scan = $('#scanInput');
  const qtyInput = $('#qtyInput');
  const cashInput = $('#cashInput');

  // Kolom Jumlah: isi → Enter → pindah ke kolom barcode; kembali ke 1 setelah barang masuk
  const MAX_QTY = 9999; // lebih dari ini hampir pasti barcode yang ter-scan ke kolom Jumlah
  const resetQty = () => { qtyInput.value = '1'; };
  function readQty() {
    const n = Number(String(qtyInput.value).trim());
    if (Number.isInteger(n) && n >= 1 && n <= MAX_QTY) return n;
    sound('err');
    toast(n > MAX_QTY ? `Jumlah terlalu besar (maksimal ${num(MAX_QTY)}).` : 'Jumlah minimal 1.', 'err');
    qtyInput.focus();
    return 0;
  }
  // Proses isi kolom scan seperti scanner menekan Enter
  const submitScan = () => scan.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  qtyInput.addEventListener('focus', () => qtyInput.select());
  qtyInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = String(qtyInput.value).trim();
    // Barcode ter-scan ke kolom Jumlah (scanner yang mengetik lambat): diproses sebagai scan dengan Jumlah 1
    if (v.length > String(MAX_QTY).length) {
      resetQty();
      scan.value = v;
      scan.focus();
      submitScan();
      return;
    }
    if (!readQty()) return;
    scan.focus();
    scan.select();
  });
  // Enter di kolom scan yang kosong (atau tombol *) → pindah ke Jumlah; Enter di Jumlah → kembali ke scan
  scan.addEventListener('keydown', (e) => {
    if ((e.key === '*' || e.key === 'Enter') && !scan.value.trim()) { e.preventDefault(); qtyInput.focus(); }
  });

  makePicker(scan, {
    limit: 10,
    onPick: (p) => {
      const qty = readQty();
      if (!qty) return;
      scan.value = '';
      if (addToCart(p, qty)) {
        resetQty();
        voice.announce(p, qty); // dibacakan bila suara kasir aktif
      }
    },
    onEnter: (raw) => {
      sound('err');
      showAlert(`Barang dengan kode / nama "<b>${esc(raw)}</b>" tidak ditemukan.`);
      scan.select();
    },
  });

  // ---------------------------------------------------------------- Tombol suara (kanan kolom scan)
  const voiceBtn = $('#voiceBtn');
  function renderVoiceBtn() {
    const on = voice.get().enabled;
    voiceBtn.classList.toggle('on', on);
    voiceBtn.textContent = on ? '🔊 Suara' : '🔇 Suara';
    voiceBtn.title = on ? 'Suara aktif: barang yang di-scan dibacakan (klik untuk mematikan)' : 'Suara mati (klik untuk membacakan barang yang di-scan)';
  }
  voice.onChange(renderVoiceBtn);
  renderVoiceBtn();
  voiceBtn.addEventListener('click', () => {
    const on = !voice.get().enabled;
    voice.save({ enabled: on });
    if (on && !voice.supported()) toast('Suara tidak didukung di komputer ini.', 'err');
    else toast(on ? 'Suara aktif: barang yang di-scan dibacakan.' : 'Suara dimatikan.', 'ok', 2500);
    focusScan();
  });

  const readVoiceForm = (el) => ({
    enabled: $('#vcOn', el).checked, mode: $('#vcMode', el).value, voiceURI: $('#vcVoice', el).value,
    rate: Number($('#vcRate', el).value), volume: Number($('#vcVol', el).value),
  });
  // Contoh untuk Tes Suara: barang teratas di keranjang, atau contoh tetap
  const voiceSample = () => cart[0] || { name: 'Air Mineral 600ml', unit_price: 3500 };

  $('#voiceCfg').addEventListener('click', () => {
    const c = voice.get();
    const list = voice.voices();
    const hasId = list.some(voice.isIndonesian);
    const m = modal({
      title: 'Suara Kasir',
      body: `<label class="check"><input type="checkbox" id="vcOn" ${c.enabled ? 'checked' : ''}> Bacakan barang yang di-scan di kolom kasir</label>
        <div class="row-2">
          <div class="field"><label>Yang dibacakan</label>
            <select id="vcMode"><option value="name">Nama barang</option><option value="name_price">Nama + harga</option></select></div>
          <div class="field"><label>Suara</label>
            <select id="vcVoice"><option value="">Otomatis (Bahasa Indonesia bila ada)</option>
              ${list.map((v) => `<option value="${esc(v.voiceURI)}">${esc(v.name)} (${esc(v.lang)})</option>`).join('')}</select></div>
        </div>
        <div class="row-2">
          <div class="field"><label>Kecepatan <span class="muted" id="vcRateLbl"></span></label><input type="range" id="vcRate" min="0.7" max="1.6" step="0.1" value="${Number(c.rate) || 1}"></div>
          <div class="field"><label>Volume <span class="muted" id="vcVolLbl"></span></label><input type="range" id="vcVol" min="0" max="1" step="0.1" value="${Number.isFinite(Number(c.volume)) ? Number(c.volume) : 1}"></div>
        </div>
        ${!voice.supported() ? '<div class="alert danger">Suara tidak didukung di komputer ini.</div>'
          : hasId ? '' : `<div class="alert warn small">Belum ada suara <b>Bahasa Indonesia</b> di komputer ini, jadi nama barang dibacakan dengan suara bahasa Inggris.
            Pasang lewat <b>Pengaturan Windows → Waktu &amp; bahasa → Ucapan → Tambahkan suara</b>, pilih <b>Bahasa Indonesia (Microsoft Andika)</b>, lalu tutup dan buka lagi aplikasi POS.</div>`}
        <p class="muted small" style="margin-top:10px">Pengaturan suara hanya berlaku di komputer ini.</p>`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        { label: 'Tes Suara', onClick: ({ el }) => { const f = readVoiceForm(el); voice.speak(voice.itemText(voiceSample(), 1, f.mode), f); } },
        {
          label: 'Simpan',
          kind: 'primary',
          onClick: ({ el, close }) => { voice.save(readVoiceForm(el)); toast('Pengaturan suara disimpan.', 'ok', 2500); close(); },
        },
      ],
    });
    const el = m.el;
    $('#vcMode', el).value = c.mode === 'name_price' ? 'name_price' : 'name';
    $('#vcVoice', el).value = list.some((v) => v.voiceURI === c.voiceURI) ? c.voiceURI : '';
    const labels = () => {
      $('#vcRateLbl', el).textContent = `${Number($('#vcRate', el).value).toFixed(1)}×`;
      $('#vcVolLbl', el).textContent = `${Math.round(Number($('#vcVol', el).value) * 100)}%`;
    };
    ['#vcRate', '#vcVol'].forEach((s) => $(s, el).addEventListener('input', labels));
    labels();
  });

  function showAlert(html, kind = 'danger') {
    const a = $('#stockAlert');
    a.className = `alert ${kind}`;
    a.innerHTML = html;
    a.classList.remove('hidden');
  }
  const hideAlert = () => $('#stockAlert').classList.add('hidden');

  const shortMsg = (p) => `<b>${esc(p.name)}</b>: Display toko tidak cukup. Tersedia <b>${num(p.floor_stock)}</b> di toko, <b>${num(p.warehouse_stock)}</b> di gudang utama, dan <b>${num(p.damaged_stock)}</b> di gudang BS.`;

  // Barang sudah dibawa pelanggan ke kasir: display toko kurang hanya peringatan, tetap boleh dijual.
  // Display toko jadi 0/minus dan barangnya muncul merah paling atas di "Saran Restock Rak Toko" gudang.
  const oversellMsg = (p, qty) => `${emergencyMode() ? '<b>MODE DARURAT:</b> ' : ''}<b>${esc(p.name)}</b>: display toko ${emergencyMode() ? 'terakhir diketahui ' : ''}<b>${num(p.floor_stock)}</b>, di keranjang <b>${num(qty)}</b>.
    Tetap dijual — gudang akan melihatnya (merah) di <b>Saran Restock Rak Toko</b>.`;

  function addToCart(p, qty) {
    if (!qty || qty < 1) { toast('Jumlah minimal 1.', 'err'); return false; }
    const line = cart.find((l) => l.sku === p.sku);
    const want = (line ? line.qty : 0) + qty;
    if (want > p.floor_stock) showAlert(oversellMsg(p, want), 'warn');
    else hideAlert();
    if (line) { Object.assign(line, p, { qty: want }); cart.splice(cart.indexOf(line), 1); cart.unshift(line); }
    else cart.unshift({ ...p, qty });
    sound('ok');
    render(p.sku);
    return true;
  }

  function setQty(sku, qty) {
    const line = cart.find((l) => l.sku === sku);
    if (!line) return;
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
      if (qty > MAX_QTY) { sound('err'); toast(`Jumlah terlalu besar (maksimal ${num(MAX_QTY)}).`, 'err'); }
      render();
      return;
    }
    if (qty > line.floor_stock) showAlert(oversellMsg(line, qty), 'warn');
    else hideAlert();
    line.qty = qty;
    render();
  }

  const total = () => cart.reduce((s, l) => s + l.unit_price * l.qty, 0);

  function render(flashSku) {
    const body = $('#cartBody');
    body.innerHTML = cart.map((l, i) => `<tr data-sku="${esc(l.sku)}" class="${l.sku === flashSku ? 'flash' : ''}">
      <td class="muted">${cart.length - i}</td>
      <td><div class="pname">${esc(l.name)}</div><div class="psub mono">${esc(l.barcode)} · display toko ${num(l.floor_stock)}</div></td>
      <td class="r">${rp(l.unit_price)}</td>
      <td class="c"><div class="qty-ctl"><button data-act="dec">−</button><input data-act="qty" type="number" min="1" value="${l.qty}"><button data-act="inc">+</button></div></td>
      <td class="r"><b>${rp(l.unit_price * l.qty)}</b></td>
      <td class="c"><button class="icon-btn" data-act="del" title="Hapus">✕</button></td></tr>`).join('');
    $('#cartEmpty').classList.toggle('hidden', cart.length > 0);
    const t = total();
    $('#coTotal').textContent = rp(t);
    // Jumlah barang (biji) & jenis barang (barang yang sama sudah digabung jadi satu baris keranjang)
    $('#coQty').textContent = num(cart.reduce((s, l) => s + l.qty, 0));
    $('#coKinds').textContent = num(cart.length);
    renderQuickCash(t);
    updateChange();
  }

  $('#cartBody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const sku = btn.closest('tr').dataset.sku;
    const line = cart.find((l) => l.sku === sku);
    if (btn.dataset.act === 'inc') setQty(sku, line.qty + 1);
    if (btn.dataset.act === 'dec') { if (line.qty > 1) setQty(sku, line.qty - 1); }
    if (btn.dataset.act === 'del') { cart.splice(cart.indexOf(line), 1); hideAlert(); render(); focusScan(); }
  });
  $('#cartBody').addEventListener('change', (e) => {
    if (e.target.dataset.act !== 'qty') return;
    setQty(e.target.closest('tr').dataset.sku, Number(e.target.value));
    focusScan();
  });
  $('#cartBody').addEventListener('keydown', (e) => {
    if (e.target.dataset.act === 'qty' && e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
  });

  // F12 = fokus Uang Diterima; F12 lagi saat sudah di kolom uang = Uang Pas.
  function focusCash() {
    if (!state.shift || $('#modalRoot').children.length) return;
    if (document.activeElement === cashInput && total() > 0) {
      setMoney(cashInput, total());
      updateChange();
      cashInput.select();
      return;
    }
    cashInput.focus();
    cashInput.select();
  }

  function renderQuickCash(t) {
    const opts = [];
    if (t > 0) opts.push(['Uang Pas', t]);
    for (const d of [5000, 10000, 20000, 50000, 100000]) {
      const v = Math.ceil(t / d) * d;
      if (v > t && !opts.some((o) => o[1] === v)) opts.push([rp(v), v]);
    }
    if (t === 0) opts.push([rp(50000), 50000], [rp(100000), 100000]);
    $('#quickCash').innerHTML = opts.slice(0, 4).map(([l, v]) => `<button data-v="${v}">${l}</button>`).join('');
  }
  $('#quickCash').addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    setMoney(cashInput, Number(b.dataset.v));
    updateChange();
  });

  bindMoney(cashInput);
  cashInput.addEventListener('input', updateChange);
  cashInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pay(); } });

  function updateChange() {
    const t = total();
    const el = $('#coChange');
    const c = moneyVal(cashInput);
    const diff = c - t;
    el.textContent = c ? (diff < 0 ? `Kurang ${rp(-diff)}` : rp(diff)) : rp(0);
    el.classList.toggle('neg', c > 0 && diff < 0);
    const ok = cart.length > 0 && !!state.shift && (state.connected !== false || emergencyMode()) && c >= t;
    $('#payBtn').disabled = !ok || busy;
    // Pesanan disimpan di PC Server: tidak bisa dibuat saat MODE DARURAT
    $('#orderBtn').disabled = busy || !cart.length || !state.shift || state.connected === false;
  }

  async function pay() {
    if (busy || !cart.length) return;
    if (moneyVal(cashInput) < total()) {
      sound('err');
      toast('Uang diterima kurang dari total belanja.', 'err');
      cashInput.focus();
      return;
    }
    // Kembalian tidak wajar (mis. barcode ter-scan ke kolom Uang Diterima): minta kasir memastikan dulu
    const cash = moneyVal(cashInput);
    if (cash - total() > BIG_CHANGE) {
      busy = true; // F9 / Enter berulang selama dialog terbuka tidak membuka dialog kedua
      const asked = confirmDialog('Periksa Uang Diterima', `Uang diterima <b>${rp(cash)}</b> untuk total belanja <b>${rp(total())}</b>,
        kembalian <b>${rp(cash - total())}</b>. Sudah benar?`, { okLabel: 'Ya, Bayar' });
      $('#modalRoot .modal-foot .btn.ghost')?.focus(); // Enter = Batal (aman bila tidak sengaja)
      const ok = await asked;
      busy = false;
      if (!ok) { cashInput.focus(); cashInput.select(); return; }
    }
    busy = true;
    updateChange();
    try {
      const res = await api('sales:checkout', {
        items: cart.map((l) => ({ sku: l.sku, qty: l.qty })),
        payment_method: METHOD,
        cash_received: moneyVal(cashInput),
      });
      cart.length = 0;
      resetQty();
      cashInput.value = '';
      hideAlert();
      render();
      const shown = showReceipt(res);
      if (state.settings.auto_print !== '0') printReceipt(res, shown);
      if (res.short && res.short.length) {
        toast(`${res.short.length} barang display tokonya habis (${res.short.map((s) => `${s.name}: ${s.floor_stock}`).join(', ')}) — sudah masuk Saran Restock gudang.`, 'warn', 9000);
      }
      if (res.offline) refreshConnection();
    } catch (e) {
      sound('err');
      showAlert(esc(e.message));
      await refreshCartStock();
    } finally {
      busy = false;
      updateChange();
    }
  }

  async function refreshCartStock() {
    for (const l of cart) {
      const p = await api('products:get', { sku: l.sku }).catch(() => null);
      if (p) Object.assign(l, p, { qty: l.qty });
    }
    render();
  }

  // Cetak ke printer nota tanpa dialog; transaksi tetap sah walau printer bermasalah.
  // Gagal (printer mati / kertas habis) → tombol "Cetak Nota" muncul di jendela transaksi berhasil.
  async function printReceipt(r, m) {
    try {
      await api('receipt:print', r);
    } catch (e) {
      sound('err');
      toast(e.message, 'err', 8000);
      addPrintButton(m, 'Cetak Nota', (close, btn) => printNota(r, close, btn));
    }
  }

  // Tombol cetak hanya bila cetak otomatis mati; nota yang sudah tercetak otomatis dicetak ulang lewat Laporan Shift (PIN)
  function showReceipt(r) {
    sound('ok');
    return modal({
      title: r.offline ? `MODE DARURAT — Transaksi Disimpan — ${r.receipt_no}` : `Transaksi Berhasil — ${r.receipt_no}`,
      body: `${r.offline ? `<div class="alert warn" style="margin-bottom:10px"><b>MODE DARURAT.</b> Transaksi tersimpan di komputer ini dan dikirim otomatis ke PC Server saat koneksi kembali.${(r.warnings || []).length ? `<br>Perlu dicek: ${r.warnings.map(esc).join(' ')}` : ''}</div>` : ''}
        <div class="alert ok" style="text-align:center">
          <div class="muted small">Kembalian</div><div style="font-size:34px;font-weight:800">${rp(r.change)}</div>
          <div class="small">${esc(r.payment_method)} · Total ${rp(r.total)}${r.payment_method === 'Tunai' ? ` · Diterima ${rp(r.cash_received)}` : ''}</div></div>
        <table class="receipt-lines">${r.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="r muted">${num(l.qty)} × ${rp(l.unit_price)}</td><td class="r">${rp(l.line_total)}</td></tr>`).join('')}</table>`,
      actions: [
        ...(state.settings.auto_print === '0' ? [{ label: 'Cetak Nota', kind: 'ghost', onClick: ({ close, btn }) => printNota(r, close, btn) }] : []),
        { label: 'Transaksi Baru <kbd>Enter</kbd>', kind: 'primary', onClick: ({ close }) => close() },
      ],
      onOpen: (el) => el.classList.add('scan-through'), // scan barang berikutnya = Transaksi Baru + barang masuk
    });
  }

  function clearCart() {
    if (!cart.length) return;
    confirmDialog('Kosongkan Keranjang', `Hapus ${cart.length} baris barang dari keranjang?`, { okLabel: 'Kosongkan', danger: true }).then((ok) => {
      if (!ok) return;
      cart.length = 0;
      resetQty();
      cashInput.value = '';
      hideAlert();
      render();
    });
  }

  $('#payBtn').addEventListener('click', pay);
  $('#clearBtn').addEventListener('click', clearCart);

  // ---- Draft penjualan: tahan keranjang, layani pelanggan lain, lanjutkan nanti.
  // Disimpan di komputer ini; stok tidak dipesan, harga & stok dicek ulang saat dilanjutkan.
  async function refreshDrafts() {
    const n = (await api('drafts:list').catch(() => [])).length;
    $('#draftListBtn').innerHTML = `Daftar Draft${n ? ` <span class="draft-count">${n}</span>` : ''}`;
    return n;
  }
  const emptyCart = () => { cart.length = 0; resetQty(); cashInput.value = ''; hideAlert(); render(); };
  const cartItems = () => cart.map((l) => ({ sku: l.sku, name: l.name, qty: l.qty, unit_price: l.unit_price }));

  function holdCart() {
    if (!cart.length) { sound('err'); toast('Keranjang masih kosong.', 'err'); return; }
    modal({
      title: 'Tahan Transaksi (Draft)',
      body: `<p class="muted small" style="margin-top:0">Keranjang disimpan di komputer ini supaya bisa melayani pelanggan lain dulu. Stok belum dikurangi sampai dibayar.</p>
        <div class="field"><label>Nama pelanggan / catatan <span class="muted">(opsional)</span></label><input id="drLabel" maxlength="40" placeholder="Contoh: Bu Ani, kaos merah"></div>`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: 'Simpan Draft',
          kind: 'primary',
          onClick: async ({ close }) => {
            try {
              const d = await api('drafts:save', { label: $('#drLabel').value, items: cartItems() });
              emptyCart();
              close();
              toast(`Draft "${d.label}" disimpan. Silakan layani pelanggan berikutnya.`, 'ok');
              refreshDrafts();
            } catch (e) { toast(e.message, 'err'); }
          },
        },
      ],
      onOpen: (el) => $('#drLabel', el).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); $('.modal-foot .btn.primary', el).click(); }
      }),
    });
  }

  async function resumeDraft(id) {
    if (cart.length) {
      if (!(await confirmDialog('Lanjutkan Draft', 'Keranjang sekarang masih berisi barang. Tahan keranjang ini sebagai draft dulu, lalu lanjutkan draft yang dipilih?', { okLabel: 'Tahan & Lanjutkan' }))) return;
      await api('drafts:save', { label: 'Ditahan otomatis', items: cartItems() });
      emptyCart();
    }
    const d = await api('drafts:take', { id });
    const notes = [];
    for (const it of d.items) {
      const p = await api('products:get', { sku: it.sku }).catch(() => null);
      if (!p) { notes.push(`<b>${esc(it.name)}</b>: barang tidak ditemukan, dilewati.`); continue; }
      if (p.unit_price !== it.unit_price) notes.push(`<b>${esc(p.name)}</b>: harga berubah ${rp(it.unit_price)} → ${rp(p.unit_price)}.`);
      if (p.floor_stock < it.qty) notes.push(`${shortMsg(p)} Di draft ${num(it.qty)}.`);
      const line = cart.find((l) => l.sku === p.sku);
      if (line) line.qty += it.qty;
      else cart.push({ ...p, qty: it.qty });
    }
    render();
    if (notes.length) showAlert(`Draft "${esc(d.label)}" — periksa sebelum bayar:<br>${notes.join('<br>')}`, 'warn');
    else hideAlert();
    toast(`Draft "${d.label}" dilanjutkan.`, 'ok');
    refreshDrafts();
    focusScan();
  }

  async function openDrafts() {
    let list;
    try { list = await api('drafts:list'); } catch (e) { toast(e.message, 'err'); return; }
    if (!list.length) { toast('Belum ada draft penjualan.'); return; }
    const m = modal({
      title: `Draft Penjualan (${list.length})`,
      wide: true,
      body: `<p class="muted small" style="margin-top:0">Tersimpan di komputer ini. Stok belum dikurangi; harga &amp; stok dicek ulang saat dilanjutkan.</p>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Waktu</th><th>Pelanggan / Catatan</th><th class="r">Biji</th><th class="r">Total</th><th>Kasir</th><th></th></tr></thead><tbody>
        ${list.map((d) => `<tr data-id="${esc(d.id)}"><td class="muted">${fmtTime(d.created_at)}</td>
          <td><b>${esc(d.label)}</b><div class="psub">${esc(d.items.map((i) => `${i.qty}× ${i.name}`).join(', '))}</div></td>
          <td class="r">${num(d.qty)}</td><td class="r"><b>${rp(d.total)}</b></td><td>${esc(d.cashier)}</td>
          <td><div class="btn-row"><button class="btn sm primary" data-resume>Lanjutkan</button><button class="btn sm danger" data-del>Hapus</button></div></td></tr>`).join('')}
        </tbody></table></div>`,
      actions: [{ label: 'Tutup', kind: 'ghost' }],
    });
    m.el.addEventListener('click', async (e) => {
      const row = e.target.closest('[data-id]');
      if (!row) return;
      const d = list.find((x) => x.id === row.dataset.id);
      if (e.target.closest('[data-resume]')) {
        m.close();
        try { await resumeDraft(d.id); } catch (err) { toast(err.message, 'err', 6000); refreshDrafts(); }
      } else if (e.target.closest('[data-del]')) {
        if (!(await confirmDialog('Hapus Draft', `Hapus draft <b>${esc(d.label)}</b> (${rp(d.total)})?`, { okLabel: 'Hapus', danger: true }))) return;
        try { await api('drafts:delete', { id: d.id }); m.close(); toast('Draft dihapus.', 'ok'); refreshDrafts(); } catch (err) { toast(err.message, 'err'); }
      }
    });
  }

  $('#draftHoldBtn').addEventListener('click', holdCart);
  $('#draftListBtn').addEventListener('click', openDrafts);

  // ---- Pesanan: barang dipesan / belum dibawa pelanggan. Stok belum dipotong sampai diambil;
  // deposit masuk laci shift ini (bukan omset), omset dihitung penuh saat barang diambil.
  function makeOrder() {
    if (busy) return;
    if (!cart.length) { sound('err'); toast('Keranjang masih kosong.', 'err'); return; }
    if (!state.shift) { sound('err'); toast('Shift belum dibuka.', 'err'); return; }
    if (state.connected === false) { sound('err'); toast('Pesanan tidak bisa dibuat saat terputus dari PC Server.', 'err'); return; }
    const t = total();
    const qty = cart.reduce((s, l) => s + l.qty, 0);
    const half = Math.ceil(t / 2 / 1000) * 1000;
    const quick = [['Tanpa', 0]];
    if (half > 0 && half < t) quick.push(['50%', half]);
    for (const v of [50000, 100000]) if (v < t && !quick.some((q) => q[1] === v)) quick.push([rp(v), v]);
    quick.push(['Lunas', t]);
    modal({
      title: 'Jadikan Pesanan',
      wide: true,
      body: `<p class="muted small" style="margin-top:0">Barang dipesan / belum dibawa pelanggan. Stok <b>belum dipotong</b> sampai barang diambil.
          Deposit masuk laci shift ini dan <b>bukan omset</b>; omset dihitung penuh saat barang diambil.</p>
        <table class="receipt-lines">${cart.map((l) => `<tr><td>${esc(l.name)}</td><td class="r muted">${num(l.qty)} × ${rp(l.unit_price)}</td><td class="r">${rp(l.unit_price * l.qty)}</td></tr>`).join('')}</table>
        <div class="kv total-line"><span>Total pesanan · ${num(qty)} Biji</span><span>${rp(t)}</span></div>
        <div class="row-2">
          <div class="field"><label>Nama pelanggan *</label><input id="odName" maxlength="80" autocomplete="off"></div>
          <div class="field"><label>No. HP</label><input id="odPhone" maxlength="30" inputmode="tel" autocomplete="off" placeholder="Contoh: 0812…"></div>
        </div>
        <div class="row-2">
          <div class="field"><label>Tanggal barang diambil *</label><input id="odDate" type="date" min="${ymd()}" value="${ymd(1)}"></div>
          <div class="field"><label>Uang deposit</label><input id="odDep" class="money" inputmode="numeric" autocomplete="off" placeholder="0">
            <div class="quick-cash" id="odQuick">${quick.map(([l, v]) => `<button data-v="${v}">${l}</button>`).join('')}</div></div>
        </div>
        <div class="field"><label>Catatan <span class="muted">(opsional)</span></label><input id="odNotes" maxlength="200" placeholder="Contoh: warna merah, ukuran L"></div>
        <div class="change-row"><span>Sisa bayar saat diambil</span><strong id="odRest">${rp(t)}</strong></div>`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: 'Simpan Pesanan',
          kind: 'primary',
          onClick: async ({ close, el, btn }) => {
            const name = $('#odName', el).value.trim();
            if (!name) { sound('err'); toast('Nama pelanggan wajib diisi.', 'err'); $('#odName', el).focus(); return; }
            const date = $('#odDate', el).value;
            if (!date || date < ymd()) { sound('err'); toast('Tanggal ambil tidak boleh kosong atau sebelum hari ini.', 'err'); $('#odDate', el).focus(); return; }
            const dep = moneyVal($('#odDep', el));
            if (dep > t) { sound('err'); toast('Deposit tidak boleh melebihi total pesanan.', 'err'); $('#odDep', el).focus(); return; }
            btn.disabled = true;
            busy = true;
            updateChange();
            try {
              const o = await api('orders:create', {
                items: cart.map((l) => ({ sku: l.sku, qty: l.qty })),
                customer_name: name, customer_phone: $('#odPhone', el).value, pickup_date: date, deposit: dep, notes: $('#odNotes', el).value,
              });
              emptyCart();
              close();
              showOrderSaved(o);
              if (o.print_error) { sound('err'); toast(o.print_error, 'err', 8000); }
              refreshOrderBadge();
            } catch (e) {
              btn.disabled = false;
              sound('err');
              toast(e.message, 'err', 7000);
            } finally {
              busy = false;
              updateChange();
            }
          },
        },
      ],
      onOpen: (el) => {
        const dep = $('#odDep', el);
        const rest = () => {
          const v = moneyVal(dep);
          const out = $('#odRest', el);
          out.textContent = v > t ? `Deposit lebih ${rp(v - t)}` : rp(t - v);
          out.classList.toggle('neg', v > t);
        };
        bindMoney(dep);
        dep.addEventListener('input', rest);
        $('#odQuick', el).addEventListener('click', (e) => {
          const b = e.target.closest('[data-v]');
          if (!b) return;
          setMoney(dep, Number(b.dataset.v));
          rest();
          dep.focus();
        });
        // Enter = pindah ke kolom berikutnya; Enter di kolom terakhir = simpan
        const order = ['#odName', '#odPhone', '#odDate', '#odDep', '#odNotes'].map((s) => $(s, el));
        order.forEach((f, i) => f.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          if (order[i + 1]) order[i + 1].focus();
          else $('.modal-foot .btn.primary', el).click();
        }));
        order[0].focus();
      },
    });
  }

  function showOrderSaved(o) {
    sound('ok');
    // Bukti sudah tercetak otomatis → tanpa tombol cetak (cetak ulang lewat menu Pesanan, perlu PIN)
    const needPrint = state.settings.auto_print === '0' || !!o.print_error;
    modal({
      title: `Pesanan Tersimpan — ${o.order_no}`,
      body: `<div class="alert ok or-big"><div class="muted small">No. Pesanan</div><div class="no mono">${esc(o.order_no)}</div>
          <div class="small">${esc(o.customer_name)} · diambil ${fmtYmd(o.pickup_date)}</div></div>
        <div class="kv"><span>Total pesanan</span><b>${rp(o.total)}</b></div>
        <div class="kv"><span>Deposit diterima</span><b>${rp(o.deposit)}</b></div>
        <div class="kv total-line"><span>Sisa bayar saat diambil</span><span>${rp(o.remaining)}</span></div>
        <p class="muted small">Stok belum dipotong. Pesanan bisa dilihat di menu <b>Pesanan Pelanggan</b>.</p>`,
      actions: [
        ...(needPrint ? [{ label: 'Cetak Bukti', kind: 'ghost', onClick: ({ close, btn }) => printProofFirst(o.order_no, close, btn) }] : []),
        { label: 'Transaksi Baru <kbd>Enter</kbd>', kind: 'primary' },
      ],
      onOpen: (el) => el.classList.add('scan-through'),
    });
  }

  $('#orderBtn').addEventListener('click', makeOrder);

  // ---- Buka laci kasir tanpa transaksi (lewat printer nota komputer ini). Bebas, tidak dicatat.
  // Tekan berulang dalam 1 detik diabaikan (mencegah perintah dobel ke printer).
  let drawerAt = 0;
  async function openDrawer() {
    if (Date.now() - drawerAt < 1000) return;
    drawerAt = Date.now();
    try {
      await api('drawer:open');
      toast('Laci dibuka.', 'ok', 1500);
    } catch (e) {
      sound('err');
      toast(e.message, 'err', 7000);
    } finally {
      focusScan();
    }
  }
  $('#drawerBtn').addEventListener('click', openDrawer);

  function focusScan() {
    if (state.view === 'checkout' && state.shift && !$('#modalRoot').children.length) scan.focus();
  }

  // ---- Hasil scan yang jatuh di luar kolom scan tetap masuk keranjang.
  // Scanner = "keyboard" yang mengetik sangat cepat lalu Enter. Tanpa ini, scan pertama setelah Bayar hilang
  // (hanya menutup jendela Transaksi Berhasil), dan barcode yang masuk ke kolom Jumlah / Uang Diterima jadi angka.
  //  - Kursor di tombol / area kosong / jendela Transaksi Berhasil: ketikan langsung dipindah ke kolom scan.
  //  - Kursor di kolom angka (Jumlah, Uang Diterima, jumlah di keranjang): bila ≥ SCAN_MIN karakter datang
  //    beruntun < SCAN_GAP_MS (jauh lebih cepat dari tangan manusia), isi kolom dikembalikan dan barcode pindah ke kolom scan.
  const SCAN_GAP_MS = 50;
  const SCAN_MIN = 4;
  let burst = null; // { el, before, chars, last }
  const isNumberField = (el) => el === qtyInput || el === cashInput || !!(el && el.matches && el.matches('#cartBody [data-act=qty]'));
  const isTypingField = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  function toScan(chars) {
    scan.focus();
    scan.value = chars;
    scan.dispatchEvent(new Event('input'));
  }
  window.addEventListener('keydown', (e) => {
    if (state.view !== 'checkout' || !state.shift || !canView('checkout')) return;
    if (/^(Shift|CapsLock)$/.test(e.key)) return; // huruf besar dari scanner
    if (e.key.length !== 1 || e.ctrlKey || e.altKey || e.metaKey || e.repeat || e.isComposing) { burst = null; return; }
    const el = document.activeElement;
    if (el === scan) { burst = null; return; }
    const open = $('#modalRoot .modal-back');
    if (open && !open.classList.contains('scan-through')) { burst = null; return; } // dialog lain (PIN, konfirmasi): biarkan
    if (open || !isTypingField(el)) {
      if (e.key === ' ') return; // Spasi = tekan tombol yang sedang terpilih
      e.preventDefault();
      e.stopPropagation();
      if (open) open.querySelector('.modal-foot .btn.primary').click(); // = Transaksi Baru
      toScan(e.key);
      return;
    }
    if (!isNumberField(el)) { burst = null; return; }
    if (!burst || burst.el !== el || e.timeStamp - burst.last > SCAN_GAP_MS) burst = { el, before: el.value, chars: '' };
    burst.chars += e.key;
    burst.last = e.timeStamp;
    if (burst.chars.length < SCAN_MIN) return;
    e.preventDefault();
    e.stopPropagation();
    el.value = burst.before; // kembalikan isi kolom sebelum scan
    el.dispatchEvent(new Event('input'));
    const chars = burst.chars;
    burst = null;
    toScan(chars);
  }, true);

  // Kolom scan selalu kembali fokus bila kasir mengklik area kosong
  $('#view-checkout').addEventListener('mouseup', (e) => {
    if (!e.target.closest('input, select, textarea, button, .picker-list')) setTimeout(focusScan, 0);
  });

  function renderShiftInfo() {
    const s = state.shift;
    $('#coShiftInfo').innerHTML = s ? `<span>Kasir: <b>${esc(s.cashier_name)}</b></span><span>Mulai ${fmtTime(s.shift_start)}</span>` : '';
    $('#coNoShift').classList.toggle('hidden', !!s);
    if (!s) openShiftForm($('#coNoShiftCard'), () => show());
  }

  function show() {
    updateChange();
    renderShiftInfo();
    render();
    refreshDrafts();
    setTimeout(focusScan, 30);
  }

  let wasOffline = false;
  let lastPending = 0;
  function connectionChanged() {
    const offline = state.connected === false;
    const em = state.emergency;
    const banner = $('#emergencyBanner');
    document.body.classList.toggle('emergency', emergencyMode());
    if (emergencyMode()) {
      banner.innerHTML = `<span class="big">⚠ MODE DARURAT</span>PC Server tidak terhubung. Transaksi tetap bisa dibayar: disimpan di komputer ini
        (nomor struk <b>OFF-…</b>), nota tetap tercetak, dan dikirim otomatis ke PC Server saat koneksi kembali. Stok yang tampil = stok terakhir yang diketahui.
        ${em.pending ? `<br>Antrian: <b>${num(em.pending)} transaksi</b> (${rp(em.pending_total)}) belum terkirim.` : ''}`;
      banner.classList.remove('hidden');
      if (!wasOffline) hideAlert();
    } else {
      banner.classList.add('hidden');
      if (offline) {
        const why = !em ? '' : !em.products ? 'Mode darurat belum siap: data barang belum pernah diunduh dari PC Server. '
          : 'Mode darurat tidak bisa dipakai karena shift belum dibuka saat terakhir terhubung. ';
        showAlert(`<b>Terputus dari PC Server.</b> ${why}Transaksi tidak bisa diproses sampai koneksi kembali. Periksa PC Server (menyala &amp; aplikasi terbuka) dan kabel/WiFi.`);
      } else if (wasOffline) { hideAlert(); toast('Terhubung kembali ke PC Server.', 'ok'); if (!state.shift && state.user) refreshShift().then(() => state.view === 'checkout' && show()); }
    }
    const pending = em ? em.pending : 0;
    if (!offline && lastPending > 0 && pending === 0) {
      toast(`${num(lastPending)} transaksi darurat terkirim ke PC Server.`, 'ok', 6000);
      const checks = em.last_sync && em.last_sync.checks ? em.last_sync.checks.length : 0;
      if (checks) toast(`${num(checks)} transaksi darurat perlu dicek stoknya — lihat Laporan Shift.`, 'warn', 12000);
    }
    lastPending = pending;
    wasOffline = offline;
    updateChange();
  }

  return {
    show, focusScan, focusCash, pay, clearCart, connectionChanged, openDrawer,
    hasItems: () => cart.length > 0,
  };
})();

// ================================================================ 2. MUTASI
views.transfers = (() => {
  let picked = null; // barang hasil scan yang menunggu Jumlah
  const items = []; // {product, qty, unit: 'Biji' | 'Coly'} — satu form = satu arah + satu alasan
  const qty = $('#trQty');
  const unit = $('#trUnit');
  // Coly = satuan masuk barang (Dus / Karton) dengan isi pack_ratio Biji. Bawaan Biji, kembali ke Biji tiap barang masuk list.
  const ratioOf = (p) => Math.max(1, Number(p && p.pack_ratio) || 1);
  const pieces = (i) => (i.unit === 'Coly' ? i.qty * ratioOf(i.product) : i.qty);
  function setUnit(u) {
    unit.value = u === 'Coly' ? 'Coly' : 'Biji';
    unit.closest('.unit-field').classList.toggle('coly', unit.value === 'Coly');
  }
  const colyLabel = (p) => { unit.querySelector('option[value="Coly"]').textContent = p ? `Coly (isi ${num(ratioOf(p))})` : 'Coly'; };
  unit.addEventListener('change', () => setUnit(unit.value));
  const dir = $('#trDirection');
  const picker = $('#trPicker');
  const HINT = $('#trPicked').innerHTML;
  const ZONE_COL = { floor: 'floor_stock', warehouse: 'warehouse_stock', damaged: 'damaged_stock', shopee: 'shopee_stock' };

  // Kursor default di Barang. Scan → Jumlah; Enter di Jumlah → barang masuk list, kembali ke Barang
  qty.addEventListener('focus', () => qty.select());
  function commitQty() {
    const n = Number(qty.value);
    if (!Number.isInteger(n) || n < 1) { sound('err'); toast('Jumlah minimal 1.', 'err'); qty.focus(); return; }
    if (picked) add(picked, n, unit.value);
    picker.focus();
    picker.select();
  }
  qty.addEventListener('keydown', (e) => {
    // C = Coly, B = Biji tanpa melepas tangan dari keyboard / scanner
    if (e.key === 'c' || e.key === 'C') { e.preventDefault(); setUnit('Coly'); return; }
    if (e.key === 'b' || e.key === 'B') { e.preventDefault(); setUnit('Biji'); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    commitQty();
  });
  unit.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commitQty(); } });
  picker.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !picker.value.trim()) { e.preventDefault(); qty.focus(); }
  });

  makePicker(picker, {
    onPick: (p) => {
      picked = p;
      picker.value = p.name; // nama barang terpilih tetap terlihat di kolom Barang sampai masuk list
      colyLabel(p);
      $('#trPicked').innerHTML = `Dipilih: <b>${esc(p.name)}</b> · ${esc(p.sku)} · 1 Coly = ${num(ratioOf(p))} Biji — isi Jumlah lalu Enter`;
      qty.focus();
    },
  });

  function add(p, n, u = 'Biji') {
    const same = items.find((i) => i.product.sku === p.sku && i.unit === u);
    if (same) same.qty += n;
    else items.push({ product: p, qty: n, unit: u });
    picked = null;
    picker.value = '';
    qty.value = 1;
    setUnit('Biji');
    colyLabel(null);
    $('#trPicked').innerHTML = HINT;
    render();
  }
  // Nama di kolom Barang diubah / diketik ulang → pilihan sebelumnya batal (harus pilih barang lagi)
  picker.addEventListener('input', () => {
    if (!picked || picker.value === picked.name) return;
    picked = null;
    colyLabel(null);
    $('#trPicked').innerHTML = HINT;
  });

  const zoneStock = (p) => { const col = ZONE_COL[dir.value.split('>')[0]]; return col ? p[col] : null; };

  // Barang sama bisa ada di dua baris (Biji & Coly): stok asal dibandingkan dengan totalnya
  const needOf = (sku) => items.filter((x) => x.product.sku === sku).reduce((s, x) => s + pieces(x), 0);
  // Mutasi Display Toko / Gudang Utama → Gudang BS boleh membuat stok asal minus (tanda dari server)
  const mayShort = () => state.meta.directions.some((d) => `${d.from}>${d.to}` === dir.value && d.allow_short);

  function render() {
    $('#trItems').innerHTML = items.length ? items.map((i, idx) => {
      const avail = zoneStock(i.product);
      const need = needOf(i.product.sku);
      const short = avail !== null && avail < need;
      return `<tr data-i="${idx}">
        <td class="r muted">${idx + 1}</td><td class="mono">${esc(i.product.sku)}</td><td>${esc(i.product.name)}</td>
        <td class="r"><input type="number" min="1" value="${i.qty}" data-act="qty" style="width:80px;text-align:right"></td>
        <td>${i.unit === 'Coly' ? `<b>Coly</b> <span class="muted small">(isi ${num(ratioOf(i.product))}) = ${num(pieces(i))} Biji</span>` : 'Biji'}</td>
        <td class="r ${short ? 'diff-neg' : 'muted'}">${avail === null ? '-' : `${num(avail)}${short ? (mayShort() ? ` → jadi ${num(avail - need)}` : ' — KURANG') : ''}`}</td>
        <td class="c"><button class="icon-btn" data-act="del">✕</button></td></tr>`;
    }).join('')
      : '<tr><td colspan="7" class="empty-row">Belum ada barang. Scan barang, isi Jumlah, lalu Enter.</td></tr>';
    $('#trTotal').textContent = `${items.length} baris · ${num(items.reduce((s, i) => s + pieces(i), 0))} Biji`;
  }
  dir.addEventListener('change', render);
  $('#trItems').addEventListener('click', (e) => {
    if (e.target.dataset.act === 'del') { items.splice(Number(e.target.closest('tr').dataset.i), 1); render(); picker.focus(); }
  });
  $('#trItems').addEventListener('change', (e) => {
    if (e.target.dataset.act !== 'qty') return;
    const q = Number(e.target.value);
    if (Number.isInteger(q) && q >= 1) items[Number(e.target.closest('tr').dataset.i)].qty = q;
    render();
  });
  $('#trItems').addEventListener('keydown', (e) => {
    if (e.target.dataset.act === 'qty' && e.key === 'Enter') { e.preventDefault(); e.target.blur(); picker.focus(); }
  });

  function reset() {
    items.length = 0;
    picked = null;
    picker.value = '';
    qty.value = 1;
    setUnit('Biji');
    colyLabel(null);
    $('#trReason').value = '';
    $('#trPicked').innerHTML = HINT;
    render();
    picker.focus();
  }
  $('#trReset').addEventListener('click', async () => {
    if (items.length && !(await confirmDialog('Batalkan Mutasi', 'Semua barang di list akan dihapus dari form.', { okLabel: 'Ya, Batalkan', danger: true }))) return;
    reset();
  });

  const REASONS = ['Pecah terinjak', 'Retur konsumen', 'Kardus basah', 'Cacat pabrik saat unboxing', 'Kedaluwarsa', 'Kemasan penyok', 'Restock harian'];
  $('#trReasonChips').innerHTML = REASONS.map((r) => `<span class="chip">${esc(r)}</span>`).join('');
  $('#trReasonChips').addEventListener('click', (e) => { if (e.target.classList.contains('chip')) $('#trReason').value = e.target.textContent; });

  $('#trSubmit').addEventListener('click', async () => {
    if (!items.length) { toast('Tambahkan minimal satu barang ke list.', 'err'); picker.focus(); return; }
    const [from_zone, to_zone] = dir.value.split('>');
    const total = items.reduce((s, i) => s + pieces(i), 0);
    const short = !mayShort() ? [] : [...new Map(items.map((i) => [i.product.sku, i.product])).values()].filter((p) => zoneStock(p) < needOf(p.sku));
    const shortHtml = short.length ? `<div class="alert warn" style="margin-top:10px"><b>Stok ${esc(state.meta.zones[from_zone])} akan menjadi minus untuk ${num(short.length)} barang</b> (tetap bisa disimpan):<br>${short.map((p) => `${esc(p.name)}: stok ${num(zoneStock(p))}, dipindah ${num(needOf(p.sku))}`).join('<br>')}</div>` : '';
    const ok = await confirmDialog('Simpan Mutasi', `Simpan mutasi <b>${esc(state.meta.zones[from_zone])} → ${esc(state.meta.zones[to_zone])}</b> berisi ${items.length} baris (${num(total)} Biji)? Stok akan langsung berpindah.${shortHtml}`, { okLabel: 'Simpan' });
    if (!ok) return;
    try {
      const d = await api('transfers:create', { from_zone, to_zone, reason: $('#trReason').value, items: items.map((i) => (i.unit === 'Coly'
        ? { sku: i.product.sku, qty: pieces(i), pack_type: 'Coly', pack_qty: i.qty } // qty dalam Biji; coly sebagai keterangan
        : { sku: i.product.sku, qty: i.qty })) });
      toast(`Mutasi ${d.doc_no} tersimpan: ${num(d.line_count)} baris, ${num(d.total_qty)} Biji.`, 'ok');
      reset();
      loadLow();
      loadHistory();
    } catch (e) { toast(e.message, 'err', 6000); }
  });

  async function loadLow() {
    const rows = await api('stock:low', { limit: 60 });
    // Display toko habis/minus (mis. kasir menjual melebihi stok): merah & paling atas (urutan dari server)
    $('#trLowList').innerHTML = rows.length ? rows.map((p) => {
      const out = !!p.sold_out; // habis/minus karena terjual di kasir (bukan barang yang belum pernah dipajang)
      return `<div class="low-item ${out ? 'out' : ''}">
        <div><div class="pname">${out ? `<span class="out-tag">${p.floor_stock < 0 ? `MINUS ${num(p.floor_stock)}` : 'HABIS'}</span>` : ''}${esc(p.name)}</div>
        <div class="psub">Display Toko ${num(p.floor_stock)} / min ${num(p.min_floor_alert)} · Gudang ${num(p.warehouse_stock)} · BS ${num(p.damaged_stock)}${out ? ' · <b>Kosong di sistem / terjual melebihi stok — segera isi rak</b>' : ''}</div></div>
        ${p.warehouse_stock > 0 ? `<button class="btn sm" data-sku="${esc(p.sku)}">Isi Rak</button>` : '<span class="badge bs">Gudang kosong</span>'}</div>`;
    }).join('')
      : '<div class="muted">Semua display toko di atas batas minimum. 👍</div>';
    refreshOutBadge(rows);
    $('#trLowList').onclick = (e) => {
      const b = e.target.closest('[data-sku]');
      if (!b) return;
      const p = rows.find((r) => r.sku === b.dataset.sku);
      if (items.length && dir.value !== 'warehouse>floor') { toast('Form berisi arah mutasi lain — simpan atau batalkan dulu.', 'err'); return; }
      dir.value = 'warehouse>floor';
      add(p, Math.max(1, Math.min(p.warehouse_stock, p.min_floor_alert * 2 - p.floor_stock)));
      picker.focus();
    };
  }

  let searchTimer;
  $('#trSearch').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadHistory, 200); });

  async function loadHistory() {
    const rows = await api('transfers:list', { q: $('#trSearch').value, limit: 300 });
    $('#trHistory').innerHTML = rows.length ? rows.map((d) => `<tr class="${d.cancelled_at ? 'cancelled' : ''}">
        <td class="muted">${fmtTime(d.created_at)}</td><td class="mono"><b>${esc(d.doc_no)}</b>${cancelledTag(d)}</td>
        <td>${zoneTag(d.from_zone)}</td><td class="arrow">→</td><td>${zoneTag(d.to_zone)}</td>
        <td class="r">${num(d.line_count)}</td><td class="r"><b>${num(d.total_qty)}</b></td><td>${esc(d.reason || '-')}</td>
        <td><button class="btn sm ghost" data-id="${d.id}">Detail</button></td></tr>`).join('')
      : '<tr><td colspan="9" class="empty-row">Belum ada riwayat mutasi.</td></tr>';
  }
  $('#trHistory').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-id]');
    if (!b) return;
    const d = await api('transfers:get', { id: Number(b.dataset.id) });
    modal({
      title: `Mutasi ${d.doc_no}`,
      wide: true,
      body: `${cancelInfo(d)}<div class="kv"><span>Tanggal</span><b>${fmtTime(d.created_at)}</b></div>
        <div class="kv"><span>Arah</span><b>${zoneTag(d.from_zone)} → ${zoneTag(d.to_zone)}</b></div>
        <div class="kv"><span>Alasan</span><b>${esc(d.reason || '-')}</b></div>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th class="r">No</th><th>Kode Item</th><th>Keterangan</th><th class="r">Jumlah</th><th>Satuan</th></tr></thead><tbody>
        ${d.items.map((i, idx) => `<tr><td class="r muted">${idx + 1}</td><td class="mono">${esc(i.sku)}</td><td>${esc(i.name || i.sku)}</td><td class="r"><b>${num(i.pack_type === 'Coly' ? i.pack_qty : i.qty)}</b></td>
          <td>${i.pack_type === 'Coly' ? `Coly <span class="muted">(isi ${num(i.qty / i.pack_qty)}) = ${num(i.qty)} Biji</span>` : 'Biji'}</td></tr>`).join('')}
        </tbody></table></div>
        ${!d.cancelled_at && d.cancel_block ? `<p class="muted small">${esc(d.cancel_block)}</p>` : ''}`,
      actions: [
        ...(!d.cancel_block ? [{ label: 'Batalkan Mutasi', kind: 'danger', onClick: ({ close }) => { close(); cancelDoc(d); } }] : []),
        { label: 'Tutup', kind: 'primary' },
      ],
    });
  });

  // Batal mutasi: zona asal kembali bertambah, zona tujuan berkurang (zona luar seperti Supplier tidak punya stok)
  const STOCK_ZONES = ['floor', 'warehouse', 'damaged', 'shopee'];
  function cancelDoc(d) {
    const zn = (z) => esc(state.meta.zones[z] || z);
    const changes = d.items.map((i) => ({
      name: i.name || i.sku,
      text: [STOCK_ZONES.includes(d.from_zone) ? `${zn(d.from_zone)} <b class="diff-pos">+${num(i.qty)}</b>` : '',
        STOCK_ZONES.includes(d.to_zone) ? `${zn(d.to_zone)} <b class="diff-neg">−${num(i.qty)}</b>` : ''].filter(Boolean).join(' · ') || '-',
    }));
    openDocCancelForm({
      title: `Batalkan Mutasi ${d.doc_no}`,
      okLabel: 'Batalkan Mutasi',
      changes,
      submit: async (reason, approver_pin) => {
        await api('transfers:cancel', { id: d.id, reason, approver_pin });
        toast(`Mutasi ${d.doc_no} dibatalkan, stok dikembalikan.`, 'ok', 6000);
        loadHistory();
        loadLow();
      },
    });
  }

  let inited = false;
  function show() {
    if (!inited) {
      dir.innerHTML = state.meta.directions.map((d) => `<option value="${d.from}>${d.to}">${esc(d.label)}</option>`).join('');
      inited = true;
    }
    // Perbarui stok barang di list (bisa berubah karena penjualan / penerimaan)
    Promise.all(items.map((i) => api('products:get', { sku: i.product.sku }).then((p) => { if (p) i.product = p; }))).then(render);
    render();
    loadLow();
    loadHistory();
    setTimeout(() => picker.focus(), 30);
  }
  return { show };
})();

// ================================================================ 2b. RETUR BARANG (ke supplier)
// Menu sendiri, dipisah dari Mutasi. Tersimpan sebagai dokumen RB-... ke zona Supplier (kantor membacanya sebagai
// retur toko). Detail & hapus (PIN Admin / PIN Pembatalan) memakai perintah dokumen mutasi.
// Ubah retur (belum dikirim, PIN): form yang sama dalam mode ubah → retur lama diganti dokumen RB baru.
views.returns = (() => {
  let picked = null;
  let editing = null; // retur yang sedang diubah (data transfers:get) atau null = retur baru
  const items = []; // {product, qty, unit: 'Biji' | 'Coly'}
  const from = $('#rtFrom');
  const picker = $('#rtPicker');
  const qty = $('#rtQty');
  const unit = $('#rtUnit');
  const HINT = $('#rtPicked').innerHTML;
  const ZONE_COL = { warehouse: 'warehouse_stock', damaged: 'damaged_stock' };
  const FROM_LABEL = { damaged: 'Gudang BS (rusak / cacat)', warehouse: 'Gudang Utama (salah kirim / kelebihan)' };
  const ratioOf = (p) => Math.max(1, Number(p && p.pack_ratio) || 1);
  const pieces = (i) => (i.unit === 'Coly' ? i.qty * ratioOf(i.product) : i.qty);
  function setUnit(u) {
    unit.value = u === 'Coly' ? 'Coly' : 'Biji';
    unit.closest('.unit-field').classList.toggle('coly', unit.value === 'Coly');
  }
  const colyLabel = (p) => { unit.querySelector('option[value="Coly"]').textContent = p ? `Coly (isi ${num(ratioOf(p))})` : 'Coly'; };
  unit.addEventListener('change', () => setUnit(unit.value));

  // Alur sama dengan Mutasi: scan → Jumlah → Enter = masuk list, kembali ke Barang
  qty.addEventListener('focus', () => qty.select());
  function commitQty() {
    const n = Number(qty.value);
    if (!Number.isInteger(n) || n < 1) { sound('err'); toast('Jumlah minimal 1.', 'err'); qty.focus(); return; }
    if (picked) add(picked, n, unit.value);
    picker.focus();
    picker.select();
  }
  qty.addEventListener('keydown', (e) => {
    if (e.key === 'c' || e.key === 'C') { e.preventDefault(); setUnit('Coly'); return; }
    if (e.key === 'b' || e.key === 'B') { e.preventDefault(); setUnit('Biji'); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    commitQty();
  });
  unit.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commitQty(); } });
  picker.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !picker.value.trim()) { e.preventDefault(); qty.focus(); }
  });
  makePicker(picker, {
    onPick: (p) => {
      picked = p;
      picker.value = p.name; // nama barang terpilih tetap terlihat sampai masuk list
      colyLabel(p);
      $('#rtPicked').innerHTML = `Dipilih: <b>${esc(p.name)}</b> · ${esc(p.sku)} · 1 Coly = ${num(ratioOf(p))} Biji — isi Jumlah lalu Enter`;
      qty.focus();
    },
  });
  picker.addEventListener('input', () => {
    if (!picked || picker.value === picked.name) return;
    picked = null;
    colyLabel(null);
    $('#rtPicked').innerHTML = HINT;
  });

  function add(p, n, u = 'Biji') {
    const same = items.find((i) => i.product.sku === p.sku && i.unit === u);
    if (same) same.qty += n;
    else items.push({ product: p, qty: n, unit: u });
    picked = null;
    picker.value = '';
    qty.value = 1;
    setUnit('Biji');
    colyLabel(null);
    $('#rtPicked').innerHTML = HINT;
    render();
  }

  function render() {
    const col = ZONE_COL[from.value];
    $('#rtItems').innerHTML = items.length ? items.map((i, idx) => {
      const avail = col ? availOf(i.product) : null;
      const need = items.filter((x) => x.product.sku === i.product.sku).reduce((s, x) => s + pieces(x), 0);
      const short = avail !== null && avail < need;
      return `<tr data-i="${idx}">
        <td class="r muted">${idx + 1}</td><td class="mono">${esc(i.product.sku)}</td><td>${esc(i.product.name)}</td>
        <td class="r"><input type="number" min="1" value="${i.qty}" data-act="qty" style="width:80px;text-align:right"></td>
        <td>${i.unit === 'Coly' ? `<b>Coly</b> <span class="muted small">(isi ${num(ratioOf(i.product))}) = ${num(pieces(i))} Biji</span>` : 'Biji'}</td>
        <td class="r ${short ? 'diff-neg' : 'muted'}">${avail === null ? '-' : `${num(avail)}${short ? ' — KURANG' : ''}`}</td>
        <td class="c"><button class="icon-btn" data-act="del">✕</button></td></tr>`;
    }).join('')
      : '<tr><td colspan="7" class="empty-row">Belum ada barang. Scan barang, isi Jumlah, lalu Enter.</td></tr>';
    $('#rtTotal').textContent = `${items.length} baris · ${num(items.reduce((s, i) => s + pieces(i), 0))} Biji`;
    const short = shortList();
    const note = $('#rtShortNote');
    note.classList.toggle('hidden', !short.length);
    note.innerHTML = short.length ? `<b>${num(short.length)} barang stok ${esc(state.meta.zones[from.value])}-nya tidak cukup</b> — retur tetap bisa disimpan:
      stoknya menjadi minus dan barangnya dicatat di <b>Catatan Barang Stok Tidak Cukup</b>.` : '';
  }
  // Barang di form yang stok asalnya tidak cukup (barang sama di baris Biji & Coly dijumlahkan)
  function shortList() {
    const col = ZONE_COL[from.value];
    const out = new Map();
    for (const i of items) {
      const o = out.get(i.product.sku) || { name: i.product.name, stock: col ? availOf(i.product) : 0, qty: 0 };
      o.qty += pieces(i);
      out.set(i.product.sku, o);
    }
    return [...out.values()].filter((o) => o.stock < o.qty);
  }
  // Stok asal yang tersedia. Mode ubah: jumlah retur lama dari zona yang sama ikut dihitung (dikembalikan dulu saat disimpan).
  function availOf(p) {
    const col = ZONE_COL[from.value];
    const back = editing && editing.from_zone === from.value
      ? editing.items.filter((x) => x.sku === p.sku).reduce((s, x) => s + (Number(x.qty) || 0), 0) : 0;
    return (Number(p[col]) || 0) + back;
  }
  from.addEventListener('change', render);
  $('#rtItems').addEventListener('click', (e) => {
    if (e.target.dataset.act === 'del') { items.splice(Number(e.target.closest('tr').dataset.i), 1); render(); picker.focus(); }
  });
  $('#rtItems').addEventListener('change', (e) => {
    if (e.target.dataset.act !== 'qty') return;
    const q = Number(e.target.value);
    if (Number.isInteger(q) && q >= 1) items[Number(e.target.closest('tr').dataset.i)].qty = q;
    render();
  });
  $('#rtItems').addEventListener('keydown', (e) => {
    if (e.target.dataset.act === 'qty' && e.key === 'Enter') { e.preventDefault(); e.target.blur(); picker.focus(); }
  });

  function reset() {
    items.length = 0;
    picked = null;
    picker.value = '';
    qty.value = 1;
    setUnit('Biji');
    colyLabel(null);
    $('#rtRef').value = '';
    $('#rtReason').value = '';
    if (editing) $('#rtSupplier').value = '';
    setEditing(null);
    $('#rtPicked').innerHTML = HINT;
    render();
    picker.focus();
  }
  $('#rtReset').addEventListener('click', async () => {
    if (editing) {
      if (await confirmDialog('Batal Ubah', `Batal mengubah retur <b>${esc(editing.doc_no)}</b>? Retur tetap seperti semula.`, { okLabel: 'Ya, Batal Ubah' })) reset();
      return;
    }
    if (items.length && !(await confirmDialog('Batalkan Retur', 'Semua barang di list akan dihapus dari form.', { okLabel: 'Ya, Batalkan', danger: true }))) return;
    reset();
  });

  // Mode ubah: judul, keterangan & tombol form berganti
  function setEditing(d) {
    editing = d;
    $('#rtFormTitle').textContent = d ? `Ubah Retur ${d.doc_no}` : 'Dokumen Retur Baru';
    $('#rtSubmit').textContent = d ? 'Simpan Perubahan' : 'Simpan Retur';
    $('#rtReset').textContent = d ? 'Batal Ubah' : 'Batal';
    const note = $('#rtEditNote');
    note.classList.toggle('hidden', !d);
    note.innerHTML = d ? `Mengubah retur <b>${esc(d.doc_no)}</b>${d.supplier_name ? ` (${esc(d.supplier_name)})` : ''} — barang belum dikirim.
      Saat disimpan, retur lama diganti <b>dokumen retur baru (nomor baru)</b> dan perlu persetujuan <b>PIN Admin</b> atau <b>PIN Pembatalan</b>.` : '';
  }
  // Ubah retur (belum dikirim): isi retur dimuat ke form
  async function startEdit(d) {
    if (items.length && (!editing || editing.id !== d.id)
      && !(await confirmDialog('Ubah Retur', `Barang yang sudah ada di form akan diganti isi retur <b>${esc(d.doc_no)}</b>.`, { okLabel: 'Lanjut Ubah' }))) return;
    try {
      const prods = await Promise.all(d.items.map((i) => api('products:get', { sku: i.sku })));
      const miss = d.items.filter((_, k) => !prods[k]);
      if (miss.length) { sound('err'); toast(`Barang ${miss.map((i) => i.name || i.sku).join(', ')} sudah tidak ada di daftar barang, retur ini tidak bisa diubah.`, 'err', 8000); return; }
      reset();
      d.items.forEach((i, k) => {
        const p = prods[k];
        const coly = i.pack_type === 'Coly' && Number(i.pack_qty) > 0 && Number(i.pack_qty) * ratioOf(p) === Number(i.qty);
        items.push({ product: p, qty: coly ? Number(i.pack_qty) : Number(i.qty), unit: coly ? 'Coly' : 'Biji' });
      });
      if (![...from.options].some((o) => o.value === d.from_zone)) from.insertAdjacentHTML('beforeend', `<option value="${esc(d.from_zone)}">${esc(FROM_LABEL[d.from_zone] || state.meta.zones[d.from_zone] || d.from_zone)}</option>`);
      from.value = d.from_zone;
      $('#rtSupplier').value = d.supplier_name || '';
      $('#rtRef').value = d.ref_no || '';
      $('#rtReason').value = d.reason || '';
      setEditing(d);
      render();
      $('#rtFormTitle').scrollIntoView({ block: 'start' });
      picker.focus();
      toast(`Retur ${d.doc_no} dimuat ke form. Ubah isinya lalu tekan Simpan Perubahan.`, 'ok', 5000);
    } catch (e) { sound('err'); toast(e.message, 'err', 7000); }
  }

  const REASONS = ['Cacat pabrik', 'Rusak / pecah', 'Kedaluwarsa', 'Salah kirim', 'Kelebihan kirim', 'Kemasan rusak'];
  $('#rtReasonChips').innerHTML = REASONS.map((r) => `<span class="chip">${esc(r)}</span>`).join('');
  $('#rtReasonChips').addEventListener('click', (e) => { if (e.target.classList.contains('chip')) $('#rtReason').value = e.target.textContent; });

  $('#rtSubmit').addEventListener('click', async () => {
    if (!items.length) { toast('Tambahkan minimal satu barang ke list.', 'err'); picker.focus(); return; }
    const total = items.reduce((s, i) => s + pieces(i), 0);
    const supplier = $('#rtSupplier').value.trim();
    const zone = esc(state.meta.zones[from.value]);
    const short = shortList();
    const shortHtml = short.length ? `<div class="alert warn" style="margin-top:10px"><b>Stok ${zone} tidak cukup untuk ${num(short.length)} barang</b> — tetap diretur,
        stoknya menjadi minus dan dicatat:<br>${short.map((s) => `${esc(s.name)}: stok ${num(s.stock)}, diretur ${num(s.qty)}`).join('<br>')}</div>` : '';
    const payload = {
      from_zone: from.value, supplier_name: supplier, ref_no: $('#rtRef').value, reason: $('#rtReason').value,
      items: items.map((i) => (i.unit === 'Coly'
        ? { sku: i.product.sku, qty: pieces(i), pack_type: 'Coly', pack_qty: i.qty } // qty dalam Biji; coly sebagai keterangan
        : { sku: i.product.sku, qty: i.qty })),
    };
    const summary = `Retur dari <b>${zone}</b>${supplier ? ` ke <b>${esc(supplier)}</b>` : ' ke supplier'} berisi ${items.length} baris (${num(total)} Biji).`;
    if (editing) { saveEdit(editing, payload, summary, shortHtml); return; }
    const ok = await confirmDialog('Simpan Retur', `Simpan retur dari <b>${zone}</b>${supplier ? ` ke <b>${esc(supplier)}</b>` : ' ke supplier'}
      berisi ${items.length} baris (${num(total)} Biji)? Stok ${zone} akan langsung berkurang.${shortHtml}`, { okLabel: short.length ? 'Tetap Simpan' : 'Simpan' });
    if (!ok) return;
    try {
      const d = await api('returns:create', payload);
      toast(`Retur ${d.doc_no} tersimpan: ${num(d.line_count)} baris, ${num(d.total_qty)} Biji.`, 'ok');
      await afterSave(d, `Retur <b>${esc(d.doc_no)}</b> tersimpan. Unduh PDF Surat Retur untuk dicetak dan diserahkan ke supplier?`);
    } catch (e) { toast(e.message, 'err', 6000); }
  });
  async function afterSave(d, pdfAsk) {
    if (d.short && d.short.length) toast(`${num(d.short.length)} barang stoknya tidak cukup — dicatat di Catatan Barang Stok Tidak Cukup.`, 'warn', 7000);
    reset();
    loadHistory();
    loadSuppliers();
    loadShorts();
    if (await confirmDialog('Unduh PDF Surat Retur', pdfAsk, { okLabel: 'Unduh PDF' })) await downloadPdf(d.id);
    picker.focus();
  }
  // Simpan perubahan retur: perlu PIN Admin / PIN Pembatalan. Retur lama diganti dokumen RB baru.
  function saveEdit(d, payload, summary, shortHtml) {
    modal({
      title: `Simpan Perubahan Retur ${d.doc_no}`,
      body: `<p style="margin-top:0">${summary}</p>
        <p class="muted small">Retur <b>${esc(d.doc_no)}</b> ditandai <b>diubah</b> dan diganti dokumen retur baru (nomor baru). Stok disesuaikan dengan isi yang baru.
          Perlu persetujuan <b>PIN Admin</b> atau <b>PIN Pembatalan</b> (kepala toko / pemegang PIN).</p>${shortHtml}
        <div class="field" style="margin-top:10px"><label>PIN Admin / PIN Pembatalan *</label><input id="rtePin" type="password" inputmode="numeric" maxlength="12" autocomplete="off"></div>`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: 'Simpan Perubahan',
          kind: 'primary',
          onClick: async ({ close, el, btn }) => {
            btn.disabled = true;
            let r;
            try {
              r = await api('returns:edit', { ...payload, id: d.id, approver_pin: $('#rtePin', el).value });
            } catch (err) {
              btn.disabled = false;
              sound('err');
              toast(err.message, 'err', 7000);
              if (/PIN/.test(err.message)) { $('#rtePin', el).value = ''; $('#rtePin', el).focus(); }
              return;
            }
            close();
            toast(`Retur ${d.doc_no} diubah menjadi ${r.doc_no}${r.approved_by ? ` (disetujui ${r.approved_by})` : ''}.`, 'ok', 7000);
            await afterSave(r, `Retur ${esc(d.doc_no)} diubah menjadi <b>${esc(r.doc_no)}</b> (nomor baru). Unduh PDF Surat Retur yang baru untuk dicetak?`);
          },
        },
      ],
      onOpen: (el) => {
        $('#rtePin', el).focus();
        $('#rtePin', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('.modal-foot .btn.primary', el).click(); } });
      },
    });
  }

  let searchTimer;
  $('#rtSearch').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadHistory, 200); });

  async function loadHistory() {
    const kirim = $('#rtKirim').value;
    const [rows, diToko] = await Promise.all([
      api('returns:list', { q: $('#rtSearch').value, kirim, limit: 300 }),
      api('returns:list', { kirim: 'toko', limit: 2000 }),
    ]);
    histRows = rows;
    $('#rtTokoCount').textContent = diToko.length ? `${num(diToko.length)} retur barangnya masih di toko (belum dikirim)` : 'Semua retur sudah dikirim';
    $('#rtHistory').innerHTML = rows.length ? rows.map((d) => `<tr class="${d.cancelled_at ? 'cancelled' : ''}">
        <td class="muted">${fmtTime(d.created_at)}</td><td class="mono"><b>${esc(d.doc_no)}</b>${returTag(d)}${d.short_count ? ` <span class="badge bs" title="Stok asal tidak cukup saat retur">Stok kurang ${num(d.short_count)}</span>` : ''}${d.ref_no ? `<div class="psub">Tag karung ${esc(d.ref_no)}</div>` : ''}${d.replaces_doc ? `<div class="psub">Pengganti ${esc(d.replaces_doc)}</div>` : ''}</td>
        <td>${esc(d.supplier_name || '-')}</td><td>${zoneTag(d.from_zone)}</td>
        <td class="r">${num(d.line_count)}</td><td class="r"><b>${num(d.total_qty)}</b></td><td>${esc(d.reason || '-')}</td>
        <td>${shipCell(d)}</td>
        <td><div class="btn-row"><button class="btn sm ghost" data-pdf="${d.id}" title="Unduh PDF Surat Retur untuk dicetak">PDF</button><button class="btn sm ghost" data-id="${d.id}">Detail</button></div></td></tr>`).join('')
      : `<tr><td colspan="9" class="empty-row">${kirim === 'toko' ? 'Tidak ada retur yang barangnya masih di toko.' : kirim === 'dikirim' ? 'Belum ada retur yang ditandai dikirim.' : 'Belum ada retur barang.'}</td></tr>`;
  }
  let histRows = [];
  // Retur yang tidak berlaku: "Diubah → RB-…" (diganti retur baru) atau "Dihapus"
  const changedTo = (d) => (/^Diubah menjadi (\S+)/.exec(d.cancel_reason || '') || [])[1] || '';
  const returTag = (d) => (!d.cancelled_at ? '' : changedTo(d) ? ` <span class="badge bs">Diubah → ${esc(changedTo(d))}</span>` : ' <span class="badge bs">Dihapus</span>');
  const returCancelInfo = (d) => (!d.cancelled_at ? ''
    : `<div class="alert danger" style="margin-bottom:10px"><b>${changedTo(d) ? 'Diubah' : 'Dihapus'}</b> ${fmtTime(d.cancelled_at)} · ${esc(d.cancel_reason || '-')}
        · disetujui ${esc(d.cancel_approved_by || '-')}${d.cancelled_by ? ` · oleh ${esc(d.cancelled_by)}` : ''}</div>`);
  // Status kirim (centang per dokumen): ☐ Masih di toko / ☑ Dikirim + waktu & nama. Retur batal tanpa centang.
  function shipCell(d) {
    if (d.cancelled_at) return '<span class="muted">-</span>';
    return d.shipped_at
      ? `<label class="check ship-check"><input type="checkbox" data-ship="${d.id}" checked> <span><b>Dikirim</b><div class="psub">${fmtTime(d.shipped_at)}${d.shipped_by ? ` · ${esc(d.shipped_by)}` : ''}</div></span></label>`
      : `<label class="check ship-check"><input type="checkbox" data-ship="${d.id}"> <span class="diff-neg">Masih di toko</span></label>`;
  }
  // Centang / batal centang (dengan konfirmasi)
  async function setShipped(d, shipped) {
    if (!shipped) { unshipWithPin(d); return false; }
    const ok = await confirmDialog('Tandai Sudah Dikirim',
      `Tandai retur <b>${esc(d.doc_no)}</b>${d.supplier_name ? ` (${esc(d.supplier_name)})` : ''} — ${num(d.total_qty)} Biji — <b>sudah dimuat ke truk / dikembalikan ke gudang</b>?
       <br><span class="muted small">Membatalkan tanda ini nanti perlu PIN Admin / PIN Pembatalan.</span>`, { okLabel: 'Ya, Sudah Dikirim' });
    if (ok) {
      try {
        await api('returns:ship', { id: d.id, shipped: true });
        toast(`Retur ${d.doc_no} ditandai sudah dikirim.`, 'ok', 5000);
      } catch (e) { sound('err'); toast(e.message, 'err', 7000); }
    }
    loadHistory();
    return ok;
  }
  // Batal centang dikirim: perlu PIN Admin / PIN Pembatalan (kepala toko / pemegang PIN)
  function unshipWithPin(d) {
    modal({
      title: `Batalkan Tanda Dikirim ${d.doc_no}`,
      body: `<p class="muted small" style="margin-top:0">Retur ini sudah ditandai <b>dimuat / dikirim</b>${d.shipped_at ? ` (${fmtTime(d.shipped_at)}${d.shipped_by ? ` · ${esc(d.shipped_by)}` : ''})` : ''}.
          Membatalkan tanda perlu persetujuan <b>PIN Admin</b> atau <b>PIN Pembatalan</b> (kepala toko / pemegang PIN). Retur akan kembali tercatat <b>masih di toko</b>.</p>
        <div class="field"><label>PIN Admin / PIN Pembatalan *</label><input id="shipPin" type="password" inputmode="numeric" maxlength="12" autocomplete="off"></div>`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: 'Batalkan Tanda',
          kind: 'danger',
          onClick: async ({ close, el, btn }) => {
            btn.disabled = true;
            try {
              const r = await api('returns:ship', { id: d.id, shipped: false, approver_pin: $('#shipPin', el).value });
              close();
              toast(`Tanda dikirim retur ${d.doc_no} dibatalkan${r && r.approved_by ? ` (disetujui ${r.approved_by})` : ''}.`, 'ok', 6000);
              loadHistory();
            } catch (err) {
              btn.disabled = false;
              sound('err');
              toast(err.message, 'err', 7000);
              if (/PIN/.test(err.message)) { $('#shipPin', el).value = ''; $('#shipPin', el).focus(); }
            }
          },
        },
      ],
      onOpen: (el) => $('#shipPin', el).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); $('.modal-foot .btn.danger', el).click(); }
      }),
    });
  }
  $('#rtKirim').addEventListener('change', loadHistory);
  // PDF Surat Retur Barang (A4): disimpan lalu dibuka, siap dicetak toko
  async function downloadPdf(id) {
    try {
      const r = await api('returns:pdf', { id });
      if (r) toast(`PDF Surat Retur ${r.doc_no} tersimpan: ${r.path}`, 'ok', 7000);
    } catch (err) { sound('err'); toast(err.message, 'err', 8000); }
  }

  $('#rtHistory').addEventListener('click', async (e) => {
    // Centang status kirim: tanda baru berubah setelah dikonfirmasi
    const ship = e.target.closest('input[data-ship]');
    if (ship) {
      e.preventDefault();
      const row = histRows.find((x) => x.id === Number(ship.dataset.ship));
      if (row) setShipped(row, !row.shipped_at);
      return;
    }
    const pdf = e.target.closest('[data-pdf]');
    if (pdf) { downloadPdf(Number(pdf.dataset.pdf)); return; }
    const b = e.target.closest('[data-id]');
    if (!b) return;
    const d = await api('transfers:get', { id: Number(b.dataset.id) });
    modal({
      title: `Retur ${d.doc_no}`,
      wide: true,
      body: `${returCancelInfo(d)}<div class="kv"><span>Tanggal</span><b>${fmtTime(d.created_at)}</b></div>
        ${d.replaces_doc ? `<div class="kv"><span>Pengganti retur</span><b>${esc(d.replaces_doc)}</b></div>` : ''}
        <div class="kv"><span>Supplier</span><b>${esc(d.supplier_name || '-')}</b></div>
        <div class="kv"><span>Nomor tag karung</span><b>${esc(d.ref_no || '-')}</b></div>
        <div class="kv"><span>Diambil dari</span><b>${zoneTag(d.from_zone)}</b></div>
        <div class="kv"><span>Alasan</span><b>${esc(d.reason || '-')}</b></div>
        ${d.cancelled_at ? '' : `<div class="kv"><span>Status kirim</span><b>${d.shipped_at ? `Sudah dimuat / dikirim · ${fmtTime(d.shipped_at)}${d.shipped_by ? ` · ${esc(d.shipped_by)}` : ''}` : '<span class="diff-neg">Masih di toko</span>'}</b></div>`}
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th class="r">No</th><th>Kode Item</th><th>Keterangan</th><th class="r">Jumlah</th><th>Satuan</th></tr></thead><tbody>
        ${d.items.map((i, idx) => `<tr><td class="r muted">${idx + 1}</td><td class="mono">${esc(i.sku)}</td><td>${esc(i.name || i.sku)}</td><td class="r"><b>${num(i.pack_type === 'Coly' ? i.pack_qty : i.qty)}</b></td>
          <td>${i.pack_type === 'Coly' ? `Coly <span class="muted">(isi ${num(i.qty / i.pack_qty)}) = ${num(i.qty)} Biji</span>` : 'Biji'}</td></tr>`).join('')}
        </tbody></table></div>
        ${(d.short || []).length ? `<div class="alert warn" style="margin-top:10px"><b>Stok ${esc(state.meta.zones[d.from_zone] || d.from_zone)} tidak cukup saat retur:</b><br>
          ${d.short.map((s) => `${esc(s.name || s.sku)}: stok sebelum ${num(s.stock)}, diretur ${num(s.qty)}, kurang ${num(s.short)}`).join('<br>')}</div>` : ''}
        ${!d.cancelled_at && d.cancel_block ? `<p class="muted small">${esc(d.cancel_block)}</p>` : ''}`,
      actions: [
        { label: 'Unduh PDF', kind: 'ghost', onClick: () => downloadPdf(d.id) },
        ...(!d.cancelled_at ? [{ label: d.shipped_at ? 'Batalkan Tanda Dikirim' : 'Tandai Sudah Dikirim', kind: 'ghost', onClick: ({ close }) => { close(); setShipped(d, !d.shipped_at); } }] : []),
        ...(!d.cancel_block ? [
          { label: 'Ubah Retur', kind: 'ghost', onClick: ({ close }) => { close(); startEdit(d); } },
          { label: 'Hapus Retur', kind: 'danger', onClick: ({ close }) => { close(); cancelDoc(d); } }] : []),
        { label: 'Tutup', kind: 'primary' },
      ],
    });
  });

  // Hapus retur (belum dikirim): stok asal kembali bertambah, dokumen tetap di riwayat bertanda Dihapus
  function cancelDoc(d) {
    openDocCancelForm({
      title: `Hapus Retur ${d.doc_no}`,
      okLabel: 'Hapus Retur',
      reasonLabel: 'Alasan hapus',
      note: `Retur ditandai <b>Dihapus</b> dan stok ${esc(state.meta.zones[d.from_zone] || d.from_zone)} dikembalikan (boleh menjadi <b>minus</b> bila barangnya sudah terpakai).
        Dokumen tetap terlihat di riwayat sebagai catatan, dan kantor ikut menerima pembatalannya.`,
      changes: d.items.map((i) => ({ name: i.name || i.sku, text: `${esc(state.meta.zones[d.from_zone] || d.from_zone)} <b class="diff-pos">+${num(i.qty)}</b>` })),
      submit: async (reason, approver_pin) => {
        await api('transfers:cancel', { id: d.id, reason, approver_pin });
        toast(`Retur ${d.doc_no} dihapus, stok dikembalikan.`, 'ok', 6000);
        if (editing && editing.id === d.id) reset();
        loadHistory();
        loadShorts();
      },
    });
  }

  async function loadShorts() {
    const rows = await api('returns:shorts', { limit: 300 }).catch(() => []);
    $('#rtShorts').innerHTML = rows.length ? rows.map((r) => `<tr>
        <td class="muted">${fmtTime(r.created_at)}</td><td class="mono"><b>${esc(r.doc_no)}</b></td><td>${zoneTag(r.from_zone)}</td>
        <td class="mono">${esc(r.sku)}</td><td>${esc(r.name || r.sku)}</td><td class="r">${num(r.stock)}</td><td class="r">${num(r.qty)}</td>
        <td class="r diff-neg"><b>${num(r.short)}</b></td></tr>`).join('')
      : '<tr><td colspan="8" class="empty-row">Belum ada retur dengan stok tidak cukup.</td></tr>';
  }

  async function loadSuppliers() {
    const list = await api('returns:suppliers').catch(() => []);
    $('#rtSupplierList').innerHTML = list.map((s) => `<option value="${esc(s)}"></option>`).join('');
  }

  let inited = false;
  function show() {
    if (!inited) {
      from.innerHTML = (state.meta.returnFrom || ['damaged']).map((z) => `<option value="${z}">${esc(FROM_LABEL[z] || state.meta.zones[z] || z)}</option>`).join('');
      inited = true;
    }
    // Perbarui stok barang di list (bisa berubah karena penjualan / mutasi)
    Promise.all(items.map((i) => api('products:get', { sku: i.product.sku }).then((p) => { if (p) i.product = p; }))).then(render);
    render();
    loadHistory();
    loadSuppliers();
    loadShorts();
    setTimeout(() => picker.focus(), 30);
  }
  return { show };
})();

// ================================================================ 3. PENERIMAAN
views.receiving = (() => {
  let picked = null;
  const items = []; // {product, qty, pack_type, destination}
  const DEST = { warehouse: 'Gudang Utama', floor: 'Display Toko', damaged: 'Gudang BS', shopee: 'Gudang Shopee' };
  const DEST_CLASS = { warehouse: 'wh', floor: 'floor', damaged: 'bs', shopee: 'shp' };

  makePicker($('#rcPicker'), {
    onPick: (p) => {
      picked = p;
      $('#rcPicker').value = p.name;
      $('#rcUnit option[value="Dus"]').textContent = `${p.pack_unit} (isi ${p.pack_ratio})`;
      $('#rcPicked').innerHTML = `Dipilih: <b>${esc(p.name)}</b> · ${esc(p.sku)} · 1 ${esc(p.pack_unit)} = ${num(p.pack_ratio)} Biji`;
      $('#rcQty').focus();
      $('#rcQty').select();
    },
    onNotFound: (code) => openDraftForm(code),
  });

  // Kode tidak dikenal → catat sebagai draft (pengingat admin untuk mendaftarkan barangnya)
  function openDraftForm(code) {
    if (!$('#rcRef').value.trim()) {
      toast(`Barang "${code}" tidak ditemukan. Isi No. Surat Jalan dulu untuk mencatatnya sebagai draft.`, 'err', 6000);
      $('#rcRef').focus();
      return;
    }
    modal({
      title: 'Barang Belum Terdaftar',
      body: `<div class="alert warn">Kode <b class="mono">${esc(code)}</b> belum ada di Daftar Barang. Catat sebagai draft agar admin ingat mendaftarkannya — stok baru masuk setelah draft diproses.</div>
        <div class="field"><label>Nama Barang (sesuai surat jalan)</label><input id="dfName" maxlength="120" placeholder="Opsional"></div>
        <div class="row-3">
          <div class="field"><label>Jumlah</label><input id="dfQty" type="number" min="1" step="1" value="${Number($('#rcQty').value) || 1}"></div>
          <div class="field"><label>Satuan</label><select id="dfUnit"><option value="Dus">Dus</option><option value="Biji">Biji</option></select></div>
          <div class="field"><label>Tujuan</label><select id="dfDest">${Object.entries(DEST).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
        </div>`,
      onOpen: (el) => {
        $('#dfUnit', el).value = $('#rcUnit').value;
        $('#dfDest', el).value = $('#rcDest').value;
        $('#dfName', el).focus();
      },
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: 'Catat sebagai Draft',
          kind: 'primary',
          onClick: async ({ close, el }) => {
            try {
              await api('rcDrafts:create', {
                reference_no: $('#rcRef').value, code,
                name: $('#dfName', el).value, qty: $('#dfQty', el).value, pack_type: $('#dfUnit', el).value, destination: $('#dfDest', el).value,
              });
              close();
              toast(`"${code}" dicatat di Draft Barang Belum Terdaftar.`, 'ok');
              $('#rcPicker').value = '';
              $('#rcQty').value = 1;
              loadDrafts();
              $('#rcPicker').focus();
            } catch (e) { toast(e.message, 'err', 6000); }
          },
        },
      ],
    });
  }

  async function loadDrafts() {
    const rows = await api('rcDrafts:list').catch(() => []);
    $('#rcDraftCard').classList.toggle('hidden', !rows.length);
    $('#rcDrafts').innerHTML = rows.map((d) => `<tr data-id="${d.id}">
        <td class="muted">${fmtTime(d.created_at)}</td><td class="mono"><b>${esc(d.reference_no)}</b></td>
        <td class="mono">${esc(d.code)}</td><td>${esc(d.name || '-')}</td><td class="r">${num(d.qty)}</td><td>${d.pack_type}</td>
        <td><span class="badge ${DEST_CLASS[d.destination]}">${DEST[d.destination]}</span></td>
        <td>${d.product ? `<span class="badge floor ok">Sudah terdaftar</span> <span class="small">${esc(d.product.name)}</span>` : '<span class="badge bs">Belum terdaftar</span>'}</td>
        <td class="c"><div class="btn-row">${d.product ? '<button class="btn sm primary" data-act="process">Proses</button>' : ''}<button class="icon-btn" data-act="del" title="Hapus draft">✕</button></div></td></tr>`).join('');
    refreshDraftBadge(rows.length);
    return rows;
  }

  $('#rcDrafts').addEventListener('click', async (e) => {
    const act = e.target.dataset.act;
    if (!act) return;
    const id = Number(e.target.closest('tr').dataset.id);
    const rows = await api('rcDrafts:list');
    const d = rows.find((x) => x.id === id);
    if (!d) { loadDrafts(); return; }
    if (act === 'del') {
      if (!(await confirmDialog('Hapus Draft', `Hapus draft <b>${esc(d.code)}</b> (${esc(d.reference_no)})? Stoknya tidak akan dicatat.`, { okLabel: 'Hapus', danger: true }))) return;
      try { await api('rcDrafts:delete', { id }); toast('Draft dihapus.', 'ok'); loadDrafts(); } catch (err) { toast(err.message, 'err', 6000); }
      return;
    }
    if (!d.product) { toast('Barang belum terdaftar di Daftar Barang.', 'err'); return; }
    const unit = d.pack_type === 'Dus' ? `${esc(d.product.pack_unit)} (isi ${num(d.product.pack_ratio)})` : 'Biji';
    if (!(await confirmDialog('Proses Draft', `Masukkan <b>${num(d.qty)} ${unit}</b> <b>${esc(d.product.name)}</b> ke ${DEST[d.destination]} sebagai penerimaan <b>${esc(d.reference_no)}</b>? Stok akan langsung bertambah.`, { okLabel: 'Proses' }))) return;
    try {
      const r = await api('rcDrafts:process', { id });
      toast(`Penerimaan ${r.reference_no} tersimpan (${num(r.total_items_count)} Biji).`, 'ok');
      loadDrafts();
      loadHistory();
      if (await confirmDialog('Cetak Barcode', `Cetak label barcode untuk barang yang baru masuk (<b>${esc(r.reference_no)}</b>)?`, { okLabel: 'Ya, Siapkan Label' })) {
        views.barcode.openWith({ receptionId: r.id });
      }
    } catch (err) { toast(err.message, 'err', 6000); }
  });
  $('#rcPicker').addEventListener('input', () => { picked = null; $('#rcPicked').textContent = ''; });

  function add() {
    if (!picked) { toast('Pilih barang dari daftar terlebih dahulu.', 'err'); $('#rcPicker').focus(); return; }
    const q = Number($('#rcQty').value);
    if (!Number.isInteger(q) || q < 1) { toast('Jumlah harus angka bulat ≥ 1.', 'err'); return; }
    const pack_type = $('#rcUnit').value;
    const destination = $('#rcDest').value;
    const same = items.find((i) => i.product.sku === picked.sku && i.pack_type === pack_type && i.destination === destination);
    if (same) same.qty += q;
    else items.push({ product: picked, qty: q, pack_type, destination });
    picked = null;
    $('#rcPicker').value = '';
    $('#rcPicked').textContent = '';
    $('#rcQty').value = 1;
    render();
    $('#rcPicker').focus();
  }
  $('#rcAdd').addEventListener('click', add);
  // Enter = pindah ke kolom berikutnya (seperti Tab). Kolom Barang memakai Enter untuk scan / memilih barang
  // (lalu pindah ke Jumlah); Enter di kolom terakhir (Tujuan) = Tambah.
  const enterTo = (sel, next) => $(sel).addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    next();
  });
  enterTo('#rcRef', () => $('#rcDate').focus());
  enterTo('#rcDate', () => $('#rcNotes').focus());
  // Tanggal terima ditulis lengkap (hari, tanggal, bulan) supaya tanggal & bulan tidak tertukar
  const daysBack = (ymdStr) => Math.round((new Date(`${ymd()}T00:00:00Z`) - new Date(`${ymdStr}T00:00:00Z`)) / 864e5);
  const longDate = (ymdStr) => new Date(`${ymdStr}T00:00:00`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  function showRcDate() {
    const v = $('#rcDate').value;
    const n = v ? daysBack(v) : null;
    $('#rcDateText').textContent = v ? `${longDate(v)}${n === 0 ? ' (hari ini)' : n === 1 ? ' (kemarin)' : n > 0 ? ` (${num(n)} hari lalu)` : ''}` : '';
    $('#rcDateText').classList.toggle('diff-neg', n !== null && n > 7);
  }
  $('#rcDate').addEventListener('input', showRcDate);
  $('#rcDate').addEventListener('change', showRcDate);
  enterTo('#rcNotes', () => $('#rcPicker').focus());
  enterTo('#rcQty', () => $('#rcUnit').focus());
  enterTo('#rcUnit', () => $('#rcDest').focus());
  enterTo('#rcDest', add);

  const pieces = (i) => (i.pack_type === 'Dus' ? i.qty * i.product.pack_ratio : i.qty);

  function render() {
    $('#rcItems').innerHTML = items.length ? items.map((i, idx) => `<tr data-i="${idx}">
        <td><div class="pname">${esc(i.product.name)}</div><div class="psub mono">${esc(i.product.sku)} · ${esc(i.product.barcode)}</div></td>
        <td class="r"><input type="number" min="1" value="${i.qty}" data-act="qty" style="width:90px;text-align:right"></td>
        <td>${i.pack_type === 'Dus' ? `${esc(i.product.pack_unit)} <span class="muted">(isi ${num(i.product.pack_ratio)})</span>` : 'Biji'}</td>
        <td class="r"><b>${num(pieces(i))}</b></td>
        <td><span class="badge ${DEST_CLASS[i.destination]}">${DEST[i.destination]}</span></td>
        <td class="c"><button class="icon-btn" data-act="del">✕</button></td></tr>`).join('')
      : '<tr><td colspan="6" class="empty-row">Belum ada barang. Scan / cari barang lalu klik Tambah.</td></tr>';
    $('#rcTotal').textContent = `${items.length} baris · ${num(items.reduce((s, i) => s + pieces(i), 0))} Biji`;
  }
  $('#rcItems').addEventListener('click', (e) => {
    if (e.target.dataset.act === 'del') { items.splice(Number(e.target.closest('tr').dataset.i), 1); render(); }
  });
  $('#rcItems').addEventListener('change', (e) => {
    if (e.target.dataset.act !== 'qty') return;
    const it = items[Number(e.target.closest('tr').dataset.i)];
    const q = Number(e.target.value);
    if (Number.isInteger(q) && q >= 1) it.qty = q;
    render();
  });

  function reset() {
    items.length = 0;
    ['#rcRef', '#rcDate', '#rcNotes', '#rcPicker'].forEach((s) => { $(s).value = ''; });
    $('#rcDateText').textContent = '';
    picked = null;
    $('#rcPicked').textContent = '';
    render();
  }
  $('#rcReset').addEventListener('click', async () => {
    if (items.length && !(await confirmDialog('Batalkan Penerimaan', 'Semua barang yang sudah ditambahkan akan dihapus dari form.', { okLabel: 'Ya, Batalkan', danger: true }))) return;
    reset();
  });

  $('#rcSave').addEventListener('click', async () => {
    if (!$('#rcRef').value.trim()) { toast('No. Surat Jalan / Nota wajib diisi.', 'err'); $('#rcRef').focus(); return; }
    const rcDate = $('#rcDate').value;
    if (!rcDate) { sound('err'); toast('Tanggal terima barang wajib diisi.', 'err'); $('#rcDate').focus(); return; }
    if (rcDate > ymd()) { sound('err'); toast('Tanggal terima tidak boleh setelah hari ini.', 'err'); $('#rcDate').focus(); return; }
    if (!items.length) { toast('Tambahkan minimal satu barang.', 'err'); return; }
    if (daysBack(rcDate) > 7 && !(await confirmDialog('Periksa Tanggal Terima',
      `Tanggal terima <b>${esc(longDate(rcDate))}</b>, sudah <b>${num(daysBack(rcDate))} hari</b> yang lalu. Tanggal dan bulannya sudah benar?`,
      { okLabel: 'Ya, Tanggal Benar' }))) { $('#rcDate').focus(); return; }
    const total = items.reduce((s, i) => s + pieces(i), 0);
    const ok = await confirmDialog('Simpan Penerimaan', `Simpan penerimaan <b>${esc($('#rcRef').value)}</b> berisi ${items.length} baris (${num(total)} Biji)? Stok akan langsung bertambah.`, { okLabel: 'Simpan' });
    if (!ok) return;
    try {
      const r = await api('receptions:create', {
        reference_no: $('#rcRef').value, notes: $('#rcNotes').value, received_date: rcDate,
        items: items.map((i) => ({ sku: i.product.sku, qty: i.qty, pack_type: i.pack_type, destination: i.destination })),
      });
      toast(`Penerimaan ${r.reference_no} tersimpan (${num(r.total_items_count)} Biji).`, 'ok');
      reset();
      loadHistory();
      if (await confirmDialog('Cetak Barcode', `Cetak label barcode untuk barang yang baru masuk (<b>${esc(r.reference_no)}</b>)?<br><span class="muted small">Jumlah label otomatis = jumlah Biji diterima, bisa diubah sebelum mencetak.</span>`, { okLabel: 'Ya, Siapkan Label' })) {
        views.barcode.openWith({ receptionId: r.id });
      }
    } catch (e) { toast(e.message, 'err', 6000); }
  });

  $('#rcTemplate').addEventListener('click', async () => {
    try { const f = await api('receptions:template'); if (f) toast(`Template disimpan: ${f}`, 'ok', 6000); } catch (e) { toast(e.message, 'err'); }
  });


  // Import Excel: baca file → ringkasan (dry run) → konfirmasi → simpan semua surat jalan
  $('#rcImport').addEventListener('click', async () => {
    let f;
    let plan;
    try {
      f = await api('receptions:importFile');
      if (!f) return;
      plan = await api('receptions:import', { rows: f.rows, dry_run: true });
    } catch (e) { toast(e.message, 'err', 7000); return; }
    const n = plan.docs.length;
    const total = plan.docs.reduce((s, d) => s + d.total, 0);
    modal({
      title: `Import Penerimaan — ${f.file}`,
      wide: true,
      body: `<div class="alert ${plan.errors.length ? 'warn' : 'ok'}">${n ? `${num(n)} penerimaan siap disimpan (${num(total)} Biji)` : 'Tidak ada penerimaan yang bisa disimpan'}${plan.errors.length ? `, <b>${plan.errors.length} baris/dokumen dilewati</b>` : ''}.</div>
        ${plan.drafts ? `<p class="small" style="margin-top:8px"><span class="badge bs">Draft</span> ${num(plan.drafts)} barang belum terdaftar akan dicatat di <b>Draft Barang Belum Terdaftar</b> (stoknya belum masuk).</p>` : ''}
        ${n ? `<div class="tbl-wrap" style="max-height:260px;margin-top:10px"><table class="tbl"><thead><tr><th>No. Surat Jalan</th><th class="r">Baris</th><th class="r">Total Biji</th></tr></thead><tbody>
          ${plan.docs.map((d) => `<tr><td class="mono"><b>${esc(d.reference_no)}</b></td><td class="r">${num(d.lines)}</td><td class="r">${num(d.total)}</td></tr>`).join('')}
        </tbody></table></div><p class="muted small">Stok langsung bertambah setelah disimpan.</p>` : ''}
        ${errorList(plan.errors)}`,
      actions: [
        { label: n || plan.drafts ? 'Batal' : 'Tutup', kind: 'ghost' },
        ...(n || plan.drafts ? [{
          label: n ? `Simpan ${num(n)} Penerimaan` : `Catat ${num(plan.drafts)} Draft`,
          kind: 'primary',
          onClick: async ({ close, btn }) => {
            btn.disabled = true;
            try {
              const r = await api('receptions:import', { rows: f.rows });
              close();
              loadHistory();
              loadDrafts();
              if (r.drafts) toast(`${num(r.drafts)} barang belum terdaftar dicatat di Draft.`, 'warn', 6000);
              if (r.created.length) toast(`${num(r.created.length)} penerimaan tersimpan (${num(r.created.reduce((s, c) => s + c.total_items_count, 0))} Biji).`, 'ok');
              if (r.errors.length) {
                modal({ title: 'Sebagian Tidak Tersimpan', body: `<div class="alert warn">${num(r.errors.length)} baris/dokumen dilewati.</div>${errorList(r.errors)}`, actions: [{ label: 'Tutup', kind: 'primary' }] });
              } else if (r.created.length === 1) {
                const c = r.created[0];
                if (await confirmDialog('Cetak Barcode', `Cetak label barcode untuk barang yang baru masuk (<b>${esc(c.reference_no)}</b>)?<br><span class="muted small">Jumlah label otomatis = jumlah Biji diterima, bisa diubah sebelum mencetak.</span>`, { okLabel: 'Ya, Siapkan Label' })) {
                  views.barcode.openWith({ receptionId: c.id });
                }
              }
            } catch (e) { btn.disabled = false; toast(e.message, 'err', 7000); }
          },
        }] : []),
      ],
    });
  });

  let t;
  $('#rcSearch').addEventListener('input', () => { clearTimeout(t); t = setTimeout(loadHistory, 200); });

  async function loadHistory() {
    const rows = await api('receptions:list', { q: $('#rcSearch').value });
    $('#rcHistory').innerHTML = rows.length ? rows.map((r) => `<tr class="${r.cancelled_at ? 'cancelled' : ''}">
        <td class="muted">${fmtTime(r.received_at)}</td><td class="mono"><b>${esc(r.reference_no)}</b>${cancelledTag(r)}</td>
        <td class="r">${num(r.line_count)}</td><td class="r">${num(r.total_items_count)}</td><td class="muted">${esc(r.notes || '')}</td>
        <td><button class="btn sm ghost" data-id="${r.id}">Detail</button></td></tr>`).join('')
      : '<tr><td colspan="6" class="empty-row">Belum ada riwayat penerimaan.</td></tr>';
  }
  $('#rcHistory').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-id]');
    if (!b) return;
    const r = await api('receptions:get', { id: Number(b.dataset.id) });
    modal({
      title: `Penerimaan ${r.reference_no}`,
      wide: true,
      body: `${cancelInfo(r)}<div class="kv"><span>Tanggal</span><b>${fmtTime(r.received_at)}</b></div>
        ${r.supplier_name ? `<div class="kv"><span>Supplier</span><b>${esc(r.supplier_name)}</b></div>` : ''}
        ${r.notes ? `<div class="kv"><span>Catatan</span><b>${esc(r.notes)}</b></div>` : ''}
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Barang</th><th>Satuan Input</th><th class="r">Diterima (Biji)</th><th>Tujuan</th></tr></thead><tbody>
        ${r.items.map((i) => `<tr><td><div class="pname">${esc(i.name || i.sku)}</div><div class="psub mono">${esc(i.sku)}</div></td>
          <td>${i.pack_type === 'Dus' ? `${esc(i.pack_unit || 'Dus')} (isi ${num(i.pack_ratio)})` : 'Biji'}</td>
          <td class="r"><b>${num(i.quantity_received)}</b></td><td><span class="badge ${DEST_CLASS[i.destination]}">${DEST[i.destination]}</span></td></tr>`).join('')}
        </tbody></table></div>
        ${!r.cancelled_at && r.cancel_block ? `<p class="muted small">${esc(r.cancel_block)}</p>` : ''}`,
      actions: [
        ...(!r.cancelled_at ? [{ label: 'Cetak Barcode', kind: 'ghost', onClick: ({ close }) => { close(); views.barcode.openWith({ receptionId: r.id }); } }] : []),
        ...(!r.cancel_block ? [{ label: 'Batalkan Penerimaan', kind: 'danger', onClick: ({ close }) => { close(); cancelReception(r); } }] : []),
        { label: 'Tutup', kind: 'primary' },
      ],
    });
  });

  // Batal penerimaan: stok di zona tujuan dikurangi lagi (boleh minus)
  function cancelReception(r) {
    openDocCancelForm({
      title: `Batalkan Penerimaan ${r.reference_no}`,
      okLabel: 'Batalkan Penerimaan',
      changes: r.items.map((i) => ({ name: i.name || i.sku, text: `${DEST[i.destination]} <b class="diff-neg">−${num(i.quantity_received)}</b>` })),
      submit: async (reason, approver_pin) => {
        await api('receptions:cancel', { id: r.id, reason, approver_pin });
        toast(`Penerimaan ${r.reference_no} dibatalkan, stok dikurangi kembali.`, 'ok', 6000);
        loadHistory();
      },
    });
  }

  function show() {
    render();
    loadHistory();
    loadDrafts();
    setTimeout(() => (items.length ? $('#rcPicker') : $('#rcRef')).focus(), 30);
  }
  return { show };
})();

// ================================================================ 3b. STOK OPNAME
views.opname = (() => {
  let picked = null; // barang hasil scan yang menunggu Jumlah Fisik
  const items = []; // {product, counted} — satu form = satu zona
  const qty = $('#opQty');
  const zone = $('#opZone');
  const picker = $('#opPicker');
  const HINT = $('#opPicked').innerHTML;
  const ZONE_COL = { floor: 'floor_stock', warehouse: 'warehouse_stock', damaged: 'damaged_stock', shopee: 'shopee_stock' };
  const signed = (n) => (n > 0 ? `<span class="diff-pos">+${num(n)}</span>` : n < 0 ? `<span class="diff-neg">−${num(-n)}</span>` : '<span class="muted">0</span>');
  let curZone = 'floor';

  // Alur sama dengan Mutasi: scan → Jumlah Fisik; Enter → masuk list, kembali ke Barang
  qty.addEventListener('focus', () => qty.select());
  qty.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const n = Number(qty.value);
    if (String(qty.value).trim() === '' || !Number.isInteger(n)) { sound('err'); toast('Jumlah fisik harus angka bulat (boleh minus, mis. -3).', 'err'); return; }
    if (picked) add(picked, n);
    picker.focus();
    picker.select();
  });
  picker.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !picker.value.trim()) { e.preventDefault(); qty.focus(); }
  });

  makePicker(picker, {
    onPick: (p) => {
      picked = p;
      picker.value = '';
      $('#opPicked').innerHTML = `Dipilih: <b>${esc(p.name)}</b> · ${esc(p.sku)} · stok sistem ${num(sysStock(p))} — isi Jumlah Fisik lalu Enter`;
      qty.focus();
    },
  });

  const sysStock = (p) => Number(p[ZONE_COL[curZone]]) || 0;

  // Scan barang yang sama lagi = jumlah ditambahkan (hitung per rak / per tumpukan)
  function add(p, n) {
    const same = items.find((i) => i.product.sku === p.sku);
    if (same) same.counted += n;
    else items.push({ product: p, counted: n });
    picked = null;
    qty.value = 1;
    $('#opPicked').innerHTML = HINT;
    render();
  }

  function totals() {
    let plus = 0;
    let minus = 0;
    for (const i of items) {
      const d = i.counted - sysStock(i.product);
      if (d > 0) plus += d;
      else minus -= d;
    }
    return { plus, minus };
  }

  function render() {
    $('#opItems').innerHTML = items.length ? items.map((i, idx) => `<tr data-i="${idx}">
        <td class="r muted">${idx + 1}</td><td class="mono">${esc(i.product.sku)}</td><td>${esc(i.product.name)}</td>
        <td class="r muted">${num(sysStock(i.product))}</td>
        <td class="r"><input type="number" step="1" value="${i.counted}" data-act="qty" style="width:80px;text-align:right"></td>
        <td class="r"><b>${signed(i.counted - sysStock(i.product))}</b></td>
        <td class="c"><button class="icon-btn" data-act="del">✕</button></td></tr>`).join('')
      : '<tr><td colspan="7" class="empty-row">Belum ada barang. Scan barang, isi Jumlah Fisik, lalu Enter — atau Import Excel.</td></tr>';
    const t = totals();
    $('#opTotal').innerHTML = `${items.length} baris · selisih ${signed(t.plus)} / ${signed(-t.minus)} Biji`;
  }

  zone.addEventListener('change', async () => {
    if (items.length) {
      const ok = await confirmDialog('Ganti Zona', 'Stok sistem tiap zona berbeda, jadi list barang akan dikosongkan.', { okLabel: 'Ganti & Kosongkan', danger: true });
      if (!ok) { zone.value = curZone; return; }
      items.length = 0;
    }
    curZone = zone.value;
    render();
    picker.focus();
  });
  $('#opItems').addEventListener('click', (e) => {
    if (e.target.dataset.act === 'del') { items.splice(Number(e.target.closest('tr').dataset.i), 1); render(); picker.focus(); }
  });
  $('#opItems').addEventListener('change', (e) => {
    if (e.target.dataset.act !== 'qty') return;
    const q = Number(e.target.value);
    if (String(e.target.value).trim() !== '' && Number.isInteger(q)) items[Number(e.target.closest('tr').dataset.i)].counted = q;
    render();
  });
  $('#opItems').addEventListener('keydown', (e) => {
    if (e.target.dataset.act === 'qty' && e.key === 'Enter') { e.preventDefault(); e.target.blur(); picker.focus(); }
  });

  function reset() {
    items.length = 0;
    picked = null;
    picker.value = '';
    qty.value = 1;
    $('#opNotes').value = '';
    $('#opPicked').innerHTML = HINT;
    render();
    picker.focus();
  }
  $('#opReset').addEventListener('click', async () => {
    if (items.length && !(await confirmDialog('Batalkan Opname', 'Semua barang di list akan dihapus dari form.', { okLabel: 'Ya, Batalkan', danger: true }))) return;
    reset();
  });

  $('#opSubmit').addEventListener('click', async () => {
    if (!items.length) { toast('Tambahkan minimal satu barang ke list.', 'err'); picker.focus(); return; }
    const t = totals();
    const ok = await confirmDialog('Simpan Opname', `Set stok <b>${esc(state.meta.zones[curZone])}</b> untuk ${items.length} barang sesuai hitungan fisik? Selisih ${signed(t.plus)} / ${signed(-t.minus)} Biji. Barang lain tidak diubah.`, { okLabel: 'Simpan' });
    if (!ok) return;
    try {
      const d = await api('opname:create', { zone: curZone, notes: $('#opNotes').value, items: items.map((i) => ({ sku: i.product.sku, counted: i.counted })) });
      toast(`Opname ${d.doc_no} tersimpan: ${num(d.line_count)} barang, selisih +${num(d.plus_qty)} / −${num(d.minus_qty)} Biji.`, 'ok', 5000);
      reset();
      loadHistory();
      refreshOutBadge();
    } catch (e) { toast(e.message, 'err', 6000); }
  });

  $('#opTemplate').addEventListener('click', async () => {
    try {
      const file = await api('opname:template');
      if (file) toast(`Template opname (4 zona) disimpan: ${file}`, 'ok', 5000);
    } catch (e) { toast(e.message, 'err', 6000); }
  });

  // Stok di file sudah lama & barangnya sudah bergerak: fisik harus dihitung PADA Tanggal_Stok, bila tidak perubahan
  // sesudahnya terhitung dua kali. Simpan perlu centang konfirmasi (lihat importOpname di services.js).
  const ageText = (h) => (h >= 48 ? `${num(Math.floor(h / 24))} hari` : `${num(Math.round(h))} jam`);
  function staleNote(plan) {
    const zs = plan.zones.filter((z) => z.stale);
    return `<div class="alert danger" style="margin-top:12px"><b>Stok di file sudah lama.</b>
        ${zs.map((z) => `${esc(state.meta.zones[z.zone] || z.zone)}: stok di file per <b>${fmtTime(z.count_at)}</b> (${ageText(z.age_hours)} lalu),
          <b>${num(z.moved)} barang</b> sudah berubah stoknya sejak itu.`).join('<br>')}
        <br>Selisih dihitung terhadap stok di file. Fisik <b>harus dihitung pada waktu itu</b> (mis. setelah tutup toko / sebelum buka).
        Bila fisik dihitung belakangan, penjualan, mutasi, dan penerimaan sejak itu <b>terhitung dua kali</b>:
        batalkan, <b>unduh template baru</b>, lalu isi kolom Fisik lagi.
        <label class="check" style="margin-top:8px"><input type="checkbox" id="opStaleOk"> Fisik memang dihitung pada waktu stok di file tersebut</label></div>`;
  }

  // Import hasil hitung 4 zona: ringkasan selisih per zona → Simpan = satu dokumen OP per zona. List form tidak tersentuh.
  $('#opImport').addEventListener('click', async () => {
    let f;
    let plan;
    try {
      f = await api('opname:importFile');
      if (!f) return;
      plan = await api('opname:import', { rows: f.rows, dry_run: true });
    } catch (e) { toast(e.message, 'err', 7000); return; }
    const n = plan.zones.length;
    if (!n && !plan.errors.length) { toast('Tidak ada kolom Fisik yang terisi.', 'warn', 5000); return; }
    modal({
      title: `Import Stok Opname — ${f.file}`,
      wide: true,
      body: `<div class="alert ${plan.errors.length ? 'warn' : 'ok'}">${n ? `${num(n)} zona siap disimpan` : 'Tidak ada opname yang bisa disimpan'}${plan.errors.length ? `, <b>${plan.errors.length} isian dilewati</b>` : ''}.</div>
        ${n ? `<div class="tbl-wrap" style="margin-top:10px"><table class="tbl"><thead><tr><th>Zona</th>${plan.dated ? '<th>Stok per</th>' : ''}<th class="r">Barang</th><th class="r">Selisih +</th><th class="r">Selisih −</th></tr></thead><tbody>
          ${plan.zones.map((z) => `<tr><td>${zoneTag(z.zone)}</td>${plan.dated ? `<td>${fmtTime(z.count_at)}</td>` : ''}<td class="r">${num(z.line_count)}</td><td class="r">${signed(z.plus_qty)}</td><td class="r">${signed(-z.minus_qty)}</td></tr>`).join('')}
        </tbody></table></div><p class="muted small">${plan.dated
          ? 'Selisih = Fisik − stok di file (per Tanggal_Stok). Selisih itu saja yang ditambahkan ke stok sekarang, jadi penjualan, mutasi, dan penerimaan setelah tanggal tersebut tetap terhitung.'
          : 'File tanpa kolom Tanggal_Stok: selisih dibandingkan dengan stok sekarang, dan stok tiap zona di-set ke angka Fisik.'} Barang dengan kolom Fisik kosong tidak diubah.</p>` : ''}
        ${plan.stale ? staleNote(plan) : ''}
        ${errorList(plan.errors)}`,
      actions: [
        { label: n ? 'Batal' : 'Tutup', kind: 'ghost' },
        ...(n ? [{
          label: `Simpan ${num(n)} Opname`,
          kind: 'primary',
          onClick: async ({ close, btn, el }) => {
            if (plan.stale && !$('#opStaleOk', el).checked) { sound('err'); toast('Centang dulu konfirmasi waktu hitung fisik, atau unduh template baru.', 'err', 6000); return; }
            btn.disabled = true;
            try {
              const r = await api('opname:import', { rows: f.rows, notes: `Import ${f.file}`, confirm_old: !!plan.stale });
              close();
              loadHistory();
              refreshOutBadge();
              Promise.all(items.map((i) => api('products:get', { sku: i.product.sku }).then((p) => { if (p) i.product = p; }))).then(render);
              toast(`Opname tersimpan: ${r.created.map((d) => d.doc_no).join(', ')}.`, 'ok', 6000);
            } catch (e) { btn.disabled = false; toast(e.message, 'err', 7000); }
          },
        }] : []),
      ],
    });
  });

  let searchTimer;
  $('#opSearch').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadHistory, 200); });

  async function loadHistory() {
    const rows = await api('opname:list', { q: $('#opSearch').value, limit: 300 });
    $('#opHistory').innerHTML = rows.length ? rows.map((d) => `<tr>
        <td class="muted">${fmtTime(d.created_at)}</td><td class="mono"><b>${esc(d.doc_no)}</b>${d.count_at ? `<div class="muted small">stok per ${fmtTime(d.count_at)}</div>` : ''}</td><td>${zoneTag(d.zone)}</td>
        <td class="r">${num(d.line_count)}</td><td class="r">${signed(d.plus_qty)}</td><td class="r">${signed(-d.minus_qty)}</td>
        <td>${esc(d.notes || '-')}</td><td><button class="btn sm ghost" data-id="${d.id}">Detail</button></td></tr>`).join('')
      : '<tr><td colspan="8" class="empty-row">Belum ada riwayat opname.</td></tr>';
  }
  $('#opHistory').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-id]');
    if (!b) return;
    const d = await api('opname:get', { id: Number(b.dataset.id) });
    modal({
      title: `Opname ${d.doc_no}`,
      wide: true,
      body: `<div class="kv"><span>Tanggal</span><b>${fmtTime(d.created_at)}</b></div>
        <div class="kv"><span>Zona</span><b>${zoneTag(d.zone)}</b></div>
        <div class="kv"><span>Stok per</span><b>${d.count_at ? `${fmtTime(d.count_at)} <span class="muted small">(selisih ditambahkan ke stok saat simpan)</span>` : 'Saat simpan'}</b></div>
        <div class="kv"><span>Catatan</span><b>${esc(d.notes || '-')}</b></div>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th class="r">No</th><th>Kode Item</th><th>Keterangan</th><th class="r">Sistem</th><th class="r">Fisik</th><th class="r">Selisih</th><th class="r">Stok Akhir</th></tr></thead><tbody>
        ${d.items.map((i, idx) => `<tr><td class="r muted">${idx + 1}</td><td class="mono">${esc(i.sku)}</td><td>${esc(i.name || i.sku)}</td>
          <td class="r muted">${num(i.system_qty)}</td><td class="r"><b>${num(i.counted_qty)}</b></td><td class="r"><b>${signed(i.diff)}</b></td>
          <td class="r">${num(i.before_qty === null || i.before_qty === undefined ? i.counted_qty : i.before_qty + i.diff)}</td></tr>`).join('')}
        </tbody></table></div>`,
      actions: [{ label: 'Tutup', kind: 'primary' }],
    });
  });

  let inited = false;
  function show() {
    if (!inited) {
      zone.innerHTML = ['floor', 'warehouse', 'damaged', 'shopee'].map((z) => `<option value="${z}">${esc(state.meta.zones[z])}</option>`).join('');
      zone.value = curZone;
      inited = true;
    }
    // Perbarui stok sistem barang di list (bisa berubah karena penjualan / mutasi)
    Promise.all(items.map((i) => api('products:get', { sku: i.product.sku }).then((p) => { if (p) i.product = p; }))).then(render);
    render();
    loadHistory();
    if (canManualOpname()) setTimeout(() => picker.focus(), 30);
  }
  return { show };
})();

// ================================================================ 4. DAFTAR BARANG
// Hasil Perbarui Daftar Barang (Daftar Barang & Pengaturan). Teksnya netral: pegawai tidak perlu tahu sumbernya.
function showMasterResult(x) {
  if (x.dilewati.length) {
    modal({
      title: 'Daftar Barang Diperbarui',
      body: `<p>${num(x.jumlah)} barang diterima: ${num(x.baru)} baru, ${num(x.diubah)} diubah, ${num(x.sama)} sama.</p>
        <p class="small">${num(x.dilewati.length)} barang dilewati:</p>${errorList(x.dilewati)}`,
      actions: [{ label: 'Tutup', kind: 'primary' }],
    });
  } else toast(`Daftar barang diperbarui: ${num(x.baru)} baru, ${num(x.diubah)} diubah, ${num(x.sama)} sama.`, 'ok', 7000);
}

views.products = (() => {
  let rows = [];
  let t;
  let locked = false;
  $('#pdSearch').addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 200); });
  $('#pdFilter').addEventListener('change', load);

  // Unduh Laporan Stok (Excel): barang sesuai pencarian & filter yang sedang tampil
  $('#pdStockReport').addEventListener('click', async () => {
    const btn = $('#pdStockReport');
    btn.disabled = true;
    try {
      const r = await api('products:stockReport', { q: $('#pdSearch').value, filter: $('#pdFilter').value });
      if (r) toast(`Laporan stok (${num(r.count)} barang) tersimpan: ${r.path}`, 'ok', 7000);
    } catch (e) { sound('err'); toast(e.message, 'err', 7000); } finally { btn.disabled = false; }
  });

  async function load() {
    rows = await api('products:list', { q: $('#pdSearch').value, filter: $('#pdFilter').value });
    $('#pdBody').innerHTML = rows.length ? rows.map((p) => `<tr class="${p.floor_stock <= p.min_floor_alert ? 'low' : ''}">
        <td class="mono">${esc(p.sku)}</td><td class="mono">${esc(p.barcode)}</td>
        <td><div class="pname">${esc(p.name)}</div><div class="psub">1 ${esc(p.pack_unit)} = ${num(p.pack_ratio)} Biji · min toko ${num(p.min_floor_alert)}</div></td>
        <td>${esc(p.brand)}</td><td>${esc(p.category)}</td><td class="r">${num(p.unit_price)}</td>
        <td class="c">${floorBadge(p)}</td><td class="c">${whBadge(p)}</td><td class="c">${bsBadge(p)}</td><td class="c">${shpBadge(p)}</td>
        <td>${canView('barcode') ? `<div class="btn-row"><button class="btn sm ghost" data-label="${esc(p.sku)}" title="Tambah ke antrian cetak barcode">Barcode</button>${canEditProducts() ? `<button class="btn sm" data-edit="${esc(p.sku)}">Ubah</button>${locked ? '' : `<button class="btn sm danger" data-del="${esc(p.sku)}">Hapus</button>`}` : ''}</div>` : ''}</td></tr>`).join('')
      : '<tr><td colspan="11" class="empty-row">Tidak ada barang. Tambah barang baru atau import dari Excel.</td></tr>';
    const tot = rows.reduce((a, p) => ({ f: a.f + p.floor_stock, w: a.w + p.warehouse_stock, d: a.d + p.damaged_stock, s: a.s + p.shopee_stock }), { f: 0, w: 0, d: 0, s: 0 });
    $('#pdCount').style.marginTop = '10px';
    $('#pdCount').textContent = `${num(rows.length)} barang · Total display toko ${num(tot.f)} · gudang utama ${num(tot.w)} · gudang BS ${num(tot.d)} · gudang Shopee ${num(tot.s)} Biji`;
  }

  $('#pdBody').addEventListener('click', async (e) => {
    const edit = e.target.closest('[data-edit]');
    const del = e.target.closest('[data-del]');
    const lbl = e.target.closest('[data-label]');
    if (lbl) views.barcode.openWith({ product: rows.find((r) => r.sku === lbl.dataset.label) });
    if (edit) openForm(rows.find((r) => r.sku === edit.dataset.edit));
    if (del) {
      const p = rows.find((r) => r.sku === del.dataset.del);
      const stockNote = p.floor_stock + p.warehouse_stock + p.damaged_stock + p.shopee_stock > 0 ? `<br><br><span class="badge bs">Perhatian</span> Barang ini masih memiliki stok (Display Toko ${p.floor_stock}, Gudang ${p.warehouse_stock}, BS ${p.damaged_stock}, Shopee ${p.shopee_stock}).` : '';
      if (!(await confirmDialog('Hapus Barang', `Hapus <b>${esc(p.name)}</b> (${esc(p.sku)}) dari master barang?${stockNote}`, { okLabel: 'Hapus', danger: true }))) return;
      try { await api('products:delete', { sku: p.sku }); toast('Barang dihapus.', 'ok'); load(); } catch (err) { toast(err.message, 'err', 6000); }
    }
  });

  async function openForm(p) {
    const isNew = !p;
    p = p || { sku: '', barcode: '', name: '', brand: '', category: '', unit_price: 0, pack_unit: 'Dus', pack_ratio: 1, min_floor_alert: 5 };
    const cats = await api('products:categories');
    modal({
      title: isNew ? 'Tambah Barang Baru' : `Ubah Barang — ${p.sku}`,
      wide: true,
      body: `
        <div class="row-3">
          <div class="field"><label>SKU *</label><input id="fSku" maxlength="50" value="${esc(p.sku)}" ${isNew ? '' : 'readonly'}></div>
          <div class="field"><label>Barcode * <span class="muted">(scan di sini)</span></label><input id="fBarcode" maxlength="64" value="${esc(p.barcode)}"></div>
          <div class="field"><label>Harga Jual per Biji (Rp) *</label><input id="fPrice" class="money" inputmode="numeric" value="${p.unit_price ? num(p.unit_price) : ''}"></div>
        </div>
        <div class="field"><label>Nama Barang *</label><input id="fName" maxlength="150" value="${esc(p.name)}"></div>
        <div class="row-3">
          <div class="field"><label>Merk</label><input id="fBrand" maxlength="80" value="${esc(p.brand === '-' ? '' : p.brand)}" placeholder="-"></div>
          <div class="field"><label>Kategori</label><input id="fCat" maxlength="80" list="fCatList" value="${esc(p.category)}" placeholder="Umum">
            <datalist id="fCatList">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
          <div class="field"><label>Min. Display Toko (peringatan)</label><input id="fMin" type="number" min="0" value="${p.min_floor_alert}"></div>
        </div>
        <div class="row-3">
          <div class="field"><label>Satuan Jual Kasir</label><input value="Biji" readonly></div>
          <div class="field"><label>Satuan Masuk Supplier</label><input id="fPack" maxlength="30" value="${esc(p.pack_unit)}" placeholder="Dus / Karton"></div>
          <div class="field"><label>Isi per Satuan Masuk (Biji)</label><input id="fRatio" type="number" min="1" value="${p.pack_ratio}"></div>
        </div>
        ${isNew ? `<h2 class="mt">Stok Awal (Biji)</h2><div class="row-3">
          <div class="field"><label><span class="badge floor ok">Display Toko</span></label><input id="fFloor" type="number" min="0" value="0"></div>
          <div class="field"><label><span class="badge wh">Gudang Utama</span></label><input id="fWh" type="number" min="0" value="0"></div>
          <div class="field"><label><span class="badge bs">Gudang BS</span></label><input id="fBs" type="number" min="0" value="0"></div></div>
          <div class="row-3"><div class="field"><label><span class="badge shp">Gudang Shopee</span></label><input id="fShp" type="number" min="0" value="0"></div></div>`
          : `<div class="muted small">Stok diubah melalui menu Penerimaan Barang dan Mutasi agar riwayatnya tercatat.</div>${zoneBadges(p)}`}`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: isNew ? 'Simpan Barang' : 'Simpan Perubahan',
          kind: 'primary',
          onClick: async ({ close, el }) => {
            const v = (id) => $(id, el).value;
            try {
              const saved = await api('products:save', {
                isNew,
                product: {
                  sku: v('#fSku'), barcode: v('#fBarcode'), name: v('#fName'), brand: v('#fBrand'), category: v('#fCat'),
                  unit_price: moneyVal($('#fPrice', el)), pack_unit: v('#fPack'), pack_ratio: v('#fRatio'), min_floor_alert: v('#fMin'),
                },
                initial: isNew ? { floor: v('#fFloor'), warehouse: v('#fWh'), damaged: v('#fBs'), shopee: v('#fShp') } : undefined,
              });
              toast(`"${saved.name}" tersimpan.`, 'ok');
              close();
              load();
            } catch (err) { toast(err.message, 'err', 6000); }
          },
        },
      ],
      onOpen: (el) => {
        bindMoney($('#fPrice', el));
        // Enter dari scanner di kolom barcode jangan menutup form
        $('#fBarcode', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#fName', el).focus(); } });
        (isNew ? $('#fSku', el) : $('#fName', el)).focus();
      },
    });
  }

  $('#pdAdd').addEventListener('click', () => openForm(null));
  // Semua peran boleh memperbarui daftar barang dari mother base (di PC kasir diteruskan ke PC gudang)
  $('#pdPull').addEventListener('click', async () => {
    const btn = $('#pdPull');
    btn.disabled = true;
    btn.textContent = 'Memperbarui…';
    try {
      showMasterResult(await api('products:pullMaster'));
      load();
    } catch (e) { toast(e.message, 'err', 8000); } finally { btn.disabled = false; btn.textContent = 'Perbarui Daftar Barang'; }
  });
  $('#pdTemplate').addEventListener('click', async () => {
    try { const f = await api('products:template'); if (f) toast(`Template disimpan: ${f}`, 'ok', 6000); } catch (e) { toast(e.message, 'err'); }
  });
  $('#pdImport').addEventListener('click', async () => {
    try {
      const r = await api('products:import');
      if (!r) return;
      load();
      modal({
        title: `Hasil Import — ${r.file}`,
        body: `<div class="alert ${r.errors.length ? 'warn' : 'ok'}">${num(r.inserted)} barang baru ditambahkan, ${num(r.updated)} barang diperbarui${r.errors.length ? `, <b>${r.errors.length} baris dilewati</b>` : ''}.</div>
          ${r.format === 'data item' ? '<p class="muted small">Format: <b>Data Item</b> (Kode Item → SKU &amp; barcode, Jenis → kategori, Stok → Gudang Utama).</p>' : ''}
          ${r.updated ? '<p class="muted small">Untuk SKU yang sudah ada, kolom stok awal diabaikan (stok hanya berubah lewat Penerimaan / Mutasi).</p>' : ''}
          ${r.errors.length ? `<div class="tbl-wrap" style="max-height:260px;margin-top:10px"><table class="tbl"><tbody>${r.errors.map((e) => `<tr><td>${esc(e)}</td></tr>`).join('')}</tbody></table></div>` : ''}`,
        actions: [{ label: 'Tutup', kind: 'primary' }],
      });
    } catch (e) { toast(e.message, 'err', 7000); }
  });

  async function show() {
    const m = await api('meta').catch(() => ({}));
    locked = !!m.master_locked;
    $('#pdLocked').classList.toggle('hidden', !locked);
    // Pakai style, bukan kelas .hidden: kelas itu juga dipakai untuk menyembunyikan tombol menurut peran
    $('#pdImport').style.display = locked ? 'none' : '';
    $('#pdAdd').style.display = locked ? 'none' : '';
    $('#pdPull').style.display = document.body.classList.contains('demo') ? 'none' : ''; // DEMO tidak terhubung ke mother base
    load();
    setTimeout(() => $('#pdSearch').focus(), 30);
  }
  return { show };
})();

// ================================================================ 4b. CETAK BARCODE
views.barcode = (() => {
  let designs = [];
  let current = null; // desain yang sedang diedit (id null = baru)
  const queue = []; // { product, copies }
  const fields = $$('#view-barcode [data-k]');

  let els = null; // elemen designer (null = susunan bawaan dari server)

  function readConfig() {
    const cfg = {};
    for (const el of fields) cfg[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.value;
    if (els) cfg.elements = els.map((e) => ({ ...e }));
    return cfg;
  }
  function writeConfig(cfg) {
    for (const el of fields) {
      if (el.type === 'checkbox') el.checked = !!cfg[el.dataset.k];
      else el.value = cfg[el.dataset.k] ?? '';
    }
    els = Array.isArray(cfg.elements) ? cfg.elements.map((e) => ({ ...e })) : null;
    designer.select(null);
  }

  // ---------- Designer label: kanvas satu label (render asli) + lapisan kotak yang bisa diseret/diubah ukurannya
  const designer = (() => {
    const TYPE_LABEL = { name: 'Nama barang', price: 'Harga', barcode: 'Barcode', code: 'Angka barcode', sku: 'SKU', brand: 'Merk', text: 'Teks', line: 'Garis', box: 'Kotak' };
    const TEXT_TYPES = ['name', 'price', 'code', 'sku', 'brand', 'text'];
    const SNAP = 0.5;
    const r2 = (n) => Math.round(n * 100) / 100;
    const snap = (n) => Math.round(n / SNAP) * SNAP;
    let cell = { w: 50, h: 18 };
    let S = 8; // piksel per mm di kanvas
    let sel = null;
    let drag = null;
    let seq = 0;
    const overlay = $('#dzOverlay');
    const stage = $('#dzStage');

    const find = (id) => (els || []).find((e) => e.id === id);
    function clampEl(e) {
      e.w = r2(Math.min(cell.w, Math.max(0.5, e.w)));
      e.h = r2(Math.min(cell.h, Math.max(e.type === 'line' ? 0.1 : 0.5, e.h)));
      e.x = r2(Math.min(cell.w - e.w, Math.max(0, e.x)));
      e.y = r2(Math.min(cell.h - e.h, Math.max(0, e.y)));
    }

    const isOpen = () => !$('#lbDesigner').classList.contains('hidden');

    async function render() {
      if (!isOpen()) return; // designer tersembunyi: tidak perlu render kanvas
      const my = ++seq;
      let pv;
      try {
        pv = await api('labels:preview', { config: readConfig(), items: queue.slice(0, 1).map((q) => ({ sku: q.product.sku })), single: true });
      } catch (_) { return; } // pesan error sudah tampil di pratinjau baris
      if (my !== seq) return;
      cell = { w: pv.cellW, h: pv.cellH };
      if (!els) els = pv.elements.map((e) => ({ ...e }));
      const avail = Math.max(200, stage.clientWidth - 48);
      S = Math.max(4, Math.min(16, avail / cell.w));
      const label = $('#dzLabel');
      label.style.width = `${cell.w * S}px`;
      label.style.height = `${cell.h * S}px`;
      // Grid 1 mm & 5 mm
      label.style.backgroundImage = `linear-gradient(rgba(0,0,0,.13) 1px, transparent 1px), linear-gradient(90deg, rgba(0,0,0,.13) 1px, transparent 1px),
        linear-gradient(rgba(0,0,0,.05) 1px, transparent 1px), linear-gradient(90deg, rgba(0,0,0,.05) 1px, transparent 1px)`;
      label.style.backgroundSize = `${5 * S}px ${5 * S}px, ${5 * S}px ${5 * S}px, ${S}px ${S}px, ${S}px ${S}px`;
      const rd = $('#dzRender');
      rd.innerHTML = `<style>${pv.css}</style>${pv.html}`;
      rd.style.zoom = (S / 3.7795).toFixed(4);
      drawOverlay();
      if (!drag) drawProps();
    }

    function boxStyle(e) {
      // Garis tipis tetap mudah diklik: kotak minimal 8 px, tetap di tengah posisi aslinya
      const minPx = 8;
      let x = e.x * S; let y = e.y * S; let w = e.w * S; let h = e.h * S;
      if (h < minPx) { y -= (minPx - h) / 2; h = minPx; }
      if (w < minPx) { x -= (minPx - w) / 2; w = minPx; }
      return `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
    }

    function drawOverlay() {
      overlay.innerHTML = (els || []).map((e) => `<div class="dz-el ${e.id === sel ? 'sel' : ''}" data-id="${esc(e.id)}" style="${boxStyle(e)}">
        <span class="tag">${esc(TYPE_LABEL[e.type])}</span>${['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((h) => `<i class="dz-h" data-h="${h}"></i>`).join('')}</div>`).join('');
    }

    function moveBox(e) {
      const box = overlay.querySelector(`[data-id="${CSS.escape(e.id)}"]`);
      if (box) box.setAttribute('style', boxStyle(e));
    }

    let rTimer;
    const scheduleRender = () => { dirty = true; clearTimeout(rTimer); rTimer = setTimeout(() => { updatePreview(); }, 120); };

    function drawProps() {
      const p = $('#dzProps');
      const e = find(sel);
      if (!e) {
        p.innerHTML = `<h3>Elemen (${(els || []).length})</h3><div class="muted small">Klik elemen di kanvas atau di daftar ini untuk mengatur ukuran &amp; posisinya.</div>
          <div class="dz-list">${(els || []).map((x) => `<button data-pick="${esc(x.id)}">${esc(TYPE_LABEL[x.type])}${x.type === 'text' && x.text ? ` — ${esc(x.text)}` : ''}</button>`).join('')}</div>`;
        return;
      }
      const isText = TEXT_TYPES.includes(e.type);
      const numField = (k, label, step = 0.5, min = 0) => `<div class="field"><label>${label}</label><input type="number" step="${step}" min="${min}" data-p="${k}" value="${e[k]}"></div>`;
      p.innerHTML = `<h3>${esc(TYPE_LABEL[e.type])}</h3>
        <div class="row-2">${numField('x', 'X (mm)')}${numField('y', 'Y (mm)')}</div>
        <div class="row-2">${numField('w', 'Lebar (mm)')}${numField('h', 'Tinggi (mm)', e.type === 'line' ? 0.1 : 0.5)}</div>
        ${isText ? `<div class="row-2">${numField('size', 'Ukuran huruf (pt)', 0.5, 3)}<div class="field"><label>&nbsp;</label><label class="check"><input type="checkbox" data-p="bold" ${e.bold ? 'checked' : ''}> Tebal</label></div></div>` : ''}
        ${isText || e.type === 'barcode' ? `<div class="field"><label>Rata</label><div class="dz-seg">${[['left', 'Kiri'], ['center', 'Tengah'], ['right', 'Kanan']].map(([v, l]) => `<button data-align="${v}" class="${e.align === v ? 'active' : ''}">${l}</button>`).join('')}</div></div>` : ''}
        ${e.type === 'text' ? `<div class="field"><label>Teks</label><input data-p="text" maxlength="60" value="${esc(e.text)}"></div>` : ''}
        ${e.type === 'line' || e.type === 'box' ? numField('thickness', 'Ketebalan garis (mm)', 0.1, 0.1) : ''}
        <div class="btn-row" style="margin-top:6px"><button class="btn sm ghost" data-act="full">Lebar penuh</button><button class="btn sm danger" data-act="del">Hapus</button><button class="btn sm ghost" data-act="none">Selesai</button></div>`;
    }

    function select(id) {
      sel = id;
      drawOverlay();
      drawProps();
    }

    function remove(id) {
      els = els.filter((e) => e.id !== id);
      select(null);
      scheduleRender();
    }

    function add(type) {
      if (!els) els = [];
      if (els.length >= 30) { toast('Maksimal 30 elemen per label.', 'err'); return; }
      let n = els.length + 1;
      while (find(`e${n}`)) n++;
      const lh = (pt) => r2(pt * 0.3528 * 1.15 + 0.3);
      const base = { id: `e${n}`, type, x: 0, y: 0, w: cell.w, h: 4, size: 8, bold: false, align: 'center', text: '', thickness: 0.3 };
      const preset = {
        name: { size: 8, bold: true, h: lh(8) },
        price: { size: 12, bold: true, h: lh(12) },
        code: { size: 6, h: lh(6) },
        sku: { size: 6, h: lh(6) },
        brand: { size: 6, h: lh(6) },
        text: { size: 7, h: lh(7), text: 'Teks' },
        barcode: { w: r2(cell.w * 0.9), x: r2(cell.w * 0.05), h: Math.min(7, cell.h) },
        line: { h: 1, y: r2(cell.h / 2 - 0.5) },
        box: { w: cell.w, h: cell.h },
      }[type];
      const e = { ...base, ...preset };
      clampEl(e);
      els.push(e);
      dirty = true;
      select(e.id);
      updatePreview();
      stage.focus();
    }

    // Pilih / seret / ubah ukuran dengan mouse
    overlay.addEventListener('pointerdown', (ev) => {
      const box = ev.target.closest('.dz-el');
      if (!box) { select(null); return; }
      ev.preventDefault();
      const e = find(box.dataset.id);
      if (sel !== e.id) select(e.id);
      const handle = ev.target.closest('.dz-h');
      drag = { id: e.id, mode: handle ? handle.dataset.h : 'move', sx: ev.clientX, sy: ev.clientY, o: { x: e.x, y: e.y, w: e.w, h: e.h } };
      try { overlay.setPointerCapture(ev.pointerId); } catch (_) { /* pointer sudah dilepas */ }
      stage.focus();
    });
    overlay.addEventListener('pointermove', (ev) => {
      if (!drag) return;
      const e = find(drag.id);
      if (!e) return;
      const dx = snap((ev.clientX - drag.sx) / S);
      const dy = snap((ev.clientY - drag.sy) / S);
      const o = drag.o;
      const m = drag.mode;
      if (m === 'move') { e.x = o.x + dx; e.y = o.y + dy; } else {
        if (m.includes('e')) e.w = o.w + dx;
        if (m.includes('s')) e.h = o.h + dy;
        if (m.includes('w')) { const w = Math.max(0.5, o.w - dx); e.x = o.x + o.w - w; e.w = w; }
        if (m.includes('n')) { const h = Math.max(e.type === 'line' ? 0.1 : 0.5, o.h - dy); e.y = o.y + o.h - h; e.h = h; }
      }
      clampEl(e);
      moveBox(e);
      drawProps();
      scheduleRender();
    });
    const endDrag = () => { if (drag) { drag = null; dirty = true; updatePreview(); } };
    overlay.addEventListener('pointerup', endDrag);
    overlay.addEventListener('pointercancel', endDrag);

    // Panah = geser 0,5 mm (Shift = 2 mm), Delete = hapus
    stage.addEventListener('keydown', (ev) => {
      const e = find(sel);
      if (!e) return;
      const step = ev.shiftKey ? 2 : SNAP;
      const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
      if (mv) {
        ev.preventDefault();
        e.x += mv[0];
        e.y += mv[1];
        clampEl(e);
        moveBox(e);
        drawProps();
        scheduleRender();
      } else if (ev.key === 'Delete') { ev.preventDefault(); remove(e.id); }
    });

    // Panel properti
    const props = $('#dzProps');
    props.addEventListener('input', (ev) => {
      const k = ev.target.dataset.p;
      const e = find(sel);
      if (!k || !e) return;
      if (k === 'bold') e.bold = ev.target.checked;
      else if (k === 'text') e.text = ev.target.value;
      else {
        const v = Number(ev.target.value);
        if (!Number.isFinite(v)) return;
        e[k] = k === 'size' ? Math.min(40, Math.max(3, v)) : k === 'thickness' ? Math.min(2, Math.max(0.1, v)) : v;
        // Huruf diperbesar → tinggi kotak ikut agar teks tidak terpotong
        if (k === 'size') e.h = Math.max(e.h, r2(e.size * 0.3528 * 1.15 + 0.3));
        clampEl(e);
      }
      moveBox(e);
      scheduleRender();
    });
    props.addEventListener('change', () => drawProps()); // tampilkan nilai setelah dijepit ke dalam label
    props.addEventListener('click', (ev) => {
      const pick = ev.target.closest('[data-pick]');
      if (pick) { select(pick.dataset.pick); stage.focus(); return; }
      const e = find(sel);
      if (!e) return;
      const al = ev.target.closest('[data-align]');
      if (al) { e.align = al.dataset.align; drawProps(); scheduleRender(); }
      const act = ev.target.closest('[data-act]');
      if (!act) return;
      if (act.dataset.act === 'del') remove(e.id);
      if (act.dataset.act === 'none') select(null);
      if (act.dataset.act === 'full') { e.x = 0; e.w = cell.w; clampEl(e); moveBox(e); drawProps(); scheduleRender(); }
    });

    $('#dzAdd').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-add]');
      if (b) add(b.dataset.add);
    });
    $('#dzReset').addEventListener('click', async () => {
      if (!(await confirmDialog('Reset Tata Letak', 'Kembalikan isi label ke susunan bawaan (nama, barcode, angka barcode, harga)?', { okLabel: 'Reset' }))) return;
      els = null;
      dirty = true;
      select(null);
      updatePreview();
    });

    // Designer hanya tampil saat tombol "Buka Designer Label" ditekan
    function setOpen(open) {
      $('#lbDesigner').classList.toggle('hidden', !open);
      $('#lbDesignerToggle').textContent = open ? 'Tutup Designer Label' : 'Buka Designer Label';
      if (open) {
        render();
        $('#lbDesigner').scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else select(null);
    }
    $('#lbDesignerToggle').addEventListener('click', () => setOpen(!isOpen()));
    $('#dzClose').addEventListener('click', () => setOpen(false));

    return { render, select, add, setOpen, get selected() { return sel; }, get scale() { return S; } };
  })();

  // ---------- Bagian desain (Desain Label, Pratinjau, Designer): tersembunyi sampai "Atur Desain Label" ditekan
  let dirty = false; // form desain diubah tapi belum disimpan
  const setupOpen = () => !$('#lbSetup').classList.contains('hidden');
  function setSetupOpen(open) {
    $('#lbSetup').classList.toggle('hidden', !open);
    $('#lbSetupToggle').textContent = open ? 'Tutup Desain Label' : '⚙ Atur Desain Label';
    if (open) updatePreview();
    else designer.setOpen(false);
  }
  $('#lbSetupToggle').addEventListener('click', () => setSetupOpen(!setupOpen()));

  // ---------- Pilihan Kertas saat cetak = desain tersimpan (tiap desain membawa ukuran kertasnya). Diingat per komputer.
  const PAPER_KEY = 'pos-label-paper';
  const paperDesc = (c = {}) => `${num(c.columns || 1)} kolom, ${String(c.paper_width_mm ?? '-').replace('.', ',')} × ${String(c.label_height_mm ?? '-').replace('.', ',')} mm`;
  function renderPaper() {
    let saved = null;
    try { saved = Number(window.localStorage.getItem(PAPER_KEY)) || null; } catch (_) { /* penyimpanan tidak tersedia */ }
    const pick = designs.find((d) => d.id === saved) || designs.find((d) => d.is_default) || designs[0];
    $('#lbPaper').innerHTML = designs.map((d) => `<option value="${d.id}">${esc(d.name)}${d.is_default ? ' (default)' : ''} — ${paperDesc(d.config)}</option>`).join('')
      || '<option value="">Belum ada desain label</option>';
    if (pick) $('#lbPaper').value = pick.id;
    paperInfo();
  }
  const paperDesign = () => designs.find((d) => d.id === Number($('#lbPaper').value));
  function paperInfo() {
    const d = paperDesign();
    $('#lbPaperInfo').textContent = d ? `Kertas: ${d.name} · ${paperDesc(d.config)}` : '';
  }
  $('#lbPaper').addEventListener('change', () => {
    try { window.localStorage.setItem(PAPER_KEY, $('#lbPaper').value); } catch (_) { /* abaikan */ }
    paperInfo();
    renderQueue();
  });

  function renderDesigns() {
    $('#lbDesign').innerHTML = designs.map((d) => `<option value="${d.id}">${esc(d.name)}${d.is_default ? ' (default)' : ''}</option>`).join('')
      + (current && !current.id ? '<option value="" selected>(desain baru)</option>' : '');
    if (current && current.id) $('#lbDesign').value = current.id;
  }

  function selectDesign(d) {
    dirty = false;
    current = d;
    $('#lbName').value = d.name;
    writeConfig(d.config);
    renderDesigns();
    updatePreview();
  }

  async function loadDesigns(selectId) {
    designs = await api('labels:designs');
    renderPaper();
    selectDesign(designs.find((d) => d.id === selectId) || designs.find((d) => d.is_default) || designs[0]);
  }

  let pvTimer;
  async function updatePreview() {
    try {
      const pv = await api('labels:preview', { config: readConfig(), items: queue.slice(0, 6).map((q) => ({ sku: q.product.sku })) });
      const paper = $('#lbPreviewPaper');
      paper.innerHTML = `<style>${pv.css}</style>${pv.html}`;
      paper.style.width = `${pv.widthMm}mm`;
      paper.style.height = `${pv.heightMm}mm`;
      const avail = $('.label-preview').clientWidth - 32;
      const px = pv.widthMm * 3.7795;
      paper.style.zoom = Math.max(0.5, Math.min(4, avail / px)).toFixed(2);
      const cfg = readConfig();
      const lw = (pv.widthMm - 2 * cfg.margin_mm - (cfg.columns - 1) * cfg.gap_mm) / cfg.columns;
      $('#lbPreviewInfo').textContent = `Kertas ${num(pv.widthMm)} × ${num(pv.heightMm)} mm · ${cfg.columns} kolom · ukuran tiap label ±${lw.toFixed(1).replace('.', ',')} × ${(pv.heightMm - 2 * cfg.margin_mm).toFixed(1).replace('.', ',')} mm`;
      $('#lbPreviewErr').classList.add('hidden');
      designer.render();
    } catch (e) {
      $('#lbPreviewErr').textContent = e.message;
      $('#lbPreviewErr').classList.remove('hidden');
    }
  }
  $('#view-barcode .card').addEventListener('input', () => { dirty = true; clearTimeout(pvTimer); pvTimer = setTimeout(updatePreview, 200); });

  $('#lbDesign').addEventListener('change', () => {
    const d = designs.find((x) => x.id === Number($('#lbDesign').value));
    if (d) selectDesign(d);
  });
  $('#lbNew').addEventListener('click', () => {
    selectDesign({ id: null, name: `Desain ${designs.length + 1}`, config: current ? readConfig() : {} });
    $('#lbName').focus();
    $('#lbName').select();
  });
  $('#lbSave').addEventListener('click', async () => {
    try {
      const id = await api('labels:saveDesign', { id: current && current.id, name: $('#lbName').value, config: readConfig() });
      toast('Desain label tersimpan.', 'ok');
      await loadDesigns(id);
    } catch (e) { toast(e.message, 'err', 6000); }
  });
  $('#lbDefault').addEventListener('click', async () => {
    if (!current || !current.id) { toast('Simpan desain terlebih dahulu.', 'err'); return; }
    try { await api('labels:setDefault', { id: current.id }); toast('Desain dijadikan default.', 'ok'); await loadDesigns(current.id); } catch (e) { toast(e.message, 'err'); }
  });
  $('#lbDelete').addEventListener('click', async () => {
    if (!current || !current.id) { await loadDesigns(); return; }
    if (!(await confirmDialog('Hapus Desain', `Hapus desain label <b>${esc(current.name)}</b>?`, { okLabel: 'Hapus', danger: true }))) return;
    try { await api('labels:deleteDesign', { id: current.id }); toast('Desain dihapus.', 'ok'); await loadDesigns(); } catch (e) { toast(e.message, 'err'); }
  });

  // ---------- Antrian
  function renderQueue() {
    $('#lbQueue').innerHTML = queue.length ? queue.map((q, i) => `<tr data-i="${i}">
        <td><div class="pname">${esc(q.product.name)}</div><div class="psub mono">${esc(q.product.sku)}</div></td>
        <td class="mono">${esc(q.product.barcode)}</td><td class="r">${rp(q.product.unit_price)}</td>
        <td class="c"><input type="number" min="0" max="5000" step="1" value="${q.copies}" data-act="copies" style="width:100px;text-align:center"></td>
        <td class="c"><button class="icon-btn" data-act="del" title="Hapus">✕</button></td></tr>`).join('')
      : '<tr><td colspan="5" class="empty-row">Antrian kosong. Ambil dari dokumen penerimaan atau tambah barang manual.</td></tr>';
    const total = queue.reduce((s, q) => s + q.copies, 0);
    const pd = typeof paperDesign === 'function' ? paperDesign() : null; // kolom dari Kertas yang dipilih untuk cetak
    const cols = Number((pd ? pd.config : readConfig()).columns) || 1;
    $('#lbTotal').textContent = `${num(queue.length)} barang · ${num(total)} label · ${num(Math.ceil(total / cols))} baris kertas`;
  }
  $('#lbQueue').addEventListener('change', (e) => {
    if (e.target.dataset.act !== 'copies') return;
    const q = queue[Number(e.target.closest('tr').dataset.i)];
    const n = Number(e.target.value);
    if (Number.isInteger(n) && n >= 0 && n <= 5000) q.copies = n;
    else toast('Jumlah label harus angka bulat 0–5000.', 'err');
    renderQueue();
  });
  $('#lbQueue').addEventListener('click', (e) => {
    if (e.target.dataset.act !== 'del') return;
    queue.splice(Number(e.target.closest('tr').dataset.i), 1);
    renderQueue();
    updatePreview();
  });

  function add(product, copies = 1) {
    const q = queue.find((x) => x.product.sku === product.sku);
    if (q) q.copies += copies;
    else queue.push({ product, copies });
    renderQueue();
    updatePreview();
  }
  function setQueue(items) {
    queue.length = 0;
    for (const it of items) queue.push({ product: it.product, copies: it.copies });
    renderQueue();
  }

  // Kolom Jumlah label (kursor default): Enter di Jumlah → kolom scan; Enter di scan kosong (atau *) → Jumlah;
  // setelah barang ditambah, Jumlah kembali ke 1 dan kursor kembali ke Jumlah
  const lbPicker = $('#lbPicker');
  const lbQty = $('#lbQty');
  function readLbQty() {
    const n = Number(String(lbQty.value).trim());
    if (Number.isInteger(n) && n >= 1 && n <= 5000) return n;
    sound('err');
    toast('Jumlah label harus angka bulat 1–5000.', 'err');
    lbQty.focus();
    return 0;
  }
  lbQty.addEventListener('focus', () => lbQty.select());
  lbQty.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (readLbQty()) lbPicker.focus();
  });
  lbPicker.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === '*') && !lbPicker.value.trim()) { e.preventDefault(); lbQty.focus(); }
  });
  makePicker(lbPicker, {
    onPick: (p) => {
      const n = readLbQty();
      if (!n) return;
      lbPicker.value = '';
      add(p, n);
      lbQty.value = '1';
      lbQty.focus(); // kursor default di Jumlah label (isi terpilih, langsung tertimpa ketikan)
    },
  });
  $('#lbClear').addEventListener('click', () => { queue.length = 0; renderQueue(); updatePreview(); });

  async function fillFromReception(id) {
    const r = await api('labels:fromReception', { id });
    setQueue(r.items);
    toast(`Antrian diisi dari ${r.reference_no}: ${num(r.items.reduce((s, i) => s + i.copies, 0))} label.`, 'ok');
  }
  $('#lbFromReception').addEventListener('click', async () => {
    const id = Number($('#lbReception').value);
    if (!id) { toast('Belum ada dokumen penerimaan.', 'err'); return; }
    try { await fillFromReception(id); updatePreview(); } catch (e) { toast(e.message, 'err'); }
  });

  async function loadPrinters() {
    const list = await api('printer:list').catch(() => []);
    const saved = state.settings.label_printer_name || '';
    const opts = ['<option value="">Printer default Windows</option>'].concat(list.map((p) => `<option value="${esc(p.name)}">${esc(p.displayName)}</option>`));
    if (saved && !list.some((p) => p.name === saved)) opts.push(`<option value="${esc(saved)}">${esc(saved)} (tidak terdeteksi)</option>`);
    $('#lbPrinter').innerHTML = opts.join('');
    $('#lbPrinter').value = saved;
  }
  // Printer label (per komputer): semua pengguna Cetak Barcode boleh mengganti
  $('#lbPrinter').addEventListener('change', async () => {
    const sel = $('#lbPrinter');
    try {
      state.settings = await api('printer:setLabel', { name: sel.value });
      toast(`Printer label: ${sel.value ? sel.options[sel.selectedIndex].text : 'Printer default Windows'}.`, 'ok', 3000);
    } catch (e) {
      toast(e.message, 'err');
      sel.value = state.settings.label_printer_name || ''; // kembali ke pilihan yang tersimpan
    }
  });

  $('#lbPrint').addEventListener('click', async () => {
    const items = queue.filter((q) => q.copies > 0);
    const total = items.reduce((s, q) => s + q.copies, 0);
    if (!total) { toast('Antrian kosong atau jumlah label 0.', 'err'); return; }
    if (total > 500 && !(await confirmDialog('Cetak Banyak Label', `Anda akan mencetak <b>${num(total)} label</b>. Lanjutkan?`, { okLabel: 'Cetak' }))) return;
    const btn = $('#lbPrint');
    btn.disabled = true;
    btn.textContent = 'Mencetak…';
    try {
      const paper = paperDesign();
      if (!paper) { toast('Pilih kertas / desain label dulu (Atur Desain Label → Simpan Desain).', 'err', 6000); return; }
      const r = await api('labels:print', { design_id: paper.id, items: items.map((q) => ({ sku: q.product.sku, copies: q.copies })) });
      toast(`${num(r.labels)} label dikirim ke printer (${num(r.rows)} baris, kertas ${paper.name}).`, 'ok', 6000);
      if (setupOpen() && dirty) toast('Perubahan desain yang belum disimpan tidak ikut dicetak. Simpan desain dulu bila ingin mencetak dengan perubahan.', 'warn', 8000);
    } catch (e) { toast(e.message, 'err', 8000); } finally { btn.disabled = false; btn.textContent = 'Cetak Label'; }
  });

  async function show() {
    setSetupOpen(false); // bagian desain & designer tersembunyi setiap layar dibuka
    $('#lbSetupToggle').classList.toggle('hidden', !canEditLabels()); // Kasir: cetak saja, desain label tidak bisa diubah
    // MODE DARURAT (PC Server tidak terjangkau): daftar penerimaan tidak ada, cetak dari scan / cari barang tetap jalan
    const recs = await api('labels:receptions', { limit: 50 }).catch(() => null);
    $('#lbReception').innerHTML = !recs
      ? '<option value="">Dokumen penerimaan tidak tersedia (PC Server tidak terhubung)</option>'
      : recs.length
      ? recs.map((r) => `<option value="${r.id}">${esc(r.reference_no)} · ${fmtTime(r.received_at)}</option>`).join('')
      : '<option value="">Belum ada dokumen penerimaan</option>';
    await loadPrinters();
    if (!current) await loadDesigns();
    renderQueue();
    if (!$('#modalRoot').children.length) lbQty.focus();
  }

  // Dipanggil dari menu lain: buka layar ini dengan antrian terisi
  async function openWith({ receptionId, product } = {}) {
    if (receptionId) await fillFromReception(receptionId);
    if (product) add(product, 1);
    go('barcode');
    if (receptionId) $('#lbReception').value = receptionId;
  }

  return { show, openWith, get designerScale() { return designer.scale; } };
})();

// ================================================================ 5. SHIFT
// ================================================================ Pesanan pelanggan
// Barang dipesan / belum dibawa: dibuat dari keranjang Kasir (Jadikan Pesanan). Stok baru dipotong saat diambil.
// Semua peran boleh melihat; Ambil / Batalkan / Cetak Bukti hanya Kasir & Admin.
views.orders = (() => {
  let status = 'baru';
  let list = [];
  let searchTimer = null;
  const body = $('#orBody');
  const canAct = () => ['admin', 'kasir'].includes(role());
  const zoneName = (z) => (state.meta.zones && state.meta.zones[z]) || z || '-';

  function dueInfo(o) {
    if (o.status !== 'baru') return { cls: '', tag: '' };
    const today = ymd();
    if (o.pickup_date < today) {
      const days = Math.round((new Date(`${today}T00:00:00`) - new Date(`${o.pickup_date}T00:00:00`)) / 86400000);
      return { cls: 'due-late', tag: `<span class="badge due-late">Lewat ${days} hari</span>` };
    }
    if (o.pickup_date === today) return { cls: 'due-today', tag: '<span class="badge due-today">Hari ini</span>' };
    return { cls: '', tag: '' };
  }

  function statusBadge(o) {
    if (o.status === 'diambil') return '<span class="badge st-done">Sudah diambil</span>';
    if (o.status === 'batal') {
      const dep = o.cancel_deposit === 'kembali' ? 'deposit dikembalikan' : o.cancel_deposit === 'hangus' ? 'deposit hangus' : '';
      return `<span class="badge bs">Dibatalkan</span>${dep ? ` <span class="small muted">${dep}</span>` : ''}`;
    }
    return '<span class="badge wh">Belum diambil</span>';
  }

  function render() {
    const empty = { baru: 'Tidak ada pesanan yang menunggu diambil.', diambil: 'Belum ada pesanan yang diambil.', batal: 'Tidak ada pesanan yang dibatalkan.', semua: 'Belum ada pesanan.' }[status];
    body.innerHTML = list.map((o) => {
      const d = dueInfo(o);
      return `<tr data-no="${esc(o.order_no)}" class="${d.cls}">
        <td class="mono">${esc(o.order_no)}</td>
        <td><div class="pname">${esc(o.customer_name)}</div>${o.customer_phone ? `<div class="psub mono">${esc(o.customer_phone)}</div>` : ''}</td>
        <td class="muted">${fmtTime(o.created_at)}</td>
        <td><b>${fmtYmd(o.pickup_date)}</b> ${d.tag}</td>
        <td class="r">${num(o.qty)}</td><td class="r">${rp(o.total)}</td><td class="r">${rp(o.deposit)}</td>
        <td class="r"><b>${o.status === 'baru' ? rp(o.remaining) : '-'}</b></td>
        <td>${statusBadge(o)}</td>
        <td><div class="btn-row"><button class="btn sm ghost" data-act="detail">Detail</button>${o.status === 'baru' && canAct() && o.remaining > 0 ? '<button class="btn sm ghost" data-act="deposit" title="Tambah deposit (barang belum diambil)">+ Deposit</button>' : ''}${o.status === 'baru' && canAct() ? '<button class="btn sm primary" data-act="take">Ambil</button>' : ''}</div></td></tr>`;
    }).join('') || `<tr><td colspan="10" class="empty-row">${empty}</td></tr>`;
    const open = list.filter((o) => o.status === 'baru');
    $('#orCount').textContent = list.length
      ? `${num(list.length)} pesanan${open.length ? ` · belum diambil ${num(open.length)} (sisa bayar ${rp(open.reduce((s, o) => s + o.remaining, 0))}, deposit ${rp(open.reduce((s, o) => s + o.deposit, 0))})` : ''}`
      : '';
  }

  async function load() {
    try {
      list = await api('orders:list', { status, q: $('#orSearch').value });
    } catch (e) {
      list = [];
      body.innerHTML = `<tr><td colspan="10" class="empty-row">${esc(e.message)}</td></tr>`;
      $('#orCount').textContent = '';
      return;
    }
    render();
  }

  $('#orTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-st]');
    if (!b) return;
    status = b.dataset.st;
    $$('#orTabs [data-st]').forEach((x) => x.classList.toggle('active', x === b));
    load();
  });
  $('#orSearch').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(load, 250); });
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const no = b.closest('tr').dataset.no;
    if (b.dataset.act === 'detail') openDetail(no);
    if (b.dataset.act === 'take') openTake(no);
    if (b.dataset.act === 'deposit') openAddDeposit(no);
  });

  function itemsTable(o) {
    return `<table class="receipt-lines">${o.items.map((l) => `<tr><td>${esc(l.name)}</td><td class="r muted">${num(l.qty)} × ${rp(l.unit_price)}</td><td class="r">${rp(l.line_total)}</td></tr>`).join('')}</table>`;
  }

  async function openDetail(order_no) {
    let o;
    try { o = await api('orders:get', { order_no }); } catch (e) { toast(e.message, 'err'); return; }
    if (!o) { toast('Pesanan tidak ditemukan.', 'err'); load(); return; }
    const info = [
      ['Pelanggan', esc(o.customer_name)], ['No. HP', esc(o.customer_phone || '-')],
      ['Tgl pesan', fmtTime(o.created_at)], ['Ambil tgl', `${fmtYmd(o.pickup_date)} ${dueInfo(o).tag}`],
      ['Dicatat oleh', esc(o.created_by || '-')], ['Status', statusBadge(o)],
    ];
    if (o.status === 'diambil') {
      info.push(['Diambil', fmtTime(o.done_at)], ['Nota', `<span class="mono">${esc(o.receipt_no || '-')}</span>`],
        ['Stok dari', esc(zoneName(o.pickup_zone))], ['Kasir', esc(o.done_by || '-')]);
    }
    if (o.status === 'batal') {
      info.push(['Dibatalkan', fmtTime(o.done_at)], ['Deposit', o.cancel_deposit === 'kembali' ? 'Dikembalikan' : o.cancel_deposit === 'hangus' ? 'Hangus' : '-'],
        ['Disetujui', esc(o.cancel_approved_by || '-')], ['Diminta', esc(o.done_by || '-')]);
    }
    const open = o.status === 'baru';
    modal({
      title: `Pesanan ${o.order_no}`,
      wide: true,
      body: `<dl class="or-info">${info.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
        ${o.status === 'batal' && o.cancel_reason ? `<div class="alert warn" style="margin-bottom:10px">Alasan batal: ${esc(o.cancel_reason)}</div>` : ''}
        ${String(o.notes || '').trim() ? `<div class="alert note" style="margin-bottom:10px">Catatan: ${esc(o.notes)}</div>` : ''}
        ${itemsTable(o)}
        <div class="kv"><span>Total</span><b>${rp(o.total)}</b></div>
        <div class="kv"><span>Deposit</span><b>${rp(o.deposit)}</b></div>
        ${(o.deposits || []).length > 1 ? `<div class="muted small" style="margin:2px 0 6px">Riwayat deposit: ${o.deposits.map((x) => `${fmtTime(x.created_at)} ${rp(x.amount)}${x.created_by ? ` (${esc(x.created_by)})` : ''}`).join(' · ')}</div>` : ''}
        ${open ? `<div class="kv total-line"><span>Sisa bayar saat diambil</span><span>${rp(o.remaining)}</span></div>` : ''}`,
      actions: [
        // Bukti sudah tercetak saat pesanan dibuat: cetak lagi dari daftar = cetak ulang (PIN)
        ...(canAct() ? [{ label: 'Cetak Ulang Bukti', kind: 'ghost', onClick: ({ close }) => { close(); reprintProof(o.order_no); } }] : []),
        ...(canAct() && open && o.remaining > 0 ? [{ label: 'Tambah Deposit', kind: 'ghost', onClick: ({ close }) => { close(); openAddDeposit(o.order_no); } }] : []),
        ...(canAct() && open ? [{ label: 'Batalkan Pesanan', kind: 'danger', onClick: ({ close }) => { close(); openCancel(o); } }] : []),
        ...(canAct() && open ? [{ label: 'Ambil Barang', kind: 'primary', onClick: ({ close }) => { close(); openTake(o.order_no); } }] : []),
        { label: 'Tutup', kind: canAct() && open ? 'ghost' : 'primary' },
      ],
    });
  }

  // Barang pesanan diambil: pilih stok sumber, lunasi sisa bayar → tercatat sebagai penjualan shift ini & nota tercetak
  // Tambah deposit (barang belum diambil): uang masuk laci shift ini, sisa bayar berkurang, bukti tambah deposit tercetak
  async function openAddDeposit(order_no) {
    if (!state.shift) await refreshShift().catch(() => null);
    if (!state.shift) { sound('err'); toast('Shift belum dibuka. Buka shift di menu Kasir dulu.', 'err'); return; }
    if (state.connected === false) { sound('err'); toast('Tambah deposit tidak bisa saat terputus dari PC Server.', 'err'); return; }
    let o;
    try { o = await api('orders:get', { order_no }); } catch (e) { toast(e.message, 'err'); return; }
    if (!o || o.status !== 'baru') { toast(o ? 'Pesanan ini sudah tidak menunggu diambil.' : 'Pesanan tidak ditemukan.', 'err'); load(); return; }
    if (o.remaining <= 0) { toast('Pesanan ini sudah lunas.', 'err'); return; }
    const rest = o.remaining;
    const half = Math.ceil(rest / 2 / 1000) * 1000;
    const quick = [];
    if (half > 0 && half < rest) quick.push(['50% sisa', half]);
    for (const v of [50000, 100000, 200000]) if (v < rest && !quick.some((q) => q[1] === v)) quick.push([rp(v), v]);
    quick.push(['Lunas', rest]);
    modal({
      title: `Tambah Deposit — ${o.order_no}`,
      body: `<p class="muted small" style="margin-top:0"><b>${esc(o.customer_name)}</b> · diambil ${fmtYmd(o.pickup_date)}. Uang masuk laci shift ini (bukan omset).
          Barang tetap belum diambil; stok belum dipotong.</p>
        <div class="kv"><span>Total pesanan</span><b>${rp(o.total)}</b></div>
        <div class="kv"><span>Deposit sudah dibayar</span><b>${rp(o.deposit)}</b></div>
        <div class="kv"><span>Sisa bayar</span><b>${rp(rest)}</b></div>
        <div class="field" style="margin-top:10px"><label>Tambah deposit *</label><input id="adAmt" class="money" inputmode="numeric" autocomplete="off" placeholder="0">
          <div class="quick-cash" id="adQuick">${quick.map(([l, v]) => `<button data-v="${v}">${l}</button>`).join('')}</div></div>
        <div class="change-row"><span>Sisa bayar saat diambil</span><strong id="adRest">${rp(rest)}</strong></div>`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: 'Simpan Deposit',
          kind: 'primary',
          onClick: async ({ close, el, btn }) => {
            const amount = moneyVal($('#adAmt', el));
            if (amount <= 0) { sound('err'); toast('Isi jumlah tambah deposit.', 'err'); $('#adAmt', el).focus(); return; }
            if (amount > rest) { sound('err'); toast(`Tambah deposit melebihi sisa bayar (${rp(rest)}).`, 'err'); $('#adAmt', el).focus(); return; }
            btn.disabled = true;
            try {
              const r = await api('orders:addDeposit', { order_no: o.order_no, amount });
              close();
              sound('ok');
              toast(`Deposit ${rp(r.added)} ditambahkan ke ${r.order_no}. ${r.remaining > 0 ? `Sisa bayar ${rp(r.remaining)}.` : 'Pesanan sudah lunas.'}`, 'ok', 7000);
              if (r.print_error) { sound('err'); toast(r.print_error, 'err', 8000); }
              load();
            } catch (e) {
              btn.disabled = false;
              sound('err');
              toast(e.message, 'err', 7000);
            }
          },
        },
      ],
      onOpen: (el) => {
        const amt = $('#adAmt', el);
        const upd = () => {
          const v = moneyVal(amt);
          const out = $('#adRest', el);
          out.textContent = v > rest ? `Lebih ${rp(v - rest)}` : rp(rest - v);
          out.classList.toggle('neg', v > rest);
        };
        bindMoney(amt);
        amt.addEventListener('input', upd);
        amt.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('.modal-foot .btn.primary', el).click(); } });
        $('#adQuick', el).addEventListener('click', (e) => {
          const b = e.target.closest('[data-v]');
          if (!b) return;
          setMoney(amt, Number(b.dataset.v));
          upd();
          amt.focus();
        });
        amt.focus();
      },
    });
  }

  async function openTake(order_no) {
    if (!state.shift) await refreshShift().catch(() => null);
    if (!state.shift) { sound('err'); toast('Shift belum dibuka. Buka shift di menu Kasir dulu.', 'err'); return; }
    let o;
    try { o = await api('orders:get', { order_no }); } catch (e) { toast(e.message, 'err'); return; }
    if (!o || o.status !== 'baru') { toast(o ? 'Pesanan ini sudah tidak menunggu diambil.' : 'Pesanan tidak ditemukan.', 'err'); load(); return; }
    const stock = await Promise.all(o.items.map((i) => api('products:get', { sku: i.sku }).catch(() => null)));
    const field = { floor: 'floor_stock', warehouse: 'warehouse_stock' };
    const lacking = (zone) => o.items.filter((i, k) => !stock[k] || stock[k][field[zone]] < i.qty);
    const defZone = !lacking('floor').length ? 'floor' : !lacking('warehouse').length ? 'warehouse' : 'floor';
    const cell = (i, k, zone) => {
      const have = stock[k] ? stock[k][field[zone]] : 0;
      return `<td class="c"><span class="badge ${zone === 'floor' ? 'floor' : 'wh'} ${have < i.qty ? 'zero' : 'ok'}">${num(have)}</span></td>`;
    };
    const rest = o.remaining;
    const quick = [];
    quick.push(['Uang Pas', rest]);
    for (const d of [5000, 10000, 20000, 50000, 100000]) {
      const v = Math.ceil(rest / d) * d;
      if (v > rest && !quick.some((q) => q[1] === v)) quick.push([rp(v), v]);
    }
    modal({
      title: `Ambil Pesanan ${o.order_no}`,
      wide: true,
      body: `<p class="muted small" style="margin-top:0">Atas nama <b>${esc(o.customer_name)}</b>${o.customer_phone ? ` (${esc(o.customer_phone)})` : ''}.
          Barang dipotong dari stok yang dipilih lalu tercatat sebagai penjualan di shift ini (omset penuh ${rp(o.total)}), dan nota tercetak.</p>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Barang</th><th class="r">Biji</th><th class="r">Subtotal</th><th class="c">${esc(zoneName('floor'))}</th><th class="c">${esc(zoneName('warehouse'))}</th></tr></thead><tbody>
          ${o.items.map((i, k) => `<tr><td>${esc(i.name)}</td><td class="r">${num(i.qty)}</td><td class="r">${rp(i.line_total)}</td>${cell(i, k, 'floor')}${cell(i, k, 'warehouse')}</tr>`).join('')}
        </tbody></table></div>
        <div class="row-2" style="margin-top:12px">
          <div>
            <div class="field"><label>Barang diambil dari *</label>
              <select id="tkZone"><option value="floor">${esc(zoneName('floor'))}</option><option value="warehouse">${esc(zoneName('warehouse'))}</option></select>
              <div class="hint" id="tkHint"></div></div>
            <div class="kv"><span>Total</span><b>${rp(o.total)}</b></div>
            <div class="kv"><span>Deposit (sudah dibayar)</span><b>${rp(o.deposit)}</b></div>
            <div class="kv total-line"><span>Sisa bayar</span><span>${rp(rest)}</span></div>
          </div>
          <div>
            <div class="field"><label>Uang diterima</label><input id="tkCash" class="money big-input" inputmode="numeric" autocomplete="off" placeholder="0">
              <div class="quick-cash" id="tkQuick">${quick.slice(0, 4).map(([l, v]) => `<button data-v="${v}">${l}</button>`).join('')}</div></div>
            <div class="change-row"><span>Kembalian</span><strong id="tkChange">Rp 0</strong></div>
          </div>
        </div>`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: 'Selesaikan Pengambilan',
          kind: 'primary',
          onClick: async ({ close, el, btn }) => {
            const cash = moneyVal($('#tkCash', el));
            if (cash < rest) { sound('err'); toast(`Uang diterima kurang ${rp(rest - cash)}.`, 'err'); $('#tkCash', el).focus(); return; }
            btn.disabled = true;
            try {
              const r = await api('orders:complete', { order_no: o.order_no, zone: $('#tkZone', el).value, cash_received: cash });
              close();
              showTaken(r);
              if (r.print_error) { sound('err'); toast(r.print_error, 'err', 8000); }
              if (r.short && r.short.length) {
                toast(`${r.short.length} barang display tokonya habis (${r.short.map((s) => `${s.name}: ${s.floor_stock}`).join(', ')}) — sudah masuk Saran Restock gudang.`, 'warn', 9000);
              }
              load();
              refreshOrderBadge();
            } catch (err) {
              btn.disabled = false;
              sound('err');
              toast(err.message, 'err', 7000);
            }
          },
        },
      ],
      onOpen: (el) => {
        const zone = $('#tkZone', el);
        const cashIn = $('#tkCash', el);
        zone.value = defZone;
        const hint = () => {
          const miss = lacking(zone.value);
          $('#tkHint', el).innerHTML = miss.length
            ? `<span style="color:var(--red)">Stok ${esc(zoneName(zone.value))} tidak cukup: ${miss.map((i) => esc(i.name)).join(', ')}. Tetap bisa disimpan; stoknya menjadi minus.</span>`
            : '';
        };
        const change = () => {
          const c = moneyVal(cashIn);
          const out = $('#tkChange', el);
          out.textContent = c - rest < 0 ? `Kurang ${rp(rest - c)}` : rp(c - rest);
          out.classList.toggle('neg', c - rest < 0);
        };
        bindMoney(cashIn);
        cashIn.addEventListener('input', change);
        cashIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('.modal-foot .btn.primary', el).click(); } });
        $('#tkQuick', el).addEventListener('click', (e) => {
          const b = e.target.closest('[data-v]');
          if (!b) return;
          setMoney(cashIn, Number(b.dataset.v));
          change();
          cashIn.focus();
        });
        zone.addEventListener('change', hint);
        if (rest === 0) setMoney(cashIn, 0);
        hint();
        change();
        cashIn.focus();
      },
    });
  }

  function showTaken(r) {
    sound('ok');
    const rc = r.receipt;
    modal({
      title: `Pesanan Diambil — ${rc.receipt_no}`,
      body: `<div class="alert ok" style="text-align:center">
          <div class="muted small">Kembalian</div><div style="font-size:34px;font-weight:800">${rp(rc.change)}</div>
          <div class="small">Total ${rp(rc.total)} · Deposit ${rp(rc.deposit)} · Diterima ${rp(rc.cash_received)}</div></div>
        <table class="receipt-lines">${rc.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="r muted">${num(l.qty)} × ${rp(l.unit_price)}</td><td class="r">${rp(l.line_total)}</td></tr>`).join('')}</table>`,
      actions: [
        // Nota sudah tercetak otomatis → tanpa tombol cetak (cetak ulang lewat Laporan Shift, perlu PIN)
        ...(state.settings.auto_print === '0' || r.print_error ? [{ label: 'Cetak Nota', kind: 'ghost', onClick: ({ close, btn }) => printNota(rc, close, btn) }] : []),
        { label: 'Selesai', kind: 'primary' },
      ],
    });
  }

  // Batal pesanan: stok tidak berubah; deposit dikembalikan (keluar dari laci shift ini) atau hangus. Perlu PIN.
  function openCancel(o) {
    modal({
      title: `Batalkan Pesanan ${o.order_no}`,
      body: `<div class="alert warn" style="margin-bottom:10px">Pesanan <b>${esc(o.customer_name)}</b> (${rp(o.total)}) dibatalkan. Stok tidak berubah.
          Perlu persetujuan <b>PIN Admin</b> atau <b>PIN Pembatalan</b> (kepala toko).</div>
        ${o.deposit > 0 ? `<div class="field"><label>Deposit ${rp(o.deposit)} *</label><select id="ocDep">
            <option value="">— pilih —</option>
            <option value="kembali">Dikembalikan ke pelanggan (uang keluar dari laci shift ini)</option>
            <option value="hangus">Hangus (tidak dikembalikan)</option></select></div>` : '<p class="muted small">Pesanan ini tanpa deposit.</p>'}
        <div class="row-2">
          <div class="field"><label>Alasan pembatalan *</label><input id="ocReason" maxlength="200" placeholder="Contoh: pelanggan tidak jadi / barang tidak tersedia"></div>
          <div class="field"><label>PIN Admin / PIN Pembatalan *</label><input id="ocPin" type="password" inputmode="numeric" maxlength="12" autocomplete="off"></div>
        </div>`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: 'Batalkan Pesanan',
          kind: 'danger',
          onClick: async ({ close, el, btn }) => {
            const dep = $('#ocDep', el);
            if (dep && !dep.value) { sound('err'); toast('Pilih deposit dikembalikan atau hangus.', 'err'); dep.focus(); return; }
            btn.disabled = true;
            try {
              const r = await api('orders:cancel', {
                order_no: o.order_no, reason: $('#ocReason', el).value, approver_pin: $('#ocPin', el).value, deposit_action: dep ? dep.value : null,
              });
              close();
              const msg = r.cancel_deposit === 'kembali' ? ` Kembalikan deposit ${rp(r.deposit)} ke pelanggan.` : r.cancel_deposit === 'hangus' ? ' Deposit hangus.' : '';
              toast(`Pesanan ${r.order_no} dibatalkan.${msg}`, 'ok', 8000);
              load();
              refreshOrderBadge();
            } catch (err) {
              btn.disabled = false;
              sound('err');
              toast(err.message, 'err', 7000);
              if (/PIN/.test(err.message)) { $('#ocPin', el).value = ''; $('#ocPin', el).focus(); }
            }
          },
        },
      ],
      onOpen: (el) => {
        const order = ['#ocDep', '#ocReason', '#ocPin'].map((s) => $(s, el)).filter(Boolean);
        order[0].focus();
        order.forEach((f, i) => f.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          if (order[i + 1]) order[i + 1].focus();
          else $('.modal-foot .btn.danger', el).click();
        }));
      },
    });
  }

  function show() {
    load();
    refreshOrderBadge();
  }

  return { show, load };
})();

views.shift = (() => {
  const root = $('#shiftContent');
  // Kasir & Admin: kirim penjualan + stok terbaru ke kantor sekarang (di PC kasir diteruskan ke PC server)
  $('#shSendMb').addEventListener('click', async () => {
    const btn = $('#shSendMb');
    btn.disabled = true;
    btn.textContent = 'Memuat…';
    try {
      await api('mb:sendSales');
      toast('Data diperbarui.', 'ok', 3000);
      show();
    } catch (e) { toast(e.message, 'err', 8000); } finally { btn.disabled = false; btn.textContent = 'Refresh'; }
  });

  // Isi satu struk shift berjalan + tombol cetak ulang / batalkan. ref = { receipt_no }, row = baris di daftar transaksi
  function showReceipt(lines, ref, row = {}) {
    const canVoid = !row.void_no && !row.void_of && state.connected !== false;
    modal({
      title: `Struk ${ref.receipt_no}`,
      body: `${row.void_no ? `<div class="alert warn" style="margin-bottom:10px">Nota ini <b>sudah dibatalkan</b> (${esc(row.void_no)}).</div>` : ''}
        ${row.void_of ? `<div class="alert warn" style="margin-bottom:10px">Nota pembatalan untuk <b>${esc(row.void_of)}</b>.</div>` : ''}
        <table class="receipt-lines">${lines.map((l) => `<tr><td>${esc(l.product_name)}</td><td class="r muted">${num(l.qty_sold)} × ${rp(l.unit_price)}</td><td class="r">${rp(l.line_total)}</td></tr>`).join('')}</table>
        <div class="kv total-line"><span>Total (${esc(lines[0]?.payment_method || '')})</span><span>${rp(lines.reduce((a, l) => a + l.line_total, 0))}</span></div>`,
      actions: [
        {
          label: 'Cetak Ulang Nota',
          kind: 'ghost',
          onClick: ({ close }) => { close(); reprintNota(ref.receipt_no); },
        },
        ...(canVoid ? [{ label: 'Batalkan Nota', kind: 'danger', onClick: ({ close }) => { close(); openVoidForm(lines, ref.receipt_no); } }] : []),
        { label: 'Tutup', kind: 'primary' },
      ],
    });
  }

  // Batal nota: kasir mengisi alasan & stok tujuan, Admin menyetujui dengan PIN. Nota asli tidak dihapus;
  // pembatalan dicatat sebagai nota baru BTL-... (omset, uang tunai, dan stok terkoreksi).
  function openVoidForm(lines, receipt_no) {
    const total = lines.reduce((a, l) => a + l.line_total, 0);
    modal({
      title: `Batalkan Nota ${receipt_no}`,
      wide: true,
      body: `<div class="alert warn" style="margin-bottom:10px">Nota asli tidak dihapus. Pembatalan dicatat sebagai nota baru: omset &amp; uang tunai berkurang
          <b>${rp(total)}</b> dan barang kembali ke stok yang dipilih. Perlu persetujuan <b>PIN Admin</b> atau <b>PIN Pembatalan</b> (kepala toko).</div>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Barang</th><th class="r">Biji</th><th class="r">Subtotal</th><th>Kembali ke</th></tr></thead><tbody>
        ${lines.map((l) => `<tr><td>${esc(l.product_name)}</td><td class="r">${num(l.qty_sold)}</td><td class="r">${rp(l.line_total)}</td>
          <td><select data-void-sku="${esc(l.sku)}"><option value="floor">Display Toko (masih bagus)</option><option value="damaged">Gudang BS (rusak)</option></select></td></tr>`).join('')}
        </tbody></table></div>
        <div class="row-2" style="margin-top:12px">
          <div class="field"><label>Alasan pembatalan *</label><input id="vdReason" maxlength="200" placeholder="Contoh: salah input / pelanggan batal beli"></div>
          <div class="field"><label>PIN Admin / PIN Pembatalan *</label><input id="vdPin" type="password" inputmode="numeric" maxlength="12" autocomplete="off"></div>
        </div>`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: 'Batalkan Nota',
          kind: 'danger',
          onClick: async ({ close, el, btn }) => {
            const items = [...el.querySelectorAll('[data-void-sku]')].map((s) => ({ sku: s.dataset.voidSku, destination: s.value }));
            btn.disabled = true;
            try {
              const r = await api('receipt:void', { receipt_no, reason: $('#vdReason', el).value, approver_pin: $('#vdPin', el).value, items });
              close();
              toast(`Nota ${receipt_no} dibatalkan (${r.receipt_no}). Uang dikembalikan ${rp(r.total)}.`, 'ok', 8000);
              if (state.settings.auto_print !== '0') api('receipt:print', r).catch((err) => toast(err.message, 'err', 8000));
              show();
            } catch (err) {
              btn.disabled = false;
              toast(err.message, 'err', 7000);
              if (/PIN/.test(err.message)) { $('#vdPin', el).value = ''; $('#vdPin', el).focus(); }
            }
          },
        },
      ],
      onOpen: (el) => {
        $('#vdReason', el).focus();
        $('#vdReason', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#vdPin', el).focus(); } });
        $('#vdPin', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('.modal-foot .btn.danger', el).click(); } });
      },
    });
  }

  // Uang pesanan (deposit) di laci shift ini: deposit bukan omset, jadi uang tunai di laci dihitung terpisah
  function orderCashRows(o) {
    if (!o || !(o.deposit_in || o.deposit_used || o.refunded || o.forfeited)) return '';
    return [['Deposit pesanan masuk', o.deposit_in, '+'], ['Deposit terpakai (pesanan diambil)', o.deposit_used, '−'],
      ['Deposit dikembalikan', o.refunded, '−'], ['Deposit hangus (tetap di laci)', o.forfeited, '']]
      .filter(([, v]) => v).map(([k, v, sign]) => `<div class="kv"><span>${k}</span><b>${sign ? `${sign} ` : ''}${rp(v)}</b></div>`).join('')
      + `<div class="kv total-line"><span>Uang tunai di laci</span><span>${rp(o.cash_total)}</span></div>`;
  }

  function checksCard(checks) {
    if (!checks || !checks.length) return '';
    return `<div class="card">
        <h2>Transaksi Mode Darurat — Perlu Dicek</h2>
        <p class="muted small">Saat transaksi darurat dikirim, display toko di PC Server tidak cukup. Transaksi tetap dicatat dan display toko dibiarkan minus.
          Cek fisik rak, catat Mutasi / Penerimaan bila perlu, lalu tandai sudah dicek.</p>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>No. Struk</th><th>Waktu</th><th class="r">Total</th><th>Catatan</th><th></th></tr></thead><tbody id="shChecks">
          ${checks.map((c) => `<tr><td class="mono">${esc(c.receipt_no)}</td><td class="muted">${fmtTime(c.created_at)}</td><td class="r">${rp(c.total)}</td>
            <td class="small">${c.notes.map(esc).join('<br>')}</td><td>${role() === 'admin' ? `<button class="btn sm ghost" data-chk="${esc(c.receipt_no)}">Sudah Dicek</button>` : ''}</td></tr>`).join('')}
        </tbody></table></div>
      </div>`;
  }

  async function show() {
    if (state.connected === false && state.emergency) {
      const em = state.emergency;
      root.innerHTML = `<div class="card" style="max-width:640px"><h2>Laporan Shift belum tersedia</h2>
        <p>PC Server tidak terhubung (MODE DARURAT). Laporan shift dan tutup kasir bisa dibuka lagi setelah koneksi kembali.</p>
        ${em.pending ? `<div class="alert warn">${num(em.pending)} transaksi MODE DARURAT (${rp(em.pending_total)}) menunggu dikirim ke PC Server.</div>` : ''}</div>`;
      return;
    }
    await refreshShift();
    if (!state.shift) {
      root.innerHTML = '<div class="card" style="max-width:440px" id="shOpen"></div>';
      openShiftForm($('#shOpen'), () => show());
      return;
    }
    const s = await api('shift:summary');
    const sh = s.shift;
    root.innerHTML = `
      <div class="stats">
        <div class="stat hl"><div class="lbl">Total Omset Shift</div><div class="val">${rp(s.totals.revenue)}</div></div>
        <div class="stat"><div class="lbl">Jumlah Transaksi</div><div class="val">${num(s.totals.receipts)}</div></div>
        <div class="stat"><div class="lbl">Barang Terjual</div><div class="val">${num(s.totals.qty)} <span class="small muted">Biji</span></div></div>
        <div class="stat"><div class="lbl">Kasir</div><div class="val" style="font-size:18px">${esc(sh.cashier_name)}</div><div class="muted small">Mulai ${fmtTime(sh.shift_start)}</div></div>
      </div>
      <div class="grid-2">
        <div class="card">
          <h2>Omset per Metode Pembayaran</h2>
          ${s.byMethod.length ? s.byMethod.map((m) => `<div class="kv"><span>${esc(m.method)} <span class="muted small">(${num(m.receipts)} transaksi)</span></span><b>${rp(m.total)}</b></div>`).join('') : '<div class="muted">Belum ada penjualan.</div>'}
          <h2 class="mt">Barang Terjual</h2>
          <div class="tbl-wrap" style="max-height:300px"><table class="tbl"><thead><tr><th>Barang</th><th class="r">Biji</th><th class="r">Total</th></tr></thead><tbody>
            ${s.byItem.map((i) => `<tr><td><div class="pname">${esc(i.name)}</div><div class="psub mono">${esc(i.sku)}</div></td><td class="r">${num(i.qty)}</td><td class="r">${rp(i.total)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty-row">Belum ada penjualan.</td></tr>'}
          </tbody></table></div>
        </div>
        <div class="card">
          <h2>Tutup Shift / Cetak Rekap</h2>
          <div class="kv"><span>Penjualan tunai</span><b>${rp(s.cashSales)}</b></div>
          ${orderCashRows(s.orders)}
          <div class="field"><label>Catatan Kasir <span class="muted">(opsional)</span></label><input id="shNotes" maxlength="300" placeholder="Contoh: ada uang palsu Rp 50.000"></div>
          <button class="btn primary xl" id="shClose">Tutup Shift</button>
        </div>
      </div>
      ${checksCard(s.offline && s.offline.checks)}
      <div class="card">
        <h2>Transaksi Shift Ini</h2>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Waktu</th><th>No. Struk</th><th>Metode</th><th class="r">Biji</th><th class="r">Total</th><th></th></tr></thead><tbody id="shReceipts">
          ${s.receipts.map((r) => `<tr><td class="muted">${fmtTime(r.created_at)}</td><td class="mono">${esc(r.receipt_no)}${r.void_no ? ' <span class="badge bs">Dibatalkan</span>' : ''}${r.void_of ? ` <span class="badge wh">Pembatalan</span> <span class="small muted">${esc(r.void_of)}</span>` : ''}</td><td>${esc(r.payment_method)}</td><td class="r">${num(r.qty)}</td><td class="r"><b>${rp(r.total)}</b></td>
            <td><button class="btn sm ghost" data-r="${esc(r.receipt_no)}">Detail</button></td></tr>`).join('') || '<tr><td colspan="6" class="empty-row">Belum ada transaksi.</td></tr>'}
        </tbody></table></div>
      </div>`;


    if ($('#shChecks')) {
      $('#shChecks').addEventListener('click', async (e) => {
        const b = e.target.closest('[data-chk]');
        if (!b) return;
        try { await api('offline:markChecked', { receipt_no: b.dataset.chk }); toast('Ditandai sudah dicek.', 'ok'); show(); } catch (err) { toast(err.message, 'err'); }
      });
    }

    $('#shReceipts').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-r]');
      if (!b) return;
      showReceipt(await api('shift:receipt', { receipt_no: b.dataset.r }), { receipt_no: b.dataset.r }, s.receipts.find((x) => x.receipt_no === b.dataset.r));
    });

    $('#shClose').addEventListener('click', async () => {
      if (views.checkout.hasItems()) { toast('Masih ada barang di keranjang kasir. Selesaikan atau kosongkan dulu.', 'err'); return; }
      const draftCount = (await api('drafts:list').catch(() => [])).length;
      const ok = await confirmDialog('Tutup Shift', `Tutup shift <b>${esc(sh.cashier_name)}</b> dengan omset <b>${rp(s.totals.revenue)}</b>?<br><br>
        Master barang dan stok tidak berubah.
        ${draftCount ? `<br><br><span class="badge bs">Perhatian</span> Masih ada <b>${draftCount} draft penjualan</b> belum dibayar di komputer ini (tidak ikut dihitung di laporan).` : ''}`, { okLabel: 'Tutup Shift' });
      if (!ok) return;
      const prog = modal({ title: 'Menutup Shift…', body: '<p>Mohon tunggu, jangan tutup aplikasi.</p>', dismissable: false });
      try {
        const r = await api('shift:close', { notes: $('#shNotes').value });
        prog.close();
        await refreshShift();
        modal({
          title: 'Shift Berhasil Ditutup',
          body: `<p>Omset ${rp(r.revenue)} dari ${num(r.receipts)} transaksi.</p>
            ${r.recap_print_error ? `<div class="alert warn">Rekap shift gagal dicetak: ${esc(r.recap_print_error)}</div>` : ''}`,
          actions: [
            {
              label: state.settings.auto_print !== '0' && !r.recap_print_error ? 'Cetak Ulang Rekap' : 'Cetak Rekap',
              kind: 'ghost',
              onClick: async ({ btn }) => {
                btn.disabled = true;
                try { await api('shift:printRecap', { recap: r.recap }); toast('Rekap shift dicetak.', 'ok'); } catch (err) { toast(err.message, 'err', 8000); } finally { btn.disabled = false; }
              },
            },
            { label: 'Selesai', kind: 'primary', onClick: ({ close }) => { close(); show(); } },
          ],
        });
      } catch (e) {
        prog.close();
        modal({
          title: 'Tutup Shift Gagal',
          body: `<div class="alert danger">${esc(e.message)}</div><p>Shift <b>belum ditutup</b>; semua penjualan shift masih ada. Periksa menu Pengaturan, lalu coba lagi.</p>`,
          actions: [{ label: 'Buka Pengaturan', kind: 'ghost', onClick: ({ close }) => { close(); go('settings'); } }, { label: 'Tutup', kind: 'primary' }],
        });
      }
    });
  }
  return { show };
})();

// ================================================================ Mode komputer (Mandiri / Server / Kasir)
const modeCard = (() => {
  let info = null;
  const LABEL = { standalone: 'Mandiri', server: 'Server (menyimpan database)', client: 'Terhubung ke Server' };
  const selected = () => ($('input[name="mdMode"]:checked') || {}).value || 'standalone';

  function renderPanels() {
    const m = selected();
    $('#mdServer').classList.toggle('hidden', m !== 'server');
    $('#mdClient').classList.toggle('hidden', m !== 'client');
  }
  $('#mdModes').addEventListener('change', renderPanels);

  async function load() {
    info = await api('device:get');
    $$('input[name="mdMode"]').forEach((r) => { r.checked = r.value === info.mode; });
    $('#mdIps').textContent = info.addresses.join(' / ') || '(tidak ada jaringan)';
    $('#mdServerPort').value = info.server_port;
    $('#mdKey').textContent = info.server_pair_key || '(dibuat saat disimpan)';
    $('#mdHost').value = info.server_host || '';
    $('#mdPort').value = info.server_port;
    $('#mdPair').value = info.pair_key || '';
    $('#mdCurrent').textContent = `Mode saat ini: ${LABEL[info.mode]}`;
    $('#mdTestResult').textContent = '';
    renderPanels();
    // Cadangkan / pulihkan hanya di PC pemilik database
    ['#stBackup', '#stRestore', '#stOpenData', '#stOpenReports', '#stReset'].forEach((s) => { $(s).disabled = info.mode === 'client'; });
  }

  $('#mdNewKey').addEventListener('click', async () => {
    if (!(await confirmDialog('Buat Kode Baru', 'Komputer yang sudah terhubung harus memasukkan kode baru. Lanjutkan?', { okLabel: 'Buat Kode Baru' }))) return;
    try { info = await api('device:newKey'); $('#mdKey').textContent = info.server_pair_key; toast('Kode pasangan baru dibuat.', 'ok'); } catch (e) { toast(e.message, 'err'); }
  });

  $('#mdTest').addEventListener('click', async () => {
    const out = $('#mdTestResult');
    out.className = 'small muted';
    out.textContent = 'Menghubungi PC Server…';
    try {
      const r = await api('device:test', { host: $('#mdHost').value, port: $('#mdPort').value, key: $('#mdPair').value });
      out.className = 'small diff-pos';
      out.textContent = `✓ Terhubung ke "${r.store_name}"`;
    } catch (e) {
      out.className = 'small diff-neg';
      out.textContent = e.message;
    }
  });

  // Cari PC Server di jaringan toko: daftar komputer yang menjalankan POS mode Server, yang kode pasangannya cocok di atas
  $('#mdFind').addEventListener('click', async () => {
    const out = $('#mdTestResult');
    const box = $('#mdFound');
    const btn = $('#mdFind');
    btn.disabled = true;
    box.innerHTML = '';
    out.className = 'small muted';
    out.textContent = 'Mencari PC Server di jaringan toko… (± 5–15 detik)';
    try {
      const list = await api('device:findServers', { port: $('#mdPort').value, key: $('#mdPair').value });
      if (!list.length) {
        out.className = 'small diff-neg';
        out.textContent = 'PC Server tidak ditemukan. Pastikan PC Server menyala, aplikasi POS terbuka dalam mode Server, jaringannya "Private" di Windows, dan kedua PC di Wi-Fi yang sama.';
        return;
      }
      const paired = list.filter((s) => s.paired);
      out.className = `small ${paired.length ? 'diff-pos' : 'muted'}`;
      out.textContent = paired.length ? `✓ Ditemukan: ${paired[0].host}${paired.length > 1 ? ` (+${paired.length - 1} lainnya)` : ''}` : `${list.length} PC Server ditemukan, tetapi kode pasangannya tidak cocok.`;
      box.innerHTML = list.map((s) => `<div class="found-item"><span><b class="mono">${esc(s.host)}</b> · ${esc(s.store_name || '-')}${s.version ? ` · versi ${esc(s.version)}` : ''}
          ${s.paired ? ' <span class="badge floor ok">kode pasangan cocok</span>' : ' <span class="badge wh">kode pasangan beda</span>'}</span>
          <button class="btn sm" data-use="${esc(s.host)}">Pakai alamat ini</button></div>`).join('');
      if (paired.length === 1 && $('#mdHost').value.trim() !== paired[0].host) {
        $('#mdHost').value = paired[0].host;
        toast(`Alamat PC Server diisi: ${paired[0].host}. Tekan Simpan & Mulai Ulang Aplikasi.`, 'ok', 6000);
      }
    } catch (e) {
      out.className = 'small diff-neg';
      out.textContent = e.message;
    } finally { btn.disabled = false; }
  });
  $('#mdFound').addEventListener('click', (e) => {
    const b = e.target.closest('[data-use]');
    if (!b) return;
    $('#mdHost').value = b.dataset.use;
    toast(`Alamat PC Server diisi: ${b.dataset.use}. Tekan Simpan & Mulai Ulang Aplikasi.`, 'ok', 5000);
  });

  $('#mdSave').addEventListener('click', async () => {
    const mode = selected();
    const msg = {
      standalone: 'Komputer ini akan bekerja sendiri dengan database lokal.',
      server: 'Komputer ini menjadi <b>PC Server</b> (menyimpan database). Biarkan aplikasi tetap terbuka agar komputer lain bisa terhubung.',
      client: 'Komputer ini akan <b>terhubung ke PC Server</b>. Semua data barang, stok, dan penjualan akan dibaca &amp; disimpan di PC Server. Data lokal komputer ini tidak dipakai (tidak dihapus).',
    }[mode];
    if (!(await confirmDialog('Ganti Mode Komputer', `${msg}<br><br>Aplikasi akan dimulai ulang.`, { okLabel: 'Simpan & Mulai Ulang' }))) return;
    try {
      await api('device:save', {
        mode,
        host: $('#mdHost').value,
        port: mode === 'server' ? $('#mdServerPort').value : $('#mdPort').value,
        key: $('#mdPair').value,
      });
      toast('Tersimpan. Aplikasi dimulai ulang…', 'ok');
    } catch (e) { toast(e.message, 'err', 8000); }
  });

  return { load };
})();

// ================================================================ Mother base (pusat data kantor)
const mbCard = (() => {
  let st = null;

  function render() {
    const client = !!(st && st.client);
    const demo = !!(st && st.demo);
    $('#mbClient').classList.toggle('hidden', !client);
    $('#mbDemo').classList.toggle('hidden', !demo || client);
    ['#mbUrl', '#mbKode', '#mbAnon', '#mbKunci', '#mbLock', '#mbSave', '#mbTest', '#mbSend', '#mbPull'].forEach((s) => { $(s).disabled = client || demo; });
    const badge = $('#mbBadge');
    if (!st) { badge.className = 'badge wh'; badge.textContent = '-'; return; }
    const pendingDocs = Object.values(st.pending_docs || {}).reduce((a, n) => a + n, 0);
    if (!st.ready) { badge.className = 'badge wh'; badge.textContent = 'Belum diatur'; }
    else if (st.last_error) { badge.className = 'badge bs'; badge.textContent = 'Gagal kirim'; }
    else if (st.pending_shifts) { badge.className = 'badge floor low'; badge.textContent = `${num(st.pending_shifts)} shift menunggu`; }
    else { badge.className = 'badge floor ok'; badge.textContent = 'Terkirim'; }

    const r = st.last_result;
    $('#mbLast').innerHTML = st.last_ok_at
      ? `${fmtTime(st.last_ok_at)}${r ? `<br><span class="muted">${num(r.shift)} shift · ${num(r.penerimaan)} penerimaan · ${num(r.mutasi)} mutasi · ${num(r.opname)} opname${r.snapshot ? ' · stok' : ''}</span>` : ''}`
      : 'Belum pernah';
    $('#mbPending').innerHTML = `${num(st.pending_shifts)} shift${st.oldest_pending ? ` (tertua ${fmtTime(st.oldest_pending)})` : ''}<br><span class="muted">${num(pendingDocs)} dokumen stok</span>`;
    const m = st.master_result;
    $('#mbMaster').innerHTML = st.master_at
      ? `${fmtTime(st.master_at)}${m ? `<br><span class="muted">${num(m.baru)} baru · ${num(m.diubah)} diubah${m.dilewati ? ` · <b>${num(m.dilewati)} dilewati</b>` : ''}</span>` : ''}`
      : (st.master_locked ? 'Belum pernah diambil' : '<span class="muted">Tidak dikunci</span>');
    const err = [st.last_error && `Kiriman: ${st.last_error}`, st.master_error && `Master barang: ${st.master_error}`].filter(Boolean).join('\n');
    $('#mbError').classList.toggle('hidden', !err);
    $('#mbError').textContent = err ? `${err}\nDicoba lagi otomatis tiap 30 menit, atau tekan Kirim Sekarang.` : '';
    $('#mbError').style.whiteSpace = 'pre-line';
    if (document.activeElement !== $('#mbUrl')) $('#mbUrl').value = st.url || '';
    if (document.activeElement !== $('#mbKode')) $('#mbKode').value = st.kode_toko || '';
    $('#mbAnon').placeholder = st.anon_key_set ? 'Tersimpan (isi untuk mengganti)' : 'Belum diisi';
    $('#mbKunci').placeholder = st.has_kunci ? 'Tersimpan (isi untuk mengganti)' : 'Belum diisi';
    $('#mbLock').checked = !!st.master_locked;
  }

  async function load() {
    if (role() !== 'admin') return;
    try { st = await api('mb:status'); } catch (e) { st = null; toast(e.message, 'err'); }
    render();
  }

  async function busy(btn, fn) {
    btn.disabled = true;
    try { await fn(); } catch (e) { toast(e.message, 'err', 9000); await load(); } finally { btn.disabled = false; }
  }

  $('#mbSave').addEventListener('click', () => busy($('#mbSave'), async () => {
    const patch = { url: $('#mbUrl').value.trim(), kode_toko: $('#mbKode').value.trim(), kunci_master: $('#mbLock').checked };
    if ($('#mbAnon').value.trim()) patch.anon_key = $('#mbAnon').value.trim();
    if ($('#mbKunci').value.trim()) patch.kunci = $('#mbKunci').value.trim();
    st = await api('mb:save', patch);
    $('#mbAnon').value = '';
    $('#mbKunci').value = '';
    render();
    toast(st.ready ? 'Pengaturan mother base disimpan.' : 'Disimpan. Lengkapi alamat, anon key, kode toko, dan kunci toko agar data terkirim.', 'ok', 6000);
  }));
  $('#mbTest').addEventListener('click', () => busy($('#mbTest'), async () => {
    const r = await api('mb:test');
    toast(`Terhubung ke mother base sebagai toko ${r.kode_toko}.`, 'ok', 6000);
  }));
  $('#mbSend').addEventListener('click', () => busy($('#mbSend'), async () => {
    const r = await api('mb:sendNow');
    st = r.status;
    render();
    const x = r.result;
    toast(`Terkirim: ${num(x.shift)} shift, ${num(x.penerimaan)} penerimaan, ${num(x.mutasi)} mutasi, ${num(x.opname)} opname${x.snapshot ? ', stok terkini' : ''}.`, 'ok', 7000);
  }));
  $('#mbPull').addEventListener('click', () => busy($('#mbPull'), async () => {
    const r = await api('mb:pullMaster');
    st = r.status;
    render();
    showMasterResult(r.result);
  }));

  return { load };
})();

// ================================================================ Pengguna & hak akses (Admin)
// ================================================================ PIN Pembatalan (Admin)
// PIN untuk kepala toko menyetujui batal nota tanpa mengetahui PIN Admin. Admin bisa melihat & menggantinya.
// PIN Pembatalan: beberapa pemegang (kepala toko, wakil, dll.), masing-masing nama & PIN sendiri. Hanya Admin.
const voidPinCard = (() => {
  let info = null;
  let shown = false;

  function render() {
    const holders = (info && info.holders) || [];
    const n = info ? info.count : 0;
    $('#vpBadge').className = `badge ${n ? 'floor ok' : 'wh'}`;
    $('#vpBadge').textContent = n ? `${num(n)} pemegang aktif` : 'Belum diatur';
    $('#vpBody').innerHTML = holders.length ? holders.map((h) => `<tr class="${h.active ? '' : 'muted'}">
        <td><b>${esc(h.name)}</b></td><td><code class="big-code">${shown && h.pin ? esc(h.pin) : '••••••'}</code></td>
        <td>${h.active ? '<span class="badge floor ok">Aktif</span>' : '<span class="badge wh">Nonaktif</span>'}</td><td class="muted">${fmtTime(h.updated_at)}</td>
        <td><div class="btn-row"><button class="btn sm" data-vp-edit="${h.id}">Ubah</button><button class="btn sm danger" data-vp-del="${h.id}">Hapus</button></div></td></tr>`).join('')
      : '<tr><td colspan="5" class="empty-row">Belum ada pemegang PIN Pembatalan — hanya PIN Admin yang bisa menyetujui batal nota & cetak ulang.</td></tr>';
    $('#vpReveal').textContent = shown ? 'Sembunyikan PIN' : 'Tampilkan PIN';
    $('#vpReveal').disabled = !holders.length;
  }

  async function load(reveal = false) {
    if (role() !== 'admin') return;
    shown = reveal;
    try { info = await api('settings:voidPin', { reveal }); } catch (e) { info = null; $('#vpBody').innerHTML = `<tr><td colspan="5" class="empty-row">${esc(e.message)}</td></tr>`; return; }
    render();
  }

  function openForm(h) {
    modal({
      title: h ? `Ubah Pemegang PIN — ${h.name}` : 'Tambah Pemegang PIN Pembatalan',
      body: `<div class="field"><label>Nama pemegang *</label><input id="vhName" maxlength="40" placeholder="Contoh: Kepala Toko - Sari" value="${esc(h ? h.name : '')}"></div>
        <div class="row-2">
          <div class="field"><label>PIN ${h ? 'baru (kosongkan bila tidak diubah)' : '(6 digit) *'}</label><input id="vhPin" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password"></div>
          <div class="field"><label>Ulangi PIN</label><input id="vhPin2" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password"></div>
        </div>
        <label class="check"><input type="checkbox" id="vhActive" ${!h || h.active ? 'checked' : ''}> Aktif (PIN bisa dipakai menyetujui)</label>`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: 'Simpan',
          kind: 'primary',
          onClick: async ({ close, el }) => {
            const pin = $('#vhPin', el).value.trim();
            if (pin !== $('#vhPin2', el).value.trim()) { toast('Ulangi PIN tidak sama.', 'err'); $('#vhPin2', el).focus(); return; }
            try {
              const r = await api('settings:saveVoidHolder', { id: h ? h.id : undefined, name: $('#vhName', el).value, pin, active: $('#vhActive', el).checked });
              close();
              toast(`PIN Pembatalan ${h ? 'diperbarui' : 'ditambahkan'} untuk ${r.name}.`, 'ok', 5000);
              load(shown);
            } catch (e) { toast(e.message, 'err', 7000); }
          },
        },
      ],
      onOpen: (el) => {
        const order = ['#vhName', '#vhPin', '#vhPin2'].map((s) => $(s, el));
        order.forEach((f, i) => f.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          if (order[i + 1]) order[i + 1].focus(); else $('.modal-foot .btn.primary', el).click();
        }));
      },
    });
  }

  $('#vpAdd').addEventListener('click', () => openForm(null));
  $('#vpReveal').addEventListener('click', () => load(!shown));
  $('#vpBody').addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-vp-edit]');
    const del = e.target.closest('[data-vp-del]');
    const id = Number(ed ? ed.dataset.vpEdit : del ? del.dataset.vpDel : 0);
    const h = info && info.holders.find((x) => x.id === id);
    if (ed && h) openForm(h);
    if (del && h) {
      if (!(await confirmDialog('Hapus Pemegang PIN', `Hapus PIN Pembatalan milik <b>${esc(h.name)}</b>? PIN-nya tidak bisa dipakai menyetujui lagi.`, { okLabel: 'Hapus', danger: true }))) return;
      try { await api('settings:deleteVoidHolder', { id: h.id }); toast(`PIN Pembatalan ${h.name} dihapus.`, 'ok'); load(shown); } catch (err) { toast(err.message, 'err', 6000); }
    }
  });

  return { load };
})();

const usersCard = (() => {
  let list = [];

  async function load() {
    if (role() !== 'admin') return;
    try { list = await api('users:list'); } catch (e) { $('#usBody').innerHTML = `<tr><td colspan="5" class="empty-row">${esc(e.message)}</td></tr>`; return; }
    $('#usBody').innerHTML = list.map((u) => `<tr>
      <td><b>${esc(u.name)}</b>${state.user && u.id === state.user.id ? ' <span class="muted small">(Anda)</span>' : ''}</td>
      <td>${esc(ROLE_LABEL[u.role])}</td>
      <td>${u.active ? '<span class="badge floor ok">Aktif</span>' : '<span class="badge bs">Nonaktif</span>'}</td>
      <td class="muted">${fmtTime(u.created_at)}</td>
      <td><div class="btn-row"><button class="btn sm" data-uedit="${u.id}">Ubah</button><button class="btn sm danger" data-udel="${u.id}">Hapus</button></div></td></tr>`).join('');
  }

  function openForm(u) {
    modal({
      title: u ? `Ubah Pengguna — ${u.name}` : 'Tambah Pengguna',
      body: `<div class="field"><label>Nama</label><input id="usName" maxlength="40" value="${esc(u ? u.name : '')}"></div>
        <div class="field"><label>Peran</label><select id="usRole">${Object.entries(ROLE_LABEL).map(([k, l]) => `<option value="${k}" ${(u ? u.role : 'kasir') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="field"><label>PIN 6 digit${u ? ' <span class="muted">(kosongkan bila tidak diganti)</span>' : ''}</label><input id="usPin" type="password" inputmode="numeric" maxlength="6" autocomplete="off"></div>
        <label class="check"><input type="checkbox" id="usActive" ${!u || u.active ? 'checked' : ''}> Aktif (boleh login)</label>`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: 'Simpan',
          kind: 'primary',
          onClick: async ({ close }) => {
            try {
              const saved = await api('users:save', { id: u ? u.id : undefined, name: $('#usName').value, role: $('#usRole').value, pin: $('#usPin').value, active: $('#usActive').checked });
              close();
              toast('Pengguna tersimpan.', 'ok');
              if (state.user && saved.id === state.user.id) { state.user = { id: saved.id, name: saved.name, role: saved.role }; refreshUserBadge(); }
              load();
            } catch (e) { toast(e.message, 'err', 6000); }
          },
        },
      ],
    });
  }

  $('#usAdd').addEventListener('click', () => openForm(null));
  $('#usBody').addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-uedit]');
    const del = e.target.closest('[data-udel]');
    if (ed) openForm(list.find((u) => u.id === Number(ed.dataset.uedit)));
    if (del) {
      const u = list.find((x) => x.id === Number(del.dataset.udel));
      if (!(await confirmDialog('Hapus Pengguna', `Hapus akun <b>${esc(u.name)}</b> (${ROLE_LABEL[u.role]})?`, { okLabel: 'Hapus', danger: true }))) return;
      try { await api('users:delete', { id: u.id }); toast('Pengguna dihapus.', 'ok'); load(); } catch (err) { toast(err.message, 'err', 6000); }
    }
  });

  return { load };
})();

// Angka merah di menu Penerimaan: jumlah draft barang yang belum terdaftar di Daftar Barang
async function refreshDraftBadge(n) {
  const btn = $('#nav [data-view="receiving"]');
  if (!btn || !canView('receiving')) return;
  if (n === undefined) n = await api('rcDrafts:count').catch(() => null);
  if (n === null) return;
  let b = $('.nav-badge', btn);
  if (!b) { b = document.createElement('span'); b.className = 'nav-badge'; btn.appendChild(b); }
  b.textContent = n;
  b.title = `${n} barang penerimaan belum terdaftar di Daftar Barang — lihat Draft di Penerimaan`;
  b.classList.toggle('hidden', !n);
}

// Angka merah di menu Mutasi: jumlah barang yang display tokonya habis/minus (untuk Gudang & Admin)
async function refreshOutBadge(rows) {
  const btn = $('#nav [data-view="transfers"]');
  if (!btn || !canView('transfers')) return;
  if (!rows) rows = await api('stock:low', { limit: 200 }).catch(() => null);
  if (!rows) return;
  const n = rows.filter((p) => p.sold_out).length;
  let b = $('.nav-badge', btn);
  if (!b) { b = document.createElement('span'); b.className = 'nav-badge'; btn.appendChild(b); }
  b.textContent = n;
  b.title = `${n} barang display tokonya habis/minus — lihat Saran Restock`;
  b.classList.toggle('hidden', !n);
}

// Angka merah di menu Pesanan: pesanan belum diambil yang tanggal ambilnya hari ini atau sudah lewat
async function refreshOrderBadge() {
  const btn = $('#nav [data-view="orders"]');
  if (!btn || !canView('orders')) return;
  const n = await api('orders:due').catch(() => null);
  if (typeof n !== 'number') return;
  let b = $('.nav-badge', btn);
  if (!b) { b = document.createElement('span'); b.className = 'nav-badge'; btn.appendChild(b); }
  b.textContent = n;
  b.title = `${n} pesanan sudah waktunya diambil (hari ini / lewat tanggal) — lihat Pesanan Pelanggan`;
  b.classList.toggle('hidden', !n);
}

// ================================================================ Login
function refreshUserBadge() {
  const b = $('#userBadge');
  if (!state.user) { b.classList.add('hidden'); return; }
  b.classList.remove('hidden');
  b.innerHTML = `<div><b>${esc(state.user.name)}</b><br><span class="role">${esc(ROLE_LABEL[state.user.role])}</span></div><button class="btn sm ghost" id="logoutBtn">Keluar</button>`;
  $('#logoutBtn').addEventListener('click', logout);
}

async function logout() {
  if (views.checkout.hasItems()) { toast('Masih ada barang di keranjang kasir. Selesaikan atau kosongkan dulu.', 'err'); return; }
  await api('auth:logout').catch(() => null);
  location.reload();
}

function applyRole() {
  $$('#nav .nav-btn, .sidebar-foot .nav-btn').forEach((b) => b.classList.toggle('hidden', !canView(b.dataset.view)));
  // Tambah Barang & Unduh Template: hanya Admin; Gudang menambah barang lewat Import
  ['#pdAdd', '#pdTemplate'].forEach((sel) => $(sel).classList.toggle('hidden', role() !== 'admin'));
  $('#pdImport').classList.toggle('hidden', !canImportProducts());
  $('#opFormCard').classList.toggle('hidden', !canManualOpname());
  $('#opGudangNote').classList.toggle('hidden', canManualOpname());
  refreshUserBadge();
}

// Versi DEMO: kotak penanda, reset data, dan daftar akun latihan di layar login
function setupDemo(demo) {
  document.body.classList.add('demo');
  $('#demoRibbon').classList.remove('hidden');
  $('#demoReset').addEventListener('click', async () => {
    if (views.checkout.hasItems()) { toast('Kosongkan keranjang kasir dulu.', 'err'); return; }
    if (!(await confirmDialog('Reset Data Demo', 'Semua data latihan (barang, stok, penjualan, akun) dikembalikan ke kondisi awal. Lanjutkan?', { okLabel: 'Reset', danger: true }))) return;
    try { await api('demo:reset'); toast('Data demo dikembalikan ke awal. Memuat ulang…', 'ok'); } catch (e) { toast(e.message, 'err', 6000); }
  });
  const box = $('#lgDemo');
  box.innerHTML = `<div class="demo-title"><b class="demo-tag">DEMO</b> Versi latihan: data contoh. Nota &amp; label dicetak ke printer yang dipilih (nota bertanda DEMO).</div><b>Akun latihan</b> <span class="muted">(klik untuk mengisi)</span><table>${demo.accounts.map((a) => `<tr data-name="${esc(a.name)}" data-pin="${esc(a.pin)}">
    <td><b>${esc(a.name)}</b></td><td class="muted">${esc(ROLE_LABEL[a.role])}</td><td class="mono">PIN ${esc(a.pin)}</td></tr>`).join('')}</table>`;
  box.classList.remove('hidden');
  box.addEventListener('click', (e) => {
    const r = e.target.closest('[data-name]');
    if (!r) return;
    $('#lgName').value = r.dataset.name;
    $('#lgPin').value = r.dataset.pin;
    $('#lgBtn').focus();
  });
}

function showLogin(status) {
  const setup = status.needsSetup;
  $('#loginScreen').classList.remove('hidden');
  $('#lgSub').textContent = setup ? 'Belum ada akun. Buat akun ADMIN pertama.' : 'Masuk dengan nama & PIN';
  $('#lgPin2Wrap').classList.toggle('hidden', !setup);
  $('#lgBtn').textContent = setup ? 'Buat Akun Admin' : 'Masuk';
  const err = (m) => { $('#lgErr').textContent = m; $('#lgErr').classList.remove('hidden'); };
  let target = $('#lgPin');
  ['#lgPin', '#lgPin2'].forEach((sel) => {
    $(sel).addEventListener('focus', () => { target = $(sel); });
    $(sel).addEventListener('input', () => { $(sel).value = $(sel).value.replace(/\D/g, '').slice(0, 6); });
  });
  $('#lgPad').addEventListener('mousedown', (e) => e.preventDefault()); // fokus tetap di kolom PIN
  $('#lgPad').addEventListener('click', (e) => {
    const k = e.target.closest('[data-k]');
    if (!k) return;
    const v = target.value;
    target.value = k.dataset.k === 'del' ? v.slice(0, -1) : k.dataset.k === 'clr' ? '' : (v + k.dataset.k).slice(0, 6);
  });
  let busy = false;
  const submit = async () => {
    if (busy) return;
    const name = $('#lgName').value.trim();
    const pin = $('#lgPin').value;
    if (!name) { err('Isi nama.'); $('#lgName').focus(); return; }
    if (!/^\d{6}$/.test(pin)) { err('PIN harus 6 digit angka.'); $('#lgPin').focus(); return; }
    if (setup && pin !== $('#lgPin2').value) { err('Ulangi PIN tidak sama.'); $('#lgPin2').focus(); return; }
    busy = true;
    $('#lgBtn').disabled = true;
    try {
      await api(setup ? 'auth:setup' : 'auth:login', { name, pin });
      location.reload();
    } catch (e) {
      sound('err');
      err(e.message);
      $('#lgPin').value = '';
      $('#lgPin').focus();
    } finally {
      busy = false;
      $('#lgBtn').disabled = false;
    }
  };
  $('#lgBtn').addEventListener('click', submit);
  ['#lgName', '#lgPin', '#lgPin2'].forEach((sel) => $(sel).addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (sel === '#lgName') $('#lgPin').focus(); else submit();
  }));
  setTimeout(() => $('#lgName').focus(), 30);
}

// Cari PC Server (semua pengguna; juga di layar login): daftar PC Server di jaringan toko, yang kode pasangannya
// cocok bisa langsung dipakai tanpa ke Pengaturan. Kode pasangan & mode komputer tetap diatur Admin.
function openFindServer() {
  const m = modal({
    title: 'Cari PC Server',
    wide: true,
    body: `<p class="muted small" style="margin-top:0">Mencari komputer yang menjalankan POS mode Server di jaringan toko (Wi-Fi / kabel yang sama).
        Yang bisa dipakai hanya PC Server dengan <b>kode pasangan</b> yang sama dengan komputer ini.</p>
      <div id="fsStatus" class="small muted">Mencari… (± 5–15 detik)</div><div id="fsList" class="found-list"></div>`,
    actions: [
      { label: 'Cari Lagi', kind: 'ghost', onClick: () => search() },
      { label: 'Tutup', kind: 'primary' },
    ],
  });
  const el = m.el;
  async function search() {
    const st = $('#fsStatus', el);
    const box = $('#fsList', el);
    st.className = 'small muted';
    st.textContent = 'Mencari… (± 5–15 detik)';
    box.innerHTML = '';
    let list;
    try { list = await api('conn:find'); } catch (e) { st.className = 'small diff-neg'; st.textContent = e.message; return; }
    if (!el.isConnected) return;
    const paired = list.filter((s) => s.paired);
    if (!list.length) {
      st.className = 'small diff-neg';
      st.innerHTML = `PC Server tidak ditemukan. Periksa:<br>• PC Server menyala dan aplikasi POS terbuka (mode Server)<br>
        • Kedua komputer di Wi-Fi / jaringan yang <b>sama</b> (bukan Wi-Fi tamu)<br>• Di PC Server, jaringan Windows diatur <b>Private</b> (bukan Public)`;
      return;
    }
    st.className = `small ${paired.length ? 'diff-pos' : 'diff-neg'}`;
    st.textContent = paired.length ? `${num(list.length)} PC Server ditemukan.` : 'PC Server ditemukan, tetapi kode pasangannya tidak cocok dengan komputer ini. Minta Admin memeriksa kode pasangan di Pengaturan.';
    box.innerHTML = list.map((s) => `<div class="found-item"><span><b class="mono">${esc(s.host)}</b> · ${esc(s.store_name || '-')}${s.version ? ` · versi ${esc(s.version)}` : ''}
        ${s.paired ? ' <span class="badge floor ok">kode pasangan cocok</span>' : ' <span class="badge wh">kode pasangan beda</span>'}</span>
        ${s.current ? '<span class="muted small">alamat yang dipakai sekarang</span>' : s.paired ? `<button class="btn sm primary" data-use="${esc(s.host)}">Sambungkan</button>` : ''}</div>`).join('');
  }
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-use]');
    if (!b) return;
    b.disabled = true;
    try {
      const r = await api('conn:use', { host: b.dataset.use });
      m.close();
      toast(r.connected ? `Tersambung ke PC Server ${r.host}.` : `Alamat PC Server diganti ke ${r.host}.`, r.connected ? 'ok' : 'warn', 6000);
      refreshConnection();
    } catch (err) { b.disabled = false; sound('err'); toast(err.message, 'err', 8000); }
  });
  search();
}

$('#connBadge').addEventListener('click', () => { if (state.mode === 'client') openFindServer(); });
$('#lgFind').addEventListener('click', () => openFindServer());

// Status koneksi ke PC Server (mode terhubung) / alamat server (mode server)
async function refreshConnection() {
  const s = await api('app:status').catch(() => null);
  const b = $('#connBadge');
  if (s) state.mode = s.mode;
  if (!s || s.mode === 'standalone') { b.classList.add('hidden'); state.connected = true; return; }
  b.classList.remove('hidden');
  state.connected = s.connected;
  state.emergency = s.emergency || null;
  const em = state.emergency;
  if (s.mode === 'server') {
    b.className = 'conn-badge on';
    b.innerHTML = `<b>Server aktif</b><br>${esc(s.addresses.join(' / ') || '-')} : ${s.port}`;
  } else if (s.connected && em && em.pending) {
    b.className = 'conn-badge syncing';
    b.innerHTML = `<b>Terhubung ke PC Server</b><br>Mengirim ${num(em.pending)} transaksi darurat…`;
  } else if (!s.connected && em && em.ready) {
    b.className = 'conn-badge emergency';
    b.innerHTML = `⚠ MODE DARURAT<br><span class="small">Terputus dari PC Server · ${num(em.pending)} transaksi antre</span>`;
  } else if (s.connected) {
    b.className = 'conn-badge on';
    b.innerHTML = `<b>Terhubung ke PC Server</b><br>${esc(s.server)}`;
  } else {
    b.className = 'conn-badge off';
    b.innerHTML = `⚠ Terputus dari PC Server<br><span class="small">${esc(s.server)}</span>`;
  }
  if (!s.connected && s.finding) b.innerHTML += '<br><span class="small">Mencari PC Server di jaringan…</span>';
  else if (!s.connected && s.mode === 'client') b.innerHTML += '<br><span class="small"><u>Klik untuk cari PC Server</u></span>';
  // Kotak status bisa diklik (semua pengguna) untuk mencari PC Server
  b.classList.toggle('clickable', s.mode === 'client');
  b.title = s.mode === 'client' ? 'Klik untuk cari PC Server di jaringan toko' : '';
  const lgFind = $('#lgFind');
  if (lgFind) lgFind.classList.toggle('hidden', !(s.mode === 'client' && !s.connected));
  // PC Server pindah alamat IP dan ditemukan otomatis: beri tahu sekali
  if (s.server_moved && state.serverMovedAt !== s.server_moved.at) {
    toast(`PC Server pindah alamat (${s.server_moved.from} → ${s.server_moved.to}). Sambungan dipulihkan otomatis.`, 'ok', 8000);
    state.serverMovedAt = s.server_moved.at;
  }
  // Versi aplikasi PC Kasir ≠ PC Server (mis. baru satu komputer yang di-update): peringatkan, transaksi tetap jalan
  if (s.version_mismatch) {
    const other = s.server_version || 'versi lama';
    b.className = 'conn-badge emergency';
    b.innerHTML += `<br><span class="small" id="connVersion">⚠ Versi beda: komputer ini ${esc(s.version)}, PC Server ${esc(other)}</span>`;
    if (state.versionWarned !== other) {
      state.versionWarned = other;
      toast(`Versi POS komputer ini (${s.version}) berbeda dengan PC Server (${other}). Pasang versi yang sama di semua komputer.`, 'warn', 12000);
    }
  }
  views.checkout.connectionChanged();
}

// ================================================================ 6. PENGATURAN
views.settings = (() => {
  const F = { store_name: '#stStoreName', store_address: '#stStoreAddress',
    receipt_header: '#stHeader', receipt_footer: '#stFooter', printer_name: '#stPrinter', paper_width: '#stPaper', receipt_offset: '#stOffset', receipt_font_scale: '#stFontSize' };

  async function loadPrinters(selected) {
    const list = await api('printer:list').catch(() => []);
    const opts = [`<option value="">Printer default Windows${list.find((p) => p.isDefault) ? ` (${esc(list.find((p) => p.isDefault).displayName)})` : ''}</option>`]
      .concat(list.map((p) => `<option value="${esc(p.name)}">${esc(p.displayName)}</option>`));
    // Printer tersimpan yang sedang tidak terpasang tetap ditampilkan
    if (selected && !list.some((p) => p.name === selected)) opts.push(`<option value="${esc(selected)}">${esc(selected)} (tidak terdeteksi)</option>`);
    $('#stPrinter').innerHTML = opts.join('');
  }

  let previewTimer;
  async function updatePreview() {
    const pv = await api('receipt:preview', {
      settings: {
        receipt_header: $('#stHeader').value, receipt_footer: $('#stFooter').value, paper_width: $('#stPaper').value,
        store_name: $('#stStoreName').value, store_address: $('#stStoreAddress').value,
        receipt_font_scale: $('#stFontSize').value, receipt_offset: $('#stOffset').value || '0',
      },
    }).catch(() => null);
    if (pv) $('#stPreview').innerHTML = `<style>${pv.css}</style>${pv.html}`;
  }
  ['#stHeader', '#stFooter', '#stPaper', '#stStoreName', '#stStoreAddress', '#stFontSize', '#stOffset'].forEach((s) => $(s).addEventListener('input', () => {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(updatePreview, 150);
  }));

  async function show() {
    modeCard.load();
    usersCard.load();
    voidPinCard.load();
    mbCard.load();
    const s = await api('settings:get');
    state.settings = s;
    await loadPrinters(s.printer_name);
    for (const [k, sel] of Object.entries(F)) $(sel).value = s[k] || '';
    $('#stAutoPrint').checked = s.auto_print !== '0';
    $('#stDrawerAuto').checked = s.drawer_auto !== '0';
    updatePreview();
    const info = await api('app:info');
    $('#infoVersion').textContent = info.version;
    $('#infoDb').textContent = info.dbFile;
    $('#infoReports').textContent = await api('app:reportsDir').catch(() => '-');
  }

  async function save(silent) {
    const d = {};
    for (const [k, sel] of Object.entries(F)) d[k] = $(sel).value;
    d.auto_print = $('#stAutoPrint').checked ? '1' : '0';
    d.drawer_auto = $('#stDrawerAuto').checked ? '1' : '0';
    state.settings = await api('settings:save', d);
    $('#storeName').textContent = state.settings.store_name;
    if (!silent) toast('Pengaturan tersimpan.', 'ok');
  }

  $('#stSave').addEventListener('click', () => save(false).catch((e) => toast(e.message, 'err', 6000)));
  $('#stSave2').addEventListener('click', () => save(false).catch((e) => toast(e.message, 'err', 6000)));
  $('#stTestPrint').addEventListener('click', async () => {
    try {
      await save(true);
      await api('receipt:test');
      toast('Nota tes dikirim ke printer.', 'ok');
    } catch (e) { toast(e.message, 'err', 8000); }
  });
  $('#stTestDrawer').addEventListener('click', async () => {
    try {
      await save(true); // printer nota yang baru dipilih langsung dipakai
      await api('drawer:open');
      toast('Perintah buka laci dikirim ke printer nota.', 'ok');
    } catch (e) { toast(e.message, 'err', 8000); }
  });
  // Laporan tutup shift terenkripsi: Admin membukanya satu per satu (didekripsi ke folder sementara)
  const REPORT_KIND = [[/^Rekap_/, 'Rekap PDF'], [/^Penjualan_/, 'Penjualan CSV'], [/^Snapshot_Stok_/, 'Stok CSV']];
  const reportLabel = (f) => (REPORT_KIND.find(([re]) => re.test(f)) || [null, f.replace(/\.enc$/, '')])[1];
  const shiftLabel = (folder) => {
    const m = /^Shift_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/.exec(folder);
    return m ? fmtTime(`${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`) : folder;
  };
  $('#stOpenReports').addEventListener('click', async () => {
    let list;
    try { list = await api('reports:list'); } catch (e) { toast(e.message, 'err', 7000); return; }
    const m = modal({
      title: 'Laporan Tutup Shift',
      wide: true,
      body: list.length ? `<p class="muted small" style="margin-top:0">File disimpan terenkripsi. Klik untuk membuka; salinan yang dibuka dihapus saat aplikasi ditutup.</p>
        <div class="tbl-wrap" style="max-height:420px"><table class="tbl"><thead><tr><th>Tutup Shift</th><th>File</th></tr></thead><tbody id="rpBody">
        ${list.map((r) => `<tr><td>${esc(shiftLabel(r.folder))}</td><td><div class="btn-row">${r.files.map((f) => `<button class="btn sm" data-folder="${esc(r.folder)}" data-file="${esc(f)}">${esc(reportLabel(f))}</button>`).join('')}</div></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">Belum ada laporan tutup shift.</p>',
      actions: [{ label: 'Tutup', kind: 'primary' }],
    });
    m.el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-file]');
      if (!b) return;
      b.disabled = true;
      try {
        await api('reports:open', { folder: b.dataset.folder, file: b.dataset.file });
        toast(`${reportLabel(b.dataset.file)} dibuka.`, 'ok');
      } catch (err) { toast(err.message, 'err', 8000); } finally { b.disabled = false; }
    });
  });
  $('#stOpenData').addEventListener('click', () => api('db:openFolder'));
  // Reset Program: semua data toko dihapus (dicadangkan dulu). Harus ketik RESET + PIN Admin.
  $('#stReset').addEventListener('click', () => {
    modal({
      title: 'Reset Program',
      body: `<div class="alert danger" style="margin-bottom:10px"><b>Semua data toko di komputer ini akan dihapus</b> seperti aplikasi baru dipasang:
          daftar barang &amp; stok, semua transaksi &amp; riwayat, akun pengguna, pengaturan toko &amp; nota, pengaturan mother base &amp; PIN Pembatalan,
          draft penjualan, dan file laporan tutup shift.</div>
        <ul class="notes">
          <li>Database <b>dicadangkan otomatis</b> dulu ke folder backup (<code>sebelum-reset-….db</code>) dan bisa dikembalikan lewat <b>Pulihkan dari Cadangan</b>.</li>
          <li>Pengaturan komputer ini (mode jaringan &amp; printer) tidak berubah.</li>
          <li>Ditolak bila shift masih berjalan atau masih ada data yang belum terkirim ke kantor.</li>
          <li>Setelah reset, aplikasi kembali ke layar <b>Buat Akun Admin</b>.</li>
        </ul>
        <div class="row-2" style="margin-top:10px">
          <div class="field"><label>Ketik <b>RESET</b></label><input id="rsConfirm" autocomplete="off" placeholder="RESET"></div>
          <div class="field"><label>PIN Admin Anda</label><input id="rsPin" type="password" inputmode="numeric" maxlength="12" autocomplete="off"></div>
        </div>`,
      actions: [
        { label: 'Batal', kind: 'ghost' },
        {
          label: 'Reset Sekarang',
          kind: 'danger',
          onClick: async ({ close, el, btn }) => {
            btn.disabled = true;
            try {
              const r = await api('app:reset', { confirm: $('#rsConfirm', el).value, pin: $('#rsPin', el).value });
              close();
              toast(`Program direset. Cadangan: ${r.backupFile || '-'}`, 'ok', 8000);
            } catch (err) {
              btn.disabled = false;
              toast(err.message, 'err', 8000);
              if (/PIN/.test(err.message)) { $('#rsPin', el).value = ''; $('#rsPin', el).focus(); }
            }
          },
        },
      ],
      onOpen: (el) => $('#rsConfirm', el).focus(),
    });
  });
  $('#stBackup').addEventListener('click', async () => {
    try { const f = await api('db:backup'); if (f) toast(`Database dicadangkan ke: ${f}`, 'ok', 8000); } catch (e) { toast(e.message, 'err', 8000); }
  });
  $('#stRestore').addEventListener('click', async () => {
    if (views.checkout.hasItems()) { toast('Kosongkan keranjang kasir dulu sebelum memulihkan data.', 'err'); return; }
    try {
      const r = await api('db:restore');
      if (r) toast(`Data dipulihkan: ${num(r.products)} barang. Memuat ulang…`, 'ok', 6000);
    } catch (e) { toast(e.message, 'err', 8000); }
  });

  return { show };
})();

// ================================================================ Stok Shopee (hanya melihat, semua peran)
views.shopee = (() => {
  const CHECK_BELOW = 3; // stok di bawah ini: pastikan barang masih layak dijual
  const REFRESH_MS = 15000;
  let rows = null; // null = belum pernah berhasil dimuat
  let info = {};
  let timer = null;
  let lastHtml = '';
  const active = () => state.view === 'shopee';
  const needCheck = (p) => p.shopee_stock < CHECK_BELOW;

  function render() {
    if (!rows) return;
    const q = $('#shpSearch').value.toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    // Tanda - dan spasi diabaikan ("bk17" / "bk 17" = BK-17CH); bila tidak ada, kata boleh acak urutannya
    const compact = (s) => String(s || '').toLowerCase().replace(/[\s-]+/g, '');
    const whole = rows.filter((p) => [p.name, p.sku, p.barcode, p.brand, p.category].some((x) => compact(x).includes(compact(q))));
    const sort = $('#shpSort').value;
    const byName = (a, b) => a.name.localeCompare(b.name, 'id');
    const list = (whole.length ? whole : rows).filter((p) => {
      if ($('#shpFilter').value === 'check' && !needCheck(p)) return false;
      if (whole.length) return true;
      const text = [p.name, p.sku, p.barcode, p.brand, p.category].join(' ').toLowerCase();
      return words.every((w) => text.includes(w));
    }).sort((a, b) => (sort === 'name' ? 0 : (a.shopee_stock - b.shopee_stock) * (sort === 'stock' ? 1 : -1)) || byName(a, b));

    const html = list.map((p) => `<div class="shp-item ${needCheck(p) ? 'warn-low' : ''}" data-sku="${esc(p.sku)}">
        <div><div class="shp-name">${esc(p.name)}</div><div class="shp-code">${esc([p.sku, p.barcode, p.brand].filter((x) => x && x !== '-').join(' · '))}</div>
          ${needCheck(p) ? '<div class="shp-check">Cek: masih layak dijual?</div>' : ''}</div>
        <div class="shp-qty">${num(p.shopee_stock)}</div></div>`).join('')
      || `<div class="shp-empty">${rows.length ? 'Tidak ada barang yang cocok.' : 'Belum ada stok di Gudang Shopee.'}</div>`;
    if (html !== lastHtml) { $('#shpGrid').innerHTML = html; lastHtml = html; }

    const check = rows.filter(needCheck).length;
    $('#shpWarn').classList.toggle('hidden', !check);
    $('#shpWarn').innerHTML = `<b>${num(check)} barang stoknya di bawah ${CHECK_BELOW}.</b> Pastikan barang masih layak dijual. Kalau tidak, ${canView('transfers') ? 'pindahkan ke Gudang BS lewat menu Mutasi &amp; Pindah Stok' : 'minta bagian Gudang memindahkannya ke Gudang BS'}.`;
    $('#shpOffline').classList.toggle('hidden', !info.offline_at);
    $('#shpOffline').textContent = info.offline_at ? `PC Server tidak terhubung. Ini stok terakhir yang tersimpan: ${fmtTime(info.offline_at)}.` : '';
    $('#shpCount').innerHTML = `<span>${num(list.length)} barang · total ${num(list.reduce((s, p) => s + p.shopee_stock, 0))} Biji</span><span>Diperbarui otomatis</span>`;
  }

  async function load() {
    try {
      const r = await api('stock:shopee');
      rows = r.rows;
      info = r;
      render();
    } catch (e) {
      if (!active()) return;
      // Data lama tidak dibiarkan tampak seperti data terbaru
      $('#shpOffline').classList.remove('hidden');
      $('#shpOffline').textContent = `Stok belum bisa diperbarui: ${e.message}`;
      if (!rows) { lastHtml = ''; $('#shpGrid').innerHTML = '<div class="shp-empty">Stok Shopee belum bisa dimuat.</div>'; }
    }
  }

  $('#shpSearch').addEventListener('input', render);
  $('#shpFilter').addEventListener('change', render);
  $('#shpSort').addEventListener('change', render);

  return {
    async show() {
      $('#shpSearch').value = '';
      $('#shpFilter').value = 'all';
      clearInterval(timer);
      timer = setInterval(load, REFRESH_MS);
      $('#shpSearch').focus();
      await load();
    },
    hide() { clearInterval(timer); },
  };
})();

// ================================================================ Start
$('#nav').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) go(b.dataset.view); });
$('.sidebar-foot [data-view]').addEventListener('click', () => go('settings'));

document.addEventListener('keydown', (e) => {
  if ($('#modalRoot').children.length) {
    // Enter pada modal struk = transaksi baru
    if (e.key === 'Enter' && !e.target.closest('input, textarea, select')) {
      const primary = $('#modalRoot .modal-foot .btn.primary');
      if (primary && document.activeElement?.tagName !== 'BUTTON') { e.preventDefault(); primary.click(); }
    }
    return;
  }
  // F12 = isi Uang Diterima (Enter di kolom itu = Bayar). Pengaturan dibuka lewat tombol sidebar.
  if (e.key === 'F12') {
    e.preventDefault();
    if (!canView('checkout')) return;
    if (state.view !== 'checkout') go('checkout');
    views.checkout.focusCash();
    return;
  }
  if (state.view === 'checkout' && canView('checkout')) {
    if (e.key === 'F2') { e.preventDefault(); views.checkout.openDrawer(); }
    if (e.key === 'F8') { e.preventDefault(); views.checkout.clearCart(); }
    if (e.key === 'F9') { e.preventDefault(); views.checkout.pay(); }
  }
});

function tick() {
  $('#clock').textContent = new Date().toLocaleString('id-ID', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

(async function init() {
  tick();
  setInterval(tick, 30000);
  let status = null;
  try {
    status = await api('auth:status');
    state.user = status.user;
    if (status.demo) setupDemo(status.demo);
  } catch (e) {
    toast(`Gagal memuat aplikasi: ${e.message}`, 'err', 10000);
  }
  if (!state.user) {
    refreshConnection();
    setInterval(refreshConnection, 10000);
    showLogin(status || { needsSetup: false });
    return;
  }
  applyRole();
  try {
    state.meta = await api('meta');
    state.settings = await api('settings:get');
    $('#storeName').textContent = state.settings.store_name;
    await refreshShift();
  } catch (e) {
    toast(`Gagal memuat aplikasi: ${e.message}`, 'err', 10000);
  }
  refreshConnection();
  setInterval(refreshConnection, 10000);
  refreshOutBadge();
  refreshDraftBadge();
  refreshOrderBadge();
  setInterval(() => { refreshOutBadge(); refreshDraftBadge(); refreshOrderBadge(); }, 30000);
  go(ROLE_VIEWS[role()][0]);
}());
