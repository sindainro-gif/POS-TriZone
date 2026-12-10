-- =====================================================================
-- Mother Base Trizone — Keuangan Fase 1 (uji coba: toko Pamulang)
--
-- Menu Keuangan untuk owner dan admin kantor: daftar akun (susunan seperti Neraca Standar Accurate), jurnal,
-- saldo awal, Neraca, Laba Rugi, dan Buku Besar. Hanya toko di keuangan_toko yang dihitung (sementara: PAM,
-- buka 12 Desember 2026).
--
-- Jurnal otomatis TIDAK disimpan: dihitung langsung dari data yang sudah dikirim Trizone, jadi kiriman ulang
-- dan pembatalan nota langsung ikut, tanpa sinkronisasi:
--   - Penjualan harian per metode bayar → Kas Besar (Tunai), QRIS, rekening penerima Transfer (BTN);
--     kredit Penjualan Toko. Nota BTL- (pembatalan) sudah berupa baris minus di tabel penjualan.
--   - Deposit pesanan: masuk → Kas Besar / Uang Muka Pelanggan; dipakai saat diambil (nota diambil tercatat
--     Tunai penuh) atau dikembalikan → Uang Muka Pelanggan / Kas Besar; hangus → Pendapatan Lain.
--     Deposit dicatat pada tanggal pesanan dibuat (tambahan deposit ikut tanggal itu; Trizone belum mengirim
--     rincian waktu tiap tambahan).
-- Jurnal yang disimpan hanya saldo awal dan jurnal manual (memorial). Jurnal tidak dihapus: dibatalkan dengan
-- alasan, dan saldo awal yang diganti juga tercatat sebagai dibatalkan.
--
-- Riwayat stok toko yang keuangannya aktif tidak dibersihkan setelah 7 hari, supaya stok sebelum buka dan stok
-- akhir bulan tersedia untuk nilai persediaan (Fase 3). mb.catat_riwayat_stok disalin persis dari migrasi 11,
-- lalu pembersihan stok_toko_riwayat dilewati untuk toko itu.
--
-- Semua tabel baru hanya bisa diakses lewat fungsi di bawah (RLS tanpa policy).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tabel
-- ---------------------------------------------------------------------
create table akun (
  kode          text primary key,
  nama          text not null,
  kelompok      text not null,           -- subjudul laporan, mis. 'Kas dan Setara Kas'
  jenis         text not null check (jenis in ('aset', 'liabilitas', 'ekuitas', 'pendapatan', 'hpp', 'biaya')),
  saldo_normal  char(1) not null check (saldo_normal in ('D', 'K')),
  urutan        int not null,
  aktif         boolean not null default true
);

create table keuangan_toko (
  kode_toko      char(3) primary key references toko(kode),
  tanggal_mulai  date not null,           -- hari pertama pembukuan; sebelum itu = saldo awal
  akun_transfer  text not null default '1104' references akun(kode),  -- penerima penjualan Transfer
  dibuat_at      timestamptz not null default now()
);

create table jurnal (
  id              bigint generated always as identity primary key,
  kode_toko       char(3) not null references keuangan_toko(kode_toko),
  tanggal         date not null,
  jenis           text not null check (jenis in ('saldo_awal', 'memorial')),
  keterangan      text not null,
  dibuat_oleh     uuid references pengguna(id) on delete set null,
  dibuat_at       timestamptz not null default now(),
  dibatalkan_at   timestamptz,
  dibatalkan_oleh uuid references pengguna(id) on delete set null,
  alasan_batal    text
);
create index on jurnal (kode_toko, tanggal);
-- Satu saldo awal aktif per toko
create unique index jurnal_saldo_awal_aktif on jurnal (kode_toko) where jenis = 'saldo_awal' and dibatalkan_at is null;

create table jurnal_baris (
  jurnal_id  bigint not null references jurnal(id) on delete cascade,
  baris_ke   int not null,
  akun       text not null references akun(kode),
  debit      numeric(16,2) not null default 0 check (debit >= 0),
  kredit     numeric(16,2) not null default 0 check (kredit >= 0),
  catatan    text,
  primary key (jurnal_id, baris_ke),
  check (debit = 0 or kredit = 0)
);

alter table akun enable row level security;
alter table keuangan_toko enable row level security;
alter table jurnal enable row level security;
alter table jurnal_baris enable row level security;

