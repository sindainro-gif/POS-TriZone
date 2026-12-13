-- =====================================================================
-- Mother Base Trizone — beberapa toko per akun & peran pemilik toko + Keuangan
--
-- * pengguna_toko: toko tambahan untuk akun toko (pemilik toko, pemilik toko + keuangan, staf toko). Toko utama tetap
--   di pengguna.kode_toko. mb.toko_toko_saya() = semua toko akun itu; dipakai mb.boleh_lihat_toko() dan RLS tabel
--   per toko (dulu satu toko: mb.toko_saya()). Tabel berisi uang (penjualan, shift, pesanan, ...) hanya untuk pemilik
--   toko & pemilik toko + keuangan: mb.toko_uang_toko_saya().
-- * pemilik_keuangan (nilai enum dari migrasi 35): seperti pemilik toko, ditambah menu Keuangan untuk tokonya sendiri
--   dan boleh mengisi / mengubahnya seperti owner (saldo awal, pengaturan, batal jurnal, bank, faktur, persediaan).
--   Hal yang berlaku untuk semua toko (aturan kata kunci bank) tetap hanya owner & admin kantor.
--   Peran dibandingkan sebagai teks supaya migrasi ini bisa dipasang bersama migrasi 35.
-- * atur_pengguna(…, p_toko_lain): daftar toko tambahan (null = tidak diubah). daftar_pengguna() & saya() ikut
--   mengembalikan toko_lain.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Toko tambahan per akun
-- ---------------------------------------------------------------------
create table if not exists pengguna_toko (
  pengguna_id uuid not null references pengguna(id) on delete cascade,
  kode_toko   char(3) not null references toko(kode),
  primary key (pengguna_id, kode_toko)
);
-- RLS tanpa policy: dibaca lewat fungsi security definer saja
alter table pengguna_toko enable row level security;

alter table pengguna drop constraint if exists pengguna_check;
alter table pengguna add constraint pengguna_check
  check ((peran::text in ('pemilik_toko', 'staf_toko', 'pemilik_keuangan')) = (kode_toko is not null));

-- ---------------------------------------------------------------------
-- 2. Toko yang boleh dilihat
-- ---------------------------------------------------------------------
create or replace function mb.toko_toko_saya() returns char(3)[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(k order by k), '{}') from (
    select p.kode_toko as k from pengguna p where p.id = auth.uid() and p.aktif and p.kode_toko is not null
    union
    select t.kode_toko from pengguna_toko t join pengguna p on p.id = t.pengguna_id
    where p.id = auth.uid() and p.aktif and p.peran::text in ('pemilik_toko', 'staf_toko', 'pemilik_keuangan')) x
$$;

-- Toko yang data uangnya boleh dilihat (bukan staf toko)
create or replace function mb.toko_uang_toko_saya() returns char(3)[]
language sql stable security definer set search_path = public as $$
  select case when (select peran::text from pengguna where id = auth.uid() and aktif) in ('pemilik_toko', 'pemilik_keuangan')
              then mb.toko_toko_saya() else '{}'::char(3)[] end
$$;

-- Toko utama (dipertahankan untuk fungsi lama)
create or replace function mb.toko_uang_saya() returns char(3)
language sql stable security definer set search_path = public as $$
  select kode_toko from pengguna where id = auth.uid() and aktif and peran::text in ('pemilik_toko', 'pemilik_keuangan')
$$;

create or replace function mb.boleh_lihat_toko(x char(3)) returns boolean
language sql stable set search_path = '' as $$ select mb.is_kantor() or x = any(mb.toko_toko_saya()) $$;

grant execute on function mb.toko_toko_saya() to authenticated, service_role;
grant execute on function mb.toko_uang_toko_saya() to authenticated, service_role;

do $$
declare t text;
begin
  foreach t in array array['toko_status', 'produk_toko', 'stok_toko', 'stok_kosong_harian', 'penerimaan_toko',
                           'penerimaan_toko_baris', 'penerimaan_draft_toko', 'mutasi_toko', 'mutasi_toko_baris',
                           'stok_opname', 'stok_opname_baris', 'stok_opname_review', 'toko_snapshot_waktu', 'stok_toko_riwayat']
  loop
    execute format('drop policy if exists baca_per_toko on %I', t);
    execute format('create policy baca_per_toko on %I for select to authenticated using ((select mb.is_kantor()) or kode_toko = any((select mb.toko_toko_saya())::char(3)[]))', t);
  end loop;
  foreach t in array array['penjualan', 'shift', 'transaksi_darurat', 'pembatalan_nota', 'pesanan_toko', 'pesanan_toko_baris']
  loop
    execute format('drop policy if exists baca_per_toko on %I', t);
    execute format('create policy baca_per_toko on %I for select to authenticated using ((select mb.is_kantor()) or kode_toko = any((select mb.toko_uang_toko_saya())::char(3)[]))', t);
  end loop;
