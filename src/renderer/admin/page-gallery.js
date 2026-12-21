// Gallery: every session of an event, with reprint / rebuild / delete and ZIP export.
import { $, $$, esc, call, toast, modal, confirmBox, fmtTime } from './ui.js';
import { compose, canvasToBytes, loadImage } from '../shared/compositor.js';

let eventId = null;

export async function render(root, ctx) {
  const events = await call('events:list');
  if (!events.length) { root.innerHTML = '<div class="page-head"><h1>Gallery</h1></div><div class="muted">No events yet.</div>'; return; }
  if (!eventId || !events.some((e) => e.id === eventId)) eventId = (ctx.state.event && ctx.state.event.id) || events[0].id;
  const ev = events.find((e) => e.id === eventId);
  const sessions = await call('events:sessions', ev.id);
  const complete = sessions.filter((s) => s.status === 'complete').length;
  const incomplete = sessions.filter((s) => s.status === 'incomplete').length;
  root.innerHTML = `
    <div class="page-head">
      <h1>Gallery</h1>
      <select class="inp" id="g-pick" style="width:auto">${events.map((e) => `<option value="${esc(e.id)}" ${e.id === ev.id ? 'selected' : ''}>${esc(e.name)} (${esc(e.date)})</option>`).join('')}</select>
      <button class="btn" id="g-folder">Open folder</button>
      <button class="btn primary" id="g-zip">Export all as ZIP…</button>
    </div>
    <div class="grid c4" style="margin-bottom:16px">
      <div class="panel"><div class="muted small">Sessions</div><div class="big-num">${complete}</div></div>
      <div class="panel"><div class="muted small">Prints</div><div class="big-num">${ev.stats.prints}</div></div>
      <div class="panel"><div class="muted small">Paper left (stock)</div><div class="big-num">${ev.consumables.stock - ev.consumables.used}</div></div>
      <div class="panel"><div class="muted small">Interrupted sessions</div><div class="big-num">${incomplete}</div><div class="muted small">${incomplete ? 'Originals are safe: use Rebuild' : ''}</div></div>
    </div>
    <div class="cards" id="g-cards"></div>`;
  const box = $('#g-cards');
  if (!sessions.length) box.innerHTML = '<div class="muted">No sessions yet.</div>';
  for (const s of sessions) {
    const card = document.createElement('div');
    card.className = 'card session-card';
    const img = s.finalUrl || s.shotUrls.find(Boolean);
    const badge = s.status === 'complete' ? '' : `<span class="badge ${s.status === 'incomplete' ? 'warn' : ''}">${s.status}</span>`;
    card.innerHTML = `<div class="thumb">${img ? `<img loading="lazy" src="${esc(img)}">` : '<span class="muted">no photo</span>'}</div>
      <div class="body"><b>#${s.number || ''} ${esc(s.id)}</b><span class="muted small">${fmtTime(s.createdAt)} · ${s.shots.length} photo(s) · printed ${(s.prints || []).length}x ${badge}</span></div>
      <div class="actions">
        ${s.final ? '<button class="btn sm primary" data-a="reprint">Reprint</button>' : ''}
        ${s.shots.length ? '<button class="btn sm" data-a="rebuild">Rebuild</button>' : ''}
        ${s.finalUrl ? '<button class="btn sm" data-a="view">View</button>' : ''}
        <button class="btn sm danger" data-a="del">Delete</button>
      </div>`;
    card.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'reprint') {
        const copies = await modal({
          title: 'Reprint', body: '<label class="field"><span class="label">Copies</span><input class="inp" type="number" id="rp-n" min="1" max="10" value="1"></label>',
          buttons: [{ label: 'Cancel', value: null }, { label: 'Print', primary: true, value: (b) => Number(b.querySelector('#rp-n').value) || 1 }],
        });
        if (copies) { await call('print:reprint', ev.id, s.id, copies); toast('Reprint queued', 'ok'); }
      }
      if (a.dataset.a === 'rebuild') { await rebuild(ev, s); render(root, ctx); }
      if (a.dataset.a === 'view') modal({ title: s.id, wide: true, body: `<img src="${esc(s.finalUrl)}" style="max-width:100%;max-height:72vh;display:block;margin:auto">`, buttons: [{ label: 'Close', value: true, primary: true }] });
      if (a.dataset.a === 'del') {
        if (!(await confirmBox('Delete session?', `${s.id} will be moved to the Trash folder.`, { danger: true, ok: 'Delete' }))) return;
        await call('events:deleteSession', ev.id, s.id);
        render(root, ctx);
      }
    });
    box.append(card);
  }
  $('#g-pick').addEventListener('change', (e) => { eventId = e.target.value; render(root, ctx); });
  $('#g-folder').addEventListener('click', () => call('events:openFolder', ev.id));
  $('#g-zip').addEventListener('click', async () => {
    toast('Creating ZIP… this can take a minute for big events');
    const out = await call('events:exportZip', ev.id);
    if (out) toast(`ZIP saved: ${out}`, 'ok', 8000);
  });
}

/** Re-compose the final image from the saved originals (after a crash, or after editing the template). */
async function rebuild(ev, s) {
  const t = await call('templates:get', s.templateId);
  if (!t) { toast('The template of this session no longer exists', 'error'); return; }
  const imgs = [];
  for (let i = 0; i < t.shots; i++) imgs[i] = s.shotUrls[i] ? await loadImage(s.shotUrls[i]).catch(() => null) : null;
  if (imgs.some((x) => !x) && !(await confirmBox('Missing photos', 'Some photos of this session are missing; their slots will be empty. Continue?'))) return;
  const evFull = await call('events:get', ev.id);
  const cfg = await call('config:get');
  const finalBytes = await canvasToBytes(await compose(t, imgs, { event: evFull }), 'image/jpeg', 0.95);
  const printBytes = cfg.printer.printCutGuides && t.cutGuides && t.cutGuides.length
    ? await canvasToBytes(await compose(t, imgs, { event: evFull, cutGuides: true }), 'image/jpeg', 0.95) : null;
  await call('session:saveFinal', s.id, finalBytes, printBytes, ev.id);
  toast('Rebuilt', 'ok');
}

export function onState() {}
export { $$ };
