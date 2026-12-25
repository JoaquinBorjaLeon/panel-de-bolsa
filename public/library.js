// Catálogo de indicadores del gráfico.
//
// Para añadir uno propio, copia una ficha de la lista y cambia:
//   params  lo que se puede ajustar desde la web
//   plots   lo que se dibuja: line (línea), hist (columnas) o points (puntos)
//   calc    recibe las velas y los parámetros, y devuelve una lista de valores por cada plot
// Con overlay: true se dibuja sobre el precio. Sin él, en su propio panel.

import { CONFIG as C } from './config.js';
import { higherLow, INDICATORS, overall } from './indicators.js';
import {
  atr, ema, highest, hma, linreg, lowest, map, rank, rma, rsi, shift, slope, sma, stdev, stoch, sum, trueRange, vwma, wma, zip,
} from './math.js';

/* ---------- Piezas para las fichas ---------- */

const BLUE = '#2962ff', ORANGE = '#f57c00', TEAL = '#089981', RED = '#f23645', PURPLE = '#9c5fd6', GOLD = '#d9a300', PINK = '#e0407b', CYAN = '#00a0c6', GRAY = '#8a93a0';
export const PALETTE = [BLUE, ORANGE, TEAL, PURPLE, PINK, GOLD, CYAN, RED];
export const INK = 'ink'; // color del texto: cambia con el tema claro u oscuro

const int = (name, value, min = 1, max = 500) => ({ name, type: 'number', value, min, max, step: 1 });
const dec = (name, value, step = 0.1, min = step, max = 50) => ({ name, type: 'number', value, min, max, step });
const pick = (name, value, options) => ({ name, type: 'select', value, options });
const flag = (name, value) => ({ name, type: 'check', value });
const source = (value = 'close') => pick('Precio usado', value, {
  close: 'Cierre', open: 'Apertura', high: 'Máximo', low: 'Mínimo', hl2: '(Máx. + mín.) / 2', hlc3: '(Máx. + mín. + cierre) / 3', ohlc4: 'Media de los cuatro',
});

const line = (key, name, color, extra) => ({ key, name, type: 'line', color, ...extra });
const points = (key, name, color, extra) => ({ key, name, type: 'points', color, ...extra });
const hist = (key, name, tone, extra) => ({ key, name, type: 'hist', color: '#26a69a', down: '#ef5350', tone, ...extra }); // como las velas

// Tonos de las columnas: fuerte si el movimiento sigue, suave si afloja
const fourTones = (x, i) => (x[i] >= 0 ? (x[i] >= (x[i - 1] ?? 0) ? 'up' : 'upSoft') : x[i] <= (x[i - 1] ?? 0) ? 'down' : 'downSoft');
const byStep = (x, i) => (x[i] >= (x[i - 1] ?? x[i]) ? 'up' : 'down');
const byCandle = (x, i, ctx) => (ctx.close[i] >= ctx.open[i] ? 'up' : 'down');

const sheetKey = (tf) => (tf === '1w' ? 'w' : tf === '1M' ? 'm' : 'd'); // las reglas de la hoja para cada temporalidad
const isIntraday = (tf) => !['1d', '1w', '1M'].includes(tf);
const middle = (ctx, n) => zip(highest(ctx.high, n), lowest(ctx.low, n), (a, b) => (a + b) / 2);

export function context(bars, tf, days) {
  const [open, high, low, close, volume] = [1, 2, 3, 4, 5].map((k) => bars.map((b) => b[k]));
  return {
    bars, tf, days, open, high, low, close, volume,
    hl2: high.map((h, i) => (h + low[i]) / 2),
    hlc3: high.map((h, i) => (h + low[i] + close[i]) / 3),
    ohlc4: high.map((h, i) => (open[i] + h + low[i] + close[i]) / 4),
  };
}

// Giros: velas cuyo mínimo (o máximo) es el extremo de las n de cada lado. Solo se sabe n velas después,
// así que la última vela nunca es un giro. En un suelo plano cuenta la primera de las iguales
function pivots(x, n, lower) {
  const out = [], beyond = (a, b) => (lower ? a < b : a > b);
  for (let i = n; i < x.length - n; i++) {
    let ok = true;
    for (let j = i - n; j <= i + n && ok; j++) if (j !== i && (beyond(x[j], x[i]) || (j < i && x[j] === x[i]))) ok = false;
    if (ok) out.push(i);
  }
  return out;
}

// Recta del último giro al anterior que lo deja en tendencia: el último mínimo más bajo que él (alcista) o el
// último máximo más alto (bajista). Así un rebote pequeño no la borra. Se alarga unas velas por delante.
// broke: la primera vela que cierra al otro lado después del último giro
function trendLine(x, turns, rising, close, ahead) {
  const line = Array(x.length + ahead).fill(null), b = turns.at(-1);
  const a = b === undefined ? undefined : turns.findLast((k) => (rising ? x[k] < x[b] : x[k] > x[b]));
  if (a === undefined) return { line, broke: null };
  const step = (x[b] - x[a]) / (b - a);
  for (let i = a; i < line.length; i++) line[i] = x[a] + step * (i - a);
  let broke = null;
  for (let i = b + 1; i < close.length && broke === null; i++) if (rising ? close[i] < line[i] : close[i] > line[i]) broke = i;
  return { line, broke };
}

