// Modo local (npm start): arranca server.js de verdad, con una fuente de datos falsa para no depender de internet
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fakeYahoo } from '../dev/fake.js';

async function fakeSource() {
  const server = http.createServer(async (req, res) => {
    const answer = await fakeYahoo('http://fuente' + req.url);
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    res.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

function startLocal(env) {
  const child = spawn(process.execPath, ['server.js', '--puerto', '0', '--no-abrir'], { cwd: new URL('..', import.meta.url), env: { ...process.env, ...env } });
  return new Promise((ready, failed) => {
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      const port = /localhost:(\d+)/.exec(out)?.[1];
      if (port) ready({ child, base: `http://127.0.0.1:${port}`, out });
    });
    child.on('exit', (code) => failed(new Error(`server.js se ha cerrado (${code}): ${out}`)));
  });
}

test('npm start: sirve la web y los datos, y no deja salir de la carpeta public', async () => {
  const source = await fakeSource();
  const local = await startLocal({ YAHOO_URL: source.url, OCC_URL: source.url + '/volume-query', CLAVE: '' });
  try {
    assert.match(local.out, /Panel de bolsa abierto en http:\/\/localhost:\d+/);
    const page = await fetch(local.base + '/');
    assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(await page.text(), /<title>Bolsa<\/title>/);
    for (const file of ['/app.js', '/style.css', '/vendor/lightweight-charts.standalone.production.js', '/icon.svg', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest']) {
      assert.equal((await fetch(local.base + file)).status, 200, file);
    }
    assert.equal((await fetch(local.base + '/app.js')).headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal((await fetch(local.base + '/manifest.webmanifest')).headers.get('content-type'), 'application/manifest+json', 'el iPhone y Android la instalan como app');
    for (const sneaky of ['/%2e%2e/package.json', '/..%2fpackage.json', '/vendor/..%2f..%2fserver.js', '/no-existe.js']) {
      assert.equal((await fetch(local.base + sneaky)).status, 404, sneaky);
    }
    const chart = await fetch(local.base + '/api/chart?symbol=DEMO&interval=1d');
    assert.equal(chart.status, 200);
    assert.ok((await chart.json()).chart.result[0].timestamp.length > 3000);
    assert.equal((await fetch(local.base + '/api/options?symbol=DEMO')).status, 200);
    assert.equal((await fetch(local.base + '/api/chart?symbol=NADA')).status, 404);
    const status = await (await fetch(local.base + '/api/estado')).json();
    assert.equal(status.checks.length, 4);
    assert.equal(status.where, 'tu ordenador');
  } finally {
    local.child.kill();
    source.server.close();
  }
});

test('npm start con CLAVE: se entra, se guarda en la carpeta, sigue al reiniciar y frena intentos', async () => {
  const { rm } = await import('node:fs/promises');
  const folder = new URL('../.datos/', import.meta.url);
  await rm(folder, { recursive: true, force: true });
  const source = await fakeSource(), env = { YAHOO_URL: source.url, CLAVE: 'buena-y-larga' };
  const enter = (base, clave) => fetch(base + '/api/entrar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clave }) });
  const save = (base, pass, body) => fetch(base + '/api/ajustes', { method: 'POST', headers: { 'x-sesion': pass, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let local = await startLocal(env), pass;
  try {
    assert.equal((await fetch(local.base + '/')).status, 200);
    assert.equal((await fetch(local.base + '/api/chart?symbol=DEMO')).status, 401);
    pass = (await (await enter(local.base, 'buena-y-larga')).json()).sesion;
    assert.equal((await fetch(local.base + '/api/chart?symbol=DEMO', { headers: { 'x-sesion': pass } })).status, 200);
    assert.equal((await save(local.base, pass, { cambios: { favs: { v: [{ symbol: 'DEMO', name: 'Demo' }], at: 5 } } })).status, 200);
    await Promise.all([save(local.base, pass, { cambios: { plantillas: { v: { a: [] }, at: 6 } } }), save(local.base, pass, { cambios: { includeOpen: { v: true, at: 7 } } })]);
    for (let i = 0; i < 10; i++) await enter(local.base, 'mala');
    assert.equal((await enter(local.base, 'buena-y-larga')).status, 429, 'tras 10 fallos se frena');
  } finally {
    local.child.kill();
  }
  local = await startLocal(env);
  try {
    const all = await (await fetch(local.base + '/api/ajustes', { headers: { 'x-sesion': pass } })).json();
    assert.deepEqual(Object.keys(all.ajustes).sort(), ['favs', 'includeOpen', 'plantillas'], 'dos guardados a la vez no se pisan y siguen al reiniciar');
    assert.equal(all.ajustes.favs.v[0].symbol, 'DEMO');
  } finally {
    local.child.kill();
    source.server.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('sincronización: un dispositivo con el reloj atrasado no pierde su último cambio', async () => {
  const { rm } = await import('node:fs/promises');
  const folder = new URL('../.datos/', import.meta.url);
  await rm(folder, { recursive: true, force: true });
  const source = await fakeSource(), local = await startLocal({ YAHOO_URL: source.url, CLAVE: 'buena-y-larga' });
  const realFetch = globalThis.fetch, realNow = Date.now, realInterval = globalThis.setInterval;
  try {
    const pass = (await (await realFetch(local.base + '/api/entrar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clave: 'buena-y-larga' }) })).json()).sesion;
    const onServer = async () => (await (await realFetch(local.base + '/api/ajustes', { headers: { 'x-sesion': pass } })).json()).ajustes;
    // Otro dispositivo, con la hora bien puesta, añade una favorita
    const avgo = [{ symbol: 'AVGO', name: 'Broadcom Inc.' }];
    await realFetch(local.base + '/api/ajustes', { method: 'POST', headers: { 'x-sesion': pass, 'content-type': 'application/json' }, body: JSON.stringify({ cambios: { favs: { v: avgo, at: realNow() } } }) });
    // Este dispositivo es un navegador con la sesión abierta y el reloj un minuto atrasado
    const storage = {};
    Object.defineProperties(storage, {
      getItem: { value: (k) => (Object.hasOwn(storage, k) ? storage[k] : null) },
      setItem: { value: (k, v) => { storage[k] = String(v); } },
      removeItem: { value: (k) => { delete storage[k]; } },
    });
    storage.setItem('sesion', pass);
    Object.assign(globalThis, { window: {}, localStorage: storage, document: { visibilityState: 'visible', addEventListener() {} }, addEventListener() {}, setInterval: () => 0 });
    Date.now = () => realNow() - 60000;
    globalThis.fetch = (path, { method, body, headers } = {}) => realFetch(local.base + path, { method, body, headers });
    const { store } = await import('../public/ui.js');
    const sync = await import('../public/sync.js');
    await sync.start(() => {});
    assert.deepEqual(store.get('favs', []), avgo, 'trae la favorita del otro dispositivo');
    store.set('favs', []); // la quita un momento después
    let favs = avgo;
    for (let i = 0; i < 30 && favs.length; i++) {
      await new Promise((done) => setTimeout(done, 200));
      favs = (await onServer()).favs.v;
    }
    assert.deepEqual(favs, [], 'el servidor se queda con el último cambio, aunque venga de un reloj atrasado');
    assert.deepEqual(store.get('favs', null), [], 'y en este dispositivo no vuelve la favorita');
  } finally {
    Date.now = realNow;
    globalThis.fetch = realFetch;
    globalThis.setInterval = realInterval;
    for (const k of ['window', 'localStorage', 'document', 'addEventListener']) delete globalThis[k];
    local.child.kill();
    source.server.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('npm run clave: una contraseña larga y distinta cada vez', async () => {
  const run = () => new Promise((done) => {
    const child = spawn(process.execPath, ['clave.js'], { cwd: new URL('..', import.meta.url) });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('exit', (code) => done({ code, password: /([a-km-np-z2-9]{5}(-[a-km-np-z2-9]{5}){3})/.exec(out)?.[1] }));
  });
  const [a, b] = await Promise.all([run(), run()]);
  assert.equal(a.code, 0);
  assert.ok(a.password && b.password);
  assert.notEqual(a.password, b.password);
});

test('npm start: si el puerto está ocupado, usa el siguiente', async () => {
  const busy = http.createServer(() => {});
  await new Promise((ready) => busy.listen(0, '127.0.0.1', ready));
  const port = busy.address().port;
  const child = spawn(process.execPath, ['server.js', '--puerto', String(port), '--no-abrir'], { cwd: new URL('..', import.meta.url) });
  try {
    const out = await new Promise((ready) => { let text = ''; child.stdout.on('data', (d) => { text += d; if (/localhost:\d+/.test(text)) ready(text); }); });
    assert.notEqual(Number(/localhost:(\d+)/.exec(out)[1]), port);
  } finally {
    child.kill();
    busy.close();
  }
});
