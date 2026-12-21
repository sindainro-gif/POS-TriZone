-- =====================================================================
-- Mother Base Trizone — Keuangan: aset tetap & penyusutan
--
-- Daftar aset tetap per toko (inventaris, renovasi, kendaraan) dengan penyusutan garis lurus per bulan:
--   * Penyusutan per bulan = (harga perolehan − nilai sisa) ÷ umur (bulan), dibulatkan ke bawah 2 angka; bulan terakhir
--     mengambil sisanya sehingga jumlahnya tepat. Mulai bulan perolehan, satu bulan penuh, dicatat pada akhir bulan.
--   * Jurnal otomatis (dihitung saat laporan dibuka, tidak disimpan, sama seperti jurnal otomatis lain):
--       SST-YYYYMM  Penyusutan (6109) / Akumulasi Penyusutan (1509), per akhir bulan, sejak bulan tanggal mulai pembukuan.
--       AT-nnnnn    Perolehan: akun aset / Kas Besar atau RK Kantor Pusat, hanya bila "dibayar dari" diisi. Aset yang
--                   pembeliannya sudah tercatat (mutasi bank, jurnal manual, saldo awal) tidak dijurnal lagi.
--       ATL-nnnnn   Pelepasan: Akumulasi Penyusutan + Rugi Pelepasan Aset (6113, sebesar nilai buku) / akun aset.
--   * Aset yang dibeli sebelum tanggal mulai pembukuan: harga perolehan dan akumulasi penyusutan sampai bulan sebelum
--     mulai masuk lewat saldo awal (akun aset & 1509). Tab Aset Tetap membandingkan daftar ini dengan saldo buku.
--   * Aset tidak dihapus: dibatalkan dengan alasan (owner). Dilepas = berhenti disusutkan mulai bulan pelepasan.
-- mb.jurnal_baris_toko disalin persis dari migrasi 32, lalu ditambah tiga bagian jurnal aset tetap.
-- =====================================================================

insert into akun (kode, nama, kelompok, jenis, saldo_normal, urutan) values
  ('1503', 'Kendaraan',            'Aset Tidak Lancar', 'aset',  'D', 530),
  ('6113', 'Rugi Pelepasan Aset',  'Biaya Operasional', 'biaya', 'D', 5230)
on conflict (kode) do nothing;

create table aset_tetap (
  id                 bigint generated always as identity primary key,
  kode_toko          char(3) not null references keuangan_toko(kode_toko),
  nama               text not null,
  akun               text not null references akun(kode),
  tanggal_perolehan  date not null,
  harga              numeric(16,2) not null check (harga > 0),
  nilai_sisa         numeric(16,2) not null default 0 check (nilai_sisa >= 0),
  umur_bulan         int not null check (umur_bulan between 1 and 600),
  akun_bayar         text references akun(kode) check (akun_bayar in ('1101', '3101')),   -- kosong = pembelian sudah dicatat di tempat lain
  keterangan         text,
  tanggal_lepas      date,
  keterangan_lepas   text,
  dilepas_oleh       uuid references pengguna(id) on delete set null,
  dibuat_oleh        uuid references pengguna(id) on delete set null,
  dibuat_at          timestamptz not null default now(),
  dibatalkan_at      timestamptz,
  dibatalkan_oleh    uuid references pengguna(id) on delete set null,
  alasan_batal       text,
  check (nilai_sisa < harga),
  check (tanggal_lepas is null or tanggal_lepas >= tanggal_perolehan)
);
create index on aset_tetap (kode_toko);
alter table aset_tetap enable row level security;

