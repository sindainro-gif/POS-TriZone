-- =====================================================================
-- Mother Base Trizone — peran baru: ar (AR, pencatat pembayaran pemasok)
-- AR hanya membuka Keuangan → Faktur & Pembayaran: melihat faktur, mencatat pembayaran ke pemasok, dan membaginya ke
-- faktur. Aturannya di migrasi 31 (nilai enum baru tidak bisa dipakai di transaksi yang sama dengan penambahannya).
-- =====================================================================

alter type peran_pengguna add value if not exists 'ar';
