'use strict';
/**
 * Sharing module.
 *
 * Providers implement:
 *   id                       string
 *   start(cfg) / stop()      lifecycle (called when the event goes live / settings change)
 *   onSessionComplete(s)     called after final.jpg is saved; MUST NOT block the booth (return quickly)
 *   info(s)                  -> { url, qrDataUrl } or null, shown on the guest's final screen
 *   status()                 -> { ok, message } for the admin dashboard
 *
 * Built-in: "none" and "qr" (local gallery over Wi-Fi hotspot).
 * Cloud upload (later): write a provider that pushes jobs into UploadQueue below. The queue is persisted,
 * retries with backoff while offline, and never blocks the guest flow.
 */
const QRCode = require('qrcode');
const { GalleryServer, pickHostIp, listAddresses } = require('./gallery-server');
const { readJsonSync, writeFileAtomicSync, sleep } = require('../util');
const log = require('../logger').scope('sharing');

class LocalGalleryProvider {
  constructor(deps) {
    this.id = 'qr';
    this.server = new GalleryServer(deps);
    this.cfg = null;
  }

  async start(cfg) {
    this.cfg = cfg;
    await this.server.start(cfg.port || 8080);
  }

  async stop() { await this.server.stop(); }

  onSessionComplete() { /* files are served straight from the event folder: nothing to do */ }

  hostIp() { return pickHostIp(this.cfg && this.cfg.host); }

  async info(session) {
    if (!this.server.running() || !session || !session.token) return null;
    const url = this.server.sessionUrl(session.token, this.hostIp());
    const qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 480, errorCorrectionLevel: 'M' });
    const out = { url, qrDataUrl, wifiName: this.cfg.wifiName || '', wifiPassword: this.cfg.showWifiPassword ? this.cfg.wifiPassword || '' : '' };
    if (this.cfg.wifiName && this.cfg.wifiQr !== false) {
      // Standard Wi-Fi QR: phones offer to join the network when they scan it.
      const e = (v) => String(v || '').replace(/([\\;,:"])/g, '\\$1');
      const wifi = `WIFI:T:${this.cfg.wifiPassword ? 'WPA' : 'nopass'};S:${e(this.cfg.wifiName)};${this.cfg.wifiPassword ? `P:${e(this.cfg.wifiPassword)};` : ''};`;
      out.wifiQrDataUrl = await QRCode.toDataURL(wifi, { margin: 1, width: 480, errorCorrectionLevel: 'M' });
    }
    return out;
  }

  status() {
    if (this.server.error) return { ok: false, message: this.server.error };
    if (!this.server.running()) return { ok: false, message: 'Gallery server stopped' };
    const ip = this.hostIp();
    const hotspot = ip === '192.168.137.1';
    return {
      ok: true,
      message: `Gallery at http://${ip}:${this.server.port}/` + (hotspot ? ' (Windows Mobile Hotspot)' : ''),
      ip, port: this.server.port, hotspot, addresses: listAddresses(),
    };
  }
}

/**
 * Generic persisted upload queue for future cloud providers. Example use:
 *   const q = new UploadQueue(file, async (item) => { await uploadToCloud(item.file) });
 *   q.add({ file, sessionId });
 * Items survive restarts; failures retry with exponential backoff (max 10 min) without touching the booth.
 */
class UploadQueue {
  constructor(stateFile, worker) {
    this.stateFile = stateFile;
    this.worker = worker;
    this.items = readJsonSync(stateFile, { items: [] }).items;
    this.running = false;
  }

  add(item) {
    this.items.push({ ...item, attempts: 0, nextAt: 0, status: 'pending' });
    this.persist();
    this.run();
  }

  persist() { writeFileAtomicSync(this.stateFile, JSON.stringify({ items: this.items })); }

  async run() {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const now = Date.now();
        const item = this.items.find((i) => i.status === 'pending' && i.nextAt <= now);
        if (!item) {
          const next = this.items.filter((i) => i.status === 'pending').map((i) => i.nextAt).sort()[0];
          if (!next) break;
          await sleep(Math.min(60000, next - now));
          continue;
        }
        try {
          await this.worker(item);
          item.status = 'done';
        } catch (e) {
          item.attempts++;
          item.error = e.message;
          item.nextAt = Date.now() + Math.min(600000, 5000 * 2 ** item.attempts);
        }
        this.persist();
      }
    } finally {
      this.running = false;
    }
  }
}

class SharingManager {
  constructor(deps) {
    this.deps = deps;
    this.providers = { qr: new LocalGalleryProvider(deps) };
    this.mode = 'none';
  }

  active() { return this.providers[this.mode] || null; }

  async apply(sharingCfg, live) {
    const want = live ? sharingCfg.mode : 'none';
    for (const [id, p] of Object.entries(this.providers)) {
      if (id !== want) await p.stop().catch(() => {});
    }
    this.mode = want;
    const p = this.active();
    if (p) await p.start(sharingCfg).catch((e) => log.error('provider start failed', e));
  }

  onSessionComplete(session) {
    const p = this.active();
    if (p) {
      try { p.onSessionComplete(session); } catch (e) { log.error('onSessionComplete', e); }
    }
  }

  async info(session) {
    const p = this.active();
    return p ? p.info(session).catch(() => null) : null;
  }

  status() {
    const p = this.active();
    return p ? { mode: this.mode, ...p.status() } : { mode: 'none', ok: true, message: 'Sharing off' };
  }

  async stop() {
    for (const p of Object.values(this.providers)) await p.stop().catch(() => {});
  }
}

module.exports = { SharingManager, UploadQueue };
