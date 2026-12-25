// npm run demo: la web con datos inventados en http://localhost:8799 (busca ALZA, BAJA, LATERAL o NUEVA)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import worker from '../src/worker.js';
import { fakeYahoo } from './fake.js';

globalThis.fetch = async (url) => fakeYahoo(url);
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', webmanifest: 'application/manifest+json' };
const ASSETS = {
  async fetch(request) {
    const { pathname } = new URL(request.url), file = pathname === '/' ? '/index.html' : pathname;
    try {
      return new Response(await readFile(new URL('../public' + file, import.meta.url)), { headers: { 'content-type': TYPES[file.split('.').pop()] || 'text/plain' } });
    } catch {
      return new Response('No existe', { status: 404 });
    }
  },
};
http.createServer(async (req, res) => {
  const r = await worker.fetch(new Request('http://localhost:8799' + req.url), { ASSETS });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(8799, () => console.log('Demo en http://localhost:8799 (datos inventados: busca ALZA, BAJA, LATERAL o NUEVA)'));
