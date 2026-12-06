// node tools/make-test-roll.js <outdir> — writes a small simulated roll of 16-bit TIFF scans.
const fs = require('fs'), path = require('path');
require('../js/pipeline.js'); require('../js/tiff.js');
const { makeScene, filmise } = require('./make-test-negative.js');
const out = process.argv[2] || 'test-scans/roll';
fs.mkdirSync(out, { recursive: true });
const day = makeScene(), tung = makeScene({ light: [1, 0.62, 0.32] }), dim = makeScene({ dark: 0.25, sun: false });
const list = [
  ['01-colour-border.tif', filmise(day, { film: 'color' })],
  ['02-colour-tight.tif', filmise(day, { film: 'color', border: false })],
  ['03-colour-dim.tif', filmise(dim, { film: 'color' })],
  ['04-tungsten-tight.tif', filmise(tung, { film: 'color', border: false })],
  ['05-bw.tif', filmise(day, { film: 'bw' })],
  ['06-slide.tif', filmise(day, { film: 'slide' })],
];
(async () => {
  for (const [name, img] of list) {
    fs.writeFileSync(path.join(out, name), Buffer.from(await TIFF.encode16(img.w, img.h, img.data).arrayBuffer()));
    if (name.startsWith('01')) fs.writeFileSync(path.join(out, '01-colour-border.rgb48'), Buffer.from(img.data.buffer));
  }
  console.log('wrote', list.length, 'scans to', out);
})();
