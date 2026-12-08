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

// photos / scans of whole strips: every whole frame found, right film type, neutral greys
const { makeStrips } = require('./make-test-strips.js');
const STRIPS = [
  ['strips: B&W, light box, tilt, finger', { film: 'bw', tilt: 1.5, finger: true }],
  ['strips: colour, light box, tilt', { film: 'color', tilt: -1, light: [1, 1, 1] }],
  ['strips: colour, warm light box', { film: 'color', light: [1, 0.85, 0.62] }],
  // strips laid touching, the top one cut off by the picture's edge (one row of its holes shows)
  ['strips: B&W, touching, top cut off', { film: 'bw', tilt: 0.8, h: 1000, finger: true, strips: [{ c: 4, u0: -40, u1: 400, phase: 7 }, { c: 39, u0: -30, u1: 400, phase: 21 }, { c: 74, u0: 10, u1: 400, phase: 2 }] }],
  ['strips: B&W, vertical', { film: 'bw', vertical: true, tilt: 0.6, w: 1700, h: 2400 }],
  ['strip scan: colour, holder', { film: 'color', holder: true, k: 12, w: 1500, h: 480, strips: [{ c: 20, u0: -5, u1: 130, phase: 3 }] }],
];
const iouOf = (a, b) => { const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)); return (ix * iy) / (a.w * a.h + b.w * b.h - ix * iy); };
for (const [name, o] of STRIPS) {
  const img = makeStrips(o), t0 = Date.now();
  const ff = Neg.findFrames(img, false), ms = Date.now() - t0;
  const got = ff ? ff.frames : [];
  const ious = img.frames.map((t) => Math.max(0, ...got.map((g) => iouOf(t.crop, g))));
  const extra = got.filter((g) => !img.frames.concat(img.maybe).some((t) => iouOf(t.crop, g) > 0.5)).length;
  let cast = 0, mid = '';
  if (ff && got.length) {
    const t = img.frames[0], g = got.reduce((b, q) => (iouOf(t.crop, q) > iouOf(t.crop, b) ? q : b));
    // as the app does: the frames of the photo share their dye contrasts (median over the roll)
    const strip = (crop) => ({ crop, base: ff.base, mode: ff.mode });
    const sl = got.map((q) => Neg.autoFrame(img, { linear: false, s: DEF, strip: strip(q) })).filter((q) => q.slopeMethod === 'texture').map((q) => q.ownSlope);
    const rollSlope = ff.mode !== 'bw' && sl.length > 1 ? Neg.median3(sl) : null;
    const res = Neg.autoFrame(img, { linear: false, s: DEF, autoWB: true, strip: strip(g), rollSlope });
    const r = Neg.rectOf(img, res.crop, 0), s = Object.assign({}, DEF, { mode: res.mode, linear: false, exposure: res.ev });
    const out = Neg.processRect(img, r, Neg.buildLUTs(res.an, s, res.base, res.wb), res.mode, 1);
    const at = (u, v) => { const [x, y] = t.map(u, v).map(Math.round), a = [0, 0, 0];
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const q = ((y - r.y + j) * r.w + x - r.x + i) * 3; for (let c = 0; c < 3; c++) a[c] += out[q + c] / 257 / 25; }
      return a.map(Math.round); };
    const greys = [1, 2, 3, 4].map((k) => at(0.645 + k * 0.05, 0.69));
    cast = Math.max(...greys.map((q) => Math.max(...q) - Math.min(...q)));
    mid = greys[2].join(',');
  }
  const ok = ff && ff.mode === o.film && ious.every((v) => v > 0.9) && !extra && cast <= 12;
  if (!ok) fails++;
  console.log(`${name.padEnd(38)} type ${ff ? ff.mode : 'none'}  frames ${got.length}/${img.frames.length} worst IoU ${Math.min(...ious).toFixed(3)} extra ${extra}  grey cast ${cast} mid-grey ${mid}  ${ms} ms${ok ? '' : '  <-- FAIL'}`);
}
console.log(fails ? `${fails} case(s) outside limits` : 'all cases within limits');
