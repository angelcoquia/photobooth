// Small DOM helpers for the admin panel (no framework, no build step).

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export async function call(channel, ...args) {
  try {
    return await window.booth.call(channel, ...args);
  } catch (err) {
    toast(err.message, 'error');
    throw err;
  }
}

export function toast(text, kind = 'info', ms = 4000) {
  let box = $('#toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.append(box); }
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = text;
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, ms);
}

/** In-app modal (never an OS dialog). Resolves with the clicked button value or null. */
export function modal({ title, body = '', buttons = [{ label: 'OK', value: true, primary: true }], wide = false, onOpen }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal${wide ? ' wide' : ''}"><h3>${esc(title)}</h3><div class="modal-body"></div><div class="modal-buttons"></div></div>`;
    const bodyEl = back.querySelector('.modal-body');
    if (typeof body === 'string') bodyEl.innerHTML = body; else bodyEl.append(body);
    const btns = back.querySelector('.modal-buttons');
    const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    for (const b of buttons) {
      const el = document.createElement('button');
      el.className = b.primary ? 'btn primary' : b.danger ? 'btn danger' : 'btn';
      el.textContent = b.label;
      el.addEventListener('click', () => close(typeof b.value === 'function' ? b.value(bodyEl) : b.value));
      btns.append(el);
    }
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(null); });
    document.body.append(back);
    if (onOpen) onOpen(bodyEl);
    const first = bodyEl.querySelector('input,select,textarea');
    if (first) first.focus();
  });
}

export function confirmBox(title, text, { danger = false, ok = 'OK' } = {}) {
  return modal({ title, body: `<p>${esc(text)}</p>`, buttons: [{ label: 'Cancel', value: false }, { label: ok, value: true, primary: !danger, danger }] });
}

export function getPath(obj, p) {
  return p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function patchFromPath(p, value) {
  const keys = p.split('.');
  const out = {};
  let cur = out;
  keys.forEach((k, i) => { cur[k] = i === keys.length - 1 ? value : {}; cur = cur[k]; });
  return out;
}

/** Read a typed value from a bound form control. */
export function readControl(el) {
  const t = el.dataset.type || (el.type === 'checkbox' ? 'bool' : el.type === 'number' || el.type === 'range' ? 'number' : 'string');
  if (t === 'bool') return el.checked;
  if (t === 'number') { const n = Number(el.value); return Number.isFinite(n) ? n : 0; }
  if (t === 'json') { try { return JSON.parse(el.value); } catch (_) { return null; } }
  if (t === 'nullable') return el.value === '' ? null : el.value;
  return el.value;
}

/** Fill every [data-path] control under root from obj. */
export function fillControls(root, obj) {
  for (const el of $$('[data-path]', root)) {
    const v = getPath(obj, el.dataset.path);
    if (el.type === 'checkbox') el.checked = !!v;
    else if (el.dataset.type === 'json') el.value = JSON.stringify(v);
    else el.value = v == null ? '' : v;
    if (el.type === 'range') updateRangeLabel(el);
  }
}

export function updateRangeLabel(el) {
  const lab = el.parentElement && el.parentElement.querySelector('.range-val');
  if (lab) lab.textContent = el.dataset.fmt === 'pct' ? `${Math.round(el.value * 100)}%` : el.value;
}

/** Call onChange(path, value) when any bound control changes. */
export function bindControls(root, onChange) {
  root.addEventListener('change', (e) => {
    const el = e.target.closest('[data-path]');
    if (!el) return;
    onChange(el.dataset.path, readControl(el), el);
  });
  root.addEventListener('input', (e) => {
    const el = e.target.closest('[data-path]');
    if (el && el.type === 'range') updateRangeLabel(el);
  });
}

export function field(label, control, hint = '') {
  return `<label class="field"><span class="label">${esc(label)}</span>${control}${hint ? `<span class="hint">${hint}</span>` : ''}</label>`;
}

export function sel(path, options, extra = '') {
  return `<select data-path="${path}" ${extra}>${options.map((o) => (Array.isArray(o) ? `<option value="${esc(o[0])}">${esc(o[1])}</option>` : `<option value="${esc(o)}">${esc(o)}</option>`)).join('')}</select>`;
}

export function num(path, { min = '', max = '', step = 'any', extra = '' } = {}) {
  return `<input type="number" data-path="${path}" min="${min}" max="${max}" step="${step}" ${extra}>`;
}

export function text(path, extra = '') {
  return `<input type="text" data-path="${path}" ${extra}>`;
}

export function check(path, label) {
  return `<label class="check"><input type="checkbox" data-path="${path}"><span>${esc(label)}</span></label>`;
}

export function color(path) {
  return `<input type="color" data-path="${path}">`;
}

export function range(path, min, max, step, fmt = '') {
  return `<div class="range"><input type="range" data-path="${path}" min="${min}" max="${max}" step="${step}" data-fmt="${fmt}"><span class="range-val"></span></div>`;
}

export function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
