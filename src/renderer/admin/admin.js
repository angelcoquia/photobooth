// Admin panel shell: PIN lock, navigation, live state, dashboard and help pages.
import { $, $$, esc, call, toast, confirmBox, fmtTime } from './ui.js';
import { calibrationGrid, canvasToBytes } from '../shared/compositor.js';
import * as eventPage from './page-event.js';
import * as templatesPage from './page-templates.js';
import * as galleryPage from './page-gallery.js';
import * as settingsPage from './page-settings.js';

const ctx = { state: null, config: null, page: 'dashboard' };
window.__admin = ctx;

const pages = {
  dashboard: { render: renderDashboard, onState: renderDashboard },
  event: eventPage,
  templates: templatesPage,
  gallery: galleryPage,
  settings: settingsPage,
  help: { render: renderHelp },
};

// ------------------------------------------------------------------ lock

async function initLock() {
  const cfg = await call('config:get');
  $('#pin-default-hint').hidden = !cfg.admin.pinIsDefault;
  const pin = $('#pin');
  pin.focus();
  const tryUnlock = async () => {
    const ok = await call('admin:unlock', pin.value);
    if (ok) { $('#lock').remove(); $('#app').hidden = false; start(); }
    else { $('#pin-err').textContent = 'Wrong PIN'; pin.value = ''; pin.focus(); }
  };
  $('#lock-ok').addEventListener('click', tryUnlock);
  pin.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') tryUnlock();
    if (e.key === 'Escape') call('admin:close');
  });
  $('#lock-cancel').addEventListener('click', () => call('admin:close'));
}

// ------------------------------------------------------------------ shell

async function start() {
  ctx.config = await call('config:get');
  ctx.state = await call('app:state');
  window.booth.on('state', (s) => {
    ctx.state = s;
    const p = pages[ctx.page];
    if (p.onState) p.onState($('#page'), ctx);
  });
  window.booth.on('config', (c) => { ctx.config = c; });
  window.booth.on('print:update', (q) => {
    if (!ctx.state) return;
    ctx.state.print = q;
    const p = pages[ctx.page];
    if (p.onPrint) p.onPrint($('#page'), ctx);
    else if (ctx.page === 'dashboard') renderDashboard($('#page'), ctx);
  });
  window.booth.on('camera:status', (c) => {
    if (!ctx.state) return;
    ctx.state.camera = c;
    if (ctx.page === 'dashboard') renderDashboard($('#page'), ctx);
  });
  for (const b of $$('#nav [data-page]')) b.addEventListener('click', () => go(b.dataset.page));
  $('#btn-back').addEventListener('click', () => call('admin:close'));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.querySelector('.modal-back') && !e.target.closest('input,select,textarea')) call('admin:close');
  });
  ctx.go = go;
  go(ctx.state.event ? 'dashboard' : 'event');
}

async function go(page, opts) {
  if (ctx.leaveGuard && !(await ctx.leaveGuard())) return;
  ctx.leaveGuard = null;
  ctx.page = page;
  for (const b of $$('#nav [data-page]')) b.classList.toggle('active', b.dataset.page === page);
  const root = $('#page');
  root.innerHTML = '';
  root.scrollTop = 0;
  try {
    await pages[page].render(root, ctx, opts);
  } catch (err) {
    root.innerHTML = `<div class="alert error">Could not open this page: ${esc(err.message)}</div>`;
    window.booth.log('error', err.stack || err.message);
  }
}

// ------------------------------------------------------------------ dashboard

function level(ok, warn) { return ok ? 'ok' : warn ? 'warn' : 'error'; }

