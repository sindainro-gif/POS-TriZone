-- =====================================================================
-- Mother Base Trizone — Laporan Penerimaan Barang (menu Laporan)
--
-- laporan_penerimaan(dari, sampai, toko, status, kategori): rincian penerimaan barang toko per baris barang.
--   * Tanggal = tanggal terima barang di Trizone (diterima_at, WIB).
--   * Qty dalam Biji, ditambah satuan masuk & isi dari master barang (untuk Coly).
--   * status: 'sah' (bawaan, tidak dibatalkan) / 'batal' (dibatalkan di toko dengan PIN) / 'semua'.
--   * kategori: opsional, dari master barang (kalau kosong: kategori di toko), tanpa beda huruf besar/kecil.
-- jsonb supaya tidak kena batas 1.000 baris API. Hak akses ikut RLS (security invoker): kantor semua toko,
-- pemilik toko hanya tokonya.
-- =====================================================================

create or replace function public.laporan_penerimaan(p_dari date, p_sampai date, p_kode_toko char(3) default null,
                                                     p_status text default 'sah', p_kategori text default null)
returns jsonb language plpgsql stable security invoker set search_path = public, mb as $$
declare
  v_kat    text := upper(nullif(btrim(p_kategori), ''));
  v_status text := coalesce(nullif(btrim(p_status), ''), 'sah');
begin
  if p_dari is null or p_sampai is null or p_sampai < p_dari then raise exception 'Periode tidak valid.'; end if;
  if v_status not in ('sah', 'batal', 'semua') then raise exception 'Status tidak dikenal.'; end if;

  return jsonb_build_object('baris', coalesce((
    select jsonb_agg(jsonb_build_object(
             'tanggal', mb.tgl_wib(h.diterima_at), 'diterima_at', h.diterima_at, 'kode_toko', h.kode_toko,
             'no_sj', h.no_sj, 'supplier', h.supplier, 'catatan', h.catatan, 'baris_ke', b.baris_ke,
             'sku', b.sku, 'nama', coalesce(m.nama, pt.nama), 'kategori', x.kat, 'qty', b.qty,
             'satuan_input', b.satuan_input, 'zona', b.zona,
             'satuan_masuk', coalesce(m.satuan_masuk, pt.pack_unit), 'isi', coalesce(m.rasio_isi, pt.pack_ratio, 1),
             'dibatalkan_at', h.dibatalkan_at, 'alasan_batal', h.alasan_batal)
           order by h.diterima_at, h.kode_toko, h.no_sj, b.baris_ke)
    from penerimaan_toko h
    join penerimaan_toko_baris b on b.kode_toko = h.kode_toko and b.no_sj = h.no_sj
    left join produk m on m.sku = b.sku
    left join produk_toko pt on pt.kode_toko = b.kode_toko and pt.sku = b.sku
    cross join lateral (select upper(coalesce(nullif(btrim(m.kategori), ''), nullif(btrim(pt.kategori), ''))) as kat) x
    where mb.tgl_wib(h.diterima_at) between p_dari and p_sampai
      and (p_kode_toko is null or h.kode_toko = p_kode_toko)
      and (v_status = 'semua' or (v_status = 'batal') = (h.dibatalkan_at is not null))
      and (v_kat is null or x.kat = v_kat)
  ), '[]'::jsonb));
end $$;

revoke all on function public.laporan_penerimaan(date, date, char, text, text) from public, anon;
grant execute on function public.laporan_penerimaan(date, date, char, text, text) to authenticated, service_role;
