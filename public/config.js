// Todos los números ajustables del panel están en este archivo.
// d = diario, w = semanal, m = mensual
export const CONFIG = {
  rsi: {
    length: 14,
    ma: 14,
    low: 30, // sobrevendido
    high: 70, // sobrecomprado
    far: 5, // "mucha" separación con su media, en puntos
    minSeparation: 3, // velas entre los dos mínimos
  },
  macd: { fast: 12, slow: 26, signal: 9 },
  bx: { l1: 5, l2: 20, l3: 15 },
  ma: { d: [50, 200], w: [10, 40], m: [3, 10] },
  bb: { length: 20, mult: 2, squeeze: 0.2 }, // squeeze: ancho en el 20 % más bajo de su histórico
  mcdx: { base: 50, period: 50, sensitivity: 1.5, max: 20, ema: 10, flat: 0.05 },
  volume: { ema: 10 },
  putCall: { high: 1, low: 0.7, auto: true }, // auto: false para escribirlo siempre a mano

  // "Mucha" separación (MACD y medias): por encima de 2 de cada 3 valores de su histórico
  far: 2 / 3,
  history: { d: 252, w: 104, m: 60 }, // velas que forman ese histórico
  minHistory: 30, // con menos velas no se compara
};
