-- =====================================================================
-- Mother Base Trizone — peran baru: pemilik_keuangan (pemilik toko + Keuangan)
-- Seperti pemilik toko (semua data tokonya, termasuk penjualan & uang), ditambah menu Keuangan untuk tokonya sendiri
-- dan boleh mengisi / mengubahnya (saldo awal, jurnal, bank, faktur, persediaan). Aturannya di migrasi 36 (nilai enum
-- baru tidak bisa dipakai di transaksi yang sama dengan penambahannya).
-- =====================================================================

alter type peran_pengguna add value if not exists 'pemilik_keuangan';
