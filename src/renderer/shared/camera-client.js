// Renderer side of the camera abstraction. The guest UI only uses this class:
//   client.attach(canvas) / client.startPreview() / client.stopPreview() / client.capture(sessionId, index)
// Where the pixels come from is hidden here:
//   - "main" drivers (demo, Nikon): frames are pulled from the main process, capture happens in main.
//   - "renderer" drivers (webcam, Fujifilm via HDMI capture card): getUserMedia, capture grabs a video frame.
//   - DSLR + webcam preview: preview from webcam, capture from the DSLR.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function listVideoDevices() {
  try {
    // labels are only exposed after permission has been granted once
    const s = await navigator.mediaDevices.getUserMedia({ video: true }).catch(() => null);
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    if (s) s.getTracks().forEach((t) => t.stop());
    return devs.map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
  } catch (_) {
    return [];
  }
}

export class CameraClient {
  constructor({ onStatus } = {}) {
    this.onStatus = onStatus || (() => {});
    this.cfg = null;
    this.status = null;
    this.canvas = null;
    this.previewing = false;
    this.bitmap = null; // latest main-process frame
    this.seq = 0;
    this.video = null;
    this.stream = null;
    this.streamKey = null;
    this.focus = { x: 0.5, y: 0.5 };
    this.blackCount = 0;
    this.lastFrameAt = 0;
  }

  get rendererCapture() { return this.cfg && ['webcam', 'fuji-hdmi'].includes(this.cfg.driver); }

  get webcamPreview() { return this.rendererCapture || (this.cfg && this.cfg.previewSource === 'webcam'); }

  async configure(cameraCfg) {
    const prev = JSON.stringify(this.cfg);
    this.cfg = cameraCfg;
    if (prev === JSON.stringify(cameraCfg)) return;
    await this.closeStream();
    if (this.webcamPreview) this.ensureStream();
  }

  attach(canvas) { this.canvas = canvas; }

  setFocus(x = 0.5, y = 0.5) { this.focus = { x, y }; }

  // ---------------- webcam / HDMI capture ----------------
  deviceIdFor() {
    if (this.rendererCapture) return { id: this.cfg.webcamId, label: this.cfg.webcamLabel };
    return { id: this.cfg.previewWebcamId, label: this.cfg.previewWebcamLabel };
  }

