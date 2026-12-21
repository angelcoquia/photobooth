'use strict';
/**
 * CameraManager: the single camera API for the app.
 *  - picks the driver from settings (demo | nikon | fuji-hdmi | webcam)
 *  - reconnects automatically, never throws into the UI, reports clear status messages
 *  - buffers the latest live-view frame (renderer pulls frames = natural back-pressure)
 *  - polls battery level
 * Webcam and HDMI capture-card cameras live in the renderer (getUserMedia); for those the manager only
 * relays status that the renderer reports, and capture happens in the renderer.
 */
const path = require('path');
const fsp = require('fs/promises');
const EventEmitter = require('events');
const { DemoCamera } = require('./demo');
const { DigiCamControlCamera } = require('./digicamcontrol');
const { GPhoto2Camera } = require('./gphoto2');
const { CameraDriver } = require('./base');
const { withTimeout, sleep } = require('../util');
const log = require('../logger').scope('camera');

class RendererCamera extends CameraDriver {
  constructor(opts, kind) { super(opts); this.kind = kind; }
  get label() { return this.kind === 'fuji-hdmi' ? 'Fujifilm X-A3 (HDMI capture card)' : 'Webcam'; }
  get rendererSide() { return true; }
  async connect() { this.connected = true; this.model = this.label; }
}

const DRIVERS = [
  { id: 'demo', label: 'Demo camera (no hardware)' },
  { id: 'nikon', label: 'Nikon D5000 / Nikon DSLR (USB)' },
  { id: 'fuji-hdmi', label: 'Fujifilm X-A3 via HDMI capture card' },
  { id: 'webcam', label: 'Webcam (USB / built-in)' },
];

class CameraManager extends EventEmitter {
  constructor({ incomingDir }) {
    super();
    this.incomingDir = incomingDir;
    this.driver = null;
    this.cfg = null;
    this.status = { driver: null, state: 'disconnected', message: 'No camera', model: null, battery: null, lowBattery: false, rendererSide: false };
    this.frame = null;
    this.frameSeq = 0;
    this.previewRefs = 0;
    this.capturing = false;
    this.loopTimer = null;
    this.generation = 0;
  }

  static drivers() { return DRIVERS; }

  configure(cameraCfg) {
    const prev = this.cfg ? JSON.stringify(this.cfg) : null;
    this.cfg = cameraCfg;
    if (prev === JSON.stringify(cameraCfg) && this.driver) return;
    this.switchDriver().catch((e) => log.error('switchDriver', e));
  }

  async switchDriver() {
    const gen = ++this.generation;
    clearTimeout(this.loopTimer);
    if (this.driver) {
      const old = this.driver;
      this.driver = null;
      old.removeAllListeners();
      await old.disconnect().catch(() => {});
    }
    const c = this.cfg;
    let d;
    if (c.driver === 'nikon') {
      const backend = c.nikon.backend === 'auto' ? (process.platform === 'win32' ? 'digicamcontrol' : 'gphoto2') : c.nikon.backend;
      d = backend === 'gphoto2'
        ? new GPhoto2Camera({ ...c.nikon })
        : new DigiCamControlCamera({ ...c.nikon, incomingDir: this.incomingDir });
    } else if (c.driver === 'webcam' || c.driver === 'fuji-hdmi') {
      d = new RendererCamera(c, c.driver);
    } else {
      d = new DemoCamera(c);
    }
    if (gen !== this.generation) return;
    this.driver = d;
    d.on('frame', (jpg) => { this.frame = jpg; this.frameSeq++; });
    d.on('status', (s) => this.setStatus(s));
    d.on('error', (e) => log.warn('driver error', e.message));
    this.setStatus({ driver: c.driver, state: 'connecting', message: `Connecting to ${d.label}...`, model: null, battery: null, lowBattery: false, rendererSide: d.rendererSide });
    log.info('Camera driver ->', c.driver, d.label);
    this.loop(gen);
  }

  setStatus(patch) {
    const before = JSON.stringify(this.status);
    this.status = { ...this.status, ...patch };
    if (this.status.battery != null) this.status.lowBattery = this.status.battery <= (this.cfg ? this.cfg.lowBatteryPercent : 25);
    if (JSON.stringify(this.status) !== before) {
      if (patch.state && patch.state !== 'connected') log.warn('camera status', patch.state, patch.message || '');
      this.emit('status', this.status);
    }
  }

