// Guest kiosk flow: attract -> (choose layout) -> countdown/capture xN -> review -> print/share -> thank you.
// Every step is keyboard driven (with on-screen key hints) and also works with mouse clicks.
// Nothing here may throw to the guest: errors become friendly messages and the booth recovers.
import { CameraClient } from '../shared/camera-client.js';
import { compose, canvasToBytes, loadImage, formatDate } from '../shared/compositor.js';
import { applyTheme } from '../shared/theme.js';
import * as sound from '../shared/sound.js';

const $ = (id) => document.getElementById(id);
const booth = window.booth;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cfg = null;
let appState = null;
let allTemplates = [];
let eventTemplates = [];
let previews = new Map(); // template id -> data url
let current = null; // current screen name
let screenSince = 0;
let flowToken = 0; // bumps to cancel any running async flow
let session = null; // { id, token, template, shots: [] , retakesUsed, printInfo }
let chooseIndex = 0;
let idleTimer = null;
let reviewTimer = null;
let doneTimer = null;
let printJobIds = [];
let lastEventSig = '';

const cam = new CameraClient({ onStatus: () => updateOperatorStatus() });

// ------------------------------------------------------------------ helpers

function keyLabel(code) {
  const map = { Space: 'SPACE', Enter: 'ENTER', NumpadEnter: 'ENTER', Escape: 'ESC', Backspace: 'BACKSPACE', PageDown: 'PG DN', PageUp: 'PG UP' };
  if (map[code]) return map[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  return code.toUpperCase();
}

function show(name) {
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('active', s.id === `screen-${name}`);
  current = name;
  screenSince = Date.now();
}

function toast(text, ms = 3500) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}

function clearTimers() {
  clearTimeout(idleTimer);
  clearTimeout(reviewTimer);
  clearTimeout(doneTimer);
}

function armIdle(sec, fn) {
  clearTimeout(idleTimer);
  if (sec > 0) idleTimer = setTimeout(fn, sec * 1000);
}

function live() {
  return appState && appState.live && appState.event;
}

function cameraReady() {
  const c = appState && appState.camera;
  if (!c) return false;
  if (c.rendererSide) return cam.stream && cam.stream.active;
  return c.state === 'connected';
}

function log(...a) { booth.log('info', ...a); }

// ------------------------------------------------------------------ setup / state

async function loadConfig() {
  cfg = await booth.call('config:get');
  sound.configureSound(cfg.flow);
  document.body.classList.toggle('no-hints', !cfg.flow.showKeyHints);
  await cam.configure(cfg.camera);
  updateKeyHints();
  $('operator-status').hidden = !cfg.flow.showOperatorStatus;
}

async function loadEventStuff() {
  const ev = appState && appState.event;
  const sig = ev ? JSON.stringify([ev.id, ev.templateIds, ev.theme, ev.name, ev.date, ev.hashtag, ev.logoUrl, ev.backgroundUrl]) : '';
  if (sig === lastEventSig) return;
  lastEventSig = sig;
  await applyTheme(ev);
  allTemplates = await booth.call('templates:list').catch(() => []);
  eventTemplates = ev ? window.BoothPackage.packageTemplates(ev.templateIds.map((id) => allTemplates.find((t) => t.id === id))) : [];
  previews = new Map();
  renderAttract();
  // pre-render layout previews in the background
  for (const t of eventTemplates) {
    compose(t, [], { event: ev, placeholders: true }).then((c) => previews.set(t.id, c.toDataURL('image/jpeg', 0.82))).catch(() => {});
  }
}

function renderAttract() {
  const ev = appState && appState.event;
  if (!ev) return;
  const t = ev.theme;
  $('attract-title').textContent = t.attractTitle || ev.name;
  $('attract-subtitle').textContent = t.attractSubtitle || '';
  $('attract-subtitle').hidden = !t.attractSubtitle;
  $('attract-date').textContent = ev.date ? formatDate(ev.date) + (ev.hashtag ? `  ·  ${ev.hashtag.startsWith('#') ? '' : '#'}${ev.hashtag}` : '') : '';
  $('attract-hint').textContent = t.attractHint || `Press ${keyLabel(cfg.flow.shutterKeys[0])} to start`;
  const logo = $('attract-logo');
  if (ev.logoUrl) { logo.src = ev.logoUrl; logo.hidden = false; } else logo.hidden = true;
  $('done-title').textContent = t.thankYouTitle || 'Thank you!';
}

