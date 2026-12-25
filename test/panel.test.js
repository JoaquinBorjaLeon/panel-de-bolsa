import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { attemptAt, merge } from '../src/worker.js';
import vercelChart from '../api/chart.js';
import vercelSearch from '../api/search.js';
import vercelOptions from '../api/options.js';
import { fakeYahoo } from '../dev/fake.js';
import { isOpenNow, onPasswordNeeded, parseChart, parseOptions, parseSearch, prices, putCall, quote, refreshPrices, request, setTransport, timeframe } from '../public/data.js';
import { aggregate, analyze, higherLow, INDICATORS, lastIsOpen, lights, news, overall, putCallState, streak } from '../public/indicators.js';
import { another, BY_ID, context, create, dedupe, fromTemplate, LIBRARY, labelOf, sanitize, TEMPLATES } from '../public/library.js';

async function call(path) {
  globalThis.fetch = async (url) => fakeYahoo(url);
  const res = await worker.fetch(new Request('http://panel' + path), {});
  return { status: res.status, body: await res.json() };
}
const load = async (symbol) => parseChart((await call('/api/chart?symbol=' + symbol)).body);

test('puente: datos, errores y símbolos no válidos', async () => {
  assert.ok((await load('demo')).bars.length > 3000);
  assert.equal(parseSearch((await call('/api/search?q=demo')).body)[0].symbol, 'DEMO');
  assert.equal((await call('/api/chart?symbol=NADA')).status, 404);
  assert.equal((await call('/api/chart?symbol=LIMITE')).status, 503);
  assert.equal((await call('/api/chart?symbol=' + encodeURIComponent('A/../B'))).status, 400);
  assert.equal((await call('/api/chart?symbol=DEMO&interval=2h')).status, 400);
  assert.equal((await call('/api/chart?symbol=DEMO&interval=toString')).status, 400);
  assert.equal((await call('/api/options?symbol=NUEVA')).status, 404, 'sin opciones');
  assert.equal((await call('/api/otra')).status, 404);
});

test('puente: si un servidor de Yahoo bloquea, limita o no contesta, pide al otro', async () => {
  const env = { YAHOO_URL: 'http://uno,http://dos' }, seen = [];
  const get = async (path, answer) => {
    seen.length = 0;
    globalThis.fetch = async (url, init) => { seen.push(new URL(url).host); return answer(url, init); };
    return worker.fetch(new Request('http://panel' + path), env);
  };
  for (const status of [401, 403, 429, 500, 503]) {
    const res = await get('/api/chart?symbol=DEMO', (url) => (url.startsWith('http://uno') ? new Response('no', { status }) : fakeYahoo(url)));
    assert.equal(res.status, 200, `tras un ${status}`);
    assert.deepEqual(seen, ['uno', 'dos']);
  }
  assert.equal((await get('/api/chart?symbol=NADA', fakeYahoo)).status, 404, 'un símbolo que no existe no se reintenta');
  assert.deepEqual(seen, ['uno']);
  const slow = await get('/api/chart?symbol=DEMO', async (url, init) => {
    assert.ok(init.signal instanceof AbortSignal, 'cada consulta tiene un tiempo máximo');
    throw new DOMException('tarda', 'TimeoutError');
  });
  assert.equal(slow.status, 504);
  assert.match((await slow.json()).error, /tarda demasiado/);
  assert.equal((await get('/api/chart?symbol=DEMO', () => { throw new TypeError('sin red'); })).status, 502);
  assert.equal((await get('/api/search?q=demo', (url) => (url.startsWith('http://uno') ? new Response('', { status: 429 }) : fakeYahoo(url)))).status, 200);
});

test('buscador: sin tildes, y con los nombres que Yahoo no reconoce', async () => {
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(new URL(url).searchParams.get('q')); return Response.json({ quotes: [] }); };
  for (const q of ['Telefónica', 'Línea Directa', 'Inditex', 'ZARA', 'Red Eléctrica', 'acciona energía', 'Euro/Dólar', 'AVGO', 'brk-b']) {
    assert.equal((await worker.fetch(new Request('http://panel/api/search?q=' + encodeURIComponent(q)), {})).status, 200, q);
  }
  assert.deepEqual(asked, ['Telefonica', 'Linea Directa', 'itx', 'itx', 'redeia', 'ane.mc', 'eurusd', 'AVGO', 'brk-b']);
});

test('puente: si la OCC no tiene datos de una acción, o bloquea, se explica', async () => {
  const answer = async (reply) => {
    globalThis.fetch = async () => reply();
    const res = await worker.fetch(new Request('http://panel/api/options?symbol=AVGO'), {});
    return [res.status, await res.json()];
  };
  const text = (body) => () => new Response(body, { headers: { 'content-type': 'application/octet-stream' } });
  const none = [404, { error: 'No hay volumen de opciones de "AVGO" en el último día de mercado.' }];
  assert.deepEqual(await answer(text('No record(s) found')), none);
  assert.deepEqual(await answer(text('Invalid symbol.\r\n')), none);
  assert.deepEqual(await answer(text('<html>En mantenimiento</html>')), [502, { error: 'La fuente de datos ha contestado algo inesperado.' }]);
  const [status, body] = await answer(() => new Response('<html>blocked</html>', { status: 403, headers: { 'content-type': 'text/html' } }));
  assert.equal(status, 502);
  assert.match(body.error, /rechaza las consultas desde este servidor \(403\)/);
  assert.equal(body.bloqueado, true, 'un bloqueo no se reintenta');
});

