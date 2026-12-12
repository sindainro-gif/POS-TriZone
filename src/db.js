'use strict';
// Pembungkus SQLite lokal berbasis sql.js (WebAssembly) — tanpa kompilasi native.
// Seluruh database disimpan ke satu file dan ditulis ulang secara atomik setelah setiap transaksi
// (file sementara + fsync + rename: tahan mati listrik, lihat safewrite.js).
const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const { writeDurable, replaceDurable, copyDurable, renameRetry } = require('./safewrite');

const SCHEMA = `
-- ========================================================
-- PARTISI A: MASTER DATA & INVENTARIS PERMANEN
-- ========================================================
CREATE TABLE IF NOT EXISTS products (
    sku TEXT PRIMARY KEY,
    barcode TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    brand TEXT DEFAULT '-',
    category TEXT DEFAULT 'Umum',
    unit_price INTEGER NOT NULL,
    base_unit TEXT DEFAULT 'Biji',
    pack_unit TEXT DEFAULT 'Dus',
    pack_ratio INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS inventory (
    sku TEXT PRIMARY KEY,
    floor_stock INTEGER DEFAULT 0,
    warehouse_stock INTEGER DEFAULT 0,
    damaged_stock INTEGER DEFAULT 0,
    shopee_stock INTEGER DEFAULT 0, -- Gudang Shopee: stok khusus penjualan online, terpisah dari toko
    min_floor_alert INTEGER DEFAULT 5,
    sold_out_at DATETIME, -- terisi saat display toko habis/minus karena terjual di kasir (merah di Saran Restock)
    FOREIGN KEY (sku) REFERENCES products(sku) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS stock_receptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reference_no TEXT UNIQUE NOT NULL,
    supplier_name TEXT,
    notes TEXT,
    received_at DATETIME DEFAULT (datetime('now','localtime')),
    total_items_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_reception_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reception_id INTEGER NOT NULL,
    sku TEXT NOT NULL,
    quantity_received INTEGER NOT NULL,
    pack_type TEXT DEFAULT 'Biji',
    destination TEXT NOT NULL CHECK(destination IN ('warehouse', 'floor', 'damaged', 'shopee')),
    FOREIGN KEY (reception_id) REFERENCES stock_receptions(id) ON DELETE CASCADE,
    FOREIGN KEY (sku) REFERENCES products(sku)
);

-- 'customer' = retur dari pelanggan (sumber eksternal),
-- 'supplier' = retur keluar ke pabrik, 'disposed' = dibuang/dimusnahkan, 'shopee_sold' = terjual di Shopee (tujuan eksternal)
CREATE TABLE IF NOT EXISTS stock_transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sku TEXT NOT NULL,
    from_zone TEXT NOT NULL CHECK(from_zone IN ('floor', 'warehouse', 'damaged', 'shopee', 'customer')),
    to_zone TEXT NOT NULL CHECK(to_zone IN ('floor', 'warehouse', 'damaged', 'shopee', 'supplier', 'disposed', 'shopee_sold')),
    qty INTEGER NOT NULL,
    reason TEXT,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (sku) REFERENCES products(sku)
);

-- Satu form mutasi (1 arah + 1 alasan) berisi beberapa baris stock_transfers (doc_id)
-- Barang penerimaan yang kodenya belum ada di Daftar Barang (pengingat untuk admin)
CREATE TABLE IF NOT EXISTS reception_drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reference_no TEXT NOT NULL,
    supplier_name TEXT,
    notes TEXT,
    code TEXT NOT NULL,
    name TEXT,
    qty INTEGER NOT NULL,
    pack_type TEXT NOT NULL DEFAULT 'Dus',
    destination TEXT NOT NULL DEFAULT 'warehouse',
    source TEXT NOT NULL DEFAULT 'manual',
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    resolved_at DATETIME,
    reception_id INTEGER
);

CREATE TABLE IF NOT EXISTS stock_transfer_docs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_no TEXT UNIQUE NOT NULL,
    from_zone TEXT NOT NULL,
    to_zone TEXT NOT NULL,
    reason TEXT,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    line_count INTEGER NOT NULL,
    total_qty INTEGER NOT NULL
);

-- Stok opname: satu dokumen = satu zona, stok zona di-set ke hasil hitung fisik
CREATE TABLE IF NOT EXISTS stock_opname_docs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_no TEXT UNIQUE NOT NULL,
    zone TEXT NOT NULL CHECK(zone IN ('floor', 'warehouse', 'damaged', 'shopee')),
    notes TEXT,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    line_count INTEGER NOT NULL,
    plus_qty INTEGER NOT NULL DEFAULT 0,
    minus_qty INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS stock_opname_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_id INTEGER NOT NULL,
    sku TEXT NOT NULL,
    system_qty INTEGER NOT NULL,
    counted_qty INTEGER NOT NULL,
    diff INTEGER NOT NULL,
    FOREIGN KEY (doc_id) REFERENCES stock_opname_docs(id) ON DELETE CASCADE,
    FOREIGN KEY (sku) REFERENCES products(sku)
);
CREATE INDEX IF NOT EXISTS idx_opname_items_doc ON stock_opname_items(doc_id);

-- ========================================================
-- PARTISI B: DATA TRANSAKSI SHIFT KASIR
-- shift_sales = penjualan shift yang sedang berjalan. Saat tutup shift barisnya
-- dipindah ke shift_history_sales sebagai cadangan, lalu dihapus otomatis setelah hari berikutnya lewat.
-- ========================================================
CREATE TABLE IF NOT EXISTS shift_sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_no TEXT NOT NULL,
    sku TEXT NOT NULL,
    product_name TEXT NOT NULL,
    qty_sold INTEGER NOT NULL,
    unit_price INTEGER NOT NULL,
    line_total INTEGER NOT NULL,
    payment_method TEXT NOT NULL,
    created_at DATETIME DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS active_shift (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    cashier_name TEXT,
    shift_start DATETIME DEFAULT (datetime('now','localtime')),
    initial_cash INTEGER DEFAULT 0
);

-- Riwayat shift yang sudah ditutup (cadangan 4 hari kalender; yang lebih lama dihapus otomatis)
CREATE TABLE IF NOT EXISTS shift_history (
    shift_uid TEXT PRIMARY KEY,
    cashier_name TEXT,
    shift_start DATETIME,
    closed_at DATETIME NOT NULL,
    notes TEXT,
    receipts INTEGER NOT NULL DEFAULT 0,
    qty INTEGER NOT NULL DEFAULT 0,
    revenue INTEGER NOT NULL DEFAULT 0,
    cash_sales INTEGER NOT NULL DEFAULT 0,
    by_method TEXT,            -- JSON [{method, receipts, total}]
    report_dir TEXT,           -- folder laporan tutup shift (PDF / CSV)
    email_sent_at DATETIME,    -- tidak dipakai lagi (dulu: status email laporan; email sudah dihapus)
    email_error TEXT
);

-- Antrean kiriman shift ke mother base. Diisi di transaksi yang sama dengan tutup shift,
-- jadi penjualan shift tidak bisa hilang walau internet mati atau riwayat shift sudah dihapus.
CREATE TABLE IF NOT EXISTS mb_outbox_shift (
    shift_uid TEXT PRIMARY KEY,
    closed_at DATETIME NOT NULL,
    payload TEXT NOT NULL,     -- JSON { shift, sales }
    created_at DATETIME NOT NULL,
    sent_at DATETIME           -- kosong = belum diterima mother base
);
CREATE INDEX IF NOT EXISTS idx_mb_outbox_pending ON mb_outbox_shift(sent_at, closed_at);

-- Stock opname dari kantor (homebase) yang sudah diterapkan di toko ini. Dicek sebelum menerapkan,
-- jadi opname yang dikirim ulang (mis. laporan ke kantor gagal) tidak pernah diterapkan dua kali.
CREATE TABLE IF NOT EXISTS mb_opname_kantor (
    kantor_id INTEGER PRIMARY KEY,   -- id opname di mother base
    no_dok TEXT NOT NULL,            -- OPK-YYYYMMDD-NNN
    doc_no TEXT,                     -- nomor OP di toko (kosong = tidak ada barang yang dikenal)
    skipped TEXT NOT NULL DEFAULT '[]', -- JSON SKU yang tidak ada di Daftar Barang
    applied_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS shift_history_sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shift_uid TEXT NOT NULL,
    receipt_no TEXT NOT NULL,
    sku TEXT NOT NULL,
    product_name TEXT NOT NULL,
    qty_sold INTEGER NOT NULL,
    unit_price INTEGER NOT NULL,
    line_total INTEGER NOT NULL,
    payment_method TEXT NOT NULL,
    created_at DATETIME
);
CREATE INDEX IF NOT EXISTS idx_history_sales_shift ON shift_history_sales(shift_uid);
CREATE INDEX IF NOT EXISTS idx_history_closed ON shift_history(closed_at);

-- Pengaturan aplikasi (nama toko, printer, nomor struk, mother base)
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
);

-- Desain label barcode (konfigurasi disimpan sebagai JSON)
CREATE TABLE IF NOT EXISTS label_designs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    config TEXT NOT NULL,
    is_default INTEGER DEFAULT 0,
    updated_at DATETIME DEFAULT (datetime('now','localtime'))
);

-- Transaksi mode darurat yang dikirim PC kasir setelah koneksi kembali.
-- Tidak ikut dihapus saat tutup shift: mencegah transaksi tercatat dua kali bila dikirim ulang,
-- dan menyimpan tanda "perlu dicek" (status = 'check') bila display toko tidak cukup saat diterima.
CREATE TABLE IF NOT EXISTS offline_sales (
    receipt_no TEXT PRIMARY KEY,
    client_ref TEXT,
    cashier_name TEXT,
    created_at DATETIME,
    synced_at DATETIME,
    total INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('ok', 'check', 'duplicate')),
    notes TEXT,
    checked_at DATETIME
);

-- Pembatalan nota (disetujui PIN Admin). Nota asli tidak diubah: pembatalannya adalah nota BTL-... berisi
-- baris minus di shift_sales. UNIQUE(receipt_no) mencegah satu nota dibatalkan dua kali.
CREATE TABLE IF NOT EXISTS receipt_voids (
    void_no TEXT PRIMARY KEY,
    receipt_no TEXT NOT NULL UNIQUE,
    reason TEXT NOT NULL,
    requested_by TEXT NOT NULL,
    approved_by TEXT NOT NULL,
    total INTEGER NOT NULL,
    created_at DATETIME NOT NULL
);

-- Pesanan pelanggan: barang dipesan / belum dibawa, stok BELUM dipotong. Deposit = uang masuk (bukan omset);
-- saat diambil, sisa dilunasi dan dicatat sebagai penjualan biasa (shift_sales). Tidak ikut dihapus saat tutup shift.
CREATE TABLE IF NOT EXISTS customer_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_no TEXT NOT NULL UNIQUE,
    customer_name TEXT NOT NULL,
    customer_phone TEXT,
    pickup_date TEXT NOT NULL,
    notes TEXT,
    total INTEGER NOT NULL,
    deposit INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'baru' CHECK(status IN ('baru', 'diambil', 'batal')),
    created_at DATETIME NOT NULL,
    created_by TEXT,
    done_at DATETIME,
    done_by TEXT,
    receipt_no TEXT,
    pickup_zone TEXT,
    cancel_reason TEXT,
    cancel_deposit TEXT CHECK(cancel_deposit IS NULL OR cancel_deposit IN ('kembali', 'hangus')),
    cancel_approved_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON customer_orders(status, pickup_date);

CREATE TABLE IF NOT EXISTS customer_order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES customer_orders(id) ON DELETE CASCADE,
    sku TEXT NOT NULL,
    name TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK(qty > 0),
    unit_price INTEGER NOT NULL,
    line_total INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_order_items ON customer_order_items(order_id);

-- Uang pesanan per shift (untuk uang laci): deposit masuk, deposit terpakai saat diambil, dikembalikan, hangus
CREATE TABLE IF NOT EXISTS order_cash (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shift_uid TEXT NOT NULL,
    order_no TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('deposit', 'pakai', 'kembali', 'hangus')),
    amount INTEGER NOT NULL,
    created_at DATETIME NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_order_cash_shift ON order_cash(shift_uid);

-- Penanda unik tiap percobaan bayar dari PC kasir, agar transaksi yang sudah masuk online
-- tidak tercatat lagi lewat antrian darurat (mis. koneksi putus tepat saat menunggu balasan).
CREATE TABLE IF NOT EXISTS checkout_refs (
    client_ref TEXT PRIMARY KEY,
    receipt_no TEXT NOT NULL,
    created_at DATETIME DEFAULT (datetime('now','localtime'))
);

-- Pemegang PIN Pembatalan (kepala toko, dll.): bisa beberapa orang, masing-masing PIN sendiri, untuk menyetujui
-- batal nota / cetak ulang / batal dokumen. PIN terenkripsi akun Windows (pin_enc), Admin bisa menampilkannya lagi.
CREATE TABLE IF NOT EXISTS void_approvers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL COLLATE NOCASE,
    pin_enc TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME,
    updated_at DATETIME
);

-- Akun login: admin (semua menu), gudang, manukan (= gudang tanpa Retur Barang), kasir. PIN disimpan sebagai hash scrypt.
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL COLLATE NOCASE,
    role TEXT NOT NULL CHECK(role IN ('admin', 'gudang', 'manukan', 'kasir')),
    pin_hash TEXT NOT NULL,
    pin_salt TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT (datetime('now','localtime'))
);

CREATE INDEX IF NOT EXISTS idx_products_name ON products(name);
CREATE INDEX IF NOT EXISTS idx_transfers_created ON stock_transfers(created_at);
CREATE INDEX IF NOT EXISTS idx_transfer_docs_created ON stock_transfer_docs(created_at);
CREATE INDEX IF NOT EXISTS idx_reception_drafts_open ON reception_drafts(resolved_at);
CREATE INDEX IF NOT EXISTS idx_sales_receipt ON shift_sales(receipt_no);
`;

