// Vista Panel: la tabla de colores y el detalle de cada indicador en sus tres temporalidades

import { CONFIG } from './config.js';
import { prices, putCall } from './data.js';
import { analyze, INDICATORS, putCallState } from './indicators.js';
import { $, esc, favChips, lib, link, num, priceText, remember, signed, store, theme, volumeText } from './ui.js';

const TIMEFRAMES = { d: 'Diario', w: 'Semanal', m: 'Mensual' };
const WORD = { 1: 'Verde', 0: 'Ámbar', '-1': 'Rojo' };
const ICON = { 1: '▲', 0: '■', '-1': '▼' };

const stateClass = (v) => (v == null ? 'sx' : 's' + v);
const stateText = (v) => (v == null ? 'Sin datos' : `${ICON[v]} ${WORD[v]}`);
const candles = (n) => `${n} ${n === 1 ? 'vela' : 'velas'}`;

// '2026-12-14' en diario, semanal y mensual
function barName(day, tf, short) {
  const date = new Date(day + 'T00:00:00Z');
  const text = (options) => date.toLocaleDateString('es-ES', { timeZone: 'UTC', ...options });
  if (tf === 'm') return text({ month: short ? 'short' : 'long', year: 'numeric' });
  const d = text(short ? { day: '2-digit', month: '2-digit' } : { day: '2-digit', month: '2-digit', year: 'numeric' });
  return tf === 'w' ? `${short ? 'sem.' : 'semana del'} ${d}` : d;
}

let openCharts = [];
let includeOpen = store.get('includeOpen', false);
export const hasIndicator = (id) => INDICATORS.some((x) => x.id === id);

export function closePanel() {
  openCharts.forEach((c) => c.remove());
  openCharts = [];
}

// alive() dice si la persona sigue en esta pantalla cuando llegan los datos
export async function openPanel(app, symbol, indicator, alive, fresh = false) {
  closePanel();
  const data = await prices(symbol, { fresh });
  if (!alive()) return;
  remember(data);
  includeOpen = store.get('includeOpen', false); // puede haber cambiado en otro dispositivo de tu cuenta
  const again = (reload) => openPanel(app, symbol, indicator, alive, reload);
  const result = analyze(data, { includeOpen });
  document.title = `${data.symbol} · Tabla`;
  if (hasIndicator(indicator)) showDetail(app, data, result, indicator); else showSummary(app, data, result);
  $('#open').onchange = (e) => { includeOpen = e.target.checked; store.set('includeOpen', includeOpen); again(); };
  $('#refresh').onclick = () => again(true);
}

// view: '' en la tabla o el indicador del detalle, para que las favoritas abran lo mismo en otra acción
function header(data, view = '') {
  const time = data.priceTime ? new Date(data.priceTime * 1000).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const change = data.change == null ? '' : `<span class="${data.change < 0 ? 'neg' : 'pos'} small">${signed(data.change)} %</span>`;
  return `<div class="top">
    <div><h1>${esc(data.name)}</h1><div class="mute">${esc([data.symbol, data.exchange].filter(Boolean).join(' · '))}</div></div>
    <div><div class="price">${priceText(data.price)} ${esc(data.currency)} ${change}</div><div class="mute small">${time}</div></div></div>
    <nav class="views" aria-label="Vistas"><a class="btn" href="${esc(link(data.symbol))}" aria-current="page">Tabla</a><a class="btn" href="${esc(link(data.symbol, 'grafico'))}">Gráfico</a></nav>
    <nav class="ct-favs" aria-label="Favoritas">${favChips(data.symbol, view)}</nav>`;
}

function controls(result, extra = '') {
  const anyOpen = Object.values(result).some((x) => x.open);
  const note = !includeOpen ? 'Ahora: solo velas cerradas.'
    : anyOpen ? 'Los colores pueden cambiar hasta que cierre la vela.' : 'Ahora mismo no hay velas abiertas.';
  return `<div class="bar">${extra}<button id="refresh">↻ Actualizar</button>
    <label class="check"><input type="checkbox" id="open" ${includeOpen ? 'checked' : ''}> Incluir la vela en curso</label>
    <span class="mute small">${note}</span></div>`;
}

