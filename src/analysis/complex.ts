/** Dense complex linear system (Gaussian elimination with partial pivoting) for the AC analysis. */
export class ComplexSystem {
  readonly size: number;
  private are: Float64Array;
  private aim: Float64Array;
  private bre: Float64Array;
  private bim: Float64Array;
  readonly re: Float64Array;
  readonly im: Float64Array;

  constructor(size: number) {
    this.size = size;
    this.are = new Float64Array(size * size);
    this.aim = new Float64Array(size * size);
    this.bre = new Float64Array(size);
    this.bim = new Float64Array(size);
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
  }

  clear(): void {
    this.are.fill(0);
    this.aim.fill(0);
    this.bre.fill(0);
    this.bim.fill(0);
  }

  /** Adds `re + j·im` to A[row][col]; negative indices (ground) are ignored. */
  add(row: number, col: number, re: number, im = 0): void {
    if (row < 0 || col < 0) return;
    const k = row * this.size + col;
    this.are[k] = this.are[k]! + re;
    this.aim[k] = this.aim[k]! + im;
  }

  addRhs(row: number, re: number, im = 0): void {
    if (row < 0) return;
    this.bre[row] = this.bre[row]! + re;
    this.bim[row] = this.bim[row]! + im;
  }

  /** Solves in place into `re` / `im`. Returns false for a singular matrix. */
  solve(): boolean {
    const n = this.size;
    const { are, aim, bre, bim, re, im } = this;
    for (let k = 0; k < n; k++) {
      let p = k;
      let best = Math.abs(are[k * n + k]!) + Math.abs(aim[k * n + k]!);
      for (let i = k + 1; i < n; i++) {
        const mag = Math.abs(are[i * n + k]!) + Math.abs(aim[i * n + k]!);
        if (mag > best) {
          best = mag;
          p = i;
        }
      }
      if (!(best > 1e-18) || !Number.isFinite(best)) return false;
      if (p !== k) {
        for (const m of [are, aim]) {
          for (let j = k; j < n; j++) {
            const t = m[k * n + j]!;
            m[k * n + j] = m[p * n + j]!;
            m[p * n + j] = t;
          }
        }
        for (const v of [bre, bim]) {
          const t = v[k]!;
          v[k] = v[p]!;
          v[p] = t;
        }
      }
      const pr = are[k * n + k]!;
      const pi = aim[k * n + k]!;
      const d = pr * pr + pi * pi;
      for (let i = k + 1; i < n; i++) {
        const xr = are[i * n + k]!;
        const xi = aim[i * n + k]!;
        if (xr === 0 && xi === 0) continue;
        const fr = (xr * pr + xi * pi) / d;
        const fi = (xi * pr - xr * pi) / d;
        for (let j = k + 1; j < n; j++) {
          const ur = are[k * n + j]!;
          const ui = aim[k * n + j]!;
          if (ur === 0 && ui === 0) continue;
          are[i * n + j] = are[i * n + j]! - (fr * ur - fi * ui);
          aim[i * n + j] = aim[i * n + j]! - (fr * ui + fi * ur);
        }
        const br = bre[k]!;
        const bi = bim[k]!;
        bre[i] = bre[i]! - (fr * br - fi * bi);
        bim[i] = bim[i]! - (fr * bi + fi * br);
      }
    }
    for (let i = n - 1; i >= 0; i--) {
      let sr = bre[i]!;
      let si = bim[i]!;
      for (let j = i + 1; j < n; j++) {
        const ur = are[i * n + j]!;
        const ui = aim[i * n + j]!;
        sr -= ur * re[j]! - ui * im[j]!;
        si -= ur * im[j]! + ui * re[j]!;
      }
      const pr = are[i * n + i]!;
      const pi = aim[i * n + i]!;
      const d = pr * pr + pi * pi;
      re[i] = (sr * pr + si * pi) / d;
      im[i] = (si * pr - sr * pi) / d;
    }
    return true;
  }
}
