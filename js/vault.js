// PhotoVault: the home photo backup (D:\photovault), reached over Tailscale. Open negatives from it and
// save the positives back into it. Its server allows this site's origin (CORS).
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const app = () => globalThis.__app;
  const DEFAULT_URL = 'https://your-pc.your-tailnet.ts.net/photos/';
  let base = localStorage.getItem('vaultUrl') || DEFAULT_URL;
  let state = null, items = [], person = localStorage.getItem('vaultPerson') || '', filter = '';
  const sel = new Set();

  const url = (p) => new URL(p, base.endsWith('/') ? base : base + '/').href;
  async function api(p, opts) {
    const r = await fetch(url('api/' + p), opts);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.message || body.error || 'HTTP ' + r.status);
    return body;
  }
  const offlineText = (err) => /Failed to fetch|NetworkError|Load failed/i.test(err.message)
    ? 'Can’t reach PhotoVault. Is Tailscale on, and the PC awake?' : err.message;

  async function loadState() {
    try {
      state = await api('state');
      const people = (state.settings && state.settings.people) || [];
      if (!people.some((p) => p.name === person)) person = people[0] ? people[0].name : '';
      $('vaultPerson').innerHTML = '';
      for (const p of people) { const o = document.createElement('option'); o.value = o.textContent = p.name; $('vaultPerson').appendChild(o); }
      $('vaultPerson').value = person;
      $('vaultState').textContent = state.online ? 'Connected. Saves go into the chosen person’s photos.' : 'PhotoVault is up but its drives are not connected.';
      return true;
    } catch (err) {
      state = null;
      $('vaultState').textContent = offlineText(err);
      return false;
    }
  }
  $('vaultPerson').onchange = () => { person = $('vaultPerson').value; localStorage.setItem('vaultPerson', person); };

  // ---------- picker ----------
  async function openPicker() {
    $('vault').hidden = false;
    $('vaultUrl').value = base;
    sel.clear(); syncPick();
    $('vaultGrid').innerHTML = '';
    $('vaultMsg').textContent = 'Connecting…';
    if (!(await loadState())) { $('vaultMsg').textContent = $('vaultState').textContent; $('vaultGrid').innerHTML = ''; return; }
    try {
      items = (await api('items')).items.filter((i) => i.type === 'photo');
    } catch (err) { $('vaultMsg').textContent = offlineText(err); return; }
    const chips = $('vaultPeople'); chips.innerHTML = '';
    for (const name of ['', ...state.settings.people.map((p) => p.name)]) {
      const b = document.createElement('button'); b.textContent = name || 'Everyone';
      b.classList.toggle('active', name === filter);
      b.onclick = () => { filter = name; for (const c of chips.children) c.classList.toggle('active', c === b); grid(); };
      chips.appendChild(b);
    }
    grid();
  }
  function grid() {
    const g = $('vaultGrid'), list = items.filter((i) => !filter || i.person === filter);
    g.innerHTML = '';
    $('vaultMsg').textContent = list.length ? 'Tap pictures to choose them.' : 'No photos here.';
    // lazy thumbnails: a vault can hold thousands
    const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { e.target.style.backgroundImage = `url("${url('api/thumb/' + e.target.dataset.id)}")`; io.unobserve(e.target); } }, { root: g, rootMargin: '400px' });
    for (const it of list) {
      const d = document.createElement('div');
      d.className = 'vthumb'; d.dataset.id = it.id; d.title = it.name;
      d.classList.toggle('sel', sel.has(it.id));
      d.onclick = () => { sel.has(it.id) ? sel.delete(it.id) : sel.add(it.id); d.classList.toggle('sel', sel.has(it.id)); syncPick(); };
      g.appendChild(d); io.observe(d);
    }
  }
  function syncPick() { $('vaultPick').disabled = !sel.size; $('vaultPick').textContent = sel.size ? `Open ${sel.size}` : 'Open'; }
  $('vaultOpen').onclick = openPicker;
  $('vaultClose').onclick = () => { $('vault').hidden = true; };
  $('vaultPick').onclick = async () => {
    const chosen = items.filter((i) => sel.has(i.id)), files = [];
    $('vaultPick').disabled = true;
    try {
      for (let k = 0; k < chosen.length; k++) {
        $('vaultMsg').textContent = `Downloading ${k + 1}/${chosen.length}…`;
        const r = await fetch(url('api/file/' + chosen[k].id));
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const b = await r.blob();
        files.push(new File([b], chosen[k].name, { type: b.type }));
      }
    } catch (err) { $('vaultMsg').textContent = offlineText(err); syncPick(); return; }
    $('vault').hidden = true;
    app().openFiles(files);
  };
  $('vaultUrlSave').onclick = () => {
    base = $('vaultUrl').value.trim() || DEFAULT_URL;
    localStorage.setItem('vaultUrl', base);
    openPicker();
  };

  // ---------- saving positives into the vault ----------
  async function thumbOf(blob) {
    try {
      const bmp = await createImageBitmap(blob), k = 400 / Math.max(bmp.width, bmp.height);
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.8));
    } catch { return null; } // TIFF: the vault makes its own or shows a placeholder
  }
  async function save(frames) {
    const S = app();
    if (!(await loadState())) { alert($('vaultState').textContent); return; }
    if (!person) { alert('Choose whose photos to save into.'); return; }
    const fmt = $('fmt').value;
    let n = 0, dup = 0;
    try {
      for (let k = 0; k < frames.length; k++) {
        const f = frames[k], name = S.fmtName(f, S.extOf(fmt));
        S.status(`Saving to PhotoVault ${k + 1}/${frames.length}…`);
        const blob = await S.renderFull(f, fmt);
        const q = new URLSearchParams({ person, name, size: blob.size, modified: new Date().toISOString() });
        const res = await api('upload?' + q, { method: 'PUT', body: blob });
        if (res.dup) dup++; else n++;
        if (!res.dup && res.item) { const t = await thumbOf(blob); if (t) await fetch(url('api/thumb/' + res.item.id), { method: 'PUT', body: t }).catch(() => {}); }
      }
      S.status(`Saved ${n} to PhotoVault (${person})` + (dup ? `, ${dup} already there` : ''));
    } catch (err) { S.status(''); alert('Saving to PhotoVault failed: ' + offlineText(err)); }
  }
  $('vaultOne').onclick = () => { const S = app(); if (S.cur) save([S.cur]); };
  $('vaultAll').onclick = () => save(app().frames.slice());

  // fill the person list when the Export tab is first opened
  let tried = false;
  document.querySelector('[data-tab=export]').addEventListener('click', () => { if (!tried) { tried = true; loadState(); } });
})();