-- ---------------------------------------------------------------------
-- 2. Daftar akun (nama mengikuti Neraca Standar Accurate; nama toko ditampilkan di laporan)
-- ---------------------------------------------------------------------
insert into akun (kode, nama, kelompok, jenis, saldo_normal, urutan) values
  ('1101', 'Kas Besar',                       'Kas dan Setara Kas',           'aset',       'D', 110),
  ('1102', 'QRIS',                            'Kas dan Setara Kas',           'aset',       'D', 120),
  ('1103', 'Bank BCA',                        'Kas dan Setara Kas',           'aset',       'D', 130),
  ('1104', 'Bank BTN',                        'Kas dan Setara Kas',           'aset',       'D', 140),
  ('1109', 'Penerimaan Metode Lain (dicek)',  'Kas dan Setara Kas',           'aset',       'D', 190),
  ('1201', 'Uang Muka Pembelian',             'Piutang',                      'aset',       'D', 210),
  ('1202', 'Piutang Karyawan',                'Piutang',                      'aset',       'D', 220),
  ('1301', 'Persediaan Barang Dagang',        'Persediaan',                   'aset',       'D', 310),
  ('1302', 'Persediaan Rusak',                'Persediaan',                   'aset',       'D', 320),
  ('1303', 'Persediaan Dalam Perjalanan',     'Persediaan',                   'aset',       'D', 330),
  ('1401', 'Sewa Dibayar di Muka',            'Aset Lancar Lainnya',          'aset',       'D', 410),
  ('1402', 'PPN Masukan',                     'Aset Lancar Lainnya',          'aset',       'D', 420),
  ('1403', 'Perlengkapan Toko',               'Aset Lancar Lainnya',          'aset',       'D', 430),
  ('1501', 'Inventaris Toko',                 'Aset Tidak Lancar',            'aset',       'D', 510),
  ('1502', 'Renovasi Toko',                   'Aset Tidak Lancar',            'aset',       'D', 520),
  ('1509', 'Akumulasi Penyusutan',            'Aset Tidak Lancar',            'aset',       'K', 590),
  ('2101', 'Utang Usaha',                     'Utang Usaha',                  'liabilitas', 'K', 1110),
  ('2102', 'Hutang Pembelian Belum Ditagih',  'Liabilitas Jangka Pendek Lainnya', 'liabilitas', 'K', 1210),
  ('2201', 'Uang Muka Pelanggan',             'Liabilitas Jangka Pendek Lainnya', 'liabilitas', 'K', 1220),
  ('2202', 'PPN Keluaran',                    'Liabilitas Jangka Pendek Lainnya', 'liabilitas', 'K', 1230),
  ('2203', 'Utang PPh 21',                    'Liabilitas Jangka Pendek Lainnya', 'liabilitas', 'K', 1240),
  ('2204', 'Utang PPh 4 ayat (2)',            'Liabilitas Jangka Pendek Lainnya', 'liabilitas', 'K', 1250),
  ('2205', 'Utang PPh 23',                    'Liabilitas Jangka Pendek Lainnya', 'liabilitas', 'K', 1260),
  ('2206', 'Utang PPh Final',                 'Liabilitas Jangka Pendek Lainnya', 'liabilitas', 'K', 1270),
  ('2301', 'Biaya Masih Harus Dibayar',       'Liabilitas Jangka Pendek Lainnya', 'liabilitas', 'K', 1280),
  ('3101', 'RK Kantor Pusat',                 'Ekuitas',                      'ekuitas',    'K', 2110),
  ('3102', 'Ekuitas Saldo Awal',              'Ekuitas',                      'ekuitas',    'K', 2120),
  ('3201', 'Laba Ditahan',                    'Ekuitas',                      'ekuitas',    'K', 2130),
  ('4101', 'Penjualan Toko',                  'Pendapatan',                   'pendapatan', 'K', 3110),
  ('4102', 'Penjualan Shopee',                'Pendapatan',                   'pendapatan', 'K', 3120),
  ('4201', 'Pendapatan Lain (deposit hangus)', 'Pendapatan Lain',             'pendapatan', 'K', 3210),
  ('4202', 'Pendapatan Bunga Bank',           'Pendapatan Lain',              'pendapatan', 'K', 3220),
  ('5101', 'Harga Pokok Penjualan',           'Harga Pokok Penjualan',        'hpp',        'D', 4110),
  ('5102', 'Selisih Opname',                  'Harga Pokok Penjualan',        'hpp',        'D', 4120),
  ('5103', 'Barang Rusak',                    'Harga Pokok Penjualan',        'hpp',        'D', 4130),
  ('6101', 'Gaji dan BPJS',                   'Biaya Operasional',            'biaya',      'D', 5110),
  ('6102', 'Sewa',                            'Biaya Operasional',            'biaya',      'D', 5120),
  ('6103', 'Listrik dan Air',                 'Biaya Operasional',            'biaya',      'D', 5130),
  ('6104', 'Internet dan Telepon',            'Biaya Operasional',            'biaya',      'D', 5140),
  ('6105', 'Ongkos Kirim',                    'Biaya Operasional',            'biaya',      'D', 5150),
  ('6106', 'Perlengkapan Toko',               'Biaya Operasional',            'biaya',      'D', 5160),
  ('6107', 'Biaya Bank dan MDR',              'Biaya Operasional',            'biaya',      'D', 5170),
  ('6108', 'Biaya Shopee',                    'Biaya Operasional',            'biaya',      'D', 5180),
  ('6109', 'Penyusutan',                      'Biaya Operasional',            'biaya',      'D', 5190),
  ('6110', 'Perbaikan dan Pemeliharaan',      'Biaya Operasional',            'biaya',      'D', 5200),
  ('6111', 'Iuran dan Keamanan',              'Biaya Operasional',            'biaya',      'D', 5210),
  ('6112', 'Pajak Daerah',                    'Biaya Operasional',            'biaya',      'D', 5220),
  ('6199', 'Biaya Lain-lain',                 'Biaya Operasional',            'biaya',      'D', 5290),
  ('7101', 'Pajak Penghasilan',               'Pajak Penghasilan',            'biaya',      'D', 6110);

