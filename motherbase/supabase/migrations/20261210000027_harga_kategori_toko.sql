-- Harga jual per toko untuk satu kategori: semua barang kategori itu di toko tersebut memakai satu harga
-- (mis. HOUSEWARE di beberapa cabang berbeda dari harga master). Toko tanpa aturan memakai harga master
-- (produk.harga_jual_konsumen). Harga sampai ke toko lewat ambil_master (Trizone mengambil setiap buka shift).
--
-- harga null = kembali ke harga master. Baris tidak dihapus, supaya toko yang sudah sinkron tetap menerima
-- perubahan (barang dikirim ulang bila diubah_at aturan lebih baru dari pengambilan terakhir toko).
-- Isi aturan diatur dari web kantor (Master Barang → Harga per toko), bukan dari migrasi.
--
-- Urutan pasang aman: Trizone tidak berubah (unit_price tetap dari ambil_master); web lama tidak memakai tabel ini.

create table if not exists public.harga_kategori_toko (
  kode_toko        char(3) not null references toko(kode) on delete cascade,
  kategori         text not null check (kategori = upper(btrim(kategori)) and kategori <> ''),
  harga            numeric(14,2) check (harga is null or (harga >= 0 and harga = round(harga))),
  diubah_at        timestamptz not null default now(),
  diubah_oleh      uuid,
  diubah_oleh_nama text,
  primary key (kode_toko, kategori)
);

alter table public.harga_kategori_toko enable row level security;
drop policy if exists kantor_baca on public.harga_kategori_toko;
create policy kantor_baca on public.harga_kategori_toko for select to authenticated using ((select mb.is_kantor()));
-- Ditulis hanya lewat atur_harga_kategori_toko.

-- p = [{ kode_toko, kategori, harga }] (harga kosong / null = pakai harga master). Hanya owner & admin kantor.
-- Hasil: jumlah aturan yang benar-benar berubah.
create or replace function public.atur_harga_kategori_toko(p jsonb) returns int
language plpgsql security definer set search_path = public, mb as $$
declare
  v_peran peran_pengguna := mb.peran_saya();
  v_nama  text := (select nama from pengguna where id = auth.uid() and aktif);
  x       jsonb;
  v_kode  char(3);
  v_kat   text;
  v_harga numeric;
  v_n     int := 0;
  v_baris int;
begin
  if v_peran is null or v_peran not in ('owner', 'admin_kantor') then
    raise exception 'Akses ditolak: hanya owner dan admin kantor yang boleh mengubah harga per toko.';
  end if;
  if jsonb_typeof(p) <> 'array' then raise exception 'Data harga tidak terbaca.'; end if;
  for x in select * from jsonb_array_elements(p) loop
    v_kode := upper(btrim(coalesce(x->>'kode_toko', '')));
    v_kat  := upper(btrim(coalesce(x->>'kategori', '')));
    if not exists (select 1 from toko where kode = v_kode) then raise exception 'Toko % tidak ditemukan.', v_kode; end if;
    if v_kat = '' then raise exception 'Kategori wajib diisi.'; end if;
    begin
      v_harga := nullif(btrim(coalesce(x->>'harga', '')), '')::numeric;
    exception when others then
      raise exception 'Harga % untuk toko % tidak terbaca.', x->>'harga', v_kode;
    end;
    if v_harga is not null and (v_harga < 0 or v_harga <> round(v_harga)) then
      raise exception 'Harga untuk toko % harus bilangan bulat dan tidak minus.', v_kode;
    end if;
    insert into harga_kategori_toko as h (kode_toko, kategori, harga, diubah_at, diubah_oleh, diubah_oleh_nama)
    values (v_kode, v_kat, v_harga, now(), auth.uid(), v_nama)
    on conflict (kode_toko, kategori) do update
      set harga = excluded.harga, diubah_at = now(), diubah_oleh = excluded.diubah_oleh, diubah_oleh_nama = excluded.diubah_oleh_nama
      where h.harga is distinct from excluded.harga;
    get diagnostics v_baris = row_count;
    v_n := v_n + v_baris;
  end loop;
  return v_n;
end $$;

-- Master barang & harga jual untuk Trizone (daftar barang terkunci di toko).
-- p = { kode_toko, kunci, sejak (opsional, ISO) } → { server_at, produk: [...] }
-- Harga per toko (harga_kategori_toko) menggantikan harga master untuk kategori itu di toko ini; barang ikut
-- dikirim ulang bila aturannya berubah setelah `sejak`.
create or replace function public.ambil_master(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, mb as $$
declare
  v_kode  char(3);
  v_sejak timestamptz := nullif(p->>'sejak','')::timestamptz;
begin
  v_kode := mb.cek_kunci(p->>'kode_toko', p->>'kunci');
  return jsonb_build_object(
    'kode_toko', v_kode,
    'server_at', now(),
    'produk', coalesce((
      select jsonb_agg(jsonb_build_object(
        'sku', m.sku, 'barcode', m.barcode, 'name', m.nama, 'brand', m.merk, 'category', m.kategori,
        'unit_price', coalesce(h.harga, m.harga_jual_konsumen), 'pack_unit', m.satuan_masuk, 'pack_ratio', m.rasio_isi,
        'aktif', m.aktif, 'diubah_at', greatest(m.diubah_at, h.diubah_at)) order by m.sku)
      from produk m
      left join harga_kategori_toko h on h.kode_toko = v_kode and h.kategori = upper(btrim(m.kategori))
      where m.barcode is not null and m.harga_jual_konsumen is not null
        and (v_sejak is null or m.diubah_at > v_sejak or h.diubah_at > v_sejak)), '[]'::jsonb));
end $$;

revoke all on function public.atur_harga_kategori_toko(jsonb) from public, anon;
grant execute on function public.atur_harga_kategori_toko(jsonb) to authenticated, service_role;
revoke all on function public.ambil_master(jsonb) from public, authenticated;
grant execute on function public.ambil_master(jsonb) to anon, service_role;
