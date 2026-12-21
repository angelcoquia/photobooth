'use strict';
/**
 * PrintQueue: one job at a time, persisted to disk so nothing is lost or double-printed on a crash.
 * A job is "busy" until BOTH the spooler reports it finished AND `minSecondsPerPrint` has elapsed
 * (the SELPHY needs ~1 minute per print; the spooler may report done earlier).
 */
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { readJsonSync, writeFileAtomicSync, randomId, sleep } = require('../util');
const { WindowsPrinter, CupsPrinter, FilePrinter, FILE_PRINTER } = require('./drivers');
const log = require('../logger').scope('print-queue');

class PrintQueue extends EventEmitter {
  constructor({ stateFile, scriptDir, fileOutDir }) {
    super();
    this.stateFile = stateFile;
    this.jobs = readJsonSync(stateFile, { jobs: [] }).jobs || [];
    this.win = new WindowsPrinter(scriptDir);
    this.cups = new CupsPrinter();
    this.file = new FilePrinter(fileOutDir);
    this.cfg = null;
    this.running = false;
    this.paused = false;
    this.printerState = { problem: null, printerStatus: 'Unknown' };
    // Jobs that were mid-print when the app died: don't re-print automatically (could double print).
    for (const j of this.jobs) {
      if (j.status === 'printing') { j.status = 'interrupted'; j.error = 'App restarted during printing. Check the printer, then Retry if it did not print.'; }
    }
    this.save();
    this.statusTimer = setInterval(() => this.pollStatus().catch(() => {}), 20000);
  }

  configure(printerCfg) {
    this.cfg = printerCfg;
    this.kick();
    this.pollStatus().catch(() => {});
  }

  backend() {
    const name = this.cfg && this.cfg.name;
    if (!name || name === FILE_PRINTER) return this.file;
    return process.platform === 'win32' ? this.win : this.cups;
  }

  save() {
    // keep the file small: last 300 finished jobs + all open ones
    const open = this.jobs.filter((j) => ['queued', 'printing', 'interrupted', 'failed'].includes(j.status));
    const closed = this.jobs.filter((j) => !open.includes(j)).slice(-300);
    this.jobs = this.jobs.filter((j) => open.includes(j) || closed.includes(j));
    writeFileAtomicSync(this.stateFile, JSON.stringify({ jobs: this.jobs }, null, 1));
  }

  snapshot() {
    const current = this.jobs.find((j) => j.status === 'printing') || null;
    const queued = this.jobs.filter((j) => j.status === 'queued');
    return {
      busy: !!current || queued.length > 0,
      current,
      queued: queued.length,
      paused: this.paused,
      printer: (this.cfg && this.cfg.name) || null,
      printerState: this.printerState,
      jobs: this.jobs.slice(-60).reverse(),
      etaSec: (queued.length + (current ? 1 : 0)) * ((this.cfg && this.cfg.minSecondsPerPrint) || 55),
    };
  }

  emitUpdate() { this.emit('update', this.snapshot()); }

  /** Position (1-based) of a job among open jobs; 0 = printing now. */
  position(jobId) {
    const open = this.jobs.filter((j) => j.status === 'printing' || j.status === 'queued');
    return open.findIndex((j) => j.id === jobId);
  }

  enqueue({ file, eventId = null, sessionId = null, kind = 'session', copies = 1, label = '' }) {
    if (!fs.existsSync(file)) throw new Error('Nothing to print: file missing');
    const created = [];
    for (let i = 0; i < Math.max(1, copies); i++) {
      const job = {
        id: `job-${Date.now()}-${randomId(4)}`, file, eventId, sessionId, kind, label,
        copy: i + 1, copies, status: 'queued', createdAt: new Date().toISOString(), message: 'Waiting',
      };
      this.jobs.push(job);
      created.push(job);
    }
    this.save();
    log.info('Enqueued', created.length, 'job(s) for', label || file);
    this.emitUpdate();
    this.kick();
    return created;
  }

  cancel(jobId) {
    const j = this.jobs.find((x) => x.id === jobId);
    if (j && ['queued', 'interrupted', 'failed'].includes(j.status)) { j.status = 'cancelled'; this.save(); this.emitUpdate(); }
  }

  retry(jobId) {
    const j = this.jobs.find((x) => x.id === jobId);
    if (j && ['interrupted', 'failed', 'cancelled'].includes(j.status)) {
      j.status = 'queued'; j.error = null; j.message = 'Waiting'; this.save(); this.emitUpdate(); this.kick();
    }
  }

  clearFinished() {
    this.jobs = this.jobs.filter((j) => ['queued', 'printing'].includes(j.status));
    this.save();
    this.emitUpdate();
  }

  setPaused(p) { this.paused = !!p; this.emitUpdate(); if (!p) this.kick(); }

  kick() {
    if (this.running || this.paused || !this.cfg) return;
    const next = this.jobs.find((j) => j.status === 'queued');
    if (!next) return;
    this.running = true;
    this.runJob(next).finally(() => { this.running = false; setImmediate(() => this.kick()); });
  }

  async runJob(job) {
    const cfg = this.cfg;
    const backend = this.backend();
    job.status = 'printing';
    job.startedAt = new Date().toISOString();
    job.printer = cfg.name || FILE_PRINTER;
    job.message = 'Sending to printer';
    job.warning = null;
    this.save();
    this.emitUpdate();
    const started = Date.now();
    try {
      await backend.print(job.file, {
        ...cfg,
        printer: cfg.name,
        docName: `PhotoBooth ${job.id}`,
      }, (u) => {
        if (u.message) job.message = u.message;
        if (u.warning) job.warning = u.warning;
        this.emitUpdate();
      });
      // honour minimum time per print so the next guest's print doesn't pile up while the SELPHY is still busy
      const minMs = (backend === this.file ? (cfg.demoSecondsPerPrint || 8) : (cfg.minSecondsPerPrint || 55)) * 1000;
      const remaining = minMs - (Date.now() - started);
      if (remaining > 0 && backend !== this.file) {
        job.message = 'Printing';
        this.emitUpdate();
        await sleep(remaining);
      }
      job.status = 'done';
      job.message = 'Printed';
      job.finishedAt = new Date().toISOString();
      log.info('Job done', job.id, `${Math.round((Date.now() - started) / 1000)}s`);
      this.emit('printed', job);
    } catch (err) {
      job.status = 'failed';
      job.error = err.message;
      job.message = 'Failed';
      log.error('Job failed', job.id, err.message);
      this.emit('failed', job);
    }
    this.save();
    this.emitUpdate();
  }

  async pollStatus() {
    if (!this.cfg || !this.cfg.name) { this.printerState = { problem: 'No printer selected', printerStatus: 'Not set' }; this.emitUpdate(); return; }
    if (this.running && this.backend() !== this.file) return; // the print helper reports during jobs
    try {
      const st = await this.backend().status(this.cfg.name);
      this.printerState = st ? { problem: st.found === false ? 'Printer not found' : st.problem || null, printerStatus: st.printerStatus || 'OK' } : this.printerState;
    } catch (e) {
      this.printerState = { problem: `Status check failed: ${e.message}`, printerStatus: 'Unknown' };
    }
    this.emitUpdate();
  }

  stop() { clearInterval(this.statusTimer); }
}

module.exports = { PrintQueue, FILE_PRINTER };