function renderDashboard(root, c) {
  const s = c.state;
  const ev = s.event;
  const cam = s.camera || {};
  const pq = s.print || {};
  const ps = pq.printerState || {};
  const cons = ev ? ev.consumables : null;
  const pct = (a, b) => Math.max(0, Math.min(100, Math.round((a / Math.max(1, b)) * 100)));
  const meter = (val, max, lowAt) => `<div class="meter ${val <= 0 ? 'error' : val <= lowAt ? 'warn' : ''}"><div style="width:${pct(val, max)}%"></div></div>`;
  const stockLeft = cons ? cons.stock - cons.used : 0;
  const warnings = (ev && ev.warnings) || [];
  const isDemoCam = c.config.camera.driver === 'demo';

  root.innerHTML = `
    <div class="page-head">
      <h1>Dashboard</h1>
      ${s.live ? '<span class="badge live">LIVE</span>' : '<span class="badge">Not live</span>'}
      ${s.paused ? '<span class="badge warn">Paused</span>' : ''}
      ${ev ? `<button class="btn" id="d-pause">${s.paused ? 'Resume booth' : 'Pause booth'}</button>` : ''}
      ${ev ? (s.live ? '<button class="btn danger" id="d-stop">End live mode</button>' : '<button class="btn live big" id="d-live">Go live</button>') : '<button class="btn primary" id="d-new">Set up an event</button>'}
    </div>
    ${warnings.length ? `<div class="stack" style="margin-bottom:16px">${warnings.map((w) => `<div class="alert ${w.level === 'error' ? 'error' : w.level === 'info' ? 'info' : ''}">${esc(w.text)}</div>`).join('')}</div>` : ''}
    ${cam.lowBattery ? '<div class="alert" style="margin-bottom:16px">Camera battery is low: swap in a charged battery at the next quiet moment.</div>' : ''}
    <div class="grid c4" style="margin-bottom:16px">
      <div class="panel"><div class="muted small">Event</div><div class="big-num" style="font-size:20px">${ev ? esc(ev.name) : 'None'}</div><div class="muted small">${ev ? esc(ev.date) : 'Create one in Event setup'}</div></div>
      <div class="panel"><div class="muted small">Sessions</div><div class="big-num">${ev ? ev.stats.sessions : 0}</div></div>
      <div class="panel"><div class="muted small">Prints</div><div class="big-num">${ev ? ev.stats.prints : 0}${ev && ev.printLimit ? `<span class="muted" style="font-size:16px"> / ${ev.printLimit}</span>` : ''}</div></div>
      <div class="panel"><div class="muted small">Paper left (stock)</div><div class="big-num">${ev ? stockLeft : '-'}</div></div>
    </div>
    <div class="grid c3">
      <div class="panel">
        <h2>Camera <span class="spacer"></span><button class="btn sm" id="d-cam-reconnect">Reconnect</button></h2>
        <div class="stack">
          <div class="status-line"><span class="dot ${level(cam.state === 'connected', cam.state === 'connecting')}"></span>${esc(cam.state || 'unknown')}</div>
          <div class="muted">${esc(cam.message || '')}</div>
          <div>Battery: <b>${cam.battery == null ? 'not reported' : `${cam.battery}%`}</b> ${cam.lowBattery ? '<span class="badge warn">low</span>' : ''}</div>
          ${isDemoCam ? `<div class="row"><span class="muted small">Demo:</span>
            <button class="btn sm" data-sim="disconnect">Unplug</button><button class="btn sm" data-sim="reconnect">Replug</button>
            <button class="btn sm" data-sim="lowBattery">Low battery</button><button class="btn sm" data-sim="fullBattery">Full battery</button></div>` : ''}
        </div>
      </div>
      <div class="panel">
        <h2>Printer <span class="spacer"></span><button class="btn sm" id="d-test">Test print</button></h2>
        <div class="stack">
          <div class="status-line"><span class="dot ${ps.problem ? 'error' : pq.busy ? 'info' : 'ok'}"></span>${esc(pq.printer === '__file__' ? 'Print to file (demo)' : pq.printer || 'No printer selected')}</div>
          <div class="muted">${esc(ps.problem || (pq.busy ? `Busy: ${pq.queued} waiting` : ps.printerStatus || 'Ready'))}</div>
          <div class="row"><button class="btn sm" id="d-pq-pause">${pq.paused ? 'Resume queue' : 'Pause queue'}</button><button class="btn sm" id="d-pq-clear">Clear finished</button><button class="btn sm" id="d-pq-refresh">Refresh status</button></div>
        </div>
      </div>
      <div class="panel">
        <h2>Paper &amp; ink</h2>
        ${cons ? `<div class="stack">
          <div class="row" style="justify-content:space-between"><span>Tray</span><b>${cons.tray} / ${cons.trayCapacity}</b></div>${meter(cons.tray, cons.trayCapacity, cons.lowWarn)}
          <div class="row" style="justify-content:space-between"><span>Ink cassette</span><b>${cons.ink} / ${cons.inkPerCassette}</b></div>${meter(cons.ink, cons.inkPerCassette, cons.lowWarn)}
          <div class="row" style="justify-content:space-between"><span>Stock</span><b>${stockLeft} / ${cons.stock}</b></div>${meter(stockLeft, cons.stock, cons.lowWarn * 2)}
          <div class="row"><button class="btn sm" data-cons="refillTray">Tray refilled</button><button class="btn sm" data-cons="newInk">New ink cassette</button><button class="btn sm" data-cons="setStock">Set stock…</button></div>
        </div>` : '<div class="muted">No event selected</div>'}
      </div>
      <div class="panel" style="grid-column: span 2">
        <h2>Print queue</h2>
        <div class="list" id="d-queue">${queueHtml(pq)}</div>
      </div>
      <div class="panel">
        <h2>Sharing</h2>
        <div class="stack">
          <div class="status-line"><span class="dot ${s.sharing.mode === 'none' ? '' : s.sharing.ok ? 'ok' : 'warn'}"></span>${s.sharing.mode === 'qr' ? 'QR to local gallery' : 'Off'}</div>
          <div class="muted" style="word-break:break-all">${esc(s.sharing.message || '')}</div>
          ${s.sharing.mode === 'qr' && s.sharing.ok && !s.sharing.hotspot ? '<div class="alert">Windows Mobile Hotspot not detected (192.168.137.1). Guests must be on the same Wi-Fi as this laptop.</div>' : ''}
        </div>
      </div>
    </div>`;

  const on = (id, fn) => { const el = root.querySelector(id); if (el) el.addEventListener('click', fn); };
  on('#d-live', async () => { await call('app:setLive', true); toast('Booth is live', 'ok'); });
  on('#d-stop', async () => { if (await confirmBox('End live mode?', 'Guests will see the "not live" screen.', { ok: 'End live mode' })) call('app:setLive', false); });
  on('#d-pause', () => call('app:setPaused', !s.paused));
  on('#d-new', () => go('event'));
  on('#d-cam-reconnect', () => call('camera:reconnect'));
  on('#d-test', () => testPrint());
  on('#d-pq-pause', () => call('print:pause', !pq.paused));
  on('#d-pq-clear', () => call('print:clear'));
  on('#d-pq-refresh', () => call('print:refreshStatus'));
  for (const b of $$('[data-sim]', root)) b.addEventListener('click', () => call('camera:simulate', b.dataset.sim));
  for (const b of $$('[data-cons]', root)) b.addEventListener('click', () => consumable(b.dataset.cons, ev));
  bindQueueButtons(root);
}

