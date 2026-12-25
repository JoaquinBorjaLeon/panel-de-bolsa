import { CONFIG as C } from './config.js';
import { ema, rank as rankOf, rsi, slope, sma, stdev, zip } from './math.js';

// Estados de cada condición y de cada casilla. null = sin dato.
export const GREEN = 1, AMBER = 0, RED = -1;

const closes = (bars) => bars.map((b) => b[4]);
const rank = (x, n) => rankOf(x, n, C.minHistory);

/* ---------- Velas ---------- */

const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const monday = (day) => { const t = Date.parse(day); return iso(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY); };
const periodOf = (day, tf) => (tf === 'd' ? day : tf === 'w' ? monday(day) : day.slice(0, 7) + '-01');

export function aggregate(bars, tf) {
  if (tf === 'd') return bars;
  const out = [];
  for (const [day, open, high, low, close, volume] of bars) {
    const key = periodOf(day, tf), last = out.at(-1);
    if (last?.[0] !== key) { out.push([key, open, high, low, close, volume]); continue; }
    last[2] = Math.max(last[2], high);
    last[3] = Math.min(last[3], low);
    last[4] = close;
    last[5] += volume;
  }
  return out;
}

// ¿La última vela sigue abierta?
export function lastIsOpen(data, tf, now = Date.now() / 1000) {
  const last = data.bars.at(-1)?.[0];
  if (!last) return false;
  const localDay = (sec) => iso((sec + data.gmtoffset) * 1000);
  const today = localDay(now);
  const sessionClosed = localDay(data.sessionEnd) === last && now >= data.sessionEnd;
  const dayOpen = last === today && !sessionClosed;
  if (tf === 'd' || dayOpen) return dayOpen;
  if (periodOf(today, tf) !== periodOf(last, tf)) return false;
  // Sesión cerrada: la vela sigue abierta si queda algún día laborable en la semana o el mes
  for (let t = Math.max(Date.parse(last) + DAY, Date.parse(today)); periodOf(iso(t), tf) === periodOf(last, tf); t += DAY) {
    if (new Date(t).getUTCDay() % 6 !== 0) return true;
  }
  return false;
}

/* ---------- Textos ---------- */

const num = (v, d) => v.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
// Decimales del precio del valor, como en el resto de la web: cuatro por debajo de 5 y dos si no
const priceIn = (bars) => { const d = Math.abs(bars.at(-1)?.[4] ?? 0) < 5 ? 4 : 2; return (v) => num(v, d); };
const percent = (v) => num(v * 100, 1) + ' %';
const shortDate = (day) => `${day.slice(8)}/${day.slice(5, 7)}/${day.slice(2, 4)}`;
const bySign = (v) => (v > 0 ? GREEN : v < 0 ? RED : AMBER);

/* ---------- Indicadores ----------
   Cada uno devuelve sus condiciones y lo que hay que dibujar.
   Condición: { id, label, states, text(i) }
     detect: solo cuenta para el color cuando se da (si no, se ignora)
     info:   solo avisa, nunca cuenta para el color */

// Los dos últimos mínimos del RSI, si el nuevo es más alto y están bastante separados.
// Un mínimo se confirma una vela después, y deja de valer si el RSI baja de él.
export function higherLow(x, separation) {
  const states = Array(x.length).fill(null), pairs = Array(x.length).fill(null), lows = [];
  let current = null;
  for (let i = 2; i < x.length; i++) {
    if (x[i - 2] == null) continue;
    const p = i - 1;
    if (x[p] < x[p - 1] && x[p] <= x[i]) {
      const previous = lows.findLast((k) => p - k >= separation);
      current = previous != null && x[p] > x[previous] ? [previous, p] : null;
      lows.push(p);
    }
    if (current && x[i] < x[current[1]]) current = null;
    if (current) { states[i] = GREEN; pairs[i] = current; }
  }
  return { states, pairs };
}

