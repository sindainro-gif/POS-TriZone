-- =====================================================================
-- Mother Base Trizone — Keuangan: pembulatan sisa faktur pemasok
--
-- Sisa tagihan yang sangat kecil dan tidak ditransfer (mis. faktur Rp 1.119.398,40 dibayar Rp 1.119.398) dibukukan ke akun
-- baru 4203 Pembulatan supaya fakturnya lunas:
--   * Pembulatan dicatat sebagai pembayaran dengan akun sumber 4203 sebesar sisa faktur, langsung dibagi ke faktur itu.
--     Jurnalnya mengikuti jurnal pembayaran yang sudah ada: Utang Usaha (2101) / Pembulatan (4203), pada tanggal
--     pembulatan (tanggal pembayaran terakhir faktur itu, atau tanggal yang diisi). Sebelum tanggal mulai pembukuan
--     tidak dijurnal, sama seperti pembayaran lain.
--   * Batas: sisa faktur paling banyak mb.batas_pembulatan() (Rp 1.000) dan fakturnya sudah pernah dibayar.
--   * keuangan_ap_pembulatan(faktur, tanggal): tombol "Bulatkan sisa" di web. mb.ap_bagi menerima { faktur_id, jumlah,
--     bulatkan: true }: sisa faktur sesudah pembagian itu langsung dibulatkan (satu transaksi dengan pembagiannya).
--   * Membatalkan pembagian pembulatan ikut membatalkan pembayaran pembulatannya.
-- mb.ap_bagi dan keuangan_ap_batal_bagi disalin persis dari migrasi 31, lalu ditambah bagian di atas.
-- Web lama tidak mengirim "bulatkan" (perilaku lama tetap); web baru butuh migrasi ini lebih dulu.
-- =====================================================================

insert into akun (kode, nama, kelompok, jenis, saldo_normal, urutan) values
  ('4203', 'Pembulatan', 'Pendapatan Lain', 'pendapatan', 'K', 3230)
on conflict (kode) do nothing;

alter table pembayaran drop constraint if exists pembayaran_akun_check;
alter table pembayaran add constraint pembayaran_akun_check check (akun in ('1101', '1103', '1104', '3101', '4203'));

-- Sisa faktur terbesar yang boleh dibulatkan
create or replace function mb.batas_pembulatan() returns numeric
language sql immutable as $$ select 1000::numeric $$;

-- Bukukan sisa faktur ke Pembulatan (tanpa cek hak akses: dipanggil dari fungsi yang sudah memeriksanya)
create or replace function mb.ap_bulatkan(p_faktur bigint, p_tanggal date) returns bigint
language plpgsql security definer set search_path = public, mb as $$
declare
  f faktur;
  v_dibayar numeric;
  v_sisa numeric;
  v_tgl date;
  v_id bigint;
begin
  select * into f from faktur where id = p_faktur for update;
  if not found then raise exception 'Faktur tidak ditemukan.'; end if;
  if f.dibatalkan_at is not null then raise exception 'Faktur % sudah dibatalkan.', f.nomor; end if;
  v_dibayar := mb.faktur_dibayar(f.id);
  v_sisa := f.total - v_dibayar;
  if v_sisa <= 0 then raise exception 'Faktur % sudah lunas.', f.nomor; end if;
  if v_dibayar <= 0 then
    raise exception 'Faktur % belum dibayar. Pembulatan hanya untuk sisa kecil dari faktur yang sudah dibayar.', f.nomor;
  end if;
  if v_sisa > mb.batas_pembulatan() then
    raise exception 'Sisa faktur % (%) lebih dari batas pembulatan (%).', f.nomor,
      to_char(v_sisa, 'FM999G999G999G990D00'), to_char(mb.batas_pembulatan(), 'FM999G999G999G990D00');
  end if;
  v_tgl := coalesce(p_tanggal,
    (select max(y.tanggal) from pembayaran_bagi g join pembayaran y on y.id = g.pembayaran_id
     where g.faktur_id = f.id and g.dibatalkan_at is null and y.akun <> '4203'),
    mb.tgl_wib(now()));
  if v_tgl > mb.tgl_wib(now()) then raise exception 'Tanggal pembulatan belum terjadi.'; end if;
  insert into pembayaran (kode_toko, pemasok_id, tanggal, jumlah, akun, keterangan, dibuat_oleh)
  values (f.kode_toko, f.pemasok_id, v_tgl, v_sisa, '4203', 'Pembulatan faktur ' || f.nomor, auth.uid())
  returning id into v_id;
  insert into pembayaran_bagi (pembayaran_id, faktur_id, jumlah, dibuat_oleh) values (v_id, f.id, v_sisa, auth.uid());
  return v_id;
end $$;
revoke all on function mb.ap_bulatkan(bigint, date) from public, anon, authenticated;

