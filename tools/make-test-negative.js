// node tools/make-test-negative.js <outdir>
// Writes scene.rgb48 (the "truth"), negative.tif (16-bit simulated colour-negative scan with
// orange rebate and sprocket holes) and negative.rgb48 (same scan as raw data, for ffmpeg).
const fs = require('fs'), path = require('path');
require('../js/pipeline.js'); require('../js/tiff.js');
const { Neg, TIFF } = globalThis;
const out = process.argv[2] || '.';
const W = 1500, H = 1000, FW = 1800, FH = 1300, OX = 150, OY = 150; // frame inside a strip of film
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

// --- procedural daylight scene, linear light ---
const scene = new Float32Array(W * H * 3);
const noise = new Float32Array(W * H); for (let i = 0; i < noise.length; i++) noise[i] = rnd();
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const o = (y * W + x) * 3, u = x / W, v = y / H;
  let c;
  if (v < 0.55) { const k = v / 0.55; c = [0.25 + 0.35 * k, 0.45 + 0.3 * k, 0.9 - 0.1 * k]; // sky
    const d = Math.hypot(u - 0.8, v - 0.15); if (d < 0.05) c = [4, 3.8, 3.2]; else if (d < 0.12) c = c.map((q) => q * (1 + 0.8 * (0.12 - d) / 0.07)); }
  else { const g = 0.06 + 0.05 * noise[y * W + x]; c = [g * 0.8, g * 1.5, g * 0.4]; }       // grass
  if (u > 0.08 && u < 0.3 && v > 0.35 && v < 0.85) c = [0.45, 0.06, 0.04];                   // red barn
  if (u > 0.14 && u < 0.2 && v > 0.6 && v < 0.85) c = [0.02, 0.015, 0.01];                    // doorway shadow
  if (Math.hypot(u - 0.5, v - 0.62) < 0.08) c = [0.55, 0.38, 0.28];                          // skin-tone ball
  if (u > 0.62 && u < 0.92 && v > 0.62 && v < 0.92) {                                         // grey + colour chart
    const ci = Math.floor((u - 0.62) / 0.05), ri = Math.floor((v - 0.62) / 0.15);
    const greys = [0.03, 0.06, 0.12, 0.2, 0.36, 0.6];
    const cols = [[0.4, 0.05, 0.05], [0.05, 0.3, 0.06], [0.05, 0.07, 0.4], [0.5, 0.45, 0.05], [0.4, 0.07, 0.35], [0.05, 0.3, 0.38]];
    const g = greys[Math.min(5, ci)]; c = ri === 0 ? [g, g, g] : cols[Math.min(5, ci)];
  }
  // neutral light-and-shade texture, like real surfaces (not on the sun)
  if (c[0] < 2) { const sh = shade(x, y); c = c.map((q) => q * sh); }
  scene.set(c, o);
}
function shade(x, y) {
  let s = 0, a = 0.35;
  for (const f of [0.004, 0.011, 0.03, 0.08]) { s += a * Math.sin(x * f + Math.sin(y * f * 1.3) * 2) * Math.cos(y * f * 0.9 + x * f * 0.2); a *= 0.6; }
  return Math.pow(2, s * 1.6);
}
// --- film + scanner ---
const gam = [0.66, 0.6, 0.54], mask = [0.8, 0.48, 0.26], fog = 0.12, latitude = 2.6;
const neg = new Uint16Array(FW * FH * 3);
for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
  const o = (y * FW + x) * 3, sx = x - OX, sy = y - OY;
  const hole = (y < 60 || y > FH - 60) && (x % 120) > 30 && (x % 120) < 90 && (y > 15 && y < 45 || y > FH - 45 && y < FH - 15);
  for (let c = 0; c < 3; c++) {
    let T;
    if (hole) T = 0.97;                                                   // clear: no film at all
    else if (sx < 0 || sy < 0 || sx >= W || sy >= H) T = mask[c] * Math.pow(10, -fog);   // unexposed rebate
    else { const E = Math.max(scene[(sy * W + sx) * 3 + c], 1e-4);
      T = mask[c] * Math.pow(10, -(fog + gam[c] * Math.max(0, Math.log10(E) + latitude))); }
    T *= 1 + (rnd() - 0.5) * 0.01;                                        // grain-ish noise
    neg[o + c] = Math.round(Math.min(1, Neg.linToSrgb(T)) * 65535);
  }
}
const sceneU16 = new Uint16Array(W * H * 3);
for (let i = 0; i < scene.length; i++) sceneU16[i] = Math.round(Neg.linToSrgb(Math.min(1, scene[i])) * 65535);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'scene.rgb48'), Buffer.from(sceneU16.buffer));
fs.writeFileSync(path.join(out, 'negative.rgb48'), Buffer.from(neg.buffer));
TIFF.encode16(FW, FH, neg).arrayBuffer().then((b) => { fs.writeFileSync(path.join(out, 'negative.tif'), Buffer.from(b)); console.log('wrote', out); });
