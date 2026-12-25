// Buscador, inicio y cambio de pantalla

import { closeChart, openChart } from './chart.js';
import { onPasswordNeeded, prices, quote, search, sources } from './data.js';
import { analyze, INDICATORS, lights, news } from './indicators.js';
import { closePanel, hasIndicator, openPanel } from './panel.js';
import * as sync from './sync.js';
import { $, esc, ICONS, link, priceText, sheet, signed, store } from './ui.js';

const app = $('#app');
const view = () => store.get('vista', ''); // '' es la tabla y 'grafico' el gráfico: se abre la última que usaste

/* ---------- Buscador ---------- */

const input = $('#q'), list = $('#suggestions');
// Un resultado: símbolo, nombre y qué es (acción, ETF, índice...) y dónde cotiza
const result = (x) => `<li><a href="${esc(link(x.symbol, view()))}"><b>${esc(x.symbol)}</b><span>${esc(x.name)}</span>`
  + `<small>${x.type ? `<i class="kind">${esc(x.type)}</i>` : ''}${esc(x.exchange)}</small></a></li>`;
let timer, searchId = 0, selected = -1;

function closeSuggestions() {
  clearTimeout(timer);
  searchId++;
  selected = -1;
  list.hidden = true;
  list.innerHTML = '';
}

async function suggest(text) {
  const id = ++searchId;
  let html;
  try {
    const found = await search(text);
    html = found.length
      ? found.map(result).join('')
      : '<li><p class="mute small">Sin resultados. Prueba con su símbolo, como AAPL o SAN.MC.</p></li>';
  } catch (e) {
    html = `<li><p class="mute small">${esc(e.message)}</p></li>`;
  }
  if (id !== searchId) return;
  selected = -1;
  list.innerHTML = html;
  list.hidden = false;
}

input.addEventListener('input', () => {
  const text = input.value.trim();
  if (!text) return closeSuggestions();
  clearTimeout(timer);
  timer = setTimeout(suggest, 250, text);
});

input.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') return closeSuggestions();
  if (e.key === 'Enter') { e.preventDefault(); return goToTyped(); }
  const links = [...list.querySelectorAll('a')];
  if (!['ArrowDown', 'ArrowUp'].includes(e.key) || !links.length) return;
  e.preventDefault();
  selected = e.key === 'ArrowDown' ? (selected + 1) % links.length : (selected <= 0 ? links.length : selected) - 1;
  links.forEach((a, i) => a.classList.toggle('on', i === selected));
});

// Algunos teclados de móvil no avisan de la tecla Intro, pero sí envían el formulario
$('#search').addEventListener('submit', (e) => { e.preventDefault(); goToTyped(); });

async function goToTyped() {
  const text = input.value.trim(), chosen = list.querySelector('a.on')?.getAttribute('href');
  if (!text) return;
  closeSuggestions();
  input.blur();
  let target = chosen;
  if (!target) {
    // Sin elegir nada: el símbolo exacto y, si no existe, el primer resultado
    const symbol = text.toUpperCase(), found = await search(text).catch(() => []);
    target = link((found.find((x) => x.symbol === symbol) || found[0])?.symbol || symbol, view());
  }
  input.value = '';
  location.hash = target;
}

document.addEventListener('click', (e) => {
  if (e.target.closest('#suggestions a')) { closeSuggestions(); input.value = ''; }
  else if (!e.target.closest('#search')) closeSuggestions();
});

// En el ordenador, la tecla / lleva al buscador, como en muchas webs
addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  input.focus();
});

/* ---------- Inicio ---------- */

// Accesos directos, siempre a mano
const INDICES = [['^GSPC', 'S&P 500'], ['^NDX', 'Nasdaq 100'], ['^DJI', 'Dow Jones'], ['^IBEX', 'IBEX 35'], ['^STOXX50E', 'Euro Stoxx 50'], ['^GDAXI', 'DAX']];
const FRAMES = [['d', 'D', 'Diario'], ['w', 'S', 'Semanal'], ['m', 'M', 'Mensual']];
const SORTS = { mias: 'Como las añadiste', verdes: 'Más verdes primero', rojas: 'Más rojas primero', hoy: 'Las que más suben hoy' };
const WORDS = { d: 'diario', w: 'semanal', m: 'mensual', 1: 'verde', 0: 'ámbar', '-1': 'rojo' };

