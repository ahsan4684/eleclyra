/**
 * Chips, modules and dev boards. Drawn in world coordinates (never rotated), so every label stays
 * upright: left/right pin names read horizontally inside their edge, top/bottom names vertically,
 * and the title is placed in the space the names leave free.
 */
import { drawDeviceDisplay, SIZE } from '../components/DeviceDisplayPanel.tsx';
import { getBrainAccentColor } from '../engine/customIc/packages.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import { isMcuComponentType } from '../engine/mcu/registry.ts';
import { rotateOffset } from '../engine/catalog.ts';
import type {
  ComponentDefinition,
  ComponentTelemetry,
  FpgaTelemetry,
  McuTelemetry,
  PlacedComponent,
} from '../engine/types.ts';
import { drawGlow, fitText, isHexColor, LOD, MONO, SANS, TEXT, TEXT_DIM, textWidth } from './theme.ts';

export interface ChipRenderInput {
  ctx: CanvasRenderingContext2D;
  comp: PlacedComponent;
  def: ComponentDefinition;
  telemetry?: ComponentTelemetry;
  mcu?: McuTelemetry;
  fpga?: FpgaTelemetry;
  customIc?: CustomIcDefinition;
  zoom: number;
}

type Side = 'l' | 'r' | 't' | 'b';

interface ChipPin {
  x: number;
  y: number;
  /** Where the lead meets the body */
  ex: number;
  ey: number;
  side: Side;
  text: string;
  unused: boolean;
}

interface Skin {
  fill: string;
  edge: string;
  accent: string;
  board: boolean;
}

interface ChipLayout {
  def: ComponentDefinition;
  bindings: unknown;
  customIc: CustomIcDefinition | undefined;
  hw: number;
  hh: number;
  pins: ChipPin[];
  /** Half width of the column between the left and right pin names */
  center: number;
  titleLines: string[];
  titleVertical: boolean;
  titleY: number;
  skin: Skin;
  /** Pin names take the whole width, so there is no middle column for extras */
  tight: boolean;
}

const PIN_FONT = `9px ${MONO}`;
const TITLE_FONT = `600 10.5px ${SANS}`;
const SMALL_FONT = `9px ${MONO}`;

const layouts = new WeakMap<PlacedComponent, ChipLayout>();

function skinFor(comp: PlacedComponent, def: ComponentDefinition, customIc?: CustomIcDefinition): Skin {
  if (comp.type === 'custom_ic') {
    const accent = customIc?.accentColor ?? getBrainAccentColor(customIc?.brainMode ?? 'script');
    return { fill: '#0e1526', edge: accent, accent, board: false };
  }
  const id = `${typeof comp.props.deviceId === 'string' ? comp.props.deviceId : ''} ${comp.type}`.toLowerCase();
  if (comp.type === 'fpga') return { fill: '#191130', edge: '#8b5cf6', accent: '#c4b5fd', board: true };
  if (isMcuComponentType(comp.type)) {
    if (id.includes('esp')) return { fill: '#17171d', edge: '#ef6461', accent: '#fca5a5', board: true };
    if (id.includes('stm32')) return { fill: '#0c1a38', edge: '#3b82f6', accent: '#93c5fd', board: true };
    if (id.includes('rp2040') || id.includes('pico')) return { fill: '#0c2417', edge: '#22c55e', accent: '#86efac', board: true };
    if (id.includes('pic16') || id.includes('at89') || id.includes('msp430') || id.includes('attiny'))
      return { fill: '#1b1612', edge: '#d97706', accent: '#fcd34d', board: true };
    return { fill: '#07252b', edge: '#14b8a6', accent: '#5eead4', board: true };
  }
  switch (def.category) {
    case 'interface':
      return { fill: '#0b1d26', edge: '#0d9488', accent: '#5eead4', board: false };
    default:
      return { fill: '#0e1627', edge: '#4b82b8', accent: '#93c5fd', board: false };
  }
}

function splitTitle(title: string): string[] | null {
  const m = /^(.{2,}?)[\s_/-]+(.{2,})$/.exec(title);
  return m ? [m[1]!, m[2]!] : null;
}

