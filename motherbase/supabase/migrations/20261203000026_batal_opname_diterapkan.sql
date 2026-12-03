-- =====================================================================
-- Mother Base Trizone — Batalkan opname dari kantor yang sudah diterapkan (stok toko dikembalikan)
--
-- Status opname_kantor: dikirim → diterapkan → minta_batal (owner / admin kantor menekan Batalkan) → dibatalkan
-- (Trizone 1.23.28+ sudah membuat dokumen OP pembalik: selisih opname dibalik persis, lalu melapor lewat
-- opname_dibatalkan). Toko dengan Trizone lama mengabaikan kunci opname_batal di cek_permintaan; statusnya tetap
-- menunggu sampai Trizone diperbarui. Dokumen tidak dihapus: alasan, peminta, waktu, dan OP pembalik dicatat.
-- Fungsi yang didefinisikan ulang disalin persis dari versi terakhir (cek_permintaan, review_opname_kantor,
-- laporan_opname_kantor: migrasi 10; buat_opname_kantor: migrasi 11), lalu ditambah bagian baru.
-- =====================================================================

alter table opname_kantor drop constraint if exists opname_kantor_status_check;
alter table opname_kantor add constraint opname_kantor_status_check
  check (status in ('dikirim', 'diterapkan', 'batal', 'minta_batal', 'dibatalkan'));
alter table opname_kantor
  add column if not exists batal_diminta_at   timestamptz,
  add column if not exists batal_diminta_oleh uuid references pengguna(id),
  add column if not exists dibatalkan_at      timestamptz,
  add column if not exists no_balik_toko      text;

-- Batalkan: menunggu toko → batal (seperti dulu); sudah diterapkan → minta toko mengembalikan stok.
-- Opname yang diterapkan tanpa barang (no_op_toko kosong: semua dilewati) langsung dibatalkan.
create or replace function public.batal_opname_kantor(p_id bigint, p_alasan text) returns void
language plpgsql security definer set search_path = public, mb as $$
declare
  o      opname_kantor;
  v_nama text := (select nama from pengguna where id = auth.uid() and aktif);
begin
  if coalesce(mb.peran_saya()::text, '') not in ('owner', 'admin_kantor') then
    raise exception 'Akses ditolak: hanya owner dan admin kantor yang boleh membatalkan opname kantor.';
  end if;
  if length(btrim(coalesce(p_alasan, ''))) < 3 then raise exception 'Alasan pembatalan minimal 3 huruf.'; end if;
  select * into o from opname_kantor where id = p_id for update;
  if not found then raise exception 'Opname kantor tidak ditemukan.'; end if;
  if o.status = 'dikirim' then
    update opname_kantor set status = 'batal', batal_alasan = btrim(p_alasan), batal_oleh_nama = v_nama where id = p_id;
  elsif o.status = 'diterapkan' then
    update opname_kantor set status = case when no_op_toko is null then 'dibatalkan' else 'minta_batal' end,
           batal_alasan = btrim(p_alasan), batal_oleh_nama = v_nama, batal_diminta_oleh = auth.uid(), batal_diminta_at = now(),
           dibatalkan_at = case when no_op_toko is null then now() end
    where id = p_id;
    -- Minta toko segera memeriksa (Trizone mengecek tiap 5 menit)
    insert into toko_status as s (kode_toko, minta_update_at, minta_update_oleh) values (o.kode_toko, now(), v_nama)
    on conflict (kode_toko) do update set minta_update_at = excluded.minta_update_at, minta_update_oleh = excluded.minta_update_oleh;
  elsif o.status = 'minta_batal' then
    raise exception 'Opname ini sudah diminta dibatalkan; menunggu toko mengembalikan stok.';
  else
    raise exception 'Opname ini sudah dibatalkan.';
  end if;
end $$;

-- Urungkan permintaan batal selama toko belum memprosesnya
create or replace function public.urungkan_batal_opname_kantor(p_id bigint) returns void
language plpgsql security definer set search_path = public, mb as $$
begin
  if coalesce(mb.peran_saya()::text, '') not in ('owner', 'admin_kantor') then
    raise exception 'Akses ditolak: hanya owner dan admin kantor.';
  end if;
  update opname_kantor set status = 'diterapkan', batal_alasan = null, batal_oleh_nama = null,
         batal_diminta_oleh = null, batal_diminta_at = null
  where id = p_id and status = 'minta_batal';
  if not found then raise exception 'Hanya permintaan batal yang belum diproses toko yang bisa diurungkan.'; end if;
end $$;

