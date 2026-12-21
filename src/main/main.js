'use strict';
/**
 * PhotoBooth main process.
 * Windows: guest window (fullscreen kiosk on the chosen display) + admin window (PIN protected).
 * Everything works offline; all UI assets are served from the app via the booth:// protocol.
 */
const { app, BrowserWindow, ipcMain, protocol, net, screen, dialog, shell, powerSaveBlocker, session: electronSession } = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const logger = require('./logger');
const { Config } = require('./config');
const { EventStore } = require('./events');
const { TemplateStore } = require('./templates');
const { packageTemplates } = require('../renderer/shared/package.js');
const { CameraManager } = require('./camera');
const { PrintQueue, FILE_PRINTER } = require('./printer/queue');
const { WindowsPrinter } = require('./printer/drivers');
const { SharingManager } = require('./sharing');
const { exportEventZip } = require('./export-zip');
const { readJsonSync, writeFileAtomicSync, isInside, localDate, safeName } = require('./util');

const ARGS = process.argv.slice(1);
const FLAGS = {
  windowed: ARGS.includes('--windowed'),
  demo: ARGS.includes('--demo'),
  dev: ARGS.includes('--dev'),
  noWatchdog: ARGS.includes('--no-watchdog'),
  relaunched: ARGS.includes('--relaunched'),
};
const dataArg = ARGS.find((a) => a.startsWith('--data-dir='));
const userDataArg = ARGS.find((a) => a.startsWith('--user-data-dir='));
if (userDataArg) app.setPath('userData', path.resolve(userDataArg.split('=').slice(1).join('=')));

const ROOT = path.join(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT, 'src', 'renderer');
const ASSETS_DIR = path.join(ROOT, 'assets');
const STARTER_DIR = app.isPackaged && fs.existsSync(path.join(process.resourcesPath, 'starter-templates'))
  ? path.join(process.resourcesPath, 'starter-templates')
  : path.join(ASSETS_DIR, 'starter-templates');
const GUIDES_DIR = app.isPackaged && fs.existsSync(path.join(process.resourcesPath, 'sizing-guides'))
  ? path.join(process.resourcesPath, 'sizing-guides')
  : path.join(ASSETS_DIR, 'sizing-guides');
const DOCS_DIR = app.isPackaged && fs.existsSync(path.join(process.resourcesPath, 'docs'))
  ? path.join(process.resourcesPath, 'docs')
  : path.join(ROOT, 'docs');

