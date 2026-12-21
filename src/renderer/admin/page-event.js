// Event setup: new event -> details -> templates -> theme -> paper -> go live.
import { $, $$, esc, call, toast, modal, confirmBox, field, text, num, sel, color, range, fillControls, bindControls, patchFromPath } from './ui.js';
import { compose, BUNDLED_FONTS, SYSTEM_FONTS } from '../shared/compositor.js';

let editingId = null;
let thumbs = new Map();

function fontOptions(ev) {
  const custom = ((ev && ev.theme.customFonts) || []).map((f) => f.family);
  return [...custom, ...BUNDLED_FONTS, ...SYSTEM_FONTS];
}

export async function render(root, ctx) {
  const events = await call('events:list');
  const active = ctx.state.event;
  if (!editingId || !events.some((e) => e.id === editingId)) editingId = active ? active.id : events[0] && events[0].id;
  if (!events.length) return renderFirst(root, ctx);
  const ev = events.find((e) => e.id === editingId);
  const templates = await call('templates:list');
  const isActive = active && active.id === ev.id;
  const fonts = fontOptions(ev);
  const fontSel = (p) => sel(p, fonts.map((f) => [f, f]));

  root.innerHTML = `
    <div class="page-head">
      <h1>Event setup</h1>
      <select class="inp" id="ev-pick" style="width:auto">${events.map((e) => `<option value="${esc(e.id)}" ${e.id === ev.id ? 'selected' : ''}>${esc(e.name)} (${esc(e.date)})${active && active.id === e.id ? ' - active' : ''}</option>`).join('')}</select>
      <button class="btn" id="ev-new">+ New event</button>
      <button class="btn" id="ev-folder">Open folder</button>
      <button class="btn danger" id="ev-del">Delete</button>
    </div>
    <div class="steps">${['1 Details', '2 Package layout', '3 Theme', '4 Paper & printing', '5 Go live'].map((s, i) => `<span class="step ${i === 0 || (i === 1 && ev.templateIds.length) ? 'done' : ''}">${s}</span>`).join('')}</div>
    <div class="stack" id="ev-form">
      <div class="panel">
        <h2>1 · Details</h2>
        <div class="form">
          ${field('Event name', text('name'))}
          ${field('Date', '<input type="date" data-path="date">')}
          ${field('Hashtag', text('hashtag', 'placeholder="#AnnaAndBen2026"'))}
        </div>
      </div>
      <div class="panel">
        <h2>2 · Package layout <span class="spacer"></span><button class="btn sm" id="ev-tpl-manage">Manage templates</button></h2>
        <div class="row" style="margin-bottom:8px"><span class="label">Photos per print</span><div class="seg" id="pkg-shots"></div></div>
        <p class="muted small" id="pkg-hint" style="margin-bottom:10px"></p>
        <div class="tpl-pick" id="tpl-pick"></div>
      </div>
      <div class="panel">
        <h2>3 · Theme</h2>
        <div class="grid c2">
          <div>
            <div class="form">
              ${field('Background', color('theme.background'))}
              ${field('Cards / surfaces', color('theme.surface'))}
              ${field('Text', color('theme.text'))}
              ${field('Secondary text', color('theme.muted'))}
              ${field('Button colour', color('theme.accent'))}
              ${field('Button text', color('theme.accentText'))}
              ${field('Heading font', fontSel('theme.headingFont'))}
              ${field('Body font', fontSel('theme.bodyFont'))}
            </div>
            <div class="section-title">Images</div>
            <div class="row">
              <button class="btn sm" data-asset="logo">Logo…</button><button class="btn sm" data-clear="logo">Remove logo</button>
              <button class="btn sm" data-asset="backgroundImage">Background image…</button><button class="btn sm" data-clear="backgroundImage">Remove background</button>
              <button class="btn sm" id="font-add">Add font file…</button>
            </div>
            <div class="form" style="margin-top:10px">${field('Darken background image', range('theme.backgroundDim', 0, 0.8, 0.05, 'pct'))}</div>
            <div class="muted small" id="font-list"></div>
            <div class="section-title">Guest screen text</div>
            <div class="form">
              ${field('Attract title', text('theme.attractTitle', 'placeholder="(event name)"'))}
              ${field('Attract subtitle', text('theme.attractSubtitle'))}
              ${field('Start hint', text('theme.attractHint'))}
              ${field('Thank-you title', text('theme.thankYouTitle'))}
              ${field('Thank-you text', text('theme.thankYouText'))}
            </div>
            <div class="section-title">Text printed on photos (default for templates)</div>
            <div class="form">
              ${field('Print font', fontSel('theme.printFont'))}
              ${field('Print text colour', color('theme.textColorOnPrint'))}
            </div>
          </div>
          <div class="stack">
            <div class="muted small">Preview</div>
            <div class="theme-preview" id="theme-preview"></div>
          </div>
        </div>
      </div>
      <div class="panel">
        <h2>4 · Paper &amp; printing</h2>
        <div class="form">
          ${field('Sheets in stock', num('consumables.stock', { min: 0, step: 1 }), 'Total you brought (KP-108IN = 108)')}
          ${field('Tray capacity', num('consumables.trayCapacity', { min: 1, step: 1 }), 'SELPHY postcard cassette: 18')}
          ${field('Prints per ink cassette', num('consumables.inkPerCassette', { min: 1, step: 1 }), 'KP-108IN/KP-36IN: 36')}
          ${field('Warn when this many left', num('consumables.lowWarn', { min: 0, step: 1 }))}
          ${field('Total print limit (0 = none)', num('printLimit', { min: 0, step: 1 }), 'Stops printing after N prints; photos are still saved and shareable')}
        </div>
      </div>
      <div class="panel">
        <h2>5 · Go live</h2>
        <div class="row">
          ${isActive ? '' : '<button class="btn primary" id="ev-activate">Make this the active event</button>'}
          ${isActive && !ctx.state.live ? '<button class="btn live big" id="ev-live">Go live</button>' : ''}
          ${isActive && ctx.state.live ? '<span class="badge live">LIVE</span><button class="btn" id="ev-unlive">End live mode</button>' : ''}
          <span class="muted">${isActive ? 'This is the active event.' : 'Another event is active.'}</span>
        </div>
      </div>
    </div>`;

  const form = $('#ev-form');
  fillControls(form, ev);
  bindControls(form, async (path, value) => {
    const updated = await call('events:update', ev.id, patchFromPath(path, value));
    Object.assign(ev, updated);
    renderPreview(ev);
    if (path === 'name') toast('Saved. (The event folder keeps its original name.)', 'ok', 2500);
  });

  renderPreview(ev);
  renderFonts(ev);
  renderTemplatePicker(ev, templates);

  $('#ev-pick').addEventListener('change', (e) => { editingId = e.target.value; render(root, ctx); });
  $('#ev-new').addEventListener('click', () => newEvent(root, ctx));
  $('#ev-folder').addEventListener('click', () => call('events:openFolder', ev.id));
  $('#ev-del').addEventListener('click', async () => {
    if (!(await confirmBox('Delete event?', `"${ev.name}" will be moved to the Trash folder inside the PhotoBooth data folder (photos are not erased).`, { danger: true, ok: 'Delete' }))) return;
    await call('events:delete', ev.id);
    editingId = null;
    render(root, ctx);
  });
  $('#ev-tpl-manage').addEventListener('click', () => ctx.go('templates'));
  const act = $('#ev-activate');
  if (act) act.addEventListener('click', async () => { await call('events:activate', ev.id); ctx.state = await call('app:state'); render(root, ctx); });
  const lv = $('#ev-live');
  if (lv) lv.addEventListener('click', async () => { await call('app:setLive', true); toast('Booth is live', 'ok'); ctx.state = await call('app:state'); render(root, ctx); });
  const ul = $('#ev-unlive');
  if (ul) ul.addEventListener('click', async () => { await call('app:setLive', false); ctx.state = await call('app:state'); render(root, ctx); });

  for (const b of $$('[data-asset]', root)) {
    b.addEventListener('click', async () => {
      const r = await call('events:pickAsset', ev.id, 'image');
      if (!r) return;
      Object.assign(ev, await call('events:update', ev.id, { theme: { [b.dataset.asset]: r.file } }));
      renderPreview(ev);
    });
  }
  for (const b of $$('[data-clear]', root)) {
    b.addEventListener('click', async () => {
      Object.assign(ev, await call('events:update', ev.id, { theme: { [b.dataset.clear]: null } }));
      renderPreview(ev);
    });
  }
  $('#font-add').addEventListener('click', async () => {
    const r = await call('events:pickAsset', ev.id, 'font');
    if (!r) return;
    const family = await modal({
      title: 'Font name',
      body: '<label class="field"><span class="label">Name to show in font lists</span><input class="inp" id="ff"></label>',
      buttons: [{ label: 'Cancel', value: null }, { label: 'Add', primary: true, value: (b) => b.querySelector('#ff').value.trim() }],
      onOpen: (b) => { b.querySelector('#ff').value = r.original.replace(/\.(ttf|otf|woff2?)$/i, '').replace(/[-_]+/g, ' '); },
    });
    if (!family) return;
    const fontsList = [...(ev.theme.customFonts || []), { family, file: r.file }];
    await call('events:update', ev.id, { theme: { customFonts: fontsList } });
    toast(`Font "${family}" added`, 'ok');
    render(root, ctx);
  });
}