let sqlPromise;
function loadSql() {
  sqlPromise = sqlPromise || initSqlJs({ locateFile: (f) => path.join(path.dirname(require.resolve('sql.js')), f) });
  return sqlPromise;
}

const REQUIRED_TABLES = ['products', 'inventory', 'settings'];

// Kolom yang ditambahkan setelah versi pertama: CREATE TABLE IF NOT EXISTS tidak menambah kolom ke tabel lama
const ADDED_COLUMNS = [['inventory', 'sold_out_at', 'DATETIME'], ['stock_transfers', 'doc_id', 'INTEGER'],
  ['stock_opname_docs', 'count_at', 'DATETIME'], ['stock_opname_items', 'before_qty', 'INTEGER'],
  ['inventory', 'shopee_stock', 'INTEGER DEFAULT 0'],
  ['active_shift', 'shift_uid', 'TEXT'], // ID unik shift (kunci data shift di mother base)
  ['shift_history', 'email_sent_at', 'DATETIME'], ['shift_history', 'email_error', 'TEXT'],
  // Mutasi: satuan yang diisi di form (qty tetap dalam Biji). Coly: pack_qty coly × isi = qty Biji
  ['stock_transfers', 'pack_type', "TEXT DEFAULT 'Biji'"], ['stock_transfers', 'pack_qty', 'INTEGER'],
  // Batal dokumen mutasi / penerimaan (PIN Admin / PIN Pembatalan): dokumen tetap ada, stok dikembalikan
  ...['stock_transfer_docs', 'stock_receptions'].flatMap((t) => [[t, 'cancelled_at', 'DATETIME'], [t, 'cancel_reason', 'TEXT'],
    [t, 'cancelled_by', 'TEXT'], [t, 'cancel_approved_by', 'TEXT']]),
  // Penerimaan: received_at = tanggal barang diterima (diisi di form), entered_at = waktu dicatat di aplikasi
  ['stock_receptions', 'entered_at', 'DATETIME'],
  // Opname dari kantor yang dibatalkan setelah diterapkan: nomor OP pembalik di toko & waktunya
  ['mb_opname_kantor', 'cancel_doc_no', 'TEXT'], ['mb_opname_kantor', 'cancelled_at', 'DATETIME'],
  // Retur Barang (dokumen RB- ke Supplier): nama supplier & nomor tag karung (ref_no)
  ['stock_transfer_docs', 'supplier_name', 'TEXT'], ['stock_transfer_docs', 'ref_no', 'TEXT'],
  // Retur: barang yang stok asalnya tidak cukup (JSON: sku, name, stock, qty, short)
  ['stock_transfer_docs', 'short_json', 'TEXT'],
  // Retur: barang sudah dimuat ke truk / dikirim (dicentang per dokumen), dan oleh siapa
  ['stock_transfer_docs', 'shipped_at', 'DATETIME'], ['stock_transfer_docs', 'shipped_by', 'TEXT'],
  // Retur yang diubah: dokumen baru mencatat nomor retur lama yang digantikannya (retur lama ditandai batal)
  ['stock_transfer_docs', 'replaces_doc', 'TEXT'],
  // Uang pesanan: kasir yang menerima (deposit awal & tambah deposit)
  ['order_cash', 'created_by', 'TEXT']];

