-- =====================================================================
-- Mother Base Trizone — Keuangan Fase 3b: harga pokok, nilai persediaan, HPP, barang dalam perjalanan, selisih opname
-- (uji coba: toko Pamulang)
--
-- Nilai persediaan = stok Trizone (riwayat stok, permanen sejak migrasi 28) × harga pokok per Biji. Dihitung per titik:
-- akhir tiap bulan sejak tanggal mulai, ditambah tanggal yang diminta (bila bukan akhir bulan = hitungan sementara).
--   - Harga pokok: rata-rata tertimbang per SKU per bulan dari faktur pemasok (migrasi 31) yang barangnya sudah masuk:
--       harga bulan ini = (stok awal bulan × harga bulan lalu + nilai beli bulan ini) / (stok awal bulan + Biji beli bulan ini).
--     Harga dasar = rata-rata faktur sebelum tanggal mulai. Qty faktur diubah ke Biji: satuan Coly (Dus, Karton, ...) ×
--     isi 1 Coly di master barang; satuan kosong = satuan masuk master barang. Nilai baris = bagian baris itu dari
--     (total faktur − PPN), jadi diskon dan biaya faktur ikut dibagi. Barang tanpa faktur memakai harga beli kantor
--     (pricelist) dan diberi tanda; tanpa keduanya bernilai 0.
--   - Display, Gudang Utama, dan Gudang Shopee = Persediaan Barang Dagang (1301); Gudang BS = Persediaan Rusak (1302).
--   - Faktur yang barangnya belum diterima toko = Persediaan Dalam Perjalanan (1303). Faktur dicocokkan dengan
--     Penerimaan Barang Trizone lewat No. Pengiriman (nomor DO) di faktur, atau surat jalan yang dipilih admin
--     (faktur_sj). Faktur tanpa surat jalan dianggap sudah diterima dan diberi tanda.
--   - Barang yang sudah diterima toko tetapi fakturnya belum ada = Hutang Pembelian Belum Ditagih (2102).
-- Jurnal per titik (sumber 'persediaan'): saldo 1301, 1302, 1303, 2102 disamakan dengan hitungan; selisihnya = HPP
-- (Persediaan awal + Pembelian − Persediaan akhir). Selisih opname bulan itu dipisah ke 5102 (Gudang BS: 5103), sisanya
-- 5101. Jurnal ini baru masuk pembukuan setelah owner menyalakan "Jurnal HPP otomatis" (keuangan_toko.hpp_otomatis);
-- sebelum itu tab Persediaan tetap menampilkan hitungannya untuk diperiksa.
--
-- mb.jurnal_baris_toko disalin persis dari migrasi 31 menjadi mb.jurnal_baris_dasar, lalu jurnal_baris_toko =
-- dasar + jurnal persediaan. keuangan_toko_aktif (migrasi 31) disalin persis lalu ditambah hpp_otomatis.
-- Tabel baru hanya bisa diakses lewat fungsi di bawah (RLS tanpa policy).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Pengaturan dan tabel
-- ---------------------------------------------------------------------
alter table keuangan_toko add column if not exists hpp_otomatis boolean not null default false;

-- Surat jalan (Penerimaan Barang Trizone) untuk satu faktur, dipilih admin bila No. Pengiriman di faktur kosong atau
-- salah. Ada baris = No. Pengiriman faktur tidak dipakai. no_sj '-' = barang diterima tanpa surat jalan.
create table faktur_sj (
  faktur_id    bigint not null references faktur(id),
  no_sj        text not null check (btrim(no_sj) <> ''),
  dibuat_oleh  uuid references pengguna(id) on delete set null,
  dibuat_at    timestamptz not null default now(),
  primary key (faktur_id, no_sj)
);
alter table faktur_sj enable row level security;