-- Uji coba: Pamulang, buka 12 Desember 2026 (dilewati bila toko PAM belum ada)
insert into keuangan_toko (kode_toko, tanggal_mulai)
select kode, date '2026-12-12' from toko where kode = 'PAM'
on conflict (kode_toko) do nothing;

-- ---------------------------------------------------------------------
-- 3. Hak akses
-- ---------------------------------------------------------------------
create or replace function mb.boleh_keuangan() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(mb.peran_saya() in ('owner', 'admin_kantor'), false)
$$;

-- Toko harus aktif di keuangan_toko; p_owner = hanya owner (saldo awal, pengaturan, batal jurnal).
create or replace function mb.cek_keuangan(p_kode char(3), p_owner boolean default false) returns keuangan_toko
language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko;
begin
  if not mb.boleh_keuangan() then raise exception 'Menu Keuangan hanya untuk owner dan admin kantor.'; end if;
  if p_owner and mb.peran_saya() is distinct from 'owner' then raise exception 'Hanya owner yang boleh mengubah ini.'; end if;
  select * into k from keuangan_toko where kode_toko = p_kode;
  if not found then raise exception 'Keuangan toko % belum aktif.', p_kode; end if;
  return k;
end $$;

-- ---------------------------------------------------------------------
-- 4. Semua baris jurnal satu toko sampai tanggal p_sampai (otomatis + tersimpan yang tidak dibatalkan)
-- ---------------------------------------------------------------------
create or replace function mb.jurnal_baris_toko(p_kode char(3), p_sampai date)
returns table (tanggal date, sumber text, rujukan text, keterangan text, jurnal_id bigint,
               akun text, debit numeric, kredit numeric)
language sql stable security definer set search_path = public, mb as $$
  with k as (select * from keuangan_toko where kode_toko = p_kode),
  jual as (
    select p.tanggal, mb.kelompok_metode(p.metode_bayar) as grp, sum(p.subtotal) as nilai
    from penjualan p join k on k.kode_toko = p.kode_toko
    where p.tanggal between k.tanggal_mulai and p_sampai
    group by p.tanggal, mb.kelompok_metode(p.metode_bayar)
  ),
  dep as (
    select o.no_pesanan, o.deposit, o.status, o.deposit_batal,
           mb.tgl_wib(o.dibuat_at) as tgl_masuk, mb.tgl_wib(o.selesai_at) as tgl_selesai
    from pesanan_toko o join k on k.kode_toko = o.kode_toko
    where o.deposit > 0
  )
  -- Penjualan harian per metode bayar
  select j.tanggal, 'penjualan'::text, 'PJ-' || to_char(j.tanggal, 'YYYYMMDD'),
         'Penjualan ' || case j.grp when 'TUNAI' then 'tunai' when 'QRIS' then 'QRIS' when 'TRANSFER' then 'transfer'
                                    else 'metode lain' end,
         null::bigint, v.akun, greatest(v.nilai, 0), greatest(-v.nilai, 0)
  from jual j cross join k
  cross join lateral (values
    (case j.grp when 'TUNAI' then '1101' when 'QRIS' then '1102' when 'TRANSFER' then k.akun_transfer else '1109' end, j.nilai),
    ('4101', -j.nilai)) v(akun, nilai)
  where j.nilai <> 0
  union all
  -- Deposit pesanan diterima (uang masuk laci)
  select d.tgl_masuk, 'pesanan', d.no_pesanan, 'Deposit pesanan diterima', null, v.akun, v.d, v.kr
  from dep d cross join k
  cross join lateral (values ('1101', d.deposit, 0::numeric), ('2201', 0::numeric, d.deposit)) v(akun, d, kr)
  where d.tgl_masuk between k.tanggal_mulai and p_sampai
  union all
  -- Deposit dipakai (pesanan diambil), dikembalikan, atau hangus (pesanan batal)
  select d.tgl_selesai, 'pesanan', d.no_pesanan,
         case when d.status = 'diambil' then 'Deposit dipakai, pesanan diambil'
              when d.deposit_batal = 'hangus' then 'Deposit hangus, pesanan batal'
              else 'Deposit dikembalikan, pesanan batal' end,
         null, v.akun, v.d, v.kr
  from dep d cross join k
  cross join lateral (values ('2201', d.deposit, 0::numeric),
    (case when d.status = 'batal' and d.deposit_batal = 'hangus' then '4201' else '1101' end, 0::numeric, d.deposit)) v(akun, d, kr)
  where (d.status = 'diambil' or (d.status = 'batal' and d.deposit_batal in ('kembali', 'hangus')))
    and d.tgl_selesai between k.tanggal_mulai and p_sampai
  union all
  -- Saldo awal dan jurnal manual
  select j.tanggal, j.jenis, case when j.jenis = 'saldo_awal' then 'Saldo awal' else 'JM-' || lpad(j.id::text, 5, '0') end,
         coalesce(nullif(b.catatan, ''), j.keterangan), j.id, b.akun, b.debit, b.kredit
  from jurnal j join jurnal_baris b on b.jurnal_id = j.id
  where j.kode_toko = p_kode and j.dibatalkan_at is null and j.tanggal <= p_sampai
