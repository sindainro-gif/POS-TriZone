/* Faktur & Pembayaran (menu Keuangan): membaca export faktur Accurate dan menghitung usulan pembagian pembayaran.
 * Dipakai aplikasi web (window.MbFaktur) dan uji Node (require). Butuh SheetJS (XLSX) hanya untuk bacaFile.
 *
 * Laporan yang dibaca:
 * - "Rincian Faktur Penjualan" dari Accurate kantor (mis. Karya Kita Bersama): faktur untuk pelanggan toko menjadi
 *   pembelian toko itu. Pemasok = nama perusahaan di kepala laporan; toko dari nama pelanggan (dipetakan di homebase,
 *   "X Special" = toko X).
 * - "Rincian Faktur Pembelian": faktur pemasok lain. Pemasok dari kolom / label Pemasok.
 * Dua bentuk didukung:
 * - blok per faktur seperti Rincian Pengiriman Pesanan: baris "Nomor # : SI.… Pelanggan : …", "Tanggal : …"
 *   (boleh ada Jatuh Tempo, No. Pengiriman, No. Faktur Pajak), tabel barang (Kode # | Nama Barang | Kuantitas | Satuan |
 *   @Harga | Diskon | Total Harga), lalu Sub Total / Diskon / Biaya Tambahan / PPN / Total;
 * - tabel datar seperti Rincian Retur Penjualan: satu baris per barang dengan kolom Nomor # dan Kode #.
 * Posisi kolom dicari dari label, bukan dari huruf kolom. Angka uang dibulatkan ke sen.
 *
 * Hasil: { jenis: 'penjualan' | 'pembelian', perusahaan, dari, sampai, faktur: [{ no, tanggal, jatuh_tempo, pelanggan,
 *   pemasok, no_pengiriman, no_pajak, subtotal, diskon, biaya, pajak, total, items: [{ kode, nama, qty, satuan, harga,
 *   diskon, total }] }], masalah: [] }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('xlsx'));
  else root.MbFaktur = factory(root.XLSX);
}(typeof self !== 'undefined' ? self : this, function (XLSX) {
  'use strict';

  const norm = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  const KAKI = /^(accurate accounting system report|tercetak pada|halaman\b)/i;
  const sen = (v) => Math.round(Number(v) * 100);
  const bulat = (v) => sen(v) / 100;
  const rp = (v) => Number(v).toLocaleString('id-ID', { maximumFractionDigits: 2 });

  function nilaiSetelah(row, idx) {
    for (let j = idx + 1; j < row.length; j++) {
      const v = row[j];
      if (v === null || v === undefined || norm(v) === '' || norm(v) === ':') continue;
      return v;
    }
    return null;
  }

  function keTanggal(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') {
      if (!XLSX) return null;
      const d = XLSX.SSF.parse_date_code(v);
      return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : null;
    }
    if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
    const s = norm(v);
    const BULAN = { jan: 1, feb: 2, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, agu: 8, agt: 8, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, des: 12, dec: 12 };
    let m = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/.exec(s);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    m = /^(\d{1,2})\s+([a-z]{3})[a-z]*\s+(\d{4})$/i.exec(s);
    if (m && BULAN[m[2].toLowerCase()]) return `${m[3]}-${String(BULAN[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
  }

  function keAngka(v) {
    if (typeof v === 'number') return v;
    let s = norm(v).replace(/^rp\.?\s*/i, '');
    if (!s) return null;
    let minus = false;
    if (/^\(.*\)$/.test(s)) { minus = true; s = s.slice(1, -1); }
    // 1.234,5 (Indonesia) atau 1,234.5 (Inggris); 1.234.567 = ribuan
    let t;
    if (/,\d{1,2}$/.test(s)) t = s.replace(/\./g, '').replace(',', '.');
    else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) t = s.replace(/\./g, '');
    else t = s.replace(/,/g, '');
    const n = Number(t);
    return Number.isFinite(n) ? (minus ? -n : n) : null;
  }

  // Label di kepala / kaki faktur → nama isian
  const LABEL = [
    [/^nomor\s*#?$|^no\.?\s*faktur$|^nomor faktur$/i, 'no'],
    [/^pelanggan$/i, 'pelanggan'],
    [/^pemasok$|^supplier$/i, 'pemasok'],
    [/^tanggal$|^tgl\.?\s*faktur$|^tanggal faktur$/i, 'tanggal'],
    [/^(tgl\.?|tanggal)\s*jatuh\s*tempo$|^jatuh\s*tempo$/i, 'jatuh_tempo'],
    [/^no\.?\s*pengiriman$|^nomor pengiriman$/i, 'no_pengiriman'],
    [/^no\.?\s*faktur\s*pajak$|^nomor faktur pajak$|^faktur pajak$/i, 'no_pajak'],
    [/^sub\s*total$/i, 'subtotal'],
    [/^(diskon|potongan)(\s*faktur)?$/i, 'diskon'],
    [/^biaya\s*(tambahan|lain(-lain)?)$|^ongkos\s*kirim$/i, 'biaya'],
    [/^(ppn|pajak|total\s*pajak|ppn\s*\d+\s*%)$/i, 'pajak'],
    [/^total(\s*faktur)?$|^nilai\s*faktur$|^grand\s*total$/i, 'total'],
  ];
  const labelDari = (v) => { for (const [re, k] of LABEL) if (re.test(v)) return k; return null; };
  const ANGKA = new Set(['subtotal', 'diskon', 'biaya', 'pajak', 'total']);

  // Kolom tabel barang
  function kolomTabel(sel) {
    const cari = (re) => sel.findIndex((v) => re.test(v));
    return {
      no: cari(/^nomor\s*#?$|^no\.?\s*faktur$/i),
      tanggal: cari(/^tanggal$|^tgl\.?\s*faktur$/i),
      pelanggan: cari(/^pelanggan$/i),
      pemasok: cari(/^pemasok$|^supplier$/i),
      jatuh_tempo: cari(/jatuh\s*tempo/i),
      kode: cari(/^kode\s*#?$|^kode barang$/i),
      nama: cari(/^nama barang$|^keterangan barang$/i),
      qty: cari(/^kuantitas$|^qty$/i),
      satuan: cari(/^satuan$/i),
      harga: cari(/^@\s*harga$|^harga(\s*satuan)?$/i),
      diskon: cari(/^diskon(\s*barang)?$|^disc/i),
      total: cari(/^total\s*harga$|^jumlah$|^total$/i),
    };
  }

  function bacaRincianFaktur(rows) {
    const out = { jenis: null, perusahaan: null, dari: null, sampai: null, faktur: [], masalah: [] };
    const peta = new Map();
    let cur = null;          // faktur yang sedang dibaca (bentuk blok)
    let kol = null;          // kolom tabel barang
    let datar = false;       // bentuk tabel datar (Nomor # di kolom)
    let judul = false;

    const baru = (no, baris) => {
      if (peta.has(no)) {
        out.masalah.push(`Baris ${baris}: faktur ${no} muncul lebih dari sekali.`);
        return peta.get(no);
      }
      const f = { no, tanggal: null, jatuh_tempo: null, pelanggan: '', pemasok: '', no_pengiriman: '', no_pajak: '',
        subtotal: null, diskon: null, biaya: null, pajak: null, total: null, items: [] };
      peta.set(no, f);
      out.faktur.push(f);
      return f;
    };
    const isi = (f, k, v) => {
      if (ANGKA.has(k)) { const n = keAngka(v); if (n !== null) f[k] = n; return; }
      if (k === 'tanggal' || k === 'jatuh_tempo') { f[k] = keTanggal(v); return; }
      f[k] = norm(v);
    };

    rows.forEach((raw, i) => {
      const row = Array.isArray(raw) ? raw : [];
      const baris = i + 1;
      const sel = row.map(norm);
      const ada = sel.filter(Boolean);
      if (!ada.length) return;

      if (ada.length === 1 && /^rincian faktur (penjualan|pembelian)$/i.test(ada[0])) {
        judul = true;
        out.jenis = out.jenis || (/pembelian/i.test(ada[0]) ? 'pembelian' : 'penjualan');
        return;
      }
      const per = ada.length === 1 && /^dari\s+(.+?)\s+s\/d\s+(.+)$/i.exec(ada[0]);
      if (per) { out.dari = out.dari || keTanggal(per[1]); out.sampai = out.sampai || keTanggal(per[2]); return; }
      if (ada.length <= 2 && (KAKI.test(ada[0]) || /^cabang\s*:/i.test(ada[0]))) return;
      if (ada.length === 1 && !judul && !out.perusahaan) { out.perusahaan = ada[0]; return; }
      if (ada.length === 1 && out.perusahaan && ada[0] === out.perusahaan) return;

      // Kepala tabel barang
      const k = kolomTabel(sel);
      if (k.kode >= 0 && k.qty >= 0) {
        kol = k;
        datar = k.no >= 0;
        if (datar && k.pelanggan < 0 && k.pemasok < 0) out.masalah.push(`Baris ${baris}: kolom Pelanggan / Pemasok tidak ditemukan.`);
        return;
      }

      // Label (kepala / kaki faktur bentuk blok)
      const label = [];
      sel.forEach((v, j) => { const key = v && labelDari(v.replace(/\s*:$/, '')); if (key) label.push([key, j]); });
      if (label.length && !datar) {
        const iNo = label.find(([key]) => key === 'no');
        if (iNo) {
          const no = norm(nilaiSetelah(row, iNo[1]));
          if (cur && cur.no === no) { /* faktur yang sama berlanjut ke halaman berikutnya */ }
          else if (!no) { out.masalah.push(`Baris ${baris}: nomor faktur kosong.`); cur = null; return; }
          else { cur = baru(no, baris); kol = null; }
        }
        if (!cur) { out.masalah.push(`Baris ${baris} tidak dikenali: ${ada.join(' | ')}`); return; }
        for (const [key, j] of label) if (key !== 'no') isi(cur, key, nilaiSetelah(row, j));
        return;
      }

      if (!kol) { if (judul) out.masalah.push(`Baris ${baris} tidak dikenali: ${ada.join(' | ')}`); return; }
      const kode = sel[kol.kode];
      const qty = keAngka(row[kol.qty]);
      let f = cur;
      if (datar) {
        const no = sel[kol.no];
        if (!no && !kode) return; // baris jumlah
        if (!no) { out.masalah.push(`Baris ${baris}: nomor faktur kosong.`); return; }
        f = peta.get(no) || baru(no, baris);
        for (const key of ['tanggal', 'jatuh_tempo', 'pelanggan', 'pemasok']) {
          if (kol[key] >= 0 && row[kol[key]] !== null && row[kol[key]] !== '' && !f[key]) isi(f, key, row[kol[key]]);
        }
      }
      if (!f) { out.masalah.push(`Baris ${baris} tidak dikenali: ${ada.join(' | ')}`); return; }
      if (!kode) return;      // baris jumlah barang
      if (qty === null) { out.masalah.push(`${f.no} ${kode}: kuantitas tidak terbaca (baris ${baris}).`); return; }
      const harga = kol.harga >= 0 ? keAngka(row[kol.harga]) : null;
      const diskon = kol.diskon >= 0 ? keAngka(row[kol.diskon]) : null;
      let total = kol.total >= 0 ? keAngka(row[kol.total]) : null;
      if (total === null && harga !== null) total = bulat(qty * harga - (diskon || 0));
      f.items.push({ kode, nama: kol.nama >= 0 ? sel[kol.nama] : '', qty, satuan: kol.satuan >= 0 ? sel[kol.satuan] : '',
        harga, diskon: diskon || 0, total });
      if (!(qty > 0)) out.masalah.push(`${f.no} ${kode}: kuantitas ${qty} tidak valid.`);
      if (total === null) out.masalah.push(`${f.no} ${kode}: harga / total harga tidak terbaca.`);
    });

    // Laporan lain (mis. Rincian Pengiriman Pesanan) tidak dibaca sebagai faktur
    if (!judul) return { ...out, faktur: [], masalah: ['Bukan laporan "Rincian Faktur Penjualan" atau "Rincian Faktur Pembelian" Accurate.'] };
    else if (!out.faktur.length) out.masalah.push('Tidak ada faktur di file ini.');

    // Lengkapi & periksa angka tiap faktur
    for (const f of out.faktur) {
      if (out.jenis === 'penjualan' && !f.pelanggan) out.masalah.push(`${f.no}: pelanggan kosong.`);
      if (out.jenis === 'pembelian' && !f.pemasok) out.masalah.push(`${f.no}: pemasok kosong.`);
      if (!f.tanggal) out.masalah.push(`${f.no}: tanggal tidak terbaca.`);
      if (!f.items.length) out.masalah.push(`${f.no}: tidak ada barang.`);
      const jml = bulat(f.items.reduce((s, it) => s + sen(it.total || 0), 0) / 100);
      if (f.subtotal === null) f.subtotal = jml;
      else if (f.items.length && Math.abs(sen(f.subtotal) - sen(jml)) > 100) {
        out.masalah.push(`${f.no}: sub total ${rp(f.subtotal)} tidak sama dengan jumlah barang ${rp(jml)}.`);
      }
      f.diskon = bulat(Math.abs(f.diskon || 0));
      f.biaya = bulat(f.biaya || 0);
      f.pajak = bulat(f.pajak || 0);
      f.subtotal = bulat(f.subtotal);
      const hitung = bulat((sen(f.subtotal) - sen(f.diskon) + sen(f.biaya) + sen(f.pajak)) / 100);
      if (f.total === null) f.total = hitung;
      else if (Math.abs(sen(f.total) - sen(hitung)) > 100) {
        out.masalah.push(`${f.no}: total ${rp(f.total)} tidak sama dengan sub total − diskon + biaya + PPN (${rp(hitung)}).`);
      }
      f.total = bulat(f.total);
      if (!(f.total > 0)) out.masalah.push(`${f.no}: total faktur harus lebih dari 0.`);
      if (f.jatuh_tempo && f.tanggal && f.jatuh_tempo < f.tanggal) out.masalah.push(`${f.no}: jatuh tempo sebelum tanggal faktur.`);
      if (out.jenis === 'penjualan') f.pemasok = out.perusahaan || '';
    }
    if (judul && out.jenis === 'penjualan' && !out.perusahaan) out.masalah.push('Nama perusahaan (pemasok) di kepala laporan tidak ditemukan.');
    return out;
  }

  // buf: Buffer (Node) atau ArrayBuffer / Uint8Array (browser). Sheet pertama yang berjudul Rincian Faktur.
  function bacaFile(buf) {
    const wb = XLSX.read(buf, { type: buf instanceof ArrayBuffer ? 'array' : 'buffer', cellDates: false });
    let hasil = null;
    for (const nama of wb.SheetNames) {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[nama], { header: 1, raw: true, defval: null, blankrows: true });
      const h = bacaRincianFaktur(rows);
      if (!hasil || (h.faktur.length && !hasil.faktur.length)) hasil = h;
      if (h.faktur.length) break;
    }
    return hasil;
  }

  // Data yang dikirim ke RPC keuangan_faktur_upload
  function payload(hasil, namaFile) {
    return {
      jenis: hasil.jenis, perusahaan: hasil.perusahaan, nama_file: namaFile,
      faktur: hasil.faktur.map((f) => ({ no: f.no, tanggal: f.tanggal, jatuh_tempo: f.jatuh_tempo, pelanggan: f.pelanggan, pemasok: f.pemasok,
        no_pengiriman: f.no_pengiriman, no_pajak: f.no_pajak, subtotal: f.subtotal, diskon: f.diskon, biaya: f.biaya, pajak: f.pajak, total: f.total,
        items: f.items.map((it) => ({ kode: it.kode, nama: it.nama, qty: it.qty, satuan: it.satuan, harga: it.harga, diskon: it.diskon, total: it.total })) })),
    };
  }

  /**
   * Usulan pembagian pembayaran: faktur terlama (jatuh tempo, lalu tanggal, lalu nomor) dibayar lebih dulu.
   * faktur: [{ id, tanggal, jatuh_tempo, no, sisa }]. Hasil: { bagi: [{ faktur_id, jumlah }], sisa }.
   */
  function usulBagi(jumlah, faktur) {
    let sisa = sen(jumlah);
    const bagi = [];
    const urut = [...faktur].filter((f) => sen(f.sisa) > 0)
      .sort((a, b) => String(a.jatuh_tempo || a.tanggal).localeCompare(String(b.jatuh_tempo || b.tanggal))
        || String(a.tanggal).localeCompare(String(b.tanggal)) || String(a.no).localeCompare(String(b.no)));
    for (const f of urut) {
      if (sisa <= 0) break;
      const n = Math.min(sisa, sen(f.sisa));
      bagi.push({ faktur_id: f.id, jumlah: n / 100 });
      sisa -= n;
    }
    return { bagi, sisa: sisa / 100 };
  }

  // Kelompok umur hutang dari tanggal faktur sampai tanggal per
  const UMUR = [['0_30', '0–30 hari'], ['31_60', '31–60 hari'], ['61_90', '61–90 hari'], ['90', '> 90 hari']];
  function kelompokUmur(tanggal, per) {
    const hari = Math.floor((Date.parse(`${per}T00:00:00Z`) - Date.parse(`${tanggal}T00:00:00Z`)) / 86400000);
    return hari <= 30 ? '0_30' : hari <= 60 ? '31_60' : hari <= 90 ? '61_90' : '90';
  }

  return { bacaRincianFaktur, bacaFile, payload, usulBagi, kelompokUmur, UMUR, keAngka, keTanggal };
}));
