-- =====================================================================
-- Mother Base Trizone — Keuangan Fase 3a: faktur pemasok, pembayaran, dan pembagiannya (uji coba: toko Pamulang)
--
-- Faktur masuk dari export Accurate yang dibaca di browser (web/lib/faktur.js):
--   - "Rincian Faktur Penjualan" kantor (mis. Karya Kita Bersama): pemasok = perusahaan di kepala laporan; toko dari
--     nama pelanggan lewat pelanggan_accurate ("X Special" = toko X, sama seperti surat jalan). Pelanggan toko lain
--     dilewati; pelanggan yang belum dipetakan dicatat di pelanggan_accurate lalu dilewati.
--   - "Rincian Faktur Pembelian" pemasok lain: semua faktur di file untuk toko yang dipilih.
--   Faktur yang sudah ada (pemasok + nomor sama) dilewati, jadi upload ulang aman.
-- Pembayaran dicatat sekali: dari baris transfer keluar di mutasi bank yang sudah diberi akun Utang Usaha (2101) oleh
-- admin, atau diinput (Kas Besar, Bank BCA / BTN, atau dibayar kantor pusat). AR membagi pembayaran ke faktur yang masih
-- terbuka; satu faktur boleh dibayar sebagian, sisa pembayaran boleh dibagi nanti. Tidak ada yang dihapus: pembagian,
-- pembayaran, dan faktur dibatalkan dengan alasan.
--
-- Jurnal (dihitung langsung, tidak disimpan, seperti jurnal penjualan):
--   - Faktur: Persediaan (total − PPN) dan PPN Masukan / Utang Usaha (total), tanggal faktur.
--   - Pembayaran yang tidak lewat baris bank: Utang Usaha / akun sumber. Pembayaran dari baris bank tidak dijurnal lagi:
--     baris bank itu sudah dijurnal dengan akun lawan Utang Usaha.
--   - Pembagian ke faktur hanya menentukan faktur mana yang lunas; neraca tidak berubah.
--   - Faktur dan pembayaran sebelum tanggal mulai pembukuan tidak dijurnal (termasuk saldo awal Utang Usaha).
--
-- Hak akses: owner, admin kantor, dan peran baru AR (migrasi 30). AR hanya bisa memakai fungsi di migrasi ini dan
-- keuangan_toko_aktif. Membatalkan pembayaran / faktur: owner & admin kantor.
--
-- mb.jurnal_baris_toko disalin persis dari migrasi 29 lalu ditambah faktur & pembayaran. keuangan_toko_aktif (migrasi
-- 28), keuangan_bank_atur, dan keuangan_bank_batal_upload (migrasi 29) disalin persis lalu ditambah pengecekan.
-- Semua tabel baru hanya bisa diakses lewat fungsi di bawah (RLS tanpa policy).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tabel
-- ---------------------------------------------------------------------
create table pemasok (
  id         bigint generated always as identity primary key,
  nama       text not null check (btrim(nama) <> ''),
  kunci      text generated always as (upper(regexp_replace(btrim(nama), '\s+', ' ', 'g'))) stored unique,
  dibuat_at  timestamptz not null default now()
);

create table faktur_upload (
  id             bigint generated always as identity primary key,
  kode_toko      char(3) not null references keuangan_toko(kode_toko),
  jenis          text not null check (jenis in ('penjualan', 'pembelian')),
  perusahaan     text,
  nama_file      text not null,
  jumlah         int not null,
  baru           int not null default 0,
  diupload_oleh  uuid references pengguna(id) on delete set null,
  diupload_at    timestamptz not null default now()
);
create index on faktur_upload (kode_toko, diupload_at desc);

create table faktur (
  id               bigint generated always as identity primary key,
  kode_toko        char(3) not null references keuangan_toko(kode_toko),
  pemasok_id       bigint not null references pemasok(id),
  nomor            text not null check (btrim(nomor) <> ''),
  tanggal          date not null,
  jatuh_tempo      date,
  pelanggan        text,                 -- nama pelanggan di Accurate kantor
  no_pengiriman    text,
  no_pajak         text,
  subtotal         numeric(16,2) not null,
  diskon           numeric(16,2) not null default 0 check (diskon >= 0),
  biaya            numeric(16,2) not null default 0,
  pajak            numeric(16,2) not null default 0 check (pajak >= 0),
  total            numeric(16,2) not null check (total > 0),
  upload_id        bigint references faktur_upload(id),
  dibuat_oleh      uuid references pengguna(id) on delete set null,
  dibuat_at        timestamptz not null default now(),
  dibatalkan_at    timestamptz,
  dibatalkan_oleh  uuid references pengguna(id) on delete set null,
  alasan_batal     text,
  check (pajak <= total),
  check (jatuh_tempo is null or jatuh_tempo >= tanggal)
);
create unique index faktur_nomor_aktif on faktur (pemasok_id, nomor) where dibatalkan_at is null;
create index on faktur (kode_toko, tanggal);

create table faktur_baris (
  faktur_id  bigint not null references faktur(id) on delete cascade,
  baris_ke   int not null,
  sku        text not null,
  nama       text,
  qty        numeric(14,3) not null,
  satuan     text,                         -- satuan Accurate; kosong = satuan masuk di master barang
  harga      numeric(16,2),
  diskon     numeric(16,2) not null default 0,
  total      numeric(16,2) not null,
  primary key (faktur_id, baris_ke)
);
create index on faktur_baris (sku);

create table pembayaran (
  id               bigint generated always as identity primary key,
  kode_toko        char(3) not null references keuangan_toko(kode_toko),
  pemasok_id       bigint not null references pemasok(id),
  tanggal          date not null,
  jumlah           numeric(16,2) not null check (jumlah > 0),
  akun             text not null references akun(kode) check (akun in ('1101', '1103', '1104', '3101')),
  bank_mutasi_id   bigint references bank_mutasi(id),   -- terisi = dari baris transfer keluar (tidak dijurnal lagi)
  keterangan       text,
  dibuat_oleh      uuid references pengguna(id) on delete set null,
  dibuat_at        timestamptz not null default now(),
  dibatalkan_at    timestamptz,
  dibatalkan_oleh  uuid references pengguna(id) on delete set null,
  alasan_batal     text
);
create unique index pembayaran_bank_aktif on pembayaran (bank_mutasi_id) where bank_mutasi_id is not null and dibatalkan_at is null;
create index on pembayaran (kode_toko, tanggal);

