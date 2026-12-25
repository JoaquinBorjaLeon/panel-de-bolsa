// Relleno entre dos líneas: bandas de Bollinger, canales y nube de Ichimoku.
// Con dos colores, usa el primero cuando la línea A va por encima de la B.
export class Band {
  constructor(color, down = color) {
    this.colors = [color, down];
    this.a = this.b = [];
    const renderer = { draw: (target) => target.useMediaCoordinateSpace(({ context }) => this.draw(context)) };
    this.views = [{ zOrder: () => 'bottom', renderer: () => renderer }];
  }
  attached({ chart, series, requestUpdate }) { Object.assign(this, { chart, series, requestUpdate }); }
  detached() { this.chart = null; }
  paneViews() { return this.views; }
  set(a, b) { this.a = a; this.b = b; this.requestUpdate?.(); }

  draw(ctx) {
    const scale = this.chart?.timeScale(), range = scale?.getVisibleLogicalRange();
    if (!range) return;
    let shape = [], side = 0;
    const finish = () => {
      if (shape.length > 1) {
        ctx.beginPath();
        shape.forEach((p) => ctx.lineTo(p.x, p.a));
        shape.reverse().forEach((p) => ctx.lineTo(p.x, p.b));
        ctx.fillStyle = this.colors[side < 0 ? 1 : 0] + '1c';
        ctx.fill();
      }
      shape = [];
    };
    const end = Math.min(this.a.length - 1, Math.ceil(range.to) + 1);
    for (let i = Math.max(0, Math.floor(range.from) - 1); i <= end; i++) {
      const x = scale.logicalToCoordinate(i), va = this.a[i], vb = this.b[i];
      if (x == null || va == null || vb == null) { finish(); side = 0; continue; }
      const p = { x, a: this.series.priceToCoordinate(va), b: this.series.priceToCoordinate(vb) }, now = Math.sign(va - vb) || side || 1;
      if (side && now !== side && shape.length) { // se cruzan: el relleno cambia de color justo en el cruce
        const q = shape.at(-1), t = (q.a - q.b) / (q.a - q.b - p.a + p.b), y = q.a + t * (p.a - q.a), cross = { x: q.x + t * (p.x - q.x), a: y, b: y };
        shape.push(cross);
        finish();
        shape.push(cross);
      }
      side = now;
      shape.push(p);
    }
    finish();
  }
}
