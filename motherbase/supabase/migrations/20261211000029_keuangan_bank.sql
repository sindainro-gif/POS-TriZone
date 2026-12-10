-- =====================================================================
-- Mother Base Trizone — Keuangan Fase 2: mutasi bank BCA & BTN (uji coba: toko Pamulang)
--
-- Admin mengupload mutasi rekening (BCA: Excel; BTN: e-statement PDF). File dibaca di browser (web/lib/bank.js),
-- lalu barisnya disimpan di sini. Saldo berjalan diperiksa ulang; baris yang sudah pernah diupload dilewati,
-- jadi upload ulang atau file yang tumpang tindih aman.
--
-- Setiap baris mendapat akun lawan:
--   - otomatis lewat aturan kata kunci (mis. SETTLEQRS → QRIS, BIZNET → Internet), atau dipilih admin;
--   - uang masuk lain di rekening penerima Transfer = transfer pembeli yang sudah dicatat dari kasir, jadi tidak
--     dijurnal lagi (bisa diubah, mis. bila itu kiriman dari kantor pusat);
--   - yang belum diberi akun masuk sementara ke 1199, supaya saldo bank di buku tetap sama dengan rekening koran.
-- Jurnal bank dihitung langsung (tidak disimpan), per hari per rekening per akun lawan, seperti jurnal penjualan.
-- Potongan MDR yang tertulis di keterangan (BCA: TGH … DDR / ADM …) dicatat ke Biaya Bank dan MDR.
--
-- mb.jurnal_baris_toko disalin persis dari migrasi 28, lalu ditambah bagian mutasi bank.
-- Semua tabel baru hanya bisa diakses lewat fungsi di bawah (RLS tanpa policy).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Akun baru
-- ---------------------------------------------------------------------
insert into akun (kode, nama, kelompok, jenis, saldo_normal, urutan) values
  ('1105', 'Pindah Dana Antar Rekening',     'Kas dan Setara Kas',  'aset', 'D', 150),
  ('1199', 'Mutasi Bank Belum Diberi Akun',  'Aset Lancar Lainnya', 'aset', 'D', 490)
on conflict (kode) do nothing;

-- Rekening bank yang bisa diupload: 1103 → BCA, 1104 → BTN
create or replace function mb.nama_bank(p_akun text) returns text
language sql immutable set search_path = '' as $$
  select case p_akun when '1103' then 'BCA' when '1104' then 'BTN' end
$$;

-- ---------------------------------------------------------------------
-- 2. Tabel
-- ---------------------------------------------------------------------
-- Nomor rekening per toko (terisi otomatis saat upload pertama); file rekening lain ditolak
create table bank_rekening (
  kode_toko   char(3) not null references keuangan_toko(kode_toko),
  akun        text not null references akun(kode) check (akun in ('1103', '1104')),
  nomor       text not null check (nomor ~ '^[1-9][0-9]{5,19}$'),
  diubah_oleh uuid references pengguna(id) on delete set null,
  diubah_at   timestamptz not null default now(),
  primary key (kode_toko, akun)
);

-- Aturan kata kunci → akun lawan (berlaku untuk semua toko). Aturan pertama yang cocok (urutan kecil dulu) dipakai.
create table bank_aturan (
  id           bigint generated always as identity primary key,
  kata_kunci   text not null check (btrim(kata_kunci) <> ''),
  cocok        text not null default 'berisi' check (cocok in ('berisi', 'sama')),  -- keterangan berisi / sama persis
  arah         text check (arah in ('masuk', 'keluar')),                           -- kosong = keduanya
  jumlah_maks  numeric(16,2) check (jumlah_maks > 0),                              -- hanya bila nilainya ≤ ini
  lawan        text references akun(kode),
  kasir        boolean not null default false,  -- transfer pembeli yang sudah dicatat dari kasir (tidak dijurnal)
  urutan       int not null default 100,
  aktif        boolean not null default true,
  dibuat_oleh  uuid references pengguna(id) on delete set null,
  dibuat_at    timestamptz not null default now(),
  diubah_at    timestamptz,
  check ((lawan is not null and not kasir) or (lawan is null and kasir)),
  check (lawan is distinct from '1199')
);

