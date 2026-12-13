-- =====================================================================
-- Mother Base Trizone — Penjualan per nota & Kartu Stok
--
-- Semua baris nota kasir sudah tersimpan permanen di tabel penjualan (per toko, shift, nomor nota, baris barang).
-- Migrasi ini menambah cara membacanya:
--   * laporan_nota(dari, sampai, toko, cari, batas): satu baris per nota (waktu, kasir, metode bayar, jumlah barang,
--     qty, total) beserta status pembatalan: nota yang dibatalkan ditandai, nota BTL- (pembatalan, berisi baris minus)
--     menyebut nota asalnya. Cari = nomor nota, kode, atau nama barang di nota itu. Hak akses ikut RLS penjualan
--     (security invoker): kantor semua toko, pemilik toko hanya tokonya, staf toko tidak.
--   * kartu_stok(toko, sku, dari, sampai, zona): riwayat keluar-masuk satu barang per dokumen dengan saldo berjalan.
--     Gerak sama dengan Laporan Mutasi Item (v_ledger_toko + selisih stok opname), jadi stok awal & akhir sama dengan
--     laporan itu. Saldo akhir = stok kiriman terakhir toko dikurangi gerak setelah periode; saldo awal = saldo akhir
--     dikurangi gerak dalam periode. Mutasi antar dua zona yang sama-sama dipilih bernilai 0 dan tidak ditampilkan.
--     Security definer dengan cek akses toko (seperti Mutasi Item); untuk staf toko penjualan kasir digabung per hari
--     tanpa nomor nota.
-- =====================================================================

create or replace function public.laporan_nota(p_dari date, p_sampai date, p_kode_toko char(3) default null,
                                               p_cari text default null, p_batas int default 2000)
returns table (kode_toko char(3), shift_uid text, no_struk text, waktu timestamptz, tanggal date, kasir text,
               metode_bayar text, jumlah_barang int, qty numeric, total numeric, jenis text,
               no_terkait text, waktu_terkait timestamptz, alasan text, disetujui_oleh text)
language sql stable security invoker set search_path = public, mb as $$
  with c as (select nullif(btrim(p_cari), '') as cari),
  n as (
    select p.kode_toko, p.shift_uid, p.no_struk, min(p.waktu) as waktu, min(p.tanggal) as tanggal,
           min(p.metode_bayar) as metode_bayar, count(*)::int as jumlah_barang, sum(p.qty) as qty, sum(p.subtotal) as total
    from penjualan p cross join c
    where p.tanggal between p_dari and p_sampai and (p_kode_toko is null or p.kode_toko = p_kode_toko)
    group by p.kode_toko, p.shift_uid, p.no_struk, c.cari
    having c.cari is null
        or bool_or(p.no_struk ilike '%' || c.cari || '%' or p.sku ilike '%' || c.cari || '%' or p.nama ilike '%' || c.cari || '%')
    order by min(p.waktu) desc, p.no_struk desc
    limit greatest(coalesce(p_batas, 2000), 1)
  )
  select n.kode_toko, n.shift_uid, n.no_struk, n.waktu, n.tanggal, s.kasir, n.metode_bayar, n.jumlah_barang, n.qty, n.total,
         case when b.no_batal is not null then 'pembatalan' when a.no_batal is not null then 'dibatalkan' else 'jual' end,
         coalesce(b.no_struk_asal, a.no_batal), case when b.no_batal is null then a.waktu end,
         coalesce(b.alasan, a.alasan), coalesce(b.disetujui_oleh, a.disetujui_oleh)
  from n
  left join shift s on s.kode_toko = n.kode_toko and s.shift_uid = n.shift_uid
  left join lateral (select * from pembatalan_nota x where x.kode_toko = n.kode_toko and x.shift_uid = n.shift_uid
                     and x.no_batal = n.no_struk limit 1) b on true
  left join lateral (select * from pembatalan_nota x where x.kode_toko = n.kode_toko and x.no_struk_asal = n.no_struk
                     order by x.waktu limit 1) a on b.no_batal is null
  order by n.waktu desc, n.no_struk desc
$$;
revoke all on function public.laporan_nota(date, date, char, text, int) from public, anon;
grant execute on function public.laporan_nota(date, date, char, text, int) to authenticated, service_role;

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
    select 'OPNAME', o.no_op, coalesce(o.dibuat_at, o.hitung_at), sum(b.selisih), o.zona
    from stok_opname o join stok_opname_baris b on b.kode_toko = o.kode_toko and b.no_op = o.no_op
    where o.kode_toko = p_kode_toko and b.sku = v_sku and o.zona = any(v_zona)
    group by o.no_op, coalesce(o.dibuat_at, o.hitung_at), o.zona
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