function showHome() {
  const favs = store.get('favs', []), mine = new Set(favs.map((x) => x.symbol)), order = store.get('ordenFavs', 'mias');
  const recent = store.get('recientes', []).filter((x) => !mine.has(x.symbol)).slice(0, 6);
  const quick = (list) => `<div class="quick">${list.map(([symbol, label, sub]) => `
    <a href="${esc(link(symbol, view()))}" data-quote="${esc(symbol)}"><b>${esc(label)} <em></em></b><small>${esc(sub)}</small></a>`).join('')}</div>`;
  document.title = 'Bolsa';
  app.innerHTML = `
    <h1>¿Qué acción quieres mirar?</h1>
    <p class="mute">Búscala arriba por nombre o símbolo. Todo se calcula en el momento.</p>
    <div class="favs-head gap"><h2>Favoritas</h2>${favs.length > 1 ? `<label class="sort small mute">Ordenar
      <select id="orden">${Object.entries(SORTS).map(([k, name]) => `<option value="${k}" ${k === order ? 'selected' : ''}>${name}</option>`).join('')}</select></label>` : ''}</div>
    ${favs.length ? `<div class="favs">${favs.map(favCard).join('')}</div>`
      : '<p class="empty">Pulsa <b>☆ Añadir a favoritas</b> en cualquier acción y la tendrás aquí con su semáforo diario, semanal y mensual.</p>'}
    ${recent.length ? `<h2 class="gap">Vistas hace poco</h2>${quick(recent.map((x) => [x.symbol, x.symbol, x.name]))}` : ''}
    <h2 class="gap">Índices</h2>${quick(INDICES.map(([symbol, label]) => [symbol, label, symbol]))}`;
  app.querySelectorAll('[data-remove]').forEach((b) => {
    b.onclick = () => { store.set('favs', store.get('favs', []).filter((x) => x.symbol !== b.dataset.remove)); showHome(); };
  });
  const sort = $('#orden');
  if (sort) sort.onchange = () => { store.set('ordenFavs', sort.value); arrange(); };
  fillFavs(favs).then(arrange);
  fillQuotes();
}

// Ordena las tarjetas ya calculadas, sin volver a pedir nada. Las que no tienen datos van al final
function arrange() {
  const box = $('.favs', app), order = store.get('ordenFavs', 'mias');
  if (!box) return;
  const n = (card, key) => (card.dataset[key] ? Number(card.dataset[key]) : null);
  const score = {
    verdes: (c) => (n(c, 'greens') == null ? null : [-n(c, 'greens'), n(c, 'reds')]),
    rojas: (c) => (n(c, 'reds') == null ? null : [-n(c, 'reds'), n(c, 'greens')]),
    hoy: (c) => (n(c, 'change') == null ? null : [-n(c, 'change')]),
  }[order];
  const cards = [...box.children].sort((a, b) => {
    const x = score?.(a), y = score?.(b);
    if (score && (x == null) !== (y == null)) return x == null ? 1 : -1;
    if (x && y) for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return a.dataset.pos - b.dataset.pos;
  });
  box.append(...cards);
}

// La variación del día en los accesos rápidos: se pide sin el histórico, así que es ligera
function fillQuotes() {
  for (const a of app.querySelectorAll('[data-quote]')) {
    quote(a.dataset.quote).then((d) => {
      if (!a.isConnected || d.change == null) return;
      const em = $('em', a);
      em.textContent = `${signed(d.change)} %`;
      em.className = d.change < 0 ? 'neg' : 'pos';
    }).catch(() => { /* sin dato, el acceso sigue funcionando */ });
  }
}

// Cada favorita con su precio y su semáforo: una barra por indicador, en el orden de la tabla
function favCard(x, pos) {
  const groups = FRAMES.map(([, short, name]) => `<span class="light" role="img" aria-label="${name}: calculando"><em>${short}</em>${'<i></i>'.repeat(INDICATORS.length)}</span>`).join('');
  return `<div class="fav" data-symbol="${esc(x.symbol)}" data-pos="${pos}"><a href="${esc(link(x.symbol, view()))}">
    <span class="fav-top"><b>${esc(x.symbol)}</b><span class="fav-px mute small">Calculando...</span></span>
    <span class="fav-name mute small">${esc(x.name)}</span>
    <span class="lights">${groups}</span><span class="fav-news small" hidden></span></a>
    <button data-remove="${esc(x.symbol)}" aria-label="Quitar ${esc(x.symbol)} de favoritas">✕</button></div>`;
}