create table bank_upload (
  id              bigint generated always as identity primary key,
  kode_toko       char(3) not null references keuangan_toko(kode_toko),
  akun            text not null references akun(kode) check (akun in ('1103', '1104')),
  nama_file       text not null,
  nomor           text,
  dari            date not null,
  sampai          date not null,
  saldo_awal      numeric(16,2) not null,
  saldo_akhir     numeric(16,2) not null,
  jumlah_baris    int not null,
  baris_baru      int not null default 0,
  diupload_oleh   uuid references pengguna(id) on delete set null,
  diupload_at     timestamptz not null default now(),
  dibatalkan_at   timestamptz,
  dibatalkan_oleh uuid references pengguna(id) on delete set null,
  alasan_batal    text,
  check (sampai >= dari)
);
create index on bank_upload (kode_toko, diupload_at desc);

create table bank_mutasi (
  id          bigint generated always as identity primary key,
  upload_id   bigint not null references bank_upload(id),
  kode_toko   char(3) not null references keuangan_toko(kode_toko),
  akun        text not null references akun(kode),     -- rekening: 1103 / 1104
  urut        int not null,                            -- urutan di file
  tanggal     date not null,
  waktu       time,
  keterangan  text not null default '',
  masuk       numeric(16,2) not null default 0 check (masuk >= 0),
  keluar      numeric(16,2) not null default 0 check (keluar >= 0),
  saldo       numeric(16,2) not null,
  biaya       numeric(16,2) not null default 0 check (biaya >= 0),  -- potongan MDR: nilai kotor = masuk + biaya
  kunci       text not null,                           -- md5 isi baris, untuk melewati baris yang sudah ada
  batal       boolean not null default false,          -- upload-nya dibatalkan
  lawan       text references akun(kode),              -- akun lawan; kosong = belum diberi akun (→ 1199)
  kasir       boolean not null default false,          -- sudah dicatat dari kasir: tidak dijurnal
  aturan_id   bigint references bank_aturan(id),
  diatur_oleh uuid references pengguna(id) on delete set null,
  diatur_at   timestamptz,                             -- terisi = akun dipilih orang (aturan tidak mengubahnya)
  check (masuk = 0 or keluar = 0),
  check (biaya = 0 or masuk > 0),
  check (not (kasir and lawan is not null)),
  check (lawan is distinct from akun and lawan is distinct from '1199')
);
create unique index bank_mutasi_kunci on bank_mutasi (kode_toko, akun, kunci) where not batal;
create index on bank_mutasi (kode_toko, akun, tanggal);
create index on bank_mutasi (upload_id);
create index on bank_mutasi (aturan_id);

alter table bank_rekening enable row level security;
alter table bank_aturan enable row level security;
alter table bank_upload enable row level security;
alter table bank_mutasi enable row level security;

-- Aturan bawaan, disusun dari contoh mutasi BCA toko Depok dan e-statement BTN toko Bekasi
insert into bank_aturan (kata_kunci, cocok, arah, jumlah_maks, lawan, kasir, urutan) values
  ('BIFAST Outgoing', 'berisi', 'keluar', 2500, '6107', false, 10),  -- BTN: biaya BI-FAST (baris kedua, Rp 2.500)
  ('BIAYA TXN',       'berisi', 'keluar', null, '6107', false, 20),  -- BCA: BI-FAST DB - BIAYA TXN
  ('BIAYA ADM',       'berisi', 'keluar', null, '6107', false, 20),  -- BCA: BIAYA ADM; BTN: Biaya Adm Kartu Atm
  ('SETTLEQRS',       'berisi', 'masuk',  null, '1102', false, 30),  -- BTN: pencairan QRIS
  ('KORQRIS',         'berisi', 'masuk',  null, '1102', false, 30),  -- BTN: koreksi QRIS
  ('KR OTOMATIS',     'berisi', 'masuk',  null, '1102', false, 30),  -- BCA: pencairan mesin EDC / QRIS (potongan DDR)
  ('KARTU KREDIT',    'berisi', 'masuk',  null, '1109', false, 30),  -- BCA: pencairan kartu kredit (potongan ADM)
  ('SETORAN TUNAI',   'berisi', 'masuk',  null, '1101', false, 40),
  ('SETOR TUNAI',     'berisi', 'masuk',  null, '1101', false, 40),
  ('VIA CDM',         'berisi', 'masuk',  null, '1101', false, 40),  -- setoran lewat mesin setor tunai
  ('BUNGA',           'berisi', 'masuk',  null, '4202', false, 50),  -- BTN: Bunga Rekening
  ('PAJAK',           'sama',   'keluar', null, '4202', false, 50),  -- BTN: pajak atas bunga (mengurangi bunga)
  ('PAJAK BUNGA',     'berisi', 'keluar', null, '4202', false, 50),
  ('BIZNET',          'berisi', 'keluar', null, '6104', false, 60),
  ('ACCURATE ONL',    'berisi', 'keluar', null, '6199', false, 60);