create table pembayaran_bagi (
  id               bigint generated always as identity primary key,
  pembayaran_id    bigint not null references pembayaran(id),
  faktur_id        bigint not null references faktur(id),
  jumlah           numeric(16,2) not null check (jumlah > 0),
  dibuat_oleh      uuid references pengguna(id) on delete set null,
  dibuat_at        timestamptz not null default now(),
  dibatalkan_at    timestamptz,
  dibatalkan_oleh  uuid references pengguna(id) on delete set null,
  alasan_batal     text
);
create index on pembayaran_bagi (pembayaran_id);
create index on pembayaran_bagi (faktur_id);

alter table pemasok enable row level security;
alter table faktur_upload enable row level security;
alter table faktur enable row level security;
alter table faktur_baris enable row level security;
alter table pembayaran enable row level security;
alter table pembayaran_bagi enable row level security;

-- ---------------------------------------------------------------------
-- 2. Hak akses dan hitungan bantu
-- ---------------------------------------------------------------------
create or replace function mb.boleh_ap() returns boolean
language sql stable security definer set search_path = public as $$
  -- dibandingkan sebagai teks: nilai enum ar (migrasi 030) tidak perlu sudah di-commit saat fungsi dibuat
  select coalesce(mb.peran_saya()::text in ('owner', 'admin_kantor', 'ar'), false)
$$;

-- Toko harus aktif di keuangan_toko; p_admin = hanya owner & admin kantor (pembatalan pembayaran / faktur).
create or replace function mb.cek_ap(p_kode char(3), p_admin boolean default false) returns keuangan_toko
language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko;
begin
  if not mb.boleh_ap() then raise exception 'Faktur & Pembayaran hanya untuk owner, admin kantor, dan AR.'; end if;
  if p_admin and not mb.boleh_keuangan() then raise exception 'Hanya owner dan admin kantor yang boleh membatalkan ini.'; end if;
  select * into k from keuangan_toko where kode_toko = p_kode;
  if not found then raise exception 'Keuangan toko % belum aktif.', p_kode; end if;
  return k;
end $$;

-- Jumlah yang sudah dibagi (pembagian yang tidak dibatalkan)
create or replace function mb.faktur_dibayar(p_faktur bigint) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(jumlah), 0) from pembayaran_bagi where faktur_id = p_faktur and dibatalkan_at is null
$$;
create or replace function mb.bayar_dibagi(p_bayar bigint) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(jumlah), 0) from pembayaran_bagi where pembayaran_id = p_bayar and dibatalkan_at is null
$$;

-- Toko yang keuangannya aktif (disalin dari migrasi 28; AR juga boleh melihat daftar tokonya)
create or replace function public.keuangan_toko_aktif()
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
begin
  if not mb.boleh_ap() then raise exception 'Menu Keuangan hanya untuk owner dan admin kantor.'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'kode_toko', k.kode_toko, 'nama', t.nama, 'tanggal_mulai', k.tanggal_mulai, 'akun_transfer', k.akun_transfer,
      'saldo_awal_ada', exists (select 1 from jurnal j where j.kode_toko = k.kode_toko and j.jenis = 'saldo_awal' and j.dibatalkan_at is null),
      'riwayat_stok_sejak', (select min(r.per_waktu) from stok_toko_riwayat r where r.kode_toko = k.kode_toko))
      order by t.urutan nulls last, k.kode_toko)
    from keuangan_toko k join toko t on t.kode = k.kode_toko), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- 3. Jurnal: faktur & pembayaran ditambahkan (sisanya sama persis dengan migrasi 29)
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
-- 4. Bank: baris yang sudah dicatat sebagai pembayaran pemasok tidak boleh diubah / dibatalkan
--    (disalin persis dari migrasi 29, lalu ditambah pengecekan)
-- ---------------------------------------------------------------------
create or replace function public.keuangan_bank_atur(p_kode_toko char(3), p_ids bigint[], p_lawan text)
returns int language plpgsql security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
  a akun;
  v_n int;
begin
  if coalesce(cardinality(p_ids), 0) = 0 then raise exception 'Pilih baris mutasinya dulu.'; end if;
  if exists (select 1 from pembayaran y where y.bank_mutasi_id = any(p_ids) and y.dibatalkan_at is null) then
    raise exception 'Baris ini sudah dicatat sebagai pembayaran pemasok. Batalkan dulu pembayarannya di tab Faktur & Pembayaran.';
  end if;
  if p_lawan is not null and p_lawan <> 'KASIR' then
    select * into a from akun where kode = p_lawan;
    if not found then raise exception 'Akun % tidak ada.', p_lawan; end if;
    if not a.aktif then raise exception 'Akun % (%) tidak aktif.', a.kode, a.nama; end if;
    if a.kode = '1199' then raise exception 'Pilih akun yang sebenarnya; 1199 hanya untuk baris yang belum diberi akun.'; end if;
    if exists (select 1 from bank_mutasi m where m.id = any(p_ids) and m.akun = p_lawan) then
      raise exception 'Akun lawan tidak boleh rekening itu sendiri. Pindah dana ke rekening lain: pilih 1105 Pindah Dana Antar Rekening.';
    end if;
  end if;
  if p_lawan = 'KASIR' and exists (select 1 from bank_mutasi m where m.id = any(p_ids) and m.masuk = 0) then
    raise exception 'Tanda "sudah dicatat dari kasir" hanya untuk uang masuk.';
  end if;
  update bank_mutasi m
  set lawan = case when p_lawan = 'KASIR' then null else p_lawan end, kasir = coalesce(p_lawan = 'KASIR', false), aturan_id = null,
      diatur_oleh = case when p_lawan is null then null else auth.uid() end, diatur_at = case when p_lawan is null then null else now() end
  where m.kode_toko = p_kode_toko and m.id = any(p_ids) and not m.batal;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'Baris mutasi tidak ditemukan.'; end if;
  if p_lawan is null then perform mb.terapkan_aturan_bank(p_kode_toko); end if;
  return v_n;
end $$;

create or replace function public.keuangan_bank_batal_upload(p_upload_id bigint, p_alasan text)
returns void language plpgsql security definer set search_path = public, mb as $$
declare
  u bank_upload;
