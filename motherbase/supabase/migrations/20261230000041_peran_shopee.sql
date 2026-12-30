-- =====================================================================
-- Mother Base Trizone — peran baru: shopee (admin Shopee, pengecek stok)
-- Hanya membuka Stok (cari stok semua toko) dan Stok Shopee. Aturannya di migrasi 42 (nilai enum baru tidak bisa
-- dipakai di transaksi yang sama dengan penambahannya).
-- =====================================================================

alter type peran_pengguna add value if not exists 'shopee';