-- ---------------------------------------------------------------------
-- 3. Aturan → akun lawan
-- ---------------------------------------------------------------------
-- Baris yang akunnya tidak dipilih orang diberi akun oleh aturan pertama yang cocok. Uang masuk lain di rekening
-- penerima Transfer ditandai "sudah dicatat dari kasir". p_upload: hanya baris upload itu (null = semua baris toko).
-- Hasil: jumlah baris yang akunnya berubah. Baris yang akunnya dipilih orang (diatur_at terisi) tidak disentuh.
create or replace function mb.terapkan_aturan_bank(p_kode char(3), p_upload bigint default null) returns int
language plpgsql security definer set search_path = public, mb as $$
declare
  v_n int;
begin
  with calon as (
    select m.id, a.id as aturan_id, a.lawan,
           case when a.id is not null then a.kasir else m.masuk > 0 and m.akun = k.akun_transfer end as kasir
    from bank_mutasi m
    join keuangan_toko k on k.kode_toko = m.kode_toko
    left join lateral (
      select x.* from bank_aturan x
      where x.aktif
        and (x.arah is null or (x.arah = 'masuk') = (m.masuk > 0))
        and (x.jumlah_maks is null or greatest(m.masuk, m.keluar) <= x.jumlah_maks)
        and case x.cocok when 'sama' then upper(m.keterangan) = upper(btrim(x.kata_kunci))
                         else strpos(upper(m.keterangan), upper(btrim(x.kata_kunci))) > 0 end
        and x.lawan is distinct from m.akun
        and (not x.kasir or m.masuk > 0)
      order by x.urutan, x.id limit 1) a on true
    where m.kode_toko = p_kode and not m.batal and m.diatur_at is null
      and (p_upload is null or m.upload_id = p_upload)
  )
  update bank_mutasi m
  set lawan = c.lawan, kasir = c.kasir, aturan_id = c.aturan_id
  from calon c
  where m.id = c.id
    and (m.lawan, m.kasir, m.aturan_id) is distinct from (c.lawan, c.kasir, c.aturan_id);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ---------------------------------------------------------------------
-- 4. Jurnal: bagian mutasi bank ditambahkan (sisanya sama persis dengan migrasi 28)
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
$$;

-- ---------------------------------------------------------------------
-- 5. Fungsi untuk web (owner dan admin kantor; batal upload dan nomor rekening: owner)
-- ---------------------------------------------------------------------
-- Simpan satu file mutasi yang sudah dibaca di browser:
-- p_file = { bank, nomor, nama_file, dari, sampai, saldo_awal, saldo_akhir, baris: [{ tanggal, waktu, keterangan,
--            masuk, keluar, saldo, biaya }] }
create or replace function public.keuangan_bank_upload(p_kode_toko char(3), p_akun text, p_file jsonb)
returns jsonb language plpgsql security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
  v_bank text := mb.nama_bank(p_akun);
  v_nomor text := nullif(regexp_replace(coalesce(p_file->>'nomor', ''), '^0+', ''), '');
  v_rek text;
  v_awal numeric;
  v_akhir numeric;
  v_dari date;
  v_sampai date;
  v_saldo numeric;
  v_awal_tgl date;
  v_sebelum numeric;
  v_id bigint;
  v_jumlah int;
  v_baru int;
  x jsonb;
  i int := 0;
  r record;
