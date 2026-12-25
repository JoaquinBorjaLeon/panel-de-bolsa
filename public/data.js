// Pide los datos y los deja en el formato de la web.
// Si algún día cambias de fuente, este archivo y src/worker.js son los únicos que hay que tocar.

import { aggregate } from './indicators.js';

/* ---------- Conexión con el puente ---------- */

// Si la web tiene contraseña, este dispositivo guarda el pase que recibe al entrar, no la contraseña
const SESSION = 'sesion';
let pass = '', askPassword = async () => null, asking = null;
try { pass = localStorage.getItem(SESSION) || ''; } catch { /* navegador sin almacenamiento */ }
export const onPasswordNeeded = (f) => { askPassword = f; }; // la ventana para escribirla la pone app.js
export function forgetSession() {
  pass = '';
  try { localStorage.removeItem(SESSION); } catch { /* sin almacenamiento */ }
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const fail = (message, status) => Object.assign(new Error(message), { status });

// Pide la contraseña hasta que valga o se cierre la ventana
async function enter() {
  for (let message = ''; ;) {
    const typed = await askPassword(message);
    if (!typed) return false;
    let res, body = {};
    try {
      res = await fetch('/api/entrar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clave: typed }) });
      body = await res.json();
    } catch {
      message = 'No hay conexión. Vuelve a intentarlo.';
      continue;
    }
    if (res.ok && typeof body.sesion === 'string') {
      pass = body.sesion;
      try { localStorage.setItem(SESSION, pass); } catch { /* sin almacenamiento: vale mientras la pestaña siga abierta */ }
      return true;
    }
    message = body.error || 'La contraseña no es correcta.';
  }
}

export async function request(path, fresh, { method = 'GET', payload, keepalive = false } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res, body = {}, parsed = false;
    try {
      const headers = { ...(pass ? { 'x-sesion': pass } : {}), ...(payload ? { 'content-type': 'application/json' } : {}) };
      res = await fetch(path, { method, body: payload, keepalive, cache: fresh ? 'reload' : 'default', headers });
    } catch {
      throw fail('No hay conexión. Comprueba internet y vuelve a intentarlo.', 0);
    }
    try { body = await res.json(); parsed = true; } catch { /* no es JSON: por ejemplo, una página de error */ }
    if (res.ok && parsed) return body;
    if (res.ok) throw fail('Ha llegado una respuesta extraña. Vuelve a intentarlo.', res.status);
    if (res.status === 401 && body.login && !keepalive) {
      // Si hay varias consultas a la vez, se pregunta una sola vez
      if (!(await (asking ??= enter().finally(() => { asking = null; })))) throw fail('Esta web tiene contraseña. Vuelve a intentarlo para entrar.', 401);
      continue;
    }
    // Un fallo pasajero de la fuente se reintenta una vez
    if (res.status >= 502 && res.status <= 504 && attempt === 0 && !keepalive && !body.bloqueado) { await pause(1500); continue; }
    if (res.status === 429 && !parsed) throw fail('Se ha gastado el cupo gratis de consultas de hoy. Vuelve a funcionar a medianoche, hora UTC.', 429);
    throw fail(body.error || `Algo ha fallado (código ${res.status}).`, res.status);
  }
}

// Ajustes sincronizados: se leen al abrir la web y se guardan cada vez que cambias algo
export const getSettings = () => request('/api/ajustes', true);
export const saveSettings = (cambios, keepalive = false) => request('/api/ajustes', true, { method: 'POST', payload: JSON.stringify({ cambios }), keepalive });

let api = request;
export const setTransport = (f) => { api = f; }; // lo usa la demo para funcionar sin conexión

/* ---------- Buscador ---------- */

// Lo que se puede analizar, y cómo se llama en la lista de resultados
const TYPES = { EQUITY: 'Acción', ETF: 'ETF', INDEX: 'Índice', CRYPTOCURRENCY: 'Cripto', CURRENCY: 'Divisa', FUTURE: 'Futuro' };

export function parseSearch(body) {
  return (body.quotes || [])
    .filter((x) => x.symbol && Object.hasOwn(TYPES, x.quoteType))
    .map((x) => ({ symbol: x.symbol, name: x.longname || x.shortname || x.symbol, exchange: x.exchDisp || x.exchange || '', type: TYPES[x.quoteType] }));
}
export const search = async (q) => parseSearch(await api('/api/search?q=' + encodeURIComponent(q)));

/* ---------- Precios ---------- */

const SECONDS = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600 };

// Día de cada vela en la hora de su bolsa
function dayFormatter(timeZone, offset) {
  try {
    const f = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    return (t) => f.format(new Date(t * 1000));
  } catch {
    return (t) => new Date((t + offset) * 1000).toISOString().slice(0, 10);
  }
}

