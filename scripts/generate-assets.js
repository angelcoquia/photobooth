'use strict';
/**
 * Generates the bundled starter templates (overlay PNG + template.json) and the Canva sizing guides.
 * Run with:  npx electron scripts/generate-assets.js     (or: npm run assets)
 * Output: assets/starter-templates/<id>/, assets/sizing-guides/*.png, assets/icon.png
 */
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const OUT_T = path.join(ROOT, 'assets', 'starter-templates');
const OUT_G = path.join(ROOT, 'assets', 'sizing-guides');

const PAPER = '#fbfaf7';
const LINE = '#d9d3ca';

function txt(kind, x, y, size, extra = {}) {
  return { kind, x, y, size, align: 'center', font: null, color: null, ...extra };
}

function strip(offsetX) {
  const ys = [40, 524, 1008];
  return ys.map((y, i) => ({ x: offsetX + 40, y, w: 520, h: 460, shot: i }));
}

function strip4(offsetX) {
  // 4 landscape 3:2 photos per 2x6 strip
  const ys = [40, 411, 782, 1153];
  return ys.map((y, i) => ({ x: offsetX + 40, y, w: 520, h: 347, shot: i }));
}

const LAYOUTS = [
  {
    id: 'starter-single', name: 'Classic Single', layout: 'single', width: 1800, height: 1200,
    description: 'One large photo, event name and date below.',
    slots: [{ x: 60, y: 60, w: 1680, h: 900, shot: 0 }],
    texts: [
      txt('eventName', 900, 1042, 78, { weight: '400' }),
      txt('date', 900, 1122, 30, { font: 'Inter', weight: '600', uppercase: true, letterSpacing: 8 }),
      txt('hashtag', 900, 1166, 26, { font: 'Inter', weight: '400' }),
    ],
    dividers: [[870, 1084, 930, 1084]],
  },
  {
    id: 'starter-strips', name: 'Photo Strips (2x6)', layout: 'strip', width: 1200, height: 1800,
    description: 'Three photos, two identical 2x6 strips side by side on one 4x6. Cut down the middle.',
    slots: [...strip(0), ...strip(600)],
    texts: [0, 600].flatMap((ox) => [
      txt('eventName', ox + 300, 1585, 54, { maxWidth: 500 }),
      txt('date', ox + 300, 1662, 22, { font: 'Inter', weight: '600', uppercase: true, letterSpacing: 6 }),
      txt('hashtag', ox + 300, 1712, 22, { font: 'Inter' }),
    ]),
    dividers: [[280, 1624, 320, 1624], [880, 1624, 920, 1624]],
    cutGuides: [{ x1: 600, y1: 0, x2: 600, y2: 1800 }],
    cropMarks: true,
  },
  {
    id: 'starter-strips4', name: 'Photo Strips 4 (2x6)', layout: 'strip', width: 1200, height: 1800,
    description: 'Four photos, two identical 2x6 strips side by side on one 4x6. Cut down the middle.',
    slots: [...strip4(0), ...strip4(600)],
    texts: [0, 600].flatMap((ox) => [
      txt('eventName', ox + 300, 1596, 52, { maxWidth: 500 }),
      txt('date', ox + 300, 1670, 22, { font: 'Inter', weight: '600', uppercase: true, letterSpacing: 6 }),
      txt('hashtag', ox + 300, 1718, 22, { font: 'Inter' }),
    ]),
    dividers: [[280, 1634, 320, 1634], [880, 1634, 920, 1634]],
    cutGuides: [{ x1: 600, y1: 0, x2: 600, y2: 1800 }],
    cropMarks: true,
  },
  {
    id: 'starter-grid', name: 'Grid 2x2', layout: 'grid', width: 1800, height: 1200,
    description: 'Four photos in a grid, event name and date below.',
    slots: [
      { x: 60, y: 60, w: 828, h: 458, shot: 0 }, { x: 912, y: 60, w: 828, h: 458, shot: 1 },
      { x: 60, y: 542, w: 828, h: 458, shot: 2 }, { x: 912, y: 542, w: 828, h: 458, shot: 3 },
    ],
    texts: [
      txt('eventName', 900, 1072, 64),
      txt('date', 900, 1146, 28, { font: 'Inter', weight: '600', uppercase: true, letterSpacing: 8 }),
    ],
    dividers: [[870, 1110, 930, 1110]],
  },
  {
    id: 'starter-threeup', name: '3-Up', layout: 'threeup', width: 1800, height: 1200,
    description: 'One hero photo plus two smaller photos.',
    slots: [
      { x: 60, y: 60, w: 1080, h: 940, shot: 0 },
      { x: 1164, y: 60, w: 576, h: 458, shot: 1 },
      { x: 1164, y: 542, w: 576, h: 458, shot: 2 },
    ],
    texts: [
      txt('eventName', 900, 1072, 64),
      txt('date', 900, 1146, 28, { font: 'Inter', weight: '600', uppercase: true, letterSpacing: 8 }),
    ],
    dividers: [[870, 1110, 930, 1110]],
  },
];

