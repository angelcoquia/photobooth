'use strict';
// Small, dependency-free helpers shared by the main process.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

/**
 * Write a file atomically: write to a temp file, fsync, then rename over the target.
 * A crash mid-write never leaves a half-written file (important for photos and JSON state).
 */
async function writeFileAtomic(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fh = await fsp.open(tmp, 'w');
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await renameWithRetry(tmp, file);
}

function writeFileAtomicSync(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

// On Windows, antivirus / indexers can briefly lock a file; retry rename a few times.
async function renameWithRetry(from, to, tries = 8) {
  for (let i = 0; ; i++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      if (i >= tries || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      await sleep(40 * (i + 1));
    }
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // Corrupt JSON: keep a copy for debugging, fall back to default.
      try { await fsp.copyFile(file, `${file}.corrupt-${Date.now()}`); } catch (_) { /* ignore */ }
    }
    return fallback;
  }
}

function readJsonSync(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      try { fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`); } catch (_) { /* ignore */ }
    }
    return fallback;
  }
}

function writeJson(file, obj) {
  return writeFileAtomic(file, JSON.stringify(obj, null, 2));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Make a string safe as a Windows/macOS folder name. */
function safeName(name, fallback = 'untitled') {
  const s = String(name || '')
    .normalize('NFKD')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  const reserved = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
  if (!s || reserved.test(s)) return fallback;
  return s.slice(0, 80);
}

function slug(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'item';
}

function randomId(len = 8) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function deepMerge(base, patch) {
  if (Array.isArray(patch) || typeof patch !== 'object' || patch === null) return patch;
  const out = { ...(typeof base === 'object' && base && !Array.isArray(base) ? base : {}) };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? deepMerge(out[k], v) : v;
  }
  return out;
}

/** Ensure `child` is inside `parent` (prevents path traversal from renderer / HTTP input). */
function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function withTimeout(promise, ms, message = 'Timed out') {
  let t;
  return Promise.race([
    promise.finally(() => clearTimeout(t)),
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(message)), ms); }),
  ]);
}

module.exports = {
  writeFileAtomic, writeFileAtomicSync, readJson, readJsonSync, writeJson, sleep,
  safeName, slug, randomId, localDate, deepMerge, isInside, withTimeout, renameWithRetry,
};
