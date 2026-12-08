/**
 * SPI target (slave), bit-level so devices can implement exact frame formats (MCP3008 start/null bits,
 * MAX6675 16-bit frames, MAX31855 32-bit frames …).
 *
 * All four SPI modes are supported. With CPHA=0 the first MISO bit is presented as soon as CS is asserted
 * and each following bit after the trailing clock edge; with CPHA=1 bits are presented on the leading edge.
 * MISO is high-impedance whenever CS is inactive.
 */
export interface SpiHandler {
  /** CS asserted: start of a new frame */
  begin(): void;
  /** A MOSI bit was latched by the target */
  sample(bit: number): void;
  /** The target must present its next MISO bit (called before the first sample for CPHA=0) */
  nextBit(): number;
  /** CS released: end of frame */
  end?(): void;
}

export class SpiTarget {
  private csActive = false;
  private prevSck = false;
  private prevCs = true;
  private miso: 0 | 1 = 1;

  constructor(
    private readonly handler: SpiHandler,
    private readonly cpol: 0 | 1 = 0,
    private readonly cpha: 0 | 1 = 0,
  ) {}

  reset(): void {
    this.csActive = false;
    this.prevCs = true;
    this.prevSck = this.cpol === 1;
    this.miso = 1;
  }

  /**
   * Process one bus sample. `csHigh` = CS pin level (idle high). Returns the MISO level to drive,
   * or `null` for high-impedance.
   */
  step(csHigh: boolean, sck: boolean, mosi: boolean): 0 | 1 | null {
    if (!csHigh && this.prevCs) {
      // CS falling: new frame
      this.csActive = true;
      this.prevSck = sck;
      this.handler.begin();
      if (this.cpha === 0) this.miso = this.handler.nextBit() ? 1 : 0;
      else this.miso = 1;
    } else if (csHigh && !this.prevCs) {
      if (this.csActive) this.handler.end?.();
      this.csActive = false;
    }

    if (this.csActive) {
      const idle = this.cpol === 1;
      const leading = this.prevSck === idle && sck !== idle;
      const trailing = this.prevSck !== idle && sck === idle;
      if (this.cpha === 0) {
        if (leading) this.handler.sample(mosi ? 1 : 0);
        else if (trailing) this.miso = this.handler.nextBit() ? 1 : 0;
      } else {
        if (leading) this.miso = this.handler.nextBit() ? 1 : 0;
        else if (trailing) this.handler.sample(mosi ? 1 : 0);
      }
    }

    this.prevSck = sck;
    this.prevCs = csHigh;
    return this.csActive ? this.miso : null;
  }
}

/** Helper handler for fixed output frames: shifts out `bits` MSB-first and ignores MOSI. */
export class FrameOutHandler implements SpiHandler {
  private idx = 0;
  constructor(private readonly makeFrame: () => { value: number; bits: number }) {}
  private frame = { value: 0, bits: 16 };
  begin(): void {
    this.frame = this.makeFrame();
    this.idx = 0;
  }
  sample(): void {}
  nextBit(): number {
    if (this.idx >= this.frame.bits) return 0;
    const bit = Math.floor(this.frame.value / 2 ** (this.frame.bits - 1 - this.idx)) % 2;
    this.idx++;
    return bit;
  }
}
