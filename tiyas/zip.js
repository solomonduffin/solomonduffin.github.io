// Packs the tuning clips into one .zip (no compression), to save or share.
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = (b) => { let c = ~0; for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8); return ~c >>> 0; };

// 16-bit mono WAV.
export function wav(x, rate) {
  const d = new DataView(new ArrayBuffer(44 + x.length * 2));
  const text = (o, s) => [...s].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
  text(0, 'RIFF'); d.setUint32(4, 36 + x.length * 2, true); text(8, 'WAVEfmt '); d.setUint32(16, 16, true);
  d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, rate, true); d.setUint32(28, rate * 2, true);
  d.setUint16(32, 2, true); d.setUint16(34, 16, true); text(36, 'data'); d.setUint32(40, x.length * 2, true);
  x.forEach((v, i) => d.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true));
  return new Uint8Array(d.buffer);
}

// files: [[name, Uint8Array or string]]
export function zip(files) {
  const parts = [], index = [];
  let at = 0;
  for (const [name, body] of files) {
    const n = new TextEncoder().encode(name), b = typeof body === 'string' ? new TextEncoder().encode(body) : body, sum = crc(b);
    const head = (sig, extra) => {
      const d = new DataView(new ArrayBuffer(extra ? 46 : 30));
      const o = extra ? 2 : 0;
      d.setUint32(0, sig, true); if (extra) d.setUint16(4, 20, true);
      d.setUint16(4 + o, 20, true); d.setUint16(12 + o, 0x21, true);
      d.setUint32(14 + o, sum, true); d.setUint32(18 + o, b.length, true); d.setUint32(22 + o, b.length, true); d.setUint16(26 + o, n.length, true);
      if (extra) d.setUint32(42, at, true);
      return new Uint8Array(d.buffer);
    };
    index.push(head(0x02014b50, true), n);
    const local = head(0x04034b50, false);
    parts.push(local, n, b);
    at += local.length + n.length + b.length;
  }
  const size = index.reduce((s, p) => s + p.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, at, true);
  return new Blob([...parts, ...index, end.buffer], { type: 'application/zip' });
}