  /** Connection supervisor: connect, keep pinging, reconnect with backoff, poll battery. */
  async loop(gen) {
    let failures = 0;
    let lastBattery = 0;
    const step = async () => {
      if (gen !== this.generation || !this.driver) return;
      const d = this.driver;
      let delay = 3000;
      try {
        if (!d.connected) {
          await withTimeout(d.connect(), 15000, 'Camera did not answer (timeout)');
          failures = 0;
          this.setStatus({ state: 'connected', message: `${d.label} ready`, model: d.model });
          if (this.previewRefs > 0 && !d.rendererSide && this.cfg.previewSource !== 'webcam') await d.startLiveView();
        } else if (!this.capturing) {
          await withTimeout(d.ping(), 10000, 'Camera stopped responding');
          if (this.status.state !== 'connected' && !d.liveViewActive) this.setStatus({ state: 'connected', message: `${d.label} ready` });
        }
        if (!d.rendererSide && !this.capturing && Date.now() - lastBattery > 60000) {
          lastBattery = Date.now();
          const b = await withTimeout(d.getBattery(), 6000, 'battery').catch(() => null);
          if (b != null) this.setStatus({ battery: b });
        }
        delay = d.connected ? 5000 : 3000;
      } catch (err) {
        failures++;
        d.connected = false;
        await d.stopLiveView().catch(() => {});
        this.setStatus({ state: failures > 1 ? 'error' : 'connecting', message: err.message });
        delay = Math.min(10000, 2000 + failures * 1000);
      }
      if (gen === this.generation) this.loopTimer = setTimeout(step, delay);
    };
    step();
  }

  async startPreview() {
    this.previewRefs++;
    const d = this.driver;
    if (!d || d.rendererSide || this.cfg.previewSource === 'webcam') return;
    if (d.connected && !d.liveViewActive) await d.startLiveView().catch((e) => log.warn('startLiveView', e.message));
  }

  async stopPreview() {
    this.previewRefs = Math.max(0, this.previewRefs - 1);
    const d = this.driver;
    if (this.previewRefs === 0 && d && d.liveViewActive && !this.capturing) await d.stopLiveView().catch(() => {});
  }

  getFrame(afterSeq) {
    if (!this.frame || this.frameSeq === afterSeq) return null;
    return { seq: this.frameSeq, data: this.frame };
  }

  /** Capture into `dir/<baseName>.jpg`. Returns the file path. Throws an operator-friendly Error. */
  async capture(dir, baseName) {
    const d = this.driver;
    if (!d || !d.connected) throw new Error(this.status.message || 'Camera not connected');
    if (d.rendererSide) throw new Error('This camera captures in the guest window');
    if (this.capturing) throw new Error('Camera busy');
    this.capturing = true;
    const dest = path.join(dir, `${baseName}.jpg`);
    const tmp = path.join(dir, `${baseName}.part.jpg`);
    try {
      const timeout = ((this.cfg.nikon && this.cfg.nikon.captureTimeoutSec) || 20) * 1000 + 5000;
      const out = await withTimeout(d.capture(tmp), timeout, 'Camera did not deliver a photo in time');
      await fsp.rename(out, dest);
      // move companions (e.g. RAW) too
      for (const f of await fsp.readdir(dir)) {
        if (f.startsWith(`${baseName}.part.`) && f !== path.basename(tmp)) await fsp.rename(path.join(dir, f), path.join(dir, f.replace('.part', ''))).catch(() => {});
      }
      log.info('Captured', dest);
      return dest;
    } catch (err) {
      log.error('Capture failed', err.message);
      this.setStatus({ state: 'error', message: err.message });
      // A failed capture often means the camera fell asleep / was unplugged: force a reconnect.
      if (!/busy|RAW only/i.test(err.message)) d.connected = false;
      throw err;
    } finally {
      this.capturing = false;
    }
  }

  /** Renderer-side cameras report their own state (permission denied, no signal, ...). */
  reportFromRenderer(s) {
    if (!this.driver || !this.driver.rendererSide) {
      // preview-only webcam with a DSLR: surface as a warning only
      if (s && s.previewOnly) this.emit('previewStatus', s);
      return;
    }
    this.setStatus({ state: s.state, message: s.message, model: s.model || this.status.model });
  }

  // ---------- demo helpers ----------
  simulate(what) {
    const d = this.driver;
    if (!(d instanceof DemoCamera)) return false;
    if (what === 'disconnect') { d.simulateDisconnect = true; d.connected = false; d.stopLiveView(); this.setStatus({ state: 'error', message: 'Demo camera unplugged (simulated)' }); }
    if (what === 'reconnect') d.simulateDisconnect = false;
    if (what === 'lowBattery') { d.battery = 12; this.setStatus({ battery: 12 }); }
    if (what === 'fullBattery') { d.battery = 95; this.setStatus({ battery: 95 }); }
    return true;
  }

  async shutdown() {
    this.generation++;
    clearTimeout(this.loopTimer);
    if (this.driver) await this.driver.disconnect().catch(() => {});
    await sleep(0);
  }
}

module.exports = { CameraManager };