begin
  if v_bank is null then raise exception 'Pilih rekening Bank BCA atau Bank BTN.'; end if;
  if coalesce(p_file->>'bank', '') <> v_bank then
    raise exception 'File ini mutasi %, bukan Bank %.', coalesce(nullif(p_file->>'bank', ''), 'bank lain'), v_bank;
  end if;
  if jsonb_typeof(p_file->'baris') is distinct from 'array' or jsonb_array_length(p_file->'baris') = 0 then
    raise exception 'File tidak berisi transaksi.';
  end if;
  v_jumlah := jsonb_array_length(p_file->'baris');
  if v_jumlah > 20000 then raise exception 'File terlalu besar (lebih dari 20.000 transaksi). Unduh per bulan.'; end if;
  select nomor into v_rek from bank_rekening where kode_toko = p_kode_toko and akun = p_akun;
  if v_rek is not null and v_nomor is distinct from v_rek then
    raise exception 'File ini rekening %, bukan rekening Bank % toko ini (%).', coalesce(v_nomor, 'tanpa nomor'), v_bank, v_rek;
  end if;
  v_awal := (p_file->>'saldo_awal')::numeric;
  v_akhir := (p_file->>'saldo_akhir')::numeric;
  v_dari := (p_file->>'dari')::date;
  v_sampai := (p_file->>'sampai')::date;
  if v_awal is null or v_dari is null or v_sampai is null or v_sampai < v_dari then raise exception 'Saldo awal atau periode file tidak terbaca.'; end if;

  -- Periksa ulang saldo berjalan
  v_saldo := v_awal;
  for x in select * from jsonb_array_elements(p_file->'baris') loop
    i := i + 1;
    select (x->>'tanggal')::date as tanggal, coalesce(nullif(x->>'masuk', '')::numeric, 0) as masuk,
           coalesce(nullif(x->>'keluar', '')::numeric, 0) as keluar, coalesce(nullif(x->>'biaya', '')::numeric, 0) as biaya,
           (x->>'saldo')::numeric as saldo into r;
    if r.tanggal is null or r.saldo is null or r.masuk < 0 or r.keluar < 0 or r.biaya < 0
       or (r.masuk > 0 and r.keluar > 0) or (r.biaya > 0 and r.masuk = 0) then
      raise exception 'Baris % di file tidak valid.', i;
    end if;
    if r.tanggal < v_dari or r.tanggal > v_sampai then raise exception 'Baris %: tanggal % di luar periode file.', i, r.tanggal; end if;
    if i = 1 then v_awal_tgl := r.tanggal; end if;
    v_saldo := v_saldo + r.masuk - r.keluar;
    if v_saldo <> r.saldo then raise exception 'Saldo baris % tidak cocok. File mungkin terpotong atau sudah diubah.', i; end if;
  end loop;
  if v_akhir is not null and v_saldo <> v_akhir then raise exception 'Saldo akhir file tidak sama dengan hasil hitung barisnya.'; end if;

  -- Saldo terakhir yang sudah tersimpan sebelum tanggal file ini harus sama dengan saldo awal file
  select m.saldo into v_sebelum from bank_mutasi m
  where m.kode_toko = p_kode_toko and m.akun = p_akun and not m.batal and m.tanggal < v_awal_tgl
  order by m.tanggal desc, m.waktu desc nulls last, m.upload_id desc, m.urut desc limit 1;

  insert into bank_upload (kode_toko, akun, nama_file, nomor, dari, sampai, saldo_awal, saldo_akhir, jumlah_baris, diupload_oleh)
  values (p_kode_toko, p_akun, left(coalesce(nullif(btrim(p_file->>'nama_file'), ''), 'mutasi'), 200), v_nomor, v_dari, v_sampai,
          v_awal, coalesce(v_akhir, v_saldo), v_jumlah, auth.uid())
  returning id into v_id;
  insert into bank_mutasi (upload_id, kode_toko, akun, urut, tanggal, waktu, keterangan, masuk, keluar, saldo, biaya, kunci)
  select v_id, p_kode_toko, p_akun, o::int, b.tanggal, b.waktu, b.ket, b.masuk, b.keluar, b.saldo, b.biaya,
         md5(concat_ws('|', b.tanggal, coalesce(b.waktu::text, '-'), b.masuk, b.keluar, b.saldo, upper(b.ket)))
  from jsonb_array_elements(p_file->'baris') with ordinality t(j, o)
  cross join lateral (select (t.j->>'tanggal')::date as tanggal, nullif(t.j->>'waktu', '')::time as waktu,
    left(regexp_replace(btrim(coalesce(t.j->>'keterangan', '')), '\s+', ' ', 'g'), 500) as ket,
    coalesce(nullif(t.j->>'masuk', '')::numeric, 0)::numeric(16,2) as masuk, coalesce(nullif(t.j->>'keluar', '')::numeric, 0)::numeric(16,2) as keluar,
    (t.j->>'saldo')::numeric(16,2) as saldo, coalesce(nullif(t.j->>'biaya', '')::numeric, 0)::numeric(16,2) as biaya) b
  on conflict (kode_toko, akun, kunci) where not batal do nothing;
  get diagnostics v_baru = row_count;

  if v_baru = 0 then
    delete from bank_upload where id = v_id;
    return jsonb_build_object('upload_id', null, 'jumlah', v_jumlah, 'baru', 0, 'dilewati', v_jumlah);
  end if;
  update bank_upload set baris_baru = v_baru where id = v_id;
  if v_rek is null and v_nomor ~ '^[1-9][0-9]{5,19}$' then
    insert into bank_rekening (kode_toko, akun, nomor, diubah_oleh) values (p_kode_toko, p_akun, v_nomor, auth.uid());
  end if;
  perform mb.terapkan_aturan_bank(p_kode_toko, v_id);

  return (
    select jsonb_build_object(
      'upload_id', v_id, 'jumlah', v_jumlah, 'baru', v_baru, 'dilewati', v_jumlah - v_baru,
      'diberi_akun', count(*) filter (where m.lawan is not null),
      'kasir', count(*) filter (where m.kasir),
      'belum', count(*) filter (where m.lawan is null and not m.kasir and m.tanggal >= k.tanggal_mulai),
      'sebelum_mulai', count(*) filter (where m.tanggal < k.tanggal_mulai),
      'nomor_disimpan', v_rek is null and v_nomor ~ '^[1-9][0-9]{5,19}$',
      'peringatan', case when v_sebelum is not null and v_sebelum <> v_awal then
        format('Saldo awal file (%s) tidak sama dengan saldo terakhir sebelum %s di mutasi yang sudah diupload (%s). Mungkin ada mutasi yang belum diupload.',
               to_char(v_awal, 'FM999G999G999G990D00'), to_char(v_awal_tgl, 'DD-MM-YYYY'), to_char(v_sebelum, 'FM999G999G999G990D00')) end)
    from bank_mutasi m where m.upload_id = v_id);