function updateKeyHints() {
  const shut = keyLabel(cfg.flow.shutterKeys[0] || 'Space');
  $('btn-print-key').textContent = shut;
  $('done-key').textContent = shut;
  $('btn-retake-key').textContent = keyLabel(cfg.flow.retakeKey || 'KeyR');
  $('choose-hints').innerHTML = `<span><kbd>←</kbd><kbd>→</kbd> choose</span><span><kbd>${shut}</kbd> select</span><span><kbd>${keyLabel(cfg.flow.cancelKey || 'Escape')}</kbd> back</span>`;
}

function updateAttractReady() {
  if (current !== 'attract') return;
  const ready = cameraReady();
  $('attract-start').disabled = !ready;
  $('attract-wait').hidden = ready;
}

function updateOperatorStatus() {
  const el = $('operator-status');
  if (!appState || !cfg || !cfg.flow.showOperatorStatus) { el.innerHTML = ''; return; }
  const dots = [];
  const c = appState.camera || {};
  dots.push({ level: c.state === 'connected' ? (c.lowBattery ? 'warn' : 'ok') : c.state === 'connecting' ? 'warn' : 'error', title: `Camera: ${c.message || c.state}${c.battery != null ? ` (battery ${c.battery}%)` : ''}` });
  const p = appState.print || {};
  const ps = p.printerState || {};
  dots.push({ level: ps.problem ? 'error' : 'ok', title: `Printer: ${ps.problem || ps.printerStatus || 'ok'}${p.queued ? `, ${p.queued} queued` : ''}` });
  const w = (appState.event && appState.event.warnings) || [];
  if (w.length) dots.push({ level: w.some((x) => x.level === 'error') ? 'error' : 'warn', title: w.map((x) => x.text).join(' | ') });
  const sh = appState.sharing || {};
  if (sh.mode && sh.mode !== 'none' && !sh.ok) dots.push({ level: 'warn', title: `Sharing: ${sh.message}` });
  el.innerHTML = dots.map((d) => `<div class="dot ${d.level === 'ok' ? '' : d.level}" title="${d.title.replace(/"/g, '&quot;')}"></div>`).join('');
}

async function onState(s) {
  const wasLive = live();
  appState = s;
  await loadEventStuff();
  updateOperatorStatus();
  if (!live()) {
    if (wasLive || current !== 'setup') { abortFlow(); show('setup'); }
    return;
  }
  if (!wasLive || current === 'setup') { goAttract(); return; }
  if (s.paused && current === 'attract') show('paused');
  else if (!s.paused && current === 'paused') goAttract();
  updateAttractReady();
}

// ------------------------------------------------------------------ flow

function abortFlow() {
  flowToken++;
  clearTimers();
  cam.stopPreview();
  if (session && !session.final) booth.call('session:abandon', session.id).catch(() => {});
  session = null;
}

function goAttract() {
  abortFlow();
  if (!live()) { show('setup'); return; }
  if (appState.paused) { show('paused'); return; }
  renderAttract();
  show('attract');
  updateAttractReady();
  if (cfg.camera.keepLiveViewOnAttract) cam.startPreview();
}

async function startSession() {
  if (!live() || appState.paused) return;
  if (!cameraReady()) { toast('One moment, the camera is getting ready…'); return; }
  if (!eventTemplates.length) { toast('No layouts enabled for this event'); return; }
  sound.beep(700, 80);
  if (eventTemplates.length > 1) goChoose();
  else beginSession(eventTemplates[0]);
}