-- ---------------------------------------------------------------------
-- 2. Jurnal dasar (salinan persis jurnal_baris_toko migrasi 31)
-- ---------------------------------------------------------------------
create or replace function mb.jurnal_baris_dasar(p_kode char(3), p_sampai date)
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
  union all
  -- Mutasi bank (Fase 2), per hari per rekening per akun lawan. Baris yang belum diberi akun → 1199; transfer pembeli
  -- yang sudah dicatat dari kasir tidak dijurnal lagi; potongan MDR (nilai kotor − masuk) → 6107 Biaya Bank dan MDR.
  select g.tanggal, 'bank'::text, mb.nama_bank(g.rek) || '-' || to_char(g.tanggal, 'YYYYMMDD'), g.ket, null::bigint, v.akun, v.d, v.kr
  from (
    select m.tanggal, m.akun as rek, coalesce(m.lawan, '1199') as lawan,
           sum(m.masuk) as masuk, sum(m.keluar) as keluar, sum(m.biaya) as biaya,
           case when count(*) = 1 then left(min(m.keterangan), 120)
                else 'Mutasi ' || mb.nama_bank(m.akun) || ': ' || count(*) || ' transaksi' end as ket
    from bank_mutasi m join k on k.kode_toko = m.kode_toko
    where not m.batal and not m.kasir and m.tanggal between k.tanggal_mulai and p_sampai
    group by m.tanggal, m.akun, coalesce(m.lawan, '1199'), m.masuk > 0
  ) g
  cross join lateral (values (g.rek, g.masuk, g.keluar), ('6107', g.biaya, 0::numeric), (g.lawan, g.keluar, g.masuk + g.biaya)) v(akun, d, kr)
  where v.d <> 0 or v.kr <> 0
  union all
  -- Faktur pemasok (Fase 3): Persediaan + PPN Masukan / Utang Usaha
  select f.tanggal, 'faktur'::text, f.nomor, left('Faktur ' || s.nama, 120), null::bigint, v.akun, v.d, v.kr
  from faktur f join k on k.kode_toko = f.kode_toko join pemasok s on s.id = f.pemasok_id
  cross join lateral (values ('1301', f.total - f.pajak, 0::numeric), ('1402', f.pajak, 0::numeric), ('2101', 0::numeric, f.total)) v(akun, d, kr)
  where f.dibatalkan_at is null and f.tanggal between k.tanggal_mulai and p_sampai and (v.d <> 0 or v.kr <> 0)
  union all
  -- Pembayaran pemasok yang tidak lewat baris mutasi bank: Utang Usaha / Kas Besar, bank, atau RK Kantor Pusat
  select y.tanggal, 'pembayaran'::text, 'BYR-' || lpad(y.id::text, 5, '0'), left('Bayar ' || s.nama, 120), null::bigint, v.akun, v.d, v.kr
  from pembayaran y join k on k.kode_toko = y.kode_toko join pemasok s on s.id = y.pemasok_id
  cross join lateral (values ('2101', y.jumlah, 0::numeric), (y.akun, 0::numeric, y.jumlah)) v(akun, d, kr)
  where y.dibatalkan_at is null and y.bank_mutasi_id is null and y.tanggal between k.tanggal_mulai and p_sampai
$$;


-- ---------------------------------------------------------------------
-- 3. Bantuan
-- ---------------------------------------------------------------------
-- Nomor surat jalan untuk dicocokkan: huruf besar, tanpa spasi
create or replace function mb.no_sj_kunci(t text) returns text
language sql immutable set search_path = '' as $$
  select nullif(upper(regexp_replace(coalesce(t, ''), '\s+', '', 'g')), '')
$$;

-- Batas akhir satu hari WIB (stok "per akhir hari" = kiriman stok terakhir sebelum batas ini)
create or replace function mb.akhir_hari(d date) returns timestamptz
language sql immutable set search_path = '' as $$
  select ((d + 1)::timestamp at time zone 'Asia/Jakarta')
$$;

-- Qty faktur → Biji: satuan Coly (Dus, Karton, ...) × isi 1 Coly; satuan kosong = satuan masuk master barang
create or replace function mb.qty_biji(p_qty numeric, p_satuan text, p_satuan_masuk text, p_rasio int) returns numeric
language sql immutable set search_path = '' as $$
  select case mb.satuan_masuk(coalesce(nullif(btrim(p_satuan), ''), p_satuan_masuk))
           when 'Coly' then p_qty * coalesce(p_rasio, 1) else p_qty end
$$;

-- Titik hitung: 0 = sehari sebelum tanggal mulai, lalu akhir tiap bulan sampai p_sampai (titik terakhir = p_sampai)
create or replace function mb.persediaan_titik(p_kode char(3), p_sampai date)
returns table (n int, tanggal date, dari date)
language sql stable security definer set search_path = public, mb as $$
  select 0, k.tanggal_mulai - 1, null::date from keuangan_toko k where k.kode_toko = p_kode and p_sampai >= k.tanggal_mulai
  union all
  select (row_number() over (order by g))::int, least((g + interval '1 month - 1 day')::date, p_sampai), greatest(g::date, k.tanggal_mulai)
  from keuangan_toko k
  cross join generate_series(date_trunc('month', k.tanggal_mulai::timestamp), date_trunc('month', p_sampai::timestamp), interval '1 month') g
  where k.kode_toko = p_kode and p_sampai >= k.tanggal_mulai
$$;