end $$;

-- Daftar baris mutasi satu rekening. p_status: 'semua' | 'belum' (belum diberi akun) | 'kasir'
create or replace function public.keuangan_bank_mutasi(p_kode_toko char(3), p_akun text, p_dari date, p_sampai date, p_status text default 'semua')
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
  v_n int;
begin
  if mb.nama_bank(p_akun) is null then raise exception 'Pilih rekening Bank BCA atau Bank BTN.'; end if;
  if p_dari is null or p_sampai is null or p_sampai < p_dari then raise exception 'Periode tidak valid.'; end if;
  if coalesce(p_status, '') not in ('semua', 'belum', 'kasir') then raise exception 'Status tidak dikenal.'; end if;
  select count(*) into v_n from bank_mutasi m
  where m.kode_toko = p_kode_toko and m.akun = p_akun and not m.batal and m.tanggal between p_dari and p_sampai
    and (p_status = 'semua' or (p_status = 'belum' and m.lawan is null and not m.kasir) or (p_status = 'kasir' and m.kasir));
  if v_n > 5000 then raise exception 'Terlalu banyak baris (%). Persempit periodenya.', v_n; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id, 'tanggal', m.tanggal, 'waktu', to_char(m.waktu, 'HH24:MI:SS'), 'keterangan', m.keterangan,
      'masuk', m.masuk, 'keluar', m.keluar, 'saldo', m.saldo, 'biaya', m.biaya, 'lawan', m.lawan, 'lawan_nama', a.nama,
      'kasir', m.kasir, 'aturan', x.kata_kunci, 'manual', m.diatur_at is not null, 'sebelum_mulai', m.tanggal < k.tanggal_mulai,
      'upload_id', m.upload_id)
      order by m.tanggal, m.waktu nulls first, m.upload_id, m.urut)
    from bank_mutasi m
    left join akun a on a.kode = m.lawan
    left join bank_aturan x on x.id = m.aturan_id
    where m.kode_toko = p_kode_toko and m.akun = p_akun and not m.batal and m.tanggal between p_dari and p_sampai
      and (p_status = 'semua' or (p_status = 'belum' and m.lawan is null and not m.kasir) or (p_status = 'kasir' and m.kasir))), '[]'::jsonb);
end $$;

-- Pilih akun lawan untuk baris tertentu. p_lawan: kode akun, 'KASIR' (sudah dicatat dari kasir),
-- atau null (kembali otomatis: aturan dipakai lagi).
create or replace function public.keuangan_bank_atur(p_kode_toko char(3), p_ids bigint[], p_lawan text)
returns int language plpgsql security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
  a akun;
  v_n int;