end $$;

-- Minta toko mengirim data sekarang. Kantor: semua toko (p_kode_toko null) atau satu toko.
-- Akun toko: tokonya sendiri (null = semua tokonya). Mengembalikan jumlah toko yang diminta.
create or replace function public.minta_update_toko(p_kode_toko char(3) default null) returns int
language plpgsql security definer set search_path = public, mb as $$
declare
  v_nama   text := (select nama from pengguna where id = auth.uid() and aktif);
  v_kantor boolean := mb.is_kantor();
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

-- ---------------------------------------------------------------------
-- 3. Keuangan: pemilik toko + keuangan untuk tokonya sendiri
-- ---------------------------------------------------------------------
create or replace function mb.boleh_keuangan() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(mb.peran_saya()::text in ('owner', 'admin_kantor', 'pemilik_keuangan'), false)
$$;

create or replace function mb.boleh_ap() returns boolean
language sql stable security definer set search_path = public as $$
  -- dibandingkan sebagai teks: nilai enum ar (migrasi 030) tidak perlu sudah di-commit saat fungsi dibuat
  select coalesce(mb.peran_saya()::text in ('owner', 'admin_kantor', 'ar', 'pemilik_keuangan'), false)
$$;

-- Pengaturan yang berlaku untuk semua toko (aturan kata kunci bank): owner & admin kantor
create or replace function mb.keuangan_kantor() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(mb.peran_saya()::text in ('owner', 'admin_kantor'), false)
$$;

-- Toko harus aktif di keuangan_toko; p_owner = hanya owner (saldo awal, pengaturan, batal jurnal).
-- Pemilik toko + keuangan: hanya tokonya sendiri, dan boleh yang khusus owner untuk toko itu.
create or replace function mb.cek_keuangan(p_kode char(3), p_owner boolean default false) returns keuangan_toko
language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko;
  v_pk boolean := mb.peran_saya()::text = 'pemilik_keuangan';
begin
  if not mb.boleh_keuangan() then raise exception 'Menu Keuangan hanya untuk owner dan admin kantor.'; end if;
  if v_pk and not coalesce(p_kode = any(mb.toko_toko_saya()), false) then
    raise exception 'Akses ditolak: keuangan toko % bukan toko Anda.', p_kode;
  end if;
  if p_owner and mb.peran_saya() is distinct from 'owner' and not v_pk then raise exception 'Hanya owner yang boleh mengubah ini.'; end if;
  select * into k from keuangan_toko where kode_toko = p_kode;
  if not found then raise exception 'Keuangan toko % belum aktif.', p_kode; end if;
  return k;
end $$;

-- Toko harus aktif di keuangan_toko; p_admin = hanya owner & admin kantor (pembatalan pembayaran / faktur).
-- Pemilik toko + keuangan: hanya tokonya sendiri (termasuk pembatalan).
create or replace function mb.cek_ap(p_kode char(3), p_admin boolean default false) returns keuangan_toko
language plpgsql stable security definer set search_path = public, mb as $$
declare
  k keuangan_toko;
begin
  if not mb.boleh_ap() then raise exception 'Faktur & Pembayaran hanya untuk owner, admin kantor, dan AR.'; end if;
  if mb.peran_saya()::text = 'pemilik_keuangan' and not coalesce(p_kode = any(mb.toko_toko_saya()), false) then
    raise exception 'Akses ditolak: keuangan toko % bukan toko Anda.', p_kode;
  end if;
  if p_admin and not mb.boleh_keuangan() then raise exception 'Hanya owner dan admin kantor yang boleh membatalkan ini.'; end if;
  select * into k from keuangan_toko where kode_toko = p_kode;
  if not found then raise exception 'Keuangan toko % belum aktif.', p_kode; end if;
  return k;
end $$;

revoke all on function mb.keuangan_kantor() from public, anon, authenticated;

-- Toko yang keuangannya aktif (disalin persis dari migrasi 32; pemilik toko + keuangan hanya tokonya)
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
    from keuangan_toko k join toko t on t.kode = k.kode_toko
    where mb.peran_saya()::text <> 'pemilik_keuangan' or k.kode_toko = any(mb.toko_toko_saya())), '[]'::jsonb);
end $$;

-- Tambah / ubah aturan: p = { id?, kata_kunci, cocok, arah, jumlah_maks, lawan (kode akun atau 'KASIR'), urutan, aktif }.
-- Baris yang dulu diberi akun oleh aturan ini dihitung ulang; aturan juga dipakai untuk baris yang belum diberi akun.
-- (disalin persis dari migrasi 29; aturan berlaku untuk semua toko → hanya owner & admin kantor)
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
  if not mb.keuangan_kantor() then raise exception 'Aturan bank berlaku untuk semua toko, jadi hanya owner dan admin kantor yang boleh mengubahnya.'; end if;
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