const ANCHORS = { auto: 'Automático', day: 'Día', week: 'Semana', month: 'Mes', year: 'Año' };
function anchorKey(day, anchor) {
  if (anchor === 'day') return day;
  if (anchor === 'month') return day.slice(0, 7);
  if (anchor === 'year') return day.slice(0, 4);
  return Math.floor((Date.parse(day) / 864e5 + 3) / 7); // semana de lunes a domingo
}

/* ---------- Fichas ---------- */

export const LIBRARY = [
  /* Tu hoja */
  {
    id: 'semaforo', name: 'Semáforo de la hoja', group: 'Tu hoja', about: 'Una fila de color por indicador. Se ve en qué vela dio cada uno el ok',
    rows: INDICATORS.map((x) => x.name), height: 176, params: {}, plots: [],
    calc: ({ bars, tf }) => ({
      rows: INDICATORS.map(({ build }) => { const r = build(bars, sheetKey(tf)); return bars.map((_, i) => overall(r.conds, i)); }),
    }),
  },
  {
    id: 'medias-hoja', name: 'Medias de la hoja', group: 'Tu hoja', overlay: true, about: '50 y 200 en diario, 10 y 40 en semanal, 3 y 10 en mensual',
    label: (p, tf) => `Medias ${C.ma[sheetKey(tf)].join(' y ')}`, params: {},
    plots: [line('fast', 'Rápida', BLUE), line('slow', 'Lenta', ORANGE)],
    calc: ({ close, tf }) => { const [a, b] = C.ma[sheetKey(tf)]; return { fast: sma(close, a), slow: sma(close, b) }; },
  },
  {
    id: 'rsi', name: 'RSI', group: 'Tu hoja', about: 'Fuerza del precio de 0 a 100, con su media y sus mínimos crecientes', also: 'indice fuerza relativa relative strength',
    params: {
      length: int('Periodo', C.rsi.length), ma: int('Media del RSI', C.rsi.ma), low: int('Sobrevendido', C.rsi.low, 0, 100), high: int('Sobrecomprado', C.rsi.high, 0, 100),
      marks: flag('Marcar mínimos crecientes', true), source: source(),
    },
    plots: [line('rsi', 'RSI', PURPLE), line('mean', 'Media', GOLD)],
    levels: (p) => [p.low, p.high], range: (p) => [p.low - 10, p.high + 10], format: 1,
    calc: (ctx, p) => {
      const x = rsi(ctx[p.source], p.length), { states } = higherLow(x, C.rsi.minSeparation);
      // La flecha va en la vela que confirma el mínimo, que es cuando se sabe
      return { rsi: x, mean: sma(x, p.ma), marks: p.marks ? states.flatMap((v, i) => (v && !states[i - 1] ? [i] : [])) : [] };
    },
  },
  {
    id: 'macd', name: 'MACD', group: 'Tu hoja', about: 'Distancia entre dos medias y su señal', also: 'convergencia divergencia',
    params: { fast: int('Rápida', C.macd.fast), slow: int('Lenta', C.macd.slow), signal: int('Señal', C.macd.signal), source: source() },
    plots: [hist('gap', 'Separación', fourTones), line('macd', 'Rápida', BLUE), line('signal', 'Lenta', ORANGE)], levels: () => [0], format: 'price',
    calc: (ctx, p) => {
      const macd = zip(ema(ctx[p.source], p.fast), ema(ctx[p.source], p.slow), (a, b) => a - b), signal = ema(macd, p.signal);
      return { macd, signal, gap: zip(macd, signal, (a, b) => a - b) };
    },
  },
  {
    id: 'bx', name: 'BX-Trender', group: 'Tu hoja', about: 'RSI de la distancia entre dos medias, centrado en 0', also: 'b-xtrender bx tender puppytherapy',
    params: { l1: int('Media rápida', C.bx.l1), l2: int('Media lenta', C.bx.l2), l3: int('RSI', C.bx.l3) },
    plots: [hist('x', 'Oscilador', fourTones)], levels: () => [0], format: 1,
    calc: ({ close }, p) => ({ x: map(rsi(zip(ema(close, p.l1), ema(close, p.l2), (a, b) => a - b), p.l3), (v) => v - 50) }),
  },
  {
    id: 'bollinger', name: 'Bandas de Bollinger', group: 'Tu hoja', overlay: true, about: 'Media y dos bandas según la volatilidad', also: 'bb',
    params: { length: int('Periodo', C.bb.length), mult: dec('Desviaciones', C.bb.mult), source: source() },
    plots: [line('top', 'Superior', CYAN), line('mid', 'Media', ORANGE), line('bottom', 'Inferior', CYAN)], fills: [{ a: 'top', b: 'bottom', color: CYAN }],
    calc: (ctx, p) => {
      const mid = sma(ctx[p.source], p.length), dev = stdev(ctx[p.source], p.length);
      return { mid, top: zip(mid, dev, (m, d) => m + p.mult * d), bottom: zip(mid, dev, (m, d) => m - p.mult * d) };
    },
  },
  {
    id: 'ancho-bollinger', name: 'Ancho de Bollinger (squeeze)', group: 'Tu hoja', about: 'Ancho de las bandas. En ámbar cuando están estrechas para su histórico', also: 'bbw bandwidth estrechamiento',
    params: { length: int('Periodo', C.bb.length), mult: dec('Desviaciones', C.bb.mult), limit: int('Estrechas por debajo del %', C.bb.squeeze * 100, 1, 99) },
    plots: [line('width', 'Ancho %', BLUE, { colorAt: (out, i) => (out.tight[i] ? GOLD : null) })], format: 1,
    calc: ({ close, tf }, p) => {
      const mid = sma(close, p.length), width = zip(mid, stdev(close, p.length), (m, d) => (200 * p.mult * d) / m);
      return { width, tight: map(rank(width, C.history[sheetKey(tf)], C.minHistory), (v) => v <= p.limit / 100) };
    },
  },
  {
    id: 'mcdx', name: 'MCDX', group: 'Tu hoja', about: 'Columnas roja, amarilla y verde, con la media de la zona roja', also: 'smart money banker institucional',
    params: {
      base: int('Base roja', C.mcdx.base, 0, 100), period: int('RSI roja', C.mcdx.period), sensitivity: dec('Sensibilidad roja', C.mcdx.sensitivity),
      ema: int('Media de la roja', C.mcdx.ema), hot: flag('Mostrar zona amarilla', true),
    },
    plots: [hist('green', 'Verde', null, { color: '#2e9e5b' }), hist('hot', 'Amarilla', null, { color: '#e6c229' }), hist('red', 'Roja', null, { color: '#d93636' }), line('mean', 'Media', INK)],
    range: () => [0, C.mcdx.max], format: 1,
    calc: ({ close }, p) => {
      const zone = (n, base, k) => map(rsi(close, n), (v) => Math.min(C.mcdx.max, Math.max(0, k * (v - base))));
      const red = zone(p.period, p.base, p.sensitivity);
      return { red, green: map(red, () => C.mcdx.max), hot: p.hot ? zone(40, 30, 0.7) : close.map(() => null), mean: ema(red, p.ema) };
    },
  },
  {
    id: 'volumen', name: 'Volumen', group: 'Tu hoja', about: 'Volumen de cada vela con su media', also: 'volume',
    params: { length: int('Media', C.volume.ema), type: pick('Tipo de media', 'ema', { ema: 'Exponencial', sma: 'Simple' }) },
    plots: [hist('v', 'Volumen', byCandle), line('mean', 'Media', BLUE)], format: 'volume',
    calc: ({ volume }, p) => ({ v: volume, mean: (p.type === 'sma' ? sma : ema)(volume, p.length) }),
  },

  /* Medias */
  ...[['sma', 'Media simple (SMA)', 50, sma, 'sma'], ['ema', 'Media exponencial (EMA)', 20, ema, 'ema'], ['wma', 'Media ponderada (WMA)', 20, wma, 'wma'], ['hma', 'Media de Hull (HMA)', 55, hma, 'hull']]
    .map(([id, name, length, f, also]) => ({
      id, name, group: 'Medias', overlay: true, cycle: true, about: 'Puedes poner tantas como quieras, cada una con su periodo', also: `${also} moving average media movil`,
      label: (p) => `${id.toUpperCase()} ${p.length}`,
      params: { length: int('Periodo', length), source: source() }, plots: [line('x', 'Media', BLUE)], calc: (ctx, p) => ({ x: f(ctx[p.source], p.length) }),
    })),
  {
    id: 'vwma', name: 'Media por volumen (VWMA)', group: 'Medias', overlay: true, cycle: true, about: 'Media que da más peso a las velas con más volumen', also: 'moving average',
    label: (p) => `VWMA ${p.length}`, params: { length: int('Periodo', 20), source: source() }, plots: [line('x', 'Media', PURPLE)], calc: (ctx, p) => ({ x: vwma(ctx[p.source], ctx.volume, p.length) }),
  },
  {
    id: 'cinta', name: 'Cinta de medias (MA Ribbon)', group: 'Medias', overlay: true, about: 'Cuatro medias a la vez', also: 'moving average ribbon',
    label: (p) => `Cinta ${p.a} ${p.b} ${p.c} ${p.d}`,
    params: { type: pick('Tipo', 'ema', { ema: 'Exponencial', sma: 'Simple', wma: 'Ponderada' }), a: int('Media 1', 20), b: int('Media 2', 50), c: int('Media 3', 100), d: int('Media 4', 200), source: source() },
    plots: [line('a', 'Media 1', GOLD), line('b', 'Media 2', ORANGE), line('c', 'Media 3', PINK), line('d', 'Media 4', PURPLE)],
    calc: (ctx, p) => { const f = { ema, sma, wma }[p.type]; return Object.fromEntries(['a', 'b', 'c', 'd'].map((k) => [k, f(ctx[p.source], p[k])])); },
  },
  {
    id: 'vwap', name: 'VWAP', group: 'Medias', overlay: true, about: 'Precio medio pagado desde el inicio del día, la semana, el mes o el año', also: 'volume weighted average price',
    params: { anchor: pick('Empieza cada', 'auto', ANCHORS) }, plots: [line('x', 'VWAP', PINK)],
    label: (p, tf) => `VWAP ${(p.anchor === 'auto' ? (isIntraday(tf) ? 'día' : 'año') : ANCHORS[p.anchor].toLowerCase())}`,
    calc: ({ hlc3, volume, days, tf }, p) => {
      const anchor = p.anchor === 'auto' ? (isIntraday(tf) ? 'day' : 'year') : p.anchor;
      let key = null, money = 0, total = 0;
      return { x: hlc3.map((v, i) => {
        const k = anchorKey(days[i], anchor);
        if (k !== key) { key = k; money = 0; total = 0; }
        money += v * volume[i]; total += volume[i];
        return total ? money / total : null;
      }) };
    },
  },

  /* Bandas y canales */
  {
    id: 'keltner', name: 'Canales de Keltner', group: 'Bandas y canales', overlay: true, about: 'Media con bandas según el rango medio (ATR)',
    params: { length: int('Media', 20), mult: dec('Multiplicador', 2), atr: int('ATR', 10), source: source() },
    plots: [line('top', 'Superior', BLUE), line('mid', 'Media', BLUE), line('bottom', 'Inferior', BLUE)], fills: [{ a: 'top', b: 'bottom', color: BLUE }],
    calc: (ctx, p) => {
      const mid = ema(ctx[p.source], p.length), r = atr(ctx.high, ctx.low, ctx.close, p.atr);
      return { mid, top: zip(mid, r, (m, d) => m + p.mult * d), bottom: zip(mid, r, (m, d) => m - p.mult * d) };
    },
  },
  {
    id: 'donchian', name: 'Canal de Donchian', group: 'Bandas y canales', overlay: true, about: 'Máximo y mínimo de las últimas velas', also: 'maximos minimos 52 semanas',
    params: { length: int('Periodo', 20) }, plots: [line('top', 'Máximo', BLUE), line('mid', 'Centro', ORANGE), line('bottom', 'Mínimo', BLUE)], fills: [{ a: 'top', b: 'bottom', color: BLUE }],
    calc: (ctx, p) => ({ top: highest(ctx.high, p.length), bottom: lowest(ctx.low, p.length), mid: middle(ctx, p.length) }),
  },
  {
    id: 'ichimoku', name: 'Nube de Ichimoku', group: 'Bandas y canales', overlay: true, about: 'Tendencia, soportes y resistencias en una nube',
    params: { a: int('Conversión', 9), b: int('Base', 26), c: int('Nube lenta', 52), shift: int('Desplazamiento', 26, 1, 100) },
    plots: [line('conversion', 'Conversión', BLUE), line('base', 'Base', RED), line('lag', 'Retrasada', TEAL), line('spanA', 'Nube A', '#4caf7d'), line('spanB', 'Nube B', '#e07a7a')],
    fills: [{ a: 'spanA', b: 'spanB', color: TEAL, down: RED }],
    calc: (ctx, p) => {
      const conversion = middle(ctx, p.a), base = middle(ctx, p.b), ahead = p.shift - 1;
      const move = (x) => [...Array(ahead).fill(null), ...x]; // la nube se dibuja por delante de la última vela
      return {
        conversion, base, spanA: move(zip(conversion, base, (x, y) => (x + y) / 2)), spanB: move(middle(ctx, p.c)),
        lag: ctx.close.map((_, i) => ctx.close[i + ahead] ?? null),
      };
    },
  },

  /* Tendencia */
  {
    id: 'tendencia', name: 'Líneas de tendencia automáticas', group: 'Tendencia', overlay: true,
    about: 'Une el último mínimo con el anterior más bajo, y el último máximo con el anterior más alto. Se vuelve gris cuando el precio cierra al otro lado',
    also: 'trendline linea directriz soporte resistencia giros pivotes',
    label: (p) => `Tendencia ${p.length}`,
    params: { length: int('Velas a cada lado de un giro', 10, 2, 50), up: flag('Alcista, uniendo mínimos', true), down: flag('Bajista, uniendo máximos', true) },
    plots: [
      line('up', 'Alcista', TEAL, { width: 2, colorAt: (out, i) => (out.upBreak != null && i >= out.upBreak ? GRAY : null) }),
      line('down', 'Bajista', RED, { width: 2, colorAt: (out, i) => (out.downBreak != null && i >= out.downBreak ? GRAY : null) }),
    ],
    calc: ({ high, low, close }, p) => {
      const ahead = 5, rise = trendLine(low, pivots(low, p.length, true), true, close, ahead), fall = trendLine(high, pivots(high, p.length, false), false, close, ahead);
      const off = close.map(() => null).concat(Array(ahead).fill(null));
      return { up: p.up ? rise.line : off, down: p.down ? fall.line : off, upBreak: p.up ? rise.broke : null, downBreak: p.down ? fall.broke : null };
    },
  },
  {
    id: 'supertrend', name: 'Supertrend', group: 'Tendencia', overlay: true, about: 'Línea que cambia de lado cuando gira la tendencia',
    params: { length: int('ATR', 10), mult: dec('Multiplicador', 3) }, plots: [line('up', 'Alcista', TEAL, { width: 2 }), line('down', 'Bajista', RED, { width: 2 })],
    calc: ({ hl2, high, low, close }, p) => {
      const r = atr(high, low, close, p.length), up = close.map(() => null), down = close.map(() => null);
      let top = null, bottom = null, rising = false;
      close.forEach((c, i) => {
        if (r[i] == null) return;
        const t = hl2[i] + p.mult * r[i], b = hl2[i] - p.mult * r[i], first = top == null, prev = close[i - 1];
        const newBottom = first || b > bottom || prev < bottom ? b : bottom, newTop = first || t < top || prev > top ? t : top;
        rising = first ? false : rising ? c >= newBottom : c > newTop;
        top = newTop; bottom = newBottom;
        if (rising) up[i] = bottom; else down[i] = top;
      });
      return { up, down };
    },
  },
  {
    id: 'sar', name: 'SAR parabólico', group: 'Tendencia', overlay: true, about: 'Puntos que siguen al precio y avisan del giro', also: 'parabolic stop and reverse',
    params: { start: dec('Inicio', 0.02, 0.01, 0.01, 1), step: dec('Incremento', 0.02, 0.01, 0.01, 1), max: dec('Máximo', 0.2, 0.01, 0.01, 1) }, plots: [points('x', 'SAR', BLUE)],
    calc: ({ high, low, close }, p) => {
      const x = close.map(() => null);
      let sar, best, speed, long;
      for (let i = 1; i < close.length; i++) {
        let fresh = false;
        if (i === 1) { long = close[1] > close[0]; best = long ? high[1] : low[1]; sar = long ? low[0] : high[0]; speed = p.start; fresh = true; }
        sar += speed * (best - sar);
        if (long ? sar > low[i] : sar < high[i]) { sar = long ? Math.max(high[i], best) : Math.min(low[i], best); long = !long; best = long ? high[i] : low[i]; speed = p.start; fresh = true; }
        if (!fresh && (long ? high[i] > best : low[i] < best)) { best = long ? high[i] : low[i]; speed = Math.min(speed + p.step, p.max); }
        const a = i - 1, b = Math.max(0, i - 2);
        sar = long ? Math.min(sar, low[a], low[b]) : Math.max(sar, high[a], high[b]);
        x[i] = sar;
      }
      return { x };
    },
  },
  {
    id: 'adx', name: 'ADX y DMI', group: 'Tendencia', about: 'Fuerza de la tendencia, suba o baje', also: 'directional movement',
    params: { length: int('DI', 14), smooth: int('ADX', 14), level: int('Nivel', 25, 1, 99) }, plots: [line('adx', 'ADX', PINK, { width: 2 }), line('plus', 'DI+', TEAL), line('minus', 'DI-', RED)],
    levels: (p) => [p.level], format: 1,
    calc: ({ high, low, close }, p) => {
      const up = slope(high), down = map(slope(low), (v) => -v), tr = map(trueRange(high, low, close), (v, i) => (i ? v : null)), r = rma(tr, p.length);
      const di = (a, b) => zip(rma(zip(a, b, (x, y) => (x > y && x > 0 ? x : 0)), p.length), r, (m, t) => (t ? (100 * m) / t : 0));
      const plus = di(up, down), minus = di(down, up);
      return { plus, minus, adx: rma(zip(plus, minus, (a, b) => (100 * Math.abs(a - b)) / (a + b || 1)), p.smooth) };
    },
  },
  {
    id: 'aroon', name: 'Aroon', group: 'Tendencia', about: 'Cuánto hace del último máximo y del último mínimo',
    params: { length: int('Periodo', 14) }, plots: [line('up', 'Alcista', TEAL), line('down', 'Bajista', RED)], levels: () => [30, 70], range: () => [0, 100], format: 0,
    calc: ({ high, low }, p) => {
      const ago = (x, better) => x.map((_, i) => {
        if (i < p.length) return null;
        let at = i - p.length;
        for (let j = at + 1; j <= i; j++) if (better(x[j], x[at])) at = j;
        return (100 * (p.length - (i - at))) / p.length;
      });
      return { up: ago(high, (a, b) => a >= b), down: ago(low, (a, b) => a <= b) };
    },
  },
  {
    id: 'distancia', name: 'Distancia a una media', group: 'Tendencia', about: 'Porcentaje que separa el precio de su media', also: 'separacion divergencia precio',
    params: { length: int('Periodo', 50), type: pick('Tipo', 'sma', { sma: 'Simple', ema: 'Exponencial' }) }, plots: [hist('x', 'Distancia %', fourTones)], levels: () => [0], format: 1,
    calc: ({ close }, p) => ({ x: zip(close, (p.type === 'ema' ? ema : sma)(close, p.length), (c, m) => 100 * (c / m - 1)) }),
  },
  {
    id: 'niveles', name: 'Máximo y mínimo anteriores', group: 'Tendencia', overlay: true, about: 'Máximo y mínimo del día, semana, mes o año anterior', also: 'soporte resistencia previous day high low pdh pdl',
    params: { anchor: pick('Periodo', 'auto', ANCHORS) }, plots: [line('top', 'Máximo', TEAL, { step: true }), line('bottom', 'Mínimo', RED, { step: true })],
    calc: ({ high, low, days, tf }, p) => {
      const anchor = p.anchor === 'auto' ? (isIntraday(tf) ? 'day' : tf === '1d' ? 'month' : 'year') : p.anchor;
      let key = null, now = null, before = null;
      const rows = high.map((h, i) => {
        const k = anchorKey(days[i], anchor);
        if (k !== key) { before = now; now = { top: h, bottom: low[i] }; key = k; }
        now.top = Math.max(now.top, h); now.bottom = Math.min(now.bottom, low[i]);
        return before;
      });
      return { top: rows.map((r) => r?.top ?? null), bottom: rows.map((r) => r?.bottom ?? null) };
    },
  },

  /* Osciladores */
  {
    id: 'estocastico', name: 'Estocástico', group: 'Osciladores', about: 'Dónde cierra el precio dentro de su rango reciente', also: 'stochastic',
    params: { k: int('%K', 14), smooth: int('Suavizado', 1), d: int('%D', 3) }, plots: [line('k', '%K', BLUE), line('d', '%D', ORANGE)], levels: () => [20, 80], range: () => [0, 100], format: 1,
    calc: ({ high, low, close }, p) => { const k = sma(stoch(close, high, low, p.k), p.smooth); return { k, d: sma(k, p.d) }; },
  },
  {
    id: 'estocastico-rsi', name: 'RSI estocástico', group: 'Osciladores', about: 'El estocástico aplicado al RSI: más rápido y más nervioso', also: 'stoch rsi stochastic',
    params: { rsi: int('RSI', 14), k: int('Estocástico', 14), smooth: int('%K', 3), d: int('%D', 3) }, plots: [line('k', '%K', BLUE), line('d', '%D', ORANGE)], levels: () => [20, 80], range: () => [0, 100], format: 1,
    calc: ({ close }, p) => { const x = rsi(close, p.rsi), k = sma(stoch(x, x, x, p.k), p.smooth); return { k, d: sma(k, p.d) }; },
  },
  {
    id: 'squeeze', name: 'Squeeze Momentum', group: 'Osciladores', about: 'Impulso, y puntos ámbar cuando Bollinger queda dentro de Keltner', also: 'lazybear ttm',
    // El script de LazyBear usa 1,5 también para Bollinger, aunque su ajuste diga 2
    params: { length: int('Periodo', 20), bb: dec('Desviaciones de Bollinger', 1.5), kc: dec('Multiplicador de Keltner', 1.5) },
    plots: [hist('x', 'Impulso', fourTones), points('dots', 'Squeeze', GRAY, { colorAt: (out, i) => (out.on[i] ? GOLD : null), quiet: true })], format: 'price',
    calc: (ctx, p) => {
      const { high, low, close } = ctx, n = p.length, mid = sma(close, n), dev = stdev(close, n), range = sma(trueRange(high, low, close), n);
      const center = zip(middle(ctx, n), mid, (a, b) => (a + b) / 2);
      return { x: linreg(zip(close, center, (c, m) => c - m), n), dots: map(mid, () => 0), on: zip(dev, range, (d, r) => p.bb * d < p.kc * r) };
    },
  },
  {
    id: 'cci', name: 'CCI', group: 'Osciladores', about: 'Cuánto se aleja el precio de su media habitual', also: 'commodity channel index',
    params: { length: int('Periodo', 20), source: source('hlc3') }, plots: [line('x', 'CCI', BLUE)], levels: () => [-100, 100], format: 1,
    calc: (ctx, p) => {
      const x = ctx[p.source], m = sma(x, p.length);
      return { x: map(m, (v, i) => { let t = 0; for (let j = i - p.length + 1; j <= i; j++) t += Math.abs(x[j] - v); return t ? (x[i] - v) / ((0.015 * t) / p.length) : 0; }) };
    },
  },
  {
    id: 'williams', name: 'Williams %R', group: 'Osciladores', about: 'Como el estocástico, de -100 a 0', also: 'percent range',
    params: { length: int('Periodo', 14) }, plots: [line('x', '%R', PURPLE)], levels: () => [-80, -20], range: () => [-100, 0], format: 1,
    calc: ({ high, low, close }, p) => ({ x: map(stoch(close, high, low, p.length), (v) => v - 100) }),
  },
  {
    id: 'roc', name: 'Variación (ROC)', group: 'Osciladores', about: 'Porcentaje que ha subido o bajado en las últimas velas', also: 'rate of change momentum',
    params: { length: int('Velas', 9), source: source() }, plots: [line('x', 'ROC %', BLUE)], levels: () => [0], format: 2,
    calc: (ctx, p) => ({ x: zip(ctx[p.source], shift(ctx[p.source], p.length), (a, b) => 100 * (a / b - 1)) }),
  },
  {
    id: 'ao', name: 'Awesome Oscillator', group: 'Osciladores', about: 'Distancia entre una media corta y otra larga del punto medio', also: 'oscilador asombroso bill williams',
    params: { fast: int('Rápida', 5), slow: int('Lenta', 34) }, plots: [hist('x', 'AO', byStep)], levels: () => [0], format: 'price',
    calc: ({ hl2 }, p) => ({ x: zip(sma(hl2, p.fast), sma(hl2, p.slow), (a, b) => a - b) }),
  },

  /* Volumen */
  {
    id: 'rvol', name: 'Volumen relativo', group: 'Volumen', about: 'Veces que el volumen supera a su media. 2 es el doble de lo normal', also: 'rvol relative volume',
    params: { length: int('Media', 20) }, plots: [hist('x', 'Veces', byCandle)], levels: () => [1], format: 2,
    calc: ({ volume }, p) => ({ x: zip(volume, sma(volume, p.length), (v, m) => (m ? v / m : 0)) }),
  },
  {
    id: 'obv', name: 'OBV', group: 'Volumen', about: 'Suma el volumen de las velas que suben y resta el de las que bajan', also: 'on balance volume',
    params: { length: int('Media', 14) }, plots: [line('x', 'OBV', BLUE), line('mean', 'Media', GOLD)], format: 'volume',
    calc: ({ close, volume }, p) => { let t = 0; const x = close.map((c, i) => (t += i ? Math.sign(c - close[i - 1]) * volume[i] : 0)); return { x, mean: sma(x, p.length) }; },
  },
  {
    id: 'mfi', name: 'MFI', group: 'Volumen', about: 'Un RSI que tiene en cuenta el volumen', also: 'money flow index flujo dinero',
    params: { length: int('Periodo', 14) }, plots: [line('x', 'MFI', PURPLE)], levels: () => [20, 80], range: () => [10, 90], format: 1,
    calc: ({ hlc3, volume }, p) => {
      const d = slope(hlc3), flow = (s) => sum(map(d, (v, i) => (v * s > 0 ? hlc3[i] * volume[i] : 0)), p.length);
      return { x: zip(flow(1), flow(-1), (up, down) => (down === 0 ? (up === 0 ? 50 : 100) : 100 - 100 / (1 + up / down))) };
    },
  },
  {
    id: 'cmf', name: 'Flujo de dinero de Chaikin', group: 'Volumen', about: 'Positivo si se cierra cerca de máximos con volumen', also: 'cmf chaikin money flow',
    params: { length: int('Periodo', 20) }, plots: [line('x', 'CMF', TEAL)], levels: () => [0], format: 2,
    calc: ({ high, low, close, volume }, p) => {
      const flow = close.map((c, i) => (high[i] === low[i] ? 0 : ((2 * c - low[i] - high[i]) / (high[i] - low[i])) * volume[i]));
      return { x: zip(sum(flow, p.length), sum(volume, p.length), (a, v) => (v ? a / v : 0)) };
    },
  },

  /* Volatilidad */
  {
    id: 'atr', name: 'ATR', group: 'Volatilidad', about: 'Cuánto se mueve de media cada vela', also: 'average true range rango medio',
    params: { length: int('Periodo', 14) }, plots: [line('x', 'ATR', RED)], format: 'price', calc: ({ high, low, close }, p) => ({ x: atr(high, low, close, p.length) }),
  },
  {
    id: 'bollinger-b', name: 'Bollinger %B', group: 'Volatilidad', about: 'Posición del precio dentro de las bandas: 1 arriba, 0 abajo', also: 'percent b',
    params: { length: int('Periodo', 20), mult: dec('Desviaciones', 2) }, plots: [line('x', '%B', TEAL)], levels: () => [0, 0.5, 1], format: 2,
    calc: ({ close }, p) => { const m = sma(close, p.length), d = stdev(close, p.length); return { x: map(m, (v, i) => (d[i] ? (close[i] - (v - p.mult * d[i])) / (2 * p.mult * d[i]) : 0.5)) }; },
  },
  {
    id: 'choppiness', name: 'Choppiness', group: 'Volatilidad', about: 'Alto cuando el precio va de lado, bajo cuando hay tendencia', also: 'indice lateralidad',
    params: { length: int('Periodo', 14, 2) }, plots: [line('x', 'CHOP', BLUE)], levels: () => [38.2, 61.8], range: () => [30, 70], format: 1,
    calc: ({ high, low, close }, p) => {
      const t = sum(trueRange(high, low, close), p.length), h = highest(high, p.length), l = lowest(low, p.length);
      return { x: map(t, (v, i) => (h[i] === l[i] ? 100 : (100 * Math.log10(v / (h[i] - l[i]))) / Math.log10(p.length))) };
    },
  },
];

