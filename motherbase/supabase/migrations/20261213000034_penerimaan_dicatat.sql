-- =====================================================================
-- Mother Base Trizone — Penerimaan: stok memakai waktu dicatat di toko
--
-- "Tanggal Terima Barang" yang diisi petugas di Trizone hanya patokan kantor (Laporan Penerimaan Barang, pencocokan
-- surat jalan). Stok di Trizone bertambah saat penerimaan dicatat, jadi semua hitungan stok kantor memakai waktu itu:
--   * penerimaan_toko.dicatat_at = waktu dicatat di Trizone (entered_at, dikirim Trizone 1.23.35+; toko yang sudah
--     update mengirim ulang semua penerimaan lama sekali). Kosong (Trizone lama / penerimaan lama) = diterima_at.
--   * v_ledger_toko (Mutasi Item, Kartu Stok, stok seharusnya), daftar dokumen stok (laporan_dokumen_toko), dan
--     tanggal barang masuk untuk persediaan (mb.terima_sj_toko) memakai coalesce(dicatat_at, diterima_at).
--   * mb.terapkan_dokumen: salinan migrasi 001 + kolom dicatat_at (kiriman tanpa entered_at tidak menghapus nilainya).
-- Trizone lama tidak mengirim entered_at (dicatat_at tetap kosong); homebase lama mengabaikan entered_at.
-- =====================================================================

alter table penerimaan_toko add column if not exists dicatat_at timestamptz;

-- Riwayat dokumen: penerimaan, mutasi, stok opname. Dokumen Trizone tidak berubah setelah dibuat;
-- kiriman ulang dokumen yang sama hanya mengganti barisnya bila kepalanya berbeda.
create or replace function mb.terapkan_dokumen(p_kode char(3), d jsonb) returns jsonb
language plpgsql set search_path = public, mb as $$
declare
  v_list text[];
  n_rc int := jsonb_array_length(coalesce(d->'receptions','[]'));
  n_tr int := jsonb_array_length(coalesce(d->'transfers','[]'));
  n_op int := jsonb_array_length(coalesce(d->'opnames','[]'));