-- Laporan Trizone setelah membalik opname kantor: hasil = [{ id, no_balik }] (no_balik kosong = tidak ada stok yang diubah)
create or replace function public.opname_dibatalkan(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, mb as $$
declare
  v_kode char(3) := mb.cek_kunci(p->>'kode_toko', p->>'kunci');
  v_n    int;
begin
  with h as (
    select (x->>'id')::bigint as id, nullif(x->>'no_balik', '') as no_balik
    from jsonb_array_elements(coalesce(p->'hasil', '[]'::jsonb)) x)
  update opname_kantor o set status = 'dibatalkan', no_balik_toko = h.no_balik, dibatalkan_at = coalesce(o.dibatalkan_at, now())
  from h where o.id = h.id and o.kode_toko = v_kode and o.status = 'minta_batal';
  get diagnostics v_n = row_count;
  -- Dokumen OP pembalik yang sudah masuk lebih dulu: setujui otomatis
  update stok_opname_review r set status = 'DISETUJUI', catatan = 'Pembatalan opname dari kantor ' || o.no_dok,
         direview_oleh = o.batal_diminta_oleh, direview_at = now()
  from opname_kantor o
  where o.kode_toko = v_kode and r.kode_toko = o.kode_toko and r.no_op = o.no_balik_toko and r.status = 'BARU';
  return jsonb_build_object('ok', true, 'dibatalkan', v_n);
end $$;

-- Trizone mengecek tiap 5 menit: + opname kantor yang harus dibatalkan (stok dikembalikan)
create or replace function public.cek_permintaan(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, mb as $$
declare
  v_kode char(3) := mb.cek_kunci(p->>'kode_toko', p->>'kunci');
begin
  return jsonb_build_object(
    'kode_toko', v_kode,
    'minta', coalesce((
      select s.minta_update_at is not null and (s.kiriman_terakhir_at is null or s.minta_update_at > s.kiriman_terakhir_at)
      from toko_status s where s.kode_toko = v_kode), false),
    'opname', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'no_dok', o.no_dok, 'zona', o.zona, 'catatan', o.catatan,
        'stok_per', to_char(o.stok_per at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS'),
        'baris', (select jsonb_agg(jsonb_build_object('sku', b.sku, 'patokan', b.patokan, 'fisik', b.fisik) order by b.baris_ke)
                  from opname_kantor_baris b where b.opname_id = o.id)) order by o.id)
      from opname_kantor o where o.kode_toko = v_kode and o.status = 'dikirim'), '[]'::jsonb),
    -- Trizone 1.23.28+: opname kantor yang dibatalkan setelah diterapkan → stok dikembalikan di toko
    'opname_batal', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'no_dok', o.no_dok, 'no_op', o.no_op_toko) order by o.id)
      from opname_kantor o where o.kode_toko = v_kode and o.status = 'minta_batal'), '[]'::jsonb));
end $$;

-- Review SO: dokumen OP pembalik juga langsung DISETUJUI
create or replace function mb.review_opname_kantor() returns trigger
language plpgsql security definer set search_path = public, mb as $$
declare o record;
begin
  if new.status = 'BARU' then
    select no_dok, dibuat_oleh into o from opname_kantor where kode_toko = new.kode_toko and no_op_toko = new.no_op;
    if found then
      new.status := 'DISETUJUI';
      new.catatan := 'Opname dari kantor ' || o.no_dok;
      new.direview_oleh := o.dibuat_oleh;
      new.direview_at := now();
    else
      select no_dok, batal_diminta_oleh into o from opname_kantor where kode_toko = new.kode_toko and no_balik_toko = new.no_op;
      if found then
        new.status := 'DISETUJUI';
        new.catatan := 'Pembatalan opname dari kantor ' || o.no_dok;
        new.direview_oleh := o.batal_diminta_oleh;
        new.direview_at := now();
      end if;
    end if;
  end if;
  return new;
end $$;

-- Daftar opname kantor + data pembatalan
drop function public.laporan_opname_kantor(text, char, int);
create function public.laporan_opname_kantor(p_status text default null, p_kode_toko char(3) default null,
                                                        p_batas int default 500)
returns table(id bigint, no_dok text, kode_toko char(3), zona text, catatan text, stok_per timestamptz, status text,
              dibuat_oleh_nama text, dibuat_at timestamptz, diterapkan_at timestamptz, no_op_toko text, dilewati jsonb,
              batal_alasan text, batal_oleh_nama text, jumlah_barang bigint, jumlah_selisih bigint,
              plus_qty numeric, minus_qty numeric, nilai_selisih numeric,
              batal_diminta_at timestamptz, batal_diminta_nama text, dibatalkan_at timestamptz, no_balik_toko text)
