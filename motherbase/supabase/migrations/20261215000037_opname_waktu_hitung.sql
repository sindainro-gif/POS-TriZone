-- =====================================================================
-- Mother Base Trizone — Stock opname di laporan stok memakai waktu stok dihitung (Tanggal_Stok)
--
-- Opname dengan patokan (opname dari kantor, atau impor template opname di Trizone dengan Tanggal_Stok) menambahkan
-- selisih Fisik − patokan pada stok saat diterapkan, jadi stok yang benar = Fisik pada Tanggal_Stok ditambah gerak
-- sesudahnya. Kartu Stok & Mutasi Item kini menaruh opname itu pada Tanggal_Stok (hitung_at), bukan pada waktu
-- diterapkan di toko (dibuat_at): mis. stok awal SO 26 Nov yang diterapkan 16 Des tampil 26 Nov, penjualan sesudahnya
-- tampil sesudah SO.
--   * mb.waktu_opname(): hitung_at bila ada, selain itu dibuat_at (opname biasa tanpa patokan). Dokumen pembalik opname
--     kantor yang dibatalkan memakai waktu opname asalnya, jadi keduanya saling menghapus pada saat yang sama.
--   * buat_opname_kantor(): Tanggal_Stok boleh sebelum opname kantor yang sudah diterapkan lalu dibatalkan (dibalik) toko
--     setelah Tanggal_Stok itu (stok bersihnya tidak berubah), termasuk dokumen OP pembaliknya di toko.
-- Fungsi yang didefinisikan ulang disalin persis dari versi terakhir (kartu_stok: migrasi 33, laporan_mutasi_item:
-- migrasi 25, buat_opname_kantor: migrasi 26), hanya bagian di atas yang diubah.
-- Menu Keuangan (persediaan) tidak berubah: selisih opname tetap dibukukan pada tanggal diterapkan.
-- =====================================================================

create or replace function mb.waktu_opname(p_kode char(3), p_no_op text, p_dibuat timestamptz, p_hitung timestamptz)
returns timestamptz language sql stable set search_path = public, mb as $$
  select least(coalesce(
    (select coalesce(a.hitung_at, a.dibuat_at)
     from opname_kantor k join stok_opname a on a.kode_toko = k.kode_toko and a.no_op = k.no_op_toko
     where k.kode_toko = p_kode and k.no_balik_toko = p_no_op limit 1),
    p_hitung, p_dibuat), p_dibuat)
$$;
grant execute on function mb.waktu_opname(char, text, timestamptz, timestamptz) to authenticated, service_role;

-- Kartu stok (salinan migrasi 33; waktu opname = mb.waktu_opname)
create or replace function public.kartu_stok(p_kode_toko char(3), p_sku text, p_dari date, p_sampai date, p_zona text default null)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  v_zona  text[];
  v_awal  timestamptz;
  v_akhir timestamptz;
  v_per   timestamptz;
  v_staf  boolean := mb.peran_saya() is not distinct from 'staf_toko';
  v_sku   text := upper(btrim(coalesce(p_sku, '')));
  v_kini  numeric;
  v_hasil jsonb;
