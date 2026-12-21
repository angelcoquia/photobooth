'use strict';
// Low-level print backends. Each `print()` resolves when the printer has (as far as we can tell) finished,
// and calls onUpdate({message, warning}) along the way.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { sleep, randomId } = require('../util');
const log = require('../logger').scope('printer');

const FILE_PRINTER = '__file__';

// ---------------- Windows (PowerShell + .NET) ----------------
let psScriptPath = null;

function ensurePsScript(dir) {
  // The .ps1 lives inside the app (possibly inside app.asar, which PowerShell cannot read): copy it out.
  if (psScriptPath && fs.existsSync(psScriptPath)) return psScriptPath;
  const src = fs.readFileSync(path.join(__dirname, 'selphy.ps1'), 'utf8');
  fs.mkdirSync(dir, { recursive: true });
  psScriptPath = path.join(dir, 'selphy.ps1');
  // BOM so Windows PowerShell 5.1 reads it as UTF-8
  fs.writeFileSync(psScriptPath, '\ufeff' + src, 'utf8');
  return psScriptPath;
}

function runPs(scriptDir, job, onLine, timeoutMs) {
  return new Promise((resolve, reject) => {
    const script = ensurePsScript(scriptDir);
    const jobFile = path.join(os.tmpdir(), `booth-print-${randomId(6)}.json`);
    fs.writeFileSync(jobFile, JSON.stringify(job), 'utf8');
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-File', script, '-JobFile', jobFile], { windowsHide: true });
    let out = '';
    let err = '';
    const lines = [];
    const timer = setTimeout(() => { try { p.kill(); } catch (_) {} }, timeoutMs);
    p.stdout.on('data', (d) => {
      out += d.toString('utf8');
      let i;
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i).trim();
        out = out.slice(i + 1);
        if (!line) continue;
        try {
          const obj = JSON.parse(line);
          lines.push(obj);
          if (onLine) onLine(obj);
        } catch (_) { log.debug('ps:', line); }
      }
    });
    p.stderr.on('data', (d) => { err += d.toString('utf8'); });
    p.on('error', (e) => { clearTimeout(timer); fs.rm(jobFile, () => {}); reject(e); });
    p.on('exit', (code) => {
      clearTimeout(timer);
      fs.rm(jobFile, () => {});
      const errLine = lines.find((l) => l.type === 'error' || l.type === 'timeout');
      if (code === 0 && !errLine) resolve(lines);
      else reject(new Error((errLine && errLine.message) || err.trim().split('\n').pop() || `PowerShell exited with ${code}`));
    });
  });
}

class WindowsPrinter {
  constructor(scriptDir) { this.scriptDir = scriptDir; }

  async print(file, opts, onUpdate) {
    const job = {
      action: 'print', printer: opts.printer, image: file, docName: opts.docName,
      engine: opts.engine || 'gdi', borderless: !!opts.borderless, paperMatch: opts.paperMatch || '',
      scalePercent: opts.scalePercent || 100, offsetXmm: opts.offsetXmm || 0, offsetYmm: opts.offsetYmm || 0,
      timeoutSec: opts.jobTimeoutSec || 240,
    };
    await runPs(this.scriptDir, job, (l) => {
      if (l.type === 'warning') onUpdate({ warning: l.message });
      else if (l.type === 'progress') onUpdate({ message: `Printing (${l.status || 'spooling'})` });
      else if (l.type === 'spooled') onUpdate({ message: 'Sent to printer' });
      else if (l.type === 'info') log.info(l.message);
    }, (job.timeoutSec + 60) * 1000);
  }

  async status(printer) {
    const lines = await runPs(this.scriptDir, { action: 'status', printer }, null, 30000);
    return lines.find((l) => l.type === 'status') || null;
  }

  async papers(printer) {
    const lines = await runPs(this.scriptDir, { action: 'papers', printer }, null, 30000);
    const l = lines.find((x) => x.type === 'papers');
    return l ? l.papers : [];
  }
}

// ---------------- macOS / Linux (CUPS) ----------------
function exec(cmd, args, timeout = 15000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve(String(stdout))));
  });
}

class CupsPrinter {
  async print(file, opts, onUpdate) {
    const args = ['-d', opts.printer, '-t', opts.docName, '-o', 'fit-to-page', '-o', `media=${opts.paperMatch || 'Postcard'}`];
    const out = await exec('lp', [...args, file]);
    const m = /request id is (\S+)/.exec(out);
    onUpdate({ message: 'Sent to printer' });
    if (!m) return;
    const id = m[1];
    const deadline = Date.now() + (opts.jobTimeoutSec || 240) * 1000;
    while (Date.now() < deadline) {
      await sleep(2000);
      const q = await exec('lpstat', ['-o', opts.printer]).catch(() => '');
      if (!q.includes(id)) return;
      const st = await exec('lpstat', ['-p', opts.printer]).catch(() => '');
      if (/disabled|paused|error/i.test(st)) onUpdate({ warning: st.split('\n')[0] });
    }
    throw new Error('Print job did not finish in time');
  }

  async status(printer) {
    const st = await exec('lpstat', ['-p', printer]).catch((e) => e.message);
    const problem = /disabled|not exist|error/i.test(st) ? st.split('\n')[0] : null;
    return { found: !/not exist|Invalid destination/i.test(st), problem, printerStatus: st.split('\n')[0] };
  }

  async papers() { return []; }
}

// ---------------- Print to file (demo / testing) ----------------
class FilePrinter {
  constructor(outDir) { this.outDir = outDir; }

  async print(file, opts, onUpdate) {
    await fsp.mkdir(this.outDir, { recursive: true });
    const dest = path.join(this.outDir, `${new Date().toISOString().replace(/[:.]/g, '-')}_${path.basename(path.dirname(file))}_${path.basename(file)}`);
    await fsp.copyFile(file, dest);
    onUpdate({ message: 'Printing (to file)' });
    log.info('Printed to file', dest);
    await sleep((opts.demoSecondsPerPrint || 8) * 1000);
    return dest;
  }

  async status() { return { found: true, problem: null, printerStatus: 'Print to file' }; }

  async papers() { return []; }
}

module.exports = { WindowsPrinter, CupsPrinter, FilePrinter, FILE_PRINTER, runPs, ensurePsScript };
