/* Keuangan (menu Keuangan): menyusun Neraca dan Laba Rugi dari hasil RPC, cek jurnal manual, dan isi file Excel.
 * Dipakai aplikasi web (window.MbKeuangan) dan uji Node (require). Tanpa akses database.
 *
 * keuangan_neraca → { akun: [{kode, nama, kelompok, jenis, saldo_normal, urutan, saldo}], laba_tahun_ini, laba_tahun_lalu }
 *   saldo = saldo menurut saldo normal akun (Akumulasi Penyusutan: saldo kredit, jadi mengurangi aset).
 * keuangan_laba_rugi → { akun: [{kode, nama, kelompok, jenis, urutan, nilai}], omzet_penjualan }
 *   nilai = pendapatan: kredit − debit; HPP & biaya: debit − kredit.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MbKeuangan = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const n = (v) => Number(v) || 0;
  const bulat = (v) => Math.round(n(v) * 100) / 100;

  // "1.500.000" / "1500000" / "1.500.000,50" / "1500000.5" → angka; kosong → 0; tidak valid → NaN
  function angka(s) {
    let t = String(s ?? '').replace(/\s|Rp/gi, '');
    if (!t) return 0;
    if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
    else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
    return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
  }

  // Kelompok berurutan dari daftar akun (urutan akun sudah urut dari database)
  function kelompokkan(akun, nilai) {
    const grup = [];
    for (const a of akun) {
      let g = grup[grup.length - 1];
      if (!g || g.kelompok !== a.kelompok) { g = { kelompok: a.kelompok, akun: [], total: 0 }; grup.push(g); }
      const v = bulat(nilai(a));
      g.akun.push({ ...a, nilai: v });
      g.total = bulat(g.total + v);
    }
    return grup;
  }

  function susunNeraca(data, { tampilNol = false } = {}) {
    const akun = (data && data.akun) || [];
    const isi = (a) => tampilNol || bulat(a.saldo) !== 0;
    // Akun aset bersaldo normal kredit (Akumulasi Penyusutan) mengurangi aset; liabilitas & ekuitas bersaldo normal debit mengurangi sisi kanan
    const nilaiAset = (a) => (a.saldo_normal === 'K' ? -n(a.saldo) : n(a.saldo));
    const nilaiKanan = (a) => (a.saldo_normal === 'D' ? -n(a.saldo) : n(a.saldo));
    const aset = kelompokkan(akun.filter((a) => a.jenis === 'aset' && isi(a)), nilaiAset);
    const liabilitas = kelompokkan(akun.filter((a) => a.jenis === 'liabilitas' && isi(a)), nilaiKanan);
    const ekuitasAkun = akun.filter((a) => a.jenis === 'ekuitas' && isi(a));
    const laba = [
      { kode: '', nama: 'Laba Tahun Lalu (belum ditutup)', kelompok: 'Ekuitas', saldo: n(data && data.laba_tahun_lalu), hitung: true },
      { kode: '', nama: 'Laba Tahun Berjalan', kelompok: 'Ekuitas', saldo: n(data && data.laba_tahun_ini), hitung: true },
    ].filter((a) => tampilNol || bulat(a.saldo) !== 0 || a.nama === 'Laba Tahun Berjalan');
    const ekuitas = kelompokkan([...ekuitasAkun, ...laba], (a) => (a.hitung ? n(a.saldo) : nilaiKanan(a)));
    const jumlah = (gs) => bulat(gs.reduce((s, g) => s + g.total, 0));
    // Total dari semua akun (juga yang disembunyikan karena nol), supaya selisih tidak tertutup filter
    const semuaAset = bulat(akun.filter((a) => a.jenis === 'aset').reduce((s, a) => s + nilaiAset(a), 0));
    const semuaKanan = bulat(akun.filter((a) => a.jenis === 'liabilitas' || a.jenis === 'ekuitas').reduce((s, a) => s + nilaiKanan(a), 0)
      + n(data && data.laba_tahun_lalu) + n(data && data.laba_tahun_ini));
    return {
      aset, liabilitas, ekuitas,
      totalAset: semuaAset, totalLiabilitas: jumlah(liabilitas), totalEkuitas: bulat(semuaKanan - jumlah(liabilitas)),
      totalKanan: semuaKanan, selisih: bulat(semuaAset - semuaKanan),
    };
  }

  // Laba Rugi bertingkat seperti Accurate: Pendapatan − HPP = Laba Kotor; − Biaya = Laba Usaha; + Pendapatan Lain = Laba
  // Sebelum Pajak; − Pajak = Laba Bersih.
  function susunLabaRugi(data, { tampilNol = false } = {}) {
    const akun = ((data && data.akun) || []).filter((a) => tampilNol || bulat(a.nilai) !== 0);
    const bagian = (f) => { const a = akun.filter(f); return { akun: a.map((x) => ({ ...x, nilai: bulat(x.nilai) })), total: bulat(a.reduce((s, x) => s + n(x.nilai), 0)) }; };
    const pendapatan = bagian((a) => a.jenis === 'pendapatan' && a.kelompok !== 'Pendapatan Lain');
    const hpp = bagian((a) => a.jenis === 'hpp');
    const biaya = bagian((a) => a.jenis === 'biaya' && a.kelompok !== 'Pajak Penghasilan');
    const lain = bagian((a) => a.jenis === 'pendapatan' && a.kelompok === 'Pendapatan Lain');
    const pajak = bagian((a) => a.kelompok === 'Pajak Penghasilan');
    const labaKotor = bulat(pendapatan.total - hpp.total);
    const labaUsaha = bulat(labaKotor - biaya.total);
    const labaSebelumPajak = bulat(labaUsaha + lain.total);
    const penjualanJurnal = bulat(((data && data.akun) || []).filter((a) => a.kode === '4101').reduce((s, a) => s + n(a.nilai), 0));
    return {
      pendapatan, hpp, biaya, lain, pajak, labaKotor, labaUsaha, labaSebelumPajak,
      labaBersih: bulat(labaSebelumPajak - pajak.total),
      penjualanJurnal, omzetPenjualan: bulat(data && data.omzet_penjualan),
      cocok: bulat(penjualanJurnal) === bulat(data && data.omzet_penjualan),
    };
  }

  // Baris form jurnal → { baris (siap dikirim), debit, kredit, seimbang, error }
  // lewatiKosong: akun tanpa nilai dilewati (form saldo awal berisi semua akun). b.label menggantikan "Baris n" di pesan.
  function cekJurnal(input, { harusSeimbang = true, lewatiKosong = false } = {}) {
    const baris = [];
    let error = '';
    for (const [i, b] of (input || []).entries()) {
      const d = angka(b.debit);
      const k = angka(b.kredit);
      const label = b.label || `Baris ${i + 1}`;
      if (!b.akun && !d && !k) continue; // baris kosong
      if (!b.akun) { error = error || `${label}: pilih akunnya.`; continue; }
      if (Number.isNaN(d) || Number.isNaN(k)) { error = error || `${label}: angka tidak bisa dibaca.`; continue; }
      if (d < 0 || k < 0) { error = error || `${label}: nilai tidak boleh minus.`; continue; }
      if (d && k) { error = error || `${label}: isi debit atau kredit saja, jangan dua-duanya.`; continue; }
      if (!d && !k) { if (lewatiKosong) continue; error = error || `${label}: nilainya belum diisi.`; continue; }
      baris.push({ akun: b.akun, debit: bulat(d), kredit: bulat(k), catatan: String(b.catatan || '').trim() });
    }
    const debit = bulat(baris.reduce((s, b) => s + b.debit, 0));
    const kredit = bulat(baris.reduce((s, b) => s + b.kredit, 0));
    const seimbang = debit === kredit;
    if (!error && harusSeimbang && baris.length < 2) error = 'Jurnal minimal 2 baris.';
    if (!error && harusSeimbang && !seimbang) error = 'Total debit dan kredit belum sama.';
    return { baris, debit, kredit, selisih: bulat(debit - kredit), seimbang, error };
  }

  // Buku besar: saldo berjalan per baris
  function saldoBerjalan(data) {
    const normal = (data && data.akun && data.akun.saldo_normal) || 'D';
    let saldo = n(data && data.saldo_awal);
    return ((data && data.baris) || []).map((b) => {
      saldo = bulat(saldo + (normal === 'D' ? n(b.debit) - n(b.kredit) : n(b.kredit) - n(b.debit)));
      return { ...b, saldo };
    });
  }

  // ---- Isi Excel (array of arrays untuk XLSX.utils.aoa_to_sheet)
  function aoaNeraca(ner, { toko, per }) {
    const out = [[`Neraca ${toko}`], [`Per ${per}`], [], ['Kode', 'Akun', 'Nilai']];
    const sisi = (judul, grup, total) => {
      out.push([judul]);
      for (const g of grup) {
        out.push(['', g.kelompok]);
        for (const a of g.akun) out.push([a.kode, `   ${a.nama}`, a.nilai]);
        out.push(['', `Jumlah ${g.kelompok}`, g.total]);
      }
      out.push(['', `JUMLAH ${judul}`, total], []);
    };
    sisi('ASET', ner.aset, ner.totalAset);
    sisi('LIABILITAS', ner.liabilitas, ner.totalLiabilitas);
    sisi('EKUITAS', ner.ekuitas, ner.totalEkuitas);
    out.push(['', 'JUMLAH LIABILITAS DAN EKUITAS', ner.totalKanan]);
    if (ner.selisih) out.push(['', 'SELISIH (belum seimbang)', ner.selisih]);
    return out;
  }

  function aoaLabaRugi(lr, { toko, dari, sampai }) {
    const out = [[`Laba Rugi ${toko}`], [`${dari} s/d ${sampai}`], [], ['Kode', 'Akun', 'Nilai']];
    const bag = (judul, b) => { out.push(['', judul]); for (const a of b.akun) out.push([a.kode, `   ${a.nama}`, a.nilai]); out.push(['', `Jumlah ${judul}`, b.total]); };
    bag('Pendapatan', lr.pendapatan);
    bag('Harga Pokok Penjualan', lr.hpp);
    out.push(['', 'LABA KOTOR', lr.labaKotor], []);
    bag('Biaya Operasional', lr.biaya);
    out.push(['', 'LABA USAHA', lr.labaUsaha], []);
    bag('Pendapatan Lain', lr.lain);
    out.push(['', 'LABA SEBELUM PAJAK', lr.labaSebelumPajak]);
    bag('Pajak Penghasilan', lr.pajak);
    out.push(['', 'LABA BERSIH', lr.labaBersih]);
    return out;
  }

  return { angka, susunNeraca, susunLabaRugi, cekJurnal, saldoBerjalan, aoaNeraca, aoaLabaRugi };
}));