/* ---------- Tabla de colores ---------- */

function showSummary(app, data, result) {
  const favs = store.get('favs', []), isFav = favs.some((x) => x.symbol === data.symbol);

  const columns = Object.entries(TIMEFRAMES).map(([tf, name]) => {
    const states = INDICATORS.map((x) => result[tf].ind[x.id].state).filter((v) => v != null);
    const last = result[tf].bars.at(-1);
    return `<div class="col"><b>${name}</b><span>${last ? barName(last[0], tf, true) : ''}</span>
      <span>${states.length ? `${states.filter((v) => v === 1).length} de ${states.length} verdes` : 'sin datos'}</span></div>`;
  }).join('');

  const rows = INDICATORS.map((x) => {
    const cells = Object.entries(TIMEFRAMES).map(([tf, name]) => {
      const r = result[tf].ind[x.id], i = r.states.length - 1;
      const tags = r.conds.filter((c) => c.tag && c.states[i] != null).map((c) => c.tag);
      if (r.streak?.isNew) tags.unshift('NUEVO');
      return `<a class="cell ${stateClass(r.state)}" href="${esc(link(data.symbol, x.id))}" title="${x.name}, ${name.toLowerCase()}">
        <b>${stateText(r.state)}</b><small>${r.state == null ? 'falta histórico' : `hace ${candles(r.streak.bars)}`}</small>
        ${tags.map((t) => `<span class="tag">${t}</span>`).join('')}</a>`;
    }).join('');
    return `<a class="name" href="${esc(link(data.symbol, x.id))}">${x.name}</a>${cells}`;
  }).join('');

  app.innerHTML = `${header(data)}
    ${controls(result, `<button id="fav" aria-pressed="${isFav}">${isFav ? '★ En favoritas' : '☆ Añadir a favoritas'}</button>`)}
    <div class="grid"><span></span>${columns}${rows}
      <span class="name">Put/Call</span>
      <div class="pc sx" id="pc"><input id="pc-value" inputmode="decimal" placeholder="Ej. 0,85" aria-label="Ratio Put/Call">
        <b id="pc-state"></b><small id="pc-note"></small>${barchartLink(data)}</div>
    </div>
    <p class="legend mute small">Cada casilla resume las condiciones de ese indicador. Tócala para verlas una a una.
      NUEVO: cambió de color en la última vela. SQZ: las bandas de Bollinger están estrechas.</p>`;

  $('#fav').onclick = () => {
    const now = store.get('favs', []), has = now.some((x) => x.symbol === data.symbol);
    store.set('favs', has ? now.filter((x) => x.symbol !== data.symbol) : [...now, { symbol: data.symbol, name: data.name }]);
    $('#fav').textContent = has ? '☆ Añadir a favoritas' : '★ En favoritas';
    $('#fav').setAttribute('aria-pressed', !has);
    $('.ct-favs').innerHTML = favChips(data.symbol, '');
  };
  bindPutCall(data);
}

/* ---------- Put/Call ---------- */

const isAmerican = (data) => data.currency === 'USD' && /^[A-Z]+(-[A-Z])?$/.test(data.symbol);
// Índices con opciones en la OCC (la misma lista que OCC_INDEX en src/worker.js). El IBEX o el DAX no tienen
const OCC_INDICES = ['^GSPC', '^SPX', '^NDX', '^RUT', '^VIX', '^DJI'];
export const hasOptions = (data) => CONFIG.putCall.auto && (OCC_INDICES.includes(data.symbol) || (isAmerican(data) && ['EQUITY', 'ETF', 'DEMO'].includes(data.type)));

function barchartLink(data) {
  if (!isAmerican(data) || !['EQUITY', 'ETF'].includes(data.type)) return '';
  const section = data.type === 'ETF' ? 'etfs-funds' : 'stocks';
  return `<a class="small" href="https://www.barchart.com/${section}/quotes/${data.symbol.replace('-', '.')}/put-call-ratios" target="_blank" rel="noopener">Ver en Barchart</a>`;
}

