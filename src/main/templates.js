'use strict';
// Template library: <data>/Templates/<id>/template.json (+ overlay.png)
// The JSON + PNG pair is also the import/export format, so templates are reusable between laptops.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { readJson, writeJson, writeFileAtomic, slug, randomId, isInside } = require('./util');
const log = require('./logger').scope('templates');

const PRINT_W = 1800; // 6 in @ 300 dpi
const PRINT_H = 1200; // 4 in @ 300 dpi

function num(v, d, min = -1e6, max = 1e6) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
}

function normalize(t) {
  const width = Math.round(num(t.width, PRINT_W, 100, 10000));
  const height = Math.round(num(t.height, PRINT_H, 100, 10000));
  const slots = (Array.isArray(t.slots) ? t.slots : []).map((s, i) => ({
    id: String(s.id || `slot${i + 1}`),
    x: num(s.x, 0), y: num(s.y, 0),
    w: num(s.w, 100, 10), h: num(s.h, 100, 10),
    shot: Math.round(num(s.shot, i, 0, 9)),
    layer: s.layer === 'above' ? 'above' : 'below',
    focusX: num(s.focusX, 0.5, 0, 1),
    focusY: num(s.focusY, 0.5, 0, 1),
    zoom: num(s.zoom, 1, 1, 4),
    radius: num(s.radius, 0, 0, 2000),
    rotation: num(s.rotation, 0, -45, 45),
  }));
  const texts = (Array.isArray(t.texts) ? t.texts : []).map((x, i) => ({
    id: String(x.id || `text${i + 1}`),
    kind: ['eventName', 'date', 'hashtag', 'custom'].includes(x.kind) ? x.kind : 'custom',
    text: String(x.text || ''),
    x: num(x.x, width / 2), y: num(x.y, height - 80),
    size: num(x.size, 60, 6, 1000),
    font: x.font ? String(x.font) : null, // null = event theme font
    weight: String(x.weight || '400'),
    italic: !!x.italic,
    color: x.color ? String(x.color) : null, // null = event theme text colour
    align: ['left', 'center', 'right'].includes(x.align) ? x.align : 'center',
    letterSpacing: num(x.letterSpacing, 0, -50, 200),
    uppercase: !!x.uppercase,
    maxWidth: num(x.maxWidth, 0, 0, 10000),
    format: ['long', 'short', 'numeric', 'dots', 'dashes', 'iso'].includes(x.format) ? x.format : 'long',
  }));
  const shots = slots.length ? Math.max(...slots.map((s) => s.shot)) + 1 : 0;
  return {
    formatVersion: 1,
    id: String(t.id),
    name: String(t.name || 'Untitled template').slice(0, 80),
    layout: ['single', 'strip', 'grid', 'threeup', 'custom'].includes(t.layout) ? t.layout : 'custom',
    description: String(t.description || ''),
    width, height,
    background: String(t.background || '#ffffff'),
    overlay: t.overlay ? path.basename(String(t.overlay)) : null,
    shots,
    slots,
    texts,
    cutGuides: (Array.isArray(t.cutGuides) ? t.cutGuides : []).map((g) => ({
      x1: num(g.x1, 0), y1: num(g.y1, 0), x2: num(g.x2, 0), y2: num(g.y2, 0),
    })),
    builtin: !!t.builtin,
    createdAt: t.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

class TemplateStore {
  constructor(dir, starterDir) {
    this.dir = dir;
    this.starterDir = starterDir;
  }

  async init() {
    await fsp.mkdir(this.dir, { recursive: true });
    await this.installStarters(false);
  }

  /** Copy bundled starter templates into the library (never overwrites unless force). */
  async installStarters(force) {
    if (!this.starterDir || !fs.existsSync(this.starterDir)) return;
    for (const name of await fsp.readdir(this.starterDir)) {
      const src = path.join(this.starterDir, name);
      if (!fs.existsSync(path.join(src, 'template.json'))) continue;
      const dst = path.join(this.dir, name);
      if (fs.existsSync(dst) && !force) continue;
      await fsp.mkdir(dst, { recursive: true });
      for (const f of await fsp.readdir(src)) {
        if (/\.(json|png)$/i.test(f)) await fsp.copyFile(path.join(src, f), path.join(dst, f));
      }
      log.info('Installed starter template', name);
    }
  }

  tdir(id) {
    const d = path.join(this.dir, slug(id) === id ? id : slug(id));
    if (!isInside(this.dir, d)) throw new Error('Bad template id');
    return d;
  }

  async list() {
    const out = [];
    let names = [];
    try { names = await fsp.readdir(this.dir); } catch (_) { return out; }
    for (const name of names) {
      const t = await readJson(path.join(this.dir, name, 'template.json'), null);
      if (t && t.id) out.push(this.decorate(t));
    }
    const order = { single: 0, strip: 1, grid: 2, threeup: 3, custom: 4 };
    out.sort((a, b) => (order[a.layout] - order[b.layout]) || a.name.localeCompare(b.name));
    return out;
  }

  decorate(t) {
    const d = this.tdir(t.id);
    return {
      ...t,
      dirPath: d,
      overlayPath: t.overlay && fs.existsSync(path.join(d, t.overlay)) ? path.join(d, t.overlay) : null,
    };
  }

  async get(id) {
    const t = await readJson(path.join(this.tdir(id), 'template.json'), null);
    return t ? this.decorate(t) : null;
  }

  async save(t) {
    if (!t.id) t.id = `${slug(t.name || 'template')}-${randomId(4)}`;
    const clean = normalize(t);
    await writeJson(path.join(this.tdir(clean.id), 'template.json'), clean);
    return this.decorate(clean);
  }

  async remove(id) {
    await fsp.rm(this.tdir(id), { recursive: true, force: true });
  }

  async duplicate(id, name) {
    const t = await this.get(id);
    if (!t) throw new Error('Template not found');
    const copy = { ...t, id: `${slug(name || t.name)}-${randomId(4)}`, name: name || `${t.name} (copy)`, builtin: false, createdAt: null };
    const saved = await this.save(copy);
    if (t.overlayPath) await fsp.copyFile(t.overlayPath, path.join(this.tdir(saved.id), t.overlay));
    return this.get(saved.id);
  }

  /** Save an overlay PNG (bytes) into a template folder. */
  async setOverlay(id, pngBuffer) {
    const buf = Buffer.from(pngBuffer);
    if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('Overlay must be a PNG file');
    const t = await this.get(id);
    if (!t) throw new Error('Template not found');
    const file = `overlay-${Date.now()}.png`; // new name each time = no stale image cache
    await writeFileAtomic(path.join(this.tdir(id), file), buf);
    if (t.overlay && t.overlay !== file) await fsp.rm(path.join(this.tdir(id), t.overlay), { force: true });
    t.overlay = file;
    return this.save(t);
  }

  async clearOverlay(id) {
    const t = await this.get(id);
    if (t && t.overlay) await fsp.rm(path.join(this.tdir(id), t.overlay), { force: true });
    t.overlay = null;
    return this.save(t);
  }

  /**
   * Import from files picked by the user: a template.json (+ the PNG it names, looked up next to it),
   * or a JSON + PNG selected together, or a lone PNG (slots are then auto-detected in the editor).
   */
  async importFiles(files) {
    const jsons = files.filter((f) => /\.json$/i.test(f));
    const pngs = files.filter((f) => /\.png$/i.test(f));
    const imported = [];
    for (const j of jsons) {
      const raw = JSON.parse(await fsp.readFile(j, 'utf8'));
      const id = `${slug(raw.name || path.basename(j, '.json'))}-${randomId(4)}`;
      const t = await this.save({ ...raw, id, builtin: false, createdAt: null });
      let png = null;
      if (raw.overlay) {
        const beside = path.join(path.dirname(j), path.basename(raw.overlay));
        if (fs.existsSync(beside)) png = beside;
      }
      if (!png && pngs.length === 1 && jsons.length === 1) png = pngs[0];
      if (png) await this.setOverlay(t.id, await fsp.readFile(png));
      imported.push(await this.get(t.id));
    }
    if (!jsons.length) {
      for (const p of pngs) {
        const buf = await fsp.readFile(p);
        const { width, height } = pngSize(buf);
        const name = path.basename(p, path.extname(p));
        const t = await this.save({ id: `${slug(name)}-${randomId(4)}`, name, layout: 'custom', width, height, slots: [], texts: [] });
        await this.setOverlay(t.id, buf);
        imported.push({ ...(await this.get(t.id)), needsSlotDetection: true });
      }
    }
    return imported;
  }

  /** Export template.json + overlay PNG into a folder (named after the template). */
  async exportTo(id, destDir) {
    const t = await this.get(id);
    if (!t) throw new Error('Template not found');
    const out = path.join(destDir, slug(t.name));
    await fsp.mkdir(out, { recursive: true });
    const { dirPath, overlayPath, ...json } = t;
    if (overlayPath) {
      await fsp.copyFile(overlayPath, path.join(out, `${slug(t.name)}.png`));
      json.overlay = `${slug(t.name)}.png`;
    }
    await writeJson(path.join(out, `${slug(t.name)}.json`), json);
    return out;
  }
}

/** Read width/height from a PNG header without decoding it. */
function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('Not a PNG file');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

module.exports = { TemplateStore, normalize, pngSize, PRINT_W, PRINT_H };