// Se calculan aquí mismo, de tres en tres, con los mismos datos y ajustes que la tabla
async function fillFavs(favs) {
  const includeOpen = store.get('includeOpen', false), queue = [...favs];
  const card = (symbol) => [...app.querySelectorAll('.fav')].find((c) => c.dataset.symbol === symbol);
  const one = async (x) => {
    if (!card(x.symbol)) return; // ya no estás en el inicio
    let data, all, changes;
    try {
      data = await prices(x.symbol);
      const result = analyze(data, { includeOpen });
      all = lights(result);
      changes = news(result);
    } catch {
      const el = card(x.symbol);
      if (el) $('.fav-px', el).textContent = 'Sin datos ahora';
      return;
    }
    const el = card(x.symbol);
    if (!el) return;
    const change = data.change == null ? '' : ` <small class="${data.change < 0 ? 'neg' : 'pos'}">${signed(data.change)} %</small>`;
    $('.fav-px', el).className = 'fav-px';
    $('.fav-px', el).innerHTML = `${priceText(data.price)} <small class="mute">${esc(data.currency)}</small>${change}`;
    el.querySelectorAll('.light').forEach((group, k) => {
      const [tf, , name] = FRAMES[k], states = all[tf], known = states.filter((v) => v != null);
      group.setAttribute('aria-label', `${name}: ${known.filter((v) => v === 1).length} de ${known.length} en verde`);
      group.querySelectorAll('i').forEach((bar, j) => {
        const fresh = changes.some((c) => c.tf === tf && c.id === INDICATORS[j].id);
        bar.dataset.s = states[j] ?? 'x';
        bar.toggleAttribute('data-new', fresh);
        bar.title = `${INDICATORS[j].name}${fresh ? ': cambió en la última vela' : ''}`;
      });
    });
    // Para ordenar: cuántas verdes y rojas tiene, y cuánto sube hoy
    const every = Object.values(all).flat();
    Object.assign(el.dataset, { greens: every.filter((v) => v === 1).length, reds: every.filter((v) => v === -1).length, change: data.change ?? '' });
    // Lo que cambió de color en la última vela, como el NUEVO de la tabla
    const box = $('.fav-news', el), words = changes.map((c) => `${c.name} ${WORDS[c.tf]} a ${WORDS[c.state]}`);
    if (words.length) {
      box.innerHTML = `<span class="tag">NUEVO</span> ${esc(words.slice(0, 3).join(', '))}${words.length > 3 ? ` y ${words.length - 3} más` : ''}`;
      box.title = words.join(', ');
      box.hidden = false;
    }
  };
  const worker = async () => { for (let x = queue.shift(); x; x = queue.shift()) await one(x); };
  await Promise.all([worker(), worker(), worker()]);
}

// Un símbolo que no existe: se busca por si era otro parecido
async function showMissing(symbol) {
  document.title = 'Bolsa';
  app.classList.remove('wide'); // también llega aquí desde el gráfico
  app.innerHTML = `<h1>No encuentro «${esc(symbol)}»</h1>
    <p class="mute">Revisa cómo se escribe, o búscalo por su nombre arriba.</p>
    <div id="alike"></div><p class="gap"><a class="btn" href="#/">Volver al inicio</a></p>`;
  const found = await search(symbol).catch(() => []), box = $('#alike');
  if (!box || !found.length) return;
  box.innerHTML = `<h2 class="gap">¿Buscabas alguno de estos?</h2><ul class="results">${found.slice(0, 6).map(result).join('')}</ul>`;
}

// Silueta de la tabla mientras se calcula
const skeleton = (symbol) => `<div class="skeleton" aria-hidden="true"><i class="sk-title"></i><i class="sk-sub"></i>
  <div class="sk-grid">${'<i></i>'.repeat(32)}</div></div><p class="mute small" role="status">Calculando ${esc(symbol)}...</p>`;

/* ---------- Contraseña ---------- */

// Si la web tiene contraseña, se escribe una vez en cada dispositivo. El navegador puede guardarla
onPasswordNeeded((message) => new Promise((done) => {
  const d = sheet('Contraseña', `
    <form class="key">
      <p>${message ? `<b>${esc(message)}</b> ` : ''}Esta web tiene contraseña. Este dispositivo la recordará.</p>
      <input name="username" value="Bolsa" autocomplete="username" class="for-keychain" tabindex="-1" aria-hidden="true">
      <label>Contraseña <input name="password" type="password" autocomplete="current-password" required></label>
      <p class="bar"><button class="main">Entrar</button></p>
    </form>`);
  const form = $('form', d), { password } = form.elements;
  let typed = null;
  form.onsubmit = (e) => { e.preventDefault(); typed = password.value.trim(); d.close(); };
  d.addEventListener('close', () => done(typed));
  password.focus();
}));