$$;

-- ---------------------------------------------------------------------
-- 5. Fungsi untuk web (owner dan admin kantor)
-- ---------------------------------------------------------------------
-- Toko yang keuangannya aktif
create or replace function public.keuangan_toko_aktif()
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
begin
  if not mb.boleh_keuangan() then raise exception 'Menu Keuangan hanya untuk owner dan admin kantor.'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'kode_toko', k.kode_toko, 'nama', t.nama, 'tanggal_mulai', k.tanggal_mulai, 'akun_transfer', k.akun_transfer,
      'saldo_awal_ada', exists (select 1 from jurnal j where j.kode_toko = k.kode_toko and j.jenis = 'saldo_awal' and j.dibatalkan_at is null),
      'riwayat_stok_sejak', (select min(r.per_waktu) from stok_toko_riwayat r where r.kode_toko = k.kode_toko))
      order by t.urutan nulls last, k.kode_toko)
    from keuangan_toko k join toko t on t.kode = k.kode_toko), '[]'::jsonb);
end $$;

create or replace function public.keuangan_daftar_akun()
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
begin
  if not mb.boleh_keuangan() then raise exception 'Menu Keuangan hanya untuk owner dan admin kantor.'; end if;
  return (select jsonb_agg(to_jsonb(a) order by a.urutan) from akun a);
end $$;

-- Neraca per tanggal: saldo akun aset / liabilitas / ekuitas, ditambah laba tahun ini dan laba tahun-tahun
-- sebelumnya (dihitung dari akun pendapatan, HPP, biaya; belum ada jurnal tutup buku).
create or replace function public.keuangan_neraca(p_kode_toko char(3), p_per date)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
  v_awal_tahun date := date_trunc('year', p_per)::date;
begin
  if p_per is null then raise exception 'Tanggal neraca wajib diisi.'; end if;
  return (
    with b as (select * from mb.jurnal_baris_toko(p_kode_toko, p_per)),
    saldo as (
      select a.kode, a.nama, a.kelompok, a.jenis, a.saldo_normal, a.urutan,
             coalesce(sum(case when a.saldo_normal = 'D' then b.debit - b.kredit else b.kredit - b.debit end), 0) as saldo
      from akun a left join b on b.akun = a.kode
      where a.jenis in ('aset', 'liabilitas', 'ekuitas')
      group by a.kode, a.nama, a.kelompok, a.jenis, a.saldo_normal, a.urutan
    ),
    lr as (
      select coalesce(sum(b.kredit - b.debit) filter (where b.tanggal >= v_awal_tahun), 0) as tahun_ini,
             coalesce(sum(b.kredit - b.debit) filter (where b.tanggal < v_awal_tahun), 0) as tahun_lalu
      from b join akun a on a.kode = b.akun
      where a.jenis in ('pendapatan', 'hpp', 'biaya')
    )
    select jsonb_build_object(
      'kode_toko', p_kode_toko, 'per', p_per, 'tanggal_mulai', k.tanggal_mulai,
      'akun', coalesce((select jsonb_agg(to_jsonb(s) order by s.urutan) from saldo s), '[]'::jsonb),
      'laba_tahun_ini', lr.tahun_ini, 'laba_tahun_lalu', lr.tahun_lalu)
    from lr);
end $$;