language sql stable security invoker set search_path = public, mb as $$
  select o.id, o.no_dok, o.kode_toko, o.zona, o.catatan, o.stok_per, o.status, o.dibuat_oleh_nama, o.dibuat_at,
         o.diterapkan_at, o.no_op_toko, o.dilewati, o.batal_alasan, o.batal_oleh_nama,
         count(b.sku), count(b.sku) filter (where b.selisih <> 0),
         coalesce(sum(b.selisih) filter (where b.selisih > 0), 0), coalesce(-sum(b.selisih) filter (where b.selisih < 0), 0),
         coalesce(sum(b.selisih * p.harga_jual), 0),
         o.batal_diminta_at, o.batal_oleh_nama, o.dibatalkan_at, o.no_balik_toko
  from opname_kantor o
  left join opname_kantor_baris b on b.opname_id = o.id
  left join produk_toko p on p.kode_toko = o.kode_toko and p.sku = b.sku
  where (coalesce(p_status, '') = '' or o.status = p_status)
    and (p_kode_toko is null or o.kode_toko = p_kode_toko)
  group by o.id
  order by o.id desc
  limit least(greatest(coalesce(p_batas, 500), 1), 2000)
$$;

-- Opname kantor baru: opname yang menunggu / baru dibatalkan setelah stok di file juga menahan
create or replace function public.buat_opname_kantor(p_kode_toko char(3), p_catatan text, p_dok jsonb) returns jsonb
language plpgsql security definer set search_path = public, mb as $$
declare
  v_peran   peran_pengguna := mb.peran_saya();
  v_nama    text := (select nama from pengguna where id = auth.uid() and aktif);
  v_kode    char(3) := upper(btrim(p_kode_toko));
  v_catatan text := nullif(btrim(coalesce(p_catatan, '')), '');
  d         jsonb;
  v_zona    text;
  v_per     timestamptz;
  v_id      bigint;
  v_no      text;
  v_hari    text := to_char(mb.tgl_wib(now()), 'YYYYMMDD');
  v_salah   text;
  v_hasil   jsonb := '[]';