test('Put/Call: suma el volumen real de la OCC del último día de mercado', async () => {
  const real = readFileSync(new URL('./real/occ-AVGO.csv', import.meta.url), 'utf8');
  const asked = [];
  globalThis.fetch = async (url) => {
    const q = new URL(url).searchParams;
    asked.push([q.get('reportDate'), q.get('symbolType'), q.get('symbol'), q.get('reportType'), q.get('accountType'), q.get('porc')].join(' '));
    return new Response(q.get('reportDate') > '20261224' ? 'Report date cannot be greater than 12/24/2026\r\n' : real);
  };
  const res = await worker.fetch(new Request('http://panel/api/options?symbol=AVGO'), {});
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /max-age=\d+/);
  const body = await res.json();
  assert.deepEqual(body, { fuente: 'OCC', fecha: '2026-12-24', calls: 60172, puts: 24146 });
  assert.equal(parseOptions(body).volume.toFixed(4), '0.4013');
  assert.equal(parseOptions(body).day, '2026-12-24');
  assert.equal(asked.length, 2, 'primero hoy y luego el último día que tiene la OCC');
  assert.equal(asked[1], '20261224 U AVGO D ALL BOTH');
});

test('Put/Call: pasa los símbolos de Yahoo a los de la OCC', async () => {
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(new URL(url).searchParams.get('symbol')); return new Response('No record(s) found'); };
  for (const symbol of ['^GSPC', 'BRK-B', 'AVGO', '^NDX', '^RUT', '^VIX', '^DJI', '^IBEX']) {
    const res = await worker.fetch(new Request('http://panel/api/options?symbol=' + encodeURIComponent(symbol)), {});
    assert.equal(res.status, 404, symbol);
  }
  assert.deepEqual(asked, ['SPX', 'BRKB', 'AVGO', 'NDX', 'RUT', 'VIX', 'DJX'], 'un índice sin opciones en EE. UU. ni se pregunta');
});

// Almacén en memoria con las mismas reglas que Cloudflare y server.js
function memoryStore() {
  let saved = {}, log = [];
  return {
    async load() { return { ...saved }; },
    async save(changes) { saved = merge(saved, changes); return { ...saved }; },
    async attempt(ip, right) { const r = attemptAt(log, ip, right); log = r.log; return { blocked: r.blocked }; },
  };
}
const enterWith = (env, clave, ip = '1.1.1.1') => worker.fetch(new Request('http://panel/api/entrar', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify({ clave }) }), env);
const withPass = (pass) => ({ 'x-sesion': pass });

test('contraseña: sin pase no hay datos, y la contraseña solo viaja al entrar', async () => {
  globalThis.fetch = async (url) => fakeYahoo(url);
  const env = { CLAVE: ' contraseña larga ñ 1 ', ASSETS: { fetch: async () => new Response('página') }, STORE: memoryStore() };
  const get = (path, headers = {}) => worker.fetch(new Request('http://panel' + path, { headers }), env);
  assert.equal(await (await get('/')).text(), 'página', 'la página carga sin contraseña');
  const without = await get('/api/chart?symbol=DEMO');
  assert.equal(without.status, 401);
  assert.equal((await without.json()).login, true);
  assert.equal((await enterWith(env, 'contraseña larga')).status, 401);
  const right = await enterWith(env, '  contraseña larga ñ 1 ');
  assert.equal(right.status, 200);
  const { sesion } = await right.json();
  assert.match(sesion, /^v1\.[\w-]+\.[\w-]+$/);
  assert.ok(!sesion.includes('contrase'), 'el pase no lleva la contraseña');
  assert.equal((await get('/api/chart?symbol=DEMO', withPass(sesion))).status, 200);
  const forged = sesion.slice(0, -2) + (sesion.endsWith('AA') ? 'BB' : 'AA');
  for (const bad of [forged, sesion + '.x', 'v1..', '', 'contraseña larga ñ 1']) assert.equal((await get('/api/estado', withPass(encodeURIComponent(bad)))).status, 401, bad);
  const other = await (await enterWith({ ...env, CLAVE: 'otra contraseña' }, 'otra contraseña')).json();
  assert.equal((await get('/api/chart?symbol=DEMO', withPass(other.sesion))).status, 401, 'un pase de otra contraseña no vale');
  const changed = { ...env, CLAVE: 'nueva' };
  assert.equal((await worker.fetch(new Request('http://panel/api/chart?symbol=DEMO', { headers: withPass(sesion) }), changed)).status, 401, 'al cambiar la contraseña, los pases dejan de valer');
  assert.equal((await worker.fetch(new Request('http://panel/api/entrar'), env)).status, 405);
  // Sin CLAVE: abierta, sin pedir nada y sin sincronizar
  assert.equal((await worker.fetch(new Request('http://panel/api/chart?symbol=DEMO'), {})).status, 200);
  assert.deepEqual(await (await enterWith({}, '')).json(), { sesion: '' });
  assert.deepEqual(await (await worker.fetch(new Request('http://panel/api/ajustes'), { STORE: memoryStore() })).json(), { protegida: false, guardar: false, ajustes: {} });
});

test('contraseña: los acentos valen igual desde cualquier teclado', async () => {
  const env = { CLAVE: 'Camión', STORE: memoryStore() };
  assert.equal((await enterWith(env, 'Camio\u0301n')).status, 200, 'tilde escrita como letra y acento aparte');
  assert.equal((await enterWith({ CLAVE: 'Camio\u0301n', STORE: memoryStore() }, 'Camión')).status, 200);
  assert.equal((await enterWith(env, 'Camion')).status, 401, 'sin tilde no vale');
});