function showLock({ protegida, guardar }) {
  const button = $('#lock');
  button.hidden = !protegida;
  if (!protegida) return;
  button.innerHTML = ICONS.lock;
  button.onclick = () => {
    const d = sheet('Contraseña y sincronización', `
      <p>${guardar
        ? 'Tus favoritas, los indicadores y las líneas del gráfico, las plantillas, el Put/Call que anotes y la opción de incluir la vela en curso se ven igual en todos los dispositivos donde entres con la contraseña.'
        : 'La web tiene contraseña, pero aquí no hay dónde guardar los ajustes: cada dispositivo guarda los suyos.'}</p>
      <p class="mute small">Si sales, este dispositivo olvida la contraseña y lo guardado en él. En los demás no cambia nada.</p>
      <p class="bar"><button class="danger">Salir de este dispositivo</button></p>`);
    $('.bar button', d).onclick = () => sync.logout();
  };
}

/* ---------- Comprobar las fuentes de datos (botón del pie de página) ---------- */

function checkSources() {
  const d = sheet('Fuentes de datos', '<div class="checks-box" role="status"></div><p class="bar"><button>Volver a comprobar</button></p>');
  const box = $('.checks-box', d), again = $('.bar button', d);
  const run = async () => {
    again.disabled = true;
    box.innerHTML = '<p class="mute">Comprobando...</p>';
    try {
      const { checks, where } = await sources();
      const optionsDown = checks.some((c) => !c.ok && c.name.includes('Put/Call'));
      box.innerHTML = `<ul class="checks">${checks.map((c) => `
        <li class="${c.ok ? 'ok' : 'ko'}"><b aria-hidden="true">${c.ok ? '✓' : '✕'}</b><span>${esc(c.name)}</span>
        <span class="mute small">${c.ok ? `Funciona, ${c.ms} ms${c.detail ? `, ${esc(c.detail)}` : ''}` : `Falla: ${esc(c.detail)}`}</span></li>`).join('')}</ul>
        <p class="mute small">Consultado desde ${esc(where)}.${optionsDown ? ' Sin el volumen de opciones de la OCC, el Put/Call se escribe a mano y, con la contraseña puesta, lo que anotes se ve en todos tus dispositivos.' : ''}</p>`;
    } catch (e) {
      box.innerHTML = `<div class="error" role="alert">${esc(e.message)}</div>`;
    }
    again.disabled = false;
  };
  again.onclick = run;
  run();
}
$('#estado').onclick = checkSources;

/* ---------- Direcciones: #/ , #/AVGO , #/AVGO/rsi , #/AVGO/grafico ---------- */

let routeId = 0, redrawLater = false;

// Un cambio llegado de otro dispositivo con una ventana abierta (el catálogo, los ajustes...) no la cierra
// de golpe: la pantalla se redibuja al cerrarla
const redraw = () => { if (document.querySelector('dialog.sheet[open]')) redrawLater = true; else route(); };
document.addEventListener('sheetclose', () => { if (redrawLater && !document.querySelector('dialog.sheet[open]')) route(); });

async function route(fresh = false) {
  redrawLater = false;
  const id = ++routeId, [, rawSymbol, rawView] = location.hash.split('/');
  closeChart();
  closePanel();
  let symbol = '';
  try { symbol = decodeURIComponent(rawSymbol || '').toUpperCase(); } catch { /* dirección mal escrita: vuelve al inicio */ }
  const isChart = symbol !== '' && rawView === 'grafico';
  app.classList.toggle('wide', isChart);
  if (!isChart) document.body.classList.remove('max');
  if (!symbol) return showHome();
  if (isChart) { store.set('vista', 'grafico'); return openChart(app, symbol, fresh, () => id === routeId && showMissing(symbol)); }
  if (!hasIndicator(rawView)) store.set('vista', '');
  app.innerHTML = hasIndicator(rawView) ? `<p class="mute" role="status">Calculando ${esc(symbol)}...</p>` : skeleton(symbol);
  try {
    await openPanel(app, symbol, rawView, () => id === routeId, fresh);
  } catch (e) {
    if (id !== routeId) return;
    if (e.status === 404) return showMissing(symbol);
    app.innerHTML = `<div class="error" role="alert">${esc(e.message)}</div><p><button id="retry">Reintentar</button></p>`;
    $('#retry').onclick = () => route(true);
  }
}

addEventListener('hashchange', () => { scrollTo(0, 0); route(); });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => route());

// Al abrir la web: con contraseña, primero se entra y se traen los ajustes. Si cambian en otro dispositivo, se redibuja
async function boot() {
  app.innerHTML = '<p class="mute" role="status">Entrando...</p>';
  const state = await sync.start(redraw);
  if (state.login) {
    app.innerHTML = '<h1>Esta web tiene contraseña</h1><p class="mute">Escríbela para ver las acciones y tus ajustes.</p><p><button id="login" class="main">Entrar</button></p>';
    $('#login').onclick = boot;
    return;
  }
  showLock(state);
  route();
}
boot();