function renderFonts(ev) {
  const list = ev.theme.customFonts || [];
  $('#font-list').textContent = list.length ? `Custom fonts: ${list.map((f) => f.family).join(', ')}` : '';
  // load custom fonts for previews
  for (const f of ev.customFonts || []) {
    if (!f.url) continue;
    const face = new FontFace(f.family, `url("${f.url}")`);
    face.load().then((ff) => document.fonts.add(ff)).catch(() => {});
  }
}

function renderPreview(ev) {
  const t = ev.theme;
  const p = $('#theme-preview');
  if (!p) return;
  p.style.background = t.background;
  p.style.backgroundImage = ev.backgroundUrl && t.backgroundImage ? `url("${ev.backgroundUrl}")` : '';
  p.style.backgroundSize = 'cover';
  p.style.color = t.text;
  p.innerHTML = `<div class="tp-dim" style="opacity:${ev.backgroundUrl && t.backgroundImage ? t.backgroundDim : 0}"></div>
    ${ev.logoUrl && t.logo ? `<img src="${esc(ev.logoUrl)}">` : ''}
    <div style="font-family:'${esc(t.bodyFont)}';letter-spacing:.3em;text-transform:uppercase;font-size:11px;color:${esc(t.muted)}">${esc(t.attractSubtitle)}</div>
    <div class="tp-title" style="font-family:'${esc(t.headingFont)}'">${esc(t.attractTitle || ev.name)}</div>
    <div class="tp-btn" style="background:${esc(t.accent)};color:${esc(t.accentText)};font-family:'${esc(t.bodyFont)}'">${esc(t.attractHint)}</div>`;
}

