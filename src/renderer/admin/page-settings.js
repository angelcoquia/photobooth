// Settings: camera, printer, display, guest flow, sharing, system.
import { $, $$, esc, call, toast, modal, field, sel, num, text, check, range, fillControls, bindControls, patchFromPath } from './ui.js';
import { listVideoDevices, CameraClient } from '../shared/camera-client.js';

let previewClient = null;

export async function render(root, ctx) {
  const cfg = await call('config:get');
  const drivers = await call('camera:drivers');
  const printers = await call('print:printers');
  const displays = await call('display:list');
  const share = await call('sharing:status');
  const info = await call('app:info');
  const isWin = info.platform === 'win32';
  const dispOpts = displays.map((d) => [d.id, d.label]);

  root.innerHTML = `
    <div class="page-head"><h1>Settings</h1><span class="muted small">Changes save immediately.</span></div>
    <div class="stack" id="s-form">

      <div class="panel">
        <h2>Camera <span class="spacer"></span><button class="btn sm" id="s-cam-reconnect">Reconnect</button></h2>
        <div class="grid c2">
          <div class="form" style="align-content:start">
            ${field('Camera', sel('camera.driver', drivers.map((d) => [d.id, d.label])))}
            <div class="field" id="s-webcam-field">${field('Video device (webcam / HDMI capture card)', '<select class="inp" id="s-webcam"></select>', '<a href="#" id="s-webcam-refresh">Refresh list</a>')}</div>
            ${field('Video resolution', sel('camera.webcamResolution', [['3840x2160', '3840x2160 (4K card)'], ['1920x1080', '1920x1080 (Full HD)'], ['1280x720', '1280x720']]))}
            ${field('Live preview source', sel('camera.previewSource', [['camera', 'The camera itself'], ['webcam', 'A separate webcam (fallback)']]), 'Use a webcam for preview if the DSLR live view is too slow; photos still come from the DSLR')}
            <div class="field" id="s-pwebcam-field">${field('Preview webcam', '<select class="inp" id="s-pwebcam"></select>')}</div>
            ${check('camera.mirrorPreview', 'Mirror the preview for guests (saved photos are never mirrored)')}
            ${check('camera.keepLiveViewOnAttract', 'Keep live view running on the start screen')}
            ${field('Low battery warning at %', num('camera.lowBatteryPercent', { min: 0, max: 90, step: 5 }))}
            ${check('camera.blackFrameDetect', 'Warn when the HDMI picture is black (no signal)')}
          </div>
          <div class="stack">
            <div class="preview-box"><canvas id="s-cam-preview"></canvas></div>
            <div class="row"><button class="btn sm" id="s-prev-start">Start test preview</button><button class="btn sm" id="s-prev-stop">Stop</button></div>
            <div class="muted small" id="s-cam-status"></div>
          </div>
        </div>
        <div id="s-nikon">
          <div class="section-title">Nikon D5000 / DSLR</div>
          <div class="form">
            ${field('Connection', sel('camera.nikon.backend', [['auto', `Automatic (${isWin ? 'digiCamControl' : 'gphoto2'})`], ['digicamcontrol', 'digiCamControl (Windows)'], ['gphoto2', 'gphoto2 (macOS / Linux)']]))}
            ${field('digiCamControl web server', text('camera.nikon.dccUrl'), 'digiCamControl: File > Settings > Webserver > Use web server')}
            ${field('digiCamControl program', text('camera.nikon.dccExe'))}
            ${check('camera.nikon.autoLaunchDcc', 'Start digiCamControl automatically')}
            ${field('Capture timeout (s)', num('camera.nikon.captureTimeoutSec', { min: 5, max: 60, step: 1 }))}
            ${field('Live view frames per second', num('camera.nikon.liveViewFps', { min: 2, max: 30, step: 1 }))}
            ${check('camera.nikon.stopLiveViewForCapture', 'Leave live view to take each photo (faster autofocus on older Nikons)')}
          </div>
        </div>
      </div>

      <div class="panel">
        <h2>Printer <span class="spacer"></span><button class="btn sm" id="s-test-print">Test print (calibration grid)</button></h2>
        <div class="form">
          ${field('Printer', sel('printer.name', [['', '- none (no printing) -'], ...printers.map((p) => [p.name, `${p.displayName}${p.selphy ? ' ★ SELPHY' : ''}${p.isDefault ? ' (default)' : ''}`])]), 'Install the Canon SELPHY driver first; it then appears here')}
          ${isWin ? field('Print engine', sel('printer.engine', [['gdi', 'Standard (GDI) - recommended'], ['xps', 'XPS print ticket (try if borderless fails)']])) : ''}
          ${check('printer.borderless', 'Borderless (needs postcard borderless support in the driver)')}
          ${isWin ? field('Paper size', '<select class="inp" id="s-paper" data-path="printer.paperMatch"></select>', 'Auto picks the 100x148 mm postcard size') : field('CUPS media name', text('printer.paperMatch', 'placeholder="Postcard"'))}
          ${field('Scale %', num('printer.scalePercent', { min: 80, max: 120, step: 0.5 }), '>100 zooms in to hide white edges')}
          ${field('Shift right (mm)', num('printer.offsetXmm', { min: -10, max: 10, step: 0.5 }))}
          ${field('Shift down (mm)', num('printer.offsetYmm', { min: -10, max: 10, step: 0.5 }))}
          ${field('Seconds per print', num('printer.minSecondsPerPrint', { min: 0, max: 180, step: 1 }), 'The queue waits at least this long per print (SELPHY ≈ 50-60 s)')}
          ${field('Print-to-file delay (s)', num('printer.demoSecondsPerPrint', { min: 0, max: 60, step: 1 }))}
          ${check('printer.printCutGuides', 'Print a light dashed cut line on strip layouts')}
        </div>
        <div class="row" style="margin-top:10px"><button class="btn sm" id="s-open-ptf">Open print-to-file folder</button></div>
      </div>

      <div class="panel">
        <h2>Display <span class="spacer"></span><button class="btn sm" id="s-identify">Identify displays</button></h2>
        <div class="form">
          ${field('Guest screen', sel('display.guestDisplayId', [['', 'Primary display'], ...dispOpts], 'data-type="nullable"'))}
          ${field('Admin screen', sel('display.adminDisplayId', [['', 'Automatic (the other screen)'], ...dispOpts], 'data-type="nullable"'))}
          ${check('display.kiosk', 'Full-screen kiosk mode (guests cannot leave the app)')}
        </div>
      </div>

      <div class="panel">
        <h2>Guest flow</h2>
        <div class="form">
          ${field('Shutter / confirm keys', `<div class="row"><input class="inp" id="s-keys" readonly style="flex:1"><button class="btn sm" id="s-keys-set">Set…</button></div>`, 'Press the key(s) your remote or keyboard sends')}
          ${field('Retake key', `<div class="row"><input class="inp" id="s-retake" readonly style="flex:1"><button class="btn sm" id="s-retake-set">Set…</button></div>`)}
          ${field('Countdown (s)', num('flow.countdownSec', { min: 1, max: 10, step: 1 }))}
          ${field('First photo countdown (s)', num('flow.firstCountdownSec', { min: 1, max: 15, step: 1 }))}
          ${field('Pause between photos (s)', num('flow.betweenShotsSec', { min: 0, max: 10, step: 0.5 }))}
          ${field('Retakes', sel('flow.retakes', [['0', 'None'], ['1', '1 retake'], ['2', '2 retakes'], ['-1', 'Unlimited']], 'data-type="number"'))}
          ${field('Prints per session', num('flow.copiesPerSession', { min: 0, max: 5, step: 1 }), '0 = no printing')}
          ${field('Review screen timeout (s)', num('flow.reviewTimeoutSec', { min: 0, max: 300, step: 5 }))}
          ${field('When review times out', sel('flow.reviewTimeoutAction', [['print', 'Print automatically'], ['finish', 'Finish without printing']]))}
          ${field('Layout screen timeout (s)', num('flow.sessionTimeoutSec', { min: 10, max: 600, step: 5 }))}
          ${field('Thank-you screen (s)', num('flow.thankYouSec', { min: 3, max: 120, step: 1 }))}
          ${field('Volume', range('flow.volume', 0, 1, 0.05, 'pct'))}
          ${check('flow.sounds', 'Countdown beeps and shutter sound')}
          ${check('flow.flash', 'White flash effect')}
          ${check('flow.showKeyHints', 'Show keyboard hints on screen')}
          ${check('flow.showOperatorStatus', 'Small status dots in the corner (operator)')}
        </div>
      </div>

      <div class="panel">
        <h2>Sharing</h2>
        <div class="form">
          ${field('Sharing mode', sel('sharing.mode', [['qr', 'QR code to local gallery (Wi-Fi hotspot)'], ['none', 'None']]))}
          ${field('Wi-Fi name guests join', text('sharing.wifiName', 'placeholder="PhotoBooth"'))}
          ${field('Wi-Fi password', text('sharing.wifiPassword'))}
          ${check('sharing.wifiQr', 'Show a "join Wi-Fi" QR code too')}
          ${check('sharing.showWifiPassword', 'Show the Wi-Fi password on screen')}
          ${field('Gallery port', num('sharing.port', { min: 1024, max: 65535, step: 1 }))}
          ${field('Address in QR codes', text('sharing.host'), '"auto" picks the hotspot address (192.168.137.1)')}
          ${check('sharing.showAllPhotos', 'Public event gallery (everyone sees every photo)')}
          ${check('sharing.allowOriginalsDownload', 'Let guests download the individual original photos')}
        </div>
        <div class="muted small" style="margin-top:10px">Status: ${esc(share.message || '')}${share.addresses ? ` · Addresses: ${share.addresses.map((a) => `${esc(a.name)} ${esc(a.address)}`).join(', ')}` : ''}</div>
        <div class="muted small">Cloud upload is not built yet: the sharing module has an upload-queue interface ready for it.</div>
      </div>

      <div class="panel">
        <h2>System</h2>
        <div class="form">
          ${check('system.preventSleep', 'Prevent sleep / screensaver while live')}
          ${check('system.watchdog', 'Restart automatically after a crash')}
          ${check('system.autoStartWithOS', 'Start PhotoBooth when Windows starts')}
        </div>
        <div class="row" style="margin-top:12px">
          <button class="btn" id="s-pin">Change admin PIN…</button>
          <button class="btn" id="s-data">Open data folder</button>
          <button class="btn" id="s-restart">Restart app</button>
          <button class="btn danger" id="s-quit">Quit PhotoBooth</button>
        </div>
        <div class="muted small" style="margin-top:8px">Data folder: ${esc(info.dataDir)}</div>
      </div>
    </div>`;

  const form = $('#s-form');
  fillControls(form, cfg);
  showHide(cfg);
  bindControls(form, async (path, value) => {
    if (path === 'flow.retakes') value = Number(value);
    const next = await call('config:set', patchFromPath(path, value));
    Object.assign(cfg, next);
    ctx.config = next;
    showHide(cfg);
    if (path === 'printer.name') loadPapers(cfg);
    if (path.startsWith('camera.')) stopPreview();
  });

  // video devices
  async function fillDevices() {
    const devs = await listVideoDevices();
    const opts = (cur) => [`<option value="">- first available -</option>`, ...devs.map((d) => `<option value="${esc(d.id)}" ${d.id === cur ? 'selected' : ''}>${esc(d.label)}</option>`)].join('');
    $('#s-webcam').innerHTML = opts(cfg.camera.webcamId);
    $('#s-pwebcam').innerHTML = opts(cfg.camera.previewWebcamId);
    $('#s-webcam').onchange = async (e) => { const d = devs.find((x) => x.id === e.target.value); Object.assign(cfg, await call('config:set', { camera: { webcamId: e.target.value || null, webcamLabel: d ? d.label : null } })); };
    $('#s-pwebcam').onchange = async (e) => { const d = devs.find((x) => x.id === e.target.value); Object.assign(cfg, await call('config:set', { camera: { previewWebcamId: e.target.value || null, previewWebcamLabel: d ? d.label : null } })); };
  }
  fillDevices();
  $('#s-webcam-refresh').addEventListener('click', (e) => { e.preventDefault(); fillDevices(); });
  loadPapers(cfg);

  // keys
  const showKeys = () => { $('#s-keys').value = cfg.flow.shutterKeys.join(', '); $('#s-retake').value = cfg.flow.retakeKey; };
  showKeys();
  $('#s-keys-set').addEventListener('click', async () => {
    const keys = await captureKeys('Press the shutter key(s), then click Done. Up to 3 keys.', 3);
    if (keys && keys.length) { Object.assign(cfg, await call('config:set', { flow: { shutterKeys: keys } })); showKeys(); }
  });
  $('#s-retake-set').addEventListener('click', async () => {
    const keys = await captureKeys('Press the retake key, then click Done.', 1);
    if (keys && keys.length) { Object.assign(cfg, await call('config:set', { flow: { retakeKey: keys[0] } })); showKeys(); }
  });

  $('#s-cam-reconnect').addEventListener('click', () => call('camera:reconnect'));
  $('#s-test-print').addEventListener('click', () => ctx.testPrint());
  $('#s-open-ptf').addEventListener('click', () => call('app:openPath', 'printToFile'));
  $('#s-identify').addEventListener('click', () => call('display:identify'));
  $('#s-data').addEventListener('click', () => call('app:openPath', 'data'));
  $('#s-restart').addEventListener('click', () => call('app:restart'));
  $('#s-quit').addEventListener('click', async () => {
    const ok = await modal({ title: 'Quit PhotoBooth?', body: '<p>The booth stops. Photos are safe on disk.</p>', buttons: [{ label: 'Cancel', value: false }, { label: 'Quit', danger: true, value: true }] });
    if (ok) call('app:quit');
  });
  $('#s-pin').addEventListener('click', async () => {
    const pin = await modal({
      title: 'Change admin PIN',
      body: '<label class="field"><span class="label">New PIN (4-8 digits)</span><input class="inp" type="password" id="np1" inputmode="numeric"></label><label class="field"><span class="label">Repeat</span><input class="inp" type="password" id="np2" inputmode="numeric"></label>',
      buttons: [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, value: (b) => [b.querySelector('#np1').value, b.querySelector('#np2').value] }],
    });
    if (!pin) return;
    if (pin[0] !== pin[1]) { toast('PINs do not match', 'error'); return; }
    await call('admin:setPin', pin[0]);
    toast('PIN changed', 'ok');
  });
  $('#s-prev-start').addEventListener('click', () => startPreview(cfg));
  $('#s-prev-stop').addEventListener('click', stopPreview);
  ctx.leaveGuard = async () => { stopPreview(); return true; };
  updateCamStatus(ctx.state.camera);
}