// Sale solo del volumen de la OCC. Si escribes un valor, manda el tuyo; si lo borras, vuelve el automático
function bindPutCall(data) {
  const key = 'putcall:' + data.symbol, { high, low } = CONFIG.putCall, box = $('#pc'), field = $('#pc-value');
  const paint = (value, note) => {
    if (!box.isConnected) return;
    const v = putCallState(value);
    box.className = `pc ${stateClass(v)}`;
    $('#pc-state').textContent = v == null ? '' : stateText(v);
    $('#pc-note').textContent = note;
  };
  const rule = `más de ${high.toLocaleString('es-ES')} verde, menos de ${low.toLocaleString('es-ES')} rojo`;
  const automatic = async () => {
    field.placeholder = 'Ej. 0,85';
    if (!hasOptions(data)) return paint(null, `Escribe el dato: ${rule}`);
    paint(null, 'Leyendo opciones...');
    try {
      const { volume, day } = await putCall(data.symbol);
      if (field.value.trim() || !box.isConnected) return;
      if (volume == null) return paint(null, `El ${barName(day, 'd')} no hubo volumen de calls. Escribe el dato: ${rule}`);
      field.placeholder = num(volume, 2);
      paint(volume, `OCC: calls y puts negociadas el ${barName(day, 'd')}`);
    } catch (e) {
      if (!field.value.trim()) paint(null, `${e.message} Escribe el dato: ${rule}`);
    }
  };
  const saved = store.get(key, null);
  if (saved) {
    field.value = String(saved.value).replace('.', ',');
    paint(saved.value, `anotado por ti el ${barName(saved.day, 'd')}`);
  } else {
    automatic();
  }
  field.oninput = () => {
    const text = field.value.trim().replace(',', '.');
    if (!text) { store.set(key, null); automatic(); return; }
    if (!/^(\d+\.?\d*|\.\d+)$/.test(text)) { paint(null, 'Escribe un número, por ejemplo 0,85'); return; }
    const day = new Date().toLocaleDateString('sv-SE');
    store.set(key, { value: Number(text), day });
    paint(Number(text), `anotado por ti el ${barName(day, 'd')}`);
  };
}

/* ---------- Detalle de un indicador ---------- */

function showDetail(app, data, result, id) {
  const tabs = INDICATORS.map((x) => `<a class="btn" href="${esc(link(data.symbol, x.id))}" ${x.id === id ? 'aria-current="page"' : ''}>${x.name}</a>`).join('');

  const panels = Object.entries(TIMEFRAMES).map(([tf, name]) => {
    const { bars, ind } = result[tf], r = ind[id], i = bars.length - 1;
    const since = r.state == null ? 'No hay histórico suficiente.'
      : r.streak.isNew ? `Nuevo: cambió en la última vela (${barName(bars[i][0], tf)}).`
        : `Desde hace ${candles(r.streak.bars)} (${barName(bars[r.streak.from][0], tf)}).`;
    const lines = r.chart.lines.filter((l) => l.name).map((l) => `<span><i style="background:var(--${l.color})"></i>${l.name}</span>`).join('');
    const conds = r.conds.map((c) => {
      const v = c.states[i] ?? null;
      const text = v != null ? c.text(i) : typeof c.none === 'function' ? c.none(i) : r.state == null ? 'Falta histórico' : c.none || 'Falta histórico';
      return `<li><span class="mark ${stateClass(v)}">${v == null ? '' : ICON[v]}</span><div><b>${c.label}</b><div class="small mute">${text}</div></div></li>`;
    }).join('');
    return `<section class="panel"><div class="panel-top"><h2>${name}</h2><span class="pill ${stateClass(r.state)}">${stateText(r.state)}</span></div>
      <div class="small mute">${since}</div><div class="chart" id="chart-${tf}"></div><div class="lines">${lines}</div><ul class="conds">${conds}</ul></section>`;
  }).join('');

  app.innerHTML = `${header(data, id)}<div class="tab-row"><a class="btn" href="${esc(link(data.symbol))}" aria-label="Volver a la tabla">←<span> Tabla</span></a>
      <nav class="tabs" aria-label="Indicadores">${tabs}</nav></div>
    ${controls(result)}<div class="three">${panels}</div>`;
  document.title = `${data.symbol} · ${INDICATORS.find((x) => x.id === id).name}`;
  const current = $('.tabs [aria-current]');
  current.parentElement.scrollLeft = current.offsetLeft - current.parentElement.offsetLeft - 12;
  for (const tf of Object.keys(TIMEFRAMES)) draw($('#chart-' + tf), result[tf].bars, result[tf].ind[id].chart);
}

