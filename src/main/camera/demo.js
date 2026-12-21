'use strict';
// Fake camera: animated live view + full-size "photos", so the whole app can be tested without hardware.
const fsp = require('fs/promises');
const { CameraDriver } = require('./base');
const { sleep } = require('../util');

let nativeImage = null;
try { ({ nativeImage } = require('electron')); } catch (_) { /* running under plain node (unit tests) */ }

const PALETTES = [
  [[238, 223, 205], [190, 160, 140]],
  [[205, 222, 238], [130, 150, 190]],
  [[222, 238, 210], [140, 175, 130]],
  [[240, 210, 220], [190, 130, 150]],
];

/**
 * Draw a simple scene into a BGRA buffer: gradient backdrop, soft "bokeh" lights and a smiling face.
 * `t` animates the scene, `variant` changes colours so each shot of a session looks different.
 */
function drawScene(w, h, t, variant = 0) {
  const buf = Buffer.alloc(w * h * 4);
  const [top, bottom] = PALETTES[variant % PALETTES.length];
  for (let y = 0; y < h; y++) {
    const k = y / h;
    const r = top[0] + (bottom[0] - top[0]) * k;
    const g = top[1] + (bottom[1] - top[1]) * k;
    const b = top[2] + (bottom[2] - top[2]) * k;
    for (let x = 0, i = y * w * 4; x < w; x++, i += 4) {
      buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = 255;
    }
  }
  const s = Math.min(w, h);
  // bokeh lights
  for (let n = 0; n < 9; n++) {
    const cx = w * (0.1 + ((n * 0.137 + Math.sin(t * 0.3 + n) * 0.04 + 1) % 0.8));
    const cy = h * (0.15 + ((n * 0.293) % 0.5) + Math.cos(t * 0.4 + n) * 0.02);
    blend(buf, w, h, cx, cy, s * (0.04 + (n % 3) * 0.02), [255, 250, 235], 0.35);
  }
  // person: shoulders + head + face
  const cx = w / 2 + Math.sin(t * 0.8) * s * 0.03;
  const headY = h * 0.45;
  const hr = s * 0.17;
  ellipse(buf, w, h, cx, h * 0.98, s * 0.38, s * 0.26, [70, 70, 90]);
  ellipse(buf, w, h, cx, headY, hr, hr * 1.15, [240, 200, 170]);
  ellipse(buf, w, h, cx, headY - hr * 0.75, hr * 1.02, hr * 0.55, [70, 50, 40]); // hair
  const blink = Math.sin(t * 2.1) > 0.97 ? 0.15 : 1;
  ellipse(buf, w, h, cx - hr * 0.38, headY - hr * 0.1, hr * 0.09, hr * 0.12 * blink, [40, 40, 50]);
  ellipse(buf, w, h, cx + hr * 0.38, headY - hr * 0.1, hr * 0.09, hr * 0.12 * blink, [40, 40, 50]);
  // smile: thick arc
  for (let a = 0.15; a <= Math.PI - 0.15; a += 0.02) {
    ellipse(buf, w, h, cx + Math.cos(a) * hr * 0.45, headY + hr * 0.25 + Math.sin(a) * hr * 0.3, hr * 0.05, hr * 0.05, [170, 60, 70]);
  }
  ellipse(buf, w, h, cx - hr * 0.6, headY + hr * 0.25, hr * 0.13, hr * 0.08, [245, 170, 160], 0.5);
  ellipse(buf, w, h, cx + hr * 0.6, headY + hr * 0.25, hr * 0.13, hr * 0.08, [245, 170, 160], 0.5);
  return buf;
}

function ellipse(buf, w, h, cx, cy, rx, ry, [r, g, b], alpha = 1) {
  const x0 = Math.max(0, Math.floor(cx - rx)), x1 = Math.min(w - 1, Math.ceil(cx + rx));
  const y0 = Math.max(0, Math.floor(cy - ry)), y1 = Math.min(h - 1, Math.ceil(cy + ry));
  for (let y = y0; y <= y1; y++) {
    const dy = (y - cy) / ry;
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx;
      const d = dx * dx + dy * dy;
      if (d > 1) continue;
      const edge = Math.min(1, (1 - d) * Math.min(rx, ry) * 0.5); // cheap anti-aliasing
      const a = alpha * edge;
      const i = (y * w + x) * 4;
      buf[i] = buf[i] * (1 - a) + b * a;
      buf[i + 1] = buf[i + 1] * (1 - a) + g * a;
      buf[i + 2] = buf[i + 2] * (1 - a) + r * a;
    }
  }
}

function blend(buf, w, h, cx, cy, rad, color, alpha) {
  const x0 = Math.max(0, Math.floor(cx - rad)), x1 = Math.min(w - 1, Math.ceil(cx + rad));
  const y0 = Math.max(0, Math.floor(cy - rad)), y1 = Math.min(h - 1, Math.ceil(cy + rad));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - cx, y - cy) / rad;
      if (d > 1) continue;
      const a = alpha * (1 - d * d);
      const i = (y * w + x) * 4;
      buf[i] = buf[i] * (1 - a) + color[2] * a;
      buf[i + 1] = buf[i + 1] * (1 - a) + color[1] * a;
      buf[i + 2] = buf[i + 2] * (1 - a) + color[0] * a;
    }
  }
}

function toJpeg(bgra, w, h, quality) {
  if (!nativeImage) throw new Error('Demo camera needs Electron');
  return nativeImage.createFromBitmap(bgra, { width: w, height: h }).toJPEG(quality);
}

class DemoCamera extends CameraDriver {
  constructor(opts) {
    super(opts);
    this.timer = null;
    this.t = 0;
    this.shotCount = 0;
    this.battery = 80;
    this.simulateDisconnect = false;
  }

  get label() { return 'Demo camera'; }

  async connect() {
    await sleep(300);
    if (this.simulateDisconnect) throw new Error('Demo camera "unplugged" (simulated). Use admin > Settings to reconnect.');
    this.connected = true;
    this.model = 'Demo Camera';
  }

  async ping() {
    if (this.simulateDisconnect) throw new Error('Demo camera "unplugged" (simulated)');
  }

  async startLiveView() {
    if (this.timer) return;
    this.liveViewActive = true;
    const w = 960, h = 640;
    this.timer = setInterval(() => {
      if (this.simulateDisconnect) return;
      this.t += 1 / 15;
      try { this.emit('frame', toJpeg(drawScene(w, h, this.t, this.shotCount), w, h, 70)); } catch (e) { this.emit('error', e); }
    }, 1000 / 15);
  }

  async stopLiveView() {
    clearInterval(this.timer);
    this.timer = null;
    this.liveViewActive = false;
  }

  async capture(destFile) {
    if (this.simulateDisconnect) throw new Error('Camera not connected');
    await sleep(400); // shutter lag
    const w = 2400, h = 1600;
    const jpg = toJpeg(drawScene(w, h, this.t, this.shotCount), w, h, 92);
    this.shotCount++;
    this.battery = Math.max(5, this.battery - 1);
    await fsp.writeFile(destFile, jpg);
    return destFile;
  }

  async getBattery() { return this.battery; }
}

module.exports = { DemoCamera, drawScene };
