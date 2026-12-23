import type { LogicValue } from '../../types.ts';
import { clamp, num, type ProtocolContext } from '../types.ts';
import { I2cRegisterDevice } from './i2cBase.ts';

/**
 * BMP280 / BME280 environmental sensors.
 *
 * Registers, power-on defaults, oversampling resolution, forced/normal modes, standby timing, the IIR
 * filter and the status bits follow the Bosch datasheets. The *raw ADC values* are produced by numerically
 * inverting Bosch's published floating-point compensation formulas against the part's calibration
 * constants, so the standard compensation code that real firmware libraries run recovers the
 * temperature / pressure / humidity configured on the part.
 */

// Typical calibration set (the example values from the BMP280 datasheet) + plausible BME280 humidity set
export const BOSCH_CAL = {
  T1: 27504,
  T2: 26435,
  T3: -1000,
  P1: 36477,
  P2: -10685,
  P3: 3024,
  P4: 2855,
  P5: 140,
  P6: -7,
  P7: 15500,
  P8: -14600,
  P9: 6000,
  H1: 75,
  H2: 367,
  H3: 0,
  H4: 317,
  H5: 50,
  H6: 30,
} as const;

/** Datasheet §8.2 floating-point temperature compensation. Returns { tFine, tempC } */
export function boschCompensateTemp(adcT: number, c = BOSCH_CAL): { tFine: number; tempC: number } {
  const var1 = (adcT / 16384.0 - c.T1 / 1024.0) * c.T2;
  const var2 = (adcT / 131072.0 - c.T1 / 8192.0) ** 2 * c.T3;
  const tFine = var1 + var2;
  return { tFine, tempC: tFine / 5120.0 };
}

/** Datasheet §8.2 floating-point pressure compensation → Pa */
export function boschCompensatePressure(adcP: number, tFine: number, c = BOSCH_CAL): number {
  let var1 = tFine / 2.0 - 64000.0;
  let var2 = (var1 * var1 * c.P6) / 32768.0;
  var2 = var2 + var1 * c.P5 * 2.0;
  var2 = var2 / 4.0 + c.P4 * 65536.0;
  var1 = ((c.P3 * var1 * var1) / 524288.0 + c.P2 * var1) / 524288.0;
  var1 = (1.0 + var1 / 32768.0) * c.P1;
  if (var1 === 0) return 0;
  let p = 1048576.0 - adcP;
  p = ((p - var2 / 4096.0) * 6250.0) / var1;
  var1 = (c.P9 * p * p) / 2147483648.0;
  var2 = (p * c.P8) / 32768.0;
  return p + (var1 + var2 + c.P7) / 16.0;
}

/** BME280 datasheet §4.2.3 floating-point humidity compensation → %RH */
export function boschCompensateHumidity(adcH: number, tFine: number, c = BOSCH_CAL): number {
  let v = tFine - 76800.0;
  v =
    (adcH - (c.H4 * 64.0 + (c.H5 / 16384.0) * v)) *
    ((c.H2 / 65536.0) * (1.0 + (c.H6 / 67108864.0) * v * (1.0 + (c.H3 / 67108864.0) * v)));
  v = v * (1.0 - (c.H1 * v) / 524288.0);
  return clamp(v, 0, 100);
}

/** Integer bisection of a monotonic function over [lo, hi] to the nearest raw code */
function solveRaw(f: (raw: number) => number, target: number, lo: number, hi: number, increasing: boolean): number {
  let a = lo;
  let b = hi;
  while (b - a > 1) {
    const m = Math.floor((a + b) / 2);
    const above = f(m) > target;
    if (above === increasing) b = m;
    else a = m;
  }
  return Math.abs(f(a) - target) <= Math.abs(f(b) - target) ? a : b;
}

export const rawFromTemp = (tempC: number): number =>
  solveRaw((r) => boschCompensateTemp(r).tempC, clamp(tempC, -40, 85), 0, 1048575, true);
export const rawFromPressure = (pa: number, tFine: number): number =>
  solveRaw((r) => boschCompensatePressure(r, tFine), clamp(pa, 30000, 110000), 0, 1048575, false);
export const rawFromHumidity = (rh: number, tFine: number): number =>
  solveRaw((r) => boschCompensateHumidity(r, tFine), clamp(rh, 0.5, 99.5), 0, 65535, true);