begin
  select * into u from bank_upload where id = p_upload_id;
  if not found then raise exception 'Upload tidak ditemukan.'; end if;
  perform mb.cek_keuangan(u.kode_toko, true);
  if u.dibatalkan_at is not null then raise exception 'Upload ini sudah dibatalkan.'; end if;
  if coalesce(btrim(p_alasan), '') = '' then raise exception 'Alasan pembatalan wajib diisi.'; end if;
  if exists (select 1 from pembayaran y join bank_mutasi m on m.id = y.bank_mutasi_id
             where m.upload_id = p_upload_id and y.dibatalkan_at is null) then
    raise exception 'Ada baris di upload ini yang sudah dicatat sebagai pembayaran pemasok. Batalkan dulu pembayarannya di tab Faktur & Pembayaran.';
  end if;
  update bank_upload set dibatalkan_at = now(), dibatalkan_oleh = auth.uid(), alasan_batal = btrim(p_alasan) where id = p_upload_id;
  update bank_mutasi set batal = true where upload_id = p_upload_id;
end $$;

-- ---------------------------------------------------------------------
-- 5. Upload faktur
-- ---------------------------------------------------------------------
-- p_file = { jenis: 'penjualan' | 'pembelian', perusahaan, nama_file, faktur: [{ no, tanggal, jatuh_tempo, pelanggan, pemasok,
--            no_pengiriman, no_pajak, subtotal, diskon, biaya, pajak, total, items: [{ kode, nama, qty, satuan, harga, diskon, total }] }] }
create or replace function public.keuangan_faktur_upload(p_kode_toko char(3), p_file jsonb)
returns jsonb language plpgsql security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_ap(p_kode_toko);
  v_jenis text := p_file->>'jenis';
  v_pt text := nullif(btrim(regexp_replace(coalesce(p_file->>'perusahaan', ''), '\s+', ' ', 'g')), '');
  v_upload bigint;
  v_jumlah int;
  v_baru int := 0;
  v_ada int := 0;
  v_lain int := 0;
  v_sebelum int := 0;
  v_belum text[] := '{}';
  v_beda jsonb := '[]'::jsonb;
  v_nama_pemasok text;
  v_pemasok bigint;
  v_toko char(3);
  v_id bigint;
  v_no text;
  v_tgl date;
  v_jt date;
  v_total numeric;
  v_pajak numeric;
  v_lama faktur;
  v_pel text;
  x jsonb;
  i int := 0;
begin
  if v_jenis is null or v_jenis not in ('penjualan', 'pembelian') then raise exception 'Jenis laporan faktur tidak dikenal.'; end if;
  if jsonb_typeof(p_file->'faktur') is distinct from 'array' or jsonb_array_length(p_file->'faktur') = 0 then
    raise exception 'File tidak berisi faktur.';
  end if;
  v_jumlah := jsonb_array_length(p_file->'faktur');
  if v_jumlah > 5000 then raise exception 'File terlalu besar (lebih dari 5.000 faktur). Export per bulan.'; end if;
  if v_jenis = 'penjualan' and v_pt is null then raise exception 'Nama perusahaan (pemasok) di kepala laporan tidak terbaca.'; end if;

  -- Periksa semua faktur dulu: satu yang salah membatalkan seluruh upload
  for x in select * from jsonb_array_elements(p_file->'faktur') loop
    i := i + 1;
    v_no := nullif(btrim(x->>'no'), '');
    if v_no is null then raise exception 'Faktur ke-% tanpa nomor.', i; end if;
    begin
      v_tgl := (x->>'tanggal')::date;
      v_jt := nullif(x->>'jatuh_tempo', '')::date;
      v_total := (x->>'total')::numeric;
      v_pajak := coalesce(nullif(x->>'pajak', '')::numeric, 0);
    exception when others then raise exception 'Faktur %: tanggal atau angka tidak terbaca.', v_no;
    end;
    if v_tgl is null then raise exception 'Faktur %: tanggal kosong.', v_no; end if;
    if v_tgl > mb.tgl_wib(now()) + 1 then raise exception 'Faktur %: tanggal % belum terjadi.', v_no, to_char(v_tgl, 'DD-MM-YYYY'); end if;
    if v_jt is not null and v_jt < v_tgl then raise exception 'Faktur %: jatuh tempo sebelum tanggal faktur.', v_no; end if;
    if v_total is null or v_total <= 0 then raise exception 'Faktur %: total harus lebih dari 0.', v_no; end if;
    if v_pajak < 0 or v_pajak > v_total then raise exception 'Faktur %: PPN tidak valid.', v_no; end if;
    if v_total <> round(v_total, 2) then raise exception 'Faktur %: total maksimal 2 angka di belakang koma.', v_no; end if;
    if jsonb_typeof(x->'items') is distinct from 'array' or jsonb_array_length(x->'items') = 0 then
      raise exception 'Faktur %: tidak ada barang.', v_no;
    end if;
    if exists (select 1 from jsonb_array_elements(x->'items') it
               where nullif(btrim(it->>'kode'), '') is null or (it->>'qty') is null or (it->>'total') is null) then
      raise exception 'Faktur %: ada barang tanpa kode, kuantitas, atau total harga.', v_no;
    end if;
    if v_jenis = 'penjualan' and nullif(btrim(x->>'pelanggan'), '') is null then raise exception 'Faktur %: pelanggan kosong.', v_no; end if;
    if v_jenis = 'pembelian' and nullif(btrim(x->>'pemasok'), '') is null then raise exception 'Faktur %: pemasok kosong.', v_no; end if;
  end loop;
  if (select count(distinct btrim(e->>'no')) from jsonb_array_elements(p_file->'faktur') e) <> v_jumlah then
    raise exception 'Ada nomor faktur yang muncul lebih dari sekali di file.';
  end if;

  insert into faktur_upload (kode_toko, jenis, perusahaan, nama_file, jumlah, diupload_oleh)
  values (p_kode_toko, v_jenis, v_pt, left(coalesce(nullif(btrim(p_file->>'nama_file'), ''), 'faktur'), 200), v_jumlah, auth.uid())
  returning id into v_upload;

  for x in select * from jsonb_array_elements(p_file->'faktur') loop
    v_no := btrim(x->>'no');
    -- Toko: laporan penjualan kantor → dari nama pelanggan; laporan pembelian → toko yang dipilih
    if v_jenis = 'penjualan' then
      v_pel := btrim(regexp_replace(x->>'pelanggan', '\s+', ' ', 'g'));
      insert into pelanggan_accurate (nama) values (v_pel) on conflict (nama) do nothing;
      select kode_toko into v_toko from pelanggan_accurate where nama = v_pel;
      if v_toko is null then
        if not v_pel = any(v_belum) then v_belum := v_belum || v_pel; end if;
        continue;
      end if;
      if v_toko <> p_kode_toko then v_lain := v_lain + 1; continue; end if;
      v_nama_pemasok := v_pt;
    else
      v_pel := null;
      v_nama_pemasok := btrim(regexp_replace(x->>'pemasok', '\s+', ' ', 'g'));
    end if;
    insert into pemasok (nama) values (v_nama_pemasok) on conflict (kunci) do nothing;
    select id into v_pemasok from pemasok where kunci = upper(v_nama_pemasok);

    select * into v_lama from faktur where pemasok_id = v_pemasok and nomor = v_no and dibatalkan_at is null;
    if found then
      if v_lama.kode_toko <> p_kode_toko or v_lama.total <> (x->>'total')::numeric or v_lama.tanggal <> (x->>'tanggal')::date then
        v_beda := v_beda || jsonb_build_object('no', v_no, 'toko', v_lama.kode_toko, 'tanggal_lama', v_lama.tanggal, 'total_lama', v_lama.total,
                                               'tanggal_baru', (x->>'tanggal')::date, 'total_baru', (x->>'total')::numeric);
      else
        v_ada := v_ada + 1;
      end if;
      continue;
    end if;

    insert into faktur (kode_toko, pemasok_id, nomor, tanggal, jatuh_tempo, pelanggan, no_pengiriman, no_pajak,
                        subtotal, diskon, biaya, pajak, total, upload_id, dibuat_oleh)
    values (p_kode_toko, v_pemasok, v_no, (x->>'tanggal')::date, nullif(x->>'jatuh_tempo', '')::date, v_pel,
            nullif(btrim(x->>'no_pengiriman'), ''), nullif(btrim(x->>'no_pajak'), ''),
            round(coalesce(nullif(x->>'subtotal', '')::numeric, (x->>'total')::numeric), 2), round(abs(coalesce(nullif(x->>'diskon', '')::numeric, 0)), 2),
            round(coalesce(nullif(x->>'biaya', '')::numeric, 0), 2), round(coalesce(nullif(x->>'pajak', '')::numeric, 0), 2),
            (x->>'total')::numeric, v_upload, auth.uid())
    returning id into v_id;
    insert into faktur_baris (faktur_id, baris_ke, sku, nama, qty, satuan, harga, diskon, total)
    select v_id, o::int, upper(btrim(it->>'kode')), nullif(btrim(it->>'nama'), ''), (it->>'qty')::numeric, nullif(btrim(it->>'satuan'), ''),
           round(nullif(it->>'harga', '')::numeric, 2), round(coalesce(nullif(it->>'diskon', '')::numeric, 0), 2), round((it->>'total')::numeric, 2)
    from jsonb_array_elements(x->'items') with ordinality t(it, o);
    v_baru := v_baru + 1;
    if (x->>'tanggal')::date < k.tanggal_mulai then v_sebelum := v_sebelum + 1; end if;
  end loop;

  if v_baru = 0 then delete from faktur_upload where id = v_upload; v_upload := null;
  else update faktur_upload set baru = v_baru where id = v_upload; end if;
  return jsonb_build_object('upload_id', v_upload, 'jumlah', v_jumlah, 'baru', v_baru, 'sudah_ada', v_ada, 'toko_lain', v_lain,
    'belum_dipetakan', to_jsonb(v_belum), 'berbeda', v_beda, 'sebelum_mulai', v_sebelum, 'tanggal_mulai', k.tanggal_mulai);