-- ---------------------------------------------------------------------
-- 4. Pengguna: toko tambahan
-- ---------------------------------------------------------------------
-- p_toko_lain: toko tambahan selain toko utama (null = tidak diubah); hanya untuk akun toko.
drop function if exists public.atur_pengguna(text, text, peran_pengguna, char, boolean);
create function public.atur_pengguna(p_email text, p_nama text, p_peran peran_pengguna,
                                     p_kode_toko char(3) default null, p_aktif boolean default true,
                                     p_toko_lain text[] default null)
returns jsonb language plpgsql security definer set search_path = public, mb as $$
declare
  v uuid;
  v_toko boolean := p_peran::text in ('pemilik_toko', 'staf_toko', 'pemilik_keuangan');
  v_salah text;
begin
  if mb.peran_saya() is distinct from 'owner' then raise exception 'Hanya owner yang boleh mengatur pengguna'; end if;
  select id into v from auth.users where lower(email) = lower(btrim(p_email));
  if v is null then
    raise exception 'Akun % belum ada. Buat dulu di Supabase: Authentication → Users → Add user.', p_email;
  end if;
  if v = auth.uid() and (p_peran <> 'owner' or not p_aktif) then
    raise exception 'Owner tidak bisa menurunkan atau menonaktifkan dirinya sendiri';
  end if;
  if v_toko <> (p_kode_toko is not null) then
    raise exception 'Kode toko wajib diisi untuk pemilik toko dan staf toko, dan hanya untuk mereka';
  end if;
  select string_agg(x, ', ') into v_salah from unnest(coalesce(p_toko_lain, '{}')) x
  where x is not null and not exists (select 1 from toko t where t.kode = upper(btrim(x)));
  if v_salah is not null then raise exception 'Toko % tidak dikenal.', v_salah; end if;
  insert into pengguna (id, nama, peran, kode_toko, aktif) values (v, btrim(p_nama), p_peran, p_kode_toko, p_aktif)
  on conflict (id) do update set nama = excluded.nama, peran = excluded.peran, kode_toko = excluded.kode_toko, aktif = excluded.aktif;
  if not v_toko then
    delete from pengguna_toko where pengguna_id = v;
  elsif p_toko_lain is not null then
    delete from pengguna_toko where pengguna_id = v;
    insert into pengguna_toko (pengguna_id, kode_toko)
    select distinct v, upper(btrim(x))::char(3) from unnest(p_toko_lain) x where x is not null and upper(btrim(x)) <> p_kode_toko;
  else
    delete from pengguna_toko where pengguna_id = v and kode_toko = p_kode_toko;   -- toko utama tidak dobel
  end if;
  return jsonb_build_object('id', v, 'email', p_email);
end $$;

create or replace function public.saya() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', p.id, 'nama', p.nama, 'peran', p.peran, 'kode_toko', p.kode_toko,
                            'email', u.email, 'aktif', p.aktif, 'wajib_ganti_sandi', p.wajib_ganti_sandi,
                            'toko_lain', coalesce((select jsonb_agg(t.kode_toko::text order by t.kode_toko) from pengguna_toko t where t.pengguna_id = p.id), '[]'::jsonb))
  from pengguna p join auth.users u on u.id = p.id
  where p.id = auth.uid()
$$;

drop function if exists public.daftar_pengguna();
create function public.daftar_pengguna()
returns table(id uuid, email text, nama text, peran peran_pengguna, kode_toko char(3), aktif boolean, wajib_ganti_sandi boolean,
              toko_lain text[])
language sql stable security definer set search_path = public, mb as $$
  select p.id, u.email::text, p.nama, p.peran, p.kode_toko, p.aktif, p.wajib_ganti_sandi,
         coalesce((select array_agg(t.kode_toko::text order by t.kode_toko) from pengguna_toko t where t.pengguna_id = p.id), '{}')
  from pengguna p join auth.users u on u.id = p.id
  where mb.peran_saya() = 'owner'
  order by p.peran, p.nama
$$;

revoke all on function public.atur_pengguna(text, text, peran_pengguna, char, boolean, text[]) from public, anon;
grant execute on function public.atur_pengguna(text, text, peran_pengguna, char, boolean, text[]) to authenticated, service_role;
revoke all on function public.daftar_pengguna() from public, anon;
grant execute on function public.daftar_pengguna() to authenticated, service_role;
revoke all on function public.saya() from public, anon;
grant execute on function public.saya() to authenticated, service_role;
revoke all on function public.minta_update_toko(char) from public, anon;
grant execute on function public.minta_update_toko(char) to authenticated, service_role;

notify pgrst, 'reload schema';
