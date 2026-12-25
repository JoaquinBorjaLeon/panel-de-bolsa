// Puente entre la web y las fuentes de datos. Solo se ejecuta cuando alguien busca una acción.
// Pasa las respuestas de Yahoo tal cual: el plan gratuito de Cloudflare da 10 ms de cálculo
// por consulta, así que los indicadores se calculan en el navegador. Lo único que resume es el
// volumen de opciones de la OCC, que llega en texto y se queda en dos números.
// Lo usan igual Cloudflare (este archivo), Vercel (carpeta api/) y tu ordenador (server.js).

// Yahoo tiene dos servidores con los mismos datos: si uno limita o falla, se pide al otro
const YAHOO = 'https://query1.finance.yahoo.com,https://query2.finance.yahoo.com';
// OCC: la cámara de compensación de las opciones de EE. UU. Publica cada día el volumen de calls y puts de cada acción
const OCC = 'https://marketdata.theocc.com/volume-query';
const WAIT = 12000; // lo máximo que se espera a cada servidor, en milisegundos
const HEADERS = { 'user-agent': 'Mozilla/5.0', accept: 'application/json' };
const DAY = 86400;

// Histórico que se pide para cada vela: lo máximo que sirve Yahoo (20 años en diario)
const HISTORY = {
  '1m': () => 'range=7d',
  '5m': () => 'range=60d',
  '15m': () => 'range=60d',
  '1h': (now) => `period1=${now - 729 * DAY}&period2=${now}`,
  '1d': (now) => `period1=${now - 20 * 365 * DAY}&period2=${now}`,
};
const OCC_INDEX = { '^GSPC': 'SPX', '^SPX': 'SPX', '^NDX': 'NDX', '^RUT': 'RUT', '^VIX': 'VIX', '^DJI': 'DJX' }; // índices con opciones en EE. UU.

// Ajustes como CLAVE: Cloudflare los pasa en env; Vercel y tu ordenador, como variables de entorno
const setting = (env, name) => env?.[name] || globalThis.process?.env?.[name] || '';
const yahoo = (env) => (setting(env, 'YAHOO_URL') || YAHOO).split(',');

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

// Pide a cada servidor por orden. Solo pasa al siguiente si el anterior bloquea, limita, falla o no contesta
const blocked = (status) => status === 401 || status === 403 || status === 429 || status >= 500;
async function ask(urls) {
  let failure = 'network';
  for (const [i, url] of urls.entries()) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(WAIT) });
      if (!blocked(res.status)) return { res, server: i + 1 };
      failure = res.status;
      await res.body?.cancel();
    } catch (e) {
      failure = e?.name === 'TimeoutError' ? 'timeout' : 'network';
    }
  }
  return { failure };
}

const PROBLEM = {
  401: 'pide iniciar sesión (401)',
  403: 'rechaza las consultas desde este servidor (403)',
  429: 'está limitando las consultas (429)',
  timeout: 'tarda demasiado en contestar',
  network: 'no se puede conectar',
};
const describe = (failure) => PROBLEM[failure] || `no responde bien (código ${failure})`;

const notFound = (status) => [400, 404, 422].includes(status);

const cached = (body, maxAge) => new Response(body, {
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `private, max-age=${maxAge}` },
});

// Qué decir cuando una fuente falla. extra: avisos para la web, como que un bloqueo no se reintenta
function trouble(problem, extra = {}) {
  if (problem === 429) return json({ error: 'La fuente de datos está limitando las consultas. Prueba en unos minutos.' }, 503);
  if (problem === 'timeout') return json({ error: 'La fuente de datos tarda demasiado en contestar. Prueba otra vez.' }, 504);
  if (problem === 'network') return json({ error: 'No se ha podido conectar con la fuente de datos.' }, 502);
  return json({ error: `La fuente de datos no responde ahora mismo: ${describe(problem)}.`, ...extra }, 502);
}

async function relay(urls, maxAge, missing) {
  const { res, failure } = await ask(urls);
  if (res?.ok) return cached(res.body, maxAge);
  await res?.body?.cancel();
  const problem = res?.status ?? failure;
  return notFound(problem) ? json({ error: missing }, 404) : trouble(problem);
}