protocol.registerSchemesAsPrivileged([
  { scheme: 'booth', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

// Only one booth at a time (a second launch just focuses the first).
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required'); // countdown beeps
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling');

let config, events, templates, camera, printQueue, sharing, log;
let guestWin = null;
let adminWin = null;
let quitting = false;
let powerBlockId = null;
let dataDir = null;
const stateFile = () => path.join(app.getPath('userData'), 'state.json');
let appState = { activeEventId: null, live: false, paused: false };

// ---------------------------------------------------------------- paths & urls

function dirs() {
  return {
    data: dataDir,
    events: path.join(dataDir, 'Events'),
    templates: path.join(dataDir, 'Templates'),
    logs: path.join(dataDir, 'Logs'),
    incoming: path.join(dataDir, '_incoming'),
    printToFile: path.join(dataDir, 'PrintToFile'),
    test: path.join(dataDir, '_test'),
  };
}

/** Convert an absolute path into a booth:// URL the renderer can load (same origin as the UI). */
function fileUrl(p, bust) {
  if (!p) return null;
  let url = null;
  if (isInside(dataDir, p)) url = 'booth://local/data/' + path.relative(dataDir, p).split(path.sep).map(encodeURIComponent).join('/');
  else if (isInside(ASSETS_DIR, p)) url = 'booth://local/assets/' + path.relative(ASSETS_DIR, p).split(path.sep).map(encodeURIComponent).join('/');
  if (url && bust) url += `?v=${bust}`;
  return url;
}

function decorateTemplate(t) {
  if (!t) return t;
  let v = '';
  try { v = t.overlayPath ? Math.round(fs.statSync(t.overlayPath).mtimeMs) : ''; } catch (_) {}
  return { ...t, overlayUrl: fileUrl(t.overlayPath, v) };
}

function decorateEvent(ev) {
  if (!ev) return ev;
  const a = (n) => fileUrl(events.assetPath(ev.id, n));
  return {
    ...ev,
    logoUrl: a(ev.theme.logo),
    backgroundUrl: a(ev.theme.backgroundImage),
    customFonts: (ev.theme.customFonts || []).map((f) => ({ ...f, url: a(f.file) })).filter((f) => f.url),
    warnings: events.consumableWarnings(ev),
  };
}

function decorateSession(s) {
  if (!s) return s;
  let v = '';
  try { v = s.final ? Math.round(fs.statSync(path.join(s.dir, s.final)).mtimeMs) : ''; } catch (_) {}
  return {
    ...s,
    finalUrl: s.final ? fileUrl(path.join(s.dir, s.final), v) : null,
    shotUrls: (s.shots || []).map((f) => (f ? fileUrl(path.join(s.dir, f)) : null)),
  };
}

// ---------------------------------------------------------------- protocol

function registerProtocol() {
  protocol.handle('booth', async (request) => {
    try {
      const u = new URL(request.url);
      const segs = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      const [area, ...rest] = segs;
      let base;
      if (area === 'app') base = RENDERER_DIR;
      else if (area === 'assets') base = ASSETS_DIR;
      else if (area === 'data') base = dataDir;
      else return new Response('Not found', { status: 404 });
      const file = path.join(base, ...rest);
      if (!isInside(base, file) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return new Response('Not found', { status: 404 });
      const res = await net.fetch(pathToFileURL(file).toString());
      const headers = new Headers(res.headers);
      headers.set('Cache-Control', area === 'data' ? 'no-cache' : 'no-store');
      headers.set('Access-Control-Allow-Origin', '*');
      const ext = path.extname(file).toLowerCase();
      const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
      if (types[ext]) headers.set('Content-Type', types[ext]);
      return new Response(res.body, { status: res.status, headers });
    } catch (e) {
      log.error('protocol error', request.url, e.message);
      return new Response('Error', { status: 500 });
    }
  });
}

// ---------------------------------------------------------------- state

function saveState() {
  writeFileAtomicSync(stateFile(), JSON.stringify(appState, null, 2));
}

function activeEvent() {
  return appState.activeEventId ? events.get(appState.activeEventId) : null;
}

function publicState() {
  const ev = activeEvent();
  return {
    live: appState.live && !!ev,
    paused: appState.paused,
    event: decorateEvent(ev),
    camera: camera.status,
    print: printQueue.snapshot(),
    sharing: sharing.status(),
    adminOpen: !!adminWin,
    flags: FLAGS,
    platform: process.platform,
  };
}

function broadcast(channel, payload) {
  for (const w of [guestWin, adminWin]) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

let stateTimer = null;
function pushState() {
  clearTimeout(stateTimer);
  stateTimer = setTimeout(() => broadcast('state', publicState()), 50);
}

async function setLive(live) {
  const ev = activeEvent();
  if (live && !ev) throw new Error('Choose or create an event first');
  if (live && (!ev.templateIds || !ev.templateIds.length)) throw new Error('Choose the layout (package) for this event first');
  appState.live = !!live;
  appState.paused = false;
  saveState();
  applyPowerBlock();
  await sharing.apply(config.get().sharing, appState.live);
  log.info(live ? `Event LIVE: ${ev.name}` : 'Event stopped');
  pushState();
  return publicState();
}

function applyPowerBlock() {
  const want = appState.live && config.get().system.preventSleep;
  if (want && powerBlockId === null) {
    powerBlockId = powerSaveBlocker.start('prevent-display-sleep');
    log.info('Sleep/screensaver blocked');
  } else if (!want && powerBlockId !== null) {
    powerSaveBlocker.stop(powerBlockId);
    powerBlockId = null;
  }
}

// ---------------------------------------------------------------- windows

function displayById(id) {
  const all = screen.getAllDisplays();
  return all.find((d) => String(d.id) === String(id)) || screen.getPrimaryDisplay();
}

function webPrefs() {
  return {
    preload: path.join(__dirname, '..', 'preload', 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false,
    backgroundThrottling: false,
  };
}

function createGuestWindow() {
  const cfg = config.get();
  const d = displayById(cfg.display.guestDisplayId);
  const kiosk = cfg.display.kiosk && !FLAGS.windowed;
  guestWin = new BrowserWindow({
    x: d.bounds.x + (kiosk ? 0 : 60), y: d.bounds.y + (kiosk ? 0 : 40),
    width: kiosk ? d.bounds.width : 1280, height: kiosk ? d.bounds.height : 800,
    backgroundColor: '#f5f3ef', show: false, frame: !kiosk, autoHideMenuBar: true,
    title: 'PhotoBooth', webPreferences: webPrefs(),
  });
  guestWin.removeMenu();
  guestWin.loadURL('booth://local/app/guest/index.html');
  guestWin.once('ready-to-show', () => {
    guestWin.show();
    if (kiosk) placeGuestOnDisplay();
  });
  guestWin.on('close', (e) => {
    if (!quitting) { e.preventDefault(); log.warn('Blocked closing the guest window (use admin > Quit)'); }
  });
  guestWin.webContents.on('before-input-event', (e, input) => handleGuestKeys(e, input));
  guestWin.webContents.on('render-process-gone', (_e, details) => {
    log.error('Guest renderer gone', details);
    setTimeout(() => { if (guestWin && !guestWin.isDestroyed()) guestWin.webContents.reload(); }, 1000);
  });
  guestWin.on('unresponsive', () => {
    log.error('Guest window unresponsive');
    setTimeout(() => { if (guestWin && !guestWin.isDestroyed()) guestWin.webContents.forcefullyCrashRenderer(); }, 8000);
  });
  guestWin.webContents.on('console-message', (event) => {
    const { level, message } = event;
    if (level === 'error' || level === 3) logger.scope('guest-ui').error(message);
  });
  guestWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  guestWin.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('booth://')) e.preventDefault(); });
}

function placeGuestOnDisplay() {
  if (!guestWin || guestWin.isDestroyed()) return;
  const cfg = config.get();
  const kiosk = cfg.display.kiosk && !FLAGS.windowed;
  if (!kiosk) return;
  const d = displayById(cfg.display.guestDisplayId);
  guestWin.setKiosk(false);
  guestWin.setFullScreen(false);
  guestWin.setBounds(d.bounds);
  setTimeout(() => {
    guestWin.setKiosk(true);
    // stay above other apps (e.g. digiCamControl's live-view window) while guests use the booth
    guestWin.setAlwaysOnTop(!adminWin, 'screen-saver');
    guestWin.focus();
  }, 150);
}

function handleGuestKeys(e, input) {
  if (input.type !== 'keyDown') return;
  const ctrl = input.control || input.meta;
  const key = (input.key || '').toLowerCase();
  if (ctrl && input.shift && key === 'a') {
    e.preventDefault();
    openAdmin();
    return;
  }
  if (FLAGS.dev) return;
  // Block reload, devtools, zoom, close, print dialog, fullscreen toggles for guests.
  const blocked = (ctrl && ['r', 'w', 'q', 'p', 'n', 't', 'o', 's', '+', '-', '=', '0'].includes(key))
    || (ctrl && input.shift && ['i', 'j', 'c'].includes(key))
    || ['f5', 'f11', 'f12', 'browserback', 'browserforward'].includes(key)
    || (input.alt && key === 'f4');
  if (blocked) e.preventDefault();
}

function openAdmin() {
  if (adminWin && !adminWin.isDestroyed()) { adminWin.show(); adminWin.focus(); return; }
  const cfg = config.get();
  const guestDisplay = displayById(cfg.display.guestDisplayId);
  let d = cfg.display.adminDisplayId ? displayById(cfg.display.adminDisplayId) : null;
  if (!d) d = screen.getAllDisplays().find((x) => x.id !== guestDisplay.id) || guestDisplay;
  const w = Math.min(1360, d.workArea.width - 40);
  const h = Math.min(900, d.workArea.height - 40);
  adminWin = new BrowserWindow({
    x: d.workArea.x + Math.round((d.workArea.width - w) / 2), y: d.workArea.y + Math.round((d.workArea.height - h) / 2),
    width: w, height: h, minWidth: 980, minHeight: 640, show: false, backgroundColor: '#f4f4f5',
    title: 'PhotoBooth Admin', autoHideMenuBar: true, webPreferences: webPrefs(),
  });
  adminWin.removeMenu();
  adminWin.loadURL('booth://local/app/admin/index.html');
  if (guestWin && !guestWin.isDestroyed()) guestWin.setAlwaysOnTop(false);
  adminWin.once('ready-to-show', () => {
    adminWin.show();
    adminWin.setAlwaysOnTop(true, 'screen-saver', 1);
    adminWin.focus();
    if (d.id === guestDisplay.id) adminWin.maximize();
  });
  adminWin.on('closed', () => {
    adminWin = null;
    if (guestWin && !guestWin.isDestroyed()) {
      placeGuestOnDisplay();
      guestWin.focus();
    }
    pushState();
  });
  adminWin.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12' && FLAGS.dev) adminWin.webContents.toggleDevTools();
  });
  adminWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  adminWin.webContents.on('render-process-gone', (_e, d2) => log.error('Admin renderer gone', d2));
  pushState();
}

async function identifyDisplays() {
  const wins = screen.getAllDisplays().map((d, i) => {
    const w = new BrowserWindow({
      x: d.bounds.x + 40, y: d.bounds.y + 40, width: 420, height: 260, frame: false, alwaysOnTop: true,
      transparent: false, backgroundColor: '#111111', skipTaskbar: true, focusable: false,
      webPreferences: { sandbox: true, contextIsolation: true },
    });
    w.setAlwaysOnTop(true, 'screen-saver', 2);
    const html = `<body style="margin:0;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;background:#111;color:#fff;font-family:Segoe UI,Arial">
      <div style="font-size:120px;font-weight:700;line-height:1">${i + 1}</div><div style="font-size:18px;opacity:.7">${d.bounds.width}x${d.bounds.height}${d.internal ? ' (built-in)' : ''}</div></body>`;
    w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    return w;
  });
  setTimeout(() => wins.forEach((w) => !w.isDestroyed() && w.close()), 3500);
}

function listDisplays() {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({
    id: String(d.id), index: i + 1, label: `Display ${i + 1}: ${d.bounds.width}x${d.bounds.height}${d.internal ? ' (laptop screen)' : ''}${d.id === primary ? ' (primary)' : ''}`,
    width: d.bounds.width, height: d.bounds.height, internal: !!d.internal, primary: d.id === primary,
  }));
}