-- Laba Rugi satu periode; omzet_penjualan = jumlah tabel penjualan (sama dengan menu Penjualan) untuk dicocokkan.
create or replace function public.keuangan_laba_rugi(p_kode_toko char(3), p_dari date, p_sampai date)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
begin
  if p_dari is null or p_sampai is null or p_sampai < p_dari then raise exception 'Periode tidak valid.'; end if;
  return (
    with b as (select * from mb.jurnal_baris_toko(p_kode_toko, p_sampai) x where x.tanggal >= p_dari),
    nilai as (
      select a.kode, a.nama, a.kelompok, a.jenis, a.urutan,
             coalesce(sum(case when a.saldo_normal = 'K' then b.kredit - b.debit else b.debit - b.kredit end), 0) as nilai
      from akun a left join b on b.akun = a.kode
      where a.jenis in ('pendapatan', 'hpp', 'biaya')
      group by a.kode, a.nama, a.kelompok, a.jenis, a.urutan
    )
    select jsonb_build_object(
      'kode_toko', p_kode_toko, 'dari', p_dari, 'sampai', p_sampai, 'tanggal_mulai', k.tanggal_mulai,
      'akun', coalesce((select jsonb_agg(to_jsonb(n) order by n.urutan) from nilai n), '[]'::jsonb),
      'omzet_penjualan', (select coalesce(sum(p.subtotal), 0) from penjualan p
                          where p.kode_toko = p_kode_toko and p.tanggal between greatest(p_dari, k.tanggal_mulai) and p_sampai)));
end $$;

-- Buku Besar satu akun: saldo sebelum periode + baris periode (akun laba rugi: saldo dihitung sejak awal tahun).
create or replace function public.keuangan_buku_besar(p_kode_toko char(3), p_akun text, p_dari date, p_sampai date)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
  a akun;
  v_dari_saldo date;
begin
  select * into a from akun where kode = p_akun;
  if not found then raise exception 'Akun % tidak ada.', p_akun; end if;
  if p_dari is null or p_sampai is null or p_sampai < p_dari then raise exception 'Periode tidak valid.'; end if;
  v_dari_saldo := case when a.jenis in ('pendapatan', 'hpp', 'biaya') then date_trunc('year', p_dari)::date else date '1900-01-01' end;
  return (
    with b as (select * from mb.jurnal_baris_toko(p_kode_toko, p_sampai) x where x.akun = p_akun)
    select jsonb_build_object(
      'akun', to_jsonb(a), 'dari', p_dari, 'sampai', p_sampai,
      'saldo_awal', (select coalesce(sum(case when a.saldo_normal = 'D' then debit - kredit else kredit - debit end), 0)
                     from b where b.tanggal >= v_dari_saldo and b.tanggal < p_dari),
      'baris', coalesce((select jsonb_agg(jsonb_build_object('tanggal', b.tanggal, 'sumber', b.sumber, 'rujukan', b.rujukan,
                                  'keterangan', b.keterangan, 'jurnal_id', b.jurnal_id, 'debit', b.debit, 'kredit', b.kredit)
                                  order by b.tanggal, b.sumber = 'saldo_awal' desc, b.rujukan)
                         from b where b.tanggal between p_dari and p_sampai), '[]'::jsonb)));
end $$;

-- Daftar jurnal satu periode, dikelompokkan per transaksi. Jurnal manual yang dibatalkan ikut tampil (status batal).
create or replace function public.keuangan_jurnal(p_kode_toko char(3), p_dari date, p_sampai date)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
begin
  if p_dari is null or p_sampai is null or p_sampai < p_dari then raise exception 'Periode tidak valid.'; end if;
  return coalesce((
    with b as (
      select x.*, false as batal, null::timestamptz as dibatalkan_at, null::text as alasan_batal
      from mb.jurnal_baris_toko(p_kode_toko, p_sampai) x where x.tanggal >= p_dari
      union all
      select j.tanggal, j.jenis, case when j.jenis = 'saldo_awal' then 'Saldo awal' else 'JM-' || lpad(j.id::text, 5, '0') end,
             coalesce(nullif(jb.catatan, ''), j.keterangan), j.id, jb.akun, jb.debit, jb.kredit, true, j.dibatalkan_at, j.alasan_batal
      from jurnal j join jurnal_baris jb on jb.jurnal_id = j.id
      where j.kode_toko = p_kode_toko and j.dibatalkan_at is not null and j.tanggal between p_dari and p_sampai
    ),
    grup as (
      select b.tanggal, b.sumber, b.rujukan, b.jurnal_id, b.batal, max(b.dibatalkan_at) as dibatalkan_at, max(b.alasan_batal) as alasan_batal,
             sum(b.debit) as total,
             jsonb_agg(jsonb_build_object('akun', b.akun, 'nama', a.nama, 'keterangan', b.keterangan, 'debit', b.debit, 'kredit', b.kredit)
                       order by b.kredit > 0, a.urutan) as baris
      from b join akun a on a.kode = b.akun
      group by b.tanggal, b.sumber, b.rujukan, b.jurnal_id, b.batal
    )
    select jsonb_agg(jsonb_build_object(
      'tanggal', g.tanggal, 'sumber', g.sumber, 'rujukan', g.rujukan, 'jurnal_id', g.jurnal_id, 'batal', g.batal,
      'dibatalkan_at', g.dibatalkan_at, 'alasan_batal', g.alasan_batal, 'total', g.total, 'baris', g.baris,
      'keterangan', (select j.keterangan from jurnal j where j.id = g.jurnal_id),
      'dibuat_oleh', (select p.nama from jurnal j join pengguna p on p.id = j.dibuat_oleh where j.id = g.jurnal_id))
      order by g.tanggal, g.sumber = 'saldo_awal' desc, g.rujukan)
    from grup g), '[]'::jsonb);