// El buscador de Yahoo no encuentra nada si la búsqueda lleva tildes: con «telefónica» no sale nada y con
// «telefonica», sí. Y hay nombres que no reconoce, así que se le pregunta por lo que sí entiende
const ALIASES = { inditex: 'itx', zara: 'itx', 'red electrica': 'redeia', 'acciona energia': 'ane.mc', 'euro dolar': 'eurusd' };
const fold = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function search(env, params) {
  const typed = fold((params.get('q') || '').trim().slice(0, 60));
  if (!typed) return json({ quotes: [] });
  const q = ALIASES[typed.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()] || typed;
  const path = `/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`;
  return relay(yahoo(env).map((base) => base + path), 3600, 'Sin resultados.');
}

function symbolOf(params) {
  const symbol = (params.get('symbol') || '').trim().toUpperCase();
  return /^[A-Z0-9.^=&-]{1,20}$/.test(symbol) ? symbol : null;
}

function chart(env, params) {
  const symbol = symbolOf(params), interval = params.get('interval') || '1d';
  if (!symbol) return json({ error: 'Ese símbolo no es válido.' }, 400);
  if (!Object.hasOwn(HISTORY, interval)) return json({ error: 'Esa temporalidad no existe.' }, 400);
  const history = params.has('recent') ? 'range=5d' : HISTORY[interval](Math.floor(Date.now() / 1000));
  const path = `/v8/finance/chart/${encodeURIComponent(symbol)}?${history}&interval=${interval}&includePrePost=false`;
  return relay(
    yahoo(env).map((base) => base + path),
    params.has('recent') ? 15 : 60,
    `No encuentro precios para "${symbol}" en esta temporalidad.`,
  );
}

// Put/Call: calls y puts negociadas el último día de mercado, según la OCC. Contesta en texto, con una fila
// por serie, tipo de cuenta (cliente, firma o creador de mercado), call o put y mercado. Si una operación
// sale en dos filas (comprador y vendedor), pasa igual en calls y en puts, y el cociente no cambia
const occUrl = (env, symbol, day) => `${setting(env, 'OCC_URL') || OCC}?reportDate=${day}&format=csv&volumeQueryType=O`
  + `&symbolType=U&symbol=${encodeURIComponent(symbol)}&reportType=D&accountType=ALL&productKind=ALL&porc=BOTH`;
const newYorkDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()).replaceAll('-', '');

function sumOcc(text) {
  const [header, ...lines] = text.split(/\r?\n/);
  if (!header.startsWith('quantity,')) return null;
  const total = { calls: 0, puts: 0 };
  for (const line of lines) {
    const [quantity, , , , side] = line.split(',');
    if (!/^\d+$/.test(quantity ?? '')) continue;
    if (side === 'C') total.calls += Number(quantity);
    if (side === 'P') total.puts += Number(quantity);
  }
  return total;
}

async function options(env, params) {
  const symbol = symbolOf(params);
  if (!symbol) return json({ error: 'Ese símbolo no es válido.' }, 400);
  const missing = () => json({ error: `No hay volumen de opciones de "${symbol}" en el último día de mercado.` }, 404);
  // La OCC escribe BRK-B como BRKB, y los índices con su propio nombre. Los demás índices no tienen opciones allí
  const name = OCC_INDEX[symbol] || (symbol.startsWith('^') ? '' : symbol.replace(/[-.]/g, ''));
  if (!name) return missing();
  // Si hoy aún no hay datos (o no hubo mercado), la OCC dice cuál es el último día que tiene, y se pide ese
  let day = newYorkDay();
  for (let tries = 0; tries < 2; tries++) {
    const { res, failure } = await ask([occUrl(env, name, day)]);
    if (!res?.ok) {
      await res?.body?.cancel();
      const problem = res?.status ?? failure;
      return trouble(problem, problem === 403 ? { bloqueado: true } : {});
    }
    const text = await res.text(), latest = /greater than (\d\d)\/(\d\d)\/(\d{4})/i.exec(text);
    if (latest) { day = latest[3] + latest[1] + latest[2]; continue; }
    if (/no record|invalid symbol/i.test(text)) return missing();
    const total = sumOcc(text);
    if (!total) break;
    return cached(JSON.stringify({ fuente: 'OCC', fecha: `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`, ...total }), 1800);
  }
  return json({ error: 'La fuente de datos ha contestado algo inesperado.' }, 502);
}