function buildLayout(input: ChipRenderInput): ChipLayout {
  const { ctx, comp, def, fpga, customIc } = input;
  const turned = comp.rotation === 90 || comp.rotation === 270;
  const W = turned ? def.height : def.width;
  const H = turned ? def.width : def.height;
  const skin = skinFor(comp, def, customIc);
  const bindings = comp.type === 'fpga' && fpga?.pinBindings ? new Map(fpga.pinBindings.map((b) => [b.pinId, b])) : null;

  const raw = def.pins.map((p) => {
    const pt = rotateOffset(0, 0, p.dx, p.dy, comp.rotation);
    const side: Side =
      Math.abs(pt.x) >= W / 2 - 1 ? (pt.x < 0 ? 'l' : 'r') : Math.abs(pt.y) >= H / 2 - 1 ? (pt.y < 0 ? 't' : 'b')
      : Math.abs(pt.x) / W > Math.abs(pt.y) / H ? (pt.x < 0 ? 'l' : 'r') : pt.y < 0 ? 't' : 'b';
    const bind = bindings?.get(p.id);
    const suffix = bind?.flatPort && bind.flatPort.toLowerCase() !== p.id.toLowerCase() ? `:${bind.flatPort}` : '';
    return { x: pt.x, y: pt.y, side, label: `${p.label}${suffix}`, unused: bind?.direction === 'unused' };
  });

  const hasLR = raw.some((p) => p.side === 'l' || p.side === 'r');
  const hasTB = raw.some((p) => p.side === 't' || p.side === 'b');
  let hw = W / 2 - (hasLR ? 12 : 6);
  const hh = H / 2 - (hasTB ? 12 : 8);
  // boards keep a wider middle column for their status read-out
  const minCenter = skin.board ? Math.min(50, hw * 0.42) : 15;
  let maxH = Math.max(14, hasLR ? hw - 4 - minCenter : hw - 4);
  const maxV = Math.max(14, hh - 4 - (hasTB && hasLR ? 8 : skin.board ? 36 : 12));

  // Narrow chips: rather than cut names to "V…", shorten the leads and let each row use the whole width
  const sideways = raw.filter((p) => p.side === 'l' || p.side === 'r');
  const tight = !skin.board && sideways.some((p) => textWidth(ctx, PIN_FONT, p.label) > maxH);
  if (tight) {
    hw = W / 2 - 6;
    maxH = hw * 2 - 10;
  }
  /** Room for one left/right name: the pin across from it (same row) gets what it needs, up to half */
  const roomFor = (p: (typeof raw)[number]): number => {
    if (!tight) return maxH;
    const other = sideways.find((q) => q.side !== p.side && Math.abs(q.y - p.y) < 9);
    if (!other) return maxH;
    const free = hw * 2 - 15;
    return Math.max(14, free - Math.min(free / 2, textWidth(ctx, PIN_FONT, other.label)));
  };

  let longest = 0;
  const pins: ChipPin[] = raw.map((p) => {
    const vertical = p.side === 't' || p.side === 'b';
    const text = fitText(ctx, PIN_FONT, p.label, vertical ? maxV : roomFor(p));
    if (!vertical) longest = Math.max(longest, textWidth(ctx, PIN_FONT, text));
    return {
      x: p.x,
      y: p.y,
      ex: p.side === 'l' ? -hw : p.side === 'r' ? hw : p.x,
      ey: p.side === 't' ? -hh : p.side === 'b' ? hh : p.y,
      side: p.side,
      text,
      unused: p.unused,
    };
  });

  const center = Math.max(10, hw - (longest > 0 ? longest + 7 : 4));
  const title =
    comp.type === 'custom_ic'
      ? (customIc?.shortName ?? def.shortName)
      : boardTitle(comp, def, fpga);
  const room = center * 2;
  let titleLines = [title];
  let titleVertical = false;
  if (textWidth(ctx, TITLE_FONT, title) > room) {
    const parts = splitTitle(title);
    if (parts && parts.every((s) => textWidth(ctx, TITLE_FONT, s) <= room)) titleLines = parts;
    else if (!skin.board && !hasTB && textWidth(ctx, TITLE_FONT, title) <= hh * 2 - 14 && room >= 13) titleVertical = true;
    else titleLines = [fitText(ctx, TITLE_FONT, title, room)];
  }
  let titleY = skin.board ? -hh + (hasTB ? Math.min(hh * 0.55, maxV + 14) : 19) : 0;
  if (tight) {
    titleLines = [title];
    titleVertical = false;
    titleY = freeTitleRow(ctx, pins, hw, hh, textWidth(ctx, TITLE_FONT, title));
  } else if (skin.board && hasTB && titleLines.length === 1) {
    // turned boards: a long name hanging from the top must not run through the title
    const half = textWidth(ctx, TITLE_FONT, titleLines[0]!) / 2;
    const hit = pins.some((p) => p.side === 't' && Math.abs(p.x) < half + 5 && -hh + 5 + textWidth(ctx, PIN_FONT, p.text) > titleY - 5);
    if (hit) titleY = freeTitleRow(ctx, pins, hw, hh, half * 2);
  }

  return { def, bindings: comp.type === 'fpga' ? fpga?.pinBindings : undefined, customIc, hw, hh, pins, center, titleLines, titleVertical, titleY, skin, tight };
}