end $$;

-- ---------------------------------------------------------------------
-- 6. Pembagian pembayaran ke faktur
-- ---------------------------------------------------------------------
-- p_bagi = [{ faktur_id, jumlah }]. Faktur harus milik toko & pemasok yang sama, jumlah tidak melebihi sisa faktur, dan
-- total tidak melebihi sisa pembayaran yang belum dibagi.
create or replace function mb.ap_bagi(p_bayar bigint, p_bagi jsonb) returns int
language plpgsql security definer set search_path = public, mb as $$
declare
  y pembayaran;
  f faktur;
  x jsonb;
  v_n int := 0;
  v_jml numeric;
  v_total numeric := 0;
begin
  if p_bagi is null or jsonb_typeof(p_bagi) = 'null' then return 0; end if;
  if jsonb_typeof(p_bagi) <> 'array' then raise exception 'Pembagian tidak valid.'; end if;
  select * into y from pembayaran where id = p_bayar for update;
  if not found or y.dibatalkan_at is not null then raise exception 'Pembayaran tidak ditemukan atau sudah dibatalkan.'; end if;
  for x in select * from jsonb_array_elements(p_bagi) loop
    v_jml := nullif(x->>'jumlah', '')::numeric;
    if v_jml is null or v_jml = 0 then continue; end if;
    if v_jml < 0 then raise exception 'Jumlah pembagian tidak boleh minus.'; end if;
    if v_jml <> round(v_jml, 2) then raise exception 'Jumlah pembagian maksimal 2 angka di belakang koma.'; end if;
    select * into f from faktur where id = nullif(x->>'faktur_id', '')::bigint for update;
    if not found then raise exception 'Faktur tidak ditemukan.'; end if;
    if f.dibatalkan_at is not null then raise exception 'Faktur % sudah dibatalkan.', f.nomor; end if;
    if f.kode_toko <> y.kode_toko or f.pemasok_id <> y.pemasok_id then
      raise exception 'Faktur % bukan dari pemasok / toko pembayaran ini.', f.nomor;
    end if;
    if v_jml > f.total - mb.faktur_dibayar(f.id) then
      raise exception 'Pembagian ke faktur % (%) melebihi sisa tagihannya (%).', f.nomor,
        to_char(v_jml, 'FM999G999G999G990D00'), to_char(f.total - mb.faktur_dibayar(f.id), 'FM999G999G999G990D00');
    end if;
    insert into pembayaran_bagi (pembayaran_id, faktur_id, jumlah, dibuat_oleh) values (y.id, f.id, v_jml, auth.uid());
    v_n := v_n + 1;
    v_total := v_total + v_jml;
  end loop;
  if mb.bayar_dibagi(y.id) > y.jumlah then
    raise exception 'Jumlah yang dibagi (%) melebihi sisa pembayaran yang belum dibagi.', to_char(v_total, 'FM999G999G999G990D00');
  end if;
  return v_n;
