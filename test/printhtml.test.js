'use strict';
// Uji halaman cetak lewat file sementara: node test/printhtml.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadHtml } = require('../src/printhtml');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-uji-cetak-'));
  try {
    const html = `<!doctype html><meta charset="utf-8"><p>Rp 1.000 × 2 — ✓ #%</p>${'x'.repeat(5 * 1024 * 1024)}`;
    let isi;
    await loadHtml({ loadFile: async (f) => { isi = fs.readFileSync(f, 'utf8'); } }, html, root);
    assert.ok(isi === html, 'isi halaman harus utuh');
    assert.deepStrictEqual(fs.readdirSync(root), []);
    console.log('  ✓ halaman 5 MB dimuat utuh, file sementara dihapus');

    const asli = console.error;
    console.error = () => {};
    try {
      const gagal = { loadFile: async () => { throw Object.assign(new Error(`ERR_FAILED loading '${'x'.repeat(5000)}'`), { code: 'ERR_FAILED' }); } };
      await assert.rejects(loadHtml(gagal, html, root), (e) => e.userFacing && e.message.length < 200 && /ERR_FAILED/.test(e.message));
    } finally { console.error = asli; }
    assert.deepStrictEqual(fs.readdirSync(root), []);
    console.log('  ✓ gagal dibuka: pesan singkat, file sementara tetap dihapus');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  console.log('\n2 tes halaman cetak lulus.');
})().catch((e) => { console.error(e); process.exitCode = 1; });