end $$;

-- Saldo awal yang berlaku
create or replace function public.keuangan_saldo_awal(p_kode_toko char(3))
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
  j jurnal;
begin
  select * into j from jurnal where kode_toko = p_kode_toko and jenis = 'saldo_awal' and dibatalkan_at is null;
  return jsonb_build_object(
    'tanggal_mulai', k.tanggal_mulai, 'jurnal_id', j.id, 'dibuat_at', j.dibuat_at,
    'dibuat_oleh', (select nama from pengguna where id = j.dibuat_oleh),
    'baris', coalesce((select jsonb_agg(jsonb_build_object('akun', b.akun, 'debit', b.debit, 'kredit', b.kredit) order by b.baris_ke)
                       from jurnal_baris b where b.jurnal_id = j.id), '[]'::jsonb));
end $$;

-- Cek baris jurnal [{akun, debit, kredit, catatan}] → error bila tidak valid
create or replace function mb.cek_baris_jurnal(p_baris jsonb, p_hanya_neraca boolean) returns void
language plpgsql stable set search_path = public, mb as $$
declare
  x jsonb;
  a akun;
  d numeric;
  kr numeric;
begin
  if jsonb_typeof(coalesce(p_baris, '[]'::jsonb)) <> 'array' then raise exception 'Baris jurnal tidak valid.'; end if;
  for x in select * from jsonb_array_elements(coalesce(p_baris, '[]'::jsonb)) loop
    select * into a from akun where kode = x->>'akun';
    if not found then raise exception 'Akun % tidak ada.', coalesce(x->>'akun', '(kosong)'); end if;
    if not a.aktif then raise exception 'Akun % (%) tidak aktif.', a.kode, a.nama; end if;
    if p_hanya_neraca and a.jenis not in ('aset', 'liabilitas', 'ekuitas') then
      raise exception 'Saldo awal hanya untuk akun neraca; % (%) adalah akun laba rugi.', a.kode, a.nama;
    end if;
    d := coalesce(nullif(x->>'debit', '')::numeric, 0);
    kr := coalesce(nullif(x->>'kredit', '')::numeric, 0);
    if d < 0 or kr < 0 then raise exception 'Nilai akun % tidak boleh minus.', a.kode; end if;
    if d > 0 and kr > 0 then raise exception 'Akun % diisi debit dan kredit sekaligus; pilih salah satu.', a.kode; end if;
    if d = 0 and kr = 0 then raise exception 'Akun % belum diisi nilainya.', a.kode; end if;
    if d <> round(d, 2) or kr <> round(kr, 2) then raise exception 'Nilai akun % maksimal 2 angka di belakang koma.', a.kode; end if;
  end loop;
end $$;

-- Simpan saldo awal (owner). Selisih debit dan kredit masuk Ekuitas Saldo Awal. Saldo awal lama dibatalkan.
create or replace function public.keuangan_simpan_saldo_awal(p_kode_toko char(3), p_baris jsonb)
returns bigint language plpgsql security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko, true);
  v_id bigint;
  v_selisih numeric;
begin
  perform mb.cek_baris_jurnal(p_baris, true);
  if exists (select 1 from jsonb_array_elements(coalesce(p_baris, '[]'::jsonb)) x where x->>'akun' = '3102') then
    raise exception 'Ekuitas Saldo Awal diisi otomatis dari selisih; jangan diisi sendiri.';
  end if;
  update jurnal set dibatalkan_at = now(), dibatalkan_oleh = auth.uid(), alasan_batal = 'Diganti saldo awal baru'
  where kode_toko = p_kode_toko and jenis = 'saldo_awal' and dibatalkan_at is null;
  if jsonb_array_length(coalesce(p_baris, '[]'::jsonb)) = 0 then return null; end if;

  insert into jurnal (kode_toko, tanggal, jenis, keterangan, dibuat_oleh)
  values (p_kode_toko, k.tanggal_mulai, 'saldo_awal', 'Saldo awal', auth.uid()) returning id into v_id;
  insert into jurnal_baris (jurnal_id, baris_ke, akun, debit, kredit)
  select v_id, o::int, x->>'akun', coalesce(nullif(x->>'debit', '')::numeric, 0), coalesce(nullif(x->>'kredit', '')::numeric, 0)
  from jsonb_array_elements(p_baris) with ordinality t(x, o);
  select sum(debit) - sum(kredit) into v_selisih from jurnal_baris where jurnal_id = v_id;
  if v_selisih <> 0 then
    insert into jurnal_baris (jurnal_id, baris_ke, akun, debit, kredit, catatan)
    values (v_id, jsonb_array_length(p_baris) + 1, '3102', greatest(-v_selisih, 0), greatest(v_selisih, 0), 'Selisih saldo awal');
  end if;
  return v_id;