export const BY_ID = Object.fromEntries(LIBRARY.map((x) => [x.id, x]));

/* ---------- Indicadores puestos en el gráfico ---------- */

const uid = () => Math.random().toString(36).slice(2, 9);

export const defaults = (def) => Object.fromEntries(Object.entries(def.params).map(([k, x]) => [k, x.value]));

// Colores de fábrica de una ficha. Las columnas tienen dos: al alza y a la baja
export function defaultColors(def) {
  const out = {};
  for (const x of def.plots) {
    out[x.key] = x.color;
    if (x.type === 'hist' && x.tone) out[x.key + ':down'] = x.down;
  }
  return out;
}

export function create(id, current = []) {
  const def = BY_ID[id], item = { uid: uid(), id, params: defaults(def), colors: defaultColors(def), hidden: false };
  if (def.cycle) { // cada media nueva estrena color, distinto de los que ya hay sobre el precio
    const used = current.filter((x) => BY_ID[x.id]?.overlay).flatMap((x) => Object.values(x.colors));
    item.colors[def.plots[0].key] = PALETTE.find((c) => !used.includes(c)) || PALETTE[current.length % PALETTE.length];
  }
  return item;
}

// Otra media del mismo tipo: con el primer periodo habitual que aún no esté puesto, y con su propio color
const PERIODS = [50, 20, 100, 200, 10, 9, 21, 5, 30, 150];
export function another(id, current = []) {
  const item = create(id, current), used = current.filter((x) => x.id === id).map((x) => x.params.length);
  const length = [item.params.length, ...PERIODS].find((n) => !used.includes(n));
  if (length) item.params.length = length;
  return item;
}