-- Surat jalan tiap faktur toko: pilihan admin (faktur_sj) atau No. Pengiriman di faktur (boleh beberapa nomor)
create or replace function mb.faktur_sj_toko(p_kode char(3))
returns table (faktur_id bigint, kunci text, manual boolean)
language sql stable security definer set search_path = public, mb as $$
  select m.faktur_id, mb.no_sj_kunci(m.no_sj), true
  from faktur f join faktur_sj m on m.faktur_id = f.id
  where f.kode_toko = p_kode and m.no_sj <> '-'
  union
  select f.id, mb.no_sj_kunci(t), false
  from faktur f cross join lateral regexp_split_to_table(coalesce(f.no_pengiriman, ''), '[,;\s]+') t
  where f.kode_toko = p_kode and mb.no_sj_kunci(t) is not null
    and not exists (select 1 from faktur_sj m where m.faktur_id = f.id)
$$;

-- Penerimaan Barang Trizone toko: tanggal diterima dan dibatalkan (WIB)
create or replace function mb.terima_sj_toko(p_kode char(3))
returns table (no_sj text, kunci text, tgl_terima date, tgl_batal date)
language sql stable security definer set search_path = public, mb as $$
  select p.no_sj, mb.no_sj_kunci(p.no_sj), mb.tgl_wib(p.diterima_at), mb.tgl_wib(p.dibatalkan_at)
  from penerimaan_toko p where p.kode_toko = p_kode and p.diterima_at is not null
$$;

-- Baris faktur toko dalam Biji dan nilainya (bagian baris dari total faktur − PPN). tgl_masuk = tanggal barangnya masuk
-- toko: faktur tanpa surat jalan = tanggal faktur; dengan surat jalan = setelah semua surat jalannya diterima (paling
-- cepat tanggal faktur); null = masih dalam perjalanan per p_sampai. Harga pokok rata-rata hanya memakai barang yang
-- sudah masuk, karena barang dalam perjalanan belum ada di stok.
create or replace function mb.faktur_biji(p_kode char(3), p_sampai date)
returns table (faktur_id bigint, tanggal date, tgl_masuk date, sku text, biji numeric, nilai numeric)
language sql stable security definer set search_path = public, mb as $$
  with l as (select * from mb.faktur_sj_toko(p_kode)),
  tr as materialized (select * from mb.terima_sj_toko(p_kode)),
  masuk as (
    select l.faktur_id, max(x.tgl) as tgl, bool_and(x.tgl is not null) as semua
    from l left join lateral (
      select min(tr.tgl_terima) as tgl from tr
      where tr.kunci = l.kunci and tr.tgl_terima <= p_sampai and (tr.tgl_batal is null or tr.tgl_batal > p_sampai)) x on true
    group by l.faktur_id)
  select f.id, f.tanggal,
         case when m.faktur_id is null then f.tanggal when m.semua then greatest(f.tanggal, m.tgl) end,
         b.sku, mb.qty_biji(b.qty, b.satuan, p.satuan_masuk, p.rasio_isi),
         case when sum(b.total) over w <> 0 then b.total * (f.total - f.pajak) / sum(b.total) over w
              else (f.total - f.pajak) / count(*) over w end
  from faktur f join faktur_baris b on b.faktur_id = f.id left join produk p on p.sku = b.sku
  left join masuk m on m.faktur_id = f.id
  where f.kode_toko = p_kode and f.dibatalkan_at is null and f.tanggal <= p_sampai
  window w as (partition by f.id)
$$;

-- ---------------------------------------------------------------------
-- 4. Harga pokok dan stok per barang per titik
-- ---------------------------------------------------------------------
-- sumber: 'faktur' (rata-rata faktur), 'pricelist' (harga beli kantor), 'tanpa_harga'.
-- beli_biji / beli_nilai = faktur yang barangnya masuk dalam periode titik itu.
create or replace function mb.persediaan_barang(p_kode char(3), p_sampai date)
returns table (n int, tanggal date, sku text, harga numeric, sumber text, dagang numeric, rusak numeric,
               beli_biji numeric, beli_nilai numeric)
