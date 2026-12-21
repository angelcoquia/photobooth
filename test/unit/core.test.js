'use strict';
// Unit tests for main-process modules that don't need Electron. Run: npm test
process.env.BOOTH_LOG_STDOUT = '0';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const util = require('../../src/main/util');
const { TemplateStore, normalize } = require('../../src/main/templates');
const { EventStore } = require('../../src/main/events');
const { PrintQueue } = require('../../src/main/printer/queue');
const { GalleryServer } = require('../../src/main/sharing/gallery-server');
const { DigiCamControlCamera } = require('../../src/main/camera/digicamcontrol');

const ROOT = path.join(__dirname, '..', '..');
const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'booth-unit-'));
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7), Buffer.from([0xff, 0xd9])]);

test('safeName strips characters Windows cannot use', () => {
  assert.strictEqual(util.safeName('Anna & Ben: "Wedding" 2026?'), 'Anna & Ben Wedding 2026');
  assert.strictEqual(util.safeName('CON'), 'untitled');
  assert.strictEqual(util.safeName('trailing dots...'), 'trailing dots');
});

test('isInside blocks path traversal', () => {
  assert.ok(util.isInside('/a/b', '/a/b/c.jpg'));
  assert.ok(!util.isInside('/a/b', '/a/b/../c.jpg'));
  assert.ok(!util.isInside('/a/b', '/a/bc/x'));
});

test('writeFileAtomic writes and replaces', async () => {
  const d = tmpdir();
  const f = path.join(d, 'x', 'y.json');
  await util.writeFileAtomic(f, 'one');
  await util.writeFileAtomic(f, 'two');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'two');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(f)), ['y.json']);
});

test('template normalize computes shots and clamps values', () => {
  const t = normalize({ id: 'x', slots: [{ x: 0, y: 0, w: 10, h: 10, shot: 0 }, { x: 0, y: 0, w: 5, h: 5, shot: 2, focusX: 7 }], texts: [{ kind: 'nope' }] });
  assert.strictEqual(t.shots, 3);
  assert.strictEqual(t.slots[1].focusX, 1);
  assert.strictEqual(t.slots[1].w, 10, 'min slot size');
  assert.strictEqual(t.texts[0].kind, 'custom');
});

test('template store installs starters, imports PNG, exports JSON+PNG', async () => {
  const d = tmpdir();
  const store = new TemplateStore(path.join(d, 'Templates'), path.join(ROOT, 'assets', 'starter-templates'));
  await store.init();
  const list = await store.list();
  assert.deepStrictEqual(list.map((t) => t.layout), ['single', 'strip', 'strip', 'grid', 'threeup']);
  const strips = list.find((t) => t.id === 'starter-strips');
  assert.strictEqual(strips.shots, 3);
  assert.strictEqual(strips.slots.length, 6);
  assert.ok(strips.overlayPath && fs.existsSync(strips.overlayPath));
  const strips4 = list.find((t) => t.id === 'starter-strips4');
  assert.strictEqual(strips4.shots, 4);
  assert.strictEqual(strips4.slots.length, 8);
  // import a lone PNG -> needs slot detection
  const imported = await store.importFiles([path.join(ROOT, 'assets', 'starter-templates', 'starter-grid', 'overlay.png')]);
  assert.strictEqual(imported.length, 1);
  assert.ok(imported[0].needsSlotDetection);
  assert.strictEqual(imported[0].width, 1800);
  // export + re-import keeps slots
  const outDir = await store.exportTo(strips.id, path.join(d, 'export'));
  const files = fs.readdirSync(outDir);
  assert.ok(files.some((f) => f.endsWith('.json')) && files.some((f) => f.endsWith('.png')));
  const again = await store.importFiles(files.map((f) => path.join(outDir, f)));
  assert.strictEqual(again[0].slots.length, 6);
  assert.ok(again[0].overlayPath);
});

test('event store: sessions, shots, finals, consumables', async () => {
  const d = tmpdir();
  const store = new EventStore(path.join(d, 'Events'));
  await store.init();
  const ev = await store.create({ name: 'Debut: Mia/18', date: '2026-12-21', consumables: { stock: 20, tray: 4, trayCapacity: 18 } });
  assert.ok(fs.existsSync(path.join(d, 'Events', 'Debut Mia18', 'event.json')));
  const s1 = await store.createSession(ev.id, 'starter-single');
  const s2 = await store.createSession(ev.id, 'starter-single');
  assert.match(s1.id, /_session001$/);
  assert.match(s2.id, /_session002$/);
  await store.saveShot(ev.id, s1.id, 0, JPEG);
  let list = await store.listSessions(ev.id);
  assert.strictEqual(list.find((s) => s.id === s1.id).status, 'incomplete', 'shots without final = interrupted session');
  await store.saveFinal(ev.id, s1.id, JPEG);
  list = await store.listSessions(ev.id);
  assert.strictEqual(list.find((s) => s.id === s1.id).status, 'complete');
  assert.strictEqual(store.get(ev.id).stats.sessions, 1);
  const found = await store.findByToken(s1.token);
  assert.strictEqual(found.id, s1.id);
  // retake keeps the first original
  await store.updateSession(ev.id, s1.id, { retakes: 1 });
  await store.saveShot(ev.id, s1.id, 0, JPEG);
  assert.ok(fs.existsSync(path.join(s1.dir, 'shot1.jpg')) && fs.existsSync(path.join(s1.dir, 'shot1_take2.jpg')));
  // consumables
  await store.recordPrint(ev.id, 2);
  const after = store.get(ev.id);
  assert.strictEqual(after.consumables.tray, 2);
  assert.strictEqual(after.stats.prints, 2);
  const warn = store.consumableWarnings(after).map((w) => w.code);
  assert.ok(warn.includes('tray-low'));
  // new store instance continues numbering after restart
  const store2 = new EventStore(path.join(d, 'Events'));
  await store2.init();
  const s3 = await store2.createSession(ev.id, 'x');
  assert.match(s3.id, /_session003$/);
  await store2.deleteSession(ev.id, s2.id);
  assert.ok(!fs.existsSync(s2.dir));
  assert.ok(fs.readdirSync(path.join(d, 'Trash')).length);
});