  async ensureStream() {
    if (this.stream && this.stream.active) return this.stream;
    if (this.opening) return this.opening;
    this.opening = (async () => {
      const [w, h] = String(this.cfg.webcamResolution || '1920x1080').split('x').map(Number);
      const { id, label } = this.deviceIdFor();
      let deviceId = id;
      try {
        const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
        // device IDs can change after re-plugging on Windows: fall back to the saved label
        if (deviceId && !devs.some((d) => d.deviceId === deviceId) && label) deviceId = (devs.find((d) => d.label === label) || {}).deviceId;
        if (!devs.length) throw new Error('No video device found. Plug in the webcam / HDMI capture card.');
        const constraints = { audio: false, video: { width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30 } } };
        if (deviceId) constraints.video.deviceId = { exact: deviceId };
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        await video.play();
        this.stream = stream;
        this.video = video;
        const track = stream.getVideoTracks()[0];
        track.addEventListener('ended', () => {
          this.report('error', 'Video device disconnected. Reconnecting...');
          this.stream = null;
          setTimeout(() => this.ensureStream().catch(() => {}), 2000);
        });
        const s = track.getSettings();
        this.report('connected', `${track.label || 'Camera'} ${s.width}x${s.height}`, track.label);
        return stream;
      } catch (err) {
        const msg = err.name === 'NotReadableError'
          ? 'Video device is busy (used by another app such as Camera, Zoom or OBS). Close it.'
          : err.name === 'OverconstrainedError' ? 'Selected video device not found. Choose it again in Settings > Camera.' : err.message;
        this.report('error', msg);
        this.stream = null;
        setTimeout(() => { this.opening = null; if (this.webcamPreview) this.ensureStream().catch(() => {}); }, 3000);
        throw new Error(msg);
      } finally {
        this.opening = null;
      }
    })();
    return this.opening;
  }

  report(state, message, model) {
    const previewOnly = !this.rendererCapture;
    window.booth.call('camera:report', { state, message, model, previewOnly }).catch(() => {});
    this.onStatus({ state, message, previewOnly });
  }

  async closeStream() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video = null;
  }

  // ---------------- preview ----------------
  async startPreview() {
    if (this.previewing) return;
    this.previewing = true;
    if (this.webcamPreview) {
      this.ensureStream().catch(() => {});
    } else {
      await window.booth.call('camera:startPreview').catch(() => {});
      this.pullFrames();
    }
    this.draw();
  }

  async stopPreview() {
    if (!this.previewing) return;
    this.previewing = false;
    if (!this.webcamPreview) await window.booth.call('camera:stopPreview').catch(() => {});
  }

  async pullFrames() {
    while (this.previewing && !this.webcamPreview) {
      let f = null;
      try { f = await window.booth.frame(this.seq); } catch (_) { /* ignore */ }
      if (f && f.data) {
        this.seq = f.seq;
        try {
          const bmp = await createImageBitmap(new Blob([f.data], { type: 'image/jpeg' }));
          if (this.bitmap) this.bitmap.close();
          this.bitmap = bmp;
          this.lastFrameAt = performance.now();
        } catch (_) { /* corrupt frame: skip */ }
      } else {
        await sleep(15);
      }
    }
  }

  source() {
    if (this.webcamPreview) return this.video && this.video.readyState >= 2 ? this.video : null;
    return this.bitmap;
  }

  draw() {
    if (!this.previewing) return;
    requestAnimationFrame(() => this.draw());
    const c = this.canvas;
    if (!c) return;
    const r = c.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.round(r.width * dpr));
    const H = Math.max(1, Math.round(r.height * dpr));
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const ctx = c.getContext('2d');
    const src = this.source();
    if (!src) return;
    const sw = src.videoWidth || src.width;
    const sh = src.videoHeight || src.height;
    const s = Math.max(W / sw, H / sh);
    const cw = W / s, ch = H / s;
    const sx = (sw - cw) * this.focus.x, sy = (sh - ch) * this.focus.y;
    ctx.save();
    if (this.cfg.mirrorPreview) { ctx.translate(W, 0); ctx.scale(-1, 1); }
    ctx.drawImage(src, sx, sy, cw, ch, 0, 0, W, H);
    ctx.restore();
    if (this.webcamPreview && this.cfg.blackFrameDetect && this.cfg.driver === 'fuji-hdmi') this.checkBlack(src);
  }

  checkBlack(src) {
    const now = performance.now();
    if (now - (this.lastBlackCheck || 0) < 2000) return;
    this.lastBlackCheck = now;
    const t = this.tiny || (this.tiny = Object.assign(document.createElement('canvas'), { width: 32, height: 18 }));
    const g = t.getContext('2d', { willReadFrequently: true });
    g.drawImage(src, 0, 0, 32, 18);
    const d = g.getImageData(0, 0, 32, 18).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
    const avg = sum / (d.length / 4) / 3;
    if (avg < 6) {
      this.blackCount++;
      if (this.blackCount === 3) this.report('error', 'No HDMI signal (black image). Check the camera is ON, HDMI cable, and auto power-off is disabled.');
    } else {
      if (this.blackCount >= 3) this.report('connected', 'HDMI signal OK');
      this.blackCount = 0;
    }
  }

  // ---------------- capture ----------------
  /** Take one photo for a session. Returns {file, url}. Throws an Error with a guest-safe message on failure. */
  async capture(sessionId, index) {
    if (!this.rendererCapture) return window.booth.call('session:capture', sessionId, index);
    await this.ensureStream();
    const v = this.video;
    if (!v || v.readyState < 2) throw new Error('No camera image');
    let bitmap = null;
    // ImageCapture.grabFrame gives the full-resolution frame without going through the <video> scaler
    try {
      const track = this.stream.getVideoTracks()[0];
      if (window.ImageCapture) bitmap = await new window.ImageCapture(track).grabFrame();
    } catch (_) { bitmap = null; }
    const src = bitmap || v;
    const w = src.videoWidth || src.width;
    const h = src.videoHeight || src.height;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(src, 0, 0, w, h); // NOT mirrored: saved photos read correctly
    if (bitmap) bitmap.close();
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return window.booth.call('session:saveShot', sessionId, index, bytes);
  }
}