function queueHtml(pq) {
  const jobs = (pq.jobs || []).slice(0, 25);
  if (!jobs.length) return '<div class="muted">No print jobs yet</div>';
  const badge = { done: 'ok', printing: 'info', queued: '', failed: 'error', interrupted: 'warn', cancelled: '' };
  return jobs.map((j) => `
    <div class="list-item">
      <span class="badge ${badge[j.status] || ''}">${esc(j.status)}</span>
      <span class="grow" title="${esc(j.error || j.warning || '')}">${esc(j.label || j.sessionId || j.kind)} ${j.copies > 1 ? `(copy ${j.copy}/${j.copies})` : ''}
        <span class="muted small">${esc(fmtTime(j.createdAt))} ${j.error ? `- ${esc(j.error)}` : j.status === 'printing' ? `- ${esc(j.message || '')}${j.warning ? ` (${esc(j.warning)})` : ''}` : ''}</span></span>
      ${['failed', 'interrupted', 'cancelled'].includes(j.status) ? `<button class="btn sm" data-retry="${j.id}">Retry</button>` : ''}
      ${['queued', 'failed', 'interrupted'].includes(j.status) ? `<button class="btn sm danger" data-cancel="${j.id}">Cancel</button>` : ''}
    </div>`).join('');
}

function bindQueueButtons(root) {
  for (const b of $$('[data-retry]', root)) b.addEventListener('click', () => call('print:retry', b.dataset.retry));
  for (const b of $$('[data-cancel]', root)) b.addEventListener('click', () => call('print:cancel', b.dataset.cancel));
}

