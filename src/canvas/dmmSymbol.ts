import { DMM_MODE_LABEL, readDmmMode } from '../engine/models/dmm.ts';
import type { ComponentTelemetry, PlacedComponent } from '../engine/types.ts';

/** 2D schematic symbol of the handheld multimeter with its live LCD (drawn in component-local space). */
export function drawDmmSymbol(
  ctx: CanvasRenderingContext2D,
  comp: PlacedComponent,
  telemetry?: ComponentTelemetry,
): void {
  const d = telemetry?.dmm;

  ctx.fillStyle = '#111827';
  ctx.strokeStyle = d?.fuseBlown ? '#ef4444' : '#eab308';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(-38, -56, 76, 108, 10);
  ctx.fill();
  ctx.stroke();

  // Jacks and short leads down to the pins
  const jacks: Array<[number, string, string]> = [[-20, 'A', '#ef4444'], [0, 'COM', '#cbd5e1'], [20, 'VΩ', '#ef4444']];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 7px ui-monospace, monospace';
  for (const [x, label, color] of jacks) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, 41);
    ctx.lineTo(x, 60);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, 41, 3.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fillText(label, x, 31);
  }

  // Dial
  ctx.strokeStyle = '#64748b';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 11, 12, 0, Math.PI * 2);
  ctx.stroke();

  // LCD, kept upright whatever the component rotation
  ctx.save();
  ctx.translate(0, -28);
  ctx.rotate((-comp.rotation * Math.PI) / 180);
  ctx.fillStyle = '#b9c9a3';
  ctx.beginPath();
  ctx.roundRect(-34, -19, 68, 38, 4);
  ctx.fill();
  ctx.fillStyle = '#1b2616';
  ctx.font = 'bold 7px ui-monospace, monospace';
  ctx.textAlign = 'left';
  ctx.fillText(d?.label ?? DMM_MODE_LABEL[readDmmMode(comp)], -31, -13);
  ctx.textAlign = 'right';
  const flags = [d?.hold ? 'H' : '', d?.rel ? 'REL' : '', d?.fuseBlown ? 'FUSE' : '', d?.beeping ? '♪' : ''];
  ctx.fillText(flags.filter(Boolean).join(' '), 31, -13);
  ctx.textAlign = 'center';
  ctx.font = 'bold 15px ui-monospace, monospace';
  ctx.fillText(d?.text ?? '----', 0, 0, 64);
  ctx.font = 'bold 9px ui-monospace, monospace';
  ctx.fillText(d?.unit ?? '', 0, 12);
  ctx.restore();
}