-- Jadwal penyusutan semua aset aktif satu toko sampai p_sampai: satu baris per aset per akhir bulan.
-- Aset yang dilepas berhenti disusutkan mulai bulan pelepasannya.
create or replace function mb.aset_jadwal(p_kode char(3), p_sampai date)
returns table (aset_id bigint, bulan_ke int, tanggal date, nilai numeric)
language sql stable security definer set search_path = public, mb as $$
  select a.id, g.i + 1, m.akhir,
         case when g.i = a.umur_bulan - 1
              then (a.harga - a.nilai_sisa) - trunc((a.harga - a.nilai_sisa) / a.umur_bulan, 2) * (a.umur_bulan - 1)
              else trunc((a.harga - a.nilai_sisa) / a.umur_bulan, 2) end
  from aset_tetap a
  cross join lateral generate_series(0, a.umur_bulan - 1) g(i)
  cross join lateral (
    select (date_trunc('month', a.tanggal_perolehan::timestamp) + make_interval(months => g.i + 1) - interval '1 day')::date as akhir) m
  where a.kode_toko = p_kode and a.dibatalkan_at is null and m.akhir <= p_sampai
    and (a.tanggal_lepas is null or m.akhir < a.tanggal_lepas)
$$;
revoke all on function mb.aset_jadwal(char, date) from public, anon, authenticated;

-- Jurnal toko = jurnal dasar + jurnal persediaan (salinan migrasi 32) + jurnal aset tetap
create or replace function mb.jurnal_baris_toko(p_kode char(3), p_sampai date)
returns table (tanggal date, sumber text, rujukan text, keterangan text, jurnal_id bigint,
               akun text, debit numeric, kredit numeric)
language sql stable security definer set search_path = public, mb as $$
  select * from mb.jurnal_baris_dasar(p_kode, p_sampai)
  union all
  select p.tanggal, 'persediaan'::text,
         'HPP-' || case when akhir then to_char(p.tanggal, 'YYYYMM') else to_char(p.tanggal, 'YYYYMMDD') end,
         case p.akun when '5101' then 'Harga pokok penjualan' when '5102' then 'Selisih opname'
                     when '5103' then 'Selisih opname Gudang BS' else 'Nilai persediaan' end
           || case when akhir then ' ' || mb.nama_bulan(p.tanggal)
                   else ' sementara s.d. ' || to_char(p.tanggal, 'DD-MM-YYYY') end,
         null::bigint, p.akun, greatest(p.nilai, 0), greatest(-p.nilai, 0)
  from mb.persediaan_hitung(p_kode, p_sampai) p
  cross join lateral (select p.tanggal = (date_trunc('month', p.tanggal::timestamp) + interval '1 month - 1 day')::date as akhir) a
  where p.n > 0 and p.nilai <> 0
    and (select k.hpp_otomatis from keuangan_toko k where k.kode_toko = p_kode)
  union all
  -- Aset tetap: perolehan yang dibayar tunai / kantor pusat (yang sudah dicatat di tempat lain tidak dijurnal lagi)
  select a.tanggal_perolehan, 'aset'::text, 'AT-' || lpad(a.id::text, 5, '0'), left('Perolehan aset: ' || a.nama, 120),
         null::bigint, v.akun, v.d, v.kr
  from aset_tetap a join keuangan_toko k on k.kode_toko = a.kode_toko
  cross join lateral (values (a.akun, a.harga, 0::numeric), (a.akun_bayar, 0::numeric, a.harga)) v(akun, d, kr)
  where a.kode_toko = p_kode and a.dibatalkan_at is null and a.akun_bayar is not null
    and a.tanggal_perolehan between k.tanggal_mulai and p_sampai
  union all
  -- Aset tetap: penyusutan per akhir bulan, sejak bulan tanggal mulai pembukuan
  select s.tanggal, 'aset'::text, 'SST-' || to_char(s.tanggal, 'YYYYMM'), 'Penyusutan aset tetap ' || mb.nama_bulan(s.tanggal),
         null::bigint, v.akun, v.d, v.kr
  from (
    select j.tanggal, sum(j.nilai) as nilai from mb.aset_jadwal(p_kode, p_sampai) j
    where j.tanggal >= (select k.tanggal_mulai from keuangan_toko k where k.kode_toko = p_kode)
    group by j.tanggal
  ) s
  cross join lateral (values ('6109', s.nilai, 0::numeric), ('1509', 0::numeric, s.nilai)) v(akun, d, kr)
  where s.nilai <> 0
  union all
  -- Aset tetap: pelepasan. Akumulasi penyusutan dan harga perolehan dikeluarkan; nilai bukunya menjadi rugi pelepasan
  select a.tanggal_lepas, 'aset'::text, 'ATL-' || lpad(a.id::text, 5, '0'), left('Pelepasan aset: ' || a.nama, 120),
         null::bigint, v.akun, v.d, v.kr
  from aset_tetap a join keuangan_toko k on k.kode_toko = a.kode_toko
  cross join lateral (
    select coalesce(sum(j.nilai), 0) as akm from mb.aset_jadwal(p_kode, a.tanggal_lepas) j where j.aset_id = a.id) s
  cross join lateral (values ('1509', s.akm, 0::numeric), ('6113', a.harga - s.akm, 0::numeric), (a.akun, 0::numeric, a.harga)) v(akun, d, kr)
  where a.kode_toko = p_kode and a.dibatalkan_at is null
    and a.tanggal_lepas between k.tanggal_mulai and p_sampai and (v.d <> 0 or v.kr <> 0)
