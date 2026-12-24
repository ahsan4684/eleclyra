/**
 * A tiny stand-in for CanvasRenderingContext2D that records SVG instead of pixels, so the SVG export uses the same
 * drawing code as the screen. Covers the calls the schematic renderer makes; transforms must be translate, rotate and
 * uniform scale.
 */

interface State {
  /** matrix a b c d e f */
  m: [number, number, number, number, number, number];
  fillStyle: string | SvgGradient;
  strokeStyle: string | SvgGradient;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  lineDashOffset: number;
  dash: number[];
  globalAlpha: number;
  font: string;
  textAlign: string;
  textBaseline: string;
}

export class SvgGradient {
  readonly stops: Array<[number, string]> = [];
  constructor(readonly tag: 'radialGradient' | 'linearGradient', readonly attrs: Record<string, number>, readonly id: string) {}
  addColorStop(offset: number, color: string): void {
    this.stops.push([offset, color]);
  }
}

/** Escapes text for XML and drops characters an SVG file may not contain at all. */
export function xml(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const r2 = (n: number) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : 0);

export class SvgContext {
  private state: State = {
    m: [1, 0, 0, 1, 0, 0],
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    lineDashOffset: 0,
    dash: [],
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
  };
  private stack: State[] = [];
  private path = '';
  private open = false;
  private body: string[] = [];
  private gradients: SvgGradient[] = [];

  get fillStyle() { return this.state.fillStyle; }
  set fillStyle(v) { this.state.fillStyle = v; }
  get strokeStyle() { return this.state.strokeStyle; }
  set strokeStyle(v) { this.state.strokeStyle = v; }
  get lineWidth() { return this.state.lineWidth; }
  set lineWidth(v) { this.state.lineWidth = v; }
  get lineCap() { return this.state.lineCap; }
  set lineCap(v) { this.state.lineCap = v; }
  get lineJoin() { return this.state.lineJoin; }
  set lineJoin(v) { this.state.lineJoin = v; }
  get lineDashOffset() { return this.state.lineDashOffset; }
  set lineDashOffset(v) { this.state.lineDashOffset = v; }
  get globalAlpha() { return this.state.globalAlpha; }
  set globalAlpha(v) { this.state.globalAlpha = v; }
  get font() { return this.state.font; }
  set font(v) { this.state.font = v; }
  get textAlign() { return this.state.textAlign; }
  set textAlign(v) { this.state.textAlign = v; }
  get textBaseline() { return this.state.textBaseline; }
  set textBaseline(v) { this.state.textBaseline = v; }

  save(): void {
    this.stack.push({ ...this.state, m: [...this.state.m], dash: [...this.state.dash] });
  }
  restore(): void {
    this.state = this.stack.pop() ?? this.state;
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.state.m = [a, b, c, d, e, f];
  }
  translate(x: number, y: number): void {
    const [a, b, c, d, e, f] = this.state.m;
    this.state.m = [a, b, c, d, e + a * x + c * y, f + b * x + d * y];
  }
  scale(x: number, y: number): void {
    const [a, b, c, d, e, f] = this.state.m;
    this.state.m = [a * x, b * x, c * y, d * y, e, f];
  }
  rotate(angle: number): void {
    const [a, b, c, d, e, f] = this.state.m;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    this.state.m = [a * cos + c * sin, b * cos + d * sin, c * cos - a * sin, d * cos - b * sin, e, f];
  }

  private pt(x: number, y: number): string {
    const [a, b, c, d, e, f] = this.state.m;
    return `${r2(a * x + c * y + e)} ${r2(b * x + d * y + f)}`;
  }
  private get factor(): number {
    return Math.hypot(this.state.m[0], this.state.m[1]);
  }

  setLineDash(dash: number[]): void {
    this.state.dash = [...dash];
  }

