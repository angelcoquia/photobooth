// Template library + visual slot editor (drag/resize slots and texts, overlay PNG, auto-detect, preview).
import { $, $$, esc, call, toast, modal, confirmBox, field } from './ui.js';
import { compose, loadImage, detectSlots, resolutionWarnings, BUNDLED_FONTS, SYSTEM_FONTS, resolveText } from '../shared/compositor.js';

let ctxRef = null;

// ------------------------------------------------------------------ library

export async function render(root, ctx, opts = {}) {
  ctxRef = ctx;
  if (opts.edit) return openEditor(root, ctx, opts.edit, opts);
  const templates = await call('templates:list');
  const ev = ctx.state.event;
  root.innerHTML = `
    <div class="page-head">
      <h1>Templates</h1>
      <button class="btn primary" id="t-new">+ New template</button>
      <button class="btn" id="t-import">Import PNG / JSON…</button>
      <button class="btn" id="t-guides">Canva sizing guides</button>
      <button class="btn" id="t-reset">Restore starter templates</button>
    </div>
    <p class="muted" style="margin-bottom:14px">Design in Canva at 1800x1200 px (landscape) or 1200x1800 px (portrait), leave the photo areas transparent, export as PNG, then import here. Slots are detected automatically.</p>
    <div class="cards" id="t-cards"></div>`;
  const box = $('#t-cards');
  for (const t of templates) {
    const used = ev && ev.templateIds.includes(t.id);
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `<div class="thumb"><img></div>
      <div class="body"><b>${esc(t.name)}</b><span class="muted small">${t.shots} photo${t.shots === 1 ? '' : 's'} · ${t.width}x${t.height}${t.builtin ? ' · starter' : ''}${used ? ' · <b>used by active event</b>' : ''}</span></div>
      <div class="actions"><button class="btn sm primary" data-a="edit">Edit</button><button class="btn sm" data-a="dup">Duplicate</button><button class="btn sm" data-a="export">Export</button><button class="btn sm danger" data-a="del">Delete</button></div>`;
    compose(t, [], { event: ev, placeholders: true }).then((c) => { card.querySelector('img').src = c.toDataURL('image/jpeg', 0.75); });
    card.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'edit') openEditor(root, ctx, t.id);
      if (a.dataset.a === 'dup') { const d = await call('templates:duplicate', t.id); toast('Duplicated', 'ok'); openEditor(root, ctx, d.id); }
      if (a.dataset.a === 'export') { const out = await call('templates:export', t.id); if (out) toast(`Exported to ${out}`, 'ok'); }
      if (a.dataset.a === 'del') {
        if (!(await confirmBox('Delete template?', `"${t.name}" will be deleted.${used ? ' It is used by the active event.' : ''}`, { danger: true, ok: 'Delete' }))) return;
        await call('templates:delete', t.id);
        if (used) await call('events:update', ev.id, { templateIds: ev.templateIds.filter((x) => x !== t.id) });
        render(root, ctx);
      }
    });
    box.append(card);
  }
  $('#t-new').addEventListener('click', () => newTemplate(root, ctx));
  $('#t-import').addEventListener('click', async () => {
    const list = await call('templates:import');
    if (!list.length) return;
    toast(`Imported ${list.length} template(s)`, 'ok');
    const first = list[0];
    openEditor(root, ctx, first.id, { autodetect: !!first.needsSlotDetection });
  });
  $('#t-guides').addEventListener('click', () => call('templates:openGuides'));
  $('#t-reset').addEventListener('click', async () => {
    if (!(await confirmBox('Restore starter templates?', 'The 4 starter templates will be reset to their original design. Your own templates are not touched.'))) return;
    await call('templates:resetStarters');
    render(root, ctx);
  });
}