// Botón "Comprobar las fuentes de datos": una consulta pequeña a cada una
async function status(request, env) {
  const from = (path) => yahoo(env).map((base) => base + path);
  const checks = [
    ['Precios diarios', from('/v8/finance/chart/AVGO?range=5d&interval=1d&includePrePost=false')],
    ['Velas de 1 minuto', from('/v8/finance/chart/AVGO?range=1d&interval=1m&includePrePost=false')],
    ['Buscador', from('/v1/finance/search?q=broadcom&quotesCount=1&newsCount=0')],
    ['Opciones para el Put/Call', [occUrl(env, 'AVGO', newYorkDay())]],
  ];
  const results = await Promise.all(checks.map(async ([name, urls]) => {
    const start = Date.now(), { res, server, failure } = await ask(urls);
    await res?.body?.cancel();
    const ok = Boolean(res?.ok);
    return { name, ok, ms: Date.now() - start, detail: ok ? (server > 1 ? 'contestó el segundo servidor' : '') : describe(res?.status ?? failure) };
  }));
  const where = request.cf?.colo ? `Cloudflare (${request.cf.colo})` : setting(env, 'VERCEL') ? 'Vercel' : 'tu ordenador';
  return json({ checks: results, where });
}

// Comparación que tarda lo mismo acierte o no, para no dar pistas de la contraseña
function same(a, b) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/* ---------- Contraseña ---------- */

// CLAVE es la contraseña de la web. Sin CLAVE, la web no pide entrar y cada dispositivo guarda lo suyo.
// La contraseña solo viaja al entrar: el dispositivo recibe a cambio un pase firmado con ella, que vale
// hasta que la cambies. Al cambiarla, todos los dispositivos tienen que volver a escribirla
const encoder = new TextEncoder(), keys = new Map();
const keyOf = (password) => {
  if (!keys.has(password)) keys.set(password, crypto.subtle.importKey('raw', encoder.encode(password), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));
  return keys.get(password);
};
const toBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64 = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function newPass(password) {
  const id = toBase64(crypto.getRandomValues(new Uint8Array(16)));
  return `v1.${id}.${toBase64(await crypto.subtle.sign('HMAC', await keyOf(password), encoder.encode('v1.' + id)))}`;
}

async function validPass(pass, password) {
  const [version, id, signature, extra] = (pass || '').split('.');
  if (version !== 'v1' || !id || !signature || extra !== undefined) return false;
  try {
    return await crypto.subtle.verify('HMAC', await keyOf(password), fromBase64(signature), encoder.encode('v1.' + id));
  } catch {
    return false;
  }
}

// Freno a quien prueba contraseñas: 10 fallos desde una misma IP, o 100 en total, en 15 minutos bloquean
// los intentos de entrar. Los dispositivos que ya tienen su pase siguen funcionando
export function attemptAt(log, ip, right, now = Date.now()) {
  const recent = log.filter(([, t]) => now - t < 15 * 60000);
  if (recent.filter(([who]) => who === ip).length >= 10 || recent.length >= 100) return { blocked: true, log: recent };
  if (right) return { blocked: false, log: recent.filter(([who]) => who !== ip) };
  return { blocked: false, log: [...recent, [ip, now]] };
}