test('contraseña: tras 10 fallos se frena esa IP, y quien ya entró sigue dentro', async () => {
  globalThis.fetch = async (url) => fakeYahoo(url);
  const env = { CLAVE: 'buena', STORE: memoryStore() };
  const { sesion } = await (await enterWith(env, 'buena', '2.2.2.2')).json();
  for (let i = 0; i < 10; i++) assert.equal((await enterWith(env, 'mala' + i, '6.6.6.6')).status, 401, `fallo ${i + 1}`);
  const blocked = await enterWith(env, 'buena', '6.6.6.6');
  assert.equal(blocked.status, 429, 'bloqueada aunque ahora acierte');
  assert.match((await blocked.json()).error, /Demasiados intentos/);
  assert.equal((await enterWith(env, 'buena', '7.7.7.7')).status, 200, 'otra IP puede entrar');
  assert.equal((await worker.fetch(new Request('http://panel/api/chart?symbol=DEMO', { headers: withPass(sesion) }), env)).status, 200, 'el dispositivo que ya entró sigue');
  // Las reglas, sin esperar 15 minutos
  const t = 1e12;
  let log = [];
  for (let i = 0; i < 100; i++) log = attemptAt(log, `ip${i}`, false, t).log;
  assert.equal(attemptAt(log, 'nueva', true, t).blocked, true, '100 fallos en total frenan a todos los que intentan entrar');
  assert.equal(attemptAt(log, 'nueva', true, t + 15 * 60000).blocked, false, 'a los 15 minutos se puede volver a probar');
  log = attemptAt([], 'a', false, t).log;
  assert.deepEqual(attemptAt(log, 'a', true, t + 1).log, [], 'acertar borra los fallos de esa IP');
  // Si el almacén falla, no se bloquea a nadie, pero la contraseña sigue haciendo falta
  const broken = { CLAVE: 'buena', STORE: { attempt: async () => { throw new Error('caído'); } } };
  assert.equal((await enterWith(broken, 'buena')).status, 200);
  assert.equal((await enterWith(broken, 'mala')).status, 401);
});