function buildRSI(bars) {
  const p = C.rsi, r = rsi(closes(bars), p.length), m = sma(r, p.ma);
  const gap = zip(r, m, (a, b) => a - b), low = higherLow(r, p.minSeparation);
  const isFar = (i) => Math.abs(gap[i]) >= p.far;
  return {
    conds: [
      {
        id: 'zona', label: `Zona ${p.low}-${p.high}`,
        states: r.map((v) => (v == null ? null : v <= p.low ? GREEN : v >= p.high ? RED : AMBER)),
        text: (i) => `RSI ${num(r[i], 1)}, ${r[i] <= p.low ? 'sobrevendido' : r[i] >= p.high ? 'sobrecomprado' : 'zona media'}`,
      },
      {
        id: 'media', label: 'RSI frente a su media',
        states: gap.map((v) => (v == null ? null : bySign(v))),
        text: (i) => `${gap[i] > 0 ? 'Por encima' : 'Por debajo'} (media ${num(m[i], 1)})`,
      },
      {
        id: 'separacion', label: 'Separación con su media',
        states: gap.map((v, i) => (v == null ? null : isFar(i) ? bySign(v) : AMBER)),
        text: (i) => `${isFar(i) ? 'Mucha' : 'Poca'}: ${num(Math.abs(gap[i]), 1)} puntos`,
      },
      {
        id: 'minimo', label: 'Mínimo creciente del RSI', detect: true, states: low.states, none: 'No detectado',
        text: (i) => low.pairs[i].map((k) => `${num(r[k], 1)} (${shortDate(bars[k][0])})`).join(' y después '),
      },
    ],
    chart: {
      lines: [{ name: 'RSI', data: r, color: 'main' }, { name: `Media ${p.ma}`, data: m, color: 'alt' }],
      levels: [p.low, p.high], range: [p.low - 10, p.high + 10], decimals: 0, marks: low.pairs.at(-1),
    },
  };
}

function buildMACD(bars, tf) {
  const c = closes(bars), p = C.macd;
  const price = priceIn(bars);
  const line = zip(ema(c, p.fast), ema(c, p.slow), (a, b) => a - b), signal = ema(line, p.signal);
  const gap = zip(line, signal, (a, b) => a - b);
  const pos = rank(gap.map((v, i) => (v == null ? null : Math.abs(v) / c[i])), C.history[tf]);
  return {
    conds: [
      {
        id: 'posicion', label: 'Rápida frente a lenta',
        states: gap.map((v) => (v == null ? null : bySign(v))),
        text: (i) => `Rápida por ${gap[i] > 0 ? 'encima' : 'debajo'} (${price(line[i])} y ${price(signal[i])})`,
      },
      {
        id: 'separacion', label: 'Separación entre ambas', detect: true,
        states: gap.map((v, i) => (pos[i] == null ? null : pos[i] >= C.far ? bySign(v) : AMBER)),
        text: (i) => `${pos[i] >= C.far ? 'Mucha' : 'Poca'}: supera al ${num(pos[i] * 100, 0)} % de su histórico`,
      },
    ],
    chart: { hist: gap, lines: [{ name: 'Rápida (MACD)', data: line, color: 'main' }, { name: 'Lenta (señal)', data: signal, color: 'alt' }] },
  };
}

function buildBX(bars) {
  const c = closes(bars), p = C.bx;
  const x = rsi(zip(ema(c, p.l1), ema(c, p.l2), (a, b) => a - b), p.l3).map((v) => (v == null ? null : v - 50));
  const s = slope(x);
  return {
    conds: [
      {
        id: 'valor', label: 'Valor del oscilador',
        states: x.map((v) => (v == null ? null : bySign(v))),
        text: (i) => `${x[i] > 0 ? 'Positivo' : 'Negativo'} (${num(x[i], 1)})`,
      },
      {
        id: 'giro', label: 'Giro hacia 0', detect: true, none: 'Sin giro',
        states: x.map((v, i) => (s[i] == null ? null : v < 0 && s[i] > 0 ? GREEN : v > 0 && s[i] < 0 ? RED : null)),
        text: (i) => (x[i] < 0 ? 'Negativo, pero subiendo hacia 0' : 'Positivo, pero bajando hacia 0'),
      },
    ],
    chart: { hist: x, lines: [], decimals: 0 },
  };
}

