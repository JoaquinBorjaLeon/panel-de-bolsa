// Vista Gráfico: velas con todos los indicadores que quieras

import { Band } from './band.js';
import { isOpenNow, prices, refreshPrices, SOURCE_OF, timeframe } from './data.js';
import { another, BY_ID, context, create, dedupe, defaultColors, defaults, fromTemplate, INK, isValid, labelOf, LIBRARY, sanitize, TEMPLATES } from './library.js';
import { isSyncing } from './sync.js';
import { $, clockAxis, closeSheets, esc, favChips, ICONS, lib, link, num, priceText, remember, sheet, signed, store, theme, volumeText } from './ui.js';

const FRAMES = {
  '1m': ['1m', '1 minuto'], '5m': ['5m', '5 minutos'], '15m': ['15m', '15 minutos'], '1h': ['1h', '1 hora'], '4h': ['4h', '4 horas'],
  '1d': ['D', 'Diario'], '1w': ['S', 'Semanal'], '1M': ['M', 'Mensual'],
};
const THREE = ['1d', '1w', '1M'];
const REFRESH = 30000;
const isPhone = () => innerWidth < 700;

/* ---------- Un gráfico ---------- */

class ChartView {
  constructor(host, tf, page) {
    Object.assign(this, { host, tf, page, slots: [], legends: [], done: new WeakMap() });
    host.innerHTML = '<div class="cv-box"><div class="cv-canvas"></div><div class="cv-legends"></div></div>';
    this.box = $('.cv-box', host);
    const css = this.css = theme(), clock = !THREE.includes(tf);
    this.chart = lib.createChart($('.cv-canvas', host), {
      autoSize: true,
      hoveredSeriesOnTop: false, // si no, al señalar unas columnas taparían su media
      layout: { background: { color: css('chart') }, textColor: css('mute'), fontSize: 11, attributionLogo: false, panes: { separatorColor: css('line'), separatorHoverColor: css('hover') } },
      grid: { vertLines: { color: css('grid') }, horzLines: { color: css('grid') } },
      crosshair: { mode: lib.CrosshairMode.Normal },
      rightPriceScale: { borderColor: css('line'), entireTextOnly: true },
      timeScale: { borderColor: css('line'), timeVisible: clock, secondsVisible: false, rightOffset: 4, minBarSpacing: 0.5, ...(clock ? { tickMarkFormatter: clockAxis.tick } : {}) },
      localization: { locale: 'es-ES', dateFormat: 'dd/MM/yyyy', ...(clock ? { timeFormatter: clockAxis.time } : {}) },
      handleScroll: { vertTouchDrag: false }, // en el móvil, deslizar en vertical mueve la página
    });
    this.candles = this.chart.addSeries(lib.CandlestickSeries, {
      upColor: css('up'), downColor: css('down'), wickUpColor: css('up'), wickDownColor: css('down'), borderVisible: false, priceFormat: this.format('price'),
    });
    this.setLog();
    this.chart.subscribeCrosshairMove((p) => this.read(p.logical));
    this.chart.subscribeClick((p) => this.page.place(this, p));
    this.levels = [];

    // La rueda amplía sobre el precio. Sobre los paneles de abajo desplaza la página, si no caben todos
    this.box.addEventListener('wheel', (e) => {
      const price = this.chart.panes()[0].getHeight(), inPanels = e.clientY - this.box.getBoundingClientRect().top > price;
      if (inPanels && !e.ctrlKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && this.box.offsetHeight > innerHeight * 0.95) e.stopPropagation();
    }, { capture: true, passive: true });
    // Al arrastrar la separación entre paneles, se recuerda su altura
    this.box.addEventListener('pointerdown', () => {
      const before = this.heights(), move = () => this.place();
      addEventListener('pointermove', move);
      addEventListener('pointerup', () => {
        removeEventListener('pointermove', move);
        setTimeout(() => {
          const after = this.heights();
          if (after.length === before.length && after.some((h, i) => Math.abs(h - before[i]) > 3)) this.keepHeights(after);
          this.place();
        });
      }, { once: true });
    });
    this.observer = new ResizeObserver(() => this.place());
    this.observer.observe(this.box);
  }

  remove() {
    this.observer.disconnect();
    this.chart.remove();
  }

  /* --- datos --- */

  setData(data, keepView) {
    const { bars, days } = timeframe(data, this.tf), old = this.ctx?.bars;
    if (keepView && old?.length === bars.length && String(old.at(-1)) === String(bars.at(-1))) return; // nada nuevo
    this.cheap = bars.at(-1)[4] < 5;
    this.ctx = context(bars, this.tf, days);
    this.candles.applyOptions({ priceFormat: this.format('price') });
    this.candles.setData(bars.map(([time, open, high, low, close]) => ({ time, open, high, low, close })));
    if (keepView) this.fill(); else { this.build(); this.reset(); }
  }

