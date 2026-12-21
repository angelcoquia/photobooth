'use strict';
/**
 * Nikon (and other DSLRs) on Windows through digiCamControl (free, open source).
 * digiCamControl talks to the camera over USB (Nikon PTP) and exposes a local web server:
 *   http://127.0.0.1:5513/?slc=capture&param1=&param2=      take a picture
 *   http://127.0.0.1:5513/?slc=get&param1=lastcaptured&param2=   last file name ("-" while busy)
 *   http://127.0.0.1:5513/?slc=set&param1=session.folder&param2=<dir>   where photos are saved
 *   http://127.0.0.1:5513/?CMD=LiveViewWnd_Show / LiveViewWnd_Hide       start/stop live view
 *   http://127.0.0.1:5513/liveview.jpg                                    current live view frame
 * Enable it once in digiCamControl: File > Settings > Webserver > "Use web server" (then restart it).
 *
 * We do not trust any single signal for "photo is ready": we watch the download folder for a new,
 * fully-written JPEG and also read `lastcaptured`.
 */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const { CameraDriver } = require('./base');
const { sleep } = require('../util');
const log = require('../logger').scope('dcc');

class DigiCamControlCamera extends CameraDriver {
  constructor(opts) {
    super(opts);
    this.base = (opts.dccUrl || 'http://127.0.0.1:5513').replace(/\/$/, '');
    this.incoming = opts.incomingDir; // staging folder digiCamControl saves into
    this.lvTimer = null;
    this.lvFailures = 0;
    this.lastLaunch = 0;
    this.batteryProp = undefined;
  }

  get label() { return 'Nikon DSLR (digiCamControl)'; }

  async http(query, { timeout = 4000, binary = false } = {}) {
    const res = await fetch(`${this.base}${query}`, { signal: AbortSignal.timeout(timeout), cache: 'no-store' });
    if (!res.ok) throw new Error(`digiCamControl HTTP ${res.status}`);
    return binary ? Buffer.from(await res.arrayBuffer()) : (await res.text()).trim();
  }

  async cmd(name, p1 = '', p2 = '', opts) {
    return this.http(`/?slc=${encodeURIComponent(name)}&param1=${encodeURIComponent(p1)}&param2=${encodeURIComponent(p2)}`, opts);
  }

  async connect() {
    try {
      await this.cmd('get', 'lastcaptured', '', { timeout: 2500 });
    } catch (err) {
      await this.maybeLaunch();
      throw new Error('digiCamControl is not running or its web server is off. Starting it... (File > Settings > Webserver must be enabled)');
    }
    await fsp.mkdir(this.incoming, { recursive: true });
    await this.cmd('set', 'session.folder', this.incoming).catch((e) => log.warn('set session.folder failed', e.message));
    // Make sure photos come to the PC (not only the SD card) is configured in digiCamControl itself.
    this.connected = true;
    this.model = 'Nikon (digiCamControl)';
    log.info('Connected to digiCamControl at', this.base);
  }