async function consumable(action, ev) {
  if (action === 'setStock') {
    const { modal } = await import('./ui.js');
    const v = await modal({
      title: 'Paper stock for this event',
      body: '<label class="field"><span class="label">Sheets available in total (e.g. 54 or 108)</span><input class="inp" type="number" id="stock-in" min="0"></label>',
      buttons: [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, value: (b) => b.querySelector('#stock-in').value }],
      onOpen: (b) => { b.querySelector('#stock-in').value = ev.consumables.stock; },
    });
    if (v !== null && v !== '') await call('events:consumables', ev.id, 'setStock', Number(v));
    return;
  }
  await call('events:consumables', ev.id, action);
  toast(action === 'refillTray' ? 'Tray counter reset' : 'Ink counter reset', 'ok');
}

export async function testPrint() {
  const canvas = calibrationGrid();
  const bytes = await canvasToBytes(canvas, 'image/png');
  await call('print:test', bytes);
  toast('Test print queued', 'ok');
}
ctx.testPrint = testPrint;

// ------------------------------------------------------------------ help

async function renderHelp(root) {
  const info = await call('app:info');
  const logs = await call('app:logs');
  root.innerHTML = `
    <div class="page-head"><h1>Help &amp; logs</h1>
      <button class="btn" id="h-docs">Open guides (README, checklist, Canva guide)</button><button class="btn" id="h-logs">Open log folder</button><button class="btn" id="h-data">Open data folder</button></div>
    <div class="grid c2">
      <div class="panel stack">
        <h2>Keyboard</h2>
        <div><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd> open this admin panel (from the guest screen)</div>
        <div><kbd>Space</kbd>/<kbd>Enter</kbd> start, print, confirm (configurable in Settings &gt; Guest flow)</div>
        <div><kbd>R</kbd> retake on the review screen, <kbd>Esc</kbd> back/cancel</div>
        <div><kbd>←</kbd><kbd>→</kbd> or <kbd>1</kbd>-<kbd>4</kbd> choose layout</div>
        <h2 style="margin-top:10px">Windows Mobile Hotspot (guest downloads)</h2>
        <ol class="muted" style="margin:0;padding-left:18px">
          <li>Settings &gt; Network &amp; internet &gt; Mobile hotspot.</li>
          <li>Edit: set a network name (e.g. <i>PhotoBooth</i>) and password, band 2.4 GHz for older phones.</li>
          <li>Turn Mobile hotspot <b>On</b>. Set "Power saving" off so it doesn't switch itself off.</li>
          <li>Enter the same name/password in Settings &gt; Sharing so guests get a "join Wi-Fi" QR.</li>
          <li>The gallery address becomes http://192.168.137.1:8080. If Windows asks about the firewall, allow <b>Private</b> networks.</li>
        </ol>
        <div class="alert info">Windows may refuse to start the hotspot with no internet connection. See README "Hotspot without internet" (loopback adapter trick, or use a small travel router).</div>
      </div>
      <div class="panel stack">
        <h2>About</h2>
        <div>Version ${esc(info.version)} · Electron ${esc(info.electron)} · ${esc(info.platform)}</div>
        <div class="muted small">Data: ${esc(info.dataDir)}</div>
        <div class="muted small">Log: ${esc(info.logFile)}</div>
        <h2 style="margin-top:8px">Recent log</h2>
        <div class="logbox" id="h-logbox">${esc(logs.slice(-200).join('\n'))}</div>
      </div>
    </div>`;
  $('#h-docs').addEventListener('click', () => call('app:openDocs'));
  $('#h-logs').addEventListener('click', () => call('app:openPath', 'logs'));
  $('#h-data').addEventListener('click', () => call('app:openPath', 'data'));
  const lb = $('#h-logbox');
  lb.scrollTop = lb.scrollHeight;
}

initLock();