end $$;

-- Catat pembayaran: p = { pemasok_id, tanggal, jumlah, akun, keterangan, bank_mutasi_id, bagi: [{ faktur_id, jumlah }] }.
-- Dari baris bank: tanggal, jumlah, dan rekening diambil dari baris itu (baris harus berakun lawan Utang Usaha 2101).
create or replace function public.keuangan_ap_catat_bayar(p_kode_toko char(3), p jsonb)
returns bigint language plpgsql security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_ap(p_kode_toko);
  v_pemasok bigint := nullif(p->>'pemasok_id', '')::bigint;
  v_bank bigint := nullif(p->>'bank_mutasi_id', '')::bigint;
  v_tgl date := nullif(p->>'tanggal', '')::date;
  v_jml numeric := nullif(p->>'jumlah', '')::numeric;
  v_akun text := nullif(p->>'akun', '');
  m bank_mutasi;
  v_id bigint;
begin
  if not exists (select 1 from pemasok where id = v_pemasok) then raise exception 'Pilih pemasoknya dulu.'; end if;
  if v_bank is not null then
    select * into m from bank_mutasi where id = v_bank for update;
    if not found or m.kode_toko <> p_kode_toko or m.batal then raise exception 'Baris mutasi bank tidak ditemukan.'; end if;
    if m.keluar <= 0 or m.lawan is distinct from '2101' then
      raise exception 'Baris mutasi bank ini bukan transfer keluar berakun Utang Usaha. Minta admin memberi akun 2101 di tab Bank.';
    end if;
    if exists (select 1 from pembayaran where bank_mutasi_id = v_bank and dibatalkan_at is null) then
      raise exception 'Baris mutasi bank ini sudah dicatat sebagai pembayaran.';
    end if;
    if v_jml is not null and v_jml <> m.keluar then raise exception 'Jumlah harus sama dengan transfer di mutasi bank.'; end if;
    v_tgl := m.tanggal; v_jml := m.keluar; v_akun := m.akun;
    -- Baris itu dikunci sebagai pilihan orang: aturan kata kunci tidak mengubahnya lagi
    update bank_mutasi set diatur_at = now(), diatur_oleh = auth.uid(), aturan_id = null where id = v_bank;
  else
    if v_tgl is null then raise exception 'Tanggal pembayaran wajib diisi.'; end if;
    if v_tgl > mb.tgl_wib(now()) then raise exception 'Tanggal pembayaran belum terjadi.'; end if;
    if v_jml is null or v_jml <= 0 then raise exception 'Jumlah pembayaran harus lebih dari 0.'; end if;
    if v_jml <> round(v_jml, 2) then raise exception 'Jumlah maksimal 2 angka di belakang koma.'; end if;
    if coalesce(v_akun, '') not in ('1101', '1103', '1104', '3101') then
      raise exception 'Pilih sumber pembayaran: Kas Besar, Bank BCA, Bank BTN, atau dibayar kantor pusat.';
    end if;
  end if;
  insert into pembayaran (kode_toko, pemasok_id, tanggal, jumlah, akun, bank_mutasi_id, keterangan, dibuat_oleh)
  values (p_kode_toko, v_pemasok, v_tgl, v_jml, v_akun, v_bank, left(nullif(btrim(p->>'keterangan'), ''), 300), auth.uid())
  returning id into v_id;
  perform mb.ap_bagi(v_id, p->'bagi');
  return v_id;
end $$;

-- Bagi sisa pembayaran ke faktur
create or replace function public.keuangan_ap_bagi(p_pembayaran_id bigint, p_bagi jsonb)
returns int language plpgsql security definer set search_path = public, mb as $$
declare
  y pembayaran;
begin
  select * into y from pembayaran where id = p_pembayaran_id;
  if not found then raise exception 'Pembayaran tidak ditemukan.'; end if;
  perform mb.cek_ap(y.kode_toko);
  if jsonb_typeof(coalesce(p_bagi, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_bagi, '[]'::jsonb)) = 0 then
    raise exception 'Pilih faktur yang dibayar.';
  end if;
  return mb.ap_bagi(p_pembayaran_id, p_bagi);
end $$;

-- Batalkan satu pembagian (salah bagi): faktur kembali terbuka, sisa pembayaran bisa dibagi ulang
create or replace function public.keuangan_ap_batal_bagi(p_bagi_id bigint, p_alasan text)
returns void language plpgsql security definer set search_path = public, mb as $$
declare
  b pembayaran_bagi;
begin
  select * into b from pembayaran_bagi where id = p_bagi_id;
  if not found then raise exception 'Pembagian tidak ditemukan.'; end if;
  perform mb.cek_ap((select kode_toko from pembayaran where id = b.pembayaran_id));
  if b.dibatalkan_at is not null then raise exception 'Pembagian ini sudah dibatalkan.'; end if;
  if coalesce(btrim(p_alasan), '') = '' then raise exception 'Alasan pembatalan wajib diisi.'; end if;
  update pembayaran_bagi set dibatalkan_at = now(), dibatalkan_oleh = auth.uid(), alasan_batal = btrim(p_alasan) where id = p_bagi_id;
end $$;

-- Batalkan pembayaran (owner & admin kantor): pembagiannya ikut dibatalkan; baris bank kembali bisa dicatat
create or replace function public.keuangan_ap_batal_bayar(p_pembayaran_id bigint, p_alasan text)
returns void language plpgsql security definer set search_path = public, mb as $$
declare
  y pembayaran;
begin
  select * into y from pembayaran where id = p_pembayaran_id;
  if not found then raise exception 'Pembayaran tidak ditemukan.'; end if;
  perform mb.cek_ap(y.kode_toko, true);
  if y.dibatalkan_at is not null then raise exception 'Pembayaran ini sudah dibatalkan.'; end if;
  if coalesce(btrim(p_alasan), '') = '' then raise exception 'Alasan pembatalan wajib diisi.'; end if;
  update pembayaran_bagi set dibatalkan_at = now(), dibatalkan_oleh = auth.uid(), alasan_batal = 'Pembayaran dibatalkan: ' || btrim(p_alasan)
  where pembayaran_id = p_pembayaran_id and dibatalkan_at is null;
  update pembayaran set dibatalkan_at = now(), dibatalkan_oleh = auth.uid(), alasan_batal = btrim(p_alasan) where id = p_pembayaran_id;