language sql stable security definer set search_path = public, mb as $$
  with recursive
  t as (select * from mb.persediaan_titik(p_kode, p_sampai)),
  k as (select tanggal_mulai from keuangan_toko where kode_toko = p_kode),
  fb as materialized (select * from mb.faktur_biji(p_kode, p_sampai)),
  awal as (
    select fb.sku, sum(fb.nilai) / sum(fb.biji) as harga
    from fb cross join k where fb.tgl_masuk < k.tanggal_mulai
    group by fb.sku having sum(fb.biji) > 0),
  beli as (
    select t.n, fb.sku, sum(fb.biji) as biji, sum(fb.nilai) as nilai
    from fb join t on t.n > 0 and fb.tgl_masuk between t.dari and t.tanggal
    group by t.n, fb.sku),
  stok as materialized (
    select t.n, s.sku, s.display + s.gudang + s.shopee as dagang, s.bs as rusak
    from t cross join lateral (
      select distinct on (r.sku) r.sku, r.display, r.gudang, r.shopee, r.bs
      from stok_toko_riwayat r
      where r.kode_toko = p_kode and r.per_waktu < mb.akhir_hari(t.tanggal)
      order by r.sku, r.per_waktu desc) s),
  barang as (select a.sku from awal a union select b.sku from beli b union select s.sku from stok s),
  rata (n, sku, harga) as (
    select 0, b.sku, a.harga from barang b left join awal a on a.sku = b.sku
    union all
    select r.n + 1, r.sku,
           case when coalesce(bl.biji, 0) <= 0 then r.harga
                when r.harga is null or coalesce(s.dagang + s.rusak, 0) <= 0 then bl.nilai / bl.biji
                else ((s.dagang + s.rusak) * r.harga + bl.nilai) / (s.dagang + s.rusak + bl.biji) end
    from rata r
    join t on t.n = r.n + 1
    left join beli bl on bl.n = t.n and bl.sku = r.sku
    left join stok s on s.n = r.n and s.sku = r.sku
  )
  select r.n, t.tanggal, r.sku, round(coalesce(r.harga, h.harga), 4),
         case when r.harga is not null then 'faktur' when h.harga is not null then 'pricelist' else 'tanpa_harga' end,
         coalesce(s.dagang, 0), coalesce(s.rusak, 0), coalesce(bl.biji, 0), coalesce(bl.nilai, 0)
  from rata r
  join t on t.n = r.n
  left join stok s on s.n = r.n and s.sku = r.sku
  left join beli bl on bl.n = r.n and bl.sku = r.sku
  left join lateral (
    select hb.harga from harga_beli hb where hb.sku = r.sku and hb.berlaku_at <= t.tanggal
    order by hb.berlaku_at desc, (hb.sumber = 'PRICELIST') desc limit 1) h on r.harga is null
$$;

-- Nilai per titik: dagang, rusak, dalam perjalanan, belum ditagih, dan nilai selisih opname dalam periode titik itu
-- (selisih = fisik − sistem, jadi minus = barang hilang)
create or replace function mb.persediaan_target(p_kode char(3), p_sampai date)
returns table (n int, tanggal date, dagang numeric, rusak numeric, perjalanan numeric, belum_ditagih numeric,
               opname numeric, opname_rusak numeric)
language sql stable security definer set search_path = public, mb as $$
  with b as materialized (select * from mb.persediaan_barang(p_kode, p_sampai)),
  t as (select * from mb.persediaan_titik(p_kode, p_sampai)),
  l as materialized (select * from mb.faktur_sj_toko(p_kode)),
  tr as materialized (select * from mb.terima_sj_toko(p_kode)),
  jalan as (
    select t.n, sum((f.total - f.pajak) * x.belum / x.semua) as nilai
    from t
    join faktur f on f.kode_toko = p_kode and f.dibatalkan_at is null and f.tanggal <= t.tanggal
    cross join lateral (
      select count(*) as semua,
             count(*) filter (where not exists (
               select 1 from tr where tr.kunci = l.kunci and tr.tgl_terima <= t.tanggal
                 and (tr.tgl_batal is null or tr.tgl_batal > t.tanggal))) as belum
      from l where l.faktur_id = f.id) x
    where x.semua > 0 and x.belum > 0
    group by t.n),
  tagih as (
    select t.n, sum(pb.qty * coalesce(b.harga, 0)) as nilai
    from t
    join tr on tr.tgl_terima <= t.tanggal and (tr.tgl_batal is null or tr.tgl_batal > t.tanggal)
    join penerimaan_toko_baris pb on pb.kode_toko = p_kode and pb.no_sj = tr.no_sj
    left join b on b.n = t.n and b.sku = pb.sku
    where not exists (select 1 from l join faktur f on f.id = l.faktur_id
                      where l.kunci = tr.kunci and f.dibatalkan_at is null and f.tanggal <= t.tanggal)
    group by t.n),
  op as (
    select t.n,
           sum(coalesce(ob.selisih, ob.fisik - ob.stok_sistem, 0) * coalesce(b.harga, 0)) filter (where o.zona <> 'damaged') as biasa,
           sum(coalesce(ob.selisih, ob.fisik - ob.stok_sistem, 0) * coalesce(b.harga, 0)) filter (where o.zona = 'damaged') as rusak
    from t
    join stok_opname o on o.kode_toko = p_kode and mb.tgl_wib(coalesce(o.dibuat_at, o.hitung_at)) between t.dari and t.tanggal
    join stok_opname_baris ob on ob.kode_toko = o.kode_toko and ob.no_op = o.no_op
    left join b on b.n = t.n and b.sku = ob.sku
    where t.n > 0
    group by t.n)
  select t.n, t.tanggal,
         round(coalesce((select sum(b.dagang * coalesce(b.harga, 0)) from b where b.n = t.n), 0), 2),
         round(coalesce((select sum(b.rusak * coalesce(b.harga, 0)) from b where b.n = t.n), 0), 2),
         round(coalesce(j.nilai, 0), 2), round(coalesce(tg.nilai, 0), 2),
         round(coalesce(op.biasa, 0), 2), round(coalesce(op.rusak, 0), 2)
  from t left join jalan j on j.n = t.n left join tagih tg on tg.n = t.n left join op on op.n = t.n