function buildMA(bars, tf) {
  const c = closes(bars), [nFast, nSlow] = C.ma[tf], fast = sma(c, nFast), slow = sma(c, nSlow);
  const price = priceIn(bars);
  const gap = zip(c, fast, (a, b) => a / b - 1);
  const pos = rank(gap.map((v) => (v == null ? null : Math.abs(v))), C.history[tf]);
  return {
    conds: [
      {
        id: 'posicion', label: `Media ${nFast} frente a media ${nSlow}`,
        states: zip(fast, slow, (a, b) => bySign(a - b)),
        text: (i) => `Rápida por ${fast[i] > slow[i] ? 'encima' : 'debajo'} (${price(fast[i])} y ${price(slow[i])})`,
      },
      {
        id: 'separacion', label: 'Separación del precio', detect: true,
        states: gap.map((v, i) => {
          if (pos[i] == null || slow[i] == null) return null;
          if (pos[i] < C.far) return AMBER;
          if (v > 0 && fast[i] > slow[i]) return GREEN;
          return v < 0 && fast[i] < slow[i] ? RED : AMBER;
        }),
        text: (i) => `${pos[i] >= C.far ? 'Mucha' : 'Poca'}: ${percent(Math.abs(gap[i]))} por ${gap[i] >= 0 ? 'encima' : 'debajo'} de la media ${nFast}`,
      },
    ],
    chart: { candles: true, lines: [{ name: `Media ${nFast}`, data: fast, color: 'main' }, { name: `Media ${nSlow}`, data: slow, color: 'alt' }] },
  };
}

function buildBB(bars, tf) {
  const c = closes(bars), p = C.bb, mid = sma(c, p.length), dev = stdev(c, p.length);
  const price = priceIn(bars);
  const top = zip(mid, dev, (m, d) => m + p.mult * d), bottom = zip(mid, dev, (m, d) => m - p.mult * d);
  const width = mid.map((m, i) => (m == null ? null : (top[i] - bottom[i]) / m)), pos = rank(width, C.history[tf]);
  return {
    conds: [
      {
        id: 'media', label: 'Precio frente a la media de las bandas',
        states: zip(c, mid, (a, b) => bySign(a - b)),
        text: (i) => `Por ${c[i] > mid[i] ? 'encima' : 'debajo'} (media ${price(mid[i])})`,
      },
      {
        id: 'squeeze', label: 'Bandas estrechas (squeeze)', info: true, tag: 'SQZ',
        states: pos.map((v) => (v != null && v <= p.squeeze ? AMBER : null)),
        text: (i) => `Sí: solo el ${num(pos[i] * 100, 0)} % de su histórico fue más estrecho`,
        none: (i) => (pos[i] == null ? 'Falta histórico' : `No: el ${num(pos[i] * 100, 0)} % de su histórico fue más estrecho`),
      },
    ],
    chart: {
      candles: true,
      lines: [{ name: 'Bandas', data: top, color: 'soft' }, { data: bottom, color: 'soft' }, { name: `Media ${p.length}`, data: mid, color: 'main' }],
    },
  };
}

function buildMCDX(bars) {
  const p = C.mcdx;
  const red = rsi(closes(bars), p.period).map((v) => (v == null ? null : Math.min(p.max, Math.max(0, p.sensitivity * (v - p.base)))));
  const mean = ema(red, p.ema), s = slope(mean), isFlat = (i) => Math.abs(s[i]) < p.flat;
  return {
    conds: [
      {
        id: 'roja', label: 'Pendiente de la zona roja',
        states: s.map((v, i) => (v == null ? null : isFlat(i) ? AMBER : bySign(v))),
        text: (i) => `${isFlat(i) ? 'Plana' : s[i] > 0 ? 'Sube, y la verde baja' : 'Baja, y la verde sube'} (roja ${num(red[i], 1)} de ${p.max})`,
      },
    ],
    chart: { stack: { red, max: p.max }, lines: [{ name: 'Media de la zona roja', data: mean, color: 'ink' }], decimals: 0 },
  };
}

