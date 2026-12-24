import { useEffect, useRef } from 'react';
import { lcdChar } from '../engine/protocol/devices/displays.ts';
import type { DeviceDisplay } from '../engine/protocol/display.ts';

export const SIZE = { oled: [256, 128], charlcd: [256, 64], matrix: [128, 128], seg4: [176, 72] } as const;

/** Draws what a display part is showing onto a canvas of the size in `SIZE` */
export function drawDeviceDisplay(ctx: CanvasRenderingContext2D, d: DeviceDisplay): void {
  const [w, h] = SIZE[d.kind];
  if (d.kind === 'oled') {
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = `rgba(125, 211, 252, ${0.45 + (0.55 * d.contrast) / 255})`;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 128; x++) {
        if ((d.pixels[(y >> 3) * 128 + x]! >> (y & 7)) & 1) ctx.fillRect(x * 2, y * 2, 2, 2);
      }
    }
  } else if (d.kind === 'seg4') {
    ctx.fillStyle = '#0b0d12';
    ctx.fillRect(0, 0, w, h);
    // segments a..g as [x, y, width, height] inside one digit cell
    const segs = [[6, 8, 20, 5], [26, 13, 5, 20], [26, 38, 5, 20], [6, 58, 20, 5], [1, 38, 5, 20], [1, 13, 5, 20], [6, 33, 20, 5]] as const;
    d.digits.forEach((v, i) => {
      const paint = (bit: number, x: number, y: number, sw: number, sh: number) => {
        ctx.fillStyle = d.on && (v >> bit) & 1 ? `rgba(248, 63, 63, ${0.4 + (0.6 * d.brightness) / 7})` : '#2a1215';
        ctx.fillRect(i * 44 + x, y, sw, sh);
      };
      segs.forEach(([x, y, sw, sh], bit) => paint(bit, x, y, sw, sh));
      paint(7, 36, 56, 5, 5);
    });
  } else if (d.kind === 'matrix') {
    ctx.fillStyle = '#0b0d12';
    ctx.fillRect(0, 0, w, h);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const lit = (d.rows[y]! >> (7 - x)) & 1;
        ctx.fillStyle = lit ? `rgba(248, 63, 63, ${0.4 + (0.6 * d.intensity) / 15})` : '#2a1215';
        ctx.beginPath();
        ctx.arc(x * 16 + 8, y * 16 + 8, 6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    ctx.fillStyle = d.backlight ? '#075985' : '#0f1f2b';
    ctx.fillRect(0, 0, w, h);
    ctx.font = 'bold 22px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = d.backlight ? '#e0f2fe' : '#64748b';
    d.codes.forEach((code, i) => {
      const x = (i % 16) * 16;
      const y = i < 16 ? 0 : 32;
      if (code < 16) {
        // custom character: 5x8 bitmap from CGRAM
        for (let r = 0; r < 8; r++) {
          for (let c = 0; c < 5; c++) {
            if ((d.cgram[(code & 7) * 8 + r]! >> (4 - c)) & 1) ctx.fillRect(x + 3 + c * 2, y + 8 + r * 2, 2, 2);
          }
        }
      } else ctx.fillText(lcdChar(code), x + 8, y + 17);
    });
    if (d.cursor) ctx.fillRect(d.cursor.col * 16 + 3, d.cursor.row * 32 + 26, 10, 2);
  }
}

export function DeviceDisplayPanel({ display }: { display: DeviceDisplay }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [w, h] = SIZE[display.kind];
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (ctx) drawDeviceDisplay(ctx, display);
  }, [display]);
  return (
    <div className="rounded border border-cyan-500/30 bg-slate-950/85 p-1.5">
      <canvas ref={ref} width={w} height={h} className="mx-auto block max-w-full [image-rendering:pixelated]" />
      {display.kind === 'oled' && display.hint && <div className="mt-1 text-[10px] text-amber-300">{display.hint}</div>}
    </div>
  );
}