begin
  if coalesce(cardinality(p_ids), 0) = 0 then raise exception 'Pilih baris mutasinya dulu.'; end if;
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

-- Daftar aturan kata kunci
create or replace function public.keuangan_bank_daftar_aturan()
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
begin
  if not mb.boleh_keuangan() then raise exception 'Menu Keuangan hanya untuk owner dan admin kantor.'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'kata_kunci', x.kata_kunci, 'cocok', x.cocok, 'arah', x.arah, 'jumlah_maks', x.jumlah_maks,
      'lawan', x.lawan, 'lawan_nama', a.nama, 'kasir', x.kasir, 'urutan', x.urutan, 'aktif', x.aktif,
      'dipakai', (select count(*) from bank_mutasi m where m.aturan_id = x.id and not m.batal))
      order by x.aktif desc, x.urutan, x.id)
    from bank_aturan x left join akun a on a.kode = x.lawan), '[]'::jsonb);
end $$;

-- Tambah / ubah aturan: p = { id?, kata_kunci, cocok, arah, jumlah_maks, lawan (kode akun atau 'KASIR'), urutan, aktif }.
-- Baris yang dulu diberi akun oleh aturan ini dihitung ulang; aturan juga dipakai untuk baris yang belum diberi akun.
create or replace function public.keuangan_bank_simpan_aturan(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, mb as $$
declare
  v_id bigint := nullif(p->>'id', '')::bigint;
  v_kata text := btrim(regexp_replace(coalesce(p->>'kata_kunci', ''), '\s+', ' ', 'g'));
  v_lawan text := nullif(p->>'lawan', '');
  v_kasir boolean := v_lawan = 'KASIR';
  v_arah text := nullif(p->>'arah', '');
  v_cocok text := coalesce(nullif(p->>'cocok', ''), 'berisi');
  v_maks numeric := nullif(p->>'jumlah_maks', '')::numeric;
  v_urutan int := coalesce(nullif(p->>'urutan', '')::int, 100);
  v_aktif boolean := coalesce((p->>'aktif')::boolean, true);
  a akun;
  v_n int := 0;
  t record;
begin
  if not mb.boleh_keuangan() then raise exception 'Menu Keuangan hanya untuk owner dan admin kantor.'; end if;
  if length(v_kata) < 3 then raise exception 'Kata kunci minimal 3 huruf.'; end if;
  if v_cocok not in ('berisi', 'sama') then raise exception 'Cara cocok tidak dikenal.'; end if;
  if v_arah is not null and v_arah not in ('masuk', 'keluar') then raise exception 'Arah harus masuk atau keluar.'; end if;
  if v_maks is not null and v_maks <= 0 then raise exception 'Batas nilai harus lebih dari 0.'; end if;
  if v_lawan is null then raise exception 'Pilih akun untuk aturan ini.'; end if;
  if v_kasir then
    if v_arah is distinct from 'masuk' then raise exception 'Tanda "sudah dicatat dari kasir" hanya untuk uang masuk.'; end if;
    v_lawan := null;
  else
    select * into a from akun where kode = v_lawan;
    if not found or not a.aktif then raise exception 'Akun % tidak ada atau tidak aktif.', v_lawan; end if;
    if a.kode = '1199' then raise exception 'Pilih akun yang sebenarnya, bukan 1199.'; end if;
  end if;
  if v_id is null then
    insert into bank_aturan (kata_kunci, cocok, arah, jumlah_maks, lawan, kasir, urutan, aktif, dibuat_oleh)
    values (v_kata, v_cocok, v_arah, v_maks, v_lawan, v_kasir, v_urutan, v_aktif, auth.uid()) returning id into v_id;
  else
    update bank_aturan set kata_kunci = v_kata, cocok = v_cocok, arah = v_arah, jumlah_maks = v_maks, lawan = v_lawan, kasir = v_kasir,
      urutan = v_urutan, aktif = v_aktif, diubah_at = now()
    where id = v_id;
    if not found then raise exception 'Aturan tidak ditemukan.'; end if;
    -- Baris yang diberi akun oleh aturan ini dihitung ulang
    update bank_mutasi set lawan = null, kasir = false, aturan_id = null where aturan_id = v_id and diatur_at is null;
  end if;
  for t in select kode_toko from keuangan_toko loop
    v_n := v_n + mb.terapkan_aturan_bank(t.kode_toko);
  end loop;
  return jsonb_build_object('id', v_id, 'diterapkan', (select count(*) from bank_mutasi where aturan_id = v_id and not batal));
end $$;

-- Pakai lagi semua aturan untuk baris yang akunnya tidak dipilih orang
create or replace function public.keuangan_bank_terapkan_aturan(p_kode_toko char(3))
returns int language plpgsql security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
begin
  return mb.terapkan_aturan_bank(p_kode_toko);
end $$;

-- Batalkan satu upload (owner). Barisnya tidak dijurnal lagi dan boleh diupload ulang.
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
  update bank_upload set dibatalkan_at = now(), dibatalkan_oleh = auth.uid(), alasan_batal = btrim(p_alasan) where id = p_upload_id;
  update bank_mutasi set batal = true where upload_id = p_upload_id;
end $$;

-- Nomor rekening (owner). Kosong = dihapus (terisi lagi dari upload berikutnya).
create or replace function public.keuangan_bank_atur_rekening(p_kode_toko char(3), p_akun text, p_nomor text)
returns void language plpgsql security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko, true);
  v_nomor text := nullif(regexp_replace(regexp_replace(coalesce(p_nomor, ''), '[\s.-]', '', 'g'), '^0+', ''), '');