const ipOf = (request) => request.headers.get('cf-connecting-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'desconocida';

async function enter(request, env, password) {
  if (request.method !== 'POST') return json({ error: 'Esa operación no existe.' }, 405);
  if (!password) return json({ sesion: '' }); // la web no tiene contraseña
  let given = '';
  try { given = String(JSON.parse(await request.text())?.clave ?? '').trim().normalize('NFC'); } catch { /* mal enviado: cuenta como fallo */ }
  const right = given !== '' && same(given, password), storage = storageOf(env);
  if (storage?.attempt) {
    let blocked = false;
    try { ({ blocked } = await storage.attempt(ipOf(request), right)); } catch { /* sin almacén no hay freno, pero la contraseña sigue haciendo falta */ }
    if (blocked) return json({ error: 'Demasiados intentos fallidos. Espera unos minutos y vuelve a probar.' }, 429);
  }
  if (!right) return json({ error: 'La contraseña no es correcta.' }, 401);
  return json({ sesion: await newPass(password) });
}

/* ---------- Ajustes sincronizados ---------- */

// Lo que se ve igual en todos los dispositivos: favoritas, indicadores y líneas del gráfico, plantillas, vela abierta y
// Put/Call anotado. Es la misma lista que en public/sync.js
const SYNCED = /^(favs|includeOpen|grafico|plantillas|(putcall|lineas):[A-Z0-9.^=&-]{1,20})$/;
const MAX_BODY = 200000, MAX_CHANGES = 100;

function changesOf(text) {
  if (text.length > MAX_BODY) throw new Error('Demasiados datos de una vez.');
  let body;
  try { body = JSON.parse(text); } catch { throw new Error('Datos no válidos.'); }
  const list = Object.entries(body?.cambios && typeof body.cambios === 'object' && !Array.isArray(body.cambios) ? body.cambios : {});
  if (!list.length || list.length > MAX_CHANGES) throw new Error('Datos no válidos.');
  const now = Date.now(), out = {};
  for (const [key, change] of list) {
    if (!SYNCED.test(key) || !Number.isFinite(change?.at)) throw new Error('Datos no válidos.');
    out[key] = { v: change.v ?? null, at: Math.min(Math.floor(change.at), now + 60000) }; // un reloj adelantado no gana para siempre
  }
  return out;
}

// De cada dato gana el cambio más reciente. Lo usan Cloudflare (src/cloudflare.js) y tu ordenador (server.js)
export function merge(saved, changes) {
  const out = { ...saved };
  for (const [key, change] of Object.entries(changes)) if (!(out[key]?.at >= change.at)) out[key] = change;
  return out;
}

// Dónde se guarda: un Durable Object en Cloudflare, un archivo en tu ordenador. En Vercel, en ningún sitio
function storageOf(env) {
  const ns = env?.AJUSTES;
  if (ns?.idFromName) {
    const stub = () => ns.get(ns.idFromName('web'));
    return { load: () => stub().load(), save: (changes) => stub().save(changes), attempt: (ip, right) => stub().attempt(ip, right) };
  }
  return env?.STORE || null;
}

async function settings(request, env, locked) {
  const storage = storageOf(env);
  // Sin contraseña no se sincroniza: cualquiera con la dirección podría cambiar tus listas
  if (!locked || !storage) return json({ protegida: locked, guardar: false, ajustes: {} });
  if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'Esa operación no existe.' }, 405);
  let changes = null;
  if (request.method === 'POST') {
    try { changes = changesOf(await request.text()); } catch (e) { return json({ error: e.message }, 400); }
  }
  try {
    const ajustes = changes ? await storage.save(changes) : await storage.load();
    return json({ protegida: true, guardar: true, ajustes, ahora: Date.now() }); // ahora: la hora del servidor, para corregir relojes que van mal
  } catch {
    return json({ error: 'No se han podido guardar ni leer los ajustes ahora mismo. Se volverá a intentar.' }, 503);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const password = setting(env, 'CLAVE').trim().normalize('NFC'); // NFC: los acentos valen igual desde cualquier teclado
    try {
      if (url.pathname === '/api/entrar') return await enter(request, env, password);
      // Con contraseña, sin pase no hay datos ni ajustes. La página sí carga, para poder escribirla
      if (password && !(await validPass(request.headers.get('x-sesion'), password))) {
        return json({ error: 'Escribe la contraseña de la web.', login: true }, 401);
      }
      if (url.pathname === '/api/ajustes') return await settings(request, env, Boolean(password));
      if (url.pathname === '/api/search') return await search(env, url.searchParams);
      if (url.pathname === '/api/chart') return await chart(env, url.searchParams);
      if (url.pathname === '/api/options') return await options(env, url.searchParams);
      if (url.pathname === '/api/estado') return await status(request, env);
      return json({ error: 'Esa dirección no existe.' }, 404);
    } catch {
      return json({ error: 'No se ha podido conectar con la fuente de datos.' }, 502);
    }
  },
};