function buildVolume(bars) {
  const v = bars.map((b) => b[5]), n = C.volume.ema, hasVolume = v.some((x) => x > 0);
  const mean = hasVolume ? ema(v, n) : v.map(() => null), s = slope(mean), trend = slope(ema(closes(bars), n));
  return {
    conds: [
      {
        id: 'volumen', label: 'Volumen y precio',
        states: s.map((x, i) => (x == null || trend[i] == null ? null : x > 0 ? bySign(trend[i]) : AMBER)),
        text: (i) => (s[i] > 0 ? `Volumen subiendo, con el precio ${trend[i] > 0 ? 'al alza' : 'a la baja'}` : 'Volumen bajando'),
      },
    ],
    chart: { volume: v, lines: [{ name: `EMA ${n}`, data: mean, color: 'main' }] },
  };
}

// Para añadir un indicador, escribe su función y ponlo en esta lista
export const INDICATORS = [
  { id: 'rsi', name: 'RSI', build: buildRSI },
  { id: 'macd', name: 'MACD', build: buildMACD },
  { id: 'bx', name: 'BX-Trender', build: buildBX },
  { id: 'medias', name: 'Medias móviles', build: buildMA },
  { id: 'bollinger', name: 'Bollinger', build: buildBB },
  { id: 'mcdx', name: 'MCDX', build: buildMCDX },
  { id: 'volumen', name: 'Volumen', build: buildVolume },
];

// El semáforo de una acción en sus tres temporalidades: el color de cada indicador, en el orden de la tabla
export const lights = (result) => Object.fromEntries(['d', 'w', 'm'].map((tf) => [tf, INDICATORS.map((x) => result[tf].ind[x.id].state)]));

// Lo que cambió de color en la última vela de cada temporalidad: lo mismo que la tabla marca como NUEVO
export const news = (result) => ['d', 'w', 'm'].flatMap((tf) => INDICATORS.filter((x) => result[tf].ind[x.id].streak?.isNew)
  .map((x) => ({ tf, id: x.id, name: x.name, state: result[tf].ind[x.id].state })));

/* ---------- Color de la casilla ---------- */

// Media de las condiciones (verde 1, ámbar 0, rojo -1): desde 0,5 verde, hasta -0,5 rojo, en medio ámbar.
// Si a una condición normal le falta histórico, la casilla queda sin dato.
export function overall(conds, i) {
  let sum = 0, n = 0;
  for (const c of conds) {
    if (c.info) continue;
    const v = c.states[i];
    if (v == null) { if (c.detect) continue; return null; }
    sum += v;
    n++;
  }
  if (!n) return null;
  return sum / n >= 0.5 ? GREEN : sum / n <= -0.5 ? RED : AMBER;
}

// Cuántas velas lleva con el color actual y en cuál empezó
export function streak(states) {
  const i = states.length - 1;
  if (i < 0 || states[i] == null) return null;
  let from = i;
  while (from > 0 && states[from - 1] === states[i]) from--;
  return { bars: i - from + 1, from, isNew: from === i && states[i - 1] != null };
}

export function analyze(data, { includeOpen = false, now } = {}) {
  const out = {};
  for (const tf of ['d', 'w', 'm']) {
    const open = lastIsOpen(data, tf, now), all = aggregate(data.bars, tf);
    const bars = open && !includeOpen ? all.slice(0, -1) : all;
    const ind = {};
    for (const { id, build } of INDICATORS) {
      const r = build(bars, tf);
      r.states = bars.map((_, i) => overall(r.conds, i));
      r.state = r.states.at(-1) ?? null;
      r.streak = streak(r.states);
      ind[id] = r;
    }
    out[tf] = { bars, open, ind };
  }
  return out;
}

// Lectura contraria: muchos puts es verde
export const putCallState = (v) => (v == null ? null : v > C.putCall.high ? GREEN : v < C.putCall.low ? RED : AMBER);