begin
  if mb.peran_saya() is null or not mb.boleh_lihat_toko(p_kode_toko) then raise exception 'Akses ditolak.'; end if;
  if v_sku = '' then raise exception 'Pilih barang dulu.'; end if;
  if p_dari is null or p_sampai is null or p_sampai < p_dari then raise exception 'Periode tidak valid.'; end if;
  if p_zona is not null and not mb.is_zona_stok(p_zona) then raise exception 'Gudang "%" tidak dikenal.', p_zona; end if;
  if not exists (select 1 from produk_toko where kode_toko = p_kode_toko and upper(sku) = v_sku)
     and not exists (select 1 from produk where upper(sku) = v_sku) then
    raise exception 'Barang % tidak ada di daftar barang toko ini.', p_sku;
  end if;
  select coalesce((select sku from produk_toko where kode_toko = p_kode_toko and upper(sku) = v_sku limit 1),
                  (select sku from produk where upper(sku) = v_sku limit 1)) into v_sku;
  v_zona  := case when p_zona is null then array['floor', 'warehouse', 'damaged', 'shopee'] else array[p_zona] end;
  v_awal  := p_dari::timestamp at time zone 'Asia/Jakarta';
  v_akhir := (p_sampai + 1)::timestamp at time zone 'Asia/Jakarta';
  select max(per_waktu) into v_per from stok_toko where kode_toko = p_kode_toko;
  select coalesce(sum(case when 'floor' = any(v_zona) then display else 0 end
                    + case when 'warehouse' = any(v_zona) then gudang else 0 end
                    + case when 'damaged' = any(v_zona) then bs else 0 end
                    + case when 'shopee' = any(v_zona) then shopee else 0 end), 0)
    into v_kini from stok_toko where kode_toko = p_kode_toko and sku = v_sku;

  with g0 as (
    select l.sumber, l.referensi, l.waktu, sum(l.qty) as qty, string_agg(distinct l.zona, ',') as zona
    from v_ledger_toko l
    where l.kode_toko = p_kode_toko and l.sku = v_sku and l.zona = any(v_zona)
    group by l.sumber, l.referensi, l.waktu
    union all
    select 'OPNAME', o.no_op, mb.waktu_opname(o.kode_toko, o.no_op, o.dibuat_at, o.hitung_at), sum(b.selisih), o.zona
    from stok_opname o join stok_opname_baris b on b.kode_toko = o.kode_toko and b.no_op = o.no_op
    where o.kode_toko = p_kode_toko and b.sku = v_sku and o.zona = any(v_zona)
    group by o.no_op, mb.waktu_opname(o.kode_toko, o.no_op, o.dibuat_at, o.hitung_at), o.zona
  ),
  -- Staf toko: penjualan kasir digabung per hari (tanpa nomor nota)
  g as (
    select case when v_staf and sumber = 'PENJUALAN' then 'KASIR' else sumber end as sumber,
           case when v_staf and sumber = 'PENJUALAN' then to_char(mb.tgl_wib(waktu), 'YYYY-MM-DD') else referensi end as referensi,
           max(waktu) as waktu, sum(qty) as qty, min(zona) as zona, count(*)::int as jumlah
    from g0 where qty <> 0
    group by 1, 2, case when v_staf and sumber = 'PENJUALAN' then null else waktu end
    having sum(qty) <> 0
  ),
  sesudah as (select coalesce(sum(qty), 0) as qty from g where waktu >= v_akhir and waktu <= v_per),
  periode as (
    select g.*, mb.tgl_wib(g.waktu) as tanggal,
           sum(g.qty) over (order by g.waktu, g.sumber, g.referensi rows unbounded preceding) as kumulatif
    from g where g.waktu >= v_awal and g.waktu < v_akhir
  ),
  ringkas as (
    select v_kini - (select qty from sesudah) as akhir,
           coalesce((select sum(qty) from periode where qty > 0), 0) as masuk,
           coalesce((select -sum(qty) from periode where qty < 0), 0) as keluar
  )
  select jsonb_build_object(
    'kode_toko', p_kode_toko, 'sku', v_sku, 'zona', p_zona, 'stok_per', v_per, 'tanpa_nota', v_staf,
    'nama', coalesce((select nama from produk_toko where kode_toko = p_kode_toko and sku = v_sku), (select nama from produk where sku = v_sku)),
    'satuan_masuk', (select satuan_masuk from produk where sku = v_sku), 'rasio_isi', (select rasio_isi from produk where sku = v_sku),
    'saldo_awal', r.akhir - r.masuk + r.keluar, 'masuk', r.masuk, 'keluar', r.keluar, 'saldo_akhir', r.akhir,
    'baris', coalesce((
      select jsonb_agg(jsonb_build_object(
        'waktu', p.waktu, 'tanggal', p.tanggal, 'sumber', p.sumber, 'referensi', p.referensi, 'zona', p.zona,
        'jumlah', p.jumlah, 'masuk', greatest(p.qty, 0), 'keluar', greatest(-p.qty, 0),
        'saldo', r.akhir - r.masuk + r.keluar + p.kumulatif,
        'dari', m.dari, 'ke', m.ke, 'alasan', m.alasan, 'supplier', t.supplier,
        'nota_asal', case when p.sumber = 'PENJUALAN' and p.referensi like 'BTL-%' then
          (select x.no_struk_asal from pembatalan_nota x where x.kode_toko = p_kode_toko and x.no_batal = p.referensi limit 1) end)
        order by p.waktu, p.sumber, p.referensi)
      from periode p
      left join mutasi_toko m on p.sumber in ('MUTASI', 'BATAL_MUTASI') and m.kode_toko = p_kode_toko and m.no_dok = p.referensi
      left join penerimaan_toko t on p.sumber in ('PENERIMAAN', 'BATAL_PENERIMAAN') and t.kode_toko = p_kode_toko and t.no_sj = p.referensi
    ), '[]'::jsonb))
  into v_hasil
  from ringkas r;
  return v_hasil;
