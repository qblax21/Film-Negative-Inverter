// node tools/synthetic-test.js — simulates a colour negative from a known scene and checks the inversion.
require('../js/pipeline.js');
const { Neg } = globalThis;
const W = 600, H = 400, scene = new Float32Array(W * H * 3);
// scene: grey ramp over 7 stops on top half, colour patches on bottom half
const patches = [[0.4,0.1,0.08],[0.1,0.3,0.08],[0.08,0.1,0.35],[0.5,0.45,0.1],[0.18,0.18,0.18],[0.6,0.6,0.6],[0.03,0.03,0.03],[0.3,0.2,0.15]];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const o = (y * W + x) * 3;
  if (y < H / 2) { const v = 0.9 * Math.pow(2, -7 * (1 - x / (W - 1))); scene[o] = scene[o+1] = scene[o+2] = v; }
  else { const p = patches[Math.floor(x / (W / patches.length))]; scene.set(p, o); }
}
// film: D = gamma_c * log10(E) + fog; scan = base_c * 10^-D, sRGB encoded, 16-bit
const gam = [0.64, 0.6, 0.55], base = [0.82, 0.5, 0.3], fog = [0.15,0.15,0.15];
const neg = new Uint16Array(W * H * 3);
for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) {
  const E = Math.max(scene[i*3+c], 0.004) / 0.9;           // relative to brightest scene value
  const D = fog[c] + gam[c] * (Math.log10(E) + 2.5);       // 2.5 log units of latitude
  neg[i*3+c] = Math.round(Neg.linToSrgb(base[c] * Math.pow(10, -D)) * 65535);
}
const img = { w: W, h: H, bits: 16, data: neg };
const an = Neg.analyze(img, { x: 0, y: 0, w: W, h: H }, 'color', false);
const s = { mode:'color', linear:false, exposure:0, contrast:0, black:0, white:0, temp:0, tint:0, punch:0, sat:1 };
const out = Neg.processRect(img, { x:0, y:0, w:W, h:H }, Neg.buildLUTs(an, s, null, [0,0,0]), 'color', 1);
const toS = (v) => Math.round(Neg.linToSrgb(Math.min(v / 0.9, 1)) * 255);
let worst = 0, sum = 0, n = 0, cast = 0;
for (let i = 0; i < W * H; i++) {
  const y = Math.floor(i / W);
  for (let c = 0; c < 3; c++) { const e = Math.abs((out[i*3+c] >> 8) - toS(scene[i*3+c])); sum += e; n++; if (e > worst) worst = e; }
  if (y < H/2) cast = Math.max(cast, Math.max(out[i*3], out[i*3+1], out[i*3+2]) - Math.min(out[i*3], out[i*3+1], out[i*3+2]) >> 8);
}
console.log('slopes', an.slope.map(v=>v.toFixed(3)), an.method, 'analysis R', an.R.toFixed(2), 'lo', an.lo.map(v=>v.toFixed(3)), 'hi', an.hi.map(v=>v.toFixed(3)));
console.log('mean error (0-255):', (sum / n).toFixed(2), ' worst:', worst, ' worst colour cast on grey ramp:', cast);
for (let k = 0; k < patches.length; k++) { const x = Math.floor((k + 0.5) * W / patches.length), i = (300 * W + x) * 3;
  console.log('patch', k, 'want', patches[k].map(toS).join(','), 'got', [out[i]>>8, out[i+1]>>8, out[i+2]>>8].join(',')); }
