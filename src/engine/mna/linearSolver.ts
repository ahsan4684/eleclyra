/**
 * Preallocated dense/flat Float64Array linear solver using Gaussian elimination
 * with partial pivoting (LU factorization in-place).
 * Zero heap allocations per solve() call after construction.
 */
export class LinearSystem {
  public size: number;
  public matrix: Float64Array;
  public rhs: Float64Array;
  public solution: Float64Array;
  private capacity: number;

  constructor(initialCapacity = 64) {
    this.size = 0;
    this.capacity = Math.max(8, initialCapacity);
    this.matrix = new Float64Array(this.capacity * this.capacity);
    this.rhs = new Float64Array(this.capacity);
    this.solution = new Float64Array(this.capacity);
  }

  reset(size: number): void {
    this.size = size;
    if (size > this.capacity) {
      this.capacity = Math.max(size * 2, 32);
      this.matrix = new Float64Array(this.capacity * this.capacity);
      this.rhs = new Float64Array(this.capacity);
      this.solution = new Float64Array(this.capacity);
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
   * Solves A * x = b in-place (destroys matrix & rhs contents, writes result to this.solution).
   * Returns true if well-conditioned, false if singular/degenerate.
   */
  solve(): boolean {
    const n = this.size;
    if (n === 0) return true;
    const A = this.matrix;
    const b = this.rhs;
    const x = this.solution;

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

      if (maxRow !== k) {
        const rowK = k * n;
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

      const pivot = A[k * n + k]!;
      const invPivot = 1.0 / pivot;
      const rowK = k * n;

      for (let i = k + 1; i < n; i++) {
        const rowI = i * n;
        const factor = A[rowI + k]! * invPivot;
        if (factor === 0) continue;
        A[rowI + k] = 0;
        for (let j = k + 1; j < n; j++) {
          A[rowI + j] = A[rowI + j]! - factor * A[rowK + j]!;
        }
        b[i] = b[i]! - factor * b[k]!;
      }
    }

    // Back substitution
    for (let i = n - 1; i >= 0; i--) {
      let sum = b[i]!;
      const rowI = i * n;
      for (let j = i + 1; j < n; j++) {
        sum -= A[rowI + j]! * x[j]!;
      }
      const diag = A[rowI + i]!;
      if (Math.abs(diag) < 1e-15 || !Number.isFinite(sum)) {
        return false;
      }
      x[i] = sum / diag;
    }

    return true;
  }
}
