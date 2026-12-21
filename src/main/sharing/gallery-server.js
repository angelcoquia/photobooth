'use strict';
/**
 * Tiny offline web gallery. Guests join the laptop's Wi-Fi hotspot, scan a QR code and land on
 *   http://<laptop-ip>:<port>/s/<token>   -> their session page with a download button
 * Tokens are random per session, so guests cannot browse other people's photos
 * (unless "show all photos" is enabled, which adds an index at /).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const log = require('../logger').scope('gallery');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Pick the IP guests should use. Windows Mobile Hotspot is always 192.168.137.1. */
function pickHostIp(preferred) {
  if (preferred && preferred !== 'auto') return preferred;
  const all = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) all.push({ name, address: a.address });
  }
  const hotspot = all.find((a) => a.address === '192.168.137.1');
  if (hotspot) return hotspot.address;
  const lan = all.find((a) => /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(a.address) && !/vEthernet|VirtualBox|VMware|WSL|docker/i.test(a.name));
  return (lan || all[0] || { address: '127.0.0.1' }).address;
}

function listAddresses() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
  }
  return out;
}

class GalleryServer {
  constructor({ events, getActiveEvent, getConfig }) {
    this.events = events;
    this.getActiveEvent = getActiveEvent;
    this.getConfig = getConfig;
    this.server = null;
    this.port = null;
    this.error = null;
  }

  running() { return !!this.server; }

  async start(port) {
    if (this.server && this.port === port) return;
    await this.stop();
    this.error = null;
    await new Promise((resolve) => {
      const srv = http.createServer((req, res) => this.handle(req, res).catch((e) => {
        log.error('request failed', e);
        if (!res.headersSent) res.writeHead(500);
        res.end('Error');
      }));
      srv.on('error', (e) => {
        this.error = e.code === 'EADDRINUSE' ? `Port ${port} is already in use: change it in Settings > Sharing` : e.message;
        log.error('gallery server error', e.message);
        this.server = null;
        resolve();
      });
      srv.listen(port, '0.0.0.0', () => {
        this.server = srv;
        this.port = port;
        log.info('Gallery listening on port', port);
        resolve();
      });
    });
  }

  async stop() {
    if (!this.server) return;
    const s = this.server;
    this.server = null;
    await new Promise((r) => s.close(() => r()));
    s.closeAllConnections?.();
  }

  sessionUrl(token, hostIp) {
    return `http://${hostIp}:${this.port}/s/${token}`;
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const parts = url.pathname.split('/').filter(Boolean);
    const cfg = this.getConfig();
    const ev = this.getActiveEvent();
    if (parts[0] === 's' && parts[1]) {
      const s = await this.events.findByToken(parts[1]);
      if (!s || !s.final) return this.page(res, ev, 'Photo not found', '<p class="muted">This photo is not available yet. Try again in a moment.</p>', 404);
      const ev2 = this.events.get(s.eventId) || ev;
      if (parts[2] === 'photo.jpg' || parts[2] === 'download') {
        return this.sendFile(res, path.join(s.dir, s.final), parts[2] === 'download' ? `${(ev2 && ev2.name) || 'photo'}-${s.id}.jpg` : null);
      }
      if (parts[2] === 'original' && cfg.sharing.allowOriginalsDownload) {
        const i = Number(parts[3]) || 0;
        const f = s.shots[i];
        if (f) return this.sendFile(res, path.join(s.dir, f), `${s.id}-${i + 1}.jpg`);
      }
      const originals = cfg.sharing.allowOriginalsDownload
        ? `<div class="orig">${s.shots.map((_, i) => `<a href="/s/${esc(s.token)}/original/${i}">Original ${i + 1}</a>`).join(' ')}</div>` : '';
      return this.page(res, ev2, ev2 ? ev2.name : 'Your photo', `
        <img class="photo" src="/s/${esc(s.token)}/photo.jpg" alt="Your photo">
        <a class="btn" href="/s/${esc(s.token)}/download" download>Download photo</a>
        <p class="muted">iPhone: tap and hold the photo, then "Save to Photos".<br>Android: tap Download.</p>
        ${originals}`);
    }
    if (parts.length === 0) {
      if (!cfg.sharing.showAllPhotos || !ev) return this.page(res, ev, ev ? ev.name : 'Photo Booth', '<p class="muted">Scan the QR code shown on the booth screen to get your photo.</p>');
      const sessions = (await this.events.listSessions(ev.id)).filter((s) => s.final);
      return this.page(res, ev, ev.name, `<div class="grid">${sessions.map((s) => `<a href="/s/${esc(s.token)}"><img loading="lazy" src="/s/${esc(s.token)}/photo.jpg"></a>`).join('')}</div>`);
    }
    if (parts[0] === 'favicon.ico') { res.writeHead(204); return res.end(); }
    return this.page(res, ev, 'Not found', '', 404);
  }

  sendFile(res, file, downloadName) {
    fs.stat(file, (err, st) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      const headers = { 'Content-Type': 'image/jpeg', 'Content-Length': st.size, 'Cache-Control': 'no-store' };
      if (downloadName) headers['Content-Disposition'] = `attachment; filename="${downloadName.replace(/[^\w.-]+/g, '_')}"`;
      res.writeHead(200, headers);
      fs.createReadStream(file).pipe(res);
    });
  }

  page(res, ev, title, body, code = 200) {
    const t = (ev && ev.theme) || {};
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>
  :root{--bg:${esc(t.background || '#f5f3ef')};--fg:${esc(t.text || '#1c1c1e')};--muted:${esc(t.muted || '#6e6a64')};--accent:${esc(t.accent || '#1c1c1e')};--accentText:${esc(t.accentText || '#fff')}}
  *{box-sizing:border-box}body{margin:0;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;background:var(--bg);color:var(--fg);text-align:center;padding:24px 16px 48px}
  h1{font-family:Georgia,'Times New Roman',serif;font-weight:400;font-size:28px;margin:8px 0 20px}
  .photo{max-width:100%;max-height:70vh;border-radius:6px;box-shadow:0 10px 30px rgba(0,0,0,.15);background:#fff}
  .btn{display:block;margin:22px auto 10px;max-width:320px;padding:16px;border-radius:999px;background:var(--accent);color:var(--accentText);text-decoration:none;font-weight:600;font-size:18px}
  .muted{color:var(--muted);font-size:14px;line-height:1.5}.orig a{color:var(--fg);margin:0 6px;font-size:14px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px}.grid img{width:100%;border-radius:4px}
</style></head><body><h1>${esc(title)}</h1>${body}</body></html>`;
    res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
  }
}

module.exports = { GalleryServer, pickHostIp, listAddresses };