$$;
revoke all on function mb.jurnal_baris_toko(char, date) from public, anon, authenticated;

-- Daftar aset tetap per tanggal: penyusutan per bulan, akumulasi, dan pembanding saldo buku (akun aset tetap & 1509)
create or replace function public.keuangan_aset(p_kode_toko char(3), p_per date)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
begin
  if p_per is null then raise exception 'Tanggal wajib diisi.'; end if;
  return (
    with j as materialized (select * from mb.aset_jadwal(p_kode_toko, p_per)),
    s as (
      select j.aset_id, sum(j.nilai) as akumulasi, count(*)::int as bulan_jalan,
             coalesce(sum(j.nilai) filter (where j.tanggal < k.tanggal_mulai), 0) as sebelum_mulai
      from j group by j.aset_id),
    buku as (
      select coalesce(sum(b.debit - b.kredit) filter (where b.akun <> '1509'), 0) as harga,
             coalesce(sum(b.kredit - b.debit) filter (where b.akun = '1509'), 0) as akumulasi
      from mb.jurnal_baris_toko(p_kode_toko, p_per) b join akun a on a.kode = b.akun
      where a.kelompok = 'Aset Tidak Lancar')
    select jsonb_build_object(
      'kode_toko', p_kode_toko, 'per', p_per, 'tanggal_mulai', k.tanggal_mulai,
      'buku_harga', (select harga from buku), 'buku_akumulasi', (select akumulasi from buku),
      'aset', coalesce((select jsonb_agg(jsonb_build_object(
          'id', a.id, 'nama', a.nama, 'akun', a.akun, 'akun_nama', n.nama, 'tanggal_perolehan', a.tanggal_perolehan,
          'harga', a.harga, 'nilai_sisa', a.nilai_sisa, 'umur_bulan', a.umur_bulan, 'akun_bayar', a.akun_bayar,
          'keterangan', a.keterangan, 'tanggal_lepas', a.tanggal_lepas, 'keterangan_lepas', a.keterangan_lepas,
          'dibatalkan_at', a.dibatalkan_at, 'alasan_batal', a.alasan_batal,
          'dibuat_oleh', (select p.nama from pengguna p where p.id = a.dibuat_oleh), 'dibuat_at', a.dibuat_at,
          'per_bulan', trunc((a.harga - a.nilai_sisa) / a.umur_bulan, 2),
          'selesai', (date_trunc('month', a.tanggal_perolehan::timestamp) + make_interval(months => a.umur_bulan) - interval '1 day')::date,
          'akumulasi', coalesce(s.akumulasi, 0), 'bulan_jalan', coalesce(s.bulan_jalan, 0), 'sebelum_mulai', coalesce(s.sebelum_mulai, 0))
          order by a.dibatalkan_at is not null, a.tanggal_perolehan, a.id)
        from aset_tetap a join akun n on n.kode = a.akun left join s on s.aset_id = a.id
        where a.kode_toko = p_kode_toko), '[]'::jsonb))
  );
