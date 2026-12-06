// Simulated photo of 35 mm strips on a light box (or a scan of a strip), for tools/auto-test.js.
// Real 35 mm geometry: holes 2.8 x 2 mm every 4.75 mm, 14.5 mm from the middle; frames 36 x 24 mm
// every 38 mm. opts: { film: 'color'|'bw', vertical, tilt (degrees), light: [r,g,b], strips: [{ c, u0, u1, phase }] (mm),
// k (px per mm), w, h (px), finger: bool, holder: black surround (a scanner) }
// Returns { w, h, bits, data, film, frames: [{ crop (normalised, axis-aligned inside the frame), map(su, sv) → [x, y] }],
//   maybe: frames just over the edge, which may or may not be found }
require('../js/pipeline.js');
const { Neg } = globalThis;
const { makeScene, W: SW, H: SH } = require('./make-test-negative.js');

let scenes = null;
function makeStrips(o = {}) {
  scenes = scenes || [makeScene(), makeScene({ dark: 0.4, sun: false })];
  const film = o.film || 'bw', k = o.k || 9, Wp = o.w || 2400, Hp = o.h || 1700;
  const th = ((o.tilt || 0) * Math.PI) / 180, ct = Math.cos(th), st = Math.sin(th);
  const light = o.light || [1, 0.93, 0.8];
  const gam = film === 'color' ? [0.66, 0.6, 0.54] : [0.62, 0.62, 0.62];
  const mask = film === 'color' ? [0.8, 0.48, 0.26] : [0.86, 0.86, 0.86];
  const fog = 0.12, lat = 2.6;
  const strips = o.strips || [{ c: 20, u0: -40, u1: 400, phase: 7 }, { c: 62, u0: -30, u1: 200, phase: 21 }, { c: 104, u0: 10, u1: 400, phase: 2 }];
  const data = new Uint16Array(Wp * Hp * 3);
  let seed = 5; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // (x, y) px → oriented mm coords (a along, c across) and back
  const toMM = (x, y) => { const X = (o.vertical ? y : x) / k, Y = (o.vertical ? x : y) / k; return [X * ct + Y * st, -X * st + Y * ct]; };
  const toPx = (a, c) => { const X = a * ct - c * st, Y = a * st + c * ct; return o.vertical ? [Y * k, X * k] : [X * k, Y * k]; };
  const frames = [], maybe = [];
  for (let y = 0; y < Hp; y++) for (let x = 0; x < Wp; x++) {
    const [a, c] = toMM(x, y);
    let T = o.holder ? [0.0005, 0.0005, 0.0005] : [1, 1, 1];
    for (const s of strips) {
      const v = c - s.c;
      if (Math.abs(v) > 17.5 || a < s.u0 || a > s.u1) continue;
      const hu = ((a - s.phase) % 4.75 + 4.75) % 4.75;
      if (Math.abs(Math.abs(v) - 14.5) < 0.99 && hu < 2.8) { T = [1, 1, 1]; break; } // sprocket hole
      const fi = Math.floor((a - s.phase) / 38), fu = a - s.phase - fi * 38 - 1;
      T = mask.map((m) => m * Math.pow(10, -fog));
      if (fu >= 0 && fu < 36 && Math.abs(v) < 12) {
        const sc = scenes[(fi % 2 + 2) % 2], sx = Math.min(SW - 1, Math.floor((fu / 36) * SW)), sy = Math.min(SH - 1, Math.floor(((v + 12) / 24) * SH));
        const p = (sy * SW + sx) * 3, lum = 0.2126 * sc[p] + 0.7152 * sc[p + 1] + 0.0722 * sc[p + 2];
        T = T.map((t, ch) => t * Math.pow(10, -gam[ch] * Math.max(0, Math.log10(Math.max(film === 'bw' ? lum : sc[p + ch], 1e-4)) + lat)));
      } else if (Math.abs(v) > 15.6 && Math.abs(v) < 17 && ((a % 60) + 60) % 60 < 14) T = T.map((t) => t * 0.25); // edge print
      break;
    }
    if (o.finger && Math.hypot((x - Wp * 0.15) / (Wp * 0.09), (y - Hp * 0.95) / (Hp * 0.14)) < 1) T = [0.05, 0.02, 0.012];
    const o3 = (y * Wp + x) * 3;
    for (let ch = 0; ch < 3; ch++) {
      const val = Math.min(1, light[ch] * T[ch] * 0.97 * (1 + (rnd() - 0.5) * 0.01));
      data[o3 + ch] = Math.round(Neg.linToSrgb(val) * 255) * 257;
    }
  }
  // truth: frames wholly inside the picture and on the film
  for (const s of strips) for (let fi = -20; fi < 20; fi++) {
    const a0 = s.phase + fi * 38 + 1, a1 = a0 + 36;
    if (a0 < s.u0 || a1 > s.u1) continue;
    const cs = [[a0, s.c - 12], [a1, s.c - 12], [a0, s.c + 12], [a1, s.c + 12]].map(([a, c]) => toPx(a, c));
    // findFrames keeps frames up to 1% over the picture's edge; leave the doubtful ones out
    const out = cs.some(([x, y]) => x < 0 || y < 0 || x > Wp || y > Hp), far = cs.some(([x, y]) => x < -0.01 * Wp || y < -0.01 * Hp || x > 1.01 * Wp || y > 1.01 * Hp);
    if (out && far) continue;
    const xs = cs.map((q) => q[0]).sort((p, q) => p - q), ys = cs.map((q) => q[1]).sort((p, q) => p - q);
    (out ? maybe : frames).push({ crop: { x: xs[1] / Wp, y: ys[1] / Hp, w: (xs[2] - xs[1]) / Wp, h: (ys[2] - ys[1]) / Hp },
      map: (su, sv) => toPx(a0 + su * 36, s.c - 12 + sv * 24) });
  }
  return { w: Wp, h: Hp, bits: 8, data, film, frames, maybe };
}
module.exports = { makeStrips };
