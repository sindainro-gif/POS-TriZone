-- =====================================================================
-- Mother Base Trizone — peran baru: staf_toko
-- Staf toko: per toko, hanya laporan barang (stok, mutasi, penerimaan, retur) tanpa uang. Aturannya di migrasi 25
-- (nilai enum baru tidak bisa dipakai di transaksi yang sama dengan penambahannya).
-- =====================================================================

alter type peran_pengguna add value if not exists 'staf_toko';