$$;

-- Hitungan jurnal per titik. Akun 1301/1302/1303/2102: target = hitungan (2102 sebagai minus), buku = saldo dari jurnal
-- lain s.d. titik, nilai = penyesuaian titik ini (debit plus, kredit minus). Akun 5101/5102/5103: nilai HPP.
-- Titik 0 tidak dijurnal: hitungan per sehari sebelum mulai hanya pembanding saldo awal.
create or replace function mb.persediaan_hitung(p_kode char(3), p_sampai date)
returns table (n int, tanggal date, akun text, target numeric, buku numeric, nilai numeric)
language sql stable security definer set search_path = public, mb as $$
  with d as materialized (
    select x.tanggal, x.akun, x.debit - x.kredit as nilai
    from mb.jurnal_baris_dasar(p_kode, p_sampai) x where x.akun in ('1301', '1302', '1303', '2102')),
  tg as materialized (select * from mb.persediaan_target(p_kode, p_sampai)),
  beda as (
    select tg.n, tg.tanggal, v.akun, v.target,
           coalesce((select sum(d.nilai) from d where d.akun = v.akun and d.tanggal <= tg.tanggal), 0) as buku
    from tg cross join lateral (values ('1301', tg.dagang), ('1302', tg.rusak), ('1303', tg.perjalanan),
                                       ('2102', -tg.belum_ditagih)) v(akun, target)),
  adj as (
    select b.n, b.tanggal, b.akun, b.target, b.buku,
           case when b.n = 0 then 0
                else (b.target - b.buku) - coalesce(lag(case when b.n = 0 then 0 else b.target - b.buku end)
                                                      over (partition by b.akun order by b.n), 0) end as nilai
    from beda b),
  hpp as (select a.n, a.tanggal, -sum(a.nilai) as total from adj a where a.n > 0 group by a.n, a.tanggal)
  select a.n, a.tanggal, a.akun, a.target, a.buku, a.nilai from adj a
  union all
  select h.n, h.tanggal, x.akun, null::numeric, null::numeric, x.nilai
  from hpp h join tg on tg.n = h.n
  cross join lateral (values ('5101', h.total + tg.opname + tg.opname_rusak), ('5102', -tg.opname), ('5103', -tg.opname_rusak)) x(akun, nilai)
$$;

-- Nama bulan Indonesia
create or replace function mb.nama_bulan(d date) returns text
language sql immutable set search_path = '' as $$
  select (array['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'])
         [extract(month from d)::int] || ' ' || extract(year from d)::int
$$;

-- ---------------------------------------------------------------------
-- 5. Jurnal toko = jurnal dasar + jurnal persediaan (bila Jurnal HPP otomatis menyala)
-- ---------------------------------------------------------------------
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
$$;

-- ---------------------------------------------------------------------
-- 6. Tab Persediaan (owner & admin kantor)
-- ---------------------------------------------------------------------
-- Toko yang keuangannya aktif (disalin persis dari migrasi 31, ditambah hpp_otomatis)
create or replace function public.keuangan_toko_aktif()
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
begin
  if not mb.boleh_ap() then raise exception 'Menu Keuangan hanya untuk owner dan admin kantor.'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'kode_toko', k.kode_toko, 'nama', t.nama, 'tanggal_mulai', k.tanggal_mulai, 'akun_transfer', k.akun_transfer, 'hpp_otomatis', k.hpp_otomatis,
      'saldo_awal_ada', exists (select 1 from jurnal j where j.kode_toko = k.kode_toko and j.jenis = 'saldo_awal' and j.dibatalkan_at is null),
      'riwayat_stok_sejak', (select min(r.per_waktu) from stok_toko_riwayat r where r.kode_toko = k.kode_toko))
      order by t.urutan nulls last, k.kode_toko)
    from keuangan_toko k join toko t on t.kode = k.kode_toko), '[]'::jsonb);
end $$;