begin
  with b as (
    insert into penerimaan_toko as t (kode_toko, no_sj, supplier, catatan, diterima_at, total_biji, dicatat_at)
    select p_kode, x->>'reference_no', x->>'supplier_name', x->>'notes', mb.wib(x->>'received_at'),
           (x->>'total_items_count')::numeric, mb.wib(nullif(x->>'entered_at', ''))
    from jsonb_array_elements(coalesce(d->'receptions','[]')) x
    where coalesce(x->>'reference_no','') <> ''
    on conflict (kode_toko, no_sj) do update
      set supplier = excluded.supplier, catatan = excluded.catatan,
          diterima_at = excluded.diterima_at, total_biji = excluded.total_biji,
          dicatat_at = coalesce(excluded.dicatat_at, t.dicatat_at)
      where (t.diterima_at, t.total_biji, t.supplier, t.catatan, t.dicatat_at)
            is distinct from (excluded.diterima_at, excluded.total_biji, excluded.supplier, excluded.catatan,
                              coalesce(excluded.dicatat_at, t.dicatat_at))
    returning no_sj)
  select coalesce(array_agg(no_sj), '{}') into v_list from b;
  delete from penerimaan_toko_baris where kode_toko = p_kode and no_sj = any(v_list);
  insert into penerimaan_toko_baris (kode_toko, no_sj, baris_ke, sku, qty, satuan_input, zona)
  select p_kode, x->>'reference_no', coalesce((l->>'line_no')::int, o::int), l->>'sku', (l->>'qty')::numeric,
         l->>'pack_type', l->>'destination'
  from jsonb_array_elements(coalesce(d->'receptions','[]')) x,
       jsonb_array_elements(coalesce(x->'items','[]')) with ordinality t(l, o)
  where x->>'reference_no' = any(v_list);

  with b as (
    insert into mutasi_toko as t (kode_toko, no_dok, dari, ke, alasan, waktu, jumlah_baris, total_qty)
    select p_kode, x->>'doc_no', x->>'from_zone', x->>'to_zone', x->>'reason', mb.wib(x->>'created_at'),
           (x->>'line_count')::int, (x->>'total_qty')::numeric
    from jsonb_array_elements(coalesce(d->'transfers','[]')) x
    where coalesce(x->>'doc_no','') <> ''
    on conflict (kode_toko, no_dok) do update
      set dari = excluded.dari, ke = excluded.ke, alasan = excluded.alasan, waktu = excluded.waktu,
          jumlah_baris = excluded.jumlah_baris, total_qty = excluded.total_qty
      where (t.waktu, t.jumlah_baris, t.total_qty) is distinct from (excluded.waktu, excluded.jumlah_baris, excluded.total_qty)
    returning no_dok)
  select coalesce(array_agg(no_dok), '{}') into v_list from b;
  delete from mutasi_toko_baris where kode_toko = p_kode and no_dok = any(v_list);
  insert into mutasi_toko_baris (kode_toko, no_dok, baris_ke, sku, qty)
  select p_kode, x->>'doc_no', coalesce((l->>'line_no')::int, o::int), l->>'sku', (l->>'qty')::numeric
  from jsonb_array_elements(coalesce(d->'transfers','[]')) x,
       jsonb_array_elements(coalesce(x->'lines','[]')) with ordinality t(l, o)
  where x->>'doc_no' = any(v_list);

  with b as (
    insert into stok_opname as t (kode_toko, no_op, zona, catatan, dibuat_at, hitung_at, jumlah_baris, plus_qty, minus_qty)
    select p_kode, x->>'doc_no', x->>'zone', x->>'notes', mb.wib(x->>'created_at'), mb.wib(x->>'count_at'),
           (x->>'line_count')::int, (x->>'plus_qty')::numeric, (x->>'minus_qty')::numeric
    from jsonb_array_elements(coalesce(d->'opnames','[]')) x
    where coalesce(x->>'doc_no','') <> ''
    on conflict (kode_toko, no_op) do update
      set zona = excluded.zona, catatan = excluded.catatan, dibuat_at = excluded.dibuat_at, hitung_at = excluded.hitung_at,
          jumlah_baris = excluded.jumlah_baris, plus_qty = excluded.plus_qty, minus_qty = excluded.minus_qty
      where (t.dibuat_at, t.jumlah_baris, t.plus_qty, t.minus_qty)
            is distinct from (excluded.dibuat_at, excluded.jumlah_baris, excluded.plus_qty, excluded.minus_qty)
    returning no_op)
  select coalesce(array_agg(no_op), '{}') into v_list from b;
  delete from stok_opname_baris where kode_toko = p_kode and no_op = any(v_list);
  insert into stok_opname_baris (kode_toko, no_op, baris_ke, sku, stok_sistem, fisik, selisih, stok_sebelum)
  select p_kode, x->>'doc_no', coalesce((l->>'line_no')::int, o::int), l->>'sku', (l->>'system_qty')::numeric,
         (l->>'counted_qty')::numeric, (l->>'diff')::numeric, (l->>'before_qty')::numeric
  from jsonb_array_elements(coalesce(d->'opnames','[]')) x,
       jsonb_array_elements(coalesce(x->'lines','[]')) with ordinality t(l, o)
  where x->>'doc_no' = any(v_list);
  -- SO baru atau berubah perlu direview (yang sudah disetujui dibuka lagi bila isinya berubah)
  insert into stok_opname_review (kode_toko, no_op)
  select p_kode, unnest(v_list)
  on conflict (kode_toko, no_op) do update set status = 'BARU', direview_oleh = null, direview_at = null;

  return jsonb_build_object('penerimaan', n_rc, 'mutasi', n_tr, 'opname', n_op);
end $$;

create or replace view v_ledger_toko with (security_invoker = true) as
  select kode_toko, sku, 'floor'::text as zona, waktu, -qty as qty, 'PENJUALAN'::text as sumber, no_struk as referensi
  from penjualan
union all
  select h.kode_toko, b.sku, b.zona, coalesce(h.dicatat_at, h.diterima_at), b.qty, 'PENERIMAAN', h.no_sj
  from penerimaan_toko h join penerimaan_toko_baris b using (kode_toko, no_sj)
union all
  select m.kode_toko, b.sku, m.dari, m.waktu, -b.qty, 'MUTASI', m.no_dok
  from mutasi_toko m join mutasi_toko_baris b using (kode_toko, no_dok) where mb.is_zona_stok(m.dari)