test('print queue: prints to file, persists, never auto-reprints after a crash', async () => {
  const d = tmpdir();
  const stateFile = path.join(d, 'q.json');
  const img = path.join(d, 'final.jpg');
  fs.writeFileSync(img, JPEG);
  const q = new PrintQueue({ stateFile, scriptDir: d, fileOutDir: path.join(d, 'out') });
  q.configure({ name: '__file__', demoSecondsPerPrint: 0.2, minSecondsPerPrint: 55 });
  const printed = new Promise((r) => q.once('printed', r));
  const [job] = q.enqueue({ file: img, kind: 'session', copies: 1 });
  assert.strictEqual(q.snapshot().busy, true);
  await printed;
  assert.strictEqual(q.jobs.find((j) => j.id === job.id).status, 'done');
  assert.strictEqual(fs.readdirSync(path.join(d, 'out')).length, 1);
  q.stop();
  // simulate a crash mid-print
  const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  saved.jobs.push({ ...saved.jobs[0], id: 'job-crash', status: 'printing' });
  fs.writeFileSync(stateFile, JSON.stringify(saved));
  const q2 = new PrintQueue({ stateFile, scriptDir: d, fileOutDir: path.join(d, 'out') });
  assert.strictEqual(q2.jobs.find((j) => j.id === 'job-crash').status, 'interrupted');
  q2.configure({ name: '__file__', demoSecondsPerPrint: 0.1 });
  await new Promise((r) => setTimeout(r, 300));
  assert.strictEqual(fs.readdirSync(path.join(d, 'out')).length, 1, 'interrupted job is not re-printed automatically');
  const p2 = new Promise((r) => q2.once('printed', r));
  q2.retry('job-crash');
  await p2;
  assert.strictEqual(fs.readdirSync(path.join(d, 'out')).length, 2);
  q2.stop();
});

test('gallery server serves a session by token only', async () => {
  const d = tmpdir();
  const store = new EventStore(path.join(d, 'Events'));
  await store.init();
  const ev = await store.create({ name: 'Party' });
  const s = await store.createSession(ev.id, 't');
  await store.saveFinal(ev.id, s.id, JPEG);
  const cfg = { sharing: { showAllPhotos: false, allowOriginalsDownload: false } };
  const g = new GalleryServer({ events: store, getActiveEvent: () => store.get(ev.id), getConfig: () => cfg });
  await g.start(0 || 18000 + Math.floor(Math.random() * 1000));
  const base = `http://127.0.0.1:${g.port}`;
  const page = await (await fetch(`${base}/s/${s.token}`)).text();
  assert.ok(page.includes('Download photo') && page.includes('Party'));
  const img = await fetch(`${base}/s/${s.token}/download`);
  assert.match(img.headers.get('content-disposition'), /attachment/);
  assert.strictEqual(Buffer.from(await img.arrayBuffer()).length, JPEG.length);
  assert.strictEqual((await fetch(`${base}/s/wrong`)).status, 404);
  const index = await (await fetch(`${base}/`)).text();
  assert.ok(!index.includes(s.token), 'index does not list sessions unless enabled');
  await g.stop();
});

test('digiCamControl driver: capture waits for a complete JPEG and moves it', async () => {
  const d = tmpdir();
  const incoming = path.join(d, 'incoming');
  let sessionFolder = null;
  let mode = 'jpg';
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const slc = u.searchParams.get('slc');
    if (slc === 'get') return res.end(u.searchParams.get('param1') === 'camera.battery' ? '64' : '-');
    if (slc === 'set') { sessionFolder = u.searchParams.get('param2'); return res.end('OK'); }
    if (slc === 'capture') {
      res.end('OK');
      // camera writes the file in two chunks, like a real download
      setTimeout(() => {
        const name = mode === 'raw' ? 'DSC_0001.NEF' : 'DSC_0001.JPG';
        const p = path.join(sessionFolder, name);
        fs.writeFileSync(p, JPEG.subarray(0, 500));
        setTimeout(() => fs.appendFileSync(p, JPEG.subarray(500)), 300);
      }, 200);
      return undefined;
    }
    if (u.pathname === '/liveview.jpg') { res.setHeader('Content-Type', 'image/jpeg'); return res.end(JPEG); }
    return res.end('OK');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const cam = new DigiCamControlCamera({ dccUrl: `http://127.0.0.1:${srv.address().port}`, incomingDir: incoming, captureTimeoutSec: 5, autoLaunchDcc: false });
  await cam.connect();
  assert.strictEqual(sessionFolder, incoming);
  assert.strictEqual(await cam.getBattery(), 64);
  // live view frames
  const frame = new Promise((r) => cam.once('frame', r));
  await cam.startLiveView();
  assert.ok((await frame).length > 1000);
  const dest = path.join(d, 'shot1.part.jpg');
  const out = await cam.capture(dest);
  assert.strictEqual(out, dest);
  assert.strictEqual(fs.readFileSync(dest).length, JPEG.length, 'complete file, not a half-written one');
  await cam.stopLiveView();
  mode = 'raw';
  await assert.rejects(cam.capture(path.join(d, 'shot2.part.jpg')), /RAW only/);
  srv.close();
});
