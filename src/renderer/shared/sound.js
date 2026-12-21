// Synthesised sounds (no audio files needed): countdown beeps and a shutter click.
let ctx = null;
let volume = 0.7;
let enabled = true;

function ac() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

export function configureSound({ sounds, volume: v }) {
  enabled = sounds !== false;
  volume = typeof v === 'number' ? v : 0.7;
}

export function beep(freq = 880, ms = 140) {
  if (!enabled) return;
  try {
    const a = ac();
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, a.currentTime);
    g.gain.exponentialRampToValueAtTime(0.4 * volume + 0.0001, a.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + ms / 1000);
    o.connect(g).connect(a.destination);
    o.start();
    o.stop(a.currentTime + ms / 1000 + 0.05);
  } catch (_) { /* no audio device: ignore */ }
}

export function shutter() {
  if (!enabled) return;
  try {
    const a = ac();
    const len = Math.floor(a.sampleRate * 0.09);
    const buf = a.createBuffer(1, len, a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    const src = a.createBufferSource();
    const g = a.createGain();
    const f = a.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 1200;
    g.gain.value = 0.9 * volume;
    src.buffer = buf;
    src.connect(f).connect(g).connect(a.destination);
    src.start();
  } catch (_) { /* ignore */ }
}

export function chime() {
  beep(660, 120);
  setTimeout(() => beep(990, 180), 130);
}