// ---------------------------------------------------------------- watchdog

const cleanFlag = () => path.join(app.getPath('userData'), 'clean-exit.json');

function startWatchdog() {
  if (FLAGS.noWatchdog || !config.get().system.watchdog || FLAGS.dev) return;
  try {
    fs.writeFileSync(cleanFlag(), JSON.stringify({ clean: false, at: Date.now() }));
    const args = process.argv.slice(1);
    const child = spawn(process.execPath, [path.join(__dirname, 'watchdog.js'), String(process.pid), cleanFlag(), path.join(app.getPath('userData'), 'restarts.json'), process.execPath, ...args], {
      detached: true, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true,
    });
    child.unref();
    log.info('Watchdog started (pid', child.pid, ')');
  } catch (e) {
    log.error('Watchdog failed to start', e);
  }
}

function markCleanExit() {
  try { fs.writeFileSync(cleanFlag(), JSON.stringify({ clean: true, at: Date.now() })); } catch (_) {}
}

// ---------------------------------------------------------------- IPC

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (err) {
      log.error(`ipc ${channel} failed:`, err.message);
      return { ok: false, error: err.message };
    }
  });
}

function requireActive() {
  const ev = activeEvent();
  if (!ev) throw new Error('No active event');
  return ev;
}

function registerIpc() {
  // ---- config / admin
  handle('config:get', () => config.public());
  handle('config:set', (patch) => {
    const before = config.get();
    const after = config.set(patch);
    applyConfigChange(before, config.get());
    return after;
  });
  handle('admin:unlock', (pin) => config.checkPin(pin));
  handle('admin:setPin', (pin) => { config.setPin(pin); return true; });
  handle('admin:open', () => openAdmin());
  handle('admin:close', () => { if (adminWin) adminWin.close(); });
  handle('app:quit', () => { quitting = true; markCleanExit(); app.quit(); });
  handle('app:restart', () => { quitting = true; markCleanExit(); app.relaunch(); app.quit(); });
  handle('app:state', () => publicState());
  handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, dataDir, userData: app.getPath('userData'), logFile: logger.currentFile(), flags: FLAGS, electron: process.versions.electron }));
  handle('app:logs', () => logger.recent());
  handle('app:openPath', (which) => {
    const d = dirs();
    const p = { data: d.data, logs: d.logs, events: d.events, templates: d.templates, printToFile: d.printToFile }[which];
    if (p) shell.openPath(p);
  });
  handle('app:setPaused', (p) => { appState.paused = !!p; saveState(); pushState(); });
  handle('app:setLive', (live) => setLive(live));
  handle('ui:log', (level, ...msg) => logger.scope('ui')[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info'](...msg));

  // ---- displays
  handle('display:list', () => listDisplays());
  handle('display:identify', () => identifyDisplays());

  // ---- events
  handle('events:list', () => events.list().map(decorateEvent));
  handle('events:get', (id) => decorateEvent(events.get(id)));
  // Keep an event's layouts within its package: one photo count; a choice only for 3/4-photo packages.
  async function packageIds(ids) {
    const list = await Promise.all((ids || []).map((id) => templates.get(id).catch(() => null)));
    return packageTemplates(list).map((t) => t.id);
  }
  handle('events:create', async (data) => {
    if (data && data.templateIds) data = { ...data, templateIds: await packageIds(data.templateIds) };
    const ev = await events.create(data);
    return decorateEvent(ev);
  });
  handle('events:update', async (id, patch) => {
    if (patch && patch.templateIds) patch = { ...patch, templateIds: await packageIds(patch.templateIds) };
    const ev = await events.update(id, patch); pushState(); return decorateEvent(ev);
  });
  handle('events:delete', async (id) => {
    if (appState.activeEventId === id) { appState.activeEventId = null; appState.live = false; saveState(); applyPowerBlock(); }
    await events.remove(id);
    pushState();
  });
  handle('events:activate', async (id) => {
    if (!events.get(id)) throw new Error('Event not found');
    appState.activeEventId = id;
    saveState();
    pushState();
    return publicState();
  });
  handle('events:pickAsset', async (id, kind) => {
    const filters = kind === 'font' ? [{ name: 'Fonts', extensions: ['ttf', 'otf', 'woff', 'woff2'] }] : [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }];
    const r = await dialog.showOpenDialog(adminWin || guestWin, { properties: ['openFile'], filters });
    if (r.canceled || !r.filePaths[0]) return null;
    const name = await events.addAsset(id, r.filePaths[0]);
    return { file: name, original: path.basename(r.filePaths[0]), url: fileUrl(events.assetPath(id, name)) };
  });
  handle('events:sessions', async (id) => (await events.listSessions(id)).map(decorateSession));
  handle('events:deleteSession', async (eventId, sid) => { await events.deleteSession(eventId, sid); pushState(); });
  handle('events:exportZip', async (id) => {
    const ev = events.get(id);
    const r = await dialog.showSaveDialog(adminWin || guestWin, { defaultPath: path.join(app.getPath('desktop'), `${safeName(ev.name)} - photos.zip`), filters: [{ name: 'ZIP', extensions: ['zip'] }] });
    if (r.canceled || !r.filePath) return null;
    const sessions = await events.listSessions(id);
    await exportEventZip(ev.folder, sessions, r.filePath, (n, total) => broadcast('zip:progress', { n, total }));
    shell.showItemInFolder(r.filePath);
    return r.filePath;
  });
  handle('events:openFolder', (id) => shell.openPath(events.folderOf(id)));
  handle('events:consumables', async (id, action, value) => {
    const ev = events.get(id);
    const c = { ...ev.consumables };
    if (action === 'refillTray') c.tray = Math.min(c.trayCapacity, Math.max(0, c.stock - c.used));
    else if (action === 'newInk') c.ink = c.inkPerCassette;
    else if (action === 'setStock') { c.stock = Number(value) || 0; }
    else if (action === 'resetUsed') { c.used = 0; c.tray = c.trayCapacity; c.ink = c.inkPerCassette; }
    const out = await events.update(id, { consumables: c });
    pushState();
    return decorateEvent(out);
  });

  // ---- templates
  handle('templates:list', async () => (await templates.list()).map(decorateTemplate));
  handle('templates:get', async (id) => decorateTemplate(await templates.get(id)));
  handle('templates:save', async (t) => decorateTemplate(await templates.save(t)));
  handle('templates:delete', async (id) => templates.remove(id));
  handle('templates:duplicate', async (id, name) => decorateTemplate(await templates.duplicate(id, name)));
  handle('templates:setOverlay', async (id, bytes) => decorateTemplate(await templates.setOverlay(id, Buffer.from(bytes))));
  handle('templates:clearOverlay', async (id) => decorateTemplate(await templates.clearOverlay(id)));
  handle('templates:pickOverlay', async () => {
    const r = await dialog.showOpenDialog(adminWin || guestWin, { properties: ['openFile'], filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return new Uint8Array(await fsp.readFile(r.filePaths[0]));
  });
  handle('templates:import', async () => {
    const r = await dialog.showOpenDialog(adminWin || guestWin, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Template (JSON + PNG)', extensions: ['json', 'png'] }] });
    if (r.canceled || !r.filePaths.length) return [];
    return (await templates.importFiles(r.filePaths)).map(decorateTemplate);
  });
  handle('templates:export', async (id) => {
    const r = await dialog.showOpenDialog(adminWin || guestWin, { properties: ['openDirectory', 'createDirectory'], title: 'Export template to folder' });
    if (r.canceled || !r.filePaths[0]) return null;
    const out = await templates.exportTo(id, r.filePaths[0]);
    shell.openPath(out);
    return out;
  });
  handle('templates:resetStarters', async () => { await templates.installStarters(true); return true; });
  handle('templates:openGuides', () => shell.openPath(GUIDES_DIR));
  handle('app:openDocs', () => shell.openPath(DOCS_DIR));

  // ---- camera
  handle('camera:drivers', () => CameraManager.drivers());
  handle('camera:status', () => camera.status);
  handle('camera:startPreview', () => camera.startPreview());
  handle('camera:stopPreview', () => camera.stopPreview());
  handle('camera:report', (s) => camera.reportFromRenderer(s));
  handle('camera:simulate', (what) => camera.simulate(what));
  handle('camera:reconnect', () => camera.switchDriver());
  ipcMain.handle('camera:frame', (_e, afterSeq) => {
    const f = camera.getFrame(afterSeq);
    return f ? { seq: f.seq, data: f.data } : null;
  });

  // ---- guest sessions
  handle('session:start', async (templateId) => {
    const ev = requireActive();
    if (!appState.live) throw new Error('Event is not live');
    const s = await events.createSession(ev.id, templateId);
    return decorateSession(s);
  });
  handle('session:capture', async (sid, index) => {
    const ev = requireActive();
    const s = await events.getSession(ev.id, sid);
    const base = s.retakes ? `shot${index + 1}_take${s.retakes + 1}` : `shot${index + 1}`;
    const file = await camera.capture(s.dir, base);
    await events.registerShot(ev.id, sid, index, file);
    return { file, url: fileUrl(file) };
  });
  handle('session:saveShot', async (sid, index, bytes) => {
    const ev = requireActive();
    const file = await events.saveShot(ev.id, sid, index, Buffer.from(bytes));
    log.info('Saved shot', file);
    return { file, url: fileUrl(file) };
  });
  handle('session:retake', async (sid) => {
    const ev = requireActive();
    const s = await events.getSession(ev.id, sid);
    await events.updateSession(ev.id, sid, { retakes: (s.retakes || 0) + 1 });
    return true;
  });
  handle('session:saveFinal', async (sid, finalBytes, printBytes, eventId) => {
    const evId = eventId || requireActive().id;
    let s = await events.saveFinal(evId, sid, Buffer.from(finalBytes));
    if (printBytes) {
      await fsp.writeFile(path.join(s.dir, 'print.jpg'), Buffer.from(printBytes));
    } else {
      await fsp.rm(path.join(s.dir, 'print.jpg'), { force: true });
    }
    s = await events.getSession(evId, sid);
    sharing.onSessionComplete(s);
    pushState();
    return decorateSession(s);
  });
  handle('session:abandon', async (sid) => {
    const ev = requireActive();
    await events.updateSession(ev.id, sid, { status: 'abandoned' }).catch(() => {});
  });
  handle('session:print', async (sid) => {
    const ev = requireActive();
    const s = await events.getSession(ev.id, sid);
    if (!s || !s.final) throw new Error('Photo not ready');
    if ((s.prints || []).length) return { already: true, ...printPosition(s.prints) };
    const cfg = config.get();
    if (!cfg.printer.name) throw new Error('No printer selected');
    const copiesWanted = Math.max(0, Number(cfg.flow.copiesPerSession) || 0);
    if (copiesWanted === 0) return { disabled: true };
    let copies = copiesWanted;
    if (ev.printLimit) {
      const left = ev.printLimit - (ev.stats.prints || 0) - openJobsForEvent(ev.id);
      if (left <= 0) return { limitReached: true };
      copies = Math.min(copies, left);
    }
    const file = fs.existsSync(path.join(s.dir, 'print.jpg')) ? path.join(s.dir, 'print.jpg') : path.join(s.dir, s.final);
    const jobs = printQueue.enqueue({ file, eventId: ev.id, sessionId: sid, kind: 'session', copies, label: `${ev.name} / ${sid}` });
    await events.updateSession(ev.id, sid, { prints: jobs.map((j) => ({ jobId: j.id, at: j.createdAt })) });
    return printPosition(jobs.map((j) => ({ jobId: j.id })));
  });
  handle('session:shareInfo', async (sid) => {
    const ev = requireActive();
    const s = await events.getSession(ev.id, sid);
    return sharing.info(s);
  });

  // ---- printing
  handle('print:printers', async () => {
    const wc = (guestWin || adminWin).webContents;
    const list = (await wc.getPrintersAsync()).map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault, selphy: /selphy|canon cp/i.test(`${p.name} ${p.displayName}`) }));
    return [...list, { name: FILE_PRINTER, displayName: 'Print to file (demo / testing)', isDefault: false, selphy: false }];
  });
  handle('print:queue', () => printQueue.snapshot());
  handle('print:cancel', (id) => printQueue.cancel(id));
  handle('print:retry', (id) => printQueue.retry(id));
  handle('print:clear', () => printQueue.clearFinished());
  handle('print:pause', (p) => printQueue.setPaused(p));
  handle('print:refreshStatus', () => printQueue.pollStatus());
  handle('print:papers', async (name) => {
    if (process.platform !== 'win32' || !name || name === FILE_PRINTER) return [];
    return new WindowsPrinter(path.join(app.getPath('userData'), 'scripts')).papers(name);
  });
  handle('print:test', async (pngBytes) => {
    const file = path.join(dirs().test, `test-print-${Date.now()}.png`);
    await fsp.mkdir(dirs().test, { recursive: true });
    await fsp.writeFile(file, Buffer.from(pngBytes));
    const ev = activeEvent();
    return printQueue.enqueue({ file, eventId: ev ? ev.id : null, kind: 'test', label: 'Test print (calibration grid)' });
  });
  handle('print:reprint', async (eventId, sid, copies = 1) => {
    const ev = events.get(eventId);
    const s = await events.getSession(eventId, sid);
    if (!s || !s.final) throw new Error('This session has no final photo. Use "Rebuild" first.');
    const file = fs.existsSync(path.join(s.dir, 'print.jpg')) ? path.join(s.dir, 'print.jpg') : path.join(s.dir, s.final);
    const jobs = printQueue.enqueue({ file, eventId, sessionId: sid, kind: 'reprint', copies, label: `Reprint ${ev.name} / ${sid}` });
    await events.updateSession(eventId, sid, { prints: [...(s.prints || []), ...jobs.map((j) => ({ jobId: j.id, at: j.createdAt, reprint: true }))] });
    return jobs;
  });

  // ---- sharing
  handle('sharing:status', () => sharing.status());
}

