// Piezas compartidas por todas las pantallas

export const $ = (selector, root = document) => root.querySelector(selector);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const num = (v, d) => v.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
// Los decimales siguen al precio del valor (level): por debajo de 5, como divisas y céntimos, cuatro; si no, dos.
// Así un MACD de 0,06 en una acción de 300 € sale con dos decimales, igual que en el eje del gráfico
export const priceText = (v, level = v) => num(v, level !== 0 && Math.abs(level) < 5 ? 4 : 2);
export const volumeText = (v) => v.toLocaleString('es-ES', { notation: 'compact', maximumFractionDigits: 1 });
export const signed = (v, d = 2) => `${v > 0 ? '+' : ''}${num(v, d)}`;

export const link = (symbol, view) => `#/${encodeURIComponent(symbol)}${view ? '/' + view : ''}`;

// Lo que guarda la web vive en el navegador de cada dispositivo. Con cuentas, además se guarda en la cuenta (sync.js)
const OWN = /^(favs|includeOpen|grafico|plantillas|vista|ordenFavs|(putcall|lineas):.+)$/;
const watchers = [];
export const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* navegador sin almacenamiento */ }
    for (const watcher of watchers) watcher(key, value);
  },
  watch(f) { watchers.push(f); },
  // Para pasar la configuración a otro dispositivo
  pack() {
    const all = {};
    try { for (const key of Object.keys(localStorage)) if (OWN.test(key)) all[key] = JSON.parse(localStorage.getItem(key)); } catch { /* sin almacenamiento */ }
    return btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(all))));
  },
  unpack(code) {
    const all = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(code.trim()), (c) => c.charCodeAt(0))));
    const keys = Object.keys(all).filter((key) => OWN.test(key));
    if (!keys.length) throw new Error('vacío');
    for (const key of keys) store.set(key, all[key]);
  },
};

// Tus favoritas en fila, para saltar de una a otra sin volver al inicio. view: la misma pantalla en la otra acción
export const favChips = (current, view) => store.get('favs', []).map((x) => `<a class="chip" href="${esc(link(x.symbol, view))}" title="${esc(x.name)}"`
  + `${x.symbol === current ? ' aria-current="page"' : ''}>${esc(x.symbol)}</a>`).join('');

// Lo último que has mirado en este dispositivo, para volver rápido desde el inicio
export function remember(data) {
  const before = store.get('recientes', []).filter((x) => x.symbol !== data.symbol);
  store.set('recientes', [{ symbol: data.symbol, name: data.name }, ...before].slice(0, 8));
}

// Ventana sobre la página. Se cierra con la X, con Escape o tocando fuera
export function sheet(title, html) {
  const dialog = document.createElement('dialog');
  dialog.className = 'sheet';
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `<div class="sheet-in"><header><h2>${esc(title)}</h2><button class="x" aria-label="Cerrar">✕</button></header><div class="sheet-body">${html}</div></div>`;
  dialog.addEventListener('click', (e) => { if (e.target === dialog || e.target.closest('.x')) dialog.close(); });
  dialog.addEventListener('close', () => { dialog.remove(); document.dispatchEvent(new Event('sheetclose')); });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
export const closeSheets = () => document.querySelectorAll('dialog.sheet').forEach((d) => d.close());

const svg = (body) => `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const ICONS = {
  eye: svg('<path d="M1.2 8S3.7 3.8 8 3.8 14.8 8 14.8 8 12.3 12.2 8 12.2 1.2 8 1.2 8Z"/><circle cx="8" cy="8" r="1.9"/>'),
  settings: svg('<path d="M2 4.5h6M12 4.5h2M2 11.5h2M8 11.5h6"/><circle cx="10" cy="4.5" r="1.8"/><circle cx="6" cy="11.5" r="1.8"/>'),
  close: svg('<path d="m4 4 8 8M12 4l-8 8"/>'),
  expand: svg('<path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9"/>'),
  lock: svg('<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>'),
  devices: svg('<path d="M2 5.5h11M10.5 3 13 5.5 10.5 8M14 10.5H3M5.5 8 3 10.5 5.5 13"/>'),
  up: svg('<path d="M8 13V3M4 7l4-4 4 4"/>'),
  down: svg('<path d="M8 3v10M4 9l4 4 4-4"/>'),
  line: svg('<path d="M1.5 8h13" stroke-dasharray="2.2 1.6"/><circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none"/>'),
};

/* ---------- Librería de gráficos ---------- */

export const lib = window.LightweightCharts;
export function theme() {
  const css = getComputedStyle(document.documentElement);
  return (name) => css.getPropertyValue('--' + name).trim();
}

const two = (n) => String(n).padStart(2, '0');
// Las velas de menos de un día se enseñan en la hora de tu dispositivo
export const clockAxis = {
  time: (t) => { const d = new Date(t * 1000); return `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`; },
  tick: (t, type) => {
    const d = new Date(t * 1000), { Year, Month, DayOfMonth } = lib.TickMarkType;
    if (type === Year) return String(d.getFullYear());
    if (type === Month) return d.toLocaleString('es-ES', { month: 'short' });
    return type === DayOfMonth ? `${two(d.getDate())}/${two(d.getMonth() + 1)}` : `${two(d.getHours())}:${two(d.getMinutes())}`;
  },
};
