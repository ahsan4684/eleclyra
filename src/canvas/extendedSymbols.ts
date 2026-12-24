import type { ComponentDefinition, ComponentTelemetry, PlacedComponent } from '../engine/types.ts';
import { MONO } from './theme.ts';

/**
 * Renders extended IEEE/ANSI vector schematic symbols and DIP/IC blocks
 * for passive sensors, magnetics, protection devices, power semis, ICs, interfaces & motors.
 */
export function drawExtendedComponentSymbol(
  ctx: CanvasRenderingContext2D,
  comp: PlacedComponent,
  def: ComponentDefinition,
  telemetry?: ComponentTelemetry,
): boolean {
  const overloaded = Boolean(telemetry?.overloaded || telemetry?.burnedOut);
  const strokeMain = overloaded ? '#ef4444' : '#94a3b8';

  switch (comp.type) {
    case 'battery': {
      ctx.beginPath();
      ctx.moveTo(0, -40);
      ctx.lineTo(0, -10);
      ctx.moveTo(0, 10);
      ctx.lineTo(0, 40);
      ctx.stroke();
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-16, -10);
      ctx.lineTo(16, -10);
      ctx.moveTo(-16, 4);
      ctx.lineTo(16, 4);
      ctx.stroke();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-8, -3);
      ctx.lineTo(8, -3);
      ctx.moveTo(-8, 10);
      ctx.lineTo(8, 10);
      ctx.stroke();
      ctx.fillStyle = '#34d399';
      ctx.font = `bold 10px ${MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText('+', 10, -18);
      if (telemetry?.socPct !== undefined) {
        ctx.fillStyle = telemetry.socPct > 20 ? '#34d399' : '#f59e0b';
        ctx.font = `bold 9px ${MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText(`${Math.round(telemetry.socPct)}%`, 0, -24);
      }
      return true;
    }

    case 'current_source': {
      ctx.beginPath();
      ctx.moveTo(0, -40);
      ctx.lineTo(0, -18);
      ctx.moveTo(0, 18);
      ctx.lineTo(0, 40);
      ctx.stroke();
      ctx.fillStyle = '#090f1d';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Arrow pointing towards + terminal (up)
      ctx.beginPath();
      ctx.moveTo(0, 10);
      ctx.lineTo(0, -10);
      ctx.lineTo(-5, -4);
      ctx.moveTo(0, -10);
      ctx.lineTo(5, -4);
      ctx.stroke();
      return true;
    }

    case 'solar_cell': {
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-22, 0);
      ctx.moveTo(22, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();
      ctx.fillStyle = '#0c1b33';
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-22, -22, 44, 44, 5);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.6)';
      ctx.lineWidth = 1;
      for (const g of [-11, 0, 11]) {
        ctx.beginPath();
        ctx.moveTo(g, -20);
        ctx.lineTo(g, 20);
        ctx.moveTo(-20, g);
        ctx.lineTo(20, g);
        ctx.stroke();
      }
      return true;
    }

    case 'fuse':
    case 'ptc_fuse':
    case 'breaker': {
      const blown = Boolean(telemetry?.burnedOut || comp.props.tripped);
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-20, 0);
      ctx.moveTo(20, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();
      ctx.fillStyle = blown ? '#3b0d14' : '#0b1220';
      ctx.strokeStyle = blown ? '#ef4444' : comp.type === 'ptc_fuse' ? '#f59e0b' : '#38bdf8';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.roundRect(-20, -11, 40, 22, 4);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      if (blown) {
        ctx.strokeStyle = '#ef4444';
        ctx.moveTo(-15, 0);
        ctx.lineTo(-5, -5);
        ctx.moveTo(5, 5);
        ctx.lineTo(15, 0);
      } else if (comp.type === 'breaker') {
        ctx.strokeStyle = '#10b981';
        ctx.moveTo(-14, 0);
        ctx.quadraticCurveTo(0, -10, 14, 0);
      } else {
        ctx.strokeStyle = '#38bdf8';
        ctx.moveTo(-16, 0);
        ctx.bezierCurveTo(-8, -10, -2, -10, 0, 0);
        ctx.bezierCurveTo(2, 10, 8, 10, 16, 0);
      }
      ctx.stroke();
      if (comp.type === 'ptc_fuse') {
        ctx.fillStyle = '#fbbf24';
        ctx.font = `bold 7.5px ${MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText('PTC', 0, -15);
      }
      return true;
    }

    case 'ldr':
    case 'thermistor':
    case 'varistor': {
      // IEC resistor body with the mark that says what changes it
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-20, 0);
      ctx.moveTo(20, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();
      ctx.fillStyle = '#0c1322';
      ctx.strokeStyle = overloaded ? '#ef4444' : comp.type === 'ldr' ? '#fbbf24' : comp.type === 'thermistor' ? '#fb7185' : '#38bdf8';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.roundRect(-20, -8, 40, 16, 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      if (comp.type === 'ldr') {
        // two arrows of light falling on it
        for (const x of [-10, 4]) {
          ctx.moveTo(x - 9, -23);
          ctx.lineTo(x, -12);
          ctx.moveTo(x - 6, -13);
          ctx.lineTo(x, -12);
          ctx.lineTo(x - 1, -18);
        }
      } else {
        // slanted stroke with a flat foot
        ctx.moveTo(-22, 15);
        ctx.lineTo(-13, 15);
        ctx.lineTo(15, -15);
      }
      ctx.stroke();
      if (comp.type !== 'ldr') {
        ctx.fillStyle = '#e2e8f0';
        ctx.font = `bold 9px ${MONO}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(comp.type === 'thermistor' ? 't°' : 'U', 22, -14);
      }
      return true;
    }

    case 'tvs_diode': {
      // two zeners back to back
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-18, 0);
      ctx.moveTo(18, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();
      ctx.fillStyle = '#0c1322';
      ctx.strokeStyle = overloaded ? '#ef4444' : '#f43f5e';
      ctx.lineWidth = 1.8;
      for (const s of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(s * 18, -11);
        ctx.lineTo(s * 18, 11);
        ctx.lineTo(0, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(-5, -15);
      ctx.lineTo(0, -11);
      ctx.lineTo(0, 11);
      ctx.lineTo(5, 15);
      ctx.stroke();
      return true;
    }

    case 'solenoid': {
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-24, 0);
      ctx.moveTo(24, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();
      ctx.strokeStyle = '#a855f7';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) ctx.arc(-18 + i * 12, 0, 6, Math.PI, 0, false);
      ctx.stroke();
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-22, -11);
      ctx.lineTo(22, -11);
      ctx.stroke();
      return true;
    }

    case 'transformer':
    case 'coupled_inductor':
    case 'transformer_ct': {
      const hh = def.height / 2;
      ctx.beginPath();
      ctx.moveTo(-40, -20);
      ctx.lineTo(-22, -20);
      ctx.moveTo(-40, 20);
      ctx.lineTo(-22, 20);
      if (comp.type === 'transformer_ct') {
        ctx.moveTo(40, -40);
        ctx.lineTo(22, -40);
        ctx.moveTo(40, 0);
        ctx.lineTo(22, 0);
        ctx.moveTo(40, 40);
        ctx.lineTo(22, 40);
      } else {
        ctx.moveTo(40, -20);
        ctx.lineTo(22, -20);
        ctx.moveTo(40, 20);
        ctx.lineTo(22, 20);
      }
      ctx.stroke();

      // Primary & secondary windings
      ctx.strokeStyle = '#a855f7';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) ctx.arc(-22, -15 + i * 10, 5, -Math.PI / 2, Math.PI / 2, false);
      ctx.stroke();
      ctx.strokeStyle = '#38bdf8';
      ctx.beginPath();
      const sSpan = comp.type === 'transformer_ct' ? 8 : 4;
      const sStart = comp.type === 'transformer_ct' ? -35 : -15;
      for (let i = 0; i < sSpan; i++) ctx.arc(22, sStart + i * 10, 5, Math.PI / 2, -Math.PI / 2, false);
      ctx.stroke();

      // Magnetic core bars
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-3, -hh + 8);
      ctx.lineTo(-3, hh - 8);
      ctx.moveTo(3, -hh + 8);
      ctx.lineTo(3, hh - 8);
      ctx.stroke();
      return true;
    }

    case 'photodiode':
    case 'varactor':
    case 'tunnel_diode':
    case 'diac': {
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(40, 0);
      ctx.stroke();
      ctx.fillStyle = '#090f1d';
      ctx.strokeStyle = comp.type === 'photodiode' ? '#fbbf24' : comp.type === 'varactor' ? '#38bdf8' : '#10b981';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-10, -11);
      ctx.lineTo(10, 0);
      ctx.lineTo(-10, 11);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(10, -11);
      ctx.lineTo(10, 11);
      if (comp.type === 'diac') {
        ctx.moveTo(-10, -11);
        ctx.lineTo(-10, 11);
      } else if (comp.type === 'varactor') {
        ctx.moveTo(15, -11);
        ctx.lineTo(15, 11);
      }
      ctx.stroke();
      return true;
    }

    case 'bridge_rectifier': {
      ctx.beginPath();
      ctx.moveTo(-40, -20);
      ctx.lineTo(-22, -20);
      ctx.moveTo(-40, 20);
      ctx.lineTo(-22, 20);
      ctx.moveTo(40, -20);
      ctx.lineTo(22, -20);
      ctx.moveTo(40, 20);
      ctx.lineTo(22, 20);
      ctx.stroke();
      ctx.fillStyle = '#090f1d';
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.roundRect(-24, -28, 48, 56, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#34d399';
      ctx.font = `bold 9.5px ${MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText('BRG', 0, -4);
      ctx.font = `8px ${MONO}`;
      ctx.fillStyle = '#94a3b8';
      ctx.fillText('AC → DC', 0, 10);
      return true;
    }

    case 'darlington_npn':
    case 'nmos_depletion':
    case 'jfet_n':
    case 'igbt':
    case 'scr':
    case 'triac': {
      ctx.beginPath();
      for (const p of def.pins) {
        ctx.moveTo(p.dx, p.dy);
        ctx.lineTo(p.dx * 0.45, p.dy * 0.45);
      }
      ctx.stroke();
      ctx.fillStyle = '#090f1d';
      ctx.strokeStyle = overloaded ? '#ef4444' : comp.type === 'scr' || comp.type === 'triac' ? '#f59e0b' : '#10b981';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#e2e8f0';
      ctx.font = `bold 9px ${MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(def.shortName, 0, 0);
      return true;
    }

    case 'optocoupler': {
      ctx.beginPath();
      for (const p of def.pins) {
        ctx.moveTo(p.dx, p.dy);
        ctx.lineTo(p.dx * 0.65, p.dy);
      }
      ctx.stroke();
      ctx.fillStyle = '#090f1d';
      ctx.strokeStyle = '#14b8a6';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.roundRect(-28, -28, 56, 56, 6);
      ctx.fill();
      ctx.stroke();
      // Dashed isolation barrier down center
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = '#475569';
      ctx.beginPath();
      ctx.moveTo(0, -24);
      ctx.lineTo(0, 24);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#2dd4bf';
      ctx.font = `bold 8.5px ${MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText('OPTO', 0, -14);
      ctx.fillStyle = '#f59e0b';
      ctx.fillText('⟶', 0, 4);
      return true;
    }

    case 'dc_motor':
    case 'stepper_motor':
    case 'servo_motor': {
      ctx.beginPath();
      for (const p of def.pins) {
        ctx.moveTo(p.dx, p.dy);
        ctx.lineTo(p.dx * 0.55, p.dy * 0.55);
      }
      ctx.stroke();
      ctx.fillStyle = overloaded ? '#451a1a' : '#090f1d';
      ctx.strokeStyle = overloaded ? '#ef4444' : '#f97316';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 0, 24, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fdba74';
      ctx.font = `bold 10px ${MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(def.shortName, 0, -4);
      const rpmVal = telemetry?.motorRpm ?? 0;
      ctx.fillStyle = '#00f0ff';
      ctx.font = `8.5px ${MONO}`;
      ctx.fillText(comp.type === 'servo_motor' ? `${rpmVal}°` : `${rpmVal} RPM`, 0, 10);
      return true;
    }

    default: {
      // Clean universal parametric IC / Switch / Interface package symbol preserving pin positions & labels
      const hw = def.width / 2 - 12;
      const hh = def.height / 2 - 8;
      ctx.beginPath();
      for (const p of def.pins) {
        ctx.moveTo(p.dx, p.dy);
        if (Math.abs(p.dx) >= def.width / 2 - 1) {
          ctx.lineTo(Math.sign(p.dx) * hw, p.dy);
        } else {
          ctx.lineTo(p.dx, Math.sign(p.dy) * hh);
        }
      }
      ctx.stroke();

      ctx.fillStyle = '#090f1d';
      ctx.strokeStyle = overloaded ? '#ef4444' : strokeMain === '#94a3b8' ? '#38bdf8' : strokeMain;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, hw * 2, hh * 2, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#94a3b8';
      ctx.font = `7.5px ${MONO}`;
      ctx.textBaseline = 'middle';
      for (const p of def.pins) {
        if (p.dx <= -def.width / 2 + 2) {
          ctx.textAlign = 'left';
          ctx.fillText(p.label, -hw + 4, p.dy);
        } else if (p.dx >= def.width / 2 - 2) {
          ctx.textAlign = 'right';
          ctx.fillText(p.label, hw - 4, p.dy);
        } else if (p.dy <= -def.height / 2 + 2) {
          ctx.textAlign = 'center';
          ctx.fillText(p.label, p.dx, -hh + 8);
        } else {
          ctx.textAlign = 'center';
          ctx.fillText(p.label, p.dx, hh - 8);
        }
      }

      ctx.fillStyle = '#38bdf8';
      ctx.font = `bold 9.5px ${MONO}`;
      ctx.textAlign = 'center';
      if (comp.props.deviceId === 'ws2812b') {
        const col = telemetry?.rgb ?? String(comp.props.colorHex ?? '#00f0ff');
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(0, -10, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#e2e8f0';
        ctx.fillText('WS2812B', 0, 10);
      } else if (comp.props.deviceId === 'ssd1306_oled' || comp.props.deviceId === 'matrix_8x8') {
        ctx.fillStyle = comp.props.deviceId === 'ssd1306_oled' ? '#0ea5e9' : '#ef4444';
        ctx.fillRect(-16, -14, 32, 16);
        ctx.fillStyle = '#e2e8f0';
        ctx.fillText(def.shortName, 0, 14);
      } else {
        ctx.fillText(def.shortName, 0, 0);
      }
      return true;
    }
  }
}