end $$;

-- Jurnal manual / memorial (owner dan admin kantor). Debit harus sama dengan kredit.
create or replace function public.keuangan_buat_jurnal(p_kode_toko char(3), p_tanggal date, p_keterangan text, p_baris jsonb)
returns bigint language plpgsql security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
  v_id bigint;
  v_d numeric;
  v_k numeric;
begin
  if p_tanggal is null then raise exception 'Tanggal jurnal wajib diisi.'; end if;
  if p_tanggal < k.tanggal_mulai then
    raise exception 'Tanggal jurnal sebelum tanggal mulai pembukuan (%). Ubah saldo awal saja.', to_char(k.tanggal_mulai, 'DD-MM-YYYY');
  end if;
  if coalesce(btrim(p_keterangan), '') = '' then raise exception 'Keterangan jurnal wajib diisi.'; end if;
  perform mb.cek_baris_jurnal(p_baris, false);
  if jsonb_array_length(coalesce(p_baris, '[]'::jsonb)) < 2 then raise exception 'Jurnal minimal 2 baris.'; end if;
  select sum(coalesce(nullif(x->>'debit', '')::numeric, 0)), sum(coalesce(nullif(x->>'kredit', '')::numeric, 0))
  into v_d, v_k from jsonb_array_elements(p_baris) x;
  if v_d <> v_k then raise exception 'Debit (%) dan kredit (%) belum sama.', v_d, v_k; end if;

  insert into jurnal (kode_toko, tanggal, jenis, keterangan, dibuat_oleh)
  values (p_kode_toko, p_tanggal, 'memorial', btrim(p_keterangan), auth.uid()) returning id into v_id;
  insert into jurnal_baris (jurnal_id, baris_ke, akun, debit, kredit, catatan)
  select v_id, o::int, x->>'akun', coalesce(nullif(x->>'debit', '')::numeric, 0), coalesce(nullif(x->>'kredit', '')::numeric, 0),
         nullif(btrim(x->>'catatan'), '')
  from jsonb_array_elements(p_baris) with ordinality t(x, o);
  return v_id;
end $$;

-- Batalkan jurnal manual (owner). Tidak dihapus: tercatat siapa, kapan, dan alasannya.
create or replace function public.keuangan_batal_jurnal(p_jurnal_id bigint, p_alasan text)
returns void language plpgsql security definer set search_path = public, mb as $$
declare
  j jurnal;
begin
  select * into j from jurnal where id = p_jurnal_id;
  if not found then raise exception 'Jurnal tidak ditemukan.'; end if;
  perform mb.cek_keuangan(j.kode_toko, true);
  if j.jenis <> 'memorial' then raise exception 'Saldo awal diubah lewat Pengaturan, bukan dibatalkan.'; end if;
  if j.dibatalkan_at is not null then raise exception 'Jurnal ini sudah dibatalkan.'; end if;
  if coalesce(btrim(p_alasan), '') = '' then raise exception 'Alasan pembatalan wajib diisi.'; end if;
  update jurnal set dibatalkan_at = now(), dibatalkan_oleh = auth.uid(), alasan_batal = btrim(p_alasan) where id = p_jurnal_id;
end $$;

-- Pengaturan toko (owner): tanggal mulai pembukuan dan rekening penerima penjualan Transfer.
create or replace function public.keuangan_atur_toko(p_kode_toko char(3), p_tanggal_mulai date, p_akun_transfer text)
returns void language plpgsql security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko, true);
begin
  if p_tanggal_mulai is null then raise exception 'Tanggal mulai wajib diisi.'; end if;
  if coalesce(p_akun_transfer, '') not in ('1103', '1104') then raise exception 'Rekening penerima Transfer harus Bank BCA atau Bank BTN.'; end if;
  if exists (select 1 from jurnal where kode_toko = p_kode_toko and jenis = 'memorial' and dibatalkan_at is null and tanggal < p_tanggal_mulai) then
    raise exception 'Ada jurnal manual sebelum tanggal itu. Batalkan dulu jurnalnya.';
  end if;
  update keuangan_toko set tanggal_mulai = p_tanggal_mulai, akun_transfer = p_akun_transfer where kode_toko = p_kode_toko;
  update jurnal set tanggal = p_tanggal_mulai where kode_toko = p_kode_toko and jenis = 'saldo_awal' and dibatalkan_at is null;
