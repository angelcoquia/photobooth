'use strict';
// Events and sessions on disk:
//   <data>/Events/<Event Name>/event.json
//   <data>/Events/<Event Name>/_assets/            (logo, background, custom fonts)
//   <data>/Events/<Event Name>/<YYYY-MM-DD>_session001/{shot1.jpg, ..., final.jpg, session.json}
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const EventEmitter = require('events');
const { readJson, writeJson, writeFileAtomic, safeName, slug, randomId, localDate, deepMerge, isInside } = require('./util');
const log = require('./logger').scope('events');

const DEFAULT_THEME = {
  background: '#f5f3ef',
  surface: '#ffffff',
  text: '#1c1c1e',
  muted: '#6e6a64',
  accent: '#1c1c1e',
  accentText: '#ffffff',
  headingFont: 'Playfair Display',
  bodyFont: 'Inter',
  backgroundImage: null,
  backgroundDim: 0.0,
  logo: null,
  attractTitle: '', // empty = event name
  attractSubtitle: 'Photo Booth',
  attractHint: 'Press SPACE to start',
  thankYouTitle: 'Thank you!',
  thankYouText: 'Your photo is printing. Grab it from the printer in a minute.',
  customFonts: [], // [{family, file}]
  textColorOnPrint: '#1c1c1e',
  printFont: 'Playfair Display',
};

const DEFAULT_CONSUMABLES = {
  stock: 54, // sheets the operator has for this event (e.g. 54 or 108)
  trayCapacity: 18, // SELPHY postcard cassette holds up to 18 sheets
  tray: 18,
  inkPerCassette: 36, // one ink cassette = 36 prints in KP-36IN / KP-108IN
  ink: 36,
  lowWarn: 3,
  used: 0,
};

class EventStore extends EventEmitter {
  constructor(dir) {
    super();
    this.dir = dir; // <data>/Events
    this.cache = new Map(); // id -> {event, folder}
  }

  async init() {
    await fsp.mkdir(this.dir, { recursive: true });
    await this.scan();
  }

  async scan() {
    this.cache.clear();
    for (const name of await fsp.readdir(this.dir)) {
      const ev = await readJson(path.join(this.dir, name, 'event.json'), null);
      if (ev && ev.id) this.cache.set(ev.id, { event: this.upgrade(ev), folder: path.join(this.dir, name) });
    }
  }

  upgrade(ev) {
    ev.theme = deepMerge(DEFAULT_THEME, ev.theme || {});
    ev.consumables = deepMerge(DEFAULT_CONSUMABLES, ev.consumables || {});
    ev.stats = { sessions: 0, prints: 0, ...(ev.stats || {}) };
    // One layout per event (the booked package). Older events with several keep the first.
    ev.templateIds = (ev.templateIds || []).slice(0, 1);
    ev.printLimit = Number(ev.printLimit) || 0;
    return ev;
  }

  folderOf(id) {
    const e = this.cache.get(id);
    if (!e) throw new Error(`Event not found: ${id}`);
    return e.folder;
  }