async function newTemplate(root, ctx) {
  const r = await modal({
    title: 'New template',
    body: `${field('Name', '<input class="inp" id="nt-name" value="My template">')}
      ${field('Canvas', `<select class="inp" id="nt-size">
        <option value="custom-l">Custom: blank 4x6 landscape (148 x 100 mm), I place the photos</option>
        <option value="custom-p">Custom: blank 4x6 portrait (100 x 148 mm), I place the photos</option>
        <option value="1800x1200">Empty 4x6 landscape (1800 x 1200 px)</option>
        <option value="1200x1800">Empty 4x6 portrait (1200 x 1800 px)</option>
        <option value="strips">2x6 strips, 2 per sheet (1200 x 1800 px)</option></select>`)}
      <div id="nt-custom">${field('Photos on the sheet', `<select class="inp" id="nt-n">${[1, 2, 3, 4, 5, 6].map((n) => `<option ${n === 1 ? 'selected' : ''}>${n}</option>`).join('')}</select>`)}
      <div class="muted small">The photos start evenly spaced. In the editor, select a photo and type exactly where it goes on the paper in millimetres (measured from the top-left corner), or drag it.</div></div>`,
    onOpen: (b) => {
      const sel = b.querySelector('#nt-size');
      const upd = () => { b.querySelector('#nt-custom').hidden = !sel.value.startsWith('custom'); };
      sel.addEventListener('change', upd);
      upd();
    },
    buttons: [{ label: 'Cancel', value: null }, { label: 'Create', primary: true, value: (b) => ({ name: b.querySelector('#nt-name').value, size: b.querySelector('#nt-size').value, n: Number(b.querySelector('#nt-n').value) }) }],
  });
  if (!r) return;
  const strips = r.size === 'strips';
  const custom = r.size.startsWith('custom');
  const [w, h] = strips || r.size === 'custom-p' ? [1200, 1800] : r.size === 'custom-l' ? [1800, 1200] : r.size.split('x').map(Number);
  const t = await call('templates:save', {
    name: r.name || 'My template', layout: strips ? 'strip' : 'custom', width: w, height: h, background: '#ffffff',
    slots: custom ? evenSlots(w, h, r.n) : [], texts: [], cutGuides: strips ? [{ x1: 600, y1: 0, x2: 600, y2: 1800 }] : [],
  });
  openEditor(root, ctx, t.id);
}

/** Evenly spaced 3:2 photo boxes (photos 1..n) inside a 5 mm margin, as a starting point. */
export function evenSlots(w, h, n) {
  const pxPerMm = Math.max(w, h) / 148;
  const m = Math.round(5 * pxPerMm), gap = Math.round(4 * pxPerMm);
  const ar = w >= h ? 1.5 : 2 / 3; // photo shape follows the sheet orientation
  let best = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cw = (w - 2 * m - gap * (cols - 1)) / cols, ch = (h - 2 * m - gap * (rows - 1)) / rows;
    const sw = Math.min(cw, ch * ar), sh = sw / ar;
    if (!best || sw * sh > best.sw * best.sh) best = { cols, rows, sw, sh, cw, ch };
  }
  const { cols, rows, sw, sh, cw, ch } = best;
  const gridH = rows * ch + (rows - 1) * gap;
  const slots = [];
  for (let i = 0; i < n; i++) {
    const c = i % cols, r = Math.floor(i / cols);
    const inRow = r === rows - 1 ? n - cols * (rows - 1) : cols;
    const rowOffset = ((cols - inRow) * (cw + gap)) / 2; // centre a short last row
    slots.push({
      id: `slot${Date.now()}_${i}`, shot: i, layer: 'below', focusX: 0.5, focusY: 0.5, zoom: 1, radius: 0, rotation: 0,
      x: Math.round(m + rowOffset + c * (cw + gap) + (cw - sw) / 2),
      y: Math.round(m + (h - 2 * m - gridH) / 2 + r * (ch + gap) + (ch - sh) / 2),
      w: Math.round(sw), h: Math.round(sh),
    });
  }
  return slots;
}

// ------------------------------------------------------------------ editor

function samplePhotos() {
  const out = [];
  const pals = [['#e9d8c4', '#b98f72'], ['#cfdceb', '#7f94bd'], ['#d6e8cf', '#87ac7f'], ['#efd3dc', '#b9809a'], ['#e7e2d6', '#9a917e'], ['#dcd5ee', '#8c7fbf']];
  for (let i = 0; i < 6; i++) {
    const c = document.createElement('canvas');
    c.width = 1200; c.height = 800;
    const g = c.getContext('2d');
    const gr = g.createLinearGradient(0, 0, 0, 800);
    gr.addColorStop(0, pals[i][0]); gr.addColorStop(1, pals[i][1]);
    g.fillStyle = gr; g.fillRect(0, 0, 1200, 800);
    g.fillStyle = 'rgba(60,60,80,.85)'; g.beginPath(); g.ellipse(600, 820, 330, 230, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#f0c9a8'; g.beginPath(); g.ellipse(600, 380, 140, 165, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(255,255,255,.85)'; g.font = '800 120px Inter, Arial'; g.textAlign = 'center';
    g.fillText(String(i + 1), 1080, 140);
    // focus-point hint lines (thirds)
    g.strokeStyle = 'rgba(255,255,255,.25)'; g.lineWidth = 2;
    for (const x of [400, 800]) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 800); g.stroke(); }
    for (const y of [267, 533]) { g.beginPath(); g.moveTo(0, y); g.lineTo(1200, y); g.stroke(); }
    out.push(c);
  }
  return out;
}

