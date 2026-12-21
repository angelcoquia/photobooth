'use strict';
/**
 * End-to-end test in demo mode (no hardware): launches the real Electron app, creates an event,
 * runs guest sessions with the keyboard, checks saved files, print-to-file output, the QR gallery,
 * crash-safe print queue and the admin pages. Screenshots go to test-output/.
 *
 *   npm run test:e2e            (Linux CI: xvfb-run -a npm run test:e2e)
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');
const { _electron: electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(ROOT, 'test-output');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'booth-e2e-'));
const userData = path.join(tmp, 'userdata');
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, ms = 20000, what = 'condition') {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${what} (${last && last.message ? last.message : last})`);
}

async function main() {
  const args = [ROOT, '--windowed', '--demo', '--no-watchdog', `--user-data-dir=${userData}`, `--data-dir=${dataDir}`];
  if (process.getuid && process.getuid() === 0) args.unshift('--no-sandbox');
  const app = await electron.launch({ args, env: { ...process.env, BOOTH_LOG_STDOUT: '0' } });
  const errors = [];
  app.on('window', (w) => w.on('console', (m) => { if (m.type() === 'error') errors.push(`[${w.url()}] ${m.text()}`); }));
  try {
    const guest = await app.firstWindow();
    guest.on('console', (m) => { if (m.type() === 'error') errors.push(`[guest] ${m.text()}`); });
    await guest.setViewportSize({ width: 1280, height: 800 }).catch(() => {});
    await waitFor(() => guest.evaluate(() => window.__boothReady === true), 20000, 'guest ready');
    await guest.screenshot({ path: path.join(OUT, '01-not-live.png') });

    // ---- set up an event through the same API the admin uses
    const call = (ch, ...a) => guest.evaluate(([c, x]) => window.booth.call(c, ...x), [ch, a]);
    const templates = await call('templates:list');
    assert.strictEqual(templates.length, 5, 'five starter templates installed');
    const stripsT = templates.find((t) => t.layout === 'strip' && t.shots === 3);
    const strips4T = templates.find((t) => t.layout === 'strip' && t.shots === 4);
    const singleT = templates.find((t) => t.layout === 'single');
    const threeT = templates.find((t) => t.layout === 'threeup');
    const gridT = templates.find((t) => t.layout === 'grid');
    const ev = await call('events:create', { name: 'Test Wedding', date: '2026-12-31', hashtag: 'TestLove', templateIds: [singleT.id, stripsT.id] });
    assert.deepStrictEqual(ev.templateIds, [singleT.id], '1-photo package: one layout only, no guest choice');
    let upd = await call('events:update', ev.id, { templateIds: [gridT.id, stripsT.id] });
    assert.deepStrictEqual(upd.templateIds, [gridT.id], 'a package never mixes photo counts');
    upd = await call('events:update', ev.id, { templateIds: [gridT.id, strips4T.id] });
    assert.deepStrictEqual(upd.templateIds, [gridT.id, strips4T.id], '4-photo package can offer Grid and 4-photo strips');
    upd = await call('events:update', ev.id, { templateIds: [stripsT.id, threeT.id] });
    assert.deepStrictEqual(upd.templateIds, [stripsT.id, threeT.id], '3-photo package can offer two designs');
    await call('events:activate', ev.id);
    await call('config:set', { flow: { countdownSec: 1, firstCountdownSec: 1, betweenShotsSec: 0.3, thankYouSec: 4 }, printer: { demoSecondsPerPrint: 2 }, sharing: { wifiName: 'PhotoBooth', wifiPassword: 'smile1234' } });
    await call('app:setLive', true);
    await waitFor(() => guest.evaluate(() => document.querySelector('#screen-attract.active') && !document.querySelector('#attract-start').disabled), 20000, 'attract screen with camera ready');
    await sleep(600);
    await guest.screenshot({ path: path.join(OUT, '02-attract.png') });

    // ---- session 1: 3-photo package with Strips + 3-Up: guest chooses Strips (key 1)
    await guest.keyboard.press('Space');
    await waitFor(() => guest.evaluate(() => !!document.querySelector('#screen-choose.active')), 5000, 'choose screen');
    assert.strictEqual(await guest.evaluate(() => document.querySelectorAll('.layout-card').length), 2, 'only the package designs are offered');
    await sleep(900);
    await guest.screenshot({ path: path.join(OUT, '03-choose.png') });
    await guest.keyboard.press('Digit1');
    await waitFor(() => guest.evaluate(() => !!document.querySelector('#screen-shoot.active')), 5000, 'shoot screen');
    await sleep(1500);
    await guest.screenshot({ path: path.join(OUT, '04-shoot.png') });
    await waitFor(() => guest.evaluate(() => !!document.querySelector('#screen-review.active')), 30000, 'review screen');
    await sleep(900);
    await guest.screenshot({ path: path.join(OUT, '05-review.png') });
    await guest.keyboard.press('Space');
    await waitFor(() => guest.evaluate(() => !!document.querySelector('#screen-done.active')), 10000, 'done screen');
    await sleep(800);
    await guest.screenshot({ path: path.join(OUT, '06-done.png') });
    const qrShown = await guest.evaluate(() => !document.querySelector('#qr-card').hidden && document.querySelectorAll('#qr-card img').length);
    assert.strictEqual(qrShown, 2, 'Wi-Fi QR and photo QR shown');

    // files on disk
    const evFolder = path.join(dataDir, 'Events', 'Test Wedding');
    const sessions = fs.readdirSync(evFolder).filter((n) => /_session\d+$/.test(n));
    assert.strictEqual(sessions.length, 1);
    const sdir = path.join(evFolder, sessions[0]);
    const files = fs.readdirSync(sdir).sort();
    console.log('session files:', files.join(', '));
    for (const f of ['shot1.jpg', 'shot2.jpg', 'shot3.jpg', 'final.jpg', 'print.jpg', 'session.json']) assert.ok(files.includes(f), `missing ${f}`);
    const sj = JSON.parse(fs.readFileSync(path.join(sdir, 'session.json'), 'utf8'));
    assert.strictEqual(sj.status, 'complete');

    // print to file finishes
    await waitFor(() => fs.existsSync(path.join(dataDir, 'PrintToFile')) && fs.readdirSync(path.join(dataDir, 'PrintToFile')).length === 1, 15000, 'print-to-file output');
    await waitFor(async () => (await call('app:state')).event.stats.prints === 1, 10000, 'print counted');
    const st = await call('app:state');
    assert.strictEqual(st.event.consumables.tray, 17, 'tray counter decremented');

    // guest can't print the same session twice
    const again = await call('session:print', sj.id).catch((e) => ({ error: e.message }));
    assert.ok(again.already, 'second print of the same session is refused');

    // ---- QR gallery serves the photo
    const share = await call('session:shareInfo', sj.id);
    const localUrl = share.url.replace(/http:\/\/[^/:]+/, 'http://127.0.0.1');
    const page = await fetch(localUrl).then((r) => r.text());
    assert.ok(page.includes('Download photo'), 'gallery page renders');
    const photo = await fetch(`${localUrl}/photo.jpg`);
    assert.strictEqual(photo.headers.get('content-type'), 'image/jpeg');
    const bad = await fetch(localUrl.replace(/\/s\/.*/, '/s/notatoken'));
    assert.strictEqual(bad.status, 404, 'unknown token is 404');

    // back to attract automatically
    await waitFor(() => guest.evaluate(() => !!document.querySelector('#screen-attract.active')), 30000, 'auto return to attract');

    // ---- session 2: single layout, retake once, then let review time out (auto print)
    await call('config:set', { flow: { reviewTimeoutSec: 2 } });
    await call('events:update', ev.id, { templateIds: [singleT.id] }); // 1-photo package: no choice screen
    await sleep(1200);
    await guest.keyboard.press('Enter');
    await waitFor(() => guest.evaluate(() => !!document.querySelector('#screen-shoot.active')), 5000, 'straight to shooting');
    await waitFor(() => guest.evaluate(() => !!document.querySelector('#screen-review.active')), 20000, 'review 2');
    await sleep(600);
    await guest.keyboard.press('KeyR');
    await waitFor(() => guest.evaluate(() => !!document.querySelector('#screen-shoot.active')), 5000, 'retake shoot');
    await waitFor(() => guest.evaluate(() => !!document.querySelector('#screen-review.active')), 20000, 'review after retake');
    const retakeHidden = await guest.evaluate(() => document.querySelector('#btn-retake').hidden);
    assert.ok(retakeHidden, 'no retakes left after 1');
    await waitFor(() => guest.evaluate(() => !!document.querySelector('#screen-done.active')), 8000, 'auto print on review timeout');
    const s2 = fs.readdirSync(evFolder).filter((n) => /_session002$/.test(n))[0];
    const s2files = fs.readdirSync(path.join(evFolder, s2));
    assert.ok(s2files.includes('shot1.jpg') && s2files.includes('shot1_take2.jpg'), 'retake keeps the first original');

    // ---- camera unplug is shown, not crashed; reconnect works
    await call('camera:simulate', 'disconnect');
    await sleep(600);
    await guest.keyboard.press('Space'); // finish
    await waitFor(() => guest.evaluate(() => !!document.querySelector('#screen-attract.active') && document.querySelector('#attract-start').disabled), 8000, 'attract shows camera not ready');
    await guest.screenshot({ path: path.join(OUT, '07-camera-unplugged.png') });
    await call('camera:simulate', 'reconnect');
    await waitFor(() => guest.evaluate(() => !document.querySelector('#attract-start').disabled), 15000, 'camera reconnected');

    // ---- admin panel
    await guest.keyboard.press('Control+Shift+KeyA');
    const admin = await waitFor(() => app.windows().find((w) => w.url().includes('/admin/')), 8000, 'admin window');
    await admin.waitForLoadState('domcontentloaded');
    await admin.setViewportSize({ width: 1360, height: 900 }).catch(() => {});
    await admin.fill('#pin', '9999');
    await admin.click('#lock-ok');
    await waitFor(() => admin.evaluate(() => document.querySelector('#pin-err').textContent === 'Wrong PIN'), 3000, 'wrong pin rejected');
    await admin.fill('#pin', '1234');
    await admin.click('#lock-ok');
    await waitFor(() => admin.evaluate(() => !document.querySelector('#app').hidden), 5000, 'admin unlocked');
    await sleep(800);
    await admin.screenshot({ path: path.join(OUT, '10-admin-dashboard.png') });
    for (const [pageName, file] of [['event', '11-admin-event'], ['templates', '12-admin-templates'], ['gallery', '13-admin-gallery'], ['settings', '14-admin-settings'], ['help', '15-admin-help']]) {
      await admin.click(`#nav [data-page="${pageName}"]`);
      await sleep(1500);
      const err = await admin.evaluate(() => (document.querySelector('#page .alert.error') || {}).textContent || '');
      assert.ok(!err.startsWith('Could not open'), `${pageName} page error: ${err}`);
      await admin.screenshot({ path: path.join(OUT, `${file}.png`), fullPage: false });
    }
    // slot auto-detection on a Canva-style overlay (transparent holes)
    const detected = await admin.evaluate(async () => {
      const m = await import('booth://local/app/shared/compositor.js');
      const out = {};
      for (const name of ['starter-strips', 'starter-strips4', 'starter-grid', 'starter-threeup', 'starter-single']) {
        const img = await m.loadImage(`booth://local/assets/starter-templates/${name}/overlay.png`);
        const w = img.naturalWidth, h = img.naturalHeight;
        out[name] = m.detectSlots(img, w, h).map((s) => [s.shot, s.x, s.y, s.w, s.h]);
      }
      return out;
    });
    console.log('detected slots:', JSON.stringify(detected));
    assert.deepStrictEqual(detected['starter-strips'].map((s) => s[0]), [0, 1, 2, 0, 1, 2], 'strips: duplicated shot numbers');
    assert.deepStrictEqual(detected['starter-strips4'].map((s) => s[0]), [0, 1, 2, 3, 0, 1, 2, 3], '4-photo strips: duplicated shot numbers');
    assert.deepStrictEqual(detected['starter-grid'].map((s) => s[0]), [0, 1, 2, 3], 'grid: four different shots');
    assert.deepStrictEqual(detected['starter-threeup'].map((s) => s[0]), [0, 1, 2]);
    assert.strictEqual(detected['starter-single'].length, 1);
    const g0 = detected['starter-grid'][0];
    assert.ok(Math.abs(g0[1] - 60) <= 6 && Math.abs(g0[3] - 828) <= 8, 'grid slot position accurate');

    // template editor
    await admin.click('#nav [data-page="templates"]');
    await sleep(800);
    await admin.click('.card:nth-child(2) [data-a="edit"]');
    await sleep(1500);
    await admin.screenshot({ path: path.join(OUT, '16-admin-editor.png') });
    // custom blank sheet with photos placed in millimetres
    await admin.click('#nav [data-page="templates"]');
    await sleep(800);
    await admin.click('#t-new');
    await sleep(300);
    await admin.fill('#nt-name', 'Custom mm');
    await admin.selectOption('#nt-size', 'custom-l');
    await admin.selectOption('#nt-n', '3');
    await admin.click('.modal-buttons .btn.primary');
    await sleep(1500);
    let custom = (await call('templates:list')).find((t) => t.name === 'Custom mm');
    assert.ok(custom && custom.slots.length === 3, 'custom template created with 3 photo slots');
    assert.deepStrictEqual(custom.slots.map((s) => s.shot), [0, 1, 2], 'custom slots numbered 1-3');
    for (const s of custom.slots) assert.ok(s.x >= 0 && s.y >= 0 && s.x + s.w <= 1800 && s.y + s.h <= 1200, 'custom slot inside the sheet');
    await admin.fill('[data-mm="x"]', '20');
    await admin.dispatchEvent('[data-mm="x"]', 'change');
    await admin.fill('[data-mm="w"]', '60');
    await admin.dispatchEvent('[data-mm="w"]', 'change');
    await admin.click('[data-act="r32"]');
    await admin.click('[data-act="cy"]');
    await sleep(300);
    await admin.screenshot({ path: path.join(OUT, '17-admin-custom-mm.png') });
    await admin.click('#e-save');
    await sleep(1000);
    custom = (await call('templates:list')).find((t) => t.name === 'Custom mm');
    const c0 = custom.slots[0];
    assert.strictEqual(c0.x, Math.round(20 * 1800 / 148), 'slot placed 20 mm from the left');
    assert.strictEqual(c0.w, Math.round(60 * 1800 / 148), 'slot 60 mm wide');
    assert.strictEqual(c0.h, Math.round(c0.w / 1.5), 'slot shape 3:2');
    assert.strictEqual(c0.y, Math.round((1200 - c0.h) / 2), 'slot centred top-bottom');
    await call('templates:delete', custom.id);
    // test print from admin
    await admin.evaluate(() => window.__admin.testPrint());
    await waitFor(async () => (await call('print:queue')).jobs.some((j) => j.kind === 'test' && j.status === 'done'), 15000, 'test print done');
    // gallery rebuild
    await admin.click('#nav [data-page="gallery"]');
    await sleep(1000);
    await admin.click('.session-card [data-a="rebuild"]');
    await sleep(1500);

    // ---- zip export helper (direct)
    const { exportEventZip } = require(path.join(ROOT, 'src/main/export-zip.js'));
    const sess = await call('events:sessions', ev.id);
    const zipFile = path.join(tmp, 'out.zip');
    await exportEventZip(evFolder, sess, zipFile);
    assert.ok(fs.statSync(zipFile).size > 10000, 'zip created');

    await admin.evaluate(() => { window.booth.call('admin:close'); }).catch(() => {});
    await sleep(500);
    const realErrors = errors.filter((e) => !/Autofill|DevTools|favicon|ERR_FILE_NOT_FOUND/.test(e));
    if (realErrors.length) console.log('Console errors:\n' + realErrors.join('\n'));
    assert.strictEqual(realErrors.length, 0, 'no console errors');
    console.log('E2E PASSED. Screenshots in', OUT);
  } finally {
    await app.evaluate(({ app: a }) => { a.exit(0); }).catch(() => {});
    await app.close().catch(() => {});
  }
}

main().catch((e) => { console.error('E2E FAILED:', e); process.exit(1); });
