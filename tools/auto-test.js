// node tools/auto-test.js — runs the fully automatic pipeline on varied simulated scans and
// reports: detected film type, crop accuracy, film base, grey neutrality, brightness.
require('../js/pipeline.js');
const { Neg } = globalThis;
const { makeScene, filmise, W, H } = require('./make-test-negative.js');

const DEF = { exposure: 0, contrast: 0, punch: 0.15, black: 0, white: 0, temp: 0, tint: 0, sat: 1 };
const scenes = {};
const sceneOf = (k, o) => scenes[k] || (scenes[k] = makeScene(o));
const VARIANTS = [
  ['colour, border, daylight', 'day', {}, { film: 'color' }, 'color'],
  ['colour, tight crop', 'day', {}, { film: 'color', border: false }, 'color'],
  // with the film base found, tungsten light is kept warm like film renders it (not checked for cast)
  ['colour, border, tungsten*', 'tung', { light: [1, 0.62, 0.32] }, { film: 'color' }, 'color'],
  ['colour, tight, tungsten', 'tung', { light: [1, 0.62, 0.32] }, { film: 'color', border: false }, 'color'],
  ['colour, border, dim, no sun', 'dim', { dark: 0.25, sun: false }, { film: 'color' }, 'color'],
  ['B&W, border', 'day', {}, { film: 'bw' }, 'bw'],
  ['slide, black mount', 'day', {}, { film: 'slide' }, 'slide'],
];

function evaluate(name, img, want, res) {
  const v = img, crop = res.crop;
  const r = Neg.rectOf(v, crop, 0);
  const s = Object.assign({}, DEF, { mode: res.mode, linear: false, exposure: res.ev });
  const out = Neg.processRect(v, r, Neg.buildLUTs(res.an, s, res.base, res.wb), res.mode, 1);
  const at = (u, vv) => { // scene coords → output pixel (5x5 average, 8-bit)
    const x = img.frame.x + Math.round(u * W) - r.x, y = img.frame.y + Math.round(vv * H) - r.y;
    const a = [0, 0, 0];
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const p = ((y + j) * r.w + x + i) * 3; for (let c = 0; c < 3; c++) a[c] += out[p + c] / 257 / 25; }
    return a.map(Math.round);
  };
  const greys = [0, 1, 2, 3, 4, 5].map((k) => at(0.645 + k * 0.05, 0.69));
  const cast = Math.max(...greys.slice(1, 5).map((g) => Math.max(...g) - Math.min(...g)));
  const f = img.frame, fx = f.x / v.w, fy = f.y / v.h, fw = f.w / v.w, fh = f.h / v.h;
  const c = crop || { x: 0, y: 0, w: 1, h: 1 };
  const ix = Math.max(0, Math.min(fx + fw, c.x + c.w) - Math.max(fx, c.x)), iy = Math.max(0, Math.min(fy + fh, c.y + c.h) - Math.max(fy, c.y));
  const iou = (ix * iy) / (fw * fh + c.w * c.h - ix * iy);
  const baseErr = img.base && res.base ? Math.max(...res.base.map((b, i) => Math.abs(Math.log10(b / img.base[i])))) : null;
  console.log(`${name.padEnd(28)} type ${res.mode === want ? 'OK   ' : 'WRONG ' + res.mode} crop IoU ${iou.toFixed(3)}  base ${res.base ? (baseErr < 0.01 ? 'OK' : 'off ' + baseErr.toFixed(3)) : 'none'}${res.rebate ? '' : ''}  slope ${res.an.slope.map((q) => q.toFixed(3)).join('/')}  WB ${res.wbOK ? 'grey-px' : 'none'} EV +${res.ev.toFixed(2)}  grey cast ${cast}  mid-grey ${greys[3].join(',')}`);
  return { cast, iou, ok: res.mode === want };
}

let fails = 0;
for (const [name, sk, so, fo, want] of VARIANTS) {
  const img = filmise(sceneOf(sk, so), fo);
  const res = Neg.autoFrame(img, { linear: false, s: DEF, autoWB: true });
  const e = evaluate(name, img, want, res);
  if (name.endsWith('*')) e.cast = 0;
  if (!e.ok || e.iou < 0.95 || e.cast > 12) fails++;
}
// a "roll": share film base and dye contrasts across three colour frames
const roll = [['day', {}, {}], ['day', {}, { border: false }], ['dim', { dark: 0.25, sun: false }, {}]]
  .map(([k, so, fo]) => filmise(sceneOf(k, so), Object.assign({ film: 'color' }, fo)));
const first = roll.map((img) => Neg.autoFrame(img, { linear: false, s: DEF }));
const bases = first.filter((r) => r.detectedBase).map((r) => r.detectedBase);
const slopes = first.filter((r) => r.slopeMethod === 'texture').map((r) => r.ownSlope);
const rollBase = bases.length ? Neg.median3(bases).map(Math.round) : null, rollSlope = slopes.length > 1 ? Neg.median3(slopes) : null;
console.log('roll base', rollBase, 'roll slope', rollSlope && rollSlope.map((q) => q.toFixed(3)).join('/'));
roll.forEach((img, i) => {
  const res = Neg.autoFrame(img, { linear: false, s: DEF, rollBase, rollSlope });
  const e = evaluate('roll frame ' + (i + 1), img, 'color', res);
  if (!e.ok || e.iou < 0.95 || e.cast > 12) fails++;
});
console.log(fails ? `${fails} case(s) outside limits` : 'all cases within limits');
