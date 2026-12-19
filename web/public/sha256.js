// Incremental SHA-256 in pure JS. Needed because crypto.subtle is unavailable
// on plain-http origins, and files should be hashed in the browser anyway
// (they never leave the user's machine).
(function (root) {
  const primes = [];
  for (let n = 2; primes.length < 64; n++) {
    if (primes.every((p) => n % p !== 0)) primes.push(n);
  }
  const frac = (x) => x - Math.floor(x);
  const K = new Uint32Array(primes.map((p) => Math.floor(frac(Math.cbrt(p)) * 2 ** 32)));
  const H0 = new Uint32Array(primes.slice(0, 8).map((p) => Math.floor(frac(Math.sqrt(p)) * 2 ** 32)));

  class Sha256 {
    constructor() {
      this.h = new Uint32Array(H0);
      this.buf = new Uint8Array(64);
      this.blen = 0;
      this.len = 0;
      this.w = new Uint32Array(64);
    }

    _block(data, off) {
      const w = this.w;
      for (let i = 0; i < 16; i++, off += 4) {
        w[i] = (data[off] << 24) | (data[off + 1] << 16) | (data[off + 2] << 8) | data[off + 3];
      }
      for (let i = 16; i < 64; i++) {
        const a = w[i - 15], b = w[i - 2];
        const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
        const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, h] = this.h;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      const H = this.h;
      H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }

    update(data) {
      this.len += data.length;
      let i = 0;
      if (this.blen) {
        while (i < data.length && this.blen < 64) this.buf[this.blen++] = data[i++];
        if (this.blen < 64) return this;
        this._block(this.buf, 0);
        this.blen = 0;
      }
      for (; i + 64 <= data.length; i += 64) this._block(data, i);
      while (i < data.length) this.buf[this.blen++] = data[i++];
      return this;
    }

    hex() {
      const bits = this.len * 8;
      this.buf[this.blen++] = 0x80;
      if (this.blen > 56) {
        this.buf.fill(0, this.blen);
        this._block(this.buf, 0);
        this.blen = 0;
      }
      this.buf.fill(0, this.blen, 56);
      const hi = Math.floor(bits / 2 ** 32), lo = bits >>> 0;
      for (let i = 0; i < 4; i++) {
        this.buf[56 + i] = (hi >>> (24 - 8 * i)) & 255;
        this.buf[60 + i] = (lo >>> (24 - 8 * i)) & 255;
      }
      this._block(this.buf, 0);
      return Array.from(this.h, (x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
    }
  }

  Sha256.ofBytes = (bytes) => new Sha256().update(bytes).hex();
  Sha256.ofText = (text) => Sha256.ofBytes(new TextEncoder().encode(text));

  // Hash a File/Blob in chunks, reporting progress and yielding to the UI.
  Sha256.ofFile = async (file, onProgress) => {
    const hasher = new Sha256();
    const CHUNK = 4 * 1024 * 1024;
    for (let off = 0; off < file.size; off += CHUNK) {
      hasher.update(new Uint8Array(await file.slice(off, off + CHUNK).arrayBuffer()));
      if (onProgress) onProgress(Math.min(1, (off + CHUNK) / file.size));
      await new Promise((r) => setTimeout(r, 0));
    }
    if (onProgress) onProgress(1);
    return hasher.hex();
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Sha256;
  else root.Sha256 = Sha256;
})(typeof window !== 'undefined' ? window : globalThis);
