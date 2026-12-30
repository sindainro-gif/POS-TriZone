-- =====================================================================
-- Mother Base Trizone — hak akses peran shopee (admin Shopee)
--
-- Peran shopee hanya untuk mengecek stok: menu Stok (tab Cari stok) dan Stok Shopee. Tanpa toko (melihat semua toko),
-- tanpa penjualan, uang, harga beli, dokumen mutasi / penerimaan / opname, dan tanpa mengubah apa pun.
--   * Boleh membaca stok_toko dan produk_toko semua toko (dipakai laporan_stok_produk & pilihan_filter_stok).
--   * status_koneksi_toko menampilkan semua toko (nama toko & jam kiriman terakhir).
--   * Boleh meminta toko mengirim data terbaru (minta_update_toko), supaya stok yang dicek tidak basi.
-- Tabel lain tetap tertutup: mb.boleh_lihat_toko dan mb.toko_toko_saya tidak diubah.
-- status_koneksi_toko disalin persis dari migrasi 17 dan minta_update_toko dari migrasi 36, lalu ditambah peran ini.
-- =====================================================================

create or replace function mb.is_cek_stok() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(mb.peran_saya()::text = 'shopee', false)
$$;
revoke all on function mb.is_cek_stok() from public, anon;
grant execute on function mb.is_cek_stok() to authenticated, service_role;

drop policy if exists cek_stok_baca on stok_toko;
create policy cek_stok_baca on stok_toko for select to authenticated using ((select mb.is_cek_stok()));
drop policy if exists cek_stok_baca on produk_toko;
create policy cek_stok_baca on produk_toko for select to authenticated using ((select mb.is_cek_stok()));

create or replace function public.status_koneksi_toko()
returns table(kode char(3), nama text, kota text, aktif boolean, batas_hari_sj int, punya_kunci boolean,
              kunci_dibuat_at timestamptz, versi_trizone text, kiriman_terakhir_at timestamptz,
              snapshot_terakhir_at timestamptz, shift_terakhir_at timestamptz,
              minta_update_at timestamptz, minta_update_oleh text, urutan int)
language sql stable security definer set search_path = public, mb as $$
  select t.kode, t.nama, t.kota, t.aktif, t.batas_hari_sj, k.kode_toko is not null, k.dibuat_at,
         s.versi_trizone, s.kiriman_terakhir_at, s.snapshot_terakhir_at, s.shift_terakhir_at,
         case when s.kiriman_terakhir_at is null or s.minta_update_at > s.kiriman_terakhir_at then s.minta_update_at end,
         case when s.kiriman_terakhir_at is null or s.minta_update_at > s.kiriman_terakhir_at then s.minta_update_oleh end,
         t.urutan
  from toko t
  left join toko_kunci k on k.kode_toko = t.kode
  left join toko_status s on s.kode_toko = t.kode
  where mb.boleh_lihat_toko(t.kode) or mb.is_cek_stok()
  order by t.urutan nulls last, t.kode
$$;
revoke all on function public.status_koneksi_toko() from public, anon;
grant execute on function public.status_koneksi_toko() to authenticated, service_role;

-- Minta toko mengirim data sekarang. Kantor & peran shopee: semua toko (p_kode_toko null) atau satu toko.
-- Akun toko: tokonya sendiri (null = semua tokonya). Mengembalikan jumlah toko yang diminta.
create or replace function public.minta_update_toko(p_kode_toko char(3) default null) returns int
language plpgsql security definer set search_path = public, mb as $$
declare
  v_nama   text := (select nama from pengguna where id = auth.uid() and aktif);
  v_kantor boolean := mb.is_kantor() or mb.is_cek_stok();
  v_toko   char(3)[] := mb.toko_toko_saya();
  v_n      int;
begin
  if v_nama is null then raise exception 'Akses ditolak.'; end if;
  if not v_kantor and (cardinality(v_toko) = 0 or (p_kode_toko is not null and not p_kode_toko = any(v_toko))) then
    raise exception 'Akses ditolak: hanya untuk toko Anda sendiri.';
  end if;
  insert into toko_status as s (kode_toko, minta_update_at, minta_update_oleh)
  select t.kode, now(), v_nama from toko t
  where t.aktif and (p_kode_toko is null or t.kode = p_kode_toko) and (v_kantor or t.kode = any(v_toko))
  on conflict (kode_toko) do update set minta_update_at = excluded.minta_update_at, minta_update_oleh = excluded.minta_update_oleh;
  get diagnostics v_n = row_count;
  if p_kode_toko is not null and v_n = 0 then raise exception 'Toko % tidak ditemukan atau tidak aktif.', p_kode_toko; end if;
  return v_n;
end $$;
revoke all on function public.minta_update_toko(char) from public, anon;
grant execute on function public.minta_update_toko(char) to authenticated, service_role;

notify pgrst, 'reload schema';