const OSRS_MULT = [0, 1, 2, 4, 8, 16, 16, 16];
const T_STANDBY_MS = [0.5, 62.5, 125, 250, 500, 1000, 2000, 4000]; // BMP280 (BME280: 10 / 20 ms for codes 6/7)
const T_STANDBY_BME_MS = [0.5, 62.5, 125, 250, 500, 1000, 10, 20];
const IIR_COEF = [1, 2, 4, 8, 16, 16, 16, 16];

export class BoschEnvDevice extends I2cRegisterDevice {
  private readonly isBme: boolean;
  private ctrlHum = 0;
  private ctrlMeas = 0;
  private config = 0;
  private rawP = 0x80000;
  private rawT = 0x80000;
  private rawH = 0x8000;
  private measuring = false;
  private measEnd = 0;
  private nextStart = 0;
  private imUpdateUntil = 0;
  private hasFiltered = false;
  private filtP = 0;
  private filtT = 0;
  private filtH = 0;
  private pending = { p: 0, t: 0, h: 0 };

  constructor(chip: 'bmp280' | 'bme280') {
    super();
    this.isBme = chip === 'bme280';
  }

  protected address(ctx: ProtocolContext): number {
    return 0x76 | (ctx.high('sdo') ? 1 : 0);
  }

  protected powerOn(ctx: ProtocolContext): void {
    this.resetRegisters();
    // NVM image copy takes ~2 ms after power-on: status.im_update = 1
    this.imUpdateUntil = ctx.t + 0.002;
  }

  private resetRegisters(): void {
    this.ctrlHum = 0;
    this.ctrlMeas = 0;
    this.config = 0;
    this.rawP = 0x80000;
    this.rawT = 0x80000;
    this.rawH = 0x8000;
    this.measuring = false;
    this.hasFiltered = false;
    this.ptr = 0;
  }

  private get mode(): number {
    return this.ctrlMeas & 3;
  }
  private get osrsT(): number {
    return (this.ctrlMeas >> 5) & 7;
  }
  private get osrsP(): number {
    return (this.ctrlMeas >> 2) & 7;
  }
  private get osrsH(): number {
    return this.ctrlHum & 7;
  }

  private measurementMs(): number {
    let ms = 1.25;
    if (this.osrsT) ms += 2.3 * OSRS_MULT[this.osrsT]!;
    if (this.osrsP) ms += 2.3 * OSRS_MULT[this.osrsP]! + 0.575;
    if (this.isBme && this.osrsH) ms += 2.3 * OSRS_MULT[this.osrsH]! + 0.575;
    return ms;
  }

  private startMeasurement(ctx: ProtocolContext): void {
    this.measuring = true;
    this.measEnd = ctx.t + this.measurementMs() * 1e-3;
    const tempC = num(ctx.props.tempC, 25);
    const pa = num(ctx.props.pressureHPa, 1013.25) * 100;
    const rh = num(ctx.props.humidityPct, 45);
    const rawT = rawFromTemp(tempC);
    const tFine = boschCompensateTemp(rawT).tFine;
    this.pending = {
      t: rawT,
      p: rawFromPressure(pa, tFine),
      h: this.isBme ? rawFromHumidity(rh, tFine) : 0,
    };
  }

  private finishMeasurement(ctx: ProtocolContext): void {
    this.measuring = false;
    const coef = IIR_COEF[(this.config >> 2) & 7]!;
    const filt = (old: number, nw: number) => (coef <= 1 || !this.hasFiltered ? nw : Math.round((old * (coef - 1) + nw) / coef));
    // Output resolution depends on oversampling: osrs 1 → 16 bit … osrs 5 → 20 bit (temp/press)
    const trunc = (v: number, osrs: number): number => {
      if (osrs === 0) return 0x80000;
      const bits = coef > 1 ? 20 : 15 + osrs;
      const drop = Math.max(0, 20 - Math.min(20, bits));
      return Math.floor(v / 2 ** drop) * 2 ** drop;
    };
    if (this.osrsT) {
      this.filtT = filt(this.filtT, this.pending.t);
      this.rawT = trunc(this.filtT, this.osrsT);
    } else this.rawT = 0x80000;
    if (this.osrsP) {
      this.filtP = filt(this.filtP, this.pending.p);
      this.rawP = trunc(this.filtP, this.osrsP);
    } else this.rawP = 0x80000;
    if (this.isBme) {
      if (this.osrsH) {
        this.filtH = filt(this.filtH, this.pending.h);
        this.rawH = Math.round(this.filtH);
      } else this.rawH = 0x8000;
    }
    this.hasFiltered = true;
    if (this.mode === 3) {
      const sb = (this.isBme ? T_STANDBY_BME_MS : T_STANDBY_MS)[(this.config >> 5) & 7]!;
      this.nextStart = ctx.t + sb * 1e-3;
    } else {
      // forced mode returns to sleep after the measurement
      this.ctrlMeas &= ~3;
    }
  }