  reset() {
    const n = this.ctx.bars.length, room = Math.max(30, Math.round(this.box.clientWidth / (isPhone() ? 6 : 7.5)));
    this.candles.priceScale().applyOptions({ autoScale: true });
    this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(-2, n - room), to: n + 4 });
  }

  format(kind) {
    if (kind === 'volume') return { type: 'custom', formatter: volumeText, minMove: 1 };
    if (kind === 'none') return { type: 'custom', formatter: () => '', minMove: 1 };
    if (kind === 'price') return { type: 'custom', formatter: (v) => num(v, this.cheap ? 4 : 2), minMove: this.cheap ? 0.0001 : 0.01 };
    return { type: 'custom', formatter: (v) => num(v, kind), minMove: 10 ** -kind };
  }

  color(value) { return value === INK ? this.css('ink') : value; }

  // Las líneas horizontales que has marcado en esta acción: las mismas en todas las temporalidades
  drawLines(list) {
    for (const line of this.levels) this.candles.removePriceLine(line);
    this.levels = list.map((price) => this.candles.createPriceLine({ price, color: this.css('main'), lineWidth: 1, lineStyle: lib.LineStyle.Dashed, axisLabelVisible: true, title: '' }));
  }

  // La escala logarítmica es solo para el precio: en los indicadores no tiene sentido
  setLog() { this.candles.priceScale().applyOptions({ mode: this.page.state.log ? lib.PriceScaleMode.Logarithmic : lib.PriceScaleMode.Normal }); }
  margins(slot, top, bottom) { slot.series[0].priceScale().applyOptions({ mode: lib.PriceScaleMode.Normal, scaleMargins: { top, bottom } }); }

  /* --- indicadores --- */

  // Pone en el gráfico la lista de indicadores. Lo que no ha cambiado se queda como está:
  // se rehace solo desde el primero distinto, para que añadir uno más sea inmediato
  build() {
    const wanted = this.page.state.items.filter((x) => !x.hidden), sign = (x) => JSON.stringify([x.uid, x.params, x.colors, x.width]);
    let same = 0;
    while (same < wanted.length && this.slots[same]?.sign === sign(wanted[same])) same++;
    for (const slot of this.slots.slice(same).reverse()) for (const s of slot.series) this.chart.removeSeries(s);
    const kept = this.slots.slice(0, same);
    let pane = kept.filter((s) => s.pane).length;
    const added = wanted.slice(same).map((item) => {
      const def = BY_ID[item.id], slot = { item, def, sign: sign(item), pane: def.overlay ? 0 : ++pane, series: [], bands: [] };
      const options = { priceLineVisible: false, lastValueVisible: false, priceFormat: this.format(def.rows ? 'none' : def.overlay ? 'price' : def.format ?? 2) };
      if (def.rows) { // semáforo: cada fila es una serie de columnas apoyada en su escalón
        slot.series = def.rows.map((_, k) => this.chart.addSeries(lib.HistogramSeries, { ...options, base: def.rows.length - 1 - k }, slot.pane));
        slot.series[0].applyOptions({ autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: def.rows.length + 1.2 } }) });
        this.margins(slot, 0, 0);
        return slot;
      }
      slot.series = def.plots.map((plot, k) => {
        const color = this.color(item.colors[plot.key]);
        if (plot.type === 'hist') return this.chart.addSeries(lib.HistogramSeries, { ...options, color }, slot.pane);
        const dots = plot.type === 'points';
        return this.chart.addSeries(lib.LineSeries, {
          ...options, color, lineWidth: item.width || plot.width || 1, lineType: plot.step ? lib.LineType.WithSteps : lib.LineType.Simple, crosshairMarkerRadius: 3,
          lineVisible: !dots, pointMarkersVisible: dots, pointMarkersRadius: 1.6, lastValueVisible: !def.overlay && !dots && def.plots.findIndex((x) => x.type === 'line') === k,
        }, slot.pane);
      });
      const main = slot.series.at(-1), range = def.range?.(item.params);
      for (const price of def.levels?.(item.params) || []) main.createPriceLine({ price, color: this.css('soft'), lineWidth: 1, lineStyle: lib.LineStyle.Dotted, axisLabelVisible: false });
      if (range) {
        main.applyOptions({ autoscaleInfoProvider: (original) => {
          const r = original()?.priceRange;
          return { priceRange: { minValue: Math.min(range[0], r?.minValue ?? range[0]), maxValue: Math.max(range[1], r?.maxValue ?? range[1]) } };
        } });
      }
      for (const f of def.fills || []) {
        const band = new Band(this.color(f.color), f.down);
        slot.series[0].attachPrimitive(band);
        slot.bands.push([band, f]);
      }
      if (item.id === 'rsi') slot.marks = lib.createSeriesMarkers(slot.series[0], []);
      if (slot.pane) this.margins(slot, 0.2, 0.06);
      return slot;
    });
    this.slots = [...kept, ...added];
    this.fill(added);
    this.size();
    this.drawLegends();
  }

  // Calcula los valores y los pasa a las series que ya existen
  fill(slots = this.slots) {
    const n = this.ctx.bars.length;
    for (const slot of slots) {
      const { def, item } = slot, out = slot.out = this.calculate(item, slot.sign);
      const longest = Math.max(n, ...def.plots.map((x) => out[x.key].length)), times = this.ctx.bars.map((b) => b[0]);
      if (longest > n) times.push(...this.future(longest - n));
      const points = (values, paint) => values.slice(0, times.length).map((value, i) => {
        if (value == null) return { time: times[i] };
        const color = paint?.(i);
        return color ? { time: times[i], value, color } : { time: times[i], value };
      });
      if (def.rows) {
        const states = { 1: this.css('go'), 0: this.css('wait'), '-1': this.css('stop') };
        out.rows.forEach((row, k) => {
          const top = def.rows.length - k - 0.12;
          slot.series[k].setData(points(row.map((v) => (v == null ? null : top)), (i) => states[row[i]]));
        });
        continue;
      }
      def.plots.forEach((plot, k) => {
        const values = out[plot.key], up = item.colors[plot.key], down = item.colors[plot.key + ':down'];
        let paint = plot.colorAt && ((i) => plot.colorAt(out, i));
        if (plot.type === 'hist' && plot.tone) {
          const palette = { up, upSoft: up + '70', down, downSoft: down + '70' };
          paint = (i) => palette[plot.tone(values, i, this.ctx)];
        }
        slot.series[k].setData(points(values, paint));
      });
      for (const [band, f] of slot.bands) band.set(out[f.a], out[f.b]);
      slot.marks?.setMarkers((out.marks || []).map((i) => ({ time: times[i], position: 'belowBar', color: this.css('green'), shape: 'arrowUp', size: 0.8 })));
    }
    this.read();
  }

  // Un mismo cálculo no se repite mientras no cambien ni las velas ni los ajustes
  calculate(item, sign) {
    const saved = this.done.get(item);
    if (saved?.sign === sign && saved.ctx === this.ctx) return saved.out;
    const out = BY_ID[item.id].calc(this.ctx, item.params);
    this.done.set(item, { sign, ctx: this.ctx, out });
    return out;
  }

  // Fechas que siguen a la última vela, para lo que se dibuja por delante del precio
  future(count) {
    const { bars } = this.ctx, last = bars.at(-1)[0], out = [];
    if (typeof last === 'number') return bars.map((b) => b[0] + 7 * 86400).filter((t) => t > last).slice(0, count); // las horas de la semana anterior
    const d = new Date(last);
    while (out.length < count) {
      if (this.tf === '1M') d.setUTCMonth(d.getUTCMonth() + 1);
      else if (this.tf === '1w') d.setUTCDate(d.getUTCDate() + 7);
      else do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() % 6 === 0);
      out.push(d.toISOString().slice(0, 10));
    }
    return out;
  }

  /* --- tamaños --- */

  heights() { return this.chart.panes().map((p) => p.getHeight()); }

  // El precio ocupa lo que sobra de pantalla. Si hay muchos paneles, el gráfico crece hacia abajo
  size() {
    const wanted = this.slots.filter((s) => s.pane).map((s) => s.item.height || s.def.height || (isPhone() ? 104 : 124));
    const total = wanted.reduce((a, b) => a + b, 0), top = this.box.getBoundingClientRect().top + scrollY;
    const price = Math.max(isPhone() ? 260 : 320, innerHeight - top - total - 46);
    this.box.style.height = `${price + total + 30}px`;
    [price, ...wanted].forEach((h, i) => this.chart.panes()[i]?.setStretchFactor(h));
    requestAnimationFrame(() => this.place());
  }

  keepHeights(heights) {
    for (const s of this.slots) if (s.pane) s.item.height = Math.round(heights[s.pane]);
    this.page.save();
  }

  /* --- leyendas --- */

  drawLegends() {
    const { folded } = this.page.state, overlays = this.slots.filter((s) => !s.pane), panes = this.slots.filter((s) => s.pane).length;
    const row = (slot) => {
      const { item, def } = slot, name = esc(labelOf(item, this.tf));
      const values = def.plots.filter((x) => !x.quiet).map((x) => `<span data-v="${x.key}"></span>`).join('');
      const move = (slot.pane > 1 ? `<button data-do="up" title="Subir este panel" aria-label="Subir ${name}">${ICONS.up}</button>` : '')
        + (slot.pane && slot.pane < panes ? `<button data-do="down" title="Bajar este panel" aria-label="Bajar ${name}">${ICONS.down}</button>` : '');
      // Los botones van detrás del nombre y los valores al final: los valores cambian al mover el ratón por el gráfico,
      // y si fueran delante, los botones se moverían justo cuando vas a pulsarlos
      return `<div class="lg" data-uid="${item.uid}"><button class="lg-name" data-do="edit" title="Ajustes de ${name}">${name}</button>
        <span class="lg-tools">${move}<button data-do="hide" title="Ocultar" aria-label="Ocultar ${name}">${ICONS.eye}</button><button data-do="edit" title="Ajustes" aria-label="Ajustes de ${name}">${ICONS.settings}</button><button data-do="remove" title="Quitar" aria-label="Quitar ${name}">${ICONS.close}</button></span>${values}</div>`;
    };
    const price = `<div class="lg lg-price"><b>${FRAMES[this.tf][this.page.state.three ? 1 : 0]}</b><span class="ohlc"></span></div>
      ${overlays.length > 1 ? `<button class="lg-fold" data-do="fold" aria-expanded="${!folded}">${folded ? '▸' : '▾'} ${overlays.length} indicadores</button>` : ''}${folded && overlays.length > 1 ? '' : overlays.map(row).join('')}`;
    const paneRows = this.slots.filter((s) => s.pane).map((s) => row(s) + (s.def.rows ? s.def.rows.map((name, k) => `<span class="lg-row" data-row="${k}">${name}</span>`).join('') : ''));
    const host = $('.cv-legends', this.host);
    host.innerHTML = [price, ...paneRows].map((html) => `<div class="cv-legend">${html}</div>`).join('');
    this.legends = [...host.children];
    this.ohlc = $('.ohlc', host);
    this.cells = this.slots.flatMap((slot) => slot.def.plots.map((plot) => ({ slot, plot, el: $(`[data-uid="${slot.item.uid}"] [data-v="${plot.key}"]`, host) })).filter((x) => x.el));
    this.rowCells = this.slots.filter((s) => s.def.rows).flatMap((slot) => [...this.legends[slot.pane].querySelectorAll('[data-row]')].map((el) => ({ el, slot, k: Number(el.dataset.row) })));
    this.read();
  }

  // Coloca cada leyenda en la esquina de su panel
  place() {
    const base = this.box.getBoundingClientRect().top;
    this.chart.panes().forEach((pane, i) => {
      const el = pane.getHTMLElement();
      if (el && this.legends[i]) this.legends[i].style.top = `${Math.round(el.getBoundingClientRect().top - base)}px`;
    });
    for (const { el, slot, k } of this.rowCells || []) {
      const height = this.chart.panes()[slot.pane]?.getHeight() || 0, total = slot.def.rows.length + 1.2;
      el.style.top = `${Math.round((height * (k + 1.2 + 0.56)) / total - 8)}px`;
    }
  }

  // Escribe los valores de la vela que señalas, o los de la última
  read(logical) {
    if (!this.ohlc) return;
    const { bars } = this.ctx, i = Number.isInteger(logical) && logical >= 0 && logical < bars.length ? logical : bars.length - 1;
    const [, open, high, low, close, volume] = bars[i], change = i ? 100 * (close / bars[i - 1][4] - 1) : 0;
    const p = this.format('price').formatter; // los mismos decimales que el eje
    this.ohlc.innerHTML = `<i>A</i>${p(open)} <i>Máx</i>${p(high)} <i>Mín</i>${p(low)} <i>C</i>${p(close)} <em class="${change < 0 ? 'neg' : 'pos'}">${signed(change)} %</em> <span class="vol"><i>Vol</i>${volumeText(volume)}</span>`;
    for (const { slot, plot, el } of this.cells) {
      const v = slot.out?.[plot.key]?.[i], kind = slot.def.overlay ? 'price' : slot.def.format ?? 2;
      el.textContent = v == null ? '' : this.format(kind).formatter(v);
      const down = plot.tone && plot.tone(slot.out[plot.key], i, this.ctx).startsWith('down');
      el.style.color = this.color(plot.colorAt?.(slot.out, i) || slot.item.colors[down ? plot.key + ':down' : plot.key]);
    }
    for (const { el, slot, k } of this.rowCells) el.dataset.state = slot.out?.rows[k][i] ?? 'x';
  }
}

