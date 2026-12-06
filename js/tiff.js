// Minimal TIFF decoder for film scans: 8/16-bit, gray or RGB, strips or tiles,
// uncompressed / LZW / Deflate / PackBits, horizontal predictor, II and MM byte order, BigTIFF.
// Returns { w, h, bits, data: Uint16Array (RGB interleaved, scaled to 0..65535) }.
(function (G) {
  'use strict';
  const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8, 17: 8, 18: 8 };

  function readTags(dv, le, big, ifd) {
    const tags = {};
    const n = big ? Number(dv.getBigUint64(ifd, le)) : dv.getUint16(ifd, le);
    let p = ifd + (big ? 8 : 2);
    for (let i = 0; i < n; i++, p += big ? 20 : 12) {
      const tag = dv.getUint16(p, le), type = dv.getUint16(p + 2, le);
      const count = big ? Number(dv.getBigUint64(p + 4, le)) : dv.getUint32(p + 4, le);
      const sz = (TYPE_SIZE[type] || 1) * count;
      const inline = big ? 8 : 4;
      const off = sz <= inline ? p + (big ? 12 : 8) : (big ? Number(dv.getBigUint64(p + 12, le)) : dv.getUint32(p + 8, le));
      if (type === 2 || type === 7 && count > 64) { tags[tag] = [off, count]; continue; }
      const vals = new Array(count);
      for (let k = 0; k < count; k++) {
        switch (type) {
          case 1: case 6: case 7: vals[k] = dv.getUint8(off + k); break;
          case 3: case 8: vals[k] = dv.getUint16(off + 2 * k, le); break;
          case 4: case 9: case 13: vals[k] = dv.getUint32(off + 4 * k, le); break;
          case 16: case 17: case 18: vals[k] = Number(dv.getBigUint64(off + 8 * k, le)); break;
          case 5: vals[k] = dv.getUint32(off + 8 * k, le) / (dv.getUint32(off + 8 * k + 4, le) || 1); break;
          default: vals[k] = 0;
        }
      }
      tags[tag] = vals;
    }
    return tags;
  }

  function lzw(input, expected) {
    const out = new Uint8Array(expected);
    const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), first = new Uint8Array(4096), len = new Uint16Array(4096);
    for (let i = 0; i < 256; i++) { prefix[i] = -1; suffix[i] = i; first[i] = i; len[i] = 1; }
    const total = input.length * 8;
    let bit = 0, codeLen = 9, next = 258, old = -1, op = 0;
    const write = (code) => {
      const l = len[code];
      let c = code;
      for (let k = l - 1; k >= 0; k--) { const idx = op + k; if (idx < expected) out[idx] = suffix[c]; c = prefix[c]; }
      op += l;
    };
    while (bit + codeLen <= total && op < expected) {
      const b = bit >> 3;
      const v = (input[b] << 16) | ((input[b + 1] | 0) << 8) | (input[b + 2] | 0);
      const code = (v >> (24 - (bit & 7) - codeLen)) & ((1 << codeLen) - 1);
      bit += codeLen;
      if (code === 257) break;
      if (code === 256) { codeLen = 9; next = 258; old = -1; continue; }
      if (old === -1) { write(code); old = code; continue; }
      if (next < 4096) {
        prefix[next] = old; len[next] = len[old] + 1; first[next] = first[old];
        suffix[next] = code < next ? first[code] : first[old];
      }
      write(code < next ? code : next);
      next++;
      if (next + 1 >= (1 << codeLen) && codeLen < 12) codeLen++;
      old = code;
    }
    return out;
  }

  function packbits(input, expected) {
    const out = new Uint8Array(expected);
    let ip = 0, op = 0;
    while (ip < input.length && op < expected) {
      let n = input[ip++];
      if (n > 127) n -= 256;
      if (n >= 0) { for (let k = 0; k <= n && op < expected; k++) out[op++] = input[ip++]; }
      else if (n !== -128) { const b = input[ip++]; for (let k = 0; k < 1 - n && op < expected; k++) out[op++] = b; }
    }
    return out;
  }

  async function inflate(u8) {
    const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function decodeTIFF(buf) {
    const dv = new DataView(buf);
    const bo = dv.getUint16(0);
    if (bo !== 0x4949 && bo !== 0x4D4D) throw new Error('Not a TIFF file');
    const le = bo === 0x4949;
    const magic = dv.getUint16(2, le);
    const big = magic === 43;
    if (magic !== 42 && !big) throw new Error('Not a TIFF file');
    const ifd = big ? Number(dv.getBigUint64(8, le)) : dv.getUint32(4, le);
    const t = readTags(dv, le, big, ifd);
    const g = (k, d) => (t[k] ? t[k][0] : d);
    const w = g(256), h = g(257), bps = g(258, 1), comp = g(259, 1), photo = g(262, 2);
    const spp = g(277, 1), planar = g(284, 1), pred = g(317, 1), fmt = g(339, 1);
    if (bps !== 8 && bps !== 16) throw new Error(bps + '-bit TIFF is not supported (use 8 or 16-bit)');
    if (fmt === 3) throw new Error('Floating-point TIFF is not supported');
    if (photo !== 0 && photo !== 1 && photo !== 2) throw new Error('Only RGB or grayscale TIFFs are supported');
    if (![1, 5, 8, 32946, 32773].includes(comp)) throw new Error('TIFF compression type ' + comp + ' is not supported');
    if (pred === 3) throw new Error('TIFF floating-point predictor is not supported');

    const tiled = !!t[322];
    const tw = tiled ? g(322) : w, th = tiled ? g(323) : g(278, h);
    const offs = tiled ? t[324] : t[273], counts = tiled ? t[325] : t[279];
    const across = Math.ceil(w / tw), down = Math.ceil(h / th);
    const perPlane = across * down;
    const chunkSpp = planar === 1 ? spp : 1;
    const bytesPS = bps / 8;
    const gray = photo !== 2 || spp < 3;
    const out = new Uint16Array(w * h * 3);
    const u8 = new Uint8Array(buf);
    const scale = bps === 8 ? 257 : 1;

    for (let i = 0; i < offs.length; i++) {
      const plane = planar === 2 ? Math.floor(i / perPlane) : 0;
      if (planar === 2 && (plane >= 3 || (gray && plane > 0))) continue;
      const ci = i % perPlane, cx = (ci % across) * tw, cy = Math.floor(ci / across) * th;
      const rows = tiled ? th : Math.min(th, h - cy);
      const rowBytes = tw * chunkSpp * bytesPS;
      const expected = rowBytes * rows;
      let raw = u8.subarray(offs[i], offs[i] + (counts ? counts[i] : expected));
      if (comp === 5) raw = lzw(raw, expected);
      else if (comp === 8 || comp === 32946) raw = await inflate(raw);
      else if (comp === 32773) raw = packbits(raw, expected);
      // bytes -> samples
      const ns = tw * chunkSpp * rows;
      let s;
      if (bps === 8) s = raw;
      else {
        s = new Uint16Array(ns);
        const cdv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        const lim = Math.min(ns, raw.byteLength >> 1);
        for (let k = 0; k < lim; k++) s[k] = cdv.getUint16(2 * k, le);
      }
      if (pred === 2) {
        if (bps === 8) s = new Uint8Array(s); // copy so we never modify the file buffer
        const rw = tw * chunkSpp;
        for (let r = 0; r < rows; r++) {
          const base = r * rw;
          for (let k = chunkSpp; k < rw; k++) s[base + k] = (s[base + k] + s[base + k - chunkSpp]);
        }
      }
      const maxX = Math.min(tw, w - cx);
      for (let r = 0; r < rows; r++) {
        const y = cy + r;
        if (y >= h) break;
        for (let x = 0; x < maxX; x++) {
          const si = (r * tw + x) * chunkSpp;
          const di = (y * w + cx + x) * 3;
          if (planar === 2) {
            if (gray) { let v = s[si] * scale; if (photo === 0) v = 65535 - v; out[di] = out[di + 1] = out[di + 2] = v; }
            else out[di + plane] = s[si] * scale;
          } else if (gray) {
            let v = s[si] * scale; if (photo === 0) v = 65535 - v;
            out[di] = out[di + 1] = out[di + 2] = v;
          } else {
            out[di] = s[si] * scale; out[di + 1] = s[si + 1] * scale; out[di + 2] = s[si + 2] * scale;
          }
        }
      }
    }
    return { w, h, bits: bps, data: out };
  }

  // Uncompressed 16-bit RGB TIFF writer.
  function encodeTIFF16(w, h, data) {
    const n = 11, ifdSize = 2 + 12 * n + 4;
    const bpsOff = 8 + ifdSize, imgOff = bpsOff + 6 + 2;
    const imgBytes = w * h * 6;
    const buf = new ArrayBuffer(imgOff + imgBytes);
    const dv = new DataView(buf);
    dv.setUint16(0, 0x4949); dv.setUint16(2, 42, true); dv.setUint32(4, 8, true);
    let p = 8;
    dv.setUint16(p, n, true); p += 2;
    const entry = (tag, type, count, val) => {
      dv.setUint16(p, tag, true); dv.setUint16(p + 2, type, true); dv.setUint32(p + 4, count, true);
      if (type === 3 && count === 1) dv.setUint16(p + 8, val, true); else dv.setUint32(p + 8, val, true);
      p += 12;
    };
    entry(256, 4, 1, w); entry(257, 4, 1, h); entry(258, 3, 3, bpsOff); entry(259, 3, 1, 1);
    entry(262, 3, 1, 2); entry(273, 4, 1, imgOff); entry(274, 3, 1, 1); entry(277, 3, 1, 3);
    entry(278, 4, 1, h); entry(279, 4, 1, imgBytes); entry(284, 3, 1, 1);
    dv.setUint32(p, 0, true);
    dv.setUint16(bpsOff, 16, true); dv.setUint16(bpsOff + 2, 16, true); dv.setUint16(bpsOff + 4, 16, true);
    const px = new Uint16Array(buf, imgOff, w * h * 3);
    px.set(data); // host is little-endian on every platform browsers run on
    return new Blob([buf], { type: 'image/tiff' });
  }

  G.TIFF = { decode: decodeTIFF, encode16: encodeTIFF16 };
})(globalThis);