// Dos copias exactas (mismo indicador, ajustes y aspecto) dibujan lo mismo: se queda la primera.
// Va después de sanitize, que deja los ajustes siempre en el mismo orden
export function dedupe(list) {
  const seen = new Set();
  return list.filter((x) => {
    const key = JSON.stringify([x.id, x.params, x.colors, x.width ?? null]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Lo guardado puede venir de una versión anterior o de otro dispositivo: se queda solo lo que sirve
export function sanitize(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((x) => typeof x?.id === 'string' && Object.hasOwn(BY_ID, x.id)).map((x) => {
    const def = BY_ID[x.id], params = defaults(def), colors = defaultColors(def);
    for (const [k, spec] of Object.entries(def.params)) if (isValid(spec, x.params?.[k])) params[k] = x.params[k];
    for (const k of Object.keys(colors)) if (/^#[0-9a-f]{6}$/i.test(x.colors?.[k] || '')) colors[k] = x.colors[k];
    const height = Number.isFinite(x.height) ? Math.min(800, Math.max(60, x.height)) : undefined;
    return { uid: uid(), id: x.id, params, colors, hidden: !!x.hidden, ...(height ? { height } : {}), ...([1, 2, 3, 4].includes(x.width) ? { width: x.width } : {}) };
  });
}

export function isValid(spec, v) {
  if (spec.type === 'check') return typeof v === 'boolean';
  if (spec.type === 'select') return Object.hasOwn(spec.options, v);
  return Number.isFinite(v) && v >= spec.min && v <= spec.max && (spec.step !== 1 || Number.isInteger(v));
}

export function labelOf(item, tf) {
  const def = BY_ID[item.id];
  if (def.label) return def.label(item.params, tf);
  const numbers = Object.entries(def.params).filter(([k, x]) => x.type === 'number' && !['low', 'high', 'level', 'limit', 'base', 'sensitivity'].includes(k)).map(([k]) => String(item.params[k]).replace('.', ','));
  return [def.name, ...numbers].join(' ');
}

// Conjuntos listos para usar
export const TEMPLATES = {
  'Básico': ['medias-hoja', 'semaforo', 'volumen', 'rsi'],
  'Hoja completa': ['medias-hoja', 'bollinger', 'semaforo', 'rsi', 'macd', 'bx', 'mcdx', 'ancho-bollinger', 'volumen'],
  'Solo precio': [],
};
export const fromTemplate = (name) => TEMPLATES[name].reduce((list, id) => [...list, create(id, list)], []);