end $$;
revoke all on function public.kartu_stok(char, text, date, date, text) from public, anon;
grant execute on function public.kartu_stok(char, text, date, date, text) to authenticated, service_role;

-- Mutasi Item (salinan migrasi 25; waktu opname = mb.waktu_opname)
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
      select b.sku, mb.waktu_opname(o.kode_toko, o.no_op, o.dibuat_at, o.hitung_at), sum(b.selisih), false
      from stok_opname o join stok_opname_baris b on b.kode_toko = o.kode_toko and b.no_op = o.no_op
      where o.kode_toko = p_kode_toko and o.zona = any(v_zona)
      group by o.no_op, b.sku, mb.waktu_opname(o.kode_toko, o.no_op, o.dibuat_at, o.hitung_at)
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

-- Opname dari kantor (salinan migrasi 26; pengaman opname kantor yang dibatalkan)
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
    -- atau sudah diopname kantor setelah stok di file ini. Opname kantor yang diterapkan DAN dibatalkan (dibalik toko)
    -- setelah stok di file tidak mengubah stok, jadi tidak menghalangi; yang diterapkan sebelum dan dibalik sesudahnya
    -- tetap menghalangi (patokan di file masih memuat selisihnya).
    select string_agg(distinct o.no_dok || ' (' || b.sku || ')', ', ') into v_salah
    from opname_kantor o join opname_kantor_baris b on b.opname_id = o.id
    where o.kode_toko = v_kode and o.zona = v_zona
      and (o.status in ('dikirim', 'minta_batal') or (o.status = 'diterapkan' and o.diterapkan_at > v_per)
           or (o.status = 'dibatalkan' and o.no_op_toko is not null and o.diterapkan_at <= v_per and o.dibatalkan_at > v_per))
      and b.sku in (select x->>'sku' from jsonb_array_elements(d->'baris') x);
    if v_salah is not null then
      raise exception 'Barang ini sudah diopname kantor setelah stok di file, atau masih menunggu toko: %. Tarik stok terbaru lalu unduh template baru.', left(v_salah, 300);
    end if;
    -- ... atau toko sendiri sudah membuat stok opname barang itu setelah stok di file (bukan hasil opname kantor, dan bukan
    -- pembalik opname kantor yang juga diterapkan setelah stok di file)
    select string_agg(distinct o.no_op || ' (' || b.sku || ')', ', ') into v_salah
    from stok_opname o join stok_opname_baris b on b.kode_toko = o.kode_toko and b.no_op = o.no_op
    where o.kode_toko = v_kode and o.zona = v_zona and o.dibuat_at > v_per
      and not exists (select 1 from opname_kantor k where k.kode_toko = o.kode_toko and k.no_op_toko = o.no_op)
      and not exists (select 1 from opname_kantor k where k.kode_toko = o.kode_toko and k.no_balik_toko = o.no_op and k.diterapkan_at > v_per)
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