  list() {
    return [...this.cache.values()]
      .map((e) => ({ ...e.event, folder: e.folder }))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  get(id) {
    const e = this.cache.get(id);
    return e ? { ...JSON.parse(JSON.stringify(e.event)), folder: e.folder } : null;
  }

  async create({ name, date, hashtag, templateIds, theme, consumables, printLimit }) {
    const clean = safeName(name, 'Event');
    let folder = path.join(this.dir, clean);
    for (let i = 2; fs.existsSync(folder); i++) folder = path.join(this.dir, `${clean} (${i})`);
    const ev = this.upgrade({
      id: `${slug(name)}-${randomId(5)}`,
      name: String(name || 'Event').trim(),
      date: date || localDate(),
      hashtag: hashtag || '',
      templateIds: templateIds || [],
      theme: theme || {},
      consumables: consumables || {},
      printLimit: printLimit || 0,
      createdAt: new Date().toISOString(),
      nextSession: 1,
    });
    await fsp.mkdir(path.join(folder, '_assets'), { recursive: true });
    await writeJson(path.join(folder, 'event.json'), ev);
    this.cache.set(ev.id, { event: ev, folder });
    log.info('Created event', ev.name, folder);
    this.emit('change', ev.id);
    return this.get(ev.id);
  }

  async update(id, patch) {
    const e = this.cache.get(id);
    if (!e) throw new Error('Event not found');
    const p = { ...patch };
    delete p.id; delete p.folder; delete p.createdAt;
    // arrays are replaced, objects merged
    e.event = this.upgrade(deepMerge(e.event, p));
    await writeJson(path.join(e.folder, 'event.json'), e.event);
    this.emit('change', id);
    return this.get(id);
  }

  async remove(id) {
    const folder = this.folderOf(id);
    // Move to a trash folder instead of deleting: photos are precious.
    const trash = path.join(path.dirname(this.dir), 'Trash');
    await fsp.mkdir(trash, { recursive: true });
    await fsp.rename(folder, path.join(trash, `${path.basename(folder)}-${Date.now()}`));
    this.cache.delete(id);
    this.emit('change', id);
  }

  /** Copy an asset (logo/background/font) into the event's _assets folder; returns its file name. */
  async addAsset(id, srcPath) {
    const folder = this.folderOf(id);
    const ext = path.extname(srcPath).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp', '.ttf', '.otf', '.woff', '.woff2'].includes(ext)) throw new Error('Unsupported file type');
    const name = `${slug(path.basename(srcPath, ext))}-${randomId(4)}${ext}`;
    await fsp.mkdir(path.join(folder, '_assets'), { recursive: true });
    await fsp.copyFile(srcPath, path.join(folder, '_assets', name));
    return name;
  }

  assetPath(id, name) {
    if (!name) return null;
    const p = path.join(this.folderOf(id), '_assets', path.basename(name));
    return fs.existsSync(p) ? p : null;
  }

  // ---------- sessions ----------

  async nextSessionNumber(id) {
    const folder = this.folderOf(id);
    let max = 0;
    for (const n of await fsp.readdir(folder)) {
      const m = /_session(\d+)$/.exec(n);
      if (m) max = Math.max(max, Number(m[1]));
    }
    const e = this.cache.get(id).event;
    return Math.max(max + 1, e.nextSession || 1);
  }

  async createSession(eventId, templateId) {
    const number = await this.nextSessionNumber(eventId);
    const sid = `${localDate()}_session${String(number).padStart(3, '0')}`;
    const dir = path.join(this.folderOf(eventId), sid);
    await fsp.mkdir(dir, { recursive: true });
    const s = {
      id: sid, number, eventId, templateId,
      token: randomId(10), // unguessable share link token
      createdAt: new Date().toISOString(),
      status: 'capturing',
      shots: [], final: null, prints: [], retakes: 0,
    };
    await writeJson(path.join(dir, 'session.json'), s);
    await this.update(eventId, { nextSession: number + 1 });
    log.info('Session created', eventId, sid);
    return { ...s, dir };
  }

  sessionDir(eventId, sid) {
    const d = path.join(this.folderOf(eventId), path.basename(sid));
    if (!isInside(this.folderOf(eventId), d)) throw new Error('Bad session id');
    return d;
  }

  async getSession(eventId, sid) {
    const dir = this.sessionDir(eventId, sid);
    const s = await readJson(path.join(dir, 'session.json'), null);
    return s ? { ...s, dir } : null;
  }

  async updateSession(eventId, sid, patch) {
    const dir = this.sessionDir(eventId, sid);
    const s = (await readJson(path.join(dir, 'session.json'), null)) || { id: sid, eventId };
    const next = { ...s, ...patch };
    delete next.dir;
    await writeJson(path.join(dir, 'session.json'), next);
    return { ...next, dir };
  }

  /** Save one original photo. Written immediately and atomically so nothing is lost on a crash. */
  async saveShot(eventId, sid, index, buffer, ext = '.jpg') {
    const dir = this.sessionDir(eventId, sid);
    const s = await this.getSession(eventId, sid);
    const take = (s && s.retakes) || 0;
    const name = take ? `shot${index + 1}_take${take + 1}${ext}` : `shot${index + 1}${ext}`;
    await writeFileAtomic(path.join(dir, name), buffer);
    const shots = [...((s && s.shots) || [])];
    shots[index] = name;
    await this.updateSession(eventId, sid, { shots });
    return path.join(dir, name);
  }

  /** Register a photo file already written into the session folder by a camera driver. */
  async registerShot(eventId, sid, index, file) {
    const s = await this.getSession(eventId, sid);
    const shots = [...((s && s.shots) || [])];
    shots[index] = path.basename(file);
    await this.updateSession(eventId, sid, { shots });
    return file;
  }

  async saveFinal(eventId, sid, buffer) {
    const dir = this.sessionDir(eventId, sid);
    await writeFileAtomic(path.join(dir, 'final.jpg'), buffer);
    const s = await this.updateSession(eventId, sid, { final: 'final.jpg', status: 'complete', completedAt: new Date().toISOString() });
    const ev = this.cache.get(eventId).event;
    const sessions = await this.countSessions(eventId);
    if (ev.stats.sessions !== sessions) await this.update(eventId, { stats: { sessions } });
    return s;
  }

  async countSessions(eventId) {
    let n = 0;
    for (const name of await fsp.readdir(this.folderOf(eventId))) {
      if (/_session\d+$/.test(name) && fs.existsSync(path.join(this.folderOf(eventId), name, 'final.jpg'))) n++;
    }
    return n;
  }

  async listSessions(eventId) {
    const folder = this.folderOf(eventId);
    const out = [];
    for (const name of await fsp.readdir(folder)) {
      if (!/_session\d+$/.test(name)) continue;
      const dir = path.join(folder, name);
      const s = (await readJson(path.join(dir, 'session.json'), null)) || { id: name, eventId, shots: [], prints: [] };
      const hasFinal = fs.existsSync(path.join(dir, 'final.jpg'));
      const shots = (s.shots || []).filter(Boolean).filter((f) => fs.existsSync(path.join(dir, f)));
      // A session with photos but no final = interrupted (crash / timeout). Originals are kept and can be rebuilt.
      const status = hasFinal ? 'complete' : shots.length ? 'incomplete' : 'empty';
      out.push({ ...s, id: name, dir, status, shots, final: hasFinal ? 'final.jpg' : null });
    }
    out.sort((a, b) => b.id.localeCompare(a.id));
    return out;
  }

  async findByToken(token) {
    for (const { event } of this.cache.values()) {
      for (const s of await this.listSessions(event.id)) if (s.token === token) return s;
    }
    return null;
  }

  async deleteSession(eventId, sid) {
    const dir = this.sessionDir(eventId, sid);
    const trash = path.join(path.dirname(this.dir), 'Trash', path.basename(this.folderOf(eventId)));
    await fsp.mkdir(trash, { recursive: true });
    await fsp.rename(dir, path.join(trash, `${sid}-${Date.now()}`));
    const sessions = await this.countSessions(eventId);
    await this.update(eventId, { stats: { sessions } });
  }

  // ---------- consumables ----------

  async recordPrint(eventId, sheets = 1) {
    const ev = this.cache.get(eventId).event;
    const c = { ...ev.consumables };
    c.used += sheets;
    c.tray = Math.max(0, c.tray - sheets);
    c.ink = Math.max(0, c.ink - sheets);
    return this.update(eventId, { consumables: c, stats: { prints: (ev.stats.prints || 0) + sheets } });
  }

  consumableWarnings(ev) {
    const c = ev.consumables;
    const w = [];
    const stockLeft = c.stock - c.used;
    if (stockLeft <= 0) w.push({ level: 'error', code: 'paper-out', text: 'Paper stock used up' });
    else if (stockLeft <= c.lowWarn * 2) w.push({ level: 'warn', code: 'paper-low', text: `Only ${stockLeft} sheets left in stock` });
    if (c.tray <= 0) w.push({ level: 'error', code: 'tray-empty', text: 'Paper tray empty: refill the SELPHY cassette' });
    else if (c.tray <= c.lowWarn) w.push({ level: 'warn', code: 'tray-low', text: `Tray: ${c.tray} sheets left` });
    if (c.ink <= 0) w.push({ level: 'error', code: 'ink-empty', text: 'Ink cassette used up: replace it' });
    else if (c.ink <= c.lowWarn) w.push({ level: 'warn', code: 'ink-low', text: `Ink: ${c.ink} prints left` });
    if (ev.printLimit && ev.stats.prints >= ev.printLimit) w.push({ level: 'info', code: 'limit', text: 'Event print limit reached' });
    return w;
  }
}

module.exports = { EventStore, DEFAULT_THEME, DEFAULT_CONSUMABLES };