function openJobsForEvent(eventId) {
  return printQueue.jobs.filter((j) => j.eventId === eventId && ['queued', 'printing'].includes(j.status)).length;
}

function printPosition(prints) {
  const ids = (prints || []).map((p) => p.jobId);
  const positions = ids.map((id) => printQueue.position(id)).filter((p) => p >= 0);
  const pos = positions.length ? Math.min(...positions) : -1;
  const per = config.get().printer.name === FILE_PRINTER ? config.get().printer.demoSecondsPerPrint : config.get().printer.minSecondsPerPrint;
  return { jobIds: ids, position: pos, etaSec: Math.max(0, pos + 1) * per };
}

function applyConfigChange(before, after) {
  if (JSON.stringify(before.camera) !== JSON.stringify(after.camera)) camera.configure(after.camera);
  if (JSON.stringify(before.printer) !== JSON.stringify(after.printer)) printQueue.configure(after.printer);
  if (JSON.stringify(before.sharing) !== JSON.stringify(after.sharing)) sharing.apply(after.sharing, appState.live).then(pushState);
  if (JSON.stringify(before.display) !== JSON.stringify(after.display)) placeGuestOnDisplay();
  if (JSON.stringify(before.system) !== JSON.stringify(after.system)) {
    applyPowerBlock();
    if (app.isPackaged && process.platform !== 'linux') app.setLoginItemSettings({ openAtLogin: !!after.system.autoStartWithOS, args: ['--relaunched'] });
  }
  broadcast('config', config.public());
  pushState();
}