// Tabel lama punya CHECK zona tanpa Gudang Shopee. SQLite tidak bisa mengubah CHECK,
// jadi tabelnya dibangun ulang dari definisi lamanya (kolom tambahan ikut) dengan daftar zona baru.
// done = teks yang sudah ada di definisi tabel bila perbaikannya sudah pernah dijalankan.
const ZONE_CHECK_FIXES = {
  stock_reception_items: { done: "'shopee'", fixes: [["'damaged')", "'damaged', 'shopee')"]] },
  stock_transfers: { done: "'shopee'", fixes: [["'damaged', 'customer')", "'damaged', 'shopee', 'customer')"], ["'damaged', 'supplier'", "'damaged', 'shopee', 'supplier'"], ["'disposed')", "'disposed', 'shopee_sold')"]] },
  stock_opname_docs: { done: "'shopee'", fixes: [["'damaged')", "'damaged', 'shopee')"]] },
  // Peran baru Manukan (= Gudang tanpa Retur Barang)
  users: { done: "'manukan'", fixes: [["'gudang', 'kasir')", "'gudang', 'manukan', 'kasir')"]] },
};

function widenZoneChecks(sqlDb) {
  for (const [table, { done, fixes }] of Object.entries(ZONE_CHECK_FIXES)) {
    const sql = sqlDb.exec(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = '${table}'`)[0]?.values[0][0];
    if (!sql || sql.includes(done)) continue;
    let next = sql;
    for (const [a, b] of fixes) next = next.replace(a, b);
    next = next.replace(/^CREATE TABLE\s+(IF NOT EXISTS\s+)?"?\w+"?/i, `CREATE TABLE ${table}__baru`);
    const cols = (sqlDb.exec(`PRAGMA table_info(${table})`)[0]?.values || []).map((r) => r[1]).join(', ');
    sqlDb.exec('PRAGMA foreign_keys = OFF');
    sqlDb.exec('BEGIN');
    try {
      sqlDb.exec(next);
      sqlDb.exec(`INSERT INTO ${table}__baru(${cols}) SELECT ${cols} FROM ${table}`);
      sqlDb.exec(`DROP TABLE ${table}`);
      sqlDb.exec(`ALTER TABLE ${table}__baru RENAME TO ${table}`);
      sqlDb.exec('COMMIT');
    } catch (e) {
      sqlDb.exec('ROLLBACK');
      throw e;
    }
  }
  sqlDb.exec(SCHEMA); // buat ulang indeks yang ikut terhapus
}

function migrate(sqlDb) {
  for (const [table, col, type] of ADDED_COLUMNS) {
    const cols = (sqlDb.exec(`PRAGMA table_info(${table})`)[0]?.values || []).map((r) => r[1]);
    if (cols.includes(col)) continue;
    sqlDb.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
    // Riwayat dari versi lama: shift hanya bisa ditutup setelah email terkirim, jadi semuanya sudah terkirim
    if (table === 'shift_history' && col === 'email_sent_at') sqlDb.exec('UPDATE shift_history SET email_sent_at = closed_at');
  }
  widenZoneChecks(sqlDb);
  // Email laporan (SMTP) sudah dihapus; data shift dikirim ke mother base. Bersihkan akun & password SMTP lama.
  sqlDb.exec(`DELETE FROM settings WHERE key IN ('smtp_host', 'smtp_port', 'smtp_security', 'smtp_user', 'smtp_pass', 'smtp_from', 'owner_email')`);
  sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_transfers_doc ON stock_transfers(doc_id)');
  // Mutasi lama (sebelum ada form multi-item): satu baris = satu dokumen MT-LAMA-<id>
  const old = sqlDb.exec('SELECT id, from_zone, to_zone, reason, created_at, qty FROM stock_transfers WHERE doc_id IS NULL ORDER BY id')[0]?.values || [];
  for (const [id, from, to, reason, at, qty] of old) {
    sqlDb.run('INSERT INTO stock_transfer_docs(doc_no, from_zone, to_zone, reason, created_at, line_count, total_qty) VALUES(?, ?, ?, ?, ?, 1, ?)', [`MT-LAMA-${id}`, from, to, reason, at, qty]);
    const docId = sqlDb.exec('SELECT last_insert_rowid()')[0].values[0][0];
    sqlDb.run('UPDATE stock_transfers SET doc_id = ? WHERE id = ?', [docId, id]);
  }
}

function posError(msg) {
  const e = new Error(msg);
  e.userFacing = true;
  return e;
}

class Database {
  // Bawaan: skema POS. Skema lain bisa memakai pembungkus yang sama ({ schema, migrate }).
  static async open(file, { schema = SCHEMA, migrate: migrateFn = migrate } = {}) {
    const SQL = await loadSql();
    const buf = file && fs.existsSync(file) ? fs.readFileSync(file) : null;
    // File ada tapi kosong / terpotong (mis. listrik padam): jangan dibuka sebagai database baru yang kosong
    if (buf && !looksComplete(buf)) throw new Error('file is not a database (file kosong atau terpotong)');
    const db = buf ? new SQL.Database(buf) : new SQL.Database();
    const inst = new Database(db, file);
    inst.db.exec(schema);
    if (migrateFn) migrateFn(inst.db);
    inst.db.exec('PRAGMA foreign_keys = ON');
    inst.persist();
    return inst;
  }

  // Pastikan buffer adalah database POS Tri-Zone; kembalikan ringkasan isinya
  static async validateFile(buffer) {
    const SQL = await loadSql();
    let db;
    try {
      db = new SQL.Database(buffer);
      const tables = (db.exec("SELECT name FROM sqlite_master WHERE type = 'table'")[0]?.values || []).map((r) => r[0]);
      if (!REQUIRED_TABLES.every((t) => tables.includes(t))) throw posError('File bukan database POS Tri-Zone.');
      const count = (t) => (tables.includes(t) ? db.exec(`SELECT COUNT(*) FROM ${t}`)[0].values[0][0] : 0);
      return { products: count('products'), receptions: count('stock_receptions'), sales: count('shift_sales') };
    } catch (e) {
      if (e.userFacing) throw e;
      throw posError('File bukan database POS Tri-Zone atau rusak.');
    } finally {
      if (db) db.close();
    }
  }

  constructor(db, file) {
    this.db = db;
    this.file = file;
    this.inTx = false;
    this.version = 0; // bertambah setiap kali disimpan (untuk cadangan berkala: hanya bila ada perubahan)
    this.recentVersion = 0;
  }

  // Ganti seluruh isi database dengan file cadangan; database lama disimpan dulu ke backupDir
  async replaceWith(buffer, backupDir, { prefix = 'sebelum-pulih' } = {}) {
    await Database.validateFile(buffer);
    let saved = null;
    if (backupDir) {
      fs.mkdirSync(backupDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      saved = path.join(backupDir, `${prefix}-${stamp}.db`);
      writeDurable(saved, Buffer.from(this.db.export()));
    }
    const SQL = await loadSql();
    const next = new SQL.Database(buffer);
    next.exec(SCHEMA); // tambahkan tabel baru bila cadangan berasal dari versi lama
    migrate(next);
    next.exec('PRAGMA foreign_keys = ON');
    this.db.close();
    this.db = next;
    this.persist();
    return { backupFile: saved };
  }

  exportBuffer() {
    const data = Buffer.from(this.db.export());
    this.db.exec('PRAGMA foreign_keys = ON');
    return data;
  }

  all(sql, params = []) {
    const st = this.db.prepare(sql);
    try {
      st.bind(params);
      const rows = [];
      while (st.step()) rows.push(st.getAsObject());
      return rows;
    } finally {
      st.free();
    }
  }

  get(sql, params = []) {
    return this.all(sql, params)[0] || null;
  }

  run(sql, params = []) {
    this.db.run(sql, params);
    return { changes: this.db.getRowsModified() };
  }

  lastId() {
    return this.get('SELECT last_insert_rowid() AS id').id;
  }

  // Jalankan fn di dalam satu transaksi; simpan ke disk hanya jika COMMIT berhasil.
  tx(fn) {
    if (this.inTx) return fn();
    this.db.exec('BEGIN');
    this.inTx = true;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      this.inTx = false;
      this.persist();
      return result;
    } catch (err) {
      this.inTx = false;
      try { this.db.exec('ROLLBACK'); } catch (_) { /* sudah di-rollback */ }
      throw err;
    }
  }

  persist() {
    if (!this.file) return;
    const data = this.db.export();
    // export() membuka ulang database sehingga PRAGMA kembali default
    this.db.exec('PRAGMA foreign_keys = ON');
    replaceDurable(this.file, Buffer.from(data));
    this.version += 1;
  }

  // Salinan harian database, disimpan maksimal `keep` file terakhir.
  backup(dir, keep = 14, prefix = 'pos') {
    if (!this.file || !fs.existsSync(this.file)) return;
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const target = path.join(dir, `${prefix}-${stamp}.db`);
    if (!fs.existsSync(target)) copyDurable(this.file, target);
    const re = new RegExp(`^${prefix}-\\d{4}-\\d{2}-\\d{2}\\.db$`);
    const files = fs.readdirSync(dir).filter((f) => re.test(f)).sort();
    while (files.length > keep) fs.unlinkSync(path.join(dir, files.shift()));
  }

  // Cadangan berkala (mis. tiap 15 menit & setiap tutup shift): pos-terbaru-YYYYMMDD-HHMMSS.db, hanya bila ada
  // perubahan sejak cadangan terakhir; disimpan `keep` file terakhir. Bila database rusak, data yang hilang
  // paling banyak sejak cadangan ini (bukan sejak aplikasi dibuka pagi hari).
  backupRecent(dir, { keep = 8, prefix = RECENT_PREFIX, force = false } = {}) {
    if (!this.file || !fs.existsSync(this.file)) return null;
    if (!force && this.version === this.recentVersion) return null;
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${prefix}-${stampOf(new Date())}.db`);
    copyDurable(this.file, target);
    this.recentVersion = this.version;
    const re = new RegExp(`^${prefix}-\\d{8}-\\d{6}\\.db$`);
    const files = fs.readdirSync(dir).filter((f) => re.test(f)).sort();
    while (files.length > keep) fs.unlinkSync(path.join(dir, files.shift()));
    return target;
  }

  // Database yang tidak bisa dibuka (rusak, mis. listrik padam saat menyimpan di versi lama): cari cadangan
  // terbaru yang utuh. Urut dari yang paling baru (waktu file); cadangan sebelum-pulih / sebelum-reset tidak ikut.
  static async recoveryCandidates(backupDir, { max = 3 } = {}) {
    if (!backupDir || !fs.existsSync(backupDir)) return [];
    const re = new RegExp(`^(${RECENT_PREFIX}-\\d{8}-\\d{6}|pos-\\d{4}-\\d{2}-\\d{2})\\.db$`);
    const files = fs.readdirSync(backupDir).filter((f) => re.test(f))
      .map((name) => ({ name, file: path.join(backupDir, name), time: fs.statSync(path.join(backupDir, name)).mtime }))
      .sort((a, b) => b.time - a.time || (a.name < b.name ? 1 : -1));
    const out = [];
    for (const f of files) {
      if (await Database.isHealthy(fs.readFileSync(f.file))) out.push(f);
      if (out.length >= max) break;
    }
    return out;
  }

  // File database utuh: kepala SQLite benar, ukuran sesuai, lolos quick_check, dan berisi tabel POS
  static async isHealthy(buffer) {
    if (!looksComplete(buffer)) return false;
    const SQL = await loadSql();
    let db;
    try {
      db = new SQL.Database(buffer);
      if (db.exec('PRAGMA quick_check')[0].values[0][0] !== 'ok') return false;
      const tables = (db.exec("SELECT name FROM sqlite_master WHERE type = 'table'")[0]?.values || []).map((r) => r[0]);
      return REQUIRED_TABLES.every((t) => tables.includes(t));
    } catch (_) {
      return false;
    } finally {
      if (db) db.close();
    }
  }

  // Pulihkan: file rusak TIDAK dihapus, diganti nama menjadi pos-rusak-YYYYMMDD-HHMMSS.db di folder yang sama,
  // lalu cadangan disalin menjadi database baru.
  static restoreFrom(file, backupFile) {
    let broken = null;
    if (fs.existsSync(file)) {
      broken = path.join(path.dirname(file), `pos-rusak-${stampOf(new Date())}.db`);
      renameRetry(file, broken);
    }
    copyDurable(backupFile, file);
    return { broken };
  }
}

const RECENT_PREFIX = 'pos-terbaru';
const pad = (n) => String(n).padStart(2, '0');
const stampOf = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

// Kepala file SQLite ada dan ukuran file = jumlah halaman × ukuran halaman (file tidak terpotong / kosong)
function looksComplete(buf) {
  if (!buf || buf.length < 100 || buf.toString('latin1', 0, 16) !== 'SQLite format 3\u0000') return false;
  const raw = buf.readUInt16BE(16);
  const pageSize = raw === 1 ? 65536 : raw;
  const pages = buf.readUInt32BE(28);
  // Ukuran di kepala hanya berlaku bila "version-valid-for" (offset 92) = penghitung perubahan (offset 24)
  const sizeValid = pages > 0 && buf.readUInt32BE(92) === buf.readUInt32BE(24);
  return pageSize >= 512 && buf.length % pageSize === 0 && (!sizeValid || pages * pageSize === buf.length);
}

// Pesan galat database yang berarti file-nya rusak (bukan galat lain)
const isCorruptError = (err) => /not a database|malformed|corrupt|file is encrypted/i.test(String((err && err.message) || ''));

module.exports = { Database, isCorruptError };