async function renderTemplatePicker(ev, templates) {
  const box = $('#tpl-pick');
  const { CHOICE_SHOTS } = window.BoothPackage;
  const counts = [...new Set(templates.map((t) => t.shots).filter((n) => n > 0))].sort((x, y) => x - y);
  const firstSel = templates.find((t) => t.id === ev.templateIds[0]);
  let shots = firstSel ? firstSel.shots : counts[0];
  const save = async (ids) => {
    const updated = await call('events:update', ev.id, { templateIds: ids });
    ev.templateIds = updated.templateIds;
  };
  const draw = () => {
    const choice = CHOICE_SHOTS.includes(shots);
    $('#pkg-shots').innerHTML = counts.map((n) => `<button class="btn sm${n === shots ? ' primary' : ''}" data-n="${n}">${n} photo${n === 1 ? '' : 's'}</button>`).join('');
    for (const b of $$('#pkg-shots [data-n]')) {
      b.addEventListener('click', async () => {
        const n = Number(b.dataset.n);
        if (n === shots) return;
        shots = n;
        const first = templates.find((t) => t.shots === n); // pick a layout so the event is never without one
        await save(first ? [first.id] : []);
        draw();
      });
    }
    $('#pkg-hint').textContent = choice
      ? `Click to switch layouts on or off. With 2 or more on, guests choose between them on the "Choose your layout" screen (the number is the order). Every option has ${shots} photos.`
      : `Pick the one layout for this package. Guests don't choose: every session uses it. (Guests can only choose for 3- or 4-photo packages.)`;
    box.innerHTML = '';
    for (const t of templates.filter((x) => x.shots === shots)) {
      const idx = ev.templateIds.indexOf(t.id);
      const card = document.createElement('div');
      card.className = `card selectable${idx >= 0 ? ' selected' : ''}`;
      card.innerHTML = `${idx >= 0 ? `<div class="order-badge">${choice ? idx + 1 : '✓'}</div>` : ''}<div class="thumb"><img></div><div class="body"><b>${esc(t.name)}</b><span class="muted small">${t.shots} photo${t.shots === 1 ? '' : 's'} · ${t.width}x${t.height}</span></div>`;
      const img = card.querySelector('img');
      if (thumbs.has(t.id + t.updatedAt)) img.src = thumbs.get(t.id + t.updatedAt);
      else compose(t, [], { event: ev, placeholders: true }).then((c) => { const u = c.toDataURL('image/jpeg', 0.7); thumbs.set(t.id + t.updatedAt, u); img.src = u; });
      card.addEventListener('click', async () => {
        let ids;
        if (!choice) { if (idx >= 0) return; ids = [t.id]; }
        else if (idx >= 0) { if (ev.templateIds.length === 1) { toast('Keep at least one layout on', 'error'); return; } ids = ev.templateIds.filter((x) => x !== t.id); }
        else ids = [...ev.templateIds, t.id];
        await save(ids);
        draw();
      });
      box.append(card);
    }
    if (!templates.length) box.innerHTML = '<div class="muted">No templates yet. Create or import one in Templates.</div>';
  };
  draw();
}