-- Ringkasan per bulan: persediaan awal + pembelian − persediaan akhir = HPP, dengan selisih opname terpisah.
-- Persediaan (bersih) = dagang + rusak + dalam perjalanan − belum ditagih. Pembanding: hitungan per sehari sebelum
-- tanggal mulai vs saldo awal akun-akun itu.
create or replace function public.keuangan_persediaan(p_kode_toko char(3), p_per date)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
begin
  if p_per is null then raise exception 'Tanggal wajib diisi.'; end if;
  return (
    with h as materialized (select * from mb.persediaan_hitung(p_kode_toko, p_per)),
    sa as (
      select coalesce(sum(b.debit - b.kredit), 0) as nilai
      from jurnal j join jurnal_baris b on b.jurnal_id = j.id
      where j.kode_toko = p_kode_toko and j.jenis = 'saldo_awal' and j.dibatalkan_at is null
        and b.akun in ('1301', '1302', '1303', '2102')),
    titik as (
      select h.n, h.tanggal,
             max(h.target) filter (where h.akun = '1301') as dagang,
             max(h.target) filter (where h.akun = '1302') as rusak,
             max(h.target) filter (where h.akun = '1303') as perjalanan,
             -max(h.target) filter (where h.akun = '2102') as belum_ditagih,
             sum(h.target) filter (where h.akun in ('1301', '1302', '1303', '2102')) as bersih,
             coalesce(sum(h.nilai) filter (where h.akun in ('5101', '5102', '5103')), 0) as hpp,
             coalesce(sum(h.nilai) filter (where h.akun = '5101'), 0) as hpp_jual,
             coalesce(sum(h.nilai) filter (where h.akun = '5102'), 0) as selisih_opname,
             coalesce(sum(h.nilai) filter (where h.akun = '5103'), 0) as selisih_rusak
      from h group by h.n, h.tanggal),
    bulan as (
      select t.*, case when t.n = 1 then (select nilai from sa) else lag(t.bersih) over (order by t.n) end as awal
      from titik t)
    select jsonb_build_object(
      'kode_toko', p_kode_toko, 'per', p_per, 'tanggal_mulai', k.tanggal_mulai, 'hpp_otomatis', k.hpp_otomatis,
      'awal_hitung', (select bersih from titik where n = 0), 'awal_saldo', (select nilai from sa),
      'awal_rinci', (select to_jsonb(t) - 'hpp' - 'hpp_jual' - 'selisih_opname' - 'selisih_rusak' from titik t where t.n = 0),
      'bulan', coalesce((select jsonb_agg(jsonb_build_object(
          'n', b.n, 'tanggal', b.tanggal, 'dari', (select dari from mb.persediaan_titik(p_kode_toko, p_per) x where x.n = b.n),
          'akhir_bulan', b.tanggal = (date_trunc('month', b.tanggal::timestamp) + interval '1 month - 1 day')::date,
          'awal', b.awal, 'pembelian', b.hpp + b.bersih - b.awal, 'akhir', b.bersih,
          'dagang', b.dagang, 'rusak', b.rusak, 'perjalanan', b.perjalanan, 'belum_ditagih', b.belum_ditagih,
          'hpp', b.hpp, 'hpp_jual', b.hpp_jual, 'selisih_opname', b.selisih_opname, 'selisih_rusak', b.selisih_rusak) order by b.n)
        from bulan b where b.n > 0), '[]'::jsonb))
  );
end $$;

-- Daftar barang per tanggal: stok, harga pokok (dan sumbernya), nilai
create or replace function public.keuangan_persediaan_barang(p_kode_toko char(3), p_per date)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
begin
  if p_per is null then raise exception 'Tanggal wajib diisi.'; end if;
  return coalesce((
    with b as (select * from mb.persediaan_barang(p_kode_toko, p_per)),
    akhir as (select * from b where b.n = (select max(n) from b))
    select jsonb_agg(jsonb_build_object(
      'sku', a.sku, 'nama', coalesce(p.nama, pt.nama), 'kategori', coalesce(p.kategori, pt.kategori),
      'satuan_masuk', p.satuan_masuk, 'rasio_isi', p.rasio_isi, 'dagang', a.dagang, 'rusak', a.rusak,
      'harga', a.harga, 'sumber', a.sumber, 'nilai', round((a.dagang + a.rusak) * coalesce(a.harga, 0), 2),
      'beli_biji', a.beli_biji, 'beli_nilai', round(a.beli_nilai, 2))
      order by (a.dagang + a.rusak) * coalesce(a.harga, 0) desc, a.sku)
    from akhir a
    left join produk p on p.sku = a.sku
    left join produk_toko pt on pt.kode_toko = p_kode_toko and pt.sku = a.sku
    where a.dagang <> 0 or a.rusak <> 0 or a.beli_biji <> 0), '[]'::jsonb);
end $$;

