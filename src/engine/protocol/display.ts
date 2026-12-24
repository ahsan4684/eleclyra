/**
 * What a display part is showing, in a form that survives the worker → UI structured clone. `rev` changes
 * whenever the picture changes, so renderers can skip redraws.
 */
export interface OledDisplay {
  kind: 'oled';
  rev: number;
  /** Panel is lit (display ON and charge pump enabled) */
  on: boolean;
  /** 0..255 */
  contrast: number;
  /** 128×64 as seen on the glass: 8 pages of 128 bytes, LSB = top pixel of the page */
  pixels: Uint8Array;
  /** Why the panel is dark, when that is likely a firmware mistake */
  hint?: string;
}

export interface CharLcdDisplay {
  kind: 'charlcd';
  rev: number;
  on: boolean;
  backlight: boolean;
  lines: [string, string];
  /** Character codes of the 32 visible cells (0..15 = custom characters) */
  codes: number[];
  /** 8 custom characters × 8 rows, 5 bits per row */
  cgram: number[];
  /** Visible cursor cell, or null */
  cursor: { col: number; row: number; underline: boolean; blink: boolean } | null;
}

export interface MatrixDisplay {
  kind: 'matrix';
  rev: number;
  /** 8 rows, bit 7 = leftmost column */
  rows: number[];
  /** 0..15 */
  intensity: number;
}

export interface SegmentDisplay {
  kind: 'seg4';
  rev: number;
  on: boolean;
  /** 0..7 */
  brightness: number;
  /** 4 digits, bit 0..6 = segments a..g, bit 7 = point / colon */
  digits: number[];
}

export type DeviceDisplay = OledDisplay | CharLcdDisplay | MatrixDisplay | SegmentDisplay;
