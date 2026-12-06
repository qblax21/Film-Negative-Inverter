// Simulated film scans for testing. Used by tools/auto-test.js, or run directly:
//   node tools/make-test-negative.js <outdir>   → negative.tif (+ raw files for ffmpeg)
const fs = require('fs'), path = require('path');
require('../js/pipeline.js'); require('../js/tiff.js');
const { Neg, TIFF } = globalThis;

const W = 1500, H = 1000;
const GREYS = [0.03, 0.06, 0.12, 0.2, 0.36, 0.6];
const COLS = [[0.4, 0.05, 0.05], [0.05, 0.3, 0.06], [0.05, 0.07, 0.4], [0.5, 0.45, 0.05], [0.4, 0.07, 0.35], [0.05, 0.3, 0.38]];

function shade(x, y) {
  let s = 0, a = 0.35;
  for (const f of [0.004, 0.011, 0.03, 0.08]) { s += a * Math.sin(x * f + Math.sin(y * f * 1.3) * 2) * Math.cos(y * f * 0.9 + x * f * 0.2); a *= 0.6; }
  return Math.pow(2, s * 1.6);
}

// opts: { light: [r,g,b] illuminant, dark: exposure factor, sun: bool }
function makeScene(opts = {}) {
  const light = opts.light || [1, 1, 1], k = opts.dark || 1;
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const scene = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 3, u = x / W, v = y / H;
    let c, sun = false;
    if (v < 0.55) { const t = v / 0.55; c = [0.25 + 0.35 * t, 0.45 + 0.3 * t, 0.9 - 0.1 * t];
      const dd = Math.hypot(u - 0.8, v - 0.15);
      if (opts.sun !== false && dd < 0.05) { c = [4, 3.8, 3.2]; sun = true; } else if (opts.sun !== false && dd < 0.12) c = c.map((q) => q * (1 + 0.8 * (0.12 - dd) / 0.07)); }
    else { const g = 0.06 + 0.05 * rnd(); c = [g * 0.8, g * 1.5, g * 0.4]; }
    if (u > 0.08 && u < 0.3 && v > 0.35 && v < 0.85) c = [0.45, 0.06, 0.04];
    if (u > 0.14 && u < 0.2 && v > 0.6 && v < 0.85) c = [0.02, 0.015, 0.01];
    if (Math.hypot(u - 0.5, v - 0.62) < 0.08) c = [0.55, 0.38, 0.28];
    if (u > 0.62 && u < 0.92 && v > 0.62 && v < 0.92) {
      const ci = Math.min(5, Math.floor((u - 0.62) / 0.05)), ri = Math.floor((v - 0.62) / 0.15);
      c = ri === 0 ? [GREYS[ci], GREYS[ci], GREYS[ci]] : COLS[ci];
    }
    if (!sun) c = c.map((q) => q * shade(x, y));
    scene[o] = c[0] * light[0] * k; scene[o + 1] = c[1] * light[1] * k; scene[o + 2] = c[2] * light[2] * k;
  }
  return scene;
}

// opts: { film: 'color'|'bw'|'slide', border: bool }
// Returns { w, h, data: Uint16Array, frame: {x,y,w,h} in pixels, base: [r,g,b] 16-bit or null }
function filmise(scene, opts = {}) {
  const film = opts.film || 'color', border = opts.border !== false;
  const OX = border ? 150 : 0, OY = border ? 150 : 0, FW = W + 2 * OX, FH = H + 2 * OY;
  let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const gam = film === 'color' ? [0.66, 0.6, 0.54] : [0.62, 0.62, 0.62];
  const mask = film === 'color' ? [0.8, 0.48, 0.26] : [0.86, 0.86, 0.86];
  const fog = 0.12, latitude = 2.6;
  const out = new Uint16Array(FW * FH * 3);
  const baseT = mask.map((m) => m * Math.pow(10, -fog));
  for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
    const o = (y * FW + x) * 3, sx = x - OX, sy = y - OY;
    const inFrame = sx >= 0 && sy >= 0 && sx < W && sy < H;
    const hole = border && (y > 15 && y < 45 || y > FH - 45 && y < FH - 15) && (x % 120) > 30 && (x % 120) < 90;
    const lum = inFrame ? 0.2126 * scene[(sy * W + sx) * 3] + 0.7152 * scene[(sy * W + sx) * 3 + 1] + 0.0722 * scene[(sy * W + sx) * 3 + 2] : 0;
    for (let c = 0; c < 3; c++) {
      let T;
      if (film === 'slide') {
        if (!inFrame) T = hole ? 0.97 : 0.0008; // black mount
        else T = Math.min(0.97, Math.pow(Math.max(scene[(sy * W + sx) * 3 + c], 1e-4), 1.5) * 0.9);
      } else if (hole) T = 0.97;
      else if (!inFrame) T = baseT[c];
      else {
        const E = Math.max(film === 'bw' ? lum : scene[(sy * W + sx) * 3 + c], 1e-4);
        T = mask[c] * Math.pow(10, -(fog + gam[c] * Math.max(0, Math.log10(E) + latitude)));
      }
      T *= 1 + (rnd() - 0.5) * 0.01;
      out[o + c] = Math.round(Math.min(1, Neg.linToSrgb(Math.min(1, T))) * 65535);
    }
  }
  const base = film === 'slide' ? null : baseT.map((t) => Math.round(Neg.linToSrgb(t) * 65535));
  return { w: FW, h: FH, data: out, frame: { x: OX, y: OY, w: W, h: H }, base };
}

module.exports = { makeScene, filmise, W, H, GREYS, COLS };

if (require.main === module) {
  const out = process.argv[2] || '.';
  fs.mkdirSync(out, { recursive: true });
  const scene = makeScene();
  const neg = filmise(scene);
  const sceneU16 = new Uint16Array(W * H * 3);
  for (let i = 0; i < scene.length; i++) sceneU16[i] = Math.round(Neg.linToSrgb(Math.min(1, scene[i])) * 65535);
  fs.writeFileSync(path.join(out, 'scene.rgb48'), Buffer.from(sceneU16.buffer));
  fs.writeFileSync(path.join(out, 'negative.rgb48'), Buffer.from(neg.data.buffer));
  TIFF.encode16(neg.w, neg.h, neg.data).arrayBuffer().then((b) => { fs.writeFileSync(path.join(out, 'negative.tif'), Buffer.from(b)); console.log('wrote', out); });
}
