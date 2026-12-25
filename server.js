// npm start: abre la web en tu ordenador con datos reales. Solo hace falta Node.js, sin instalar nada más.
// npm run red: además se puede abrir desde el móvil u otro equipo de tu wifi (o de tu red de Tailscale).
// Usa el mismo puente que Cloudflare y Vercel (src/worker.js), así que se comporta igual que la web publicada.

import http from 'node:http';
import { exec } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import worker, { attemptAt, merge } from './src/worker.js';

if (typeof fetch !== 'function') {
  console.error('Necesitas Node.js 20 o superior: https://nodejs.org');
  process.exit(1);
}

const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const LAN = args.includes('--red'), OPEN = !args.includes('--no-abrir');
const FIRST = Number(option('--puerto') ?? process.env.PORT ?? 8787);
const ROOT = fileURLToPath(new URL('./public/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
};
const missing = () => new Response('No existe', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });

// Los archivos de la carpeta public/, como hace Cloudflare con ASSETS
const ASSETS = {
  async fetch(request) {
    let path;
    try { path = decodeURIComponent(new URL(request.url).pathname); } catch { return missing(); }
    const file = normalize(join(ROOT, path.endsWith('/') ? path + 'index.html' : path));
    if (!file.startsWith(ROOT)) return missing(); // nada fuera de public/
    try {
      return new Response(await readFile(file), { headers: { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' } });
    } catch {
      return missing();
    }
  },
};

// Con CLAVE puesta, los ajustes sincronizados se guardan en la carpeta .datos, como en Cloudflare:
// de cada dato gana el cambio más reciente, y se frena a quien prueba contraseñas
const DATA = new URL('./.datos/', import.meta.url), FILE = new URL('ajustes.json', DATA);
let queue = Promise.resolve(), attempts = [];
const STORE = {
  async load() {
    try { return JSON.parse(await readFile(FILE, 'utf8')); } catch { return {}; }
  },
  save(changes) {
    const task = queue.catch(() => {}).then(async () => { // de uno en uno, para no pisar un cambio con otro
      const all = merge(await STORE.load(), changes);
      await mkdir(DATA, { recursive: true });
      await writeFile(FILE, JSON.stringify(all));
      return all;
    });
    queue = task;
    return task;
  },
  async attempt(ip, right) {
    const { blocked, log } = attemptAt(attempts, ip, right);
    attempts = log;
    return { blocked };
  },
};

const PASS = ['x-sesion', 'content-type'];

async function handle(req, res) {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 300000) { res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('Demasiados datos.'); }
      chunks.push(chunk);
    }
    const headers = Object.fromEntries(PASS.filter((h) => req.headers[h]).map((h) => [h, req.headers[h]]));
    headers['cf-connecting-ip'] = req.socket.remoteAddress || 'local'; // para el freno de intentos
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks);
    const answer = await worker.fetch(new Request(`http://localhost${req.url}`, { method: req.method, headers, body }), { ASSETS, STORE });
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    if (!answer.body) return res.end();
    Readable.fromWeb(answer.body).on('error', () => res.destroy()).pipe(res);
  } catch {
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Algo ha fallado en la web local.');
  }
}

function addresses() {
  return Object.values(networkInterfaces()).flat().filter((x) => x && !x.internal && (x.family === 'IPv4' || x.family === 4)).map((x) => x.address);
}

function openBrowser(url) {
  const command = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(command, () => { /* si no se puede abrir solo, la dirección ya está escrita en la terminal */ });
}

function start(port, tries = 0) {
  const server = http.createServer(handle);
  server.once('error', (e) => {
    if (e.code === 'EADDRINUSE' && port !== 0 && tries < 20) return start(port + 1, tries + 1); // puerto ocupado: el siguiente
    console.error(`No se ha podido abrir la web: ${e.message}`);
    process.exit(1);
  });
  server.listen(port, LAN ? '0.0.0.0' : '127.0.0.1', () => {
    const url = `http://localhost:${server.address().port}`;
    console.log(`\n  Panel de bolsa abierto en ${url}`);
    if (LAN) for (const ip of addresses()) console.log(`  Desde el móvil u otro equipo de tu red: http://${ip}:${server.address().port}`);
    console.log('  Los datos se piden desde tu conexión. Para cerrarlo, pulsa Ctrl+C.\n');
    if (OPEN) openBrowser(url);
  });
}

start(FIRST);