-- Bulatkan sisa satu faktur (tombol di web). p_tanggal kosong = tanggal pembayaran terakhir faktur itu.
create or replace function public.keuangan_ap_pembulatan(p_faktur_id bigint, p_tanggal date default null)
returns bigint language plpgsql security definer set search_path = public, mb as $$
declare
  f faktur;
begin
  select * into f from faktur where id = p_faktur_id;
  if not found then raise exception 'Faktur tidak ditemukan.'; end if;
  perform mb.cek_ap(f.kode_toko);
  return mb.ap_bulatkan(f.id, p_tanggal);
end $$;
revoke all on function public.keuangan_ap_pembulatan(bigint, date) from public, anon;
grant execute on function public.keuangan_ap_pembulatan(bigint, date) to authenticated, service_role;

-- p_bagi = [{ faktur_id, jumlah, bulatkan? }]. Faktur harus milik toko & pemasok yang sama, jumlah tidak melebihi sisa faktur, dan
-- total tidak melebihi sisa pembayaran yang belum dibagi. (salinan migrasi 31 + bulatkan)
create or replace function mb.ap_bagi(p_bayar bigint, p_bagi jsonb) returns int
language plpgsql security definer set search_path = public, mb as $$
declare
  y pembayaran;
  f faktur;
  x jsonb;
  v_n int := 0;
  v_jml numeric;
  v_bulat boolean;
  v_total numeric := 0;
begin
  if p_bagi is null or jsonb_typeof(p_bagi) = 'null' then return 0; end if;
  if jsonb_typeof(p_bagi) <> 'array' then raise exception 'Pembagian tidak valid.'; end if;
  select * into y from pembayaran where id = p_bayar for update;
  if not found or y.dibatalkan_at is not null then raise exception 'Pembayaran tidak ditemukan atau sudah dibatalkan.'; end if;
  for x in select * from jsonb_array_elements(p_bagi) loop
    v_jml := coalesce(nullif(x->>'jumlah', '')::numeric, 0);
    v_bulat := coalesce(nullif(x->>'bulatkan', '')::boolean, false);
    if v_jml = 0 and not v_bulat then continue; end if;
    if v_jml < 0 then raise exception 'Jumlah pembagian tidak boleh minus.'; end if;
    if v_jml <> round(v_jml, 2) then raise exception 'Jumlah pembagian maksimal 2 angka di belakang koma.'; end if;
    select * into f from faktur where id = nullif(x->>'faktur_id', '')::bigint for update;
    if not found then raise exception 'Faktur tidak ditemukan.'; end if;
    if f.dibatalkan_at is not null then raise exception 'Faktur % sudah dibatalkan.', f.nomor; end if;
    if f.kode_toko <> y.kode_toko or f.pemasok_id <> y.pemasok_id then
      raise exception 'Faktur % bukan dari pemasok / toko pembayaran ini.', f.nomor;
    end if;
    if v_jml > 0 then
      if v_jml > f.total - mb.faktur_dibayar(f.id) then
        raise exception 'Pembagian ke faktur % (%) melebihi sisa tagihannya (%).', f.nomor,
          to_char(v_jml, 'FM999G999G999G990D00'), to_char(f.total - mb.faktur_dibayar(f.id), 'FM999G999G999G990D00');
      end if;
      insert into pembayaran_bagi (pembayaran_id, faktur_id, jumlah, dibuat_oleh) values (y.id, f.id, v_jml, auth.uid());
      v_n := v_n + 1;
      v_total := v_total + v_jml;
    end if;
    -- bulatkan: sisa kecil faktur ini (setelah pembagian di atas) dibukukan ke Pembulatan pada tanggal pembayaran
    if v_bulat and f.total - mb.faktur_dibayar(f.id) > 0 then perform mb.ap_bulatkan(f.id, y.tanggal); end if;
  end loop;
  if mb.bayar_dibagi(y.id) > y.jumlah then
    raise exception 'Jumlah yang dibagi (%) melebihi sisa pembayaran yang belum dibagi.', to_char(v_total, 'FM999G999G999G990D00');
  end if;
  return v_n;
end $$;

-- Batalkan satu pembagian (salah bagi): faktur kembali terbuka, sisa pembayaran bisa dibagi ulang (salinan migrasi 31 + pembulatan)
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
  -- Pembulatan dibuat khusus untuk faktur itu: pembayaran pembulatannya ikut dibatalkan (tidak bisa dibagi ke faktur lain)
  update pembayaran set dibatalkan_at = now(), dibatalkan_oleh = auth.uid(), alasan_batal = btrim(p_alasan)
  where id = b.pembayaran_id and akun = '4203' and dibatalkan_at is null;
end $$;

notify pgrst, 'reload schema';