union all
  select m.kode_toko, b.sku, m.ke, m.waktu, b.qty, 'MUTASI', m.no_dok
  from mutasi_toko m join mutasi_toko_baris b using (kode_toko, no_dok) where mb.is_zona_stok(m.ke)
union all
  select h.kode_toko, b.sku, b.zona, h.dibatalkan_at, -b.qty, 'BATAL_PENERIMAAN', h.no_sj
  from penerimaan_toko h join penerimaan_toko_baris b using (kode_toko, no_sj)
  where h.dibatalkan_at is not null and mb.is_zona_stok(b.zona)
union all
  select m.kode_toko, b.sku, m.dari, m.dibatalkan_at, b.qty, 'BATAL_MUTASI', m.no_dok
  from mutasi_toko m join mutasi_toko_baris b using (kode_toko, no_dok)
  where m.dibatalkan_at is not null and mb.is_zona_stok(m.dari)
union all
  select m.kode_toko, b.sku, m.ke, m.dibatalkan_at, -b.qty, 'BATAL_MUTASI', m.no_dok
  from mutasi_toko m join mutasi_toko_baris b using (kode_toko, no_dok)
  where m.dibatalkan_at is not null and mb.is_zona_stok(m.ke);

-- Daftar mutasi & penerimaan toko (web: Stok → Mutasi & penerimaan). Tanggal = waktu dokumen dicatat di toko (WIB);
-- penerimaan: waktu dicatat, bukan Tanggal Terima Barang.
create or replace function public.laporan_dokumen_toko(p_dari date, p_sampai date, p_kode_toko char(3) default null,
                                                       p_jenis text default null, p_batas int default 2000)
returns table(jenis text, kode_toko char(3), no_dokumen text, waktu timestamptz, keterangan text, dari text, ke text,
              jumlah_baris int, total_qty numeric, dibatalkan_at timestamptz, alasan_batal text,
              batal_diminta_oleh text, batal_disetujui_oleh text)
language sql stable security invoker set search_path = public, mb as $$
  select * from (
    select 'mutasi'::text, m.kode_toko, m.no_dok, m.waktu, m.alasan, m.dari, m.ke, m.jumlah_baris, m.total_qty,
           m.dibatalkan_at, m.alasan_batal, m.batal_diminta_oleh, m.batal_disetujui_oleh
    from mutasi_toko m
    where coalesce(p_jenis, '') in ('', 'mutasi')
      and (p_kode_toko is null or m.kode_toko = p_kode_toko)
      and mb.tgl_wib(m.waktu) between p_dari and p_sampai
    union all
    select 'penerimaan', h.kode_toko, h.no_sj, coalesce(h.dicatat_at, h.diterima_at), h.supplier, null, null,
           (select count(*)::int from penerimaan_toko_baris b where b.kode_toko = h.kode_toko and b.no_sj = h.no_sj),
           h.total_biji, h.dibatalkan_at, h.alasan_batal, h.batal_diminta_oleh, h.batal_disetujui_oleh
    from penerimaan_toko h
    where coalesce(p_jenis, '') in ('', 'penerimaan')
      and (p_kode_toko is null or h.kode_toko = p_kode_toko)
      and mb.tgl_wib(coalesce(h.dicatat_at, h.diterima_at)) between p_dari and p_sampai
  ) d
  order by 4 desc, 3 desc
  limit least(greatest(coalesce(p_batas, 2000), 1), 5000)
$$;
revoke all on function public.laporan_dokumen_toko(date, date, char, text, int) from public, anon;
grant execute on function public.laporan_dokumen_toko(date, date, char, text, int) to authenticated, service_role;


-- Penerimaan Barang Trizone toko: tanggal barang masuk stok (waktu dicatat di toko) dan dibatalkan (WIB)
create or replace function mb.terima_sj_toko(p_kode char(3))
returns table (no_sj text, kunci text, tgl_terima date, tgl_batal date)
language sql stable security definer set search_path = public, mb as $$
  select p.no_sj, mb.no_sj_kunci(p.no_sj), mb.tgl_wib(coalesce(p.dicatat_at, p.diterima_at)), mb.tgl_wib(p.dibatalkan_at)
  from penerimaan_toko p where p.kode_toko = p_kode and p.diterima_at is not null
$$;