async function openEditor(root, ctx, id, opts = {}) {
  const original = await call('templates:get', id);
  const tpl = JSON.parse(JSON.stringify(original));
  const ev = ctx.state.event;
  const photos = samplePhotos();
  let overlayImg = tpl.overlayUrl ? await loadImage(tpl.overlayUrl).catch(() => null) : null;
  let selected = tpl.slots.length ? { type: 'slot', i: 0 } : null;
  let dirty = false;
  let scale = 1;
  const fonts = [...((ev && ev.theme.customFonts) || []).map((f) => f.family), ...BUNDLED_FONTS, ...SYSTEM_FONTS];

  ctx.leaveGuard = async () => !dirty || confirmBox('Discard changes?', 'This template has unsaved changes.', { danger: true, ok: 'Discard' });

  root.innerHTML = `
    <div class="page-head">
      <button class="btn" id="e-back">← Templates</button>
      <h1 id="e-title"></h1>
      <button class="btn" id="e-preview">Preview print</button>
      <button class="btn primary" id="e-save">Save</button>
    </div>
    <div class="editor">
      <div class="stage-wrap" id="e-wrap">
        <div class="stage-tools"><span class="badge" id="e-dims"></span></div>
        <div class="stage" id="e-stage"><canvas id="e-canvas"></canvas></div>
      </div>
      <div class="inspector" id="e-insp"></div>
    </div>`;

  const stage = $('#e-stage');
  const canvas = $('#e-canvas');
  const wrap = $('#e-wrap');

  function markDirty() { dirty = true; $('#e-save').textContent = 'Save *'; }

  function layoutStage() {
    const r = wrap.getBoundingClientRect();
    scale = Math.min((r.width - 40) / tpl.width, (r.height - 40) / tpl.height);
    stage.style.width = `${tpl.width * scale}px`;
    stage.style.height = `${tpl.height * scale}px`;
    $('#e-dims').textContent = `${tpl.width} x ${tpl.height} px · ${Math.round(scale * 100)}%`;
  }

  let renderTimer = null;
  function renderCanvas() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(async () => {
      const c = await compose({ ...tpl, overlayUrl: null }, photos, { event: ev, overlayImg, cutGuides: false });
      canvas.width = c.width; canvas.height = c.height;
      canvas.getContext('2d').drawImage(c, 0, 0);
    }, 60);
  }

  const measure = document.createElement('canvas').getContext('2d');
  function textBox(t) {
    const fam = t.font || (ev && ev.theme.printFont) || 'Playfair Display';
    measure.font = `${t.italic ? 'italic ' : ''}${t.weight} ${t.size}px "${fam}"`;
    const str = resolveText(t, ev) || '(empty)';
    let w = measure.measureText(str).width + (t.letterSpacing || 0) * str.length;
    if (t.maxWidth > 0) w = Math.min(w, t.maxWidth);
    const h = t.size * 1.25;
    const x = t.align === 'left' ? t.x : t.align === 'right' ? t.x - w : t.x - w / 2;
    return { x, y: t.y - h / 2, w, h };
  }

  function renderElements() {
    $$('.el, .cut', stage).forEach((e) => e.remove());
    tpl.slots.forEach((s, i) => {
      const el = document.createElement('div');
      el.className = `el${selected && selected.type === 'slot' && selected.i === i ? ' selected' : ''}`;
      Object.assign(el.style, { left: `${s.x * scale}px`, top: `${s.y * scale}px`, width: `${s.w * scale}px`, height: `${s.h * scale}px` });
      el.innerHTML = `<span class="tag">${s.shot + 1}${s.layer === 'above' ? ' ▲' : ''}</span><i class="h nw"></i><i class="h ne"></i><i class="h sw"></i><i class="h se"></i>`;
      el.dataset.type = 'slot'; el.dataset.i = i;
      stage.append(el);
    });
    tpl.texts.forEach((t, i) => {
      const b = textBox(t);
      const el = document.createElement('div');
      el.className = `el text${selected && selected.type === 'text' && selected.i === i ? ' selected' : ''}`;
      Object.assign(el.style, { left: `${b.x * scale}px`, top: `${b.y * scale}px`, width: `${b.w * scale}px`, height: `${b.h * scale}px` });
      el.innerHTML = '<span class="tag">T</span>';
      el.dataset.type = 'text'; el.dataset.i = i;
      stage.append(el);
    });
    for (const g of tpl.cutGuides || []) {
      const el = document.createElement('div');
      el.className = 'cut';
      Object.assign(el.style, { left: `${g.x1 * scale}px`, top: `${Math.min(g.y1, g.y2) * scale}px`, height: `${Math.abs(g.y2 - g.y1) * scale}px` });
      stage.append(el);
    }
  }

  function refresh({ canvas: rc = true, insp = true } = {}) {
    $('#e-title').textContent = tpl.name;
    layoutStage();
    renderElements();
    if (rc) renderCanvas();
    if (insp) renderInspector();
  }

  // ---- drag / resize
  stage.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.el');
    if (!el) { selected = null; refresh({ canvas: false }); return; }
    const type = el.dataset.type;
    const i = Number(el.dataset.i);
    selected = { type, i };
    const handle = e.target.classList.contains('h') ? [...e.target.classList].find((c) => c.length === 2) : null;
    const obj = type === 'slot' ? tpl.slots[i] : tpl.texts[i];
    const start = { x: e.clientX, y: e.clientY, o: { ...obj } };
    el.setPointerCapture(e.pointerId);
    renderElements();
    renderInspector();
    const move = (ev2) => {
      const dx = (ev2.clientX - start.x) / scale;
      const dy = (ev2.clientY - start.y) / scale;
      if (type === 'text' || !handle) {
        obj.x = Math.round(start.o.x + dx);
        obj.y = Math.round(start.o.y + dy);
      } else {
        let { x, y, w, h } = start.o;
        if (handle.includes('e')) w = Math.max(20, start.o.w + dx);
        if (handle.includes('s')) h = Math.max(20, start.o.h + dy);
        if (handle.includes('w')) { w = Math.max(20, start.o.w - dx); x = start.o.x + start.o.w - w; }
        if (handle.includes('n')) { h = Math.max(20, start.o.h - dy); y = start.o.y + start.o.h - h; }
        if (ev2.shiftKey) { const ratio = start.o.w / start.o.h; h = w / ratio; }
        Object.assign(obj, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
      }
      markDirty();
      renderElements();
      renderCanvas();
    };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); renderInspector(); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  });

  document.addEventListener('keydown', function onKey(e) {
    if (!document.body.contains(stage)) { document.removeEventListener('keydown', onKey); return; }
    if (!selected || e.target.closest('input,select,textarea')) return;
    const obj = selected.type === 'slot' ? tpl.slots[selected.i] : tpl.texts[selected.i];
    if (!obj) return;
    const step = e.shiftKey ? 10 : 1;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key]) { obj.x += moves[e.key][0]; obj.y += moves[e.key][1]; markDirty(); refresh(); e.preventDefault(); }
    if (e.key === 'Delete') { removeSelected(); e.preventDefault(); }
  });

  function removeSelected() {
    if (!selected) return;
    (selected.type === 'slot' ? tpl.slots : tpl.texts).splice(selected.i, 1);
    selected = null;
    markDirty();
    refresh();
  }

  function warnings() {
    const w = resolutionWarnings(tpl, overlayImg ? { width: overlayImg.naturalWidth, height: overlayImg.naturalHeight } : null);
    const shots = new Set(tpl.slots.map((s) => s.shot));
    const maxShot = tpl.slots.length ? Math.max(...shots) : -1;
    for (let i = 0; i <= maxShot; i++) if (!shots.has(i)) w.push(`No slot uses photo ${i + 1}: guests would take a photo that is never printed.`);
    if (!tpl.slots.length) w.push('No photo slots yet: add one or auto-detect from the overlay.');
    for (const s of tpl.slots) if (s.x < 0 || s.y < 0 || s.x + s.w > tpl.width || s.y + s.h > tpl.height) { w.push('A slot goes past the edge of the canvas.'); break; }
    return w;
  }

  // ---- inspector
  function renderInspector() {
    const insp = $('#e-insp');
    const w = warnings();
    const sel = selected ? (selected.type === 'slot' ? tpl.slots[selected.i] : tpl.texts[selected.i]) : null;
    const shotsN = tpl.slots.length ? Math.max(...tpl.slots.map((s) => s.shot)) + 1 : 0;
    const center = tpl.cutGuides && tpl.cutGuides.some((g) => g.x1 === tpl.width / 2 && g.x2 === tpl.width / 2);
    insp.innerHTML = `
      <div class="panel stack">
        <h3>Template</h3>
        <div class="mini-form">
          <label class="field full"><span class="label">Name</span><input class="inp" data-t="name" value="${esc(tpl.name)}"></label>
          <label class="field"><span class="label">Width px</span><input class="inp" type="number" data-t="width" value="${tpl.width}"></label>
          <label class="field"><span class="label">Height px</span><input class="inp" type="number" data-t="height" value="${tpl.height}"></label>
          <label class="field"><span class="label">Paper colour</span><input type="color" data-t="background" value="${esc(tpl.background)}"></label>
          <label class="field"><span class="label">Layout type</span><select class="inp" data-t="layout">${['single', 'strip', 'grid', 'threeup', 'custom'].map((l) => `<option ${tpl.layout === l ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        </div>
        <div class="row">
          <button class="btn sm" id="i-ovl">${overlayImg ? 'Replace overlay PNG…' : 'Upload overlay PNG…'}</button>
          ${overlayImg ? '<button class="btn sm" id="i-ovl-rm">Remove overlay</button><button class="btn sm" id="i-detect">Auto-detect slots</button>' : ''}
        </div>
        ${overlayImg ? `<div class="muted small">Overlay: ${overlayImg.naturalWidth} x ${overlayImg.naturalHeight} px</div>` : '<div class="muted small">No overlay: photos are placed on the paper colour.</div>'}
        <label class="check"><input type="checkbox" id="i-cut" ${center ? 'checked' : ''}><span>Centre cut line (2 strips per sheet)</span></label>
        <div class="muted small">${shotsN} photo${shotsN === 1 ? '' : 's'} per session</div>
        ${w.map((x) => `<div class="alert">${esc(x)}</div>`).join('')}
      </div>
      <div class="panel stack el-list">
        <h3 class="row" style="justify-content:space-between">Elements <span><button class="btn sm" id="i-add-slot">+ Photo</button> <button class="btn sm" id="i-add-text">+ Text</button></span></h3>
        ${tpl.slots.map((s, i) => `<div class="list-item ${selected && selected.type === 'slot' && selected.i === i ? 'selected' : ''}" data-sel="slot:${i}">📷 Photo ${s.shot + 1} <span class="muted small">${s.w}x${s.h} ${s.layer === 'above' ? '· above overlay' : ''}</span></div>`).join('')}
        ${tpl.texts.map((t, i) => `<div class="list-item ${selected && selected.type === 'text' && selected.i === i ? 'selected' : ''}" data-sel="text:${i}">T ${esc({ eventName: 'Event name', date: 'Date', hashtag: 'Hashtag', custom: 'Text' }[t.kind])} <span class="muted small">${esc(resolveText(t, ev)).slice(0, 26)}</span></div>`).join('')}
      </div>
      ${sel && selected.type === 'slot' ? slotPanel(sel, shotsN) : ''}
      ${sel && selected.type === 'text' ? textPanel(sel) : ''}`;

    // template fields
    for (const inp of $$('[data-t]', insp)) {
      inp.addEventListener('change', () => {
        const k = inp.dataset.t;
        tpl[k] = inp.type === 'number' ? Math.max(100, Number(inp.value) || 0) : inp.value;
        markDirty();
        refresh();
      });
    }
    $('#i-cut', insp).addEventListener('change', (e) => {
      tpl.cutGuides = e.target.checked ? [{ x1: tpl.width / 2, y1: 0, x2: tpl.width / 2, y2: tpl.height }] : [];
      markDirty();
      refresh();
    });
    $('#i-ovl', insp).addEventListener('click', async () => {
      const bytes = await call('templates:pickOverlay');
      if (!bytes) return;
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
      const img = await loadImage(blobUrl);
      // Overlay defines the canvas: match its aspect; keep 300 dpi sizes when it's a 4x6 shape
      pendingOverlay = bytes;
      overlayImg = img;
      const landscape = img.naturalWidth >= img.naturalHeight;
      const ratio = img.naturalWidth / img.naturalHeight;
      if (Math.abs(ratio - 1.5) < 0.02 || Math.abs(ratio - 2 / 3) < 0.02) { tpl.width = landscape ? 1800 : 1200; tpl.height = landscape ? 1200 : 1800; } else { tpl.width = img.naturalWidth; tpl.height = img.naturalHeight; }
      markDirty();
      if (!tpl.slots.length) autodetect();
      refresh();
    });
    const rm = $('#i-ovl-rm', insp);
    if (rm) rm.addEventListener('click', () => { overlayImg = null; pendingOverlay = 'remove'; markDirty(); refresh(); });
    const det = $('#i-detect', insp);
    if (det) det.addEventListener('click', async () => {
      if (tpl.slots.length && !(await confirmBox('Replace slots?', 'Current photo slots will be replaced by the transparent areas found in the overlay.'))) return;
      autodetect();
      refresh();
    });
    $('#i-add-slot', insp).addEventListener('click', () => {
      const n = tpl.slots.length ? Math.max(...tpl.slots.map((s) => s.shot)) + 1 : 0;
      tpl.slots.push({ id: `slot${Date.now()}`, x: Math.round(tpl.width * 0.1), y: Math.round(tpl.height * 0.1), w: Math.round(tpl.width * 0.4), h: Math.round(tpl.width * 0.4 / 1.5), shot: Math.min(n, 5), layer: 'below', focusX: 0.5, focusY: 0.5, zoom: 1, radius: 0, rotation: 0 });
      selected = { type: 'slot', i: tpl.slots.length - 1 };
      markDirty();
      refresh();
    });
    $('#i-add-text', insp).addEventListener('click', () => {
      tpl.texts.push({ id: `text${Date.now()}`, kind: 'eventName', text: '', x: Math.round(tpl.width / 2), y: Math.round(tpl.height * 0.9), size: 64, font: null, weight: '400', italic: false, color: null, align: 'center', letterSpacing: 0, uppercase: false, maxWidth: 0, format: 'long' });
      selected = { type: 'text', i: tpl.texts.length - 1 };
      markDirty();
      refresh();
    });
    for (const li of $$('[data-sel]', insp)) {
      li.addEventListener('click', () => { const [type, i] = li.dataset.sel.split(':'); selected = { type, i: Number(i) }; refresh({ canvas: false }); });
    }
    // element fields
    for (const inp of $$('[data-k]', insp)) {
      const ev2 = inp.type === 'range' ? 'input' : 'change';
      inp.addEventListener(ev2, () => {
        const obj = selected.type === 'slot' ? tpl.slots[selected.i] : tpl.texts[selected.i];
        const k = inp.dataset.k;
        let v = inp.type === 'checkbox' ? inp.checked : inp.value;
        if (inp.type === 'number' || inp.type === 'range' || inp.dataset.num) v = Number(v);
        if (k === 'useThemeColor') { obj.color = v ? null : '#1c1c1e'; }
        else if (k === 'useThemeFont') { obj.font = v ? null : 'Playfair Display'; }
        else obj[k] = v;
        if (inp.type === 'range') { const lab = inp.parentElement.querySelector('.range-val'); if (lab) lab.textContent = Number(v).toFixed(2); }
        markDirty();
        renderElements();
        renderCanvas();
        if (inp.type !== 'range' && ['kind', 'useThemeColor', 'useThemeFont', 'shot', 'layer'].includes(k)) renderInspector();
      });
    }
    if (sel && selected.type === 'slot') bindSlotMm(insp);
    const del = $('#i-del', insp);
    if (del) del.addEventListener('click', removeSelected);
    const dup = $('#i-dup', insp);
    if (dup) dup.addEventListener('click', () => {
      const list = selected.type === 'slot' ? tpl.slots : tpl.texts;
      const copy = { ...list[selected.i], id: `${selected.type}${Date.now()}`, x: list[selected.i].x + 30, y: list[selected.i].y + 30 };
      list.push(copy);
      selected = { type: selected.type, i: list.length - 1 };
      markDirty();
      refresh();
    });
  }

  // Millimetre <-> canvas pixel conversion. 4x6 postcard = 148 x 100 mm; the canvas long side is 148 mm.
  function pxPerMm() { return Math.max(tpl.width, tpl.height) / 148; }
  function sheetMm() {
    const short = Math.abs(Math.max(tpl.width, tpl.height) / Math.min(tpl.width, tpl.height) - 1.5) < 0.03 ? 100 : Math.round((148 * Math.min(tpl.width, tpl.height)) / Math.max(tpl.width, tpl.height));
    return tpl.width >= tpl.height ? { w: 148, h: short } : { w: short, h: 148 };
  }
  function toMm(px) { return Math.round((px / pxPerMm()) * 10) / 10; }
  function fromMm(mm) { return Math.round(mm * pxPerMm()); }
  function bindSlotMm(insp) {
    for (const inp of $$('[data-mm]', insp)) {
      inp.addEventListener('change', () => {
        const s = tpl.slots[selected.i];
        const k = inp.dataset.mm;
        let v = fromMm(Number(inp.value) || 0);
        if (k === 'w' || k === 'h') v = Math.max(20, v);
        s[k] = v;
        markDirty();
        refresh();
      });
    }
    for (const b of $$('[data-act]', insp)) {
      b.addEventListener('click', () => {
        const s = tpl.slots[selected.i];
        const a = b.dataset.act;
        if (a === 'cx') s.x = Math.round((tpl.width - s.w) / 2);
        if (a === 'cy') s.y = Math.round((tpl.height - s.h) / 2);
        if (a === 'r32') s.h = Math.round(s.w / 1.5);
        if (a === 'r23') s.h = Math.round(s.w * 1.5);
        if (a === 'r11') s.h = s.w;
        markDirty();
        refresh();
      });
    }
  }

  function slotPanel(s, shotsN) {
    const shotOpts = Array.from({ length: Math.min(6, Math.max(shotsN + 1, s.shot + 1)) }, (_, i) => `<option value="${i}" ${s.shot === i ? 'selected' : ''}>Photo ${i + 1}</option>`).join('');
    const rangeF = (k, label, min, max, step) => `<label class="field full"><span class="label">${label}</span><div class="range"><input type="range" data-k="${k}" min="${min}" max="${max}" step="${step}" value="${s[k]}"><span class="range-val">${Number(s[k]).toFixed(2)}</span></div></label>`;
    return `<div class="panel stack">
      <h3 class="row" style="justify-content:space-between">Photo slot <span><button class="btn sm" id="i-dup">Duplicate</button> <button class="btn sm danger" id="i-del">Delete</button></span></h3>
      <div class="mini-form">
        <label class="field"><span class="label">Shot (order)</span><select class="inp" data-k="shot" data-num="1">${shotOpts}</select></label>
        <label class="field"><span class="label">Layer</span><select class="inp" data-k="layer"><option value="below" ${s.layer !== 'above' ? 'selected' : ''}>Behind overlay</option><option value="above" ${s.layer === 'above' ? 'selected' : ''}>Above overlay</option></select></label>
      </div>
      <div class="label">Where on the paper: mm from the top-left corner of the ${sheetMm().w} x ${sheetMm().h} mm sheet</div>
      <div class="mini-form">
        <label class="field"><span class="label">From left (mm)</span><input class="inp" type="number" step="0.5" data-mm="x" value="${toMm(s.x)}"></label>
        <label class="field"><span class="label">From top (mm)</span><input class="inp" type="number" step="0.5" data-mm="y" value="${toMm(s.y)}"></label>
        <label class="field"><span class="label">Width (mm)</span><input class="inp" type="number" step="0.5" min="5" data-mm="w" value="${toMm(s.w)}"></label>
        <label class="field"><span class="label">Height (mm)</span><input class="inp" type="number" step="0.5" min="5" data-mm="h" value="${toMm(s.h)}"></label>
      </div>
      <div class="row wrap">
        <button class="btn sm" data-act="cx">Centre left-right</button>
        <button class="btn sm" data-act="cy">Centre top-bottom</button>
        <button class="btn sm" data-act="r32">Shape 3:2</button>
        <button class="btn sm" data-act="r23">Shape 2:3</button>
        <button class="btn sm" data-act="r11">Square</button>
      </div>
      <div class="muted small">= x ${s.x}, y ${s.y}, ${s.w} x ${s.h} px at 300 dpi. Keep 3 mm from the paper edges for borderless printing.</div>
      <div class="mini-form">
        ${rangeF('focusX', 'Focus left ↔ right', 0, 1, 0.01)}
        ${rangeF('focusY', 'Focus top ↕ bottom', 0, 1, 0.01)}
        ${rangeF('zoom', 'Zoom', 1, 2.5, 0.01)}
        <label class="field"><span class="label">Corner radius</span><input class="inp" type="number" data-k="radius" min="0" value="${s.radius}"></label>
        <label class="field"><span class="label">Rotation °</span><input class="inp" type="number" data-k="rotation" min="-45" max="45" value="${s.rotation}"></label>
      </div>
      <div class="muted small">Two slots with the same shot number show the same photo (used for 2x6 strips). Drag corners to resize; Shift keeps proportions; arrow keys nudge.</div>
    </div>`;
  }

  function textPanel(t) {
    const fontOpts = fonts.map((f) => `<option ${t.font === f ? 'selected' : ''}>${esc(f)}</option>`).join('');
    return `<div class="panel stack">
      <h3 class="row" style="justify-content:space-between">Text <span><button class="btn sm" id="i-dup">Duplicate</button> <button class="btn sm danger" id="i-del">Delete</button></span></h3>
      <div class="mini-form">
        <label class="field full"><span class="label">Content</span><select class="inp" data-k="kind">
          ${[['eventName', 'Event name'], ['date', 'Event date'], ['hashtag', 'Hashtag'], ['custom', 'Custom text']].map(([v, l]) => `<option value="${v}" ${t.kind === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        ${t.kind === 'custom' ? `<label class="field full"><span class="label">Text</span><input class="inp" data-k="text" value="${esc(t.text)}"></label>` : ''}
        ${t.kind === 'date' ? `<label class="field full"><span class="label">Date format</span><select class="inp" data-k="format">${[['long', 'December 21, 2026'], ['short', 'Dec 21, 2026'], ['numeric', '12/21/2026'], ['dots', '21.12.2026'], ['dashes', '12 - 21 - 26']].map(([v, l]) => `<option value="${v}" ${t.format === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
        <label class="check full"><input type="checkbox" data-k="useThemeFont" ${t.font ? '' : 'checked'}><span>Use event print font</span></label>
        ${t.font ? `<label class="field full"><span class="label">Font</span><select class="inp" data-k="font">${fontOpts}</select></label>` : ''}
        <label class="field"><span class="label">Size px</span><input class="inp" type="number" data-k="size" value="${t.size}"></label>
        <label class="field"><span class="label">Weight</span><select class="inp" data-k="weight">${['300', '400', '500', '600', '700', '800'].map((w) => `<option ${String(t.weight) === w ? 'selected' : ''}>${w}</option>`).join('')}</select></label>
        <label class="check full"><input type="checkbox" data-k="useThemeColor" ${t.color ? '' : 'checked'}><span>Use event print colour</span></label>
        ${t.color ? `<label class="field"><span class="label">Colour</span><input type="color" data-k="color" value="${esc(t.color)}"></label>` : ''}
        <label class="field"><span class="label">Align</span><select class="inp" data-k="align">${['left', 'center', 'right'].map((a) => `<option ${t.align === a ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
        <label class="field"><span class="label">Letter spacing</span><input class="inp" type="number" data-k="letterSpacing" value="${t.letterSpacing}"></label>
        <label class="field"><span class="label">Max width (0 = none)</span><input class="inp" type="number" data-k="maxWidth" value="${t.maxWidth}"></label>
        <label class="field"><span class="label">X</span><input class="inp" type="number" data-k="x" value="${t.x}"></label>
        <label class="field"><span class="label">Y (middle)</span><input class="inp" type="number" data-k="y" value="${t.y}"></label>
        <label class="check"><input type="checkbox" data-k="uppercase" ${t.uppercase ? 'checked' : ''}><span>UPPERCASE</span></label>
        <label class="check"><input type="checkbox" data-k="italic" ${t.italic ? 'checked' : ''}><span>Italic</span></label>
      </div>
    </div>`;
  }

  let pendingOverlay = null;

  function autodetect() {
    if (!overlayImg) return;
    const slots = detectSlots(overlayImg, tpl.width, tpl.height);
    if (!slots.length) { toast('No transparent photo areas found in the PNG. Draw slots manually with "+ Photo".', 'error', 6000); return; }
    tpl.slots = slots;
    if (slots.length === 2 * (Math.max(...slots.map((s) => s.shot)) + 1) && tpl.width < tpl.height) {
      tpl.layout = 'strip';
      if (!tpl.cutGuides.length) tpl.cutGuides = [{ x1: tpl.width / 2, y1: 0, x2: tpl.width / 2, y2: tpl.height }];
    }
    selected = { type: 'slot', i: 0 };
    markDirty();
    toast(`Found ${slots.length} photo area(s)`, 'ok');
  }

  async function save() {
    let saved = await call('templates:save', tpl);
    if (pendingOverlay === 'remove') saved = await call('templates:clearOverlay', tpl.id);
    else if (pendingOverlay) saved = await call('templates:setOverlay', tpl.id, pendingOverlay);
    pendingOverlay = null;
    Object.assign(tpl, saved, { slots: tpl.slots, texts: tpl.texts });
    dirty = false;
    $('#e-save').textContent = 'Save';
    toast('Template saved', 'ok');
  }

  $('#e-back').addEventListener('click', () => ctx.go('templates'));
  $('#e-save').addEventListener('click', save);
  $('#e-preview').addEventListener('click', async () => {
    const c = await compose({ ...tpl, overlayUrl: null }, photos, { event: ev, overlayImg, cutGuides: true });
    const url = c.toDataURL('image/jpeg', 0.9);
    modal({ title: `Print preview · ${tpl.width}x${tpl.height}`, wide: true, body: `<img src="${url}" style="max-width:100%;max-height:70vh;display:block;margin:auto;box-shadow:0 6px 24px rgba(0,0,0,.2)"><div class="muted small">Sample photos. Text uses the active event (${esc(ev ? ev.name : 'none')}). Dashed line = cut guide (printed only when enabled in Settings &gt; Printer).</div>`, buttons: [{ label: 'Close', value: true, primary: true }] });
  });
  window.addEventListener('resize', () => { if (document.body.contains(stage)) refresh({ canvas: false, insp: false }); });

  if (opts.autodetect && overlayImg) autodetect();
  refresh();
}

export function onState() {}