end $$;

-- Batalkan faktur (owner & admin kantor), mis. faktur salah toko atau diubah di Accurate lalu diupload ulang.
-- Pembagian ke faktur ini harus dibatalkan dulu.
create or replace function public.keuangan_ap_batal_faktur(p_faktur_id bigint, p_alasan text)
returns void language plpgsql security definer set search_path = public, mb as $$
declare
  f faktur;
begin
  select * into f from faktur where id = p_faktur_id;
  if not found then raise exception 'Faktur tidak ditemukan.'; end if;
  perform mb.cek_ap(f.kode_toko, true);
  if f.dibatalkan_at is not null then raise exception 'Faktur ini sudah dibatalkan.'; end if;
  if coalesce(btrim(p_alasan), '') = '' then raise exception 'Alasan pembatalan wajib diisi.'; end if;
  if mb.faktur_dibayar(f.id) > 0 then raise exception 'Faktur ini sudah dibayar sebagian / lunas. Batalkan dulu pembagian pembayarannya.'; end if;
  update faktur set dibatalkan_at = now(), dibatalkan_oleh = auth.uid(), alasan_batal = btrim(p_alasan) where id = p_faktur_id;
end $$;

-- Hubungkan pembayaran yang diinput dengan baris transfer keluar di mutasi bank yang baru diupload. Pembayaran itu
-- tidak dijurnal lagi (baris bank sudah menjurnal Utang Usaha); tanggalnya ikut tanggal mutasi.
create or replace function public.keuangan_ap_hubung_bank(p_pembayaran_id bigint, p_bank_mutasi_id bigint)
returns void language plpgsql security definer set search_path = public, mb as $$
declare
  y pembayaran;
  m bank_mutasi;
begin
  select * into y from pembayaran where id = p_pembayaran_id for update;
  if not found then raise exception 'Pembayaran tidak ditemukan.'; end if;
  perform mb.cek_ap(y.kode_toko);
  if y.dibatalkan_at is not null then raise exception 'Pembayaran ini sudah dibatalkan.'; end if;
  if y.bank_mutasi_id is not null then raise exception 'Pembayaran ini sudah terhubung dengan mutasi bank.'; end if;
  select * into m from bank_mutasi where id = p_bank_mutasi_id for update;
  if not found or m.kode_toko <> y.kode_toko or m.batal then raise exception 'Baris mutasi bank tidak ditemukan.'; end if;
  if m.keluar <= 0 or m.lawan is distinct from '2101' then
    raise exception 'Baris mutasi bank ini bukan transfer keluar berakun Utang Usaha. Minta admin memberi akun 2101 di tab Bank.';
  end if;
  if m.akun <> y.akun then raise exception 'Rekening berbeda: pembayaran dicatat dari %, mutasi dari %.',
    (select nama from akun where kode = y.akun), (select nama from akun where kode = m.akun); end if;
  if m.keluar <> y.jumlah then raise exception 'Jumlah berbeda: pembayaran %, transfer %.',
    to_char(y.jumlah, 'FM999G999G999G990D00'), to_char(m.keluar, 'FM999G999G999G990D00'); end if;
  if exists (select 1 from pembayaran where bank_mutasi_id = p_bank_mutasi_id and dibatalkan_at is null) then
    raise exception 'Baris mutasi bank ini sudah dicatat sebagai pembayaran.';
  end if;
  update pembayaran set bank_mutasi_id = p_bank_mutasi_id, tanggal = m.tanggal where id = p_pembayaran_id;
  update bank_mutasi set diatur_at = now(), diatur_oleh = auth.uid(), aturan_id = null where id = p_bank_mutasi_id;
end $$;

-- ---------------------------------------------------------------------
-- 7. Daftar & ringkasan
-- ---------------------------------------------------------------------
-- Ringkasan per pemasok per tanggal p_per (umur dari tanggal faktur). Owner & admin kantor juga mendapat saldo buku
-- Utang Usaha untuk dicocokkan.
create or replace function public.keuangan_ap_ringkas(p_kode_toko char(3), p_per date default null)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_ap(p_kode_toko);
  v_per date := coalesce(p_per, mb.tgl_wib(now()));
  v_buku numeric;
