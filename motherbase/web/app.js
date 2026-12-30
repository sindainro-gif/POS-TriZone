'use strict';
/* global supabase, XLSX, MbAccurate, MbImportBarang, MbOpnameKantor, MbKeuangan, MbBank, MbFaktur */
// Mother Base — aplikasi web kantor. Tanpa proses build: satu file, supabase-js & SheetJS dari CDN.
// Semua data dibaca dengan login pengguna; Row Level Security di database yang membatasi akses.

const CFG = window.MB_CONFIG || {};
const sb = CFG.url && !/GANTI/.test(CFG.url) ? supabase.createClient(CFG.url, CFG.anonKey) : null;
const S = { profil: null, toko: [], periode: null, menu: false };

// ================================================================ Utilitas
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 0) => (v === null || v === undefined || v === '' ? '-' : new Intl.NumberFormat('id-ID', { maximumFractionDigits: d }).format(Number(v)));
const rp = (v) => (v === null || v === undefined || v === '' ? '-' : `Rp ${new Intl.NumberFormat('id-ID').format(Math.round(Number(v)))}`);
const hariIni = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const geser = (t, n) => { const d = new Date(`${t}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const selisihHari = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 864e5);
const fmtTgl = (s) => (s ? new Date(String(s).length === 10 ? `${s}T00:00:00Z` : s).toLocaleDateString('id-ID',
  { day: 'numeric', month: 'short', year: 'numeric', timeZone: String(s).length === 10 ? 'UTC' : 'Asia/Jakarta' }) : '-');
const ZONA_TOKO = { floor: 'Display Toko', warehouse: 'Gudang Utama', damaged: 'Gudang BS', shopee: 'Gudang Shopee', customer: 'Retur Pelanggan',
  supplier: 'Supplier', disposed: 'Dibuang', shopee_sold: 'Terjual di Shopee' };
const fmtWaktu =(s) => (s ? new Date(s).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }) : '-');
function relatif(s) {
  if (!s) return 'belum pernah';
  const m = Math.round((Date.now() - new Date(s)) / 60000);
  if (m < 2) return 'baru saja';
  if (m < 60) return `${m} menit lalu`;
  if (m < 60 * 24) return `${Math.round(m / 60)} jam lalu`;
  return `${Math.round(m / 1440)} hari lalu`;
}

function pesanError(e) {
  const m = String((e && (e.message || e.error_description || e.msg)) || e || 'Terjadi kesalahan');
  if (/JWT expired|invalid JWT|JWT tidak valid/i.test(m)) return 'Sesi login habis. Silakan login lagi.';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'Tidak bisa terhubung ke server. Periksa internet.';
  if (/duplicate key|23505/.test(m)) return 'Data sudah ada (kode / barcode dipakai data lain).';
  if (/row-level security|permission denied/i.test(m)) return 'Anda tidak punya hak untuk tindakan ini.';
  return m;
}
async function q(p) {
  const { data, error } = await p;
  if (error) throw new Error(pesanError(error));
  return data;
}
const rpc = (fn, args) => q(sb.rpc(fn, args || {}));
// Semua baris (Supabase membatasi 1.000 baris per permintaan). buat() membuat query baru tiap halaman.
async function ambilSemua(buat, ukuran = 1000) {
  const semua = [];
  for (let dari = 0; ; dari += ukuran) {
    const rows = await q(buat().range(dari, dari + ukuran - 1));
    semua.push(...rows);
    if (rows.length < ukuran) return semua;
  }
}

function toast(msg, jenis = '') {
  const t = document.createElement('div');
  t.className = `toast ${jenis}`;
  t.textContent = msg;
  $('#toasts').append(t);
  while ($('#toasts').children.length > 3) $('#toasts').firstElementChild.remove();
  setTimeout(() => t.remove(), jenis === 'bad' ? 8000 : 3500);
}

function modal({ judul, isi, aksi = [], lebar = false, onBuka }) {
  const latar = document.createElement('div');
  latar.className = 'modal-latar';
  latar.innerHTML = `<div class="modal ${lebar ? 'lebar' : ''}" role="dialog" aria-modal="true" aria-label="${esc(judul)}">
    <div class="modal-head"><h3>${esc(judul)}</h3><button class="btn ghost sm tutup" aria-label="Tutup">✕</button></div>
    <div class="modal-isi">${isi}</div>
    ${aksi.length ? `<div class="modal-kaki">${aksi.map((a, i) => `<button class="btn ${a.kelas || ''}" data-i="${i}">${esc(a.label)}</button>`).join('')}</div>` : ''}
  </div>`;
  const tutup = () => { latar.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') tutup(); };
  document.addEventListener('keydown', onKey);
  latar.addEventListener('click', async (e) => {
    if (e.target === latar || e.target.closest('.tutup')) return tutup();
    const b = e.target.closest('.modal-kaki [data-i]');
    if (!b) return;
    const a = aksi[Number(b.dataset.i)];
    if (!a.onClick) return tutup();
    b.disabled = true;
    try { await a.onClick({ tutup, el: latar }); } catch (err) { toast(pesanError(err), 'bad'); } finally { b.disabled = false; }
  });
  document.body.append(latar);
  const f = latar.querySelector('input, select, textarea, .modal-kaki .primary');
  if (f) f.focus();
  if (onBuka) onBuka(latar);
  return { el: latar, tutup };
}
function konfirmasi(judul, isi, okLabel = 'Ya', bahaya = false) {
  return new Promise((resolve) => {
    const m = modal({ judul, isi: `<p style="margin:0">${isi}</p>`, aksi: [
      { label: 'Batal', onClick: ({ tutup }) => { tutup(); resolve(false); } },
      { label: okLabel, kelas: bahaya ? 'danger' : 'primary', onClick: ({ tutup }) => { tutup(); resolve(true); } },
    ] });
    m.el.addEventListener('click', (e) => { if (e.target === m.el || e.target.closest('.tutup')) resolve(false); });
  });
}

// kolom: [{ k, judul, num, fmt(v, row), lebar }]
function tabel(kolom, baris, { klik, kosong = 'Tidak ada data.', kunci } = {}) {
  if (!baris || !baris.length) return `<div class="tbl-wrap"><div class="kosong">${esc(kosong)}</div></div>`;
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr>${kolom.map((c) => `<th class="${c.num ? 'num' : ''}">${esc(c.judul)}</th>`).join('')}</tr></thead>
    <tbody>${baris.map((r, i) => `<tr ${klik ? `class="klik" data-i="${i}"${kunci ? ` data-k="${esc(r[kunci])}"` : ''} tabindex="0"` : ''}>${kolom.map((c) => {
      const v = c.fmt ? c.fmt(r[c.k], r) : esc(r[c.k] ?? '');
      return `<td class="${c.num ? 'num' : ''}">${v === '' || v === null || v === undefined ? '' : v}</td>`;
    }).join('')}</tr>`).join('')}</tbody></table></div>`;
}
// Klik / Enter pada baris tabel. Dipasang sekali per elemen; data & aksi diganti setiap tabel dimuat ulang.
function onBaris(el, baris, fn) {
  el._baris = { baris, fn };
  if (el._barisPasang) return;
  el._barisPasang = true;
  const pilih = (tr) => { const b = el._baris.baris[Number(tr.dataset.i)]; if (b) el._baris.fn(b); };
  el.addEventListener('click', (e) => { const tr = e.target.closest('tr.klik'); if (tr && !e.target.closest('button, input, select, a')) pilih(tr); });
  el.addEventListener('keydown', (e) => { const tr = e.target.closest('tr.klik'); if (tr && e.key === 'Enter') pilih(tr); });
}

function unduhCsv(nama, kolom, baris) {
  const sel = (v) => { const s = String(v ?? ''); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const isi = '﻿' + [kolom.map((c) => c.judul), ...baris.map((r) => kolom.map((c) => r[c.k]))].map((r) => r.map(sel).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([isi], { type: 'text/csv;charset=utf-8' }));
  a.download = nama;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function salin(teks) {
  try { await navigator.clipboard.writeText(teks); toast('Disalin.'); } catch (_) { toast('Salin manual: pilih teksnya lalu Ctrl+C.'); }
}

async function sibuk(btn, fn) {
  btn.disabled = true;
  try { return await fn(); } catch (e) { toast(pesanError(e), 'bad'); return undefined; } finally { btn.disabled = false; }
}

const peran = () => S.profil && S.profil.peran;
const isOwner = () => peran() === 'owner';
// Staf toko: satu toko, hanya Stok & Barang dan laporan barang (tanpa penjualan / uang)
const isStafToko = () => peran() === 'staf_toko';
// Akun toko: satu toko utama (kode_toko) + toko tambahan (toko_lain)
const PERAN_TOKO = ['pemilik_toko', 'pemilik_keuangan', 'staf_toko'];
// Menu Keuangan (neraca, jurnal): owner dan pemilik toko + keuangan (hanya tokonya). Admin kantor masih diizinkan database,
// tetapi menunya disembunyikan (TANPA_MENU).
const isKeuangan = () => ['owner', 'admin_kantor', 'pemilik_keuangan'].includes(peran());
// Yang khusus owner di Keuangan (saldo awal, pengaturan, batal jurnal / upload): owner & pemilik toko + keuangan untuk tokonya
const isOwnerKeuangan = () => ['owner', 'pemilik_keuangan'].includes(peran());
// Aturan kata kunci bank berlaku untuk semua toko: hanya owner & admin kantor
const isKeuanganKantor = () => ['owner', 'admin_kantor'].includes(peran());
// AR: hanya Keuangan → Faktur & Pembayaran (faktur pemasok, pembayaran, dan pembagiannya)
const isAR = () => peran() === 'ar';
// Shopee (admin Shopee): hanya mengecek stok. Menu Stok (tab Cari stok, semua toko) dan Stok Shopee; tanpa toko sendiri.
const isShopee = () => peran() === 'shopee';
// Gudang (admin gudang) & admin kantor: menu Ringkasan, Penjualan, dan Keuangan disembunyikan; halaman pertama = Stok & Barang
const TANPA_MENU = { gudang: ['ringkasan', 'penjualan', 'keuangan'], admin_kantor: ['ringkasan', 'penjualan', 'keuangan'] };
const tanpaMenu = () => TANPA_MENU[peran()] || [];
// Peran tanpa menu Penjualan juga tidak melihat angka penjualan di halaman lain: kartu Penjualan di Laporan, nilai & deposit
// di Pesanan Pelanggan. Asisten AI dibatasi di Edge Function (alat penjualan tidak diberikan untuk peran ini).
const tanpaPenjualan = () => tanpaMenu().includes('penjualan');
const isKantor = () => ['owner', 'admin_kantor', 'gudang', 'purchasing'].includes(peran());
const LABEL_PERAN = { owner: 'Owner', admin_kantor: 'Admin kantor', gudang: 'Gudang', purchasing: 'Purchasing', pemilik_toko: 'Pemilik toko', pemilik_keuangan: 'Pemilik toko + Keuangan', staf_toko: 'Staf toko (laporan barang)', shopee: 'Shopee (cek stok & stok Shopee)', ar: 'AR (faktur & pembayaran pemasok)' };
const namaToko = (k) => { const t = S.toko.find((x) => x.kode === k); return t ? t.nama : k || '-'; };
const head = (judul, ket, kanan = '') => `<div class="page-head"><div><h1>${esc(judul)}</h1>${ket ? `<p>${ket}</p>` : ''}</div>${kanan ? `<div class="row">${kanan}</div>` : ''}</div>`;
const pilihToko = (id, nilai = '', semua = 'Semua toko') => `<select id="${id}" aria-label="Toko">${semua ? `<option value="">${esc(semua)}</option>` : ''}${S.toko.map((t) =>
  `<option value="${esc(t.kode)}" ${t.kode === nilai ? 'selected' : ''}>${esc(t.kode)} · ${esc(t.nama)}</option>`).join('')}</select>`;

// Periode bersama semua halaman laporan
function periode() {
  if (!S.periode) S.periode = { dari: geser(hariIni(), -6), sampai: hariIni(), pilihan: '7' };
  return S.periode;
}
function kontrolPeriode() {
  const p = periode();
  return `<select id="perPilih" aria-label="Periode">
      <option value="hari" ${p.pilihan === 'hari' ? 'selected' : ''}>Hari ini</option>
      <option value="7" ${p.pilihan === '7' ? 'selected' : ''}>7 hari terakhir</option>
      <option value="30" ${p.pilihan === '30' ? 'selected' : ''}>30 hari terakhir</option>
      <option value="bulan" ${p.pilihan === 'bulan' ? 'selected' : ''}>Bulan ini</option>
      <option value="bulanlalu" ${p.pilihan === 'bulanlalu' ? 'selected' : ''}>Bulan lalu</option>
      <option value="atur" ${p.pilihan === 'atur' ? 'selected' : ''}>Pilih tanggal…</option>
    </select>
    <input type="date" id="perDari" value="${p.dari}" aria-label="Dari tanggal"> <span class="muted">s/d</span>
    <input type="date" id="perSampai" value="${p.sampai}" aria-label="Sampai tanggal">`;
}
function pasangPeriode(el, onUbah) {
  const p = periode();
  $('#perPilih', el).addEventListener('change', (e) => {
    const v = e.target.value;
    const h = hariIni();
    p.pilihan = v;
    if (v === 'hari') { p.dari = h; p.sampai = h; }
    if (v === '7') { p.dari = geser(h, -6); p.sampai = h; }
    if (v === '30') { p.dari = geser(h, -29); p.sampai = h; }
    if (v === 'bulan') { p.dari = `${h.slice(0, 8)}01`; p.sampai = h; }
    if (v === 'bulanlalu') { const awal = `${h.slice(0, 8)}01`; p.sampai = geser(awal, -1); p.dari = `${p.sampai.slice(0, 8)}01`; }
    $('#perDari', el).value = p.dari;
    $('#perSampai', el).value = p.sampai;
    onUbah();
  });
  for (const id of ['#perDari', '#perSampai']) {
    $(id, el).addEventListener('change', () => {
      p.dari = $('#perDari', el).value || p.dari;
      p.sampai = $('#perSampai', el).value || p.sampai;
      if (p.dari > p.sampai) [p.dari, p.sampai] = [p.sampai, p.dari];
      p.pilihan = 'atur';
      $('#perPilih', el).value = 'atur';
      onUbah();
    });
  }
}

function tabs(id, daftar, aktif) {
  return `<div class="tabs" id="${id}" role="tablist">${daftar.map(([k, l]) => `<button role="tab" data-t="${k}" class="${k === aktif ? 'aktif' : ''}" aria-selected="${k === aktif}">${esc(l)}</button>`).join('')}</div>`;
}
function pasangTabs(el, id, onPilih) {
  $(`#${id}`, el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-t]');
    if (!b) return;
    $$(`#${id} button`, el).forEach((x) => { x.classList.toggle('aktif', x === b); x.setAttribute('aria-selected', x === b); });
    onPilih(b.dataset.t);
  });
}

const STATUS_SJ = {
  COCOK: ['ok', 'Cocok'], MENUNGGU: ['info', 'Menunggu'], BELUM_DIINPUT: ['bad', 'Belum diinput'], SELISIH_QTY: ['warn', 'Selisih qty'],
  BARANG_SALAH: ['bad', 'Barang salah'], SATUAN_BELUM_JELAS: ['warn', 'Satuan belum jelas'], PELANGGAN_BELUM_DIPETAKAN: ['warn', 'Pelanggan belum dipetakan'],
};
const STATUS_PO = { USULAN: ['warn', 'Usulan'], DISETUJUI: ['info', 'Disetujui'], DIKIRIM: ['info', 'Dikirim ke pemasok'], SEBAGIAN: ['warn', 'Diterima sebagian'], SELESAI: ['ok', 'Selesai'], BATAL: ['', 'Batal'] };
const pill = (map, v) => { const [k, l] = map[v] || ['', v]; return `<span class="pill ${k}">${esc(l)}</span>`; };
// Nota BTL- dari Trizone = pembatalan (disetujui di toko dengan PIN). Omzet sudah bersih; kolom ini menampilkan nilainya.
const fmtBatal = (v, r) => (Number(r.jumlah_pembatalan) ? `<span class="pill warn">${rp(v)}</span> <span class="muted small">${num(r.jumlah_pembatalan)} nota</span>` : '<span class="muted">-</span>');

// ================================================================ Halaman
const HALAMAN = [
  { id: 'ringkasan', judul: 'Ringkasan', ikon: '◧', untuk: 'semua' },
  { id: 'penjualan', judul: 'Penjualan', ikon: '▤', untuk: 'semua' },
  { id: 'pesanan', judul: 'Pesanan Pelanggan', ikon: '⧉', untuk: 'semua' },
  { id: 'stok', judul: 'Stok & Barang', ikon: '▦', untuk: 'semua' },
  { id: 'shopee', judul: 'Stok Shopee', ikon: '▣', untuk: 'semua' },
  { id: 'penyesuaian', judul: 'Penyesuaian', ikon: '±', untuk: 'kantor' },
  { id: 'laporan', judul: 'Laporan', ikon: '⇩', untuk: 'semua' },
  { id: 'keuangan', judul: 'Keuangan', ikon: '¤', untuk: 'keuangan' },
  { id: 'kiriman', judul: 'Surat Jalan & Retur', ikon: '⇄', untuk: 'kantor' },
  { id: 'pembelian', judul: 'Pembelian', ikon: '⊕', untuk: 'kantor' },
  { id: 'toko', judul: 'Toko', ikon: '⌂', untuk: 'kantor' },
  { id: 'asisten', judul: 'Asisten AI', ikon: '✦', untuk: 'semua' },
  { id: 'pengguna', judul: 'Pengguna', ikon: '☺', untuk: 'owner' },
];
const boleh = (h) => (isStafToko() ? ['stok', 'shopee', 'laporan'].includes(h.id) : isAR() ? ['shopee', 'keuangan'].includes(h.id)
  : isShopee() ? ['stok', 'shopee'].includes(h.id)
  : tanpaMenu().includes(h.id) ? false
  : h.untuk === 'semua' || (h.untuk === 'kantor' && isKantor()) || (h.untuk === 'owner' && isOwner())
  || (h.untuk === 'keuangan' && isKeuangan()));

// ---------------------------------------------------------------- Tarik data terbaru dari toko
// Homebase tidak bisa menghubungi PC toko langsung: tombol "Tarik data terbaru" membuat permintaan, Trizone (1.23.0)
// memeriksanya tiap 5 menit lalu langsung mengirim penjualan & stok. Halaman memantau sampai datanya masuk.
const PANTAU = { ms: 10000, batas: 10 * 60 * 1000 };
const tombolTarik = (id, label = 'Tarik data terbaru') => `<button class="btn sm" id="${id}" title="Minta toko mengirim penjualan & stok sekarang (biasanya tiap 30 menit / tutup shift)">${esc(label)}</button>`;

async function tarikData(kode, onMasuk, btn) {
  if (btn) btn.disabled = true;
  try {
    S.toko = await rpc('status_koneksi_toko');
    const n = await rpc('minta_update_toko', { p_kode_toko: kode || null });
    toast(`Permintaan dikirim ke ${kode || `${n} toko`}. Data masuk dalam ±5 menit bila PC toko menyala & online.`);
  } catch (e) {
    toast(pesanError(e), 'bad');
    if (btn) btn.disabled = false;
    return;
  }
  pantauKiriman(kode ? [kode] : S.toko.filter((t) => t.aktif && t.punya_kunci).map((t) => t.kode), onMasuk, btn);
}

// Tunggu kiriman baru dari toko (kiriman_terakhir_at berubah). Berhenti saat pindah halaman atau setelah 10 menit.
function pantauKiriman(kodes, onMasuk, btn) {
  const ini = rute;
  const awal = Object.fromEntries(S.toko.map((t) => [t.kode, t.kiriman_terakhir_at || '']));
  const tunggu = new Set(kodes);
  const mulai = Date.now();
  const label = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Menunggu toko…'; }
  const selesai = () => { if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = label; } };
  const cek = async () => {
    if (ini !== rute) return;
    try { S.toko = await rpc('status_koneksi_toko'); } catch (_) { /* dicoba lagi */ }
    if (ini !== rute) return;
    const masuk = S.toko.filter((t) => tunggu.has(t.kode) && (t.kiriman_terakhir_at || '') !== awal[t.kode]).map((t) => t.kode);
    if (masuk.length) {
      masuk.forEach((k) => tunggu.delete(k));
      toast(`Data terbaru ${masuk.join(', ')} sudah masuk.`, 'ok');
      if (onMasuk) { try { await onMasuk(masuk); } catch (e) { toast(pesanError(e), 'bad'); } }
    }
    if (tunggu.size && Date.now() - mulai < PANTAU.batas) { setTimeout(cek, PANTAU.ms); return; }
    selesai();
    if (tunggu.size) toast(`Belum ada data dari ${[...tunggu].join(', ')}. PC toko mungkin mati / offline, atau Trizone belum versi 1.23.0. Permintaan tetap berlaku sampai toko mengirim.`);
  };
  if (!tunggu.size) { selesai(); return; }
  setTimeout(cek, PANTAU.ms);
}

// ---------------------------------------------------------------- Ringkasan
async function hRingkasan(el) {
  el.innerHTML = `${head('Ringkasan', 'Penjualan toko dan hal yang perlu ditindaklanjuti.', `${kontrolPeriode()}${tombolTarik('rkTarik')}`)}
    <div class="grid g4" id="rkStat"></div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><div class="card-head"><h2>Omzet harian</h2><span class="muted small" id="rkChartKet"></span></div><div id="rkChart"></div></div>
      <div class="card"><h2>Perlu perhatian</h2><ul class="daftar-perhatian" id="rkPerhatian"><li class="muted">Memuat…</li></ul></div>
    </div>
    <div class="card"><div class="card-head"><h2>Per toko</h2><button class="btn sm" id="rkCsv">Unduh CSV</button></div><div id="rkToko"></div></div>`;
  pasangPeriode(el, () => muat());
  let tokoRows = [];
  const kolomToko = [
    { k: 'kode_toko', judul: 'Toko', fmt: (v) => `<b>${esc(v)}</b> <span class="muted">${esc(namaToko(v))}</span>` },
    { k: 'jumlah_transaksi', judul: 'Transaksi', num: true, fmt: (v) => num(v) },
    { k: 'tunai', judul: 'Tunai', num: true, fmt: rp },
    { k: 'pembatalan', judul: 'Pembatalan', num: true, fmt: fmtBatal },
    { k: 'omzet_special', judul: 'Omzet Special', num: true, fmt: rp }, { k: 'omzet_houseware', judul: 'Omzet Houseware', num: true, fmt: rp },
    { k: 'omzet_lain', judul: 'Omzet Lainnya', num: true, fmt: rp },
    { k: 'omzet', judul: 'Total Omzet', num: true, fmt: (v) => `<b>${rp(v)}</b>` },
    { k: 'kiriman', judul: 'Data terakhir masuk', fmt: (v) => esc(relatif(v)) },
  ];
  // Kolom Omzet Lainnya hanya bila ada penjualan di luar SPECIAL / HOUSEWARE
  const kolomTokoTampil = () => kolomToko.filter((c) => c.k !== 'omzet_lain' || tokoRows.some((r) => Number(r.omzet_lain || 0) !== 0));
  $('#rkCsv', el).addEventListener('click', () => unduhCsv(`ringkasan_${periode().dari}_${periode().sampai}.csv`, kolomTokoTampil(), tokoRows));
  $('#rkTarik', el).addEventListener('click', (e) => tarikData(null, () => Promise.all([muat(), perhatian()]), e.currentTarget));

  async function muat() {
    const p = periode();
    const [rk, harian] = await Promise.all([
      rpc('laporan_ringkasan', { p_dari: p.dari, p_sampai: p.sampai }),
      rpc('laporan_harian', { p_dari: p.dari, p_sampai: p.sampai }),
    ]);
    const omzet = rk.reduce((a, r) => a + Number(r.omzet), 0);
    const trx = rk.reduce((a, r) => a + Number(r.jumlah_transaksi), 0);
    const hari = selisihHari(p.dari, p.sampai) + 1;
    $('#rkStat', el).innerHTML = [
      ['Omzet', rp(omzet), `${num(hari)} hari · ${fmtTgl(p.dari)} – ${fmtTgl(p.sampai)}`],
      ['Transaksi', num(trx), `${num(trx / hari, 1)} per hari`],
      ['Rata-rata per struk', trx ? rp(omzet / trx) : '-', 'omzet ÷ transaksi'],
      ['Toko berjualan', `${num(rk.filter((r) => Number(r.omzet) > 0).length)} / ${num(S.toko.length)}`, 'toko dengan penjualan di periode ini'],
    ].map(([l, v, s]) => `<div class="card stat"><div class="label">${l}</div><div class="nilai">${v}</div><div class="sub">${s}</div></div>`).join('');
    $('#rkChart', el).innerHTML = grafikHarian(harian, p);
    $('#rkChartKet', el).textContent = 'semua toko';
    const status = Object.fromEntries(S.toko.map((t) => [t.kode, t]));
    tokoRows = S.toko.map((t) => ({ kode_toko: t.kode, omzet: 0, jumlah_transaksi: 0, tunai: 0, qris: 0, transfer: 0, pembatalan: 0, jumlah_pembatalan: 0,
      omzet_special: 0, omzet_houseware: 0, omzet_lain: 0,
      ...(rk.find((r) => r.kode_toko === t.kode) || {}),
      kiriman: status[t.kode] && status[t.kode].kiriman_terakhir_at }));
    $('#rkToko', el).innerHTML = tabel(kolomTokoTampil(), tokoRows);
  }

  async function perhatian() {
    const li = [];
    const kemarin = geser(hariIni(), -1);
    const kosong = () => [];
    // Semua permintaan sekaligus (bukan berurutan); yang gagal (mis. migrasi belum dipasang) tidak menyembunyikan butir lain
    const [belum, sj, so, po, returBelum, opk, batal, pesanan] = await Promise.all([
      isKantor() ? rpc('laporan_belum_masuk', { p_tanggal: kemarin }) : [],
      isKantor() ? q(sb.from('v_pencocokan_sj').select('status').in('status', ['BELUM_DIINPUT', 'SELISIH_QTY', 'BARANG_SALAH', 'SATUAN_BELUM_JELAS', 'PELANGGAN_BELUM_DIPETAKAN']).limit(2000)) : [],
      isKantor() ? q(sb.from('stok_opname_review').select('no_op').eq('status', 'BARU').limit(2000)) : [],
      isKantor() ? q(sb.from('po').select('no_po').eq('status', 'USULAN').limit(500)) : [],
      isKantor() ? rpc('laporan_retur_toko', { p_kode_toko: null, p_status: 'BELUM' }).catch(kosong) : [],
      isKantor() ? q(sb.from('opname_kantor').select('no_dok,kode_toko').eq('status', 'dikirim').lt('dibuat_at', new Date(Date.now() - 3600e3).toISOString()).limit(500)).catch(kosong) : [],
      rpc('laporan_pembatalan', { p_dari: geser(hariIni(), -6), p_sampai: hariIni(), p_batas: 2000 }).catch(kosong),
      rpc('laporan_pesanan', { p_status: 'baru', p_batas: 5000 }).catch(kosong),
    ]);
    if (belum.length) li.push(['bad', `${belum.length} toko belum menutup shift ${fmtTgl(kemarin)}`, belum.map((b) => b.kode).join(', '), 'toko']);
    if (sj.length) li.push(['warn', `${sj.length} surat jalan perlu dicek`, '', 'kiriman', 'sj']);
    if (so.length) li.push(['warn', `${so.length} stok opname menunggu review`, '', 'penyesuaian', 'so']);
    if (po.length) li.push([isOwner() ? 'warn' : 'info', `${po.length} usulan PO ${isOwner() ? 'menunggu persetujuan Anda' : 'menunggu persetujuan owner'}`, '', 'pembelian']);
    if (returBelum.length) li.push(['warn', `${returBelum.length} retur toko ke supplier belum diinput di Accurate`, [...new Set(returBelum.map((r) => r.kode_toko))].join(', '), 'kiriman', 'toko']);
    if (opk.length) li.push(['warn', `${opk.length} opname kantor belum diterapkan toko (lebih dari 1 jam)`, [...new Set(opk.map((o) => o.kode_toko))].join(', '), 'penyesuaian', 'kantor']);
    const lambat = S.toko.filter((t) => !t.kiriman_terakhir_at || Date.now() - new Date(t.kiriman_terakhir_at) > 26 * 3600e3);
    if (lambat.length && isKantor()) li.push(['info', `${lambat.length} toko belum mengirim data lebih dari sehari`, lambat.map((t) => t.kode).join(', '), 'toko']);
    if (batal.length) li.push(['info', `${batal.length} nota dibatalkan dalam 7 hari terakhir`, [...new Set(batal.map((b) => b.kode_toko))].join(', '), 'penjualan', 'batal']);
    const pesananLewat = pesanan.filter((r) => r.lewat);
    if (pesananLewat.length) {
      li.push(['warn', `${pesananLewat.length} pesanan pelanggan lewat tanggal ambil`, [...new Set(pesananLewat.map((r) => r.kode_toko))].join(', '), 'pesanan']);
    }
    if (!$('#rkPerhatian', el)) return; // halaman sudah ditinggalkan
    $('#rkPerhatian', el).innerHTML = li.length ? li.map(([k, t, s, hal, tab]) =>
      `<li><span class="pill ${k}">${k === 'bad' ? 'Penting' : k === 'warn' ? 'Cek' : 'Info'}</span><span>${esc(t)}${s ? ` <span class="muted small">${esc(s)}</span>` : ''}</span><a href="#${hal}" class="small"${tab ? ` data-tab="${tab}"` : ''}>Buka</a></li>`).join('')
      : '<li class="muted">Tidak ada yang perlu ditindaklanjuti.</li>';
  }
  $('#rkPerhatian', el).addEventListener('click', (e) => {
    const a = e.target.closest('a[data-tab]');
    if (!a) return;
    const hal = a.getAttribute('href');
    if (hal === '#stok') S.tabStok = a.dataset.tab;
    else if (hal === '#penyesuaian') S.tabPenyesuaian = a.dataset.tab;
    else if (hal === '#kiriman') S.tabKiriman = a.dataset.tab;
    else S.tabPenjualan = a.dataset.tab;
  });

  await Promise.all([muat(), perhatian().catch((e) => { $('#rkPerhatian', el).innerHTML = `<li class="muted">${esc(pesanError(e))}</li>`; })]);
}

function grafikHarian(rows, p) {
  const n = selisihHari(p.dari, p.sampai) + 1;
  if (n > 120) return '<div class="kosong">Grafik ditampilkan untuk periode sampai 120 hari.</div>';
  const peta = Object.fromEntries(rows.map((r) => [r.tanggal, Number(r.omzet)]));
  const data = Array.from({ length: n }, (_, i) => { const t = geser(p.dari, i); return { t, v: peta[t] || 0 }; });
  const max = Math.max(...data.map((d) => d.v), 1);
  const W = 700; const H = 180; const kiri = 64; const bawah = 22; const atas = 8;
  const lebar = (W - kiri - 4) / n;
  const y = (v) => atas + (H - atas - bawah) * (1 - v / max);
  const ticks = [0, max / 2, max];
  const label = (v) => (v >= 1e6 ? `${num(v / 1e6, 1)} jt` : v >= 1e3 ? `${num(v / 1e3)} rb` : num(v));
  const tLabel = (t) => new Date(`${t}T00:00:00Z`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const idxLabel = n <= 8 ? data.map((_, i) => i) : [0, Math.floor((n - 1) / 2), n - 1];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Grafik omzet harian">
    ${ticks.map((v) => `<line class="grid-l" x1="${kiri}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text x="${kiri - 6}" y="${y(v) + 4}" text-anchor="end">${label(v)}</text>`).join('')}
    ${data.map((d, i) => { const libur = [0, 6].includes(new Date(`${d.t}T00:00:00Z`).getUTCDay());
      return `<rect class="bar${libur ? ' libur' : ''}" x="${kiri + i * lebar + lebar * 0.15}" y="${y(d.v)}" width="${Math.max(lebar * 0.7, 1)}" height="${H - bawah - y(d.v)}" rx="2"><title>${tLabel(d.t)}: ${rp(d.v)}</title></rect>`; }).join('')}
    ${idxLabel.map((i) => `<text x="${kiri + i * lebar + lebar / 2}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}">${tLabel(data[i].t)}</text>`).join('')}
  </svg>`;
}

// ---------------------------------------------------------------- Penjualan
async function hPenjualan(el) {
  let tab = S.tabPenjualan || 'produk';
  el.innerHTML = `${head('Penjualan', 'Penjualan per produk, tren, analisa ABC, per kasir, per hari, semua nota, dan pembatalan nota (per toko & per nota). Omzet sudah dikurangi pembatalan.', `${kontrolPeriode()}${pilihToko('pjToko')}${tombolTarik('pjTarik')}`)}
    ${tabs('pjTab', [['produk', 'Per produk'], ['tren', 'Naik / turun'], ['abc', 'Analisa ABC'], ['kasir', 'Per kasir'], ['harian', 'Per hari'], ['nota', 'Per nota'], ['batal', 'Pembatalan']], tab)}
    <div class="card"><div class="card-head"><h2 id="pjJudul"></h2><div class="row"><select id="pjUrut" aria-label="Urutkan"><option value="nilai">Urut nilai</option><option value="qty">Urut qty</option></select>
    <input type="search" id="pjCari" class="hidden" placeholder="Cari no. nota / kode / nama barang" aria-label="Cari nota" style="min-width:240px">
    <button class="btn sm" id="pjCsv">Unduh CSV</button></div></div><div id="pjIsi"><div class="kosong">Memuat…</div></div></div>`;
  let kolom = []; let baris = [];
  pasangPeriode(el, muat);
  pasangTabs(el, 'pjTab', (t) => { tab = t; S.tabPenjualan = t; muat(); });
  $('#pjToko', el).addEventListener('change', muat);
  $('#pjTarik', el).addEventListener('click', (e) => tarikData($('#pjToko', el).value || null, () => muat(), e.currentTarget));
  $('#pjUrut', el).addEventListener('change', muat);
  let tundaCari = null;
  $('#pjCari', el).addEventListener('input', () => { clearTimeout(tundaCari); tundaCari = setTimeout(muat, 400); });
  $('#pjCsv', el).addEventListener('click', () => unduhCsv(`penjualan_${tab}_${periode().dari}_${periode().sampai}.csv`, kolom, baris));

  async function muat() {
    const p = periode();
    const toko = $('#pjToko', el).value || null;
    $('#pjUrut', el).classList.toggle('hidden', tab !== 'produk');
    $('#pjCari', el).classList.toggle('hidden', tab !== 'nota');
    const isi = $('#pjIsi', el);
    isi.innerHTML = '<div class="kosong">Memuat…</div>';
    try {
      if (tab === 'nota') {
        const cari = $('#pjCari', el).value.trim();
        $('#pjJudul', el).textContent = 'Semua nota kasir';
        const nota = await rpc('laporan_nota', { p_dari: p.dari, p_sampai: p.sampai, p_kode_toko: toko, p_cari: cari || null, p_batas: BATAS_NOTA });
        const tot = nota.reduce((a, r) => a + Number(r.total), 0);
        isi.innerHTML = `<div class="row" style="justify-content:space-between;align-items:baseline;margin-bottom:6px">
            <div class="muted small" id="pjNotaRingkas">${num(nota.length)} nota${nota.length >= BATAS_NOTA ? ` (${num(BATAS_NOTA)} terbaru; persempit periode / toko untuk melihat semuanya)` : ''}
              · total ${esc(rp(tot))}${cari ? ` · berisi "${esc(cari)}"` : ''} · klik nota untuk rincian barang</div>
            <button class="btn sm" id="pjCsvBarisNota">Unduh rincian barang (CSV)</button></div>
          <div id="pjNota">${tabel(KOLOM_NOTA, nota, { klik: true, kosong: cari ? 'Tidak ada nota yang cocok dengan pencarian.' : 'Tidak ada nota di periode ini.' })}</div>`;
        onBaris($('#pjNota', isi), nota, detailNota);
        $('#pjCsvBarisNota', isi).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
          if (!nota.length) { toast('Tidak ada nota untuk diunduh.', 'bad'); return; }
          const rows = await barisNota(nota, toko);
          unduhCsv(`rincian_nota_${toko || 'semua'}_${p.dari}_${p.sampai}.csv`, KOLOM_CSV_BARIS_NOTA, rows);
        }));
        kolom = KOLOM_CSV_NOTA;
        baris = nota.map((r) => ({ ...r, waktu: fmtWaktu(r.waktu), status: teksStatusNota(r) }));
        return;
      }
      if (tab === 'produk') {
        $('#pjJudul', el).textContent = 'Penjualan per produk';
        baris = await rpc('laporan_penjualan_produk', { p_dari: p.dari, p_sampai: p.sampai, p_kode_toko: toko, p_urut: $('#pjUrut', el).value, p_batas: 500 });
        kolom = [{ k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
          { k: 'qty', judul: 'Qty (Biji)', num: true, fmt: (v) => num(v) }, { k: 'nilai', judul: 'Nilai', num: true, fmt: rp },
          { k: 'jumlah_toko', judul: 'Toko', num: true, fmt: (v) => num(v) }];
      } else if (tab === 'tren') {
        const len = selisihHari(p.dari, p.sampai) + 1;
        const db = geser(p.dari, -len); const sb2 = geser(p.dari, -1);
        $('#pjJudul', el).textContent = `${fmtTgl(p.dari)} – ${fmtTgl(p.sampai)} dibanding ${fmtTgl(db)} – ${fmtTgl(sb2)}`;
        baris = await rpc('laporan_tren_produk', { p_dari: p.dari, p_sampai: p.sampai, p_dari_banding: db, p_sampai_banding: sb2, p_kode_toko: toko, p_batas: 200 });
        kolom = [{ k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
          { k: 'qty_periode', judul: 'Periode ini', num: true, fmt: (v) => num(v) }, { k: 'qty_banding', judul: 'Pembanding', num: true, fmt: (v) => num(v) },
          { k: 'selisih', judul: 'Selisih', num: true, fmt: (v) => `<span class="pill ${Number(v) > 0 ? 'ok' : Number(v) < 0 ? 'bad' : ''}">${Number(v) > 0 ? '▲ ' : Number(v) < 0 ? '▼ ' : ''}${num(Math.abs(v))}</span>` },
          { k: 'persen', judul: '%', num: true, fmt: (v) => (v === null ? 'baru' : `${num(v, 1)}%`) }];
      } else if (tab === 'abc') {
        $('#pjJudul', el).textContent = 'Analisa ABC (A = penyumbang 80% omzet pertama)';
        baris = await rpc('laporan_abc', { p_dari: p.dari, p_sampai: p.sampai, p_kode_toko: toko });
        kolom = [{ k: 'kelas', judul: 'Kelas', fmt: (v) => `<span class="pill ${v === 'A' ? 'ok' : v === 'B' ? 'info' : ''}">${esc(v)}</span>` },
          { k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
          { k: 'nilai', judul: 'Nilai', num: true, fmt: rp }, { k: 'persen', judul: '% omzet', num: true, fmt: (v) => `${num(v, 1)}%` },
          { k: 'persen_kumulatif', judul: '% kumulatif', num: true, fmt: (v) => `${num(v, 1)}%` }];
      } else if (tab === 'kasir') {
        $('#pjJudul', el).textContent = 'Penjualan per kasir dan metode bayar';
        let qy = sb.from('v_penjualan_kasir').select('*').gte('tanggal', p.dari).lte('tanggal', p.sampai).limit(5000);
        if (toko) qy = qy.eq('kode_toko', toko);
        const rows = await q(qy);
        const g = new Map();
        for (const r of rows) {
          const k = `${r.kode_toko}|${r.kasir}`;
          if (!g.has(k)) g.set(k, { kode_toko: r.kode_toko, kasir: r.kasir, TUNAI: 0, QRIS: 0, TRANSFER: 0, total: 0, struk: 0, pembatalan: 0, jumlah_pembatalan: 0 });
          const x = g.get(k);
          x[r.metode] = (x[r.metode] || 0) + Number(r.nilai);
          x.total += Number(r.nilai);
          x.struk += Number(r.jumlah_struk);
          x.pembatalan += Number(r.pembatalan || 0);
          x.jumlah_pembatalan += Number(r.jumlah_pembatalan || 0);
        }
        baris = [...g.values()].sort((a, b) => b.total - a.total);
        kolom = [{ k: 'kode_toko', judul: 'Toko' }, { k: 'kasir', judul: 'Kasir' }, { k: 'struk', judul: 'Struk', num: true, fmt: (v) => num(v) },
          { k: 'TUNAI', judul: 'Tunai', num: true, fmt: rp }, { k: 'QRIS', judul: 'QRIS', num: true, fmt: rp }, { k: 'TRANSFER', judul: 'Transfer', num: true, fmt: rp },
          { k: 'pembatalan', judul: 'Pembatalan', num: true, fmt: fmtBatal }, { k: 'total', judul: 'Total', num: true, fmt: rp }];
      } else if (tab === 'batal') {
        $('#pjJudul', el).textContent = 'Pembatalan nota (disetujui di toko dengan PIN)';
        const [ring, nota] = await Promise.all([
          rpc('laporan_ringkasan', { p_dari: p.dari, p_sampai: p.sampai }),
          rpc('laporan_pembatalan', { p_dari: p.dari, p_sampai: p.sampai, p_kode_toko: toko, p_batas: 2000 }),
        ]);
        const perToko = ringkasBatalPerToko(ring, nota, toko);
        const tot = perToko.reduce((a, r) => ({ jumlah: a.jumlah + r.jumlah, nilai: a.nilai + r.nilai, kotor: a.kotor + r.kotor }), { jumlah: 0, nilai: 0, kotor: 0 });
        isi.innerHTML = `<div class="row" style="justify-content:space-between;align-items:baseline;margin-bottom:6px"><div><b>Per toko</b>
            <span class="muted small" id="pjBatalRingkas">${perToko.length ? `· ${num(tot.jumlah)} nota dibatalkan · ${esc(rp(tot.nilai))} · ${num(tot.kotor ? (tot.nilai / tot.kotor) * 100 : 0, 2)}% dari penjualan kotor · klik toko untuk notanya saja` : ''}</span></div>
            <button class="btn sm" id="pjCsvBatalToko">Unduh CSV per toko</button></div>
          <div id="pjBatalToko">${tabel(KOLOM_BATAL_TOKO, perToko, { klik: true, kosong: 'Tidak ada nota yang dibatalkan di periode ini.' })}</div>
          <div style="margin:16px 0 6px"><b id="pjBatalJudulNota">Per nota${toko ? ` · ${esc(toko)}` : ''} (${num(nota.length)}${nota.length >= 2000 ? ', 2.000 terbaru' : ''})</b>
            <span class="muted small">· klik nota untuk rincian barang · Unduh CSV = daftar per nota</span></div>
          <div id="pjBatalNota">${tabel(KOLOM_BATAL, nota, { klik: true, kosong: 'Tidak ada nota yang dibatalkan di periode ini.' })}</div>`;
        onBaris($('#pjBatalToko', isi), perToko, (r) => { $('#pjToko', el).value = r.kode_toko; muat(); });
        onBaris($('#pjBatalNota', isi), nota, detailBatal);
        $('#pjCsvBatalToko', isi).addEventListener('click', () => unduhCsv(`pembatalan_per_toko_${p.dari}_${p.sampai}.csv`, KOLOM_CSV_BATAL_TOKO,
          perToko.map((r) => ({ ...r, nama: namaToko(r.kode_toko), terakhir: r.terakhir ? fmtWaktu(r.terakhir) : '' }))));
        kolom = KOLOM_CSV_BATAL_NOTA;
        baris = nota.map((r) => ({ ...r, waktu: fmtWaktu(r.waktu), waktu_struk_asal: r.waktu_struk_asal ? fmtWaktu(r.waktu_struk_asal) : '' }));
        return;
      } else {
        $('#pjJudul', el).textContent = 'Penjualan per hari';
        baris = await rpc('laporan_harian', { p_dari: p.dari, p_sampai: p.sampai, p_kode_toko: toko });
        // Omzet per kategori (sudah dikurangi pembatalan); kolom Lainnya hanya bila ada barang di luar SPECIAL / HOUSEWARE
        const adaLain = baris.some((r) => Number(r.omzet_lain || 0) !== 0);
        kolom = [{ k: 'tanggal', judul: 'Tanggal', fmt: (v) => esc(fmtTgl(v)) }, { k: 'jumlah_transaksi', judul: 'Transaksi', num: true, fmt: (v) => num(v) },
          { k: 'pembatalan', judul: 'Pembatalan', num: true, fmt: fmtBatal },
          { k: 'omzet_special', judul: 'Omzet Special', num: true, fmt: rp }, { k: 'omzet_houseware', judul: 'Omzet Houseware', num: true, fmt: rp },
          ...(adaLain ? [{ k: 'omzet_lain', judul: 'Omzet Lainnya', num: true, fmt: rp }] : []),
          { k: 'omzet', judul: 'Total Omzet', num: true, fmt: (v) => `<b>${rp(v)}</b>` }];
      }
      isi.innerHTML = tabel(kolom, baris, { kosong: 'Tidak ada penjualan di periode ini.' });
    } catch (e) { isi.innerHTML = `<div class="kosong">${esc(pesanError(e))}</div>`; }
  }
  await muat();
}

const KOLOM_BATAL = [
  { k: 'waktu', judul: 'Waktu batal', fmt: (v) => esc(fmtWaktu(v)) },
  { k: 'kode_toko', judul: 'Toko', fmt: (v) => `<b>${esc(v)}</b> <span class="muted">${esc(namaToko(v))}</span>` },
  { k: 'no_struk_asal', judul: 'Nota asal', fmt: (v, r) => `<span class="mono">${esc(v || '-')}</span>${r.waktu_struk_asal ? ` <span class="muted small">${esc(fmtWaktu(r.waktu_struk_asal))}</span>` : ''}` },
  { k: 'total', judul: 'Total', num: true, fmt: rp },
  { k: 'alasan', judul: 'Alasan' },
  { k: 'diminta_oleh', judul: 'Diminta oleh' },
  { k: 'disetujui_oleh', judul: 'Disetujui oleh', fmt: (v) => (v ? `<b>${esc(v)}</b>` : '<span class="muted">-</span>') },
  { k: 'no_batal', judul: 'No. pembatalan', fmt: (v) => `<span class="mono">${esc(v)}</span>` },
];

// Rincian satu pembatalan: barang di nota BTL- (baris minus di penjualan) ditampilkan positif
async function detailBatal(b) {
  const rows = await q(sb.from('penjualan').select('baris_ke,sku,nama,qty,harga,subtotal').eq('kode_toko', b.kode_toko)
    .eq('shift_uid', b.shift_uid).eq('no_struk', b.no_batal).order('baris_ke'));
  const barang = rows.map((r) => ({ ...r, qty: -Number(r.qty), subtotal: -Number(r.subtotal) }));
  const info = [['Toko', `${b.kode_toko} · ${namaToko(b.kode_toko)}`], ['Nota asal', `${b.no_struk_asal || '-'}${b.waktu_struk_asal ? ` (${fmtWaktu(b.waktu_struk_asal)})` : ''}`],
    ['Dibatalkan', fmtWaktu(b.waktu)], ['Kasir shift', b.kasir || '-'], ['Diminta oleh', b.diminta_oleh || '-'], ['Disetujui oleh (PIN)', b.disetujui_oleh || '-'],
    ['Alasan', b.alasan || '-'], ['Total', rp(b.total)]];
  modal({
    judul: `Pembatalan ${b.no_batal}`, lebar: true,
    isi: `<table class="tbl" style="margin-bottom:12px"><tbody>${info.map(([k, v]) => `<tr><td class="muted" style="width:180px">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>
      ${tabel([{ k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
        { k: 'qty', judul: 'Qty (Biji)', num: true, fmt: (v) => num(v) }, { k: 'harga', judul: 'Harga', num: true, fmt: rp },
        { k: 'subtotal', judul: 'Subtotal', num: true, fmt: rp }], barang, { kosong: 'Rincian barang belum masuk.' })}
      <p class="muted small">Nota asal tidak dihapus. Pembatalan tercatat sebagai nota baru berisi barang minus, jadi omzet dan stok toko sudah terkoreksi.</p>`,
    aksi: [{ label: 'Tutup', kelas: 'primary' }],
  });
}

// ---------------------------------------------------------------- Semua nota (tab Per nota di Penjualan)
const BATAS_NOTA = 2000;
const teksStatusNota = (r) => (r.jenis === 'dibatalkan' ? `Dibatalkan (${r.no_terkait || '-'})` : r.jenis === 'pembatalan' ? `Pembatalan nota ${r.no_terkait || '-'}` : 'Sah');
const KOLOM_NOTA = [
  { k: 'waktu', judul: 'Waktu', fmt: (v) => esc(fmtWaktu(v)) },
  { k: 'kode_toko', judul: 'Toko', fmt: (v) => `<b>${esc(v)}</b> <span class="muted">${esc(namaToko(v))}</span>` },
  { k: 'no_struk', judul: 'No. nota', fmt: (v) => `<span class="mono">${esc(v)}</span>` },
  { k: 'kasir', judul: 'Kasir' },
  { k: 'metode_bayar', judul: 'Bayar' },
  { k: 'jumlah_barang', judul: 'Barang', num: true, fmt: (v) => num(v) },
  { k: 'qty', judul: 'Qty (Biji)', num: true, fmt: (v) => num(v) },
  { k: 'total', judul: 'Total', num: true, fmt: rp },
  { k: 'jenis', judul: 'Status', fmt: (v, r) => (v === 'dibatalkan' ? `<span class="pill bad">Dibatalkan</span> <span class="mono small">${esc(r.no_terkait || '')}</span>`
    : v === 'pembatalan' ? `<span class="pill warn">Pembatalan</span> <span class="muted small">nota</span> <span class="mono small">${esc(r.no_terkait || '-')}</span>` : '') },
];
const KOLOM_CSV_NOTA = [{ k: 'waktu', judul: 'Waktu' }, { k: 'kode_toko', judul: 'Toko' }, { k: 'no_struk', judul: 'No. nota' }, { k: 'kasir', judul: 'Kasir' },
  { k: 'metode_bayar', judul: 'Bayar' }, { k: 'jumlah_barang', judul: 'Barang' }, { k: 'qty', judul: 'Qty (Biji)' }, { k: 'total', judul: 'Total' },
  { k: 'status', judul: 'Status' }, { k: 'alasan', judul: 'Alasan batal' }, { k: 'disetujui_oleh', judul: 'Batal disetujui oleh' }];
const KOLOM_CSV_BARIS_NOTA = [{ k: 'waktu', judul: 'Waktu' }, { k: 'kode_toko', judul: 'Toko' }, { k: 'no_struk', judul: 'No. nota' }, { k: 'kasir', judul: 'Kasir' },
  { k: 'metode_bayar', judul: 'Bayar' }, { k: 'baris_ke', judul: 'Baris' }, { k: 'sku', judul: 'SKU' }, { k: 'nama', judul: 'Nama' }, { k: 'qty', judul: 'Qty (Biji)' },
  { k: 'harga', judul: 'Harga' }, { k: 'subtotal', judul: 'Subtotal' }, { k: 'status', judul: 'Status nota' }];

// Rincian barang semua nota di daftar (urutan daftar), diambil per halaman dari tanggal nota tertua di daftar
async function barisNota(nota, toko) {
  const kunci = (r) => `${r.kode_toko}|${r.shift_uid}|${r.no_struk}`;
  const urut = new Map(nota.map((n, i) => [kunci(n), i]));
  const dari = nota.reduce((a, n) => (n.tanggal < a ? n.tanggal : a), nota[0].tanggal);
  const sampai = nota.reduce((a, n) => (n.tanggal > a ? n.tanggal : a), nota[0].tanggal);
  const rows = await ambilSemua(() => {
    let qy = sb.from('penjualan').select('kode_toko,shift_uid,no_struk,baris_ke,sku,nama,qty,harga,subtotal').gte('tanggal', dari).lte('tanggal', sampai)
      .order('kode_toko').order('shift_uid').order('no_struk').order('baris_ke');
    if (toko) qy = qy.eq('kode_toko', toko);
    return qy;
  });
  return rows.filter((r) => urut.has(kunci(r)))
    .sort((a, b) => urut.get(kunci(a)) - urut.get(kunci(b)) || a.baris_ke - b.baris_ke)
    .map((r) => {
      const n = nota[urut.get(kunci(r))];
      return { ...r, waktu: fmtWaktu(n.waktu), kasir: n.kasir, metode_bayar: n.metode_bayar, status: teksStatusNota(n) };
    });
}

// Rincian satu nota: barang, harga, subtotal; status pembatalan
async function detailNota(n) {
  const rows = await q(sb.from('penjualan').select('baris_ke,sku,nama,qty,harga,subtotal').eq('kode_toko', n.kode_toko)
    .eq('shift_uid', n.shift_uid).eq('no_struk', n.no_struk).order('baris_ke'));
  const info = [['Toko', `${n.kode_toko} · ${namaToko(n.kode_toko)}`], ['Waktu', fmtWaktu(n.waktu)], ['Kasir', n.kasir || '-'], ['Bayar', n.metode_bayar || '-'],
    ['Status', teksStatusNota(n)],
    ...(n.jenis === 'dibatalkan' ? [['Dibatalkan', n.waktu_terkait ? fmtWaktu(n.waktu_terkait) : '-']] : []),
    ...(n.jenis !== 'jual' ? [['Alasan batal', n.alasan || '-'], ['Disetujui oleh (PIN)', n.disetujui_oleh || '-']] : []),
    ['Total', rp(n.total)]];
  modal({
    judul: `Nota ${n.no_struk}`, lebar: true,
    isi: `<table class="tbl" style="margin-bottom:12px"><tbody>${info.map(([k, v]) => `<tr><td class="muted" style="width:180px">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>
      ${tabel([{ k: 'baris_ke', judul: '#', num: true }, { k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
        { k: 'qty', judul: 'Qty (Biji)', num: true, fmt: (v) => num(v) }, { k: 'harga', judul: 'Harga', num: true, fmt: rp },
        { k: 'subtotal', judul: 'Subtotal', num: true, fmt: rp }], rows, { kosong: 'Rincian barang belum masuk.' })}
      ${n.jenis === 'pembatalan' ? '<p class="muted small">Nota pembatalan berisi barang minus: barang kembali ke stok dan omzet nota asal dikurangi.</p>' : ''}`,
    aksi: [{ label: 'Tutup', kelas: 'primary' }],
  });
}

// ---------------------------------------------------------------- Pembatalan nota per toko (tab Pembatalan di Penjualan)
const KOLOM_BATAL_TOKO = [
  { k: 'kode_toko', judul: 'Toko', fmt: (v) => `<b>${esc(v)}</b> <span class="muted">${esc(namaToko(v))}</span>` },
  { k: 'jumlah', judul: 'Nota batal', num: true, fmt: (v) => num(v) },
  { k: 'nilai', judul: 'Nilai batal', num: true, fmt: rp },
  { k: 'kotor', judul: 'Penjualan kotor', num: true, fmt: rp },
  { k: 'persen', judul: '% batal', num: true, fmt: (v) => `${num(v, 2)}%` },
  { k: 'terakhir', judul: 'Batal terakhir', fmt: (v) => esc(v ? fmtWaktu(v) : '-') },
];
const KOLOM_CSV_BATAL_TOKO = [{ k: 'kode_toko', judul: 'Toko' }, { k: 'nama', judul: 'Nama toko' }, { k: 'jumlah', judul: 'Nota batal' }, { k: 'nilai', judul: 'Nilai batal' },
  { k: 'kotor', judul: 'Penjualan kotor' }, { k: 'persen', judul: '% batal' }, { k: 'terakhir', judul: 'Batal terakhir' }];
const KOLOM_CSV_BATAL_NOTA = [{ k: 'waktu', judul: 'Waktu batal' }, { k: 'kode_toko', judul: 'Toko' }, { k: 'no_batal', judul: 'No. pembatalan' }, { k: 'no_struk_asal', judul: 'Nota asal' },
  { k: 'waktu_struk_asal', judul: 'Waktu nota asal' }, { k: 'kasir', judul: 'Kasir shift' }, { k: 'qty', judul: 'Qty (Biji)' }, { k: 'total', judul: 'Total' },
  { k: 'alasan', judul: 'Alasan' }, { k: 'diminta_oleh', judul: 'Diminta oleh' }, { k: 'disetujui_oleh', judul: 'Disetujui oleh' }];

// Per toko: jumlah & nilai nota batal, penjualan kotor (omzet + pembatalan), % batal, waktu batal terakhir
function ringkasBatalPerToko(ring, nota, toko) {
  const terakhir = {};
  for (const n of nota) if (!terakhir[n.kode_toko] || n.waktu > terakhir[n.kode_toko]) terakhir[n.kode_toko] = n.waktu;
  return ring.filter((r) => Number(r.jumlah_pembatalan) > 0 && (!toko || r.kode_toko === toko)).map((r) => {
    const kotor = Number(r.omzet) + Number(r.pembatalan);
    return { kode_toko: r.kode_toko, jumlah: Number(r.jumlah_pembatalan), nilai: Number(r.pembatalan), kotor,
      persen: kotor > 0 ? Math.round((Number(r.pembatalan) / kotor) * 10000) / 100 : 0, terakhir: terakhir[r.kode_toko] || null };
  }).sort((a, b) => b.nilai - a.nilai);
}

// ---------------------------------------------------------------- Pesanan pelanggan (dari Trizone)
const STATUS_PESANAN = { baru: ['warn', 'Belum diambil'], diambil: ['ok', 'Diambil'], batal: ['', 'Batal'] };
const ZONA_AMBIL = { floor: 'Display Toko', warehouse: 'Gudang Utama' };

async function hPesanan(el) {
  const f = S.filterPesanan || (S.filterPesanan = { status: 'baru', toko: '', cari: '' });
  const STATUS = [['baru', 'Belum diambil'], ['diambil', 'Sudah diambil'], ['batal', 'Batal'], ['', 'Semua status']];
  const UANG = ['total', 'deposit', 'sisa'];
  const tanpaUang = tanpaPenjualan();
  el.innerHTML = `${head('Pesanan Pelanggan', `Pesanan pelanggan yang dicatat di Trizone: barang yang dipesan${tanpaUang ? '' : ', deposit (uang muka),'} dan tanggal ambil. Ikut terkirim bersama stok toko. Klik pesanan untuk rincian barang.`,
    `<select id="psStatus" aria-label="Status">${STATUS.map(([v, l]) => `<option value="${v}" ${f.status === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
     ${pilihToko('psToko', f.toko)}<input id="psCari" placeholder="No. pesanan, nama, atau HP" style="min-width:200px" value="${esc(f.cari)}">`)}
    <div class="card"><div class="card-head"><div><h2>Pesanan</h2><div class="muted small" id="psRingkas"></div></div><button class="btn sm" id="psCsv">Unduh CSV</button></div>
      <div id="psIsi"><div class="kosong">Memuat…</div></div></div>`;
  const kolom = [
    { k: 'kode_toko', judul: 'Toko', fmt: (v) => `<b>${esc(v)}</b> <span class="muted">${esc(namaToko(v))}</span>` },
    { k: 'no_pesanan', judul: 'No. pesanan', fmt: (v) => `<span class="mono">${esc(v)}</span>` },
    { k: 'nama_pelanggan', judul: 'Pelanggan', fmt: (v, r) => `${esc(v)}${r.hp ? `<div class="muted small">${esc(r.hp)}</div>` : ''}` },
    { k: 'tanggal_ambil', judul: 'Tanggal ambil', fmt: (v, r) => `${esc(fmtTgl(v))}${r.lewat ? ' <span class="pill bad">lewat</span>' : ''}` },
    { k: 'jumlah_barang', judul: 'Barang', num: true, fmt: (v, r) => `${num(v)} jenis<div class="muted small">${num(r.qty)} Biji</div>` },
    { k: 'total', judul: 'Total', num: true, fmt: rp },
    { k: 'deposit', judul: 'Deposit', num: true, fmt: rp },
    { k: 'sisa', judul: 'Sisa bayar', num: true, fmt: (v, r) => (r.status === 'baru' ? rp(v) : '<span class="muted">-</span>') },
    { k: 'status', judul: 'Status', fmt: (v, r) => `${pill(STATUS_PESANAN, v)}${r.selesai_at ? `<div class="muted small">${esc(fmtWaktu(r.selesai_at))}</div>` : ''}` },
    { k: 'dibuat_at', judul: 'Dibuat', fmt: (v, r) => `${esc(fmtWaktu(v))}${r.dibuat_oleh ? `<div class="muted small">${esc(r.dibuat_oleh)}</div>` : ''}` },
  ].filter((c) => !(tanpaUang && UANG.includes(c.k)));
  let rows = [];
  let t;
  let urut = 0;
  async function muat() {
    clearTimeout(t);
    const box = $('#psIsi', el);
    if (!box) return; // halaman sudah ditinggalkan
    const n = ++urut;
    try {
      const hasil = await rpc('laporan_pesanan', { p_status: f.status || null, p_kode_toko: f.toko || null, p_cari: f.cari || null, p_batas: 2000 });
      if (n !== urut || !box.isConnected) return; // ada muat yang lebih baru, atau halaman sudah ganti
      rows = hasil;
      const baru = rows.filter((r) => r.status === 'baru');
      const lewat = baru.filter((r) => r.lewat).length;
      const dep = baru.reduce((a, r) => a + Number(r.deposit), 0);
      $('#psRingkas', el).textContent = `${num(rows.length)} pesanan${baru.length
        ? ` · ${num(baru.length)} belum diambil${lewat ? `, ${num(lewat)} lewat tanggal ambil` : ''}${tanpaUang ? '' : ` · deposit tertahan ${rp(dep)}`}` : ''}`;
      box.innerHTML = tabel(kolom, rows, { klik: true, kosong: f.status === 'baru' ? 'Tidak ada pesanan yang belum diambil.' : 'Tidak ada pesanan.' });
      onBaris(box, rows, detailPesanan);
    } catch (e) { if (n === urut && box.isConnected) box.innerHTML = `<div class="kosong">${esc(pesanError(e))}</div>`; }
  }
  $('#psStatus', el).addEventListener('change', (e) => { f.status = e.target.value; muat(); });
  $('#psToko', el).addEventListener('change', (e) => { f.toko = e.target.value; muat(); });
  $('#psCari', el).addEventListener('input', (e) => { f.cari = e.target.value.trim(); clearTimeout(t); t = setTimeout(muat, 250); });
  $('#psCsv', el).addEventListener('click', () => unduhCsv(`pesanan_${f.status || 'semua'}_${hariIni()}.csv`,
    [{ k: 'kode_toko', judul: 'Toko' }, { k: 'no_pesanan', judul: 'No. pesanan' }, { k: 'nama_pelanggan', judul: 'Pelanggan' }, { k: 'hp', judul: 'HP' },
      { k: 'tanggal_ambil', judul: 'Tanggal ambil' }, { k: 'status', judul: 'Status' }, { k: 'jumlah_barang', judul: 'Jenis barang' }, { k: 'qty', judul: 'Qty (Biji)' },
      { k: 'total', judul: 'Total' }, { k: 'deposit', judul: 'Deposit' }, { k: 'sisa', judul: 'Sisa bayar' }, { k: 'catatan', judul: 'Catatan' },
      { k: 'dibuat_at', judul: 'Dibuat' }, { k: 'dibuat_oleh', judul: 'Dibuat oleh' }, { k: 'selesai_at', judul: 'Diambil / batal' },
      { k: 'no_nota', judul: 'Nota' }, { k: 'alasan_batal', judul: 'Alasan batal' }, { k: 'deposit_batal', judul: 'Deposit saat batal' },
      { k: 'batal_disetujui_oleh', judul: 'Batal disetujui oleh' }].filter((c) => !(tanpaUang && UANG.includes(c.k))),
    rows.map((r) => ({ ...r, status: (STATUS_PESANAN[r.status] || [])[1] || r.status, dibuat_at: fmtWaktu(r.dibuat_at), selesai_at: r.selesai_at ? fmtWaktu(r.selesai_at) : '' }))));
  await muat();
}

async function detailPesanan(p) {
  const tanpaUang = tanpaPenjualan();
  const baris = await q(sb.from('pesanan_toko_baris').select(tanpaUang ? 'baris_ke,sku,nama,qty' : 'baris_ke,sku,nama,qty,harga,subtotal')
    .eq('kode_toko', p.kode_toko).eq('no_pesanan', p.no_pesanan).order('baris_ke'));
  const oleh = (w, s) => `${fmtWaktu(w)}${s ? ` oleh ${s}` : ''}`;
  const info = [['Toko', `${p.kode_toko} · ${namaToko(p.kode_toko)}`], ['Pelanggan', `${p.nama_pelanggan}${p.hp ? ` (${p.hp})` : ''}`],
    ['Tanggal ambil', `${fmtTgl(p.tanggal_ambil)}${p.lewat ? ' (sudah lewat)' : ''}`], ['Dibuat', oleh(p.dibuat_at, p.dibuat_oleh)],
    ['Catatan', p.catatan || '-'], ...(tanpaUang ? [] : [['Total', rp(p.total)], ['Deposit (uang muka)', rp(p.deposit)]])];
  if (p.status === 'baru' && !tanpaUang) info.push(['Sisa bayar saat diambil', rp(p.sisa)]);
  if (p.status === 'diambil') info.push(['Diambil', oleh(p.selesai_at, p.selesai_oleh)], ['Nota penjualan', p.no_nota || '-'], ['Stok diambil dari', ZONA_AMBIL[p.zona_ambil] || p.zona_ambil || '-']);
  if (p.status === 'batal') {
    info.push(['Dibatalkan', oleh(p.selesai_at, p.selesai_oleh)], ['Alasan batal', p.alasan_batal || '-'],
      ['Deposit saat batal', p.deposit_batal === 'kembali' ? 'Dikembalikan ke pelanggan' : p.deposit_batal === 'hangus' ? 'Hangus' : '-'],
      ['Disetujui oleh (PIN)', p.batal_disetujui_oleh || '-']);
  }
  modal({
    judul: `Pesanan ${p.no_pesanan}`, lebar: true,
    isi: `<p style="margin-top:0">${pill(STATUS_PESANAN, p.status)}</p>
      <table class="tbl" style="margin-bottom:12px"><tbody>${info.map(([k, v]) => `<tr><td class="muted" style="width:200px">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>
      ${tabel([{ k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
        { k: 'qty', judul: 'Qty (Biji)', num: true, fmt: (v) => num(v) }, ...(tanpaUang ? [] : [{ k: 'harga', judul: 'Harga', num: true, fmt: rp },
          { k: 'subtotal', judul: 'Subtotal', num: true, fmt: rp }])], baris, { kosong: 'Rincian barang belum masuk.' })}`,
    aksi: [{ label: 'Tutup', kelas: 'primary' }],
  });
}

// ---------------------------------------------------------------- Stok & Barang, dan Penyesuaian (stock opname)
// Dua menu bertab dari satu fungsi. Stok & Barang (grup 'stok'): cari stok, stok lambat, mutasi & penerimaan; untuk kantor
// juga Master Barang. Penyesuaian (grup 'sesuai', kantor saja): opname dari kantor, penyesuaian persediaan, review SO toko,
// selisih vs Trizone. Alamat lama #barang / #opname membuka tab masing-masing.
const hPenyesuaian = (el) => hStok(el, { grup: 'sesuai' });
async function hStok(el, { grup = 'stok' } = {}) {
  const sesuai = grup === 'sesuai';
  const kunciTab = sesuai ? 'tabPenyesuaian' : 'tabStok';
  const daftar = sesuai ? [['kantor', 'Opname dari kantor'], ['sesuai', 'Penyesuaian persediaan'], ['so', 'Review stok opname'], ['selisih', 'Selisih vs Trizone']]
    : isShopee() ? [['cari', 'Cari stok']]
      : [['cari', 'Cari stok'], ['lambat', 'Stok lambat'], ['dok', 'Mutasi & penerimaan'], ...(isKantor() ? [['barang', 'Master Barang']] : [])];
  // Tab terakhir diingat
  let tab = daftar.some(([k]) => k === S[kunciTab]) ? S[kunciTab] : daftar[0][0];
  el.innerHTML = `${head(sesuai ? 'Penyesuaian' : isKantor() ? 'Stok & Barang' : 'Stok', sesuai
    ? 'Mengubah dan memeriksa stok toko dari kantor: opname dari kantor (tarik stok, hitung, kirim ke toko), penyesuaian persediaan per barang, review stok opname dari toko, dan selisih stok Trizone terhadap hitungan mother base.'
    : isKantor()
      ? 'Stok terkini tiap toko (dari Trizone), barang yang lama tidak terjual, riwayat mutasi & penerimaan toko; Master Barang: kode, barcode, harga jual, dan satuan untuk semua toko.'
      : isShopee() ? 'Stok terkini tiap toko (dari Trizone) per lokasi: Display, Gudang, BS, dan Shopee. Hanya melihat.'
        : 'Stok terkini toko (dari Trizone), barang yang lama tidak terjual, dan riwayat mutasi & penerimaan toko.', tombolTarik('stTarik'))}
    ${tabs('stTab', daftar, tab)}<div id="stIsi"></div>`;
  pasangTabs(el, 'stTab', (t) => { tab = t; S[kunciTab] = t; tampil(); });
  const isi = $('#stIsi', el);
  $('#stTarik', el).addEventListener('click', (e) => tarikData((S.filterStok && S.filterStok.toko) || null, () => tampil(), e.currentTarget));

  async function tampil() {
    isi.innerHTML = '<div class="card"><div class="kosong">Memuat…</div></div>';
    isi.onclick = null;
    try {
      if (tab === 'kantor') return await opnameKantor();
      if (tab === 'sesuai') return await penyesuaian();
      if (tab === 'so') return await reviewSo();
      if (tab === 'selisih') return await selisih();
      if (tab === 'cari') return await cari();
      if (tab === 'dok') return await dokumen();
      if (tab === 'barang') return await hBarang(isi, { dalamTab: true });
      return await lambat();
    } catch (e) { isi.innerHTML = `<div class="card"><div class="kosong">${esc(pesanError(e))}</div></div>`; }
  }

  // Rincian & pembatalan dokumen opname kantor: dipakai tab Opname dari kantor dan tab Penyesuaian persediaan
  const ZONA_OK = Object.fromEntries(MbOpnameKantor.ZONA.map((z) => [z.id, z.label]));
  const STATUS_OK = { dikirim: ['warn', 'Menunggu toko'], diterapkan: ['ok', 'Diterapkan'], batal: ['', 'Batal'],
    minta_batal: ['warn', 'Menunggu toko membatalkan'], dibatalkan: ['bad', 'Dibatalkan, stok dikembalikan'] };
  async function detailOpk(r, { bolehBuat, segarkan, sebutan = 'Opname' }) {
    const py = sebutan === 'Penyesuaian';
    const baris = await ambilSemua(() => sb.from('opname_kantor_baris').select('baris_ke,sku,nama,patokan,fisik,selisih').eq('opname_id', r.id).order('baris_ke'));
    const info = [['Toko', `${r.kode_toko} · ${namaToko(r.kode_toko)}`], ['Zona', ZONA_OK[r.zona] || r.zona], ['Stok patokan per', fmtWaktu(r.stok_per)],
      ['Dibuat', `${fmtWaktu(r.dibuat_at)}${r.dibuat_oleh_nama ? ` oleh ${r.dibuat_oleh_nama}` : ''}`], [py ? 'Alasan' : 'Catatan', (py ? String(r.catatan || '').replace(/^Penyesuaian:\s*/, '') : r.catatan) || '-'],
      ['Status', (STATUS_OK[r.status] || [])[1] || r.status]];
    if (r.status === 'diterapkan') {
      info.push(['Diterapkan di toko', `${fmtWaktu(r.diterapkan_at)}${r.no_op_toko ? ` · dokumen ${r.no_op_toko}` : ' · tidak ada barang yang dikenal toko'}`]);
      if ((r.dilewati || []).length) info.push(['Dilewati (tidak ada di Daftar Barang toko)', r.dilewati.join(', ')]);
    }
    if (r.status === 'batal') info.push(['Dibatalkan', `${r.batal_oleh_nama || ''}${r.batal_alasan ? ` · ${r.batal_alasan}` : ''}`]);
    if (['minta_batal', 'dibatalkan'].includes(r.status)) {
      info.push(['Diterapkan di toko', `${fmtWaktu(r.diterapkan_at)}${r.no_op_toko ? ` · dokumen ${r.no_op_toko}` : ''}`]);
      info.push(['Pembatalan diminta', `${fmtWaktu(r.batal_diminta_at)}${r.batal_diminta_nama ? ` oleh ${r.batal_diminta_nama}` : ''}${r.batal_alasan ? ` · ${r.batal_alasan}` : ''}`]);
      info.push(['Stok dikembalikan di toko', r.status === 'dibatalkan'
        ? `${fmtWaktu(r.dibatalkan_at)}${r.no_balik_toko ? ` · dokumen pembalik ${r.no_balik_toko}` : ' · tidak ada stok yang diubah'}`
        : 'Belum: toko memproses dalam ±5 menit bila PC toko menyala & online (Trizone 1.23.28 atau lebih baru)']);
    }
    const aksi = [{ label: 'Tutup', kelas: 'primary' }];
    // Unduh Excel: lembar Barang (rincian per barang, angka tetap angka) dan lembar Info (data dokumen)
    const kolomXl = ['SKU', 'Nama', py ? 'Stok sebelum' : 'Stok di file', py ? 'Stok jadi' : 'Fisik', py ? 'Penyesuaian' : 'Selisih'];
    aksi.unshift({ label: 'Unduh Excel', onClick: () => unduhXlsxAoa(`${sebutan}_${r.no_dok}.xlsx`, [
      ['Barang', [kolomXl, ...baris.map((b) => [b.sku, b.nama, Number(b.patokan), Number(b.fisik), Number(b.selisih)])], [14, 48, 14, 12, 12]],
      ['Info', [[`${sebutan} ${r.no_dok}`, ''], ...info], [32, 80]],
    ]) });
    if (bolehBuat && r.status === 'dikirim') {
      aksi.unshift({ label: 'Batalkan', kelas: 'danger', onClick: ({ tutup }) => { tutup(); batalOpk(r, segarkan, sebutan); } });
    }
    if (bolehBuat && r.status === 'diterapkan') {
      aksi.unshift({ label: 'Batalkan & kembalikan stok', kelas: 'danger', onClick: ({ tutup }) => { tutup(); batalOpk(r, segarkan, sebutan); } });
    }
    if (bolehBuat && r.status === 'minta_batal') {
      aksi.unshift({ label: 'Urungkan pembatalan', onClick: async ({ tutup }) => {
        await rpc('urungkan_batal_opname_kantor', { p_id: r.id });
        tutup(); toast(`Pembatalan ${r.no_dok} diurungkan.`); segarkan();
      } });
    }
    modal({
      judul: `${sebutan} ${r.no_dok}`, lebar: true, aksi,
      isi: `<table class="tbl" style="margin-bottom:12px"><tbody>${info.map(([k, v]) => `<tr><td class="muted" style="width:220px">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>
        ${tabel([{ k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
          { k: 'patokan', judul: py ? 'Stok sebelum' : 'Stok di file', num: true, fmt: (v) => num(v) }, { k: 'fisik', judul: py ? 'Stok jadi' : 'Fisik', num: true, fmt: (v) => num(v) },
          { k: 'selisih', judul: py ? 'Penyesuaian' : 'Selisih', num: true, fmt: (v) => `<span class="pill ${Number(v) < 0 ? 'bad' : Number(v) > 0 ? 'warn' : ''}">${num(v)}</span>` }], baris)}`,
    });
  }
  function batalOpk(r, segarkan, sebutan = 'Opname') {
    const sudah = r.status === 'diterapkan';
    modal({
      judul: `Batalkan ${r.no_dok}`,
      isi: `<p style="margin-top:0">${sudah
        ? `${sebutan} ini <b>sudah diterapkan</b> di toko ${esc(r.kode_toko)}${r.no_op_toko ? ` (dokumen ${esc(r.no_op_toko)})` : ''}. Bila dibatalkan, toko membalik selisihnya:
          stok tiap barang dikembalikan sebesar selisih opname ini (+${num(r.minus_qty)} / −${num(r.plus_qty)} Biji), penjualan &amp; mutasi sesudahnya tetap terhitung.
          Toko memproses dalam ±5 menit bila PC toko menyala &amp; online (perlu Trizone 1.23.28 atau lebih baru). Dokumen tetap tercatat sebagai Dibatalkan.`
        : 'Opname yang belum diterapkan toko dibatalkan. Bila toko ternyata sudah menerapkannya, status tetap menjadi Diterapkan.'}</p>
        <label class="f">Alasan<input id="okAlasan" placeholder="mis. salah hitung rak 3"></label>`,
      aksi: [{ label: 'Kembali' }, { label: sudah ? 'Batalkan & kembalikan stok' : `Batalkan ${sebutan.toLowerCase()}`, kelas: 'danger', onClick: async ({ tutup, el: m }) => {
        await rpc('batal_opname_kantor', { p_id: r.id, p_alasan: $('#okAlasan', m).value });
        tutup(); toast(sudah ? `${r.no_dok}: permintaan batal dikirim ke toko ${r.kode_toko}.` : `${r.no_dok} dibatalkan.`); segarkan();
      } }],
    });
  }

  // Penyesuaian persediaan: tambah / kurangi stok per barang & lokasi di satu toko tanpa file Excel. Dikirim lewat jalur
  // opname dari kantor (buat_opname_kantor): patokan = stok kiriman terakhir toko, fisik = patokan + penyesuaian, jadi toko
  // menambahkan selisihnya ke stok saat itu (penjualan sesudah stok ditarik tetap terhitung). Catatan dokumen diawali
  // "Penyesuaian: " + alasan; riwayat, rincian, dan pembatalannya sama dengan opname kantor.
  const AWALAN_PENYESUAIAN = 'Penyesuaian: ';
  async function penyesuaian() {
    const f = S.penyesuaian || (S.penyesuaian = { toko: (S.toko.find((t) => t.punya_kunci) || S.toko[0] || {}).kode || '', baris: [], alasan: '' });
    const bolehBuat = ['owner', 'admin_kantor'].includes(peran());
    const tanda = (v) => (Number(v) > 0 ? `+${num(v)}` : num(v));
    isi.innerHTML = `${bolehBuat ? `<div class="card"><div class="card-head"><div><h2>Penyesuaian persediaan</h2>
        <div class="muted small">Tambah atau kurangi stok satu atau beberapa barang di toko, tanpa file Excel (mis. sesudah stock opname, barang rusak, salah input).
          Toko menerapkannya dalam ±5 menit bila PC toko menyala & online. Yang dikirim adalah <b>selisihnya</b>, jadi penjualan sesudah stok ditarik tetap terhitung.</div></div></div>
        <div class="row" style="flex-wrap:wrap">${pilihToko('pyToko', f.toko, '')}${tombolTarik('pyTarik', 'Tarik stok terbaru')}</div>
        <div class="muted small" id="pyStokPer" style="margin:8px 0"></div>
        <div class="row" style="flex-wrap:wrap;align-items:end">
          <label class="f" style="flex:2 1 240px;margin:0">Barang<input id="pyBarang" list="pyBarangList" placeholder="Kode / nama barang" autocomplete="off"></label>
          <datalist id="pyBarangList"></datalist>
          <label class="f" style="margin:0">Lokasi<select id="pyZona">${MbOpnameKantor.ZONA.map((z) => `<option value="${z.id}">${esc(z.label)}</option>`).join('')}</select></label>
          <label class="f" style="margin:0;width:120px">Stok sekarang<input id="pyKini" disabled value="-"></label>
          <label class="f" style="margin:0;width:120px">Tambah / kurang<input id="pySelisih" type="number" step="1" placeholder="mis. -3"></label>
          <label class="f" style="margin:0;width:120px">Stok jadi<input id="pyJadi" type="number" step="1" placeholder="mis. 24"></label>
          <button class="btn" id="pyTambah">Tambah ke daftar</button></div>
        <div class="muted small" style="margin-top:6px">Isi <b>Tambah / kurang</b> (mis. 5 atau -3) atau <b>Stok jadi</b>; yang satunya terhitung sendiri. Satuan Biji.</div>
        <div id="pyDaftarBaru" style="margin-top:12px"></div>
        <div class="row" style="margin-top:12px;flex-wrap:wrap"><input id="pyAlasan" placeholder="Alasan (wajib), mis. hasil SO rak depan / barang pecah" maxlength="180" style="flex:1;min-width:240px" value="${esc(f.alasan)}">
          <button class="btn primary" id="pyKirim">Kirim ke toko</button></div></div>`
    : '<div class="alert" style="margin-bottom:14px">Penyesuaian persediaan dibuat oleh owner atau admin kantor. Riwayatnya bisa dilihat di bawah.</div>'}
      <div class="card"><div class="card-head"><h2>Riwayat penyesuaian</h2></div><div id="pyRiwayat"><div class="kosong">Memuat…</div></div></div>`;

    // ---- riwayat
    const kolomRiwayat = [
      { k: 'no_dok', judul: 'No. dokumen', fmt: (v) => `<span class="mono">${esc(v)}</span>` },
      { k: 'kode_toko', judul: 'Toko', fmt: (v) => `<b>${esc(v)}</b> <span class="muted">${esc(namaToko(v))}</span>` },
      { k: 'zona', judul: 'Lokasi', fmt: (v) => esc(ZONA_OK[v] || v) },
      { k: 'catatan', judul: 'Alasan', fmt: (v) => esc(String(v || '').slice(AWALAN_PENYESUAIAN.length)) },
      { k: 'jumlah_barang', judul: 'Barang', num: true, fmt: (v) => num(v) },
      { k: 'plus_qty', judul: 'Plus / minus', num: true, fmt: (v, r) => `${Number(v) ? `+${num(v)}` : '0'} / ${Number(r.minus_qty) ? `−${num(r.minus_qty)}` : '0'}` },
      { k: 'status', judul: 'Status', fmt: (v, r) => `${pill(STATUS_OK, v)}${v === 'diterapkan' ? `<div class="muted small">${esc(fmtWaktu(r.diterapkan_at))}</div>` : ''}` },
      { k: 'dibuat_at', judul: 'Dibuat', fmt: (v, r) => `${esc(fmtWaktu(v))}<div class="muted small">${esc(r.dibuat_oleh_nama || '')}</div>` },
    ];
    async function muatRiwayat() {
      const box = $('#pyRiwayat', isi);
      if (!box) return;
      const rows = (await rpc('laporan_opname_kantor', { p_status: null, p_kode_toko: null, p_batas: 500 })).filter((r) => String(r.catatan || '').startsWith(AWALAN_PENYESUAIAN));
      if (!box.isConnected) return;
      box.innerHTML = tabel(kolomRiwayat, rows, { klik: true, kosong: 'Belum ada penyesuaian persediaan.' });
      onBaris(box, rows, (r) => detailOpk(r, { bolehBuat, segarkan: muatRiwayat, sebutan: 'Penyesuaian' }));
    }
    if (!bolehBuat) return muatRiwayat();

    // ---- buat penyesuaian
    let data = null; // { kode, produk: Map(sku → baris stok_toko_per), per }
    const stokKini = (sku, zona) => { const p = data && data.produk.get(sku); const z = MbOpnameKantor.ZONA.find((x) => x.id === zona); return p && z ? Math.round(Number(p[z.stok]) || 0) : null; };
    const cariBarang = (teks) => {
      const t = String(teks || '').trim().toUpperCase();
      if (!t || !data) return null;
      return data.produk.get(t) || [...data.produk.values()].find((p) => String(p.sku).toUpperCase() === t) || null;
    };
    const bulat = (v) => { const t = String(v).trim(); return /^[+-]?\d+$/.test(t) ? Number(t) : null; };
    function gambarDaftar() {
      const box = $('#pyDaftarBaru', isi);
      const rows = f.baris.map((b) => { const p = data && data.produk.get(b.sku); const kini = stokKini(b.sku, b.zona); return { ...b, nama: p ? p.nama : '(tidak ada di toko ini)', kini, jadi: kini === null ? null : kini + b.selisih }; });
      box.innerHTML = rows.length ? tabel([
        { k: 'sku', judul: 'Kode', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
        { k: 'zona', judul: 'Lokasi', fmt: (v) => esc(ZONA_OK[v] || v) },
        { k: 'kini', judul: 'Stok sekarang', num: true, fmt: (v) => (v === null ? '-' : num(v)) },
        { k: 'selisih', judul: 'Penyesuaian', num: true, fmt: (v) => `<span class="pill ${v < 0 ? 'bad' : 'warn'}">${tanda(v)}</span>` },
        { k: 'jadi', judul: 'Stok jadi', num: true, fmt: (v) => (v === null ? '-' : v < 0 ? `<span class="pill bad">${num(v)}</span>` : `<b>${num(v)}</b>`) },
        { k: 'i', judul: '', fmt: (v, r) => `<button class="btn sm" data-hapus="${esc(`${r.sku}|${r.zona}`)}">Hapus</button>` }], rows)
        : '<div class="kosong">Belum ada barang di daftar. Pilih barang, isi penyesuaiannya, lalu Tambah ke daftar.</div>';
      $('#pyKirim', isi).textContent = `Kirim ke toko ${f.toko || ''}`.trim();
    }
    function isiKini() {
      const p = cariBarang($('#pyBarang', isi).value);
      const kini = p ? stokKini(p.sku, $('#pyZona', isi).value) : null;
      $('#pyKini', isi).value = kini === null ? '-' : num(kini);
      return kini;
    }
    async function muatStok() {
      const kode = f.toko;
      const infoEl = $('#pyStokPer', isi);
      data = null;
      infoEl.textContent = kode ? 'Memuat stok…' : 'Pilih toko.';
      gambarDaftar();
      if (!kode) return;
      const r = await rpc('stok_toko_per', { p_kode_toko: kode, p_waktu: null });
      if (kode !== f.toko || !infoEl.isConnected) return;
      data = { kode, produk: new Map((r.baris || []).map((p) => [p.sku, p])), per: r.per_waktu };
      const jam = data.per ? (Date.now() - new Date(data.per).getTime()) / 36e5 : 0;
      infoEl.innerHTML = !data.per ? 'Belum ada data stok dari toko ini. Tekan Tarik stok terbaru, atau pastikan Trizone toko sudah tersambung.'
        : `Stok sekarang = update terakhir toko <b>${esc(fmtWaktu(data.per))}</b> (${esc(relatif(data.per))}), ${num(data.produk.size)} barang.${jam >= 6
          ? ' <b>Sudah lama</b>: angka Stok sekarang mungkin sudah berubah; tekan Tarik stok terbaru. Penyesuaian tetap menambah / mengurangi sebanyak yang diisi.' : ''}`;
      isiKini();
      gambarDaftar();
    }
    $('#pyToko', isi).addEventListener('change', (e) => {
      if (f.baris.length) toast('Daftar penyesuaian dikosongkan karena toko diganti.');
      f.toko = e.target.value; f.baris = [];
      for (const id of ['#pyBarang', '#pySelisih', '#pyJadi']) $(id, isi).value = '';
      muatStok();
    });
    $('#pyTarik', isi).addEventListener('click', (e) => {
      if (!f.toko) return toast('Pilih toko dulu.', 'bad');
      return tarikData(f.toko, async () => { await muatStok(); await muatRiwayat(); }, e.currentTarget);
    });
    $('#pyBarang', isi).addEventListener('input', (e) => {
      const kata = e.target.value.trim().toUpperCase();
      if (data && kata.length >= 2) {
        const cocok = [];
        for (const p of data.produk.values()) {
          if (String(p.sku).toUpperCase().includes(kata) || String(p.nama || '').toUpperCase().includes(kata)) { cocok.push(p); if (cocok.length >= 30) break; }
        }
        $('#pyBarangList', isi).innerHTML = cocok.map((p) => `<option value="${esc(p.sku)}">${esc(p.nama || '')}</option>`).join('');
      }
      const kini = isiKini();
      const d = bulat($('#pySelisih', isi).value);
      if (kini !== null && d !== null) $('#pyJadi', isi).value = kini + d;
    });
    $('#pyZona', isi).addEventListener('change', () => {
      const kini = isiKini();
      const d = bulat($('#pySelisih', isi).value);
      if (kini !== null && d !== null) $('#pyJadi', isi).value = kini + d;
    });
    $('#pySelisih', isi).addEventListener('input', (e) => {
      const kini = isiKini();
      const d = bulat(e.target.value);
      $('#pyJadi', isi).value = kini !== null && d !== null ? kini + d : '';
    });
    $('#pyJadi', isi).addEventListener('input', (e) => {
      const kini = isiKini();
      const j = bulat(e.target.value);
      $('#pySelisih', isi).value = kini !== null && j !== null ? j - kini : '';
    });
    $('#pyAlasan', isi).addEventListener('input', (e) => { f.alasan = e.target.value; });
    $('#pyTambah', isi).addEventListener('click', () => {
      if (!data || !data.per) return toast('Belum ada data stok dari toko ini. Tarik stok terbaru dulu.', 'bad');
      const p = cariBarang($('#pyBarang', isi).value);
      if (!p) return toast(`Barang tidak ada di Daftar Barang toko ${f.toko}. Ketik kode / nama lalu pilih dari daftar.`, 'bad');
      const zona = $('#pyZona', isi).value;
      const d = bulat($('#pySelisih', isi).value);
      if (d === null) return toast('Isi Tambah / kurang atau Stok jadi dengan bilangan bulat (Biji).', 'bad');
      if (d === 0) return toast('Penyesuaian 0: stok tidak berubah.', 'bad');
      const lama = f.baris.findIndex((b) => b.sku === p.sku && b.zona === zona);
      if (lama >= 0) { f.baris[lama].selisih = d; toast(`${p.sku} ${ZONA_OK[zona]} sudah ada di daftar: penyesuaiannya diganti.`); } else f.baris.push({ sku: p.sku, zona, selisih: d });
      for (const id of ['#pyBarang', '#pySelisih', '#pyJadi']) $(id, isi).value = '';
      $('#pyKini', isi).value = '-';
      gambarDaftar();
      $('#pyBarang', isi).focus();
      return undefined;
    });
    $('#pyDaftarBaru', isi).addEventListener('click', (e) => {
      const btn = e.target.closest('[data-hapus]');
      if (!btn) return;
      f.baris = f.baris.filter((b) => `${b.sku}|${b.zona}` !== btn.dataset.hapus);
      gambarDaftar();
    });
    $('#pyKirim', isi).addEventListener('click', async (e) => {
      const tombol = e.currentTarget;
      if (!data || !data.per) return toast('Belum ada data stok dari toko ini. Tarik stok terbaru dulu.', 'bad');
      if (!f.baris.length) return toast('Daftar penyesuaian masih kosong.', 'bad');
      const hilang = f.baris.filter((b) => !data.produk.has(b.sku));
      if (hilang.length) return toast(`Barang tidak ada di Daftar Barang toko ${data.kode}: ${hilang.map((b) => b.sku).join(', ')}. Hapus dari daftar dulu.`, 'bad');
      const alasan = $('#pyAlasan', isi).value.trim();
      if (alasan.length < 3) return toast('Isi alasan penyesuaian (minimal 3 huruf).', 'bad');
      const stokPer = MbOpnameKantor.teksWib(data.per);
      const dok = MbOpnameKantor.ZONA.map((z) => ({ zona: z.id, label: z.label, stok_per: stokPer,
        baris: f.baris.filter((b) => b.zona === z.id).map((b) => { const patokan = stokKini(b.sku, b.zona); return { sku: b.sku, patokan, fisik: patokan + b.selisih }; }) })).filter((d) => d.baris.length);
      const plus = f.baris.reduce((a, b) => a + Math.max(b.selisih, 0), 0);
      const minus = f.baris.reduce((a, b) => a + Math.max(-b.selisih, 0), 0);
      const ok = await konfirmasi(`Kirim penyesuaian ke ${data.kode}`, `Stok Trizone <b>${esc(data.kode)} · ${esc(namaToko(data.kode))}</b> akan diubah: ${dok.map((d) => `${esc(d.label)} ${num(d.baris.length)} barang`).join(', ')}
        (tambah ${num(plus)}, kurang ${num(minus)} Biji). Alasan: <b>${esc(alasan)}</b>. Lanjutkan?`, 'Kirim penyesuaian');
      if (!ok) return undefined;
      tombol.disabled = true;
      try {
        const hasil = await rpc('buat_opname_kantor', { p_kode_toko: data.kode, p_catatan: `${AWALAN_PENYESUAIAN}${alasan}`,
          p_dok: dok.map((d) => ({ zona: d.zona, stok_per: d.stok_per, baris: d.baris })) });
        toast(`Penyesuaian ${hasil.map((x) => x.no_dok).join(', ')} dikirim ke ${data.kode}. Diterapkan toko dalam ±5 menit.`, 'ok');
        f.baris = []; f.alasan = '';
        $('#pyAlasan', isi).value = '';
        gambarDaftar();
        await muatRiwayat();
        pantauKiriman([data.kode], async () => { await muatStok(); await muatRiwayat(); }, $('#pyTarik', isi));
      } catch (err) {
        const pesan = pesanError(err);
        toast(/sudah diopname kantor setelah stok|masih menunggu toko|Toko sudah membuat stok opname/.test(pesan)
          ? `Ada barang di daftar yang stoknya baru saja diubah lewat opname / penyesuaian lain, atau masih menunggu toko. Tekan "Tarik stok terbaru", tunggu data masuk, lalu kirim lagi. (${pesan})` : pesan, 'bad');
      } finally { if (tombol.isConnected) tombol.disabled = false; }
      return undefined;
    });

    await Promise.all([muatStok(), muatRiwayat()]);
    return undefined;
  }


  async function opnameKantor() {
    const f = S.opnameKantor || (S.opnameKantor = { toko: (S.toko.find((t) => t.punya_kunci) || S.toko[0] || {}).kode || '', kategori: '', merk: '', status: '', waktu: '' });
    const bolehBuat = ['owner', 'admin_kantor'].includes(peran());
    const ZONA = ZONA_OK;
    const STATUS = STATUS_OK;
    const tanda = (v, t) => (Number(v) ? `${t}${num(v)}` : '0');
    isi.innerHTML = `${bolehBuat ? `<div class="card"><div class="card-head"><div><h2>Buat opname dari kantor</h2>
        <div class="muted small">Fisik dihitung orang kantor; hasilnya langsung mengubah stok Trizone toko (tidak lewat toko).</div></div></div>
        <ol class="small" style="margin:0 0 10px;padding-left:18px;display:grid;gap:4px">
          <li><b>Tarik stok terbaru</b> sebelum mulai menghitung (stok di template = stok kiriman terakhir toko).</li>
          <li><b>Unduh template</b>, hitung fisik, isi kolom <b>Fisik</b> zona yang dihitung (kosong = tidak dihitung). Boleh sebagian / per kategori.</li>
          <li><b>Upload hasil</b>, periksa selisih, lalu <b>Kirim ke toko</b>. Toko menerapkan dalam ±5 menit bila PC toko menyala & online. Hanya selisih fisik − stok di file yang ditambahkan, jadi penjualan setelah stok ditarik tetap terhitung.</li>
        </ol>
        <div class="row" style="flex-wrap:wrap">${pilihToko('okToko', f.toko, '')}
          ${tombolTarik('okTarik', 'Tarik stok terbaru')}
          <select id="okWaktu" aria-label="Stok per" title="Stok terbaru, atau stok update terakhir tiap hari (riwayat 7 hari)"><option value="">Stok terbaru</option></select>
          <select id="okKategori" aria-label="Kategori"><option value="">Semua kategori</option></select>
          <select id="okMerk" aria-label="Merk"><option value="">Semua merk</option></select>
          <button class="btn sm" id="okUnduh">Unduh template</button>
          <label class="btn sm primary" style="cursor:pointer">Upload hasil<input type="file" id="okFile" accept=".xlsx,.xls,.csv" hidden></label>
        </div>
        <div class="muted small" id="okStokPer" style="margin-top:8px"></div>
        <div id="okPratinjau"></div></div>`
    : '<div class="alert" style="margin-bottom:14px">Opname dari kantor dibuat oleh owner atau admin kantor. Riwayatnya bisa dilihat di bawah.</div>'}
      <div class="card"><div class="card-head"><h2>Riwayat opname kantor</h2>
        <select id="okStatus" aria-label="Status">${[['', 'Semua status'], ['dikirim', 'Menunggu toko'], ['diterapkan', 'Diterapkan'], ['batal', 'Batal'], ['minta_batal', 'Menunggu toko membatalkan'], ['dibatalkan', 'Dibatalkan (stok dikembalikan)']]
          .map(([v, l]) => `<option value="${v}" ${f.status === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
        <div id="okDaftar"><div class="kosong">Memuat…</div></div></div>`;

    // ---- daftar
    const kolom = [
      { k: 'no_dok', judul: 'No. opname', fmt: (v) => `<span class="mono">${esc(v)}</span>` },
      { k: 'kode_toko', judul: 'Toko', fmt: (v) => `<b>${esc(v)}</b> <span class="muted">${esc(namaToko(v))}</span>` },
      { k: 'zona', judul: 'Zona', fmt: (v) => esc(ZONA[v] || v) },
      { k: 'stok_per', judul: 'Stok per', fmt: (v) => esc(fmtWaktu(v)) },
      { k: 'status', judul: 'Status', fmt: (v, r) => `${pill(STATUS, v)}${v === 'diterapkan' ? `<div class="muted small">${r.no_op_toko ? `<span class="mono">${esc(r.no_op_toko)}</span> · ` : ''}${esc(fmtWaktu(r.diterapkan_at))}</div>`
        : v === 'minta_batal' ? `<div class="muted small">diminta ${esc(fmtWaktu(r.batal_diminta_at))}${r.batal_diminta_nama ? ` oleh ${esc(r.batal_diminta_nama)}` : ''}</div>`
          : v === 'dibatalkan' ? `<div class="muted small">${r.no_balik_toko ? `<span class="mono">${esc(r.no_balik_toko)}</span> · ` : ''}${esc(fmtWaktu(r.dibatalkan_at))}</div>` : ''}` },
      { k: 'dibuat_at', judul: 'Dibuat', fmt: (v, r) => `${esc(fmtWaktu(v))}<div class="muted small">${esc(r.dibuat_oleh_nama || '')}</div>` },
    ];
    async function muatDaftar() {
      const box = $('#okDaftar', isi);
      if (!box) return;
      const rows = await rpc('laporan_opname_kantor', { p_status: f.status || null, p_kode_toko: null, p_batas: 500 });
      if (!box.isConnected) return;
      box.innerHTML = tabel(kolom, rows, { klik: true, kosong: 'Belum ada opname dari kantor.' });
      onBaris(box, rows, detail);
    }
    const detail = (r) => detailOpk(r, { bolehBuat, segarkan: muatDaftar });
    $('#okStatus', isi).addEventListener('change', (e) => { f.status = e.target.value; muatDaftar(); });
    if (!bolehBuat) return muatDaftar();

    // ---- buat opname
    let data = null; // { kode, produk: Map(sku → { sku, nama, merk, kategori, harga_jual, satuan_masuk, isi, display, gudang, bs, shopee }), per }
    // Pilihan "Stok per": terbaru, atau update terakhir tiap hari (dari riwayat stok 7 hari)
    async function muatPilihanWaktu() {
      const kode = f.toko;
      const sel = $('#okWaktu', isi);
      const opsi = await pilihanStokPer(kode);
      if (kode !== f.toko || !sel.isConnected) return;
      sel.innerHTML = opsi.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
      if (!opsi.some(([v]) => v === f.waktu)) f.waktu = '';
      sel.value = f.waktu;
    }
    async function muatStok() {
      const kode = f.toko;
      const waktu = f.waktu;
      const infoEl = $('#okStokPer', isi);
      data = null;
      infoEl.textContent = kode ? 'Memuat stok…' : 'Pilih toko.';
      if (!kode) return;
      const r = await rpc('stok_toko_per', { p_kode_toko: kode, p_waktu: waktu || null });
      if (kode !== f.toko || waktu !== f.waktu || !infoEl.isConnected) return; // toko / pilihan diganti, atau tab ditinggalkan
      const produk = r.baris || [];
      const per = r.per_waktu;
      data = { kode, produk: new Map(produk.map((p) => [p.sku, p])), per };
      const opsi = (k) => [...new Set(produk.map((p) => p[k]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'id'));
      $('#okKategori', isi).innerHTML = `<option value="">Semua kategori</option>${opsi('kategori').map((v) => `<option ${v === f.kategori ? 'selected' : ''}>${esc(v)}</option>`).join('')}`;
      $('#okMerk', isi).innerHTML = `<option value="">Semua merk</option>${opsi('merk').map((v) => `<option ${v === f.merk ? 'selected' : ''}>${esc(v)}</option>`).join('')}`;
      if (!per) {
        infoEl.textContent = 'Belum ada data stok dari toko ini. Tekan Tarik stok terbaru, atau pastikan Trizone toko sudah tersambung.';
        return;
      }
      infoEl.innerHTML = waktu
        ? `Stok di template: update terakhir <b>${esc(hariWib(per))} pukul ${esc(jamWib(per))}</b> (stok akhir hari itu), ${num(produk.length)} barang. Pakai bila fisik dihitung setelah tutup hari itu atau sebelum buka besoknya.`
        : `Stok di template: update terakhir toko <b>${esc(fmtWaktu(per))}</b> (${esc(relatif(per))}), ${num(produk.length)} barang. Tarik stok terbaru dulu bila sudah lama.`;
    }
    const pakaiWaktu = async (v) => { f.waktu = v; await muatPilihanWaktu(); return muatStok(); };
    $('#okToko', isi).addEventListener('change', (e) => { f.toko = e.target.value; f.kategori = ''; f.merk = ''; $('#okPratinjau', isi).innerHTML = ''; pakaiWaktu(''); });
    $('#okKategori', isi).addEventListener('change', (e) => { f.kategori = e.target.value; });
    $('#okMerk', isi).addEventListener('change', (e) => { f.merk = e.target.value; });
    $('#okWaktu', isi).addEventListener('change', (e) => { f.waktu = e.target.value; muatStok(); });
    $('#okTarik', isi).addEventListener('click', (e) => {
      if (!f.toko) return toast('Pilih toko dulu.', 'bad');
      return tarikData(f.toko, async () => { await pakaiWaktu(''); await muatDaftar(); }, e.currentTarget);
    });
    $('#okUnduh', isi).addEventListener('click', async () => {
      if (!data || !data.per) return toast('Belum ada data stok dari toko ini. Tarik stok terbaru dulu.', 'bad');
      const pilih = [...data.produk.values()].filter((p) => (!f.kategori || p.kategori === f.kategori) && (!f.merk || p.merk === f.merk))
        .sort((a, b) => String(a.nama).localeCompare(String(b.nama), 'id'));
      if (!pilih.length) return toast('Tidak ada barang untuk filter ini.', 'bad');
      const tgl = MbOpnameKantor.teksWib(data.per).slice(0, 16).replace(/\D/g, '');
      const bagian = [f.kategori, f.merk].filter(Boolean).join('_').replace(/[^\w-]+/g, '_');
      const X = await muatXlsxGaya().catch(() => XLSX); // tanpa warna bila pustaka Excel berwarna gagal dimuat
      X.writeFile(MbOpnameKantor.workbook(MbOpnameKantor.barisTemplate(pilih, data.per, data.kode), X), `Opname_${data.kode}_${tgl}${bagian ? `_${bagian}` : ''}.xlsx`);
      return undefined;
    });
    $('#okFile', isi).addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const box = $('#okPratinjau', isi);
      try {
        if (!data) await muatStok();
        await pratinjau(MbOpnameKantor.bacaFile(await file.arrayBuffer()), file.name);
      } catch (err) { box.innerHTML = `<div class="alert bad" style="margin-top:12px">${esc(pesanError(err))}</div>`; }
    });

    async function pratinjau(h, namaFile) {
      const box = $('#okPratinjau', isi);
      const masalah = [...h.masalah];
      if (h.toko && h.toko !== data.kode) masalah.unshift(`File ini template toko ${h.toko}, bukan ${data.kode}. Pilih toko ${h.toko} atau unduh template ${data.kode}.`);
      const dok = [];
      for (const z of MbOpnameKantor.ZONA) {
        const list = h.zona[z.id];
        if (!list) continue;
        const baris = [];
        for (const b of list) {
          const p = data.produk.get(b.sku);
          if (!p) { masalah.push(`Baris ${b.baris}: kode ${b.sku} tidak ada di Daftar Barang toko ${data.kode}.`); continue; }
          baris.push({ ...b, zona: z.id, nama: p.nama, isi: p.isi, selisih: b.fisik - b.patokan, nilai: (b.fisik - b.patokan) * Number(p.harga_jual || 0) });
        }
        if (baris.length) dok.push({ zona: z.id, label: z.label, stok_per: h.stokPer[z.id], baris });
      }
      if (!dok.length && !masalah.length) masalah.push('Tidak ada kolom Fisik yang diisi.');
      const beda = dok.flatMap((d) => d.baris.filter((b) => b.selisih !== 0).map((b) => ({ ...b, label: d.label })));
      // Stok di file sudah lama & barangnya sudah bergerak sejak itu → fisik harus dihitung pada Tanggal_Stok (lihat stokLama)
      let terbaru = data.produk;
      if (f.waktu && dok.length) {
        const r = await rpc('stok_toko_per', { p_kode_toko: data.kode, p_waktu: null });
        terbaru = new Map((r.baris || []).map((p) => [p.sku, p]));
      }
      const lama = MbOpnameKantor.stokLama(dok, terbaru);
      const umur = (j) => (j >= 48 ? `${num(Math.floor(j / 24))} hari` : `${num(Math.round(j))} jam`);
      box.innerHTML = `<div style="margin-top:14px"><h3 style="margin:0 0 6px">Hasil hitung: ${esc(namaFile)}</h3>
        ${masalah.length ? `<div class="alert bad" style="margin-bottom:10px"><b>${num(masalah.length)} masalah</b> harus diperbaiki di file lalu upload ulang:<ul style="margin:6px 0 0;padding-left:18px">${masalah.slice(0, 50).map((m) => `<li>${esc(m)}</li>`).join('')}</ul></div>` : ''}
        ${dok.length ? tabel([{ k: 'label', judul: 'Zona' }, { k: 'stok_per', judul: 'Stok di file per', fmt: (v) => esc(String(v).slice(0, 16)) },
          { k: 'n', judul: 'Barang dihitung', num: true, fmt: (v) => num(v) }, { k: 'beda', judul: 'Barang selisih', num: true, fmt: (v) => num(v) },
          { k: 'plus', judul: 'Plus', num: true, fmt: (v) => tanda(v, '+') }, { k: 'minus', judul: 'Minus', num: true, fmt: (v) => tanda(v, '−') },
          { k: 'nilai', judul: 'Nilai selisih', num: true, fmt: rp }],
        dok.map((d) => ({ label: d.label, stok_per: d.stok_per, n: d.baris.length, beda: d.baris.filter((b) => b.selisih).length,
          plus: d.baris.reduce((a, b) => a + Math.max(b.selisih, 0), 0), minus: d.baris.reduce((a, b) => a + Math.max(-b.selisih, 0), 0),
          nilai: d.baris.reduce((a, b) => a + b.nilai, 0) }))) : ''}
        ${beda.length ? `<h3 style="margin:14px 0 6px">Barang yang selisih (${num(beda.length)})</h3>${tabel([{ k: 'label', judul: 'Zona' },
          { k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
          { k: 'patokan', judul: 'Stok di file', num: true, fmt: (v) => num(v) }, { k: 'fisik', judul: 'Fisik', num: true, fmt: (v) => num(v) },
          { k: 'selisih', judul: 'Selisih', num: true, fmt: (v) => `<span class="pill ${v < 0 ? 'bad' : 'warn'}">${v > 0 ? '+' : ''}${num(v)}</span>` },
          { k: 'isi', judul: 'Selisih (Coly)', fmt: (v, r) => esc(MbOpnameKantor.teksColy(r.selisih, v) || '-') },
          { k: 'nilai', judul: 'Nilai', num: true, fmt: rp }], beda.slice(0, 500))}` : dok.length ? '<div class="muted small" style="margin-top:8px">Semua barang yang dihitung sama dengan stok di file.</div>' : ''}
        ${lama.length && !masalah.length ? `<div class="alert bad" style="margin-top:12px"><b>Stok di file sudah lama.</b>
          ${lama.map((z) => `${esc(z.label)}: stok di file per <b>${esc(String(z.stok_per).slice(0, 16))}</b> (${umur(z.jam)} lalu), <b>${num(z.bergerak)} barang</b> sudah berubah stoknya di toko sejak itu.`).join('<br>')}
          <br>Toko menghitung <i>stok sekarang + (fisik − stok di file)</i>. Fisik <b>harus dihitung pada waktu stok di file</b> (mis. setelah tutup / sebelum buka).
          Bila fisik dihitung belakangan, penjualan, mutasi, dan penerimaan sejak itu <b>terhitung dua kali</b>: unduh template baru (Stok per = waktu hitung), salin angka Fisik, lalu upload ulang.
          <label style="display:block;margin-top:8px"><input type="checkbox" id="okLamaOk"> Fisik memang dihitung pada waktu stok di file tersebut</label></div>` : ''}
        ${dok.length && !masalah.length ? `<div class="row" style="margin-top:12px;flex-wrap:wrap"><input id="okCatatan" placeholder="Catatan (opsional), mis. opname rak depan oleh Andi" maxlength="200" style="flex:1;min-width:240px">
          <button class="btn primary" id="okKirim">Kirim ke toko ${esc(data.kode)}</button></div>` : ''}</div>`;
      const kirim = $('#okKirim', box);
      if (!kirim) return;
      kirim.addEventListener('click', async () => {
        if (lama.length && !$('#okLamaOk', box).checked) return toast('Centang dulu konfirmasi waktu hitung fisik, atau unduh template baru.', 'bad');
        const ok = await konfirmasi(`Kirim opname ke ${data.kode}`, `Stok Trizone <b>${esc(data.kode)} · ${esc(namaToko(data.kode))}</b> akan diubah: ${dok.map((d) => `${esc(d.label)} ${num(d.baris.length)} barang`).join(', ')}. Lanjutkan?`, 'Kirim ke toko');
        if (!ok) return;
        const hasil = await sibuk(kirim, () => rpc('buat_opname_kantor', { p_kode_toko: data.kode, p_catatan: $('#okCatatan', box).value || null,
          p_dok: dok.map((d) => ({ zona: d.zona, stok_per: d.stok_per, baris: d.baris.map((b) => ({ sku: b.sku, patokan: b.patokan, fisik: b.fisik })) })) }));
        if (!hasil) return;
        toast(`${hasil.map((x) => x.no_dok).join(', ')} dikirim ke ${data.kode}. Diterapkan toko dalam ±5 menit.`, 'ok');
        box.innerHTML = '';
        await muatDaftar();
        pantauKiriman([data.kode], async () => { await pakaiWaktu(''); await muatDaftar(); }, $('#okTarik', isi));
      });
    }

    await Promise.all([pakaiWaktu(f.waktu), muatDaftar()]);
    return undefined;
  }

  async function reviewSo() {
    const rows = await q(sb.from('v_selisih_so').select('*').eq('status', 'BARU').order('kode_toko').order('no_op').limit(3000));
    const g = new Map();
    for (const r of rows) {
      const k = `${r.kode_toko}|${r.no_op}`;
      if (!g.has(k)) g.set(k, { kode_toko: r.kode_toko, no_op: r.no_op, zona: r.zona, waktu: r.waktu, baris: [] });
      g.get(k).baris.push(r);
    }
    const ZONA = { floor: 'Display Toko', warehouse: 'Gudang Utama', damaged: 'Gudang BS', shopee: 'Gudang Shopee' };
    isi.innerHTML = `<div class="alert" style="margin-bottom:14px">SO yang disetujui menjadi patokan <b>stok seharusnya</b>. Setelah itu selisih stok Trizone terhadap hitungan mother base terlihat di tab Selisih vs Trizone.</div>` +
      (g.size ? [...g.values()].map((d, i) => {
        const beda = d.baris.filter((b) => Number(b.selisih) !== 0);
        const nilai = beda.reduce((a, b) => a + Number(b.nilai_selisih || 0), 0);
        return `<div class="card" data-so="${i}"><div class="card-head"><div><h2>${esc(d.kode_toko)} · <span class="mono">${esc(d.no_op)}</span></h2>
          <div class="muted small">${esc(ZONA[d.zona] || d.zona)} · ${esc(fmtWaktu(d.waktu))} · ${num(d.baris.length)} barang dihitung, ${num(beda.length)} selisih · nilai selisih ${rp(nilai)}</div></div>
          <div class="row"><button class="btn sm danger" data-aksi="DITOLAK">Tolak</button><button class="btn sm primary" data-aksi="DISETUJUI">Setujui</button></div></div>
          ${tabel([{ k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
            { k: 'stok_sistem', judul: 'Sistem', num: true, fmt: (v) => num(v) }, { k: 'fisik', judul: 'Fisik', num: true, fmt: (v) => num(v) },
            { k: 'selisih', judul: 'Selisih', num: true, fmt: (v) => `<span class="pill ${Number(v) < 0 ? 'bad' : Number(v) > 0 ? 'warn' : ''}">${num(v)}</span>` },
            { k: 'nilai_selisih', judul: 'Nilai', num: true, fmt: (v) => (v === null ? '<span class="muted">harga belum ada</span>' : rp(v)) }], beda.length ? beda : d.baris)}</div>`;
      }).join('') : '<div class="card"><div class="kosong">Tidak ada stok opname yang menunggu review.</div></div>');
    const docs = [...g.values()];
    isi.onclick = async (e) => {
      const b = e.target.closest('[data-aksi]');
      if (!b) return;
      const d = docs[Number(b.closest('[data-so]').dataset.so)];
      const setuju = b.dataset.aksi === 'DISETUJUI';
      modal({
        judul: `${setuju ? 'Setujui' : 'Tolak'} ${d.no_op}`,
        isi: `<label class="f">Catatan (opsional)<textarea id="soCat" rows="3" placeholder="${setuju ? 'mis. sudah dicek ulang bersama kepala toko' : 'alasan penolakan'}"></textarea></label>`,
        aksi: [{ label: 'Batal' }, { label: setuju ? 'Setujui' : 'Tolak', kelas: setuju ? 'primary' : 'danger', onClick: async ({ tutup, el: m }) => {
          await rpc('review_so', { p_kode_toko: d.kode_toko, p_no_op: d.no_op, p_status: b.dataset.aksi, p_catatan: $('#soCat', m).value || null });
          tutup(); toast(`${d.no_op} ${setuju ? 'disetujui' : 'ditolak'}.`); tampil();
        } }],
      });
    };
  }

  async function selisih() {
    const rows = await q(sb.from('v_selisih_snapshot').select('*').order('kode_toko').limit(2000));
    const ZONA = { floor: 'Display', warehouse: 'Gudang', damaged: 'BS', shopee: 'Shopee' };
    isi.innerHTML = `<div class="card"><div class="card-head"><h2>Stok Trizone berbeda dari stok seharusnya</h2></div>
      <p class="muted small" style="margin-top:-4px">Hanya barang yang punya SO patokan yang sudah disetujui. Selisih positif = stok di Trizone lebih banyak.</p>
      ${tabel([{ k: 'kode_toko', judul: 'Toko' }, { k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` },
        { k: 'zona', judul: 'Zona', fmt: (v) => esc(ZONA[v] || v) }, { k: 'stok_trizone', judul: 'Trizone', num: true, fmt: (v) => num(v) },
        { k: 'stok_seharusnya', judul: 'Seharusnya', num: true, fmt: (v) => num(v) }, { k: 'selisih', judul: 'Selisih', num: true, fmt: (v) => `<span class="pill ${Number(v) < 0 ? 'bad' : 'warn'}">${num(v)}</span>` },
        { k: 'so_patokan', judul: 'SO patokan', fmt: (v) => `<span class="mono small">${esc(v)}</span>` }, { k: 'per_waktu', judul: 'Stok per', fmt: (v) => esc(fmtWaktu(v)) }],
      rows, { kosong: 'Tidak ada selisih. Stok Trizone sama dengan hitungan mother base.' })}</div>`;
  }

  async function cari() {
    const KONDISI = [['', 'Semua kondisi'], ['ada', 'Ada stok'], ['habis', 'Habis (tidak bisa dijual)'], ['menipis', 'Display di bawah minimum'],
      ['isi_display', 'Perlu isi display (gudang ada)'], ['minus', 'Stok minus'], ['bs', 'Ada barang BS']];
    const f = S.filterStok || (S.filterStok = { cari: '', toko: '', kondisi: '', kategori: '', merk: '' });
    const opsi = (daftar, nilai) => daftar.map(([v, l]) => `<option value="${esc(v)}" ${v === nilai ? 'selected' : ''}>${esc(l)}</option>`).join('');
    isi.innerHTML = `<div class="card"><div class="card-head"><div class="row" style="flex-wrap:wrap">
        <input id="stCari" placeholder="Cari nama, SKU, atau barcode" style="min-width:220px" value="${esc(f.cari)}">
        ${S.toko.length > 1 ? pilihToko('stToko', f.toko) : ''}
        <select id="stKondisi" aria-label="Kondisi stok">${opsi(KONDISI, f.kondisi)}</select>
        <select id="stKategori" aria-label="Kategori"><option value="">Semua kategori</option></select>
        <select id="stMerk" aria-label="Merk"><option value="">Semua merk</option></select>
        <button class="btn sm ghost" id="stReset">Reset</button><button class="btn sm" id="stCsv">Unduh CSV</button></div></div>
      <div class="muted small" id="stJumlah" style="margin:-4px 0 8px"></div><div id="stHasil"></div></div>`;
    let rows = [];
    const kolom = [{ k: 'kode_toko', judul: 'Toko' }, { k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` },
      { k: 'nama', judul: 'Nama', fmt: (v, r) => `${esc(v || '')}${r.kategori || r.merk ? `<div class="muted small">${esc([r.kategori, r.merk && r.merk !== '-' ? r.merk : ''].filter(Boolean).join(' · '))}</div>` : ''}` },
      { k: 'display', judul: 'Display', num: true, fmt: (v, r) => `<span class="${Number(v) < 0 ? 'pill bad' : Number(v) <= Number(r.min_display || 0) ? 'pill warn' : ''}">${num(v)}</span>` },
      { k: 'gudang', judul: 'Gudang', num: true, fmt: (v) => `<span class="${Number(v) < 0 ? 'pill bad' : ''}">${num(v)}</span>` },
      { k: 'bs', judul: 'BS', num: true, fmt: (v) => num(v) },
      { k: 'shopee', judul: 'Shopee', num: true, fmt: (v) => num(v) }, { k: 'per_waktu', judul: 'Stok per', fmt: (v) => esc(fmtWaktu(v)) }];
    const BATAS = 2000;
    let t;
    const muat = async () => {
      rows = await rpc('laporan_stok_produk', { p_cari: f.cari || null, p_kode_toko: f.toko || null, p_batas: BATAS,
        p_kondisi: f.kondisi || null, p_kategori: f.kategori || null, p_merk: f.merk || null });
      $('#stJumlah', isi).textContent = `${num(rows.length)} barang${rows.length >= BATAS ? ` (hanya ${num(BATAS)} pertama ditampilkan; persempit filter)` : ''}`;
      $('#stHasil', isi).innerHTML = tabel(kolom, rows, { kosong: 'Tidak ada barang yang cocok dengan filter.' });
    };
    const muatPilihan = async () => {
      const p = await rpc('pilihan_filter_stok', { p_kode_toko: f.toko || null });
      if (f.kategori && !p.kategori.includes(f.kategori)) f.kategori = '';
      if (f.merk && !p.merk.includes(f.merk)) f.merk = '';
      $('#stKategori', isi).innerHTML = `<option value="">Semua kategori</option>${opsi(p.kategori.map((k) => [k, k]), f.kategori)}`;
      $('#stMerk', isi).innerHTML = `<option value="">Semua merk</option>${opsi(p.merk.map((m) => [m, m]), f.merk)}`;
    };
    const ulang = () => muat().catch((e) => toast(pesanError(e), 'bad'));
    $('#stCari', isi).addEventListener('input', (e) => { f.cari = e.target.value.trim(); clearTimeout(t); t = setTimeout(ulang, 250); });
    if ($('#stToko', isi)) $('#stToko', isi).addEventListener('change', async (e) => { f.toko = e.target.value; await muatPilihan(); ulang(); });
    $('#stKondisi', isi).addEventListener('change', (e) => { f.kondisi = e.target.value; ulang(); });
    $('#stKategori', isi).addEventListener('change', (e) => { f.kategori = e.target.value; ulang(); });
    $('#stMerk', isi).addEventListener('change', (e) => { f.merk = e.target.value; ulang(); });
    $('#stReset', isi).addEventListener('click', () => { S.filterStok = null; cari().catch((e) => toast(pesanError(e), 'bad')); });
    $('#stCsv', isi).addEventListener('click', () => unduhCsv('stok.csv',
      [{ k: 'kode_toko', judul: 'Toko' }, { k: 'sku', judul: 'SKU' }, { k: 'nama', judul: 'Nama' }, { k: 'kategori', judul: 'Kategori' }, { k: 'merk', judul: 'Merk' },
        { k: 'display', judul: 'Display' }, { k: 'min_display', judul: 'Min. display' }, { k: 'gudang', judul: 'Gudang' }, { k: 'bs', judul: 'BS' },
        { k: 'shopee', judul: 'Shopee' }, { k: 'per_waktu', judul: 'Stok per' }],
      rows.map((r) => ({ ...r, per_waktu: fmtWaktu(r.per_waktu) }))));
    await muatPilihan();
    await muat();
  }

  // Mutasi & penerimaan toko. Dokumen yang dibatalkan di toko (PIN) tetap tampil dengan tanda Dibatalkan,
  // tetapi tidak dihitung di total.
  async function dokumen() {
    const f = S.filterDok || (S.filterDok = { toko: '', jenis: '', status: '' });
    const opsi = (daftar, nilai) => daftar.map(([v, l]) => `<option value="${esc(v)}" ${v === nilai ? 'selected' : ''}>${esc(l)}</option>`).join('');
    isi.innerHTML = `<div class="card"><div class="card-head"><div class="row" style="flex-wrap:wrap">${kontrolPeriode()}
        ${S.toko.length > 1 ? pilihToko('dkToko', f.toko) : ''}
        <select id="dkJenis" aria-label="Jenis dokumen">${opsi([['', 'Mutasi & penerimaan'], ['mutasi', 'Mutasi'], ['penerimaan', 'Penerimaan']], f.jenis)}</select>
        <select id="dkStatus" aria-label="Status dokumen">${opsi([['', 'Semua status'], ['sah', 'Tidak dibatalkan'], ['batal', 'Dibatalkan']], f.status)}</select>
        <button class="btn sm" id="dkCsv">Unduh CSV</button></div></div>
      <div class="muted small" id="dkJumlah" style="margin:-4px 0 8px"></div><div id="dkHasil"></div></div>`;
    let rows = [];
    const keterangan = (r) => (r.jenis === 'mutasi'
      ? `${ZONA_TOKO[r.dari] || r.dari || '-'} → ${ZONA_TOKO[r.ke] || r.ke || '-'}${r.keterangan ? ` · ${r.keterangan}` : ''}`
      : r.keterangan || '');
    const kolom = [
      { k: 'waktu', judul: 'Waktu', fmt: (v) => esc(fmtWaktu(v)) },
      { k: 'kode_toko', judul: 'Toko' },
      { k: 'jenis', judul: 'Jenis', fmt: (v) => (v === 'mutasi' ? 'Mutasi' : 'Penerimaan') },
      { k: 'no_dokumen', judul: 'No. dokumen', fmt: (v, r) => `<span class="mono"${r.dibatalkan_at ? ' style="text-decoration:line-through"' : ''}>${esc(v)}</span>` },
      { k: 'keterangan', judul: 'Keterangan', fmt: (v, r) => esc(keterangan(r)) },
      { k: 'jumlah_baris', judul: 'Barang', num: true, fmt: (v) => num(v) },
      { k: 'total_qty', judul: 'Qty (Biji)', num: true, fmt: (v, r) => (r.dibatalkan_at ? `<span class="muted">${num(v)}</span>` : num(v)) },
      { k: 'dibatalkan_at', judul: 'Status', fmt: (v, r) => (v ? `<span class="pill bad">Dibatalkan</span> <span class="muted small">${esc(fmtWaktu(v))}</span>
        <div class="muted small">${esc([r.alasan_batal, r.batal_diminta_oleh && `diminta ${r.batal_diminta_oleh}`, r.batal_disetujui_oleh && `disetujui ${r.batal_disetujui_oleh}`].filter(Boolean).join(' · '))}</div>` : '') },
    ];
    const BATAS = 2000;
    const muat = async () => {
      const p = periode();
      const semua = await rpc('laporan_dokumen_toko', { p_dari: p.dari, p_sampai: p.sampai, p_kode_toko: f.toko || null, p_jenis: f.jenis || null, p_batas: BATAS });
      rows = semua.filter((r) => (f.status === 'batal' ? r.dibatalkan_at : f.status === 'sah' ? !r.dibatalkan_at : true));
      const sah = rows.filter((r) => !r.dibatalkan_at);
      const batal = rows.length - sah.length;
      const total = (j) => sah.filter((r) => r.jenis === j).reduce((a, r) => a + Number(r.total_qty || 0), 0);
      $('#dkJumlah', isi).innerHTML = `${num(rows.length)} dokumen · total mutasi <b>${num(total('mutasi'))}</b> Biji, penerimaan <b>${num(total('penerimaan'))}</b> Biji`
        + (batal ? ` · <span class="pill bad">${num(batal)} dibatalkan</span> tidak dihitung` : '')
        + (semua.length >= BATAS ? ` (hanya ${num(BATAS)} pertama; persempit periode)` : '');
      $('#dkHasil', isi).innerHTML = tabel(kolom, rows, { kosong: 'Tidak ada mutasi atau penerimaan di periode ini.' });
    };
    const ulang = () => muat().catch((e) => toast(pesanError(e), 'bad'));
    pasangPeriode(isi, ulang);
    if ($('#dkToko', isi)) $('#dkToko', isi).addEventListener('change', (e) => { f.toko = e.target.value; ulang(); });
    $('#dkJenis', isi).addEventListener('change', (e) => { f.jenis = e.target.value; ulang(); });
    $('#dkStatus', isi).addEventListener('change', (e) => { f.status = e.target.value; ulang(); });
    $('#dkCsv', isi).addEventListener('click', () => unduhCsv(`mutasi_penerimaan_${periode().dari}_${periode().sampai}.csv`,
      [{ k: 'waktu', judul: 'Waktu' }, { k: 'kode_toko', judul: 'Toko' }, { k: 'jenis', judul: 'Jenis' }, { k: 'no_dokumen', judul: 'No. dokumen' },
        { k: 'ket', judul: 'Keterangan' }, { k: 'jumlah_baris', judul: 'Barang' }, { k: 'total_qty', judul: 'Qty (Biji)' }, { k: 'status', judul: 'Status' },
        { k: 'dibatalkan', judul: 'Dibatalkan' }, { k: 'alasan_batal', judul: 'Alasan batal' }, { k: 'batal_diminta_oleh', judul: 'Diminta oleh' },
        { k: 'batal_disetujui_oleh', judul: 'Disetujui oleh' }],
      rows.map((r) => ({ ...r, waktu: fmtWaktu(r.waktu), ket: keterangan(r), status: r.dibatalkan_at ? 'Dibatalkan' : '',
        dibatalkan: r.dibatalkan_at ? fmtWaktu(r.dibatalkan_at) : '' }))));
    await muat();
  }

  async function lambat() {
    isi.innerHTML = `<div class="card"><div class="card-head"><div class="row"><label class="row small muted">Tidak terjual selama
      <select id="slHari"><option>30</option><option>60</option><option>90</option></select> hari</label>${S.toko.length > 1 ? pilihToko('slToko') : ''}</div></div><div id="slHasil"></div></div>`;
    const muat = async () => {
      const rows = await rpc('laporan_stok_lambat', { p_hari: Number($('#slHari', isi).value), p_kode_toko: ($('#slToko', isi) || {}).value || null, p_batas: 500 });
      $('#slHasil', isi).innerHTML = tabel([{ k: 'kode_toko', judul: 'Toko' }, { k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` },
        { k: 'nama', judul: 'Nama' }, { k: 'stok', judul: 'Stok', num: true, fmt: (v) => num(v) },
        { k: 'terakhir_terjual', judul: 'Terakhir terjual', fmt: (v) => esc(v ? fmtTgl(v) : 'belum pernah') }], rows, { kosong: 'Tidak ada stok lambat.' });
    };
    $('#slHari', isi).addEventListener('change', muat);
    if ($('#slToko', isi)) $('#slToko', isi).addEventListener('change', muat);
    await muat();
  }
  await tampil();
}

// ---------------------------------------------------------------- Laporan (unduh Excel)
// Pilihan "Stok per" untuk satu toko: stok terbaru, atau update terakhir tiap hari (riwayat stok 7 hari).
// Hasil: [[nilai, label]]; nilai '' = terbaru, selain itu waktu snapshot (ISO).
const hariWib = (t) => new Date(t).toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' });
const jamWib = (t) => new Date(t).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });
async function pilihanStokPer(kode) {
  const waktu = kode ? await q(sb.from('toko_snapshot_waktu').select('per_waktu').eq('kode_toko', kode).order('per_waktu', { ascending: false }).limit(1000)) : [];
  const perHari = new Map(); // tanggal WIB → update terakhir hari itu (daftar sudah urut terbaru dulu)
  for (const w of waktu) { const h = MbOpnameKantor.teksWib(w.per_waktu).slice(0, 10); if (!perHari.has(h)) perHari.set(h, w.per_waktu); }
  const hari = [...perHari.values()].slice(waktu.length ? 1 : 0); // update terakhir hari ini = Stok terbaru
  return [['', `Stok terbaru${waktu.length ? ` (update ${hariWib(waktu[0].per_waktu)} ${jamWib(waktu[0].per_waktu)})` : ''}`],
    ...hari.map((t) => [t, `${hariWib(t)} · update terakhir ${jamWib(t)}`])];
}

const GUDANG_LAPORAN = [['', 'Semua zona'], ['floor', 'Display Toko'], ['warehouse', 'Gudang Utama'], ['damaged', 'Gudang BS'], ['shopee', 'Gudang Shopee']];
const KOLOM_MUTASI = [['kode', 'Kode Item'], ['nama', 'Nama Item'], ['satuan', 'Satuan'], ['awal', 'Awal'], ['masuk', 'Masuk'], ['penjualan', 'Penjualan'], ['keluar', 'Barang Keluar'], ['akhir', 'Akhir']];
const ANGKA_MUTASI = ['awal', 'masuk', 'penjualan', 'keluar', 'akhir'];

async function hLaporan(el) {
  const f = S.laporanMutasi || (S.laporanMutasi = { toko: S.toko.length === 1 ? S.toko[0].kode : '', zona: '', dari: `${hariIni().slice(0, 8)}01`, sampai: hariIni() });
  el.innerHTML = `${head('Laporan', 'Pilih laporan, atur toko & periode, lalu unduh dalam Excel.')}
    <div class="card" id="skKartu" style="margin-bottom:14px"></div>
    <div class="card"><div class="card-head"><div><h2>Mutasi Item</h2>
      <div class="muted small">${isStafToko() ? 'Stok awal, masuk, barang keluar (termasuk yang terjual), dan akhir tiap barang (Biji) dalam periode.'
    : `Stok awal, masuk, penjualan, barang keluar, dan akhir tiap barang (Biji) dalam periode, seperti laporan mutasi item Accurate.
      <b>Penjualan</b>: jual di kasir (dikurangi pembatalan nota) + terjual di Shopee.`} <b>Masuk</b> / <b>Barang Keluar</b>: penerimaan, mutasi antar gudang (zona),
      selisih stok opname, batal penerimaan / mutasi; mutasi antar zona yang sama-sama dipilih tidak dihitung. Stok akhir dihitung dari kiriman terakhir toko.</div></div></div>
      <div class="row" style="flex-wrap:wrap">${pilihToko('lmToko', f.toko)}
        <select id="lmZona" aria-label="Gudang">${GUDANG_LAPORAN.map(([v, l]) => `<option value="${v}" ${v === f.zona ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <label class="row small" style="gap:6px">Dari<input type="date" id="lmDari" value="${esc(f.dari)}"></label>
        <label class="row small" style="gap:6px">Sampai<input type="date" id="lmSampai" value="${esc(f.sampai)}"></label>
        <button class="btn sm" id="lmLihat">Lihat</button><button class="btn sm primary" id="lmUnduh">Unduh Excel</button></div>
      <div id="lmIsi" style="margin-top:12px"></div></div>
    <div class="card" id="ksKartu" style="margin-top:14px"></div>
    ${isStafToko() || tanpaPenjualan() ? '' : `<div class="card" id="loKartu" style="margin-top:14px"></div>
    <div class="card" id="lpKartu" style="margin-top:14px"></div>`}
    <div class="card" id="ptKartu" style="margin-top:14px"></div>
    <div class="card" id="rbKartu" style="margin-top:14px"></div>`;
  if (!isStafToko() && !tanpaPenjualan()) {
    kartuOmzetToko($('#loKartu', el));
    kartuPenjualanTokoItem($('#lpKartu', el));
  }
  kartuStok($('#skKartu', el));
  const kartuBarang = kartuStokBarang($('#ksKartu', el));
  kartuPenerimaan($('#ptKartu', el));
  kartuRetur($('#rbKartu', el));
  const isi = $('#lmIsi', el);
  const labelGudang = () => (GUDANG_LAPORAN.find(([v]) => v === f.zona) || GUDANG_LAPORAN[0])[1];
  function baca() {
    Object.assign(f, { toko: $('#lmToko', el).value, zona: $('#lmZona', el).value, dari: $('#lmDari', el).value, sampai: $('#lmSampai', el).value });
    if (!f.dari || !f.sampai || f.sampai < f.dari) throw new Error('Periode tidak valid: tanggal Dari harus sebelum atau sama dengan Sampai.');
  }
  const ambil = (kode) => rpc('laporan_mutasi_item', { p_kode_toko: kode, p_dari: f.dari, p_sampai: f.sampai, p_zona: f.zona || null });
  const kolomM = (r) => KOLOM_MUTASI.filter(([k]) => !(r.tanpa_penjualan && k === 'penjualan'));
  const angkaM = (r) => ANGKA_MUTASI.filter((k) => !(r.tanpa_penjualan && k === 'penjualan'));
  const jumlah = (r) => Object.fromEntries(angkaM(r).map((k) => [k, r.baris.reduce((a, b) => a + Number(b[k]), 0)]));

  $('#lmLihat', el).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    baca();
    if (!f.toko) { isi.innerHTML = '<div class="kosong">Pilih satu toko untuk melihat di layar. Unduh Excel dengan Semua toko = satu sheet per toko.</div>'; return; }
    isi.innerHTML = '<div class="kosong">Memuat…</div>';
    const r = await ambil(f.toko);
    const t = jumlah(r);
    isi.innerHTML = `<div class="muted small" id="lmRingkas" style="margin-bottom:8px">${esc(f.toko)} · ${esc(namaToko(f.toko))} · ${esc(labelGudang())} ·
        ${esc(fmtTgl(f.dari))} s/d ${esc(fmtTgl(f.sampai))} · ${num(r.baris.length)} barang · stok per kiriman toko ${esc(r.stok_per ? fmtWaktu(r.stok_per) : '-')}</div>
      ${tabel(kolomM(r).map(([k, judul]) => ({ k, judul, num: ANGKA_MUTASI.includes(k),
        fmt: ANGKA_MUTASI.includes(k) ? (v) => num(v) : k === 'kode' ? (v) => `<span class="mono">${esc(v)}</span>` : undefined })),
      [...r.baris, { kode: '', nama: 'Total', satuan: '', ...t }], { klik: true, kosong: 'Tidak ada mutasi atau stok pada periode ini.' })}
      <div class="muted small" style="margin-top:6px">Klik barang untuk melihat kartu stoknya.</div>`;
    onBaris(isi, r.baris, (b) => kartuBarang.buka({ toko: f.toko, sku: b.kode, zona: f.zona, dari: f.dari, sampai: f.sampai }));
  }));

  $('#lmUnduh', el).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    baca();
    const kodes = f.toko ? [f.toko] : S.toko.filter((t) => t.aktif).map((t) => t.kode);
    const wb = XLSX.utils.book_new();
    for (const kode of kodes) {
      const r = await ambil(kode);
      if (!r.baris.length && !f.toko) continue;
      const t = jumlah(r);
      const aoa = [['Laporan Mutasi Item'], ['Toko', `${kode} · ${namaToko(kode)}`], ['Gudang', labelGudang()],
        ['Periode', `${fmtTgl(f.dari)} s/d ${fmtTgl(f.sampai)}`], ['Stok per', r.stok_per ? `kiriman toko ${fmtWaktu(r.stok_per)}` : '-'], [],
        kolomM(r).map(([, judul]) => judul),
        ...r.baris.map((b) => [b.kode, b.nama, b.satuan, ...angkaM(r).map((k) => Number(b[k]))]),
        ['Total', '', '', ...angkaM(r).map((k) => t[k])]];
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = [{ wch: 14 }, { wch: 40 }, { wch: 8 }, ...angkaM(r).map((k) => ({ wch: k === 'keluar' ? 14 : 11 }))];
      XLSX.utils.book_append_sheet(wb, ws, kode);
    }
    if (!wb.SheetNames.length) { toast('Tidak ada data mutasi untuk periode ini.', 'bad'); return; }
    XLSX.writeFile(wb, `Mutasi_Item_${f.toko || 'Semua'}_${f.dari}_${f.sampai}.xlsx`);
  }));
}

// Mutasi per Barang (Kartu Stok): satu toko = riwayat keluar-masuk satu barang per dokumen dengan saldo berjalan (saldo awal &
// akhir = Mutasi Item); Semua toko = ringkasan barang itu per toko (kartu_stok dipanggil per toko), klik toko = rinciannya.
// Beberapa kode (dipisah koma) = ringkasan per barang, klik barang = kartu stoknya.
const SUMBER_KARTU = { PENJUALAN: 'Penjualan kasir', KASIR: 'Barang keluar di kasir', PENERIMAAN: 'Penerimaan barang', BATAL_PENERIMAAN: 'Batal penerimaan',
  MUTASI: 'Mutasi', BATAL_MUTASI: 'Batal mutasi', OPNAME: 'Selisih stok opname' };
function keteranganKartu(b, semuaZona) {
  const z = (k) => ZONA_TOKO[k] || k || '-';
  const zona = semuaZona && b.zona ? ` · ${b.zona.split(',').map(z).join(', ')}` : '';
  if (b.sumber === 'PENJUALAN') return String(b.referensi).startsWith('BTL-') ? `Pembatalan nota ${b.nota_asal || ''}`.trim() : 'Penjualan kasir';
  if (b.sumber === 'KASIR') return `Barang keluar di kasir (${num(b.jumlah)} nota)`;
  if (b.sumber === 'MUTASI' || b.sumber === 'BATAL_MUTASI') {
    return `${SUMBER_KARTU[b.sumber]} ${z(b.dari)} → ${z(b.ke)}${b.alasan ? ` · ${b.alasan}` : ''}`;
  }
  if (b.sumber === 'PENERIMAAN' || b.sumber === 'BATAL_PENERIMAAN') return `${SUMBER_KARTU[b.sumber]}${b.supplier ? ` dari ${b.supplier}` : ''}${zona}`;
  return `${SUMBER_KARTU[b.sumber] || b.sumber}${zona}`;
}
// Ringkasan satu kartu stok: awal + terima − jual + mutasi + opname = akhir (jual = kasir netto + terjual di Shopee)
function ringkasKartu(r) {
  const x = { awal: Number(r.saldo_awal) || 0, terima: 0, jual: 0, mutasi: 0, opname: 0, akhir: Number(r.saldo_akhir) || 0, dok: (r.baris || []).length };
  for (const b of r.baris || []) {
    const n = (Number(b.masuk) || 0) - (Number(b.keluar) || 0);
    if (b.sumber === 'PENJUALAN' || b.sumber === 'KASIR' || ((b.sumber === 'MUTASI' || b.sumber === 'BATAL_MUTASI') && b.ke === 'shopee_sold')) x.jual -= n;
    else if (b.sumber === 'PENERIMAAN' || b.sumber === 'BATAL_PENERIMAAN') x.terima += n;
    else if (b.sumber === 'OPNAME') x.opname += n;
    else x.mutasi += n;
  }
  return x;
}
// Kartu stok semua toko: dokumen tiap toko digabung urut waktu. saldo = saldo toko itu sesudah dokumen;
// saldo_semua = jumlah stok barang itu di semua toko sesudah dokumen.
function gabungKartu(toko) {
  const baris = toko.flatMap((x, t) => (x.r.baris || []).map((b, i) => ({ ...b, toko: x.kode, _t: t, _i: i, _w: new Date(b.waktu).getTime() || 0 })))
    .sort((a, b) => a._w - b._w || a._t - b._t || a._i - b._i);
  let saldo = toko.reduce((a, x) => a + x.awal, 0);
  for (const b of baris) { saldo += (Number(b.masuk) || 0) - (Number(b.keluar) || 0); b.saldo_semua = saldo; }
  return baris;
}
const BATAS_LAYAR_KARTU = 1000;
const BATAS_BARANG_KARTU = 30;
// "AL0001, al0002; AL0003" → ['AL0001', 'al0002', 'AL0003'] (pemisah koma / titik koma / baris baru; kode dobel dibuang)
function daftarKode(teks) {
  const lihat = new Set();
  return String(teks || '').split(/[,;\n]+/).map((x) => x.trim()).filter((x) => x && !lihat.has(x.toUpperCase()) && lihat.add(x.toUpperCase()));
}
// Jalankan fn untuk tiap item, paling banyak n sekaligus; hasil urut seperti items
async function berkelompok(items, fn, n = 4) {
  const hasil = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; hasil[k] = await fn(items[k], k); }
  }));
  return hasil;
}
function kartuStokBarang(kartu) {
  const f = S.kartuStok || (S.kartuStok = { toko: S.toko.length === 1 ? S.toko[0].kode : '', sku: '', zona: '', dari: `${hariIni().slice(0, 8)}01`, sampai: hariIni() });
  kartu.innerHTML = `<div class="card-head"><div><h2>Mutasi per Barang (Kartu Stok)</h2>
      <div class="muted small">Mutasi satu atau beberapa barang (Biji). <b>Satu toko</b>: riwayat keluar-masuk per dokumen (nota kasir, pembatalan nota, penerimaan, mutasi antar gudang,
      selisih stok opname) dengan saldo setelah tiap dokumen.${S.toko.length > 1 ? ' <b>Semua toko</b>: ringkasan barang itu di tiap toko (awal, penerimaan, penjualan, mutasi, selisih opname, akhir) dan kartu stok gabungan semua toko per dokumen; klik toko untuk kartu stok toko itu saja.' : ''}
      <b>Beberapa barang</b>: pisahkan kode dengan koma (maksimal ${BATAS_BARANG_KARTU}) → ringkasan per barang; klik barang untuk kartu stoknya.
      Saldo awal & akhir sama dengan Mutasi Item.${isStafToko() ? ' Penjualan kasir dijumlah per hari.' : ''}</div></div></div>
    <div class="row" style="flex-wrap:wrap">${pilihToko('ksToko', f.toko, S.toko.length > 1 ? 'Semua toko' : false)}
      <input id="ksSku" list="ksSkuList" placeholder="Kode / nama barang (beberapa: pisahkan koma)" aria-label="Barang" value="${esc(f.sku)}" style="min-width:320px;flex:1 1 320px" autocomplete="off">
      <datalist id="ksSkuList"></datalist>
      <select id="ksZona" aria-label="Gudang">${GUDANG_LAPORAN.map(([v, l]) => `<option value="${v}" ${v === f.zona ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <label class="row small" style="gap:6px">Dari<input type="date" id="ksDari" value="${esc(f.dari)}"></label>
      <label class="row small" style="gap:6px">Sampai<input type="date" id="ksSampai" value="${esc(f.sampai)}"></label>
      <button class="btn sm" id="ksLihat">Lihat</button><button class="btn sm primary" id="ksUnduh">Unduh Excel</button></div>
    <div id="ksIsi" style="margin-top:12px"></div>`;
  const isi = $('#ksIsi', kartu);
  const inputSku = $('#ksSku', kartu);
  let tunda = null; let nomor = 0;
  // Cari barang untuk kode yang sedang diketik (bagian setelah koma terakhir); pilihan mempertahankan kode sebelumnya
  inputSku.addEventListener('input', (e) => {
    clearTimeout(tunda);
    const teks = e.target.value;
    const potong = Math.max(teks.lastIndexOf(','), teks.lastIndexOf(';')) + 1;
    const kata = teks.slice(potong).trim();
    const awalan = teks.slice(0, teks.length - teks.slice(potong).trimStart().length);
    const toko = $('#ksToko', kartu).value;
    if (kata.length < 2) return;
    tunda = setTimeout(async () => {
      const n = ++nomor;
      const pola = `%${kata.replace(/[%_]/g, ' ')}%`;
      const cari = (kolom) => { const t = sb.from('produk_toko').select('sku,nama'); return q((toko ? t.eq('kode_toko', toko) : t).ilike(kolom, pola).order('sku').limit(toko ? 30 : 150)).catch(() => []); };
      const [perKode, perNama] = await Promise.all([cari('sku'), cari('nama')]);
      const rows = [...new Map([...perKode, ...perNama].map((r) => [r.sku, r])).values()].slice(0, 30);
      if (n !== nomor || !kartu.isConnected) return;
      $('#ksSkuList', kartu).innerHTML = rows.map((r) => `<option value="${esc(awalan + r.sku)}">${esc(awalan + r.nama)}</option>`).join('');
    }, 300);
  });
  function baca() {
    Object.assign(f, { toko: $('#ksToko', kartu).value, sku: inputSku.value.trim(), zona: $('#ksZona', kartu).value,
      dari: $('#ksDari', kartu).value, sampai: $('#ksSampai', kartu).value });
    const kode = daftarKode(f.sku);
    if (!kode.length) throw new Error('Isi kode barang dulu (ketik kode / nama lalu pilih dari daftar).');
    if (kode.length > BATAS_BARANG_KARTU) throw new Error(`Maksimal ${BATAS_BARANG_KARTU} kode barang sekaligus (sekarang ${kode.length}).`);
    if (!f.dari || !f.sampai || f.sampai < f.dari) throw new Error('Periode tidak valid: tanggal Dari harus sebelum atau sama dengan Sampai.');
    return kode;
  }
  const ambil = (toko, sku) => rpc('kartu_stok', { p_kode_toko: toko, p_sku: sku, p_dari: f.dari, p_sampai: f.sampai, p_zona: f.zona || null });
  const tidakDikenal = (e) => /tidak ada di daftar barang/.test(pesanError(e));
  const ANGKA_RINGKAS = ['awal', 'terima', 'jual', 'mutasi', 'opname', 'akhir'];
  const kolomRingkas = (tanpaNota) => [['kode', 'Toko'], ['awal', 'Awal'], ['terima', 'Penerimaan'], ['jual', tanpaNota ? 'Keluar di kasir' : 'Penjualan'],
    ['mutasi', 'Mutasi / retur'], ['opname', 'Selisih opname'], ['akhir', 'Akhir'], ['dok', 'Dokumen']];
  const totalRingkas = (rows) => Object.fromEntries([...ANGKA_RINGKAS, 'dok'].map((k) => [k, rows.reduce((a, x) => a + x[k], 0)]));
  // Semua toko: kartu stok barang itu di tiap toko aktif. Toko yang tidak punya barang itu dilewati.
  async function ambilSemua(sku) {
    const hasil = await Promise.all(S.toko.filter((t) => t.aktif !== false).map((t) => ambil(t.kode, sku).then((r) => ({ kode: t.kode, r }), (galat) => ({ kode: t.kode, galat }))));
    const lain = hasil.find((h) => h.galat && !tidakDikenal(h.galat));
    if (lain) throw lain.galat;
    const ada = hasil.filter((h) => h.r);
    if (!ada.length) throw (hasil[0] ? hasil[0].galat : new Error('Belum ada toko.'));
    const semua = ada.map((h) => ({ kode: h.kode, r: h.r, ...ringkasKartu(h.r) }));
    return { sku: ada[0].r.sku, nama: (ada.find((h) => h.r.nama) || ada[0]).r.nama || '', tanpaNota: ada.some((h) => h.r.tanpa_nota),
      toko: semua.filter((x) => x.dok || x.awal || x.akhir), jumlahToko: semua.length };
  }
  // Satu barang untuk toko terpilih (r) atau semua toko (d), dengan ringkasannya
  async function muat(sku) {
    if (f.toko) { const r = await ambil(f.toko, sku); return { sku: r.sku, nama: r.nama || '', tanpaNota: Boolean(r.tanpa_nota), r, ...ringkasKartu(r) }; }
    const d = await ambilSemua(sku);
    return { sku: d.sku, nama: d.nama, tanpaNota: d.tanpaNota, d, ...totalRingkas(d.toko) };
  }
  // Beberapa barang: kode yang tidak dikenal dilewati (dilaporkan), kode yang menunjuk barang sama dihitung sekali
  async function muatBanyak(kode) {
    const hasil = await berkelompok(kode, (k) => muat(k).then((m) => ({ m }), (galat) => ({ k, galat })), f.toko ? 6 : 3);
    const lain = hasil.find((h) => h.galat && !tidakDikenal(h.galat));
    if (lain) throw lain.galat;
    const ada = [...new Map(hasil.filter((h) => h.m).map((h) => [h.m.sku, h.m])).values()];
    const takAda = hasil.filter((h) => h.galat).map((h) => h.k);
    if (!ada.length) throw new Error(`Tidak ada kode yang dikenal (${takAda.join(', ')}). Ketik kode / nama lalu pilih dari daftar.`);
    return { ada, takAda };
  }
  const labelGudang = () => (GUDANG_LAPORAN.find(([v]) => v === f.zona) || GUDANG_LAPORAN[0])[1];
  const labelToko = () => (f.toko ? `${f.toko} · ${namaToko(f.toko)}` : 'Semua toko');
  const plusMinus = (v) => (Number(v) > 0 ? `+${num(v)}` : num(v));
  const fmtRingkas = (k) => (k === 'mutasi' || k === 'opname' ? (v) => (Number(v) ? plusMinus(v) : '') : k === 'akhir' ? (v) => `<b>${num(v)}</b>` : (v) => num(v));
  const KOLOM = [
    { k: 'waktu', judul: 'Waktu', fmt: (v) => (v ? esc(fmtWaktu(v)) : '') },
    { k: 'referensi', judul: 'Dokumen', fmt: (v, r) => (r.sumber === 'KASIR' ? '' : `<span class="mono">${esc(v || '')}</span>`) },
    { k: 'ket', judul: 'Keterangan', fmt: (v, r) => (r.tebal ? `<b>${esc(v)}</b>` : esc(v)) },
    { k: 'masuk', judul: 'Masuk', num: true, fmt: (v) => (Number(v) ? num(v) : '') },
    { k: 'keluar', judul: 'Keluar', num: true, fmt: (v) => (Number(v) ? num(v) : '') },
    { k: 'saldo', judul: 'Saldo', num: true, fmt: (v, r) => (r.tebal ? `<b>${num(v)}</b>` : num(v)) },
  ];
  const KOLOM_RINCI = [KOLOM[0], { k: 'toko', judul: 'Toko', fmt: (v) => (v ? `<b>${esc(v)}</b>` : '') }, KOLOM[1], KOLOM[2], KOLOM[3], KOLOM[4],
    { k: 'saldo', judul: 'Saldo toko', num: true, fmt: (v, r) => (r.tebal ? '' : num(v)) },
    { k: 'saldo_semua', judul: 'Saldo semua toko', num: true, fmt: (v, r) => (r.tebal ? `<b>${num(v)}</b>` : num(v)) }];
  const rumus = (tanpaNota) => `Awal + Penerimaan − ${tanpaNota ? 'Keluar di kasir' : 'Penjualan'} + Mutasi / retur + Selisih opname = Akhir.
    <b>Mutasi / retur</b>: mutasi antar gudang dan retur ke supplier (minus = keluar)${f.zona ? '' : '; mutasi antar gudang di toko yang sama tidak dihitung'}.
    ${tanpaNota ? '' : '<b>Penjualan</b>: kasir (dikurangi pembatalan nota) + terjual di Shopee. '}`;

  // Kartu stok satu barang di satu toko
  function isiSatuToko(el, r) {
    const baris = [{ ket: `Saldo awal ${fmtTgl(f.dari)}`, saldo: r.saldo_awal, tebal: true },
      ...r.baris.map((b) => ({ ...b, ket: keteranganKartu(b, !f.zona) })),
      { ket: `Saldo akhir ${fmtTgl(f.sampai)}`, masuk: r.masuk, keluar: r.keluar, saldo: r.saldo_akhir, tebal: true }];
    el.innerHTML = `<div class="muted small" id="ksRingkas" style="margin-bottom:8px"><b class="mono">${esc(r.sku)}</b> ${esc(r.nama || '')} ·
        ${esc(f.toko)} · ${esc(namaToko(f.toko))} · ${esc(labelGudang())} · ${esc(fmtTgl(f.dari))} s/d ${esc(fmtTgl(f.sampai))} ·
        ${num(r.baris.length)} dokumen · stok per kiriman toko ${esc(r.stok_per ? fmtWaktu(r.stok_per) : '-')}</div>
      ${tabel(KOLOM, baris)}`;
  }
  // Satu barang di semua toko: ringkasan per toko + kartu stok gabungan semua toko
  function isiSemuaToko(el, d) {
    const kolom = kolomRingkas(d.tanpaNota).map(([k, judul]) => ({ k, judul, num: k !== 'kode',
      fmt: k === 'kode' ? (v, r) => (r.total ? '<b>Total</b>' : `<b>${esc(v)}</b> <span class="muted">${esc(namaToko(v))}</span>`) : fmtRingkas(k) }));
    const t = totalRingkas(d.toko);
    const semuaDok = gabungKartu(d.toko);
    const lewat = Math.max(semuaDok.length - BATAS_LAYAR_KARTU, 0);
    const barisRinci = [
      lewat ? { ket: `${num(lewat)} dokumen sebelumnya tidak ditampilkan (Unduh Excel untuk semuanya)`, saldo_semua: semuaDok[lewat - 1].saldo_semua, tebal: true }
        : { ket: `Saldo awal ${fmtTgl(f.dari)}`, saldo_semua: t.awal, tebal: true },
      ...semuaDok.slice(lewat).map((b) => ({ ...b, ket: keteranganKartu(b, !f.zona) })),
      { ket: `Saldo akhir ${fmtTgl(f.sampai)}`, masuk: semuaDok.reduce((a, b) => a + (Number(b.masuk) || 0), 0),
        keluar: semuaDok.reduce((a, b) => a + (Number(b.keluar) || 0), 0), saldo_semua: t.akhir, tebal: true }];
    el.innerHTML = `<div class="muted small" id="ksRingkas" style="margin-bottom:8px"><b class="mono">${esc(d.sku)}</b> ${esc(d.nama)} ·
        Semua toko · ${esc(labelGudang())} · ${esc(fmtTgl(f.dari))} s/d ${esc(fmtTgl(f.sampai))} · ${num(d.toko.length)} dari ${num(d.jumlahToko)} toko punya stok / mutasi ·
        ${num(semuaDok.length)} dokumen</div>
      <div id="ksPerToko">${tabel(kolom, d.toko.length ? [...d.toko, { kode: '', total: true, ...t }] : [], { klik: true, kosong: 'Barang ini tidak punya stok atau mutasi di toko mana pun pada periode ini.' })}</div>
      ${d.toko.length ? `<div class="muted small" style="margin-top:6px">${rumus(d.tanpaNota)}Klik toko untuk melihat kartu stok toko itu saja.</div>
      <h3 style="margin:16px 0 6px">Kartu stok semua toko</h3>
      <div class="muted small" style="margin-bottom:8px">Semua dokumen barang ini dari semua toko, urut waktu. <b>Saldo toko</b>: stok di toko itu sesudah dokumen;
        <b>Saldo semua toko</b>: jumlah stok di semua toko sesudah dokumen.</div>
      <div id="ksRinci">${tabel(KOLOM_RINCI, barisRinci)}</div>` : ''}`;
    onBaris($('#ksPerToko', el), d.toko, (x) => { f.toko = x.kode; $('#ksToko', kartu).value = x.kode; return tampil(); });
  }
  const isiBarang = (el, m) => (m.r ? isiSatuToko(el, m.r) : isiSemuaToko(el, m.d));

  let terpilih = ''; // beberapa barang: barang yang kartu stoknya sedang dibuka
  // Beberapa barang: ringkasan per barang; klik barang → kartu stoknya di bawah
  function isiBanyak({ ada, takAda }) {
    const tanpaNota = ada.some((m) => m.tanpaNota);
    const kolom = [{ k: 'sku', judul: 'Kode', fmt: (v, r) => (r.total ? '<b>Total</b>' : `<span class="mono">${esc(v)}</span>`) }, { k: 'nama', judul: 'Nama Barang' },
      ...kolomRingkas(tanpaNota).slice(1).map(([k, judul]) => ({ k, judul, num: true, fmt: fmtRingkas(k) }))];
    isi.innerHTML = `<div class="muted small" id="ksRingkasBanyak" style="margin-bottom:8px">${num(ada.length)} barang · ${esc(labelToko())} · ${esc(labelGudang())} ·
        ${esc(fmtTgl(f.dari))} s/d ${esc(fmtTgl(f.sampai))}</div>
      ${takAda.length ? `<div class="alert warn" id="ksTakAda" style="margin-bottom:8px">Kode tidak dikenal, dilewati: <b>${esc(takAda.join(', '))}</b>. Ketik kode / nama lalu pilih dari daftar.</div>` : ''}
      <div id="ksPerBarang">${tabel(kolom, [...ada, { sku: '', nama: '', total: true, ...totalRingkas(ada) }], { klik: true })}</div>
      <div class="muted small" style="margin-top:6px">${rumus(tanpaNota)}${f.toko ? '' : 'Angka = jumlah semua toko. '}Klik barang untuk melihat kartu stoknya di bawah.</div>
      <div id="ksDetail" style="margin-top:16px"></div>`;
    const detail = $('#ksDetail', isi);
    const buka = (m, gulir) => {
      terpilih = m.sku;
      const dalam = document.createElement('div');
      detail.innerHTML = `<h3 style="margin:0 0 6px">Kartu stok <span class="mono">${esc(m.sku)}</span> ${esc(m.nama)}</h3>`;
      detail.appendChild(dalam);
      isiBarang(dalam, m);
      if (gulir) detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    onBaris($('#ksPerBarang', isi), ada, (m) => buka(m, true));
    const lama = ada.find((m) => m.sku === terpilih);
    if (lama) buka(lama, false);
  }
  async function tampil() {
    const kode = daftarKode(f.sku);
    isi.innerHTML = '<div class="kosong">Memuat…</div>';
    try {
      if (kode.length <= 1) {
        const m = await muat(kode[0] || '');
        f.sku = m.sku;
        inputSku.value = m.sku;
        isiBarang(isi, m);
        return;
      }
      const banyak = await muatBanyak(kode);
      f.sku = [...banyak.ada.map((m) => m.sku), ...banyak.takAda].join(', ');
      inputSku.value = f.sku;
      isiBanyak(banyak);
    } catch (e) { isi.innerHTML = `<div class="kosong">${esc(pesanError(e))}</div>`; }
  }
  $('#ksLihat', kartu).addEventListener('click', (e) => sibuk(e.currentTarget, async () => { baca(); await tampil(); }));

  // ---- Excel
  const kepala = (judul, barang) => [[judul], ...(barang ? [['Barang', barang]] : []), ['Toko', labelToko()], ['Gudang', labelGudang()],
    ['Periode', `${fmtTgl(f.dari)} s/d ${fmtTgl(f.sampai)}`], ['Satuan', 'Biji'], []];
  const aoaKartu = (toko, r) => [['Kartu Stok'], ['Toko', `${toko} · ${namaToko(toko)}`], ['Barang', `${r.sku} · ${r.nama || ''}`], ['Gudang', labelGudang()],
    ['Periode', `${fmtTgl(f.dari)} s/d ${fmtTgl(f.sampai)}`], ['Stok per', r.stok_per ? `kiriman toko ${fmtWaktu(r.stok_per)}` : '-'], ['Satuan', 'Biji'], [],
    ['Waktu', 'Dokumen', 'Keterangan', 'Masuk', 'Keluar', 'Saldo'],
    ['', '', `Saldo awal ${fmtTgl(f.dari)}`, '', '', Number(r.saldo_awal)],
    ...r.baris.map((b) => [fmtWaktu(b.waktu), b.sumber === 'KASIR' ? '' : b.referensi, keteranganKartu(b, !f.zona), Number(b.masuk) || '', Number(b.keluar) || '', Number(b.saldo)]),
    ['', '', `Saldo akhir ${fmtTgl(f.sampai)}`, Number(r.masuk), Number(r.keluar), Number(r.saldo_akhir)]];
  const aoaPerToko = (d) => {
    const kol = kolomRingkas(d.tanpaNota).slice(1);
    const t = totalRingkas(d.toko);
    return [...kepala('Mutasi per Barang', `${d.sku} · ${d.nama}`),
      ['Kode', 'Toko', ...kol.map(([, judul]) => judul)],
      ...d.toko.map((x) => [x.kode, namaToko(x.kode), ...kol.map(([k]) => x[k])]),
      ['Total', '', ...kol.map(([k]) => t[k])]];
  };
  const aoaGabung = (d) => {
    const semuaDok = gabungKartu(d.toko);
    const t = totalRingkas(d.toko);
    return [['Kartu Stok Semua Toko'], ['Barang', `${d.sku} · ${d.nama}`], ['Gudang', labelGudang()],
      ['Periode', `${fmtTgl(f.dari)} s/d ${fmtTgl(f.sampai)}`], ['Satuan', 'Biji'], [],
      ['Waktu', 'Toko', 'Dokumen', 'Keterangan', 'Masuk', 'Keluar', 'Saldo toko', 'Saldo semua toko'],
      ['', '', '', `Saldo awal ${fmtTgl(f.dari)}`, '', '', '', t.awal],
      ...semuaDok.map((b) => [fmtWaktu(b.waktu), b.toko, b.sumber === 'KASIR' ? '' : b.referensi, keteranganKartu(b, !f.zona), Number(b.masuk) || '', Number(b.keluar) || '', Number(b.saldo), b.saldo_semua]),
      ['', '', '', `Saldo akhir ${fmtTgl(f.sampai)}`, semuaDok.reduce((a, b) => a + (Number(b.masuk) || 0), 0), semuaDok.reduce((a, b) => a + (Number(b.keluar) || 0), 0), '', t.akhir]];
  };
  const LEBAR_KARTU = [16, 22, 52, 10, 10, 10];
  const LEBAR_GABUNG = [16, 7, 22, 52, 10, 10, 11, 16];
  const namaFile = (n) => n.replace(/[\\/:*?"<>|\s]+/g, '_');
  $('#ksUnduh', kartu).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    const kode = baca();
    if (kode.length === 1) {
      const m = await muat(kode[0]);
      if (m.r) { unduhXlsxAoa(namaFile(`Kartu_Stok_${f.toko}_${m.sku}_${f.dari}_${f.sampai}.xlsx`), [['Kartu Stok', aoaKartu(f.toko, m.r), LEBAR_KARTU]]); return; }
      const d = m.d;
      if (!d.toko.length) { toast('Barang ini tidak punya stok atau mutasi di toko mana pun pada periode ini.', 'bad'); return; }
      unduhXlsxAoa(namaFile(`Mutasi_Barang_Semua_${d.sku}_${f.dari}_${f.sampai}.xlsx`),
        [['Ringkasan', aoaPerToko(d), [8, 20, 10, 12, 14, 14, 14, 10, 10]], ['Semua Toko', aoaGabung(d), LEBAR_GABUNG], ...d.toko.map((x) => [x.kode, aoaKartu(x.kode, x.r), LEBAR_KARTU])]);
      return;
    }
    // Beberapa barang: Ringkasan per barang, (semua toko) Per Toko, lalu satu lembar kartu stok per barang
    const { ada, takAda } = await muatBanyak(kode);
    const kol = kolomRingkas(ada.some((m) => m.tanpaNota)).slice(1);
    const t = totalRingkas(ada);
    const ringkas = [...kepala('Mutasi per Barang'),
      ['Kode', 'Nama Barang', ...kol.map(([, judul]) => judul)],
      ...ada.map((m) => [m.sku, m.nama, ...kol.map(([k]) => m[k])]),
      ['Total', '', ...kol.map(([k]) => t[k])],
      ...(takAda.length ? [[], ['Kode tidak dikenal, dilewati', takAda.join(', ')]] : [])];
    const perToko = f.toko ? [] : [['Per Toko', [...kepala('Mutasi per Barang per Toko'),
      ['Kode', 'Nama Barang', 'Toko', 'Nama Toko', ...kol.map(([, judul]) => judul)],
      ...ada.flatMap((m) => m.d.toko.map((x) => [m.sku, m.nama, x.kode, namaToko(x.kode), ...kol.map(([k]) => x[k])]))], [12, 36, 7, 18, 10, 12, 14, 14, 14, 10, 10]]];
    const dipakai = new Set(['ringkasan', 'per toko']);
    const namaLembar = (sku) => {
      const dasar = String(sku).replace(/[[\]*?:/\\]/g, '_').slice(0, 28) || 'Barang';
      let nama = dasar;
      for (let i = 2; dipakai.has(nama.toLowerCase()); i++) nama = `${dasar}_${i}`;
      dipakai.add(nama.toLowerCase());
      return nama;
    };
    unduhXlsxAoa(namaFile(`Mutasi_Barang_${f.toko || 'Semua'}_${ada.length}_barang_${f.dari}_${f.sampai}.xlsx`),
      [['Ringkasan', ringkas, [14, 40, 10, 12, 14, 14, 14, 10, 10]], ...perToko,
        ...ada.map((m) => (m.r ? [namaLembar(m.sku), aoaKartu(f.toko, m.r), LEBAR_KARTU] : [namaLembar(m.sku), aoaGabung(m.d), LEBAR_GABUNG]))]);
  }));
  return {
    buka(opsi) {
      Object.assign(f, opsi);
      terpilih = '';
      $('#ksToko', kartu).value = f.toko; inputSku.value = f.sku; $('#ksZona', kartu).value = f.zona;
      $('#ksDari', kartu).value = f.dari; $('#ksSampai', kartu).value = f.sampai;
      kartu.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return tampil();
    },
  };
}

// Penjualan per Toko per Item: SKU, Nama Barang, Total Terjual, lalu satu kolom per toko (urutan toko dari menu Toko)
const BATAS_LAYAR_PENJUALAN = 300;
// Stok menipis di toko: stok yang bisa dijual (Display + Gudang Utama + Gudang Shopee) di bawah batas kategori → angka merah
const BATAS_STOK_MENIPIS = { HOUSEWARE: 10, SPECIAL: 5 };
const stokMenipis = (b, t) => {
  const batas = BATAS_STOK_MENIPIS[String(b.kategori || '').toUpperCase()];
  return Boolean(batas && t.stok_per && b.stok && Number(b.stok[t.kode] || 0) < batas);
};
// Pustaka Excel dengan gaya (warna font), dimuat sekali saat dibutuhkan; XLSX biasa tetap dipakai di tempat lain.
let janjiXlsxGaya = null;
function muatXlsxGaya() {
  if (!janjiXlsxGaya) {
    janjiXlsxGaya = new Promise((ok, gagal) => {
      const lama = window.XLSX;
      const s = document.createElement('script');
      s.src = $('#xlsxGaya').href;
      s.onload = () => { const X = window.XLSX; window.XLSX = lama; X && X !== lama ? ok(X) : gagal(new Error('Pustaka Excel berwarna tidak terbaca.')); };
      s.onerror = () => { window.XLSX = lama; gagal(new Error('Pustaka Excel berwarna gagal dimuat.')); };
      document.head.appendChild(s);
    }).catch((e) => { janjiXlsxGaya = null; throw e; });
  }
  return janjiXlsxGaya;
}

// Pembaca PDF (pdf.js) untuk e-statement BTN, dimuat sekali saat file PDF dipilih
let janjiPdf = null;
function muatPdfJs() {
  if (!janjiPdf) {
    janjiPdf = new Promise((ok, gagal) => {
      const s = document.createElement('script');
      s.src = $('meta[name="mb-pdfjs"]').content;
      s.onload = () => {
        const lib = window.pdfjsLib || window['pdfjs-dist/build/pdf'];
        if (!lib) { gagal(new Error('Pembaca PDF tidak terbaca.')); return; }
        lib.GlobalWorkerOptions.workerSrc = $('meta[name="mb-pdfjs-worker"]').content;
        ok(lib);
      };
      s.onerror = () => gagal(new Error('Pembaca PDF gagal dimuat. Periksa koneksi internet lalu coba lagi.'));
      document.head.appendChild(s);
    }).catch((e) => { janjiPdf = null; throw e; });
  }
  return janjiPdf;
}

// File mutasi bank → hasil MbBank (BCA: Excel; BTN: e-statement PDF). Error bila file tidak dikenal / saldonya tidak cocok.
async function bacaFileBank(file) {
  const buf = await file.arrayBuffer();
  const awal = new Uint8Array(buf.slice(0, 5));
  if (String.fromCharCode(...awal) === '%PDF-') {
    const lib = await muatPdfJs();
    const doc = await lib.getDocument({ data: new Uint8Array(buf), disableFontFace: true, isEvalSupported: false }).promise;
    try {
      const halaman = [];
      for (let p = 1; p <= doc.numPages; p++) {
        const tc = await (await doc.getPage(p)).getTextContent();
        halaman.push(tc.items.filter((it) => it.str !== undefined).map((it) => ({ str: it.str, x: +it.transform[4].toFixed(2), y: +it.transform[5].toFixed(2) })));
      }
      const h = MbBank.bacaBTN(halaman);
      if (h) return h;
    } finally { doc.destroy(); }
    throw new Error('PDF ini bukan e-statement BTN (kolom "Debit (IDR)" tidak ditemukan).');
  }
  const wb = XLSX.read(buf, { type: 'array' });
  for (const nama of wb.SheetNames) {
    const ws = wb.Sheets[nama];
    if (!ws || !ws['!ref']) continue;
    const h = MbBank.bacaBCA(XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null }), nama);
    if (h) return h;
  }
  throw new Error('File ini bukan mutasi rekening BCA (kolom Tanggal, Keterangan, Mutasi, Saldo tidak ditemukan). BTN: pakai e-statement PDF.');
}

// Penjualan (omzet) per toko: Houseware, Special, Total, % dari total semua toko; hari / periode bisa dipilih
// Penerimaan Barang: rincian per barang (Excel) & ringkasan per surat jalan (layar), tanggal = tanggal terima di Trizone
const STATUS_TERIMA = [['sah', 'Tidak dibatalkan'], ['batal', 'Dibatalkan'], ['semua', 'Semua status']];
const BATAS_LAYAR_TERIMA = 500;
function kartuPenerimaan(kartu) {
  const f = S.laporanTerima || (S.laporanTerima = { toko: S.toko.length === 1 ? S.toko[0].kode : '', status: 'sah', kategori: '',
    dari: `${hariIni().slice(0, 8)}01`, sampai: hariIni() });
  kartu.innerHTML = `<div class="card-head"><div><h2>Penerimaan Barang</h2>
      <div class="muted small">Barang yang diterima toko (menu Penerimaan di Trizone) menurut <b>tanggal terima</b>. Lihat = ringkasan per surat jalan;
      Unduh Excel = rincian per barang (Biji & Coly) dan ringkasan per surat jalan. Penerimaan yang dibatalkan di toko (PIN) tidak dihitung, kecuali dipilih.</div></div></div>
    <div class="row" style="flex-wrap:wrap">${pilihToko('ptToko', f.toko)}
      <select id="ptStatus" aria-label="Status">${STATUS_TERIMA.map(([v, l]) => `<option value="${v}" ${v === f.status ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <select id="ptKategori" aria-label="Kategori"><option value="">Semua kategori</option></select>
      <label class="row small" style="gap:6px">Dari<input type="date" id="ptDari" value="${esc(f.dari)}"></label>
      <label class="row small" style="gap:6px">Sampai<input type="date" id="ptSampai" value="${esc(f.sampai)}"></label>
      <button class="btn sm" id="ptLihat">Lihat</button><button class="btn sm primary" id="ptUnduh">Unduh Excel</button></div>
    <div id="ptIsi" style="margin-top:12px"></div>`;
  rpc('pilihan_filter_stok', { p_kode_toko: null }).then((p) => {
    const ada = new Map(p.kategori.map((k) => [String(k).toUpperCase(), k]));
    if (f.kategori && !ada.has(f.kategori.toUpperCase())) f.kategori = '';
    $('#ptKategori', kartu).innerHTML = `<option value="">Semua kategori</option>${[...ada.values()].map((k) =>
      `<option value="${esc(k)}" ${k.toUpperCase() === f.kategori.toUpperCase() ? 'selected' : ''}>${esc(k)}</option>`).join('')}`;
  }).catch(() => {});
  const isi = $('#ptIsi', kartu);
  const labelStatus = () => (STATUS_TERIMA.find(([v]) => v === f.status) || STATUS_TERIMA[0])[1];
  const keterangan = () => [f.toko ? `${f.toko} · ${namaToko(f.toko)}` : 'Semua toko', f.kategori || 'Semua kategori', labelStatus(),
    f.dari === f.sampai ? fmtTgl(f.dari) : `${fmtTgl(f.dari)} s/d ${fmtTgl(f.sampai)}`].join(' · ');

  async function ambil() {
    Object.assign(f, { toko: $('#ptToko', kartu).value, status: $('#ptStatus', kartu).value, kategori: $('#ptKategori', kartu).value,
      dari: $('#ptDari', kartu).value, sampai: $('#ptSampai', kartu).value });
    if (!f.dari || !f.sampai || f.sampai < f.dari) throw new Error('Periode tidak valid: tanggal Dari harus sebelum atau sama dengan Sampai.');
    const r = await rpc('laporan_penerimaan', { p_dari: f.dari, p_sampai: f.sampai, p_kode_toko: f.toko || null, p_status: f.status, p_kategori: f.kategori || null });
    const baris = r.baris.map((b) => ({ ...b, qty: Number(b.qty), isi: Number(b.isi) || 1 }));
    const sj = new Map();
    for (const b of baris) {
      const k = `${b.kode_toko}|${b.no_sj}`;
      if (!sj.has(k)) sj.set(k, { tanggal: b.tanggal, diterima_at: b.diterima_at, kode_toko: b.kode_toko, no_sj: b.no_sj, supplier: b.supplier,
        catatan: b.catatan, dibatalkan_at: b.dibatalkan_at, alasan_batal: b.alasan_batal, barang: 0, qty: 0 });
      const d = sj.get(k);
      d.barang += 1;
      d.qty += b.qty;
    }
    return { baris, sj: [...sj.values()] };
  }
  const statusTeks = (r) => (r.dibatalkan_at ? `Dibatalkan${r.alasan_batal ? ` (${r.alasan_batal})` : ''}` : '');

  $('#ptLihat', kartu).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    isi.innerHTML = '<div class="kosong">Memuat…</div>';
    const r = await ambil();
    const total = r.sj.reduce((a, x) => a + x.qty, 0);
    const tampil = r.sj.slice(0, BATAS_LAYAR_TERIMA);
    isi.innerHTML = `<div class="muted small" id="ptRingkas" style="margin-bottom:8px">${esc(keterangan())} · ${num(r.sj.length)} surat jalan ·
        ${num(r.baris.length)} baris barang · ${num(total)} Biji${r.sj.length > tampil.length ? ` · layar menampilkan ${num(tampil.length)} pertama, semua ada di Excel` : ''}</div>
      ${tabel([{ k: 'diterima_at', judul: 'Tanggal terima', fmt: (v, x) => (x.no_sj ? esc(fmtWaktu(v)) : '') },
        { k: 'kode_toko', judul: 'Toko', fmt: (v) => (v ? `<b>${esc(v)}</b> <span class="muted">${esc(namaToko(v))}</span>` : '') },
        { k: 'no_sj', judul: 'No. surat jalan', fmt: (v, x) => (v ? `<span class="mono"${x.dibatalkan_at ? ' style="text-decoration:line-through"' : ''}>${esc(v)}</span>` : '<b>Total</b>') },
        { k: 'supplier', judul: 'Supplier' },
        { k: 'barang', judul: 'Barang', num: true, fmt: (v) => num(v) },
        { k: 'qty', judul: 'Qty (Biji)', num: true, fmt: (v, x) => (x.no_sj ? num(v) : `<b>${num(v)}</b>`) },
        { k: 'dibatalkan_at', judul: 'Status', fmt: (v, x) => (v ? `<span class="pill bad">Dibatalkan</span> <span class="muted small">${esc(x.alasan_batal || '')}</span>` : '') }],
      [...tampil, ...(tampil.length ? [{ barang: r.baris.length, qty: total }] : [])], { kosong: 'Tidak ada penerimaan barang pada periode ini.' })}`;
  }));

  $('#ptUnduh', kartu).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    const r = await ambil();
    if (!r.baris.length) { toast('Tidak ada penerimaan barang pada periode ini.', 'bad'); return; }
    let X = XLSX;
    try { X = await muatXlsxGaya(); } catch (_) { /* tanpa gaya: isi tetap lengkap */ }
    const lembar = (judul, kolom, isiBaris, lebar) => {
      const total = kolom.map(([k], i) => (i === 0 ? 'Total' : ['qty'].includes(k) ? isiBaris.reduce((a, x) => a + x.qty, 0)
        : k === 'barang' ? isiBaris.reduce((a, x) => a + x.barang, 0) : ''));
      const aoa = [[judul], ['Filter', keterangan()], [], kolom.map(([, j]) => j), ...isiBaris.map((x) => kolom.map(([k, , fn]) => (fn ? fn(x) : x[k] ?? ''))), total];
      const ws = X.utils.aoa_to_sheet(aoa);
      const awal = 3;
      const akhir = awal + isiBaris.length + 1;
      for (let rr = awal + 1; rr <= akhir; rr++) {
        kolom.forEach(([k], c) => { const a = X.utils.encode_cell({ r: rr, c }); if (ws[a] && ['qty', 'barang', 'isi'].includes(k)) ws[a].z = '#,##0'; });
      }
      if (X !== XLSX) {
        ws.A1.s = { font: { bold: true } };
        kolom.forEach((_, c) => {
          for (const rr of [awal, akhir]) { const a = X.utils.encode_cell({ r: rr, c }); if (ws[a]) ws[a].s = { font: { bold: true }, ...(ws[a].z ? { numFmt: ws[a].z } : {}) }; }
        });
      }
      ws['!cols'] = lebar.map((wch) => ({ wch }));
      return ws;
    };
    const rincian = lembar('Laporan Penerimaan Barang — Rincian', [
      ['tanggal', 'Tanggal Terima', (x) => fmtTgl(x.tanggal)], ['kode_toko', 'Toko', (x) => `${x.kode_toko} · ${namaToko(x.kode_toko)}`], ['no_sj', 'No. Surat Jalan'],
      ['supplier', 'Supplier'], ['sku', 'Kode Item'], ['nama', 'Nama Item'], ['kategori', 'Kategori'], ['qty', 'Qty (Biji)'],
      ['satuan_masuk', 'Satuan Masuk'], ['isi', 'Isi'], ['coly', 'Qty (Coly)', (x) => MbOpnameKantor.teksColy(x.qty, x.isi)],
      ['zona', 'Gudang', (x) => ZONA_TOKO[x.zona] || x.zona || ''], ['status', 'Status', statusTeks], ['catatan', 'Catatan']],
    r.baris, [13, 18, 20, 22, 14, 40, 12, 10, 12, 6, 16, 14, 16, 26]);
    const perSj = lembar('Laporan Penerimaan Barang — Per Surat Jalan', [
      ['tanggal', 'Tanggal Terima', (x) => fmtTgl(x.tanggal)], ['kode_toko', 'Toko', (x) => `${x.kode_toko} · ${namaToko(x.kode_toko)}`], ['no_sj', 'No. Surat Jalan'],
      ['supplier', 'Supplier'], ['barang', 'Jumlah Barang'], ['qty', 'Qty (Biji)'], ['status', 'Status', statusTeks], ['catatan', 'Catatan']],
    r.sj, [13, 18, 20, 22, 13, 11, 16, 26]);
    const wb = X.utils.book_new();
    X.utils.book_append_sheet(wb, rincian, 'Rincian');
    X.utils.book_append_sheet(wb, perSj, 'Per Surat Jalan');
    X.writeFile(wb, `Penerimaan_Barang_${f.toko || 'Semua'}_${f.dari}_${f.sampai}.xlsx`);
  }));
}

// Retur Barang (toko → supplier): per dokumen di layar, Excel rincian per barang + per dokumen
const PILIH_KIRIM_RETUR = [['', 'Semua status kirim'], ['toko', 'Masih di toko'], ['dikirim', 'Sudah dikirim']];
function kartuRetur(kartu) {
  const f = S.laporanRetur || (S.laporanRetur = { toko: S.toko.length === 1 ? S.toko[0].kode : '', status: 'sah', kirim: '', kategori: '',
    dari: `${hariIni().slice(0, 8)}01`, sampai: hariIni() });
  kartu.innerHTML = `<div class="card-head"><div><h2>Retur Barang</h2>
      <div class="muted small">Barang yang diretur toko ke supplier (menu Retur Barang di Trizone, dokumen RB-…) menurut tanggal dokumen, dengan supplier,
      nomor tag karung, dan status kirim (centang "Sudah dikirim" di toko). Lihat = per dokumen; Unduh Excel = rincian per barang (Biji &amp; Coly) dan per dokumen.</div></div></div>
    <div class="row" style="flex-wrap:wrap">${pilihToko('rbToko', f.toko)}
      <select id="rbStatus" aria-label="Status">${STATUS_TERIMA.map(([v, l]) => `<option value="${v}" ${v === f.status ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <select id="rbKirim" aria-label="Status kirim">${PILIH_KIRIM_RETUR.map(([v, l]) => `<option value="${v}" ${v === f.kirim ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <select id="rbKategori" aria-label="Kategori"><option value="">Semua kategori</option></select>
      <label class="row small" style="gap:6px">Dari<input type="date" id="rbDari" value="${esc(f.dari)}"></label>
      <label class="row small" style="gap:6px">Sampai<input type="date" id="rbSampai" value="${esc(f.sampai)}"></label>
      <button class="btn sm" id="rbLihat">Lihat</button><button class="btn sm primary" id="rbUnduh">Unduh Excel</button></div>
    <div id="rbIsi" style="margin-top:12px"></div>`;
  rpc('pilihan_filter_stok', { p_kode_toko: null }).then((p) => {
    const ada = new Map(p.kategori.map((k) => [String(k).toUpperCase(), k]));
    if (f.kategori && !ada.has(f.kategori.toUpperCase())) f.kategori = '';
    $('#rbKategori', kartu).innerHTML = `<option value="">Semua kategori</option>${[...ada.values()].map((k) =>
      `<option value="${esc(k)}" ${k.toUpperCase() === f.kategori.toUpperCase() ? 'selected' : ''}>${esc(k)}</option>`).join('')}`;
  }).catch(() => {});
  const isi = $('#rbIsi', kartu);
  const keterangan = () => [f.toko ? `${f.toko} · ${namaToko(f.toko)}` : 'Semua toko', f.kategori || 'Semua kategori',
    (STATUS_TERIMA.find(([v]) => v === f.status) || STATUS_TERIMA[0])[1], (PILIH_KIRIM_RETUR.find(([v]) => v === f.kirim) || PILIH_KIRIM_RETUR[0])[1],
    f.dari === f.sampai ? fmtTgl(f.dari) : `${fmtTgl(f.dari)} s/d ${fmtTgl(f.sampai)}`].join(' · ');
  const teksKirim = (x) => (x.dikirim_at ? `Dikirim ${fmtWaktu(x.dikirim_at)}${x.dikirim_oleh ? ` (${x.dikirim_oleh})` : ''}` : 'Masih di toko');
  const teksBatal = (x) => (x.dibatalkan_at ? `Dibatalkan${x.alasan_batal ? ` (${x.alasan_batal})` : ''}` : '');

  async function ambil() {
    Object.assign(f, { toko: $('#rbToko', kartu).value, status: $('#rbStatus', kartu).value, kirim: $('#rbKirim', kartu).value,
      kategori: $('#rbKategori', kartu).value, dari: $('#rbDari', kartu).value, sampai: $('#rbSampai', kartu).value });
    if (!f.dari || !f.sampai || f.sampai < f.dari) throw new Error('Periode tidak valid: tanggal Dari harus sebelum atau sama dengan Sampai.');
    const r = await rpc('laporan_retur', { p_dari: f.dari, p_sampai: f.sampai, p_kode_toko: f.toko || null, p_status: f.status, p_kategori: f.kategori || null });
    const baris = r.baris.map((b) => ({ ...b, qty: Number(b.qty), isi: Number(b.isi) || 1 }))
      .filter((b) => (f.kirim === 'toko' ? !b.dikirim_at : f.kirim === 'dikirim' ? b.dikirim_at : true));
    const dok = new Map();
    for (const b of baris) {
      const k = `${b.kode_toko}|${b.no_dok}`;
      if (!dok.has(k)) dok.set(k, { ...b, barang: 0, qty: 0 });
      dok.get(k).barang += 1;
      dok.get(k).qty += b.qty;
    }
    return { baris, dok: [...dok.values()] };
  }

  $('#rbLihat', kartu).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    isi.innerHTML = '<div class="kosong">Memuat…</div>';
    const r = await ambil();
    const total = r.dok.reduce((a, x) => a + x.qty, 0);
    const tampil = r.dok.slice(0, BATAS_LAYAR_TERIMA);
    isi.innerHTML = `<div class="muted small" id="rbRingkas" style="margin-bottom:8px">${esc(keterangan())} · ${num(r.dok.length)} dokumen ·
        ${num(r.baris.length)} baris barang · ${num(total)} Biji${r.dok.length > tampil.length ? ` · layar menampilkan ${num(tampil.length)} pertama, semua ada di Excel` : ''}</div>
      ${tabel([{ k: 'waktu', judul: 'Tanggal', fmt: (v, x) => (x.no_dok ? esc(fmtWaktu(v)) : '') },
        { k: 'kode_toko', judul: 'Toko', fmt: (v) => (v ? `<b>${esc(v)}</b> <span class="muted">${esc(namaToko(v))}</span>` : '') },
        { k: 'no_dok', judul: 'No. dokumen', fmt: (v, x) => (v ? `<span class="mono"${x.dibatalkan_at ? ' style="text-decoration:line-through"' : ''}>${esc(v)}</span>` : '<b>Total</b>') },
        { k: 'supplier', judul: 'Supplier', fmt: (v) => esc(v || '') }, { k: 'tag', judul: 'Tag karung', fmt: (v) => esc(v || '') },
        { k: 'barang', judul: 'Barang', num: true, fmt: (v) => num(v) },
        { k: 'qty', judul: 'Qty (Biji)', num: true, fmt: (v, x) => (x.no_dok ? num(v) : `<b>${num(v)}</b>`) },
        { k: 'dikirim_at', judul: 'Status', fmt: (v, x) => (!x.no_dok ? '' : x.dibatalkan_at
          ? `<span class="pill bad">Dibatalkan</span> <span class="muted small">${esc(x.alasan_batal || '')}</span>`
          : v ? `<span class="pill ok">Dikirim</span> <span class="muted small">${esc(fmtWaktu(v))}${x.dikirim_oleh ? ` · ${esc(x.dikirim_oleh)}` : ''}</span>` : '<span class="pill warn">Masih di toko</span>') }],
      [...tampil, ...(tampil.length ? [{ barang: r.baris.length, qty: total }] : [])], { kosong: 'Tidak ada retur barang pada periode ini.' })}`;
  }));

  $('#rbUnduh', kartu).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    const r = await ambil();
    if (!r.baris.length) { toast('Tidak ada retur barang pada periode ini.', 'bad'); return; }
    let X = XLSX;
    try { X = await muatXlsxGaya(); } catch (_) { /* tanpa gaya: isi tetap lengkap */ }
    const lembar = (judul, kolom, isiBaris, lebar) => {
      const total = kolom.map(([k], i) => (i === 0 ? 'Total' : k === 'qty' ? isiBaris.reduce((a, x) => a + x.qty, 0)
        : k === 'barang' ? isiBaris.reduce((a, x) => a + x.barang, 0) : ''));
      const aoa = [[judul], ['Filter', keterangan()], [], kolom.map(([, j]) => j), ...isiBaris.map((x) => kolom.map(([k, , fn]) => (fn ? fn(x) : x[k] ?? ''))), total];
      const ws = X.utils.aoa_to_sheet(aoa);
      const akhir = 3 + isiBaris.length + 1;
      for (let rr = 4; rr <= akhir; rr++) {
        kolom.forEach(([k], c) => { const a = X.utils.encode_cell({ r: rr, c }); if (ws[a] && ['qty', 'barang', 'isi'].includes(k)) ws[a].z = '#,##0'; });
      }
      if (X !== XLSX) {
        ws.A1.s = { font: { bold: true } };
        kolom.forEach((_, c) => {
          for (const rr of [3, akhir]) { const a = X.utils.encode_cell({ r: rr, c }); if (ws[a]) ws[a].s = { font: { bold: true }, ...(ws[a].z ? { numFmt: ws[a].z } : {}) }; }
        });
      }
      ws['!cols'] = lebar.map((wch) => ({ wch }));
      return ws;
    };
    const toko = (x) => `${x.kode_toko} · ${namaToko(x.kode_toko)}`;
    const rincian = lembar('Laporan Retur Barang — Rincian', [
      ['tanggal', 'Tanggal', (x) => fmtTgl(x.tanggal)], ['kode_toko', 'Toko', toko], ['no_dok', 'No. Dokumen'], ['supplier', 'Supplier'], ['tag', 'Tag Karung'],
      ['sku', 'Kode Item'], ['nama', 'Nama Item'], ['kategori', 'Kategori'], ['qty', 'Qty (Biji)'], ['satuan_masuk', 'Satuan Masuk'], ['isi', 'Isi'],
      ['coly', 'Qty (Coly)', (x) => MbOpnameKantor.teksColy(x.qty, x.isi)], ['dari', 'Dari Gudang', (x) => ZONA_TOKO[x.dari] || x.dari || ''],
      ['alasan', 'Alasan'], ['kirim', 'Status Kirim', teksKirim], ['batal', 'Status', teksBatal]],
    r.baris, [12, 18, 20, 22, 14, 14, 40, 12, 10, 12, 6, 16, 14, 24, 26, 20]);
    const perDok = lembar('Laporan Retur Barang — Per Dokumen', [
      ['tanggal', 'Tanggal', (x) => fmtTgl(x.tanggal)], ['kode_toko', 'Toko', toko], ['no_dok', 'No. Dokumen'], ['supplier', 'Supplier'], ['tag', 'Tag Karung'],
      ['barang', 'Jumlah Barang'], ['qty', 'Qty (Biji)'], ['alasan', 'Alasan'], ['kirim', 'Status Kirim', teksKirim], ['batal', 'Status', teksBatal]],
    r.dok, [12, 18, 20, 22, 14, 13, 11, 24, 26, 20]);
    const wb = X.utils.book_new();
    X.utils.book_append_sheet(wb, rincian, 'Rincian');
    X.utils.book_append_sheet(wb, perDok, 'Per Dokumen');
    X.writeFile(wb, `Retur_Barang_${f.toko || 'Semua'}_${f.dari}_${f.sampai}.xlsx`);
  }));
}

// Stok: stok terbaru (atau update terakhir suatu hari, satu toko) per barang & zona, tanpa harga
const ZONA_STOK = [['display', 'Display', 'floor'], ['gudang', 'Gudang Utama', 'warehouse'], ['bs', 'Gudang BS', 'damaged'], ['shopee', 'Gudang Shopee', 'shopee']];
function kartuStok(kartu) {
  const f = S.laporanStok || (S.laporanStok = { toko: S.toko.length === 1 ? S.toko[0].kode : '', waktu: '', zona: '', kategori: '', ada: true });
  kartu.innerHTML = `<div class="card-head"><div><h2>Stok</h2>
      <div class="muted small">Stok tiap barang per gudang (Biji, dan Coly untuk barang bersatuan Coly) dari kiriman toko. Pilih satu toko untuk melihat stok
      <b>update terakhir hari sebelumnya</b> (riwayat 7 hari). Semua toko = stok terbaru tiap toko; Excel berisi ringkasan semua toko dan rincian per toko.</div></div></div>
    <div class="row" style="flex-wrap:wrap">${pilihToko('skToko', f.toko)}
      <select id="skWaktu" aria-label="Stok per"><option value="">Stok terbaru</option></select>
      <select id="skZona" aria-label="Gudang">${GUDANG_LAPORAN.map(([v, l]) => `<option value="${v}" ${v === f.zona ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <select id="skKategori" aria-label="Kategori"><option value="">Semua kategori</option></select>
      <label class="row small" style="gap:6px"><input type="checkbox" id="skAda" ${f.ada ? 'checked' : ''}>Hanya yang ada stok</label>
      <button class="btn sm" id="skLihat">Lihat</button><button class="btn sm primary" id="skUnduh">Unduh Excel</button></div>
    <div id="skIsi" style="margin-top:12px"></div>`;
  const isi = $('#skIsi', kartu);
  rpc('pilihan_filter_stok', { p_kode_toko: null }).then((p) => {
    const ada = new Map(p.kategori.map((k) => [String(k).toUpperCase(), k]));
    if (f.kategori && !ada.has(f.kategori.toUpperCase())) f.kategori = '';
    $('#skKategori', kartu).innerHTML = `<option value="">Semua kategori</option>${[...ada.values()].map((k) =>
      `<option value="${esc(k)}" ${k.toUpperCase() === f.kategori.toUpperCase() ? 'selected' : ''}>${esc(k)}</option>`).join('')}`;
  }).catch(() => {});
  async function muatWaktu() {
    const sel = $('#skWaktu', kartu);
    sel.disabled = !f.toko;
    if (!f.toko) { sel.innerHTML = '<option value="">Stok terbaru tiap toko</option>'; f.waktu = ''; return; }
    const kode = f.toko;
    const opsi = await pilihanStokPer(kode).catch(() => [['', 'Stok terbaru']]);
    if (kode !== f.toko || !sel.isConnected) return;
    sel.innerHTML = opsi.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
    if (!opsi.some(([v]) => v === f.waktu)) f.waktu = '';
    sel.value = f.waktu;
  }
  $('#skToko', kartu).addEventListener('change', (e) => { f.toko = e.target.value; f.waktu = ''; muatWaktu(); });
  muatWaktu();

  const zonaDipilih = () => (f.zona ? ZONA_STOK.filter(([, , z]) => z === f.zona) : ZONA_STOK);
  const labelZona = () => (GUDANG_LAPORAN.find(([v]) => v === f.zona) || GUDANG_LAPORAN[0])[1];
  // Satu toko → { kode, per, baris: [{ sku, nama, kategori, isi, display, gudang, bs, shopee, total }] } sesuai filter
  async function ambilToko(kode, waktu) {
    const r = await rpc('stok_toko_per', { p_kode_toko: kode, p_waktu: waktu || null });
    const zona = zonaDipilih();
    const baris = (r.baris || []).map((b) => {
      const x = { ...b, isi: Number(b.isi) || 1 };
      for (const [k] of ZONA_STOK) x[k] = Number(b[k]) || 0;
      x.total = zona.reduce((a, [k]) => a + x[k], 0);
      return x;
    }).filter((b) => (!f.kategori || String(b.kategori || '').toUpperCase() === f.kategori.toUpperCase()) && (!f.ada || b.total !== 0));
    return { kode, per: r.per_waktu, baris };
  }
  function baca() {
    Object.assign(f, { toko: $('#skToko', kartu).value, waktu: f.toko ? $('#skWaktu', kartu).value : '', zona: $('#skZona', kartu).value,
      kategori: $('#skKategori', kartu).value, ada: $('#skAda', kartu).checked });
  }
  const tokoDipilih = () => (f.toko ? [f.toko] : S.toko.filter((t) => t.aktif).map((t) => t.kode));
  const kolomAngka = () => [...zonaDipilih().map(([k, l]) => [k, l]), ['total', 'Total (Biji)']];
  const jumlah = (baris) => Object.fromEntries(kolomAngka().map(([k]) => [k, baris.reduce((a, b) => a + b[k], 0)]));
  const keterangan = (per) => [labelZona(), f.kategori || 'Semua kategori', f.ada ? 'hanya yang ada stok' : 'termasuk stok 0',
    per ? `stok per ${fmtWaktu(per)}` : 'belum ada data stok'].join(' · ');

  $('#skLihat', kartu).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    baca();
    isi.innerHTML = '<div class="kosong">Memuat…</div>';
    if (f.toko) {
      const r = await ambilToko(f.toko, f.waktu);
      const t = jumlah(r.baris);
      const tampil = r.baris.slice(0, BATAS_LAYAR_TERIMA);
      isi.innerHTML = `<div class="muted small" id="skRingkas" style="margin-bottom:8px">${esc(f.toko)} · ${esc(namaToko(f.toko))} · ${esc(keterangan(r.per))} ·
          ${num(r.baris.length)} barang${r.baris.length > tampil.length ? ` · layar menampilkan ${num(tampil.length)} pertama, semua ada di Excel` : ''}</div>
        ${tabel([{ k: 'sku', judul: 'Kode Item', fmt: (v) => `<span class="mono">${esc(v || '')}</span>` }, { k: 'nama', judul: 'Nama Item', fmt: (v, b) => (b.sku ? esc(v || '') : '<b>Total</b>') },
          { k: 'kategori', judul: 'Kategori', fmt: (v) => esc(v || '') },
          ...kolomAngka().map(([k, judul]) => ({ k, judul, num: true, fmt: (v, b) => (b.sku && k !== 'total' ? num(v) : `<b>${num(v)}</b>`) })),
          { k: 'coly', judul: 'Total (Coly)', fmt: (v, b) => (b.sku ? esc(MbOpnameKantor.teksColy(b.total, b.isi)) : '') }],
        [...tampil, ...(tampil.length ? [{ ...t }] : [])], { kosong: r.per ? 'Tidak ada barang yang cocok dengan filter.' : 'Belum ada data stok dari toko ini.' })}`;
      return;
    }
    const semua = await Promise.all(tokoDipilih().map((k) => ambilToko(k, null)));
    const rows = semua.map((r) => ({ kode_toko: r.kode, barang: r.baris.length, per: r.per, ...jumlah(r.baris) }));
    const tot = { barang: rows.reduce((a, r) => a + r.barang, 0), ...Object.fromEntries(kolomAngka().map(([k]) => [k, rows.reduce((a, r) => a + r[k], 0)])) };
    isi.innerHTML = `<div class="muted small" id="skRingkas" style="margin-bottom:8px">Semua toko · ${esc(keterangan(null).replace(/ · belum ada data stok$/, ''))} · stok terbaru tiap toko</div>
      ${tabel([{ k: 'kode_toko', judul: 'Toko', fmt: (v) => (v ? `<b>${esc(v)}</b> <span class="muted">${esc(namaToko(v))}</span>` : '<b>Total</b>') },
        { k: 'barang', judul: 'Barang', num: true, fmt: (v) => num(v) },
        ...kolomAngka().map(([k, judul]) => ({ k, judul, num: true, fmt: (v, r) => (r.kode_toko && k !== 'total' ? num(v) : `<b>${num(v)}</b>`) })),
        { k: 'per', judul: 'Stok per', fmt: (v, r) => (r.kode_toko ? esc(v ? fmtWaktu(v) : 'belum ada data') : '') }],
      [...rows, tot])}`;
  }));

  $('#skUnduh', kartu).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    baca();
    const semua = await Promise.all(tokoDipilih().map((k) => ambilToko(k, f.toko ? f.waktu : null)));
    if (!semua.some((r) => r.baris.length)) { toast('Tidak ada data stok yang cocok dengan filter.', 'bad'); return; }
    let X = XLSX;
    try { X = await muatXlsxGaya(); } catch (_) { /* tanpa gaya: isi tetap lengkap */ }
    const gaya = (ws, barisJudul, barisTotal, nKolom, kolomAngkaMulai) => {
      for (let rr = barisJudul + 1; rr <= barisTotal; rr++) {
        for (let c = kolomAngkaMulai; c < nKolom; c++) { const a = X.utils.encode_cell({ r: rr, c }); if (ws[a] && typeof ws[a].v === 'number') ws[a].z = '#,##0'; }
      }
      if (X === XLSX) return;
      ws.A1.s = { font: { bold: true } };
      for (let c = 0; c < nKolom; c++) {
        for (const rr of [barisJudul, barisTotal]) { const a = X.utils.encode_cell({ r: rr, c }); if (ws[a]) ws[a].s = { font: { bold: true }, ...(ws[a].z ? { numFmt: ws[a].z } : {}) }; }
      }
    };
    const wb = X.utils.book_new();
    const ada = semua.filter((r) => r.baris.length);
    if (!f.toko) {
      // Ringkasan: total per barang per toko
      const tokoAda = ada.map((r) => r.kode);
      const per = new Map();
      for (const r of ada) for (const b of r.baris) {
        if (!per.has(b.sku)) per.set(b.sku, { sku: b.sku, nama: b.nama, kategori: b.kategori, toko: {} });
        per.get(b.sku).toko[r.kode] = b.total;
      }
      const daftar = [...per.values()].sort((a, b) => String(a.nama || '').localeCompare(String(b.nama || ''), 'id'));
      const isiBaris = daftar.map((x) => [x.sku, x.nama || '', x.kategori || '', ...tokoAda.map((k) => x.toko[k] || 0), tokoAda.reduce((a, k) => a + (x.toko[k] || 0), 0)]);
      const total = ['Total', '', '', ...tokoAda.map((k, i) => isiBaris.reduce((a, r) => a + r[3 + i], 0)), isiBaris.reduce((a, r) => a + r[r.length - 1], 0)];
      const aoa = [['Laporan Stok — Semua Toko'], ['Filter', `${keterangan(null).replace(/ · belum ada data stok$/, '')} · stok terbaru tiap toko`], [],
        ['Kode Item', 'Nama Item', 'Kategori', ...tokoAda.map((k) => namaToko(k)), 'Total (Biji)'], ...isiBaris, total];
      const ws = X.utils.aoa_to_sheet(aoa);
      gaya(ws, 3, aoa.length - 1, 4 + tokoAda.length, 3);
      ws['!cols'] = [{ wch: 14 }, { wch: 40 }, { wch: 12 }, ...tokoAda.map(() => ({ wch: 11 })), { wch: 12 }];
      X.utils.book_append_sheet(wb, ws, 'Semua Toko');
    }
    for (const r of ada) {
      const ka = kolomAngka();
      const t = jumlah(r.baris);
      const aoa = [[`Laporan Stok — ${r.kode} · ${namaToko(r.kode)}`], ['Filter', keterangan(r.per)], [],
        ['Kode Item', 'Nama Item', 'Kategori', 'Merk', ...ka.map(([, j]) => j), 'Satuan Masuk', 'Isi', 'Total (Coly)'],
        ...r.baris.map((b) => [b.sku, b.nama || '', b.kategori || '', b.merk || '', ...ka.map(([k]) => b[k]), b.satuan_masuk || '', b.isi, MbOpnameKantor.teksColy(b.total, b.isi)]),
        ['Total', '', '', '', ...ka.map(([k]) => t[k]), '', '', '']];
      const ws = X.utils.aoa_to_sheet(aoa);
      gaya(ws, 3, aoa.length - 1, 4 + ka.length, 4);
      ws['!cols'] = [{ wch: 14 }, { wch: 40 }, { wch: 12 }, { wch: 14 }, ...ka.map(() => ({ wch: 12 })), { wch: 12 }, { wch: 6 }, { wch: 16 }];
      X.utils.book_append_sheet(wb, ws, r.kode);
    }
    const tgl = f.toko && f.waktu ? MbOpnameKantor.teksWib(f.waktu).slice(0, 10) : hariIni();
    X.writeFile(wb, `Stok_${f.toko || 'Semua'}_${tgl}.xlsx`);
  }));
}

function kartuOmzetToko(kartu) {
  const f = S.laporanOmzet || (S.laporanOmzet = { dari: hariIni(), sampai: hariIni() });
  kartu.innerHTML = `<div class="card-head"><div><h2>Penjualan</h2>
      <div class="muted small">Omzet tiap toko per kategori (Houseware, Special) dan totalnya, sudah dikurangi pembatalan nota. <b>%</b> = bagian toko dari total semua toko.
      Untuk satu hari, isi Dari dan Sampai dengan tanggal yang sama.</div></div></div>
    <div class="row" style="flex-wrap:wrap">
      <label class="row small" style="gap:6px">Dari<input type="date" id="loDari" value="${esc(f.dari)}"></label>
      <label class="row small" style="gap:6px">Sampai<input type="date" id="loSampai" value="${esc(f.sampai)}"></label>
      <button class="btn sm" id="loLihat">Lihat</button><button class="btn sm primary" id="loUnduh">Unduh Excel</button></div>
    <div id="loIsi" style="margin-top:12px"></div>`;
  const isi = $('#loIsi', kartu);
  $('#loDari', kartu).addEventListener('change', (e) => { if (e.target.value && $('#loSampai', kartu).value < e.target.value) $('#loSampai', kartu).value = e.target.value; });
  const periodeTeks = () => (f.dari === f.sampai ? fmtTgl(f.dari) : `${fmtTgl(f.dari)} s/d ${fmtTgl(f.sampai)}`);

  async function ambil() {
    Object.assign(f, { dari: $('#loDari', kartu).value, sampai: $('#loSampai', kartu).value });
    if (!f.dari || !f.sampai || f.sampai < f.dari) throw new Error('Periode tidak valid: tanggal Dari harus sebelum atau sama dengan Sampai.');
    const rk = await rpc('laporan_ringkasan', { p_dari: f.dari, p_sampai: f.sampai });
    const per = Object.fromEntries(rk.map((r) => [r.kode_toko, r]));
    // Semua toko aktif (urutan toko dari menu Toko), ditambah toko nonaktif yang masih punya penjualan di periode ini
    const toko = S.toko.filter((t) => t.aktif || per[t.kode]);
    const baris = toko.map((t) => {
      const r = per[t.kode] || {};
      return { kode: t.kode, toko: t.nama, houseware: Number(r.omzet_houseware || 0), special: Number(r.omzet_special || 0),
        lain: Number(r.omzet_lain || 0), total: Number(r.omzet || 0) };
    });
    const jumlah = { toko: 'Total', houseware: 0, special: 0, lain: 0, total: 0 };
    for (const b of baris) for (const k of ['houseware', 'special', 'lain', 'total']) jumlah[k] += b[k];
    for (const b of [...baris, jumlah]) b.persen = jumlah.total ? b.total / jumlah.total : 0;
    return { baris, jumlah, adaLain: baris.some((b) => b.lain !== 0) };
  }
  const kolom = (adaLain) => [['toko', 'TOKO'], ['houseware', 'Houseware'], ['special', 'Special'], ...(adaLain ? [['lain', 'Lainnya']] : []), ['total', 'Total'], ['persen', '%']];
  const persen = (v) => `${Math.round(v * 100)}%`;

  $('#loLihat', kartu).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    isi.innerHTML = '<div class="kosong">Memuat…</div>';
    const r = await ambil();
    isi.innerHTML = `<div class="muted small" id="loRingkas" style="margin-bottom:8px">${esc(periodeTeks())} · total ${esc(rp(r.jumlah.total))}</div>
      ${tabel(kolom(r.adaLain).map(([k, judul]) => ({ k, judul, num: k !== 'toko',
        fmt: k === 'toko' ? (v, b) => (b.kode ? esc(v) : `<b>${esc(v)}</b>`) : (v, b) => { const t = k === 'persen' ? persen(v) : num(v); return b.kode && k !== 'total' ? esc(t) : `<b>${esc(t)}</b>`; } })),
      [...r.baris, r.jumlah])}`;
  }));

  $('#loUnduh', kartu).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    const r = await ambil();
    const kol = kolom(r.adaLain);
    const aoa = [['Laporan Penjualan'], ['Periode', periodeTeks()], [], kol.map(([, j]) => j),
      ...[...r.baris, r.jumlah].map((b) => kol.map(([k]) => b[k]))];
    let X = XLSX;
    try { X = await muatXlsxGaya(); } catch (_) { /* tanpa gaya: angka & format tetap benar */ }
    const ws = X.utils.aoa_to_sheet(aoa);
    const awal = 3;
    const akhir = awal + r.baris.length + 1;
    for (let rr = awal + 1; rr <= akhir; rr++) {
      kol.forEach(([k], c) => { const a = X.utils.encode_cell({ r: rr, c }); if (ws[a] && k !== 'toko') ws[a].z = k === 'persen' ? '0%' : '#,##0'; });
    }
    if (X !== XLSX) {
      const garis = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
      ws.A1.s = { font: { bold: true } };
      for (let rr = awal; rr <= akhir; rr++) {
        kol.forEach(([k], c) => {
          const a = X.utils.encode_cell({ r: rr, c });
          if (!ws[a]) return;
          const tebal = rr === awal || rr === akhir || k === 'total';
          ws[a].s = { border: garis, font: { bold: tebal },
            alignment: { horizontal: rr === awal ? 'center' : k === 'toko' ? 'left' : 'right' },
            ...(ws[a].z ? { numFmt: ws[a].z } : {}) };
        });
      }
    }
    ws['!cols'] = kol.map(([k]) => ({ wch: k === 'toko' ? 16 : k === 'persen' ? 7 : 14 }));
    const wb = X.utils.book_new();
    X.utils.book_append_sheet(wb, ws, 'Penjualan');
    X.writeFile(wb, f.dari === f.sampai ? `Penjualan_${f.dari}.xlsx` : `Penjualan_${f.dari}_${f.sampai}.xlsx`);
  }));
}

function kartuPenjualanTokoItem(kartu) {
  const f = S.laporanPenjualan || (S.laporanPenjualan = { kategori: '', dari: `${hariIni().slice(0, 8)}01`, sampai: hariIni() });
  kartu.innerHTML = `<div class="card-head"><div><h2>Penjualan per Toko per Item</h2>
      <div class="muted small">Jumlah terjual tiap barang (Biji) di setiap toko dalam periode, diurutkan dari yang paling laku.
      <b>Terjual</b>: jual di kasir (dikurangi pembatalan nota) + terjual di Shopee, sama dengan kolom Penjualan di Mutasi Item.
      Angka <span class="stok-menipis">merah</span>: stok yang bisa dijual di toko itu sekarang (Display + Gudang Utama + Gudang Shopee, kiriman stok terakhir toko)
      kurang dari ${Object.entries(BATAS_STOK_MENIPIS).map(([k, n]) => `${n} (${k})`).join(' / ')}. Arahkan kursor ke angka untuk melihat stoknya.</div></div></div>
    <div class="row" style="flex-wrap:wrap">
      <select id="lpKategori" aria-label="Kategori"><option value="">Semua kategori</option></select>
      <label class="row small" style="gap:6px">Dari<input type="date" id="lpDari" value="${esc(f.dari)}"></label>
      <label class="row small" style="gap:6px">Sampai<input type="date" id="lpSampai" value="${esc(f.sampai)}"></label>
      <button class="btn sm" id="lpLihat">Lihat</button><button class="btn sm primary" id="lpUnduh">Unduh Excel</button></div>
    <div id="lpIsi" style="margin-top:12px"></div>`;
  rpc('pilihan_filter_stok', { p_kode_toko: null }).then((p) => {
    const ada = new Map(p.kategori.map((k) => [String(k).toUpperCase(), k]));
    if (f.kategori && !ada.has(f.kategori.toUpperCase())) f.kategori = '';
    $('#lpKategori', kartu).innerHTML = `<option value="">Semua kategori</option>${[...ada.values()].map((k) =>
      `<option value="${esc(k)}" ${k.toUpperCase() === f.kategori.toUpperCase() ? 'selected' : ''}>${esc(k)}</option>`).join('')}`;
  }).catch(() => {});
  const isi = $('#lpIsi', kartu);
  const labelKategori = () => f.kategori || 'Semua kategori';
  async function ambil() {
    Object.assign(f, { kategori: $('#lpKategori', kartu).value, dari: $('#lpDari', kartu).value, sampai: $('#lpSampai', kartu).value });
    if (!f.dari || !f.sampai || f.sampai < f.dari) throw new Error('Periode tidak valid: tanggal Dari harus sebelum atau sama dengan Sampai.');
    return rpc('laporan_penjualan_toko_item', { p_dari: f.dari, p_sampai: f.sampai, p_kategori: f.kategori || null });
  }
  const totalToko = (r) => Object.fromEntries(r.toko.map((t) => [t.kode, r.baris.reduce((a, b) => a + Number(b.toko[t.kode] || 0), 0)]));

  $('#lpLihat', kartu).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    isi.innerHTML = '<div class="kosong">Memuat…</div>';
    const r = await ambil();
    const tt = totalToko(r);
    const semua = r.baris.reduce((a, b) => a + Number(b.total), 0);
    const tampil = r.baris.slice(0, BATAS_LAYAR_PENJUALAN);
    isi.innerHTML = `<div class="muted small" id="lpRingkas" style="margin-bottom:8px">${esc(labelKategori())} · ${esc(fmtTgl(f.dari))} s/d ${esc(fmtTgl(f.sampai))} ·
        ${num(r.baris.length)} barang · ${num(semua)} terjual${r.baris.length > tampil.length ? ` · layar menampilkan ${num(tampil.length)} teratas, semua barang ada di Excel` : ''}</div>
      ${tabel([{ k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama Barang' },
        { k: 'total', judul: 'Total Terjual', num: true, fmt: (v) => `<b>${num(v)}</b>` },
        ...r.toko.map((t) => ({ k: t.kode, judul: t.nama, num: true, fmt: (v, b) => {
          const n = num(b.toko[t.kode] || 0);
          if (!b.stok || !t.stok_per) return n;
          return `<span class="${stokMenipis(b, t) ? 'stok-menipis' : ''}" title="Stok bisa dijual: ${esc(num(b.stok[t.kode] || 0))}">${n}</span>`;
        } }))],
      [...tampil, ...(tampil.length ? [{ sku: '', nama: 'Total', total: semua, toko: tt }] : [])], { kosong: 'Tidak ada penjualan pada periode ini.' })}`;
  }));

  $('#lpUnduh', kartu).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
    const r = await ambil();
    if (!r.baris.length) { toast('Tidak ada penjualan pada periode ini.', 'bad'); return; }
    const tt = totalToko(r);
    const n = r.toko.length;
    const aoa = [['Laporan Penjualan per Toko per Item'], ['Periode', `${fmtTgl(f.dari)} s/d ${fmtTgl(f.sampai)}`], ['Kategori', labelKategori()], [],
      ['SKU', 'Nama Barang', 'Total Terjual', 'Toko', ...Array(Math.max(n - 1, 0)).fill('')],
      ['', '', '', ...r.toko.map((t) => t.nama)],
      ...r.baris.map((b) => [b.sku, b.nama, Number(b.total), ...r.toko.map((t) => Number(b.toko[t.kode] || 0))]),
      ['Total', '', r.baris.reduce((a, b) => a + Number(b.total), 0), ...r.toko.map((t) => tt[t.kode])]];
    let X = XLSX;
    try { X = await muatXlsxGaya(); } catch (_) { toast('Excel diunduh tanpa warna merah (pustaka Excel berwarna gagal dimuat).', 'bad'); }
    const ws = X.utils.aoa_to_sheet(aoa);
    if (X !== XLSX) {
      const tebal = { font: { bold: true } };
      for (let c = 0; c < 3 + n; c++) for (const r of [4, 5]) { const a = X.utils.encode_cell({ r, c }); if (ws[a]) ws[a].s = { ...tebal, alignment: { horizontal: 'center', vertical: 'center' } }; }
      ws.A1.s = tebal;
      r.baris.forEach((b, i) => r.toko.forEach((t, j) => {
        if (stokMenipis(b, t)) ws[X.utils.encode_cell({ r: 6 + i, c: 3 + j })].s = { font: { color: { rgb: 'FF0000' } } };
      }));
      const akhir = 6 + r.baris.length;
      for (let c = 0; c < 3 + n; c++) { const a = X.utils.encode_cell({ r: akhir, c }); if (ws[a]) ws[a].s = tebal; }
    }
    ws['!merges'] = [{ s: { r: 4, c: 0 }, e: { r: 5, c: 0 } }, { s: { r: 4, c: 1 }, e: { r: 5, c: 1 } }, { s: { r: 4, c: 2 }, e: { r: 5, c: 2 } },
      ...(n > 1 ? [{ s: { r: 4, c: 3 }, e: { r: 4, c: 2 + n } }] : [])];
    ws['!cols'] = [{ wch: 14 }, { wch: 40 }, { wch: 12 }, ...r.toko.map(() => ({ wch: 11 }))];
    const wb = X.utils.book_new();
    X.utils.book_append_sheet(wb, ws, 'Penjualan per Toko');
    if (X !== XLSX) X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([['Keterangan'],
      ['Angka merah = stok yang bisa dijual di toko itu (Display + Gudang Utama + Gudang Shopee) kurang dari batas kategori:'],
      ...Object.entries(BATAS_STOK_MENIPIS).map(([k, v]) => [`${k}: kurang dari ${v}`]),
      ['Stok dari kiriman stok terakhir tiap toko:'], ...r.toko.map((t) => [`${t.nama}: ${t.stok_per ? fmtWaktu(t.stok_per) : 'belum ada data stok (tidak diwarnai)'}`])]), 'Keterangan');
    const kat = f.kategori ? `_${f.kategori.replace(/[^\w-]+/g, '_')}` : '';
    X.writeFile(wb, `Penjualan_per_Toko_per_Item${kat}_${f.dari}_${f.sampai}.xlsx`);
  }));
}

// ---------------------------------------------------------------- Retur barang (toko → supplier) vs Accurate
const STATUS_RETUR = { COCOK: ['ok', 'Cocok'], BELUM_DI_ACCURATE: ['warn', 'Belum diinput Accurate'], LEBIH_DI_ACCURATE: ['bad', 'Lebih di Accurate'],
  BARANG_TIDAK_DIKENAL: ['bad', 'Barang tidak dikenal'], PELANGGAN_BELUM_DIPETAKAN: ['warn', 'Pelanggan belum dipetakan'] };
const STATUS_DOK_RETUR = { SUDAH: ['ok', 'Sudah di Accurate'], SEBAGIAN: ['warn', 'Sebagian di Accurate'], BELUM: ['bad', 'Belum di Accurate'] };
// Status kirim retur (dicentang toko per dokumen): barang masih di toko / sudah dimuat ke truk
const KIRIM_RETUR = { TOKO: 'Masih di toko', DIKIRIM: 'Sudah dikirim' };
const pillKirim = (r) => (r.dikirim_at
  ? `<span class="pill ok" title="${esc(r.dikirim_oleh || '')}">Dikirim ${esc(fmtWaktu(r.dikirim_at))}</span>`
  : '<span class="pill warn">Masih di toko</span>');

async function hRetur(el, { tab } = {}) {
  const f = S.retur || (S.retur = { tab: 'toko', toko: '', statusDok: '', statusCocok: 'masalah', kirim: '' });
  f.tab = tab || f.tab;
  el.innerHTML = '<div id="rtIsi"></div>';
  const isi = $('#rtIsi', el);
  const mulai = async () => {
    const [r] = await q(sb.from('pengaturan').select('nilai').eq('kunci', 'mulai_pencocokan_retur').limit(1));
    return r ? r.nilai : null;
  };

  async function tampil() {
    isi.innerHTML = '<div class="card"><div class="kosong">Memuat…</div></div>';
    try {
      if (f.tab === 'toko') await returToko();
      else await pencocokan();
    } catch (e) { isi.innerHTML = `<div class="card"><div class="kosong">${esc(pesanError(e))}</div></div>`; }
  }

  async function returToko() {
    const tgl = await mulai();
    isi.innerHTML = `<div class="card"><div class="card-head"><div><h2>Retur dari toko</h2>
        <div class="muted small">Status di Accurate: jumlah retur per barang di Accurate dipakai untuk retur toko yang paling lama dulu.
        ${tgl ? `Dihitung sejak ${esc(fmtTgl(tgl))}.` : 'Dihitung sejak laporan retur Accurate pertama diunggah.'}
        Status kirim: dicentang toko setelah barang retur dimuat ke truk / dikembalikan ke gudang.</div></div>
      <div class="row">${pilihToko('rtToko', f.toko)}<select id="rtStatus" aria-label="Status">${[['', 'Semua status'], ...Object.entries(STATUS_DOK_RETUR).map(([k, [, l]]) => [k, l])]
        .map(([v, l]) => `<option value="${v}" ${v === f.statusDok ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <select id="rtKirim" aria-label="Status kirim">${[['', 'Semua status kirim'], ...Object.entries(KIRIM_RETUR)]
        .map(([v, l]) => `<option value="${v}" ${v === f.kirim ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div></div>
      <div id="rtDaftar"><div class="kosong">Memuat…</div></div></div>`;
    const muat = async () => {
      const box = $('#rtDaftar', isi);
      const rows = await rpc('laporan_retur_toko', { p_kode_toko: f.toko || null, p_status: f.statusDok || null, ...(f.kirim ? { p_kirim: f.kirim } : {}) });
      if (!box.isConnected) return;
      box.innerHTML = tabel([{ k: 'kode_toko', judul: 'Toko', fmt: (v) => `<b>${esc(v)}</b> <span class="muted">${esc(namaToko(v))}</span>` },
        { k: 'no_dok', judul: 'No. retur', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'waktu', judul: 'Tanggal', fmt: (v) => esc(fmtWaktu(v)) },
        { k: 'alasan', judul: 'Alasan' }, { k: 'jumlah_barang', judul: 'Barang', num: true, fmt: (v) => num(v) }, { k: 'qty', judul: 'Qty (Biji)', num: true, fmt: (v) => num(v) },
        { k: 'qty_accurate', judul: 'Di Accurate', num: true, fmt: (v) => num(v) }, { k: 'status', judul: 'Status', fmt: (v) => pill(STATUS_DOK_RETUR, v) },
        { k: 'dikirim_at', judul: 'Status kirim', fmt: (_v, r) => pillKirim(r) }],
      rows, { klik: true, kosong: 'Belum ada retur ke supplier dari toko (di Trizone: menu Retur Barang).' });
      onBaris(box, rows, detail);
    };
    $('#rtToko', isi).addEventListener('change', (e) => { f.toko = e.target.value; muat(); });
    $('#rtStatus', isi).addEventListener('change', (e) => { f.statusDok = e.target.value; muat(); });
    $('#rtKirim', isi).addEventListener('change', (e) => { f.kirim = e.target.value; muat(); });
    await muat();
  }

  async function detail(d) {
    const baris = await q(sb.from('v_retur_toko_alokasi').select('baris_ke,sku,qty,qty_accurate').eq('kode_toko', d.kode_toko).eq('no_dok', d.no_dok).order('baris_ke'));
    const nama = baris.length ? Object.fromEntries((await q(sb.from('produk_toko').select('sku,nama').eq('kode_toko', d.kode_toko).in('sku', baris.map((b) => b.sku)))).map((p) => [p.sku, p.nama])) : {};
    modal({
      judul: `Retur ${d.no_dok}`, lebar: true,
      isi: `<p style="margin-top:0">${esc(d.kode_toko)} · ${esc(namaToko(d.kode_toko))} · ${esc(fmtWaktu(d.waktu))} · ${esc(d.alasan || '-')} · ${pill(STATUS_DOK_RETUR, d.status)} · ${pillKirim(d)}${d.dikirim_oleh ? ` <span class="muted small">oleh ${esc(d.dikirim_oleh)}</span>` : ''}</p>
        ${tabel([{ k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
          { k: 'qty', judul: 'Qty retur (Biji)', num: true, fmt: (v) => num(v) }, { k: 'qty_accurate', judul: 'Sudah di Accurate', num: true, fmt: (v) => num(v) },
          { k: 'kurang', judul: 'Belum', num: true, fmt: (v) => (v ? `<span class="pill warn">${num(v)}</span>` : '0') }],
        baris.map((b) => ({ ...b, nama: nama[b.sku] || '', kurang: Number(b.qty) - Number(b.qty_accurate) })))}`,
      aksi: [{ label: 'Tutup', kelas: 'primary' }],
    });
  }

  async function pencocokan() {
    const tgl = await mulai();
    isi.innerHTML = `<div class="card"><div class="card-head"><h2>Upload laporan retur Accurate</h2></div>
        <div class="row"><input type="file" id="rtFile" accept=".xlsx,.xls" aria-label="File Excel retur Accurate"><span class="muted small">Ekspor laporan <b>Rincian Retur Penjualan</b> dari Accurate ke Excel.
          Unggah laporan sejak tanggal mulai; periode yang bertumpuk tidak dihitung dua kali (nomor retur yang sama diganti).</span></div>
        <div id="rtPratinjau"></div></div>
      <div class="card"><div class="card-head"><div><h2>Pencocokan per barang</h2>
          <div class="muted small">Jumlah retur toko (Biji) dibanding jumlah di Accurate, kumulatif sejak <b id="rtMulaiTgl">${esc(tgl ? fmtTgl(tgl) : 'laporan pertama')}</b>
          <button class="btn sm" id="rtUbahMulai">Ubah</button></div></div>
        <div class="row">${pilihToko('rtTokoC', f.toko)}<select id="rtStatusC" aria-label="Status">${[['masalah', 'Perlu dicek'], ['', 'Semua status'], ...Object.entries(STATUS_RETUR).map(([k, [, l]]) => [k, l])]
          .map(([v, l]) => `<option value="${v}" ${v === f.statusCocok ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select><button class="btn sm" id="rtExcel">Unduh Excel</button></div></div>
        <div id="rtRingkas"></div><div id="rtCocok"><div class="kosong">Memuat…</div></div></div>`;
    let semua = [];
    const pilih = () => semua.filter((r) => (!f.toko || r.kode_toko === f.toko) && (f.statusCocok === 'masalah' ? r.status !== 'COCOK' : !f.statusCocok || r.status === f.statusCocok));
    const kolom = [{ k: 'kode_toko', judul: 'Toko', fmt: (v, r) => (v ? `<b>${esc(v)}</b>` : `<span class="muted">${esc(r.pelanggan || '-')}</span>`) },
      { k: 'sku', judul: 'Kode', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
      { k: 'qty_toko', judul: 'Retur toko', num: true, fmt: (v) => num(v) }, { k: 'qty_accurate', judul: 'Di Accurate', num: true, fmt: (v) => num(v) },
      { k: 'selisih', judul: 'Selisih', num: true, fmt: (v) => (Number(v) ? `<b>${Number(v) > 0 ? '+' : ''}${num(v)}</b>` : '0') },
      { k: 'status', judul: 'Status', fmt: (v) => pill(STATUS_RETUR, v) }];
    function render() {
      const rows = pilih();
      const perToko = new Map();
      for (const r of semua) {
        const k = r.kode_toko || `?${r.pelanggan}`;
        const t = perToko.get(k) || { toko: r.kode_toko, pelanggan: r.pelanggan, cocok: 0, belum: 0, belumQty: 0, lebih: 0, lain: 0 };
        if (r.status === 'COCOK') t.cocok++;
        else if (r.status === 'BELUM_DI_ACCURATE') { t.belum++; t.belumQty += Number(r.selisih); } else if (r.status === 'LEBIH_DI_ACCURATE') t.lebih++;
        else t.lain++;
        perToko.set(k, t);
      }
      $('#rtRingkas', isi).innerHTML = perToko.size ? tabel([{ k: 'toko', judul: 'Toko', fmt: (v, r) => (v ? `<b>${esc(v)}</b> ${esc(namaToko(v))}` : `<span class="pill warn">Belum dipetakan</span> ${esc(r.pelanggan)}`) },
        { k: 'cocok', judul: 'Barang cocok', num: true }, { k: 'belum', judul: 'Belum diinput Accurate', num: true, fmt: (v, r) => (v ? `${num(v)} barang · ${num(r.belumQty)} Biji` : '0') },
        { k: 'lebih', judul: 'Lebih di Accurate', num: true }, { k: 'lain', judul: 'Perlu dicek lain', num: true }], [...perToko.values()]) + '<div style="height:12px"></div>' : '';
      $('#rtCocok', isi).innerHTML = tabel(kolom, rows, { kosong: semua.length ? 'Tidak ada yang perlu dicek.' : 'Belum ada retur dari toko maupun dari Accurate.' });
    }
    async function muat() { semua = await rpc('laporan_pencocokan_retur', { p_kode_toko: null }); if ($('#rtCocok', isi)) render(); }
    $('#rtTokoC', isi).addEventListener('change', (e) => { f.toko = e.target.value; render(); });
    $('#rtStatusC', isi).addEventListener('change', (e) => { f.statusCocok = e.target.value; render(); });
    $('#rtExcel', isi).addEventListener('click', () => {
      const rows = pilih();
      if (!rows.length) return toast('Tidak ada baris untuk diunduh.', 'bad');
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([['Pencocokan Retur Barang (toko vs Accurate)'], ['Sejak', tgl || '-'], [],
        ['Toko', 'Pelanggan Accurate', 'Kode', 'Nama', 'Retur toko', 'Di Accurate', 'Selisih', 'Status'],
        ...rows.map((r) => [r.kode_toko || '', r.pelanggan || '', r.sku, r.nama || '', Number(r.qty_toko), Number(r.qty_accurate), Number(r.selisih), (STATUS_RETUR[r.status] || [])[1] || r.status])]);
      ws['!cols'] = [{ wch: 6 }, { wch: 22 }, { wch: 12 }, { wch: 40 }, { wch: 11 }, { wch: 11 }, { wch: 9 }, { wch: 24 }];
      XLSX.utils.book_append_sheet(wb, ws, 'Pencocokan Retur');
      XLSX.writeFile(wb, `Pencocokan_Retur_${f.toko || 'Semua'}_${hariIni()}.xlsx`);
      return undefined;
    });
    $('#rtUbahMulai', isi).addEventListener('click', () => modal({
      judul: 'Tanggal mulai pencocokan retur',
      isi: `<p style="margin-top:0">Retur toko sebelum tanggal ini tidak dihitung. Laporan Accurate yang periodenya berakhir sebelum tanggal ini juga tidak dihitung.</p>
        <label class="f">Mulai<input type="date" id="rtMulaiBaru" value="${esc(tgl || hariIni())}"></label>`,
      aksi: [{ label: 'Batal' }, { label: 'Simpan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
        await rpc('atur_mulai_pencocokan_retur', { p_tanggal: $('#rtMulaiBaru', m).value });
        tutup(); toast('Tanggal mulai disimpan.'); tampil();
      } }],
    }));
    $('#rtFile', isi).addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const box = $('#rtPratinjau', isi);
      box.innerHTML = '<div class="kosong">Membaca file…</div>';
      try {
        const h = MbAccurate.bacaFileRetur(await file.arrayBuffer());
        const petaPel = Object.fromEntries((await q(sb.from('pelanggan_accurate').select('*'))).map((p) => [p.nama, p.kode_toko]));
        const grup = new Map();
        for (const d of h.dokumen) {
          const kode = petaPel[d.pelanggan] || null;
          const k = kode || `?${d.pelanggan}`;
          const g = grup.get(k) || { kode, pelanggan: new Set(), dok: 0, baris: 0, qty: 0 };
          g.pelanggan.add(d.pelanggan); g.dok++; g.baris += d.items.length; g.qty += d.items.reduce((a, i) => a + i.qty, 0);
          grup.set(k, g);
        }
        box.innerHTML = `<div style="margin-top:12px" class="grid">
          <div class="${h.masalah.length ? 'alert bad' : 'alert ok'}"><b>${esc(file.name)}</b>: ${esc(h.perusahaan || '')} · ${esc(h.dari ? `${fmtTgl(h.dari)} s/d ${fmtTgl(h.sampai)}` : '')} ·
            ${num(h.dokumen.length)} retur, ${num(h.baris)} baris barang${h.masalah.length ? `<br><b>${num(h.masalah.length)} masalah:</b><br>${h.masalah.slice(0, 20).map(esc).join('<br>')}` : ''}</div>
          ${tabel([{ k: 'kode', judul: 'Toko', fmt: (v) => (v ? `<b>${esc(v)}</b> ${esc(namaToko(v))}` : '<span class="pill warn">Belum dipetakan</span>') },
            { k: 'pel', judul: 'Pelanggan Accurate' }, { k: 'dok', judul: 'Retur', num: true }, { k: 'baris', judul: 'Baris', num: true }, { k: 'qty', judul: 'Qty (Biji)', num: true, fmt: (v) => num(v) }],
          [...grup.values()].map((g) => ({ ...g, pel: [...g.pelanggan].join(', ') })))}
          <div class="row end"><span class="muted small">Pelanggan yang belum dipetakan bisa diatur di halaman Toko.</span>
            <button class="btn primary" id="rtSimpan" ${h.masalah.length ? 'disabled' : ''}>Simpan ${num(h.dokumen.length)} retur ke mother base</button></div></div>`;
        $('#rtSimpan', box).addEventListener('click', (ev) => sibuk(ev.target, async () => {
          const r = await rpc('import_retur_accurate', { p: MbAccurate.payloadRetur(h, file.name) });
          toast(`${num(r.dokumen_baru)} retur baru, ${num(r.dokumen_diganti)} diperbarui.${r.pelanggan_belum_dipetakan.length ? ` Belum dipetakan: ${r.pelanggan_belum_dipetakan.join(', ')}` : ''}`);
          box.innerHTML = '';
          if (!tgl && r.mulai) $('#rtMulaiTgl', isi).textContent = fmtTgl(r.mulai);
          muat();
        }));
      } catch (err) { box.innerHTML = `<div class="alert bad" style="margin-top:12px">${esc(pesanError(err))}</div>`; }
    });
    await muat();
  }

  await tampil();
}

// ---------------------------------------------------------------- Surat Jalan & Retur (satu menu bertab)
// Surat jalan Accurate → toko, dan retur barang toko → supplier dicocokkan dengan Retur Penjualan Accurate.
// Alamat lama #retur membuka tab Retur dari toko.
async function hSjRetur(el) {
  const daftar = [['sj', 'Surat jalan'], ['toko', 'Retur dari toko'], ['cocok', 'Pencocokan retur Accurate']];
  let tab = daftar.some(([k]) => k === S.tabKiriman) ? S.tabKiriman : daftar[0][0];
  el.innerHTML = `${head('Surat Jalan & Retur', 'Surat jalan dari Accurate (<b>Rincian Pengiriman Pesanan</b>) untuk penerimaan toko, dan retur barang dari toko ke supplier (di Trizone: menu <b>Retur Barang</b>) yang dicocokkan dengan <b>Retur Penjualan</b> di Accurate.')}
    ${tabs('kjTab', daftar, tab)}<div id="kjTabIsi"></div>`;
  const isi = $('#kjTabIsi', el);
  async function tampil() {
    const box = document.createElement('div'); // elemen baru tiap tab: pendengar tab sebelumnya ikut terbuang
    isi.replaceChildren(box);
    box.innerHTML = '<div class="card"><div class="kosong">Memuat…</div></div>';
    try {
      if (tab === 'sj') await hKiriman(box);
      else await hRetur(box, { tab });
    } catch (e) { box.innerHTML = `<div class="card"><div class="kosong">${esc(pesanError(e))}</div></div>`; }
  }
  pasangTabs(el, 'kjTab', (t) => { tab = t; S.tabKiriman = t; tampil(); });
  await tampil();
}

// ---------------------------------------------------------------- Surat jalan (Accurate)
async function hKiriman(el) {
  el.innerHTML = `<div class="card"><div class="card-head"><div><h2>Upload dari Accurate</h2>
      <div class="muted small">Upload laporan Accurate <b>Rincian Pengiriman Pesanan</b>, kirim file import penerimaan ke toko, lalu pantau pencocokannya.</div></div></div>
      <div class="row"><input type="file" id="kjFile" accept=".xlsx,.xls" aria-label="File Excel Accurate"><span class="muted small">Ekspor laporan Rincian Pengiriman Pesanan dari Accurate ke Excel.</span></div>
      <div id="kjPratinjau"></div></div>
    <div class="card"><div class="card-head"><h2>Pencocokan surat jalan</h2>
      <div class="row"><select id="kjStatus" aria-label="Status"><option value="masalah">Perlu dicek</option><option value="">Semua status</option>
      ${Object.entries(STATUS_SJ).map(([k, [, l]]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>${pilihToko('kjToko')}</div></div>
      <div id="kjDaftar"><div class="kosong">Memuat…</div></div></div>`;
  let pelanggan = [];

  $('#kjFile', el).addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const box = $('#kjPratinjau', el);
    box.innerHTML = '<div class="kosong">Membaca file…</div>';
    try {
      const hasil = MbAccurate.bacaFile(await f.arrayBuffer());
      pelanggan = await q(sb.from('pelanggan_accurate').select('*'));
      const petaPel = Object.fromEntries(pelanggan.map((p) => [p.nama, p.kode_toko]));
      const kelompok = new Map();
      for (const d of hasil.do) {
        const kode = petaPel[d.pelanggan] || null;
        const k = kode || `?${d.pelanggan}`;
        if (!kelompok.has(k)) kelompok.set(k, { kode, pelanggan: new Set(), do: [] });
        kelompok.get(k).pelanggan.add(d.pelanggan);
        kelompok.get(k).do.push(d);
      }
      const grup = [...kelompok.values()];
      const nBaris = hasil.do.reduce((a, d) => a + d.items.length, 0);
      box.innerHTML = `<div style="margin-top:12px" class="grid">
        <div class="${hasil.masalah.length ? 'alert bad' : 'alert ok'}"><b>${esc(f.name)}</b>: ${esc(hasil.perusahaan || '')} · ${esc(hasil.periode || '')} ·
          ${num(hasil.do.length)} DO, ${num(nBaris)} baris barang${hasil.masalah.length ? `<br><b>${num(hasil.masalah.length)} masalah:</b><br>${hasil.masalah.slice(0, 20).map(esc).join('<br>')}` : ''}</div>
        ${tabel([{ k: 'toko', judul: 'Toko', fmt: (v, r) => (r.kode ? `<b>${esc(r.kode)}</b> ${esc(namaToko(r.kode))}` : '<span class="pill warn">Belum dipetakan</span>') },
          { k: 'pel', judul: 'Pelanggan Accurate' }, { k: 'jml', judul: 'DO', num: true }, { k: 'aksi', judul: '', fmt: (v, r) => `<button class="btn sm" data-unduh="${r.i}">Unduh file import Trizone</button>` }],
        grup.map((g2, i) => ({ i, kode: g2.kode, pel: [...g2.pelanggan].join(', '), jml: g2.do.length })))}
        <div class="row end"><span class="muted small">Pelanggan yang belum dipetakan bisa diatur di halaman Toko.</span>
          <button class="btn primary" id="kjSimpan" ${hasil.masalah.length ? 'disabled' : ''}>Simpan ${num(hasil.do.length)} surat jalan ke mother base</button></div></div>`;
      box.onclick = (ev) => {
        const b = ev.target.closest('[data-unduh]');
        if (!b) return;
        const g2 = grup[Number(b.dataset.unduh)];
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(MbAccurate.barisImportTrizone({ ...hasil, do: g2.do })), 'Penerimaan');
        XLSX.writeFile(wb, `Penerimaan_${g2.kode || [...g2.pelanggan][0].replace(/\W+/g, '_')}_${hariIni()}.xlsx`);
      };
      $('#kjSimpan', box).addEventListener('click', (ev) => sibuk(ev.target, async () => {
        const r = await rpc('import_surat_jalan', { p: MbAccurate.payloadMotherBase(hasil, f.name) });
        toast(`${num(r.do_baru)} surat jalan baru, ${num(r.do_diganti)} diperbarui.${r.pelanggan_belum_dipetakan.length ? ` Belum dipetakan: ${r.pelanggan_belum_dipetakan.join(', ')}` : ''}`);
        daftar();
      }));
    } catch (err) { box.innerHTML = `<div class="alert bad" style="margin-top:12px">${esc(pesanError(err))}</div>`; }
  });

  async function daftar() {
    const st = $('#kjStatus', el).value;
    const toko = $('#kjToko', el).value;
    let qy = sb.from('v_pencocokan_sj').select('*').order('tanggal_kirim', { ascending: false }).order('no_sj', { ascending: false }).limit(300);
    if (st === 'masalah') qy = qy.in('status', ['BELUM_DIINPUT', 'SELISIH_QTY', 'BARANG_SALAH', 'SATUAN_BELUM_JELAS', 'PELANGGAN_BELUM_DIPETAKAN']);
    else if (st) qy = qy.eq('status', st);
    if (toko) qy = qy.eq('kode_toko', toko);
    const rows = await q(qy);
    const box = $('#kjDaftar', el);
    box.innerHTML = tabel([{ k: 'no_sj', judul: 'No. DO', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'tanggal_kirim', judul: 'Tanggal', fmt: (v) => esc(fmtTgl(v)) },
      { k: 'pelanggan', judul: 'Pelanggan' }, { k: 'kode_toko', judul: 'Toko' }, { k: 'status', judul: 'Status', fmt: (v) => pill(STATUS_SJ, v) },
      { k: 'baris_kirim', judul: 'Baris', num: true }, { k: 'baris_selisih_qty', judul: 'Selisih', num: true }, { k: 'barang_kurang', judul: 'Kurang', num: true },
      { k: 'barang_lebih', judul: 'Lebih', num: true }, { k: 'batas_input', judul: 'Batas input', fmt: (v) => esc(fmtTgl(v)) },
      { k: 'diinput_at', judul: 'Diinput toko', fmt: (v) => esc(v ? fmtWaktu(v) : '-') }], rows, { klik: true, kosong: st === 'masalah' ? 'Tidak ada surat jalan yang perlu dicek.' : 'Belum ada surat jalan.' });
    onBaris(box, rows, detailSj);
  }
  $('#kjStatus', el).addEventListener('change', daftar);
  $('#kjToko', el).addEventListener('change', daftar);
  await daftar();
}

async function detailSj(sj) {
  const rows = await q(sb.from('v_sj_banding').select('*').eq('no_sj', sj.no_sj).order('sku'));
  modal({
    judul: `${sj.no_sj} · ${sj.pelanggan}`, lebar: true,
    isi: `<p class="muted" style="margin-top:0">${esc(fmtTgl(sj.tanggal_kirim))} · toko ${esc(sj.kode_toko || 'belum dipetakan')} · ${pill(STATUS_SJ, sj.status)}</p>
      ${tabel([{ k: 'sku', judul: 'Kode', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
        { k: 'qty_kirim', judul: 'Dikirim', num: true, fmt: (v, r) => (v === null ? '-' : `${num(v)} ${esc(r.satuan || '')}`) },
        { k: 'kirim_biji', judul: 'Dikirim (Biji)', num: true, fmt: (v) => (v === null ? '<span class="muted">?</span>' : num(v)) },
        { k: 'terima_biji', judul: 'Diterima (Biji)', num: true, fmt: (v) => (v === null ? '<span class="muted">-</span>' : num(v)) },
        { k: 'selisih_biji', judul: 'Selisih', num: true, fmt: (v) => `<span class="pill ${Number(v) === 0 ? 'ok' : 'bad'}">${num(v)}</span>` }], rows)}
      <p class="muted small">Bila toko salah input, koreksi di Trizone. Bila memang kurang / lebih kirim, koreksi nota di Accurate.</p>`,
    aksi: [{ label: 'Tutup', kelas: 'primary' }],
  });
}

// ---------------------------------------------------------------- Master barang
// Master Barang: tab di menu Stok & Barang (dalamTab) — judul halaman tidak digambar ulang, tombol di atas kartu
async function hBarang(el, { dalamTab = false } = {}) {
  const tombol = `<button class="btn" id="brImport">Import Excel…</button><button class="btn" id="brIsi">Isi dari toko…</button><button class="btn" id="brHarga">Catat harga beli…</button>${bolehHargaToko() ? '<button class="btn" id="brHargaToko">Harga per toko…</button>' : ''}${isOwner() ? '<button class="btn" id="brMarkup">Markup…</button>' : ''}<button class="btn primary" id="brTambah">+ Barang</button>`;
  const ket = 'Kode, barcode, harga jual, dan satuan yang dipakai semua toko. Toko dengan daftar barang terkunci mengambilnya otomatis setiap buka shift.';
  el.innerHTML = `${dalamTab ? `<div class="row" style="flex-wrap:wrap;justify-content:space-between;margin-bottom:12px"><span class="muted small" style="max-width:520px">${ket}</span><div class="row" style="flex-wrap:wrap">${tombol}</div></div>`
    : head('Master Barang', ket, tombol)}
    <div class="card"><div class="card-head"><div class="row"><input id="brCari" placeholder="Cari nama atau SKU" style="min-width:220px"></div>
    <span class="muted small" id="brJumlah"></span></div><div id="brIsiTabel"></div></div>`;
  const markupRow = await q(sb.from('pengaturan').select('nilai').eq('kunci', 'markup_jual_ke_toko'));
  const markup = markupRow.length ? Number(markupRow[0].nilai) : null;
  // Harga per toko (satu harga untuk semua barang satu kategori di toko itu); kosong bila migrasi belum dipasang
  const [hargaToko, tokoUrut] = await Promise.all([
    q(sb.from('harga_kategori_toko').select('kode_toko,kategori,harga').not('harga', 'is', null)).catch(() => []),
    q(sb.from('toko').select('kode,nama,aktif,urutan').order('urutan').order('kode')).catch(() => S.toko)]);
  let rows = [];
  // Pilihan Merk & Kategori di form barang: dari daftar barang semua toko + master yang sedang tampil
  const pilihanAda = rpc('pilihan_filter_stok', { p_kode_toko: null }).catch(() => ({ kategori: [], merk: [] }));

  async function muat() {
    const cari = $('#brCari', el).value.trim();
    let qy = sb.from('produk').select('*').order('nama').limit(1000);
    if (cari) qy = /^[A-Za-z0-9-]+$/.test(cari) && cari.length <= 20 ? qy.ilike('sku', `%${cari}%`) : qy.ilike('nama', `%${cari}%`);
    let [produk, harga] = await Promise.all([q(qy), q(sb.from('v_harga_produk').select('sku,harga_beli_dasar,sumber,harga_jual_ke_toko').limit(5000))]);
    if (cari && !produk.length && /^[A-Za-z0-9-]+$/.test(cari)) produk = await q(sb.from('produk').select('*').ilike('nama', `%${cari}%`).order('nama').limit(1000));
    const h = Object.fromEntries(harga.map((x) => [x.sku, x]));
    rows = produk.map((p) => ({ ...p, ...(h[p.sku] || {}) }));
    $('#brJumlah', el).textContent = `${num(rows.length)} barang${markup !== null ? ` · markup ke toko ${num(markup * 100, 1)}%` : ''}${ringkasHargaToko(hargaToko, tokoUrut).map((x) => ` · ${x}`).join('')}`;
    const box = $('#brIsiTabel', el);
    box.innerHTML = tabel([{ k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama', fmt: (v, r) => `${esc(v)}${r.aktif ? '' : ' <span class="pill">nonaktif</span>'}` },
      { k: 'barcode', judul: 'Barcode', fmt: (v) => `<span class="mono small">${esc(v || '-')}</span>` },
      { k: 'harga_jual_konsumen', judul: 'Harga jual', num: true, fmt: rp }, { k: 'satuan_masuk', judul: 'Satuan masuk', fmt: (v, r) => (v === 'Biji' ? 'Biji' : `1 Coly = ${num(r.rasio_isi)} Biji`) },
      { k: 'harga_beli_dasar', judul: 'Harga beli', num: true, fmt: (v, r) => (v === null || v === undefined ? '<span class="muted">-</span>' : `${rp(v)} <span class="muted small">${r.sumber === 'PRICELIST' ? 'pricelist' : 'beli'}</span>`) },
      { k: 'harga_jual_ke_toko', judul: 'Harga ke toko', num: true, fmt: rp }], rows, { klik: true, kosong: 'Belum ada barang. Isi dari daftar barang salah satu toko atau tambah manual.' });
    onBaris(box, rows, (b) => formBarang(b).catch((e) => toast(pesanError(e), 'bad')));
  }

  async function formBarang(p) {
    const baru = !p;
    p = p || { aktif: true, satuan_masuk: 'Coly', rasio_isi: 1 };
    const biji = p.satuan_masuk === 'Biji';
    const ada = await pilihanAda;
    const daftar = (k, dariToko) => [...new Set([...(dariToko || []), ...rows.map((r) => r[k]), p[k]]
      .map((x) => String(x || '').trim()).filter((x) => x && x !== '-'))].sort((a, b) => a.localeCompare(b, 'id'));
    const opsiMerk = daftar('merk', ada.merk);
    const opsiKat = daftar('kategori', ada.kategori);
    // Dropdown pilihan + "baru…" (kotak isian muncul bila dipilih)
    const pilihan = (id, label, opsi, nilai) => `<label class="f">${label}<select id="${id}"><option value="">— pilih ${label.toLowerCase()} —</option>
      ${opsi.map((o) => `<option value="${esc(o)}" ${o === String(nilai || '').trim() ? 'selected' : ''}>${esc(o)}</option>`).join('')}
      <option value="__baru">+ ${label} baru…</option></select>
      <input id="${id}Baru" class="hidden" placeholder="Tulis ${label.toLowerCase()} baru" style="margin-top:6px"></label>`;
    const ambilPilihan = (m, id, opsi) => {
      const v = $(`#${id}`, m).value;
      if (v !== '__baru') return v || null;
      const baruV = $(`#${id}Baru`, m).value.trim().replace(/\s+/g, ' ');
      if (!baruV) return null;
      return opsi.find((o) => o.toLowerCase() === baruV.toLowerCase()) || baruV;   // sudah ada (beda huruf besar/kecil) → pakai yang ada
    };
    modal({
      judul: baru ? 'Tambah barang' : `Ubah ${p.sku}`,
      isi: `<form class="form" id="fBr" onsubmit="return false">
        <div class="grid g2"><label class="f">SKU<input id="fSku" value="${esc(p.sku || '')}" ${baru ? '' : 'readonly'} required></label>
          <label class="f">Barcode<input id="fBarcode" value="${esc(p.barcode || '')}" required></label></div>
        <label class="f">Nama barang<input id="fNama" value="${esc(p.nama || '')}" required></label>
        <div class="grid g2" style="align-items:start">${pilihan('fMerk', 'Merk', opsiMerk, p.merk)}${pilihan('fKat', 'Kategori', opsiKat, p.kategori)}</div>
        <div class="grid g2"><label class="f">Harga jual di toko (Rp)<input id="fHarga" type="number" min="0" step="100" value="${esc(p.harga_jual_konsumen ?? '')}" required>${(() => {
          const khusus = ringkasHargaToko(hargaToko.filter((h) => h.kategori === String(p.kategori || '').trim().toUpperCase()), tokoUrut);
          return khusus.length ? `<span class="muted small">Harga per toko: ${esc(khusus.join('; '))}</span>` : '';
        })()}</label>
          <label class="f">Status<select id="fAktif"><option value="1" ${p.aktif ? 'selected' : ''}>Aktif</option><option value="0" ${p.aktif ? '' : 'selected'}>Nonaktif</option></select></label></div>
        <div class="grid g2"><label class="f">Satuan masuk (kiriman kantor ke toko)<select id="fSatuan">
            <option value="Coly" ${biji ? '' : 'selected'}>Coly</option><option value="Biji" ${biji ? 'selected' : ''}>Biji</option></select></label>
          <label class="f">Isi 1 Coly (Biji)<input id="fRasio" type="number" min="1" value="${esc(biji ? 1 : p.rasio_isi || 1)}" ${biji ? 'disabled' : ''}></label></div>
        <p class="muted small" style="margin:0"><b>Isi 1 Coly</b> harus sama dengan isi 1 Coly di Accurate: dipakai untuk mencocokkan surat jalan dan untuk membulatkan usulan beli.</p></form>`,
      onBuka: (m) => {
        $('#fSatuan', m).addEventListener('change', (e) => {
          const r = $('#fRasio', m);
          r.disabled = e.target.value === 'Biji';
          if (r.disabled) r.value = 1;
        });
        for (const id of ['fMerk', 'fKat']) {
          $(`#${id}`, m).addEventListener('change', (e) => {
            const inp = $(`#${id}Baru`, m);
            inp.classList.toggle('hidden', e.target.value !== '__baru');
            if (e.target.value === '__baru') inp.focus();
          });
        }
      },
      aksi: [{ label: 'Batal' }, { label: 'Simpan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
        const v = (id) => $(id, m).value.trim();
        const data = { nama: v('#fNama'), barcode: v('#fBarcode') || null, merk: ambilPilihan(m, 'fMerk', opsiMerk), kategori: ambilPilihan(m, 'fKat', opsiKat),
          harga_jual_konsumen: v('#fHarga') === '' ? null : Number(v('#fHarga')),
          satuan_masuk: v('#fSatuan'), rasio_isi: v('#fSatuan') === 'Biji' ? 1 : Number(v('#fRasio')) || 1, aktif: v('#fAktif') === '1' };
        if (!data.nama || (baru && !v('#fSku'))) throw new Error('SKU dan nama wajib diisi.');
        if (baru) await q(sb.from('produk').insert({ sku: v('#fSku'), ...data }));
        else await q(sb.from('produk').update(data).eq('sku', p.sku));
        tutup(); toast('Barang disimpan.'); muat();
      } }],
    });
  }

  $('#brTambah', el).addEventListener('click', () => formBarang(null).catch((e) => toast(pesanError(e), 'bad')));
  $('#brImport', el).addEventListener('click', () => importExcel(() => muat()));
  $('#brCari', el).addEventListener('input', () => { clearTimeout(S.tCari); S.tCari = setTimeout(() => muat().catch((e) => toast(pesanError(e), 'bad')), 250); });
  $('#brIsi', el).addEventListener('click', () => modal({
    judul: 'Isi master dari daftar barang toko',
    isi: `<p style="margin-top:0">Barang dari daftar barang Trizone toko ini yang belum ada di master ditambahkan. Barang yang sudah ada tidak diubah.</p><label class="f">Toko${pilihToko('isiToko', '', '')}</label>`,
    aksi: [{ label: 'Batal' }, { label: 'Isi', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
      const n = await rpc('isi_master_dari_toko', { p_kode: $('#isiToko', m).value });
      tutup(); toast(`${num(n)} barang ditambahkan ke master.`); muat();
    } }],
  }));
  $('#brHarga', el).addEventListener('click', () => modal({
    judul: 'Catat harga beli',
    isi: `<form class="form" onsubmit="return false"><label class="f">SKU<input id="hSku" list="hSkuList" required><datalist id="hSkuList">${rows.map((r) => `<option value="${esc(r.sku)}">${esc(r.nama)}</option>`).join('')}</datalist></label>
      <div class="grid g2"><label class="f">Berlaku mulai<input id="hTgl" type="date" value="${hariIni()}"></label><label class="f">Harga (Rp per Biji)<input id="hHarga" type="number" min="0" step="1"></label></div>
      <div class="grid g2"><label class="f">Sumber<select id="hSumber"><option value="PRICELIST">Pricelist pabrik</option><option value="PEMBELIAN">Pembelian</option></select></label>
      <label class="f">Referensi<input id="hRef" placeholder="mis. Pricelist Nov 2026"></label></div></form>`,
    aksi: [{ label: 'Batal' }, { label: 'Simpan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
      const sku = $('#hSku', m).value.trim();
      const harga = Number($('#hHarga', m).value);
      if (!sku || !(harga >= 0) || $('#hHarga', m).value === '') throw new Error('SKU dan harga wajib diisi.');
      await q(sb.from('harga_beli').upsert({ sku, berlaku_at: $('#hTgl', m).value, harga, sumber: $('#hSumber', m).value, referensi: $('#hRef', m).value || null }, { onConflict: 'sku,berlaku_at,sumber' }));
      tutup(); toast('Harga beli disimpan. Harga jual ke toko ikut diperbarui.'); muat();
    } }],
  }));
  if ($('#brHargaToko', el)) $('#brHargaToko', el).addEventListener('click', () => formHargaToko(tokoUrut).catch((e) => toast(pesanError(e), 'bad')));
  if ($('#brMarkup', el)) {
    $('#brMarkup', el).addEventListener('click', () => modal({
      judul: 'Markup harga jual ke toko',
      isi: `<label class="f">Markup (%)<input id="mkNilai" type="number" step="0.1" min="0" value="${markup !== null ? num(markup * 100, 2).replace(',', '.') : ''}"></label>
        <p class="muted small">Harga jual kantor ke toko = harga beli dasar × (1 + markup). Harga beli dasar = harga pembelian terakhir atau pricelist terbaru.</p>`,
      aksi: [{ label: 'Batal' }, { label: 'Simpan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
        const v = Number($('#mkNilai', m).value);
        if (!(v >= 0)) throw new Error('Isi angka markup.');
        await q(sb.from('pengaturan').upsert({ kunci: 'markup_jual_ke_toko', nilai: Math.round(v * 100) / 10000 }, { onConflict: 'kunci' }));
        tutup(); toast('Markup disimpan.'); route();
      } }],
    }));
  }
  await muat();
}

// ---------------------------------------------------------------- Harga per toko
// Satu harga untuk semua barang satu kategori di toko tertentu (mis. HOUSEWARE Rp 5.000 di beberapa cabang).
// Toko tanpa harga khusus memakai harga di master. Disimpan lewat RPC atur_harga_kategori_toko (owner & admin kantor).
const KATEGORI_HARGA_TOKO = 'HOUSEWARE';
const bolehHargaToko = () => ['owner', 'admin_kantor'].includes(peran());

// [{ kode_toko, kategori, harga }] → ['HOUSEWARE Rp 5.000 di Pamulang, Bekasi', …] (urut toko seperti di menu)
function ringkasHargaToko(aturan, tokoUrut = S.toko) {
  const urut = (k) => { const i = tokoUrut.findIndex((t) => t.kode === k); return i < 0 ? 999 : i; };
  const grup = new Map();
  for (const a of aturan.filter((x) => x.harga !== null && x.harga !== undefined)) {
    const kunci = `${a.kategori}|${Number(a.harga)}`;
    if (!grup.has(kunci)) grup.set(kunci, { kategori: a.kategori, harga: Number(a.harga), toko: [] });
    grup.get(kunci).toko.push(a.kode_toko);
  }
  return [...grup.values()].sort((a, b) => a.kategori.localeCompare(b.kategori) || a.harga - b.harga)
    .map((g) => `${g.kategori} ${rp(g.harga)} di ${g.toko.sort((a, b) => urut(a) - urut(b)).map(namaToko).join(', ')}`);
}

async function formHargaToko(tokoUrut = S.toko) {
  const KAT = KATEGORI_HARGA_TOKO;
  const [aturan, termurah, termahal] = await Promise.all([
    q(sb.from('harga_kategori_toko').select('kode_toko,harga').eq('kategori', KAT)),
    q(sb.from('produk').select('harga_jual_konsumen').ilike('kategori', KAT).not('harga_jual_konsumen', 'is', null).order('harga_jual_konsumen').limit(1)),
    q(sb.from('produk').select('harga_jual_konsumen').ilike('kategori', KAT).not('harga_jual_konsumen', 'is', null).order('harga_jual_konsumen', { ascending: false }).limit(1)),
  ]);
  const lama = Object.fromEntries(aturan.map((a) => [a.kode_toko, a.harga === null ? '' : String(Number(a.harga))]));
  const lo = termurah.length ? Number(termurah[0].harga_jual_konsumen) : null;
  const hi = termahal.length ? Number(termahal[0].harga_jual_konsumen) : null;
  const master = lo === null ? 'harga di master' : lo === hi ? `harga master ${rp(lo)}` : `harga master ${rp(lo)} – ${rp(hi)}`;
  const contoh = lo !== null && lo === hi ? num(lo) : 'master';
  const toko = tokoUrut.filter((t) => t.aktif !== false);
  modal({
    judul: `Harga ${KAT} per toko`,
    isi: `<p style="margin-top:0">Semua barang <b>${esc(KAT)}</b> di toko itu dijual dengan harga ini. Kosongkan untuk memakai ${esc(master)}.
        Barang kategori lain (mis. SPECIAL) tidak berubah.</p>
      <table class="tbl"><thead><tr><th>Toko</th><th class="num">Harga ${esc(KAT)} (Rp)</th></tr></thead><tbody>
      ${toko.map((t) => `<tr><td>${esc(t.nama)} <span class="muted small mono">${esc(t.kode)}</span></td>
        <td class="num"><input class="htHarga" data-kode="${esc(t.kode)}" type="number" min="0" step="100" inputmode="numeric" placeholder="${esc(contoh)}"
          value="${esc(lama[t.kode] || '')}" aria-label="Harga ${esc(KAT)} ${esc(t.nama)}" style="width:120px;text-align:right"></td></tr>`).join('')}
      </tbody></table>
      <p class="muted small" style="margin-bottom:0">Toko menerima harga baru saat mengambil daftar barang dari kantor (setiap buka shift). Toko yang belum tersambung menerimanya saat pertama tersambung.</p>`,
    aksi: [{ label: 'Batal' }, { label: 'Simpan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
      const ubah = [];
      for (const inp of m.querySelectorAll('.htHarga')) {
        const v = inp.value.trim();
        if (v !== '' && !(Number(v) >= 0 && Number.isInteger(Number(v)))) throw new Error(`Harga ${namaToko(inp.dataset.kode)} harus angka bulat.`);
        if (v !== (lama[inp.dataset.kode] || '')) ubah.push({ kode_toko: inp.dataset.kode, kategori: KAT, harga: v === '' ? null : Number(v) });
      }
      if (!ubah.length) { tutup(); return; }
      await rpc('atur_harga_kategori_toko', { p: ubah });
      tutup(); toast(`Harga ${KAT} disimpan untuk ${num(ubah.length)} toko. Toko menerimanya saat buka shift berikutnya.`); route();
    } }],
  });
}

// Import master barang dari Excel: baca file di browser → pratinjau (import_produk tanpa simpan) → simpan.
function importExcel(selesai) {
  let file = null;
  let data = null;
  const m = modal({
    judul: 'Import barang dari Excel', lebar: true,
    isi: `<p style="margin-top:0">Format sama dengan template import barang Trizone, ditambah kolom kantor <b>Harga_Beli</b> (per Biji) dan <b>Aktif</b>.
        File "data item" (Kode Item, Nama Item, Jenis, Harga Jual) juga bisa. Satuan_Masuk diisi <b>Coly</b> atau <b>Biji</b> (Dus / Karton dibaca Coly, Pcs dibaca Biji).
        <b>Sel kosong tidak mengubah data lama.</b> Barang yang tidak ada di file tidak dihapus.</p>
      <div class="row"><button class="btn sm" id="imTemplate">Unduh template</button><button class="btn sm" id="imMaster">Unduh master saat ini</button>
        <span class="muted small">Cara termudah: unduh master, ubah di Excel, lalu import kembali.</span></div>
      <div class="grid g2" style="margin-top:12px"><label class="f">File Excel<input type="file" id="imFile" accept=".xlsx,.xls"></label>
        <label class="f">Harga beli berlaku mulai<input type="date" id="imTgl" value="${hariIni()}"></label></div>
      <div id="imHasil"></div>`,
    aksi: [{ label: 'Batal' }, { label: 'Simpan ke master', kelas: 'primary', onClick: async ({ tutup }) => {
      if (!data) throw new Error('Pilih file Excel dulu.');
      if (!data.cek.ok || data.file.masalah.length) throw new Error('Perbaiki kesalahan di file dulu, lalu pilih file lagi.');
      const r = await rpc('import_produk', { p_baris: data.file.baris, p_simpan: true, p_tanggal_harga: $('#imTgl', m.el).value || hariIni() });
      if (!r.disimpan) throw new Error('Tidak disimpan: data di server berubah. Pilih file lagi untuk memeriksa ulang.');
      tutup();
      toast(`Import selesai: ${num(r.baru)} barang baru, ${num(r.diubah)} diubah, ${num(r.harga_beli)} harga beli dicatat.`);
      selesai();
    } }],
  });
  const tombolSimpan = $('.modal-kaki .primary', m.el);
  tombolSimpan.disabled = true;

  $('#imTemplate', m.el).addEventListener('click', () => XLSX.writeFile(MbImportBarang.workbook(MbImportBarang.CONTOH), 'Template_Import_Barang.xlsx'));
  $('#imMaster', m.el).addEventListener('click', (e) => sibuk(e.target, async () => {
    const [produk, harga] = await Promise.all([
      ambilSemua(() => sb.from('produk').select('*').order('sku')),
      ambilSemua(() => sb.from('v_harga_produk').select('sku,harga_beli_dasar').order('sku')),
    ]);
    const hb = Object.fromEntries(harga.map((h) => [h.sku, h.harga_beli_dasar]));
    XLSX.writeFile(MbImportBarang.workbook(MbImportBarang.barisMaster(produk, hb)), `Master_Barang_${hariIni()}.xlsx`);
  }));

  async function periksa() {
    const box = $('#imHasil', m.el);
    tombolSimpan.disabled = true;
    data = null;
    if (!file) return;
    box.innerHTML = '<div class="kosong">Membaca dan memeriksa file…</div>';
    try {
      const f = MbImportBarang.bacaFile(await file.arrayBuffer());
      if (!f.baris.length) throw new Error('Tidak ada baris barang (dengan SKU / Kode Item) di file ini.');
      const cek = await rpc('import_produk', { p_baris: f.baris, p_simpan: false, p_tanggal_harga: $('#imTgl', m.el).value || hariIni() });
      data = { file: f, cek };
      const salah = [...f.masalah, ...cek.error].sort((a, b) => a.baris - b.baris);
      const nSalah = f.masalah.length + cek.jumlah_error;
      const bisa = nSalah === 0 && (cek.baru + cek.diubah + cek.harga_beli) > 0;
      tombolSimpan.disabled = !bisa;
      box.innerHTML = `<div class="grid" style="margin-top:12px">
        <div class="alert ${nSalah ? 'bad' : 'ok'}"><b>${esc(file.name)}</b> · lembar ${esc(f.lembar)} · format ${esc(f.format)} · judul kolom di baris ${num(f.barisJudul)}<br>
          ${num(cek.jumlah)} barang: <b>${num(cek.baru)} baru</b>, <b>${num(cek.diubah)} diubah</b>, ${num(cek.sama)} sama${cek.harga_beli ? ` · ${num(cek.harga_beli)} harga beli baru` : ''}
          <br><span class="small">Kolom terbaca: ${f.kolom.map((k) => esc(k.judul)).join(', ')}</span>
          ${nSalah ? `<br><b>${num(nSalah)} kesalahan. Perbaiki di Excel, simpan, lalu pilih file lagi.</b>` : ''}</div>
        ${f.tanpaSku.length ? `<div class="alert warn">${num(f.tanpaSku.length)} baris tanpa SKU dilewati (baris ${f.tanpaSku.slice(0, 15).join(', ')}${f.tanpaSku.length > 15 ? ', …' : ''}).</div>` : ''}
        ${cek.belum_lengkap ? `<div class="alert warn">${num(cek.belum_lengkap)} barang belum punya barcode atau harga jual, jadi belum dikirim ke toko sampai dilengkapi.</div>` : ''}
        ${salah.length ? tabel([{ k: 'baris', judul: 'Baris', num: true }, { k: 'pesan', judul: 'Kesalahan' }], salah.slice(0, 200)) : ''}
        ${!nSalah && cek.perubahan.length ? tabel([{ k: 'baris', judul: 'Baris', num: true }, { k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` },
          { k: 'nama', judul: 'Nama' }, { k: 'status', judul: '', fmt: (v) => (v === 'BARU' ? '<span class="pill ok">Baru</span>' : '<span class="pill info">Diubah</span>') },
          { k: 'detail', judul: 'Perubahan', fmt: (v) => `<span class="small">${esc(v)}</span>` }], cek.perubahan) : ''}
        ${!nSalah && !bisa ? '<div class="alert">Tidak ada perubahan: isi file sama dengan master.</div>' : ''}
        ${cek.perubahan.length >= 500 ? '<p class="muted small" style="margin:0">Hanya 500 perubahan pertama yang ditampilkan.</p>' : ''}</div>`;
    } catch (err) { box.innerHTML = `<div class="alert bad" style="margin-top:12px">${esc(pesanError(err))}</div>`; }
  }
  $('#imFile', m.el).addEventListener('change', (e) => { file = e.target.files[0] || null; periksa(); });
  $('#imTgl', m.el).addEventListener('change', periksa);
}

// ---------------------------------------------------------------- Pembelian
async function hPembelian(el) {
  let tab = S.tabPembelian || 'po';
  el.innerHTML = `${head('Pembelian', 'Usulan beli dihitung dari penjualan semua toko, stok gudang, stok toko, dan PO yang belum datang. Owner menyetujui, admin memasukkan ke Accurate.')}
    ${tabs('pbTab', [['po', 'Purchase order'], ['usulan', 'Usulan beli']], tab)}<div id="pbIsi"></div>`;
  pasangTabs(el, 'pbTab', (t) => { tab = t; S.tabPembelian = t; tampil(); });
  const isi = $('#pbIsi', el);

  async function tampil() {
    isi.innerHTML = '<div class="card"><div class="kosong">Memuat…</div></div>';
    try { await (tab === 'po' ? daftarPo() : usulan()); } catch (e) { isi.innerHTML = `<div class="card"><div class="kosong">${esc(pesanError(e))}</div></div>`; }
  }

  async function usulan() {
    const [rows, atur] = await Promise.all([rpc('laporan_usulan_beli'), q(sb.from('pengaturan').select('kunci,nilai').in('kunci', ['usulan_lead_time_hari', 'usulan_periode_order_hari', 'usulan_stok_pengaman_hari']))]);
    const a = Object.fromEntries(atur.map((x) => [x.kunci, Number(x.nilai)]));
    const lead = a.usulan_lead_time_hari ?? 7;
    const per = a.usulan_periode_order_hari ?? 7;
    const aman = a.usulan_stok_pengaman_hari ?? 3;
    isi.innerHTML = `<div class="card"><div class="card-head"><div><h2>Usulan beli</h2>
        <div class="muted small" id="pbAturTeks">Lead time ${num(lead)} hari · order tiap ${num(per)} hari · stok pengaman ${num(aman)} hari · dibulatkan ke isi 1 Coly</div></div>
        <div class="row">${isOwner() ? '<button class="btn sm" id="pbAtur">Pengaturan…</button>' : ''}${rows.length ? '<button class="btn primary sm" id="pbBuat">Buat usulan PO</button>' : ''}</div></div>
      ${tabel([{ k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama' },
        { k: 'rata_harian', judul: 'Jual / hari', num: true, fmt: (v) => num(v, 1) },
        { k: 'stok_gudang', judul: 'Stok gudang', num: true, fmt: (v) => num(v) }, { k: 'stok_toko', judul: 'Stok toko', num: true, fmt: (v) => num(v) },
        { k: 'po_belum_datang', judul: 'PO jalan', num: true, fmt: (v) => num(v) },
        { k: 'usulan_qty', judul: 'Usulan', num: true, fmt: (v, r) => `<b>${num(v)} Biji</b>${r.satuan_masuk === 'Coly' && Number(r.isi_kemasan) > 1 ? `<div class="muted small">${num(Number(v) / Number(r.isi_kemasan))} Coly</div>` : ''}` }],
      rows, { kosong: 'Tidak ada barang yang perlu dibeli saat ini.' })}</div>`;
    isi.onclick = (e) => {
      if (e.target.closest('#pbBuat')) {
        sibuk(e.target.closest('#pbBuat'), async () => { const no = await rpc('buat_po_dari_usulan'); toast(`Usulan ${no} dibuat.`); tab = 'po'; S.tabPembelian = 'po'; route(); });
      }
      if (e.target.closest('#pbAtur')) {
        modal({
          judul: 'Pengaturan usulan beli',
          isi: `<div class="grid g2"><label class="f">Lead time (hari: dari pesan sampai barang tiba)<input id="atLead" type="number" min="0" value="${lead}"></label>
            <label class="f">Periode order (hari: order tiap berapa hari)<input id="atPer" type="number" min="1" value="${per}"></label></div>
            <label class="f">Stok pengaman (hari penjualan cadangan)<input id="atAman" type="number" min="0" value="${aman}"></label>
            <p class="muted small">Usulan = rata-rata jual harian × (lead time + periode order) + stok pengaman − (stok gudang + stok toko + PO belum datang), dibulatkan ke isi 1 Coly.</p>`,
          aksi: [{ label: 'Batal' }, { label: 'Simpan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
            const n = (id) => Number($(id, m).value);
            if (!(n('#atLead') >= 0 && n('#atPer') >= 1 && n('#atAman') >= 0)) throw new Error('Isi angka hari yang benar.');
            await q(sb.from('pengaturan').upsert([{ kunci: 'usulan_lead_time_hari', nilai: n('#atLead') }, { kunci: 'usulan_periode_order_hari', nilai: n('#atPer') },
              { kunci: 'usulan_stok_pengaman_hari', nilai: n('#atAman') }], { onConflict: 'kunci' }));
            tutup(); toast('Pengaturan usulan disimpan.'); tampil();
          } }],
        });
      }
    };
  }

  async function daftarPo() {
    const rows = await q(sb.from('po').select('*').order('tanggal', { ascending: false }).order('no_po', { ascending: false }).limit(200));
    isi.innerHTML = `<div class="card">${tabel([{ k: 'no_po', judul: 'No. PO', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'tanggal', judul: 'Tanggal', fmt: (v) => esc(fmtTgl(v)) },
      { k: 'status', judul: 'Status', fmt: (v) => pill(STATUS_PO, v) },
      { k: 'no_po_accurate', judul: 'No. PO Accurate', fmt: (v) => esc(v || '-') }, { k: 'disetujui_at', judul: 'Disetujui', fmt: (v) => esc(v ? fmtWaktu(v) : '-') }],
    rows, { klik: true, kosong: 'Belum ada PO. Buat dari tab Usulan beli.' })}</div>`;
    onBaris(isi, rows, (po) => detailPo(po, tampil));
  }

  async function detailPo(po, segarkan) {
    const [baris, terima] = await Promise.all([
      q(sb.from('po_baris').select('*').eq('no_po', po.no_po).order('sku')),
      q(sb.from('penerimaan_principal').select('no_terima').eq('no_po', po.no_po)),
    ]);
    const produk = baris.length ? await q(sb.from('produk').select('sku,nama').in('sku', baris.map((b) => b.sku))) : [];
    const nm = Object.fromEntries(produk.map((p) => [p.sku, p.nama]));
    let sudah = {};
    if (terima.length) {
      const tb = await q(sb.from('penerimaan_principal_baris').select('sku,qty').in('no_terima', terima.map((t) => t.no_terima)));
      for (const t of tb) sudah[t.sku] = (sudah[t.sku] || 0) + Number(t.qty);
    }
    const bisaSetujui = isOwner() && po.status === 'USULAN';
    const total = baris.reduce((a, b) => a + Number(b.qty_disetujui ?? b.qty_usulan) * Number(b.harga || 0), 0);
    const aksi = [{ label: 'Unduh CSV untuk Accurate', onClick: () => unduhCsv(`${po.no_po}.csv`, [{ k: 'sku', judul: 'Kode' }, { k: 'nama', judul: 'Nama' }, { k: 'qty', judul: 'Qty (Biji)' }, { k: 'harga', judul: 'Harga' }],
      baris.map((b) => ({ sku: b.sku, nama: nm[b.sku] || '', qty: b.qty_disetujui ?? b.qty_usulan, harga: b.harga }))) }];
    if (['USULAN', 'DISETUJUI'].includes(po.status)) aksi.push({ label: 'Batalkan PO', kelas: 'danger', onClick: async ({ tutup }) => {
      if (!(await konfirmasi('Batalkan PO', `Batalkan ${esc(po.no_po)}?`, 'Batalkan', true))) return;
      await rpc('ubah_status_po', { p_no_po: po.no_po, p_status: 'BATAL' }); tutup(); toast('PO dibatalkan.'); segarkan();
    } });
    if (po.status === 'DISETUJUI') aksi.push({ label: 'Tandai sudah dikirim ke pemasok', onClick: async ({ tutup, el: m }) => {
      await rpc('ubah_status_po', { p_no_po: po.no_po, p_status: 'DIKIRIM', p_no_po_accurate: ($('#poAcc', m) || {}).value || null }); tutup(); toast('PO ditandai dikirim.'); segarkan();
    } });
    if (['DISETUJUI', 'DIKIRIM', 'SEBAGIAN'].includes(po.status)) aksi.push({ label: 'Terima barang…', onClick: ({ tutup }) => { tutup(); formTerima(po, baris, nm, sudah, segarkan); } });
    if (bisaSetujui) aksi.push({ label: 'Setujui PO', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
      const p = $$('[data-qty]', m).map((i) => ({ sku: i.dataset.qty, qty: Number(i.value) }));
      if (p.some((x) => !(x.qty >= 0))) throw new Error('Qty harus angka 0 atau lebih.');
      await rpc('setujui_po', { p_no_po: po.no_po, p }); tutup(); toast(`${po.no_po} disetujui.`); segarkan();
    } });
    modal({
      judul: po.no_po, lebar: true,
      isi: `<p class="muted" style="margin-top:0">${esc(fmtTgl(po.tanggal))} · ${pill(STATUS_PO, po.status)} · perkiraan nilai ${rp(total)}${po.status === 'USULAN' && !isOwner() ? ' · menunggu persetujuan owner' : ''}</p>
        ${po.status === 'DISETUJUI' ? '<label class="f" style="margin-bottom:12px">No. PO di Accurate (diisi setelah dimasukkan ke Accurate)<input id="poAcc"></label>' : ''}
        ${tabel([{ k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama', fmt: (v, r) => esc(nm[r.sku] || '') },
          { k: 'qty_usulan', judul: 'Usulan', num: true, fmt: (v) => num(v) },
          { k: 'qty_disetujui', judul: 'Disetujui', num: true, fmt: (v, r) => (bisaSetujui ? `<input type="number" min="0" data-qty="${esc(r.sku)}" value="${esc(v ?? r.qty_usulan)}" style="width:90px;text-align:right" aria-label="Qty ${esc(r.sku)}">` : num(v)) },
          { k: 'diterima', judul: 'Diterima', num: true, fmt: (v, r) => num(sudah[r.sku] || 0) }, { k: 'harga', judul: 'Harga', num: true, fmt: rp },
          { k: 'alasan', judul: 'Alasan', fmt: (v) => `<span class="small muted">${esc(v || '')}</span>` }], baris)}`,
      aksi,
    });
  }

  function formTerima(po, baris, nm, sudah, segarkan) {
    modal({
      judul: `Terima barang ${po.no_po}`, lebar: true,
      isi: `<div class="grid g2" style="margin-bottom:12px"><label class="f">No. penerimaan<input id="trNo" value="TR-${po.no_po.replace(/^PO-/, '')}-${Object.keys(sudah).length ? 2 : 1}"></label>
        <label class="f">Tanggal<input id="trTgl" type="date" value="${hariIni()}"></label></div>
        ${tabel([{ k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'nama', judul: 'Nama', fmt: (v, r) => esc(nm[r.sku] || '') },
          { k: 'sisa', judul: 'Sisa', num: true, fmt: (v, r) => num(Number(r.qty_disetujui ?? r.qty_usulan) - (sudah[r.sku] || 0)) },
          { k: 'qty', judul: 'Diterima', num: true, fmt: (v, r) => `<input type="number" min="0" data-tq="${esc(r.sku)}" value="${Math.max(0, Number(r.qty_disetujui ?? r.qty_usulan) - (sudah[r.sku] || 0))}" style="width:90px;text-align:right">` },
          { k: 'harga', judul: 'Harga beli / Biji', num: true, fmt: (v, r) => `<input type="number" min="0" data-th="${esc(r.sku)}" value="${esc(v ?? '')}" style="width:110px;text-align:right">` }], baris)}
        <p class="muted small">Stok gudang kantor bertambah dan harga beli diperbarui (harga jual ke toko ikut berubah).</p>`,
      aksi: [{ label: 'Batal' }, { label: 'Simpan penerimaan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
        const p = baris.map((b) => ({ sku: b.sku, qty: Number($(`[data-tq="${b.sku}"]`, m).value || 0), harga: $(`[data-th="${b.sku}"]`, m).value || null }));
        const r = await rpc('terima_po', { p_no_po: po.no_po, p_no_terima: $('#trNo', m).value.trim(), p_tanggal: $('#trTgl', m).value, p });
        tutup(); toast(`Penerimaan disimpan. Status PO: ${(STATUS_PO[r.status] || [])[1] || r.status}.`); segarkan();
      } }],
    });
  }
  await tampil();
}

// ---------------------------------------------------------------- Toko
async function hToko(el) {
  el.innerHTML = `${head('Toko', 'Koneksi Trizone tiap toko, kunci toko, dan pemetaan pelanggan Accurate.', tombolTarik('tkTarik', 'Tarik data semua toko'))}
    <div class="card"><div class="card-head"><h2>Koneksi toko</h2></div><div id="tkDaftar"></div></div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h2>Menghubungkan Trizone</h2>
        <ol style="margin:0;padding-left:18px;display:grid;gap:6px">
          <li>Di PC Gudang toko, login Admin lalu buka <b>Pengaturan → Mother Base</b>.</li>
          <li>Isi alamat dan anon key di bawah, kode toko, dan <b>kunci toko</b> (dibuat owner di tabel atas).</li>
          <li>Tekan <b>Simpan</b> lalu <b>Tes Koneksi</b>. Data terkirim otomatis saat aplikasi toko dibuka, tiap 30 menit, dan setiap tutup shift.</li>
        </ol>
        <label class="f" style="margin-top:12px">Alamat mother base<div class="row"><input readonly value="${esc(CFG.url)}" style="flex:1"><button class="btn sm" data-salin="${esc(CFG.url)}">Salin</button></div></label>
        <label class="f" style="margin-top:8px">Anon key<div class="row"><input readonly value="${esc(CFG.anonKey)}" style="flex:1"><button class="btn sm" data-salin="${esc(CFG.anonKey)}">Salin</button></div></label></div>
      <div class="card"><h2>Pelanggan Accurate → toko</h2><p class="muted small" style="margin-top:-4px">"X Special" adalah toko yang sama dengan "X". Surat jalan pelanggan yang belum dipetakan tidak bisa dicocokkan.</p><div id="tkPel"></div></div>
    </div>`;
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-salin]'); if (b) salin(b.dataset.salin); });
  $('#tkTarik', el).addEventListener('click', async (e) => { await tarikData(null, () => muat(), e.currentTarget); muat(); });

  async function muat() {
    S.toko = await rpc('status_koneksi_toko');
    const box = $('#tkDaftar', el);
    box.innerHTML = tabel([{ k: 'kode', judul: 'Kode', fmt: (v) => `<b class="mono">${esc(v)}</b>` }, { k: 'nama', judul: 'Toko', fmt: (v, r) => `${esc(v)}<div class="muted small">${esc(r.kota)}${r.aktif ? '' : ' · nonaktif'}</div>` },
      { k: 'punya_kunci', judul: 'Kunci toko', fmt: (v, r) => (v ? `<span class="pill ok">Ada</span><div class="muted small">${esc(fmtTgl(r.kunci_dibuat_at))}</div>` : '<span class="pill warn">Belum</span>') },
      { k: 'kiriman_terakhir_at', judul: 'Data terakhir masuk', fmt: (v, r) => `<span class="pill ${!v ? '' : Date.now() - new Date(v) > 26 * 3600e3 ? 'warn' : 'ok'}">${esc(relatif(v))}</span>${r.minta_update_at
        ? `<div class="muted small">menunggu toko… (diminta ${esc(relatif(r.minta_update_at))}${r.minta_update_oleh ? ` oleh ${esc(r.minta_update_oleh)}` : ''})</div>` : ''}` },
      { k: 'shift_terakhir_at', judul: 'Tutup shift terakhir', fmt: (v) => esc(v ? fmtWaktu(v) : '-') }, { k: 'versi_trizone', judul: 'Versi Trizone', fmt: (v) => esc(v || '-') },
      { k: 'batas_hari_sj', judul: 'Batas input SJ', num: true, fmt: (v) => `${num(v)} hari` },
      { k: 'aksi', judul: '', fmt: (v, r) => `<div class="row">${r.punya_kunci && r.aktif ? `<button class="btn sm" data-tarik="${esc(r.kode)}">Tarik data</button>` : ''}${isOwner() ? `<button class="btn sm" data-ubah="${esc(r.kode)}">Ubah</button><button class="btn sm ${r.punya_kunci ? '' : 'primary'}" data-kunci="${esc(r.kode)}">${r.punya_kunci ? 'Ganti kunci' : 'Buat kunci'}</button>` : ''}</div>` }],
    S.toko);
    box.onclick = async (e) => {
      const k = e.target.closest('[data-kunci]');
      const u = e.target.closest('[data-ubah]');
      const tk = e.target.closest('[data-tarik]');
      if (tk) { await tarikData(tk.dataset.tarik, () => muat(), tk); muat(); return; }
      if (k) {
        const t = S.toko.find((x) => x.kode === k.dataset.kunci);
        if (t.punya_kunci && !(await konfirmasi('Ganti kunci toko', `Kunci lama <b>${esc(t.kode)}</b> langsung tidak berlaku. Trizone toko ini berhenti mengirim data sampai kunci baru diisi di Pengaturan → Mother Base. Lanjutkan?`, 'Ganti kunci', true))) return;
        const kunci = await sibuk(k, () => rpc('buat_kunci_toko', { p_kode: t.kode }));
        if (!kunci) return;
        modal({ judul: `Kunci toko ${t.kode}`, isi: `<div class="alert warn" style="margin-bottom:12px">Kunci ini hanya ditampilkan <b>sekali</b>. Salin dan isi di Trizone toko ${esc(t.nama)} (Pengaturan → Mother Base → Kunci toko).</div>
          <div class="kunci-box" id="kunciBox">${esc(kunci)}</div>`, aksi: [{ label: 'Salin kunci', onClick: () => salin(kunci) }, { label: 'Selesai', kelas: 'primary' }] });
        muat();
      }
      if (u) {
        const t = S.toko.find((x) => x.kode === u.dataset.ubah);
        modal({ judul: `Ubah toko ${t.kode}`, isi: `<form class="form" onsubmit="return false"><label class="f">Nama<input id="tNama" value="${esc(t.nama)}"></label>
          <div class="grid g2"><label class="f">Kota<input id="tKota" value="${esc(t.kota)}"></label><label class="f">Batas input surat jalan (hari)<input id="tBatas" type="number" min="1" value="${esc(t.batas_hari_sj)}"></label></div>
          <div class="grid g2"><label class="f">Status<select id="tAktif"><option value="1" ${t.aktif ? 'selected' : ''}>Aktif</option><option value="0" ${t.aktif ? '' : 'selected'}>Nonaktif</option></select></label>
          <label class="f">Urutan<input id="tUrutan" type="number" min="1" value="${esc(t.urutan ?? '')}" placeholder="kosong = paling belakang"><span class="muted small">Urutan toko di daftar & kolom laporan</span></label></div></form>`,
        aksi: [{ label: 'Batal' }, { label: 'Simpan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
          await q(sb.from('toko').update({ nama: $('#tNama', m).value.trim(), kota: $('#tKota', m).value.trim(), batas_hari_sj: Number($('#tBatas', m).value) || 1, aktif: $('#tAktif', m).value === '1',
            urutan: $('#tUrutan', m).value === '' ? null : Number($('#tUrutan', m).value) }).eq('kode', t.kode));
          tutup(); toast('Toko disimpan.'); muat();
        } }] });
      }
    };
    const pel = await q(sb.from('pelanggan_accurate').select('*').order('nama'));
    $('#tkPel', el).innerHTML = tabel([{ k: 'nama', judul: 'Pelanggan Accurate' }, { k: 'kode_toko', judul: 'Toko', fmt: (v, r) => `<select data-pel="${esc(r.nama)}" aria-label="Toko untuk ${esc(r.nama)}">
      <option value="">— belum dipetakan —</option>${S.toko.map((t) => `<option value="${esc(t.kode)}" ${t.kode === v ? 'selected' : ''}>${esc(t.kode)} · ${esc(t.nama)}</option>`).join('')}</select>` }],
    pel, { kosong: 'Pelanggan muncul setelah surat jalan pertama diupload.' });
    $('#tkPel', el).onchange = async (e) => {
      const s = e.target.closest('[data-pel]');
      if (!s) return;
      try { await q(sb.from('pelanggan_accurate').update({ kode_toko: s.value || null }).eq('nama', s.dataset.pel)); toast(`${s.dataset.pel} → ${s.value || 'belum dipetakan'}`); } catch (err) { toast(pesanError(err), 'bad'); }
    };
  }
  await muat();
}

// ---------------------------------------------------------------- Pengguna
// ---------------------------------------------------------------- Kata sandi & pengguna
// Kata sandi sementara: 10 huruf/angka yang tidak mirip satu sama lain (tanpa l, 1, o, 0)
function acakSandi() {
  const abjad = 'abcdefghjkmnpqrstuvwxyz23456789';
  const n = new Uint32Array(10);
  crypto.getRandomValues(n);
  return [...n].map((x) => abjad[x % abjad.length]).join('');
}
// Edge Function dengan pesan galat yang jelas
async function panggilFungsi(nama, body) {
  const { data, error } = await sb.functions.invoke(nama, { body });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); msg = j.error || msg; } catch (_) { /* bukan JSON */ }
    const galat = new Error(msg);
    galat.status = error.context && error.context.status;
    throw galat;
  }
  return data;
}
const formSandiHtml = (id) => `<label class="f">Kata sandi baru<input id="${id}1" type="password" autocomplete="new-password" minlength="8" required></label>
  <label class="f">Ulangi kata sandi baru<input id="${id}2" type="password" autocomplete="new-password" minlength="8" required></label>
  <p class="muted small" style="margin:0">Minimal 8 karakter. Jangan pakai kata sandi sementara dari owner.</p>`;
async function simpanSandiBaru(a, b) {
  if (a.length < 8) throw new Error('Kata sandi minimal 8 karakter.');
  if (a !== b) throw new Error('Kedua kata sandi tidak sama.');
  const { error } = await sb.auth.updateUser({ password: a });
  if (error) throw new Error(/same|different/i.test(error.message) ? 'Kata sandi baru harus berbeda dari yang lama.' : pesanError(error));
  await rpc('selesai_ganti_sandi');
  if (S.profil) S.profil.wajib_ganti_sandi = false;
}
// Login pertama (atau setelah owner mereset): wajib membuat kata sandi sendiri sebelum masuk
function tampilSandiAwal() {
  $('#root').innerHTML = `<div class="login"><div class="card"><div class="brand" style="padding:0"><div class="brand-mark">MB</div><div><div class="brand-name">Mother Base</div><div class="brand-sub">Pusat data kantor</div></div></div>
    <h1>Buat kata sandi</h1><p class="muted" style="margin-top:0">Halo ${esc(S.profil.nama)}. Anda masuk dengan kata sandi sementara dari owner. Buat kata sandi Anda sendiri untuk melanjutkan.</p>
    <form class="form" id="sbForm">${formSandiHtml('sbBaru')}
      <div class="alert bad hidden" id="sbErr"></div>
      <div class="row"><button class="btn primary" id="sbBtn">Simpan &amp; masuk</button><button class="btn" type="button" id="sbKeluar">Keluar</button></div></form></div></div>`;
  $('#sbForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#sbBtn');
    btn.disabled = true;
    try {
      await simpanSandiBaru($('#sbBaru1').value, $('#sbBaru2').value);
      toast('Kata sandi disimpan.');
      masuk();
    } catch (err) { $('#sbErr').textContent = err.message; $('#sbErr').classList.remove('hidden'); btn.disabled = false; }
  });
  $('#sbKeluar').addEventListener('click', async () => { await sb.auth.signOut(); S.profil = null; tampilLogin(); });
  $('#sbBaru1').focus();
}
function gantiSandi() {
  modal({
    judul: 'Ganti kata sandi',
    isi: `<form class="form" onsubmit="return false">${formSandiHtml('gsBaru')}</form>`,
    aksi: [{ label: 'Batal' }, { label: 'Simpan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
      await simpanSandiBaru($('#gsBaru1', m).value, $('#gsBaru2', m).value);
      tutup(); toast('Kata sandi diganti.');
    } }],
  });
}
// Info login untuk diberikan owner secara pribadi (WhatsApp / langsung), ditampilkan sekali
function infoLogin(judul, email, sandi) {
  const teks = `Mother Base\nAlamat: ${location.origin}\nEmail: ${email}\nKata sandi sementara: ${sandi}\n(Saat login pertama Anda diminta membuat kata sandi sendiri.)`;
  modal({
    judul,
    isi: `<div class="alert warn" style="margin-bottom:12px">Kata sandi sementara hanya ditampilkan <b>sekali</b>. Berikan secara pribadi (mis. WhatsApp), bukan di grup.</div>
      <div class="kunci-box" id="infoLogin" style="white-space:pre-wrap">${esc(teks)}</div>`,
    aksi: [{ label: 'Salin', onClick: () => salin(teks) }, { label: 'Selesai', kelas: 'primary' }],
  });
}

async function hPengguna(el) {
  el.innerHTML = `${head('Pengguna', 'Tambah pengguna di sini: email, nama, peran, dan kata sandi sementara. Pengguna wajib membuat kata sandi sendiri saat login pertama. Tidak ada email yang dikirim.', '<button class="btn primary" id="pgTambah">+ Tambah pengguna</button>')}
    <div class="card"><div class="card-head"><div class="muted small" id="pgJumlah"></div>
      <label class="row small" style="gap:6px"><input type="checkbox" id="pgNonaktif" ${S.pgNonaktif ? 'checked' : ''}>Tampilkan nonaktif</label></div>
      <div id="pgDaftar"></div></div>`;
  $('#pgNonaktif', el).addEventListener('change', (e) => { S.pgNonaktif = e.target.checked; muat(); });
  async function muat() {
    const semua = await rpc('daftar_pengguna');
    const nNonaktif = semua.filter((r) => !r.aktif).length;
    const rows = S.pgNonaktif ? semua : semua.filter((r) => r.aktif);
    $('#pgJumlah', el).textContent = `${num(semua.length - nNonaktif)} pengguna aktif${nNonaktif ? ` · ${num(nNonaktif)} nonaktif${S.pgNonaktif ? '' : ' (disembunyikan)'}` : ''}`;
    const box = $('#pgDaftar', el);
    box.innerHTML = tabel([{ k: 'nama', judul: 'Nama', fmt: (v) => `<b>${esc(v)}</b>` }, { k: 'email', judul: 'Email' }, { k: 'peran', judul: 'Peran', fmt: (v) => esc(LABEL_PERAN[v] || v) },
      { k: 'kode_toko', judul: 'Toko', fmt: (v, r) => (v ? `${esc(v)}${(r.toko_lain || []).length ? ` <span class="muted">+ ${esc(r.toko_lain.join(', '))}</span>` : ''}` : '-') },
      { k: 'aktif', judul: 'Status', fmt: (v, r) => `<span class="pill ${v ? 'ok' : ''}">${v ? 'Aktif' : 'Nonaktif'}</span>${r.wajib_ganti_sandi ? ' <span class="pill warn">Belum ganti sandi</span>' : ''}` }],
    rows, { klik: true });
    onBaris(box, rows, form);
  }
  function form(u) {
    const baru = !u;
    u = u || { aktif: true, peran: 'admin_kantor' };
    const aksi = [];
    if (!baru && u.id !== S.profil.id) aksi.push({ label: 'Hapus', kelas: 'danger', onClick: ({ tutup }) => { tutup(); hapus(u); } });
    aksi.push({ label: 'Batal' });
    if (!baru && u.id !== S.profil.id) aksi.push({ label: 'Reset kata sandi', onClick: ({ tutup }) => { tutup(); resetSandi(u); } });
    aksi.push({ label: baru ? 'Tambah' : 'Simpan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
      const pr = $('#uPeran', m).value;
      const data = { email: $('#uEmail', m).value.trim(), nama: $('#uNama', m).value.trim(), peran: pr, kode_toko: PERAN_TOKO.includes(pr) ? $('#uToko', m).value : null };
      // Toko tambahan (akun toko saja); toko utama tidak ikut
      const tokoLain = PERAN_TOKO.includes(pr) ? [...m.querySelectorAll('.uTokoLain:checked')].map((c) => c.value).filter((k) => k !== data.kode_toko) : null;
      if (tokoLain) data.toko_lain = tokoLain;
      if (baru) {
        const sandi = $('#uSandi', m).value.trim();
        const r = await panggilFungsi('pengguna', { aksi: 'buat', ...data, sandi });
        tutup(); muat();
        infoLogin(`Pengguna ${data.nama} ditambahkan`, r.email, sandi);
        return;
      }
      await rpc('atur_pengguna', { p_email: data.email, p_nama: data.nama, p_peran: pr, p_kode_toko: data.kode_toko, p_aktif: $('#uAktif', m).value === '1',
        ...(tokoLain ? { p_toko_lain: tokoLain } : {}) });
      tutup(); toast('Pengguna disimpan.'); muat();
    } });
    modal({
      judul: baru ? 'Tambah pengguna' : `Ubah ${u.email}`,
      isi: `<form class="form" onsubmit="return false"><label class="f">Email (untuk login)<input id="uEmail" type="email" value="${esc(u.email || '')}" ${baru ? '' : 'readonly'}></label>
        <label class="f">Nama<input id="uNama" value="${esc(u.nama || '')}"></label>
        <div class="grid g2"><label class="f">Peran<select id="uPeran">${Object.entries(LABEL_PERAN).map(([k, l]) => `<option value="${k}" ${k === u.peran ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label class="f" id="uTokoL">Toko utama${pilihToko('uToko', u.kode_toko || '', '')}</label></div>
        <div class="f" id="uTokoLainL"><span>Toko lain di akun ini (boleh lebih dari satu)</span>
          <div class="row" style="flex-wrap:wrap;gap:4px 14px;margin-top:4px">${S.toko.map((t) => `<label class="row small" style="gap:5px" data-kode="${esc(t.kode)}"><input type="checkbox" class="uTokoLain" value="${esc(t.kode)}" ${(u.toko_lain || []).includes(t.kode) ? 'checked' : ''}>${esc(t.kode)} · ${esc(t.nama)}</label>`).join('')}</div></div>
        ${baru ? `<label class="f">Kata sandi sementara<div class="row"><input id="uSandi" value="${acakSandi()}" minlength="8" style="flex:1" autocomplete="off"><button class="btn sm" type="button" id="uAcak">Acak</button></div></label>`
    : `<label class="f">Status<select id="uAktif"><option value="1" ${u.aktif ? 'selected' : ''}>Aktif</option><option value="0" ${u.aktif ? '' : 'selected'}>Nonaktif</option></select></label>`}
        <p class="muted small" style="margin:0">Owner: semua menu, menyetujui PO, membuat kunci toko. Admin / gudang / purchasing: semua menu kantor. Pemilik toko: hanya data tokonya. Pemilik toko + Keuangan: seperti pemilik toko, ditambah menu Keuangan tokonya (boleh mengisi &amp; mengubah). Akun toko bisa memegang beberapa toko (Toko lain). Staf toko: hanya Stok &amp; Barang dan laporan Mutasi Item, Penerimaan, Retur tokonya — tanpa penjualan &amp; uang. AR: hanya Keuangan → Faktur &amp; Pembayaran (mencatat dan membagi pembayaran ke pemasok).</p></form>`,
      onBuka: (m) => {
        const ubah = () => {
          const toko = PERAN_TOKO.includes($('#uPeran', m).value);
          $('#uTokoL', m).classList.toggle('hidden', !toko);
          $('#uTokoLainL', m).classList.toggle('hidden', !toko);
          // Toko utama tidak bisa dicentang lagi sebagai toko lain
          for (const l of m.querySelectorAll('#uTokoLainL label[data-kode]')) l.classList.toggle('hidden', l.dataset.kode === $('#uToko', m).value);
        };
        $('#uPeran', m).addEventListener('change', ubah);
        $('#uToko', m).addEventListener('change', ubah);
        ubah();
        if (baru) $('#uAcak', m).addEventListener('click', () => { $('#uSandi', m).value = acakSandi(); });
      },
      aksi,
    });
  }
  // Hapus permanen hanya bila belum punya riwayat; bila sudah, tawarkan Nonaktifkan (riwayat tetap utuh)
  async function hapus(u) {
    if (!(await konfirmasi(`Hapus ${u.nama}`, `Akun <b>${esc(u.email)}</b> dihapus permanen dan tidak bisa login lagi. Pengguna yang sudah punya riwayat
      (menyetujui SO, membuat PO, mengimpor surat jalan, …) tidak bisa dihapus, hanya dinonaktifkan.`, 'Hapus', true))) return;
    try {
      await panggilFungsi('pengguna', { aksi: 'hapus', email: u.email });
      toast(`${u.nama} dihapus.`);
      muat();
    } catch (e) {
      if (e.status !== 409) { toast(pesanError(e), 'bad'); return; }
      modal({
        judul: `${u.nama} tidak bisa dihapus`,
        isi: `<p style="margin:0" id="pgAlasan">${esc(e.message)}</p>`,
        aksi: [{ label: 'Tutup' }, ...(u.aktif ? [{ label: 'Nonaktifkan', kelas: 'danger', onClick: async ({ tutup }) => {
          await rpc('atur_pengguna', { p_email: u.email, p_nama: u.nama, p_peran: u.peran, p_kode_toko: u.kode_toko, p_aktif: false });
          tutup(); toast(`${u.nama} dinonaktifkan.`); muat();
        } }] : [])],
      });
    }
  }
  function resetSandi(u) {
    modal({
      judul: `Reset kata sandi ${u.nama}`,
      isi: `<p style="margin-top:0">${esc(u.email)} akan masuk dengan kata sandi sementara ini, lalu wajib membuat kata sandi sendiri. Kata sandi lamanya tidak berlaku lagi.</p>
        <label class="f">Kata sandi sementara<div class="row"><input id="rsSandi" value="${acakSandi()}" minlength="8" style="flex:1" autocomplete="off"><button class="btn sm" type="button" id="rsAcak">Acak</button></div></label>`,
      onBuka: (m) => $('#rsAcak', m).addEventListener('click', () => { $('#rsSandi', m).value = acakSandi(); }),
      aksi: [{ label: 'Batal' }, { label: 'Reset', kelas: 'danger', onClick: async ({ tutup, el: m }) => {
        const sandi = $('#rsSandi', m).value.trim();
        await panggilFungsi('pengguna', { aksi: 'reset_sandi', email: u.email, sandi });
        tutup(); muat();
        infoLogin(`Kata sandi ${u.nama} direset`, u.email, sandi);
      } }],
    });
  }
  $('#pgTambah', el).addEventListener('click', () => form(null));
  await muat();
}

// ---------------------------------------------------------------- Asisten AI
function markdown(teks) {
  const baris = esc(teks).split('\n');
  const out = [];
  const inline = (s) => s.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])_([^_]+)_(?=[\s).,]|$)/g, '$1<i>$2</i>').replace(/(^|[\s(])\*([^*]+)\*(?=[\s).,]|$)/g, '$1<i>$2</i>');
  for (let i = 0; i < baris.length; i++) {
    const b = baris[i];
    if (/^\s*\|.*\|\s*$/.test(b) && i + 1 < baris.length && /^\s*\|[\s:|-]+\|\s*$/.test(baris[i + 1])) {
      const sel = (x) => x.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
      const h = sel(b);
      i += 2;
      const rows = [];
      while (i < baris.length && /^\s*\|.*\|\s*$/.test(baris[i])) rows.push(sel(baris[i++]));
      i--;
      out.push(`<table><thead><tr>${h.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
    } else if (/^\s*[-*] /.test(b)) {
      const items = [];
      while (i < baris.length && /^\s*[-*] /.test(baris[i])) items.push(inline(baris[i++].replace(/^\s*[-*] /, '')));
      i--;
      out.push(`<ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul>`);
    } else if (/^#{1,4} /.test(b)) {
      out.push(`<p><b>${inline(b.replace(/^#+ /, ''))}</b></p>`);
    } else if (b.trim()) {
      out.push(`<p>${inline(b)}</p>`);
    }
  }
  return out.join('');
}

function riwayatTampil(pesan) {
  const out = [];
  const teks = (c) => c.filter((x) => x.type === 'text').map((x) => x.text).join('\n').trim();
  for (const m of pesan || []) {
    if (m.role === 'user' && typeof m.content === 'string') out.push({ dari: 'pengguna', teks: m.content.replace(/^\[Konteks\][^\n]*\n\n/, '') });
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      const t = teks(m.content);
      if (t && !m.content.some((b) => b.type === 'tool_use')) out.push({ dari: 'asisten', teks: t });
    }
  }
  return out;
}

const NAMA_ALAT = { daftar_toko: 'daftar toko', ringkasan_penjualan: 'ringkasan penjualan', penjualan_harian: 'penjualan harian', produk_terlaris: 'produk terlaris',
  tren_produk: 'tren produk', analisa_abc: 'analisa ABC', cari_stok: 'stok', stok_lambat: 'stok lambat', usulan_beli: 'usulan beli', status_surat_jalan: 'surat jalan',
  selisih_stok_opname: 'selisih SO' };

async function hAsisten(el) {
  el.innerHTML = `${head('Asisten AI', `Tanya tentang ${tanpaPenjualan() ? '' : 'penjualan, '}stok, surat jalan, atau pembelian. Jawaban diambil dari data mother base dengan hak akses Anda.`)}
    <div class="chat-layout"><div class="card"><div class="card-head"><h2>Percakapan</h2><button class="btn sm primary" id="aiBaru">+ Baru</button></div><div class="chat-list" id="aiList"></div></div>
    <div class="card chat-panel"><div class="chat-msgs" id="aiMsgs"></div><div class="saran" id="aiSaran"></div>
      <form class="chat-input" id="aiForm"><textarea id="aiInput" rows="2" placeholder="Tulis pertanyaan…" aria-label="Pertanyaan"></textarea><button class="btn primary" id="aiKirim">Kirim</button></form></div></div>`;
  let aktif = null; // { id }
  let pending = null;
  const SARAN = [...(tanpaPenjualan() ? ['Stok barang apa yang perlu diisi ke display?'] : ['Produk apa yang naik minggu ini?', 'Bandingkan omzet semua toko bulan ini']),
    'Barang apa yang stoknya lambat di TRP?', 'Jelaskan usulan beli saat ini', 'Surat jalan mana yang bermasalah?'];

  async function daftar() {
    const rows = await q(sb.from('ai_percakapan').select('id,judul,mode,diubah_at').order('diubah_at', { ascending: false }).limit(50));
    $('#aiList', el).innerHTML = rows.length ? rows.map((r) => `<button data-id="${r.id}" class="${aktif && aktif.id === r.id ? 'aktif' : ''}"><div>${esc(r.judul || 'Tanpa judul')}</div>
      <div class="muted small">${esc(relatif(r.diubah_at))}</div></button>`).join('') : '<div class="muted small">Belum ada percakapan.</div>';
  }
  function render(list) {
    const box = $('#aiMsgs', el);
    box.innerHTML = list.length ? list.map((m) => (m.dari === 'pengguna' ? `<div class="msg pengguna">${esc(m.teks)}</div>`
      : `<div class="msg asisten">${markdown(m.teks)}${m.alat && m.alat.length ? `<div class="alat">Data: ${m.alat.map((a) => esc(NAMA_ALAT[a.nama] || a.nama) + (a.error ? ' (gagal)' : '')).join(', ')}</div>` : ''}</div>`)).join('')
      : '<div class="kosong">Mulai dengan pertanyaan, atau pilih salah satu contoh di bawah.</div>';
    box.scrollTop = box.scrollHeight;
    $('#aiSaran', el).innerHTML = list.length ? '' : SARAN.map((s) => `<button type="button">${esc(s)}</button>`).join('');
  }
  let tampilan = [];
  async function buka(id) {
    const [r] = await q(sb.from('ai_percakapan').select('*').eq('id', id).limit(1));
    aktif = { id: r.id };
    tampilan = riwayatTampil(r.pesan);
    render(tampilan);
    daftar();
  }
  async function kirim(pesan) {
    if (pending || !pesan.trim()) return;
    tampilan.push({ dari: 'pengguna', teks: pesan });
    render(tampilan);
    $('#aiMsgs', el).insertAdjacentHTML('beforeend', '<div class="msg asisten muted" id="aiTunggu">Sedang mencari jawaban…</div>');
    $('#aiKirim', el).disabled = true;
    pending = sb.functions.invoke('asisten', { body: { pesan, percakapan_id: aktif && aktif.id } });
    try {
      const { data, error } = await pending;
      if (error) {
        let msg = error.message;
        try { const j = await error.context.json(); msg = j.error || msg; } catch (_) { /* bukan JSON */ }
        throw new Error(msg);
      }
      aktif = { id: data.percakapan_id };
      tampilan.push({ dari: 'asisten', teks: data.jawaban || '(tidak ada jawaban)', alat: data.alat });
      render(tampilan);
      daftar();
    } catch (e) {
      tampilan.pop();
      render(tampilan);
      $('#aiInput', el).value = pesan;
      toast(pesanError(e), 'bad');
    } finally {
      pending = null;
      $('#aiKirim', el).disabled = false;
    }
  }
  $('#aiForm', el).addEventListener('submit', (e) => { e.preventDefault(); const v = $('#aiInput', el).value; $('#aiInput', el).value = ''; kirim(v); });
  $('#aiInput', el).addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#aiForm', el).requestSubmit(); } });
  $('#aiSaran', el).addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) kirim(b.textContent); });
  $('#aiList', el).addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) buka(b.dataset.id).catch((err) => toast(pesanError(err), 'bad')); });
  $('#aiBaru', el).addEventListener('click', () => { aktif = null; tampilan = []; render(tampilan); daftar(); $('#aiInput', el).focus(); });

  await daftar();
  render(tampilan);
}

// ================================================================ Kerangka aplikasi
// ---------------------------------------------------------------- Keuangan (uji coba Pamulang)
// Neraca, Laba Rugi, Jurnal, Buku Besar, Bank, Faktur & Pembayaran, Persediaan, dan saldo awal. Jurnal penjualan, deposit pesanan,
// mutasi bank, faktur, pembayaran, dan HPP (bila dinyalakan owner) dihitung otomatis; jurnal manual dan saldo awal disimpan. Owner & admin kantor; saldo awal, pengaturan, batal jurnal / upload: owner.
const SUMBER_JURNAL = { penjualan: ['info', 'Penjualan'], pesanan: ['info', 'Deposit pesanan'], bank: ['info', 'Mutasi bank'], faktur: ['info', 'Faktur pemasok'], pembayaran: ['info', 'Bayar pemasok'], persediaan: ['info', 'HPP & persediaan'], aset: ['info', 'Aset tetap'], memorial: ['', 'Manual'], saldo_awal: ['ok', 'Saldo awal'] };
// Rekening bank toko (akun) dan rupiah dengan sen untuk mutasi bank
const REK_BANK = [['1103', 'BCA'], ['1104', 'BTN']];
const rpSen = (v) => (v === null || v === undefined || v === '' ? '-' : `Rp ${new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(Number(v))}`);

function unduhXlsxAoa(nama, lembar) {
  const wb = XLSX.utils.book_new();
  for (const [judul, aoa, lebar] of lembar) {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    if (lebar) ws['!cols'] = lebar.map((w) => ({ wch: w }));
    XLSX.utils.book_append_sheet(wb, ws, judul.slice(0, 31));
  }
  XLSX.writeFile(wb, nama);
}

async function hKeuangan(el) {
  const daftar = await rpc('keuangan_toko_aktif');
  if (!daftar.length) {
    el.innerHTML = `${head('Keuangan')}<div class="card"><div class="kosong">Belum ada toko yang pembukuannya aktif.</div></div>`;
    return;
  }
  const f = S.keuangan || (S.keuangan = { toko: daftar[0].kode_toko, tab: isAR() ? 'faktur' : 'neraca', per: hariIni(), akun: '1101', nol: false, sumber: '', rek: '', status: 'belum',
    ap: 'ringkas', apStatus: 'terbuka', apPemasok: '' });
  Object.assign(f, { ps: f.ps || 'ringkas', psFilter: f.psFilter || 'berstok', psCari: f.psCari || '' });
  if (!daftar.some((t) => t.kode_toko === f.toko)) f.toko = daftar[0].kode_toko;
  if (isAR()) f.tab = 'faktur';
  const akunList = isAR() ? [] : S.akunKeuangan || (S.akunKeuangan = await rpc('keuangan_daftar_akun'));
  const info = () => daftar.find((t) => t.kode_toko === f.toko);
  const labelToko = () => `${f.toko} ${info().nama}`;
  const akunNama = (k) => { const a = akunList.find((x) => x.kode === k); return a ? a.nama : k; };
  const TAB = isAR() ? [['faktur', 'Faktur & Pembayaran']]
    : [['neraca', 'Neraca'], ['labarugi', 'Laba Rugi'], ['jurnal', 'Jurnal'], ['bukubesar', 'Buku Besar'], ['bank', 'Bank'], ['faktur', 'Faktur & Pembayaran'], ['persediaan', 'Persediaan'], ['aset', 'Aset Tetap'], ['pengaturan', 'Saldo awal & pengaturan']];

  el.innerHTML = `${head('Keuangan', isAR() ? 'Faktur pemasok dari Accurate, pembayaran ke pemasok, dan pembagiannya ke faktur.'
    : 'Neraca, laba rugi, jurnal, dan buku besar per toko. Penjualan dan deposit pesanan dari Trizone, mutasi bank, faktur & pembayaran pemasok, HPP & nilai persediaan, serta penyusutan aset tetap dijurnal otomatis; transaksi lain dicatat lewat jurnal manual.',
    `<select id="kuToko" aria-label="Toko">${daftar.map((t) => `<option value="${esc(t.kode_toko)}" ${t.kode_toko === f.toko ? 'selected' : ''}>${esc(t.kode_toko)} · ${esc(t.nama)}</option>`).join('')}</select>`)}
    ${tabs('kuTab', TAB, f.tab)}
    <div id="kuInfo"></div>
    <div class="card"><div class="card-head"><div><h2 id="kuJudul"></h2><div class="muted small" id="kuSub"></div></div><div class="row" id="kuKontrol"></div></div>
      <div id="kuIsi"><div class="kosong">Memuat…</div></div></div>`;
  let urut = 0;
  let unduh = null;

  function tampilInfo() {
    const t = info();
    $('#kuInfo', el).innerHTML = t.saldo_awal_ada || isAR() ? ''
      : `<div class="alert warn" style="margin-bottom:14px">Saldo awal ${esc(t.nama)} per ${esc(fmtTgl(t.tanggal_mulai))} belum diisi. Neraca baru lengkap setelah saldo awal (kas, bank, persediaan, utang) diisi di tab <b>Saldo awal &amp; pengaturan</b>.</div>`;
  }

  function pilihTab(t) {
    f.tab = t;
    $$('#kuTab button', el).forEach((x) => { x.classList.toggle('aktif', x.dataset.t === t); x.setAttribute('aria-selected', x.dataset.t === t); });
    tampil();
  }
  pasangTabs(el, 'kuTab', (t) => { f.tab = t; tampil(); });
  $('#kuToko', el).addEventListener('change', (e) => { f.toko = e.target.value; tampilInfo(); tampil(); });

  const cekNol = () => `<label class="row small muted" style="gap:6px"><input type="checkbox" id="kuNol" ${f.nol ? 'checked' : ''}> Tampilkan akun bersaldo 0</label>`;
  const tombolUnduh = '<button class="btn sm" id="kuUnduh">Unduh Excel</button>';

  // Kontrol di kepala kartu sesuai tab, lalu muat isinya
  function tampil() {
    const k = $('#kuKontrol', el);
    unduh = null;
    if (f.tab === 'neraca') {
      k.innerHTML = `${cekNol()}<span class="muted small">Per</span><input type="date" id="kuPer" value="${esc(f.per)}" aria-label="Per tanggal">${tombolUnduh}`;
      $('#kuPer', el).addEventListener('change', (e) => { f.per = e.target.value || hariIni(); muat(); });
    } else if (f.tab === 'labarugi') {
      k.innerHTML = `${cekNol()}${kontrolPeriode()}${tombolUnduh}`;
      pasangPeriode(el, muat);
    } else if (f.tab === 'jurnal') {
      k.innerHTML = `<select id="kuSumber" aria-label="Jenis jurnal"><option value="">Semua jurnal</option><option value="otomatis">Otomatis (penjualan, deposit, bank, faktur, HPP, aset tetap)</option>
          <option value="manual">Manual &amp; saldo awal</option></select>${kontrolPeriode()}<button class="btn sm primary" id="kuBaru">Jurnal manual baru</button>${tombolUnduh}`;
      $('#kuSumber', el).value = f.sumber;
      $('#kuSumber', el).addEventListener('change', (e) => { f.sumber = e.target.value; muat(); });
      $('#kuBaru', el).addEventListener('click', () => formJurnal());
      pasangPeriode(el, muat);
    } else if (f.tab === 'bukubesar') {
      k.innerHTML = `<select id="kuAkun" aria-label="Akun">${akunList.map((a) => `<option value="${esc(a.kode)}" ${a.kode === f.akun ? 'selected' : ''}>${esc(a.kode)} · ${esc(a.nama)}</option>`).join('')}</select>
        ${kontrolPeriode()}${tombolUnduh}`;
      $('#kuAkun', el).addEventListener('change', (e) => { f.akun = e.target.value; muat(); });
      pasangPeriode(el, muat);
    } else if (f.tab === 'bank') {
      if (!REK_BANK.some(([a]) => a === f.rek)) f.rek = info().akun_transfer || '1103';
      k.innerHTML = `<select id="kuRek" aria-label="Rekening">${REK_BANK.map(([a, b]) => `<option value="${a}" ${a === f.rek ? 'selected' : ''}>${a} · Bank ${b}</option>`).join('')}</select>
        <select id="kuStatus" aria-label="Tampilkan"><option value="belum">Belum diberi akun</option><option value="semua">Semua mutasi</option><option value="kasir">Transfer pembeli (dari kasir)</option></select>
        <span id="kuPeriodeBank" class="row" style="gap:6px">${kontrolPeriode()}</span>
        <button class="btn sm" id="kuAturan">Aturan akun</button><button class="btn sm primary" id="kuUpload">Upload mutasi</button>${tombolUnduh}`;
      $('#kuStatus', el).value = f.status;
      $('#kuPeriodeBank', el).hidden = f.status === 'belum';
      $('#kuRek', el).addEventListener('change', (e) => { f.rek = e.target.value; muat(); });
      $('#kuStatus', el).addEventListener('change', (e) => { f.status = e.target.value; $('#kuPeriodeBank', el).hidden = f.status === 'belum'; muat(); });
      $('#kuAturan', el).addEventListener('click', () => daftarAturan());
      $('#kuUpload', el).addEventListener('click', () => formUpload());
      pasangPeriode(el, muat);
    } else if (f.tab === 'faktur') {
      kontrolFaktur(k);
    } else if (f.tab === 'persediaan') {
      kontrolPersediaan(k);
    } else if (f.tab === 'aset') {
      k.innerHTML = `<span class="muted small">Per</span><input type="date" id="atPer" value="${esc(f.per)}" aria-label="Per tanggal">
        <button class="btn sm primary" id="atBaru">Tambah aset</button>${tombolUnduh}`;
      $('#atPer', el).addEventListener('change', (e) => { f.per = e.target.value || hariIni(); muat(); });
      $('#atBaru', el).addEventListener('click', () => formAset());
    } else {
      k.innerHTML = '';
    }
    const n = $('#kuNol', el);
    if (n) n.addEventListener('change', (e) => { f.nol = e.target.checked; muat(); });
    const u = $('#kuUnduh', el);
    if (u) u.addEventListener('click', () => (unduh ? unduh() : toast('Tunggu data selesai dimuat.')));
    muat();
  }

  async function muat() {
    const box = $('#kuIsi', el);
    if (!box) return;
    const n = ++urut;
    const masih = () => n === urut && box.isConnected;
    box.innerHTML = '<div class="kosong">Memuat…</div>';
    $('#kuSub', el).textContent = '';
    unduh = null;
    try {
      if (f.tab === 'neraca') await muatNeraca(box, masih);
      else if (f.tab === 'labarugi') await muatLabaRugi(box, masih);
      else if (f.tab === 'jurnal') await muatJurnal(box, masih);
      else if (f.tab === 'bukubesar') await muatBukuBesar(box, masih);
      else if (f.tab === 'bank') await muatBank(box, masih);
      else if (f.tab === 'faktur') await muatFaktur(box, masih);
      else if (f.tab === 'persediaan') await muatPersediaan(box, masih);
      else if (f.tab === 'aset') await muatAset(box, masih);
      else await muatPengaturan(box, masih);
    } catch (e) { if (masih()) box.innerHTML = `<div class="kosong">${esc(pesanError(e))}</div>`; }
  }

  // Satu sisi laporan bertingkat: kelompok → akun → jumlah
  const barisAkun = (a) => `<tr class="${a.kode ? 'klik' : ''}" ${a.kode ? `data-akun="${esc(a.kode)}" tabindex="0" title="Buka buku besar"` : ''}>
      <td style="padding-left:22px">${a.kode ? `<span class="mono muted">${esc(a.kode)}</span> ` : ''}${esc(a.nama)}</td><td class="num">${rp(a.nilai)}</td></tr>`;
  const kelompokHtml = (grup) => grup.map((g) => `<tr><td colspan="2"><b>${esc(g.kelompok)}</b></td></tr>${g.akun.map(barisAkun).join('')}
      <tr><td class="muted">Jumlah ${esc(g.kelompok)}</td><td class="num"><b>${rp(g.total)}</b></td></tr>`).join('');
  const total = (judul, v) => `<tr style="background:var(--panel-2)"><td><b>${esc(judul)}</b></td><td class="num"><b>${rp(v)}</b></td></tr>`;

  // Klik akun di laporan → Buku Besar akun itu
  function pasangKlikAkun(box, dari, sampai) {
    box._akunPeriode = { dari, sampai };
    if (box._akunPasang) return;
    box._akunPasang = true;
    const buka = (tr) => {
      if (!box._akunPeriode || !['neraca', 'labarugi'].includes(f.tab)) return;
      f.akun = tr.dataset.akun;
      Object.assign(periode(), { ...box._akunPeriode, pilihan: 'atur' });
      pilihTab('bukubesar');
    };
    box.addEventListener('click', (e) => { const tr = e.target.closest('tr[data-akun]'); if (tr) buka(tr); });
    box.addEventListener('keydown', (e) => { const tr = e.target.closest('tr[data-akun]'); if (tr && e.key === 'Enter') buka(tr); });
  }

  async function muatNeraca(box, masih) {
    const per = f.per;
    const data = await rpc('keuangan_neraca', { p_kode_toko: f.toko, p_per: per });
    if (!masih()) return;
    const ner = MbKeuangan.susunNeraca(data, { tampilNol: f.nol });
    $('#kuJudul', el).textContent = `Neraca ${labelToko()}`;
    $('#kuSub', el).textContent = `Per ${fmtTgl(per)} · pembukuan mulai ${fmtTgl(data.tanggal_mulai)}`;
    box.innerHTML = `${ner.selisih ? `<div class="alert bad" style="margin-bottom:12px">Neraca belum seimbang: selisih ${rp(ner.selisih)}. Periksa saldo awal dan jurnal manual.</div>`
      : '<div class="alert ok" style="margin-bottom:12px">Neraca seimbang: jumlah aset sama dengan jumlah liabilitas dan ekuitas.</div>'}
      ${per < data.tanggal_mulai ? '<div class="alert warn" style="margin-bottom:12px">Tanggal ini sebelum pembukuan dimulai.</div>' : ''}
      <div class="grid g2">
        <div class="tbl-wrap"><table class="tbl"><tbody><tr><td colspan="2"><b>ASET</b></td></tr>${kelompokHtml(ner.aset)}${total('JUMLAH ASET', ner.totalAset)}</tbody></table></div>
        <div class="tbl-wrap"><table class="tbl"><tbody><tr><td colspan="2"><b>LIABILITAS</b></td></tr>${kelompokHtml(ner.liabilitas)}${total('JUMLAH LIABILITAS', ner.totalLiabilitas)}
          <tr><td colspan="2"><b>EKUITAS</b></td></tr>${kelompokHtml(ner.ekuitas)}${total('JUMLAH EKUITAS', ner.totalEkuitas)}
          ${total('JUMLAH LIABILITAS DAN EKUITAS', ner.totalKanan)}</tbody></table></div>
      </div>
      <p class="muted small" style="margin-bottom:0">Klik akun untuk melihat buku besarnya. Bank BCA dan BTN mengikuti mutasi yang diupload di tab Bank. ${info().hpp_otomatis ? 'Persediaan mengikuti hitungan di tab Persediaan (stok Trizone × harga pokok).' : 'Persediaan = saldo awal + faktur pemasok, sampai owner menyalakan jurnal HPP otomatis di tab Persediaan.'}</p>`;
    pasangKlikAkun(box, data.tanggal_mulai, per);
    unduh = () => unduhXlsxAoa(`Neraca_${f.toko}_${per}.xlsx`, [['Neraca', MbKeuangan.aoaNeraca(ner, { toko: labelToko(), per: fmtTgl(per) }), [8, 48, 18]]]);
  }

  async function muatLabaRugi(box, masih) {
    const p = periode();
    const data = await rpc('keuangan_laba_rugi', { p_kode_toko: f.toko, p_dari: p.dari, p_sampai: p.sampai });
    if (!masih()) return;
    const lr = MbKeuangan.susunLabaRugi(data, { tampilNol: f.nol });
    $('#kuJudul', el).textContent = `Laba Rugi ${labelToko()}`;
    $('#kuSub', el).textContent = `${fmtTgl(p.dari)} – ${fmtTgl(p.sampai)}${p.dari < data.tanggal_mulai ? ` · pembukuan mulai ${fmtTgl(data.tanggal_mulai)}` : ''}`;
    const bag = (judul, b) => `<tr><td colspan="2"><b>${esc(judul)}</b></td></tr>${b.akun.map(barisAkun).join('')}
      <tr><td class="muted">Jumlah ${esc(judul)}</td><td class="num"><b>${rp(b.total)}</b></td></tr>`;
    box.innerHTML = `<div class="alert ${lr.cocok ? 'ok' : 'warn'}" style="margin-bottom:12px">Penjualan Toko di jurnal ${rp(lr.penjualanJurnal)} · omzet di menu Penjualan ${rp(lr.omzetPenjualan)}
        ${lr.cocok ? '(sama)' : '(berbeda, coba muat ulang)'}</div>
      <div class="tbl-wrap" style="max-width:720px"><table class="tbl"><tbody>
        ${bag('Pendapatan', lr.pendapatan)}${bag('Harga Pokok Penjualan', lr.hpp)}${total('LABA KOTOR', lr.labaKotor)}
        ${bag('Biaya Operasional', lr.biaya)}${total('LABA USAHA', lr.labaUsaha)}
        ${bag('Pendapatan Lain', lr.lain)}${total('LABA SEBELUM PAJAK', lr.labaSebelumPajak)}
        ${bag('Pajak Penghasilan', lr.pajak)}${total('LABA BERSIH', lr.labaBersih)}
      </tbody></table></div>
      <p class="muted small" style="margin-bottom:0">${info().hpp_otomatis ? 'HPP dihitung per bulan dari nilai persediaan (tab Persediaan); bulan berjalan dihitung sampai tanggal akhir periode.'
        : 'HPP belum dijurnal: owner bisa menyalakan jurnal HPP otomatis di tab Persediaan setelah harga pokok barang dicek. Sampai saat itu laba di sini masih sementara.'}</p>`;
    pasangKlikAkun(box, p.dari, p.sampai);
    unduh = () => unduhXlsxAoa(`LabaRugi_${f.toko}_${p.dari}_${p.sampai}.xlsx`,
      [['Laba Rugi', MbKeuangan.aoaLabaRugi(lr, { toko: labelToko(), dari: fmtTgl(p.dari), sampai: fmtTgl(p.sampai) }), [8, 48, 18]]]);
  }

  async function muatJurnal(box, masih) {
    const p = periode();
    const semua = await rpc('keuangan_jurnal', { p_kode_toko: f.toko, p_dari: p.dari, p_sampai: p.sampai });
    if (!masih()) return;
    const rows = semua.filter((j) => !f.sumber || (f.sumber === 'otomatis' ? !j.jurnal_id : !!j.jurnal_id));
    const aktif = rows.filter((j) => !j.batal);
    const td = aktif.reduce((s, j) => s + j.baris.reduce((a, b) => a + Number(b.debit), 0), 0);
    const tk = aktif.reduce((s, j) => s + j.baris.reduce((a, b) => a + Number(b.kredit), 0), 0);
    $('#kuJudul', el).textContent = `Jurnal ${labelToko()}`;
    $('#kuSub', el).textContent = `${fmtTgl(p.dari)} – ${fmtTgl(p.sampai)} · ${num(aktif.length)} jurnal · debit ${rp(td)} · kredit ${rp(tk)}`;
    if (!rows.length) { box.innerHTML = '<div class="kosong">Tidak ada jurnal di periode ini.</div>'; return; }
    box.innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Tanggal</th><th>No.</th><th>Akun / keterangan</th><th class="num">Debit</th><th class="num">Kredit</th><th></th></tr></thead><tbody>
      ${rows.map((j, i) => {
        const gaya = j.batal ? ' style="opacity:.55;text-decoration:line-through"' : '';
        const kepala = `<tr style="background:var(--panel-2)"><td>${esc(fmtTgl(j.tanggal))}</td><td><span class="mono">${esc(j.rujukan)}</span></td>
          <td>${pill(SUMBER_JURNAL, j.sumber)} ${esc(j.keterangan || j.baris[0].keterangan)}${j.dibuat_oleh ? ` <span class="muted small">oleh ${esc(j.dibuat_oleh)}</span>` : ''}
            ${j.batal ? `<div><span class="pill bad">Dibatalkan</span> <span class="muted small">${esc(fmtWaktu(j.dibatalkan_at))} · ${esc(j.alasan_batal || '')}</span></div>` : ''}</td>
          <td></td><td></td><td>${j.sumber === 'memorial' && !j.batal && isOwnerKeuangan() ? `<button class="btn sm danger" data-batal="${i}">Batalkan</button>` : ''}</td></tr>`;
        return kepala + j.baris.map((b) => `<tr${gaya}><td></td><td></td><td style="padding-left:${Number(b.kredit) > 0 ? 34 : 18}px"><span class="mono muted">${esc(b.akun)}</span> ${esc(b.nama)}
            ${b.keterangan && b.keterangan !== (j.keterangan || '') && j.sumber !== 'pesanan' ? `<span class="muted small"> · ${esc(b.keterangan)}</span>` : ''}</td>
          <td class="num">${Number(b.debit) ? rp(b.debit) : ''}</td><td class="num">${Number(b.kredit) ? rp(b.kredit) : ''}</td><td></td></tr>`).join('');
      }).join('')}</tbody></table></div>`;
    box.querySelectorAll('[data-batal]').forEach((b) => b.addEventListener('click', () => batalJurnal(rows[Number(b.dataset.batal)])));
    unduh = () => unduhXlsxAoa(`Jurnal_${f.toko}_${p.dari}_${p.sampai}.xlsx`, [['Jurnal', [
      ['Tanggal', 'No.', 'Jenis', 'Keterangan', 'Kode akun', 'Nama akun', 'Debit', 'Kredit', 'Status'],
      ...rows.flatMap((j) => j.baris.map((b) => [j.tanggal, j.rujukan, (SUMBER_JURNAL[j.sumber] || [])[1] || j.sumber, b.keterangan || j.keterangan,
        b.akun, b.nama, Number(b.debit), Number(b.kredit), j.batal ? `Dibatalkan: ${j.alasan_batal || ''}` : ''])),
    ], [11, 14, 14, 40, 9, 32, 15, 15, 24]]]);
  }

  function batalJurnal(j) {
    modal({
      judul: `Batalkan jurnal ${j.rujukan}`,
      isi: `<p style="margin-top:0">${esc(j.keterangan || '')} · ${rp(j.total)}. Jurnal tidak dihapus: tetap tampil dengan tanda dibatalkan.</p>
        <label class="f">Alasan<input id="kuAlasan" placeholder="mis. salah akun, diganti jurnal baru"></label>`,
      aksi: [{ label: 'Tutup' }, { label: 'Batalkan jurnal', kelas: 'danger', onClick: async ({ tutup, el: m }) => {
        const alasan = $('#kuAlasan', m).value.trim();
        if (!alasan) { toast('Isi alasannya dulu.', 'bad'); return; }
        await rpc('keuangan_batal_jurnal', { p_jurnal_id: j.jurnal_id, p_alasan: alasan });
        tutup(); toast('Jurnal dibatalkan.'); muat();
      } }],
    });
  }

  function formJurnal() {
    const t = info();
    const opsi = akunList.filter((a) => a.aktif).map((a) => `<option value="${esc(a.kode)}">${esc(a.kode)} · ${esc(a.nama)}</option>`).join('');
    const baris = () => `<tr><td><select class="jAkun" aria-label="Akun"><option value="">Pilih akun…</option>${opsi}</select></td>
      <td><input class="jCat" placeholder="Catatan (boleh kosong)" aria-label="Catatan"></td>
      <td><input class="jD" inputmode="decimal" style="width:130px;text-align:right" aria-label="Debit"></td>
      <td><input class="jK" inputmode="decimal" style="width:130px;text-align:right" aria-label="Kredit"></td>
      <td><button class="btn ghost sm jHapus" aria-label="Hapus baris">✕</button></td></tr>`;
    const ambil = (m) => $$('#jBaris tr', m).map((tr) => ({ akun: $('.jAkun', tr).value, catatan: $('.jCat', tr).value, debit: $('.jD', tr).value, kredit: $('.jK', tr).value }));
    const hitung = (m) => {
      const c = MbKeuangan.cekJurnal(ambil(m));
      $('#jTotal', m).innerHTML = `Debit <b>${rp(c.debit)}</b> · Kredit <b>${rp(c.kredit)}</b> ${c.selisih ? `<span class="pill warn">selisih ${rp(Math.abs(c.selisih))}</span>` : (c.debit ? '<span class="pill ok">seimbang</span>' : '')}`;
      return c;
    };
    modal({
      judul: `Jurnal manual · ${labelToko()}`, lebar: true,
      isi: `<div class="form"><div class="grid g2">
          <label class="f">Tanggal<input type="date" id="jTgl" value="${esc(hariIni() < t.tanggal_mulai ? t.tanggal_mulai : hariIni())}" min="${esc(t.tanggal_mulai)}"></label>
          <label class="f">Keterangan<input id="jKet" placeholder="mis. Bayar sewa Desember"></label></div>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Akun</th><th>Catatan</th><th class="num">Debit</th><th class="num">Kredit</th><th></th></tr></thead>
          <tbody id="jBaris">${baris()}${baris()}</tbody></table></div>
        <div class="row"><button class="btn sm" id="jTambah">+ Baris</button><span class="small" id="jTotal"></span></div>
        <p class="muted small" style="margin:0">Contoh: bayar listrik tunai → debit 6103 Listrik dan Air, kredit 1101 Kas Besar. Angka boleh ditulis 1.500.000.</p></div>`,
      aksi: [{ label: 'Batal' }, { label: 'Simpan jurnal', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
        const c = hitung(m);
        const ket = $('#jKet', m).value.trim();
        if (!ket) { toast('Isi keterangan jurnal.', 'bad'); return; }
        if (c.error) { toast(c.error, 'bad'); return; }
        const id = await rpc('keuangan_buat_jurnal', { p_kode_toko: f.toko, p_tanggal: $('#jTgl', m).value, p_keterangan: ket, p_baris: c.baris });
        tutup(); toast(`Jurnal JM-${String(id).padStart(5, '0')} disimpan.`); muat();
      } }],
      onBuka: (m) => {
        $('#jTambah', m).addEventListener('click', () => { $('#jBaris', m).insertAdjacentHTML('beforeend', baris()); hitung(m); });
        $('#jBaris', m).addEventListener('click', (e) => { const b = e.target.closest('.jHapus'); if (b && $$('#jBaris tr', m).length > 2) { b.closest('tr').remove(); hitung(m); } });
        $('#jBaris', m).addEventListener('input', () => hitung(m));
        $('#jBaris', m).addEventListener('change', () => hitung(m));
        $('#jKet', m).focus();
      },
    });
  }

  async function muatBukuBesar(box, masih) {
    const p = periode();
    const data = await rpc('keuangan_buku_besar', { p_kode_toko: f.toko, p_akun: f.akun, p_dari: p.dari, p_sampai: p.sampai });
    if (!masih()) return;
    const rows = MbKeuangan.saldoBerjalan(data);
    const labaRugi = ['pendapatan', 'hpp', 'biaya'].includes(data.akun.jenis);
    $('#kuJudul', el).textContent = `Buku Besar ${data.akun.kode} ${data.akun.nama}`;
    $('#kuSub', el).textContent = `${labelToko()} · ${fmtTgl(p.dari)} – ${fmtTgl(p.sampai)} · saldo normal ${data.akun.saldo_normal === 'D' ? 'debit' : 'kredit'}${labaRugi ? ' · saldo dihitung sejak awal tahun' : ''}`;
    const akhir = rows.length ? rows[rows.length - 1].saldo : Number(data.saldo_awal);
    box.innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Tanggal</th><th>No.</th><th>Keterangan</th><th class="num">Debit</th><th class="num">Kredit</th><th class="num">Saldo</th></tr></thead><tbody>
      <tr style="background:var(--panel-2)"><td colspan="5" class="muted">Saldo sebelum ${esc(fmtTgl(p.dari))}</td><td class="num">${rp(data.saldo_awal)}</td></tr>
      ${rows.map((b) => `<tr><td>${esc(fmtTgl(b.tanggal))}</td><td><span class="mono">${esc(b.rujukan)}</span></td><td>${pill(SUMBER_JURNAL, b.sumber)} ${esc(b.keterangan)}</td>
        <td class="num">${Number(b.debit) ? rp(b.debit) : ''}</td><td class="num">${Number(b.kredit) ? rp(b.kredit) : ''}</td><td class="num">${rp(b.saldo)}</td></tr>`).join('')}
      <tr style="background:var(--panel-2)"><td colspan="5"><b>Saldo akhir</b></td><td class="num"><b>${rp(akhir)}</b></td></tr></tbody></table></div>
      ${rows.length ? '' : '<div class="kosong">Tidak ada transaksi di periode ini.</div>'}`;
    unduh = () => unduhXlsxAoa(`BukuBesar_${f.toko}_${data.akun.kode}_${p.dari}_${p.sampai}.xlsx`, [[data.akun.kode, [
      [`Buku Besar ${data.akun.kode} ${data.akun.nama} · ${labelToko()}`], [`${fmtTgl(p.dari)} s/d ${fmtTgl(p.sampai)}`], [],
      ['Tanggal', 'No.', 'Keterangan', 'Debit', 'Kredit', 'Saldo'], ['', '', 'Saldo sebelum periode', '', '', Number(data.saldo_awal)],
      ...rows.map((b) => [b.tanggal, b.rujukan, b.keterangan, Number(b.debit), Number(b.kredit), b.saldo]),
    ], [11, 14, 44, 15, 15, 16]]]);
  }

  async function muatPengaturan(box, masih) {
    const sa = await rpc('keuangan_saldo_awal', { p_kode_toko: f.toko });
    if (!masih()) return;
    const t = info();
    const bolehUbah = isOwnerKeuangan();
    const dis = bolehUbah ? '' : 'disabled';
    const isian = Object.fromEntries(sa.baris.filter((b) => b.akun !== '3102').map((b) => [b.akun, b]));
    const akunNeraca = akunList.filter((a) => ['aset', 'liabilitas', 'ekuitas'].includes(a.jenis) && a.kode !== '3102' && (a.aktif || isian[a.kode]));
    const angka = (v) => (Number(v) ? new Intl.NumberFormat('id-ID').format(Number(v)) : '');
    $('#kuJudul', el).textContent = `Saldo awal & pengaturan ${labelToko()}`;
    $('#kuSub', el).textContent = sa.jurnal_id ? `Saldo awal terakhir disimpan ${fmtWaktu(sa.dibuat_at)}${sa.dibuat_oleh ? ` oleh ${sa.dibuat_oleh}` : ''}` : 'Saldo awal belum diisi';
    box.innerHTML = `${bolehUbah ? '' : '<div class="alert" style="margin-bottom:12px">Hanya owner yang bisa mengubah saldo awal dan pengaturan.</div>'}
      <div class="grid g3" style="margin-bottom:14px">
        <label class="f">Mulai pembukuan<input type="date" id="kuMulai" value="${esc(t.tanggal_mulai)}" ${dis}></label>
        <label class="f">Penjualan Transfer masuk ke<select id="kuTransfer" ${dis}>${['1103', '1104'].map((k) => `<option value="${k}" ${t.akun_transfer === k ? 'selected' : ''}>${k} · ${esc(akunNama(k))}</option>`).join('')}</select></label>
        <div class="f" style="display:grid;align-content:end">${bolehUbah ? '<button class="btn" id="kuSimpanAtur">Simpan pengaturan</button>' : ''}</div>
      </div>
      <p class="muted small">Riwayat stok toko ini disimpan permanen${t.riwayat_stok_sejak ? ` (tersedia sejak ${esc(fmtWaktu(t.riwayat_stok_sejak))})` : ''}, untuk nilai persediaan per tanggal (tab <b>Persediaan</b>).</p>
      <h3 style="margin:16px 0 4px">Saldo awal per ${esc(fmtTgl(t.tanggal_mulai))}</h3>
      <p class="muted small" style="margin-top:0">Isi saldo tiap akun pada hari pembukuan dimulai: kas di laci, saldo bank, nilai persediaan saat buka, inventaris, utang ke pemasok,
        dan <b>Uang Muka Pelanggan</b> = deposit pesanan yang belum diambil. Selisih debit dan kredit otomatis masuk <b>3102 Ekuitas Saldo Awal</b>.</p>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Akun</th><th class="num">Debit</th><th class="num">Kredit</th></tr></thead><tbody id="kuSa">
        ${akunNeraca.map((a) => `<tr data-akun="${esc(a.kode)}"><td><span class="mono muted">${esc(a.kode)}</span> ${esc(a.nama)} <span class="muted small">· ${esc(a.kelompok)}</span></td>
          <td class="num"><input class="saD" inputmode="decimal" style="width:150px;text-align:right" value="${esc(angka(isian[a.kode] && isian[a.kode].debit))}" ${dis} aria-label="Debit ${esc(a.nama)}"></td>
          <td class="num"><input class="saK" inputmode="decimal" style="width:150px;text-align:right" value="${esc(angka(isian[a.kode] && isian[a.kode].kredit))}" ${dis} aria-label="Kredit ${esc(a.nama)}"></td></tr>`).join('')}
        <tr style="background:var(--panel-2)"><td><span class="mono muted">3102</span> Ekuitas Saldo Awal <span class="muted small">(otomatis)</span></td><td class="num" id="kuSaEqD"></td><td class="num" id="kuSaEqK"></td></tr>
        <tr style="background:var(--panel-2)"><td><b>Jumlah</b></td><td class="num"><b id="kuSaTD"></b></td><td class="num"><b id="kuSaTK"></b></td></tr>
      </tbody></table></div>
      <div class="row end" style="margin-top:12px"><span class="small" id="kuSaErr"></span>${bolehUbah ? '<button class="btn primary" id="kuSimpanSa">Simpan saldo awal</button>' : ''}</div>`;
    const ambil = () => $$('#kuSa tr[data-akun]', box).map((tr) => ({ akun: tr.dataset.akun, label: `Akun ${tr.dataset.akun} ${akunNama(tr.dataset.akun)}`, debit: $('.saD', tr).value, kredit: $('.saK', tr).value }));
    const hitung = () => {
      // Akun yang dibiarkan kosong tidak ikut saldo awal
      const c = MbKeuangan.cekJurnal(ambil(), { harusSeimbang: false, lewatiKosong: true });
      const eqD = c.selisih < 0 ? -c.selisih : 0;
      const eqK = c.selisih > 0 ? c.selisih : 0;
      $('#kuSaEqD', box).textContent = eqD ? rp(eqD) : '';
      $('#kuSaEqK', box).textContent = eqK ? rp(eqK) : '';
      $('#kuSaTD', box).textContent = rp(c.debit + eqD);
      $('#kuSaTK', box).textContent = rp(c.kredit + eqK);
      $('#kuSaErr', box).innerHTML = c.error ? `<span class="pill bad">${esc(c.error)}</span>` : '';
      return c;
    };
    hitung();
    $('#kuSa', box).addEventListener('input', hitung);
    if (!bolehUbah) return;
    $('#kuSimpanAtur', box).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
      const mulai = $('#kuMulai', box).value;
      if (mulai !== t.tanggal_mulai && !(await konfirmasi('Ubah tanggal mulai?', `Pembukuan ${esc(t.nama)} akan dihitung mulai ${esc(fmtTgl(mulai))}. Saldo awal ikut pindah ke tanggal itu.`, 'Ubah'))) return;
      await rpc('keuangan_atur_toko', { p_kode_toko: f.toko, p_tanggal_mulai: mulai, p_akun_transfer: $('#kuTransfer', box).value });
      Object.assign(t, { tanggal_mulai: mulai, akun_transfer: $('#kuTransfer', box).value });
      toast('Pengaturan disimpan.');
      muat();
    }));
    $('#kuSimpanSa', box).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
      const c = hitung();
      if (c.error) { toast(c.error, 'bad'); return; }
      const ok = await konfirmasi('Simpan saldo awal?', c.selisih
        ? `Selisih ${esc(rp(Math.abs(c.selisih)))} akan dicatat di Ekuitas Saldo Awal. Saldo awal sebelumnya tetap tercatat sebagai dibatalkan.`
        : 'Saldo awal sebelumnya tetap tercatat sebagai dibatalkan.', 'Simpan');
      if (!ok) return;
      await rpc('keuangan_simpan_saldo_awal', { p_kode_toko: f.toko, p_baris: c.baris });
      t.saldo_awal_ada = c.baris.length > 0;
      tampilInfo();
      toast('Saldo awal disimpan.');
      muat();
    }));
  }

  // ------------------------------------------------ Tab Bank: rekonsiliasi, mutasi & akun lawan, upload, aturan akun
  const namaRek = (a) => `Bank ${(REK_BANK.find(([k]) => k === a) || [a, a])[1]}`;
  // Pilihan akun lawan mutasi: akun aktif selain 1199 dan rekening itu sendiri
  const opsiLawan = (rek, { kasir = true, otomatis = false, kosong = 'Pilih akun…' } = {}) => `<option value="">${esc(kosong)}</option>
    ${kasir ? '<option value="KASIR">Sudah dicatat dari kasir (transfer pembeli)</option>' : ''}
    ${otomatis ? '<option value="AUTO">Kembalikan ke otomatis (aturan)</option>' : ''}
    ${akunList.filter((a) => a.aktif && a.kode !== '1199' && a.kode !== rek).map((a) => `<option value="${esc(a.kode)}">${esc(a.kode)} · ${esc(a.nama)}</option>`).join('')}`;
  const asalLawan = (m) => (m.manual ? ' <span class="muted small">· dipilih</span>'
    : m.aturan ? ` <span class="muted small">· aturan “${esc(m.aturan)}”</span>` : m.kasir ? ' <span class="muted small">· otomatis</span>' : '');
  const lawanHtml = (m) => (m.kasir ? `<span class="pill info">Dari kasir</span>${asalLawan(m)}`
    : m.lawan ? `<span class="mono muted">${esc(m.lawan)}</span> ${esc(m.lawan_nama)}${asalLawan(m)}`
      : '<span class="pill warn">Belum diberi akun</span>');

  // Satu kotak rekonsiliasi: saldo rekening koran vs saldo buku, beserta penyebab selisih yang biasa
  function kartuRekening(r, mulai) {
    const pilih = r.akun === f.rek;
    const nomor = r.nomor ? `rek. <span class="mono">${esc(r.nomor)}</span>` : '<span class="muted">nomor rekening terisi dari upload pertama</span>';
    const ubahNomor = isOwnerKeuangan() ? ` <button class="btn ghost sm" data-nomor="${esc(r.akun)}">Ubah nomor</button>` : '';
    let isi;
    if (!r.mutasi_terakhir) {
      isi = '<div class="muted small" style="margin-top:8px">Belum ada mutasi yang diupload.</div>';
    } else {
      const selisih = Number(r.selisih);
      const awal = Number(r.saldo_rekening_awal || 0) - Number(r.saldo_awal_buku || 0);
      const trf = Number(r.kasir_masuk || 0) - Number(r.transfer_kasir || 0);
      const lain = Math.round((selisih - awal - trf) * 100) / 100;
      const sebab = [];
      if (Math.abs(awal) >= 0.005) sebab.push(`Saldo awal: rekening ${rpSen(r.saldo_rekening_awal)}, di buku ${rpSen(r.saldo_awal_buku)} (isi di tab Saldo awal &amp; pengaturan)`);
      if (Math.abs(trf) >= 0.005) sebab.push(`Transfer pembeli: masuk di bank ${rpSen(r.kasir_masuk)}, penjualan Transfer di kasir ${rpSen(r.transfer_kasir || 0)}`);
      if (Math.abs(lain) >= 0.005) sebab.push(`Lainnya ${rpSen(lain)}: jurnal manual ke akun ${esc(r.akun)}, atau mutasi yang belum diupload`);
      isi = `<table class="tbl" style="margin-top:8px"><tbody>
          <tr><td>Saldo rekening koran</td><td class="num">${rpSen(r.saldo_rekening)}</td></tr>
          <tr><td>Saldo buku ${esc(r.akun)}</td><td class="num">${rpSen(r.saldo_buku)}</td></tr>
          <tr><td><b>Selisih</b></td><td class="num"><b>${rpSen(selisih)}</b> ${Math.abs(selisih) < 0.005 ? '<span class="pill ok">Cocok</span>' : '<span class="pill warn">Belum cocok</span>'}</td></tr>
        </tbody></table>
        ${sebab.length ? `<ul class="small" style="margin:8px 0 0;padding-left:18px">${sebab.map((x) => `<li>${x}</li>`).join('')}</ul>` : ''}
        ${r.belum ? `<div class="small" style="margin-top:8px"><span class="pill warn">${num(r.belum)} belum diberi akun</span> masuk ${rpSen(r.belum_masuk)} · keluar ${rpSen(r.belum_keluar)}
          <span class="muted">(sementara di 1199)</span></div>` : ''}`;
    }
    return `<div data-rek="${esc(r.akun)}" class="klik" tabindex="0" style="border:1px solid ${pilih ? 'var(--accent)' : 'var(--line)'};border-radius:8px;padding:12px;cursor:pointer">
        <div class="row" style="justify-content:space-between"><b>${esc(r.akun)} · ${esc(namaRek(r.akun))}</b>${r.penerima_transfer ? '<span class="pill info">penerima Transfer kasir</span>' : ''}</div>
        <div class="small">${nomor}${ubahNomor}</div>
        ${r.mutasi_terakhir ? `<div class="muted small">Per ${esc(fmtTgl(r.per))} (mutasi terakhir) · ${num(r.jumlah_baris)} transaksi sejak ${esc(fmtTgl(mulai))}</div>` : ''}
        ${isi}</div>`;
  }

  async function muatBank(box, masih) {
    const t = info();
    const p = periode();
    const [dari, sampai] = f.status === 'belum' ? [t.tanggal_mulai, '2999-12-31'] : [p.dari, p.sampai];
    const [ring, rows] = await Promise.all([
      rpc('keuangan_bank_ringkas', { p_kode_toko: f.toko }),
      rpc('keuangan_bank_mutasi', { p_kode_toko: f.toko, p_akun: f.rek, p_dari: dari, p_sampai: sampai, p_status: f.status }),
    ]);
    if (!masih()) return;
    const masuk = rows.reduce((s, m) => s + Number(m.masuk), 0);
    const keluar = rows.reduce((s, m) => s + Number(m.keluar), 0);
    const judulStatus = { belum: 'belum diberi akun', semua: '', kasir: 'transfer pembeli (dari kasir)' }[f.status];
    $('#kuJudul', el).textContent = `Bank ${labelToko()}`;
    $('#kuSub', el).textContent = `${namaRek(f.rek)}${judulStatus ? ` · ${judulStatus}` : ''}${f.status === 'belum' ? ' · semua tanggal' : ` · ${fmtTgl(dari)} – ${fmtTgl(sampai)}`} · ${num(rows.length)} transaksi · masuk ${rpSen(masuk)} · keluar ${rpSen(keluar)}`;
    const upload = ring.upload;
    box.innerHTML = `<div class="grid g2" style="margin-bottom:14px">${ring.rekening.map((r) => kartuRekening(r, ring.tanggal_mulai)).join('')}</div>
      <p class="muted small" style="margin-top:0">Saldo buku Bank harus sama dengan rekening koran. Mutasi dijurnal per hari ke akun lawannya; yang belum diberi akun
        sementara masuk <b>1199</b>. Transfer pembeli yang sudah dicatat kasir sebagai penjualan Transfer tidak dicatat dua kali.</p>
      ${rows.length ? `<div class="row" style="margin-bottom:10px">
          <label class="row small" style="gap:6px"><input type="checkbox" id="bkSemua"> Centang semua</label>
          <select id="bkLawan" aria-label="Akun untuk baris yang dicentang">${opsiLawan(f.rek, { otomatis: true, kosong: 'Akun untuk yang dicentang…' })}</select>
          <button class="btn sm primary" id="bkSimpan">Simpan akun</button><span class="muted small" id="bkJml">0 dicentang</span></div>
        <div class="tbl-wrap" style="max-height:620px;overflow:auto"><table class="tbl"><thead><tr><th></th><th>Tanggal</th><th>Keterangan</th>
          <th class="num">Masuk</th><th class="num">Keluar</th><th class="num">Saldo</th><th>Akun lawan</th><th></th></tr></thead><tbody id="bkBaris">
          ${rows.map((m, i) => `<tr data-i="${i}"${m.sebelum_mulai ? ' style="opacity:.6"' : ''}>
            <td><input type="checkbox" class="bkCek" aria-label="Centang baris ${i + 1}"></td>
            <td style="white-space:nowrap">${esc(fmtTgl(m.tanggal))}${m.waktu ? `<div class="muted small">${esc(m.waktu.slice(0, 5))}</div>` : ''}</td>
            <td>${esc(m.keterangan)}${Number(m.biaya) ? `<div class="muted small">kotor ${rpSen(Number(m.masuk) + Number(m.biaya))}, potongan ${rpSen(m.biaya)} → 6107</div>` : ''}
              ${m.sebelum_mulai ? '<div class="muted small">sebelum pembukuan dimulai (tidak dijurnal)</div>' : ''}</td>
            <td class="num">${Number(m.masuk) ? rpSen(m.masuk) : ''}</td><td class="num">${Number(m.keluar) ? rpSen(m.keluar) : ''}</td><td class="num">${rpSen(m.saldo)}</td>
            <td>${lawanHtml(m)}</td><td><button class="btn sm" data-atur="${i}">Pilih akun</button></td></tr>`).join('')}
        </tbody></table></div>`
        : `<div class="kosong">${f.status === 'belum' ? `Semua mutasi ${esc(namaRek(f.rek))} sudah diberi akun.` : 'Tidak ada mutasi di periode ini.'}
          ${f.status !== 'semua' ? ' <button class="btn sm" id="bkLihatSemua">Lihat semua mutasi</button>' : ''}</div>`}
      <h3 style="margin:18px 0 6px">Riwayat upload</h3>
      ${upload.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Diupload</th><th>Rekening</th><th>File</th><th>Periode</th><th class="num">Baris baru</th>
          <th class="num">Saldo akhir</th><th>Status</th></tr></thead><tbody>
        ${upload.map((u, i) => `<tr${u.dibatalkan_at ? ' style="opacity:.6"' : ''}><td>${esc(fmtWaktu(u.diupload_at))}${u.oleh ? `<div class="muted small">${esc(u.oleh)}</div>` : ''}</td>
          <td>${esc(u.akun)} · ${esc(u.bank)}</td><td>${esc(u.nama_file)}</td><td style="white-space:nowrap">${esc(fmtTgl(u.dari))} – ${esc(fmtTgl(u.sampai))}</td>
          <td class="num">${num(u.baris_baru)} / ${num(u.jumlah_baris)}</td><td class="num">${rpSen(u.saldo_akhir)}</td>
          <td>${u.dibatalkan_at ? `<span class="pill bad">Dibatalkan</span> <span class="muted small">${esc(fmtWaktu(u.dibatalkan_at))} · ${esc(u.alasan_batal || '')}</span>`
            : isOwnerKeuangan() ? `<button class="btn sm danger" data-batal-up="${i}">Batalkan</button>` : '<span class="pill ok">Aktif</span>'}</td></tr>`).join('')}
        </tbody></table></div>` : '<div class="kosong">Belum ada mutasi yang diupload. Klik <b>Upload mutasi</b>.</div>'}`;

    const pilihRek = (d) => { if (d && d.dataset.rek !== f.rek) { f.rek = d.dataset.rek; $('#kuRek', el).value = f.rek; muat(); } };
    box.querySelectorAll('[data-rek]').forEach((d) => {
      d.addEventListener('click', (e) => { if (!e.target.closest('button')) pilihRek(d); });
      d.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === d) pilihRek(d); });
    });
    box.querySelectorAll('[data-nomor]').forEach((b) => b.addEventListener('click', () => ubahNomor(ring.rekening.find((r) => r.akun === b.dataset.nomor))));
    box.querySelectorAll('[data-batal-up]').forEach((b) => b.addEventListener('click', () => batalUpload(upload[Number(b.dataset.batalUp)])));
    const semuaBtn = $('#bkLihatSemua', box);
    if (semuaBtn) semuaBtn.addEventListener('click', () => { f.status = 'semua'; tampil(); });
    unduh = () => unduhXlsxAoa(`Mutasi_${namaRek(f.rek).replace(' ', '')}_${f.toko}_${f.status === 'belum' ? 'belum-diberi-akun' : `${dari}_${sampai}`}.xlsx`, [['Mutasi', [
      ['Tanggal', 'Waktu', 'Keterangan', 'Masuk', 'Keluar', 'Potongan', 'Saldo', 'Akun lawan', 'Nama akun', 'Asal akun'],
      ...rows.map((m) => [m.tanggal, m.waktu || '', m.keterangan, Number(m.masuk), Number(m.keluar), Number(m.biaya), Number(m.saldo),
        m.kasir ? 'KASIR' : m.lawan || '', m.kasir ? 'Sudah dicatat dari kasir' : m.lawan_nama || 'Belum diberi akun',
        m.manual ? 'dipilih' : m.aturan ? `aturan: ${m.aturan}` : m.kasir ? 'otomatis' : '']),
    ], [11, 9, 60, 15, 15, 12, 16, 10, 30, 22]]]);
    if (!rows.length) return;

    const tercentang = () => $$('.bkCek', box).map((c, i) => (c.checked ? rows[i] : null)).filter(Boolean);
    const hitungCek = () => { $('#bkJml', box).textContent = `${num(tercentang().length)} dicentang`; };
    $('#bkSemua', box).addEventListener('change', (e) => { $$('.bkCek', box).forEach((c) => { c.checked = e.target.checked; }); hitungCek(); });
    $('#bkBaris', box).addEventListener('change', (e) => { if (e.target.classList.contains('bkCek')) hitungCek(); });
    $('#bkBaris', box).addEventListener('click', (e) => { const b = e.target.closest('[data-atur]'); if (b) aturBaris(rows[Number(b.dataset.atur)], rows); });
    $('#bkSimpan', box).addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
      const pilih = tercentang();
      const v = $('#bkLawan', box).value;
      if (!pilih.length) { toast('Centang baris mutasinya dulu.', 'bad'); return; }
      if (!v) { toast('Pilih akunnya dulu.', 'bad'); return; }
      const n = await rpc('keuangan_bank_atur', { p_kode_toko: f.toko, p_ids: pilih.map((m) => m.id), p_lawan: v === 'AUTO' ? null : v });
      toast(`${num(n)} baris disimpan.`);
      muat();
    }));
  }

  // Kata kunci awal untuk aturan dari satu baris: kata-kata tanpa angka di depan keterangan
  const tebakKunci = (ket) => String(ket || '').split(/\s+/).filter((w) => w.length > 1 && !/\d/.test(w)).slice(0, 3).join(' ');
  const cocokKunci = (m, kunci, cara) => (cara === 'sama' ? m.keterangan.toUpperCase() === kunci.toUpperCase() : m.keterangan.toUpperCase().includes(kunci.toUpperCase()));

  function aturBaris(m, rows) {
    const masukUang = Number(m.masuk) > 0;
    const nilai = masukUang ? `masuk ${rpSen(m.masuk)}` : `keluar ${rpSen(m.keluar)}`;
    modal({
      judul: 'Akun untuk mutasi', lebar: true,
      isi: `<p style="margin-top:0"><b>${esc(fmtTgl(m.tanggal))}</b> · ${esc(m.keterangan)} · ${nilai}</p>
        <div class="form">
          <label class="f">Akun lawan<select id="baLawan">${opsiLawan(f.rek, { kasir: masukUang, otomatis: m.manual, kosong: 'Pilih akun…' })}</select></label>
          <label class="row small${isKeuanganKantor() ? '' : ' hidden'}" style="gap:6px"><input type="checkbox" id="baAturan"> Jadikan aturan: mutasi ${masukUang ? 'masuk' : 'keluar'} lain yang keterangannya</label>
          <div class="row" id="baKotak" hidden><select id="baCocok" aria-label="Cara cocok"><option value="berisi">berisi</option><option value="sama">sama persis dengan</option></select>
            <input id="baKunci" value="${esc(tebakKunci(m.keterangan))}" style="min-width:260px" aria-label="Kata kunci"><span class="muted small" id="baJml"></span></div>
          <p class="muted small" style="margin:0">Pilih <b>1105 Pindah Dana Antar Rekening</b> untuk pindah uang antar rekening toko. Aturan dipakai juga untuk mutasi yang diupload nanti;
            akun yang dipilih sendiri tidak diubah aturan.</p>
        </div>`,
      aksi: [{ label: 'Batal' }, { label: 'Simpan', kelas: 'primary', onClick: async ({ tutup, el: mm }) => {
        const v = $('#baLawan', mm).value;
        if (!v) { toast('Pilih akunnya dulu.', 'bad'); return; }
        const pakaiAturan = $('#baAturan', mm).checked && v !== 'AUTO';
        const kunci = $('#baKunci', mm).value.trim();
        if (pakaiAturan && kunci.length < 3) { toast('Kata kunci aturan minimal 3 huruf.', 'bad'); return; }
        await rpc('keuangan_bank_atur', { p_kode_toko: f.toko, p_ids: [m.id], p_lawan: v === 'AUTO' ? null : v });
        let pesan = 'Akun disimpan.';
        if (pakaiAturan) {
          const h = await rpc('keuangan_bank_simpan_aturan', { p: { kata_kunci: kunci, cocok: $('#baCocok', mm).value, arah: masukUang ? 'masuk' : 'keluar', lawan: v, urutan: 100, aktif: true } });
          pesan = `Akun dan aturan disimpan. Aturan dipakai di ${num(h.diterapkan)} mutasi lain.`;
        }
        tutup(); toast(pesan); muat();
      } }],
      onBuka: (mm) => {
        const hitung = () => {
          const kunci = $('#baKunci', mm).value.trim();
          const n = kunci.length < 3 ? 0 : rows.filter((x) => x.id !== m.id && (Number(x.masuk) > 0) === masukUang && cocokKunci(x, kunci, $('#baCocok', mm).value)).length;
          $('#baJml', mm).textContent = kunci.length < 3 ? 'minimal 3 huruf' : `cocok dengan ${num(n)} mutasi lain di daftar ini`;
        };
        $('#baAturan', mm).addEventListener('change', (e) => { $('#baKotak', mm).hidden = !e.target.checked; hitung(); });
        $('#baKunci', mm).addEventListener('input', hitung);
        $('#baCocok', mm).addEventListener('change', hitung);
        if (m.kasir) $('#baLawan', mm).value = 'KASIR';
        else if (m.lawan) $('#baLawan', mm).value = m.lawan;
      },
    });
  }

  // Upload file mutasi: dibaca & diperiksa di browser, dipratinjau, lalu disimpan (server memeriksa saldo sekali lagi)
  function formUpload() {
    let hasil = null;
    let namaFile = '';
    modal({
      judul: `Upload mutasi bank · ${labelToko()}`, lebar: true,
      isi: `<div class="form">
          <label class="f">File mutasi<input type="file" id="buFile" accept=".xlsx,.xls,.pdf"></label>
          <p class="muted small" style="margin:0"><b>BCA</b>: file Excel mutasi rekening. <b>BTN</b>: e-statement PDF. Saldo tiap baris diperiksa;
            transaksi yang sudah pernah diupload dilewati, jadi file yang tumpang-tindih aman diupload.</p>
          <div id="buPrev"></div></div>`,
      aksi: [{ label: 'Batal' }, { label: 'Simpan mutasi', kelas: 'primary', onClick: async ({ tutup }) => {
        if (!hasil) { toast('Pilih file mutasinya dulu.', 'bad'); return; }
        const akun = hasil.bank === 'BCA' ? '1103' : '1104';
        const r = await rpc('keuangan_bank_upload', { p_kode_toko: f.toko, p_akun: akun, p_file: { ...hasil, nama_file: namaFile } });
        tutup();
        f.rek = akun;
        f.status = r.belum ? 'belum' : 'semua';
        if (f.status === 'semua') Object.assign(periode(), { dari: hasil.dari, sampai: hasil.sampai, pilihan: 'atur' });
        tampil();
        modal({
          judul: 'Mutasi disimpan',
          isi: `${r.peringatan ? `<div class="alert warn" style="margin-bottom:10px">${esc(r.peringatan)}</div>` : ''}
            <ul style="margin:0;padding-left:18px">
              <li>${num(r.baru)} transaksi baru disimpan${r.dilewati ? `, ${num(r.dilewati)} sudah pernah diupload (dilewati)` : ''}.</li>
              ${r.upload_id ? `<li>${num(r.diberi_akun)} diberi akun otomatis oleh aturan.</li>
              <li>${num(r.kasir)} transfer pembeli (sudah dicatat dari kasir, tidak dijurnal dua kali).</li>
              <li>${r.belum ? `<b>${num(r.belum)} belum diberi akun</b>: pilih akunnya di daftar.` : 'Semua transaksi sudah diberi akun.'}</li>
              ${r.sebelum_mulai ? `<li>${num(r.sebelum_mulai)} transaksi sebelum pembukuan dimulai (tidak dijurnal; saldonya untuk pembanding saldo awal).</li>` : ''}
              ${r.nomor_disimpan ? `<li>Nomor rekening ${esc(hasil.nomor)} disimpan untuk ${esc(namaRek(akun))}.</li>` : ''}` : ''}
            </ul>`,
          aksi: [{ label: 'Tutup', kelas: 'primary' }],
        });
      } }],
      onBuka: (m) => {
        $('#buFile', m).addEventListener('change', async (e) => {
          const file = e.target.files[0];
          hasil = null;
          const prev = $('#buPrev', m);
          if (!file) { prev.innerHTML = ''; return; }
          prev.innerHTML = '<div class="kosong">Membaca file…</div>';
          try {
            const h = await bacaFileBank(file);
            const rk = MbBank.ringkas(h);
            const akun = h.bank === 'BCA' ? '1103' : '1104';
            hasil = h;
            namaFile = file.name;
            prev.innerHTML = `<div class="alert ok" style="margin-bottom:10px">Saldo tiap baris cocok. Siap disimpan ke <b>${akun} ${esc(namaRek(akun))}</b>.</div>
              <table class="tbl"><tbody>
                <tr><td>Rekening</td><td>Bank ${esc(h.bank)} <span class="mono">${esc(h.nomor || '-')}</span>${h.nama ? ` · ${esc(h.nama)}` : ''}</td></tr>
                <tr><td>Periode</td><td>${esc(fmtTgl(h.dari))} – ${esc(fmtTgl(h.sampai))}</td></tr>
                <tr><td>Saldo awal → akhir</td><td>${rpSen(h.saldo_awal)} → ${rpSen(h.saldo_akhir)}</td></tr>
                <tr><td>Transaksi</td><td>${num(rk.jumlah)} · masuk ${rpSen(rk.masuk)} · keluar ${rpSen(rk.keluar)}</td></tr>
              </tbody></table>
              ${h.catatan.length ? `<ul class="muted small" style="margin:8px 0 0;padding-left:18px">${h.catatan.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}`;
          } catch (err) {
            prev.innerHTML = `<div class="alert bad">${esc(pesanError(err))}</div>`;
          }
        });
      },
    });
  }

  function batalUpload(u) {
    modal({
      judul: `Batalkan upload ${u.bank}`,
      isi: `<p style="margin-top:0">${esc(u.nama_file)} · ${esc(fmtTgl(u.dari))} – ${esc(fmtTgl(u.sampai))} · ${num(u.baris_baru)} transaksi.
          Transaksinya tidak dijurnal lagi dan file yang benar bisa diupload ulang. Riwayat upload tetap tercatat.</p>
        <label class="f">Alasan<input id="buAlasan" placeholder="mis. salah rekening, file terpotong"></label>`,
      aksi: [{ label: 'Tutup' }, { label: 'Batalkan upload', kelas: 'danger', onClick: async ({ tutup, el: m }) => {
        const alasan = $('#buAlasan', m).value.trim();
        if (!alasan) { toast('Isi alasannya dulu.', 'bad'); return; }
        await rpc('keuangan_bank_batal_upload', { p_upload_id: u.id, p_alasan: alasan });
        tutup(); toast('Upload dibatalkan.'); muat();
      } }],
    });
  }

  function ubahNomor(r) {
    modal({
      judul: `Nomor rekening ${namaRek(r.akun)}`,
      isi: `<label class="f">Nomor rekening<input id="bnNomor" inputmode="numeric" value="${esc(r.nomor || '')}" placeholder="kosongkan = terisi dari upload berikutnya"></label>
        <p class="muted small">File mutasi dengan nomor rekening lain akan ditolak, supaya mutasi rekening pribadi atau toko lain tidak ikut masuk.</p>`,
      aksi: [{ label: 'Batal' }, { label: 'Simpan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
        await rpc('keuangan_bank_atur_rekening', { p_kode_toko: f.toko, p_akun: r.akun, p_nomor: $('#bnNomor', m).value });
        tutup(); toast('Nomor rekening disimpan.'); muat();
      } }],
    });
  }

  // Aturan akun otomatis (berlaku untuk semua toko)
  function daftarAturan() {
    const ARAH = { masuk: 'Uang masuk', keluar: 'Uang keluar' };
    let daftarA = [];
    const isiTabel = () => `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Keterangan</th><th>Arah</th><th class="num">Batas nilai</th><th>Akun</th>
        <th class="num">Urutan</th><th class="num">Dipakai</th><th></th></tr></thead><tbody>
      ${daftarA.map((a, i) => `<tr${a.aktif ? '' : ' style="opacity:.55"'}><td>${a.cocok === 'sama' ? 'sama persis' : 'berisi'} <b>${esc(a.kata_kunci)}</b>${a.aktif ? '' : ' <span class="pill">nonaktif</span>'}</td>
        <td>${esc(ARAH[a.arah] || 'Semua')}</td><td class="num">${a.jumlah_maks ? `≤ ${rpSen(a.jumlah_maks)}` : ''}</td>
        <td>${a.kasir ? '<span class="pill info">Dari kasir</span>' : `<span class="mono muted">${esc(a.lawan)}</span> ${esc(a.lawan_nama || '')}`}</td>
        <td class="num">${num(a.urutan)}</td><td class="num">${num(a.dipakai)}</td><td>${isKeuanganKantor() ? `<button class="btn sm" data-ubah="${i}">Ubah</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>`;
    let dlg = null;
    const segarkan = async () => {
      daftarA = await rpc('keuangan_bank_daftar_aturan');
      if (dlg && dlg.el.isConnected) $('#arIsi', dlg.el).innerHTML = isiTabel();
    };
    dlg = modal({
      judul: 'Aturan akun mutasi bank', lebar: true,
      isi: `<p class="muted small" style="margin-top:0">Mutasi yang keterangannya cocok langsung diberi akun. Bila beberapa aturan cocok, yang urutannya paling kecil dipakai.
          Aturan berlaku untuk semua toko; akun yang dipilih sendiri di daftar mutasi tidak diubah.${isKeuanganKantor() ? '' : ' Aturan diubah oleh owner.'}</p>
        <div id="arIsi"><div class="kosong">Memuat…</div></div>`,
      aksi: [{ label: 'Pakai ulang aturan', onClick: async () => {
        const n = await rpc('keuangan_bank_terapkan_aturan', { p_kode_toko: f.toko });
        toast(`${num(n)} mutasi diperbarui.`); await segarkan();
      } }, ...(isKeuanganKantor() ? [{ label: 'Aturan baru', onClick: () => formAturan(null, segarkan) }] : []), { label: 'Tutup', kelas: 'primary', onClick: ({ tutup }) => { tutup(); muat(); } }],
      onBuka: (m) => {
        $('#arIsi', m).addEventListener('click', (e) => { const b = e.target.closest('[data-ubah]'); if (b) formAturan(daftarA[Number(b.dataset.ubah)], segarkan); });
      },
    });
    segarkan().catch((e) => { $('#arIsi', dlg.el).innerHTML = `<div class="kosong">${esc(pesanError(e))}</div>`; });
  }

  function formAturan(a, selesai) {
    const x = a || { kata_kunci: '', cocok: 'berisi', arah: 'keluar', jumlah_maks: null, lawan: '', kasir: false, urutan: 100, aktif: true };
    modal({
      judul: a ? 'Ubah aturan' : 'Aturan baru',
      isi: `<div class="form">
          <div class="grid g2"><label class="f">Keterangan<select id="afCocok"><option value="berisi">berisi</option><option value="sama">sama persis dengan</option></select></label>
            <label class="f">Kata kunci<input id="afKunci" value="${esc(x.kata_kunci)}" placeholder="mis. BIZNET"></label></div>
          <div class="grid g2"><label class="f">Arah<select id="afArah"><option value="">Semua</option><option value="masuk">Uang masuk</option><option value="keluar">Uang keluar</option></select></label>
            <label class="f">Batas nilai (boleh kosong)<input id="afMaks" inputmode="decimal" value="${x.jumlah_maks ? esc(new Intl.NumberFormat('id-ID').format(x.jumlah_maks)) : ''}" placeholder="mis. 2.500 untuk biaya transfer"></label></div>
          <label class="f">Akun<select id="afLawan">${opsiLawan('', { kasir: true })}</select></label>
          <div class="grid g2"><label class="f">Urutan (kecil dipakai dulu)<input id="afUrut" inputmode="numeric" value="${esc(x.urutan)}"></label>
            <label class="row small" style="gap:6px;align-self:end"><input type="checkbox" id="afAktif" ${x.aktif ? 'checked' : ''}> Aktif</label></div>
        </div>`,
      aksi: [{ label: 'Batal' }, { label: 'Simpan aturan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
        const maks = $('#afMaks', m).value.trim();
        const nilaiMaks = maks ? Number(maks.replace(/\./g, '').replace(',', '.')) : null;
        if (maks && !(nilaiMaks > 0)) { toast('Batas nilai harus angka lebih dari 0.', 'bad'); return; }
        const h = await rpc('keuangan_bank_simpan_aturan', { p: { id: a ? a.id : null, kata_kunci: $('#afKunci', m).value, cocok: $('#afCocok', m).value, arah: $('#afArah', m).value || null,
          jumlah_maks: nilaiMaks, lawan: $('#afLawan', m).value, urutan: Number($('#afUrut', m).value) || 100, aktif: $('#afAktif', m).checked } });
        tutup(); toast(`Aturan disimpan, dipakai di ${num(h.diterapkan)} mutasi.`);
        await selesai();
      } }],
      onBuka: (m) => {
        $('#afCocok', m).value = x.cocok;
        $('#afArah', m).value = x.arah || '';
        $('#afLawan', m).value = x.kasir ? 'KASIR' : x.lawan || '';
      },
    });
  }

  // ================================================================ Faktur & Pembayaran (AR)
  // Faktur pemasok (export Rincian Faktur dari Accurate) → Utang Usaha; pembayaran ke pemasok dibagi ke faktur (terlama dulu).
  const AKUN_BAYAR = [['1101', 'Kas Besar (tunai)'], ['1103', 'Bank BCA'], ['1104', 'Bank BTN'], ['3101', 'Dibayar kantor pusat']];
  // Pembulatan (akun 4203): sisa kecil faktur yang tidak ditransfer dibukukan supaya fakturnya lunas. Batas sama dengan
  // mb.batas_pembulatan() di database (migrasi 38); database yang memutuskan.
  const AKUN_PEMBULATAN = '4203';
  const BATAS_PEMBULATAN = 1000;
  const bisaDibulatkan = (sisa, dibayar) => sisa > 0.004 && sisa <= BATAS_PEMBULATAN + 0.001 && dibayar > 0.004;
  const namaAkunBayar = (a) => (a === AKUN_PEMBULATAN ? 'Pembulatan' : (AKUN_BAYAR.find(([k]) => k === a) || [a, a])[1]);
  const STATUS_FAKTUR = { belum: ['warn', 'Belum dibayar'], sebagian: ['info', 'Dibayar sebagian'], lunas: ['ok', 'Lunas'] };
  const pillFaktur = (r) => (r.dibatalkan_at ? '<span class="pill bad">Dibatalkan</span>'
    : `<span class="pill ${STATUS_FAKTUR[r.status][0]}">${STATUS_FAKTUR[r.status][1]}</span>`);
  const lewatTempo = (r) => r.jatuh_tempo && r.jatuh_tempo < hariIni() && Number(r.sisa) > 0 && !r.dibatalkan_at;
  const isiAngka = (v) => (Number(v) ? new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(Number(v)) : '');
  const bacaIsian = (v) => { const n = MbFaktur.keAngka(String(v || '').trim()); return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN; };
  let apPemasok = [];

  const pilihPemasokAp = () => `<select id="apPemasokPilih" aria-label="Pemasok"><option value="">Semua pemasok</option>
    ${apPemasok.map((p) => `<option value="${p.id}" ${String(p.id) === String(f.apPemasok) ? 'selected' : ''}>${esc(p.nama)}</option>`).join('')}</select>`;

  function kontrolFaktur(k) {
    k.innerHTML = `<select id="apLihat" aria-label="Tampilan"><option value="ringkas">Ringkasan per pemasok</option><option value="faktur">Daftar faktur</option>
        <option value="bayar">Daftar pembayaran</option></select><span id="apFilter" class="row" style="gap:6px"></span>
      <button class="btn sm" id="apUpload">Upload faktur</button><button class="btn sm primary" id="apBayar">Catat pembayaran</button>${tombolUnduh}`;
    $('#apLihat', el).value = f.ap;
    $('#apLihat', el).addEventListener('change', (e) => { f.ap = e.target.value; filterFaktur(); muat(); });
    $('#apUpload', el).addEventListener('click', () => formUploadFaktur());
    $('#apBayar', el).addEventListener('click', () => formBayar());
    filterFaktur();
  }

  function filterFaktur() {
    const box = $('#apFilter', el);
    if (!box) return;
    if (f.ap === 'faktur') {
      box.innerHTML = `<select id="apStatus" aria-label="Status faktur"><option value="terbuka">Belum lunas</option><option value="lunas">Lunas</option>
        <option value="semua">Semua faktur</option><option value="batal">Dibatalkan</option></select>${pilihPemasokAp()}`;
      $('#apStatus', el).value = f.apStatus;
      $('#apStatus', el).addEventListener('change', (e) => { f.apStatus = e.target.value; muat(); });
    } else if (f.ap === 'bayar') {
      box.innerHTML = `${pilihPemasokAp()}${kontrolPeriode()}`;
      pasangPeriode(el, muat);
    } else box.innerHTML = '';
    const ps = $('#apPemasokPilih', el);
    if (ps) ps.addEventListener('change', (e) => { f.apPemasok = e.target.value; muat(); });
  }

  async function muatFaktur(box, masih) {
    const pem = f.apPemasok ? Number(f.apPemasok) : null;
    const p = periode();
    const [ring, rows] = await Promise.all([
      rpc('keuangan_ap_ringkas', { p_kode_toko: f.toko }),
      f.ap === 'faktur' ? rpc('keuangan_ap_faktur', { p_kode_toko: f.toko, p_status: f.apStatus, p_pemasok_id: pem })
        : f.ap === 'bayar' ? rpc('keuangan_ap_pembayaran', { p_kode_toko: f.toko, p_dari: p.dari, p_sampai: p.sampai, p_pemasok_id: pem }) : null,
    ]);
    if (!masih()) return;
    const baru = JSON.stringify(ring.semua_pemasok) !== JSON.stringify(apPemasok);
    apPemasok = ring.semua_pemasok;
    if (baru && $('#apPemasokPilih', el)) $('#apPemasokPilih', el).outerHTML = pilihPemasokAp();
    const ps = $('#apPemasokPilih', el);
    if (baru && ps) ps.addEventListener('change', (e) => { f.apPemasok = e.target.value; muat(); });
    $('#kuJudul', el).textContent = `${{ ringkas: 'Utang pemasok', faktur: 'Faktur pemasok', bayar: 'Pembayaran ke pemasok' }[f.ap]} ${labelToko()}`;
    const bank = ring.bank_belum_dicatat ? `<div class="alert warn" style="margin-bottom:12px">${num(ring.bank_belum_dicatat)} transfer keluar di mutasi bank
        sudah berakun Utang Usaha tetapi belum dicatat sebagai pembayaran ke pemasok. <button class="btn sm" id="apDariBank">Catat dari mutasi bank</button></div>` : '';
    if (f.ap === 'ringkas') tampilRingkasAp(box, ring, bank);
    else if (f.ap === 'faktur') tampilDaftarFaktur(box, rows, bank);
    else tampilDaftarBayar(box, rows, bank, p);
    const b = $('#apDariBank', box);
    if (b) b.addEventListener('click', () => formBayar({ dariBank: true }));
  }

  function tampilRingkasAp(box, ring, bank) {
    const ps = ring.pemasok;
    const jml = (key) => ps.reduce((s, x) => s + Number(x[key]), 0);
    const KOL = [['faktur_terbuka', 'Faktur belum lunas', false], ['sisa', 'Sisa tagihan', true], ['u0_30', '0–30 hari', true], ['u31_60', '31–60 hari', true],
      ['u61_90', '61–90 hari', true], ['u90', '> 90 hari', true], ['lewat_tempo', 'Lewat jatuh tempo', true], ['belum_dibagi', 'Bayar belum dibagi', true],
      ['hutang_bersih', 'Hutang bersih', true]];
    const sel = (x, [key, , uang]) => {
      const v = Number(x[key]);
      if (!uang) return num(v);
      if (key === 'lewat_tempo' && v > 0) return `<span class="pill bad">${rp(v)}</span>`;
      if (key === 'hutang_bersih' && v < 0) return `<span class="pill info" title="Pembayaran lebih dari tagihan (uang muka ke pemasok)">${rp(v)}</span>`;
      return v ? rp(v) : '<span class="muted">-</span>';
    };
    $('#kuSub', el).textContent = `per ${fmtTgl(ring.per)} · ${num(ps.length)} pemasok · hutang bersih ${rp(jml('hutang_bersih'))} · umur dihitung dari tanggal faktur`;
    let cocok = '';
    if (ring.keuangan) {
      const selisih = Number(ring.utang_buku) - jml('hutang_bersih');
      const selisihAwal = Number(ring.saldo_awal_utang) - Number(ring.utang_per_mulai);
      const pil = (n) => (Math.abs(n) < 0.005 ? '<span class="pill ok">Cocok</span>' : '<span class="pill warn">Belum cocok</span>');
      cocok = `<div class="grid g2" style="margin-top:14px">
        <div class="card" style="margin:0"><h3 style="margin-top:0">Cocokkan dengan buku</h3><table class="tbl"><tbody>
          <tr><td>Saldo buku Utang Usaha (2101)</td><td class="num">${rp(ring.utang_buku)}</td></tr>
          <tr><td>Hutang bersih dari faktur &amp; pembayaran</td><td class="num">${rp(jml('hutang_bersih'))}</td></tr>
          <tr><td><b>Selisih</b></td><td class="num"><b>${rp(selisih)}</b> ${pil(selisih)}</td></tr></tbody></table>
          <p class="muted small" style="margin-bottom:0">Selisih biasanya karena saldo awal Utang Usaha belum sama dengan utang per tanggal mulai, transfer ke pemasok
            di mutasi bank belum dicatat sebagai pembayaran, atau ada jurnal manual ke akun 2101.</p></div>
        <div class="card" style="margin:0"><h3 style="margin-top:0">Saldo awal Utang Usaha</h3><table class="tbl"><tbody>
          <tr><td>Utang per ${esc(fmtTgl(ring.tanggal_mulai))} (faktur − pembayaran sebelum tanggal itu)</td><td class="num">${rp(ring.utang_per_mulai)}</td></tr>
          <tr><td>Saldo awal Utang Usaha yang diisi</td><td class="num">${rp(ring.saldo_awal_utang)}</td></tr>
          <tr><td><b>Selisih</b></td><td class="num"><b>${rp(selisihAwal)}</b> ${pil(selisihAwal)}</td></tr></tbody></table>
          <p class="muted small" style="margin-bottom:0">Faktur dan pembayaran sebelum tanggal mulai tidak dijurnal; nilainya masuk lewat saldo awal
            (tab <b>Saldo awal &amp; pengaturan</b>).</p></div></div>`;
    }
    const up = ring.upload;
    box.innerHTML = `${bank}${ps.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Pemasok</th>${KOL.map(([, j]) => `<th class="num">${esc(j)}</th>`).join('')}</tr></thead>
        <tbody id="apRingkas">${ps.map((x, i) => `<tr class="klik" data-i="${i}" tabindex="0" title="Lihat fakturnya"><td><b>${esc(x.nama)}</b></td>
          ${KOL.map((c) => `<td class="num">${sel(x, c)}</td>`).join('')}</tr>`).join('')}
        <tr><td><b>Jumlah</b></td>${KOL.map(([key, , uang]) => `<td class="num"><b>${uang ? rp(jml(key)) : num(jml(key))}</b></td>`).join('')}</tr></tbody></table></div>`
      : '<div class="kosong">Belum ada faktur pemasok. Klik <b>Upload faktur</b> untuk memasukkan export Rincian Faktur dari Accurate.</div>'}
      ${cocok}
      <h3 style="margin:18px 0 6px">Riwayat upload faktur</h3>
      ${up.length ? tabel([{ k: 'diupload_at', judul: 'Diupload', fmt: (v, r) => `${esc(fmtWaktu(v))}${r.oleh ? `<div class="muted small">${esc(r.oleh)}</div>` : ''}` },
        { k: 'jenis', judul: 'Laporan', fmt: (v, r) => `Rincian Faktur ${v === 'penjualan' ? 'Penjualan' : 'Pembelian'}${r.perusahaan ? `<div class="muted small">${esc(r.perusahaan)}</div>` : ''}` },
        { k: 'nama_file', judul: 'File' }, { k: 'baru', judul: 'Faktur baru', num: true, fmt: (v, r) => `${num(v)} / ${num(r.jumlah)}` }], up)
        : '<div class="kosong">Belum ada upload.</div>'}`;
    const tb = $('#apRingkas', box);
    if (tb) {
      const buka = (tr) => { const x = ps[Number(tr.dataset.i)]; if (!x) return; f.ap = 'faktur'; f.apStatus = 'terbuka'; f.apPemasok = String(x.id); tampil(); };
      tb.addEventListener('click', (e) => { const tr = e.target.closest('tr.klik'); if (tr) buka(tr); });
      tb.addEventListener('keydown', (e) => { const tr = e.target.closest('tr.klik'); if (tr && e.key === 'Enter') buka(tr); });
    }
    unduh = () => unduhXlsxAoa(`Utang_pemasok_${f.toko}_${ring.per}.xlsx`, [['Utang pemasok', [
      ['Pemasok', ...KOL.map(([, j]) => j)], ...ps.map((x) => [x.nama, ...KOL.map(([key]) => Number(x[key]))]),
      ['Jumlah', ...KOL.map(([key]) => jml(key))]], [34, 12, 16, 15, 15, 15, 15, 16, 16, 16]]]);
  }

  function tampilDaftarFaktur(box, rows, bank) {
    const sisa = rows.reduce((s, r) => s + Number(r.sisa), 0);
    const total = rows.reduce((s, r) => s + Number(r.total), 0);
    $('#kuSub', el).textContent = `${{ terbuka: 'Belum lunas', lunas: 'Lunas', semua: 'Semua faktur', batal: 'Dibatalkan' }[f.apStatus]} · ${num(rows.length)} faktur · total ${rp(total)}${f.apStatus === 'batal' ? '' : ` · sisa ${rp(sisa)}`}`;
    box.innerHTML = `${bank}<div id="apDaftar">${tabel([
      { k: 'tanggal', judul: 'Tanggal', fmt: (v, r) => `${esc(fmtTgl(v))}${r.sebelum_mulai ? '<div class="muted small">sebelum pembukuan</div>' : ''}` },
      { k: 'nomor', judul: 'Nomor', fmt: (v) => `<span class="mono">${esc(v)}</span>` },
      { k: 'pemasok', judul: 'Pemasok' },
      { k: 'jatuh_tempo', judul: 'Jatuh tempo', fmt: (v, r) => (v ? (lewatTempo(r) ? `<span class="pill bad">${esc(fmtTgl(v))}</span>` : esc(fmtTgl(v))) : '<span class="muted">-</span>') },
      { k: 'total', judul: 'Total', num: true, fmt: (v) => rpSen(v) },
      { k: 'dibayar', judul: 'Dibayar', num: true, fmt: (v) => (Number(v) ? rpSen(v) : '<span class="muted">-</span>') },
      { k: 'sisa', judul: 'Sisa', num: true, fmt: (v, r) => (r.dibatalkan_at ? '' : `<b>${rpSen(v)}</b>`) },
      { k: 'status', judul: 'Status', fmt: (v, r) => `${pillFaktur(r)}${r.dibatalkan_at && r.alasan_batal ? `<div class="muted small">${esc(r.alasan_batal)}</div>` : ''}${
        !r.dibatalkan_at && bisaDibulatkan(Number(r.sisa), Number(r.dibayar)) ? '<div class="small"><span class="pill warn">sisa kecil: bisa dibulatkan</span></div>' : ''}` },
    ], rows, { klik: true, kosong: f.apStatus === 'terbuka' ? 'Tidak ada faktur yang belum lunas.' : 'Tidak ada faktur.' })}</div>`;
    onBaris($('#apDaftar', box), rows, (r) => detailFaktur(r.id));
    unduh = () => unduhXlsxAoa(`Faktur_pemasok_${f.toko}_${f.apStatus}.xlsx`, [['Faktur', [
      ['Tanggal', 'Nomor', 'Pemasok', 'Pelanggan', 'Jatuh tempo', 'Subtotal', 'Diskon', 'Biaya', 'PPN', 'Total', 'Dibayar', 'Sisa', 'Status'],
      ...rows.map((r) => [r.tanggal, r.nomor, r.pemasok, r.pelanggan || '', r.jatuh_tempo || '', Number(r.subtotal), Number(r.diskon), Number(r.biaya),
        Number(r.pajak), Number(r.total), Number(r.dibayar), Number(r.sisa), r.dibatalkan_at ? 'Dibatalkan' : STATUS_FAKTUR[r.status][1]]),
    ], [11, 20, 28, 22, 11, 14, 12, 12, 12, 14, 14, 14, 16]]]);
  }

  function tampilDaftarBayar(box, rows, bank, p) {
    const aktif = rows.filter((y) => !y.dibatalkan_at);
    $('#kuSub', el).textContent = `${fmtTgl(p.dari)} – ${fmtTgl(p.sampai)} · ${num(aktif.length)} pembayaran · ${rp(aktif.reduce((s, y) => s + Number(y.jumlah), 0))}`
      + ` · belum dibagi ${rp(aktif.reduce((s, y) => s + Number(y.belum), 0))}`;
    box.innerHTML = `${bank}${rows.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Tanggal</th><th>Pemasok</th><th>Dari</th><th class="num">Jumlah</th>
        <th>Dibagi ke faktur</th><th class="num">Belum dibagi</th><th></th></tr></thead><tbody id="apBayarBaris">
      ${rows.map((y, i) => `<tr${y.dibatalkan_at ? ' style="opacity:.6"' : ''}>
        <td style="white-space:nowrap">${esc(fmtTgl(y.tanggal))}${y.oleh ? `<div class="muted small">${esc(y.oleh)}</div>` : ''}</td>
        <td>${esc(y.pemasok)}${y.keterangan ? `<div class="muted small">${esc(y.keterangan)}</div>` : ''}</td>
        <td>${y.akun === AKUN_PEMBULATAN ? '<span class="pill">Pembulatan</span><div class="muted small">sisa kecil, tidak ditransfer</div>' : esc(y.akun_nama)}${y.bank_mutasi_id ? `<div class="muted small">mutasi bank: ${esc(y.bank_keterangan || '')}</div>`
          : ['1103', '1104'].includes(y.akun) && !y.dibatalkan_at ? '<div class="small"><span class="pill warn">belum dicocokkan dengan mutasi</span></div>' : ''}</td>
        <td class="num">${rpSen(y.jumlah)}</td>
        <td>${y.bagi.filter((g) => !g.dibatalkan_at).map((g) => `<div class="small" style="white-space:nowrap"><span class="mono">${esc(g.nomor)}</span> ${rpSen(g.jumlah)}
            ${y.dibatalkan_at ? '' : `<button class="btn ghost sm" data-batal-bagi="${g.id}" title="Batalkan pembagian ini" aria-label="Batalkan pembagian ke ${esc(g.nomor)}">✕</button>`}</div>`).join('')
          || '<span class="muted small">-</span>'}</td>
        <td class="num">${Number(y.belum) ? `<span class="pill warn">${rpSen(y.belum)}</span>` : ''}</td>
        <td style="white-space:nowrap">${y.dibatalkan_at ? `<span class="pill bad">Dibatalkan</span><div class="muted small">${esc(y.alasan_batal || '')}</div>`
          : `${Number(y.belum) ? `<button class="btn sm primary" data-bagi="${i}">Bagi ke faktur</button> ` : ''}${['1103', '1104'].includes(y.akun) && !y.bank_mutasi_id ? `<button class="btn sm" data-hubung="${i}">Cocokkan mutasi</button> ` : ''}${isKeuangan() ? `<button class="btn sm danger" data-batal-bayar="${i}">Batalkan</button>` : ''}`}</td></tr>`).join('')}
      </tbody></table></div>`
      : '<div class="kosong">Tidak ada pembayaran di periode ini. Klik <b>Catat pembayaran</b>.</div>'}
      <p class="muted small">Pembayaran dari Bank BCA / BTN yang dicatat manual sebaiknya dicocokkan dengan baris mutasinya setelah mutasi bank diupload,
        supaya tidak dijurnal dua kali (baris mutasi berakun Utang Usaha sudah menjurnal pembayaran itu).</p>`;
    const tb = $('#apBayarBaris', box);
    if (tb) {
      tb.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.bagi) formBagi(rows[Number(b.dataset.bagi)]);
        else if (b.dataset.hubung) hubungMutasi(rows[Number(b.dataset.hubung)]);
        else if (b.dataset.batalBayar) {
          const y = rows[Number(b.dataset.batalBayar)];
          mintaAlasan('Batalkan pembayaran', `${esc(fmtTgl(y.tanggal))} · ${esc(y.pemasok)} · ${rpSen(y.jumlah)}. Pembagiannya ke faktur ikut dibatalkan.`,
            'Batalkan pembayaran', (alasan) => rpc('keuangan_ap_batal_bayar', { p_pembayaran_id: y.id, p_alasan: alasan }), 'Pembayaran dibatalkan.');
        } else if (b.dataset.batalBagi) {
          mintaAlasan('Batalkan pembagian', 'Faktur kembali belum lunas dan jumlahnya bisa dibagi ulang ke faktur lain. Pembagian dari Pembulatan: pembulatannya ikut dibatalkan.', 'Batalkan pembagian',
            (alasan) => rpc('keuangan_ap_batal_bagi', { p_bagi_id: Number(b.dataset.batalBagi), p_alasan: alasan }), 'Pembagian dibatalkan.');
        }
      });
    }
    unduh = () => unduhXlsxAoa(`Pembayaran_pemasok_${f.toko}_${p.dari}_${p.sampai}.xlsx`, [['Pembayaran', [
      ['Tanggal', 'Pemasok', 'Dari', 'Jumlah', 'Dibagi', 'Belum dibagi', 'Faktur', 'Keterangan', 'Dicatat oleh', 'Status'],
      ...rows.map((y) => [y.tanggal, y.pemasok, y.akun_nama, Number(y.jumlah), Number(y.dibagi), Number(y.belum),
        y.bagi.filter((g) => !g.dibatalkan_at).map((g) => `${g.nomor} (${g.jumlah})`).join(', '), y.keterangan || '', y.oleh || '',
        y.dibatalkan_at ? `Dibatalkan: ${y.alasan_batal || ''}` : '']),
    ], [11, 28, 18, 15, 15, 15, 40, 30, 16, 20]]]);
  }

  // Modal alasan untuk pembatalan; fn(alasan) menjalankan RPC-nya
  function mintaAlasan(judul, ket, label, fn, pesan, lanjut = muat) {
    modal({
      judul,
      isi: `<p style="margin-top:0">${ket}</p><label class="f">Alasan<input id="apAlasan" placeholder="mis. salah pemasok, salah jumlah"></label>`,
      aksi: [{ label: 'Tutup' }, { label, kelas: 'danger', onClick: async ({ tutup, el: m }) => {
        const alasan = $('#apAlasan', m).value.trim();
        if (!alasan) { toast('Isi alasannya dulu.', 'bad'); return; }
        await fn(alasan);
        tutup(); toast(pesan); lanjut();
      } }],
    });
  }

  async function detailFaktur(id) {
    let d;
    try { d = await rpc('keuangan_ap_faktur_detail', { p_faktur_id: id }); } catch (e) { toast(pesanError(e), 'bad'); return; }
    const sisa = Number(d.total) - Number(d.dibayar);
    const status = d.dibatalkan_at ? null : Number(d.dibayar) === 0 ? 'belum' : sisa > 0 ? 'sebagian' : 'lunas';
    const bagiAktif = d.bagi.filter((g) => !g.dibatalkan_at);
    const m = modal({
      judul: `Faktur ${d.nomor}`, lebar: true,
      isi: `<table class="tbl" style="margin-bottom:12px"><tbody>
          <tr><td>Pemasok</td><td><b>${esc(d.pemasok)}</b>${d.pelanggan ? ` · pelanggan di Accurate: ${esc(d.pelanggan)}` : ''}</td></tr>
          <tr><td>Tanggal · jatuh tempo</td><td>${esc(fmtTgl(d.tanggal))} · ${d.jatuh_tempo ? esc(fmtTgl(d.jatuh_tempo)) : '-'}</td></tr>
          ${d.no_pengiriman || d.no_pajak ? `<tr><td>No. pengiriman · faktur pajak</td><td>${esc(d.no_pengiriman || '-')} · ${esc(d.no_pajak || '-')}</td></tr>` : ''}
          <tr><td>Subtotal · diskon · biaya · PPN</td><td>${rpSen(d.subtotal)} · ${rpSen(d.diskon)} · ${rpSen(d.biaya)} · ${rpSen(d.pajak)}</td></tr>
          <tr><td>Total · dibayar · sisa</td><td><b>${rpSen(d.total)}</b> · ${rpSen(d.dibayar)} · <b>${rpSen(sisa)}</b>
            ${d.dibatalkan_at ? pillFaktur(d) : pillFaktur({ status })}</td></tr>
          ${d.dibatalkan_at ? `<tr><td>Dibatalkan</td><td>${esc(fmtWaktu(d.dibatalkan_at))} · ${esc(d.alasan_batal || '')}</td></tr>` : ''}
        </tbody></table>
        <h3 style="margin:0 0 6px">Barang</h3>
        ${tabel([{ k: 'sku', judul: 'SKU', fmt: (v, r) => `<span class="mono">${esc(v)}</span>${r.dikenal ? '' : ' <span class="pill warn">tidak ada di master</span>'}` },
          { k: 'nama', judul: 'Nama' }, { k: 'qty', judul: 'Qty', num: true, fmt: (v) => num(v, 3) },
          { k: 'satuan', judul: 'Satuan', fmt: (v, r) => `${esc(v || '-')}${r.satuan_master && v ? ' <span class="muted small">(master)</span>' : ''}` },
          { k: 'harga', judul: 'Harga', num: true, fmt: (v) => (v === null ? '' : rpSen(v)) },
          { k: 'diskon', judul: 'Diskon', num: true, fmt: (v) => (Number(v) ? rpSen(v) : '') }, { k: 'total', judul: 'Total', num: true, fmt: (v) => rpSen(v) }], d.barang)}
        <h3 style="margin:14px 0 6px">Pembayaran</h3>
        ${d.bagi.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Tanggal bayar</th><th>Dari</th><th class="num">Jumlah</th><th>Dicatat</th><th></th></tr></thead><tbody>
          ${d.bagi.map((g) => `<tr${g.dibatalkan_at ? ' style="opacity:.6"' : ''}><td>${esc(fmtTgl(g.tanggal))}</td><td>${esc(namaAkunBayar(g.akun))}</td>
            <td class="num">${rpSen(g.jumlah)}</td><td>${esc(g.oleh || '')}<div class="muted small">${esc(fmtWaktu(g.dibuat_at))}</div></td>
            <td>${g.dibatalkan_at ? `<span class="pill bad">Dibatalkan</span> <span class="muted small">${esc(g.alasan_batal || '')}</span>`
              : `<button class="btn sm" data-batal-bagi="${g.id}">Batalkan pembagian</button>`}</td></tr>`).join('')}
          </tbody></table></div>` : '<div class="kosong">Belum ada pembayaran untuk faktur ini.</div>'}`,
      aksi: [{ label: 'Tutup' },
        ...(!d.dibatalkan_at && bisaDibulatkan(sisa, Number(d.dibayar)) ? [{ label: `Bulatkan sisa ${rpSen(sisa)}`, kelas: 'primary', onClick: async ({ tutup }) => {
          const ok = await konfirmasi(`Bulatkan sisa faktur ${d.nomor}`, `Sisa <b>${rpSen(sisa)}</b> tidak ditransfer dan dibukukan ke akun <b>Pembulatan</b>, sehingga faktur ini <b>lunas</b>.
            Tanggalnya mengikuti pembayaran terakhir faktur ini. Bisa dibatalkan lewat "Batalkan pembagian".`, 'Bulatkan');
          if (!ok) return;
          await rpc('keuangan_ap_pembulatan', { p_faktur_id: d.id, p_tanggal: null });
          tutup(); toast(`Sisa faktur ${d.nomor} dibulatkan. Faktur lunas.`, 'ok'); muat();
        } }] : []),
        ...(isKeuangan() && !d.dibatalkan_at ? [{ label: 'Batalkan faktur', kelas: 'danger', onClick: async ({ tutup }) => {
          if (bagiAktif.length) { toast('Faktur ini sudah dibayar. Batalkan dulu pembagian pembayarannya.', 'bad'); return; }
          tutup();
          mintaAlasan(`Batalkan faktur ${d.nomor}`, 'Faktur tidak dihitung lagi sebagai utang dan tidak dijurnal. Bila faktur diubah di Accurate, upload ulang file-nya setelah dibatalkan.',
            'Batalkan faktur', (alasan) => rpc('keuangan_ap_batal_faktur', { p_faktur_id: d.id, p_alasan: alasan }), 'Faktur dibatalkan.');
        } }] : [])],
    });
    m.el.querySelectorAll('[data-batal-bagi]').forEach((b) => b.addEventListener('click', () => {
      m.tutup();
      mintaAlasan('Batalkan pembagian', 'Faktur kembali belum lunas dan jumlahnya bisa dibagi ulang ke faktur lain. Pembagian dari Pembulatan: pembulatannya ikut dibatalkan.', 'Batalkan pembagian',
        (alasan) => rpc('keuangan_ap_batal_bagi', { p_bagi_id: Number(b.dataset.batalBagi), p_alasan: alasan }), 'Pembagian dibatalkan.');
    }));
  }

  // Tabel faktur belum lunas satu pemasok dengan isian "dibayar sekarang". jumlahFn() = uang yang boleh dibagi.
  function isianBagi(box, faktur, jumlahFn) {
    box.innerHTML = faktur.length ? `<div class="row" style="margin:6px 0">
        <button class="btn sm" type="button" data-otomatis>Isi otomatis (terlama dulu)</button><button class="btn sm ghost" type="button" data-kosong>Kosongkan</button>
        <span class="small" data-info></span></div>
      <div class="tbl-wrap" style="max-height:300px;overflow:auto"><table class="tbl"><thead><tr><th>Tanggal</th><th>Nomor</th><th>Jatuh tempo</th>
        <th class="num">Sisa tagihan</th><th>Lunas</th><th class="num">Dibayar sekarang</th><th>Pembulatan</th></tr></thead><tbody>
        ${faktur.map((x, i) => `<tr><td>${esc(fmtTgl(x.tanggal))}</td><td class="mono">${esc(x.nomor)}</td>
          <td>${x.jatuh_tempo ? (lewatTempo(x) ? `<span class="pill bad">${esc(fmtTgl(x.jatuh_tempo))}</span>` : esc(fmtTgl(x.jatuh_tempo))) : '-'}</td>
          <td class="num">${rpSen(x.sisa)}</td>
          <td><input type="checkbox" class="apLunas" data-i="${i}" aria-label="Bayar penuh faktur ${esc(x.nomor)}" title="Centang = dibayar penuh sebesar sisa tagihan"></td>
          <td class="num"><input class="apBagi" data-i="${i}" inputmode="decimal" style="width:140px;text-align:right"
            aria-label="Dibayar untuk faktur ${esc(x.nomor)}"></td>
          <td><label class="small apBulatL hidden" style="white-space:nowrap"><input type="checkbox" class="apBulat" data-i="${i}" aria-label="Bulatkan sisa faktur ${esc(x.nomor)}">
            bulatkan sisa <b class="apBulatSisa"></b></label></td></tr>`).join('')}
      </tbody></table></div>
      <div class="muted small" style="margin-top:4px">Centang <b>Lunas</b> = nota dibayar penuh. <b>Bulatkan sisa</b> muncul bila sisa nota sesudah pembayaran paling banyak ${rp(BATAS_PEMBULATAN)}:
        sisanya dibukukan ke akun Pembulatan dan nota menjadi lunas.</div>`
      : '<div class="kosong">Pemasok ini tidak punya faktur yang belum lunas. Pembayaran tetap bisa dicatat dan dibagi nanti.</div>';
    const inputs = () => $$('.apBagi', box);
    const lunasEl = () => $$('.apLunas', box);
    const bulatEl = () => $$('.apBulat', box);
    const daftar = () => inputs().map((inp, i) => ({ faktur_id: faktur[i].id, jumlah: bacaIsian(inp.value), inp, x: faktur[i], lunas: lunasEl()[i], bulat: bulatEl()[i] }));
    const hitung = () => {
      const info = box.querySelector('[data-info]');
      if (!info) return;
      let salah = false;
      let total = 0;
      let bulatTotal = 0;
      for (const b of daftar()) {
        const v = b.inp.value.trim() ? b.jumlah : 0;
        const keliru = Number.isNaN(v) || v < 0 || v > Number(b.x.sisa) + 0.001;
        b.inp.style.borderColor = keliru ? 'var(--bad, #c0392b)' : '';
        salah = salah || keliru;
        if (!keliru) total += v;
        // Lunas = isian sama dengan sisa tagihan; bulatkan hanya untuk sisa kecil dari nota yang sudah / sedang dibayar
        const sisaBaru = keliru ? NaN : Math.round((Number(b.x.sisa) - v) * 100) / 100;
        b.lunas.checked = !keliru && v > 0 && Math.abs(sisaBaru) < 0.005;
        const boleh = !keliru && bisaDibulatkan(sisaBaru, Number(b.x.dibayar) + v);
        const label = b.bulat.closest('.apBulatL');
        label.classList.toggle('hidden', !boleh);
        if (!boleh) b.bulat.checked = false;
        else label.querySelector('.apBulatSisa').textContent = rpSen(sisaBaru);
        if (b.bulat.checked) bulatTotal += sisaBaru;
      }
      const jml = jumlahFn();
      const sisa = Math.round((jml - total) * 100) / 100;
      info.innerHTML = `Dibagi <b>${rpSen(total)}</b>${jml ? ` dari ${rpSen(jml)} · ${sisa < 0 ? `<span class="pill bad">lebih ${rpSen(-sisa)}</span>`
        : sisa > 0 ? `sisa belum dibagi ${rpSen(sisa)}` : '<span class="pill ok">habis dibagi</span>'}` : ''}${bulatTotal > 0 ? ` · pembulatan ${rpSen(Math.round(bulatTotal * 100) / 100)}` : ''}${salah ? ' · <span class="pill bad">ada isian melebihi sisa tagihan</span>' : ''}`;
    };
    if (faktur.length) {
      box.querySelector('[data-otomatis]').addEventListener('click', () => {
        const u = MbFaktur.usulBagi(jumlahFn(), faktur.map((x) => ({ id: x.id, tanggal: x.tanggal, jatuh_tempo: x.jatuh_tempo, no: x.nomor, sisa: Number(x.sisa) })));
        const peta = new Map(u.bagi.map((b) => [b.faktur_id, b.jumlah]));
        inputs().forEach((inp, i) => { inp.value = isiAngka(peta.get(faktur[i].id) || 0); });
        hitung();
      });
      box.querySelector('[data-kosong]').addEventListener('click', () => { inputs().forEach((inp) => { inp.value = ''; }); hitung(); });
      box.addEventListener('input', (e) => { if (e.target.classList.contains('apBagi')) hitung(); });
      box.addEventListener('change', (e) => {
        if (e.target.classList.contains('apLunas')) {
          const i = Number(e.target.dataset.i);
          inputs()[i].value = e.target.checked ? isiAngka(faktur[i].sisa) : '';
          hitung();
        } else if (e.target.classList.contains('apBulat')) hitung();
      });
      hitung();
    }
    return {
      hitung,
      // Daftar { faktur_id, jumlah } yang diisi; melempar galat bila isian tidak benar
      bagi() {
        const out = [];
        for (const b of daftar()) {
          if (!b.inp.value.trim()) {
            if (b.bulat.checked) out.push({ faktur_id: b.faktur_id, jumlah: 0, bulatkan: true });
            continue;
          }
          if (Number.isNaN(b.jumlah) || b.jumlah < 0) throw new Error(`Isian faktur ${b.x.nomor} bukan angka.`);
          if (b.jumlah > Number(b.x.sisa) + 0.001) throw new Error(`Isian faktur ${b.x.nomor} melebihi sisa tagihannya.`);
          if (b.jumlah > 0 || b.bulat.checked) out.push({ faktur_id: b.faktur_id, jumlah: b.jumlah, ...(b.bulat.checked ? { bulatkan: true } : {}) });
        }
        const total = out.reduce((s, b) => s + b.jumlah, 0);
        if (total > jumlahFn() + 0.001) throw new Error('Jumlah yang dibagi melebihi jumlah pembayaran.');
        return out;
      },
    };
  }

  const fakturTerbuka = (pemasokId) => rpc('keuangan_ap_faktur', { p_kode_toko: f.toko, p_status: 'terbuka', p_pemasok_id: pemasokId })
    .then((r) => r.sort((a, b) => String(a.jatuh_tempo || a.tanggal).localeCompare(String(b.jatuh_tempo || b.tanggal)) || String(a.tanggal).localeCompare(String(b.tanggal))));

  async function formBayar({ dariBank = false } = {}) {
    let calon = [];
    try { calon = await rpc('keuangan_ap_bank_calon', { p_kode_toko: f.toko }); } catch (e) { toast(pesanError(e), 'bad'); return; }
    let isian = null;
    let urutF = 0;
    const mutasi = (v) => (String(v).startsWith('M:') ? calon.find((c) => `M:${c.id}` === v) : null);
    modal({
      judul: `Catat pembayaran ke pemasok · ${labelToko()}`, lebar: true,
      isi: `<div class="form">
          <div class="grid g2">
            <label class="f">Dibayar dari<select id="byAkun">
              ${AKUN_BAYAR.map(([a, n]) => `<option value="${a}">${esc(n)}</option>`).join('')}
              ${calon.length ? `<optgroup label="Transfer di mutasi bank (berakun Utang Usaha)">${calon.map((c) => `<option value="M:${c.id}">${esc(fmtTgl(c.tanggal))} · Bank ${esc(c.bank)}
                · ${esc(rpSen(c.jumlah))} · ${esc(String(c.keterangan).slice(0, 50))}</option>`).join('')}</optgroup>` : ''}</select></label>
            <label class="f">Pemasok<select id="byPemasok"><option value="">Pilih pemasok…</option>
              ${apPemasok.map((p) => `<option value="${p.id}" ${String(p.id) === String(f.apPemasok) ? 'selected' : ''}>${esc(p.nama)}</option>`).join('')}</select></label>
            <label class="f">Tanggal bayar<input type="date" id="byTgl" value="${hariIni()}" max="${hariIni()}"></label>
            <label class="f">Jumlah<input id="byJml" inputmode="decimal" placeholder="mis. 1.500.000"></label>
          </div>
          <label class="f">Keterangan<input id="byKet" maxlength="300" placeholder="mis. tunai ke sales, giro no. …"></label>
          <p class="muted small" id="byCatatan" style="margin:0"></p>
          <div><b>Bagi ke faktur</b> <span class="muted small">(boleh dikosongkan dan dibagi nanti)</span><div id="byFaktur"><div class="kosong">Pilih pemasoknya dulu.</div></div></div>
        </div>`,
      aksi: [{ label: 'Batal' }, { label: 'Simpan pembayaran', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
        const pemasok = $('#byPemasok', m).value;
        if (!pemasok) { toast('Pilih pemasoknya dulu.', 'bad'); return; }
        const sumber = $('#byAkun', m).value;
        const c = mutasi(sumber);
        const jumlah = c ? Number(c.jumlah) : bacaIsian($('#byJml', m).value);
        if (!c && !(jumlah > 0)) { toast('Isi jumlah pembayaran.', 'bad'); return; }
        const bagi = isian ? isian.bagi() : [];
        const p = { pemasok_id: Number(pemasok), keterangan: $('#byKet', m).value.trim(), bagi };
        if (c) p.bank_mutasi_id = c.id;
        else Object.assign(p, { akun: sumber, tanggal: $('#byTgl', m).value, jumlah });
        await rpc('keuangan_ap_catat_bayar', { p_kode_toko: f.toko, p });
        const dibagi = bagi.reduce((s, b) => s + b.jumlah, 0);
        tutup();
        const nBulat = bagi.filter((b) => b.bulatkan).length;
        toast(`${dibagi < jumlah - 0.001 ? `Pembayaran dicatat. ${rpSen(jumlah - dibagi)} belum dibagi ke faktur.` : 'Pembayaran dicatat dan dibagi ke faktur.'}${nBulat ? ` Sisa ${num(nBulat)} nota dibulatkan (lunas).` : ''}`);
        muat();
      } }],
      onBuka: (m) => {
        const jumlahNow = () => { const c = mutasi($('#byAkun', m).value); return c ? Number(c.jumlah) : (bacaIsian($('#byJml', m).value) || 0); };
        const ubahSumber = () => {
          const c = mutasi($('#byAkun', m).value);
          $('#byTgl', m).disabled = !!c;
          $('#byJml', m).disabled = !!c;
          if (c) { $('#byTgl', m).value = c.tanggal; $('#byJml', m).value = isiAngka(c.jumlah); }
          const a = c ? c.akun : $('#byAkun', m).value;
          $('#byCatatan', m).innerHTML = c ? 'Tanggal dan jumlah mengikuti mutasi bank. Jurnalnya sudah dibuat dari baris mutasi itu (tidak dijurnal dua kali).'
            : a === '3101' ? 'Dibayar oleh kantor pusat: utang toko berkurang dan dicatat sebagai modal dari kantor pusat.'
              : ['1103', '1104'].includes(a) ? 'Setelah mutasi bank diupload dan transfernya diberi akun Utang Usaha, cocokkan pembayaran ini dengan baris mutasinya, atau pilih langsung barisnya di daftar di atas.'
                : 'Dibayar tunai dari Kas Besar.';
          if (isian) isian.hitung();
        };
        const muatFakturPemasok = async () => {
          const id = $('#byPemasok', m).value;
          const box = $('#byFaktur', m);
          isian = null;
          if (!id) { box.innerHTML = '<div class="kosong">Pilih pemasoknya dulu.</div>'; return; }
          const n = ++urutF;
          box.innerHTML = '<div class="kosong">Memuat faktur…</div>';
          try {
            const rows = await fakturTerbuka(Number(id));
            if (n !== urutF) return;
            isian = isianBagi(box, rows, jumlahNow);
          } catch (e) { box.innerHTML = `<div class="kosong">${esc(pesanError(e))}</div>`; }
        };
        $('#byAkun', m).addEventListener('change', ubahSumber);
        $('#byPemasok', m).addEventListener('change', muatFakturPemasok);
        $('#byJml', m).addEventListener('input', () => { if (isian) isian.hitung(); });
        if (dariBank && calon.length) $('#byAkun', m).value = `M:${calon[0].id}`;
        ubahSumber();
        if ($('#byPemasok', m).value) muatFakturPemasok();
      },
    });
  }

  async function formBagi(y) {
    let rows;
    try { rows = await fakturTerbuka(y.pemasok_id); } catch (e) { toast(pesanError(e), 'bad'); return; }
    let isian = null;
    modal({
      judul: `Bagi pembayaran ke faktur · ${y.pemasok}`, lebar: true,
      isi: `<p style="margin-top:0">${esc(fmtTgl(y.tanggal))} · ${esc(y.akun_nama)} · ${rpSen(y.jumlah)} · <b>belum dibagi ${rpSen(y.belum)}</b></p><div id="bgFaktur"></div>`,
      aksi: [{ label: 'Batal' }, { label: 'Simpan pembagian', kelas: 'primary', onClick: async ({ tutup }) => {
        const bagi = isian.bagi();
        if (!bagi.length) { toast('Isi jumlah untuk faktur yang dibayar.', 'bad'); return; }
        await rpc('keuangan_ap_bagi', { p_pembayaran_id: y.id, p_bagi: bagi });
        const nBulat = bagi.filter((b) => b.bulatkan).length;
        tutup(); toast(`Pembagian disimpan.${nBulat ? ` Sisa ${num(nBulat)} nota dibulatkan (lunas).` : ''}`); muat();
      } }],
      onBuka: (m) => { isian = isianBagi($('#bgFaktur', m), rows, () => Number(y.belum)); },
    });
  }

  async function hubungMutasi(y) {
    let calon;
    try { calon = await rpc('keuangan_ap_bank_calon', { p_kode_toko: f.toko }); } catch (e) { toast(pesanError(e), 'bad'); return; }
    const cocok = calon.filter((c) => c.akun === y.akun && Math.abs(Number(c.jumlah) - Number(y.jumlah)) < 0.005);
    modal({
      judul: 'Cocokkan dengan mutasi bank', lebar: true,
      isi: `<p style="margin-top:0">${esc(fmtTgl(y.tanggal))} · ${esc(y.pemasok)} · ${esc(y.akun_nama)} · <b>${rpSen(y.jumlah)}</b></p>
        ${cocok.length ? `<p class="muted small">Pilih baris transfer keluar yang sama. Tanggal pembayaran ikut tanggal mutasi, dan pembayaran ini tidak dijurnal lagi.</p>
          <div class="tbl-wrap"><table class="tbl"><tbody>${cocok.map((c, i) => `<tr><td><input type="radio" name="hbPilih" value="${c.id}" ${i ? '' : 'checked'} aria-label="Pilih mutasi ${i + 1}"></td>
            <td>${esc(fmtTgl(c.tanggal))}</td><td>${esc(c.keterangan)}</td><td class="num">${rpSen(c.jumlah)}</td></tr>`).join('')}</tbody></table></div>`
          : `<div class="kosong">Belum ada transfer keluar ${esc(y.akun_nama)} sebesar ${rpSen(y.jumlah)} yang berakun Utang Usaha (2101).
            Upload mutasi banknya, lalu minta admin memberi akun 2101 pada baris transfer itu di tab Bank.</div>`}`,
      aksi: [{ label: 'Tutup' }, ...(cocok.length ? [{ label: 'Cocokkan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
        const v = m.querySelector('input[name="hbPilih"]:checked');
        if (!v) { toast('Pilih baris mutasinya.', 'bad'); return; }
        await rpc('keuangan_ap_hubung_bank', { p_pembayaran_id: y.id, p_bank_mutasi_id: Number(v.value) });
        tutup(); toast('Pembayaran dicocokkan dengan mutasi bank.'); muat();
      } }] : [])],
    });
  }

  // Upload export "Rincian Faktur Penjualan" (Accurate pemasok, mis. kantor pusat) atau "Rincian Faktur Pembelian"
  // ---------------------------------------------------------------- Persediaan & HPP (owner & admin kantor)
  // Nilai stok = stok Trizone × harga pokok rata-rata dari faktur; HPP per bulan = awal + pembelian − akhir. Jurnalnya baru
  // masuk pembukuan setelah owner menyalakan "Jurnal HPP otomatis".
  const SUMBER_HARGA = { faktur: ['ok', 'Faktur'], pricelist: ['warn', 'Pricelist kantor'], tanpa_harga: ['bad', 'Tanpa harga'] };
  const labelBulan = (b) => (b.akhir_bulan ? new Date(`${b.tanggal}T00:00:00Z`).toLocaleDateString('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    : `${fmtTgl(b.dari)} – ${fmtTgl(b.tanggal)} (sementara)`);

  // ---------------------------------------------------------------- Aset tetap & penyusutan
  // Penyusutan garis lurus per bulan, dihitung database (migrasi 39): (harga − nilai sisa) ÷ umur, mulai bulan perolehan,
  // dijurnal otomatis tiap akhir bulan. Hitungan di form hanya pratinjau.
  const BAYAR_ASET = [['', 'Sudah dicatat (mutasi bank, jurnal manual, atau saldo awal)'], ['1101', 'Kas Besar (tunai)'], ['3101', 'Dibayar kantor pusat']];
  const namaBulanIso = (t) => new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${t}T00:00:00Z`));
  const akhirBulanKe = (t, n) => { const d = new Date(`${t}T00:00:00Z`); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0)).toISOString().slice(0, 10); };
  const umurTeks = (b) => { const th = Math.floor(b / 12); const bl = b % 12; return [th ? `${th} tahun` : '', bl ? `${bl} bulan` : ''].filter(Boolean).join(' ') || '0 bulan'; };
  const dimilikiAset = (a, per) => !a.dibatalkan_at && a.tanggal_perolehan <= per && !(a.tanggal_lepas && a.tanggal_lepas <= per);
  const statusAset = (a, per) => (a.dibatalkan_at ? ['bad', 'Dibatalkan']
    : a.tanggal_lepas && a.tanggal_lepas <= per ? ['warn', `Dilepas ${fmtTgl(a.tanggal_lepas)}`]
      : a.tanggal_perolehan > per ? ['', 'Belum dimiliki']
        : a.bulan_jalan >= a.umur_bulan ? ['ok', 'Habis disusutkan'] : ['info', 'Disusutkan']);

  async function muatAset(box, masih) {
    const per = f.per;
    $('#kuJudul', el).textContent = `Aset tetap & penyusutan ${labelToko()}`;
    const d = await rpc('keuangan_aset', { p_kode_toko: f.toko, p_per: per });
    if (!masih()) return;
    const milik = d.aset.filter((a) => dimilikiAset(a, per));
    const jml = (k) => milik.reduce((t, a) => t + Number(a[k]), 0);
    const harga = jml('harga');
    const akm = jml('akumulasi');
    const perBulan = milik.filter((a) => a.bulan_jalan < a.umur_bulan).reduce((t, a) => t + Number(a.per_bulan), 0);
    const sebelum = jml('sebelum_mulai');
    $('#kuSub', el).textContent = `per ${fmtTgl(per)} · ${num(milik.length)} aset · pembukuan mulai ${fmtTgl(d.tanggal_mulai)}`;
    const stat = [
      ['Harga perolehan', rp(harga), `${num(milik.length)} aset yang dimiliki`],
      ['Akumulasi penyusutan', rp(akm), 'sampai akhir bulan terakhir yang sudah lewat'],
      ['Nilai buku', rp(harga - akm), 'harga perolehan − akumulasi'],
      ['Penyusutan per bulan', rp(perBulan), 'aset yang masih disusutkan'],
    ].map(([l, v, t]) => `<div class="card stat" style="margin:0"><div class="label">${l}</div><div class="nilai">${v}</div><div class="sub">${t}</div></div>`).join('');
    const sH = Number(d.buku_harga) - harga;
    const sA = Number(d.buku_akumulasi) - akm;
    const pil = (n) => (Math.abs(n) < 0.5 ? '<span class="pill ok">Cocok</span>' : '<span class="pill warn">Belum cocok</span>');
    const baris = (a) => {
      const st = statusAset(a, per);
      const ada = dimilikiAset(a, per);
      return `<tr class="klik" data-aset="${a.id}" tabindex="0"${a.dibatalkan_at ? ' style="opacity:.6"' : ''}>
        <td><b>${esc(a.nama)}</b>${a.keterangan ? `<div class="muted small">${esc(a.keterangan)}</div>` : ''}</td>
        <td>${esc(a.akun_nama)}</td><td>${esc(fmtTgl(a.tanggal_perolehan))}</td><td class="num">${rpSen(a.harga)}</td>
        <td class="num">${num(a.umur_bulan)} bln<div class="muted small">s.d. ${esc(namaBulanIso(a.selesai))}</div></td>
        <td class="num">${a.dibatalkan_at ? '' : rpSen(a.per_bulan)}</td><td class="num">${ada ? rpSen(a.akumulasi) : ''}</td>
        <td class="num">${ada ? `<b>${rpSen(Number(a.harga) - Number(a.akumulasi))}</b>` : ''}</td>
        <td><span class="pill ${st[0]}">${esc(st[1])}</span>${a.dibatalkan_at && a.alasan_batal ? `<div class="muted small">${esc(a.alasan_batal)}</div>` : ''}</td></tr>`;
    };
    box.innerHTML = `<div class="grid g4" style="margin-bottom:14px">${stat}</div>
      ${d.aset.length ? `<div class="tbl-wrap"><table class="tbl" id="atDaftar"><thead><tr><th>Aset</th><th>Jenis</th><th>Tgl perolehan</th><th class="num">Harga perolehan</th>
          <th class="num">Umur</th><th class="num">Penyusutan / bulan</th><th class="num">Akumulasi</th><th class="num">Nilai buku</th><th>Status</th></tr></thead>
          <tbody>${d.aset.map(baris).join('')}</tbody></table></div>`
    : '<div class="kosong">Belum ada aset tetap. Klik <b>Tambah aset</b> untuk mencatat inventaris, renovasi, atau kendaraan toko.</div>'}
      <p class="muted small">Penyusutan garis lurus: (harga perolehan − nilai sisa) ÷ umur dalam bulan, mulai bulan perolehan. Dijurnal otomatis tiap <b>akhir bulan</b>
        (Penyusutan / Akumulasi Penyusutan) sejak pembukuan mulai; bulan berjalan baru masuk di akhir bulan. Klik satu aset untuk jadwalnya.</p>
      <div class="card" style="margin:14px 0 0;max-width:760px"><h3 style="margin-top:0">Cocokkan dengan buku</h3><table class="tbl" id="atCocok"><thead><tr><th></th>
          <th class="num">Daftar aset</th><th class="num">Di neraca</th><th class="num">Selisih</th></tr></thead><tbody>
        <tr><td>Harga perolehan aset tetap</td><td class="num">${rp(harga)}</td><td class="num">${rp(d.buku_harga)}</td><td class="num">${rp(sH)} ${pil(sH)}</td></tr>
        <tr><td>Akumulasi penyusutan</td><td class="num">${rp(akm)}</td><td class="num">${rp(d.buku_akumulasi)}</td><td class="num">${rp(sA)} ${pil(sA)}</td></tr></tbody></table>
        <p class="muted small" style="margin-bottom:0">Aset yang dibeli sebelum pembukuan mulai: harga perolehan dan akumulasi penyusutan sampai sebelum mulai
          (${rp(sebelum)}) diisi di tab <b>Saldo awal &amp; pengaturan</b>. Pembelian sesudahnya yang "sudah dicatat" harus memakai akun aset tetap di mutasi bank / jurnal manual.</p></div>`;
    const buka = (tr) => { const a = d.aset.find((x) => String(x.id) === tr.dataset.aset); if (a) detailAset(a, d); };
    box.querySelectorAll('tr[data-aset]').forEach((tr) => {
      tr.addEventListener('click', () => buka(tr));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') buka(tr); });
    });
    unduh = () => unduhXlsxAoa(`Aset_tetap_${f.toko}_${per}.xlsx`, [['Aset tetap', [
      ['Nama', 'Jenis', 'Tanggal perolehan', 'Harga perolehan', 'Nilai sisa', 'Umur (bulan)', 'Penyusutan per bulan', 'Selesai disusutkan', 'Akumulasi', 'Nilai buku', 'Status', 'Keterangan'],
      ...d.aset.map((a) => { const ada = dimilikiAset(a, per); return [a.nama, a.akun_nama, a.tanggal_perolehan, Number(a.harga), Number(a.nilai_sisa), a.umur_bulan, Number(a.per_bulan), a.selesai,
        ada ? Number(a.akumulasi) : null, ada ? Number(a.harga) - Number(a.akumulasi) : null, statusAset(a, per)[1], a.keterangan || '']; })]]]);
  }

  function formAset() {
    const jenis = akunList.filter((a) => a.kelompok === 'Aset Tidak Lancar' && a.saldo_normal === 'D');
    const mulai = info().tanggal_mulai;
    modal({
      judul: `Tambah aset tetap · ${labelToko()}`, lebar: true,
      isi: `<div class="form">
        <label class="f">Nama aset<input id="atNama" placeholder="mis. Rak gondola 10 unit, AC 1 PK, renovasi lantai" autocomplete="off"></label>
        <div class="grid g2"><label class="f">Jenis aset<select id="atAkun">${jenis.map((a) => `<option value="${esc(a.kode)}">${esc(a.kode)} · ${esc(a.nama)}</option>`).join('')}</select></label>
          <label class="f">Tanggal perolehan<input type="date" id="atTgl" value="${esc(hariIni())}" max="${esc(hariIni())}"></label></div>
        <div class="grid g2"><label class="f">Harga perolehan (Rp)<input id="atHarga" inputmode="decimal" autocomplete="off"></label>
          <label class="f">Umur manfaat (bulan)<input id="atUmur" inputmode="numeric" value="48" autocomplete="off"></label></div>
        <div class="grid g2"><label class="f">Nilai sisa di akhir umur (Rp, boleh kosong)<input id="atSisa" inputmode="decimal" autocomplete="off"></label>
          <label class="f">Pembelian dibayar dari<select id="atBayar">${BAYAR_ASET.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label></div>
        <label class="f">Keterangan (boleh kosong)<input id="atKet" autocomplete="off"></label>
        <div class="alert" id="atPrev"></div></div>`,
      aksi: [{ label: 'Batal' }, { label: 'Simpan aset', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
        const harga = bacaIsian($('#atHarga', m).value);
        const sisa = $('#atSisa', m).value.trim() ? bacaIsian($('#atSisa', m).value) : 0;
        const umur = Number($('#atUmur', m).value.trim());
        if (!$('#atNama', m).value.trim()) { toast('Isi nama asetnya dulu.', 'bad'); return; }
        if (!(harga > 0)) { toast('Isi harga perolehan.', 'bad'); return; }
        if (Number.isNaN(sisa)) { toast('Nilai sisa bukan angka.', 'bad'); return; }
        if (!Number.isInteger(umur) || umur < 1) { toast('Umur manfaat diisi dalam bulan, mis. 48.', 'bad'); return; }
        await rpc('keuangan_aset_simpan', { p_kode_toko: f.toko, p_data: { nama: $('#atNama', m).value, akun: $('#atAkun', m).value, tanggal_perolehan: $('#atTgl', m).value,
          harga, nilai_sisa: sisa, umur_bulan: umur, akun_bayar: $('#atBayar', m).value, keterangan: $('#atKet', m).value } });
        tutup(); toast('Aset tetap disimpan.', 'ok'); muat();
      } }],
      onBuka: (m) => {
        const prev = () => {
          const harga = bacaIsian($('#atHarga', m).value);
          const sisa = $('#atSisa', m).value.trim() ? bacaIsian($('#atSisa', m).value) : 0;
          const umur = Number($('#atUmur', m).value.trim());
          const tgl = $('#atTgl', m).value;
          const box = $('#atPrev', m);
          if (!(harga > 0) || Number.isNaN(sisa) || sisa < 0 || sisa >= harga || !Number.isInteger(umur) || umur < 1 || umur > 600 || !tgl) {
            box.innerHTML = '<span class="muted">Isi harga perolehan, umur manfaat, dan tanggal untuk melihat hitungan penyusutannya.</span>';
            return;
          }
          const per = Math.floor(((harga - sisa) / umur) * 100 + 1e-6) / 100;
          const lama = tgl < mulai ? Array.from({ length: umur }, (_, i) => akhirBulanKe(tgl, i)).filter((t) => t < mulai).length : 0;
          box.innerHTML = `Penyusutan <b>${rpSen(per)}</b> per bulan selama ${num(umur)} bulan (${esc(umurTeks(umur))}), dari <b>${esc(namaBulanIso(tgl))}</b> sampai <b>${esc(namaBulanIso(akhirBulanKe(tgl, umur - 1)))}</b>.
            ${tgl < mulai ? `<div style="margin-top:6px">Dibeli sebelum pembukuan mulai (${esc(fmtTgl(mulai))}): pilih "Sudah dicatat", lalu masukkan harga perolehan dan akumulasi penyusutan
              ${num(lama)} bulan (<b>${rpSen(lama >= umur ? harga - sisa : per * lama)}</b>) di Saldo awal.</div>` : ''}`;
        };
        ['atHarga', 'atSisa', 'atUmur', 'atTgl'].forEach((id) => $(`#${id}`, m).addEventListener('input', prev));
        prev();
      },
    });
  }

  async function detailAset(a, d) {
    let jadwal;
    try { jadwal = await rpc('keuangan_aset_jadwal', { p_aset_id: a.id }); } catch (e) { toast(pesanError(e), 'bad'); return; }
    const st = statusAset(a, d.per);
    const bayar = (BAYAR_ASET.find(([k]) => k === (a.akun_bayar || '')) || ['', a.akun_bayar])[1];
    const m = modal({
      judul: `Aset · ${a.nama}`, lebar: true,
      isi: `<table class="tbl" style="margin-bottom:12px"><tbody>
          <tr><td>Jenis · status</td><td><b>${esc(a.akun_nama)}</b> · <span class="pill ${st[0]}">${esc(st[1])}</span></td></tr>
          <tr><td>Tanggal perolehan · dibayar dari</td><td>${esc(fmtTgl(a.tanggal_perolehan))} · ${esc(bayar)}</td></tr>
          <tr><td>Harga perolehan · nilai sisa</td><td><b>${rpSen(a.harga)}</b> · ${rpSen(a.nilai_sisa)}</td></tr>
          <tr><td>Umur manfaat · penyusutan per bulan</td><td>${num(a.umur_bulan)} bulan (${esc(umurTeks(a.umur_bulan))}) · <b>${rpSen(a.per_bulan)}</b></td></tr>
          ${a.keterangan ? `<tr><td>Keterangan</td><td>${esc(a.keterangan)}</td></tr>` : ''}
          ${a.tanggal_lepas ? `<tr><td>Dilepas</td><td>${esc(fmtTgl(a.tanggal_lepas))} · ${esc(a.keterangan_lepas || '')}</td></tr>` : ''}
          ${a.dibatalkan_at ? `<tr><td>Dibatalkan</td><td>${esc(fmtWaktu(a.dibatalkan_at))} · ${esc(a.alasan_batal || '')}</td></tr>` : ''}
          <tr><td>Dicatat</td><td>${esc(a.dibuat_oleh || '-')} · ${esc(fmtWaktu(a.dibuat_at))}</td></tr>
        </tbody></table>
        <h3 style="margin:0 0 6px">Jadwal penyusutan</h3>
        ${jadwal.length ? `<div class="tbl-wrap" style="max-height:280px;overflow:auto"><table class="tbl" id="atJadwal"><thead><tr><th>Bulan ke</th><th>Akhir bulan</th><th class="num">Penyusutan</th>
            <th class="num">Akumulasi</th><th class="num">Nilai buku</th><th></th></tr></thead><tbody>
          ${jadwal.map((j) => `<tr${j.tanggal > d.per ? ' style="opacity:.6"' : ''}><td>${num(j.bulan_ke)}</td><td>${esc(fmtTgl(j.tanggal))}</td><td class="num">${rpSen(j.nilai)}</td>
            <td class="num">${rpSen(j.akumulasi)}</td><td class="num">${rpSen(j.nilai_buku)}</td>
            <td>${j.dijurnal ? (j.tanggal > d.per ? '<span class="muted small">belum</span>' : '<span class="pill ok">dijurnal</span>') : '<span class="muted small">sebelum pembukuan (saldo awal)</span>'}</td></tr>`).join('')}
          </tbody></table></div>` : '<div class="kosong">Tidak ada penyusutan (aset dibatalkan, atau dilepas di bulan perolehannya).</div>'}`,
      aksi: [{ label: 'Tutup' },
        ...(!a.dibatalkan_at && !a.tanggal_lepas ? [{ label: 'Lepas / jual aset', onClick: ({ tutup }) => { tutup(); formLepasAset(a); } }] : []),
        ...(!a.dibatalkan_at && a.tanggal_lepas && isOwnerKeuangan() ? [{ label: 'Batalkan pelepasan', onClick: async ({ tutup }) => {
          const ok = await konfirmasi('Batalkan pelepasan aset?', `<b>${esc(a.nama)}</b> kembali tercatat sebagai aset dan disusutkan lagi.`, 'Batalkan pelepasan');
          if (!ok) return;
          await rpc('keuangan_aset_lepas', { p_aset_id: a.id, p_tanggal: null, p_keterangan: null });
          tutup(); toast('Pelepasan dibatalkan.'); muat();
        } }] : []),
        ...(!a.dibatalkan_at && isOwnerKeuangan() ? [{ label: 'Batalkan aset', kelas: 'danger', onClick: ({ tutup }) => {
          tutup();
          mintaAlasan('Batalkan aset', `<b>${esc(a.nama)}</b> dikeluarkan dari daftar dan semua jurnal penyusutannya hilang dari laporan. Pakai ini untuk salah input;
            aset yang dijual / rusak memakai <b>Lepas / jual aset</b>.`, 'Batalkan aset', (alasan) => rpc('keuangan_aset_batal', { p_aset_id: a.id, p_alasan: alasan }), 'Aset dibatalkan.');
        } }] : [])],
    });
    return m;
  }

  function formLepasAset(a) {
    modal({
      judul: `Lepas / jual aset · ${a.nama}`,
      isi: `<p style="margin-top:0">Aset berhenti disusutkan mulai bulan pelepasan dan dikeluarkan dari neraca. Nilai bukunya dicatat ke <b>Rugi Pelepasan Aset</b>.
          Bila aset dijual, catat uang yang diterima lewat jurnal manual: Kas / Bank (debit) ke Rugi Pelepasan Aset (kredit).</p>
        <div class="form"><label class="f">Tanggal pelepasan<input type="date" id="atLepasTgl" value="${esc(hariIni())}" max="${esc(hariIni())}"></label>
          <label class="f">Keterangan<input id="atLepasKet" placeholder="mis. dijual, rusak, dibuang" autocomplete="off"></label></div>`,
      aksi: [{ label: 'Batal' }, { label: 'Lepas aset', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
        if (!$('#atLepasKet', m).value.trim()) { toast('Isi keterangannya dulu.', 'bad'); return; }
        await rpc('keuangan_aset_lepas', { p_aset_id: a.id, p_tanggal: $('#atLepasTgl', m).value, p_keterangan: $('#atLepasKet', m).value });
        tutup(); toast('Aset dilepas.'); muat();
      } }],
    });
  }

  function kontrolPersediaan(k) {
    k.innerHTML = `<select id="psLihat" aria-label="Tampilan"><option value="ringkas">Ringkasan & HPP per bulan</option><option value="barang">Harga pokok per barang</option>
        <option value="dokumen">Dalam perjalanan, belum ditagih & opname</option></select>
      <span class="muted small">Per</span><input type="date" id="psPer" value="${esc(f.per)}" aria-label="Per tanggal">${tombolUnduh}`;
    $('#psLihat', el).value = f.ps;
    $('#psLihat', el).addEventListener('change', (e) => { f.ps = e.target.value; muat(); });
    $('#psPer', el).addEventListener('change', (e) => { f.per = e.target.value || hariIni(); muat(); });
  }

  async function muatPersediaan(box, masih) {
    const per = f.per;
    const arg = { p_kode_toko: f.toko, p_per: per };
    $('#kuJudul', el).textContent = `${{ ringkas: 'Persediaan & HPP', barang: 'Harga pokok per barang', dokumen: 'Dalam perjalanan, belum ditagih & opname' }[f.ps]} ${labelToko()}`;
    if (per < info().tanggal_mulai) {
      box.innerHTML = `<div class="kosong">Tanggal ini sebelum pembukuan dimulai (${esc(fmtTgl(info().tanggal_mulai))}).</div>`;
      return;
    }
    if (f.ps === 'ringkas') {
      const [ps, brg] = await Promise.all([rpc('keuangan_persediaan', arg), rpc('keuangan_persediaan_barang', arg)]);
      if (masih()) tampilRingkasPersediaan(box, ps, brg);
    } else if (f.ps === 'barang') {
      const brg = await rpc('keuangan_persediaan_barang', arg);
      if (masih()) tampilBarangPersediaan(box, brg, per);
    } else {
      const dok = await rpc('keuangan_persediaan_dokumen', arg);
      if (masih()) tampilDokumenPersediaan(box, dok, per);
    }
  }

  function tampilRingkasPersediaan(box, ps, brg) {
    const akhir = ps.bulan[ps.bulan.length - 1];
    const hitung = (s) => brg.filter((b) => b.sumber === s && (Number(b.dagang) || Number(b.rusak))).length;
    const tanpa = hitung('tanpa_harga');
    const pricelist = hitung('pricelist');
    const minus = brg.filter((b) => Number(b.dagang) < 0 || Number(b.rusak) < 0).length;
    $('#kuSub', el).textContent = `per ${fmtTgl(ps.per)} · pembukuan mulai ${fmtTgl(ps.tanggal_mulai)} · ${num(brg.filter((b) => Number(b.dagang) || Number(b.rusak)).length)} barang berstok`;
    const stat = [
      ['Persediaan dagang', rp(akhir.dagang), 'Display, Gudang Utama, Gudang Shopee'],
      ['Persediaan rusak', rp(akhir.rusak), 'Gudang BS'],
      ['Dalam perjalanan', rp(akhir.perjalanan), 'faktur ada, barang belum diterima toko'],
      ['Belum ditagih', rp(akhir.belum_ditagih), 'barang sudah diterima, faktur belum ada'],
    ].map(([l, v, s]) => `<div class="card stat" style="margin:0"><div class="label">${l}</div><div class="nilai">${v}</div><div class="sub">${s}</div></div>`).join('');
    const tombol = isOwnerKeuangan() ? `<button class="btn sm ${ps.hpp_otomatis ? '' : 'primary'}" id="psOtomatis">${ps.hpp_otomatis ? 'Matikan' : 'Nyalakan'} jurnal HPP otomatis</button>` : '';
    const status = ps.hpp_otomatis
      ? `<div class="alert ok" style="margin-bottom:12px">Jurnal HPP otomatis <b>menyala</b>: Persediaan di neraca dan HPP di laba rugi mengikuti hitungan ini. ${tombol}</div>`
      : `<div class="alert warn" style="margin-bottom:12px">Jurnal HPP otomatis <b>belum menyala</b>: angka di bawah hanya hitungan dan belum masuk neraca &amp; laba rugi.
          Periksa dulu harga pokok barang, lalu owner menyalakannya. ${tombol}</div>`;
    const tanda = [
      tanpa ? `<li><b>${num(tanpa)}</b> barang berstok belum punya harga (tidak ada di faktur maupun pricelist kantor), dihitung Rp 0.</li>` : '',
      pricelist ? `<li><b>${num(pricelist)}</b> barang memakai harga beli pricelist kantor karena belum ada fakturnya.</li>` : '',
      minus ? `<li><b>${num(minus)}</b> barang stoknya minus di Trizone.</li>` : '',
    ].join('');
    const selisihAwal = Number(ps.awal_saldo) - Number(ps.awal_hitung);
    const pil = (n) => (Math.abs(n) < 0.5 ? '<span class="pill ok">Cocok</span>' : '<span class="pill warn">Belum cocok</span>');
    const KOL = [['awal', 'Persediaan awal'], ['pembelian', 'Pembelian'], ['akhir', 'Persediaan akhir'], ['hpp', 'HPP'], ['hpp_jual', 'Harga pokok penjualan'],
      ['selisih_opname', 'Selisih opname'], ['selisih_rusak', 'Selisih opname BS']];
    box.innerHTML = `${status}<div class="grid g4" style="margin-bottom:14px">${stat}</div>
      ${tanda ? `<div class="alert" style="margin-bottom:12px"><ul style="margin:0;padding-left:18px">${tanda}</ul>
        <span class="muted small">Lihat tampilan <b>Harga pokok per barang</b>.</span></div>` : ''}
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Bulan</th>${KOL.map(([, j]) => `<th class="num">${esc(j)}</th>`).join('')}</tr></thead><tbody id="psBulan">
        ${ps.bulan.map((b) => `<tr><td><b>${esc(labelBulan(b))}</b></td>${KOL.map(([k]) => `<td class="num">${k === 'hpp' ? `<b>${rp(b[k])}</b>` : rp(b[k])}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>
      <p class="muted small">Persediaan = dagang + rusak + dalam perjalanan − belum ditagih. HPP = persediaan awal + pembelian − persediaan akhir; selisih opname
        (barang hilang / lebih saat dihitung) dipisah supaya terlihat. Bulan berjalan dihitung sampai tanggal yang dipilih. Harga pokok = rata-rata tertimbang per Biji
        dari faktur yang barangnya sudah diterima toko.</p>
      <div class="card" style="margin:14px 0 0;max-width:720px"><h3 style="margin-top:0">Saldo awal persediaan</h3><table class="tbl"><tbody>
        <tr><td>Hitungan stok per ${esc(fmtTgl(ps.awal_rinci ? ps.awal_rinci.tanggal : ps.tanggal_mulai))} × harga pokok (faktur sebelum mulai / pricelist)</td><td class="num">${rp(ps.awal_hitung)}</td></tr>
        <tr><td>Saldo awal yang diisi (Persediaan dagang, rusak, dalam perjalanan − belum ditagih)</td><td class="num">${rp(ps.awal_saldo)}</td></tr>
        <tr><td><b>Selisih</b></td><td class="num"><b>${rp(selisihAwal)}</b> ${pil(selisihAwal)}</td></tr></tbody></table>
        <p class="muted small" style="margin-bottom:0">Bila belum cocok, selisihnya ikut masuk HPP bulan pertama. Perbaiki saldo awal di tab <b>Saldo awal &amp; pengaturan</b> bila perlu.</p></div>`;
    const b = $('#psOtomatis', box);
    if (b) {
      b.addEventListener('click', (e) => sibuk(e.currentTarget, async () => {
        const nyala = !ps.hpp_otomatis;
        const ok = await konfirmasi(nyala ? 'Nyalakan jurnal HPP otomatis?' : 'Matikan jurnal HPP otomatis?', nyala
          ? `Persediaan di neraca dan HPP di laba rugi ${esc(info().nama)} akan mengikuti hitungan ini, sejak ${esc(fmtTgl(ps.tanggal_mulai))}.`
          : 'Persediaan di neraca kembali ke saldo awal + faktur, dan HPP tidak dijurnal.', nyala ? 'Nyalakan' : 'Matikan');
        if (!ok) return;
        await rpc('keuangan_persediaan_atur', { p_kode_toko: f.toko, p_otomatis: nyala });
        info().hpp_otomatis = nyala;
        toast(nyala ? 'Jurnal HPP otomatis menyala.' : 'Jurnal HPP otomatis dimatikan.');
        muat();
      }));
    }
    unduh = () => unduhXlsxAoa(`Persediaan_${f.toko}_${ps.per}.xlsx`, [['HPP per bulan', [
      [`Persediaan & HPP ${labelToko()}`], [`Per ${fmtTgl(ps.per)}`], [],
      ['Bulan', 'Persediaan dagang', 'Persediaan rusak', 'Dalam perjalanan', 'Belum ditagih', ...KOL.map(([, j]) => j)],
      ...ps.bulan.map((x) => [labelBulan(x), ...['dagang', 'rusak', 'perjalanan', 'belum_ditagih', ...KOL.map(([k]) => k)].map((k) => Number(x[k])) ]),
    ], [28, 16, 16, 16, 16, 16, 16, 16, 16, 18, 16, 16]]]);
  }

  function tampilBarangPersediaan(box, brg, per) {
    const berstok = (b) => Number(b.dagang) || Number(b.rusak);
    const FILTER = [['berstok', 'Barang berstok'], ['tanpa_harga', 'Tanpa harga'], ['pricelist', 'Harga pricelist'], ['minus', 'Stok minus'], ['beli', 'Dibeli bulan ini'], ['semua', 'Semua']];
    const cocok = (b) => ({ berstok: berstok(b), tanpa_harga: b.sumber === 'tanpa_harga' && berstok(b), pricelist: b.sumber === 'pricelist' && berstok(b),
      minus: Number(b.dagang) < 0 || Number(b.rusak) < 0, beli: Number(b.beli_biji) !== 0, semua: true }[f.psFilter]);
    const jumlah = brg.filter(berstok).reduce((s, b) => s + Number(b.nilai), 0);
    $('#kuSub', el).textContent = `per ${fmtTgl(per)} · ${num(brg.filter(berstok).length)} barang berstok · nilai ${rp(jumlah)}`;
    box.innerHTML = `<div class="row" style="gap:8px;margin-bottom:10px"><select id="psFilter" aria-label="Saring">${FILTER.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
        <input id="psCari" placeholder="Cari SKU / nama" value="${esc(f.psCari)}" aria-label="Cari barang" style="max-width:240px"></div><div id="psBarang"></div>
      <p class="muted small" style="margin-bottom:0">Harga pokok per Biji. <b>Faktur</b> = rata-rata faktur yang barangnya sudah diterima;
        <b>Pricelist kantor</b> = harga beli di Master Barang karena belum ada faktur; <b>Tanpa harga</b> = dihitung Rp 0.
        Dagang = Display + Gudang Utama + Gudang Shopee; BS = Gudang BS.</p>`;
    $('#psFilter', box).value = f.psFilter;
    const isi = () => {
      const c = f.psCari.trim().toLowerCase();
      const rows = brg.filter((b) => cocok(b) && (!c || b.sku.toLowerCase().includes(c) || String(b.nama || '').toLowerCase().includes(c)));
      $('#psBarang', box).innerHTML = `${tabel([
        { k: 'sku', judul: 'SKU', fmt: (v) => `<span class="mono">${esc(v)}</span>` },
        { k: 'nama', judul: 'Nama barang', fmt: (v, r) => `${esc(v || '-')}${r.kategori ? ` <span class="muted small">${esc(r.kategori)}</span>` : ''}` },
        { k: 'dagang', judul: 'Stok dagang (Biji)', num: true, fmt: (v) => (Number(v) < 0 ? `<span class="pill bad">${num(v, 3)}</span>` : num(v, 3)) },
        { k: 'rusak', judul: 'BS', num: true, fmt: (v) => (Number(v) ? num(v, 3) : '<span class="muted">-</span>') },
        { k: 'harga', judul: 'Harga pokok / Biji', num: true, fmt: (v) => (v === null ? '<span class="muted">-</span>' : rpSen(Math.round(Number(v) * 100) / 100)) },
        { k: 'sumber', judul: 'Sumber harga', fmt: (v) => pill(SUMBER_HARGA, v) },
        { k: 'nilai', judul: 'Nilai', num: true, fmt: (v) => rp(v) },
      ], rows.slice(0, 500), { kosong: 'Tidak ada barang.' })}${rows.length > 500 ? `<p class="muted small">Menampilkan 500 dari ${num(rows.length)} barang. Unduh Excel untuk semuanya.</p>` : ''}`;
    };
    isi();
    $('#psFilter', box).addEventListener('change', (e) => { f.psFilter = e.target.value; isi(); });
    $('#psCari', box).addEventListener('input', (e) => { f.psCari = e.target.value; isi(); });
    unduh = () => unduhXlsxAoa(`Harga_pokok_${f.toko}_${per}.xlsx`, [['Harga pokok', [
      [`Harga pokok & nilai persediaan ${labelToko()}`], [`Per ${fmtTgl(per)}`], [],
      ['SKU', 'Nama barang', 'Kategori', 'Stok dagang (Biji)', 'Stok BS (Biji)', 'Harga pokok / Biji', 'Sumber harga', 'Nilai', 'Dibeli bulan ini (Biji)', 'Nilai beli bulan ini'],
      ...brg.map((b) => [b.sku, b.nama || '', b.kategori || '', Number(b.dagang), Number(b.rusak), b.harga === null ? '' : Number(b.harga),
        (SUMBER_HARGA[b.sumber] || [])[1] || b.sumber, Number(b.nilai), Number(b.beli_biji), Number(b.beli_nilai)]),
    ], [14, 40, 14, 14, 12, 16, 16, 16, 16, 16]]]);
  }

  function tampilDokumenPersediaan(box, dok, per) {
    const sjTeks = (r) => (r.sj || []).map((s) => `<span class="mono">${esc(s.no_sj)}</span> ${s.diterima ? `<span class="pill ok">diterima ${esc(fmtTgl(s.diterima))}</span>` : '<span class="pill warn">belum diterima</span>'}`).join('<br>');
    const jml = (rows) => rows.reduce((s, r) => s + Number(r.nilai), 0);
    $('#kuSub', el).textContent = `per ${fmtTgl(per)} · dalam perjalanan ${rp(jml(dok.perjalanan))} · belum ditagih ${rp(jml(dok.belum_ditagih))}`;
    const aksiSj = (r) => `<button class="btn sm" data-sj="${r.id}">Pilih surat jalan</button>`;
    box.innerHTML = `<h3 style="margin:0 0 6px">Faktur dalam perjalanan</h3>
      <p class="muted small" style="margin-top:0">Faktur yang surat jalannya (No. Pengiriman) belum diterima di Penerimaan Barang Trizone. Bila nomornya salah ketik, pilih surat jalan yang benar.</p>
      ${tabel([{ k: 'nomor', judul: 'Faktur', fmt: (v, r) => `<span class="mono">${esc(v)}</span><div class="muted small">${esc(r.pemasok)}</div>` },
        { k: 'tanggal', judul: 'Tanggal', fmt: (v) => esc(fmtTgl(v)) },
        { k: 'sj', judul: 'Surat jalan', fmt: (v, r) => `${sjTeks(r)}${r.manual ? ' <span class="muted small">(dipilih admin)</span>' : ''}` },
        { k: 'nilai', judul: 'Nilai', num: true, fmt: (v) => rp(v) }, { k: 'id', judul: '', fmt: (v, r) => aksiSj(r) }], dok.perjalanan, { kosong: 'Tidak ada barang dalam perjalanan.' })}
      <h3 style="margin:18px 0 6px">Barang diterima, faktur belum ada</h3>
      <p class="muted small" style="margin-top:0">Penerimaan Barang di Trizone yang belum ada fakturnya (Hutang Pembelian Belum Ditagih), dinilai dengan harga pokok.</p>
      ${tabel([{ k: 'no_sj', judul: 'Surat jalan', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'tanggal', judul: 'Diterima', fmt: (v) => esc(fmtTgl(v)) },
        { k: 'supplier', judul: 'Supplier', fmt: (v) => esc(v || '-') }, { k: 'biji', judul: 'Biji', num: true, fmt: (v) => num(v, 3) },
        { k: 'nilai', judul: 'Nilai', num: true, fmt: (v, r) => `${rp(v)}${Number(r.tanpa_harga) ? ` <span class="pill bad" title="Barang tanpa harga">${num(r.tanpa_harga)} tanpa harga</span>` : ''}` }],
        dok.belum_ditagih, { kosong: 'Semua barang yang diterima sudah ada fakturnya.' })}
      <h3 style="margin:18px 0 6px">Faktur tanpa surat jalan</h3>
      <p class="muted small" style="margin-top:0">Faktur tanpa No. Pengiriman dianggap barangnya sudah diterima pada tanggal faktur.</p>
      ${tabel([{ k: 'nomor', judul: 'Faktur', fmt: (v, r) => `<span class="mono">${esc(v)}</span><div class="muted small">${esc(r.pemasok)}</div>` },
        { k: 'tanggal', judul: 'Tanggal', fmt: (v) => esc(fmtTgl(v)) },
        { k: 'manual', judul: 'Keterangan', fmt: (v) => (v ? 'Dipilih admin: diterima tanpa surat jalan' : '<span class="pill warn">No. Pengiriman kosong</span>') },
        { k: 'nilai', judul: 'Nilai', num: true, fmt: (v) => rp(v) }, { k: 'id', judul: '', fmt: (v, r) => aksiSj(r) }], dok.tanpa_sj, { kosong: 'Tidak ada.' })}
      <h3 style="margin:18px 0 6px">Stok opname</h3>
      <p class="muted small" style="margin-top:0">Nilai selisih = (fisik − sistem) × harga pokok; minus = barang hilang. Sudah termasuk di HPP, ditampilkan terpisah per bulan.</p>
      ${tabel([{ k: 'no_op', judul: 'No. OP', fmt: (v) => `<span class="mono">${esc(v)}</span>` }, { k: 'zona', judul: 'Gudang', fmt: (v) => esc(ZONA_TOKO[v] || v) },
        { k: 'tanggal', judul: 'Tanggal', fmt: (v) => esc(fmtTgl(v)) }, { k: 'plus_qty', judul: 'Lebih (Biji)', num: true, fmt: (v) => num(v, 3) },
        { k: 'minus_qty', judul: 'Kurang (Biji)', num: true, fmt: (v) => num(v, 3) },
        { k: 'nilai', judul: 'Nilai selisih', num: true, fmt: (v) => (Number(v) < 0 ? `<span class="pill bad">${rp(v)}</span>` : rp(v)) }],
        dok.opname, { kosong: 'Belum ada stok opname sejak pembukuan dimulai.' })}`;
    box.querySelectorAll('[data-sj]').forEach((b) => b.addEventListener('click', () => {
      const r = [...dok.perjalanan, ...dok.tanpa_sj].find((x) => String(x.id) === b.dataset.sj);
      if (r) formSuratJalan(r, dok.penerimaan);
    }));
    unduh = () => unduhXlsxAoa(`Persediaan_dokumen_${f.toko}_${per}.xlsx`, [
      ['Dalam perjalanan', [['Faktur', 'Pemasok', 'Tanggal', 'Surat jalan', 'Nilai'],
        ...dok.perjalanan.map((r) => [r.nomor, r.pemasok, r.tanggal, (r.sj || []).map((s) => `${s.no_sj} ${s.diterima ? `diterima ${s.diterima}` : 'belum diterima'}`).join(', '), Number(r.nilai)])], [18, 28, 12, 40, 16]],
      ['Belum ditagih', [['Surat jalan', 'Diterima', 'Supplier', 'Biji', 'Nilai'], ...dok.belum_ditagih.map((r) => [r.no_sj, r.tanggal, r.supplier || '', Number(r.biji), Number(r.nilai)])], [20, 12, 24, 12, 16]],
      ['Tanpa surat jalan', [['Faktur', 'Pemasok', 'Tanggal', 'Nilai'], ...dok.tanpa_sj.map((r) => [r.nomor, r.pemasok, r.tanggal, Number(r.nilai)])], [18, 28, 12, 16]],
      ['Opname', [['No. OP', 'Gudang', 'Tanggal', 'Lebih (Biji)', 'Kurang (Biji)', 'Nilai selisih'],
        ...dok.opname.map((r) => [r.no_op, ZONA_TOKO[r.zona] || r.zona, r.tanggal, Number(r.plus_qty), Number(r.minus_qty), Number(r.nilai)])], [18, 16, 12, 12, 12, 16]],
    ]);
  }

  // Pilih surat jalan untuk satu faktur: nomor dari Penerimaan Barang, atau diterima tanpa surat jalan, atau kembali ke No. Pengiriman
  function formSuratJalan(r, penerimaan) {
    const sekarang = (r.sj || []).map((s) => s.no_sj).join(', ');
    modal({
      judul: `Surat jalan faktur ${r.nomor}`,
      isi: `<p class="muted small" style="margin-top:0">${esc(r.pemasok)} · ${esc(fmtTgl(r.tanggal))} · ${rp(r.nilai)}</p>
        <label class="f">No. surat jalan di Penerimaan Barang (pisahkan dengan koma bila lebih dari satu)
          <input id="sjNo" list="sjDaftar" value="${esc(sekarang)}" placeholder="mis. DO.2026.12.00021" autocomplete="off"></label>
        <datalist id="sjDaftar">${penerimaan.map((p) => `<option value="${esc(p.no_sj)}">${esc(fmtTgl(p.tanggal))}</option>`).join('')}</datalist>
        <label class="row small" style="gap:6px;margin-top:10px"><input type="checkbox" id="sjTanpa"> Barang diterima tanpa surat jalan (dianggap diterima pada tanggal faktur)</label>
        <p class="muted small" style="margin-bottom:0">Kosongkan lalu simpan untuk kembali memakai No. Pengiriman di faktur.</p>`,
      aksi: [
        { label: 'Batal' },
        { label: 'Simpan', kelas: 'primary', onClick: async ({ tutup, el: m }) => {
          const tanpa = $('#sjTanpa', m).checked;
          const no = tanpa ? ['-'] : $('#sjNo', m).value.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
          await rpc('keuangan_persediaan_atur_sj', { p_faktur_id: r.id, p_no_sj: no });
          tutup();
          toast(no.length ? 'Surat jalan faktur disimpan.' : 'Faktur kembali memakai No. Pengiriman.');
          muat();
        } },
      ],
    });
  }

  function formUploadFaktur() {
    let hasil = null;
    let namaFile = '';
    modal({
      judul: `Upload faktur pemasok · ${labelToko()}`, lebar: true,
      isi: `<div class="form">
          <label class="f">File Excel dari Accurate<input type="file" id="fuFile" accept=".xlsx,.xls"></label>
          <p class="muted small" style="margin:0">Laporan <b>Rincian Faktur Penjualan</b> dari Accurate pemasok (mis. kantor pusat): toko dipilih dari nama
            pelanggan yang sudah dipetakan di halaman Toko; faktur untuk toko lain dilewati. Laporan <b>Rincian Faktur Pembelian</b>: semua faktur masuk ke
            ${esc(labelToko())}. Faktur yang sudah pernah diupload dilewati, jadi file yang tumpang-tindih aman diupload.</p>
          <div id="fuPrev"></div></div>`,
      aksi: [{ label: 'Batal' }, { label: 'Simpan faktur', kelas: 'primary', onClick: async ({ tutup }) => {
        if (!hasil) { toast('Pilih file fakturnya dulu.', 'bad'); return; }
        const r = await rpc('keuangan_faktur_upload', { p_kode_toko: f.toko, p_file: MbFaktur.payload(hasil, namaFile) });
        tutup();
        muat();
        modal({
          judul: 'Faktur disimpan',
          isi: `<ul style="margin:0;padding-left:18px">
              <li>${num(r.baru)} faktur baru disimpan untuk ${esc(labelToko())}${r.sudah_ada ? `, ${num(r.sudah_ada)} sudah pernah diupload (dilewati)` : ''}.</li>
              ${r.toko_lain ? `<li>${num(r.toko_lain)} faktur untuk toko lain (dilewati; upload dari halaman toko itu).</li>` : ''}
              ${r.sebelum_mulai ? `<li>${num(r.sebelum_mulai)} faktur sebelum ${esc(fmtTgl(r.tanggal_mulai))}: tidak dijurnal, sisanya masuk lewat saldo awal Utang Usaha.</li>` : ''}
              ${r.belum_dipetakan.length ? `<li><b>Pelanggan belum dipetakan ke toko</b> (fakturnya dilewati): ${r.belum_dipetakan.map(esc).join(', ')}.
                Petakan di halaman Toko, lalu upload file ini lagi.</li>` : ''}
            </ul>
            ${r.berbeda.length ? `<div class="alert warn" style="margin-top:10px">${num(r.berbeda.length)} faktur sudah ada tetapi isinya berbeda (mungkin diubah di Accurate).
              Faktur lama tidak ditimpa. Bila yang baru benar, batalkan faktur lama (belum boleh ada pembayaran) lalu upload ulang.</div>
              ${tabel([{ k: 'no', judul: 'Nomor' }, { k: 'toko', judul: 'Toko' }, { k: 'tanggal_lama', judul: 'Tanggal lama → baru', fmt: (v, x) => `${esc(fmtTgl(v))} → ${esc(fmtTgl(x.tanggal_baru))}` },
                { k: 'total_lama', judul: 'Total lama → baru', num: true, fmt: (v, x) => `${rpSen(v)} → ${rpSen(x.total_baru)}` }], r.berbeda)}` : ''}`,
          aksi: [{ label: 'Tutup', kelas: 'primary' }],
        });
      } }],
      onBuka: (m) => {
        $('#fuFile', m).addEventListener('change', async (e) => {
          const file = e.target.files[0];
          hasil = null;
          const prev = $('#fuPrev', m);
          if (!file) { prev.innerHTML = ''; return; }
          prev.innerHTML = '<div class="kosong">Membaca file…</div>';
          try {
            const h = MbFaktur.bacaFile(await file.arrayBuffer());
            if (!h || !h.faktur.length) throw new Error('File ini bukan laporan Rincian Faktur dari Accurate, atau tidak berisi faktur.');
            namaFile = file.name;
            const total = h.faktur.reduce((s, x) => s + Number(x.total), 0);
            const pajak = h.faktur.reduce((s, x) => s + Number(x.pajak || 0), 0);
            const pelanggan = [...new Set(h.faktur.map((x) => x.pelanggan).filter(Boolean))];
            const pemasok = [...new Set(h.faktur.map((x) => x.pemasok).filter(Boolean))];
            prev.innerHTML = `${h.masalah.length ? `<div class="alert bad" style="margin-bottom:10px">File belum bisa disimpan:<ul style="margin:6px 0 0;padding-left:18px">
                ${h.masalah.slice(0, 15).map((x) => `<li>${esc(x)}</li>`).join('')}${h.masalah.length > 15 ? `<li>dan ${num(h.masalah.length - 15)} lainnya</li>` : ''}</ul></div>`
              : '<div class="alert ok" style="margin-bottom:10px">Jumlah tiap faktur cocok dengan barangnya. Siap disimpan.</div>'}
              <table class="tbl"><tbody>
                <tr><td>Laporan</td><td>Rincian Faktur ${h.jenis === 'penjualan' ? 'Penjualan' : 'Pembelian'}${h.perusahaan ? ` · ${esc(h.perusahaan)}` : ''}</td></tr>
                ${h.dari ? `<tr><td>Periode</td><td>${esc(fmtTgl(h.dari))} – ${esc(fmtTgl(h.sampai))}</td></tr>` : ''}
                <tr><td>Faktur</td><td>${num(h.faktur.length)} faktur · ${num(h.faktur.reduce((s, x) => s + x.items.length, 0))} baris barang · total ${rpSen(total)}${pajak ? ` (PPN ${rpSen(pajak)})` : ''}</td></tr>
                ${pelanggan.length ? `<tr><td>Pelanggan</td><td>${pelanggan.slice(0, 12).map(esc).join(', ')}${pelanggan.length > 12 ? ', …' : ''}</td></tr>` : ''}
                ${h.jenis === 'pembelian' ? `<tr><td>Pemasok</td><td>${pemasok.slice(0, 12).map(esc).join(', ')}${pemasok.length > 12 ? ', …' : ''}</td></tr>` : ''}
              </tbody></table>`;
            if (!h.masalah.length) hasil = h;
          } catch (err) {
            prev.innerHTML = `<div class="alert bad">${esc(pesanError(err))}</div>`;
          }
        });
      },
    });
  }
  tampilInfo();
  tampil();
}

// ================================================================ Stok Shopee (semua pengguna, hanya melihat)
// Stok Gudang Shopee tiap toko dari kiriman data terakhir toko (fungsi stok_shopee, migrasi 40). Dipakai untuk mengecek
// stok yang dijual di Shopee, jadi jam datanya selalu ditampilkan dan data yang sudah lama ditandai.
const SHOPEE = { cekDiBawah: 3, lamaMenit: 90, segarMs: 60000 };
async function hShopee(el) {
  const tokoku = PERAN_TOKO.includes(peran()) ? [S.profil.kode_toko, ...(S.profil.toko_lain || [])].filter(Boolean) : [];
  const f = S.shopee || (S.shopee = { toko: '', cari: '', saring: 'semua', urut: 'nama' });
  const semuaToko = isKantor() || isShopee();   // boleh menarik data semua toko
  const bolehTarik = semuaToko || tokoku.length > 0;
  el.innerHTML = `${head('Stok Shopee', 'Stok Gudang Shopee tiap toko menurut data terakhir yang dikirim toko. Hanya melihat. Periksa jam datanya sebelum dipakai.',
    `<span class="muted small" id="shDimuat"></span><button class="btn sm" id="shMuat">Muat ulang</button>${bolehTarik ? tombolTarik('shTarik', semuaToko ? 'Tarik data terbaru' : 'Tarik data toko saya') : ''}`)}
    <div id="shPeringatan"></div>
    <div class="card"><div class="card-head"><div><h2>Per toko</h2><div class="muted small">Klik satu toko untuk melihat barangnya saja.</div></div></div>
      <div id="shToko"><div class="kosong">Memuat…</div></div></div>
    <div class="card"><div class="card-head"><div><h2 id="shJudul">Barang di Gudang Shopee</h2><div class="muted small" id="shSub"></div></div>
      <div class="row" style="flex-wrap:wrap"><select id="shPilihToko" aria-label="Toko"></select>
        <input id="shCari" placeholder="Cari nama, SKU, barcode, merk…" aria-label="Cari barang" value="${esc(f.cari)}" style="min-width:220px">
        <select id="shSaring" aria-label="Tampilkan"><option value="semua">Semua stok Shopee</option><option value="cek">Perlu dicek (di bawah ${SHOPEE.cekDiBawah})</option></select>
        <select id="shUrut" aria-label="Urutkan"><option value="nama">Nama A–Z</option><option value="sedikit">Stok paling sedikit dulu</option><option value="banyak">Stok paling banyak dulu</option></select>
        <button class="btn sm" id="shUnduh">Unduh Excel</button></div></div>
      <div id="shDaftar"><div class="kosong">Memuat…</div></div></div>`;
  $('#shSaring', el).value = f.saring;
  $('#shUrut', el).value = f.urut;
  let data = null;
  const ini = rute;
  const padat = (v) => String(v || '').toLowerCase().replace(/[\s-]+/g, '');
  const perluCek = (n) => n !== 0 && n < SHOPEE.cekDiBawah;
  const sel = (n) => (n === undefined ? '<span class="muted">-</span>' : n < 0 ? `<span class="pill bad">${num(n)}</span>` : perluCek(n) ? `<span class="pill warn">${num(n)}</span>` : `<b>${num(n)}</b>`);
  const umurMenit = (t) => (t ? (Date.now() - new Date(t).getTime()) / 60000 : null);
  const jamData = (t) => {
    const u = umurMenit(t.per_waktu);
    if (u === null) return '<span class="muted">belum ada data dari toko</span>';
    return `${esc(fmtWaktu(t.per_waktu))} ${u > SHOPEE.lamaMenit ? `<span class="pill warn">${u >= 1440 ? `${num(Math.floor(u / 1440))} hari lalu` : `${num(Math.floor(u / 60))} jam lalu`}</span>` : '<span class="pill ok">baru</span>'}`;
  };

  function tampil() {
    if (!data) return;
    const ringkas = data.toko.map((t) => {
      const b = data.baris.filter((x) => x.kode_toko === t.kode);
      return { ...t, barang: b.length, total: b.reduce((n, x) => n + Number(x.shopee), 0), cek: b.filter((x) => perluCek(Number(x.shopee))).length };
    });
    if (f.toko && !ringkas.some((t) => t.kode === f.toko)) f.toko = '';
    const berstok = ringkas.filter((t) => t.barang);
    const lama = berstok.filter((t) => umurMenit(t.per_waktu) > SHOPEE.lamaMenit);
    $('#shPeringatan', el).innerHTML = lama.length
      ? `<div class="alert warn" style="margin-bottom:14px">Data <b>${esc(lama.map((t) => t.nama).join(', '))}</b> sudah lebih dari ${SHOPEE.lamaMenit} menit. Stoknya mungkin sudah berubah di toko${
        bolehTarik ? ': klik <b>Tarik data terbaru</b> sebelum dipakai' : ': minta kantor / toko menarik data terbaru sebelum dipakai'}.</div>` : '';
    $('#shToko', el).innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Toko</th><th class="num">Barang</th><th class="num">Total (Biji)</th><th class="num">Perlu dicek</th><th>Data per</th></tr></thead><tbody>
      ${ringkas.map((t) => `<tr class="klik${t.kode === f.toko ? ' aktif' : ''}" data-toko="${esc(t.kode)}" tabindex="0"${t.kode === f.toko ? ' style="background:var(--accent-soft)"' : ''}>
        <td><b>${esc(t.kode)}</b> ${esc(t.nama)}${tokoku.includes(t.kode) ? ' <span class="pill info">toko saya</span>' : ''}</td>
        <td class="num">${t.barang ? num(t.barang) : '<span class="muted">0</span>'}</td><td class="num">${t.barang ? `<b>${num(t.total)}</b>` : '<span class="muted">0</span>'}</td>
        <td class="num">${t.cek ? `<span class="pill warn">${num(t.cek)}</span>` : '<span class="muted">-</span>'}</td><td>${jamData(t)}</td></tr>`).join('')}
      <tr style="background:var(--panel-2)"><td><b>Semua toko</b></td><td class="num"><b>${num(new Set(data.baris.map((x) => x.sku)).size)}</b></td>
        <td class="num"><b>${num(ringkas.reduce((n, t) => n + t.total, 0))}</b></td><td class="num">${num(ringkas.reduce((n, t) => n + t.cek, 0))}</td><td></td></tr></tbody></table></div>`;
    $('#shPilihToko', el).innerHTML = `<option value="">Semua toko</option>${ringkas.map((t) => `<option value="${esc(t.kode)}" ${t.kode === f.toko ? 'selected' : ''}>${esc(t.kode)} · ${esc(t.nama)} (${num(t.barang)})</option>`).join('')}`;

    // Satu baris per barang; kolom jumlah per toko (semua toko yang punya stok Shopee, atau hanya toko yang dipilih)
    const kolom = f.toko ? ringkas.filter((t) => t.kode === f.toko) : berstok;
    const per = new Map();
    for (const x of data.baris) {
      if (f.toko && x.kode_toko !== f.toko) continue;
      const b = per.get(x.sku) || { sku: x.sku, nama: x.nama, merk: x.merk || '', kategori: x.kategori || '', barcode: x.barcode || '', q: {}, total: 0 };
      b.q[x.kode_toko] = Number(x.shopee);
      b.total += Number(x.shopee);
      per.set(x.sku, b);
    }
    const semua = [...per.values()];
    const kata = f.cari.toLowerCase().split(/\s+/).filter(Boolean);
    const utuh = padat(f.cari);
    const cocok = (b) => !utuh || [b.nama, b.sku, b.barcode, b.merk, b.kategori].some((v) => padat(v).includes(utuh))
      || kata.every((w) => [b.nama, b.sku, b.barcode, b.merk, b.kategori].join(' ').toLowerCase().includes(w));
    const rows = semua.filter((b) => cocok(b) && (f.saring !== 'cek' || Object.values(b.q).some(perluCek)))
      .sort((a, b) => (f.urut === 'nama' ? 0 : (a.total - b.total) * (f.urut === 'sedikit' ? 1 : -1)) || String(a.nama).localeCompare(String(b.nama), 'id') || String(a.sku).localeCompare(String(b.sku)));
    const tk = f.toko ? ringkas.find((t) => t.kode === f.toko) : null;
    $('#shJudul', el).textContent = tk ? `Barang di Gudang Shopee ${tk.kode} ${tk.nama}` : 'Barang di Gudang Shopee semua toko';
    $('#shSub', el).innerHTML = `${num(rows.length)} barang · total ${num(rows.reduce((n, b) => n + b.total, 0))} Biji${tk ? ` · data per ${jamData(tk)}` : ''}`;
    $('#shDaftar', el).innerHTML = rows.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>SKU</th><th>Barang</th><th>Merk</th>
        ${kolom.map((t) => `<th class="num" title="${esc(t.nama)}">${esc(f.toko ? 'Stok Shopee' : t.kode)}</th>`).join('')}${f.toko ? '' : '<th class="num">Total</th>'}</tr></thead><tbody>
      ${rows.map((b) => `<tr data-sku="${esc(b.sku)}"><td class="mono">${esc(b.sku)}</td><td>${esc(b.nama)}${b.barcode ? `<div class="muted small mono">${esc(b.barcode)}</div>` : ''}</td><td>${esc(b.merk)}</td>
        ${kolom.map((t) => `<td class="num">${sel(b.q[t.kode])}</td>`).join('')}${f.toko ? '' : `<td class="num"><b>${num(b.total)}</b></td>`}</tr>`).join('')}</tbody></table></div>
      <p class="muted small" style="margin:10px 4px 0">Kuning = stok di bawah ${SHOPEE.cekDiBawah}: pastikan barangnya masih ada dan layak dijual. Merah = stok minus di toko.</p>`
      : `<div class="kosong">${semua.length ? 'Tidak ada barang yang cocok.' : tk ? `Tidak ada stok di Gudang Shopee ${esc(tk.nama)}.` : 'Belum ada stok di Gudang Shopee.'}</div>`;
    el._shUnduh = () => unduhXlsxAoa(`Stok_Shopee_${f.toko || 'semua_toko'}_${hariIni()}.xlsx`, [['Stok Shopee', [
      ['SKU', 'Nama barang', 'Merk', 'Kategori', 'Barcode', ...kolom.map((t) => `${t.kode} ${t.nama}`), ...(f.toko ? [] : ['Total'])],
      ...rows.map((b) => [b.sku, b.nama, b.merk, b.kategori, b.barcode, ...kolom.map((t) => b.q[t.kode] ?? 0), ...(f.toko ? [] : [b.total])])]],
    ['Data per', [['Toko', 'Nama', 'Barang', 'Total (Biji)', 'Data per (WIB)'], ...ringkas.map((t) => [t.kode, t.nama, t.barang, t.total,
      t.per_waktu ? new Date(new Date(t.per_waktu).getTime() + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : 'belum ada data'])]]]);
  }

  async function muat(diam) {
    try {
      const d = await rpc('stok_shopee');
      if (ini !== rute) return;
      data = d;
      $('#shDimuat', el).textContent = `Dimuat ${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })}`;
      tampil();
    } catch (e) {
      if (ini !== rute) return;
      // Data lama tidak dibiarkan tampak seperti data terbaru
      $('#shDimuat', el).textContent = '';
      $('#shPeringatan', el).innerHTML = `<div class="alert bad" style="margin-bottom:14px">Stok Shopee belum bisa ${data ? 'diperbarui' : 'dimuat'}: ${esc(pesanError(e))}</div>`;
      if (!data) { $('#shToko', el).innerHTML = '<div class="kosong">Belum bisa dimuat.</div>'; $('#shDaftar', el).innerHTML = '<div class="kosong">Belum bisa dimuat.</div>'; }
      if (!diam) toast(pesanError(e), 'bad');
    }
  }
  const pilih = (kode) => { f.toko = f.toko === kode ? '' : kode; tampil(); };
  $('#shToko', el).addEventListener('click', (e) => { const tr = e.target.closest('tr[data-toko]'); if (tr) pilih(tr.dataset.toko); });
  $('#shToko', el).addEventListener('keydown', (e) => { const tr = e.target.closest('tr[data-toko]'); if (tr && e.key === 'Enter') pilih(tr.dataset.toko); });
  $('#shPilihToko', el).addEventListener('change', (e) => { f.toko = e.target.value; tampil(); });
  $('#shCari', el).addEventListener('input', (e) => { f.cari = e.target.value; tampil(); });
  $('#shSaring', el).addEventListener('change', (e) => { f.saring = e.target.value; tampil(); });
  $('#shUrut', el).addEventListener('change', (e) => { f.urut = e.target.value; tampil(); });
  $('#shUnduh', el).addEventListener('click', () => (el._shUnduh ? el._shUnduh() : toast('Tunggu data selesai dimuat.')));
  $('#shMuat', el).addEventListener('click', (e) => sibuk(e.currentTarget, () => muat()));
  if (bolehTarik) {
    $('#shTarik', el).addEventListener('click', (e) => tarikData(semuaToko ? f.toko || null : S.profil.kode_toko, () => muat(true), e.currentTarget));
  }
  // Diperbarui sendiri selama halaman ini terbuka
  const t = setInterval(() => { if (ini !== rute || !el.isConnected) { clearInterval(t); return; } if (!document.hidden) muat(true); }, SHOPEE.segarMs);
  await muat(true);
}

const RENDER = { ringkasan: hRingkasan, penjualan: hPenjualan, pesanan: hPesanan, stok: hStok, shopee: hShopee, penyesuaian: hPenyesuaian, laporan: hLaporan, keuangan: hKeuangan, kiriman: hSjRetur, pembelian: hPembelian, barang: hBarang, toko: hToko, pengguna: hPengguna, asisten: hAsisten };

function tampilLogin(pesan = '') {
  $('#root').innerHTML = `<div class="login"><div class="card"><div class="brand" style="padding:0"><div class="brand-mark">MB</div><div><div class="brand-name">Mother Base</div><div class="brand-sub">Pusat data kantor</div></div></div>
    <h1>Masuk</h1><p class="muted" style="margin-top:0">Gunakan akun yang dibuat owner.</p>
    <form class="form" id="lgForm"><label class="f">Email<input id="lgEmail" type="email" autocomplete="username" required></label>
      <label class="f">Kata sandi<input id="lgPass" type="password" autocomplete="current-password" required></label>
      <div class="alert bad ${pesan ? '' : 'hidden'}" id="lgErr">${esc(pesan)}</div>
      <button class="btn primary" id="lgBtn">Masuk</button></form></div></div>`;
  $('#lgForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#lgBtn');
    btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: $('#lgEmail').value.trim(), password: $('#lgPass').value });
    btn.disabled = false;
    if (error) { $('#lgErr').textContent = /invalid/i.test(error.message) ? 'Email atau kata sandi salah.' : pesanError(error); $('#lgErr').classList.remove('hidden'); return; }
    masuk();
  });
  $('#lgEmail').focus();
}

async function masuk() {
  try {
    S.profil = await rpc('saya');
  } catch (e) { return tampilLogin(pesanError(e)); }
  if (!S.profil || !S.profil.aktif) {
    await sb.auth.signOut();
    return tampilLogin('Akun ini belum didaftarkan owner di mother base, atau sudah dinonaktifkan.');
  }
  if (S.profil.wajib_ganti_sandi) return tampilSandiAwal();
  S.toko = await rpc('status_koneksi_toko').catch(() => []);
  tampilApp();
  route();
}

function tampilApp() {
  const p = S.profil;
  $('#root').innerHTML = `<div class="app" id="app">
    <aside class="side" id="side"><div class="brand"><div class="brand-mark">MB</div><div><div class="brand-name">Mother Base</div><div class="brand-sub">Pusat data kantor</div></div></div>
      <nav class="nav" aria-label="Menu">${HALAMAN.filter(boleh).map((h) => `<a href="#${h.id}" data-h="${h.id}"><span class="ikon" aria-hidden="true">${h.ikon}</span>${esc(h.judul)}</a>`).join('')}</nav>
      <div class="side-foot"><div><div class="akun-nama">${esc(p.nama)}</div><div class="muted small">${esc(LABEL_PERAN[p.peran] || p.peran)}${p.kode_toko ? ` · ${esc([p.kode_toko, ...(p.toko_lain || [])].join(', '))}` : ''}</div></div>
        <div class="row"><button class="btn sm" id="btnTema">Tema</button><button class="btn sm" id="btnSandi">Kata sandi</button><button class="btn sm" id="btnKeluar">Keluar</button></div>
        ${CFG.mode === 'dev' ? '<div class="pill warn" title="Server dev lokal, bukan Supabase">Server dev</div>' : ''}</div></aside>
    <div style="min-width:0"><div class="topbar"><button class="btn sm" id="btnMenu" aria-label="Buka menu">☰</button><b>Mother Base</b></div>
      <main class="main" id="isi"></main></div></div>`;
  $('#btnKeluar').addEventListener('click', async () => { await sb.auth.signOut(); S.profil = null; location.hash = ''; tampilLogin(); });
  $('#btnSandi').addEventListener('click', gantiSandi);
  $('#btnTema').addEventListener('click', () => {
    const urut = ['', 'light', 'dark'];
    const kini = document.documentElement.dataset.theme || '';
    const next = urut[(urut.indexOf(kini) + 1) % urut.length];
    if (next) document.documentElement.dataset.theme = next; else delete document.documentElement.dataset.theme;
    try { if (next) localStorage.setItem('mb-tema', next); else localStorage.removeItem('mb-tema'); } catch (_) { /* tanpa penyimpanan */ }
    toast(`Tema: ${next === 'light' ? 'terang' : next === 'dark' ? 'gelap' : 'ikut sistem'}`);
  });
  $('#btnMenu').addEventListener('click', () => menu(true));
  $('#side').addEventListener('click', (e) => { if (e.target.closest('.nav a')) menu(false); });
}

function menu(buka) {
  $('#app').classList.toggle('menu-buka', buka);
  const ada = $('.scrim');
  if (buka && !ada) { const s = document.createElement('div'); s.className = 'scrim'; s.addEventListener('click', () => menu(false)); $('#app').append(s); }
  if (!buka && ada) ada.remove();
}

let rute = 0;
async function route() {
  if (!S.profil) return;
  let id = location.hash.replace(/^#/, '') || 'ringkasan';
  // Menu Master Barang sudah digabung ke Stok & Barang, Stock Opname ke Penyesuaian: alamat lama membuka tabnya
  if (id === 'barang') { S.tabStok = 'barang'; id = 'stok'; }
  if (id === 'opname') { S.tabPenyesuaian = 'kantor'; id = 'penyesuaian'; }
  if (id === 'pembatalan') { S.tabPenjualan = 'batal'; id = 'penjualan'; }
  if (id === 'retur') { S.tabKiriman = 'toko'; id = 'kiriman'; } // menu Retur Barang sudah digabung ke Surat Jalan & Retur // menu Pembatalan Nota sudah ada di Penjualan → Pembatalan
  // Halaman yang tidak boleh dibuka (mis. Ringkasan untuk gudang / admin kantor) → Stok & Barang bila boleh, selain itu menu pertama
  const h = HALAMAN.find((x) => x.id === id && boleh(x)) || HALAMAN.find((x) => x.id === 'stok' && boleh(x) && tanpaMenu().length)
    || (isAR() && HALAMAN.find((x) => x.id === 'keuangan')) || HALAMAN.find(boleh) || HALAMAN[0];
  $$('.nav a').forEach((a) => a.classList.toggle('aktif', a.dataset.h === h.id));
  document.title = `${h.judul} · Mother Base`;
  const el = $('#isi');
  const ini = ++rute;
  el.innerHTML = '<div class="kosong">Memuat…</div>';
  try {
    await RENDER[h.id](el);
  } catch (e) {
    if (ini === rute) el.innerHTML = `${head(h.judul)}<div class="card"><div class="alert bad">${esc(pesanError(e))}</div></div>`;
  }
}

window.addEventListener('hashchange', route);

(async function mulai() {
  if (!sb) {
    $('#root').innerHTML = `<div class="login"><div class="card"><h1>Belum diatur</h1><p>Isi alamat project Supabase dan anon key di <code>config.js</code>. Lihat motherbase/README.md.</p></div></div>`;
    return;
  }
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT' && S.profil) { S.profil = null; tampilLogin('Sesi berakhir. Silakan login lagi.'); } });
  const { data } = await sb.auth.getSession();
  if (data && data.session) masuk(); else tampilLogin();
}());
