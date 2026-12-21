'use strict';
// Export every photo of an event (originals + finals) into one ZIP for the client.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const yazl = require('yazl');

async function exportEventZip(eventFolder, sessions, destFile, onProgress) {
  const zip = new yazl.ZipFile();
  const out = fs.createWriteStream(destFile);
  const done = new Promise((resolve, reject) => { out.on('close', resolve); out.on('error', reject); zip.outputStream.on('error', reject); });
  zip.outputStream.pipe(out);
  let count = 0;
  const total = sessions.length;
  for (const s of sessions) {
    const dir = path.join(eventFolder, s.id);
    let files = [];
    try { files = await fsp.readdir(dir); } catch (_) { continue; }
    for (const f of files) {
      if (!/\.(jpe?g|png|nef)$/i.test(f) || f.includes('.part.') || f === 'print.jpg') continue;
      // JPEGs are already compressed: store them without deflate (much faster)
      const isFinal = f === 'final.jpg';
      zip.addFile(path.join(dir, f), isFinal ? `Finals/${s.id}.jpg` : `Originals/${s.id}/${f}`, { compress: false });
    }
    count++;
    if (onProgress) onProgress(count, total);
  }
  zip.end();
  await done;
  return destFile;
}

module.exports = { exportEventZip };