begin
  if mb.boleh_keuangan() then
    select coalesce(sum(b.kredit - b.debit), 0) into v_buku from mb.jurnal_baris_toko(p_kode_toko, v_per) b where b.akun = '2101';
  end if;
  return (
    with f as (
      select f.*, f.total - mb.faktur_dibayar(f.id) as sisa, v_per - f.tanggal as umur
      from faktur f where f.kode_toko = p_kode_toko and f.dibatalkan_at is null and f.tanggal <= v_per
    ),
    y as (
      select y.*, y.jumlah - mb.bayar_dibagi(y.id) as belum
      from pembayaran y where y.kode_toko = p_kode_toko and y.dibatalkan_at is null and y.tanggal <= v_per
    ),
    s as (
      select p.id, p.nama,
        (select count(*) from f where f.pemasok_id = p.id and f.sisa > 0) as faktur_terbuka,
        (select coalesce(sum(total), 0) from f where f.pemasok_id = p.id) as total_faktur,
        (select coalesce(sum(sisa), 0) from f where f.pemasok_id = p.id) as sisa,
        (select coalesce(sum(sisa), 0) from f where f.pemasok_id = p.id and f.umur <= 30) as u0_30,
        (select coalesce(sum(sisa), 0) from f where f.pemasok_id = p.id and f.umur between 31 and 60) as u31_60,
        (select coalesce(sum(sisa), 0) from f where f.pemasok_id = p.id and f.umur between 61 and 90) as u61_90,
        (select coalesce(sum(sisa), 0) from f where f.pemasok_id = p.id and f.umur > 90) as u90,
        (select coalesce(sum(sisa), 0) from f where f.pemasok_id = p.id and f.jatuh_tempo < v_per) as lewat_tempo,
        (select coalesce(sum(belum), 0) from y where y.pemasok_id = p.id) as belum_dibagi,
        (select coalesce(sum(jumlah), 0) from y where y.pemasok_id = p.id) as total_bayar
      from pemasok p
      where exists (select 1 from faktur x where x.pemasok_id = p.id and x.kode_toko = p_kode_toko)
         or exists (select 1 from pembayaran x where x.pemasok_id = p.id and x.kode_toko = p_kode_toko)
    )
    select jsonb_build_object(
      'kode_toko', p_kode_toko, 'per', v_per, 'tanggal_mulai', k.tanggal_mulai, 'keuangan', mb.boleh_keuangan(),
      'pemasok', coalesce((select jsonb_agg(to_jsonb(s) || jsonb_build_object('hutang_bersih', s.sisa - s.belum_dibagi) order by s.nama) from s), '[]'::jsonb),
      'semua_pemasok', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'nama', p.nama) order by p.nama) from pemasok p), '[]'::jsonb),
      'bank_belum_dicatat', (select count(*) from bank_mutasi m
        where m.kode_toko = p_kode_toko and not m.batal and m.keluar > 0 and m.lawan = '2101'
          and not exists (select 1 from pembayaran x where x.bank_mutasi_id = m.id and x.dibatalkan_at is null)),
      -- Pencocokan (owner & admin): saldo buku Utang Usaha vs sisa faktur − pembayaran belum dibagi, dan saldo awal Utang Usaha
      -- vs utang per tanggal mulai (faktur − pembayaran sebelum tanggal mulai; tidak berubah walau faktur lama dibayar kemudian)
      'utang_buku', v_buku,
      'utang_per_mulai', case when mb.boleh_keuangan() then
        (select coalesce(sum(total), 0) from f where f.tanggal < k.tanggal_mulai) - (select coalesce(sum(jumlah), 0) from y where y.tanggal < k.tanggal_mulai) end,
      'saldo_awal_utang', case when mb.boleh_keuangan() then
        (select coalesce(sum(b.kredit - b.debit), 0) from jurnal j join jurnal_baris b on b.jurnal_id = j.id
         where j.kode_toko = p_kode_toko and j.jenis = 'saldo_awal' and j.dibatalkan_at is null and b.akun = '2101') end,
      'upload', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'jenis', u.jenis, 'perusahaan', u.perusahaan, 'nama_file', u.nama_file,
          'jumlah', u.jumlah, 'baru', u.baru, 'diupload_at', u.diupload_at, 'oleh', (select nama from pengguna where id = u.diupload_oleh))
          order by u.diupload_at desc)
        from (select * from faktur_upload where kode_toko = p_kode_toko order by diupload_at desc limit 20) u), '[]'::jsonb))
  );
end $$;

-- Daftar faktur. p_status: 'terbuka' (belum / sebagian) | 'lunas' | 'semua' | 'batal'
create or replace function public.keuangan_ap_faktur(p_kode_toko char(3), p_status text default 'terbuka', p_pemasok_id bigint default null,
                                                     p_dari date default null, p_sampai date default null)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_ap(p_kode_toko);
begin
  if coalesce(p_status, '') not in ('terbuka', 'lunas', 'semua', 'batal') then raise exception 'Status tidak dikenal.'; end if;
  return coalesce((
    with f as (
      select f.*, mb.faktur_dibayar(f.id) as dibayar from faktur f
      where f.kode_toko = p_kode_toko and (p_pemasok_id is null or f.pemasok_id = p_pemasok_id)
        and (p_dari is null or f.tanggal >= p_dari) and (p_sampai is null or f.tanggal <= p_sampai)
        and (p_status = 'batal') = (f.dibatalkan_at is not null)
    )
    select jsonb_agg(jsonb_build_object(
      'id', f.id, 'nomor', f.nomor, 'tanggal', f.tanggal, 'jatuh_tempo', f.jatuh_tempo, 'pemasok_id', f.pemasok_id, 'pemasok', s.nama,
      'pelanggan', f.pelanggan, 'no_pengiriman', f.no_pengiriman, 'subtotal', f.subtotal, 'diskon', f.diskon, 'biaya', f.biaya, 'pajak', f.pajak,
      'total', f.total, 'dibayar', f.dibayar, 'sisa', f.total - f.dibayar,
      'status', case when f.dibayar = 0 then 'belum' when f.dibayar < f.total then 'sebagian' else 'lunas' end,
      'sebelum_mulai', f.tanggal < k.tanggal_mulai, 'jumlah_barang', (select count(*) from faktur_baris b where b.faktur_id = f.id),
      'dibatalkan_at', f.dibatalkan_at, 'alasan_batal', f.alasan_batal)
      order by f.tanggal, f.nomor)
    from (select * from f
          where p_status in ('semua', 'batal') or (p_status = 'terbuka' and f.dibayar < f.total) or (p_status = 'lunas' and f.dibayar >= f.total)
          order by f.tanggal desc, f.nomor desc limit 3000) f
    join pemasok s on s.id = f.pemasok_id), '[]'::jsonb);
end $$;

-- Rincian satu faktur: barang dan pembayaran yang dibagi ke faktur itu (termasuk yang dibatalkan)
create or replace function public.keuangan_ap_faktur_detail(p_faktur_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  f faktur;
begin
  select * into f from faktur where id = p_faktur_id;
  if not found then raise exception 'Faktur tidak ditemukan.'; end if;
  perform mb.cek_ap(f.kode_toko);
  return to_jsonb(f) || jsonb_build_object(
    'pemasok', (select nama from pemasok where id = f.pemasok_id), 'dibayar', mb.faktur_dibayar(f.id),
    'dibuat_oleh_nama', (select nama from pengguna where id = f.dibuat_oleh),
    'barang', coalesce((select jsonb_agg(jsonb_build_object('sku', b.sku, 'nama', coalesce(b.nama, p.nama), 'qty', b.qty,
        'satuan', coalesce(b.satuan, p.satuan_masuk), 'satuan_master', b.satuan is null, 'harga', b.harga, 'diskon', b.diskon, 'total', b.total,
        'dikenal', p.sku is not null) order by b.baris_ke)
      from faktur_baris b left join produk p on p.sku = b.sku where b.faktur_id = f.id), '[]'::jsonb),
    'bagi', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'pembayaran_id', g.pembayaran_id, 'tanggal', y.tanggal, 'jumlah', g.jumlah,
        'akun', y.akun, 'oleh', (select nama from pengguna where id = g.dibuat_oleh), 'dibuat_at', g.dibuat_at,
        'dibatalkan_at', g.dibatalkan_at, 'alasan_batal', g.alasan_batal) order by g.dibuat_at)
      from pembayaran_bagi g join pembayaran y on y.id = g.pembayaran_id where g.faktur_id = f.id), '[]'::jsonb));
end $$;