function showHide(cfg) {
  const d = cfg.camera.driver;
  const rendererCam = d === 'webcam' || d === 'fuji-hdmi';
  $('#s-webcam-field').hidden = !rendererCam;
  $('#s-nikon').hidden = d !== 'nikon';
  $('#s-pwebcam-field').hidden = rendererCam || cfg.camera.previewSource !== 'webcam';
}

async function loadPapers(cfg) {
  const el = $('#s-paper');
  if (!el) return;
  el.innerHTML = '<option value="">Auto (100 x 148 mm postcard)</option>';
  if (!cfg.printer.name || cfg.printer.name === '__file__') return;
  try {
    const papers = await window.booth.call('print:papers', cfg.printer.name);
    for (const p of papers) {
      const mm = `${Math.round(p.w * 0.254)}x${Math.round(p.h * 0.254)} mm`;
      el.insertAdjacentHTML('beforeend', `<option value="${esc(p.name)}">${esc(p.name)} (${mm})</option>`);
    }
  } catch (e) {
    el.insertAdjacentHTML('beforeend', '<option disabled>Could not read paper sizes</option>');
  }
  el.value = cfg.printer.paperMatch || '';
}

function captureKeys(prompt, max) {
  const keys = [];
  const onKey = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!keys.includes(e.code) && keys.length < max) keys.push(e.code);
    const out = document.querySelector('#cap-out');
    if (out) out.textContent = keys.join(', ') || '…';
  };
  document.addEventListener('keydown', onKey, true);
  return modal({
    title: 'Set keys',
    body: `<p>${esc(prompt)}</p><div class="big-num" id="cap-out" style="font-size:22px">…</div>`,
    buttons: [{ label: 'Cancel', value: null }, { label: 'Done', primary: true, value: () => keys }],
  }).finally(() => document.removeEventListener('keydown', onKey, true));
}

async function startPreview(cfg) {
  stopPreview();
  if (cfg.camera.driver === 'webcam' || cfg.camera.driver === 'fuji-hdmi') {
    toast('Webcam / HDMI preview is shown on the guest screen (one app can use the device at a time). Start a session there to test.', 'info', 6000);
    return;
  }
  previewClient = new CameraClient({});
  await previewClient.configure({ ...cfg.camera, previewSource: 'camera' });
  previewClient.attach($('#s-cam-preview'));
  previewClient.startPreview();
}

function stopPreview() {
  if (previewClient) { previewClient.stopPreview(); previewClient = null; }
}

function updateCamStatus(c) {
  const el = document.querySelector('#s-cam-status');
  if (el && c) el.textContent = `Camera: ${c.state} - ${c.message || ''}${c.battery != null ? ` · battery ${c.battery}%` : ''}`;
}

export function onState(root, ctx) { updateCamStatus(ctx.state.camera); }
export { $$ };
