// Cálculos básicos. Trabajan con listas de números en las que solo las primeras
// posiciones pueden ser null (velas sin histórico suficiente).

export const firstIndex = (x) => { let i = 0; while (i < x.length && x[i] == null) i++; return i; };
export const zip = (a, b, f) => a.map((v, i) => (v == null || b[i] == null ? null : f(v, b[i], i)));
export const map = (x, f) => x.map((v, i) => (v == null ? null : f(v, i)));
export const shift = (x, n) => x.map((_, i) => x[i - n] ?? null); // valor de hace n velas
export const slope = (x) => zip(x, shift(x, 1), (a, b) => a - b);

// Recorre ventanas completas de n velas
function rolling(x, n, f) {
  const out = Array(x.length).fill(null), s = firstIndex(x);
  for (let i = s + n - 1; i < x.length; i++) out[i] = f(i - n + 1, i);
  return out;
}

export function sum(x, n) {
  const out = Array(x.length).fill(null), s = firstIndex(x);
  let total = 0;
  for (let i = s; i < x.length; i++) {
    total += x[i];
    if (i - s >= n) total -= x[i - n];
    if (i - s >= n - 1) out[i] = total;
  }
  return out;
}
export const sma = (x, n) => map(sum(x, n), (v) => v / n);

// Media exponencial que arranca con la media simple de las n primeras velas
function smooth(x, n, k) {
  const out = Array(x.length).fill(null), s = firstIndex(x);
  let total = 0, prev = null;
  for (let i = s; i < x.length; i++) {
    if (i - s < n) {
      total += x[i];
      if (i - s === n - 1) prev = out[i] = total / n;
    } else {
      prev = out[i] = x[i] * k + prev * (1 - k);
    }
  }
  return out;
}
export const ema = (x, n) => smooth(x, n, 2 / (n + 1));
export const rma = (x, n) => smooth(x, n, 1 / n); // la que usan RSI, ATR y ADX (Wilder)

export function wma(x, n) {
  const weight = (n * (n + 1)) / 2;
  return rolling(x, n, (a, b) => { let t = 0; for (let j = a; j <= b; j++) t += x[j] * (j - a + 1); return t / weight; });
}
export const hma = (x, n) =>
  wma(zip(wma(x, Math.max(1, Math.floor(n / 2))), wma(x, n), (a, b) => 2 * a - b), Math.max(1, Math.floor(Math.sqrt(n))));
export const vwma = (x, volume, n) => zip(sum(zip(x, volume, (a, v) => a * v), n), sum(volume, n), (a, v) => (v ? a / v : null));

export const highest = (x, n) => rolling(x, n, (a, b) => { let m = -Infinity; for (let j = a; j <= b; j++) if (x[j] > m) m = x[j]; return m; });
export const lowest = (x, n) => rolling(x, n, (a, b) => { let m = Infinity; for (let j = a; j <= b; j++) if (x[j] < m) m = x[j]; return m; });

export function stdev(x, n) {
  const m = sma(x, n);
  return rolling(x, n, (a, b) => { let t = 0; for (let j = a; j <= b; j++) t += (x[j] - m[b]) ** 2; return Math.sqrt(t / n); });
}

// Final de la recta de regresión de las últimas n velas
export function linreg(x, n) {
  const mx = (n - 1) / 2, den = (n * (n * n - 1)) / 12;
  return rolling(x, n, (a, b) => {
    let my = 0, cov = 0;
    for (let j = a; j <= b; j++) my += x[j] / n;
    for (let j = a; j <= b; j++) cov += (j - a - mx) * (x[j] - my);
    return my + (den ? cov / den : 0) * (n - 1 - mx);
  });
}

export function rsi(x, n) {
  const d = slope(x);
  return zip(rma(map(d, (v) => Math.max(v, 0)), n), rma(map(d, (v) => Math.max(-v, 0)), n),
    (up, down) => (down === 0 ? (up === 0 ? 50 : 100) : 100 - 100 / (1 + up / down)));
}

// Rango verdadero. En la primera vela, máximo menos mínimo
export const trueRange = (h, l, c) =>
  h.map((v, i) => (i === 0 ? v - l[i] : Math.max(v - l[i], Math.abs(v - c[i - 1]), Math.abs(l[i] - c[i - 1]))));
export const atr = (h, l, c, n) => rma(trueRange(h, l, c), n);

// Posición de x dentro del rango de las últimas n velas, de 0 a 100
export const stoch = (x, h, l, n) => {
  const hi = highest(h, n), lo = lowest(l, n);
  return x.map((v, i) => (v == null || hi[i] == null || lo[i] == null ? null : hi[i] === lo[i] ? 50 : (100 * (v - lo[i])) / (hi[i] - lo[i])));
};

// Qué parte de las n velas anteriores tenía un valor menor (de 0 a 1)
export function rank(x, n, min = 30) {
  return x.map((v, i) => {
    if (v == null) return null;
    let less = 0, total = 0;
    for (let j = Math.max(0, i - n); j < i; j++) {
      if (x[j] == null) continue;
      total++;
      if (x[j] < v) less++;
    }
    return total >= min ? less / total : null;
  });
}
