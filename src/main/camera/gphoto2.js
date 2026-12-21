'use strict';
/**
 * Nikon (and ~2500 other cameras) on macOS / Linux through the gphoto2 command line tool.
 *   macOS:  brew install gphoto2        Linux: sudo apt install gphoto2
 * Live view: `gphoto2 --capture-movie --stdout` streams MJPEG which we split into JPEG frames.
 * gphoto2 can only hold the camera once, so live view is stopped for each capture.
 */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { CameraDriver } = require('./base');
const { sleep } = require('../util');
const log = require('../logger').scope('gphoto2');

function run(args, timeout = 20000) {
  return new Promise((resolve, reject) => {
    execFile('gphoto2', args, { timeout }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message).trim().split('\n').slice(-2).join(' ');
        reject(new Error(err.code === 'ENOENT' ? 'gphoto2 is not installed (brew install gphoto2 / apt install gphoto2)' : msg));
      } else resolve(String(stdout));
    });
  });
}

class GPhoto2Camera extends CameraDriver {
  get label() { return 'Nikon DSLR (gphoto2)'; }

  async connect() {
    // macOS grabs cameras with PTPCamera; kill it so gphoto2 can claim the USB device.
    if (process.platform === 'darwin') await new Promise((r) => execFile('killall', ['PTPCamera'], () => r()));
    const out = await run(['--auto-detect'], 8000);
    const lines = out.split('\n').slice(2).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) throw new Error('No camera detected. Check the USB cable and that the camera is ON.');
    this.model = lines[0].split(/\s{2,}/)[0];
    this.connected = true;
    log.info('Detected', this.model);
  }

  async ping() {
    if (this.liveViewActive || this.busy) return;
    const out = await run(['--auto-detect'], 8000);
    if (out.split('\n').slice(2).filter((l) => l.trim()).length === 0) throw new Error('Camera disconnected');
  }

  async startLiveView() {
    if (this.proc) return;
    this.liveViewActive = true;
    const p = spawn('gphoto2', ['--capture-movie', '--stdout'], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = p;
    let buf = Buffer.alloc(0);
    p.stdout.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      // split MJPEG on SOI (FFD8) / EOI (FFD9)
      for (;;) {
        const s = buf.indexOf(Buffer.from([0xff, 0xd8]));
        if (s < 0) { buf = Buffer.alloc(0); break; }
        const e = buf.indexOf(Buffer.from([0xff, 0xd9]), s + 2);
        if (e < 0) { if (s > 0) buf = buf.subarray(s); break; }
        this.emit('frame', Buffer.from(buf.subarray(s, e + 2)));
        buf = buf.subarray(e + 2);
      }
      if (buf.length > 8e6) buf = Buffer.alloc(0);
    });
    p.stderr.on('data', () => {});
    p.on('exit', (code) => {
      this.proc = null;
      if (this.liveViewActive && !this.busy) {
        log.warn('live view process exited', code);
        this.emit('status', { state: 'error', message: 'Live view stopped. Reconnecting...' });
        this.liveViewActive = false;
        setTimeout(() => this.startLiveView().catch(() => {}), 2000);
      }
    });
  }

  async stopLiveView() {
    this.liveViewActive = false;
    const p = this.proc;
    if (!p) return;
    await new Promise((r) => {
      const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} r(); }, 2500);
      p.once('exit', () => { clearTimeout(t); r(); });
      try { p.kill('SIGINT'); } catch (_) { r(); }
    });
    this.proc = null;
    await sleep(300); // camera needs a moment to leave live view
  }

  async capture(destFile) {
    const wasLive = this.liveViewActive;
    this.busy = true;
    try {
      if (wasLive) await this.stopLiveView();
      const base = destFile.replace(/\.jpe?g$/i, '');
      await run(['--capture-image-and-download', '--force-overwrite', '--filename', `${base}.%C`], (this.opts.captureTimeoutSec || 20) * 1000);
      const dir = path.dirname(base);
      const files = (await fsp.readdir(dir)).filter((f) => f.startsWith(path.basename(base) + '.'));
      const jpg = files.find((f) => /\.jpe?g$/i.test(f));
      if (!jpg) throw new Error('Camera saved RAW only. Set image quality to JPEG Fine (L) on the camera.');
      if (path.join(dir, jpg) !== destFile) await fsp.rename(path.join(dir, jpg), destFile);
      return destFile;
    } finally {
      this.busy = false;
      if (wasLive) this.startLiveView().catch(() => {});
    }
  }

  async getBattery() {
    if (this.liveViewActive || this.busy) return this.lastBattery ?? null;
    try {
      const out = await run(['--get-config', 'batterylevel'], 5000);
      const m = /Current:\s*(\d+)/.exec(out);
      this.lastBattery = m ? Number(m[1]) : null;
      return this.lastBattery;
    } catch (_) { return null; }
  }
}

module.exports = { GPhoto2Camera, gphoto2Available: () => new Promise((r) => execFile('gphoto2', ['--version'], (e) => r(!e))), _fs: fs };
