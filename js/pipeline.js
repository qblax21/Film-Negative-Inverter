// Film negative inversion engine.
//
// The scan is treated physically: each pixel's transmittance is converted to optical
// density (D = -log10 T) per channel. Density is linear in log scene exposure, so the
// orange mask and each dye layer's different contrast become a per-channel offset and
// scale. We find each channel's density range (or use a picked film-base sample for the
// low end), normalise all three channels to the same range, and turn the result back into
// scene light with one shared contrast. That removes the mask and the colour crossover in
// one step, with no guessing of colour curves.
(function (G) {
  'use strict';
  const NB = 16384, SMIN = -9, SMAX = 9, BIN = (NB - 1) / (SMAX - SMIN);
  const LOG2 = Math.log10(2);
  const GAMMA = { color: 0.6, bw: 0.65, slide: 1.5 }; // typical film contrast, sets automatic scene range

  const srgbToLin = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const linToSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

  const logCache = {};
  function logLUT(linear) {
    const k = linear ? 'l' : 's';
    if (logCache[k]) return logCache[k];
    const a = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) {
      const v = i / 65535;
      a[i] = Math.log10(Math.max(linear ? v : srgbToLin(v), 1e-5));
    }
    return (logCache[k] = a);
  }
  const signOf = (mode) => (mode === 'slide' ? 1 : -1); // negatives: density; slides: log transmittance

  // Each dye layer has its own contrast (gamma). Changes in light and shade are neutral, so
  // across the picture's edges and texture, red and blue density change in a fixed ratio to
  // green density: that ratio is the layer's relative contrast. Robust weighted median over
  // neighbouring blocks (blocks average out grain). Returns null when there is too little detail.
  function dyeSlopes(img, rect, L, sg) {
    const d = img.data, W = img.w;
    const bs = Math.max(2, Math.round(Math.max(rect.w, rect.h) / 45));
    const bw = Math.floor(rect.w / bs), bh = Math.floor(rect.h / bs);
    if (bw < 8 || bh < 8) return null;
    const B = new Float32Array(bw * bh * 3);
    const sub = Math.max(1, bs >> 2);
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let j = 0; j < bs; j += sub) {
        let p = ((rect.y + by * bs + j) * W + rect.x + bx * bs) * 3;
        for (let i = 0; i < bs; i += sub, p += 3 * sub) { r += L[d[p]]; g += L[d[p + 1]]; b += L[d[p + 2]]; n++; }
      }
      const o = (by * bw + bx) * 3;
      B[o] = (sg * r) / n; B[o + 1] = (sg * g) / n; B[o + 2] = (sg * b) / n;
    }
    const rr = [], rb = [];
    const add = (o, q) => {
      const dg = B[q + 1] - B[o + 1];
      if (Math.abs(dg) < 0.006) return;
      const w = Math.abs(dg);
      rr.push([(B[q] - B[o]) / dg, w]);
      rb.push([(B[q + 2] - B[o + 2]) / dg, w]);
    };
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      const o = (by * bw + bx) * 3;
      if (bx + 2 < bw) add(o, o + 6);
      if (by + 2 < bh) add(o, o + 6 * bw);
    }
    if (rr.length < 150) return null;
    const wmed = (a) => {
      a.sort((p, q) => p[0] - q[0]);
      const tot = a.reduce((s, p) => s + p[1], 0);
      let acc = 0;
      for (const p of a) { acc += p[1]; if (acc >= tot / 2) return p[0]; }
      return 1;
    };
    const clamp = (v) => Math.min(1.5, Math.max(0.67, v));
    return [clamp(wmed(rr)), 1, clamp(wmed(rb))];
  }

  // Measure the picture inside rect {x,y,w,h} (pixel coords): per-layer contrast, then the
  // density range of each channel after the layers are equalised to green.
  function analyze(img, rect, mode, linear) {
    const L = logLUT(linear), sg = signOf(mode), d = img.data, W = img.w;
    const ranges = (sl) => {
      const step = Math.max(1, Math.floor(Math.sqrt((rect.w * rect.h) / 500000)));
      const hs = [new Uint32Array(NB), new Uint32Array(NB), new Uint32Array(NB)];
      const k = [BIN / sl[0], BIN / sl[1], BIN / sl[2]];
      let n = 0;
      const x1 = rect.x + rect.w, y1 = rect.y + rect.h;
      for (let y = rect.y; y < y1; y += step) {
        for (let x = rect.x; x < x1; x += step) {
          const p = (y * W + x) * 3;
          if (mode === 'bw') hs[0][((sg * L[((d[p] + d[p + 1] + d[p + 2]) / 3) | 0]) * BIN - SMIN * BIN) | 0]++;
          else for (let c = 0; c < 3; c++) {
            const i = (sg * L[d[p + c]] * k[c] - SMIN * BIN) | 0;
            hs[c][i < 0 ? 0 : i >= NB ? NB - 1 : i]++;
          }
          n++;
        }
      }
      if (mode === 'bw') hs[1] = hs[2] = hs[0];
      const pct = (h, q) => {
        const target = q * n;
        let acc = 0;
        for (let i = 0; i < NB; i++) { acc += h[i]; if (acc >= target) return SMIN + (i + 0.5) / BIN; }
        return SMAX;
      };
      return [hs.map((h) => pct(h, 0.001)), hs.map((h) => pct(h, 0.998))];
    };
    let slope = [1, 1, 1], method = 'range';
    if (mode !== 'bw') {
      const s = dyeSlopes(img, rect, L, sg);
      if (s) { slope = s; method = 'texture'; }
      else { // fallback: stretch every channel to the same range
        const [lo0, hi0] = ranges([1, 1, 1]);
        const g = Math.max(0.05, hi0[1] - lo0[1]);
        slope = [0, 1, 2].map((c) => Math.min(1.5, Math.max(0.67, (hi0[c] - lo0[c]) / g)));
      }
    }
    const [lo, hi] = ranges(slope);
    const H = Math.max(0.05, (hi[0] - lo[0] + hi[1] - lo[1] + hi[2] - lo[2]) / 3);
    const R = Math.min(3.2, Math.max(1.0, H / GAMMA[mode]));
    return { lo, hi, H, R, slope, method, mode, linear: !!linear };
  }

  // Resolve settings into the numbers the per-pixel maths needs.
  // s: {mode, linear, exposure, contrast, black, white, temp, tint, punch, sat}
  function params(an, s, base, wb, noWB) {
    const sg = signOf(s.mode), L = logLUT(s.linear), slope = an.slope;
    let hi = an.hi.slice(), H = an.H;
    if (base && s.mode !== 'slide') {
      // The film base is "no exposure" in every layer, so it fixes each channel's offset.
      // The white level is the picture's average highlight above the base.
      const lo = [0, 1, 2].map((c) => (sg * L[s.mode === 'bw' ? ((base[0] + base[1] + base[2]) / 3) | 0 : base[c]]) / slope[c]);
      H = Math.max(0.05, (an.hi[0] - lo[0] + an.hi[1] - lo[1] + an.hi[2] - lo[2]) / 3);
      hi = lo.map((v) => v + H);
    }
    const R = an.R * Math.pow(2, s.contrast);
    const e = s.exposure * LOG2;
    let off = [e, e, e];
    if (!noWB && s.mode !== 'bw') {
      const w = wb || [0, 0, 0];
      off = [e + s.temp * 0.12 + s.tint * 0.05 + w[0], e - s.tint * 0.1 + w[1], e - s.temp * 0.12 + s.tint * 0.05 + w[2]];
    }
    return { sg, L, slope, hi, H, R, off, bp: s.black, wp: s.white };
  }

  // Log10 of output light for channel c at 16-bit input value v.
  function yOf(P, c, v) {
    let t = (P.sg * P.L[v] / P.slope[c] - P.hi[c]) / P.H + 1;
    t = (t - P.bp) / (1 - P.wp - P.bp);
    return (t - 1) * P.R + P.off[c];
  }

  function buildLUTs(an, s, base, wb) {
    const P = params(an, s, base, wb);
    const k = s.punch || 0;
    const norm = 1 / (1 - Math.pow(10, -P.R));
    const luts = [];
    for (let c = 0; c < 3; c++) {
      const lut = new Uint16Array(65536);
      const floor = Math.pow(10, P.off[c] - P.R); // light at t = 0 → pure black
      for (let i = 0; i < 65536; i++) {
        let lin = (Math.pow(10, yOf(P, c, i)) - floor) * norm;
        lin = lin < 0 ? 0 : lin > 1 ? 1 : lin;
        let x = linToSrgb(lin);
        if (k) x += k * (x * x * (3 - 2 * x) - x); // gentle print-like S curve
        lut[i] = Math.round(x * 65535);
      }
      luts.push(lut);
    }
    return luts;
  }

  // Apply LUTs to rect of img. Returns Uint16Array RGB of rect.w*rect.h.
  function processRect(img, rect, luts, mode, sat) {
    const d = img.data, W = img.w, out = new Uint16Array(rect.w * rect.h * 3);
    const [l0, l1, l2] = luts;
    const bw = mode === 'bw', doSat = !bw && Math.abs(sat - 1) > 1e-3;
    let o = 0;
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      let p = (y * W + rect.x) * 3;
      for (let x = 0; x < rect.w; x++, p += 3, o += 3) {
        if (bw) { const v = l1[((d[p] + d[p + 1] + d[p + 2]) / 3) | 0]; out[o] = out[o + 1] = out[o + 2] = v; continue; }
        let r = l0[d[p]], g = l1[d[p + 1]], b = l2[d[p + 2]];
        if (doSat) {
          const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          r = Y + (r - Y) * sat; g = Y + (g - Y) * sat; b = Y + (b - Y) * sat;
          r = r < 0 ? 0 : r > 65535 ? 65535 : r; g = g < 0 ? 0 : g > 65535 ? 65535 : g; b = b < 0 ? 0 : b > 65535 ? 65535 : b;
        }
        out[o] = r; out[o + 1] = g; out[o + 2] = b;
      }
    }
    return out;
  }

  // White-balance offsets that make the sample (avg 16-bit RGB) neutral.
  function neutralWB(an, s, base, rgb) {
    const P = params(an, s, base, null, true);
    const y = [0, 1, 2].map((c) => yOf(P, c, rgb[c]));
    const m = (y[0] + y[1] + y[2]) / 3;
    return y.map((v) => m - v);
  }

  // Flip horizontally, then rotate clockwise by rot quarter turns.
  function transform(img, rot, flip) {
    rot = ((rot % 4) + 4) % 4;
    if (!rot && !flip) return img;
    const { w, h, data } = img;
    const W2 = rot % 2 ? h : w, H2 = rot % 2 ? w : h;
    const out = new Uint16Array(W2 * H2 * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const fx = flip ? w - 1 - x : x;
        let dx, dy;
        if (rot === 0) { dx = fx; dy = y; }
        else if (rot === 1) { dx = h - 1 - y; dy = fx; }
        else if (rot === 2) { dx = w - 1 - fx; dy = h - 1 - y; }
        else { dx = y; dy = w - 1 - fx; }
        const s = (y * w + x) * 3, t = (dy * W2 + dx) * 3;
        out[t] = data[s]; out[t + 1] = data[s + 1]; out[t + 2] = data[s + 2];
      }
    }
    return { w: W2, h: H2, bits: img.bits, data: out };
  }

  // Box-filter downscale so the long side is at most maxDim.
  function downscale(img, maxDim) {
    const f = Math.ceil(Math.max(img.w, img.h) / maxDim);
    if (f <= 1) return img;
    const w = Math.floor(img.w / f), h = Math.floor(img.h / f), d = img.data, out = new Uint16Array(w * h * 3);
    const n = f * f;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0;
        for (let j = 0; j < f; j++) {
          let p = ((y * f + j) * img.w + x * f) * 3;
          for (let i = 0; i < f; i++, p += 3) { r += d[p]; g += d[p + 1]; b += d[p + 2]; }
        }
        const o = (y * w + x) * 3;
        out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
      }
    }
    return { w, h, bits: img.bits, data: out };
  }

  G.Neg = { analyze, buildLUTs, processRect, neutralWB, transform, downscale, srgbToLin, linToSrgb };
})(globalThis);
