// Respuestas inventadas con el formato de Yahoo y de la OCC, para probar sin conexión.
// bias: menos de 0,5 tiende a subir y más de 0,5 a bajar. calm: las últimas velas se mueven poco.
export const COMPANIES = {
  DEMO: { name: 'Demo Inventada, S.A.', seed: 7 },
  ALZA: { name: 'Tendencia Alcista, S.A. (inventada)', seed: 1576, bias: 0.4 },
  BAJA: { name: 'Tendencia Bajista, S.A. (inventada)', seed: 1037, bias: 0.53 },
  LATERAL: { name: 'Movimiento Lateral, S.A. (inventada)', seed: 1450, bias: 0.49, calm: 60 },
  NUEVA: { name: 'Salida Reciente, S.A. (inventada)', seed: 11, years: 0.5 },
};
const PUTS = { ALZA: 0.62, BAJA: 1.34, LATERAL: 0.88, DEMO: 1.12 }; // NUEVA no tiene opciones
const STEP = { '1m': 1, '5m': 5, '15m': 15, '1h': 60 }, DAYS = { '1m': 5, '5m': 41, '15m': 41, '1h': 500 };

const randomFrom = (start) => { let seed = start; return () => ((seed = (seed * 16807) % 2147483647) / 2147483647); };

function daily(company, years, end) {
  const random = randomFrom(company.seed), days = [];
  let price = 40, drift = 0;
  for (let t = end - Math.round((company.years || years) * 365) * 864e5; t <= end; t += 864e5) {
    const calm = end - t < (company.calm || 0) * 864e5 ? 0.3 : 1;
    if (new Date(t).getUTCDay() % 6 === 0) continue;
    if (random() < 0.02) drift = (random() - (company.bias || 0.46)) * 0.008;
    const first = price * (1 + (random() - 0.5) * 0.01);
    price = Math.max(2, first * (1 + (drift + (random() - 0.5) * 0.035) * calm));
    days.push([(t + 14.5 * 36e5) / 1000, first, Math.max(first, price) * 1.006, Math.min(first, price) * 0.994, price, Math.round(1e6 * (0.5 + random()))]);
  }
  return days;
}

// Reparte cada día en velas más cortas que respetan su apertura, máximo, mínimo, cierre y volumen
function intraday(day, minutes) {
  const [start, open, high, low, close, volume] = day, n = Math.ceil(390 / minutes), random = randomFrom((start % 2147483646) + 1), path = [open];
  random(); // el primer número depende demasiado de la semilla
  let walk = 0;
  const steps = Array.from({ length: n }, () => (walk += random() - 0.5)), span = Math.max(...steps.map(Math.abs)) || 1;
  steps.forEach((w, i) => {
    const part = (i + 1) / n, bridge = (w - steps[n - 1] * part) / (2 * span);
    path.push(i === n - 1 ? close : Math.min(high, Math.max(low, open + (close - open) * part + bridge * (high - low))));
  });
  const top = path.indexOf(Math.max(...path.slice(1))), bottom = path.indexOf(Math.min(...path.slice(1)));
  const weight = path.slice(1).map((_, i) => 1 + 2 * Math.abs(i / n - 0.5) + random()), total = weight.reduce((a, b) => a + b, 0);
  return path.slice(1).map((c, i) => {
    const o = path[i], room = (high - low) * 0.04 * random();
    return [start + i * minutes * 60, o, i + 1 === top ? high : Math.min(high, Math.max(o, c) + room), i + 1 === bottom ? low : Math.max(low, Math.min(o, c) - room), c, Math.round((volume * weight[i]) / total)];
  });
}

// OCC: el último día con datos es el 18/12/2026. Contesta en texto, como la de verdad
function fakeOcc(params) {
  const symbol = (params.get('symbol') || '').toUpperCase(), text = (body) => new Response(body, { headers: { 'content-type': 'application/octet-stream' } });
  if ((params.get('reportDate') || '') > '20261218') return text('Report date cannot be greater than 12/18/2026\r\n');
  if (!PUTS[symbol]) return text('No record(s) found');
  const rows = [[6000, 'C', 'C', 'CBOE'], [4000, 'M', 'C', 'AMEX'], [Math.round(10000 * PUTS[symbol]), 'C', 'P', 'CBOE']];
  return text(['quantity,underlying,symbol,actype,porc,exchange,actdate', ...rows.map(([n, account, side, market]) => `${n},${symbol},${symbol},${account},${side},${market},12/18/2026,`)].join('\r\n') + '\r\n');
}

export function fakeYahoo(url, { years = 12, end = Date.UTC(2026, 11, 18) } = {}) {
  const { pathname, searchParams } = new URL(url);
  if (pathname.includes('/search')) { // como el de verdad: lo que contiene lo buscado en el símbolo o el nombre
    const plain = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(), q = plain(searchParams.get('q') || '');
    const found = Object.entries(COMPANIES).filter(([symbol, c]) => plain(`${symbol} ${c.name}`).includes(q));
    return Response.json({ quotes: found.map(([symbol, c]) => ({ symbol, longname: c.name, quoteType: 'EQUITY', exchDisp: 'Prueba' })) });
  }
  if (pathname.endsWith('/volume-query')) return fakeOcc(searchParams);
  // «Comprobar las fuentes de datos» pregunta por AVGO: en la demo contesta con los precios de DEMO
  const symbol = decodeURIComponent(pathname.split('/').pop()), company = COMPANIES[symbol] || (symbol === 'AVGO' ? COMPANIES.DEMO : null);
  if (symbol === 'LIMITE') return new Response('Too Many Requests', { status: 429 });
  if (!company) return Response.json({ chart: { result: null, error: { code: 'Not Found' } } }, { status: 404 });

  const interval = searchParams.get('interval') || '1d', all = daily(company, years, end);
  const recent = searchParams.get('range') === '5d', days = interval === '1d' ? all : all.slice(-DAYS[interval]);
  const bars = (recent ? days.slice(-5) : days).flatMap((day) => (interval === '1d' ? [day] : intraday(day, STEP[interval])));
  const last = all.at(-1), sessionEnd = last[0] + 6.5 * 3600, column = (k) => bars.map((b) => b[k]);
  const meta = {
    symbol, longName: company.name, currency: 'USD', fullExchangeName: 'Datos inventados', instrumentType: 'DEMO',
    exchangeTimezoneName: 'America/New_York', gmtoffset: -18000, regularMarketPrice: last[4], regularMarketChangePercent: 100 * (last[4] / all.at(-2)[4] - 1),
    regularMarketTime: sessionEnd, currentTradingPeriod: { regular: { start: last[0], end: sessionEnd } },
  };
  const quote = { open: column(1), high: column(2), low: column(3), close: column(4), volume: column(5) };
  return Response.json({ chart: { error: null, result: [{ meta, timestamp: column(0), indicators: { quote: [quote] } }] } });
}
