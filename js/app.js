(function () {
  'use strict';
  const { Neg, TIFF } = globalThis;
  const $ = (id) => document.getElementById(id);
  const PREVIEW = 2000;
  const DEF = { mode: 'color', linear: false, exposure: 0, contrast: 0, punch: 0.15, black: 0, white: 0, temp: 0, tint: 0, sat: 1 };
  const SLIDERS = [
    ['exposure', 'Exposure', -3, 3, 0.05, (v) => (v > 0 ? '+' : '') + v.toFixed(2) + ' EV'],
    ['contrast', 'Contrast', -1, 1, 0.02, (v) => (v > 0 ? '+' : '') + Math.round(v * 100)],
    ['punch', 'Print curve', 0, 1, 0.01, (v) => Math.round(v * 100)],
    ['black', 'Black point', -0.2, 0.3, 0.005, (v) => (v > 0 ? '+' : '') + Math.round(v * 100)],
    ['white', 'White point', -0.2, 0.3, 0.005, (v) => (v > 0 ? '+' : '') + Math.round(v * 100)],
    ['temp', 'Temperature', -1, 1, 0.01, (v) => (v > 0 ? '+' : '') + Math.round(v * 100)],
    ['tint', 'Tint', -1, 1, 0.01, (v) => (v > 0 ? '+' : '') + Math.round(v * 100)],
    ['sat', 'Saturation', 0, 2, 0.01, (v) => Math.round(v * 100) + '%'],
  ];

  const S = { frames: [], cur: null, tool: null, compare: false, lock: null, nextId: 1 };
  const view = $('view'), overlay = $('overlay'), vctx = view.getContext('2d'), octx = overlay.getContext('2d');

  const status = (t) => { $('status').textContent = t || ''; };
  const fmtName = (f, ext) => f.name.replace(/\.[^.]+$/, '') + '_positive.' + ext;

  // ---------- decoding ----------
  const isTiff = (file) => /\.tiff?$/i.test(file.name) || file.type === 'image/tiff';
  async function decodeFile(file, maxDim) {
    if (isTiff(file)) {
      const img = await TIFF.decode(await file.arrayBuffer());
      return maxDim ? Neg.downscale(img, maxDim) : img;
    }
    const bmp = await createImageBitmap(file);
    let w = bmp.width, h = bmp.height;
    if (maxDim && Math.max(w, h) > maxDim) { const k = maxDim / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingQuality = 'high';
    x.drawImage(bmp, 0, 0, w, h);
    bmp.close && bmp.close();
    const px = x.getImageData(0, 0, w, h).data, data = new Uint16Array(w * h * 3);
    for (let i = 0, j = 0; i < px.length; i += 4, j += 3) { data[j] = px[i] * 257; data[j + 1] = px[i + 1] * 257; data[j + 2] = px[i + 2] * 257; }
    return { w, h, bits: 8, data };
  }

  // ---------- frame helpers ----------
  function getView(f) { if (!f.view) f.view = Neg.transform(f.src, f.rot, f.flip); return f.view; }
  function cropRect(f, img) {
    const W = img.w, H = img.h, c = f.crop;
    if (!c) return { x: 0, y: 0, w: W, h: H };
    const x = Math.max(0, Math.round(c.x * W)), y = Math.max(0, Math.round(c.y * H));
    return { x, y, w: Math.max(1, Math.min(W - x, Math.round(c.w * W))), h: Math.max(1, Math.min(H - y, Math.round(c.h * H))) };
  }
  function analysis(f) {
    if (S.lock && S.lock.mode === f.s.mode && S.lock.linear === f.s.linear) return S.lock;
    const key = [f.rot, f.flip, JSON.stringify(f.crop), f.s.mode, f.s.linear].join('|');
    if (f.an && f.anKey === key) return f.an;
    const v = getView(f), r = cropRect(f, v);
    const ins = f.crop ? 0.02 : 0.06; // stay clear of borders and sprocket holes
    const a = { x: r.x + Math.round(r.w * ins), y: r.y + Math.round(r.h * ins), w: Math.max(1, Math.round(r.w * (1 - 2 * ins))), h: Math.max(1, Math.round(r.h * (1 - 2 * ins))) };
    f.an = Neg.analyze(v, a, f.s.mode, f.s.linear);
    f.anKey = key;
    return f.an;
  }
  function processFrame(f, img, rect) {
    const luts = Neg.buildLUTs(analysis(f), f.s, f.base, f.wb);
    return Neg.processRect(img, rect, luts, f.s.mode, f.s.sat);
  }
  function to8(u16, w, h) {
    const id = new ImageData(w, h), d = id.data;
    for (let i = 0, j = 0; j < u16.length; i += 4, j += 3) { d[i] = u16[j] >> 8; d[i + 1] = u16[j + 1] >> 8; d[i + 2] = u16[j + 2] >> 8; d[i + 3] = 255; }
    return id;
  }
  function rawRect(img, r) {
    const out = new Uint16Array(r.w * r.h * 3);
    for (let y = 0; y < r.h; y++) out.set(img.data.subarray(((r.y + y) * img.w + r.x) * 3, ((r.y + y) * img.w + r.x + r.w) * 3), y * r.w * 3);
    return out;
  }

  // ---------- rendering ----------
  let pending = false;
  function render() { if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; draw(); }); } }
  function shownRect(f) { const v = getView(f); return S.tool === 'crop' || S.tool === 'base' ? { x: 0, y: 0, w: v.w, h: v.h } : cropRect(f, v); }

  function draw() {
    const f = S.cur;
    if (!f) return;
    const v = getView(f), r = shownRect(f);
    if (view.width !== r.w || view.height !== r.h) { view.width = overlay.width = r.w; view.height = overlay.height = r.h; fit(); }
    const out = S.compare ? rawRect(v, r) : processFrame(f, v, r);
    const id = to8(out, r.w, r.h);
    vctx.putImageData(id, 0, 0);
    drawHist(id);
    drawOverlay();
    updateThumb(f, S.tool === 'crop' || S.tool === 'base' || S.compare ? null : view);
    $('baseInfo').textContent = f.base ? 'picked' : 'auto';
    $('wbInfo').textContent = f.wb.some((x) => x) ? 'picked' : 'auto';
  }

  function fit() {
    const wrap = $('canvasWrap'), pad = 24;
    const k = Math.min((wrap.clientWidth - pad) / view.width, (wrap.clientHeight - pad) / view.height);
    const w = Math.max(1, view.width * k) + 'px', h = Math.max(1, view.height * k) + 'px';
    view.style.width = overlay.style.width = w; view.style.height = overlay.style.height = h;
  }
  new ResizeObserver(fit).observe($('canvasWrap'));

  function drawHist(id) {
    const c = $('hist'), x = c.getContext('2d'), d = id.data;
    const h = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    const step = Math.max(1, Math.floor(d.length / 4 / 200000)) * 4;
    for (let i = 0; i < d.length; i += step) { h[0][d[i]]++; h[1][d[i + 1]]++; h[2][d[i + 2]]++; }
    let max = 1;
    for (const a of h) for (let i = 1; i < 255; i++) max = Math.max(max, Math.sqrt(a[i]));
    x.clearRect(0, 0, 256, 80);
    x.globalCompositeOperation = 'lighter';
    ['#c33', '#3a3', '#36d'].forEach((col, c2) => {
      x.fillStyle = col; x.beginPath(); x.moveTo(0, 80);
      for (let i = 0; i < 256; i++) x.lineTo(i, 80 - Math.min(80, (Math.sqrt(h[c2][i]) / max) * 76));
      x.lineTo(255, 80); x.fill();
    });
    x.globalCompositeOperation = 'source-over';
  }

  function drawOverlay() {
    const f = S.cur;
    octx.clearRect(0, 0, overlay.width, overlay.height);
    if (!f) return;
    const v = getView(f);
    if (S.tool === 'crop') {
      const r = drag ? dragRect() : cropRect(f, v);
      octx.fillStyle = 'rgba(0,0,0,0.55)';
      octx.fillRect(0, 0, overlay.width, overlay.height);
      octx.clearRect(r.x, r.y, r.w, r.h);
      octx.strokeStyle = '#fff'; octx.lineWidth = Math.max(1, overlay.width / 700);
      octx.strokeRect(r.x, r.y, r.w, r.h);
    }
    if (S.tool === 'base' && f.base && f.basePt) {
      octx.strokeStyle = '#fff'; octx.lineWidth = Math.max(1, overlay.width / 500);
      octx.beginPath(); octx.arc(f.basePt[0], f.basePt[1], overlay.width / 80, 0, 7); octx.stroke();
    }
  }

  // ---------- thumbnails ----------
  function updateThumb(f, src) {
    if (!f.thumb) return;
    const c = f.thumb.querySelector('canvas');
    if (!src) {
      const v = getView(f), r = cropRect(f, v);
      const small = Neg.downscale({ w: r.w, h: r.h, data: rawRect(v, r) }, 240);
      const tmp = document.createElement('canvas'); tmp.width = small.w; tmp.height = small.h;
      // same analysis as the main view, so the thumbnail matches it
      const luts = Neg.buildLUTs(analysis(f), f.s, f.base, f.wb);
      tmp.getContext('2d').putImageData(to8(Neg.processRect(small, { x: 0, y: 0, w: small.w, h: small.h }, luts, f.s.mode, f.s.sat), small.w, small.h), 0, 0);
      src = tmp;
    }
    const k = 240 / Math.max(src.width, src.height);
    c.width = Math.round(src.width * k); c.height = Math.round(src.height * k);
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
    x.drawImage(src, 0, 0, c.width, c.height);
  }

  function addThumb(f) {
    const d = document.createElement('div');
    d.className = 'thumb';
    d.innerHTML = '<canvas></canvas><div class="name"></div><button class="x" title="Remove">×</button>';
    d.querySelector('.name').textContent = f.name;
    d.onclick = () => select(f);
    d.querySelector('.x').onclick = (e) => { e.stopPropagation(); removeFrame(f); };
    $('strip').appendChild(d);
    f.thumb = d;
    updateThumb(f, null);
  }

  function removeFrame(f) {
    const i = S.frames.indexOf(f);
    S.frames.splice(i, 1);
    f.thumb.remove();
    if (S.lock && S.lock.frame === f) { S.lock = null; $('lock').checked = false; }
    if (S.cur === f) select(S.frames[Math.min(i, S.frames.length - 1)] || null);
    refreshButtons();
  }

  // ---------- selection & controls ----------
  function select(f) {
    S.cur = f;
    for (const g of S.frames) g.thumb.classList.toggle('sel', g === f);
    setTool(null);
    syncControls();
    if (f) { f.thumb.scrollIntoView({ block: 'nearest', inline: 'nearest' }); render(); }
    else { vctx.clearRect(0, 0, view.width, view.height); octx.clearRect(0, 0, view.width, view.height); }
  }

  function buildSliders() {
    const box = $('sliders');
    for (const [key, label, min, max, step, fmt] of SLIDERS) {
      const d = document.createElement('div');
      d.className = 'slider';
      d.innerHTML = `<div class="lab"><span>${label}</span><b></b></div><input type="range" min="${min}" max="${max}" step="${step}">`;
      const inp = d.querySelector('input'), out = d.querySelector('b');
      inp.oninput = () => { if (!S.cur) return; S.cur.s[key] = +inp.value; out.textContent = fmt(+inp.value); render(); };
      inp.ondblclick = () => { inp.value = DEF[key]; inp.oninput(); };
      d.querySelector('.lab').ondblclick = inp.ondblclick;
      d.sync = (s) => { inp.value = s[key]; out.textContent = fmt(s[key]); };
      d.dataset.key = key;
      box.appendChild(d);
    }
  }

  function syncControls() {
    const s = S.cur ? S.cur.s : DEF;
    for (const d of $('sliders').children) {
      d.sync(s);
      const colorOnly = ['temp', 'tint', 'sat'].includes(d.dataset.key);
      d.style.display = s.mode === 'bw' && colorOnly ? 'none' : '';
    }
    for (const b of $('mode').children) b.classList.toggle('active', b.dataset.mode === s.mode);
    $('linear').checked = s.linear;
    $('lock').checked = !!S.lock;
  }

  function setTool(t) {
    S.tool = S.tool === t ? null : t;
    for (const b of document.querySelectorAll('[data-tool]')) b.classList.toggle('active', b.dataset.tool === S.tool);
    const hints = {
      crop: 'Drag a box around the picture. Double-click to clear. Click Crop again when done.',
      base: 'Click the clear (unexposed) film border, e.g. between frames.',
      neutral: 'Click something that should be neutral grey or white.',
    };
    $('hint').textContent = hints[S.tool] || '';
    $('hint').style.display = S.tool ? 'block' : 'none';
    overlay.style.cursor = S.tool ? 'crosshair' : 'default';
    render();
  }

  // ---------- pointer interaction ----------
  let drag = null;
  function toImg(e) {
    const b = overlay.getBoundingClientRect(), r = shownRect(S.cur);
    return [r.x + ((e.clientX - b.left) / b.width) * r.w, r.y + ((e.clientY - b.top) / b.height) * r.h];
  }
  function dragRect() {
    const [x0, y0] = drag.a, [x1, y1] = drag.b, v = getView(S.cur);
    const x = Math.max(0, Math.min(x0, x1)), y = Math.max(0, Math.min(y0, y1));
    return { x: Math.round(x), y: Math.round(y), w: Math.round(Math.min(v.w, Math.max(x0, x1)) - x), h: Math.round(Math.min(v.h, Math.max(y0, y1)) - y) };
  }
  function sample(img, x, y, rad) {
    const s = [0, 0, 0]; let n = 0;
    for (let j = -rad; j <= rad; j++) for (let i = -rad; i <= rad; i++) {
      const xx = Math.round(x) + i, yy = Math.round(y) + j;
      if (xx < 0 || yy < 0 || xx >= img.w || yy >= img.h) continue;
      const p = (yy * img.w + xx) * 3; s[0] += img.data[p]; s[1] += img.data[p + 1]; s[2] += img.data[p + 2]; n++;
    }
    return s.map((v) => Math.round(v / Math.max(1, n)));
  }

  overlay.addEventListener('pointerdown', (e) => {
    const f = S.cur;
    if (!f || !S.tool) return;
    const p = toImg(e), v = getView(f);
    if (S.tool === 'crop') { drag = { a: p, b: p }; overlay.setPointerCapture(e.pointerId); return; }
    if (S.tool === 'base') {
      f.base = sample(v, p[0], p[1], Math.max(2, Math.round(v.w / 300)));
      f.basePt = p;
      status('Film base set');
      setTool(null);
    } else if (S.tool === 'neutral') {
      f.wb = Neg.neutralWB(analysis(f), f.s, f.base, sample(v, p[0], p[1], Math.max(1, Math.round(v.w / 400))));
      f.s.temp = 0; f.s.tint = 0; syncControls();
      status('Grey balance set');
      setTool(null);
    }
  });
  overlay.addEventListener('pointermove', (e) => { if (drag) { drag.b = toImg(e); drawOverlay(); } });
  overlay.addEventListener('pointerup', () => {
    if (!drag) return;
    const r = dragRect(), v = getView(S.cur);
    drag = null;
    if (r.w > 10 && r.h > 10) S.cur.crop = { x: r.x / v.w, y: r.y / v.h, w: r.w / v.w, h: r.h / v.h };
    render();
  });
  overlay.addEventListener('dblclick', () => { if (S.tool === 'crop' && S.cur) { S.cur.crop = null; render(); } });

  // ---------- loading ----------
  async function openFiles(list) {
    const files = [...list].filter((f) => /^image\//.test(f.type) || /\.(tiff?|jpe?g|png|webp)$/i.test(f.name));
    if (!files.length) return;
    let i = 0;
    for (const file of files) {
      status(`Loading ${++i}/${files.length}: ${file.name}`);
      try {
        const src = await decodeFile(file, PREVIEW);
        const f = { id: S.nextId++, file, name: file.name, src, rot: 0, flip: false, view: null, crop: null,
          s: Object.assign({}, S.cur ? S.cur.s : DEF), base: S.cur ? S.cur.base : null, wb: [0, 0, 0], an: null };
        S.frames.push(f);
        document.body.classList.add('has-frames');
        addThumb(f);
        if (!S.cur) select(f);
      } catch (err) {
        console.error(err);
        alert(`Could not open ${file.name}: ${err.message}`);
      }
    }
    status(`${S.frames.length} frame${S.frames.length === 1 ? '' : 's'}`);
    refreshButtons();
  }

  function refreshButtons() {
    $('exportOne').disabled = !S.cur;
    $('exportAll').disabled = S.frames.length < 1;
    if (!S.frames.length) document.body.classList.remove('has-frames');
  }

  // ---------- export ----------
  async function renderFull(f, fmt) {
    const full = Neg.transform(await decodeFile(f.file, 0), f.rot, f.flip);
    const r = cropRect(f, full);
    const out = processFrame(f, full, r);
    if (fmt === 'tiff') return TIFF.encode16(r.w, r.h, out);
    const id = to8(out, r.w, r.h);
    const type = fmt === 'png' ? 'image/png' : 'image/jpeg';
    if (typeof OffscreenCanvas !== 'undefined') {
      const c = new OffscreenCanvas(r.w, r.h); c.getContext('2d').putImageData(id, 0, 0);
      return c.convertToBlob({ type, quality: 0.95 });
    }
    const c = document.createElement('canvas'); c.width = r.w; c.height = r.h; c.getContext('2d').putImageData(id, 0, 0);
    return new Promise((res) => c.toBlob(res, type, 0.95));
  }
  const extOf = (fmt) => (fmt === 'tiff' ? 'tif' : fmt === 'png' ? 'png' : 'jpg');
  function download(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }

  $('exportOne').onclick = async () => {
    const f = S.cur, fmt = $('fmt').value;
    if (!f) return;
    status('Exporting full resolution…');
    try { download(await renderFull(f, fmt), fmtName(f, extOf(fmt))); status('Exported ' + fmtName(f, extOf(fmt))); }
    catch (err) { console.error(err); status(''); alert('Export failed: ' + err.message); }
  };

  $('exportAll').onclick = async () => {
    const fmt = $('fmt').value, frames = S.frames.slice();
    let dir = null;
    if (window.showDirectoryPicker) {
      try { dir = await window.showDirectoryPicker({ mode: 'readwrite' }); }
      catch (err) { if (err.name === 'AbortError') return; dir = null; }
    }
    const zipped = [];
    try {
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i], name = fmtName(f, extOf(fmt));
        status(`Exporting ${i + 1}/${frames.length}…`);
        const blob = await renderFull(f, fmt);
        if (dir) { const h = await dir.getFileHandle(name, { create: true }); const w = await h.createWritable(); await w.write(blob); await w.close(); }
        else zipped.push({ name, blob });
      }
      if (!dir) { status('Making zip…'); download(await globalThis.makeZip(zipped), 'positives.zip'); }
      status(`Exported ${frames.length} frame${frames.length === 1 ? '' : 's'}`);
    } catch (err) { console.error(err); status(''); alert('Export failed: ' + err.message); }
  };

  // ---------- wiring ----------
  buildSliders();
  syncControls();
  $('fileInput').onchange = (e) => { openFiles(e.target.files); e.target.value = ''; };
  for (const b of $('mode').children) b.onclick = () => { if (S.cur) { S.cur.s.mode = b.dataset.mode; syncControls(); render(); } };
  $('linear').onchange = () => { if (S.cur) { S.cur.s.linear = $('linear').checked; render(); } };
  $('baseClear').onclick = () => { if (S.cur) { S.cur.base = null; render(); } };
  $('wbClear').onclick = () => { if (S.cur) { S.cur.wb = [0, 0, 0]; render(); } };
  $('reset').onclick = () => { const f = S.cur; if (!f) return; f.s = Object.assign({}, DEF, { mode: f.s.mode, linear: f.s.linear }); f.base = null; f.wb = [0, 0, 0]; syncControls(); render(); };
  $('copyAll').onclick = () => {
    const c = S.cur; if (!c) return;
    for (const f of S.frames) if (f !== c) { f.s = Object.assign({}, c.s); f.base = c.base; f.wb = c.wb.slice(); updateThumb(f, null); }
    status('Settings copied to all frames');
  };
  $('lock').onchange = () => {
    if ($('lock').checked && S.cur) { const a = analysis(S.cur); S.lock = Object.assign({}, a, { frame: S.cur }); }
    else S.lock = null;
    for (const f of S.frames) if (f !== S.cur) updateThumb(f, null);
    render();
  };
  for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => setTool(b.dataset.tool);
  for (const b of document.querySelectorAll('[data-act]')) b.onclick = () => {
    const f = S.cur; if (!f) return;
    if (b.dataset.act === 'flip') f.flip = !f.flip; else f.rot += b.dataset.act === 'rotR' ? 1 : -1;
    f.view = null; f.crop = null; f.basePt = null; render();
  };
  const cmp = $('compare');
  const setCompare = (on) => { if (S.compare !== on) { S.compare = on; cmp.classList.toggle('active', on); render(); } };
  cmp.addEventListener('pointerdown', () => setCompare(true));
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) cmp.addEventListener(ev, () => setCompare(false));

  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' && e.target.type !== 'range' || e.target.tagName === 'SELECT') return;
    const i = S.frames.indexOf(S.cur);
    if (e.key === 'ArrowRight' && e.target.type !== 'range' && i < S.frames.length - 1) select(S.frames[i + 1]);
    else if (e.key === 'ArrowLeft' && e.target.type !== 'range' && i > 0) select(S.frames[i - 1]);
    else if (e.key === '\\') setCompare(true);
    else if (e.key === 'r' || e.key === 'R') document.querySelector('[data-act=rotR]').click();
    else if (e.key === 'c' || e.key === 'C') setTool('crop');
    else if (e.key === 'Escape') setTool(null);
  });
  document.addEventListener('keyup', (e) => { if (e.key === '\\') setCompare(false); });

  let depth = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; document.body.classList.add('dragging'); });
  window.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => { e.preventDefault(); depth = 0; document.body.classList.remove('dragging'); openFiles(e.dataTransfer.files); });

  S.drawNow = draw; S.analysis = analysis; S.renderFull = renderFull;
  globalThis.__app = S; // for debugging and tests in the console
})();
