'use strict';
// Minimal, explicit bridge between UI and main process. The UI never gets Node.js access.
const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = new Set(['state', 'config', 'camera:status', 'print:update', 'displays', 'zip:progress']);

async function call(channel, ...args) {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (r && r.ok === false) throw new Error(r.error);
  return r && Object.prototype.hasOwnProperty.call(r, 'ok') ? r.value : r;
}

contextBridge.exposeInMainWorld('booth', {
  call,
  /** Live-view frame pull: returns {seq, data: Uint8Array} or null when there's no newer frame. */
  frame: (afterSeq) => ipcRenderer.invoke('camera:frame', afterSeq),
  on(channel, cb) {
    if (!EVENTS.has(channel)) throw new Error(`Unknown event ${channel}`);
    const fn = (_e, payload) => cb(payload);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  },
  log: (level, ...msg) => ipcRenderer.invoke('ui:log', level, ...msg.map((m) => (m instanceof Error ? m.stack || m.message : typeof m === 'string' ? m : JSON.stringify(m)))),
});