-- Dokumen per tanggal: faktur dalam perjalanan, faktur tanpa surat jalan, barang diterima belum ditagih, opname (nilai
-- selisih), dan penerimaan barang terbaru (untuk memilih surat jalan faktur)
create or replace function public.keuangan_persediaan_dokumen(p_kode_toko char(3), p_per date)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
begin
  if p_per is null then raise exception 'Tanggal wajib diisi.'; end if;
  return (
    with b as materialized (select * from mb.persediaan_barang(p_kode_toko, p_per)),
    t as (select * from mb.persediaan_titik(p_kode_toko, p_per)),
    l as materialized (select * from mb.faktur_sj_toko(p_kode_toko)),
    tr as materialized (select * from mb.terima_sj_toko(p_kode_toko)),
    f as (
      select f.*, s.nama as pemasok_nama, exists (select 1 from faktur_sj m where m.faktur_id = f.id) as manual,
             exists (select 1 from faktur_sj m where m.faktur_id = f.id and m.no_sj = '-') as tanpa_sj_manual
      from faktur f join pemasok s on s.id = f.pemasok_id
      where f.kode_toko = p_kode_toko and f.dibatalkan_at is null and f.tanggal <= p_per),
    fl as (
      select f.id, jsonb_agg(jsonb_build_object('no_sj', l.kunci, 'diterima', x.tgl) order by l.kunci) as sj,
             count(*) as semua, count(*) filter (where x.tgl is null) as belum
      from f join l on l.faktur_id = f.id
      left join lateral (select min(tr.tgl_terima) as tgl from tr where tr.kunci = l.kunci and tr.tgl_terima <= p_per
                           and (tr.tgl_batal is null or tr.tgl_batal > p_per)) x on true
      group by f.id)
    select jsonb_build_object(
      'perjalanan', coalesce((select jsonb_agg(jsonb_build_object(
          'id', f.id, 'nomor', f.nomor, 'tanggal', f.tanggal, 'pemasok', f.pemasok_nama, 'no_pengiriman', f.no_pengiriman,
          'manual', f.manual, 'sj', fl.sj, 'nilai', round((f.total - f.pajak) * fl.belum / fl.semua, 2)) order by f.tanggal, f.nomor)
        from f join fl on fl.id = f.id where fl.belum > 0), '[]'::jsonb),
      'tanpa_sj', coalesce((select jsonb_agg(jsonb_build_object(
          'id', f.id, 'nomor', f.nomor, 'tanggal', f.tanggal, 'pemasok', f.pemasok_nama, 'nilai', f.total - f.pajak,
          'manual', f.tanpa_sj_manual) order by f.tanggal desc, f.nomor)
        from f where not exists (select 1 from fl where fl.id = f.id)), '[]'::jsonb),
      'belum_ditagih', coalesce((select jsonb_agg(x order by x.tanggal, x.no_sj) from (
          select tr.no_sj, tr.tgl_terima as tanggal, p.supplier, sum(pb.qty) as biji,
                 round(sum(pb.qty * coalesce(b.harga, 0)), 2) as nilai,
                 count(*) filter (where b.harga is null) as tanpa_harga
          from tr
          join penerimaan_toko p on p.kode_toko = p_kode_toko and p.no_sj = tr.no_sj
          join penerimaan_toko_baris pb on pb.kode_toko = p_kode_toko and pb.no_sj = tr.no_sj
          left join b on b.n = (select max(n) from t) and b.sku = pb.sku
          where tr.tgl_terima <= p_per and (tr.tgl_batal is null or tr.tgl_batal > p_per)
            and not exists (select 1 from l join faktur f2 on f2.id = l.faktur_id
                            where l.kunci = tr.kunci and f2.dibatalkan_at is null and f2.tanggal <= p_per)
          group by tr.no_sj, tr.tgl_terima, p.supplier) x), '[]'::jsonb),
      'opname', coalesce((select jsonb_agg(x order by x.tanggal, x.no_op) from (
          select o.no_op, o.zona, mb.tgl_wib(coalesce(o.dibuat_at, o.hitung_at)) as tanggal, o.plus_qty, o.minus_qty,
                 round(sum(coalesce(ob.selisih, ob.fisik - ob.stok_sistem, 0) * coalesce(b.harga, 0)), 2) as nilai
          from stok_opname o
          join t on t.n > 0 and mb.tgl_wib(coalesce(o.dibuat_at, o.hitung_at)) between t.dari and t.tanggal
          join stok_opname_baris ob on ob.kode_toko = o.kode_toko and ob.no_op = o.no_op
          left join b on b.n = t.n and b.sku = ob.sku
          where o.kode_toko = p_kode_toko
          group by o.no_op, o.zona, o.dibuat_at, o.hitung_at, o.plus_qty, o.minus_qty) x), '[]'::jsonb),
      'penerimaan', coalesce((select jsonb_agg(jsonb_build_object('no_sj', tr.no_sj, 'tanggal', tr.tgl_terima) order by tr.tgl_terima desc, tr.no_sj)
        from tr where tr.tgl_batal is null and tr.tgl_terima between p_per - 120 and p_per), '[]'::jsonb))
  );