  beginPath(): void {
    this.path = '';
    this.open = false;
  }
  moveTo(x: number, y: number): void {
    this.path += `M${this.pt(x, y)}`;
    this.open = true;
  }
  lineTo(x: number, y: number): void {
    this.path += `${this.open ? 'L' : 'M'}${this.pt(x, y)}`;
    this.open = true;
  }
  closePath(): void {
    if (this.open) this.path += 'Z';
  }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
    if (!this.open) this.moveTo(cx, cy);
    this.path += `Q${this.pt(cx, cy)} ${this.pt(x, y)}`;
  }
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void {
    if (!this.open) this.moveTo(c1x, c1y);
    this.path += `C${this.pt(c1x, c1y)} ${this.pt(c2x, c2y)} ${this.pt(x, y)}`;
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, rotation: number, start: number, end: number, ccw = false): void {
    const full = Math.PI * 2;
    const raw = ccw ? start - end : end - start;
    let sweep = raw >= full ? full : ((raw % full) + full) % full;
    if (ccw) sweep = -sweep;
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    const at = (t: number): [number, number] => {
      const x = rx * Math.cos(t);
      const y = ry * Math.sin(t);
      return [cx + x * cos - y * sin, cy + x * sin + y * cos];
    };
    this.lineTo(...at(start));
    if (sweep === 0) return;
    const k = this.factor;
    const turn = (Math.atan2(this.state.m[1], this.state.m[0]) + rotation) * (180 / Math.PI);
    // SVG cannot draw a whole circle as one arc: cut it into pieces no longer than half a turn
    const pieces = Math.max(1, Math.ceil(Math.abs(sweep) / Math.PI - 1e-9));
    for (let i = 1; i <= pieces; i++) {
      this.path += `A${r2(rx * k)} ${r2(ry * k)} ${r2(turn)} 0 ${sweep > 0 ? 1 : 0} ${this.pt(...at(start + (sweep * i) / pieces))}`;
    }
  }
  arc(cx: number, cy: number, r: number, start: number, end: number, ccw = false): void {
    this.ellipse(cx, cy, r, r, 0, start, end, ccw);
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }
  roundRect(x: number, y: number, w: number, h: number, radii: number | number[] = 0): void {
    const list = typeof radii === 'number' ? [radii] : radii;
    const [tl = 0, tr = tl, br = tl, bl = tr] = list;
    const fit = (v: number) => Math.max(0, Math.min(v, Math.abs(w) / 2, Math.abs(h) / 2));
    const q = Math.PI / 2;
    this.moveTo(x + fit(tl), y);
    this.arc(x + w - fit(tr), y + fit(tr), fit(tr), -q, 0);
    this.arc(x + w - fit(br), y + h - fit(br), fit(br), 0, q);
    this.arc(x + fit(bl), y + h - fit(bl), fit(bl), q, 2 * q);
    this.arc(x + fit(tl), y + fit(tl), fit(tl), 2 * q, 3 * q);
    this.closePath();
  }

  private paint(style: string | SvgGradient): string {
    return style instanceof SvgGradient ? `url(#${style.id})` : xml(String(style));
  }
  private alpha(): string {
    return this.state.globalAlpha < 1 ? ` opacity="${r2(this.state.globalAlpha)}"` : '';
  }
  private strokeAttrs(): string {
    const s = this.state;
    const k = this.factor;
    let out = `fill="none" stroke="${this.paint(s.strokeStyle)}" stroke-width="${r2(s.lineWidth * k)}"`;
    if (s.lineCap !== 'butt') out += ` stroke-linecap="${s.lineCap}"`;
    if (s.lineJoin !== 'miter') out += ` stroke-linejoin="${s.lineJoin}"`;
    if (s.dash.length > 0) {
      out += ` stroke-dasharray="${s.dash.map((d) => r2(d * k)).join(' ')}"`;
      if (s.lineDashOffset) out += ` stroke-dashoffset="${r2(s.lineDashOffset * k)}"`;
    }
    return out + this.alpha();
  }

  fill(): void {
    if (this.path) this.body.push(`<path d="${this.path}" fill="${this.paint(this.state.fillStyle)}"${this.alpha()}/>`);
  }
  stroke(): void {
    if (this.path) this.body.push(`<path d="${this.path}" ${this.strokeAttrs()}/>`);
  }

  private rectPath(x: number, y: number, w: number, h: number): string {
    return `M${this.pt(x, y)}L${this.pt(x + w, y)}L${this.pt(x + w, y + h)}L${this.pt(x, y + h)}Z`;
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.body.push(`<path d="${this.rectPath(x, y, w, h)}" fill="${this.paint(this.state.fillStyle)}"${this.alpha()}/>`);
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.body.push(`<path d="${this.rectPath(x, y, w, h)}" ${this.strokeAttrs()}/>`);
  }

  private parseFont(): { size: number; weight: string; style: string; family: string } {
    const m = /^(.*?)(\d*\.?\d+)px(?:\/\S+)?\s+(.+)$/.exec(this.state.font.trim());
    const lead = m?.[1] ?? '';
    return {
      size: m ? Number(m[2]) : 10,
      weight: /\b(bold|bolder|[1-9]00)\b/.exec(lead)?.[1] ?? 'normal',
      style: /\bitalic\b/.test(lead) ? 'italic' : 'normal',
      family: m?.[3] ?? 'sans-serif',
    };
  }

  measureText(text: string): { width: number } {
    return { width: text.length * this.parseFont().size * 0.6 };
  }

  fillText(text: string, x: number, y: number): void {
    const f = this.parseFont();
    const [a, b, c, d] = this.state.m;
    const [e = '0', g = '0'] = this.pt(x, y).split(' ');
    const anchor = this.state.textAlign === 'center' ? 'middle' : /right|end/.test(this.state.textAlign) ? 'end' : 'start';
    const baseline =
      this.state.textBaseline === 'middle'
        ? 'central'
        : this.state.textBaseline === 'top' || this.state.textBaseline === 'hanging'
          ? 'hanging'
          : this.state.textBaseline === 'bottom'
            ? 'text-after-edge'
            : 'alphabetic';
    this.body.push(
      `<text transform="matrix(${r2(a)} ${r2(b)} ${r2(c)} ${r2(d)} ${e} ${g})" font-family="${xml(f.family)}" font-size="${f.size}"` +
        ` font-weight="${f.weight}" font-style="${f.style}" text-anchor="${anchor}" dominant-baseline="${baseline}"` +
        ` fill="${this.paint(this.state.fillStyle)}"${this.alpha()} xml:space="preserve">${xml(text)}</text>`,
    );
  }

  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): SvgGradient {
    const k = this.factor;
    const [fx = 0, fy = 0] = this.pt(x0, y0).split(' ').map(Number);
    const [cx = 0, cy = 0] = this.pt(x1, y1).split(' ').map(Number);
    return this.gradient('radialGradient', { fx, fy, fr: r2(r0 * k), cx, cy, r: r2(r1 * k) });
  }
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): SvgGradient {
    const [ax = 0, ay = 0] = this.pt(x0, y0).split(' ').map(Number);
    const [bx = 0, by = 0] = this.pt(x1, y1).split(' ').map(Number);
    return this.gradient('linearGradient', { x1: ax, y1: ay, x2: bx, y2: by });
  }
  private gradient(tag: SvgGradient['tag'], attrs: Record<string, number>): SvgGradient {
    const g = new SvgGradient(tag, attrs, `g${this.gradients.length}`);
    this.gradients.push(g);
    return g;
  }

  // The screen's dot grid is a bitmap tile and its glows are bitmap sprites: a vector drawing leaves both out.
  createPattern(): null {
    return null;
  }
  drawImage(): void {}

  toSvg(width: number, height: number): string {
    const defs = this.gradients.map((g) => {
      const attrs = Object.entries(g.attrs).map(([k, v]) => `${k}="${v}"`).join(' ');
      const stops = g.stops.map(([o, c]) => `<stop offset="${o}" stop-color="${xml(c)}"/>`).join('');
      return `<${g.tag} id="${g.id}" gradientUnits="userSpaceOnUse" ${attrs}>${stops}</${g.tag}>`;
    });
    return [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="${r2(width)}" height="${r2(height)}" viewBox="0 0 ${r2(width)} ${r2(height)}">`,
      ...(defs.length > 0 ? [`<defs>${defs.join('')}</defs>`] : []),
      ...this.body,
      '</svg>',
      '',
    ].join('\n');
  }
}