test('ajustes: se guardan para todos los dispositivos, gana el más reciente y se rechaza lo que no vale', async () => {
  const env = { CLAVE: 'buena', STORE: memoryStore() };
  const { sesion } = await (await enterWith(env, 'buena')).json();
  const call = async (body) => {
    const init = body === undefined ? { headers: withPass(sesion) } : { method: 'POST', headers: withPass(sesion), body: typeof body === 'string' ? body : JSON.stringify(body) };
    const res = await worker.fetch(new Request('http://panel/api/ajustes', init), env);
    return { status: res.status, body: await res.json() };
  };
  const { ahora, ...first } = (await call()).body;
  assert.deepEqual(first, { protegida: true, guardar: true, ajustes: {} });
  assert.ok(Math.abs(ahora - Date.now()) < 5000, 'trae la hora del servidor, para corregir relojes que van mal');
  const favs = [{ symbol: 'AVGO', name: 'Broadcom' }];
  const saved = await call({ cambios: { favs: { v: favs, at: 1000 }, 'putcall:AVGO': { v: { value: 1.2 }, at: 1000 } } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.ajustes.favs, { v: favs, at: 1000 });
  await call({ cambios: { favs: { v: [], at: 900 } } });
  assert.deepEqual((await call()).body.ajustes.favs.v, favs, 'un cambio más antiguo no pisa al nuevo');
  const lines = await call({ cambios: { 'lineas:AVGO': { v: [412.5, 398], at: 1000 } } });
  assert.equal(lines.status, 200, 'las líneas del gráfico también se guardan');
  assert.deepEqual(lines.body.ajustes['lineas:AVGO'].v, [412.5, 398]);
  const future = await call({ cambios: { grafico: { v: { items: [] }, at: Date.now() + 3600000 } } });
  assert.ok(future.body.ajustes.grafico.at <= Date.now() + 60000, 'un reloj adelantado no gana para siempre');
  for (const bad of [{ cambios: { vista: { v: 'grafico', at: 1 } } }, { cambios: { 'putcall:<x>': { v: 1, at: 1 } } }, { cambios: { favs: { v: [] } } }, { cambios: {} }, { cambios: [] }, '{roto', { cambios: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`putcall:A${i}`, { v: 1, at: 1 }])) }]) {
    assert.equal((await call(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal((await call('x'.repeat(200001))).status, 400, 'demasiado grande');
  assert.equal((await worker.fetch(new Request('http://panel/api/ajustes', { method: 'DELETE', headers: withPass(sesion) }), env)).status, 405);
  const vercel = await worker.fetch(new Request('http://panel/api/ajustes', { headers: withPass(sesion) }), { CLAVE: 'buena' });
  assert.deepEqual(await vercel.json(), { protegida: true, guardar: false, ajustes: {} }, 'en Vercel no hay dónde guardar');
  const failing = { CLAVE: 'buena', STORE: { load: async () => { throw new Error('caído'); } } };
  assert.equal((await worker.fetch(new Request('http://panel/api/ajustes', { headers: withPass(sesion) }), failing)).status, 503);
});

test('comprobar las fuentes: dice cuál funciona y por qué falla la otra', async () => {
  globalThis.fetch = async (url) => (url.includes('theocc') ? new Response('<html>blocked</html>', { status: 403, headers: { 'content-type': 'text/html' } }) : new Response('{}'));
  const res = await worker.fetch(new Request('http://panel/api/estado'), {});
  const { checks, where } = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(checks.map((c) => [c.name, c.ok]), [['Precios diarios', true], ['Velas de 1 minuto', true], ['Buscador', true], ['Opciones para el Put/Call', false]]);
  assert.match(checks[3].detail, /403/);
  assert.equal(where, 'tu ordenador');
  const cf = Object.assign(new Request('http://panel/api/estado'), { cf: { colo: 'MAD' } });
  assert.equal((await (await worker.fetch(cf, {})).json()).where, 'Cloudflare (MAD)');
});

test('la web explica cada fallo, reintenta una vez y pide la clave', async () => {
  const replies = [], sent = [];
  globalThis.fetch = async (path, init) => { sent.push(init.headers['x-clave'] || ''); return replies.shift()(); };
  replies.push(() => Response.json({ error: 'un momento' }, { status: 503 }), () => Response.json({ ok: 1 }));
  assert.deepEqual(await request('/api/chart?symbol=A'), { ok: 1 }, 'un fallo pasajero se reintenta');
  replies.push(() => Response.json({ error: 'sigue' }, { status: 503 }), () => Response.json({ error: 'sigue' }, { status: 503 }));
  await assert.rejects(request('/api/x'), { message: 'sigue', status: 503 }, 'solo una vez');
  replies.push(() => new Response('<html>Error 1027</html>', { status: 429 }));
  await assert.rejects(request('/api/x'), /cupo gratis/);
  replies.push(() => new Response('<html>portal</html>'));
  await assert.rejects(request('/api/x'), /respuesta extraña/);
  replies.push(() => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(request('/api/x'), /No hay conexión/);

  // Con contraseña: pregunta una vez aunque haya dos consultas a la vez, entra y manda el pase
  const asked = [], entered = [];
  globalThis.fetch = async (path, init) => {
    if (path === '/api/entrar') { entered.push(JSON.parse(init.body).clave); return replies.shift()(); }
    sent.push(init.headers['x-sesion'] || '');
    return replies.shift()();
  };
  onPasswordNeeded(async (message) => { asked.push(message); return asked.length === 1 ? 'mala' : 'buena'; });
  sent.length = 0;
  const locked = () => Response.json({ error: 'Escribe la contraseña de la web.', login: true }, { status: 401 });
  replies.push(locked, locked, () => Response.json({ error: 'La contraseña no es correcta.' }, { status: 401 }), () => Response.json({ sesion: 'v1.abc.def' }), () => Response.json({ a: 1 }), () => Response.json({ b: 2 }));
  assert.deepEqual(await Promise.all([request('/api/a'), request('/api/b')]), [{ a: 1 }, { b: 2 }]);
  assert.deepEqual(asked, ['', 'La contraseña no es correcta.'], 'la segunda vez dice por qué');
  assert.deepEqual(entered, ['mala', 'buena']);
  assert.deepEqual(sent, ['', '', 'v1.abc.def', 'v1.abc.def'], 'la contraseña no va en las consultas, solo el pase');
  onPasswordNeeded(async () => null);
  replies.push(locked);
  await assert.rejects(request('/api/c'), /tiene contraseña/);
  replies.push(locked);
  await assert.rejects(request('/api/d', true, { method: 'POST', payload: '{}', keepalive: true }), /contraseña/, 'al cerrar la pestaña no pregunta');
  assert.equal(asked.length, 2);
});

test('Put/Call: el navegador lo pide al puente, y si la OCC bloquea lo dice sin reintentar', async () => {
  setTransport(request);
  let asked = [];
  globalThis.fetch = async (url) => {
    asked.push(url);
    if (url.startsWith('/api/')) return worker.fetch(new Request('http://panel' + url), { OCC_URL: 'http://occ/volume-query' });
    return fakeYahoo(url);
  };
  assert.deepEqual(await putCall('DEMO'), { volume: 1.12, day: '2026-12-18' });
  await assert.rejects(putCall('^GSPC'), /No hay volumen de opciones/);
  assert.ok(asked.some((u) => u.startsWith('http://occ/')), 'el puente pregunta a la OCC');
  assert.ok(asked.every((u) => !u.includes('marketdata.theocc.com')), 'el navegador no habla con la OCC');
  asked = [];
  globalThis.fetch = async (url) => {
    asked.push(url);
    return url.startsWith('/api/')
      ? worker.fetch(new Request('http://panel' + url), {})
      : new Response('<html>blocked</html>', { status: 403, headers: { 'content-type': 'text/html' } });
  };
  await assert.rejects(putCall('AVGO'), /rechaza las consultas desde este servidor \(403\)/);
  assert.equal(asked.filter((u) => u.startsWith('/api/')).length, 1);
});

test('en Vercel responde igual que en Cloudflare', async () => {
  for (const [path, handler] of [['/api/chart?symbol=demo', vercelChart], ['/api/chart?symbol=NADA', vercelChart], ['/api/search?q=demo', vercelSearch], ['/api/options?symbol=DEMO', vercelOptions]]) {
    const cloudflare = await call(path);
    const res = await handler.fetch(new Request('https://mi-web.vercel.app' + path)); // sin env, como lo llama Vercel
    assert.equal(res.status, cloudflare.status);
    assert.deepEqual(await res.json(), cloudflare.body);
  }
});

test('en Vercel también se comprueban las fuentes', async () => {
  globalThis.fetch = async () => new Response('{}');
  const { default: vercelStatus } = await import('../api/estado.js');
  const res = await vercelStatus.fetch(new Request('https://mi-web.vercel.app/api/estado'));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).checks.length, 4);
});

test('entiende respuestas reales de Yahoo', () => {
  const real = (name) => JSON.parse(readFileSync(new URL(`./real/${name}.json`, import.meta.url)));
  const data = parseChart(real('chart-AVGO'));
  assert.equal(data.name, 'Broadcom Inc.');
  assert.deepEqual(data.bars.map((b) => b[0]), ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']);
  assert.equal(data.bars.at(-1)[4].toFixed(2), '391.05');
  const open = (now) => ['d', 'w', 'm'].map((tf) => lastIsOpen(data, tf, Date.parse(now) / 1000));
  assert.deepEqual(open('2026-12-18T20:59Z'), [true, true, true], 'un minuto antes del cierre');
  assert.deepEqual(open('2026-12-19T17:10Z'), [false, false, true], 'sábado');
  assert.deepEqual(aggregate(data.bars, 'w').map((b) => [b[0], b[1].toFixed(2), b[2], b[4].toFixed(2), b[5]]), [['2026-12-14', '353.02', 395, '391.05', 250089400]]);
  const hour = parseChart(real('chart-AVGO-1h'), '1h'), show = (bars) => bars.map((b) => b.slice(1, 5).map((v) => v.toFixed(2)).join(' '));
  assert.equal(hour.bars.length, 7, 'el cierre de las 16:00 va dentro de la última vela');
  assert.equal(show(hour.bars).at(-1), '389.59 395.00 389.46 391.05');
  assert.deepEqual(show(timeframe(hour, '4h').bars), ['385.40 393.65 381.96 389.74', '389.79 395.00 389.01 391.05']);
  assert.deepEqual(parseSearch(real('search-santander')).map((x) => x.symbol), ['SAN', 'SAN.MC', 'BSBR']);
});

test('lee el día en la hora de la bolsa, salta huecos y no repite el día en curso', () => {
  const sec = (s) => Date.parse(s) / 1000;
  const quote = { open: [1, 2, null, 4, 5], high: [1, 2, 3, 4, 5], low: [1, 2, 3, 4, 5], close: [1, 2, 3, 4, 6], volume: [1, null, 3, 4, 5] };
  const data = parseChart({ chart: { result: [{
    // Londres en verano (medianoche local = 23:00 UTC del día anterior) y en invierno
    meta: { symbol: 'X', exchangeTimezoneName: 'Europe/London', gmtoffset: 0 }, indicators: { quote: [quote] },
    timestamp: ['2026-07-05T23:00Z', '2026-07-06T23:00Z', '2026-07-07T23:00Z', '2026-12-18T00:00Z', '2026-12-18T15:00Z'].map(sec),
  }] } });
  assert.deepEqual(data.bars.map((b) => [b[0], b[4], b[5]]), [['2026-07-06', 1, 1], ['2026-07-07', 2, 0], ['2026-12-18', 6, 5]]);
  assert.throws(() => parseChart({ chart: { result: null } }), /No hay precios/);
});

test('agrupa en semanas y meses', () => {
  const bars = [['2026-11-30', 1, 5, 1, 2, 10], ['2026-12-01', 2, 9, 2, 3, 10], ['2026-12-07', 3, 4, 0, 4, 5]];
  assert.deepEqual(aggregate(bars, 'w'), [['2026-11-30', 1, 9, 1, 3, 20], ['2026-12-07', 3, 4, 0, 4, 5]]);
  assert.deepEqual(aggregate(bars, 'm').map((b) => b[0]), ['2026-11-01', '2026-12-01']);
});

test('distingue velas abiertas y cerradas', () => {
  const sec = (s) => Date.parse(s) / 1000;
  const open = (day, now) => ['d', 'w', 'm'].map((tf) => lastIsOpen({ bars: [[day]], gmtoffset: -18000, sessionEnd: sec(day + 'T21:00Z') }, tf, sec(now)));
  assert.deepEqual(open('2026-12-18', '2026-12-18T18:00Z'), [true, true, true], 'viernes en sesión');
  assert.deepEqual(open('2026-12-18', '2026-12-19T17:00Z'), [false, false, true], 'sábado');
  assert.deepEqual(open('2026-12-16', '2026-12-16T22:00Z'), [false, true, true], 'miércoles tras el cierre');
  assert.deepEqual(open('2026-12-31', '2026-12-31T22:00Z'), [false, true, false], 'último día del mes');
  assert.deepEqual(open('2026-12-18', '2026-12-21T12:00Z'), [false, false, true], 'lunes antes de abrir');
});

test('mínimo creciente: pide 3 velas y deja de valer si el RSI baja de él', () => {
  assert.deepEqual(higherLow([50, 30, 40, 45, 38, 50, 55, 37], 3).states, [null, null, null, null, null, 1, 1, null]);
  assert.equal(higherLow([50, 30, 40, 38, 50], 3).states[4], null, 'solo 2 velas entre mínimos');
  assert.equal(higherLow([50, 30, 40, 45, 28, 50], 3).states[5], null, 'mínimo más bajo');
});

test('el color de una vela cerrada no cambia cuando llegan otras', async () => {
  const data = await load('DEMO');
  const full = analyze(data, { includeOpen: true }), cut = analyze({ ...data, bars: data.bars.slice(0, -40) }, { includeOpen: true });
  for (const { id } of INDICATORS) assert.deepEqual(full.d.ind[id].states.slice(0, -40), cut.d.ind[id].states, id);
});

test('sin histórico suficiente queda sin dato, nunca en rojo', async () => {
  const result = analyze(await load('NUEVA'));
  assert.equal(result.d.ind.medias.state, null);
  for (const { id } of INDICATORS) assert.equal(result.m.ind[id].state, null, id);
});

test('todas las condiciones tienen texto', async () => {
  for (const symbol of ['DEMO', 'NUEVA']) {
    const result = analyze(await load(symbol));
    for (const tf of ['d', 'w', 'm']) for (const { id } of INDICATORS) for (const c of result[tf].ind[id].conds) {
      c.states.forEach((v, i) => {
        const text = v != null ? c.text(i) : typeof c.none === 'function' ? c.none(i) : 'ok';
        assert.ok(text && !/undefined|NaN|null/.test(text), `${symbol} ${tf} ${id} ${c.id}: ${text}`);
      });
    }
  }
});

test('color de la casilla, racha y Put/Call', () => {
  const c = (...v) => v.map((x) => ({ states: [x] }));
  assert.equal(overall(c(1, 0), 0), 1);
  assert.equal(overall(c(1, -1), 0), 0);
  assert.equal(overall(c(-1, -1, 0), 0), -1);
  assert.equal(overall(c(1, null), 0), null);
  assert.equal(overall([...c(1), { detect: true, states: [null] }, { info: true, states: [0] }], 0), 1);
  assert.deepEqual(streak([1, 0, 0]), { bars: 2, from: 1, isNew: false });
  assert.deepEqual(streak([1, 0]), { bars: 1, from: 1, isNew: true });
  assert.equal(streak([1, null]), null);
  assert.deepEqual([1.1, 1, 0.7, 0.69, null].map(putCallState), [1, 0, 0, -1, null]);
});

test('velas de menos de un día: junta el último precio suelto de Yahoo con su vela', () => {
  const at = (s) => Date.parse(s) / 1000, start = at('2026-12-18T14:30Z'), end = at('2026-12-18T21:00Z');
  const make = (times, interval) => parseChart({ chart: { result: [{
    meta: { symbol: 'X', exchangeTimezoneName: 'America/New_York', currentTradingPeriod: { regular: { start, end } } }, timestamp: times.map(at),
    indicators: { quote: [{ open: times.map((_, i) => 10 + i), high: times.map((_, i) => 20 + i), low: times.map((_, i) => 5 + i), close: times.map((_, i) => 15 + i), volume: times.map(() => 100) }] },
  }] } }, interval).bars;
  const iso = (bars) => bars.map((b) => new Date(b[0] * 1000).toISOString().slice(11, 16));
  const hour = make(['2026-12-18T19:30Z', '2026-12-18T20:30Z', '2026-12-18T21:00Z'], '1h');
  assert.deepEqual(iso(hour), ['19:30', '20:30']);
  assert.deepEqual(hour[1].slice(1), [11, 22, 6, 17, 200], 'abre la vela, cierra el último precio');
  assert.deepEqual(iso(make(['2026-12-18T20:30Z', '2026-12-18T20:45Z', '2026-12-18T21:00Z'], '15m')), ['20:30', '20:45'], 'precio de cierre');
  assert.deepEqual(iso(make(['2026-12-18T15:00Z', '2026-12-18T15:05Z', '2026-12-18T15:07:41Z'], '5m')), ['15:00', '15:05'], 'sesión abierta');
});

test('las temporalidades cuadran entre sí', async () => {
  globalThis.fetch = async (url) => fakeYahoo(url);
  setTransport(async (path) => (await call(path)).body);
  const day = await prices('ALZA'), hour = await prices('ALZA', { interval: '1h' }), last = day.bars.at(-1);
  const h1 = timeframe(hour, '1h'), h4 = timeframe(hour, '4h'), only = (x) => x.bars.filter((_, i) => x.days[i] === last[0]);
  assert.equal(only(h1).length, 7);
  assert.equal(only(h4).length, 2, 'dos velas de 4 horas por sesión, como en TradingView');
  for (const x of [only(h1), only(h4)]) {
    assert.equal(x[0][1], last[1]);
    assert.ok(Math.abs(Math.max(...x.map((b) => b[2])) - last[2]) < 1e-9 && Math.abs(Math.min(...x.map((b) => b[3])) - last[3]) < 1e-9);
    assert.equal(x.at(-1)[4], last[4]);
  }
  for (const interval of ['1m', '5m', '15m', '1h', '1d']) {
    const { bars } = await prices('ALZA', { interval });
    assert.ok(bars.every((b, i) => !i || b[0] > bars[i - 1][0]), `${interval} en orden`);
  }
  const again = await refreshPrices(day, '1d');
  assert.deepEqual(again.bars, day.bars, 'actualizar no duplica velas');
  assert.equal(isOpenNow(day, day.sessionEnd - 1), true);
  assert.equal(isOpenNow(day, day.sessionEnd), false);
});

test('Put/Call: puts entre calls, y sin calls no hay dato', async () => {
  assert.deepEqual(parseOptions((await call('/api/options?symbol=DEMO')).body), { volume: 1.12, day: '2026-12-18' });
  assert.deepEqual(parseOptions({ fuente: 'OCC', fecha: '2026-12-18', calls: 0, puts: 5 }), { volume: null, day: '2026-12-18' });
  assert.deepEqual(parseOptions(null), { volume: null, day: null });
});

test('buscador: dice qué es cada resultado y deja fuera lo que no se puede analizar', () => {
  const quotes = [['A', 'EQUITY'], ['B', 'ETF'], ['^C', 'INDEX'], ['D-USD', 'CRYPTOCURRENCY'], ['EURUSD=X', 'CURRENCY'], ['GC=F', 'FUTURE'], ['F', 'MUTUALFUND'], ['G', 'OPTION']]
    .map(([symbol, quoteType]) => ({ symbol, quoteType, longname: 'Nombre ' + symbol, exchDisp: 'Mercado' }));
  assert.deepEqual(parseSearch({ quotes }).map((x) => `${x.symbol} ${x.type}`), ['A Acción', 'B ETF', '^C Índice', 'D-USD Cripto', 'EURUSD=X Divisa', 'GC=F Futuro']);
});

test('portada: el semáforo de cada favorita es el de su tabla', async () => {
  const data = await load('DEMO'), result = analyze(data), all = lights(result);
  assert.deepEqual(Object.keys(all), ['d', 'w', 'm']);
  for (const tf of ['d', 'w', 'm']) assert.deepEqual(all[tf], INDICATORS.map((x) => result[tf].ind[x.id].state), tf);
  assert.ok(Object.values(all).flat().every((v) => [1, 0, -1, null].includes(v)));
});

test('portada: recuerda lo último que miraste en este dispositivo, sin repetir y como mucho 8', async () => {
  const storage = {};
  Object.defineProperties(storage, {
    getItem: { value: (k) => (Object.hasOwn(storage, k) ? storage[k] : null) },
    setItem: { value: (k, v) => { storage[k] = String(v); } },
    removeItem: { value: (k) => { delete storage[k]; } },
  });
  const hadWindow = 'window' in globalThis;
  Object.assign(globalThis, { window: globalThis.window || {}, localStorage: storage });
  try {
    const { remember, store } = await import('../public/ui.js');
    for (let i = 1; i <= 10; i++) remember({ symbol: 'S' + i, name: 'Nombre ' + i });
    remember({ symbol: 'S5', name: 'Nombre 5' });
    assert.deepEqual(store.get('recientes', []).map((x) => x.symbol), ['S5', 'S10', 'S9', 'S8', 'S7', 'S6', 'S4', 'S3']);
  } finally {
    delete globalThis.localStorage;
    if (!hadWindow) delete globalThis.window;
  }
});

test('precios: cuatro decimales por debajo de 5, como el eje del gráfico (EUR/USD 1,0712)', async () => {
  const hadWindow = 'window' in globalThis;
  globalThis.window = globalThis.window || {};
  try {
    const { priceText } = await import('../public/ui.js');
    assert.equal(priceText(1.07123), '1,0712');
    assert.equal(priceText(0.5), '0,5000');
    assert.equal(priceText(4.999), '4,9990');
    assert.equal(priceText(10.74), '10,74');
    assert.equal(priceText(398.384), '398,38');
    assert.equal(priceText(0), '0,00');
  } finally {
    if (!hadWindow) delete globalThis.window;
  }
});

test('gráfico: copias exactas de un indicador se quedan en una, y las que difieren se conservan', () => {
  const macd = { id: 'macd', params: { fast: 12, slow: 26, signal: 9, source: 'close' }, colors: { gap: '#26a69a', 'gap:down': '#ef5350', macd: '#2962ff', signal: '#f57c00' }, hidden: false };
  const items = sanitize([macd, macd, { ...macd, params: { ...macd.params, fast: 8 } }, macd, { id: 'rsi' }, macd]);
  const kept = dedupe(items);
  assert.deepEqual(kept.map((x) => `${x.id}${x.id === 'macd' ? x.params.fast : ''}`), ['macd12', 'macd8', 'rsi']);
  assert.equal(dedupe(sanitize([{ id: 'sma', params: { length: 50 }, colors: { x: '#2962ff' } }, { id: 'sma', params: { length: 50 }, colors: { x: '#f57c00' } }])).length, 2, 'misma media con otro color: son dos');
});

test('gráfico: «Otra» media llega con un periodo y un color que no están puestos', () => {
  const list = [create('sma', [])];
  for (let i = 0; i < 4; i++) list.push(another('sma', list));
  const lengths = list.map((x) => x.params.length), colors = list.map((x) => x.colors.x);
  assert.equal(new Set(lengths).size, 5, lengths.join(' '));
  assert.equal(new Set(colors).size, 5, colors.join(' '));
  assert.deepEqual(lengths.slice(0, 3), [50, 20, 100]);
});

test('precios: los decimales siguen al precio del valor, no a cada número (MACD de una acción de 300)', async () => {
  const hadWindow = 'window' in globalThis;
  globalThis.window = globalThis.window || {};
  try {
    const { priceText } = await import('../public/ui.js');
    assert.equal(priceText(0.0612, 300), '0,06');
    assert.equal(priceText(2.345, 300), '2,35');
    assert.equal(priceText(0.0012, 1.07), '0,0012');
  } finally {
    if (!hadWindow) delete globalThis.window;
  }
  const bars = (start, step) => Array.from({ length: 260 }, (_, i) => {
    const c = start + step * Math.sin(i / 9) + step * 0.002 * i;
    return [new Date(Date.UTC(2025, 0, 1) + i * 864e5).toISOString().slice(0, 10), c, c * 1.002, c * 0.998, c, 1000];
  });
  const text = (id, list) => { const r = INDICATORS.find((x) => x.id === id).build(list, 'd'); return r.conds[0].text(list.length - 1); };
  assert.match(text('macd', bars(300, 0.8)), /\(-?\d+,\d{2} y -?\d+,\d{2}\)/, 'MACD de una acción de 300: dos decimales');
  assert.match(text('medias', bars(1.07, 0.004)), /\(\d,\d{4} y \d,\d{4}\)/, 'medias del EUR/USD: cuatro decimales');
});

test('put/call: solo se piden a la OCC los índices que tienen opciones allí', async () => {
  const hadWindow = 'window' in globalThis;
  globalThis.window = globalThis.window || {};
  try {
    const { hasOptions } = await import('../public/panel.js');
    const index = (symbol) => hasOptions({ symbol, currency: 'USD', type: 'INDEX' });
    assert.equal(index('^GSPC'), true);
    assert.equal(index('^NDX'), true);
    assert.equal(index('^IBEX'), false);
    assert.equal(index('^GDAXI'), false);
    assert.equal(hasOptions({ symbol: 'AVGO', currency: 'USD', type: 'EQUITY' }), true);
    assert.equal(hasOptions({ symbol: 'SAN.MC', currency: 'EUR', type: 'EQUITY' }), false);
  } finally {
    if (!hadWindow) delete globalThis.window;
  }
});

test('inicio: lo que cambió de color en la última vela, como el NUEVO de la tabla', async () => {
  const data = await load('DEMO'), result = analyze(data);
  const expected = ['d', 'w', 'm'].flatMap((tf) => INDICATORS.filter((x) => result[tf].ind[x.id].streak?.isNew).map((x) => `${tf} ${x.id}`));
  assert.ok(expected.length, 'la demo tiene algún cambio en la última vela');
  assert.deepEqual(news(result).map((x) => `${x.tf} ${x.id}`), expected);
  for (const x of news(result)) assert.equal(x.state, result[x.tf].ind[x.id].state);
});

test('accesos rápidos: el precio del día se pide sin el histórico y se guarda un minuto', async () => {
  const asked = [];
  setTransport(async (path) => { asked.push(path); return fakeYahoo('http://f/v8/finance/chart/ALZA?range=5d&interval=1d').json(); });
  try {
    const a = await quote('ALZA'), b = await quote('ALZA');
    assert.equal(asked.length, 1, 'la segunda vez sale de lo guardado');
    assert.match(asked[0], /symbol=ALZA&interval=1d&recent=1/);
    assert.ok(Number.isFinite(a.change) && a === b);
  } finally {
    setTransport(request);
  }
});

test('líneas de tendencia: unen el último giro con el anterior que lo deja en tendencia, se rompen al cerrar al otro lado y no miran al futuro', () => {
  // Zigzag que sube: un mínimo cada 10 velas, cada uno más alto que el anterior
  const make = (sign, extra = []) => {
    // Desfasado para que cada mínimo caiga en una sola vela
    const closes = [...Array.from({ length: 44 }, (_, i) => 150 + sign * 0.5 * i + 5 * Math.sin((2 * Math.PI * (i + 2.5)) / 10)), ...extra];
    const bars = closes.map((c, i) => [new Date(Date.UTC(2026, 0, 1) + i * 864e5).toISOString().slice(0, 10), c, c + 1, c - 1, c, 1000]);
    return context(bars, '1d', bars.map((b) => b[0]));
  };
  const def = BY_ID.tendencia, params = create('tendencia').params;
  const up = def.calc(make(1), { ...params, length: 3 });
  const lows = up.up.map((v, i) => i).filter((i) => i < 44 && up.up[i] !== null);
  assert.ok(lows.length, 'hay línea alcista');
  const first = lows[0], ctx = make(1);
  assert.ok(Math.abs(up.up[first] - ctx.low[first]) < 1e-9, 'empieza en un mínimo');
  const anchors = ctx.low.map((v, i) => i).filter((i) => i >= first && i < 41 && Math.abs(up.up[i] - ctx.low[i]) < 1e-9);
  assert.equal(anchors.length, 2, 'pasa justo por dos mínimos');
  assert.ok(ctx.low[anchors[1]] > ctx.low[anchors[0]], 'el segundo, más alto');
  assert.ok(up.down.every((v) => v === null), 'con máximos cada vez más altos no hay línea bajista');
  assert.equal(up.upBreak, null, 'sin romper');
  assert.equal(up.up.length, 44 + 5, 'se alarga cinco velas por delante');

  // Dos cierres muy por debajo: se rompe en el primero
  const broken = def.calc(make(1, [120, 118]), { ...params, length: 3 });
  assert.equal(broken.upBreak, 44);

  // Bajista: la mirror
  const down = def.calc(make(-1), { ...params, length: 3 });
  assert.ok(down.down.some((v) => v !== null) && down.up.every((v) => v === null));

  // Un giro solo se sabe con n velas detrás: con las últimas velas cayendo, la línea no usa el mínimo de hoy
  const lastLow = make(1, [130]);
  const now = def.calc(lastLow, { ...params, length: 3 });
  assert.notEqual(Math.abs(now.up[44] - 129) < 1e-9, true, 'el mínimo de la última vela no es un giro todavía');
  assert.ok(def.calc(make(1), { ...params, length: 3, up: false }).up.every((v) => v === null), 'se puede apagar cada una');

  // Bajista con un último rebote: máximos de 200, 150 y 160. La línea une el de 160 con el anterior más alto, el de 200
  const peaks = [[0, 100], [10, 200], [17, 100], [25, 150], [32, 100], [40, 160], [47, 100]];
  const closes = peaks.slice(1).flatMap(([i, v], k) => { const [i0, v0] = peaks[k]; return Array.from({ length: i - i0 }, (_, j) => v0 + ((v - v0) * (j + 1)) / (i - i0)); });
  const bars = [100, ...closes].map((c, i) => [new Date(Date.UTC(2026, 0, 1) + i * 864e5).toISOString().slice(0, 10), c, c + 1, c - 1, c, 1000]);
  const bounce = context(bars, '1d', bars.map((b) => b[0])), late = def.calc(bounce, { ...params, length: 3 });
  assert.ok(Math.abs(late.down[10] - bounce.high[10]) < 1e-9 && Math.abs(late.down[40] - bounce.high[40]) < 1e-9, 'pasa por los máximos de 200 y 160');
  assert.ok(late.down[25] > bounce.high[25], 'y el de 150 queda por debajo');
});

test('catálogo: todas las fichas calculan y tienen nombre', async () => {
  const data = await load('DEMO'), nueva = await load('NUEVA');
  for (const [tf, d] of [['1d', data], ['1M', data], ['1M', nueva]]) {
    const { bars, days } = timeframe(d, tf), ctx = context(bars, tf, days);
    for (const def of LIBRARY) {
      const item = create(def.id), out = def.calc(ctx, item.params);
      assert.ok(labelOf(item, tf) && def.about && def.group, def.id);
      for (const x of def.plots) {
        assert.ok(out[x.key].length >= bars.length, `${def.id} ${x.key}`);
        assert.ok(out[x.key].every((v) => v === null || Number.isFinite(v)), `${def.id} ${x.key} en ${tf}`);
      }
    }
  }
  assert.equal(new Set(LIBRARY.map((x) => x.id)).size, LIBRARY.length);
  for (const list of Object.values(TEMPLATES)) for (const id of list) assert.ok(BY_ID[id], id);
});

test('catálogo: el gráfico y el panel usan las mismas fórmulas', async () => {
  const data = await load('DEMO'), result = analyze(data, { includeOpen: true });
  const values = { rsi: ['rsi', 'mean'], macd: ['macd', 'signal'], medias: ['fast', 'slow'] };
  for (const [id, keys, chartId] of [['rsi', values.rsi, 'rsi'], ['macd', values.macd, 'macd'], ['medias', values.medias, 'medias-hoja']]) for (const [tf, sheet] of [['1d', 'd'], ['1w', 'w'], ['1M', 'm']]) {
    const { bars, days } = timeframe(data, tf), out = BY_ID[chartId].calc(context(bars, tf, days), create(chartId).params);
    keys.forEach((k, i) => assert.deepEqual(out[k], result[sheet].ind[id].chart.lines[i].data, `${id} ${tf}`));
  }
  const { bars, days } = timeframe(data, '1w');
  assert.deepEqual(BY_ID.semaforo.calc(context(bars, '1w', days)).rows, INDICATORS.map((x) => result.w.ind[x.id].states));
});

test('indicadores guardados: se recuperan, y lo que no vale se descarta', () => {
  const list = fromTemplate('Hoja completa');
  list.push(create('sma', list));
  list.push(create('sma', list));
  list.at(-1).params.length = 33;
  const back = sanitize(JSON.parse(JSON.stringify(list)));
  assert.deepEqual(back.map(({ uid, ...x }) => x), list.map(({ uid, ...x }) => x));
  assert.equal(new Set(back.map((x) => x.uid)).size, back.length);
  assert.notEqual(list.at(-1).colors.x, list.at(-2).colors.x, 'cada media estrena color');
  const odd = sanitize([null, { id: 'nada' }, { id: 'constructor' }, { id: 'sma', params: { length: -3, source: 'toString' }, colors: { x: 'red;}' } }]);
  assert.equal(odd.length, 1);
  assert.deepEqual([odd[0].params.length, odd[0].params.source, odd[0].colors.x], [50, 'close', '#2962ff']);
  assert.deepEqual(sanitize('texto'), []);
});
