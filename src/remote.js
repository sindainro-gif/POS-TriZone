'use strict';
// Layanan jaringan LAN: PC Gudang (server) menyimpan database, PC Kasir (klien) memanggilnya lewat HTTP.
// Tanpa Electron agar bisa diuji dengan Node biasa.
const http = require('http');
const crypto = require('crypto');

const DEFAULT_PORT = 4785;
const MAX_BODY = 5 * 1024 * 1024;

function posError(msg, extra = {}) {
  const e = new Error(msg);
  e.userFacing = true;
  Object.assign(e, extra);
  return e;
}

function sameKey(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function newPairKey() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

/**
 * Server RPC. `getKey()` dibaca tiap permintaan (kode bisa diganti tanpa restart).
 * `call(method, args)` menjalankan perintah; dijalankan berurutan oleh satu proses Node.
 */
function startServer({ port = DEFAULT_PORT, host = '0.0.0.0', getKey, call, info = () => ({}) }) {
  const send = (res, status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/ping') return send(res, 200, { ok: true, app: 'POS Tri-Zone', ...info() });
    if (req.method !== 'POST' || req.url !== '/rpc') return send(res, 404, { ok: false, error: 'Tidak ditemukan.' });
    if (!sameKey(req.headers['x-pos-key'], getKey())) return send(res, 401, { ok: false, error: 'Kode pasangan salah. Periksa kode di PC Server.' });
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { send(res, 413, { ok: false, error: 'Data terlalu besar.' }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', async () => {
      if (res.writableEnded) return;
      let msg;
      try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { return send(res, 400, { ok: false, error: 'Permintaan tidak valid.' }); }
      try {
        const data = await call(String(msg.method || ''), Array.isArray(msg.args) ? msg.args : []);
        send(res, 200, { ok: true, data: data === undefined ? null : data });
      } catch (err) {
        if (!err.userFacing) console.error('[rpc]', msg.method, err);
        send(res, 200, { ok: false, error: err.message || String(err) });
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', (err) => reject(err.code === 'EADDRINUSE'
      ? posError(`Port ${port} sudah dipakai program lain. Tutup program itu atau ganti port.`)
      : err));
    server.listen(port, host, () => resolve(server));
  });
}

function request({ host, port, key, method, path, body, timeout }) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({
      host, port, path, method,
      headers: { 'Content-Type': 'application/json', 'X-POS-Key': key || '', ...(data ? { 'Content-Length': data.length } : {}) },
      timeout,
      // Tanpa koneksi keep-alive: setelah PC gudang dinyalakan ulang, socket lama yang sudah mati
      // tidak dipakai lagi (permintaan pertama setelah koneksi kembali langsung berhasil)
      agent: false,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (_) { reject(posError('Balasan PC Server tidak dikenali.')); }
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', (err) => reject(posError(
      `Tidak terhubung ke PC Server (${host}:${port}). Pastikan PC Server menyala, aplikasi POS terbuka dalam mode Server, dan kedua PC satu jaringan.`,
      { network: true, code: err.code },
    )));
    if (data) req.write(data);
    req.end();
  });
}

// version = versi aplikasi komputer ini (untuk pesan bila PC Server masih versi lama)
// setHost(): alamat PC Server bisa diganti tanpa membuat ulang klien (PC Server pindah alamat IP)
function createRemoteClient({ host: host0, port = DEFAULT_PORT, key, timeout = 10000, version = '' }) {
  let host = host0;
  let serverVersion = ''; // dari ping terakhir
  async function rpc(method, args) {
    const r = await request({ host, port, key, method: 'POST', path: '/rpc', body: { method, args }, timeout });
    if (!r.ok) {
      // PC Server versi lama belum mengenal perintah fitur baru: jelaskan, jangan tampilkan nama perintah internal
      if (/^Perintah tidak dikenal: /.test(String(r.error || ''))) {
        throw posError(`Fitur ini belum ada di PC Server karena aplikasinya masih versi lama${serverVersion ? ` (${serverVersion})` : ''}. `
          + `Perbarui aplikasi POS di PC Server${version ? ` ke versi ${version}` : ''} (sama dengan komputer ini), lalu coba lagi.`, { outdated: true });
      }
      throw posError(r.error || 'Perintah gagal di PC Server.');
    }
    return r.data;
  }
  async function ping(t = 3000) {
    const r = await request({ host, port, method: 'GET', path: '/ping', timeout: t });
    if (!r.ok || r.app !== 'POS Tri-Zone') throw posError('Alamat itu bukan aplikasi POS Tri-Zone.');
    serverVersion = String(r.version || '');
    return r;
  }
  // svc.namaMetode(...args) → dijalankan di PC gudang
  const services = new Proxy({}, {
    get(_t, name) {
      if (typeof name !== 'string' || name === 'then') return undefined;
      return (...args) => rpc(name, args);
    },
  });
  return { rpc, ping, services, setHost: (h) => { host = h; }, get host() { return host; } };
}

