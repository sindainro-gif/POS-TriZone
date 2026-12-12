'use strict';
// Tulis file "tahan mati listrik". Isi ditulis ke file sementara, dipaksa sampai ke disk (fsync), baru
// menggantikan file lama (rename). Tanpa fsync, Windows bisa mencatat penggantian nama lebih dulu daripada
// isinya, sehingga setelah listrik padam file berisi nol semua ("file is not a database").
const fs = require('fs');
const path = require('path');

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Tulis seluruh isi lalu fsync (file ditimpa)
function writeDurable(file, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const fd = fs.openSync(file, 'w');
  try {
    let off = 0;
    while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off, off);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// Ganti nama; di Windows antivirus / pencadangan kadang memegang file sesaat → coba lagi sebentar
function renameRetry(from, to) {
  for (let i = 0; ; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (i >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      pause(50 * (i + 1));
    }
  }
}

// Ganti isi file secara atomik & tahan mati listrik: file lama tetap utuh sampai file baru lengkap di disk
function replaceDurable(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeDurable(tmp, data);
  renameRetry(tmp, file);
}

// Salin file lalu fsync salinannya
function copyDurable(src, dest) {
  fs.copyFileSync(src, dest);
  const fd = fs.openSync(dest, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { writeDurable, replaceDurable, copyDurable, renameRetry };