begin
  if v_peran is null or v_peran not in ('owner', 'admin_kantor') then
    raise exception 'Akses ditolak: hanya owner dan admin kantor yang boleh membuat opname kantor.';
  end if;
  if not exists (select 1 from toko where kode = v_kode and aktif) then
    raise exception 'Toko % tidak ditemukan atau tidak aktif.', v_kode;
  end if;
  if jsonb_typeof(p_dok) <> 'array' or jsonb_array_length(p_dok) = 0 then
    raise exception 'Tidak ada hasil hitung yang dikirim.';
  end if;
  if length(coalesce(v_catatan, '')) > 200 then raise exception 'Catatan maksimal 200 huruf.'; end if;
  perform pg_advisory_xact_lock(hashtext('opname_kantor'));

  for d in select * from jsonb_array_elements(p_dok) loop
    v_zona := d->>'zona';
    if not mb.is_zona_stok(coalesce(v_zona, '')) then raise exception 'Zona opname "%" tidak dikenal.', v_zona; end if;
    begin
      v_per := mb.wib(d->>'stok_per');
    exception when others then
      raise exception 'Tanggal_Stok "%" tidak terbaca (format YYYY-MM-DD HH:MM).', d->>'stok_per';
    end;
    if v_per is null then raise exception 'Tanggal_Stok wajib diisi (unduh template dari homebase).'; end if;
    if v_per > now() + interval '5 minutes' then raise exception 'Tanggal_Stok % belum terjadi.', d->>'stok_per'; end if;
    if jsonb_typeof(d->'baris') <> 'array' or jsonb_array_length(d->'baris') = 0 then
      raise exception 'Zona % tidak berisi barang.', v_zona;
    end if;

    -- Barang harus ada di Daftar Barang toko; angka harus bilangan bulat (stok dalam Biji)
    select string_agg(x->>'sku', ', ') into v_salah from (
      select x from jsonb_array_elements(d->'baris') x
      where not exists (select 1 from produk_toko p where p.kode_toko = v_kode and p.sku = x->>'sku')
      limit 10) s;
    if v_salah is not null then raise exception 'Barang tidak ada di Daftar Barang toko %: %', v_kode, v_salah; end if;
    select string_agg(x->>'sku', ', ') into v_salah from (
      select x from jsonb_array_elements(d->'baris') x
      where (x->>'fisik') is null or (x->>'patokan') is null
         or (x->>'fisik')::numeric <> trunc((x->>'fisik')::numeric) or (x->>'patokan')::numeric <> trunc((x->>'patokan')::numeric)
      limit 10) s;
    if v_salah is not null then raise exception 'Fisik dan stok patokan harus bilangan bulat (Biji): %', v_salah; end if;

    -- Cegah selisih dihitung dua kali: barang yang sama di zona yang sama masih menunggu toko,
    -- atau sudah diopname kantor setelah stok di file ini.
    select string_agg(distinct o.no_dok || ' (' || b.sku || ')', ', ') into v_salah
    from opname_kantor o join opname_kantor_baris b on b.opname_id = o.id
    where o.kode_toko = v_kode and o.zona = v_zona
      and (o.status in ('dikirim', 'minta_batal') or (o.status = 'diterapkan' and o.diterapkan_at > v_per)
           or (o.status = 'dibatalkan' and o.dibatalkan_at > v_per))
      and b.sku in (select x->>'sku' from jsonb_array_elements(d->'baris') x);
    if v_salah is not null then
      raise exception 'Barang ini sudah diopname kantor setelah stok di file, atau masih menunggu toko: %. Tarik stok terbaru lalu unduh template baru.', left(v_salah, 300);
    end if;
    -- ... atau toko sendiri sudah membuat stok opname barang itu setelah stok di file
    select string_agg(distinct o.no_op || ' (' || b.sku || ')', ', ') into v_salah
    from stok_opname o join stok_opname_baris b on b.kode_toko = o.kode_toko and b.no_op = o.no_op
    where o.kode_toko = v_kode and o.zona = v_zona and o.dibuat_at > v_per
      and not exists (select 1 from opname_kantor k where k.kode_toko = o.kode_toko and k.no_op_toko = o.no_op)
      and b.sku in (select x->>'sku' from jsonb_array_elements(d->'baris') x);
    if v_salah is not null then
      raise exception 'Toko sudah membuat stok opname untuk barang ini setelah stok di file: %. Pakai stok setelah opname itu (pilih jam yang lebih baru).', left(v_salah, 300);
    end if;

    v_no := 'OPK-' || v_hari || '-' || lpad((coalesce((
      select max(substring(no_dok from 14)::int) from opname_kantor where no_dok like 'OPK-' || v_hari || '-%'), 0) + 1)::text, 3, '0');
    insert into opname_kantor (no_dok, kode_toko, zona, catatan, stok_per, dibuat_oleh, dibuat_oleh_nama)
    values (v_no, v_kode, v_zona, v_catatan, v_per, auth.uid(), v_nama)
    returning id into v_id;
    insert into opname_kantor_baris (opname_id, baris_ke, sku, nama, patokan, fisik)
    select v_id, row_number() over (order by min(o)), x->>'sku', min(p.nama), min((x->>'patokan')::numeric), sum((x->>'fisik')::numeric)
    from jsonb_array_elements(d->'baris') with ordinality t(x, o)
    join produk_toko p on p.kode_toko = v_kode and p.sku = x->>'sku'
    group by x->>'sku';
    v_hasil := v_hasil || jsonb_build_object('id', v_id, 'no_dok', v_no, 'zona', v_zona,
      'jumlah', (select count(*) from opname_kantor_baris where opname_id = v_id));
  end loop;

  -- Minta toko segera memeriksa (Trizone mengecek tiap 5 menit)
  insert into toko_status as s (kode_toko, minta_update_at, minta_update_oleh) values (v_kode, now(), v_nama)
  on conflict (kode_toko) do update set minta_update_at = excluded.minta_update_at, minta_update_oleh = excluded.minta_update_oleh;
  return v_hasil;
end $$;

revoke all on function public.batal_opname_kantor(bigint, text) from public, anon;
grant execute on function public.batal_opname_kantor(bigint, text) to authenticated, service_role;
revoke all on function public.urungkan_batal_opname_kantor(bigint) from public, anon;
grant execute on function public.urungkan_batal_opname_kantor(bigint) to authenticated, service_role;
revoke all on function public.opname_dibatalkan(jsonb) from public, authenticated;
grant execute on function public.opname_dibatalkan(jsonb) to anon, service_role;
revoke all on function public.cek_permintaan(jsonb) from public, authenticated;
grant execute on function public.cek_permintaan(jsonb) to anon, service_role;
revoke all on function public.laporan_opname_kantor(text, char, int) from public, anon;
grant execute on function public.laporan_opname_kantor(text, char, int) to authenticated, service_role;
revoke all on function public.buat_opname_kantor(char, text, jsonb) from public, anon;
grant execute on function public.buat_opname_kantor(char, text, jsonb) to authenticated, service_role;
