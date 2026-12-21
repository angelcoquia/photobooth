'use strict';
/**
 * Crash watchdog. Runs as a tiny separate Node process (Electron with ELECTRON_RUN_AS_NODE=1).
 * If the booth app disappears without writing its "clean exit" flag, the watchdog relaunches it,
 * and the app resumes straight into kiosk mode with the live event.
 * Loop protection: gives up after 5 restarts within 5 minutes.
 *
 * argv: <parentPid> <flagFile> <historyFile> <execPath> [app args...]
 */
const fs = require('fs');
const { spawn } = require('child_process');

const [parentPid, flagFile, historyFile, execPath, ...appArgs] = process.argv.slice(2);
const pid = Number(parentPid);

function alive(p) {
  try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function log(msg) {
  try { fs.appendFileSync(historyFile.replace(/\.json$/, '.log'), `${new Date().toISOString()} ${msg}\n`); } catch (_) {}
}

const timer = setInterval(() => {
  if (alive(pid)) return;
  clearInterval(timer);
  let clean = false;
  try { clean = JSON.parse(fs.readFileSync(flagFile, 'utf8')).clean === true; } catch (_) {}
  if (clean) { process.exit(0); }
  let history = [];
  try { history = JSON.parse(fs.readFileSync(historyFile, 'utf8')); } catch (_) {}
  const now = Date.now();
  history = history.filter((t) => now - t < 5 * 60 * 1000);
  if (history.length >= 5) { log('Too many restarts, giving up'); process.exit(1); }
  history.push(now);
  try { fs.writeFileSync(historyFile, JSON.stringify(history)); } catch (_) {}
  log(`App (pid ${pid}) exited unexpectedly, relaunching`);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  setTimeout(() => {
    const child = spawn(execPath, [...appArgs.filter((a) => a !== '--relaunched'), '--relaunched'], { detached: true, stdio: 'ignore', env });
    child.unref();
    process.exit(0);
  }, 1500);
}, 2000);
