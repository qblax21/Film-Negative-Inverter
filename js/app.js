(function () {
  'use strict';
  const { Neg, TIFF } = globalThis;
  const $ = (id) => document.getElementById(id);
  const PREVIEW = 2000;
  // Sliders are adjustments on top of the automatic result (0 = fully automatic).
  const DEF = { exposure: 0, contrast: 0, punch: 0.15, black: 0, white: 0, temp: 0, tint: 0, sat: 1 };
  const SLIDERS = [
    ['exposure', 'Exposure', -3, 3, 0.05, (v) => (v > 0 ? '+' : '') + v.toFixed(2) + ' EV', 'Light'],
    ['contrast', 'Contrast', -1, 1, 0.02, (v) => (v > 0 ? '+' : '') + Math.round(v * 100), 'Light'],
    ['punch', 'Print curve', 0, 1, 0.01, (v) => Math.round(v * 100), 'Light'],
    ['black', 'Blacks', -0.2, 0.3, 0.005, (v) => (v > 0 ? '+' : '') + Math.round(v * 100), 'Light'],
    ['white', 'Whites', -0.2, 0.3, 0.005, (v) => (v > 0 ? '+' : '') + Math.round(v * 100), 'Light'],
    ['temp', 'Temperature', -1, 1, 0.01, (v) => (v > 0 ? '+' : '') + Math.round(v * 100), 'Color'],
    ['tint', 'Tint', -1, 1, 0.01, (v) => (v > 0 ? '+' : '') + Math.round(v * 100), 'Color'],
    ['sat', 'Saturation', 0, 2, 0.01, (v) => Math.round(v * 100) + '%', 'Color'],
  ];
  const MODE_NAME = { color: 'colour negative', bw: 'B&W negative', slide: 'slide' };

  // S.roll: film base and dye contrasts shared by every frame of the same film type
  const S = { frames: [], cur: null, tool: null, tab: null, sheet: false, aspect: null, compare: false, linear: false, rollOn: true, roll: {}, nextId: 1 };
  const view = $('view'), overlay = $('overlay'), vctx = view.getContext('2d'), octx = overlay.getContext('2d');

  const status = (t) => { $('status').textContent = t || ''; };
  const fmtName = (f, ext) => f.name.replace(/\.[^.]+$/, '') + '_positive.' + ext;
  const tick = () => new Promise((r) => setTimeout(r, 0));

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

  // ---------- the automatic result for a frame ----------
  function getView(f) { if (!f.view) f.view = Neg.transform(f.src, f.rot, f.flip); return f.view; }
  function auto(f) {
    const roll = S.rollOn ? S.roll : null;
    const key = JSON.stringify([f.rot, f.flip, f.crop, f.mode, S.linear, f.base, roll, !f.wbPick]);
    if (f.A && f.Akey === key) return f.A;
    // a frame found on a strip: its place in the (rotated) photo
    // a frame found on a strip: its picture is already cut out of the photo (f.strip.region)
    const strip = f.strip && { base: f.strip.base, mode: f.strip.mode, crop: null };
    f.A = Neg.autoFrame(getView(f), { linear: S.linear, s: f.s, mode: f.mode, crop: f.crop, base: f.base, roll, autoWB: !f.wbPick, strip });
    f.Akey = key;
    return f.A;
  }
  const cropOf = (f) => f.crop || auto(f).crop;
  function cropRect(f, img) { return Neg.rectOf(img, cropOf(f), 0); }

  // The picture the crop tool works on. A frame cut from a photo of strips is cropped on the whole
  // photo, so its box can be moved or widened past what was found; letting go cuts it again from
  // the full-resolution photo.
  function cropImg(f) { if (!f.strip) return getView(f); if (!f.wv) f.wv = Neg.transform(f.whole, f.rot, f.flip); return f.wv; }
  function cropNow(f) { const img = cropImg(f); return Neg.rectOf(img, f.strip ? mapRect(f.strip.region, (u, v) => mapPt(f, u, v)) : cropOf(f), 0); }
  function setCrop(f, n) { // n: normalised in cropImg(f); null = automatic
    if (!f.strip) { f.crop = n; render(); return; }
    recut(f, n && mapRect(n, (x, y) => unmapPt(f, x, y)));
  }
  const r4 = (r) => ((r % 4) + 4) % 4;
  function mapPt(f, u, v) { const fu = f.flip ? 1 - u : u, r = r4(f.rot); return r === 0 ? [fu, v] : r === 1 ? [1 - v, fu] : r === 2 ? [1 - fu, 1 - v] : [v, 1 - fu]; }
  function unmapPt(f, X, Y) {
    const r = r4(f.rot);
    const [fu, v] = r === 0 ? [X, Y] : r === 1 ? [Y, 1 - X] : r === 2 ? [1 - X, 1 - Y] : [1 - Y, X];
    return [f.flip ? 1 - fu : fu, v];
  }
  function mapRect(n, fn) {
    const a = fn(n.x, n.y), b = fn(n.x + n.w, n.y + n.h);
    return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
  }
  let fullCache = null; // the last full-resolution photo decoded, for re-cutting its frames
  async function recut(f, region) {
    f.strip.region = region || Object.assign({}, f.strip.auto);
    const job = (f.cutJob = {});
    status('Cutting the frame from the full photo…');
    render();
    if (!fullCache || fullCache.file !== f.file) fullCache = { file: f.file, img: await decodeFile(f.file, 0) };
    if (f.cutJob !== job) return;
    f.src = Neg.downscale(cut(fullCache.img, f.strip.region), PREVIEW);
    f.view = null; f.A = null; f.crop = null;
    status('');
    updateThumb(f, null);
    render();
  }
  const stripCropped = (f) => f.strip && JSON.stringify(f.strip.region) !== JSON.stringify(f.strip.auto);
  function effective(f) {
    const A = auto(f);
    const s = Object.assign({}, f.s, { mode: A.mode, linear: S.linear, exposure: f.s.exposure + A.ev });
    return { A, s, wb: f.wbPick || A.wb };
  }
  function processFrame(f, img, rect) {
    const { A, s, wb } = effective(f);
    return Neg.processRect(img, rect, Neg.buildLUTs(A.an, s, A.base, wb), A.mode, s.sat);
  }

  // Share the film base and dye contrasts across the roll (per film type). A base picked by
  // hand on any frame wins over detected ones.
  function updateRoll() {
    const by = {};
    for (const f of S.frames) {
      const A = auto(f), g = by[A.mode] || (by[A.mode] = { picked: [], bases: [], slopes: [] });
      if (f.base) g.picked.push(f.base);
      else if (A.detectedBase) g.bases.push(A.detectedBase);
      if (A.slopeMethod === 'texture') g.slopes.push(A.ownSlope);
    }
    const roll = {};
    for (const [mode, g] of Object.entries(by)) {
      const bases = g.picked.length ? g.picked : g.bases;
      roll[mode] = {
        base: bases.length ? Neg.median3(bases).map(Math.round) : null,
        slope: mode !== 'bw' && g.slopes.length >= 2 ? Neg.median3(g.slopes).map((v) => +v.toFixed(4)) : null,
      };
    }
    const changed = JSON.stringify(roll) !== JSON.stringify(S.roll);
    S.roll = roll;
    return changed;
  }
  async function refreshAll() {
    if (S.rollOn && updateRoll()) {
      for (const f of S.frames) { updateThumb(f, null); await tick(); }
    }
    render();
  }

  function to8(u16, w, h) {
    const id = new ImageData(w, h), d = id.data;
    for (let i = 0, j = 0; j < u16.length; i += 4, j += 3) { d[i] = u16[j] >> 8; d[i + 1] = u16[j + 1] >> 8; d[i + 2] = u16[j + 2] >> 8; d[i + 3] = 255; }
    return id;
  }
  // the part of an image inside a normalised rect
  function cut(img, n) {
    const r = Neg.rectOf(img, n, 0);
    return { w: r.w, h: r.h, bits: img.bits, data: rawRect(img, r) };
  }
  function rawRect(img, r) {
    const out = new Uint16Array(r.w * r.h * 3);
    for (let y = 0; y < r.h; y++) out.set(img.data.subarray(((r.y + y) * img.w + r.x) * 3, ((r.y + y) * img.w + r.x + r.w) * 3), y * r.w * 3);
    return out;
  }

  // ---------- rendering ----------
  let pending = false;
  function render() { if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; draw(); }); } }
  function shownRect(f) { const v = S.tool === 'crop' ? cropImg(f) : getView(f); return S.tool === 'crop' || S.tool === 'base' ? { x: 0, y: 0, w: v.w, h: v.h } : cropRect(f, v); }

  function draw() {
    const f = S.cur;
    if (!f) return;
    const v = S.tool === 'crop' ? cropImg(f) : getView(f), r = shownRect(f);
    if (view.width !== r.w || view.height !== r.h) { view.width = overlay.width = r.w; view.height = overlay.height = r.h; fit(); }
    const out = S.compare ? rawRect(v, r) : processFrame(f, v, r);
    const id = to8(out, r.w, r.h);
    vctx.putImageData(id, 0, 0);
    drawHist(id);
    drawOverlay();
    updateThumb(f, S.tool === 'crop' || S.tool === 'base' || S.compare ? null : view);
    syncInfo();
  }

  function syncInfo() {
    const f = S.cur;
    if (!f) return;
    const A = auto(f), roll = S.rollOn && S.roll[A.mode];
    for (const b of $('mode').children) b.classList.toggle('active', b.dataset.mode === A.mode);
    $('modeInfo').textContent = MODE_NAME[A.mode] + (f.mode ? ' (set by you)' : '');
    $('modeAuto').style.display = f.mode ? '' : 'none';
    $('cropInfo').textContent = f.crop || stripCropped(f) ? 'set by you' : f.strip ? `frame ${f.strip.n} of ${f.strip.of} on the strips` : A.autoCrop ? 'frame found' : 'whole scan';
    $('cropAuto').style.display = f.crop || stripCropped(f) ? '' : 'none';
    let base = 'not needed';
    if (A.mode !== 'slide') {
      if (f.base) base = 'picked by you';
      else if (roll && roll.base && A.base) base = A.detectedBase ? 'found (roll)' : 'from other frames';
      else if (A.base) base = f.strip ? 'found on the strip' : 'found in border';
      else base = 'no border: from picture';
    }
    $('baseInfo').textContent = base;
    $('baseAuto').style.display = f.base ? '' : 'none';
    $('wbInfo').textContent = $('wbInfo2').textContent = A.mode === 'bw' ? 'not needed' : f.wbPick ? 'picked by you' : A.wbOK ? 'automatic' : 'film balance';
    $('wbAuto').style.display = f.wbPick ? '' : 'none';
    $('expInfo').textContent = (A.ev > 0.01 ? '+' + A.ev.toFixed(1) + ' EV' : '0 EV') + ' auto';
    document.body.classList.toggle('bw', A.mode === 'bw');
    const i = S.frames.indexOf(f);
    $('frameName').textContent = f.name;
    $('counter').textContent = S.frames.length > 1 ? `${i + 1} / ${S.frames.length}` : '';
  }

  function fit() {
    const wrap = $('canvasWrap'), pad = wide() ? 24 : 8;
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

  // image pixels per screen pixel on the overlay
  const pxScale = () => overlay.width / Math.max(1, overlay.getBoundingClientRect().width);
  function drawOverlay() {
    const f = S.cur;
    octx.clearRect(0, 0, overlay.width, overlay.height);
    if (!f) return;
    const k = pxScale();
    if (S.tool === 'crop') {
      const r = drag && drag.rect ? drag.rect : cropNow(f);
      octx.fillStyle = 'rgba(0,0,0,0.6)';
      octx.fillRect(0, 0, overlay.width, overlay.height);
      octx.clearRect(r.x, r.y, r.w, r.h);
      // thirds
      octx.strokeStyle = 'rgba(255,255,255,0.35)'; octx.lineWidth = k;
      octx.beginPath();
      for (const t of [1 / 3, 2 / 3]) {
        octx.moveTo(r.x + r.w * t, r.y); octx.lineTo(r.x + r.w * t, r.y + r.h);
        octx.moveTo(r.x, r.y + r.h * t); octx.lineTo(r.x + r.w, r.y + r.h * t);
      }
      octx.stroke();
      octx.strokeStyle = '#fff'; octx.lineWidth = 1.5 * k;
      octx.strokeRect(r.x, r.y, r.w, r.h);
      // corner and edge handles
      const L = Math.min(22 * k, r.w / 3, r.h / 3), t = 4 * k;
      octx.fillStyle = '#fff';
      for (const [cx, cy, sx, sy] of [[r.x, r.y, 1, 1], [r.x + r.w, r.y, -1, 1], [r.x, r.y + r.h, 1, -1], [r.x + r.w, r.y + r.h, -1, -1]]) {
        octx.fillRect(sx > 0 ? cx - t / 2 : cx - L, sy > 0 ? cy - t / 2 : cy - t / 2, L + t / 2, t);
        octx.fillRect(cx - t / 2, sy > 0 ? cy - t / 2 : cy - L, t, L + t / 2);
      }
      for (const [cx, cy, hz] of [[r.x + r.w / 2, r.y, 1], [r.x + r.w / 2, r.y + r.h, 1], [r.x, r.y + r.h / 2, 0], [r.x + r.w, r.y + r.h / 2, 0]]) {
        if (hz) octx.fillRect(cx - L / 2, cy - t / 2, L, t); else octx.fillRect(cx - t / 2, cy - L / 2, t, L);
      }
    }
    if (S.tool === 'base' && f.base && f.basePt) {
      octx.strokeStyle = '#fff'; octx.lineWidth = 2 * k;
      octx.beginPath(); octx.arc(f.basePt[0], f.basePt[1], 12 * k, 0, 7); octx.stroke();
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
      const { A, s, wb } = effective(f); // same numbers as the main view
      tmp.getContext('2d').putImageData(to8(Neg.processRect(small, { x: 0, y: 0, w: small.w, h: small.h }, Neg.buildLUTs(A.an, s, A.base, wb), A.mode, s.sat), small.w, small.h), 0, 0);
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
    if (S.cur === f) select(S.frames[Math.min(i, S.frames.length - 1)] || null);
    refreshButtons();
    refreshAll();
  }

  // ---------- selection & controls ----------
  function select(f) {
    S.cur = f;
    for (const g of S.frames) g.thumb.classList.toggle('sel', g === f);
    setTool(null);
    syncSliders();
    if (f) { f.thumb.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }); render(); }
    else { vctx.clearRect(0, 0, view.width, view.height); octx.clearRect(0, 0, view.width, view.height); $('frameName').textContent = 'Film Negative Inverter'; $('counter').textContent = ''; }
    refreshButtons();
  }
  function step(d) {
    const i = S.frames.indexOf(S.cur) + d;
    if (i >= 0 && i < S.frames.length) { select(S.frames[i]); return true; }
    return false;
  }

  function buildSliders() {
    for (const [key, label, min, max, stepv, fmt, group] of SLIDERS) {
      const d = document.createElement('div');
      d.className = 'slider';
      d.innerHTML = `<div class="lab"><span>${label}</span><b></b></div><input type="range" min="${min}" max="${max}" step="${stepv}">`;
      const inp = d.querySelector('input'), out = d.querySelector('b');
      inp.oninput = () => { if (!S.cur) return; S.cur.s[key] = +inp.value; out.textContent = fmt(+inp.value); render(); };
      const reset = () => { inp.value = DEF[key]; inp.oninput(); };
      inp.ondblclick = reset;
      d.querySelector('.lab').ondblclick = reset;
      // double-tap on phones (dblclick does not fire on range inputs in iOS Safari)
      let last = 0;
      d.addEventListener('touchend', () => { const t = Date.now(); if (t - last < 300) reset(); last = t; });
      d.sync = (s) => { inp.value = s[key]; out.textContent = fmt(s[key]); };
      d.dataset.key = key;
      $('sliders' + group).appendChild(d);
    }
  }
  const sliderEls = () => document.querySelectorAll('.slider');
  function syncSliders() {
    const s = S.cur ? S.cur.s : DEF;
    for (const d of sliderEls()) d.sync(s);
    $('linear').checked = S.linear;
    $('roll').checked = S.rollOn;
  }

  // ---------- tabs, the tool sheet and tools ----------
  const wideMQ = matchMedia('(min-width: 900px)');
  const wide = () => wideMQ.matches;
  const TAB_TITLE = { auto: 'Auto', crop: 'Crop & rotate', light: 'Light', color: 'Colour', film: 'Film', export: 'Export' };
  const cropMode = () => S.tab === 'crop' && (S.sheet || wide());
  function setTab(t) {
    if (!wide() && t === S.tab && S.sheet) S.sheet = false;
    else { S.tab = t; S.sheet = true; }
    syncTabs();
  }
  function syncTabs() {
    const open = S.sheet || wide();
    document.body.classList.toggle('sheet-open', S.sheet);
    for (const b of $('tabs').children) b.classList.toggle('active', open && b.dataset.tab === S.tab);
    for (const p of document.querySelectorAll('.pane')) p.classList.toggle('on', p.dataset.pane === S.tab);
    $('sheetTitle').textContent = TAB_TITLE[S.tab] || '';
    setTool(null);
  }
  // Draw box: the next drag on the picture draws a box around the right frame, anywhere,
  // even over the current box, and auto crop runs again inside it.
  function setDraw(on) {
    S.drawBox = !!on && cropMode();
    $('cropDraw').classList.toggle('active', S.drawBox);
    $('hint').textContent = 'Drag a box around the frame you want';
    $('hint').style.display = S.drawBox ? 'block' : 'none';
  }
  function setTool(t) {
    if (S.drawBox) setDraw(false);
    S.tool = t && S.tool !== t ? t : cropMode() ? 'crop' : null;
    for (const b of document.querySelectorAll('[data-tool]')) b.classList.toggle('active', b.dataset.tool === S.tool);
    const hints = { base: 'Tap the clear (unexposed) film border, e.g. between frames', neutral: 'Tap something that should be grey or white' };
    $('hint').textContent = hints[S.tool] || '';
    $('hint').style.display = hints[S.tool] ? 'block' : 'none';
    overlay.style.cursor = S.tool === 'base' || S.tool === 'neutral' ? 'crosshair' : 'default';
    render();
  }
  function setAspect(a) {
    S.aspect = a;
    for (const b of $('aspect').children) b.classList.toggle('active', (b.dataset.aspect === 'free' ? null : +b.dataset.aspect) === a);
    const f = S.cur;
    if (!f || !a) return render();
    // fit the current box to the new shape, keeping its middle and orientation
    const v = cropImg(f), r = cropNow(f), q = r.w >= r.h ? a : 1 / a;
    let w = r.w, h = w / q;
    if (h > r.h) { h = r.h; w = h * q; }
    const x = r.x + (r.w - w) / 2, y = r.y + (r.h - h) / 2;
    setCrop(f, { x: x / v.w, y: y / v.h, w: w / v.w, h: h / v.h });
  }

  // ---------- pointer interaction ----------
  let drag = null;
  function toImg(e) {
    const b = overlay.getBoundingClientRect(), r = shownRect(S.cur);
    return [r.x + ((e.clientX - b.left) / b.width) * r.w, r.y + ((e.clientY - b.top) / b.height) * r.h];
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

  // The crop box: drag a corner or an edge to resize it, inside it to move it, outside it to draw a new one.
  function cropDrag(p) {
    const v = cropImg(S.cur), r0 = drag.r0, min = Math.max(16, v.w / 50);
    const dx = p[0] - drag.p0[0], dy = p[1] - drag.p0[1];
    let L = r0.x, T = r0.y, R = r0.x + r0.w, B = r0.y + r0.h;
    if (drag.kind === 'move') {
      const x = Math.max(0, Math.min(v.w - r0.w, L + dx)), y = Math.max(0, Math.min(v.h - r0.h, T + dy));
      return { x, y, w: r0.w, h: r0.h };
    }
    const e = drag.edges;
    if (drag.kind === 'new') { L = Math.min(drag.p0[0], p[0]); R = Math.max(drag.p0[0], p[0]); T = Math.min(drag.p0[1], p[1]); B = Math.max(drag.p0[1], p[1]); e.l = p[0] < drag.p0[0]; e.r = !e.l; e.t = p[1] < drag.p0[1]; e.b = !e.t; }
    else {
      if (e.l) L = Math.min(R - min, L + dx);
      if (e.r) R = Math.max(L + min, R + dx);
      if (e.t) T = Math.min(B - min, T + dy);
      if (e.b) B = Math.max(T + min, B + dy);
    }
    L = Math.max(0, L); T = Math.max(0, T); R = Math.min(v.w, R); B = Math.min(v.h, B);
    if (S.aspect && drag.kind !== 'new') {
      const q = (drag.kind === 'new' ? R - L >= B - T : r0.w >= r0.h) ? S.aspect : 1 / S.aspect;
      let w = R - L, h = B - T;
      const horiz = e.l || e.r, vert = e.t || e.b;
      if (horiz && !vert) h = w / q; else if (vert && !horiz) w = h * q; else if (w / h > q) w = h * q; else h = w / q;
      // keep the side opposite the dragged one still; for a single edge, keep the middle
      const cx = (L + R) / 2, cy = (T + B) / 2;
      let x = e.l && !e.r ? R - w : e.r && !e.l ? L : cx - w / 2;
      let y = e.t && !e.b ? B - h : e.b && !e.t ? T : cy - h / 2;
      // shrink to stay inside the picture
      const kk = Math.min(1, v.w / w, v.h / h); w *= kk; h *= kk;
      x = Math.max(0, Math.min(v.w - w, x)); y = Math.max(0, Math.min(v.h - h, y));
      return { x, y, w, h };
    }
    return { x: L, y: T, w: R - L, h: B - T };
  }
  function cropPointerDown(e) {
    const f = S.cur, r = cropNow(f), p = toImg(e), tol = 26 * pxScale();
    const inY = p[1] > r.y - tol && p[1] < r.y + r.h + tol, inX = p[0] > r.x - tol && p[0] < r.x + r.w + tol;
    const edges = {
      l: inY && Math.abs(p[0] - r.x) < tol, r: inY && Math.abs(p[0] - r.x - r.w) < tol,
      t: inX && Math.abs(p[1] - r.y) < tol, b: inX && Math.abs(p[1] - r.y - r.h) < tol,
    };
    if (edges.l && edges.r) edges[p[0] < r.x + r.w / 2 ? 'r' : 'l'] = false;
    if (edges.t && edges.b) edges[p[1] < r.y + r.h / 2 ? 'b' : 't'] = false;
    const onEdge = edges.l || edges.r || edges.t || edges.b;
    const inside = p[0] > r.x && p[0] < r.x + r.w && p[1] > r.y && p[1] < r.y + r.h;
    drag = { kind: S.drawBox ? 'new' : onEdge ? 'edge' : inside ? 'move' : 'new', edges, p0: p, r0: r, rect: null };
  }

  overlay.addEventListener('pointerdown', (e) => {
    const f = S.cur;
    if (!f || !S.tool) return;
    e.stopPropagation();
    const p = toImg(e), v = getView(f);
    if (S.tool === 'crop') { cropPointerDown(e); overlay.setPointerCapture(e.pointerId); return; }
    if (S.tool === 'base') {
      f.base = sample(v, p[0], p[1], Math.max(2, Math.round(v.w / 300)));
      f.basePt = p;
      status('Film base set for the roll');
      setTool(null);
      refreshAll();
    } else if (S.tool === 'neutral') {
      const { A, s } = effective(f);
      f.wbPick = Neg.neutralWB(A.an, s, A.base, sample(v, p[0], p[1], Math.max(1, Math.round(v.w / 400))));
      f.s.temp = 0; f.s.tint = 0; syncSliders();
      status('Grey balance set');
      setTool(null);
    }
  });
  overlay.addEventListener('pointermove', (e) => {
    if (S.tool === 'crop' && !drag) {
      // show what a drag would do
      const f = S.cur; if (!f) return;
      const r = cropNow(f), p = toImg(e), tol = 26 * pxScale();
      const nl = Math.abs(p[0] - r.x) < tol, nr = Math.abs(p[0] - r.x - r.w) < tol, nt = Math.abs(p[1] - r.y) < tol, nb = Math.abs(p[1] - r.y - r.h) < tol;
      const inside = p[0] > r.x && p[0] < r.x + r.w && p[1] > r.y && p[1] < r.y + r.h;
      overlay.style.cursor = (nl && nt) || (nr && nb) ? 'nwse-resize' : (nr && nt) || (nl && nb) ? 'nesw-resize' : nl || nr ? 'ew-resize' : nt || nb ? 'ns-resize' : inside ? 'move' : 'crosshair';
    }
    if (!drag) return;
    drag.rect = cropDrag(toImg(e));
    drawOverlay();
  });
  const endCrop = () => {
    if (!drag) return;
    const r = drag.rect, v = cropImg(S.cur), drawn = drag.kind === 'new';
    drag = null;
    if (!(r && r.w > 10 && r.h > 10)) { render(); return; }
    const c = { x: r.x / v.w, y: r.y / v.h, w: r.w / v.w, h: r.h / v.h };
    // a box drawn fresh is a hint: auto crop again inside it; resizing or moving is exact
    if (drawn) { setDraw(false); snapInside(S.cur, c); } else setCrop(S.cur, c);
  };
  overlay.addEventListener('pointerup', endCrop);
  overlay.addEventListener('pointercancel', endCrop);
  // Guided auto crop: find the frame inside the box c (normalised, on the crop picture).
  // If no frame is found in it, the box itself becomes the crop.
  function snapInside(f, c) {
    const A = auto(f), img = cropImg(f);
    // look a little outside the box too, so a box drawn just inside the frame still finds its edges
    const m = 0.04, x = Math.max(0, c.x - c.w * m), y = Math.max(0, c.y - c.h * m);
    const box = { x, y, w: Math.min(1, c.x + c.w * (1 + m)) - x, h: Math.min(1, c.y + c.h * (1 + m)) - y };
    const snap = Neg.snapFrame(img, box, A.mode, S.linear, f.base || A.base);
    if (snap) { setCrop(f, snap); status('Auto crop inside your box'); }
    else { setCrop(f, c); status('No frame edges found: kept your box'); }
  }
  const autoCrop = () => { if (S.cur) { setCrop(S.cur, null); if (!S.cur.strip) status('Auto crop'); } };
  overlay.addEventListener('dblclick', () => { if (S.tool === 'crop') autoCrop(); });

  // Swipe left / right on the picture for the next / previous one.
  const slide = $('slide');
  let sw = null;
  const stage = $('stage');
  stage.addEventListener('pointerdown', (e) => {
    if (S.tool || !S.cur || S.frames.length < 2 || e.button > 0) return;
    sw = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId, dx: 0 };
    slide.classList.remove('anim');
  });
  stage.addEventListener('pointermove', (e) => {
    if (!sw || e.pointerId !== sw.id) return;
    let dx = e.clientX - sw.x;
    const i = S.frames.indexOf(S.cur);
    if ((dx > 0 && i === 0) || (dx < 0 && i === S.frames.length - 1)) dx /= 3; // resist at the ends
    sw.dx = dx;
    if (Math.abs(dx) > 6) slide.style.transform = `translateX(${dx}px)`;
  });
  const endSwipe = (e) => {
    if (!sw || e.pointerId !== sw.id) return;
    const dx = sw.dx, dy = e.clientY - sw.y, v = Math.abs(dx) / Math.max(1, performance.now() - sw.t);
    sw = null;
    slide.classList.add('anim');
    const d = dx < 0 ? 1 : -1;
    if ((Math.abs(dx) > 70 || (v > 0.4 && Math.abs(dx) > 25)) && Math.abs(dx) > Math.abs(dy) && S.frames[S.frames.indexOf(S.cur) + d]) {
      const W = stage.clientWidth;
      slide.style.transform = `translateX(${-d * W}px)`; slide.style.opacity = '0';
      setTimeout(() => {
        step(d);
        slide.classList.remove('anim');
        slide.style.transform = `translateX(${d * W * 0.4}px)`;
        requestAnimationFrame(() => requestAnimationFrame(() => { slide.classList.add('anim'); slide.style.transform = ''; slide.style.opacity = ''; }));
      }, 160);
    } else slide.style.transform = '';
  };
  stage.addEventListener('pointerup', endSwipe);
  stage.addEventListener('pointercancel', endSwipe);

  // ---------- loading ----------
  async function openFiles(list) {
    const files = [...list].filter((f) => /^image\//.test(f.type) || /\.(tiff?|jpe?g|png|webp)$/i.test(f.name));
    if (!files.length) return;
    let i = 0;
    for (const file of files) {
      status(`Loading ${++i}/${files.length}: ${file.name}`);
      await tick();
      try {
        const src = await decodeFile(file, PREVIEW);
        // a photo or scan of whole strips: one entry per frame on them
        const found = Neg.findFrames(src, S.linear);
        const parts = found ? found.frames.map((region, k) => ({ region, auto: Object.assign({}, region), base: found.base, mode: found.mode, n: k + 1, of: found.frames.length })) : [null];
        const full = found ? await decodeFile(file, 0) : null; // each frame's preview from full resolution
        if (found) fullCache = { file, img: full };
        for (const strip of parts) {
          const fsrc = strip ? Neg.downscale(cut(full, strip.region), PREVIEW) : src;
          const name = strip && strip.of > 1 ? file.name.replace(/(\.[^.]+)?$/, (e) => `-${strip.n}${e}`) : file.name;
          // mode / crop / base / wbPick: null = automatic
          const f = { id: S.nextId++, file, name, src: fsrc, strip, whole: strip ? src : null, rot: 0, flip: false, view: null,
            mode: null, crop: null, base: null, wbPick: null, s: Object.assign({}, DEF) };
          S.frames.push(f);
          document.body.classList.add('has-frames');
          addThumb(f);
          if (!S.cur) select(f);
        }
      } catch (err) {
        console.error(err);
        alert(`Could not open ${file.name}: ${err.message}`);
      }
    }
    status('Matching the roll…');
    await tick();
    await refreshAll();
    status(`${S.frames.length} frame${S.frames.length === 1 ? '' : 's'}`);
    refreshButtons();
  }

  function refreshButtons() {
    for (const id of ['exportOne', 'vaultOne']) $(id).disabled = !S.cur;
    for (const id of ['exportAll', 'vaultAll']) $(id).disabled = S.frames.length < 1;
    if (!S.frames.length) document.body.classList.remove('has-frames');
  }

  // ---------- export ----------
  async function renderFull(f, fmt) {
    let img = await decodeFile(f.file, 0);
    if (f.strip) img = cut(img, f.strip.region);
    const full = Neg.transform(img, f.rot, f.flip);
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
  // On phones: the share sheet (Save Image puts it in Photos). It needs a fresh tap, so if
  // rendering took too long the button turns into "Share" for a second tap.
  const touch = matchMedia('(pointer: coarse)').matches;
  let ready = null;
  async function share(files) {
    try { await navigator.share({ files }); return true; }
    catch (err) { if (err.name === 'AbortError') return true; if (err.name !== 'NotAllowedError') throw err; return false; }
  }
  const canShare = (file) => touch && navigator.canShare && navigator.canShare({ files: [file] });

  $('exportOne').onclick = async () => {
    const f = S.cur, fmt = $('fmt').value, btn = $('exportOne');
    if (!f) return;
    if (ready && ready.f === f && ready.fmt === fmt) { const r = ready; ready = null; btn.textContent = 'Save this'; await share([r.file]); return; }
    status('Exporting full resolution…');
    try {
      const name = fmtName(f, extOf(fmt)), blob = await renderFull(f, fmt);
      const file = new File([blob], name, { type: blob.type || 'image/tiff' });
      if (canShare(file)) {
        if (!(await share([file]))) { ready = { f, fmt, file }; btn.textContent = 'Share'; status('Ready: tap Share'); return; }
      } else download(blob, name);
      status('Exported ' + name);
    } catch (err) { console.error(err); status(''); alert('Export failed: ' + err.message); }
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
  syncSliders();
  $('fileInput').onchange = (e) => { openFiles(e.target.files); e.target.value = ''; };
  for (const b of $('tabs').children) b.onclick = () => setTab(b.dataset.tab);
  $('sheetClose').onclick = () => { S.sheet = false; syncTabs(); };
  $('shareTop').onclick = () => { if (S.tab !== 'export' || !S.sheet) setTab('export'); };
  wideMQ.addEventListener('change', () => { syncTabs(); fit(); });
  if (wide()) { S.tab = 'auto'; }
  syncTabs();
  for (const b of $('aspect').children) b.onclick = () => setAspect(b.dataset.aspect === 'free' ? null : +b.dataset.aspect);
  setAspect(null);
  $('cropReset').onclick = autoCrop;
  $('cropNone').onclick = () => { if (S.cur) setCrop(S.cur, { x: 0, y: 0, w: 1, h: 1 }); };
  $('cropDraw').onclick = () => setDraw(!S.drawBox);
  for (const b of $('mode').children) b.onclick = () => { if (S.cur) { S.cur.mode = b.dataset.mode; refreshAll(); } };
  $('modeAuto').onclick = () => { if (S.cur) { S.cur.mode = null; refreshAll(); } };
  $('cropAuto').onclick = autoCrop;
  $('baseAuto').onclick = () => { if (S.cur) { S.cur.base = null; S.cur.basePt = null; refreshAll(); } };
  $('wbAuto').onclick = () => { if (S.cur) { S.cur.wbPick = null; render(); } };
  $('linear').onchange = () => {
    S.linear = $('linear').checked;
    for (const f of S.frames) f.A = null;
    S.roll = {};
    refreshAll();
  };
  $('roll').onchange = () => { S.rollOn = $('roll').checked; S.roll = {}; for (const f of S.frames) updateThumb(f, null); refreshAll(); };
  $('reset').onclick = () => {
    const f = S.cur; if (!f) return;
    Object.assign(f, { s: Object.assign({}, DEF), mode: null, crop: null, base: null, basePt: null, wbPick: null });
    if (stripCropped(f)) recut(f, null);
    syncSliders(); refreshAll();
  };
  $('copyAll').onclick = () => {
    const c = S.cur; if (!c) return;
    for (const f of S.frames) if (f !== c) { f.s = Object.assign({}, c.s); f.wbPick = c.wbPick && c.wbPick.slice(); if (c.mode) f.mode = c.mode; }
    status('Adjustments copied to all pictures');
    for (const f of S.frames) updateThumb(f, null);
    refreshAll();
  };
  for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => setTool(b.dataset.tool);
  for (const b of document.querySelectorAll('[data-act]')) b.onclick = () => {
    const f = S.cur; if (!f) return;
    if (b.dataset.act === 'flip') f.flip = !f.flip; else f.rot += b.dataset.act === 'rotR' ? 1 : -1;
    f.view = null; f.wv = null; f.crop = null; f.basePt = null; render();
  };
  const cmp = $('compare');
  const setCompare = (on) => { if (S.compare !== on) { S.compare = on; cmp.classList.toggle('active', on); render(); } };
  cmp.addEventListener('pointerdown', (e) => { e.preventDefault(); setCompare(true); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) cmp.addEventListener(ev, () => setCompare(false));
  cmp.addEventListener('contextmenu', (e) => e.preventDefault());

  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' && e.target.type !== 'range' || e.target.tagName === 'SELECT') return;
    if (e.key === 'ArrowRight' && e.target.type !== 'range') step(1);
    else if (e.key === 'ArrowLeft' && e.target.type !== 'range') step(-1);
    else if (e.key === '\\') setCompare(true);
    else if (e.key === 'r' || e.key === 'R') document.querySelector('[data-act=rotR]').click();
    else if (e.key === 'c' || e.key === 'C') setTab('crop');
    else if (e.key === 'Escape') { if (S.tool && S.tool !== 'crop') setTool(null); else if (S.sheet && !wide()) { S.sheet = false; syncTabs(); } else if (S.tab === 'crop') setTab('auto'); }
  });
  document.addEventListener('keyup', (e) => { if (e.key === '\\') setCompare(false); });

  let depth = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; document.body.classList.add('dragging'); });
  window.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => { e.preventDefault(); depth = 0; document.body.classList.remove('dragging'); openFiles(e.dataTransfer.files); });

  Object.assign(S, { drawNow: draw, auto, renderFull, effective, openFiles, fmtName, extOf, status, setTab, select, step });
  globalThis.__app = S; // for PhotoVault (js/vault.js), debugging and tests in the console
})();
