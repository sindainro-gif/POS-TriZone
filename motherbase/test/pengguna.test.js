'use strict';
// Uji logika Edge Function `pengguna` dengan admin & database tiruan: node motherbase/test/pengguna.test.js
const assert = require('assert');
const path = require('path');

let lulus = 0;
async function t(nama, fn) {
  try { await fn(); lulus++; console.log('  ✓', nama); } catch (e) { console.error('  ✗', nama, '\n   ', e.stack || e.message); process.exitCode = 1; }
}

(async () => {
  const { kelolaPengguna } = await import(path.join(__dirname, '../supabase/functions/pengguna/pengguna.mjs'));

  // Tiruan: akun Supabase Auth (admin) dan RPC database dengan aturan yang sama seperti migrasi
  function dunia({ peran = 'owner', aturGagal = null } = {}) {
    const w = { akun: new Map([['owner@x.id', { id: 'u-owner', sandi: 'lama' }]]), pengguna: new Map([['owner@x.id', { peran: 'owner', aktif: true, wajib: false }]]), riwayat: {}, log: [] };
    let n = 0;
    w.admin = {
      createUser: async ({ email, password }) => {
        w.log.push(['createUser', email]);
        if (w.akun.has(email)) throw new Error('A user with this email address has already been registered');
        const id = `u-${++n}`;
        w.akun.set(email, { id, sandi: password });
        return id;
      },
      updateUserById: async (id, { password }) => {
        w.log.push(['updateUserById', id]);
        for (const a of w.akun.values()) if (a.id === id) a.sandi = password;
      },
      deleteUser: async (id) => {
        w.log.push(['deleteUser', id]);
        for (const [e, a] of w.akun) if (a.id === id) { w.akun.delete(e); w.pengguna.delete(e); } // pengguna ikut cascade
      },
    };
    w.db = {
      rpc: async (fn, a = {}) => {
        w.log.push([fn]);
        if (fn === 'saya') return { email: 'owner@x.id', peran, aktif: true };
        if (fn === 'daftar_pengguna') return [...w.pengguna].map(([email, p]) => ({ id: w.akun.get(email).id, email, ...p }));
        if (fn === 'atur_pengguna') {
          if (aturGagal) throw new Error(aturGagal);
          if (!w.akun.has(a.p_email)) throw new Error('Akun belum ada');
          w.pengguna.set(a.p_email, { nama: a.p_nama, peran: a.p_peran, kode_toko: a.p_kode_toko, aktif: a.p_aktif, wajib: false, ...('p_toko_lain' in a ? { toko_lain: a.p_toko_lain } : {}) });
          return {};
        }
        if (fn === 'wajibkan_ganti_sandi') { w.pengguna.get(a.p_email).wajib = true; return null; }
        if (fn === 'riwayat_pengguna') return w.akun.has(a.p_email) ? { total: w.riwayat[a.p_email] || 0, rincian: [] } : null;
        throw new Error(`rpc ${fn}?`);
      },
    };
    w.jalan = (permintaan) => kelolaPengguna({ admin: w.admin, db: w.db, permintaan });
    return w;
  }
  const ditolak = async (p, status, re) => {
    await assert.rejects(p, (e) => e.status === status && re.test(e.message), `harus gagal ${status} ${re}`);
  };

  await t('hanya owner', async () => {
    const w = dunia({ peran: 'admin_kantor' });
    await ditolak(w.jalan({ aksi: 'buat', email: 'a@x.id', nama: 'A', peran: 'gudang', sandi: 'sementara1' }), 403, /Hanya owner/);
    assert.ok(!w.log.some(([f]) => f === 'createUser'));
  });

  await t('tanpa login yang sah → 401', async () => {
    const w = dunia();
    w.db.rpc = async () => { throw new Error('permission denied for function saya'); };
    await ditolak(w.jalan({ aksi: 'buat', email: 'a@x.id', nama: 'A', peran: 'gudang', sandi: 'sementara1' }), 401, /login ulang/);
  });

  await t('buat: akun baru (email dirapikan), data pengguna, wajib ganti sandi', async () => {
    const w = dunia();
    assert.deepStrictEqual(await w.jalan({ aksi: 'buat', email: '  Toko.Baru@X.id ', nama: ' Bu Ani ', peran: 'pemilik_toko', kode_toko: 'MLG', sandi: 'sementara1' }),
      { ok: true, email: 'toko.baru@x.id' });
    assert.strictEqual(w.akun.get('toko.baru@x.id').sandi, 'sementara1');
    assert.deepStrictEqual(w.pengguna.get('toko.baru@x.id'), { nama: 'Bu Ani', peran: 'pemilik_toko', kode_toko: 'MLG', aktif: true, wajib: true });
  });

  await t('buat: email tidak valid / sandi pendek / nama kosong ditolak', async () => {
    const w = dunia();
    await ditolak(w.jalan({ aksi: 'buat', email: 'bukan-email', nama: 'A', peran: 'gudang', sandi: 'sementara1' }), 400, /Email tidak valid/);
    await ditolak(w.jalan({ aksi: 'buat', email: 'a@x.id', nama: 'A', peran: 'gudang', sandi: 'pendek' }), 400, /minimal 8/);
    await ditolak(w.jalan({ aksi: 'buat', email: 'a@x.id', nama: ' ', peran: 'gudang', sandi: 'sementara1' }), 400, /Nama wajib/);
    assert.strictEqual(w.akun.size, 1);
  });

  await t('buat: data pengguna ditolak database → akun yang baru dibuat dihapus lagi', async () => {
    const w = dunia({ aturGagal: 'Kode toko wajib diisi untuk pemilik toko' });
    await ditolak(w.jalan({ aksi: 'buat', email: 'b@x.id', nama: 'B', peran: 'pemilik_toko', sandi: 'sementara1' }), 400, /Kode toko wajib/);
    assert.ok(!w.akun.has('b@x.id'));
    assert.ok(w.log.some(([f]) => f === 'deleteUser'));
  });

  await t('buat: email sudah di daftar → 409; akun Supabase lama tanpa data pengguna → dipakai, sandi diganti', async () => {
    const w = dunia();
    await ditolak(w.jalan({ aksi: 'buat', email: 'owner@x.id', nama: 'X', peran: 'gudang', sandi: 'sementara1' }), 409, /sudah terdaftar/);
    w.akun.set('lama@x.id', { id: 'u-lama', sandi: 'dari-dashboard' });
    assert.deepStrictEqual(await w.jalan({ aksi: 'buat', email: 'lama@x.id', nama: 'Lama', peran: 'gudang', sandi: 'sementara1' }), { ok: true, email: 'lama@x.id', akun_lama: true });
    assert.strictEqual(w.akun.get('lama@x.id').sandi, 'sementara1');
    assert.strictEqual(w.pengguna.get('lama@x.id').wajib, true);
  });

  await t('reset sandi: sandi baru & wajib ganti; bukan untuk diri sendiri; pengguna tak dikenal 404', async () => {
    const w = dunia();
    await w.jalan({ aksi: 'buat', email: 'c@x.id', nama: 'C', peran: 'gudang', sandi: 'sementara1' });
    w.pengguna.get('c@x.id').wajib = false;
    assert.deepStrictEqual(await w.jalan({ aksi: 'reset_sandi', email: 'c@x.id', sandi: 'sementara2' }), { ok: true, email: 'c@x.id' });
    assert.strictEqual(w.akun.get('c@x.id').sandi, 'sementara2');
    assert.strictEqual(w.pengguna.get('c@x.id').wajib, true);
    await ditolak(w.jalan({ aksi: 'reset_sandi', email: 'owner@x.id', sandi: 'sementara2' }), 400, /akun sendiri/);
    await ditolak(w.jalan({ aksi: 'reset_sandi', email: 'z@x.id', sandi: 'sementara2' }), 404, /tidak ditemukan/);
    await ditolak(w.jalan({ aksi: 'ubah_email', email: 'c@x.id', sandi: 'sementara2' }), 400, /Aksi tidak dikenal/);
  });

  await t('hapus: tanpa riwayat → akun & data pengguna hilang; sendiri, tak dikenal, punya riwayat, owner terakhir ditolak', async () => {
    const w = dunia();
    await w.jalan({ aksi: 'buat', email: 'uji@x.id', nama: 'Akun Uji', peran: 'pemilik_toko', kode_toko: 'TRP', sandi: 'sementara1' });
    assert.deepStrictEqual(await w.jalan({ aksi: 'hapus', email: ' UJI@x.id ' }), { ok: true, email: 'uji@x.id' });
    assert.ok(!w.akun.has('uji@x.id') && !w.pengguna.has('uji@x.id'));
    await ditolak(w.jalan({ aksi: 'hapus', email: 'owner@x.id' }), 400, /Akun sendiri/);
    await ditolak(w.jalan({ aksi: 'hapus', email: 'z@x.id' }), 404, /tidak ditemukan/);
    await w.jalan({ aksi: 'buat', email: 'staf@x.id', nama: 'Staf', peran: 'gudang', sandi: 'sementara1' });
    w.riwayat['staf@x.id'] = 3;
    await ditolak(w.jalan({ aksi: 'hapus', email: 'staf@x.id' }), 409, /3 riwayat[\s\S]*Nonaktifkan/);
    assert.ok(w.akun.has('staf@x.id'));
    // Owner lain yang aktif masih ada → owner bisa dihapus; owner aktif terakhir tidak
    await w.jalan({ aksi: 'buat', email: 'owner2@x.id', nama: 'Owner 2', peran: 'owner', sandi: 'sementara1' });
    w.pengguna.get('owner@x.id').aktif = false;
    await ditolak(w.jalan({ aksi: 'hapus', email: 'owner2@x.id' }), 400, /Owner aktif terakhir/);
    w.pengguna.get('owner@x.id').aktif = true;
    assert.deepStrictEqual(await w.jalan({ aksi: 'hapus', email: 'owner2@x.id' }), { ok: true, email: 'owner2@x.id' });
    const bukanOwner = dunia({ peran: 'admin_kantor' });
    await ditolak(bukanOwner.jalan({ aksi: 'hapus', email: 'owner@x.id' }), 403, /Hanya owner/);
  });

  await t('buat: staf toko membawa kode toko; peran kantor tidak', async () => {
    const w = dunia();
    await w.jalan({ aksi: 'buat', email: 'staf@x.id', nama: 'Staf', peran: 'staf_toko', kode_toko: 'TRP', sandi: 'sementara1' });
    assert.strictEqual(w.pengguna.get('staf@x.id').kode_toko, 'TRP');
    await w.jalan({ aksi: 'buat', email: 'adm@x.id', nama: 'Adm', peran: 'admin_kantor', kode_toko: 'TRP', sandi: 'sementara1' });
    assert.strictEqual(w.pengguna.get('adm@x.id').kode_toko, null);
  });

  await t('buat: pemilik toko + keuangan membawa toko utama & toko lain; peran kantor tanpa toko lain', async () => {
    const w = dunia();
    await w.jalan({ aksi: 'buat', email: 'pk@x.id', nama: 'PK', peran: 'pemilik_keuangan', kode_toko: 'MLG', toko_lain: ['TRP', 'PAM'], sandi: 'sementara1' });
    assert.deepStrictEqual([w.pengguna.get('pk@x.id').kode_toko, w.pengguna.get('pk@x.id').toko_lain], ['MLG', ['TRP', 'PAM']]);
    await w.jalan({ aksi: 'buat', email: 'pt@x.id', nama: 'PT', peran: 'pemilik_toko', kode_toko: 'TRP', sandi: 'sementara1' });
    assert.ok(!('toko_lain' in w.pengguna.get('pt@x.id')));   // tanpa isian = tidak diubah
    await w.jalan({ aksi: 'buat', email: 'ad2@x.id', nama: 'Ad', peran: 'admin_kantor', kode_toko: 'TRP', toko_lain: ['MLG'], sandi: 'sementara1' });
    assert.deepStrictEqual([w.pengguna.get('ad2@x.id').kode_toko, 'toko_lain' in w.pengguna.get('ad2@x.id')], [null, false]);
  });

  console.log(`\n${lulus} uji pengguna lulus`);
})();