function goChoose() {
  chooseIndex = 0;
  const box = $('layouts');
  box.innerHTML = '';
  box.style.setProperty('--n', String(Math.max(1, eventTemplates.length)));
  eventTemplates.forEach((t, i) => {
    const card = document.createElement('div');
    card.className = 'layout-card';
    card.dataset.index = i;
    const img = document.createElement('img');
    img.src = previews.get(t.id) || '';
    if (!img.src) compose(t, [], { event: appState.event, placeholders: true }).then((c) => { img.src = c.toDataURL('image/jpeg', 0.8); });
    card.append(img);
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = t.name;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${t.shots} photo${t.shots === 1 ? '' : 's'}`;
    const num = document.createElement('div');
    num.className = 'num';
    num.innerHTML = `<kbd>${i + 1}</kbd>`;
    card.append(name, meta, num);
    card.addEventListener('click', () => { chooseIndex = i; highlightChoice(); confirmChoice(); });
    box.append(card);
  });
  highlightChoice();
  show('choose');
  armIdle(cfg.flow.sessionTimeoutSec, goAttract);
}

function highlightChoice() {
  document.querySelectorAll('.layout-card').forEach((c, i) => c.classList.toggle('selected', i === chooseIndex));
}

function confirmChoice() {
  const t = eventTemplates[chooseIndex];
  if (t) beginSession(t);
}

async function beginSession(template) {
  clearTimers();
  const token = ++flowToken;
  try {
    const s = await booth.call('session:start', template.id);
    if (token !== flowToken) return;
    session = { id: s.id, token: s.token, template, shots: [], retakesUsed: 0, final: null };
    log(`Session ${s.id} started with template ${template.id}`);
    await shootAll(token);
  } catch (err) {
    if (token !== flowToken) return;
    showError(err.message);
  }
}

function slotForShot(t, i) {
  return t.slots.find((s) => s.shot === i) || { w: 3, h: 2, focusX: 0.5, focusY: 0.5 };
}

function layoutPreview(slot) {
  const wrap = $('preview-wrap').getBoundingClientRect();
  const aspect = slot.w / slot.h;
  let w = wrap.width * 0.94;
  let h = w / aspect;
  if (h > wrap.height * 0.98) { h = wrap.height * 0.98; w = h * aspect; }
  const f = $('preview-frame');
  f.style.width = `${Math.round(w)}px`;
  f.style.height = `${Math.round(h)}px`;
  cam.setFocus(slot.focusX, slot.focusY);
}

function renderFilmstrip(currentIdx) {
  const n = session.template.shots;
  const strip = $('filmstrip');
  strip.innerHTML = '';
  for (let i = 0; i < n; i++) {
    const d = document.createElement('div');
    d.className = `thumb${i === currentIdx ? ' current' : ''}`;
    const sl = slotForShot(session.template, i);
    d.style.aspectRatio = `${sl.w} / ${sl.h}`;
    if (session.shots[i]) {
      const img = document.createElement('img');
      img.src = session.shots[i].url;
      d.append(img);
    }
    strip.append(d);
  }
}

async function shootAll(token) {
  const t = session.template;
  session.shots = [];
  show('shoot');
  cam.attach($('preview'));
  await cam.startPreview();
  for (let i = 0; i < t.shots; i++) {
    if (token !== flowToken) return;
    $('shot-counter').textContent = t.shots > 1 ? `Photo ${i + 1} of ${t.shots}` : 'Get ready';
    layoutPreview(slotForShot(t, i));
    renderFilmstrip(i);
    const secs = i === 0 ? cfg.flow.firstCountdownSec : cfg.flow.countdownSec;
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      if (attempt > 0) {
        setPreviewMsg("Oops, the camera didn't fire. Let's try again!");
        await sleep(1800);
        setPreviewMsg(null);
      }
      await countdown(secs, token);
      if (token !== flowToken) return;
      try {
        const shot = await takePhoto(i);
        if (token !== flowToken) return;
        session.shots[i] = shot;
        ok = true;
      } catch (err) {
        booth.log('error', `capture failed: ${err.message}`);
        if (token !== flowToken) return;
        if (attempt === 2) { showError('The camera is having trouble. Please ask the booth attendant.', { resumeShot: i }); return; }
      }
    }
    renderFilmstrip(i + 1 < t.shots ? i + 1 : -1);
    if (i + 1 < t.shots) await sleep(cfg.flow.betweenShotsSec * 1000);
  }
  if (token !== flowToken) return;
  if (!cfg.camera.keepLiveViewOnAttract) cam.stopPreview();
  await finishShots(token);
}

function setPreviewMsg(text) {
  const m = $('preview-msg');
  m.hidden = !text;
  m.textContent = text || '';
}

async function countdown(secs, token) {
  const el = $('countdown');
  for (let n = Math.round(secs); n > 0; n--) {
    if (token !== flowToken) return;
    el.innerHTML = `<span class="n">${n}</span>`;
    sound.beep(n === 1 ? 990 : 760, n === 1 ? 220 : 140);
    await sleep(1000);
  }
  el.innerHTML = '';
}

async function takePhoto(index) {
  const flash = $('flash');
  if (cfg.flow.flash) { flash.classList.remove('go'); void flash.offsetWidth; flash.classList.add('go'); }
  sound.shutter();
  setPreviewMsg(null);
  const slow = setTimeout(() => setPreviewMsg('Hold on…'), 1200);
  try {
    return await cam.capture(session.id, index);
  } finally {
    clearTimeout(slow);
    setPreviewMsg(null);
  }
}

async function finishShots(token) {
  show('processing');
  try {
    const t = session.template;
    const imgs = [];
    for (let i = 0; i < t.shots; i++) imgs[i] = await loadImage(session.shots[i].url);
    const finalCanvas = await compose(t, imgs, { event: appState.event });
    const finalBytes = await canvasToBytes(finalCanvas, 'image/jpeg', 0.95);
    let printBytes = null;
    if (cfg.printer.printCutGuides && t.cutGuides && t.cutGuides.length) {
      printBytes = await canvasToBytes(await compose(t, imgs, { event: appState.event, cutGuides: true }), 'image/jpeg', 0.95);
    }
    if (token !== flowToken) return;
    const saved = await booth.call('session:saveFinal', session.id, finalBytes, printBytes);
    session.final = saved.finalUrl;
    $('review-img').src = URL.createObjectURL(new Blob([finalBytes], { type: 'image/jpeg' }));
    if (token !== flowToken) return;
    goReview();
  } catch (err) {
    showError(`Could not build your photo (${err.message}). Your photos are saved.`);
  }
}

function printAvailability() {
  const ev = appState.event;
  if (!cfg.printer.name) return { can: false, why: '' };
  if (!(cfg.flow.copiesPerSession > 0)) return { can: false, why: '' };
  if (ev.printLimit && (ev.stats.prints || 0) >= ev.printLimit) return { can: false, why: 'Printing has finished for this event.' };
  return { can: true };
}

function retakesLeft() {
  const r = Number(cfg.flow.retakes);
  if (r < 0) return Infinity;
  return Math.max(0, r - session.retakesUsed);
}

function goReview() {
  const pa = printAvailability();
  const left = retakesLeft();
  $('btn-print-label').textContent = pa.can ? (cfg.flow.copiesPerSession > 1 ? `Print ${cfg.flow.copiesPerSession}` : 'Print') : 'Done';
  $('btn-print').disabled = false;
  $('btn-retake').hidden = left <= 0;
  $('btn-retake').disabled = false;
  const notes = [];
  if (pa.why) notes.push(pa.why);
  if (left > 0 && left !== Infinity) notes.push(`${left} retake${left === 1 ? '' : 's'} left`);
  $('review-note').textContent = notes.join(' · ');
  show('review');
  const secs = cfg.flow.reviewTimeoutSec;
  const bar = $('review-timeout');
  bar.style.transition = 'none';
  bar.style.transform = 'scaleX(1)';
  void bar.offsetWidth;
  if (secs > 0) {
    bar.style.transition = `transform ${secs}s linear`;
    bar.style.transform = 'scaleX(0)';
    clearTimeout(reviewTimer);
    reviewTimer = setTimeout(() => {
      if (current !== 'review') return;
      log('Review timed out ->', cfg.flow.reviewTimeoutAction);
      if (cfg.flow.reviewTimeoutAction === 'print') doPrint(); else goDone({ printed: false });
    }, secs * 1000);
  }
}

async function doRetake() {
  if (current !== 'review' || retakesLeft() <= 0) return;
  clearTimeout(reviewTimer);
  $('btn-retake').disabled = true;
  session.retakesUsed++;
  await booth.call('session:retake', session.id).catch(() => {});
  session.final = null;
  const token = ++flowToken;
  await shootAll(token);
}

async function doPrint() {
  if (current !== 'review' || $('btn-print').disabled) return;
  clearTimeout(reviewTimer);
  $('btn-print').disabled = true;
  $('btn-retake').disabled = true;
  const pa = printAvailability();
  if (!pa.can) { goDone({ printed: false }); return; }
  try {
    const r = await booth.call('session:print', session.id);
    if (r.limitReached) goDone({ printed: false, note: 'Printing has finished for this event.' });
    else if (r.disabled) goDone({ printed: false });
    else { printJobIds = r.jobIds || []; goDone({ printed: true, position: r.position, etaSec: r.etaSec }); }
  } catch (err) {
    booth.log('error', `print failed: ${err.message}`);
    goDone({ printed: false, note: 'We could not print right now. The attendant can print it for you later.' });
  }
}

async function goDone({ printed, position, etaSec, note }) {
  clearTimers();
  const ev = appState.event;
  $('done-text').textContent = note || (printed ? ev.theme.thankYouText : 'Your photo has been saved.');
  updatePrintStatus(printed ? { position, etaSec } : null);
  if (!printed) printJobIds = [];
  const card = $('qr-card');
  card.hidden = true;
  let wait = cfg.flow.thankYouSec;
  if (cfg.sharing.mode === 'qr') {
    const info = await booth.call('session:shareInfo', session.id).catch(() => null);
    if (info && info.qrDataUrl) {
      card.innerHTML = '';
      if (info.wifiQrDataUrl) card.append(qrBlock(info.wifiQrDataUrl, '1. Join Wi-Fi', info.wifiName ? `${info.wifiName}${info.wifiPassword ? ` · ${info.wifiPassword}` : ''}` : ''));
      card.append(qrBlock(info.qrDataUrl, info.wifiQrDataUrl ? '2. Get your photo' : 'Scan to download', info.wifiQrDataUrl ? '' : info.wifiName ? `Wi-Fi: ${info.wifiName}` : ''));
      card.hidden = false;
      wait = Math.max(wait, 25);
    }
  }
  show('done');
  chimeOnce();
  doneTimer = setTimeout(goAttract, wait * 1000);
}

function qrBlock(src, label, sub) {
  const d = document.createElement('div');
  d.className = 'qr-block';
  d.innerHTML = '<img alt="QR code"><div class="qr-label"></div><div class="qr-sub"></div>';
  d.querySelector('img').src = src;
  d.querySelector('.qr-label').textContent = label;
  d.querySelector('.qr-sub').textContent = sub || '';
  return d;
}

function chimeOnce() { sound.chime(); }

function updatePrintStatus(info) {
  const el = $('print-status');
  if (!info && !printJobIds.length) { el.textContent = ''; return; }
  const q = appState.print || {};
  const jobs = (q.jobs || []).filter((j) => printJobIds.includes(j.id));
  if (jobs.length && jobs.every((j) => j.status === 'done')) { el.textContent = 'Printed! Grab it from the printer.'; return; }
  if (jobs.some((j) => j.status === 'failed' || j.status === 'interrupted')) { el.textContent = 'Print delayed: the attendant will help you.'; return; }
  if (jobs.some((j) => j.status === 'printing')) { el.textContent = 'Printing now… about a minute.'; return; }
  const open = (q.jobs || []).filter((j) => j.status === 'printing' || j.status === 'queued').reverse();
  const pos = open.findIndex((j) => printJobIds.includes(j.id));
  if (pos > 0) el.textContent = `You're #${pos + 1} in the print line (about ${Math.max(1, Math.round((pos + 1) * (cfg.printer.minSecondsPerPrint || 55) / 60))} min).`;
  else el.textContent = 'Printing now… about a minute.';
}

function showError(message, { resumeShot } = {}) {
  clearTimers();
  cam.stopPreview();
  $('error-text').textContent = message;
  show('error');
  showError.resume = resumeShot;
  armIdle(90, goAttract);
}

async function retryFromError() {
  if (!session) { goAttract(); return; }
  if (!cameraReady()) { toast('The camera is still reconnecting…'); return; }
  const token = ++flowToken;
  if (session.shots.length && showError.resume != null) {
    // resume the remaining shots
    const keep = session.shots.slice(0, showError.resume);
    session.shots = keep;
    await shootRemaining(token, showError.resume);
  } else {
    await shootAll(token);
  }
}

async function shootRemaining(token, from) {
  const t = session.template;
  show('shoot');
  cam.attach($('preview'));
  await cam.startPreview();
  for (let i = from; i < t.shots; i++) {
    if (token !== flowToken) return;
    $('shot-counter').textContent = `Photo ${i + 1} of ${t.shots}`;
    layoutPreview(slotForShot(t, i));
    renderFilmstrip(i);
    await countdown(cfg.flow.countdownSec, token);
    if (token !== flowToken) return;
    try {
      session.shots[i] = await takePhoto(i);
    } catch (err) {
      showError('The camera is having trouble. Please ask the booth attendant.', { resumeShot: i });
      return;
    }
    if (i + 1 < t.shots) await sleep(cfg.flow.betweenShotsSec * 1000);
  }
  cam.stopPreview();
  await finishShots(token);
}

// ------------------------------------------------------------------ input

function isShutter(code) { return (cfg.flow.shutterKeys || ['Space', 'Enter']).includes(code) || (code === 'NumpadEnter' && cfg.flow.shutterKeys.includes('Enter')); }

document.addEventListener('keydown', (e) => {
  if (!cfg) return;
  // Admin shortcut (also caught in the main process; opening twice just focuses the window)
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyA') { e.preventDefault(); booth.call('admin:open').catch(() => {}); return; }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  e.preventDefault();
  if (e.repeat) return;
  if (Date.now() - screenSince < 450) return; // debounce: no accidental double actions
  const code = e.code;
  const cancel = code === (cfg.flow.cancelKey || 'Escape');
  switch (current) {
    case 'attract':
      if (isShutter(code)) startSession();
      break;
    case 'choose': {
      armIdle(cfg.flow.sessionTimeoutSec, goAttract);
      const n = eventTemplates.length;
      if (code === 'ArrowRight' || code === 'ArrowDown') { chooseIndex = (chooseIndex + 1) % n; highlightChoice(); sound.beep(600, 40); }
      else if (code === 'ArrowLeft' || code === 'ArrowUp') { chooseIndex = (chooseIndex - 1 + n) % n; highlightChoice(); sound.beep(600, 40); }
      else if (/^(Digit|Numpad)[1-9]$/.test(code)) { const k = Number(code.slice(-1)) - 1; if (k < n) { chooseIndex = k; highlightChoice(); confirmChoice(); } }
      else if (isShutter(code)) confirmChoice();
      else if (cancel) goAttract();
      break;
    }
    case 'shoot':
      if (cancel) goAttract();
      break;
    case 'review':
      if (isShutter(code)) doPrint();
      else if (code === (cfg.flow.retakeKey || 'KeyR')) doRetake();
      break;
    case 'done':
      if (isShutter(code)) goAttract();
      break;
    case 'error':
      if (isShutter(code)) retryFromError();
      else if (cancel) goAttract();
      break;
    default:
      break;
  }
});

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-action]');
  if (!b || b.disabled) return;
  const a = b.dataset.action;
  if (a === 'start' && current === 'attract') startSession();
  else if (a === 'print') doPrint();
  else if (a === 'retake') doRetake();
  else if (a === 'finish' && current === 'done') goAttract();
});

// hide the mouse pointer when idle
let cursorTimer = null;
document.addEventListener('mousemove', () => {
  document.body.classList.remove('hide-cursor');
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => document.body.classList.add('hide-cursor'), 2500);
});
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('dragstart', (e) => e.preventDefault());
window.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });

window.addEventListener('error', (e) => booth.log('error', `guest error: ${e.message} @${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => booth.log('error', `guest unhandled: ${e.reason && (e.reason.stack || e.reason.message || e.reason)}`));

// ------------------------------------------------------------------ boot

booth.on('state', (s) => onState(s).catch((e) => booth.log('error', e.message)));
booth.on('config', async () => { await loadConfig(); if (current === 'attract') renderAttract(); });
booth.on('print:update', (q) => {
  if (appState) appState.print = q;
  updateOperatorStatus();
  if (current === 'done') updatePrintStatus(null);
});
booth.on('camera:status', (c) => {
  if (appState) appState.camera = c;
  updateOperatorStatus();
  updateAttractReady();
});

(async function boot() {
  await loadConfig();
  show('setup');
  const s = await booth.call('app:state');
  await onState(s);
  document.body.classList.add('hide-cursor');
  window.__boothReady = true;
})();
