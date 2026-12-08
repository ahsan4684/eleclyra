import { getAllWorldPins, getComponentDef } from '../engine/catalog.ts';
import { getBrainAccentColor } from '../engine/customIc/packages.ts';
import type { CustomIcDefinition } from '../engine/customIc/types.ts';
import { isMcuComponentType } from '../engine/mcu/registry.ts';
import type {
  ComponentTelemetry,
  FpgaTelemetry,
  McuTelemetry,
  PlacedComponent,
} from '../engine/types.ts';
import { drawDmmSymbol } from './dmmSymbol.ts';
import { drawExtendedComponentSymbol } from './extendedSymbols.ts';

const RESISTOR_BAND_COLORS = [
  '#1e293b', // 0 Black
  '#92400e', // 1 Brown
  '#ef4444', // 2 Red
  '#f97316', // 3 Orange
  '#eab308', // 4 Yellow
  '#22c55e', // 5 Green
  '#3b82f6', // 6 Blue
  '#a855f7', // 7 Violet
  '#94a3b8', // 8 Grey
  '#f8fafc', // 9 White
];

const LED_RGB: Record<string, { hex: string; glow: string }> = {
  red: { hex: '#ff3b5c', glow: 'rgba(255, 59, 92, ' },
  green: { hex: '#10b981', glow: 'rgba(16, 185, 129, ' },
  cyan: { hex: '#00f0ff', glow: 'rgba(0, 240, 255, ' },
  amber: { hex: '#f59e0b', glow: 'rgba(245, 158, 11, ' },
  blue: { hex: '#3b82f6', glow: 'rgba(59, 130, 246, ' },
  white: { hex: '#f1f5f9', glow: 'rgba(241, 245, 249, ' },
  yellow: { hex: '#facc15', glow: 'rgba(250, 204, 21, ' },
  orange: { hex: '#fb923c', glow: 'rgba(251, 146, 60, ' },
  // Infrared is invisible to the eye: drawn as a faint deep-red glow so you can still see it conduct
  ir: { hex: '#9f1239', glow: 'rgba(159, 18, 57, ' },
  uv: { hex: '#a855f7', glow: 'rgba(168, 85, 247, ' },
};

export function formatEng(val: number, unit: string): string {
  const abs = Math.abs(val);
  if (abs === 0) return `0${unit}`;
  if (abs >= 1e6) return `${+(val / 1e6).toPrecision(3)}M${unit}`;
  if (abs >= 1e3) return `${+(val / 1e3).toPrecision(3)}k${unit}`;
  if (abs >= 1) return `${+val.toPrecision(3)}${unit}`;
  if (abs >= 1e-3) return `${+(val * 1e3).toPrecision(3)}m${unit}`;
  if (abs >= 1e-6) return `${+(val * 1e6).toPrecision(3)}µ${unit}`;
  if (abs >= 1e-9) return `${+(val * 1e9).toPrecision(3)}n${unit}`;
  return `${+(val * 1e12).toPrecision(3)}p${unit}`;
}

function getResistorBands(ohms: number): [string, string, string] {
  if (ohms <= 0 || !Number.isFinite(ohms)) return ['#92400e', '#1e293b', '#1e293b'];
  const exp = Math.floor(Math.log10(ohms));
  const scaled = Math.round(ohms / Math.pow(10, exp - 1));
  const d1 = Math.min(9, Math.max(0, Math.floor(scaled / 10)));
  const d2 = Math.min(9, Math.max(0, scaled % 10));
  const mult = Math.min(9, Math.max(0, exp - 1));
  return [
    RESISTOR_BAND_COLORS[d1] ?? '#92400e',
    RESISTOR_BAND_COLORS[d2] ?? '#1e293b',
    RESISTOR_BAND_COLORS[mult] ?? '#1e293b',
  ];
}

export interface SymbolRenderContext {
  ctx: CanvasRenderingContext2D;
  comp: PlacedComponent;
  selected: boolean;
  hovered: boolean;
  telemetry?: ComponentTelemetry;
  mcu?: McuTelemetry;
  fpga?: FpgaTelemetry;
  customIc?: CustomIcDefinition;
  nodeVoltages?: Float64Array;
  pinToNode?: Record<string, number>;
  zoom: number;
  timeSec: number;
}

