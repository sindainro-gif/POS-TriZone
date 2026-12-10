/* Mutasi bank (menu Keuangan → Bank): membaca file mutasi rekening dan memeriksa saldo berjalannya.
 * Dipakai aplikasi web (window.MbBank) dan uji Node (require). Tanpa akses database.
 *
 * - BCA: Excel mutasi rekening (kolom Tanggal, Keterangan, Cabang, Mutasi, Jenis Transaksi, Saldo; di bawahnya
 *   Saldo Awal, Total Kredit, Total Debit, Saldo Akhir). Nama sheet = nomor rekening + periode.
 *   Baris KR OTOMATIS / KARTU KREDIT memuat nilai kotor (TGH) dan potongan (DDR / ADM): masuk = TGH − potongan.
 * - BTN: e-statement PDF "Mutasi Rekening". Halaman dibaca di browser dengan pdf.js menjadi item teks
 *   [{ str, x, y }] per halaman, lalu disusun di sini. Satu transaksi = baris tanggal & waktu, keterangan di bawahnya
 *   (bisa bersambung ke halaman berikutnya), dan kolom Debit / Kredit / Saldo.
 *
 * Hasil baca: { bank, nomor, nama, dari, sampai, saldo_awal, saldo_akhir, baris: [{ tanggal, waktu, keterangan,
 *   masuk, keluar, saldo, biaya }], catatan: [] }. Tanggal 'YYYY-MM-DD'. File yang saldonya tidak cocok ditolak (Error).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MbBank = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const sen = (v) => Math.round(Number(v) * 100);
  const bulat = (v) => sen(v) / 100;
  const rp = (v) => Number(v).toLocaleString('id-ID', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const rapikan = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

  const BULAN = { jan: 1, januari: 1, january: 1, feb: 2, februari: 2, february: 2, mar: 3, maret: 3, march: 3, apr: 4, april: 4,
    mei: 5, may: 5, jun: 6, juni: 6, june: 6, jul: 7, juli: 7, july: 7, agu: 8, agt: 8, agus: 8, agustus: 8, aug: 8, august: 8,
    sep: 9, sept: 9, september: 9, okt: 10, oktober: 10, oct: 10, october: 10, nov: 11, november: 11, des: 12, desember: 12, dec: 12, december: 12 };
  const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  function tanggalSah(t) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t || '');
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  }
  // "01/10/2026" → "2026-10-01"
  function tglDmy(s) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s ?? '').trim());
    const t = m ? iso(m[3], m[2], m[1]) : '';
    return tanggalSah(t) ? t : '';
  }
  // "1Okt2026" / "01 November 2026" → "2026-10-01"
  function tglNamaBulan(s) {
    const m = /^(\d{1,2})\s*([A-Za-z]+)\s*(\d{4})$/.exec(String(s ?? '').trim());
    const b = m && BULAN[m[2].toLowerCase()];
    const t = b ? iso(m[3], b, m[1]) : '';
    return tanggalSah(t) ? t : '';
  }
  // Angka dari Excel: 7670000 / "7.039603775E7" / "7,670,000.00" → angka; tidak valid → NaN
  function angkaExcel(v) {
    if (typeof v === 'number') return v;
    const t = String(v ?? '').replace(/[\s,]/g, '');
    return /^-?\d+(\.\d+)?(E[+-]?\d+)?$/i.test(t) ? Number(t) : NaN;
  }
  // Angka format Indonesia di PDF: "53.799.161,19" → 53799161.19; selain itu NaN
  const POLA_RP = /^-?\d{1,3}(\.\d{3})*,\d{2}$/;
  const angkaId = (s) => (POLA_RP.test(s) ? Number(s.replace(/\./g, '').replace(',', '.')) : NaN);

  // Saldo berjalan harus cocok baris demi baris, dari saldo awal sampai saldo akhir
  function periksaSaldo(hasil) {
    const { baris } = hasil;
    if (!baris.length) throw new Error('File tidak berisi transaksi.');
    let saldo = sen(hasil.saldo_awal);
    baris.forEach((b, i) => {
      saldo += sen(b.masuk) - sen(b.keluar);
      if (saldo !== sen(b.saldo)) {
        throw new Error(`Saldo baris ${i + 1} (${b.tanggal}, ${rp(b.masuk || -b.keluar)}) tidak cocok: seharusnya ${rp(saldo / 100)}, di file ${rp(b.saldo)}. File mungkin terpotong atau sudah diubah.`);
      }
    });
    if (hasil.saldo_akhir != null && saldo !== sen(hasil.saldo_akhir)) {
      throw new Error(`Saldo akhir di file (${rp(hasil.saldo_akhir)}) tidak sama dengan hasil hitung (${rp(saldo / 100)}).`);
    }
    for (const [k, nama] of [['total_masuk', 'masuk'], ['total_keluar', 'keluar']]) {
      if (hasil[k] == null) continue;
      const jml = baris.reduce((s, b) => s + sen(b[nama]), 0);
      if (jml !== sen(hasil[k])) throw new Error(`Total uang ${nama} di file (${rp(hasil[k])}) tidak sama dengan jumlah barisnya (${rp(jml / 100)}).`);
    }
    hasil.dari = hasil.dari || baris[0].tanggal;
    hasil.sampai = hasil.sampai || baris[baris.length - 1].tanggal;
    for (const b of baris) {
      if (b.tanggal < hasil.dari || b.tanggal > hasil.sampai) throw new Error(`Tanggal ${b.tanggal} di luar periode file (${hasil.dari} s/d ${hasil.sampai}).`);
    }
    delete hasil.total_masuk;
    delete hasil.total_keluar;
    return hasil;
  }

  // ------------------------------------------------------------------ BCA (Excel)
  const POTONGAN = /TGH\s*:\s*([\d.]+)\s+(?:DDR|ADM)\s*:\s*([\d.]+)/i;
  // Nilai kotor & potongan MDR dari keterangan pencairan mesin EDC / QRIS BCA (hanya bila cocok dengan nilai masuk)
  function potonganBca(keterangan, masuk) {
    const m = POTONGAN.exec(keterangan);
    if (!m || !masuk) return 0;
    const kotor = Number(m[1]);
    const biaya = Number(m[2]);
    return biaya > 0 && sen(kotor) - sen(biaya) === sen(masuk) ? bulat(biaya) : 0;
  }

  // aoa = isi sheet (header: 1, raw: true); namaSheet mis. "01234567890_1Okt2026-31Okt2026"
  function bacaBCA(aoa, namaSheet = '') {
    const teks = (v) => rapikan(v).toLowerCase();
    const iHead = aoa.findIndex((r) => Array.isArray(r) && r.some((v) => teks(v) === 'tanggal') && r.some((v) => teks(v) === 'keterangan')
      && r.some((v) => teks(v) === 'mutasi') && r.some((v) => teks(v) === 'saldo'));
    if (iHead < 0) return null; // bukan file mutasi BCA
    const head = aoa[iHead].map(teks);
    const kol = (nama) => head.indexOf(nama);
    const cTgl = kol('tanggal'); const cKet = kol('keterangan'); const cMut = kol('mutasi'); const cSaldo = kol('saldo');
    const cJenis = head.findIndex((h) => h === 'jenis transaksi' || h === 'jenis' || h === 'db/cr');
    if (cJenis < 0) throw new Error('Kolom "Jenis Transaksi" (DB / CR) tidak ada di file BCA.');

    const hasil = { bank: 'BCA', nomor: '', nama: '', dari: '', sampai: '', saldo_awal: null, saldo_akhir: null, baris: [], catatan: [] };
    const sh = /^0*(\d{6,})_(\d{1,2}[A-Za-z]+\d{4})-(\d{1,2}[A-Za-z]+\d{4})$/.exec(rapikan(namaSheet));
    if (sh) { hasil.nomor = sh[1]; hasil.dari = tglNamaBulan(sh[2]); hasil.sampai = tglNamaBulan(sh[3]); }
    let pending = 0;
    for (let i = iHead + 1; i < aoa.length; i++) {
      const r = aoa[i] || [];
      const a = rapikan(r[cTgl]);
      if (!a && r.every((v) => v == null || rapikan(v) === '')) continue;
      const ringkasan = /^(saldo awal|saldo akhir|total kredit|total debit|total debet|mutasi kredit|mutasi debet|mutasi debit)\s*:?$/i.exec(a);
      if (ringkasan) {
        const nilai = angkaExcel(r[cTgl + 1] ?? r[cKet]);
        if (Number.isNaN(nilai)) throw new Error(`Nilai "${a}" di file BCA tidak terbaca.`);
        const k = ringkasan[1].toLowerCase();
        if (k === 'saldo awal') hasil.saldo_awal = nilai;
        else if (k === 'saldo akhir') hasil.saldo_akhir = nilai;
        else if (/kredit/.test(k)) hasil.total_masuk = nilai;
        else hasil.total_keluar = nilai;
        continue;
      }
      if (/^pend$/i.test(a)) { pending++; continue; }
      const tanggal = typeof r[cTgl] === 'number' ? tglSerial(r[cTgl]) : tglDmy(a);
      if (!tanggal) throw new Error(`Baris ${i + 1}: tanggal "${a}" tidak terbaca.`);
      const jumlah = angkaExcel(r[cMut]);
      const saldo = angkaExcel(r[cSaldo]);
      const jenis = rapikan(r[cJenis]).toUpperCase();
      if (Number.isNaN(jumlah) || jumlah < 0 || Number.isNaN(saldo)) throw new Error(`Baris ${i + 1}: nilai mutasi atau saldo tidak terbaca.`);
      if (jenis !== 'DB' && jenis !== 'CR') throw new Error(`Baris ${i + 1}: jenis transaksi "${jenis}" bukan DB / CR.`);
      const keterangan = rapikan(r[cKet]);
      const masuk = jenis === 'CR' ? bulat(jumlah) : 0;
      hasil.baris.push({ tanggal, waktu: null, keterangan, masuk, keluar: jenis === 'DB' ? bulat(jumlah) : 0, saldo: bulat(saldo),
        biaya: potonganBca(keterangan, masuk) });
    }
    if (hasil.saldo_awal == null) throw new Error('Saldo Awal tidak ada di file BCA. Unduh ulang mutasi lengkapnya.');
    if (hasil.saldo_akhir == null) throw new Error('Saldo Akhir tidak ada di file BCA. File mungkin terpotong; unduh ulang mutasi lengkapnya.');
    if (pending) hasil.catatan.push(`${pending} transaksi PEND (belum dibukukan bank) dilewati; akan masuk di unduhan berikutnya.`);
    return periksaSaldo(hasil);
  }
  // Tanggal serial Excel → ISO
  function tglSerial(n) {
    const d = new Date(Math.round((n - 25569) * 86400000));
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }

  // ------------------------------------------------------------------ BTN (e-statement PDF)
  const POLA_WAKTU = /^(\d{2}\/\d{2}\/\d{4})\s+(\d{2}:\d{2}:\d{2})$/;
  const POLA_PERIODE = /(\d{1,2}\s+[A-Za-z]+\s+\d{4})\s+s\/d\s+(\d{1,2}\s+[A-Za-z]+\s+\d{4})/i;
  const LEWATI = /^(Karena Hidup|Hari Ini|©|Ending Balance|Begining Balance|Beginning Balance)/i;

  // halaman = [[{ str, x, y }]] (koordinat PDF: y makin kecil makin ke bawah)
  function bacaBTN(halaman) {
    const hasil = { bank: 'BTN', nomor: '', nama: '', dari: '', sampai: '', saldo_awal: null, saldo_akhir: null, baris: [], catatan: [] };
    let kini = null; // transaksi yang sedang disusun
    let tunggu = null; // 'awal' | 'akhir' | 'total' → angka berikutnya milik ringkasan
    const totals = [];
    let kenal = false;
    halaman.forEach((items, h) => {
      const isi = items.map((it) => ({ str: rapikan(it.str), x: Number(it.x), y: Number(it.y) })).filter((it) => it.str);
      const kolDebit = isi.find((it) => /^Debit \(IDR\)$/i.test(it.str));
      if (!kolDebit) {
        if (isi.length) hasil.catatan.push(`Halaman ${h + 1} tanpa kepala tabel dilewati.`);
        return;
      }
      kenal = true;
      const xAngka = kolDebit.x - 12;
      const yKepala = Math.min(...isi.filter((it) => /^(Tgl & Waktu|Date & Time|Debit \(IDR\)|Credit \(IDR\)|Balance \(IDR\))$/i.test(it.str))
        .map((it) => it.y));
      isi.sort((a, b) => (Math.abs(a.y - b.y) < 1 ? a.x - b.x : b.y - a.y));
      for (const it of isi) {
        if (it.y >= yKepala - 1) {
          // Kepala halaman: nama, nomor rekening, periode (halaman pertama)
          if (h === 0) {
            const p = POLA_PERIODE.exec(it.str);
            if (p) { hasil.dari = tglNamaBulan(p[1].replace(/\s+/g, ' ')); hasil.sampai = tglNamaBulan(p[2].replace(/\s+/g, ' ')); }
            else if (/^\d{8,20}$/.test(it.str)) hasil.nomor = it.str.replace(/^0+/, '');
            else if (!hasil.nama && !/^(Mutasi Rekening|Account Statement|Tgl & Waktu|Date & Time|Jenis Transaksi|Transaction Type|Debit|Kredit|Credit|Saldo|Balance)/i.test(it.str) && it.x < xAngka) hasil.nama = it.str;
          }
          continue;
        }
        if (/^Saldo Awal$/i.test(it.str)) { tunggu = 'awal'; kini = null; continue; }
        if (/^Saldo akhir$/i.test(it.str)) { tunggu = 'akhir'; kini = null; continue; }
        if (/^Total$/i.test(it.str)) { tunggu = 'total'; kini = null; continue; }
        if (LEWATI.test(it.str)) continue;
        const w = POLA_WAKTU.exec(it.str);
        if (w && it.x < xAngka) {
          const tanggal = tglDmy(w[1]);
          if (!tanggal) throw new Error(`Halaman ${h + 1}: tanggal "${w[1]}" tidak terbaca.`);
          kini = { tanggal, waktu: w[2], ket: [], angka: [], hal: h + 1 };
          hasil.baris.push(kini);
          tunggu = null;
          continue;
        }
        if (it.x >= xAngka) {
          const v = angkaId(it.str);
          if (Number.isNaN(v)) continue; // nomor halaman dsb.
          if (tunggu === 'awal') { hasil.saldo_awal = v; tunggu = null; }
          else if (tunggu === 'akhir') { hasil.saldo_akhir = v; tunggu = null; }
          else if (tunggu === 'total') { totals.push(v); if (totals.length === 2) tunggu = null; }
          else if (kini && kini.angka.length < 3) kini.angka.push(v);
          else throw new Error(`Halaman ${h + 1}: angka ${it.str} tidak jelas milik transaksi mana.`);
          continue;
        }
        if (kini) kini.ket.push(it.str);
      }
    });
    if (!kenal) return null; // bukan e-statement BTN
    if (hasil.saldo_awal == null) throw new Error('Saldo Awal tidak ditemukan di e-statement BTN.');
    if (hasil.saldo_akhir == null) throw new Error('Saldo akhir tidak ditemukan di e-statement BTN. File mungkin tidak lengkap; unduh ulang e-statement-nya.');
    hasil.baris = hasil.baris.map((b) => {
      if (b.angka.length !== 3) throw new Error(`Halaman ${b.hal}: transaksi ${b.tanggal} ${b.waktu} tidak punya kolom Debit, Kredit, dan Saldo lengkap.`);
      const [debit, kredit, saldo] = b.angka;
      if (debit && kredit) throw new Error(`Halaman ${b.hal}: transaksi ${b.tanggal} ${b.waktu} berisi debit dan kredit sekaligus.`);
      return { tanggal: b.tanggal, waktu: b.waktu, keterangan: rapikan(b.ket.join(' ')), masuk: bulat(kredit), keluar: bulat(debit), saldo: bulat(saldo), biaya: 0 };
    });
    if (totals.length === 2) { hasil.total_keluar = totals[0]; hasil.total_masuk = totals[1]; }
    return periksaSaldo(hasil);
  }

  // Ringkasan untuk layar sebelum disimpan
  function ringkas(hasil) {
    const masuk = hasil.baris.reduce((s, b) => s + sen(b.masuk), 0) / 100;
    const keluar = hasil.baris.reduce((s, b) => s + sen(b.keluar), 0) / 100;
    return { jumlah: hasil.baris.length, masuk, keluar };
  }

  return { bacaBCA, bacaBTN, ringkas, angkaId, angkaExcel, potonganBca, tglNamaBulan };
}));
