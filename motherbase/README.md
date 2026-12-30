# Mother Base

Pusat data PT kantor untuk toko POS Tri-Zone: database Supabase, aplikasi web kantor, dan asisten AI.
Trizone (PC Gudang / Mandiri) mengirim data langsung ke database lewat internet; kantor memakai
aplikasi web untuk melihat penjualan, mencocokkan surat jalan Accurate, mereview stok opname,
mengelola master barang & harga, dan menyetujui pembelian.

```
 Toko (Trizone)                    Supabase                              Kantor (browser / HP)
 ┌───────────────────┐  terima_data  ┌──────────────────────────┐  login  ┌──────────────────────┐
 │ src/motherbase.js ├──────────────►│ PostgreSQL + RLS         │◄────────┤ web/ (aplikasi)      │
 │ antrean di pos.db │◄──────────────┤ RPC, view laporan        │         │ upload Accurate      │
 └───────────────────┘  ambil_master │ Edge Function "asisten" ─┼──► Claude (Anthropic API)      │
                                     └──────────────────────────┘         └──────────────────────┘
```

## Isi folder

| Path | Isi |
|---|---|
| `web/` | Aplikasi web kantor (HTML/JS tanpa proses build). `config.js` diisi alamat project. |
| `web/lib/accurate.js` | Pembaca laporan Accurate "Rincian Pengiriman Pesanan" (dipakai web & baris perintah) |
| `web/lib/import-barang.js` | Pembaca Excel import master barang (template Trizone, data item, file "Unduh master") |
| `supabase/migrations/` | Skema database: `…01_mother_base.sql` (data & protokol Trizone), `…02_aplikasi.sql` (laporan, PO, SO, pengguna, AI), `…03_import_barang.sql` (import master barang), `…04_satuan_masuk.sql` (satuan masuk Coly / Biji), `…05_tanpa_principal.sql` (usulan beli tanpa principal) |
| `supabase/seed.sql` | Data awal: 10 toko, pemetaan pelanggan Accurate |
| `supabase/functions/asisten/` | Edge Function asisten AI (`index.ts` untuk Deno, inti di `asisten.mjs`) |
| `apps-script/Code.gs` | Alert email harian pukul 09.00 (opsional) |
| `accurate/accurate-do.js` | Pembaca Accurate versi baris perintah |
| `dev/` | Server pengembangan: tiruan Supabase lokal untuk mencoba & menguji (bukan untuk produksi) |
| `test/` | Uji: asisten AI, ujung ke ujung dengan Trizone, dan browser |

## Modul aplikasi web