// ---------------------------------------------------------------- startup

async function start() {
  const userData = app.getPath('userData');
  config = new Config(path.join(userData, 'settings.json'));
  dataDir = dataArg ? path.resolve(dataArg.split('=').slice(1).join('=')) : (config.get().dataDir || path.join(app.getPath('documents'), 'PhotoBooth'));
  const d = dirs();
  for (const p of Object.values(d)) fs.mkdirSync(p, { recursive: true });
  logger.init(d.logs);
  log = logger.scope('main');
  log.info('==== PhotoBooth', app.getVersion(), 'starting', { platform: process.platform, electron: process.versions.electron, dataDir, flags: FLAGS });

  process.on('uncaughtException', (e) => log.error('uncaughtException', e));
  process.on('unhandledRejection', (e) => log.error('unhandledRejection', e));
  app.on('child-process-gone', (_e, details) => log.error('child process gone', details));

  if (FLAGS.demo) {
    const c = config.get();
    config.set({ camera: { driver: 'demo' }, printer: { name: c.printer.name || FILE_PRINTER } });
  }
  appState = { ...appState, ...readJsonSync(stateFile(), {}) };

  events = new EventStore(d.events);
  await events.init();
  templates = new TemplateStore(d.templates, STARTER_DIR);
  await templates.init();
  if (appState.activeEventId && !events.get(appState.activeEventId)) { appState.activeEventId = null; appState.live = false; }

  camera = new CameraManager({ incomingDir: d.incoming });
  camera.on('status', (s) => { broadcast('camera:status', s); pushState(); });
  camera.configure(config.get().camera);

  printQueue = new PrintQueue({ stateFile: path.join(userData, 'print-queue.json'), scriptDir: path.join(userData, 'scripts'), fileOutDir: d.printToFile });
  printQueue.on('update', (snap) => broadcast('print:update', snap));
  printQueue.on('printed', async (job) => {
    if (job.eventId && events.get(job.eventId)) { await events.recordPrint(job.eventId, 1).catch((e) => log.error(e)); pushState(); }
  });
  printQueue.configure(config.get().printer);

  sharing = new SharingManager({ events, getActiveEvent: () => activeEvent(), getConfig: () => config.get() });

  registerProtocol();
  electronSession.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(['media', 'fullscreen'].includes(permission)));
  electronSession.defaultSession.setPermissionCheckHandler((_wc, permission) => ['media', 'fullscreen'].includes(permission));
  registerIpc();

  createGuestWindow();
  screen.on('display-added', () => { log.info('Display added'); setTimeout(placeGuestOnDisplay, 800); broadcast('displays', listDisplays()); });
  screen.on('display-removed', () => { log.warn('Display removed'); setTimeout(placeGuestOnDisplay, 800); broadcast('displays', listDisplays()); });

  if (appState.live) {
    log.info(FLAGS.relaunched ? 'Recovered after restart: resuming live event' : 'Resuming live event');
    await setLive(true).catch((e) => { log.error('resume failed', e.message); appState.live = false; saveState(); });
  }
  startWatchdog();
}

app.on('second-instance', () => {
  if (guestWin) { guestWin.show(); guestWin.focus(); }
});

app.whenReady().then(() => start().catch((e) => {
  console.error(e);
  dialog.showErrorBox('PhotoBooth failed to start', String(e && e.stack || e));
}));

app.on('before-quit', () => {
  quitting = true;
  markCleanExit();
});

app.on('will-quit', () => {
  try {
    if (camera) camera.shutdown();
    if (sharing) sharing.stop();
    if (printQueue) printQueue.stop();
  } catch (_) {}
});

app.on('window-all-closed', () => app.quit());

module.exports = { localDate };