end $$;

-- Pilih surat jalan untuk satu faktur. p_no_sj kosong = kembali memakai No. Pengiriman faktur; ['-'] = diterima tanpa
-- surat jalan. Nomor lain harus ada di Penerimaan Barang toko itu.
create or replace function public.keuangan_persediaan_atur_sj(p_faktur_id bigint, p_no_sj text[])
returns void language plpgsql security definer set search_path = public, mb as $$
declare
  f faktur;
  v_sj text[] := coalesce((select array_agg(distinct case when btrim(x) = '-' then '-' else mb.no_sj_kunci(x) end)
                           from unnest(p_no_sj) x where nullif(btrim(x), '') is not null), '{}');
  v_salah text;
begin
  select * into f from faktur where id = p_faktur_id;
  if not found then raise exception 'Faktur tidak ditemukan.'; end if;
  perform mb.cek_keuangan(f.kode_toko);
  if f.dibatalkan_at is not null then raise exception 'Faktur ini sudah dibatalkan.'; end if;
  if '-' = any(v_sj) and cardinality(v_sj) > 1 then raise exception 'Pilih surat jalan, atau "diterima tanpa surat jalan", tidak keduanya.'; end if;
  select x into v_salah from unnest(v_sj) x
  where x <> '-' and not exists (select 1 from penerimaan_toko p where p.kode_toko = f.kode_toko and mb.no_sj_kunci(p.no_sj) = x)
  limit 1;
  if v_salah is not null then raise exception 'Surat jalan % belum ada di Penerimaan Barang toko ini.', v_salah; end if;
  delete from faktur_sj where faktur_id = p_faktur_id;
  insert into faktur_sj (faktur_id, no_sj, dibuat_oleh) select p_faktur_id, x, auth.uid() from unnest(v_sj) x;
end $$;

-- Nyalakan / matikan jurnal HPP otomatis (owner)
create or replace function public.keuangan_persediaan_atur(p_kode_toko char(3), p_otomatis boolean)
returns void language plpgsql security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko, true);
begin
  if p_otomatis is null then raise exception 'Pilihan tidak valid.'; end if;
  update keuangan_toko set hpp_otomatis = p_otomatis where kode_toko = p_kode_toko;
end $$;

-- ---------------------------------------------------------------------
-- 7. Hak eksekusi
-- ---------------------------------------------------------------------
revoke all on function mb.jurnal_baris_dasar(char, date) from public, anon, authenticated;
revoke all on function mb.jurnal_baris_toko(char, date) from public, anon, authenticated;
revoke all on function mb.no_sj_kunci(text) from public, anon, authenticated;
revoke all on function mb.akhir_hari(date) from public, anon, authenticated;
revoke all on function mb.qty_biji(numeric, text, text, int) from public, anon, authenticated;
revoke all on function mb.persediaan_titik(char, date) from public, anon, authenticated;
revoke all on function mb.faktur_sj_toko(char) from public, anon, authenticated;
revoke all on function mb.terima_sj_toko(char) from public, anon, authenticated;
revoke all on function mb.faktur_biji(char, date) from public, anon, authenticated;
revoke all on function mb.persediaan_barang(char, date) from public, anon, authenticated;
revoke all on function mb.persediaan_target(char, date) from public, anon, authenticated;
revoke all on function mb.persediaan_hitung(char, date) from public, anon, authenticated;
revoke all on function mb.nama_bulan(date) from public, anon, authenticated;
revoke all on function public.keuangan_persediaan(char, date) from public, anon;
grant execute on function public.keuangan_persediaan(char, date) to authenticated, service_role;
revoke all on function public.keuangan_persediaan_barang(char, date) from public, anon;
grant execute on function public.keuangan_persediaan_barang(char, date) to authenticated, service_role;
revoke all on function public.keuangan_persediaan_dokumen(char, date) from public, anon;
grant execute on function public.keuangan_persediaan_dokumen(char, date) to authenticated, service_role;
revoke all on function public.keuangan_persediaan_atur_sj(bigint, text[]) from public, anon;
grant execute on function public.keuangan_persediaan_atur_sj(bigint, text[]) to authenticated, service_role;
revoke all on function public.keuangan_persediaan_atur(char, boolean) from public, anon;
grant execute on function public.keuangan_persediaan_atur(char, boolean) to authenticated, service_role;