-- Daftar pembayaran satu periode beserta pembagiannya
create or replace function public.keuangan_ap_pembayaran(p_kode_toko char(3), p_dari date, p_sampai date, p_pemasok_id bigint default null)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_ap(p_kode_toko);
begin
  if p_dari is null or p_sampai is null or p_sampai < p_dari then raise exception 'Periode tidak valid.'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', y.id, 'tanggal', y.tanggal, 'pemasok_id', y.pemasok_id, 'pemasok', s.nama, 'jumlah', y.jumlah, 'akun', y.akun,
      'akun_nama', a.nama, 'keterangan', y.keterangan, 'bank_mutasi_id', y.bank_mutasi_id, 'bank_keterangan', m.keterangan,
      'dibagi', mb.bayar_dibagi(y.id), 'belum', case when y.dibatalkan_at is null then y.jumlah - mb.bayar_dibagi(y.id) else 0 end,
      'sebelum_mulai', y.tanggal < k.tanggal_mulai, 'oleh', (select nama from pengguna where id = y.dibuat_oleh), 'dibuat_at', y.dibuat_at,
      'dibatalkan_at', y.dibatalkan_at, 'alasan_batal', y.alasan_batal,
      'bagi', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'faktur_id', g.faktur_id, 'nomor', f.nomor, 'tanggal_faktur', f.tanggal,
          'jumlah', g.jumlah, 'oleh', (select nama from pengguna where id = g.dibuat_oleh), 'dibuat_at', g.dibuat_at,
          'dibatalkan_at', g.dibatalkan_at, 'alasan_batal', g.alasan_batal) order by g.dibuat_at)
        from pembayaran_bagi g join faktur f on f.id = g.faktur_id where g.pembayaran_id = y.id), '[]'::jsonb))
      order by y.tanggal desc, y.id desc)
    from pembayaran y join pemasok s on s.id = y.pemasok_id join akun a on a.kode = y.akun
    left join bank_mutasi m on m.id = y.bank_mutasi_id
    where y.kode_toko = p_kode_toko and y.tanggal between p_dari and p_sampai and (p_pemasok_id is null or y.pemasok_id = p_pemasok_id)), '[]'::jsonb);
end $$;

-- Transfer keluar di mutasi bank yang sudah diberi akun Utang Usaha (2101) tetapi belum dicatat sebagai pembayaran
create or replace function public.keuangan_ap_bank_calon(p_kode_toko char(3))
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_ap(p_kode_toko);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', m.id, 'akun', m.akun, 'bank', mb.nama_bank(m.akun), 'tanggal', m.tanggal,
      'keterangan', m.keterangan, 'jumlah', m.keluar, 'sebelum_mulai', m.tanggal < k.tanggal_mulai)
      order by m.tanggal, m.waktu nulls first, m.upload_id, m.urut)
    from bank_mutasi m
    where m.kode_toko = p_kode_toko and not m.batal and m.keluar > 0 and m.lawan = '2101'
      and not exists (select 1 from pembayaran x where x.bank_mutasi_id = m.id and x.dibatalkan_at is null)), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- 8. Hak eksekusi
-- ---------------------------------------------------------------------
revoke all on function mb.boleh_ap() from public, anon, authenticated;
revoke all on function mb.cek_ap(char, boolean) from public, anon, authenticated;
revoke all on function mb.faktur_dibayar(bigint) from public, anon, authenticated;
revoke all on function mb.bayar_dibagi(bigint) from public, anon, authenticated;
revoke all on function mb.ap_bagi(bigint, jsonb) from public, anon, authenticated;
revoke all on function mb.jurnal_baris_toko(char, date) from public, anon, authenticated;
revoke all on function public.keuangan_toko_aktif() from public, anon;
grant execute on function public.keuangan_toko_aktif() to authenticated, service_role;
revoke all on function public.keuangan_bank_atur(char, bigint[], text) from public, anon;
grant execute on function public.keuangan_bank_atur(char, bigint[], text) to authenticated, service_role;
revoke all on function public.keuangan_bank_batal_upload(bigint, text) from public, anon;
grant execute on function public.keuangan_bank_batal_upload(bigint, text) to authenticated, service_role;
revoke all on function public.keuangan_faktur_upload(char, jsonb) from public, anon;
grant execute on function public.keuangan_faktur_upload(char, jsonb) to authenticated, service_role;
revoke all on function public.keuangan_ap_catat_bayar(char, jsonb) from public, anon;
grant execute on function public.keuangan_ap_catat_bayar(char, jsonb) to authenticated, service_role;
revoke all on function public.keuangan_ap_bagi(bigint, jsonb) from public, anon;
grant execute on function public.keuangan_ap_bagi(bigint, jsonb) to authenticated, service_role;
revoke all on function public.keuangan_ap_batal_bagi(bigint, text) from public, anon;
grant execute on function public.keuangan_ap_batal_bagi(bigint, text) to authenticated, service_role;
revoke all on function public.keuangan_ap_batal_bayar(bigint, text) from public, anon;
grant execute on function public.keuangan_ap_batal_bayar(bigint, text) to authenticated, service_role;
revoke all on function public.keuangan_ap_batal_faktur(bigint, text) from public, anon;
grant execute on function public.keuangan_ap_batal_faktur(bigint, text) to authenticated, service_role;
revoke all on function public.keuangan_ap_hubung_bank(bigint, bigint) from public, anon;
grant execute on function public.keuangan_ap_hubung_bank(bigint, bigint) to authenticated, service_role;
revoke all on function public.keuangan_ap_ringkas(char, date) from public, anon;
grant execute on function public.keuangan_ap_ringkas(char, date) to authenticated, service_role;
revoke all on function public.keuangan_ap_faktur(char, text, bigint, date, date) from public, anon;
grant execute on function public.keuangan_ap_faktur(char, text, bigint, date, date) to authenticated, service_role;
revoke all on function public.keuangan_ap_faktur_detail(bigint) from public, anon;
grant execute on function public.keuangan_ap_faktur_detail(bigint) to authenticated, service_role;
revoke all on function public.keuangan_ap_pembayaran(char, date, date, bigint) from public, anon;
grant execute on function public.keuangan_ap_pembayaran(char, date, date, bigint) to authenticated, service_role;
revoke all on function public.keuangan_ap_bank_calon(char) from public, anon;
grant execute on function public.keuangan_ap_bank_calon(char) to authenticated, service_role;