  protected override tick(ctx: ProtocolContext): void {
    if (this.measuring && ctx.t >= this.measEnd) this.finishMeasurement(ctx);
    if (!this.measuring && this.mode === 3 && ctx.t >= this.nextStart) this.startMeasurement(ctx);
  }

  private cal16(v: number): [number, number] {
    const u = v & 0xffff;
    return [u & 0xff, u >> 8];
  }

  protected readReg(reg: number): number {
    const c = BOSCH_CAL;
    if (reg >= 0x88 && reg <= 0x9f) {
      const words = [c.T1, c.T2, c.T3, c.P1, c.P2, c.P3, c.P4, c.P5, c.P6, c.P7, c.P8, c.P9];
      const w = words[(reg - 0x88) >> 1]!;
      return this.cal16(w)[(reg - 0x88) & 1]!;
    }
    if (this.isBme) {
      if (reg === 0xa1) return c.H1;
      if (reg >= 0xe1 && reg <= 0xe7) {
        const h4 = c.H4 & 0xfff;
        const h5 = c.H5 & 0xfff;
        const table: Record<number, number> = {
          0xe1: c.H2 & 0xff,
          0xe2: (c.H2 >> 8) & 0xff,
          0xe3: c.H3,
          0xe4: (h4 >> 4) & 0xff,
          0xe5: (h4 & 0xf) | ((h5 & 0xf) << 4),
          0xe6: (h5 >> 4) & 0xff,
          0xe7: c.H6 & 0xff,
        };
        return table[reg]!;
      }
    }
    switch (reg) {
      case 0xd0:
        return this.isBme ? 0x60 : 0x58;
      case 0xf2:
        return this.isBme ? this.ctrlHum : 0;
      case 0xf3: {
        const im = this.now < this.imUpdateUntil ? 1 : 0;
        return (this.measuring ? 0x08 : 0) | im;
      }
      case 0xf4:
        return this.ctrlMeas;
      case 0xf5:
        return this.config;
      case 0xf7:
        return (this.rawP >> 12) & 0xff;
      case 0xf8:
        return (this.rawP >> 4) & 0xff;
      case 0xf9:
        return (this.rawP & 0xf) << 4;
      case 0xfa:
        return (this.rawT >> 12) & 0xff;
      case 0xfb:
        return (this.rawT >> 4) & 0xff;
      case 0xfc:
        return (this.rawT & 0xf) << 4;
      case 0xfd:
        return this.isBme ? (this.rawH >> 8) & 0xff : 0x80;
      case 0xfe:
        return this.isBme ? this.rawH & 0xff : 0x00;
      default:
        return 0;
    }
  }

  private pendingCtx: ProtocolContext | null = null;

  /** Multi-byte writes are register / value pairs (datasheet 5.2.1); only reads auto-increment */
  protected override i2cWrite(byte: number, index: number): boolean {
    if (index % 2 === 0) this.ptr = byte;
    else this.writeReg(this.ptr, byte);
    return true;
  }

  protected override run(ctx: ProtocolContext): Record<string, LogicValue> {
    this.pendingCtx = ctx;
    return super.run(ctx);
  }

  protected writeReg(reg: number, value: number): void {
    const ctx = this.pendingCtx;
    switch (reg) {
      case 0xe0:
        if (value === 0xb6) {
          this.resetRegisters();
          this.imUpdateUntil = this.now + 0.002;
        }
        break;
      case 0xf2:
        if (this.isBme) this.ctrlHum = value & 7; // takes effect with the next write to ctrl_meas
        break;
      case 0xf4: {
        const prevMode = this.mode;
        this.ctrlMeas = value & 0xff;
        const m = this.mode;
        if (ctx && !this.measuring) {
          if (m === 1 || m === 2) {
            this.ctrlMeas = (this.ctrlMeas & ~3) | 1; // forced
            this.startMeasurement(ctx);
          } else if (m === 3 && prevMode !== 3) {
            this.startMeasurement(ctx);
          }
        }
        break;
      }
      case 0xf5:
        // config is only writable in sleep mode
        if (this.mode === 0) this.config = value & 0xfc;
        break;
      default:
        break;
    }
  }
}