/* ---------- La página ---------- */

let page = null;

class ChartPage {
  constructor(app, symbol, onMissing) {
    const saved = store.get('grafico', {}), items = saved.items ? dedupe(sanitize(saved.items)) : fromTemplate('Básico');
    Object.assign(this, { app, symbol, onMissing, views: [], loadId: 0, placing: false });
    this.state = {
      tf: Object.hasOwn(FRAMES, saved.tf) ? saved.tf : '1d', three: !!saved.three, log: !!saved.log, folded: !!saved.folded, items,
    };
    if (saved.items && items.length < saved.items.length) this.save(); // había copias repetidas de algún indicador
    document.title = `${symbol} · Gráfico`;
    app.innerHTML = `
      <div class="ct-top"><div class="ct-id"><h1>${esc(symbol)}</h1><button class="star" data-do="fav"></button><span class="ct-name mute"></span><b class="ct-price"></b><span class="ct-change"></span></div>
        <nav class="views" aria-label="Vistas"><a class="btn" href="${esc(link(symbol))}">Tabla</a><a class="btn" href="${esc(link(symbol, 'grafico'))}" aria-current="page">Gráfico</a></nav></div>
      <nav class="ct-favs" aria-label="Favoritas"></nav>
      <div class="ct-bar">
        <div class="seg" role="group" aria-label="Temporalidad">${Object.entries(FRAMES).map(([tf, [short, name]]) => `<button data-tf="${tf}" title="${name}" aria-label="${name}">${short}</button>`).join('')}</div>
        <div class="ct-tools"><button data-do="add" class="main">＋ Indicadores</button><button data-do="templates">Plantillas</button>
        <button data-do="line" class="with-icon" title="Marca un precio con una línea horizontal">${ICONS.line}Línea</button>
        <button data-do="three" title="Diario, semanal y mensual a la vez">3 temporalidades</button><button data-do="log" title="Escala logarítmica">Log</button>
        <button data-do="reset" title="Volver a las últimas velas">Ajustar</button><button data-do="max" title="Ampliar o reducir" aria-label="Ampliar o reducir">${ICONS.expand}</button>${isSyncing() ? '' : `<button data-do="move" title="Pasar a otro dispositivo" aria-label="Pasar a otro dispositivo">${ICONS.devices}</button>`}</div>
      </div>
      <div class="ct-hidden"></div><div class="ct-lines"></div><div class="ct-undo" role="status" hidden><span></span><button type="button">Deshacer</button></div><div class="ct-message" role="status"></div><div class="ct-charts"></div>`;
    this.charts = $('.ct-charts', app);
    this.message = $('.ct-message', app);
    app.onclick = (e) => this.click(e);
    this.onResize = () => { clearTimeout(this.resizing); this.resizing = setTimeout(() => this.views.forEach((v) => v.ctx && v.size()), 120); };
    addEventListener('resize', this.onResize);
    this.onKey = (e) => { if (e.key === 'Escape' && this.placing) this.toggleLine(); };
    addEventListener('keydown', this.onKey);
    this.timer = setInterval(() => this.poll(), REFRESH);
    this.paintBar();
    this.paintFavs();
    this.paintLines();
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.undoTimer);
    clearTimeout(this.resizing);
    removeEventListener('resize', this.onResize);
    removeEventListener('keydown', this.onKey);
    this.views.forEach((v) => v.remove());
    this.views = [];
    this.app.onclick = null;
  }

  save() {
    const { items, ...rest } = this.state;
    store.set('grafico', { ...rest, items: items.map(({ uid, ...x }) => x) });
  }

  get source() { return this.state.three ? '1d' : SOURCE_OF[this.state.tf]; }

  async load(fresh) {
    const id = ++this.loadId;
    this.message.textContent = 'Cargando...';
    this.charts.classList.add('busy');
    try {
      const data = await prices(this.symbol, { interval: this.source, fresh });
      if (this.closed || id !== this.loadId) return;
      this.data = data;
      this.loadedAt = Date.now();
      this.message.textContent = '';
      remember(data);
      this.header();
      this.show();
    } catch (e) {
      if (this.closed || id !== this.loadId) return;
      if (e.status === 404 && this.source === '1d' && this.onMissing) { closeChart(); this.onMissing(); return; }
      this.views.forEach((v) => v.remove());
      this.views = [];
      this.charts.innerHTML = '';
      const next = e.status === 404 ? '<button data-do="daily">Ver en diario</button>' : '<button data-do="retry">Reintentar</button>';
      this.message.innerHTML = `<div class="error" role="alert">${esc(e.message)}</div><p>${next}</p>`;
    } finally {
      if (id === this.loadId) this.charts.classList.remove('busy');
    }
  }

  // Con la web a la vista, trae los últimos precios: cada 30 segundos si la bolsa está abierta y cada hora si no
  async poll() {
    if (!this.data || document.visibilityState !== 'visible' || !(isOpenNow(this.data) || Date.now() - this.loadedAt > 3600000)) return;
    const id = this.loadId;
    try {
      const data = await refreshPrices(this.data, this.source);
      if (this.closed || id !== this.loadId) return;
      this.data = data;
      this.loadedAt = Date.now();
      this.header();
      this.views.forEach((v) => v.setData(data, true));
    } catch { /* se vuelve a intentar en la siguiente vuelta */ }
  }

  header() {
    const { name, price, currency, change } = this.data;
    $('.ct-name', this.app).textContent = name;
    $('.ct-price', this.app).innerHTML = `${priceText(price)} <span>${esc(currency)}</span>`;
    const el = $('.ct-change', this.app);
    el.textContent = change == null ? '' : `${signed(change)} %`;
    el.className = `ct-change ${change < 0 ? 'neg' : 'pos'}`;
  }

  show() {
    const frames = this.state.three ? THREE : [this.state.tf];
    this.views.forEach((v) => v.remove());
    this.charts.className = `ct-charts ${this.state.three ? 'three-up' : ''}`;
    this.charts.innerHTML = frames.map(() => '<section class="cv"></section>').join('');
    this.views = frames.map((tf, i) => new ChartView(this.charts.children[i], tf, this));
    this.views.forEach((v) => { v.setData(this.data); v.drawLines(this.lines()); });
    this.paintLines();
  }

  /* --- líneas horizontales: se guardan por acción y se ven en todos tus dispositivos --- */

  get linesKey() { return 'lineas:' + this.symbol; }
  lines() { const list = store.get(this.linesKey, []); return Array.isArray(list) ? list.filter(Number.isFinite) : []; }

  setLines(list) {
    store.set(this.linesKey, list.length ? list : null);
    this.views.forEach((v) => v.drawLines(list));
    this.paintLines();
  }

  toggleLine() {
    this.placing = !this.placing;
    this.paintBar();
    this.paintLines();
  }

  // Con «Línea» pulsado, tocar el precio deja ahí una línea
  place(view, p) {
    if (!this.placing || !p.point) return;
    const inPrice = p.paneIndex === undefined ? p.point.y < view.chart.panes()[0].getHeight() : p.paneIndex === 0;
    const price = inPrice ? view.candles.coordinateToPrice(p.point.y) : null;
    if (!Number.isFinite(price)) return;
    this.placing = false;
    this.paintBar();
    this.setLines([...this.lines(), Number(price.toFixed(view.cheap ? 4 : 2))].sort((a, b) => b - a));
  }

  paintLines() {
    const list = this.lines(), text = (v) => num(v, this.views[0]?.cheap ? 4 : 2);
    $('.ct-lines', this.app).innerHTML = this.placing
      ? '<span class="small">Toca el gráfico a la altura del precio que quieres marcar.</span><button class="chip" data-do="line">Cancelar</button>'
      : list.length ? `<span class="mute small">Líneas:</span>${list.map((v, k) => `<button class="chip" data-unline="${k}" title="Quitar esta línea" aria-label="Quitar la línea de ${text(v)}">${text(v)} ✕</button>`).join('')}` : '';
  }

  paintBar() {
    const { tf, three, log, items } = this.state;
    this.app.querySelectorAll('[data-tf]').forEach((b) => b.setAttribute('aria-pressed', !three && b.dataset.tf === tf));
    $('[data-do="three"]', this.app).setAttribute('aria-pressed', three);
    $('[data-do="log"]', this.app).setAttribute('aria-pressed', log);
    $('[data-do="max"]', this.app).setAttribute('aria-pressed', document.body.classList.contains('max'));
    $('[data-do="line"]', this.app).setAttribute('aria-pressed', this.placing);
    this.charts.classList.toggle('placing', this.placing);
    const hidden = items.filter((x) => x.hidden);
    $('.ct-hidden', this.app).innerHTML = hidden.length ? `<span class="mute small">Ocultos:</span>${hidden.map((x) => `<button class="chip" data-show="${x.uid}" title="Volver a mostrar">${esc(labelOf(x, tf))}</button>`).join('')}` : '';
  }

  paintFavs() {
    const favs = store.get('favs', []), isFav = favs.some((x) => x.symbol === this.symbol), star = $('.star', this.app);
    star.textContent = isFav ? '★' : '☆';
    star.title = isFav ? 'Quitar de favoritas' : 'Añadir a favoritas';
    star.setAttribute('aria-label', star.title);
    $('.ct-favs', this.app).innerHTML = favChips(this.symbol, 'grafico');
  }

  // Quitar indicadores o líneas, o poner una plantilla, se puede deshacer durante unos segundos
  offerUndo(text, restore) {
    const box = $('.ct-undo', this.app);
    $('span', box).textContent = text;
    box.hidden = false;
    clearTimeout(this.undoTimer);
    this.undoTimer = setTimeout(() => { box.hidden = true; }, 10000);
    $('button', box).onclick = () => {
      clearTimeout(this.undoTimer);
      box.hidden = true;
      restore();
    };
  }
  restoreItems(before) { return () => { this.state.items = before; this.changed(); }; }

  // Sube o baja un panel: se cambia de sitio con el panel visible de al lado
  movePane(item, step) {
    const { items } = this.state, at = items.indexOf(item);
    let to = at + step;
    while (items[to] && (BY_ID[items[to].id].overlay || items[to].hidden)) to += step;
    if (at < 0 || !items[to]) return;
    [items[at], items[to]] = [items[to], items[at]];
    this.changed();
  }

  // Cualquier cambio en la lista de indicadores pasa por aquí
  changed() {
    this.save();
    this.paintBar();
    this.views.forEach((v) => v.ctx && v.build());
  }

  click(e) {
    const { state } = this, button = e.target.closest('button');
    if (!button) return;
    if (button.dataset.tf) { state.tf = button.dataset.tf; state.three = false; this.save(); this.paintBar(); this.load(); return; }
    if (button.dataset.show) { state.items.find((x) => x.uid === button.dataset.show).hidden = false; this.changed(); return; }
    if (button.dataset.unline) {
      const before = this.lines(), at = Number(button.dataset.unline);
      this.setLines(before.filter((_, i) => i !== at));
      this.offerUndo(`Línea de ${button.textContent.replace(' ✕', '')} quitada.`, () => this.setLines(before));
      return;
    }
    const uid = button.closest('[data-uid]')?.dataset.uid, item = state.items.find((x) => x.uid === uid);
    const actions = {
      add: () => this.addSheet(), templates: () => this.templateSheet(), move: () => this.moveSheet(), edit: () => this.editSheet(item),
      hide: () => { item.hidden = true; this.changed(); },
      remove: () => {
        const before = state.items;
        state.items = state.items.filter((x) => x !== item);
        this.changed();
        this.offerUndo(`Quitado: ${labelOf(item, state.tf)}.`, this.restoreItems(before));
      },
      up: () => this.movePane(item, -1),
      down: () => this.movePane(item, 1),
      line: () => this.toggleLine(),
      fold: () => { state.folded = !state.folded; this.save(); this.views.forEach((v) => { v.drawLegends(); v.place(); }); },
      fav: () => {
        const favs = store.get('favs', []), rest = favs.filter((x) => x.symbol !== this.symbol);
        store.set('favs', rest.length < favs.length ? rest : [...favs, { symbol: this.symbol, name: this.data?.name || this.symbol }]);
        this.paintFavs();
      },
      three: () => { state.three = !state.three; this.save(); this.paintBar(); this.load(); },
      log: () => {
        state.log = !state.log; this.save(); this.paintBar();
        this.views.forEach((v) => v.setLog());
      },
      reset: () => this.views.forEach((v) => v.reset()),
      max: () => { document.body.classList.toggle('max'); this.paintBar(); this.views.forEach((v) => v.size()); },
      retry: () => this.load(true),
      daily: () => { state.tf = '1d'; state.three = false; this.save(); this.paintBar(); this.load(); },
    };
    actions[button.dataset.do]?.();
  }

  /* --- ventanas --- */

  addSheet() {
    const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const groups = [...new Set(LIBRARY.map((x) => x.group))];
    const entry = (x) => `<div class="pick-row" data-id="${x.id}"><button class="pick" data-id="${x.id}"><span><b>${x.name}</b><small>${x.about}</small></span><i></i></button>`
      + `${x.cycle ? `<button class="another" data-another="${x.id}" title="Añadir otra ${x.name} con otro periodo">＋ Otra</button>` : ''}</div>`;
    const d = sheet('Indicadores', `<input type="search" class="find" placeholder="Busca: media, RSI, volumen..." aria-label="Buscar indicador" autocomplete="off">
      <p class="mute small">Toca uno para ponerlo o quitarlo. De las medias puedes poner varias: «＋ Otra» añade una con otro periodo.</p>
      ${groups.map((g) => `<section><h3>${g}</h3>${LIBRARY.filter((x) => x.group === g).map(entry).join('')}</section>`).join('')}
      <p class="none" hidden>No hay ninguno con ese nombre.</p>
      <div class="added" role="status" hidden><span></span><button type="button" class="undo">Deshacer</button></div>`);
    const count = () => d.querySelectorAll('.pick-row').forEach((row) => {
      const n = this.state.items.filter((x) => x.id === row.dataset.id).length, b = $('.pick', row), more = $('.another', row);
      $('i', b).textContent = n ? `✓${n > 1 ? ` ${n}` : ''}` : '＋';
      b.classList.toggle('on', n > 0);
      b.setAttribute('aria-pressed', n > 0);
      if (more) more.hidden = !n;
    });
    count();
    $('.find', d).oninput = (e) => {
      const words = plain(e.target.value).split(/\s+/).filter(Boolean);
      d.querySelectorAll('.pick-row').forEach((row) => {
        const x = BY_ID[row.dataset.id], text = plain(`${x.name} ${x.also || ''} ${x.about} ${x.group}`);
        row.hidden = !words.every((w) => text.includes(w));
      });
      d.querySelectorAll('section').forEach((s) => { s.hidden = !s.querySelector('.pick-row:not([hidden])'); });
      $('.none', d).hidden = !!d.querySelector('.pick-row:not([hidden])');
    };
    // Abajo se avisa de lo que ha cambiado, por si fue sin querer
    const added = $('.added', d);
    let before = null;
    const done = (text) => {
      this.changed();
      count();
      $('span', added).textContent = text;
      added.hidden = false;
    };
    d.addEventListener('click', (e) => {
      if (e.target.closest('.undo')) {
        if (before) this.state.items = before;
        before = null;
        added.hidden = true;
        this.changed();
        count();
        return;
      }
      const more = e.target.closest('.another'), b = e.target.closest('.pick');
      if (!more && !b) return;
      const id = (more || b).dataset[more ? 'another' : 'id'], name = BY_ID[id].name, mine = this.state.items.filter((x) => x.id === id);
      before = this.state.items;
      if (more) {
        const item = another(id, this.state.items);
        this.state.items = [...this.state.items, item];
        return done(`Añadida: ${labelOf(item, this.state.tf)}. Ya hay ${mine.length + 1}.`);
      }
      if (mine.length) {
        this.state.items = this.state.items.filter((x) => x.id !== id);
        return done(mine.length > 1 ? `Quitadas las ${mine.length}: ${name}.` : `Quitado: ${name}.`);
      }
      this.state.items = [...this.state.items, create(id, this.state.items)];
      return done(`Añadido: ${name}.`);
    });
  }

  editSheet(item, isCopy = false) {
    const def = BY_ID[item.id], { items } = this.state;
    const control = ([key, spec]) => {
      const id = `p-${key}`, v = item.params[key];
      if (spec.type === 'check') return `<label class="check"><input type="checkbox" id="${id}" ${v ? 'checked' : ''}> ${spec.name}</label>`;
      const field = spec.type === 'select'
        ? `<select id="${id}">${Object.entries(spec.options).map(([k, name]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${name}</option>`).join('')}</select>`
        : `<input type="number" id="${id}" value="${v}" min="${spec.min}" max="${spec.max}" step="${spec.step}" inputmode="decimal">`;
      return `<label class="field"><span>${spec.name}</span>${field}</label>`;
    };
    const swatch = (key, name) => `<label class="field"><span>${name}</span><input type="color" id="c-${key}" value="${this.views[0].color(item.colors[key])}"></label>`;
    const colors = def.plots.flatMap((x) => (x.type === 'hist' && x.tone ? [[x.key, `${x.name} al alza`], [x.key + ':down', `${x.name} a la baja`]] : [[x.key, x.name]]));
    const panel = !def.overlay;
    const d = sheet(def.name, `${isCopy ? '<p class="note small">Es una copia: cambia sus ajustes para que dibuje algo distinto.</p>' : ''}<p class="mute small">${def.about}</p><div class="fields">${Object.entries(def.params).map(control).join('')}</div><p class="note small neg" role="status"></p>
      ${colors.length ? `<h3>Aspecto</h3><div class="fields colors">${colors.map(([k, name]) => swatch(k, name)).join('')}
        ${def.plots.some((x) => x.type === 'line') ? `<label class="field"><span>Grosor de línea</span><select id="w-width">${[1, 2, 3, 4].map((w) => `<option ${w === (item.width || Math.max(...def.plots.map((x) => x.width || 1))) ? 'selected' : ''}>${w}</option>`).join('')}</select></label>` : ''}</div>` : ''}
      <div class="bar">${panel ? '<button data-e="up">↑ Subir</button><button data-e="down">↓ Bajar</button>' : ''}<button data-e="copy">Duplicar</button><button data-e="factory">Valores de fábrica</button><button data-e="hide">Ocultar</button><button data-e="remove" class="danger">Quitar</button></div>`);
    let wait;
    d.addEventListener('input', (e) => {
      const el = e.target, kind = el.id.slice(0, 2), key = el.id.slice(2);
      if (kind === 'c-') {
        item.colors[key] = el.value;
      } else if (kind === 'w-') {
        item.width = Number(el.value);
      } else {
        const spec = def.params[key], v = spec.type === 'check' ? el.checked : spec.type === 'number' ? el.valueAsNumber : el.value, ok = isValid(spec, v);
        el.toggleAttribute('aria-invalid', !ok);
        $('.note', d).textContent = ok ? '' : `${spec.name}: ${spec.step === 1 ? 'un número entero ' : ''}entre ${spec.min.toLocaleString('es-ES')} y ${spec.max.toLocaleString('es-ES')}.`;
        if (!ok) return;
        item.params[key] = v;
      }
      clearTimeout(wait);
      wait = setTimeout(() => this.changed(), 150);
    });
    d.addEventListener('close', () => { clearTimeout(wait); if (items.includes(item)) this.changed(); });
    d.addEventListener('click', (e) => {
      const what = e.target.closest('[data-e]')?.dataset.e, at = items.indexOf(item);
      if (!what) return;
      if (what === 'up' || what === 'down') { this.movePane(item, what === 'up' ? -1 : 1); return; }
      clearTimeout(wait);
      if (what === 'copy') { // la copia se abre enseguida, para cambiarle los ajustes; las medias estrenan color
        const [copy] = sanitize([item]);
        if (def.cycle) copy.colors = create(item.id, items).colors;
        items.splice(at + 1, 0, copy);
        this.changed();
        d.close();
        this.editSheet(copy, true);
        return;
      }
      if (what === 'remove') {
        const before = [...items];
        items.splice(at, 1);
        this.changed();
        d.close();
        this.offerUndo(`Quitado: ${labelOf(item, this.state.tf)}.`, this.restoreItems(before));
        return;
      }
      if (what === 'factory') Object.assign(item, { params: defaults(def), colors: defaultColors(def), height: undefined, width: undefined });
      if (what === 'hide') item.hidden = true;
      this.changed();
      d.close();
    });
  }

  templateSheet() {
    const saved = () => store.get('plantillas', {});
    const d = sheet('Plantillas', '<p class="mute small">Al elegir una, sustituye los indicadores que tienes puestos.</p><div class="list"></div><h3>Guardar lo que tienes puesto</h3><form class="row"><input type="text" id="tpl-name" maxlength="40" placeholder="Nombre" aria-label="Nombre de la plantilla" autocomplete="off"><button class="main">Guardar</button></form><p class="mute small note" role="status"></p>');
    const draw = () => {
      $('.list', d).innerHTML = Object.entries(TEMPLATES).map(([name, ids]) => `<button class="pick" data-built="${name}"><span><b>${name}</b><small>${ids.map((id) => BY_ID[id].name).join(', ') || 'Sin indicadores'}</small></span></button>`).join('')
        + Object.entries(saved()).map(([name, list]) => `<div class="row"><button class="pick" data-own="${esc(name)}"><span><b>${esc(name)}</b><small>${esc(sanitize(list).map((x) => labelOf(x, '1d')).join(', ')) || 'Sin indicadores'}</small></span></button><button data-drop="${esc(name)}" aria-label="Borrar la plantilla ${esc(name)}">✕</button></div>`).join('');
    };
    draw();
    d.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.drop) { const all = saved(); delete all[b.dataset.drop]; store.set('plantillas', all); draw(); return; }
      if (!b.dataset.built && !b.dataset.own) return;
      const before = this.state.items, name = b.dataset.built || b.dataset.own;
      this.state.items = b.dataset.built ? fromTemplate(name) : dedupe(sanitize(saved()[name]));
      this.changed();
      d.close();
      this.offerUndo(`Plantilla «${name}» puesta.`, this.restoreItems(before));
    });
    const keep = () => {
      const name = $('#tpl-name', d).value.trim();
      if (!name) { $('.note', d).textContent = 'Ponle un nombre.'; return; }
      const existed = Object.hasOwn(saved(), name);
      store.set('plantillas', { ...saved(), [name]: this.state.items.map(({ uid, ...x }) => x) });
      $('#tpl-name', d).value = '';
      $('.note', d).textContent = `${existed ? 'Sustituida' : 'Guardada'}: ${name}`;
      draw();
    };
    $('form', d).addEventListener('submit', (e) => { e.preventDefault(); keep(); });
    $('form button', d).addEventListener('click', (e) => { e.preventDefault(); keep(); });
  }

  moveSheet() {
    const d = sheet('Pasar a otro dispositivo', `<p>Copia este código, abre esta misma ventana en el otro dispositivo y pégalo allí. Lleva tus favoritas, indicadores, plantillas y Put/Call.</p>
      <textarea id="code-out" rows="4" readonly aria-label="Código para copiar">${store.pack()}</textarea><button data-c="copy" class="main">Copiar código</button>
      <h3>Traer la configuración aquí</h3><textarea id="code-in" rows="3" placeholder="Pega el código" aria-label="Código del otro dispositivo"></textarea>
      <p class="mute small">Sustituye lo que tengas guardado en este dispositivo.</p><button data-c="load">Cargar código</button><p class="note small" role="status"></p>`);
    const note = (text) => { $('.note', d).textContent = text; };
    d.addEventListener('click', async (e) => {
      const what = e.target.closest('[data-c]')?.dataset.c;
      if (what === 'copy') {
        const out = $('#code-out', d);
        out.select();
        try { await navigator.clipboard.writeText(out.value); note('Copiado.'); } catch { note('Ya está seleccionado: cópialo con el teclado o el menú.'); }
      }
      if (what === 'load') {
        try { store.unpack($('#code-in', d).value); } catch { note('Ese código no es válido. Cópialo entero.'); return; }
        d.close();
        openChart(this.app, this.symbol);
      }
    });
  }
}

export async function openChart(app, symbol, fresh, onMissing) {
  closeChart();
  page = new ChartPage(app, symbol, onMissing);
  await page.load(fresh);
}
export function closeChart() {
  closeSheets();
  page?.close();
  page = null;
}
