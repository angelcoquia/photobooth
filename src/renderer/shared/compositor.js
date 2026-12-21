// Builds the final print image from a template + photos. Runs in the renderer (Chromium canvas),
// so there are no native image libraries to install on Windows.

export const BUNDLED_FONTS = [
  'Playfair Display', 'Inter', 'Montserrat', 'Cormorant Garamond', 'DM Serif Display', 'Great Vibes', 'Dancing Script',
];
export const SYSTEM_FONTS = ['Segoe UI', 'Arial', 'Georgia', 'Times New Roman'];

export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load image ${url}`));
    img.src = url;
  });
}

export function formatDate(iso, format = 'long') {
  if (!iso) return '';
  const [y, m, d] = String(iso).split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  const p = (n) => String(n).padStart(2, '0');
  switch (format) {
    case 'short': return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    case 'numeric': return `${p(m)}/${p(d)}/${y}`;
    case 'dots': return `${p(d)}.${p(m)}.${y}`;
    case 'dashes': return `${p(m)} - ${p(d)} - ${String(y).slice(2)}`;
    case 'iso': return iso;
    default: return date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  }
}

export function resolveText(t, event) {
  let s = t.text || '';
  if (t.kind === 'eventName') s = (event && event.name) || 'Event Name';
  else if (t.kind === 'date') s = formatDate((event && event.date) || new Date().toISOString().slice(0, 10), t.format);
  else if (t.kind === 'hashtag') {
    s = (event && event.hashtag) || '';
    if (s && !s.startsWith('#')) s = `#${s}`;
  }
  return t.uppercase ? s.toUpperCase() : s;
}

/** Draw `img` to fill the rectangle (cover/crop), keeping the focus point (0..1) in view. */
export function drawCover(ctx, img, x, y, w, h, fx = 0.5, fy = 0.5, zoom = 1) {
  const iw = img.naturalWidth || img.videoWidth || img.width;
  const ih = img.naturalHeight || img.videoHeight || img.height;
  if (!iw || !ih) return;
  const s = Math.max(w / iw, h / ih) * Math.max(1, zoom);
  const sw = w / s;
  const sh = h / s;
  const sx = (iw - sw) * fx;
  const sy = (ih - sh) * fy;
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (r > 0 && ctx.roundRect) ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
  else ctx.rect(x, y, w, h);
}

function drawSlot(ctx, slot, img, placeholder) {
  ctx.save();
  if (slot.rotation) {
    ctx.translate(slot.x + slot.w / 2, slot.y + slot.h / 2);
    ctx.rotate((slot.rotation * Math.PI) / 180);
    ctx.translate(-(slot.x + slot.w / 2), -(slot.y + slot.h / 2));
  }
  roundRectPath(ctx, slot.x, slot.y, slot.w, slot.h, slot.radius || 0);
  ctx.clip();
  if (img) drawCover(ctx, img, slot.x, slot.y, slot.w, slot.h, slot.focusX, slot.focusY, slot.zoom);
  else if (placeholder) {
    ctx.fillStyle = '#d9d5cf';
    ctx.fillRect(slot.x, slot.y, slot.w, slot.h);
    ctx.fillStyle = '#8a857e';
    ctx.font = `600 ${Math.round(Math.min(slot.w, slot.h) / 4)}px Inter, Arial`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(slot.shot + 1), slot.x + slot.w / 2, slot.y + slot.h / 2);
  }
  ctx.restore();
}

export async function ensureFonts(families) {
  if (!document.fonts) return;
  await Promise.all([...new Set(families.filter(Boolean))].map((f) => document.fonts.load(`40px "${f}"`).catch(() => null)));
}