  async maybeLaunch() {
    if (process.platform !== 'win32' || !this.opts.autoLaunchDcc) return;
    if (Date.now() - this.lastLaunch < 45000) return;
    const exe = this.opts.dccExe;
    const candidates = [exe, 'C:\\Program Files (x86)\\digiCamControl\\CameraControl.exe', 'C:\\Program Files\\digiCamControl\\CameraControl.exe'].filter(Boolean);
    const found = candidates.find((p) => fs.existsSync(p));
    if (!found) { log.warn('digiCamControl not found at', candidates.join(', ')); return; }
    this.lastLaunch = Date.now();
    log.info('Launching digiCamControl', found);
    try {
      spawn(found, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    } catch (e) { log.error('Failed to launch digiCamControl', e); }
  }

  async ping() {
    await this.cmd('get', 'lastcaptured', '', { timeout: 3000 });
  }

  async startLiveView() {
    if (this.lvTimer) return;
    this.liveViewActive = true;
    this.lvFailures = 0;
    await this.http('/?CMD=LiveViewWnd_Show').catch((e) => log.warn('LiveViewWnd_Show', e.message));
    // digiCamControl opens its own live view window; minimise it so it never covers the guest screen.
    setTimeout(() => this.http('/?CMD=All_Minimize').catch(() => {}), 1500);
    const interval = 1000 / Math.max(2, Math.min(30, this.opts.liveViewFps || 15));
    const tick = async () => {
      if (!this.liveViewActive) return;
      const started = Date.now();
      try {
        const jpg = await this.http(`/liveview.jpg?t=${started}`, { binary: true, timeout: 3000 });
        if (jpg.length > 1000 && jpg[0] === 0xff && jpg[1] === 0xd8) {
          if (this.lvFailures >= 20) this.emit('status', { state: 'connected', message: 'Live view restored' });
          this.lvFailures = 0;
          this.emit('frame', jpg);
        } else {
          this.lvFailures++;
        }
      } catch (e) {
        this.lvFailures++;
      }
      if (this.lvFailures === 20) {
        this.emit('status', { state: 'error', message: 'No live view from the camera. Check the camera is ON, the USB cable, and that the lens is set to a mode that allows live view.' });
        // ask digiCamControl to (re)start live view
        this.http('/?CMD=LiveViewWnd_Show').catch(() => {});
      }
      if (this.lvFailures > 0 && this.lvFailures % 60 === 0) this.http('/?CMD=LiveViewWnd_Show').catch(() => {});
      this.lvTimer = setTimeout(tick, Math.max(5, interval - (Date.now() - started)));
    };
    this.lvTimer = setTimeout(tick, 300);
  }

  async stopLiveView() {
    this.liveViewActive = false;
    clearTimeout(this.lvTimer);
    this.lvTimer = null;
    await this.http('/?CMD=LiveViewWnd_Hide').catch(() => {});
  }

  async listIncoming() {
    try {
      const out = [];
      for (const f of await fsp.readdir(this.incoming)) {
        const st = await fsp.stat(path.join(this.incoming, f)).catch(() => null);
        if (st && st.isFile()) out.push({ name: f, size: st.size, mtime: st.mtimeMs });
      }
      return out;
    } catch (_) { return []; }
  }

  async capture(destFile) {
    const wasLive = this.liveViewActive;
    const before = new Set((await this.listIncoming()).map((f) => f.name));
    if (wasLive && this.opts.stopLiveViewForCapture !== false) {
      // Phase-detect AF and the normal shutter path are faster and more reliable than live-view capture on older Nikons.
      await this.stopLiveView();
      await sleep(300);
    }
    const prevLast = await this.cmd('get', 'lastcaptured').catch(() => '');
    try {
      const r = await this.cmd('capture', '', '', { timeout: 15000 });
      log.info('capture command ->', r.slice(0, 120));
    } catch (e) {
      log.warn('slc=capture failed, trying CMD=Capture', e.message);
      await this.http('/?CMD=Capture', { timeout: 15000 });
    }
    const timeoutMs = (this.opts.captureTimeoutSec || 20) * 1000;
    const start = Date.now();
    const sizes = new Map();
    let found = null;
    let sawRawOnly = false;
    while (Date.now() - start < timeoutMs) {
      await sleep(250);
      const files = (await this.listIncoming()).filter((f) => !before.has(f.name));
      const jpgs = files.filter((f) => /\.jpe?g$/i.test(f.name));
      if (!jpgs.length && files.some((f) => /\.(nef|raw)$/i.test(f.name))) sawRawOnly = true;
      for (const f of jpgs) {
        // ready when size is non-zero and unchanged since the last poll
        if (f.size > 0 && sizes.get(f.name) === f.size) { found = path.join(this.incoming, f.name); break; }
        sizes.set(f.name, f.size);
      }
      if (found) break;
      // Fallback: digiCamControl reports the file name (may be saved somewhere else if session folder was not applied)
      const last = await this.cmd('get', 'lastcaptured', '', { timeout: 2000 }).catch(() => '-');
      if (last && last !== '-' && last !== prevLast && /\.jpe?g$/i.test(last)) {
        const p = path.isAbsolute(last) ? last : path.join(this.incoming, last);
        if (fs.existsSync(p)) {
          const st = await fsp.stat(p);
          if (st.size > 0 && sizes.get(p) === st.size) { found = p; break; }
          sizes.set(p, st.size);
        }
      }
    }
    if (wasLive) this.startLiveView().catch(() => {});
    if (!found) {
      if (sawRawOnly) throw new Error('Camera saved RAW only. Set image quality to JPEG Fine (L) on the camera.');
      throw new Error('Camera did not deliver a photo in time. Check focus (try MF), the USB cable and that the camera is on.');
    }
    await moveFile(found, destFile);
    // tidy any RAW companions from RAW+JPEG mode
    for (const f of (await this.listIncoming()).filter((x) => !before.has(x.name) && /\.(nef|raw)$/i.test(x.name))) {
      await moveFile(path.join(this.incoming, f.name), destFile.replace(/\.jpe?g$/i, path.extname(f.name))).catch(() => {});
    }
    return destFile;
  }

  async getBattery() {
    // Property name differs between digiCamControl versions; try the known candidates once and remember.
    const props = this.batteryProp ? [this.batteryProp] : ['camera.battery', 'camera.batterylevel', 'battery'];
    for (const p of props) {
      try {
        const v = await this.cmd('get', p, '', { timeout: 2000 });
        const n = parseInt(String(v).replace(/[^\d]/g, ''), 10);
        if (Number.isFinite(n) && n >= 0 && n <= 100 && /\d/.test(v)) { this.batteryProp = p; return n; }
      } catch (_) { /* next */ }
    }
    if (this.batteryProp === undefined) this.batteryProp = null;
    return null;
  }
}

async function moveFile(from, to) {
  try {
    await fsp.rename(from, to);
  } catch (e) {
    if (e.code !== 'EXDEV' && e.code !== 'EPERM' && e.code !== 'EBUSY') throw e;
    await sleep(200);
    await fsp.copyFile(from, to);
    await fsp.unlink(from).catch(() => {});
  }
}

module.exports = { DigiCamControlCamera, moveFile };
