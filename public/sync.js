// Con contraseña, favoritas, indicadores y líneas del gráfico, plantillas, la opción de vela abierta y el Put/Call
// anotado se ven igual en todos los dispositivos donde entres.
// Cada dato se guarda con el momento en que cambió: si dos dispositivos lo cambian, gana el más reciente.
// Ese momento se mide con la hora del servidor, así que da igual que el reloj de un dispositivo vaya mal.

import { forgetSession, getSettings, saveSettings } from './data.js';
import { store } from './ui.js';

const SYNCED = /^(favs|includeOpen|grafico|plantillas|(putcall|lineas):[A-Z0-9.^=&-]{1,20})$/;
const META = 'sincronizado'; // si este dispositivo ya se ha unido a los ajustes de la web y cuándo cambió cada dato
const BATCH = 100; // el servidor acepta hasta 100 cambios por envío

const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sin almacenamiento */ } };
const drop = (key) => { try { localStorage.removeItem(key); } catch { /* sin almacenamiento */ } };
const localKeys = () => { try { return Object.keys(localStorage).filter((k) => SYNCED.test(k)); } catch { return []; } };

let meta = read(META) || { listo: false, at: {} };
let state = { protegida: false, guardar: false };
let pending = {}, timer = 0, wait = 0, onRemote = () => {}, lastPull = 0, pulling = null, started = false;

const saveMeta = () => write(META, meta);

// Cuánto va el reloj del servidor por delante del de este dispositivo. Cada respuesta trae la hora del servidor:
// la diferencia se calcula a mitad de camino entre la pregunta y la respuesta
let offset = Number(meta.desfase) || 0;
const now = () => Date.now() + offset;
async function timed(call) {
  const sent = Date.now(), data = await call(), back = Date.now();
  if (Number.isFinite(data?.ahora)) offset = meta.desfase = Math.round(data.ahora - (sent + back) / 2);
  return data;
}

// Lo que llega de la web y es más nuevo que lo de aquí. Devuelve true si ha cambiado algo
function apply(server = {}) {
  let changed = false;
  for (const [key, { v, at }] of Object.entries(server)) {
    if (!SYNCED.test(key) || !(at > (meta.at[key] || 0))) continue;
    if (v === null) drop(key); else write(key, v);
    meta.at[key] = at;
    changed = true;
  }
  if (changed) saveMeta();
  return changed;
}

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(push, ms);
}

function queue(key, value) {
  const at = now();
  meta.at[key] = at;
  saveMeta();
  pending[key] = { v: value ?? null, at };
  schedule(1200); // los cambios seguidos van juntos
}

// Cambios de este dispositivo que la web aún no tiene (sin conexión, o la pestaña se cerró antes de enviarlos)
function resend(server = {}) {
  for (const [key, at] of Object.entries(meta.at)) {
    if (at > (server[key]?.at || 0) && !pending[key]) pending[key] = { v: read(key), at };
  }
  if (Object.keys(pending).length) schedule(300);
}

async function push(keepalive = false) {
  clearTimeout(timer);
  const keys = Object.keys(pending);
  if (!keys.length || !state.guardar) return;
  const batch = Object.fromEntries(keys.slice(0, BATCH).map((k) => [k, pending[k]]));
  for (const k of Object.keys(batch)) delete pending[k];
  try {
    const data = await timed(() => saveSettings(batch, keepalive)), server = data.ajustes || {};
    wait = 0;
    const changed = apply(server);
    // Si este dispositivo va con el reloj adelantado, el servidor guarda una hora menor: se toma la suya
    for (const k of Object.keys(batch)) if (!pending[k] && server[k] && server[k].at < meta.at[k]) meta.at[k] = server[k].at;
    saveMeta();
    if (changed) onRemote();
  } catch {
    for (const [k, change] of Object.entries(batch)) if (!pending[k]) pending[k] = change; // no se pierde nada
    wait = Math.min((wait || 5000) * 2, 120000);
    schedule(wait);
    return;
  }
  if (Object.keys(pending).length) schedule(300);
}

// Al volver a la pestaña o al dispositivo se trae lo último
function pull() {
  if (!state.guardar || pulling || Date.now() - lastPull < 5000) return pulling;
  lastPull = Date.now();
  pulling = (async () => {
    try {
      await push();
      const data = await timed(getSettings);
      const changed = apply(data.ajustes);
      resend(data.ajustes);
      if (changed) onRemote();
    } catch { /* sin conexión: se intentará al volver */ }
  })().finally(() => { pulling = null; });
  return pulling;
}

// La primera vez que un dispositivo entra: si la web aún no tiene ajustes, los de este dispositivo pasan a ser
// los de todos; si ya los tiene, este dispositivo se queda con los de la web
function adopt(data) {
  const server = data.ajustes || {};
  if (!meta.listo) {
    const first = !Object.keys(server).length;
    if (!first) localKeys().forEach(drop);
    meta = { listo: true, at: {}, desfase: meta.desfase };
    saveMeta();
    if (first) for (const key of localKeys()) queue(key, read(key));
  }
  apply(server);
  resend(server);
}

// ¿Se guardan los ajustes en la web? Entonces pasarlos a mano a otro dispositivo no hace falta
export const isSyncing = () => state.guardar;

// Devuelve { protegida, guardar } o, si no se ha escrito la contraseña, { login: true }
export async function start(onChange) {
  onRemote = onChange;
  let data;
  try {
    data = await timed(getSettings);
  } catch (e) {
    if (e.status === 401) return { login: true };
    return state; // sin conexión: la web sigue con lo de este dispositivo
  }
  state = { protegida: Boolean(data.protegida), guardar: Boolean(data.guardar) };
  if (!state.guardar) return state;
  adopt(data);
  if (!started) {
    started = true;
    store.watch((key, value) => { if (state.guardar && SYNCED.test(key)) queue(key, value); });
    document.addEventListener('visibilitychange', () => (document.visibilityState === 'visible' ? pull() : push(true)));
    addEventListener('focus', () => pull());
    addEventListener('pagehide', () => push(true));
    setInterval(() => { if (document.visibilityState === 'visible') pull(); }, 5 * 60000);
  }
  return state;
}

export async function logout() {
  await push().catch(() => {});
  forgetSession();
  localKeys().forEach(drop);
  ['recientes', 'vista'].forEach(drop); // tampoco queda lo que miraste
  meta = { listo: false, at: {} };
  saveMeta();
  location.reload();
}
