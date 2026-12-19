export interface UartLine {
  /** Simulated seconds when the first character of the line was sent */
  t: number;
  text: string;
}

/** Serial console of a microcontroller: collects printed characters into time-stamped lines */
export class UartLog {
  /** Simulated seconds since the firmware was loaded; the owner advances it every step */
  now = 0;
  private lines: UartLine[] = [];
  private current = '';
  private currentT = 0;

  put(ch: number): void {
    if (ch === 10) {
      this.lines.push({ t: this.currentT, text: this.current });
      if (this.lines.length > 80) this.lines.shift();
      this.current = '';
    } else if (ch !== 13) {
      if (this.current === '') this.currentT = this.now;
      this.current += String.fromCharCode(ch);
      if (this.current.length > 256) {
        this.lines.push({ t: this.currentT, text: this.current });
        this.current = '';
      }
    }
  }

  clear(): void {
    this.now = 0;
    this.lines = [];
    this.current = '';
    this.currentT = 0;
  }

  /** Non-empty lines, including the one still being printed */
  entries(): UartLine[] {
    const out = this.lines.filter((l) => l.text.length > 0);
    if (this.current.length > 0) out.push({ t: this.currentT, text: this.current });
    return out;
  }

  text(): string {
    return this.entries()
      .map((l) => l.text)
      .join('\n');
  }
}
