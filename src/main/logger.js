'use strict';
// Plain-text daily log files: <data>/Logs/booth-YYYY-MM-DD.log
// Writes are synchronous appends so the last lines before a crash are never lost.
const fs = require('fs');
const path = require('path');
const util = require('util');
const { localDate } = require('./util');

let logDir = null;
const recent = []; // ring buffer for the admin "Logs" view
const MAX_RECENT = 500;

function init(dir) {
  logDir = dir;
  fs.mkdirSync(dir, { recursive: true });
  pruneOld(30);
}

function pruneOld(days) {
  try {
    const cutoff = Date.now() - days * 86400e3;
    for (const f of fs.readdirSync(logDir)) {
      const p = path.join(logDir, f);
      if (/^booth-.*\.log$/.test(f) && fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
    }
  } catch (_) { /* ignore */ }
}

function currentFile() {
  return logDir ? path.join(logDir, `booth-${localDate()}.log`) : null;
}

function write(level, scope, args) {
  const ts = new Date().toISOString();
  const msg = args.map((a) => (a instanceof Error ? (a.stack || a.message) : typeof a === 'string' ? a : util.inspect(a, { depth: 4, breakLength: 160 }))).join(' ');
  const line = `${ts} [${level.toUpperCase()}] [${scope}] ${msg}`;
  recent.push(line);
  if (recent.length > MAX_RECENT) recent.shift();
  if (process.env.BOOTH_LOG_STDOUT !== '0') {
    (level === 'error' ? console.error : console.log)(line);
  }
  const f = currentFile();
  if (f) {
    try { fs.appendFileSync(f, line + '\n'); } catch (_) { /* disk full etc: never throw from logger */ }
  }
}

function scope(name) {
  return {
    info: (...a) => write('info', name, a),
    warn: (...a) => write('warn', name, a),
    error: (...a) => write('error', name, a),
    debug: (...a) => { if (process.env.BOOTH_DEBUG) write('debug', name, a); },
  };
}

module.exports = { init, scope, recent: () => recent.slice(), currentFile, dir: () => logDir };