/** Height at which a title of this width crosses no pin name; just above the body if there is none. */
function freeTitleRow(ctx: CanvasRenderingContext2D, pins: ChipPin[], hw: number, hh: number, width: number): number {
  const half = width / 2 + 2;
  const boxes = pins.map((p) => {
    const len = textWidth(ctx, PIN_FONT, p.text);
    if (p.side === 'l') return [-hw + 5, -hw + 5 + len, p.y - 5, p.y + 5] as const;
    if (p.side === 'r') return [hw - 5 - len, hw - 5, p.y - 5, p.y + 5] as const;
    if (p.side === 't') return [p.x - 5, p.x + 5, -hh + 5, -hh + 5 + len] as const;
    return [p.x - 5, p.x + 5, hh - 5 - len, hh - 5] as const;
  });
  if (half <= hw) {
    for (let d = 0; d <= hh - 8; d++) {
      for (const y of [-d, d]) {
        if (!boxes.some(([x0, x1, y0, y1]) => x0 < half && x1 > -half && y0 < y + 6 && y1 > y - 6)) return y;
      }
    }
  }
  return -hh - 8;
}

function boardTitle(comp: PlacedComponent, def: ComponentDefinition, fpga?: FpgaTelemetry): string {
  if (typeof comp.props.deviceId === 'string' && comp.props.deviceId) return def.shortName;
  if (comp.type === 'mcu_avr') return 'ATmega328P';
  if (comp.type === 'mcu_rp2040') return 'RP2040';
  if (comp.type === 'mcu_rv32') return 'UNO RV32';
  if (comp.type !== 'fpga') return def.shortName;
  switch (String(fpga?.boardProfile ?? comp.props.boardProfile ?? 'ice40_hx8k')) {
    case 'artix7_35t': return 'ARTIX-7 35T';
    case 'ice40_up5k': return 'iCE40 UP5K';
    case 'cyclone4_ep4ce6': return 'CYCLONE IV';
    case 'generic_fpga': return 'VERILOG FPGA';
    default: return 'iCE40 HX8K';
  }
}

function layoutFor(input: ChipRenderInput): ChipLayout {
  const cached = layouts.get(input.comp);
  if (
    cached &&
    cached.def === input.def &&
    cached.customIc === input.customIc &&
    cached.bindings === (input.comp.type === 'fpga' ? input.fpga?.pinBindings : undefined)
  ) {
    return cached;
  }
  const made = buildLayout(input);
  layouts.set(input.comp, made);
  return made;
}

/** MCU read-outs change every simulation step; refresh them a few times a second so they are readable. */
interface McuView { at: number; pc: number; cycles: number }
const mcuViews = new Map<string, McuView>();