end $$;

-- Jadwal penyusutan satu aset (semua bulan), dengan tanda bulan yang dijurnal (sejak bulan tanggal mulai pembukuan)
create or replace function public.keuangan_aset_jadwal(p_aset_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  a aset_tetap;
  k keuangan_toko;
begin
  select * into a from aset_tetap where id = p_aset_id;
  if not found then raise exception 'Aset tidak ditemukan.'; end if;
  k := mb.cek_keuangan(a.kode_toko);
  return coalesce((
    select jsonb_agg(jsonb_build_object('bulan_ke', j.bulan_ke, 'tanggal', j.tanggal, 'nilai', j.nilai,
        'akumulasi', j.akm, 'nilai_buku', a.harga - j.akm, 'dijurnal', j.tanggal >= k.tanggal_mulai) order by j.bulan_ke)
    from (select x.*, sum(x.nilai) over (order by x.bulan_ke) as akm
          from mb.aset_jadwal(a.kode_toko, date '9999-12-31') x where x.aset_id = a.id) j), '[]'::jsonb);
end $$;

-- Tambah aset tetap (owner & admin kantor; pemilik toko + keuangan untuk tokonya)
create or replace function public.keuangan_aset_simpan(p_kode_toko char(3), p_data jsonb)
returns bigint language plpgsql security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
  v_nama text := btrim(coalesce(p_data->>'nama', ''));
  v_akun text := p_data->>'akun';
  v_tgl date := nullif(p_data->>'tanggal_perolehan', '')::date;
  v_harga numeric := nullif(p_data->>'harga', '')::numeric;
  v_sisa numeric := coalesce(nullif(p_data->>'nilai_sisa', '')::numeric, 0);
  v_umur numeric := nullif(p_data->>'umur_bulan', '')::numeric;
  v_bayar text := nullif(p_data->>'akun_bayar', '');
  v_id bigint;
begin
  if v_nama = '' then raise exception 'Nama aset wajib diisi.'; end if;
  if not exists (select 1 from akun where kode = v_akun and kelompok = 'Aset Tidak Lancar' and saldo_normal = 'D') then
    raise exception 'Pilih jenis aset (akun aset tetap).';
  end if;
  if v_tgl is null then raise exception 'Tanggal perolehan wajib diisi.'; end if;
  if v_tgl > mb.tgl_wib(now()) then raise exception 'Tanggal perolehan belum terjadi.'; end if;
  if v_harga is null or v_harga <= 0 then raise exception 'Harga perolehan wajib diisi.'; end if;
  if v_harga <> round(v_harga, 2) or v_sisa <> round(v_sisa, 2) then raise exception 'Nilai uang maksimal 2 angka di belakang koma.'; end if;
  if v_sisa < 0 or v_sisa >= v_harga then raise exception 'Nilai sisa harus lebih kecil dari harga perolehan.'; end if;
  if v_umur is null or v_umur <> trunc(v_umur) or v_umur < 1 or v_umur > 600 then
    raise exception 'Umur manfaat diisi dalam bulan, 1 sampai 600.';
  end if;
  if v_bayar is not null and v_bayar not in ('1101', '3101') then raise exception 'Pilihan pembayaran tidak dikenal.'; end if;
  if v_bayar is not null and v_tgl < k.tanggal_mulai then
    raise exception 'Aset ini dibeli sebelum tanggal mulai pembukuan (%). Pilih "sudah dicatat" dan masukkan nilainya lewat saldo awal.',
      to_char(k.tanggal_mulai, 'DD-MM-YYYY');
  end if;
  insert into aset_tetap (kode_toko, nama, akun, tanggal_perolehan, harga, nilai_sisa, umur_bulan, akun_bayar, keterangan, dibuat_oleh)
  values (p_kode_toko, v_nama, v_akun, v_tgl, v_harga, v_sisa, v_umur::int, v_bayar, nullif(btrim(p_data->>'keterangan'), ''), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- Lepas aset (dijual / rusak / dibuang): berhenti disusutkan dan dikeluarkan dari neraca pada tanggal itu.
-- p_tanggal kosong = batalkan pelepasan (owner).
create or replace function public.keuangan_aset_lepas(p_aset_id bigint, p_tanggal date, p_keterangan text)
returns void language plpgsql security definer set search_path = public, mb as $$
declare
  a aset_tetap;
  k keuangan_toko;
begin
  select * into a from aset_tetap where id = p_aset_id for update;
  if not found then raise exception 'Aset tidak ditemukan.'; end if;
  k := mb.cek_keuangan(a.kode_toko, p_tanggal is null);
  if a.dibatalkan_at is not null then raise exception 'Aset ini sudah dibatalkan.'; end if;
  if p_tanggal is null then
    if a.tanggal_lepas is null then raise exception 'Aset ini belum dilepas.'; end if;
    update aset_tetap set tanggal_lepas = null, keterangan_lepas = null, dilepas_oleh = null where id = a.id;
    return;
  end if;
  if a.tanggal_lepas is not null then raise exception 'Aset ini sudah dilepas.'; end if;
  if p_tanggal < a.tanggal_perolehan then raise exception 'Tanggal pelepasan sebelum tanggal perolehan.'; end if;
  if p_tanggal < k.tanggal_mulai then
    raise exception 'Tanggal pelepasan sebelum tanggal mulai pembukuan (%). Batalkan saja asetnya.', to_char(k.tanggal_mulai, 'DD-MM-YYYY');
  end if;
  if p_tanggal > mb.tgl_wib(now()) then raise exception 'Tanggal pelepasan belum terjadi.'; end if;
  if coalesce(btrim(p_keterangan), '') = '' then raise exception 'Keterangan pelepasan wajib diisi (dijual, rusak, dsb.).'; end if;
  update aset_tetap set tanggal_lepas = p_tanggal, keterangan_lepas = btrim(p_keterangan), dilepas_oleh = auth.uid() where id = a.id;
end $$;

-- Batalkan aset yang salah input (owner). Tidak dihapus; semua jurnal otomatisnya hilang dari laporan.
create or replace function public.keuangan_aset_batal(p_aset_id bigint, p_alasan text)
returns void language plpgsql security definer set search_path = public, mb as $$
declare
  a aset_tetap;
begin
  select * into a from aset_tetap where id = p_aset_id for update;
  if not found then raise exception 'Aset tidak ditemukan.'; end if;
  perform mb.cek_keuangan(a.kode_toko, true);
  if a.dibatalkan_at is not null then raise exception 'Aset ini sudah dibatalkan.'; end if;
  if coalesce(btrim(p_alasan), '') = '' then raise exception 'Alasan pembatalan wajib diisi.'; end if;
  update aset_tetap set dibatalkan_at = now(), dibatalkan_oleh = auth.uid(), alasan_batal = btrim(p_alasan) where id = a.id;
end $$;

revoke all on function public.keuangan_aset(char, date) from public, anon;
grant execute on function public.keuangan_aset(char, date) to authenticated, service_role;
revoke all on function public.keuangan_aset_jadwal(bigint) from public, anon;
grant execute on function public.keuangan_aset_jadwal(bigint) to authenticated, service_role;
revoke all on function public.keuangan_aset_simpan(char, jsonb) from public, anon;
grant execute on function public.keuangan_aset_simpan(char, jsonb) to authenticated, service_role;
revoke all on function public.keuangan_aset_lepas(bigint, date, text) from public, anon;
grant execute on function public.keuangan_aset_lepas(bigint, date, text) to authenticated, service_role;
revoke all on function public.keuangan_aset_batal(bigint, text) from public, anon;
grant execute on function public.keuangan_aset_batal(bigint, text) to authenticated, service_role;

notify pgrst, 'reload schema';
