/**
 * I2C target (slave) state machine, written against sampled SCL/SDA levels.
 *
 * Implements: START / repeated START / STOP detection, 7-bit address match with ACK/NACK, master-write
 * data bytes (each ACKed or NACKed by the device), master-read data bytes MSB-first with master ACK/NACK
 * handling. SDA is driven open-drain: `step()` returns true when the device pulls SDA low.
 *
 * Timing rules follow the I2C spec: the device changes SDA only while SCL is low (ACK is asserted after
 * the falling edge of the 8th clock and released after the falling edge of the 9th; read-data bits change
 * after each falling edge), and samples SDA on SCL rising edges.
 */
export interface I2cHandler {
  /** Does this device respond to the 7-bit address? */
  matches(addr7: number): boolean;
  /** Master wrote a data byte (`index` counts from 0 after the address byte). Return true to ACK. */
  write(byte: number, index: number): boolean;
  /** The device must supply the next byte for a master read. */
  read(): number;
  /** Master ACKed (true) or NACKed (false) the byte we just sent. */
  readDone?(masterAcked: boolean): void;
  /** START (or repeated START) condition seen */
  start?(repeated: boolean): void;
  /** Address was ACKed; `read` is the R/W bit */
  addressed?(read: boolean): void;
  /** STOP condition seen */
  stop?(): void;
}

type Phase = 'idle' | 'addr' | 'write' | 'read' | 'ignore';

export class I2cTarget {
  private prevScl = true;
  private prevSda = true;
  private active = false;
  private phase: Phase = 'idle';
  /** SCL rising edges seen in the current byte (0..9) */
  private bits = 0;
  private shift = 0;
  private ackDecision = false;
  /** Phase to enter after the current byte's ACK slot completes */
  private nextPhase: Phase = 'ignore';
  private byteIndex = 0;
  private txByte = 0xff;
  private txBitIdx = 0;
  private masterAcked = false;
  private pullLow = false;

  constructor(private readonly handler: I2cHandler) {}

  reset(): void {
    this.prevScl = true;
    this.prevSda = true;
    this.active = false;
    this.phase = 'idle';
    this.bits = 0;
    this.shift = 0;
    this.pullLow = false;
  }

  /** True while the target is mid-transaction (useful for tests/telemetry) */
  get busy(): boolean {
    return this.active;
  }

  /** Process one bus sample; returns true if the target pulls SDA low. */
  step(scl: boolean, sda: boolean): boolean {
    const sclRise = scl && !this.prevScl;
    const sclFall = !scl && this.prevScl;

    // START / STOP are SDA edges while SCL is high on both samples
    if (scl && this.prevScl) {
      if (this.prevSda && !sda) this.onStart();
      else if (!this.prevSda && sda) this.onStop();
    }

    if (this.active) {
      if (sclRise) this.onSclRise(sda);
      else if (sclFall) this.onSclFall();
    }

    this.prevScl = scl;
    this.prevSda = sda;
    return this.pullLow;
  }

  private onStart(): void {
    const repeated = this.active;
    this.active = true;
    this.phase = 'addr';
    this.bits = 0;
    this.shift = 0;
    this.pullLow = false;
    this.byteIndex = 0;
    this.handler.start?.(repeated);
  }

  private onStop(): void {
    if (this.active) this.handler.stop?.();
    this.active = false;
    this.phase = 'idle';
    this.bits = 0;
    this.shift = 0;
    this.pullLow = false;
  }

  private onSclRise(sda: boolean): void {
    switch (this.phase) {
      case 'addr':
      case 'write': {
        if (this.bits < 8) {
          this.shift = ((this.shift << 1) | (sda ? 1 : 0)) & 0xff;
          this.bits++;
          if (this.bits === 8) this.decodeReceivedByte();
        } else {
          this.bits++; // 9th clock: master samples our ACK
        }
        break;
      }
      case 'read': {
        if (this.bits < 8) {
          this.bits++; // master samples a data bit
        } else if (this.bits === 8) {
          this.masterAcked = !sda;
          this.bits = 9;
          this.handler.readDone?.(this.masterAcked);
        }
        break;
      }
      default:
        break;
    }
  }

  private decodeReceivedByte(): void {
    if (this.phase === 'addr') {
      const addr = this.shift >> 1;
      const isRead = (this.shift & 1) === 1;
      const ack = this.handler.matches(addr);
      this.ackDecision = ack;
      if (ack) {
        this.nextPhase = isRead ? 'read' : 'write';
        this.byteIndex = 0;
        this.handler.addressed?.(isRead);
      } else {
        this.nextPhase = 'ignore';
      }
    } else {
      this.ackDecision = this.handler.write(this.shift, this.byteIndex++);
      this.nextPhase = this.ackDecision ? 'write' : 'ignore';
    }
  }

  private onSclFall(): void {
    switch (this.phase) {
      case 'addr':
      case 'write': {
        if (this.bits === 8) {
          // 8th clock just ended → assert ACK for the whole 9th clock
          this.pullLow = this.ackDecision;
        } else if (this.bits === 9) {
          // 9th clock ended → release; move to the next phase
          this.pullLow = false;
          this.bits = 0;
          this.shift = 0;
          this.phase = this.nextPhase;
          if (this.phase === 'read') this.beginReadByte();
        }
        break;
      }
      case 'read': {
        if (this.bits >= 1 && this.bits < 8) {
          // present the next data bit (MSB first)
          this.txBitIdx = this.bits;
          this.pullLow = ((this.txByte >> (7 - this.txBitIdx)) & 1) === 0;
        } else if (this.bits === 8) {
          // all 8 bits clocked: release SDA so the master can ACK/NACK
          this.pullLow = false;
        } else if (this.bits === 9) {
          this.bits = 0;
          if (this.masterAcked) {
            this.beginReadByte();
          } else {
            this.pullLow = false;
            this.phase = 'ignore';
          }
        }
        break;
      }
      default:
        break;
    }
  }

  private beginReadByte(): void {
    this.txByte = this.handler.read() & 0xff;
    this.txBitIdx = 0;
    this.bits = 0;
    this.pullLow = ((this.txByte >> 7) & 1) === 0;
  }
}