begin
  if mb.nama_bank(p_akun) is null then raise exception 'Pilih rekening Bank BCA atau Bank BTN.'; end if;
  if v_nomor is null then delete from bank_rekening where kode_toko = p_kode_toko and akun = p_akun; return; end if;
  if v_nomor !~ '^[1-9][0-9]{5,19}$' then raise exception 'Nomor rekening hanya angka (6–20 digit).'; end if;
  insert into bank_rekening (kode_toko, akun, nomor, diubah_oleh) values (p_kode_toko, p_akun, v_nomor, auth.uid())
  on conflict (kode_toko, akun) do update set nomor = excluded.nomor, diubah_oleh = excluded.diubah_oleh, diubah_at = now();
end $$;

-- Rekonsiliasi per rekening: saldo rekening koran (baris mutasi terakhir sampai tanggal itu) dibandingkan saldo buku,
-- beserta hal yang biasanya membuat selisih. p_per kosong = tanggal mutasi terakhir tiap rekening.
create or replace function public.keuangan_bank_ringkas(p_kode_toko char(3), p_per date default null)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko := mb.cek_keuangan(p_kode_toko);
  v_rek jsonb := '[]'::jsonb;
  v_akun text;
  v_per date;
  v_akhir date;
  v_saldo numeric;
  v_buku numeric;
  v_rek_awal numeric;
  v_buku_awal numeric;
  m record;
