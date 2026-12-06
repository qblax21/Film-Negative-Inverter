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
  const WBTOL = [0.08, 0.04]; // grey-pixel search tolerance (log10), start → end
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
  function analyze(img, rect, mode, linear, slopeOverride) {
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
    if (mode !== 'bw' && slopeOverride) { slope = slopeOverride.slice(); method = 'roll'; }
    else if (mode !== 'bw') {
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
        if (lin < 0) lin = 0;
        else if (lin > 0.8) lin = 0.8 + 0.2 * Math.tanh((lin - 0.8) / 0.2); // soft highlight roll-off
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

  // ---------------- automatic detection ----------------
  // These run on a small copy of the scan (see downscale) and return plain numbers.

  // Colour negative, B&W negative or slide, from the scan's colour.
  function detectMode(sm, linear) {
    const L = logLUT(linear), d = sm.data, W = sm.w, H = sm.h;
    let n = 0, mr = 0, mb = 0, s1 = 0, s2 = 0, q1 = 0, q2 = 0;
    for (let y = Math.floor(H * 0.15); y < H * 0.85; y++) for (let x = Math.floor(W * 0.15); x < W * 0.85; x++) {
      const p = (y * W + x) * 3, r = L[d[p]], g = L[d[p + 1]], b = L[d[p + 2]];
      mr += r - g; mb += b - g; s1 += r - g; s2 += b - g; q1 += (r - g) ** 2; q2 += (b - g) ** 2; n++;
    }
    mr /= n; mb /= n;
    const chromaSD = Math.sqrt(Math.max(0, q1 / n - (s1 / n) ** 2) + Math.max(0, q2 / n - (s2 / n) ** 2));
    if (chromaSD < 0.04 && Math.abs(mr) < 0.1 && Math.abs(mb) < 0.1) return 'bw';
    if (mr - mb > 0.2) return 'color'; // orange mask: red passes far more light than blue
    // No orange cast: a slide (black, opaque surround), or a negative white-balanced in camera.
    let edge = 0, en = 0;
    const ring = Math.max(2, Math.round(Math.min(W, H) * 0.04));
    const gs = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const g = L[d[(y * W + x) * 3 + 1]];
      if (x < ring || y < ring || x >= W - ring || y >= H - ring) { edge += g; en++; } else if ((x + y) % 3 === 0) gs.push(g);
    }
    gs.sort((a, b) => a - b);
    return edge / en < gs[gs.length >> 1] - 0.6 ? 'slide' : 'color';
  }

  // The unexposed film base (the clear rebate between frames and along the edges): the largest
  // patch of uniform colour that is at least as clear as anything in the picture. Returns the raw
  // 16-bit colour and its density, or null.
  function detectBase(sm, mode, linear) {
    if (mode === 'slide') return null;
    const L = logLUT(linear), d = sm.data, N = sm.w * sm.h;
    const D = new Float32Array(N * 3);
    for (let i = 0; i < N * 3; i++) D[i] = -L[d[i]];
    // density of the clearest 0.5% of the picture, per channel
    const blown = (i) => D[i * 3] < 0.04 && D[i * 3 + 1] < 0.04 && D[i * 3 + 2] < 0.04; // ~clear light
    // group pixels by colour; the base is a big uniform group that hardly anything is clearer than
    const Q = 0.035, cells = new Map();
    let valid = 0;
    for (let i = 0; i < N; i++) {
      if (blown(i)) continue; // blown-out backlight (sprocket holes)
      valid++;
      const k = Math.round(D[i * 3] / Q) + ',' + Math.round(D[i * 3 + 1] / Q) + ',' + Math.round(D[i * 3 + 2] / Q);
      cells.set(k, (cells.get(k) || 0) + 1);
    }
    const big = [...cells].filter(([, v]) => v >= N * 0.008).map(([k, v]) => ({ c: k.split(',').map((q) => +q * Q), v }))
      .sort((a, b) => a.c[0] + a.c[1] + a.c[2] - (b.c[0] + b.c[1] + b.c[2]));
    let ctr = null;
    for (const cand of big) {
      let clearer = 0;
      for (let i = 0; i < N; i += 3) if (!blown(i) && D[i * 3] < cand.c[0] - 0.05 && D[i * 3 + 1] < cand.c[1] - 0.05 && D[i * 3 + 2] < cand.c[2] - 0.05) clearer++;
      if (clearer * 3 <= valid * 0.03) { ctr = cand.c; break; }
    }
    if (!ctr) return null;
    const raw = [0, 0, 0], dens = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < N; i++) {
      if (Math.abs(D[i * 3] - ctr[0]) > 0.05 || Math.abs(D[i * 3 + 1] - ctr[1]) > 0.05 || Math.abs(D[i * 3 + 2] - ctr[2]) > 0.05) continue;
      for (let c = 0; c < 3; c++) { raw[c] += d[i * 3 + c]; dens[c] += D[i * 3 + c]; }
      n++;
    }
    return { raw: raw.map((v) => Math.round(v / n)), D: dens.map((v) => v / n), count: n };
  }

  // Find the picture inside the scan: rows and columns that are mostly film base, clear
  // backlight (sprocket holes, gaps) or the black holder are not part of the frame.
  // Returns { crop: normalised rect or null, borderBase: share of the scan that is film-base border }.
  function detectFrame(sm, mode, linear, base) {
    const L = logLUT(linear), d = sm.data, W = sm.w, H = sm.h;
    const non = new Uint8Array(W * H); // 1 = not picture, 2 = film base
    for (let i = 0; i < W * H; i++) {
      const v = [d[i * 3], d[i * 3 + 1], d[i * 3 + 2]];
      if (v[0] < 330 && v[1] < 330 && v[2] < 330) { non[i] = 1; continue; } // opaque holder / black slide mount
      const D = [-L[v[0]], -L[v[1]], -L[v[2]]];
      if (mode === 'slide') { // clear light, or the black mount / unexposed slide film
        if ((D[0] < 0.02 && D[1] < 0.02 && D[2] < 0.02) || (D[0] > 2.7 && D[1] > 2.7 && D[2] > 2.7)) non[i] = 1;
        continue;
      }
      if (base) {
        if (D[0] < base.D[0] - 0.08 && D[1] < base.D[1] - 0.08 && D[2] < base.D[2] - 0.08) non[i] = 1;
        else if (Math.abs(D[0] - base.D[0]) < 0.07 && Math.abs(D[1] - base.D[1]) < 0.07 && Math.abs(D[2] - base.D[2]) < 0.07) non[i] = 2;
      } else if (D[0] < 0.02 && D[1] < 0.02 && D[2] < 0.02) non[i] = 1;
    }
    let x0 = 0, x1 = W, y0 = 0, y1 = H;
    const run = (frac, len) => { // longest run of picture lines
      let best = [0, len], bl = -1, s = -1;
      for (let i = 0; i <= len; i++) {
        const ok = i < len && frac[i] < 0.6;
        if (ok && s < 0) s = i;
        if (!ok && s >= 0) { if (i - s > bl) { bl = i - s; best = [s, i]; } s = -1; }
      }
      return best;
    };
    for (let it = 0; it < 3; it++) {
      const cf = new Float32Array(W), rf = new Float32Array(H);
      for (let x = 0; x < W; x++) { let c = 0; for (let y = y0; y < y1; y++) c += non[y * W + x] ? 1 : 0; cf[x] = c / (y1 - y0); }
      [x0, x1] = run(cf, W);
      for (let y = 0; y < H; y++) { let c = 0; for (let x = x0; x < x1; x++) c += non[y * W + x] ? 1 : 0; rf[y] = c / (x1 - x0); }
      [y0, y1] = run(rf, H);
    }
    let borderBase = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (non[y * W + x] === 2 && (x < x0 || x >= x1 || y < y0 || y >= y1)) borderBase++;
    borderBase /= W * H;
    if (x1 - x0 < W * 0.3 || y1 - y0 < H * 0.3) return { crop: null, borderBase };
    // pull in a little: frame edges are soft
    const mx = Math.round((x1 - x0) * 0.008) + 1, my = Math.round((y1 - y0) * 0.008) + 1;
    if (x0 > 0) x0 += mx; if (x1 < W) x1 -= mx; if (y0 > 0) y0 += my; if (y1 < H) y1 -= my;
    if (x0 === 0 && y0 === 0 && x1 === W && y1 === H) return { crop: null, borderBase };
    return { crop: { x: x0 / W, y: y0 / H, w: (x1 - x0) / W, h: (y1 - y0) / H }, borderBase };
  }

  // Automatic white balance and exposure for an analysed frame.
  // White balance: iteratively find the pixels that are already nearly grey and make them grey
  // on average (a robust "grey pixel" method; one strongly coloured object can't swing it).
  // Exposure: brighten dark-looking frames toward a normal average, highlights roll off softly.
  function autoBalance(sm, rect, an, s, base, wantWB) {
    const s0 = Object.assign({}, s, { exposure: 0, temp: 0, tint: 0 });
    const P = params(an, s0, base, [0, 0, 0]);
    const d = sm.data, W = sm.w, ys = [];
    const step = Math.max(1, Math.round(Math.sqrt((rect.w * rect.h) / 40000)));
    for (let y = rect.y; y < rect.y + rect.h; y += step) for (let x = rect.x; x < rect.x + rect.w; x += step) {
      const p = (y * W + x) * 3;
      if (s.mode === 'bw') { const v = ((d[p] + d[p + 1] + d[p + 2]) / 3) | 0; const q = yOf(P, 1, v); ys.push(q, q, q); }
      else ys.push(yOf(P, 0, d[p]), yOf(P, 1, d[p + 1]), yOf(P, 2, d[p + 2]));
    }
    const n = ys.length / 3;
    let wb = [0, 0, 0], wbOK = false;
    if (wantWB && s.mode !== 'bw') {
      // only the brighter part: shadows are noisy and coloured by flare
      const gs = [];
      for (let i = 0; i < n; i++) gs.push(ys[i * 3 + 1]);
      gs.sort((p, q) => p - q);
      const gMin = gs[Math.floor(n * 0.4)];
      // From a starting balance, home in on the pixels that are nearly grey (tolerance shrinks,
      // closer pixels weigh more). Returns the balance and how much grey support it has.
      const refine = (start) => {
        const w0 = start.slice();
        let support = 0, found = false;
        for (let it = 0; it < 14; it++) {
          const tol = Math.max(WBTOL[1], WBTOL[0] - it * 0.01);
          let a = 0, b = 0, m = 0, cnt = 0;
          for (let i = 0; i < n; i++) {
            const g0 = ys[i * 3 + 1];
            if (g0 < gMin) continue;
            const r = ys[i * 3] + w0[0], g = g0 + w0[1], bl = ys[i * 3 + 2] + w0[2];
            if (g > -0.03) continue; // clipped highlights
            const d1 = r - g, d2 = bl - g, dist = Math.max(Math.abs(d1), Math.abs(d2));
            if (dist > tol) continue;
            const w = 1 - dist / tol;
            a += d1 * w; b += d2 * w; m += w; cnt++;
          }
          if (cnt < n * 0.01) { if (tol > WBTOL[1]) continue; break; }
          found = true; support = m;
          a /= m; b /= m;
          w0[0] -= a * 0.8; w0[2] -= b * 0.8;
          if (tol <= WBTOL[1] && Math.abs(a) < 0.002 && Math.abs(b) < 0.002) break;
        }
        const mean = (w0[0] + w0[1] + w0[2]) / 3;
        return { wb: w0.map((v) => Math.max(-0.4, Math.min(0.4, v - mean))), support: found ? support : 0 };
      };
      // Start from the film's own daylight balance (when the base is known), otherwise from
      // "the brightest highlights are neutral", and refine from there.
      const pick = refine([0, 0, 0]);
      if (pick.support > 0) { wb = pick.wb; wbOK = true; }
    }
    // exposure from the median brightness
    const lum = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const r = Math.pow(10, ys[i * 3] + wb[0]), g = Math.pow(10, ys[i * 3 + 1] + wb[1]), b = Math.pow(10, ys[i * 3 + 2] + wb[2]);
      lum[i] = Math.log10(Math.max(1e-6, 0.2126 * r + 0.7152 * g + 0.0722 * b));
    }
    lum.sort();
    const med = lum[n >> 1], target = Math.log10(0.16);
    const ev = med < target ? Math.min(1.5, (0.6 * (target - med)) / LOG2) : 0;
    return { wb: wbOK ? wb : [0, 0, 0], wbOK, ev };
  }

  // Normalised crop → pixel rect inside img, pulled in by `inset` (fraction of each side).
  function rectOf(img, crop, inset) {
    const c = crop || { x: 0, y: 0, w: 1, h: 1 };
    const x = c.x + c.w * inset, y = c.y + c.h * inset, w = c.w * (1 - 2 * inset), h = c.h * (1 - 2 * inset);
    const px = Math.max(0, Math.round(x * img.w)), py = Math.max(0, Math.round(y * img.h));
    return { x: px, y: py, w: Math.max(1, Math.min(img.w - px, Math.round(w * img.w))), h: Math.max(1, Math.min(img.h - py, Math.round(h * img.h))) };
  }

  // Everything automatic for one frame. view: the (rotated) preview image.
  // o: { linear, s (settings), mode: forced mode or null, crop: manual crop or null,
  //      base: picked base or null, roll: { [mode]: { base, slope } } shared roll values, autoWB: bool }
  function autoFrame(view, o) {
    const sm = downscale(view, 480);
    const mode = o.mode || detectMode(sm, o.linear);
    const roll = (o.roll && o.roll[mode]) || {};
    o = Object.assign({ rollBase: roll.base || null, rollSlope: roll.slope || null }, o);
    const det = detectBase(sm, mode, o.linear);
    const fr = detectFrame(sm, mode, o.linear, det);
    const rebate = !!det && fr.borderBase > 0.01;
    const crop = o.crop || fr.crop;
    const base = mode === 'slide' ? null : o.base || o.rollBase || (rebate ? det.raw : null);
    const ar = rectOf(view, crop, crop ? 0.02 : 0.06); // stay clear of edges and sprocket holes
    const own = analyze(view, ar, mode, o.linear);
    const an = o.rollSlope && mode !== 'bw' ? analyze(view, ar, mode, o.linear, o.rollSlope) : own;
    const s = Object.assign({}, o.s, { mode, linear: o.linear });
    const bal = autoBalance(sm, rectOf(sm, crop, 0.03), an, s, base, o.autoWB !== false);
    return { mode, crop, autoCrop: fr.crop, rebate, detectedBase: rebate ? det.raw : null, base,
      an, ownSlope: own.slope, slopeMethod: own.method, wb: bal.wb, wbOK: bal.wbOK, ev: bal.ev };
  }

  // Median per channel of several RGB triplets.
  function median3(list) {
    return [0, 1, 2].map((c) => { const a = list.map((v) => v[c]).sort((p, q) => p - q); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; });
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

  G.Neg = { autoFrame, rectOf, median3, analyze, detectMode, detectBase, detectFrame, autoBalance, buildLUTs, processRect, neutralWB, transform, downscale, srgbToLin, linToSrgb };
})(globalThis);
