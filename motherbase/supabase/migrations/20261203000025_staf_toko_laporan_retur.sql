-- =====================================================================
-- Mother Base Trizone — Staf toko (laporan barang tanpa uang) & Laporan Retur Barang
--
-- Staf toko (peran staf_toko, satu toko):
--   * Boleh: stok, mutasi, penerimaan, opname tokonya (RLS toko_saya seperti pemilik toko), laporan Mutasi Item,
--     Penerimaan Barang, Retur Barang, Stok lambat.
--   * Tidak boleh: penjualan / shift / transaksi darurat / pembatalan nota / pesanan (berisi uang): RLS tabel itu
--     sekarang memakai mb.toko_uang_saya() = toko hanya untuk pemilik toko.
--   * laporan_mutasi_item & laporan_stok_lambat membaca penjualan, jadi dijadikan security definer dengan cek akses
--     toko sendiri. Untuk staf toko, Mutasi Item tidak memisahkan Penjualan: jumlahnya digabung ke Barang Keluar.
--
-- laporan_retur(dari, sampai, toko, status, kategori): retur barang toko ke supplier (mutasi ke 'supplier', dokumen
-- RB-… dari menu Retur Barang Trizone 1.23.16) per baris barang. Supplier & nomor tag karung dikirim Trizone di
-- kolom alasan ("Supplier: X · Tag karung: Y · alasan") dan dipisah di sini.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Pengguna: kode toko wajib untuk pemilik toko dan staf toko
-- ---------------------------------------------------------------------
alter table pengguna drop constraint if exists pengguna_check;
alter table pengguna add constraint pengguna_check check ((peran in ('pemilik_toko', 'staf_toko')) = (kode_toko is not null));

create or replace function public.atur_pengguna(p_email text, p_nama text, p_peran peran_pengguna,
                                                p_kode_toko char(3) default null, p_aktif boolean default true)
returns jsonb language plpgsql security definer set search_path = public, mb as $$
declare v uuid;
begin
  if mb.peran_saya() is distinct from 'owner' then raise exception 'Hanya owner yang boleh mengatur pengguna'; end if;
  select id into v from auth.users where lower(email) = lower(btrim(p_email));
  if v is null then
    raise exception 'Akun % belum ada. Buat dulu di Supabase: Authentication → Users → Add user.', p_email;
  end if;
  if v = auth.uid() and (p_peran <> 'owner' or not p_aktif) then
    raise exception 'Owner tidak bisa menurunkan atau menonaktifkan dirinya sendiri';
  end if;
  if (p_peran in ('pemilik_toko', 'staf_toko')) <> (p_kode_toko is not null) then
    raise exception 'Kode toko wajib diisi untuk pemilik toko dan staf toko, dan hanya untuk mereka';
  end if;
  insert into pengguna (id, nama, peran, kode_toko, aktif) values (v, btrim(p_nama), p_peran, p_kode_toko, p_aktif)
  on conflict (id) do update set nama = excluded.nama, peran = excluded.peran, kode_toko = excluded.kode_toko, aktif = excluded.aktif;
  return jsonb_build_object('id', v, 'email', p_email);
end $$;

-- ---------------------------------------------------------------------
-- Tabel berisi uang: hanya kantor & pemilik toko
-- ---------------------------------------------------------------------
create or replace function mb.toko_uang_saya() returns char(3)
language sql stable security definer set search_path = public as $$
  select kode_toko from pengguna where id = auth.uid() and aktif and peran = 'pemilik_toko'
$$;
grant execute on function mb.toko_uang_saya() to authenticated, service_role;