function drawText(ctx, t, event) {
  const theme = (event && event.theme) || {};
  const str = resolveText(t, event);
  if (!str) return;
  const family = t.font || theme.printFont || 'Playfair Display';
  let size = t.size;
  const fontStr = (sz) => `${t.italic ? 'italic ' : ''}${t.weight || 400} ${sz}px "${family}", Georgia, serif`;
  ctx.font = fontStr(size);
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${t.letterSpacing || 0}px`;
  if (t.maxWidth > 0) {
    while (size > 8 && ctx.measureText(str).width > t.maxWidth) { size *= 0.95; ctx.font = fontStr(size); }
  }
  ctx.fillStyle = t.color || theme.textColorOnPrint || '#1c1c1e';
  ctx.textAlign = t.align || 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(str, t.x, t.y);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
}

/**
 * Compose a template.
 * @param template  template JSON (+ overlayUrl)
 * @param photos    array indexed by shot number: HTMLImageElement | ImageBitmap | null
 * @param opts      { event, placeholders, cutGuides, overlayImg }
 * @returns HTMLCanvasElement at the template's native size (e.g. 1800x1200 = 4x6 @300dpi)
 */
export async function compose(template, photos, opts = {}) {
  const { event = null, placeholders = false, cutGuides = false } = opts;
  const canvas = document.createElement('canvas');
  canvas.width = template.width;
  canvas.height = template.height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = template.background || '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const overlay = opts.overlayImg || (template.overlayUrl ? await loadImage(template.overlayUrl).catch(() => null) : null);
  const families = (template.texts || []).map((t) => t.font || (event && event.theme && event.theme.printFont));
  await ensureFonts(families);

  for (const slot of template.slots.filter((s) => s.layer !== 'above')) drawSlot(ctx, slot, photos[slot.shot], placeholders);
  if (overlay) ctx.drawImage(overlay, 0, 0, canvas.width, canvas.height);
  for (const slot of template.slots.filter((s) => s.layer === 'above')) drawSlot(ctx, slot, photos[slot.shot], placeholders);
  for (const t of template.texts || []) drawText(ctx, t, event);

  if (cutGuides && template.cutGuides && template.cutGuides.length) {
    ctx.save();
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = 2;
    ctx.setLineDash([14, 10]);
    for (const g of template.cutGuides) {
      ctx.beginPath();
      ctx.moveTo(g.x1, g.y1);
      ctx.lineTo(g.x2, g.y2);
      ctx.stroke();
    }
    ctx.restore();
  }
  return canvas;
}

export function canvasToBytes(canvas, type = 'image/jpeg', quality = 0.95) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) return reject(new Error('Could not encode image'));
      resolve(new Uint8Array(await blob.arrayBuffer()));
    }, type, quality);
  });
}

/** Minimum resolution check: 4x6 at 300 dpi. */
export function resolutionWarnings(template, overlaySize) {
  const w = [];
  const landscape = template.width >= template.height;
  const needW = landscape ? 1800 : 1200;
  const needH = landscape ? 1200 : 1800;
  const ratio = template.width / template.height;
  if (Math.abs(ratio - needW / needH) > 0.02) w.push(`Canvas ${template.width}x${template.height} is not 4x6 (3:2). It will be cropped to fit the paper.`);
  if (template.width < needW || template.height < needH) w.push(`Canvas ${template.width}x${template.height} is below 300 dpi for 4x6 (needs ${needW}x${needH}). Prints may look soft.`);
  if (overlaySize) {
    if (overlaySize.width < needW * 0.99 || overlaySize.height < needH * 0.99) w.push(`Overlay PNG is ${overlaySize.width}x${overlaySize.height}px: too small for sharp prints. Export from Canva at ${needW}x${needH}px (or bigger).`);
    if (Math.abs(overlaySize.width / overlaySize.height - template.width / template.height) > 0.01) w.push('Overlay PNG has a different shape than the template canvas: it will be stretched.');
  }
  return w;
}

/**
 * Find transparent "holes" in an overlay PNG (Canva export) and turn them into photo slots.
 * Returns slots in template pixel coordinates, numbered in reading order. Detects side-by-side
 * duplicated strips (2x6 on 4x6) and gives both strips the same shot numbers.
 */
export function detectSlots(img, templateW, templateH) {
  const scale = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const transparent = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) transparent[i] = data[i * 4 + 3] < 40 ? 1 : 0;
  const seen = new Uint8Array(w * h);
  const boxes = [];
  const stack = [];
  for (let start = 0; start < w * h; start++) {
    if (!transparent[start] || seen[start]) continue;
    let minX = w, minY = h, maxX = 0, maxY = 0, count = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const p = stack.pop();
      const x = p % w, y = (p - x) / w;
      count++;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
      for (const q of nb) if (q >= 0 && transparent[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
    }
    const area = (maxX - minX + 1) * (maxY - minY + 1);
    if (area > w * h * 0.85) continue; // fully transparent background, not a photo hole
    if (area < w * h * 0.01 || count < area * 0.5) continue; // tiny specks / thin lines
    boxes.push({ minX, minY, maxX, maxY });
  }
  const sx = templateW / w, sy = templateH / h;
  let slots = boxes.map((b) => ({
    x: Math.round(b.minX * sx), y: Math.round(b.minY * sy),
    w: Math.round((b.maxX - b.minX + 1) * sx), h: Math.round((b.maxY - b.minY + 1) * sy),
  }));
  const rowTol = templateH * 0.04;
  const order = (a, b) => (Math.abs(a.y - b.y) < rowTol ? a.x - b.x : a.y - b.y);
  slots.sort(order);
  // Duplicate strips: same number of holes on the left and right half at matching heights.
  const left = slots.filter((s) => s.x + s.w <= templateW / 2 + 2);
  const right = slots.filter((s) => s.x >= templateW / 2 - 2);
  let strips = false;
  // only on portrait sheets (2x6 strips are printed two-up on a portrait 4x6)
  if (templateH > templateW && left.length && left.length === right.length && left.length + right.length === slots.length) {
    left.sort((a, b) => a.y - b.y);
    right.sort((a, b) => a.y - b.y);
    strips = left.every((s, i) => Math.abs(s.y - right[i].y) < rowTol && Math.abs(s.h - right[i].h) < rowTol);
    if (strips) {
      slots = [...left.map((s, i) => ({ ...s, shot: i })), ...right.map((s, i) => ({ ...s, shot: i }))];
    }
  }
  if (!strips) slots = slots.map((s, i) => ({ ...s, shot: i }));
  return slots.map((s, i) => ({ id: `slot${i + 1}`, layer: 'below', focusX: 0.5, focusY: 0.5, zoom: 1, radius: 0, rotation: 0, ...s }));
}

/** Calibration test print: mm grid, edge rulers, nested borders. Landscape 1800x1200 (4x6 @300dpi). */
export function calibrationGrid() {
  const W = 1800, H = 1200, mm = 300 / 25.4;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  // 5 mm grid
  g.strokeStyle = '#d0d0d0';
  g.lineWidth = 1;
  for (let x = 0; x <= W; x += 5 * mm) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
  for (let y = 0; y <= H; y += 5 * mm) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  // nested borders at 0..5 mm from the edge
  const colors = ['#e53935', '#fb8c00', '#fdd835', '#43a047', '#1e88e5', '#8e24aa'];
  for (let i = 0; i <= 5; i++) {
    g.strokeStyle = colors[i];
    g.lineWidth = 4;
    const o = i * mm + 2;
    g.strokeRect(o, o, W - 2 * o, H - 2 * o);
    g.fillStyle = colors[i];
    g.font = '600 26px Inter, Arial';
    g.fillText(`${i} mm`, W / 2 - 30 + i * 0, o + 30 + i * 0);
  }
  // centre cross
  g.strokeStyle = '#000';
  g.lineWidth = 3;
  g.beginPath(); g.moveTo(W / 2 - 80, H / 2); g.lineTo(W / 2 + 80, H / 2); g.moveTo(W / 2, H / 2 - 80); g.lineTo(W / 2, H / 2 + 80); g.stroke();
  g.beginPath(); g.arc(W / 2, H / 2, 60, 0, Math.PI * 2); g.stroke();
  // grey + colour patches
  const patches = ['#000', '#333', '#666', '#999', '#ccc', '#fff', '#e8b89a', '#c68863', '#8d5524', '#ff0000', '#00ff00', '#0000ff'];
  patches.forEach((p, i) => {
    g.fillStyle = p;
    g.fillRect(260 + i * 105, H - 300, 95, 95);
    g.strokeStyle = '#999';
    g.lineWidth = 1;
    g.strokeRect(260 + i * 105, H - 300, 95, 95);
  });
  g.fillStyle = '#111';
  g.font = '700 54px Inter, Arial';
  g.textAlign = 'center';
  g.fillText('PhotoBooth test print', W / 2, 260);
  g.font = '400 30px Inter, Arial';
  g.fillText('Borderless OK = red line (0 mm) visible on all four sides, or just cut off evenly.', W / 2, 330);
  g.fillText('Use Settings > Printer > scale / offset to centre the image if one side is cut more.', W / 2, 375);
  g.font = '600 34px Inter, Arial';
  g.fillText('▲ TOP', W / 2, 110);
  g.fillText(new Date().toLocaleString(), W / 2, H - 120);
  return c;
}