function draw(el, bars, spec) {
  if (!lib || !bars.length) return;
  const color = theme(), level = bars.at(-1)[4], cheap = level < 5;
  const chart = lib.createChart(el, {
    autoSize: true,
    hoveredSeriesOnTop: false,
    layout: { background: { color: 'transparent' }, textColor: color('mute'), fontSize: 11, attributionLogo: false },
    grid: { vertLines: { visible: false }, horzLines: { color: color('line') } },
    rightPriceScale: { borderVisible: false, entireTextOnly: true },
    timeScale: { borderVisible: false },
    localization: { locale: 'es-ES', dateFormat: 'dd/MM/yyyy', priceFormatter: spec.volume ? volumeText : spec.decimals == null ? (p) => priceText(p, level) : (p) => num(p, spec.decimals) },
    handleScroll: { mouseWheel: false, vertTouchDrag: false },
    handleScale: { mouseWheel: false },
  });
  openCharts.push(chart);

  const base = {
    priceLineVisible: false, lastValueVisible: false,
    priceFormat: spec.volume ? { type: 'volume' } : { type: 'price', precision: cheap ? 4 : 2, minMove: cheap ? 0.0001 : 0.01 },
  };
  const points = (values, extra) => values.map((value, i) => (value == null ? { time: bars[i][0] } : { time: bars[i][0], value, ...extra?.(value) }));
  const columns = (values, options, extra) => chart.addSeries(lib.HistogramSeries, { ...base, ...options }).setData(points(values, extra));

  if (spec.candles) {
    chart.addSeries(lib.CandlestickSeries, { ...base, upColor: color('up'), downColor: color('down'), wickUpColor: color('up'), wickDownColor: color('down'), borderVisible: false })
      .setData(bars.map(([time, open, high, low, close]) => ({ time, open, high, low, close })));
  }
  if (spec.stack) {
    columns(spec.stack.red.map((v) => (v == null ? null : spec.stack.max)), { color: color('green') });
    columns(spec.stack.red, { color: color('red') });
  }
  if (spec.hist) columns(spec.hist, {}, (v) => ({ color: color(v >= 0 ? 'green' : 'red') }));
  if (spec.volume) columns(spec.volume, { color: color('soft') });

  const series = spec.lines.map((l) => {
    const s = chart.addSeries(lib.LineSeries, { ...base, color: color(l.color), lineWidth: 2, crosshairMarkerVisible: false });
    s.setData(points(l.data));
    return s;
  });
  if (spec.levels) {
    for (const price of spec.levels) series[0].createPriceLine({ price, color: color('soft'), lineWidth: 1, lineStyle: lib.LineStyle.Dashed, axisLabelVisible: true });
    series[0].applyOptions({
      autoscaleInfoProvider: (original) => {
        const r = original()?.priceRange, [min, max] = spec.range;
        return { priceRange: { minValue: Math.min(min, r?.minValue ?? min), maxValue: Math.max(max, r?.maxValue ?? max) } };
      },
    });
  }
  if (spec.marks) lib.createSeriesMarkers(series[0], spec.marks.map((i) => ({ time: bars[i][0], position: 'belowBar', color: color('green'), shape: 'arrowUp' })));
  chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - 90), to: bars.length + 1 });
}
