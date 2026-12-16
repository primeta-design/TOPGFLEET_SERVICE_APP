'use strict';
// A zip writer that streams to a file and a zip reader that reads one entry at a time, so a backup with thousands of pictures never sits in memory.
// No library: zlib (deflate) and a small CRC-32. Archives stay under 4 GB (no ZIP64): the writer says so when it is full.
const fs = require('fs'), zlib = require('zlib'), { pipeline } = require('stream/promises'), { Transform, Readable, pipeline: pipeline2 } = require('stream');

const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crcUpdate = (c, buf) => { for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 255] ^ (c >>> 8); return c; };
const crc32 = buf => (crcUpdate(0xFFFFFFFF, buf) ^ 0xFFFFFFFF) >>> 0;
const dosStamp = d => { const y = Math.max(1980, d.getUTCFullYear()); return { time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1), date: ((y - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate() }; };
const MAX_TOTAL = 3.6 * 1024 ** 3;   // stay well under the 4 GB a plain zip can address

class ZipWriter {
  constructor(file, when) { this.file = file; this.entries = []; this.off = 0; this.stamp = dosStamp(when || new Date()); this.fh = null; this.full = false; }
  async open() { this.fh = await fs.promises.open(this.file, 'w', 0o600); return this; }
  async _w(buf) { let o = 0; while (o < buf.length) { const { bytesWritten } = await this.fh.write(buf, o, buf.length - o, null); o += bytesWritten; } this.off += buf.length; }
  _lh(name, flags, method, crc, csize, size) {
    const lh = Buffer.alloc(30 + name.length);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8); lh.writeUInt16LE(this.stamp.time, 10); lh.writeUInt16LE(this.stamp.date, 12);
    lh.writeUInt32LE(crc >>> 0, 14); lh.writeUInt32LE(csize, 18); lh.writeUInt32LE(size, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28); name.copy(lh, 30); return lh;
  }
  // a small thing held in memory (JSON, CSV): deflated
  async addBuffer(name, data, o = {}) {
    const nm = Buffer.from(String(name), 'utf8'), raw = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8'), deflate = o.deflate !== false;
    const body = deflate ? zlib.deflateRawSync(raw) : raw, crc = crc32(raw);
    if (this.off + body.length + 200 > MAX_TOTAL) { this.full = true; return false; }
    const at = this.off; await this._w(this._lh(nm, 0x0800, deflate ? 8 : 0, crc, body.length, raw.length)); await this._w(body);
    this.entries.push({ name: nm, at, crc, csize: body.length, size: raw.length, method: deflate ? 8 : 0, flags: 0x0800 }); return true;
  }
  // a file on disk, stored as it is (pictures and PDFs are already compressed): streamed in pieces, never read whole
  async addFile(name, src, o = {}) {
    const nm = Buffer.from(String(name), 'utf8'); let st; try { st = await fs.promises.stat(src); } catch { return false; }
    if (!st.isFile() || st.size > 0xFFFFFFF0) return false;
    if (this.off + st.size + 300 > MAX_TOTAL) { this.full = true; return false; }
    const at = this.off, src_ = await fs.promises.open(src, 'r'); let crc = 0xFFFFFFFF, size = 0;
    try {
      await this._w(this._lh(nm, 0x0808, 0, 0, 0, 0));
      const buf = Buffer.allocUnsafe(1024 * 1024);
      for (;;) { const { bytesRead } = await src_.read(buf, 0, buf.length, null); if (!bytesRead) break; const piece = bytesRead === buf.length ? buf : buf.subarray(0, bytesRead); crc = crcUpdate(crc, piece); size += bytesRead; await this._w(Buffer.from(piece)); }
    } finally { await src_.close(); }
    crc = (crc ^ 0xFFFFFFFF) >>> 0;
    const dd = Buffer.alloc(16); dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc, 4); dd.writeUInt32LE(size, 8); dd.writeUInt32LE(size, 12); await this._w(dd);
    this.entries.push({ name: nm, at, crc, csize: size, size, method: 0, flags: 0x0808 }); return true;
  }
  async finish() {
    const cdStart = this.off;
    for (const e of this.entries) {
      const ch = Buffer.alloc(46 + e.name.length);
      ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.flags, 8); ch.writeUInt16LE(e.method, 10); ch.writeUInt16LE(this.stamp.time, 12); ch.writeUInt16LE(this.stamp.date, 14);
      ch.writeUInt32LE(e.crc >>> 0, 16); ch.writeUInt32LE(e.csize, 20); ch.writeUInt32LE(e.size, 24); ch.writeUInt16LE(e.name.length, 28); ch.writeUInt32LE(e.at, 42); e.name.copy(ch, 46);
      await this._w(ch);
    }
    const cdLen = this.off - cdStart, end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(this.entries.length, 8); end.writeUInt16LE(this.entries.length, 10); end.writeUInt32LE(cdLen, 12); end.writeUInt32LE(cdStart, 16);
    await this._w(end); await this.fh.close(); this.fh = null;
    return { entries: this.entries.length, bytes: this.off, full: this.full };
  }
  async abort() { try { if (this.fh) await this.fh.close(); } catch {} try { fs.unlinkSync(this.file); } catch {} }
}

