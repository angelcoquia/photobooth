// Applies an event theme to the page via CSS variables, and loads the event's custom fonts.

const loadedFonts = new Set();

export async function loadCustomFonts(event) {
  for (const f of (event && event.customFonts) || []) {
    const key = `${f.family}|${f.url}`;
    if (loadedFonts.has(key) || !f.url) continue;
    try {
      const face = new FontFace(f.family, `url("${f.url}")`);
      await face.load();
      document.fonts.add(face);
      loadedFonts.add(key);
    } catch (e) {
      window.booth.log('warn', `Font ${f.family} failed to load: ${e.message}`);
    }
  }
}

export function applyTheme(event, root = document.documentElement) {
  const t = (event && event.theme) || {};
  const set = (k, v) => root.style.setProperty(k, v);
  set('--bg', t.background || '#f5f3ef');
  set('--surface', t.surface || '#ffffff');
  set('--text', t.text || '#1c1c1e');
  set('--muted', t.muted || '#6e6a64');
  set('--accent', t.accent || '#1c1c1e');
  set('--accent-text', t.accentText || '#ffffff');
  set('--heading-font', `"${t.headingFont || 'Playfair Display'}", Georgia, serif`);
  set('--body-font', `"${t.bodyFont || 'Inter'}", "Segoe UI", Arial, sans-serif`);
  set('--bg-image', event && event.backgroundUrl ? `url("${event.backgroundUrl}")` : 'none');
  set('--bg-dim', String(t.backgroundDim || 0));
  return loadCustomFonts(event);
}