// ---------------------------------------------------------------- Cari PC Server di jaringan toko
// Alamat IP PC Server bisa berubah (mati lampu, router dinyalakan ulang). PC Kasir mencari sendiri: setiap alamat
// di jaringan /24 komputer ini dicoba GET /ping di port POS. Tidak perlu perubahan di PC Server (versi lama pun
// ketemu). Alamat link-local 169.254.x (adaptor tanpa router) dilewati.

// Awalan jaringan /24 (mis. '192.168.1') dari adaptor IPv4 komputer ini, beserta alamatnya sendiri
function lanSubnets(ifaces = require('os').networkInterfaces()) {
  const out = new Map();
  for (const i of Object.values(ifaces).flat()) {
    if (!i || i.family !== 'IPv4' || i.internal || /^169\.254\./.test(i.address)) continue;
    const prefix = i.address.split('.').slice(0, 3).join('.');
    if (!out.has(prefix)) out.set(prefix, new Set());
    out.get(prefix).add(i.address);
  }
  return [...out].map(([prefix, own]) => ({ prefix, own: [...own] }));
}

/**
 * Cari aplikasi POS Tri-Zone mode Server. Hasil: [{ host, port, store_name, version, paired }]
 * paired = kode pasangan `key` diterima server itu (PC Server toko ini). preferHost dicoba lebih dulu.
 * stopWhenPaired = berhenti begitu satu server dengan kode cocok ditemukan (pemulihan otomatis).
 */
async function findServers({ port = DEFAULT_PORT, key = '', subnets = lanSubnets(), preferHost = '', timeout = 800,
  concurrency = 64, stopWhenPaired = false, probe } = {}) {
  const hosts = [];
  if (preferHost) hosts.push(preferHost);
  for (const { prefix, own } of subnets) {
    for (let n = 1; n <= 254; n++) {
      const h = `${prefix}.${n}`;
      if (!own.includes(h) && h !== preferHost) hosts.push(h);
    }
  }
  const ping = probe || ((h) => request({ host: h, port, method: 'GET', path: '/ping', timeout }));
  const found = [];
  let stop = false;
  let next = 0;
  async function worker() {
    while (!stop && next < hosts.length) {
      const h = hosts[next++];
      let r;
      try { r = await ping(h); } catch (_) { continue; }
      if (!r || !r.ok || r.app !== 'POS Tri-Zone') continue;
      const s = { host: h, port, store_name: String(r.store_name || ''), version: String(r.version || ''), paired: false };
      if (key) {
        try {
          const c = createRemoteClient({ host: h, port, key, timeout: 3000 });
          await c.rpc('meta', []);
          s.paired = true;
        } catch (_) { /* kode pasangan beda: PC Server lain */ }
      }
      found.push(s);
      if (stopWhenPaired && s.paired) stop = true;
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, hosts.length) }, worker));
  // Yang kode pasangannya cocok dulu, lalu urut alamat
  const num = (h) => h.split('.').reduce((a, b) => a * 256 + Number(b), 0);
  return found.sort((a, b) => (b.paired - a.paired) || (num(a.host) - num(b.host)));
}

module.exports = { startServer, createRemoteClient, newPairKey, findServers, lanSubnets, DEFAULT_PORT };