// reading: the list of entries first (from the central directory at the end), then any one entry on its own
async function openZip(file) {
  const fh = await fs.promises.open(file, 'r'); let ok = false;
  try {
    const st = await fh.stat(), tail = Math.min(st.size, 65557), tb = Buffer.alloc(tail); await fh.read(tb, 0, tail, st.size - tail);
    let e = -1; for (let i = tail - 22; i >= 0; i--) if (tb.readUInt32LE(i) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('not a zip file');
    const n = tb.readUInt16LE(e + 10), cdLen = tb.readUInt32LE(e + 12), cdOff = tb.readUInt32LE(e + 16);
    if (n === 0xFFFF || cdOff === 0xFFFFFFFF) throw new Error('zip64 is not supported');
    if (n > 200000 || cdOff + cdLen > st.size) throw new Error('bad zip');
    const cd = Buffer.alloc(cdLen); await fh.read(cd, 0, cdLen, cdOff);
    const entries = []; let p = 0;
    for (let i = 0; i < n; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
      const nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32);
      const name = cd.subarray(p + 46, p + 46 + nl).toString('utf8');
      entries.push({ name, flags: cd.readUInt16LE(p + 8), method: cd.readUInt16LE(p + 10), crc: cd.readUInt32LE(p + 16), csize: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), at: cd.readUInt32LE(p + 42) });
      p += 46 + nl + xl + cl;
    }
    const by = new Map(entries.map(x => [x.name, x]));
    const dataAt = async en => { const h = Buffer.alloc(30); await fh.read(h, 0, 30, en.at); if (h.readUInt32LE(0) !== 0x04034b50) throw new Error('bad zip entry'); return en.at + 30 + h.readUInt16LE(26) + h.readUInt16LE(28); };
    // the bytes of one entry as a stream of the original data; the CRC is checked at the end (an error event when it does not match)
    const stream = async (en, max) => {
      if (max && en.size > max) throw new Error('entry too big');
      const start = await dataAt(en); let left = en.csize, pos = start, crc = 0xFFFFFFFF, got = 0;
      const raw = new Readable({ async read() { try { if (!left) return this.push(null); const len = Math.min(left, 256 * 1024), b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, pos); if (!bytesRead) return this.destroy(new Error('zip ends early')); pos += bytesRead; left -= bytesRead; this.push(b.subarray(0, bytesRead)); } catch (er) { this.destroy(er); } } });
      const chk = new Transform({ transform(c, _, cb) { crc = crcUpdate(crc, c); got += c.length; if (max && got > max) return cb(new Error('entry too big')); cb(null, c); }, flush(cb) { if (((crc ^ 0xFFFFFFFF) >>> 0) !== en.crc || got !== en.size) return cb(new Error('checksum does not match: ' + en.name)); cb(); } });
      if (en.method !== 8 && en.method !== 0) throw new Error('unsupported zip method');
      return pipeline2(...(en.method === 8 ? [raw, zlib.createInflateRaw(), chk] : [raw, chk]), () => { });   // an error anywhere (a bad deflate stream, a wrong checksum) ends the last stream with that error
    };
    const read = async (en, max = 300 * 1024 * 1024) => { const parts = []; const s = await stream(en, max); for await (const c of s) parts.push(c); return Buffer.concat(parts); };
    const extract = async (en, dest, max) => { const s = await stream(en, max); try { await pipeline(s, fs.createWriteStream(dest, { mode: 0o600 })); } catch (er) { try { fs.unlinkSync(dest); } catch {} throw er; } };
    ok = true; return { entries, by, read, stream, extract, close: () => fh.close() };
  } finally { if (!ok) await fh.close().catch(() => {}); }
}
// reads every entry through the checksum: [] when all are fine, else the names that are not
async function verifyZip(file) {
  const z = await openZip(file), bad = [];
  try { for (const en of z.entries) { try { const s = await z.stream(en); for await (const _ of s) { } } catch { bad.push(en.name); } } } finally { await z.close(); }
  return bad;
}

module.exports = { ZipWriter, openZip, verifyZip, crc32, crcUpdate };
