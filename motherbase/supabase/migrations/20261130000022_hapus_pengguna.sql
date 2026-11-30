-- =====================================================================
-- Mother Base Trizone — Hapus pengguna: cek riwayat dulu
--
-- riwayat_pengguna(email): berapa baris riwayat yang mencatat pengguna ini sebagai pelaku (menyetujui SO,
-- membuat opname kantor / PO, mengimpor surat jalan / retur, mencatat harga, …). Kolom diambil otomatis dari
-- semua foreign key ke pengguna(id) yang TIDAK cascade, jadi tabel baru ikut terhitung. Percakapan asisten
-- (cascade) tidak dihitung: ikut terhapus bersama penggunanya.
-- Edge Function `pengguna` (aksi hapus) hanya menghapus akun bila total = 0; selain itu pengguna dinonaktifkan.
-- Hanya owner.
-- =====================================================================

create or replace function public.riwayat_pengguna(p_email text)
returns jsonb language plpgsql stable security definer set search_path = public, mb as $$
declare
  v_id     uuid;
  r        record;
  n        bigint;
  v_total  bigint := 0;
  v_rinci  jsonb := '[]'::jsonb;
begin
  if mb.peran_saya() is distinct from 'owner' then raise exception 'Hanya owner yang boleh mengatur pengguna'; end if;
  select u.id into v_id from auth.users u where lower(u.email) = lower(btrim(p_email));
  if v_id is null then return null; end if;

  for r in
    select c.conrelid::regclass::text as tabel, a.attname as kolom
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'public.pengguna'::regclass and array_length(c.conkey, 1) = 1
      and c.confdeltype <> 'c'
    order by 1, 2
  loop
    execute format('select count(*) from %s where %I = $1', r.tabel, r.kolom) into n using v_id;
    if n > 0 then
      v_total := v_total + n;
      v_rinci := v_rinci || jsonb_build_object('tabel', r.tabel, 'kolom', r.kolom, 'n', n);
    end if;
  end loop;
  return jsonb_build_object('id', v_id, 'total', v_total, 'rincian', v_rinci);
end $$;

revoke all on function public.riwayat_pengguna(text) from public, anon;
grant execute on function public.riwayat_pengguna(text) to authenticated, service_role;
