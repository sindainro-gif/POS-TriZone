-- =====================================================================
-- Mother Base Trizone — halaman Stok Shopee untuk semua pengguna
--
-- Stok Gudang Shopee tiap toko dipakai untuk mengecek stok yang dijual di Shopee, jadi harus bisa dilihat semua
-- pengguna homebase (owner, admin kantor, gudang, purchasing, pemilik toko, staf toko, AR), termasuk toko lain.
-- stok_toko sendiri tetap tertutup untuk toko lain (RLS); fungsi ini hanya membuka JUMLAH stok Gudang Shopee:
--   * tanpa harga, tanpa penjualan, tanpa stok lokasi lain;
--   * per toko disertai waktu stok itu dikirim toko (per_waktu), supaya terlihat data per kapan.
-- Web lama tidak memanggil fungsi ini; web baru butuh migrasi ini lebih dulu.
-- =====================================================================

create or replace function public.stok_shopee() returns jsonb
language plpgsql stable security definer set search_path = public, mb as $$
begin
  if mb.peran_saya() is null then raise exception 'Akses ditolak.'; end if;
  return jsonb_build_object(
    'toko', coalesce((
      select jsonb_agg(jsonb_build_object('kode', t.kode, 'nama', t.nama,
          'per_waktu', (select max(s.per_waktu) from stok_toko s where s.kode_toko = t.kode)) order by t.kode)
      from toko t where t.aktif), '[]'::jsonb),
    'baris', coalesce((
      select jsonb_agg(jsonb_build_object('kode_toko', s.kode_toko, 'sku', s.sku,
          'nama', coalesce(nullif(pt.nama, ''), p.nama, s.sku), 'merk', coalesce(nullif(pt.merk, ''), p.merk),
          'kategori', coalesce(nullif(pt.kategori, ''), p.kategori), 'barcode', coalesce(nullif(pt.barcode, ''), p.barcode),
          'shopee', s.shopee) order by s.sku, s.kode_toko)
      from stok_toko s join toko t on t.kode = s.kode_toko and t.aktif
      left join produk_toko pt on pt.kode_toko = s.kode_toko and pt.sku = s.sku
      left join produk p on p.sku = s.sku
      where s.shopee <> 0), '[]'::jsonb));
end $$;
revoke all on function public.stok_shopee() from public, anon;
grant execute on function public.stok_shopee() to authenticated, service_role;

notify pgrst, 'reload schema';