export function mcuReadout(id: string, mcu: McuTelemetry): McuView {
  const now = typeof performance !== 'undefined' ? performance.now() : 0;
  let v = mcuViews.get(id);
  if (!v || now - v.at > 250 || mcu.cycles < v.cycles) {
    v = { at: now, pc: mcu.pc, cycles: mcu.cycles };
    if (mcuViews.size > 500) mcuViews.clear();
    mcuViews.set(id, v);
  }
  return v;
}

export function drawChip(input: ChipRenderInput): void {
  const { ctx, comp, telemetry, zoom } = input;
  const L = layoutFor(input);
  const { hw, hh, skin } = L;
  const bad = Boolean(telemetry?.overloaded || telemetry?.burnedOut || telemetry?.scriptError);

  ctx.save();
  ctx.translate(comp.x, comp.y);

  if (zoom >= LOD.detail) {
    ctx.beginPath();
    for (const p of L.pins) {
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.ex, p.ey);
    }
    ctx.strokeStyle = '#7b8aa3';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    // soft drop shadow lifts the body off the grid
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.roundRect(-hw + 2.5, -hh + 3.5, hw * 2, hh * 2, skin.board ? 9 : 5);
    ctx.fill();
  }

  ctx.fillStyle = skin.fill;
  ctx.strokeStyle = bad ? '#f43f5e' : skin.edge;
  ctx.lineWidth = zoom < LOD.detail ? Math.max(1.6, 1 / zoom) : 1.6;
  ctx.beginPath();
  ctx.roundRect(-hw, -hh, hw * 2, hh * 2, skin.board ? 9 : 5);
  ctx.fill();
  ctx.stroke();

  if (zoom < LOD.detail) {
    ctx.restore();
    return;
  }

  // top highlight
  ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
  ctx.fillRect(-hw + 6, -hh + 1.5, hw * 2 - 12, 1.5);

  if (zoom < LOD.pinLabels) {
    drawFarTitle(ctx, L, zoom);
    drawLiveScreen(ctx, L, telemetry);
    ctx.restore();
    return;
  }

  if (skin.board) {
    // gold header pads and mounting holes
    ctx.fillStyle = '#b9933f';
    for (const p of L.pins) {
      if (p.side === 'l') ctx.fillRect(p.ex, p.ey - 3, 3, 6);
      else if (p.side === 'r') ctx.fillRect(p.ex - 3, p.ey - 3, 3, 6);
      else if (p.side === 't') ctx.fillRect(p.ex - 3, p.ey, 6, 3);
      else ctx.fillRect(p.ex - 3, p.ey - 3, 6, 3);
    }
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.28)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc((i & 1 ? 1 : -1) * (hw - 4.5), (i & 2 ? 1 : -1) * (hh - 4.5), 2, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else {
    // pin-1 notch
    ctx.strokeStyle = skin.edge;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(0, -hh, 6, 0, Math.PI);
    ctx.stroke();
  }

  ctx.font = PIN_FONT;
  ctx.textBaseline = 'middle';
  for (const p of L.pins) {
    ctx.fillStyle = p.unused ? '#4b5870' : TEXT;
    if (p.side === 'l' || p.side === 'r') {
      ctx.textAlign = p.side === 'l' ? 'left' : 'right';
      ctx.fillText(p.text, p.side === 'l' ? -hw + 5 : hw - 5, p.y + 0.5);
    } else {
      ctx.save();
      ctx.translate(p.x, p.side === 't' ? -hh + 5 : hh - 5);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = p.side === 't' ? 'right' : 'left';
      ctx.fillText(p.text, 0, 0);
      ctx.restore();
    }
  }

  // title
  ctx.font = TITLE_FONT;
  ctx.fillStyle = skin.accent;
  ctx.textAlign = 'center';
  let below: number;
  if (L.titleVertical) {
    ctx.save();
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(L.titleLines[0]!, 0, 0);
    ctx.restore();
    below = hh;
  } else {
    const n = L.titleLines.length;
    const top = skin.board || L.tight ? L.titleY : L.titleY - ((n - 1) * 12) / 2;
    for (let i = 0; i < n; i++) ctx.fillText(L.titleLines[i]!, 0, top + i * 12);
    below = top + (n - 1) * 12 + 9;
  }

  if (!L.tight) drawChipExtras(input, L, below);
  drawLiveScreen(ctx, L, telemetry);
  ctx.restore();
}