| Menu | Untuk | Isi |
|---|---|---|
| Ringkasan | semua kecuali gudang & admin kantor | Omzet, transaksi, grafik harian, per toko (Transaksi, Tunai, Pembatalan, Omzet Special, Omzet Houseware, Omzet Lainnya bila ada, Total Omzet), daftar yang perlu ditindaklanjuti. Tombol **Tarik data terbaru** (juga di Penjualan, Stok, Toko): toko mengirim penjualan & stok dalam ±5 menit (Trizone 1.23.0 memeriksa permintaan tiap 5 menit) |
| Penjualan | semua kecuali gudang & admin kantor | Per produk, naik/turun dibanding periode sebelumnya, analisa ABC, per kasir, per hari (Omzet Special, Omzet Houseware, Omzet Lainnya bila ada, Total Omzet; semua sudah dikurangi pembatalan), **per nota** (semua nota kasir: waktu, toko, kasir, bayar, jumlah barang, qty, total, status dibatalkan / pembatalan; cari nomor nota, kode, atau nama barang; klik nota = rincian barang; unduh daftar nota atau rincian barang per baris; maks. 2.000 nota terbaru per tampilan), pembatalan nota: ringkasan per toko (jumlah, nilai, % dari penjualan kotor, batal terakhir; klik toko = filter) dan rincian per nota (nota asal, alasan, peminta, penyetuju); unduh CSV. Menu Pembatalan Nota terpisah sudah dihapus (alamat lama #pembatalan membuka tab ini) |
| Pesanan Pelanggan | semua (gudang & admin kantor: tanpa total, deposit, sisa bayar, harga) | Pesanan pelanggan dari Trizone: belum diambil (tanda lewat tanggal ambil, deposit tertahan), diambil, batal (alasan, deposit kembali / hangus, penyetuju); rincian barang; unduh CSV |
| Stok & Barang | semua | Cari stok per toko & zona dengan filter kondisi (ada, habis, di bawah minimum, perlu isi display, minus, BS), kategori, merk; stok lambat; mutasi & penerimaan toko. Tab **Master Barang** (kantor saja): barcode, harga jual, satuan masuk (Coly / Biji) & isi 1 Coly; harga beli / pricelist; markup (owner); import Excel dengan pratinjau |
| Stok Shopee | semua pengguna, termasuk staf toko & AR | Halaman khusus untuk mengecek stok **Gudang Shopee** tiap toko (hanya melihat). Ringkasan per toko: jumlah barang, total Biji, yang perlu dicek, dan **data per** jam berapa; data yang lebih dari 90 menit ditandai & diperingatkan. Daftar barang dengan kolom stok per toko (atau satu toko bila dipilih), stok di bawah 3 ditandai kuning (pastikan masih layak dijual), minus merah; cari (tanda - dan spasi diabaikan), urut, Excel. Diperbarui sendiri tiap 1 menit; **Tarik data terbaru** untuk kantor (semua toko) dan akun toko (tokonya). Semua pengguna melihat stok Shopee **semua toko** lewat fungsi `stok_shopee` (hanya jumlah, tanpa harga); `stok_toko` sendiri tetap tertutup untuk toko lain |
| Penyesuaian | kantor | Menu samping untuk mengubah & memeriksa stok toko dari kantor, berisi empat tab: Opname dari kantor, Penyesuaian persediaan, Review stok opname, Selisih vs Trizone (dulu tab di Stok & Barang; alamat lama #opname membuka menu ini) |
| ↳ Penyesuaian persediaan (tab di Penyesuaian) | kantor (membuat: owner & admin kantor) | Tambah / kurangi stok per barang & lokasi di satu toko tanpa file Excel: pilih toko, cari barang, pilih lokasi, isi **Tambah / kurang** atau **Stok jadi** (yang satunya terhitung), kumpulkan di daftar, isi alasan (wajib), kirim. Dikirim lewat jalur opname dari kantor (catatan `Penyesuaian: <alasan>`, patokan = stok kiriman terakhir toko), jadi toko menambahkan selisihnya ke stok saat itu, tampil di Kartu Stok & Mutasi Item sebagai selisih opname, dan bisa dibatalkan (stok dikembalikan). Tanpa migrasi & tanpa perubahan Trizone |
| ↳ Stock Opname (tab di Penyesuaian) | kantor | **Opname dari kantor** (owner & admin kantor): tarik stok terbaru, atau pilih **Stok per** di dropdown: stok terbaru / update terakhir tiap hari (riwayat stok tiap kiriman toko disimpan 7 hari), unduh template (kolom A–C Kategori, Satuan_Masuk & Isi_Coly, lalu Kode, Nama_Barang, stok & Fisik tiap zona, Tanggal_Stok, Toko; Nama_Barang & stok tebal, kolom Fisik kuning muda; bisa per kategori / merk; Fisik diisi dalam Biji; file template lama tetap bisa diupload), upload hasil hitung, periksa selisih, kirim ke toko; Trizone menerapkannya dengan patokan stok di file (penjualan setelah stok ditarik tetap terhitung), SO hasilnya langsung disetujui. Opname yang **sudah diterapkan** bisa **dibatalkan** (alasan wajib): toko (Trizone 1.23.28+) membalik selisihnya lewat dokumen OP pembalik dan melapor balik; status Menunggu toko membatalkan → Dibatalkan, stok dikembalikan; selama menunggu bisa diurungkan. Review & persetujuan SO dari toko, selisih stok Trizone vs hitungan mother base |
| Laporan | semua (staf toko, gudang & admin kantor: tanpa kartu Penjualan & Penjualan per Toko per Item) | Unduh laporan Excel. **Stok**: stok per barang & gudang (Biji & Coly, tanpa harga); satu toko boleh pilih stok terbaru atau update terakhir tiap hari (riwayat 7 hari); Semua toko = sheet ringkasan + sheet per toko. **Retur Barang**: retur toko ke supplier (dokumen RB-…) per dokumen di layar, Excel rincian per barang + per dokumen; supplier & tag karung, status kirim, dibatalkan terpisah. **Penerimaan Barang**: barang yang diterima toko menurut tanggal terima, filter toko, status (tidak dibatalkan / dibatalkan / semua), kategori; layar = ringkasan per surat jalan, Excel = sheet Rincian (per barang, Biji & Coly, gudang) + Per Surat Jalan. **Penjualan**: omzet per toko (Houseware, Special, Lainnya bila ada, Total, % dari total semua toko) untuk satu hari atau periode, bersih dari pembatalan; Excel bergaris dengan format angka & persen. **Mutasi Item** (seperti Accurate): per toko & gudang (semua zona atau satu zona), periode Dari–Sampai; Kode Item, Nama Item, Satuan, Awal, Masuk, Penjualan, Barang Keluar, Akhir + Total. Penjualan = jual di kasir − pembatalan nota + Shopee terjual; Masuk / Barang Keluar = gerak lain (penerimaan, mutasi zona, selisih opname, batal dokumen). Semua toko = satu sheet per toko. Akhir dari kiriman terakhir toko; Awal = Akhir − Masuk + Penjualan + Barang Keluar. Klik barang = kartu stoknya. Penerimaan dihitung pada waktu dicatat di aplikasi toko (sama seperti stok Trizone berubah), bukan Tanggal Terima Barang — tanggal terima hanya patokan kantor (Laporan Penerimaan & pencocokan surat jalan); penerimaan lama dari toko yang belum versi 1.23.35 tetap memakai tanggal terima. **Mutasi per Barang (Kartu Stok)**: satu atau **beberapa barang** (kode dipisah koma, maksimal 30: ringkasan per barang + Total, klik barang = kartu stoknya di bawah; Excel = sheet Ringkasan, Per Toko bila semua toko, dan satu sheet kartu stok per barang), toko (satu toko atau **Semua toko**), gudang (semua zona / satu zona), periode. Semua toko = ringkasan barang itu per toko: Awal, Penerimaan, Penjualan (kasir − pembatalan + Shopee terjual), Mutasi / retur, Selisih opname, Akhir, jumlah dokumen + Total (Awal + Penerimaan − Penjualan + Mutasi / retur + Selisih opname = Akhir); di bawahnya **kartu stok semua toko**: semua dokumen barang itu dari semua toko urut waktu, dengan Saldo toko dan Saldo semua toko (layar maksimal 1.000 dokumen terakhir); klik toko = kartu stok toko itu saja; Excel = sheet Ringkasan + Semua Toko + satu sheet kartu stok per toko. Satu toko: tiap dokumen (nota kasir, nota pembatalan beserta nota asal, penerimaan dari supplier, mutasi dari → ke dengan alasan, selisih opname, batal dokumen) dengan Masuk, Keluar, dan saldo berjalan; saldo awal & akhir sama dengan Mutasi Item (Masuk / Keluar per dokumen bisa lebih besar karena nota batal dicatat sendiri, tidak dijumlah bersih). Staf toko: penjualan kasir dijumlah per hari tanpa nomor nota. Unduh Excel. **Penjualan per Toko per Item**: periode Dari–Sampai & kategori (mis. SPECIAL / HOUSEWARE); SKU, Nama Barang, Total Terjual, lalu satu kolom per toko (urutan toko diatur owner di menu Toko → Ubah → Urutan) + Total; terjual = kasir − pembatalan + Shopee. Angka per toko **merah** bila stok yang bisa dijual di toko itu (Display + Gudang Utama + Gudang Shopee, kiriman stok terakhir) < 10 (HOUSEWARE) / < 5 (SPECIAL), di layar & Excel (Excel berwarna memakai pustaka xlsx-js-style, dimuat saat unduh) |
| Keuangan | owner (admin kantor: menu disembunyikan di web, hak di database belum dicabut); pemilik toko + keuangan (hanya tokonya, termasuk yang khusus owner; aturan bank semua toko tetap kantor); AR (hanya Faktur & Pembayaran) | Uji coba toko **Pamulang** (mulai 12 Des 2026; toko lain belum dihitung). **Neraca** per tanggal (susunan seperti Neraca Standar Accurate, cek seimbang), **Laba Rugi** bertingkat (penjualan di jurnal dicocokkan dengan omzet menu Penjualan), **Jurnal** (otomatis + manual), **Buku Besar** per akun dengan saldo berjalan, semua bisa diunduh Excel. Jurnal otomatis dihitung langsung dari data Trizone, tidak disimpan: penjualan harian per metode (Tunai → Kas Besar, QRIS → QRIS, Transfer → Bank BTN / BCA sesuai pengaturan; nota BTL- mengurangi), deposit pesanan (masuk → Uang Muka Pelanggan; dipakai saat diambil, dikembalikan, atau hangus → Pendapatan Lain). Deposit dicatat pada tanggal pesanan dibuat. **Jurnal manual** (biaya dsb., debit = kredit) oleh owner & admin; **batal jurnal**, **saldo awal** (selisih otomatis ke Ekuitas Saldo Awal), dan pengaturan hanya owner. Jurnal tidak dihapus: dibatalkan dengan alasan. Riwayat stok toko yang keuangannya aktif disimpan permanen (tidak dibersihkan setelah 7 hari). **Bank**: upload mutasi BCA (Excel) dan e-statement BTN (PDF, dibaca di browser dengan pdf.js); saldo tiap baris diperiksa di browser dan di database, transaksi yang sudah pernah diupload dilewati, nomor rekening dikunci setelah upload pertama. Akun lawan otomatis lewat aturan kata kunci (berlaku semua toko; akun yang dipilih sendiri tidak diubah aturan); uang masuk tanpa aturan di rekening penerima Transfer = transfer pembeli yang sudah dicatat kasir (tidak dijurnal dua kali); potongan MDR BCA ke Biaya Bank; yang belum diberi akun sementara ke 1199. Jurnal bank per hari per akun lawan (BCA-/BTN-YYYYMMDD). Rekonsiliasi: saldo rekening koran vs saldo buku beserta penyebab selisih. Batal upload & nomor rekening hanya owner. **Faktur & Pembayaran** (juga peran **AR**, yang hanya melihat tab ini): upload export Accurate **Rincian Faktur Penjualan** (Accurate pemasok, toko dari nama pelanggan yang dipetakan di halaman Toko; toko lain & pelanggan belum dipetakan dilewati) atau **Rincian Faktur Pembelian** (semua untuk toko yang dipilih), dibaca di browser; faktur yang sudah ada dilewati, yang berubah di Accurate dilaporkan (tidak ditimpa). Faktur dijurnal Persediaan + PPN Masukan / Utang Usaha. Pembayaran ke pemasok dari Kas Besar, Bank BCA / BTN, dibayar kantor pusat, atau langsung dari baris transfer keluar di mutasi bank berakun Utang Usaha (tidak dijurnal dua kali); dibagi ke faktur (isi otomatis terlama dulu, atau centang **Lunas** per nota = dibayar penuh), sisa yang belum dibagi = uang muka (hutang bersih minus). **Pembulatan**: sisa nota paling banyak Rp 1.000 yang tidak ditransfer bisa dibulatkan (centang "bulatkan sisa" saat membagi, atau tombol **Bulatkan sisa** di rincian faktur) → dicatat sebagai pembayaran dari akun **4203 Pembulatan** (Pendapatan Lain; jurnal Utang Usaha / Pembulatan) sehingga nota lunas; hanya untuk nota yang sudah dibayar sebagian, dan batal pembagiannya = pembulatan ikut batal. Ringkasan per pemasok dengan umur hutang, pencocokan saldo buku Utang Usaha dan saldo awal (owner & admin). Batal pembagian: AR boleh; batal pembayaran & faktur hanya owner & admin, dengan alasan. Faktur & pembayaran sebelum tanggal mulai tidak dijurnal (masuk lewat saldo awal). **Persediaan**: nilai stok = stok Trizone × harga pokok per Biji. Harga pokok = rata-rata tertimbang per bulan dari faktur pembelian yang barangnya sudah diterima toko (harga per Coly ÷ isi, diskon & biaya dibagi rata, PPN tidak ikut); barang tanpa faktur memakai harga beli di Master Barang (ditandai "Pricelist kantor"), yang tanpa harga dinilai 0 dan ditandai. Display, Gudang Utama, Gudang Shopee → Persediaan Barang Dagang; Gudang BS → Persediaan Rusak. Faktur yang surat jalannya (No. Pengiriman ↔ Penerimaan Barang) belum diterima → Persediaan Dalam Perjalanan; barang diterima tanpa faktur → Hutang Pembelian Belum Ditagih. Surat jalan yang salah ketik bisa dipilih manual (owner & admin). HPP per bulan = persediaan awal + pembelian − persediaan akhir; selisih opname (dihitung × harga pokok) ditampilkan terpisah. Saldo awal persediaan dibandingkan dengan hitungan stok sehari sebelum mulai. Jurnal HPP otomatis (rujukan HPP-YYYYMM; bulan berjalan sementara) **baru masuk neraca & laba rugi setelah dinyalakan owner** di tab Persediaan. Retur pembelian (nota kredit pemasok) belum dihitung. **Aset Tetap**: daftar aset per toko (Inventaris Toko, Renovasi Toko, Kendaraan) dengan penyusutan garis lurus per bulan = (harga perolehan − nilai sisa) ÷ umur dalam bulan, mulai bulan perolehan, bulan terakhir mengambil sisa pembagian. Jurnal otomatis tiap akhir bulan sejak pembukuan mulai (SST-YYYYMM: Penyusutan / Akumulasi Penyusutan); bulan berjalan baru masuk di akhir bulan. Pembelian hanya dijurnal bila "dibayar dari" Kas Besar / kantor pusat (AT-nnnnn); yang sudah tercatat lewat mutasi bank, jurnal manual, atau saldo awal tidak dijurnal lagi. Aset yang dibeli sebelum pembukuan mulai: harga perolehan & akumulasi sampai sebelum mulai diisi di saldo awal; tab ini membandingkan daftar aset dengan saldo buku. **Lepas / jual aset** (ATL-nnnnn: nilai buku ke 6113 Rugi Pelepasan Aset; uang penjualan dicatat lewat jurnal manual), batal pelepasan & **batal aset** hanya owner, dengan alasan. Jadwal per bulan & Excel |
| Surat Jalan & Retur → tab Surat jalan | kantor | Upload Excel Accurate di browser, unduh file import penerimaan Trizone per toko, simpan, status pencocokan |
| Surat Jalan & Retur → tab Retur dari toko & Pencocokan retur Accurate | kantor | Retur toko ke supplier (Trizone: menu **Retur Barang**; dulu mutasi Gudang BS → Supplier) dan pencocokannya dengan **Rincian Retur Penjualan** Accurate (upload Excel): per toko & barang, kumulatif sejak tanggal mulai — Cocok / Belum diinput Accurate / Lebih di Accurate / Barang tidak dikenal / Pelanggan belum dipetakan; status tiap dokumen retur toko (alokasi FIFO); unduh Excel. Kuantitas Accurate dalam Biji |
| Pembelian | kantor | Usulan beli semua barang dalam satu daftar (lead time, periode order, stok pengaman diatur owner; dibulatkan ke isi 1 Coly) → usulan PO dengan alasan per baris → owner ubah qty & setujui → tandai dikirim → terima barang (stok gudang & harga beli diperbarui) |
| Toko | kantor | Koneksi tiap toko, buat / ganti kunci toko (owner), pemetaan pelanggan Accurate |
| Asisten AI | semua | Tanya jawab data dengan Claude; percakapan tersimpan per pengguna. Gudang & admin kantor: tanpa data penjualan (alat omzet, produk terlaris, tren, ABC tidak diberikan di Edge Function) |
| Pengguna | owner | Tambah pengguna (email, nama, peran, kata sandi sementara — ditampilkan sekali), ubah peran / nonaktifkan, reset kata sandi, **hapus** (hanya pengguna yang belum punya riwayat seperti menyetujui SO / membuat PO / mengimpor surat jalan; yang sudah punya riwayat dinonaktifkan saja). Pengguna nonaktif disembunyikan kecuali "Tampilkan nonaktif" dicentang. Login pertama & setelah reset wajib membuat kata sandi sendiri; semua pengguna bisa **Kata sandi** (ganti) di menu samping. Peran: owner, admin kantor, gudang, purchasing, pemilik toko (hanya tokonya), pemilik toko + keuangan (seperti pemilik toko, ditambah menu Keuangan tokonya dan boleh mengisi / mengubahnya), staf toko (hanya tokonya; menu Stok & Barang dan Laporan Mutasi Item / Kartu Stok / Penerimaan / Retur, tanpa penjualan & uang — dijaga juga di database), AR (hanya Keuangan → Faktur & Pembayaran, ditambah Stok Shopee), **shopee** (admin Shopee, tanpa toko: hanya menu Stok → Cari stok semua toko dan Stok Shopee, boleh menarik data terbaru semua toko; tanpa penjualan, uang, harga beli, dokumen stok, dan tidak bisa mengubah apa pun — dijaga juga di database). Akun toko (pemilik toko, pemilik toko + keuangan, staf toko) punya toko utama dan boleh beberapa **toko lain** (dicentang di form pengguna; tabel `pengguna_toko`) |

Hak akses dijaga di database (Row Level Security), bukan hanya di menu: pemilik toko hanya melihat
data tokonya, juga saat bertanya ke asisten AI.

**Batal nota.** Nota asli di toko tidak pernah dihapus. Pembatalan (disetujui di toko dengan PIN)
menjadi nota baru `BTL-YYYYMMDD-NNNN` berisi barang minus, dan rinciannya — nota asal, alasan, yang
meminta, yang menyetujui — dikirim bersama data shift ke tabel `pembatalan_nota`. Omzet di mother
base sudah bersih; nota `BTL-` tidak dihitung sebagai transaksi dan tampil sebagai **Pembatalan**
(Penjualan → tab Pembatalan, kolom Pembatalan di Ringkasan / Per kasir / Per hari).

## Asisten AI

- Model: Claude Opus 5.5 (`claude-opus-5-5`), effort `medium`, fallback server-side aktif
  (`fallbacks: "default"`) supaya permintaan yang ditolak filter keamanan dialihkan otomatis.
- Claude hanya memakai alat yang memanggil fungsi laporan di database dengan token pengguna yang login.
  Angka selalu dari database; Claude menjelaskan dan menyarankan.
- Semua alat hanya membaca; asisten tidak mengubah data.
- Biaya mengikuti pemakaian API Anthropic (per token). Setiap pertanyaan biasanya 2–3 panggilan
  ke Claude (memanggil alat, lalu menjawab).

## Pasang

### 1. Supabase

1. Buat project di supabase.com.
2. SQL Editor: jalankan berurutan `migrations/20261116000001_mother_base.sql`,
   `migrations/20261116000002_aplikasi.sql`, `migrations/20261116000003_import_barang.sql`,
   `migrations/20261119000004_satuan_masuk.sql`, `migrations/20261119000005_tanpa_principal.sql`,
   `migrations/20261119000006_pembatalan_nota.sql`, `migrations/20261120000007_filter_stok.sql`, `migrations/20261120000008_pesanan_toko.sql`, `migrations/20261120000009_minta_update.sql`, `migrations/20261122000010_opname_kantor.sql`, `migrations/20261123000011_riwayat_stok.sql`, `migrations/20261123000012_dokumen_batal.sql`, `migrations/20261123000013_kata_sandi.sql`, `migrations/20261123000014_laporan_mutasi.sql`, `migrations/20261123000015_mutasi_penjualan.sql`, `migrations/20261124000016_retur_barang.sql`, `migrations/20261124000017_penjualan_toko_item.sql`, `migrations/20261124000018_stok_penjualan_toko_item.sql`, `migrations/20261124000019_omzet_kategori_harian.sql`, `migrations/20261124000020_omzet_kategori_toko.sql`, `migrations/20261127000021_retur_dikirim.sql`, `migrations/20261130000022_hapus_pengguna.sql`, `migrations/20261202000023_laporan_penerimaan.sql`, `migrations/20261203000024_peran_staf_toko.sql`, `migrations/20261203000025_staf_toko_laporan_retur.sql`, `migrations/20261203000026_batal_opname_diterapkan.sql`, `migrations/20261210000027_harga_kategori_toko.sql`, `migrations/20261210000028_keuangan.sql`, `migrations/20261211000029_keuangan_bank.sql`, `migrations/20261211000030_peran_ar.sql`, `migrations/20261211000031_keuangan_faktur.sql`, `migrations/20261211000032_keuangan_persediaan.sql`, `migrations/20261212000033_nota_kartu_stok.sql`, `migrations/20261213000034_penerimaan_dicatat.sql`, `migrations/20261213000035_peran_pemilik_keuangan.sql`, `migrations/20261213000036_toko_per_akun_keuangan.sql`, `migrations/20261215000037_opname_waktu_hitung.sql`, `migrations/20261221000038_keuangan_pembulatan.sql`, `migrations/20261221000039_keuangan_aset_tetap.sql`, `migrations/20261230000040_stok_shopee.sql`, `migrations/20261230000041_peran_shopee.sql`, `migrations/20261230000042_peran_shopee_akses.sql`, lalu `seed.sql`
   (atau `supabase link` + `supabase db push`, lalu `seed.sql`).
3. Markup harga jual ke toko (tidak disimpan di repo karena repo ini publik), mis. 6%:
   `insert into pengaturan values ('markup_jual_ke_toko', '0.06');`
   Nanti bisa diubah owner di Master Barang → Markup.
4. **Owner pertama:** Authentication → Users → Add user (email + kata sandi), lalu di SQL Editor:
   `select jadikan_owner('email@owner', 'Nama Owner');`
   Pengguna lain: menu **Pengguna → Tambah pengguna** di homebase (perlu Edge Function `pengguna`, lihat langkah 2).
5. Authentication → Providers → Email: matikan **Allow new users to sign up** supaya hanya akun
   yang dibuat owner yang bisa login.

### 2. Asisten AI (Edge Function)

Tanpa CLI: **Edge Functions → Deploy a new function → Via Editor**, nama `asisten`, isi
`index.ts` dan `asisten.mjs` dari `supabase/functions/asisten/`. Lalu **Edge Functions → Secrets**:
tambah `ANTHROPIC_API_KEY` (dari console.anthropic.com → API Keys).

Dengan CLI:

```bash
supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
```

```bash
supabase functions deploy asisten
supabase functions deploy pengguna   # Tambah pengguna & reset kata sandi (memakai service role otomatis)
```

Opsional: secret `ASISTEN_ALLOWED_ORIGIN=https://alamat-aplikasi-anda` untuk membatasi asal
permintaan.

### 3. Aplikasi web

1. Isi `web/config.js` dengan alamat project dan anon key (Project Settings → API).
2. Upload isi folder `web/` ke hosting statis, mis. Netlify, Cloudflare Pages, atau Vercel
   (tanpa perintah build; folder publikasi = `motherbase/web`). Bisa dibuka dari PC dan HP.
3. **Akses & privasi.** Alamat web boleh dibuka siapa saja; tanpa akun yang terdaftar yang terlihat hanya
   layar login. Semua data ada di Supabase dan dilindungi login + Row Level Security (kantor melihat semua
   toko, pemilik toko hanya tokonya). Isi `config.js` (alamat project & anon key) memang publik.
   - Matikan pendaftaran umum: Supabase → Authentication → Sign In / Providers → **Allow new users to sign up**
     = off. Akun baru dibuat owner di menu **Pengguna → Tambah pengguna** (email, nama, peran / toko, kata sandi
     sementara). Yang perlu diminta dari orangnya hanya email, nama lengkap, dan peran / tokonya; kata sandi
     sementara diberikan owner secara pribadi dan wajib diganti saat login pertama.
     Orang yang keluar: nonaktifkan di menu Pengguna.
   - `web/_headers` & `web/robots.txt`: tidak diindeks mesin pencari, tidak bisa disematkan di situs lain.
   - Netlify: **Visitor access → Team login** cukup untuk deploy non-production; production dibiarkan terbuka
     agar staf & pemilik toko (tanpa akun Netlify) bisa login.
   - Bila layar login pun ingin disembunyikan: Netlify Password protection (paket berbayar) atau Cloudflare
     Access di depan domain sendiri.

### 4. Toko

1. Di aplikasi: **Toko → Buat kunci** untuk tiap toko (owner). Kunci hanya tampil sekali.
2. Di Trizone PC Gudang: **Pengaturan → Mother Base**, isi alamat, anon key, kode toko, dan kunci,
   lalu **Tes Koneksi**.
3. Saat master barang kantor sudah rapi: **Master Barang → Isi dari toko**, rapikan harga & barcode,
   lalu centang **Kunci daftar barang** di Trizone.

### 5. Alert harian (opsional)

`apps-script/Code.gs` mengirim email pukul 09.00 bila ada toko yang belum menutup shift kemarin.
Tempel di script.google.com, isi Script Properties `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`,
`EMAIL_ALERT`, lalu jalankan `setup()` sekali.

## Mencoba di komputer sendiri

Butuh Node.js dan PostgreSQL 15+ lokal. Dari folder repo:

```bash
npm install
```

```bash
cd motherbase && npm install
```

```bash
MB_DATABASE_URL=postgresql://postgres@localhost/mb_dev npm run dev
```

Perintah terakhir membuat ulang database `mb_dev` berisi data contoh (3 toko, 5 minggu penjualan)
lalu membuka server di http://127.0.0.1:54321 dengan akun `owner@contoh.local` / `owner123`,
`admin@contoh.local` / `admin123`, dan `tropodo@contoh.local` / `toko123`. Asisten AI memakai
Claude tiruan; isi `ANTHROPIC_API_KEY` sebelum `npm run dev` untuk Claude sungguhan.

Server dev meniru bagian Supabase yang dipakai (REST, RPC, login, Edge Function) di atas
PostgreSQL, dengan peran dan Row Level Security yang sama. Jangan dipakai di internet.

## Import master barang dari Excel

Di aplikasi: **Master Barang → Import Excel…**. Cara termudah: **Unduh master saat ini**, ubah di Excel,
lalu pilih file itu lagi.

- **Format:** sama dengan template import barang Trizone (`Barcode`, `SKU`, `Nama_Barang`, `Merk`,
  `Kategori`, `Harga_Jual`, `Satuan_Masuk` (Coly / Biji), `Rasio_Isi_Dus` = isi 1 Coly), ditambah kolom
  kantor `Harga_Beli` (per Biji, dicatat sebagai pricelist) dan `Aktif` (Ya/Tidak). Kolom lain diabaikan.
  File "data item" program lama (`Kode Item`, `Nama Item`, `Jenis`, `Harga Jual`) juga diterima.
- **Membaca kolom:** nama kolom tidak peka huruf besar/kecil, spasi, atau garis bawah, dan baris judul
  di atas tabel dilewati.
- **Sel kosong tidak mengubah data lama.** Barang yang tidak ada di file tidak dihapus.
- **Pratinjau dulu:** jumlah barang baru, diubah, dan sama, rincian perubahan per barang, serta
  kesalahan per baris (SKU ganda, barcode dipakai barang lain, angka salah, barang baru tanpa nama).
  Simpan hanya bisa bila tidak ada kesalahan, dan semua baris tersimpan bersama atau tidak sama sekali.
- **Ke toko:** hanya barang yang benar-benar berubah yang diambil toko dengan daftar barang terkunci.

## Surat jalan dari Accurate

Di aplikasi: **Surat Jalan → Upload dari Accurate**. Dari baris perintah:

```bash
node motherbase/accurate/accurate-do.js "Rincian Pengiriman Pesanan.xlsx" --out hasil
```

Satuan: `Pcs`/`Biji` = 1 Biji. Satuan kemasan (`Coly`, `Dus`) ditulis `Dus` di file import Trizone
dan dikali **isi per satuan masuk** barang itu. Isi di Trizone & master harus sama dengan isi satu
Coly di Accurate. "X Special" di Accurate dipetakan ke toko yang sama dengan "X".

## Protokol dengan Trizone

Trizone memanggil RPC dengan anon key + kode toko + kunci toko. Kunci disimpan sebagai sha256 di
`toko_kunci` (tidak terbaca lewat API).

| RPC | Arah | Isi |
|---|---|---|
| `terima_data(p)` | toko → kantor | `{protokol: 1, kode_toko, kunci, app_version, dikirim_at, shifts: [{shift, sales}], dokumen: {receptions, transfers, opnames}, snapshot}`. Satu panggilan = satu transaksi; balasan berisi `shift_diterima`. Kiriman ulang aman. |
| `ambil_master(p)` | kantor → toko | `{kode_toko, kunci, sejak}` → barang yang berubah sejak `sejak` |

## Uji

```bash
cd motherbase && node test/asisten.test.js
node test/pengguna.test.js
```

Dengan PostgreSQL lokal (database yang disebut dibuat ulang):

```bash
MB_PSQL="psql -h localhost -U postgres" node motherbase/test/uji.js
```

```bash
MB_DATABASE_URL=postgresql://postgres@localhost/mb_web_uji node motherbase/test/web.test.js
```

`uji.js` menjalankan toko Trizone sungguhan yang mengirim lewat `src/motherbase.js`;
`web.test.js` memakai aplikasi web di Chromium (Playwright) seperti pengguna.