async function newEvent(root, ctx) {
  const today = new Date();
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const data = await modal({
    title: 'New event',
    body: `${field('Event name', '<input class="inp" id="ne-name" placeholder="Anna & Ben\'s Wedding">')}
           ${field('Date', `<input class="inp" type="date" id="ne-date" value="${iso}">`)}
           ${field('Hashtag (optional)', '<input class="inp" id="ne-tag" placeholder="#AnnaAndBen">')}
           ${field('Copy theme & layout from', `<select class="inp" id="ne-copy"><option value="">Neutral defaults</option>${(await call('events:list')).map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('')}</select>`)}`,
    buttons: [{ label: 'Cancel', value: null }, {
      label: 'Create', primary: true,
      value: (b) => ({ name: b.querySelector('#ne-name').value.trim(), date: b.querySelector('#ne-date').value, hashtag: b.querySelector('#ne-tag').value.trim(), copy: b.querySelector('#ne-copy').value }),
    }],
  });
  if (!data) return;
  if (!data.name) { toast('Please enter an event name', 'error'); return; }
  let extra = {};
  if (data.copy) {
    const src = await call('events:get', data.copy);
    extra = { theme: { ...src.theme, logo: null, backgroundImage: null, customFonts: [] }, templateIds: src.templateIds, consumables: { stock: src.consumables.stock, trayCapacity: src.consumables.trayCapacity, inkPerCassette: src.consumables.inkPerCassette, lowWarn: src.consumables.lowWarn } };
  } else {
    const templates = await call('templates:list');
    extra = { templateIds: templates.filter((t) => t.builtin).slice(0, 1).map((t) => t.id) };
  }
  const ev = await call('events:create', { name: data.name, date: data.date, hashtag: data.hashtag, ...extra });
  editingId = ev.id;
  await call('events:activate', ev.id);
  ctx.state = await call('app:state');
  toast('Event created and set as active', 'ok');
  render(root, ctx);
}

function renderFirst(root, ctx) {
  root.innerHTML = `
    <div class="page-head"><h1>Event setup</h1></div>
    <div class="panel stack" style="max-width:560px">
      <h2>Create your first event</h2>
      <p class="muted">Each event gets its own folder (Events/&lt;event name&gt;), theme, layouts and paper counter.</p>
      <div><button class="btn primary big" id="first-new">+ New event</button></div>
    </div>`;
  $('#first-new').addEventListener('click', () => newEvent(root, ctx));
}

export function onState() { /* page re-renders on demand */ }