/** What a display part is showing right now, on a screen just above its body. */
function drawLiveScreen(ctx: CanvasRenderingContext2D, L: ChipLayout, telemetry: ChipRenderInput['telemetry']): void {
  const d = telemetry?.display;
  if (!d) return;
  const [w, h] = SIZE[d.kind];
  const scale = d.kind === 'matrix' ? 0.5 : 0.6;
  ctx.save();
  ctx.translate((-w * scale) / 2, -L.hh - h * scale - 5);
  ctx.scale(scale, scale);
  drawDeviceDisplay(ctx, d);
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, w, h);
  ctx.restore();
}

/** Zoomed out: no pin names, one large title. */
function drawFarTitle(ctx: CanvasRenderingContext2D, L: ChipLayout, zoom: number): void {
  if (zoom < LOD.pins * 0.8) return;
  const title = L.titleLines.join(' ');
  const base = textWidth(ctx, TITLE_FONT, title) || 1;
  const size = Math.min(10.5 * ((L.hw * 2 - 10) / base), 9 / zoom, L.hh);
  if (size * zoom < 4) return;
  ctx.font = `600 ${Math.round(size * 2) / 2}px ${SANS}`;
  ctx.fillStyle = L.skin.accent;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, 0, 0);
}

function statusLine(ctx: CanvasRenderingContext2D, L: ChipLayout, text: string, y: number, color: string): void {
  ctx.font = SMALL_FONT;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(fitText(ctx, SMALL_FONT, text, L.center * 2), 0, y);
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, on: boolean, hex: string): void {
  if (on) drawGlow(ctx, x, y, r * 3.4, hex, 0.85);
  ctx.fillStyle = on ? hex : '#1b2538';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function drawChipExtras(input: ChipRenderInput, L: ChipLayout, top: number): void {
  const { ctx, comp, mcu, fpga, telemetry, customIc } = input;
  const bottom = L.hh - 6;
  const fits = (y: number): boolean => y + 5 <= bottom;

  if (isMcuComponentType(comp.type)) {
    let y = top + 6;
    if (fits(y)) dot(ctx, 0, y, 4, Boolean(mcu) && ((mcu!.gpioOut >>> (comp.type === 'mcu_rp2040' ? 25 : 13)) & 1) === 1, '#34d399');
    y += 16;
    if (mcu && fits(y)) {
      const view = mcuReadout(comp.id, mcu);
      statusLine(ctx, L, mcu.compiled ? 'RUNNING' : 'FW ERROR', y, mcu.compiled ? '#34d399' : '#f87171');
      if (fits(y + 13)) statusLine(ctx, L, `PC 0x${view.pc.toString(16).padStart(3, '0')}`, y + 13, TEXT_DIM);
      if (fits(y + 26)) statusLine(ctx, L, `${view.cycles.toLocaleString()} cyc`, y + 26, TEXT_DIM);
    }
    return;
  }

  if (comp.type === 'fpga') {
    const bankA = fpga?.bankAVccio ?? Number(comp.props.bankAVccio ?? comp.props.vdd ?? 3.3);
    const bankB = fpga?.bankBVccio ?? Number(comp.props.bankBVccio ?? 3.3);
    let y = top + 4;
    if (fits(y)) statusLine(ctx, L, `${bankA.toFixed(1)}V / ${bankB.toFixed(1)}V`, y, TEXT_DIM);
    y += 15;
    const leds = fpga?.onboardLeds ?? 0;
    const step = Math.min(14, (L.center * 2 - 8) / 3);
    if (fits(y)) for (let i = 0; i < 4; i++) dot(ctx, (i - 1.5) * step, y, 3.4, ((leds >> i) & 1) === 1, '#34d399');
    y += 15;
    if (fpga && fits(y)) {
      statusLine(ctx, L, fpga.compiled ? `${fpga.lutCount} LUT · ${fpga.ffCount} FF` : 'SYNTH ERROR', y, fpga.compiled ? '#c4b5fd' : '#f87171');
      const count = fpga.regValues['count'];
      if (count !== undefined && fits(y + 13)) statusLine(ctx, L, `cnt=${count}`, y + 13, '#22d3ee');
    }
    y += 30;
    if (fits(y)) {
      const sws = fpga?.onboardSwitches ?? (Number(comp.props.swMask ?? 0) & 0x0f);
      for (let i = 0; i < 4; i++) {
        const x = (i - 1.5) * step;
        const on = ((sws >> i) & 1) === 1;
        ctx.fillStyle = '#0a0f1e';
        ctx.fillRect(x - 3.5, y - 6, 7, 12);
        ctx.fillStyle = on ? '#22d3ee' : '#64748b';
        ctx.fillRect(x - 2.5, on ? y - 5 : y + 1, 5, 4);
      }
    }
    return;
  }

  if (comp.type === 'custom_ic') {
    if (L.titleVertical || !fits(top + 4)) return;
    const pkg = customIc?.packageType ?? 'dip';
    const text = telemetry?.scriptError ? 'ERROR' : `${pkg.toUpperCase()}·${(customIc?.brainMode ?? 'script').slice(0, 3).toUpperCase()}`;
    statusLine(ctx, L, text, top + 4, telemetry?.scriptError ? '#fda4af' : TEXT_DIM);
    return;
  }

  drawModuleArt(ctx, comp, L, top, bottom, telemetry?.rgb);
}

/** Small picture of the module under its title, when the middle column has room for it. */
function drawModuleArt(ctx: CanvasRenderingContext2D, comp: PlacedComponent, L: ChipLayout, top: number, bottom: number, rgb?: string): void {
  const id = String(comp.props.deviceId ?? '');
  if (L.titleVertical) return;
  const w = Math.min(40, L.center * 2 - 4);
  const h = Math.min(30, bottom - top - 2);
  if (w < 16 || h < 8) return;
  const y = top + 2;

  if (id === 'ws2812b') {
    const hex = rgb ?? String(comp.props.colorHex ?? '#22d3ee');
    const col = isHexColor(hex) ? hex : '#22d3ee';
    const r = Math.min(h / 2, 8);
    if (col !== '#000000') drawGlow(ctx, 0, y + r, r * 3.2, col, 0.9);
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.roundRect(-r, y, r * 2, r * 2, 3);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.fillRect(-r * 0.4, y + r * 0.5, r * 0.8, r * 0.5);
  } else if (id === 'ssd1306_oled') {
    ctx.fillStyle = '#020617';
    ctx.fillRect(-w / 2, y, w, h);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1;
    ctx.strokeRect(-w / 2, y, w, h);
    ctx.fillStyle = '#38bdf8';
    for (let i = 0; i < 3 && 4 + i * 7 < h - 2; i++) ctx.fillRect(-w / 2 + 4, y + 4 + i * 7, (w - 8) * (1 - i * 0.22), 2.5);
  } else if (id === 'matrix_8x8') {
    const s = Math.min(w, h);
    ctx.fillStyle = '#14080c';
    ctx.fillRect(-s / 2, y, s, s);
    const cell = s / 8;
    ctx.fillStyle = 'rgba(248, 113, 113, 0.45)';
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) ctx.fillRect(-s / 2 + c * cell + cell * 0.25, y + r * cell + cell * 0.25, cell * 0.5, cell * 0.5);
  } else if (id === 'hc_sr04') {
    const r = Math.min(h / 2, w / 4 - 1);
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    for (const x of [-w / 4, w / 4]) {
      ctx.beginPath();
      ctx.arc(x, y + r, r, 0, Math.PI * 2);
      ctx.moveTo(x + r * 0.45, y + r);
      ctx.arc(x, y + r, r * 0.45, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}
