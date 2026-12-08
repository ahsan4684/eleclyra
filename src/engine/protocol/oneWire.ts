/**
 * 1-Wire target slot engine (Maxim/Dallas), driven by absolute simulation time.
 *
 * The simulator resolves the bus at ≥10µs sub-steps and the MCU exposes its pins once per sub-step, so
 * the real 1–15µs write-1 slots cannot be seen. Every 1-Wire timing is therefore multiplied by a
 * `timeScale` factor (default 10 — a real 6µs pulse becomes 60µs). Firmware written for the simulator
 * uses the same factor; the *protocol* (reset/presence, slots, ROM and function commands, CRC) is exact.
 *
 * Timing model (all values are real µs × timeScale):
 *  - reset: master low ≥ 380µs → after release the target waits 30µs, then pulls low for 120µs (presence)
 *  - write slot: the line is sampled 30µs after the falling edge (still low → 0, already released → 1)
 *  - read slot: to send a 0 the target holds the line low until 60µs after the falling edge
 */
export interface OneWireHandler {
  /** Reset pulse recognised (device returns to ROM-command state) */
  onReset(): void;
  /** Is the *next* slot one the target must transmit (master reads)? */
  expectsRead(): boolean;
  /** Master wrote a bit (LSB-first stream) */
  onBit(bit: number): void;
  /** Target transmits this bit in a read slot (1 = leave the line released) */
  txBit(): number;
}

export class OneWireTarget {
  private lineHigh = true;
  private fallT = 0;
  /** What kind of slot the last master falling edge opened */
  private slot: 'none' | 'write' | 'read' = 'none';
  private sampled = false;
  private holdLowUntil = -1;
  private presenceFrom = -1;
  private presenceUntil = -1;

  constructor(
    private readonly handler: OneWireHandler,
    private scale = 10,
  ) {}

  setScale(scale: number): void {
    this.scale = Math.max(0.5, scale);
  }

  reset(): void {
    this.lineHigh = true;
    this.slot = 'none';
    this.sampled = false;
    this.holdLowUntil = -1;
    this.presenceFrom = -1;
    this.presenceUntil = -1;
  }

  private us(v: number): number {
    return v * 1e-6 * this.scale;
  }

  /** Process one sample at absolute time `t`; returns true if the target pulls the line low. */
  step(t: number, high: boolean): boolean {
    const presencePulling = this.presenceFrom >= 0 && t >= this.presenceFrom && t < this.presenceUntil;
    if (this.presenceFrom >= 0 && t >= this.presenceUntil) {
      this.presenceFrom = -1;
      this.presenceUntil = -1;
    }
    const readPulling = t < this.holdLowUntil;
    const selfPulling = presencePulling || readPulling;

    const fell = this.lineHigh && !high;
    const rose = !this.lineHigh && high;

    if (fell && !selfPulling) {
      // Master pulled the idle line low: a slot or a reset begins
      this.fallT = t;
      this.sampled = false;
      if (this.handler.expectsRead()) {
        this.slot = 'read';
        if (this.handler.txBit() === 0) this.holdLowUntil = t + this.us(60);
      } else {
        this.slot = 'write';
      }
    } else if (rose && !selfPulling && this.slot !== 'none') {
      const lowFor = t - this.fallT;
      if (lowFor >= this.us(380)) {
        // Reset pulse released → presence pulse
        this.handler.onReset();
        this.presenceFrom = t + this.us(30);
        this.presenceUntil = this.presenceFrom + this.us(120);
        this.slot = 'none';
        this.holdLowUntil = -1;
      } else if (this.slot === 'write' && !this.sampled) {
        // Released before the sample point → a 1
        this.handler.onBit(1);
        this.sampled = true;
      }
    }

    // Write slot still held low at the sample point → a 0
    if (this.slot === 'write' && !this.sampled && !high && !selfPulling && t - this.fallT >= this.us(30)) {
      this.handler.onBit(0);
      this.sampled = true;
    }

    if (this.slot === 'read' && t >= this.holdLowUntil && high && t - this.fallT >= this.us(60)) {
      this.slot = 'none';
    }

    this.lineHigh = high;
    const nowPresence = this.presenceFrom >= 0 && t >= this.presenceFrom && t < this.presenceUntil;
    return nowPresence || t < this.holdLowUntil;
  }
}