do $$
declare t text;
begin
  foreach t in array array['penjualan', 'shift', 'transaksi_darurat', 'pembatalan_nota', 'pesanan_toko', 'pesanan_toko_baris']
  loop
    execute format('drop policy if exists baca_per_toko on %I', t);
    execute format('create policy baca_per_toko on %I for select to authenticated using ((select mb.is_kantor()) or kode_toko = (select mb.toko_uang_saya()))', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Mutasi Item: security definer (membaca jumlah penjualan) dengan cek akses toko; staf toko tanpa kolom Penjualan
-- ---------------------------------------------------------------------
create or replace function public.laporan_mutasi_item(p_kode_toko char(3), p_dari date, p_sampai date, p_zona text default null)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  v_zona  text[];
  v_awal  timestamptz;
  v_akhir timestamptz;
  v_per   timestamptz;
  v_staf  boolean := mb.peran_saya() is not distinct from 'staf_toko';
begin
  if mb.peran_saya() is null or not mb.boleh_lihat_toko(p_kode_toko) then raise exception 'Akses ditolak.'; end if;
  if p_dari is null or p_sampai is null or p_sampai < p_dari then raise exception 'Periode tidak valid.'; end if;
  if p_zona is not null and not mb.is_zona_stok(p_zona) then raise exception 'Gudang "%" tidak dikenal.', p_zona; end if;
  v_zona  := case when p_zona is null then array['floor', 'warehouse', 'damaged', 'shopee'] else array[p_zona] end;
  v_awal  := p_dari::timestamp at time zone 'Asia/Jakarta';
  v_akhir := (p_sampai + 1)::timestamp at time zone 'Asia/Jakarta';
  select max(per_waktu) into v_per from stok_toko where kode_toko = p_kode_toko;

  return jsonb_build_object('kode_toko', p_kode_toko, 'stok_per', v_per, 'tanpa_penjualan', v_staf, 'baris', coalesce((
    with gerak as (
      select l.sku, l.waktu, sum(l.qty) as qty,
             l.sumber = 'PENJUALAN' or (l.sumber in ('MUTASI', 'BATAL_MUTASI') and exists (
               select 1 from mutasi_toko m where m.kode_toko = p_kode_toko and m.no_dok = l.referensi and m.ke = 'shopee_sold')) as jual
      from v_ledger_toko l
      where l.kode_toko = p_kode_toko and l.zona = any(v_zona)
      group by l.sumber, l.referensi, l.sku, l.waktu
      union all
      select b.sku, coalesce(o.dibuat_at, o.hitung_at), sum(b.selisih), false
      from stok_opname o join stok_opname_baris b on b.kode_toko = o.kode_toko and b.no_op = o.no_op
      where o.kode_toko = p_kode_toko and o.zona = any(v_zona)
      group by o.no_op, b.sku, coalesce(o.dibuat_at, o.hitung_at)
    ),
    per_sku as (
      select sku,
             coalesce(sum(qty) filter (where waktu >= v_akhir and waktu <= v_per), 0)                            as setelah,
             coalesce(sum(qty) filter (where waktu >= v_awal and waktu < v_akhir and not jual and qty > 0), 0)  as masuk,
             coalesce(-sum(qty) filter (where waktu >= v_awal and waktu < v_akhir and jual), 0)                  as penjualan,
             coalesce(-sum(qty) filter (where waktu >= v_awal and waktu < v_akhir and not jual and qty < 0), 0) as keluar
      from gerak where qty <> 0 group by sku
    ),
    stok as (
      select sku, case when 'floor' = any(v_zona) then display else 0 end
                + case when 'warehouse' = any(v_zona) then gudang else 0 end
                + case when 'damaged' = any(v_zona) then bs else 0 end
                + case when 'shopee' = any(v_zona) then shopee else 0 end as kini
      from stok_toko where kode_toko = p_kode_toko
    ),
    hasil as (
      select p.sku, coalesce(p.nama, m.nama) as nama,
             coalesce(s.kini, 0) - coalesce(g.setelah, 0) as akhir, coalesce(g.masuk, 0) as masuk,
             coalesce(g.penjualan, 0) as penjualan, coalesce(g.keluar, 0) as keluar
      from produk_toko p
      left join produk m on m.sku = p.sku
      left join stok s on s.sku = p.sku
      left join per_sku g on g.sku = p.sku
      where p.kode_toko = p_kode_toko
    )
    select jsonb_agg(case when v_staf
             then jsonb_build_object('kode', sku, 'nama', nama, 'satuan', 'Biji', 'awal', akhir - masuk + penjualan + keluar,
                                     'masuk', masuk, 'keluar', keluar + penjualan, 'akhir', akhir)
             else jsonb_build_object('kode', sku, 'nama', nama, 'satuan', 'Biji', 'awal', akhir - masuk + penjualan + keluar,
                                     'masuk', masuk, 'penjualan', penjualan, 'keluar', keluar, 'akhir', akhir) end order by sku)
    from hasil
    where akhir - masuk + penjualan + keluar <> 0 or masuk <> 0 or penjualan <> 0 or keluar <> 0 or akhir <> 0), '[]'::jsonb));
end $$;
revoke all on function public.laporan_mutasi_item(char, date, date, text) from public, anon;
grant execute on function public.laporan_mutasi_item(char, date, date, text) to authenticated, service_role;

-- Stok lambat: security definer (membaca tanggal penjualan terakhir) dengan cek akses toko
create or replace function public.laporan_stok_lambat(p_hari int default 30, p_kode_toko char(3) default null, p_batas int default 100)
returns table(kode_toko char(3), sku text, nama text, stok numeric, terakhir_terjual date)
language sql stable security definer set search_path = public, mb as $$
  select s.kode_toko, s.sku, pt.nama, s.display + s.gudang + s.shopee,
         (select max(tanggal) from penjualan p where p.kode_toko = s.kode_toko and p.sku = s.sku)
  from stok_toko s
  left join produk_toko pt on pt.kode_toko = s.kode_toko and pt.sku = s.sku
  where mb.boleh_lihat_toko(s.kode_toko)
    and (p_kode_toko is null or s.kode_toko = p_kode_toko)
    and s.display + s.gudang + s.shopee > 0
    and not exists (select 1 from penjualan p where p.kode_toko = s.kode_toko and p.sku = s.sku
                    and p.tanggal > current_date - greatest(coalesce(p_hari, 30), 1))
  order by s.display + s.gudang + s.shopee desc
  limit least(greatest(coalesce(p_batas, 100), 1), 1000)
$$;
revoke all on function public.laporan_stok_lambat(int, char, int) from public, anon;
grant execute on function public.laporan_stok_lambat(int, char, int) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- Laporan Retur Barang (toko → supplier)
-- ---------------------------------------------------------------------
create or replace function public.laporan_retur(p_dari date, p_sampai date, p_kode_toko char(3) default null,
                                                p_status text default 'sah', p_kategori text default null)
returns jsonb language plpgsql stable security invoker set search_path = public, mb as $$
declare
  v_kat    text := upper(nullif(btrim(p_kategori), ''));
  v_status text := coalesce(nullif(btrim(p_status), ''), 'sah');
begin
  if p_dari is null or p_sampai is null or p_sampai < p_dari then raise exception 'Periode tidak valid.'; end if;
  if v_status not in ('sah', 'batal', 'semua') then raise exception 'Status tidak dikenal.'; end if;

  return jsonb_build_object('baris', coalesce((
    select jsonb_agg(jsonb_build_object(
             'tanggal', mb.tgl_wib(m.waktu), 'waktu', m.waktu, 'kode_toko', m.kode_toko, 'no_dok', m.no_dok,
             'dari', m.dari, 'supplier', a.supplier, 'tag', a.tag, 'alasan', a.alasan, 'baris_ke', b.baris_ke,
             'sku', b.sku, 'nama', coalesce(p.nama, pt.nama), 'kategori', x.kat, 'qty', b.qty,
             'satuan_masuk', coalesce(p.satuan_masuk, pt.pack_unit), 'isi', coalesce(p.rasio_isi, pt.pack_ratio, 1),
             'dikirim_at', m.dikirim_at, 'dikirim_oleh', m.dikirim_oleh,
             'dibatalkan_at', m.dibatalkan_at, 'alasan_batal', m.alasan_batal)
           order by m.waktu, m.kode_toko, m.no_dok, b.baris_ke)
    from mutasi_toko m
    join mutasi_toko_baris b on b.kode_toko = m.kode_toko and b.no_dok = m.no_dok
    left join produk p on p.sku = b.sku
    left join produk_toko pt on pt.kode_toko = b.kode_toko and pt.sku = b.sku
    cross join lateral (select upper(coalesce(nullif(btrim(p.kategori), ''), nullif(btrim(pt.kategori), ''))) as kat) x
    cross join lateral (
      select nullif(btrim(substring(m.alasan from 'Supplier: ([^·]*)')), '') as supplier,
             nullif(btrim(substring(m.alasan from 'Tag karung: ([^·]*)')), '') as tag,
             nullif(btrim(regexp_replace(regexp_replace(coalesce(m.alasan, ''), 'Supplier: [^·]*(·\s*)?', ''),
                                         'Tag karung: [^·]*(·\s*)?', '')), '') as alasan
    ) a
    where m.ke = 'supplier'
      and mb.tgl_wib(m.waktu) between p_dari and p_sampai
      and (p_kode_toko is null or m.kode_toko = p_kode_toko)
      and (v_status = 'semua' or (v_status = 'batal') = (m.dibatalkan_at is not null))
      and (v_kat is null or x.kat = v_kat)
  ), '[]'::jsonb));
end $$;
revoke all on function public.laporan_retur(date, date, char, text, text) from public, anon;
grant execute on function public.laporan_retur(date, date, char, text, text) to authenticated, service_role;