end $$;

revoke all on function mb.boleh_keuangan() from public, anon, authenticated;
revoke all on function mb.cek_keuangan(char, boolean) from public, anon, authenticated;
revoke all on function mb.jurnal_baris_toko(char, date) from public, anon, authenticated;
revoke all on function mb.cek_baris_jurnal(jsonb, boolean) from public, anon, authenticated;
revoke all on function public.keuangan_toko_aktif() from public, anon;
grant execute on function public.keuangan_toko_aktif() to authenticated, service_role;
revoke all on function public.keuangan_daftar_akun() from public, anon;
grant execute on function public.keuangan_daftar_akun() to authenticated, service_role;
revoke all on function public.keuangan_neraca(char, date) from public, anon;
grant execute on function public.keuangan_neraca(char, date) to authenticated, service_role;
revoke all on function public.keuangan_laba_rugi(char, date, date) from public, anon;
grant execute on function public.keuangan_laba_rugi(char, date, date) to authenticated, service_role;
revoke all on function public.keuangan_buku_besar(char, text, date, date) from public, anon;
grant execute on function public.keuangan_buku_besar(char, text, date, date) to authenticated, service_role;
revoke all on function public.keuangan_jurnal(char, date, date) from public, anon;
grant execute on function public.keuangan_jurnal(char, date, date) to authenticated, service_role;
revoke all on function public.keuangan_saldo_awal(char) from public, anon;
grant execute on function public.keuangan_saldo_awal(char) to authenticated, service_role;
revoke all on function public.keuangan_simpan_saldo_awal(char, jsonb) from public, anon;
grant execute on function public.keuangan_simpan_saldo_awal(char, jsonb) to authenticated, service_role;
revoke all on function public.keuangan_buat_jurnal(char, date, text, jsonb) from public, anon;
grant execute on function public.keuangan_buat_jurnal(char, date, text, jsonb) to authenticated, service_role;
revoke all on function public.keuangan_batal_jurnal(bigint, text) from public, anon;
grant execute on function public.keuangan_batal_jurnal(bigint, text) to authenticated, service_role;
revoke all on function public.keuangan_atur_toko(char, date, text) from public, anon;
grant execute on function public.keuangan_atur_toko(char, date, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6. Riwayat stok: tidak dibersihkan untuk toko yang keuangannya aktif (disalin dari migrasi 11)
-- ---------------------------------------------------------------------
create or replace function mb.catat_riwayat_stok(p_kode char(3), p_at timestamptz) returns void
language plpgsql set search_path = public, mb as $$
declare
  v_batas timestamptz := now() - interval '7 days';
begin
  insert into toko_snapshot_waktu (kode_toko, per_waktu) values (p_kode, p_at) on conflict do nothing;
  insert into stok_toko_riwayat (kode_toko, sku, per_waktu, display, gudang, bs, shopee)
  select s.kode_toko, s.sku, p_at, s.display, s.gudang, s.bs, s.shopee
  from stok_toko s
  left join lateral (
    select r.display, r.gudang, r.bs, r.shopee from stok_toko_riwayat r
    where r.kode_toko = s.kode_toko and r.sku = s.sku and r.per_waktu <= p_at
    order by r.per_waktu desc limit 1) l on true
  where s.kode_toko = p_kode
    and (l.display is null or (l.display, l.gudang, l.bs, l.shopee) is distinct from (s.display, s.gudang, s.bs, s.shopee))
  on conflict (kode_toko, sku, per_waktu) do update
    set display = excluded.display, gudang = excluded.gudang, bs = excluded.bs, shopee = excluded.shopee;

  delete from toko_snapshot_waktu where kode_toko = p_kode and per_waktu < v_batas;
  -- Keuangan: riwayat stok toko yang keuangannya aktif disimpan permanen (nilai persediaan per tanggal)
  if exists (select 1 from keuangan_toko where kode_toko = p_kode) then return; end if;
  -- Baris lama yang sudah tertutup baris lain sebelum batas tidak diperlukan lagi
  delete from stok_toko_riwayat r
  where r.kode_toko = p_kode and r.per_waktu < v_batas
    and exists (select 1 from stok_toko_riwayat n
                where n.kode_toko = r.kode_toko and n.sku = r.sku and n.per_waktu > r.per_waktu and n.per_waktu <= v_batas);
end $$;
revoke all on function mb.catat_riwayat_stok(char, timestamptz) from public, anon, authenticated;
