/**
 * Preallocated dense/flat Float64Array linear solver using Gaussian elimination
 * with partial pivoting (LU factorization in-place).
 * Zero heap allocations per solve() call after construction.
 * Note: solve() may swap `matrix` with the factor buffer; re-read it (or call reset) before stamping again.
 */
export class LinearSystem {
  public size: number;
  public matrix: Float64Array;
  public rhs: Float64Array;
  public solution: Float64Array;
  private capacity: number;
  /** LU factors of the last solved matrix, and a copy of that matrix to detect an unchanged system */
  private lu: Float64Array;
  private lastMatrix: Float64Array;
  private pivots: Int32Array;
  private pivotCols: Int32Array;
  private factoredSize = -1;

  constructor(initialCapacity = 64) {
    this.size = 0;
    this.capacity = Math.max(8, initialCapacity);
    this.matrix = new Float64Array(this.capacity * this.capacity);
    this.rhs = new Float64Array(this.capacity);
    this.solution = new Float64Array(this.capacity);
    this.lu = new Float64Array(this.capacity * this.capacity);
    this.lastMatrix = new Float64Array(this.capacity * this.capacity);
    this.pivots = new Int32Array(this.capacity);
    this.pivotCols = new Int32Array(this.capacity);
  }

  reset(size: number): void {
    this.size = size;
    if (size > this.capacity) {
      this.capacity = Math.max(size * 2, 32);
      this.matrix = new Float64Array(this.capacity * this.capacity);
      this.rhs = new Float64Array(this.capacity);
      this.solution = new Float64Array(this.capacity);
      this.lu = new Float64Array(this.capacity * this.capacity);
      this.lastMatrix = new Float64Array(this.capacity * this.capacity);
      this.pivots = new Int32Array(this.capacity);
      this.pivotCols = new Int32Array(this.capacity);
      this.factoredSize = -1;
    } else {
      this.matrix.fill(0, 0, size * size);
      this.rhs.fill(0, 0, size);
      this.solution.fill(0, 0, size);
    }
  }

  addMatrix(row: number, col: number, value: number): void {
    if (row < 0 || col < 0 || row >= this.size || col >= this.size) return;
    this.matrix[row * this.size + col] = (this.matrix[row * this.size + col] ?? 0) + value;
  }

  addRhs(row: number, value: number): void {
    if (row < 0 || row >= this.size) return;
    this.rhs[row] = (this.rhs[row] ?? 0) + value;
  }

  /**
   * Solves A * x = b (destroys matrix & rhs contents, writes result to this.solution).
   * Returns true if well-conditioned, false if singular/degenerate.
   *
   * The LU factors of the last matrix are kept: when the stamped matrix is unchanged (linear circuits
   * between switching events) only the right-hand side is solved again. The replay performs the same
   * floating-point operations in the same order, so the result is bit-identical to a full solve.
   */
  solve(): boolean {
    const n = this.size;
    if (n === 0) return true;

    if (this.matchesLast(n)) {
      this.replayRhs(n);
    } else {
      if (!this.factor(n)) return false;
    }
    return this.backSubstitute(n);
  }

  private matchesLast(n: number): boolean {
    if (this.factoredSize !== n) return false;
    const A = this.matrix;
    const last = this.lastMatrix;
    const len = n * n;
    for (let i = 0; i < len; i++) {
      if (A[i] !== last[i]) return false;
    }
    return true;
  }

  private replayRhs(n: number): void {
    const F = this.lu;
    const b = this.rhs;
    const pivots = this.pivots;
    for (let k = 0; k < n; k++) {
      const p = pivots[k]!;
      if (p !== k) {
        const tmpB = b[k]!;
        b[k] = b[p]!;
        b[p] = tmpB;
      }
      for (let i = k + 1; i < n; i++) {
        const factor = F[i * n + k]!;
        if (factor !== 0) b[i] = b[i]! - factor * b[k]!;
      }
    }
  }

  /** In-place Gaussian elimination with partial pivoting; multipliers are kept below the diagonal. */
  private factor(n: number): boolean {
    const A = this.matrix;
    const b = this.rhs;
    const nz = this.pivotCols;
    this.factoredSize = -1;
    this.lastMatrix.set(n * n === A.length ? A : A.subarray(0, n * n));

    for (let k = 0; k < n; k++) {
      // Partial pivoting
      let maxRow = k;
      let maxVal = Math.abs(A[k * n + k]!);
      for (let i = k + 1; i < n; i++) {
        const val = Math.abs(A[i * n + k]!);
        if (val > maxVal) {
          maxVal = val;
          maxRow = i;
        }
      }

      if (maxVal < 1e-15 || !Number.isFinite(maxVal)) {
        return false;
      }

      this.pivots[k] = maxRow;
      const rowK = k * n;
      if (maxRow !== k) {
        const rowM = maxRow * n;
        for (let j = k; j < n; j++) {
          const tmp = A[rowK + j]!;
          A[rowK + j] = A[rowM + j]!;
          A[rowM + j] = tmp;
        }
        const tmpB = b[k]!;
        b[k] = b[maxRow]!;
        b[maxRow] = tmpB;
      }

      const invPivot = 1.0 / A[rowK + k]!;

      // MNA matrices are sparse: only the non-zero columns of the pivot row change anything below it
      let count = 0;
      for (let j = k + 1; j < n; j++) {
        if (A[rowK + j] !== 0) nz[count++] = j;
      }

      for (let i = k + 1; i < n; i++) {
        const rowI = i * n;
        const factor = A[rowI + k]! * invPivot;
        A[rowI + k] = factor;
        if (factor === 0) continue;
        for (let c = 0; c < count; c++) {
          const j = nz[c]!;
          A[rowI + j] = A[rowI + j]! - factor * A[rowK + j]!;
        }
        b[i] = b[i]! - factor * b[k]!;
      }
    }

    // Keep the factors; the next reset() reuses the other buffer for stamping
    const spare = this.lu;
    this.lu = A;
    this.matrix = spare;
    this.factoredSize = n;
    return true;
  }

  private backSubstitute(n: number): boolean {
    const U = this.lu;
    const b = this.rhs;
    const x = this.solution;
    for (let i = n - 1; i >= 0; i--) {
      let sum = b[i]!;
      const rowI = i * n;
      for (let j = i + 1; j < n; j++) {
        const u = U[rowI + j]!;
        if (u !== 0) sum -= u * x[j]!;
      }
      const diag = U[rowI + i]!;
      if (Math.abs(diag) < 1e-15 || !Number.isFinite(sum)) {
        return false;
      }
      x[i] = sum / diag;
    }
    return true;
  }
}