// Cada vela queda como [momento, apertura, máximo, mínimo, cierre, volumen].
// El momento es el día ('2026-12-18') en velas diarias y los segundos en las de menos de un día.
export function parseChart(body, interval = '1d') {
  const r = body?.chart?.result?.[0], q = r?.indicators?.quote?.[0];
  if (!r?.timestamp?.length || !q?.close) throw new Error('No hay precios para este símbolo.');
  const m = r.meta, session = m.currentTradingPeriod?.regular || {}, step = SECONDS[interval];
  const dayOf = dayFormatter(m.exchangeTimezoneName, m.gmtoffset || 0), bars = [];
  r.timestamp.forEach((t, i) => {
    const row = [q.open[i], q.high[i], q.low[i], q.close[i]], volume = q.volume?.[i] || 0;
    if (row.some((v) => v == null)) return;
    const last = bars.at(-1);
    if (!step) {
      const day = dayOf(t);
      if (last?.[0] === day) bars.pop(); // si el día en curso viene repetido, vale el último
      bars.push([day, ...row, volume]);
      return;
    }
    const time = step < 3600 ? t - (t % step) : t;
    // Yahoo añade al final el último precio como si fuera otra vela: se junta con la que toca
    const afterClose = session.end && time >= session.end && last?.[0] >= session.start && last[0] < session.end;
    if (last && (time - last[0] < step || afterClose)) {
      last[2] = Math.max(last[2], row[1]);
      last[3] = Math.min(last[3], row[2]);
      last[4] = row[3];
      last[5] += volume;
    } else {
      bars.push([time, ...row, volume]);
    }
  });
  if (!bars.length) throw new Error('No hay precios para este símbolo.');
  return {
    symbol: m.symbol,
    name: m.longName || m.shortName || m.symbol,
    type: m.instrumentType || '',
    currency: m.currency || '',
    exchange: m.fullExchangeName || '',
    price: m.regularMarketPrice ?? bars.at(-1)[4],
    change: Number.isFinite(m.regularMarketChangePercent) ? m.regularMarketChangePercent : null,
    priceTime: m.regularMarketTime,
    sessionStart: session.start || 0,
    sessionEnd: session.end || 0,
    gmtoffset: m.gmtoffset || 0,
    dayOf,
    bars,
  };
}

// Se guarda un minuto, para que cambiar de pantalla no vuelva a pedir lo mismo
const cache = new Map();
function kept(key, load, fresh = false) {
  const saved = cache.get(key);
  if (!fresh && saved && Date.now() - saved.at < 60000) return saved.promise;
  const promise = load();
  cache.set(key, { promise, at: Date.now() });
  promise.catch(() => { if (cache.get(key)?.promise === promise) cache.delete(key); });
  return promise;
}

export const prices = (symbol, { interval = '1d', fresh = false } = {}) => kept(`${symbol}|${interval}`,
  () => api(`/api/chart?symbol=${encodeURIComponent(symbol)}&interval=${interval}`, fresh).then((body) => parseChart(body, interval)), fresh);

// Solo el precio y la variación del día, sin el histórico: para los accesos rápidos del inicio
export const quote = (symbol) => kept(`${symbol}|hoy`,
  () => api(`/api/chart?symbol=${encodeURIComponent(symbol)}&interval=1d&recent=1`).then((body) => parseChart(body, '1d')));

// Pide solo los últimos días y los une a lo que ya había
export async function refreshPrices(data, interval) {
  const recent = parseChart(await api(`/api/chart?symbol=${encodeURIComponent(data.symbol)}&interval=${interval}&recent=1`, true), interval);
  const merged = { ...recent, bars: [...data.bars.filter((b) => b[0] < recent.bars[0][0]), ...recent.bars] };
  cache.set(`${data.symbol}|${interval}`, { promise: Promise.resolve(merged), at: Date.now() });
  return merged;
}
export const isOpenNow = (data, now = Date.now() / 1000) => now >= data.sessionStart && now < data.sessionEnd;

/* ---------- Temporalidades del gráfico ---------- */

export const SOURCE_OF = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '1h', '1d': '1d', '1w': '1d', '1M': '1d' };

// Las de 4 horas salen de las de 1 hora, empezando a contar en cada sesión
function fourHours(bars, days) {
  const out = [];
  let count = 0;
  bars.forEach((b, i) => {
    count = days[i] === days[i - 1] ? count + 1 : 0;
    if (count % 4 === 0) { out.push([...b]); return; }
    const last = out.at(-1);
    last[2] = Math.max(last[2], b[2]);
    last[3] = Math.min(last[3], b[3]);
    last[4] = b[4];
    last[5] += b[5];
  });
  return out;
}

export function timeframe(data, tf) {
  if (tf === '1w' || tf === '1M') { const bars = aggregate(data.bars, tf === '1w' ? 'w' : 'm'); return { bars, days: bars.map((b) => b[0]) }; }
  if (tf === '1d') return { bars: data.bars, days: data.bars.map((b) => b[0]) };
  const days = data.bars.map((b) => data.dayOf(b[0]));
  if (tf !== '4h') return { bars: data.bars, days };
  const bars = fourHours(data.bars, days);
  return { bars, days: bars.map((b) => data.dayOf(b[0])) };
}

/* ---------- Put/Call ---------- */

// Put/Call: puts entre calls del último día de mercado. El puente ya trae la suma de la OCC
export function parseOptions(body) {
  const calls = Number(body?.calls) || 0, puts = Number(body?.puts) || 0;
  return { volume: calls ? puts / calls : null, day: body?.fecha || null };
}
export const putCall = async (symbol) => parseOptions(await api('/api/options?symbol=' + encodeURIComponent(symbol)));

/* ---------- Comprobar las fuentes ---------- */

export const sources = () => api('/api/estado', true);
