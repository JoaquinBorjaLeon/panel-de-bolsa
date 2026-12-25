# Bolsa

Tu propia web para mirar acciones. Buscas una y tienes dos vistas:

- **Tabla:** los indicadores de tu hoja en verde, ámbar o rojo, en diario, semanal y mensual.
- **Gráfico:** velas de 1 minuto a mensual con todos los indicadores que quieras, sin límite.

En el inicio están tus favoritas con su semáforo diario, semanal y mensual. Cada una dice qué indicador cambió de color en la última vela, y puedes ordenarlas por las más verdes, las más rojas o las que más suben hoy. Debajo, lo que miraste hace poco y los índices principales, con lo que se mueven en el día. En el ordenador, la tecla `/` lleva al buscador.

Los cálculos se hacen en el dispositivo desde el que miras, y solo se piden datos cuando abres una acción. Funciona de dos formas con el mismo código: en tu ordenador, o publicada en internet en una dirección tuya.

## En tu ordenador

Necesitas [Git](https://git-scm.com) y [Node.js](https://nodejs.org) 20 o superior. No hay que instalar nada más.

```
git clone <dirección-del-repositorio> panel-de-bolsa
cd panel-de-bolsa
npm start
```

La dirección del repositorio sale en GitHub, en el botón **Code**.

Se abre sola en `http://localhost:8787`. Para cerrarla, pulsa Ctrl+C en la terminal.

Si el repositorio es privado, para clonarlo te tienen que dar acceso en GitHub.

### Tu copia es solo tuya

- **No depende de nadie.** No usa ninguna web publicada ni ninguna cuenta: tu ordenador pide los precios a Yahoo y el Put/Call a la OCC directamente, con tu conexión.
- **Lo tuyo se queda contigo.** Favoritas, indicadores, líneas y plantillas se guardan en tu navegador. Nadie más los ve.
- **No hay nada que configurar.** `wrangler.toml` y `vercel.json` solo se usan para publicarla en internet, nunca al usarla en tu ordenador.
- **Sin lazos con el repositorio original:** si quieres que tu copia no apunte a él, ejecuta `git remote remove origin` dentro de la carpeta. Desde ese momento ya no recibirás sus cambios.

**Desde el móvil, con el ordenador encendido:** usa `npm run red` y abre en el móvil la dirección que aparece. El móvil tiene que estar en tu wifi o en tu red de Tailscale. La primera vez, Windows pregunta si Node puede usar la red: permítelo solo en redes privadas.

`npm run demo` abre la web con datos inventados, sin conexión. `npm test` comprueba los cálculos y el modo local.

## Publicada en internet

Cada persona la publica en su propia cuenta y con su propia dirección. Sube esta carpeta a un repositorio **privado** de GitHub tuyo y elige uno de estos dos servicios. Cada cambio que subas a GitHub se publicará solo.

### Cloudflare (recomendado)

1. En el panel de Cloudflare, entra en **Workers & Pages** y pulsa **Create application**.
2. Elige **GitHub**, selecciona el repositorio y pulsa **Save and Deploy**. Deja el nombre `panel-bolsa`, que es el de `wrangler.toml`.
3. Dale tu dirección. El repositorio no trae ninguna, así que cada uno pone la suya y no queda en el código:
   - **Con un dominio tuyo en Cloudflare:** en el Worker, entra en **Settings**, **Domains & Routes**, pulsa **Add** y elige **Custom Domain**. Por ejemplo, un subdominio como `bolsa.tudominio.com`. Cloudflare crea solo el registro DNS y el certificado.
   - **Sin dominio:** en `wrangler.toml`, cambia `workers_dev = false` por `workers_dev = true` y súbelo. Tendrás una dirección gratuita que acaba en `workers.dev`.

Es gratis. Los archivos de la web no cuentan para el límite. Cada consulta de datos sí cuenta, hasta 100.000 al día.

### Vercel

1. En [vercel.com/new](https://vercel.com/new), importa el repositorio y pulsa **Deploy** sin tocar los ajustes.
2. Te da una dirección que acaba en `vercel.app`.

El plan gratuito de Vercel es solo para uso personal.

### Contraseña

Con contraseña, solo entra quien la sepa, y todo lo que guardas se ve igual en todos los dispositivos donde entres: favoritas, indicadores y líneas del gráfico, plantillas, Put/Call anotado y la opción de incluir la vela en curso. Si cambias lo mismo en dos dispositivos, se queda el último cambio según la hora del servidor, así que da igual que el reloj de alguno vaya mal. Una pestaña que tenías abierta en otro dispositivo se pone al día al volver a ella, sin cerrarte una ventana que tuvieras abierta. Si dos personas usan la web, comparten esas mismas listas.

1. Crea la contraseña desde la carpeta del proyecto con `npm run clave`.
2. En Cloudflare, en el Worker `panel-bolsa`, entra en **Settings**, **Variables and Secrets** y pulsa **Add**. Elige el tipo **Secret**, ponle el nombre `CLAVE` y como valor la contraseña. Pulsa **Deploy**.
3. Abre la web en cada dispositivo y escríbela una vez. El navegador puede guardarla.

Cómo protege:

- La contraseña solo se envía al entrar. A cambio, cada dispositivo recibe un pase firmado con ella, y es lo único que guarda.
- Tras 10 intentos fallidos desde una misma conexión, o 100 en total, nadie más puede intentar entrar durante 15 minutos. Los dispositivos que ya entraron siguen funcionando.
- Si cambias `CLAVE`, todos los dispositivos tienen que volver a escribirla. Hazlo si pierdes uno o crees que alguien la sabe.
- Desde el candado de arriba a la derecha puedes salir en un dispositivo: olvida la contraseña y lo guardado en él, y los demás siguen igual.

La contraseña no se puede recuperar: guárdala en tu gestor de contraseñas. Usa la que genera el comando o, como mínimo, una larga. Una corta se adivina probando, aunque sea despacio.

La primera vez que un dispositivo entra, si la web aún no tiene nada guardado, lo que ya había en ese dispositivo pasa a ser lo de todos.

- **Vercel:** `CLAVE` va en **Settings**, **Environment Variables**, y después pulsas **Redeploy**. Allí la contraseña protege igual, pero cada dispositivo guarda lo suyo y no hay freno de intentos, porque Vercel no trae dónde guardarlos.
- **En tu ordenador** (`npm start`) no hace falta. Si quieres probarla, arranca con la variable `CLAVE` puesta (en PowerShell: `$env:CLAVE="tu-contraseña"; npm start`). Lo sincronizado se guarda en la carpeta `.datos`.

Sin `CLAVE`, la web no pide nada: cualquiera que tenga la dirección puede usarla y gastar tus consultas, y cada dispositivo guarda lo suyo.

### Comprobar que todo funciona

Abre la web y pulsa **Comprobar las fuentes de datos**, al final de la página. Dice si responden los precios, las velas de 1 minuto, el buscador y las opciones, y desde dónde se ha consultado.

Para publicarla en Cloudflare desde la terminal en vez de desde GitHub: `npm install`, `npx wrangler login` y `npm run deploy`. Así necesita Node.js 22.19 o superior.

## Si la usa otra persona

Publícala en Cloudflare: el plan gratuito de Vercel es solo para uso personal.

El plan gratuito sigue sobrando. Aunque alguien deje el gráfico abierto toda la sesión, gasta unos pocos miles de consultas al día, y el límite es de 100.000. Si algún día se pasara, la web lo avisa y vuelve a funcionar a medianoche, hora UTC.

**Sobre los datos:** Yahoo los ofrece para uso personal, y la OCC tiene sus propias condiciones de uso. Si otra persona usa la web, tu Worker le pasa esos datos, y eso sus condiciones no lo permiten. Mantenla en un grupo pequeño, con contraseña y sin cobrar. Para abrirla al público o cobrar por ella haría falta un proveedor de datos con licencia para mostrarlos a terceros.

## Usar el gráfico

- **＋ Indicadores:** busca y toca uno para ponerlo o quitarlo. De las medias puedes poner varias: **＋ Otra** añade una con otro periodo y otro color.
- **Nombre del indicador:** al tocarlo se abren sus ajustes: periodos, colores, grosor, subir o bajar el panel. **Duplicar** hace una copia y abre sus ajustes, para tener el mismo indicador dos veces con valores distintos. Si quedan dos copias idénticas, al abrir el gráfico se juntan en una.
- **Flechas de cada panel:** suben o bajan el panel.
- **Línea:** toca el gráfico a la altura de un precio y queda marcado con una línea horizontal en esa acción, en todas las temporalidades. Se quitan desde la fila **Líneas**, debajo de la barra.
- **Plantillas:** "Hoja completa" pone todos los de tu hoja. También puedes guardar las tuyas. Al elegir una, sustituye lo que tienes puesto.
- **Deshacer:** quitar un indicador o una línea, o poner una plantilla, se puede deshacer durante unos segundos.
- **3 temporalidades:** diario, semanal y mensual a la vez, con los mismos indicadores.
- **Semáforo de la hoja:** una fila de color por indicador. Se ve en qué vela dio cada uno el ok.
- **Separación entre paneles:** arrástrala para cambiar la altura. La web la recuerda.
- **Rueda del ratón:** sobre el precio, amplía. Sobre los paneles de abajo, desplaza la página si no caben todos.
- **Pasar a otro dispositivo** (botón de las dos flechas): lleva tus favoritas, indicadores y plantillas con un código. Solo sale si la web no tiene contraseña: con ella, todo se sincroniza solo.

Con la bolsa abierta, el gráfico se actualiza cada 30 segundos mientras lo tienes delante.

### Histórico de cada temporalidad

| Velas | Histórico |
|---|---|
| 1 minuto | 7 días |
| 5 y 15 minutos | 60 días |
| 1 y 4 horas | 2 años |
| Diario, semanal y mensual | 20 años |

### Añadir un indicador tuyo

Copia una ficha de la lista `LIBRARY`, en `public/library.js`, y cámbiala. Esta es una completa:

```js
{
  id: 'mi-media', name: 'Mi media', group: 'Medias', overlay: true, about: 'Media simple del máximo',
  params: { length: int('Periodo', 30) },
  plots: [line('x', 'Media', BLUE)],
  calc: (ctx, p) => ({ x: sma(ctx.high, p.length) }),
},
```

Con `overlay: true` se dibuja sobre el precio. Sin él, en su propio panel. Las funciones disponibles están en `public/math.js`.

## Qué significa cada color de la tabla

| Indicador | Condición | Verde | Ámbar | Rojo |
|---|---|---|---|---|
| RSI (14) | Zona | 30 o menos | Entre 30 y 70 | 70 o más |
| | Frente a su media de 14 | Por encima | | Por debajo |
| | Separación con su media | 5 puntos o más por encima | Menos de 5 | 5 puntos o más por debajo |
| | Mínimo creciente * | Nuevo mínimo más alto, a 3 velas o más del anterior | | |
| MACD (12, 26, 9) | Rápida frente a lenta | Por encima | | Por debajo |
| | Separación | Mucha, por encima | Poca | Mucha, por debajo |
| BX-Trender (5, 20, 15) | Valor | Positivo | | Negativo |
| | Giro hacia 0 * | Negativo y subiendo | | Positivo y bajando |
| Medias | Rápida frente a lenta | Por encima | | Por debajo |
| | Separación del precio | Mucha por encima, con la rápida sobre la lenta | El resto | Mucha por debajo, con la rápida bajo la lenta |
| Bollinger (20, 2) | Precio frente a la media | Por encima | | Por debajo |
| | Squeeze | Solo avisa con la etiqueta SQZ | | |
| MCDX (50, 50, 1,5) | Pendiente de la media de la zona roja | Sube | Plana, también en el máximo | Baja |
| Volumen (EMA 10) | Volumen y precio | Volumen y precio suben | El volumen baja | El volumen sube y el precio baja |
| Put/Call | Volumen del último día de mercado | Más de 1 | Entre 0,7 y 1 | Menos de 0,7 |

\* Solo cuenta cuando se da.

- **Medias:** 50 y 200 en diario, 10 y 40 en semanal, 3 y 10 en mensual. Son medias simples.
- **"Mucha" separación** (MACD y medias): supera a 2 de cada 3 valores de su propio histórico. El histórico son 252 velas diarias, 104 semanales o 60 mensuales.
- **Squeeze:** el ancho de las bandas está en el 20 % más bajo de ese histórico.
- **Color de la casilla:** es la media de sus condiciones (verde 1, ámbar 0, rojo -1). Desde 0,5 sale verde; hasta -0,5, rojo; en medio, ámbar.
- **Gris:** falta histórico.

Los umbrales se cambian en `public/config.js`.

## De dónde salen los datos

- **Precios y buscador:** Yahoo Finance. No ofrece un acceso oficial, así que puede fallar o limitar consultas. Si uno de sus dos servidores falla, la web pide al otro. Si ninguno contesta en 12 segundos, avisa en vez de quedarse esperando.
- **Put/Call:** puts entre calls negociadas el último día de mercado, según la OCC (la cámara de compensación de las opciones de EE. UU.), que publica ese volumen cada día para cada acción. Sale solo en acciones, ETF e índices de EE. UU. (el S&P 500 se pide como SPX) y la web lo guarda media hora. Si escribes un valor a mano, manda el tuyo, y con la contraseña puesta se ve en todos tus dispositivos. Con `auto: false` en `public/config.js` se escribe siempre a mano. Antes salía de CBOE, que ahora bloquea las consultas.
- Son datos para uso personal: ponle contraseña a la web.
- En Cloudflare, los errores quedan registrados en el panel del Worker `panel-bolsa`.

Para cambiar de fuente solo hay que tocar `src/worker.js` y `public/data.js`.

## Limitaciones

- Sin contraseña, lo guardado se queda en cada dispositivo. Para pasarlo a otro, usa el código.
- A mano solo se dibujan líneas horizontales. Las de tendencia las traza solo el indicador **Líneas de tendencia automáticas**, del catálogo, que une los últimos giros del precio y no cuenta en el semáforo.
- No ejecuta scripts de Pine: hay que convertirlos a una ficha.
- Los colores y los indicadores no son una recomendación de compra o venta.

## Archivos

| Archivo | Qué hace |
|---|---|
| `src/worker.js` | Pide los datos a Yahoo y a la OCC. Es lo único que se ejecuta fuera de tu dispositivo |
| `server.js` | Abre la web en tu ordenador con `npm start` |
| `clave.js` | Crea la contraseña de la web con `npm run clave` |
| `src/cloudflare.js`, `public/sync.js` | Guardan los ajustes y los sincronizan entre dispositivos |
| `api/` | Conecta ese archivo con Vercel |
| `public/app.js` | Buscador, inicio y cambio de vista |
| `public/panel.js`, `public/indicators.js` | La tabla y sus reglas de color |
| `public/chart.js`, `public/library.js` | El gráfico y su catálogo de indicadores |
| `public/math.js`, `public/data.js`, `public/config.js` | Cálculos, datos y umbrales |

## Licencia

El código tiene licencia MIT ([LICENSE](LICENSE)): puedes usarlo, copiarlo, cambiarlo y repartirlo, también en proyectos de pago, siempre que mantengas el aviso de copyright y el texto de la licencia. Se entrega tal cual, sin garantías.

La licencia cubre el código, no los datos: lo que pone en [Si la usa otra persona](#si-la-usa-otra-persona) sigue valiendo. La librería de gráficos de `public/vendor` es de TradingView y tiene su propia licencia, Apache 2.0. Pide mantener su aviso y el enlace a tradingview.com que ya enseña la web, al pie de la página.