const page = `<!doctype html><html><head><style>
@font-face{font-family:Inter;src:url('${pathToUrl(path.join(ROOT, 'assets/fonts/Inter-400.ttf'))}')}
@font-face{font-family:Inter;font-weight:700;src:url('${pathToUrl(path.join(ROOT, 'assets/fonts/Inter-800.ttf'))}')}
</style></head><body><div style="font-family:Inter">.</div><div style="font-family:Inter;font-weight:700">.</div></body></html>`;

function pathToUrl(p) { return require('url').pathToFileURL(p).toString(); }

// Runs inside the page: draw functions.
const drawCode = `
window.makeOverlay = (L, PAPER, LINE) => {
  const c = document.createElement('canvas'); c.width = L.width; c.height = L.height;
  const g = c.getContext('2d');
  g.fillStyle = PAPER; g.fillRect(0, 0, c.width, c.height);
  // hairline frame around each photo
  g.strokeStyle = LINE; g.lineWidth = 2;
  for (const s of L.slots) g.strokeRect(s.x - 9, s.y - 9, s.w + 18, s.h + 18);
  // punch transparent holes for the photos
  g.globalCompositeOperation = 'destination-out';
  for (const s of L.slots) g.fillRect(s.x, s.y, s.w, s.h);
  g.globalCompositeOperation = 'source-over';
  g.strokeStyle = '#bdb5aa'; g.lineWidth = 2;
  for (const d of (L.dividers || [])) { g.beginPath(); g.moveTo(d[0], d[1]); g.lineTo(d[2], d[3]); g.stroke(); }
  if (L.cropMarks) {
    g.strokeStyle = '#c9c2b8'; g.lineWidth = 2;
    for (const y of [[0, 26], [L.height - 26, L.height]]) { g.beginPath(); g.moveTo(L.width / 2, y[0]); g.lineTo(L.width / 2, y[1]); g.stroke(); }
  }
  return c.toDataURL('image/png');
};
window.makeGuide = (L) => {
  const c = document.createElement('canvas'); c.width = L.width; c.height = L.height;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
  // 3 mm safe zone (SELPHY borderless crops a little at each edge)
  const safe = Math.round(3 * 300 / 25.4);
  g.setLineDash([16, 10]); g.strokeStyle = '#e53935'; g.lineWidth = 3;
  g.strokeRect(safe, safe, c.width - 2 * safe, c.height - 2 * safe);
  g.setLineDash([]);
  g.fillStyle = '#e53935'; g.font = '400 22px Inter';
  g.fillText('Keep text and logos inside the red dashed line (3 mm safe zone)', safe + 12, safe + 30);
  const colors = ['#90caf9', '#a5d6a7', '#ffcc80', '#ce93d8'];
  for (const s of L.slots || []) {
    g.fillStyle = colors[s.shot % 4]; g.fillRect(s.x, s.y, s.w, s.h);
    g.fillStyle = '#1c1c1e'; g.textAlign = 'center';
    g.font = '700 ' + Math.max(28, Math.min(64, s.w / 8)) + 'px Inter';
    g.fillText('PHOTO ' + (s.shot + 1), s.x + s.w / 2, s.y + s.h / 2 - 10);
    g.font = '400 ' + Math.max(20, Math.min(34, s.w / 16)) + 'px Inter';
    g.fillText(s.w + ' x ' + s.h + ' px  @ x' + s.x + ' y' + s.y, s.x + s.w / 2, s.y + s.h / 2 + 34);
    g.textAlign = 'left';
  }
  for (const cg of (L.cutGuides || [])) { g.setLineDash([14, 10]); g.strokeStyle = '#555'; g.beginPath(); g.moveTo(cg.x1, cg.y1); g.lineTo(cg.x2, cg.y2); g.stroke(); g.setLineDash([]); }
  g.fillStyle = '#555'; g.font = '400 24px Inter'; g.textAlign = 'center';
  const lines = [L.title, c.width + ' x ' + c.height + ' px = 4x6 in at 300 dpi', 'Make the coloured areas TRANSPARENT in your design. Export: PNG, transparent background.'];
  const by = (L.textY || c.height - 120);
  lines.forEach((t, i) => { g.font = (i === 0 ? '700 34px' : '400 24px') + ' Inter'; g.fillText(t, c.width / 2, by + i * 38); });
  return c.toDataURL('image/png');
};
window.makeIcon = () => {
  const c = document.createElement('canvas'); c.width = 512; c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#1c1c1e'; g.beginPath(); g.roundRect(32, 32, 448, 448, 96); g.fill();
  g.fillStyle = '#f5f3ef'; g.beginPath(); g.roundRect(108, 170, 296, 200, 36); g.fill();
  g.beginPath(); g.roundRect(196, 138, 120, 50, 14); g.fill();
  g.fillStyle = '#1c1c1e'; g.beginPath(); g.arc(256, 270, 66, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#f5f3ef'; g.beginPath(); g.arc(256, 270, 40, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#d4a373'; g.beginPath(); g.arc(360, 206, 12, 0, Math.PI * 2); g.fill();
  return c.toDataURL('image/png');
};
`;