export function drawComponent(rc: SymbolRenderContext): void {
  const { ctx, comp, selected, hovered, telemetry, mcu, fpga, customIc } = rc;
  const customMap = customIc ? { [customIc.id]: customIc } : undefined;
  const def = getComponentDef(comp, customMap);

  ctx.save();
  ctx.translate(comp.x, comp.y);
  ctx.rotate((comp.rotation * Math.PI) / 180);

  // Selection / hover halo
  if (selected || hovered) {
    ctx.save();
    ctx.strokeStyle = selected ? '#00f0ff' : 'rgba(148, 163, 184, 0.55)';
    ctx.lineWidth = selected ? 1.75 : 1;
    ctx.setLineDash(selected ? [] : [4, 4]);
    ctx.fillStyle = selected ? 'rgba(0, 240, 255, 0.06)' : 'rgba(148, 163, 184, 0.04)';
    ctx.beginPath();
    ctx.roundRect(-def.width / 2 - 4, -def.height / 2 - 4, def.width + 8, def.height + 8, 8);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Draw lead stubs from body to pin coordinates
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (comp.type === 'dmm') {
    drawDmmSymbol(ctx, comp, telemetry);
  } else if (typeof comp.props.deviceId === 'string' && !isMcuComponentType(comp.type) && comp.type !== 'fpga') {
    drawExtendedComponentSymbol(ctx, comp, def, telemetry);
  } else switch (comp.type) {
    case 'ground': {
      ctx.beginPath();
      ctx.moveTo(0, -20);
      ctx.lineTo(0, 0);
      ctx.moveTo(-14, 0);
      ctx.lineTo(14, 0);
      ctx.moveTo(-9, 6);
      ctx.lineTo(9, 6);
      ctx.moveTo(-4, 12);
      ctx.lineTo(4, 12);
      ctx.strokeStyle = '#64748b';
      ctx.stroke();
      break;
    }

    case 'dc_source': {
      ctx.beginPath();
      ctx.moveTo(0, -40);
      ctx.lineTo(0, -20);
      ctx.moveTo(0, 20);
      ctx.lineTo(0, 40);
      ctx.stroke();

      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 20, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // + and - symbols inside circle
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-5, -8);
      ctx.lineTo(5, -8);
      ctx.moveTo(0, -13);
      ctx.lineTo(0, -3);
      ctx.moveTo(-5, 9);
      ctx.lineTo(5, 9);
      ctx.stroke();
      break;
    }

    case 'func_gen': {
      ctx.beginPath();
      ctx.moveTo(0, -40);
      ctx.lineTo(0, -24);
      ctx.moveTo(0, 24);
      ctx.lineTo(0, 40);
      ctx.stroke();

      ctx.fillStyle = '#0b1220';
      ctx.strokeStyle = '#a855f7';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-28, -24, 56, 48, 8);
      ctx.fill();
      ctx.stroke();

      // Animated waveform icon inside
      const wf = String(comp.props.waveform ?? 'sine');
      ctx.strokeStyle = '#c084fc';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      if (wf === 'square' || wf === 'pulse') {
        ctx.moveTo(-16, 6);
        ctx.lineTo(-16, -8);
        ctx.lineTo(0, -8);
        ctx.lineTo(0, 6);
        ctx.lineTo(16, 6);
        ctx.lineTo(16, -8);
      } else if (wf === 'triangle') {
        ctx.moveTo(-16, 6);
        ctx.lineTo(-8, -8);
        ctx.lineTo(0, 6);
        ctx.lineTo(8, -8);
        ctx.lineTo(16, 6);
      } else {
        for (let x = -16; x <= 16; x += 2) {
          const y = -Math.sin(((x + 16) / 32) * Math.PI * 2) * 8;
          if (x === -16) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      break;
    }

    case 'resistor': {
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-22, 0);
      ctx.moveTo(22, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();

      // Ceramic body with real EIA color bands
      const r = Number(comp.props.resistance ?? 220);
      const [b1, b2, b3] = getResistorBands(r);
      ctx.fillStyle = telemetry?.overloaded ? '#451a1a' : '#1e293b';
      ctx.strokeStyle = telemetry?.overloaded ? '#ef4444' : '#64748b';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.roundRect(-22, -9, 44, 18, 5);
      ctx.fill();
      ctx.stroke();

      const bandXs = [-13, -4, 5];
      const bands = [b1, b2, b3];
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = bands[i]!;
        ctx.fillRect(bandXs[i]!, -8, 4, 16);
      }
      ctx.fillStyle = '#d97706'; // Gold tolerance band
      ctx.fillRect(14, -8, 3, 16);
      break;
    }

    case 'potentiometer': {
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-22, 0);
      ctx.moveTo(22, 0);
      ctx.lineTo(40, 0);
      ctx.moveTo(0, 40);
      ctx.lineTo(0, 14);
      ctx.stroke();

      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.roundRect(-22, -10, 44, 20, 4);
      ctx.fill();
      ctx.stroke();

      const wiper = Math.max(0.01, Math.min(0.99, Number(comp.props.wiper ?? 0.5)));
      const wx = -18 + wiper * 36;
      // Wiper track & glowing arrow
      ctx.strokeStyle = '#00f0ff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, 14);
      ctx.lineTo(wx, 14);
      ctx.lineTo(wx, 10);
      ctx.stroke();
      ctx.fillStyle = '#00f0ff';
      ctx.beginPath();
      ctx.arc(wx, 0, 4.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'capacitor': {
      const capType = String(comp.props.capType ?? 'ceramic');
      const polarized =
        Boolean(comp.props.polarized) ||
        capType === 'electrolytic' ||
        capType === 'tantalum' ||
        capType === 'supercap';
      const failed = Boolean(telemetry?.burnedOut);
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-6, 0);
      ctx.moveTo(6, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();

      ctx.strokeStyle = failed ? '#ef4444' : capType === 'supercap' ? '#10b981' : '#38bdf8';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-6, -14);
      ctx.lineTo(-6, 14);
      if (polarized) {
        ctx.moveTo(9, -14);
        ctx.quadraticCurveTo(3, 0, 9, 14);
      } else {
        ctx.moveTo(6, -14);
        ctx.lineTo(6, 14);
      }
      ctx.stroke();
      if (polarized) {
        ctx.fillStyle = failed ? '#ef4444' : '#38bdf8';
        ctx.font = 'bold 11px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText('+', -14, -13);
      }
      break;
    }

    case 'inductor': {
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-24, 0);
      ctx.moveTo(24, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();

      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const cx = -18 + i * 12;
        ctx.arc(cx, 0, 6, Math.PI, 0, false);
      }
      ctx.stroke();
      break;
    }

    case 'switch_spst': {
      const closed = Boolean(comp.props.closed);
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-16, 0);
      ctx.moveTo(16, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();

      ctx.fillStyle = closed ? '#10b981' : '#475569';
      ctx.beginPath();
      ctx.arc(-16, 0, 3.5, 0, Math.PI * 2);
      ctx.arc(16, 0, 3.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = closed ? '#34d399' : '#f8fafc';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(-16, 0);
      ctx.lineTo(16, closed ? 0 : -14);
      ctx.stroke();
      break;
    }

    case 'pushbutton': {
      const pressed = Boolean(comp.props.pressed);
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-16, 0);
      ctx.moveTo(16, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();

      ctx.fillStyle = pressed ? '#00f0ff' : '#475569';
      ctx.beginPath();
      ctx.arc(-16, 0, 3.5, 0, Math.PI * 2);
      ctx.arc(16, 0, 3.5, 0, Math.PI * 2);
      ctx.fill();

      const yBar = pressed ? -2 : -11;
      ctx.strokeStyle = pressed ? '#00f0ff' : '#e2e8f0';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(-16, yBar);
      ctx.lineTo(16, yBar);
      ctx.moveTo(0, yBar);
      ctx.lineTo(0, yBar - 7);
      ctx.moveTo(-7, yBar - 7);
      ctx.lineTo(7, yBar - 7);
      ctx.stroke();
      break;
    }

    case 'diode':
    case 'zener': {
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();

      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = comp.type === 'zener' ? '#f59e0b' : '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-12, -12);
      ctx.lineTo(12, 0);
      ctx.lineTo(-12, 12);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(12, -12);
      ctx.lineTo(12, 12);
      if (comp.type === 'zener') {
        ctx.moveTo(12, -12);
        ctx.lineTo(7, -15);
        ctx.moveTo(12, 12);
        ctx.lineTo(17, 15);
      }
      ctx.stroke();
      break;
    }

    case 'led': {
      const colorKey = String(comp.props.color ?? 'cyan');
      const pal = LED_RGB[colorKey] ?? LED_RGB.cyan!;
      const bright = Math.max(0, Math.min(1.5, telemetry?.brightness ?? 0));
      const overloaded = Boolean(telemetry?.overloaded);

      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();

      // Real luminous bloom proportional to MNA junction current
      if (bright > 0.02 || overloaded) {
        const radius = 22 + Math.min(24, bright * 18);
        const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, radius);
        if (overloaded) {
          grad.addColorStop(0, 'rgba(255, 80, 40, 0.95)');
          grad.addColorStop(0.5, 'rgba(239, 68, 68, 0.45)');
          grad.addColorStop(1, 'rgba(239, 68, 68, 0)');
        } else {
          const alpha = Math.min(0.95, 0.2 + bright * 0.7);
          grad.addColorStop(0, `${pal.glow}${alpha})`);
          grad.addColorStop(0.5, `${pal.glow}${(alpha * 0.45).toFixed(2)})`);
          grad.addColorStop(1, `${pal.glow}0)`);
        }
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = bright > 0.05 ? pal.hex : '#0f172a';
      ctx.strokeStyle = overloaded ? '#ef4444' : pal.hex;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-12, -12);
      ctx.lineTo(12, 0);
      ctx.lineTo(-12, 12);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(12, -12);
      ctx.lineTo(12, 12);
      // Emission arrows
      ctx.moveTo(4, -15);
      ctx.lineTo(11, -22);
      ctx.moveTo(11, -14);
      ctx.lineTo(18, -21);
      ctx.stroke();
      break;
    }

    case 'npn_bjt': {
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-10, 0);
      ctx.moveTo(-10, -18);
      ctx.lineTo(-10, 18);
      ctx.moveTo(-10, -8);
      ctx.lineTo(20, -24);
      ctx.lineTo(20, -40);
      ctx.moveTo(-10, 8);
      ctx.lineTo(20, 24);
      ctx.lineTo(20, 40);
      ctx.strokeStyle = '#94a3b8';
      ctx.stroke();

      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(4, 0, 24, 0, Math.PI * 2);
      ctx.stroke();

      // Emitter arrow
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.moveTo(18, 23);
      ctx.lineTo(6, 22);
      ctx.lineTo(11, 13);
      ctx.closePath();
      ctx.fill();
      break;
    }

    case 'nmos': {
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-14, 0);
      ctx.moveTo(-14, -14);
      ctx.lineTo(-14, 14);
      // Drain / Channel / Source bars
      ctx.moveTo(-6, -16);
      ctx.lineTo(-6, -8);
      ctx.moveTo(-6, -4);
      ctx.lineTo(-6, 4);
      ctx.moveTo(-6, 8);
      ctx.lineTo(-6, 16);
      ctx.moveTo(-6, -12);
      ctx.lineTo(20, -12);
      ctx.lineTo(20, -40);
      ctx.moveTo(-6, 12);
      ctx.lineTo(20, 12);
      ctx.lineTo(20, 40);
      ctx.moveTo(-6, 0);
      ctx.lineTo(20, 0);
      ctx.lineTo(20, 12);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(4, 0, 24, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }

    case 'opamp': {
      ctx.beginPath();
      ctx.moveTo(-40, -20);
      ctx.lineTo(-26, -20);
      ctx.moveTo(-40, 20);
      ctx.lineTo(-26, 20);
      ctx.moveTo(26, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();

      ctx.fillStyle = '#0b1220';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-26, -30);
      ctx.lineTo(26, 0);
      ctx.lineTo(-26, 30);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#38bdf8';
      ctx.font = 'bold 12px monospace';
      ctx.fillText('+', -20, -16);
      ctx.fillText('−', -20, 24);
      break;
    }

    case 'clock':
    case 'logic_in':
    case 'logic_probe': {
      const isProbe = comp.type === 'logic_probe';
      const val = isProbe
        ? (telemetry?.logicStates?.in ?? 'X')
        : comp.type === 'clock'
          ? (telemetry?.logicStates?.out ?? '0')
          : Boolean(comp.props.state)
            ? '1'
            : '0';

      ctx.beginPath();
      if (isProbe) {
        ctx.moveTo(-40, 0);
        ctx.lineTo(-24, 0);
      } else {
        ctx.moveTo(24, 0);
        ctx.lineTo(40, 0);
      }
      ctx.stroke();

      const active = val === '1';
      ctx.fillStyle = active ? 'rgba(0, 240, 255, 0.16)' : '#0f172a';
      ctx.strokeStyle = val === 'X' ? '#f59e0b' : active ? '#00f0ff' : '#475569';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-24, -16, 48, 32, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = val === 'X' ? '#f59e0b' : active ? '#00f0ff' : '#94a3b8';
      ctx.font = 'bold 13px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(comp.type === 'clock' ? 'CLK' : val, 0, 1);
      break;
    }

    case 'gate_and':
    case 'gate_nand':
    case 'gate_or':
    case 'gate_nor':
    case 'gate_xor':
    case 'gate_not': {
      const isNot = comp.type === 'gate_not';
      const hasBubble =
        comp.type === 'gate_nand' ||
        comp.type === 'gate_nor' ||
        comp.type === 'gate_not';

      ctx.beginPath();
      if (isNot) {
        ctx.moveTo(-40, 0);
        ctx.lineTo(-20, 0);
      } else {
        ctx.moveTo(-40, -20);
        ctx.lineTo(-20, -20);
        ctx.moveTo(-40, 20);
        ctx.lineTo(-20, 20);
      }
      ctx.moveTo(hasBubble ? 26 : 20, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();

      ctx.fillStyle = '#0b1220';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (isNot) {
        ctx.moveTo(-20, -16);
        ctx.lineTo(16, 0);
        ctx.lineTo(-20, 16);
        ctx.closePath();
      } else {
        ctx.roundRect(-22, -24, 42, 48, [4, 20, 20, 4]);
      }
      ctx.fill();
      ctx.stroke();

      if (hasBubble) {
        ctx.beginPath();
        ctx.arc(21, 0, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      ctx.fillStyle = '#93c5fd';
      ctx.font = 'bold 10px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (!isNot) ctx.fillText(def.shortName, -2, 0);
      break;
    }

    case 'dff': {
      ctx.beginPath();
      ctx.moveTo(-40, -20);
      ctx.lineTo(-28, -20);
      ctx.moveTo(-40, 20);
      ctx.lineTo(-28, 20);
      ctx.moveTo(28, -20);
      ctx.lineTo(40, -20);
      ctx.moveTo(28, 20);
      ctx.lineTo(40, 20);
      ctx.stroke();

      ctx.fillStyle = '#0b1220';
      ctx.strokeStyle = '#6366f1';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-28, -32, 56, 64, 6);
      ctx.fill();
      ctx.stroke();

      // Clock triangle
      ctx.beginPath();
      ctx.moveTo(-28, 14);
      ctx.lineTo(-20, 20);
      ctx.lineTo(-28, 26);
      ctx.stroke();

      ctx.fillStyle = '#c7d2fe';
      ctx.font = 'bold 10px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.fillText('D', -22, -17);
      ctx.textAlign = 'right';
      ctx.fillText('Q', 22, -17);
      ctx.fillText('!Q', 22, 23);
      break;
    }

    case 'seven_seg': {
      const colorKey = String(comp.props.color ?? 'cyan');
      const pal = LED_RGB[colorKey] ?? LED_RGB.cyan!;
      const currents = telemetry?.pinCurrents ?? [];

      // Pins
      ctx.beginPath();
      for (const p of def.pins) {
        ctx.moveTo(p.dx, p.dy);
        ctx.lineTo(p.dx < 0 ? -46 : 0, p.dy < 70 ? p.dy : 64);
      }
      ctx.stroke();

      // Bezel
      ctx.fillStyle = '#070b14';
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-46, -70, 92, 134, 8);
      ctx.fill();
      ctx.stroke();

      // Segments a..g (0..6)
      const segGeom: Array<[number, number, number, number]> = [
        [-22, -52, 44, 8], // a top
        [22, -44, 8, 38],  // b top-right
        [22, 2, 8, 38],    // c bot-right
        [-22, 40, 44, 8],  // d bot
        [-30, 2, 8, 38],   // e bot-left
        [-30, -44, 8, 38], // f top-left
        [-22, -6, 44, 8],  // g mid
      ];
      for (let i = 0; i < 7; i++) {
        const curMa = (currents[i] ?? 0) * 1000;
        const on = curMa > 0.3;
        const alpha = on ? Math.min(1, 0.3 + (curMa / 15) * 0.7) : 0.12;
        const [sx, sy, sw, sh] = segGeom[i]!;
        ctx.fillStyle = on ? `${pal.glow}${alpha})` : 'rgba(51, 65, 85, 0.25)';
        ctx.beginPath();
        ctx.roundRect(sx, sy, sw, sh, 3);
        ctx.fill();
      }
      break;
    }

    case 'relay': {
      const closed = Boolean(telemetry?.relayClosed);
      ctx.beginPath();
      // Left coil leads
      ctx.moveTo(-40, -20);
      ctx.lineTo(-26, -20);
      ctx.moveTo(-40, 20);
      ctx.lineTo(-26, 20);
      // Right switch leads
      ctx.moveTo(40, -20);
      ctx.lineTo(20, -20);
      ctx.moveTo(40, 20);
      ctx.lineTo(20, 20);
      ctx.moveTo(40, 0);
      ctx.lineTo(28, 0);
      ctx.lineTo(28, 28);
      ctx.lineTo(4, 28);
      ctx.lineTo(4, 0);
      ctx.stroke();

      // Enclosure
      ctx.fillStyle = '#090f1d';
      ctx.strokeStyle = closed ? '#10b981' : '#38bdf8';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.roundRect(-32, -34, 64, 68, 6);
      ctx.fill();
      ctx.stroke();

      // Coil turns & core
      ctx.strokeStyle = closed ? '#34d399' : '#64748b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-26, -20);
      ctx.lineTo(-22, -20);
      for (let k = 0; k < 4; k++) {
        ctx.arc(-22, -15 + k * 10, 5, -Math.PI / 2, Math.PI / 2, false);
      }
      ctx.moveTo(-22, 20);
      ctx.lineTo(-26, 20);
      ctx.moveTo(-12, -20);
      ctx.lineTo(-12, 20);
      ctx.moveTo(-8, -20);
      ctx.lineTo(-8, 20);
      ctx.stroke();

      // Magnetic actuation dashed link
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = closed ? 'rgba(52, 211, 153, 0.85)' : 'rgba(148, 163, 184, 0.35)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(-6, 0);
      ctx.lineTo(12, closed ? -10 : 10);
      ctx.stroke();
      ctx.restore();

      // Contacts + moving SPDT armature
      ctx.fillStyle = closed ? '#10b981' : '#64748b';
      for (const cy of [-20, 20]) {
        ctx.beginPath();
        ctx.arc(20, cy, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = closed ? '#00f0ff' : '#e2e8f0';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(4, 0);
      ctx.lineTo(20, closed ? -18 : 18);
      ctx.stroke();

      ctx.fillStyle = '#94a3b8';
      ctx.font = 'bold 8px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('NO', 22, -28);
      ctx.fillText('NC', 22, 28);
      break;
    }

    case 'pnp_bjt': {
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-10, 0);
      ctx.moveTo(-10, -18);
      ctx.lineTo(-10, 18);
      // Emitter at top (20, -40), Collector at bottom (20, 40)
      ctx.moveTo(-10, -8);
      ctx.lineTo(20, -24);
      ctx.lineTo(20, -40);
      ctx.moveTo(-10, 8);
      ctx.lineTo(20, 24);
      ctx.lineTo(20, 40);
      ctx.strokeStyle = '#94a3b8';
      ctx.stroke();

      ctx.strokeStyle = '#c084fc';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(4, 0, 24, 0, Math.PI * 2);
      ctx.stroke();

      // Emitter arrow pointing INWARD toward base bar
      ctx.fillStyle = '#c084fc';
      ctx.beginPath();
      ctx.moveTo(-6, -10);
      ctx.lineTo(6, -11);
      ctx.lineTo(1, -20);
      ctx.closePath();
      ctx.fill();
      break;
    }

    case 'pmos': {
      // Gate lead with inversion bubble
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-22, 0);
      ctx.strokeStyle = '#94a3b8';
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(-14, -14);
      ctx.lineTo(-14, 14);
      // Source (top), channel, Drain (bottom)
      ctx.moveTo(-6, -16);
      ctx.lineTo(-6, -8);
      ctx.moveTo(-6, -4);
      ctx.lineTo(-6, 4);
      ctx.moveTo(-6, 8);
      ctx.lineTo(-6, 16);
      ctx.moveTo(-6, -12);
      ctx.lineTo(20, -12);
      ctx.lineTo(20, -40);
      ctx.moveTo(-6, 0);
      ctx.lineTo(20, 0);
      ctx.lineTo(20, -12);
      ctx.moveTo(-6, 12);
      ctx.lineTo(20, 12);
      ctx.lineTo(20, 40);
      ctx.strokeStyle = '#c084fc';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#090f1d';
      ctx.strokeStyle = '#c084fc';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.arc(-18, 0, 3.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = 'rgba(192, 132, 252, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(4, 0, 24, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }

    case 'jkff': {
      ctx.beginPath();
      ctx.moveTo(-40, -20);
      ctx.lineTo(-28, -20);
      ctx.moveTo(-40, 0);
      ctx.lineTo(-28, 0);
      ctx.moveTo(-40, 20);
      ctx.lineTo(-28, 20);
      ctx.moveTo(28, -20);
      ctx.lineTo(40, -20);
      ctx.moveTo(28, 20);
      ctx.lineTo(40, 20);
      ctx.stroke();

      ctx.fillStyle = '#0b1220';
      ctx.strokeStyle = '#6366f1';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-28, -34, 56, 68, 6);
      ctx.fill();
      ctx.stroke();

      // Clock triangle
      ctx.beginPath();
      ctx.moveTo(-28, -5);
      ctx.lineTo(-21, 0);
      ctx.lineTo(-28, 5);
      ctx.stroke();

      ctx.fillStyle = '#c7d2fe';
      ctx.font = 'bold 10px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('J', -22, -20);
      ctx.fillText('K', -22, 20);
      ctx.textAlign = 'right';
      ctx.fillText('Q', 22, -20);
      ctx.fillText('!Q', 22, 20);

      const qHigh = telemetry?.logicStates?.q === '1';
      ctx.fillStyle = qHigh ? '#00f0ff' : '#334155';
      ctx.beginPath();
      ctx.arc(0, 0, 4, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'counter4': {
      ctx.beginPath();
      ctx.moveTo(-40, -40);
      ctx.lineTo(-32, -40);
      ctx.moveTo(-40, 0);
      ctx.lineTo(-32, 0);
      ctx.moveTo(-40, 40);
      ctx.lineTo(-32, 40);
      for (const qy of [-40, -20, 0, 20, 40]) {
        ctx.moveTo(32, qy);
        ctx.lineTo(40, qy);
      }
      ctx.stroke();

      ctx.fillStyle = '#0b1220';
      ctx.strokeStyle = '#0ea5e9';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-32, -52, 64, 104, 6);
      ctx.fill();
      ctx.stroke();

      // CLK edge notch
      ctx.beginPath();
      ctx.moveTo(-32, -44);
      ctx.lineTo(-26, -40);
      ctx.lineTo(-32, -36);
      ctx.stroke();

      const ls = telemetry?.logicStates;
      const b0 = ls?.q0 === '1' ? 1 : 0;
      const b1 = ls?.q1 === '1' ? 2 : 0;
      const b2 = ls?.q2 === '1' ? 4 : 0;
      const b3 = ls?.q3 === '1' ? 8 : 0;
      const hexVal = (b0 + b1 + b2 + b3).toString(16).toUpperCase();

      ctx.fillStyle = '#94a3b8';
      ctx.font = 'bold 8px ui-monospace, monospace';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText('CLK', -24, -40);
      ctx.fillText('EN', -27, 0);
      ctx.fillText('RST', -27, 40);

      ctx.textAlign = 'right';
      ctx.fillText('Q0', 28, -40);
      ctx.fillText('Q1', 28, -20);
      ctx.fillText('Q2', 28, 0);
      ctx.fillText('Q3', 28, 20);
      ctx.fillText('RCO', 28, 40);

      ctx.fillStyle = '#00f0ff';
      ctx.font = 'bold 14px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(hexVal, 0, -14);
      ctx.fillStyle = '#64748b';
      ctx.font = 'bold 8px ui-monospace, monospace';
      ctx.fillText('4-BIT', 0, 4);
      break;
    }

    case 'mux4': {
      ctx.beginPath();
      for (const dy of [-40, -20, 0, 20]) {
        ctx.moveTo(-40, dy);
        ctx.lineTo(-26, dy);
      }
      ctx.moveTo(26, 0);
      ctx.lineTo(40, 0);
      ctx.moveTo(-20, 60);
      ctx.lineTo(-20, 39);
      ctx.moveTo(20, 60);
      ctx.lineTo(20, 24);
      ctx.stroke();

      // Trapezoid body
      ctx.fillStyle = '#0b1220';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-26, -54);
      ctx.lineTo(26, -24);
      ctx.lineTo(26, 22);
      ctx.lineTo(-26, 44);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#94a3b8';
      ctx.font = 'bold 8px ui-monospace, monospace';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText('0', -22, -40);
      ctx.fillText('1', -22, -20);
      ctx.fillText('2', -22, 0);
      ctx.fillText('3', -22, 20);
      ctx.textAlign = 'center';
      ctx.fillText('S0', -16, 31);
      ctx.fillText('S1', 16, 17);
      ctx.textAlign = 'right';
      ctx.fillText('Y', 22, 0);

      ctx.fillStyle = '#00f0ff';
      ctx.font = 'bold 9px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('MUX', 2, -10);
      break;
    }

    case 'lcd_16x2': {
      const blKey = String(comp.props.backlight ?? 'cyan');
      const blPalette =
        blKey === 'green'
          ? { bg: '#052e16', border: '#10b981', text: '#4ade80' }
          : blKey === 'amber'
            ? { bg: '#291504', border: '#f59e0b', text: '#fbbf24' }
            : { bg: '#05202e', border: '#00f0ff', text: '#67e8f9' };

      // Bottom header pin stubs
      ctx.beginPath();
      for (const p of def.pins) {
        ctx.moveTo(p.dx, p.dy);
        ctx.lineTo(p.dx, 48);
      }
      ctx.strokeStyle = '#94a3b8';
      ctx.stroke();

      // PCB Bezel
      ctx.fillStyle = '#071422';
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-114, -54, 228, 102, 8);
      ctx.fill();
      ctx.stroke();

      // Glowing dot-matrix display window
      ctx.fillStyle = blPalette.bg;
      ctx.strokeStyle = blPalette.border;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(-102, -44, 204, 72, 4);
      ctx.fill();
      ctx.stroke();

      const line0 = telemetry?.lcdLines?.[0] ?? 'Eleclyra        ';
      const line1 = telemetry?.lcdLines?.[1] ?? '16x2 HD44780 LCD';
      ctx.fillStyle = blPalette.text;
      ctx.font = 'bold 13px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(line0.slice(0, 16), -92, -20);
      ctx.fillText(line1.slice(0, 16), -92, 6);

      // Pin labels along bottom bezel edge
      ctx.fillStyle = '#94a3b8';
      ctx.font = 'bold 8px ui-monospace, monospace';
      ctx.textAlign = 'center';
      for (const p of def.pins) {
        ctx.fillText(p.label, p.dx, 40);
      }
      break;
    }

    case 'fpga':
    case 'mcu_rv32':
    case 'mcu_avr':
    case 'mcu_rp2040': {
      const isMcu = isMcuComponentType(comp.type);
      const hw = def.width / 2 - 14;
      const hh = def.height / 2 - 8;
      const accent =
        comp.type === 'mcu_avr'
          ? '#10b981'
          : comp.type === 'mcu_rp2040'
            ? '#f59e0b'
            : isMcu
              ? '#00f0ff'
              : '#a855f7';
      const innerStroke =
        comp.type === 'mcu_avr'
          ? 'rgba(16, 185, 129, 0.24)'
          : comp.type === 'mcu_rp2040'
            ? 'rgba(245, 158, 11, 0.24)'
            : isMcu
              ? 'rgba(0, 240, 255, 0.22)'
              : 'rgba(168, 85, 247, 0.24)';

      // Pin stubs
      ctx.beginPath();
      for (const p of def.pins) {
        const bx = p.dx <= -hw ? -hw : p.dx >= hw ? hw : p.dx;
        const by = p.dy <= -hh ? -hh : p.dy >= hh ? hh : p.dy;
        ctx.moveTo(p.dx, p.dy);
        ctx.lineTo(bx, by);
      }
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.75;
      ctx.stroke();

      // Package chip body
      ctx.fillStyle = '#090f1d';
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, hw * 2, hh * 2, 8);
      ctx.fill();
      ctx.stroke();

      // Subtle inner silicon die frame
      ctx.strokeStyle = innerStroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(-hw + 18, -hh + 28, hw * 2 - 36, hh * 2 - 56);

      // Pin labels inside chip edge (shows Verilog mapped signal when rebound)
      const fpgaBindingMap =
        !isMcu && fpga?.pinBindings
          ? new Map(fpga.pinBindings.map((b) => [b.pinId, b]))
          : null;
      ctx.font = '10px ui-monospace, monospace';
      ctx.textBaseline = 'middle';
      for (const p of def.pins) {
        const binding = fpgaBindingMap?.get(p.id);
        const mappedSuffix =
          binding?.flatPort && binding.flatPort.toLowerCase() !== p.id.toLowerCase()
            ? `:${binding.flatPort}`
            : '';
        const text = `${p.label}${mappedSuffix}`;
        ctx.fillStyle = binding?.direction === 'unused' ? '#475569' : '#94a3b8';
        if (p.dx < -hw + 2) {
          ctx.textAlign = 'left';
          ctx.fillText(text, -hw + 5, p.dy);
        } else if (p.dx > hw - 2) {
          ctx.textAlign = 'right';
          ctx.fillText(text, hw - 5, p.dy);
        } else {
          ctx.textAlign = 'center';
          ctx.fillText(text, p.dx, hh - 9);
        }
      }

      // Header & live status
      const devId = typeof comp.props.deviceId === 'string' ? comp.props.deviceId : '';
      const fpgaProfileId = String(
        fpga?.boardProfile ?? comp.props.boardProfile ?? 'ice40_hx8k',
      );
      const titleText = devId
        ? def.shortName.toUpperCase()
        : comp.type === 'mcu_avr'
          ? 'ATMEGA328P AVR8'
          : comp.type === 'mcu_rp2040'
            ? 'RP2040 ARM M0+'
            : isMcu
              ? 'ELECLYRA UNO RV32'
              : fpgaProfileId === 'artix7_35t'
                ? 'ARTIX-7 XC7A35T'
                : fpgaProfileId === 'ice40_up5k'
                  ? 'ICE40-UP5K FPGA'
                  : fpgaProfileId === 'cyclone4_ep4ce6'
                    ? 'CYCLONE IV FPGA'
                    : fpgaProfileId === 'generic_fpga'
                      ? 'VERILOG FPGA'
                      : 'ICE40-HX8K FPGA';
      ctx.fillStyle = accent;
      ctx.font = 'bold 11px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(titleText, 0, -hh + 14);

      if (isMcu && mcu) {
        // Live onboard LED indicator (D13 on RV32/AVR, GP25 on RP2040)
        const ledBit = comp.type === 'mcu_rp2040' ? 25 : 13;
        const ledOn = ((mcu.gpioOut >>> ledBit) & 1) === 1;
        ctx.fillStyle = ledOn ? '#10b981' : '#1e293b';
        ctx.beginPath();
        ctx.arc(0, -14, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#cbd5e1';
        ctx.font = '10px ui-monospace, monospace';
        ctx.fillText(`PC: 0x${mcu.pc.toString(16).padStart(3, '0')}`, 0, 8);
        ctx.fillStyle = mcu.compiled ? '#10b981' : '#ef4444';
        ctx.fillText(mcu.compiled ? `${mcu.cycles.toLocaleString()} cyc` : 'FW ERR', 0, 24);
      } else if (!isMcu) {
        const bankA = fpga?.bankAVccio ?? Number(comp.props.bankAVccio ?? comp.props.vdd ?? 3.3);
        const bankB = fpga?.bankBVccio ?? Number(comp.props.bankBVccio ?? 3.3);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '9px ui-monospace, monospace';
        ctx.fillText(`BA:${bankA.toFixed(1)}V  BB:${bankB.toFixed(1)}V`, 0, -34);

        const leds = fpga?.onboardLeds ?? 0;
        const sws = fpga?.onboardSwitches ?? (Number(comp.props.swMask ?? 0) & 0x0f);

        // 4 onboard surface-mount status LEDs (LD0..LD3)
        for (let i = 0; i < 4; i++) {
          const lx = -21 + i * 14;
          const ly = -16;
          const on = ((leds >> i) & 1) === 1;
          ctx.fillStyle = on ? '#10b981' : '#1e293b';
          ctx.strokeStyle = on ? '#34d399' : '#334155';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(lx, ly, 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }

        // LUT / FF utilization
        if (fpga) {
          ctx.fillStyle = fpga.compiled ? '#c084fc' : '#ef4444';
          ctx.font = '10px ui-monospace, monospace';
          ctx.fillText(
            fpga.compiled ? `${fpga.lutCount} LUT · ${fpga.ffCount} FF` : 'SYNTH ERROR',
            0,
            2,
          );
          const cnt = fpga.regValues['count'];
          if (cnt !== undefined) {
            ctx.fillStyle = '#00f0ff';
            ctx.fillText(`cnt=${cnt}`, 0, 18);
          }
        }

        // 4 onboard DIP/slide switches (SW0..SW3)
        for (let i = 0; i < 4; i++) {
          const sx = -24 + i * 16;
          const sy = 36;
          const active = ((sws >> i) & 1) === 1;
          ctx.fillStyle = '#0f172a';
          ctx.strokeStyle = active ? '#00f0ff' : '#475569';
          ctx.lineWidth = 1;
          ctx.fillRect(sx - 4, sy - 6, 8, 12);
          ctx.strokeRect(sx - 4, sy - 6, 8, 12);
          ctx.fillStyle = active ? '#00f0ff' : '#64748b';
          ctx.fillRect(sx - 2.5, active ? sy - 4.5 : sy + 0.5, 5, 4);
        }
      }
      break;
    }

    case 'custom_ic': {
      const hw = def.width / 2 - 12;
      const hh = def.height / 2 - 10;
      const brainMode = customIc?.brainMode ?? 'script';
      const pkg = customIc?.packageType ?? 'dip';
      const accent = customIc?.accentColor ?? getBrainAccentColor(brainMode);

      // Pin leads connecting boundary pin positions to chip package edge
      ctx.beginPath();
      for (const p of def.pins) {
        const bx = p.dx <= -hw ? -hw : p.dx >= hw ? hw : p.dx;
        const by = p.dy <= -hh ? -hh : p.dy >= hh ? hh : p.dy;
        ctx.moveTo(p.dx, p.dy);
        ctx.lineTo(bx, by);
      }
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.75;
      ctx.stroke();

      // Package outline (QFP adds corner chamfer look via smaller radius)
      ctx.fillStyle = '#090f1d';
      ctx.strokeStyle = telemetry?.scriptError ? '#f43f5e' : accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, hw * 2, hh * 2, pkg === 'qfp' ? 4 : 7);
      ctx.fill();
      ctx.stroke();

      // DIP top notch or Pin-1 corner dot + BGA ball matrix
      if (pkg === 'dip') {
        ctx.beginPath();
        ctx.arc(0, -hh, 7, 0, Math.PI, false);
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      } else {
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(-hw + 8, -hh + 8, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }

      if (pkg === 'bga') {
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.35;
        for (const bx of [-12, 0, 12]) {
          for (const by of [-8, 4, 16]) {
            ctx.beginPath();
            ctx.arc(bx, by, 1.8, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.globalAlpha = 1;
      }

      // Pin labels cleanly inside edge on all 4 sides
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '9px ui-monospace, monospace';
      for (const p of def.pins) {
        if (p.dx < -hw + 2) {
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(p.label, -hw + 5, p.dy);
        } else if (p.dx > hw - 2) {
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          ctx.fillText(p.label, hw - 5, p.dy);
        } else if (p.dy < -hh + 2) {
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(p.label, p.dx, -hh + 4);
        } else {
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillText(p.label, p.dx, hh - 4);
        }
      }

      // Chip title + package & engine badge
      ctx.fillStyle = accent;
      ctx.font = 'bold 10.5px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(customIc?.shortName ?? def.shortName, 0, -4);

      ctx.fillStyle = telemetry?.scriptError ? '#fda4af' : '#94a3b8';
      ctx.font = '8.5px ui-monospace, monospace';
      ctx.fillText(
        telemetry?.scriptError ? 'ERR' : `${pkg.toUpperCase()}·${brainMode.slice(0, 3).toUpperCase()}`,
        0,
        10,
      );
      break;
    }

    default: {
      drawExtendedComponentSymbol(ctx, comp, def, telemetry);
      break;
    }
  }

  ctx.restore();

  // Draw crisp unrotated label & pin pads in world coordinates
  const pins = getAllWorldPins(comp, customMap);
  for (const p of pins) {
    ctx.fillStyle = '#060911';
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // Component tag below/above component
  if (comp.type !== 'ground') {
    let subVal = '';
    if (comp.type === 'resistor') subVal = formatEng(Number(comp.props.resistance ?? 220), 'Ω');
    else if (comp.type === 'capacitor') subVal = formatEng(Number(comp.props.capacitance ?? 1e-5), 'F');
    else if (comp.type === 'inductor') subVal = formatEng(Number(comp.props.inductance ?? 1e-2), 'H');
    else if (comp.type === 'dc_source') subVal = `${Number(comp.props.voltage ?? 5).toFixed(1)}V`;
    else if (comp.type === 'battery') subVal = `${Number(comp.props.voltage ?? 3.7).toFixed(1)}V`;
    else if (comp.type === 'fuse') subVal = `${Number(comp.props.ratingAmps ?? 1)}A`;
    else if (comp.type === 'zener') subVal = `${Number(comp.props.vz ?? 3.3)}V`;
    else if (comp.type === 'potentiometer') subVal = `${Math.round(Number(comp.props.wiper ?? 0.5) * 100)}%`;

    const yOff =
      comp.rotation === 90 || comp.rotation === 270
        ? def.width / 2 + 13
        : def.height / 2 + 12;

    if (!isMcuComponentType(comp.type) && comp.type !== 'fpga' && comp.type !== 'seven_seg') {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '10px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(subVal ? `${comp.label} · ${subVal}` : comp.label, comp.x, comp.y + yOff);
    }
  }
}