begin
  foreach v_akun in array array['1103', '1104'] loop
    select max(tanggal) into v_akhir from bank_mutasi where kode_toko = p_kode_toko and akun = v_akun and not batal;
    v_per := coalesce(p_per, v_akhir);
    v_saldo := null; v_buku := null; v_rek_awal := null;
    if v_per is not null then
      select x.saldo into v_saldo from bank_mutasi x where x.kode_toko = p_kode_toko and x.akun = v_akun and not x.batal and x.tanggal <= v_per
      order by x.tanggal desc, x.waktu desc nulls last, x.upload_id desc, x.urut desc limit 1;
      select coalesce(sum(b.debit - b.kredit), 0) into v_buku from mb.jurnal_baris_toko(p_kode_toko, v_per) b where b.akun = v_akun;
    end if;
    -- Saldo rekening tepat sebelum pembukuan dimulai (pembanding saldo awal)
    select x.saldo into v_rek_awal from bank_mutasi x where x.kode_toko = p_kode_toko and x.akun = v_akun and not x.batal and x.tanggal < k.tanggal_mulai
    order by x.tanggal desc, x.waktu desc nulls last, x.upload_id desc, x.urut desc limit 1;
    if v_rek_awal is null then
      select x.saldo - x.masuk + x.keluar into v_rek_awal from bank_mutasi x where x.kode_toko = p_kode_toko and x.akun = v_akun and not x.batal
      order by x.tanggal, x.waktu nulls first, x.upload_id, x.urut limit 1;
    end if;
    select coalesce(sum(b.debit - b.kredit), 0) into v_buku_awal from jurnal j join jurnal_baris b on b.jurnal_id = j.id
    where j.kode_toko = p_kode_toko and j.jenis = 'saldo_awal' and j.dibatalkan_at is null and b.akun = v_akun;
    select count(*) filter (where x.lawan is null and not x.kasir) as belum,
           coalesce(sum(x.masuk) filter (where x.lawan is null and not x.kasir), 0) as belum_masuk,
           coalesce(sum(x.keluar) filter (where x.lawan is null and not x.kasir), 0) as belum_keluar,
           coalesce(sum(x.masuk) filter (where x.kasir), 0) as kasir_masuk,
           count(*) as jumlah
    into m from bank_mutasi x
    where x.kode_toko = p_kode_toko and x.akun = v_akun and not x.batal and x.tanggal between k.tanggal_mulai and coalesce(v_per, k.tanggal_mulai);
    v_rek := v_rek || jsonb_build_object(
      'akun', v_akun, 'bank', mb.nama_bank(v_akun), 'nama', (select nama from akun where kode = v_akun),
      'nomor', (select nomor from bank_rekening where kode_toko = p_kode_toko and akun = v_akun),
      'mutasi_terakhir', v_akhir, 'per', v_per, 'saldo_rekening', v_saldo, 'saldo_buku', v_buku,
      'selisih', case when v_saldo is not null then v_saldo - v_buku end,
      'saldo_rekening_awal', v_rek_awal, 'saldo_awal_buku', v_buku_awal,
      'belum', m.belum, 'belum_masuk', m.belum_masuk, 'belum_keluar', m.belum_keluar, 'kasir_masuk', m.kasir_masuk, 'jumlah_baris', m.jumlah,
      'penerima_transfer', v_akun = k.akun_transfer,
      'transfer_kasir', case when v_akun = k.akun_transfer and v_per is not null then
        (select coalesce(sum(p.subtotal), 0) from penjualan p where p.kode_toko = p_kode_toko
           and p.tanggal between k.tanggal_mulai and v_per and mb.kelompok_metode(p.metode_bayar) = 'TRANSFER') end);
  end loop;
  return jsonb_build_object(
    'tanggal_mulai', k.tanggal_mulai, 'rekening', v_rek,
    'upload', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'akun', u.akun, 'bank', mb.nama_bank(u.akun), 'nama_file', u.nama_file,
        'dari', u.dari, 'sampai', u.sampai, 'jumlah_baris', u.jumlah_baris, 'baris_baru', u.baris_baru, 'saldo_akhir', u.saldo_akhir,
        'diupload_at', u.diupload_at, 'oleh', (select nama from pengguna where id = u.diupload_oleh),
        'dibatalkan_at', u.dibatalkan_at, 'alasan_batal', u.alasan_batal) order by u.diupload_at desc)
      from (select * from bank_upload where kode_toko = p_kode_toko order by diupload_at desc limit 50) u), '[]'::jsonb));
end $$;

revoke all on function mb.nama_bank(text) from public, anon, authenticated;
revoke all on function mb.terapkan_aturan_bank(char, bigint) from public, anon, authenticated;
revoke all on function public.keuangan_bank_upload(char, text, jsonb) from public, anon;
grant execute on function public.keuangan_bank_upload(char, text, jsonb) to authenticated, service_role;
revoke all on function public.keuangan_bank_mutasi(char, text, date, date, text) from public, anon;
grant execute on function public.keuangan_bank_mutasi(char, text, date, date, text) to authenticated, service_role;
revoke all on function public.keuangan_bank_atur(char, bigint[], text) from public, anon;
grant execute on function public.keuangan_bank_atur(char, bigint[], text) to authenticated, service_role;
revoke all on function public.keuangan_bank_daftar_aturan() from public, anon;
grant execute on function public.keuangan_bank_daftar_aturan() to authenticated, service_role;
revoke all on function public.keuangan_bank_simpan_aturan(jsonb) from public, anon;
grant execute on function public.keuangan_bank_simpan_aturan(jsonb) to authenticated, service_role;
revoke all on function public.keuangan_bank_terapkan_aturan(char) from public, anon;
grant execute on function public.keuangan_bank_terapkan_aturan(char) to authenticated, service_role;
revoke all on function public.keuangan_bank_batal_upload(bigint, text) from public, anon;
grant execute on function public.keuangan_bank_batal_upload(bigint, text) to authenticated, service_role;
revoke all on function public.keuangan_bank_atur_rekening(char, text, text) from public, anon;
grant execute on function public.keuangan_bank_atur_rekening(char, text, text) to authenticated, service_role;
revoke all on function public.keuangan_bank_ringkas(char, date) from public, anon;
grant execute on function public.keuangan_bank_ringkas(char, date) to authenticated, service_role;