function writeDataUrl(file, dataUrl) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
}

async function main() {
  const { app, BrowserWindow } = require('electron');
  await app.whenReady();
  const win = new BrowserWindow({ show: false, width: 400, height: 300, webPreferences: { offscreen: true } });
  const tmp = path.join(require('os').tmpdir(), 'booth-assets.html');
  fs.writeFileSync(tmp, page);
  await win.loadFile(tmp);
  await win.webContents.executeJavaScript(`${drawCode}; document.fonts.ready.then(()=>true)`);
  await win.webContents.executeJavaScript(`Promise.all([document.fonts.load('20px Inter'), document.fonts.load('700 20px Inter')])`);

  for (const L of LAYOUTS) {
    const dir = path.join(OUT_T, L.id);
    const png = await win.webContents.executeJavaScript(`makeOverlay(${JSON.stringify(L)}, ${JSON.stringify(PAPER)}, ${JSON.stringify(LINE)})`);
    writeDataUrl(path.join(dir, 'overlay.png'), png);
    const tpl = {
      formatVersion: 1, id: L.id, name: L.name, layout: L.layout, description: L.description,
      width: L.width, height: L.height, background: PAPER, overlay: 'overlay.png',
      shots: Math.max(...L.slots.map((s) => s.shot)) + 1,
      slots: L.slots.map((s, i) => ({ id: `slot${i + 1}`, layer: 'below', focusX: 0.5, focusY: 0.5, zoom: 1, radius: 0, rotation: 0, ...s })),
      texts: L.texts.map((t, i) => ({ id: `text${i + 1}`, text: '', weight: t.weight || '400', italic: false, letterSpacing: 0, uppercase: false, maxWidth: 0, format: 'long', ...t })),
      cutGuides: L.cutGuides || [],
      builtin: true,
    };
    fs.writeFileSync(path.join(dir, 'template.json'), JSON.stringify(tpl, null, 2));
    const guide = await win.webContents.executeJavaScript(`makeGuide(${JSON.stringify({ ...L, title: `${L.name} - Canva sizing guide`, textY: L.height - 150 })})`);
    writeDataUrl(path.join(OUT_G, `guide-${L.id.replace('starter-', '')}-${L.width}x${L.height}.png`), guide);
    console.log('generated', L.id);
  }
  for (const [w, h, name] of [[1800, 1200, 'blank-landscape-1800x1200'], [1200, 1800, 'blank-portrait-1200x1800']]) {
    const g = await win.webContents.executeJavaScript(`makeGuide(${JSON.stringify({ width: w, height: h, slots: [], title: `Blank 4x6 ${w > h ? 'landscape' : 'portrait'}`, textY: h / 2 })})`);
    writeDataUrl(path.join(OUT_G, `${name}.png`), g);
  }
  writeDataUrl(path.join(ROOT, 'assets', 'icon.png'), await win.webContents.executeJavaScript('makeIcon()'));
  fs.rmSync(tmp, { force: true });
  console.log('done');
  app.quit();
}

main().catch((e) => { console.error(e); process.exit(1); });
