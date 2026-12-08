import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { DMM_MODE_LIST, readDmmMode } from '../engine/models/dmm.ts';
import { U } from './helpers.ts';
import { Box, Cyl, liveTel, pinLocal, type PartProps, type V3 } from './primitives.tsx';

/**
 * Handheld digital multimeter: yellow rubber holster, black body, live LCD (CanvasTexture), rotary dial
 * that points at the selected function, three jacks and test leads ending in probe tips.
 * The meter lies flat on the board; its jacks sit at the pin positions on the +Z edge.
 */

const LCD_W = 512;
const LCD_H = 200;

function drawLcd(canvas: HTMLCanvasElement, tel: ReturnType<typeof liveTel>, modeLabel: string): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const d = tel?.dmm;
  ctx.fillStyle = '#b9c9a3';
  ctx.fillRect(0, 0, LCD_W, LCD_H);
  ctx.fillStyle = '#1b2616';
  ctx.textBaseline = 'middle';
  // annunciators
  ctx.font = 'bold 26px ui-monospace, Consolas, monospace';
  ctx.textAlign = 'left';
  const flags: string[] = [];
  if (d?.auto) flags.push('AUTO');
  if (d?.hold) flags.push('HOLD');
  if (d?.rel) flags.push('REL');
  if (d && d.minMax !== 'off') flags.push(d.minMax.toUpperCase());
  if (d?.fuseBlown) flags.push('FUSE');
  if (d?.beeping) flags.push('BEEP');
  ctx.fillText(flags.join(' '), 14, 26);
  ctx.textAlign = 'right';
  ctx.fillText(d?.label ?? modeLabel, LCD_W - 14, 26);
  // main digits
  const text = d ? d.text : '----';
  ctx.textAlign = 'right';
  ctx.font = 'bold 120px ui-monospace, Consolas, monospace';
  let size = 120;
  while (ctx.measureText(text).width > LCD_W - 170 && size > 40) {
    size -= 6;
    ctx.font = `bold ${size}px ui-monospace, Consolas, monospace`;
  }
  ctx.fillText(text, LCD_W - 130, 100);
  ctx.textAlign = 'left';
  ctx.font = 'bold 54px ui-monospace, Consolas, monospace';
  ctx.fillText(d?.unit ?? '', LCD_W - 120, 100);
  ctx.font = '26px ui-monospace, Consolas, monospace';
  ctx.fillText(d?.secondary ?? '', 14, 172);
  ctx.textAlign = 'right';
  ctx.fillText(d ? `RNG ${d.range}` : '', LCD_W - 14, 172);
}

function Probe({ from, to, color }: { from: V3; to: V3; color: string }) {
  const geo = useMemo(() => {
    const mid: V3 = [(from[0] + to[0]) / 2 + (to[0] - from[0]) * 0.1, 0.35, (from[2] + to[2]) / 2];
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(...from),
      new THREE.Vector3(...mid),
      new THREE.Vector3(to[0], 0.22, to[2] - 0.5),
    ]);
    return new THREE.TubeGeometry(curve, 24, 0.07, 8, false);
  }, [from, to]);
  return (
    <group>
      <mesh geometry={geo} castShadow>
        <meshStandardMaterial color={color} roughness={0.55} />
      </mesh>
      {/* probe handle + metal tip */}
      <Cyl r={0.13} h={0.9} position={[to[0], 0.22, to[2] - 0.05]} rotation={[Math.PI / 2, 0, 0]} color={color} rough={0.5} />
      <Cyl r={0.04} h={0.5} position={[to[0], 0.22, to[2] + 0.6]} rotation={[Math.PI / 2, 0, 0]} color="#e2e8f0" metal={0.95} rough={0.2} />
    </group>
  );
}

export function DmmPart({ comp, def }: PartProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const texRef = useRef<THREE.CanvasTexture | null>(null);
  const lastRef = useRef('');
  if (!canvasRef.current) {
    const c = document.createElement('canvas');
    c.width = LCD_W;
    c.height = LCD_H;
    canvasRef.current = c;
    texRef.current = new THREE.CanvasTexture(c);
    texRef.current.colorSpace = THREE.SRGBColorSpace;
    drawLcd(c, undefined, '----');
  }
  const mode = readDmmMode(comp);
  const modeIdx = Math.max(0, DMM_MODE_LIST.indexOf(mode));
  // pointer sweeps 270 degrees across the nine functions
  const dialAngle = -Math.PI * 0.75 + (modeIdx / (DMM_MODE_LIST.length - 1)) * Math.PI * 1.5;

  useFrame(() => {
    const tel = liveTel(comp.id);
    const d = tel?.dmm;
    const key = d
      ? `${d.text}|${d.unit}|${d.label}|${d.secondary}|${d.range}|${d.auto}|${d.hold}|${d.rel}|${d.minMax}|${d.fuseBlown}|${d.beeping}`
      : `none|${mode}`;
    if (key === lastRef.current || !canvasRef.current || !texRef.current) return;
    lastRef.current = key;
    drawLcd(canvasRef.current, tel, mode);
    texRef.current.needsUpdate = true;
  });

  const jacks = ['ma', 'com', 'vp'].map((id) => ({ id, p: pinLocal(def, def.pins.findIndex((q) => q.id === id)) }));
  const bodyZ = 0;
  const hx = U(def.width / 2) - 0.2;
  const hz = U(def.height / 2) - 0.25;
  const jackColor: Record<string, string> = { ma: '#dc2626', com: '#111827', vp: '#dc2626' };

  return (
    <group>
      {/* rubber holster + inner body */}
      <Box size={[hx * 2, 0.7, hz * 2]} position={[0, 0.4, bodyZ]} color="#eab308" rough={0.85} />
      <Box size={[hx * 2 - 0.45, 0.35, hz * 2 - 0.5]} position={[0, 0.9, bodyZ]} color="#1f2937" rough={0.45} />
      {/* LCD bezel + live LCD */}
      <Box size={[hx * 2 - 0.7, 0.08, 1.55]} position={[0, 1.1, -hz + 1.25]} color="#0b1220" rough={0.3} />
      <mesh position={[0, 1.16, -hz + 1.25]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[hx * 2 - 0.9, 1.35]} />
        <meshBasicMaterial map={texRef.current} toneMapped={false} />
      </mesh>
      {/* rotary dial with function ticks */}
      <group position={[0, 1.1, 0.75]}>
        <Cyl r={1.12} h={0.12} color="#0f172a" rough={0.5} />
        {DMM_MODE_LIST.map((m, i) => {
          const a = -Math.PI * 0.75 + (i / (DMM_MODE_LIST.length - 1)) * Math.PI * 1.5;
          return (
            <mesh key={m} position={[Math.sin(a) * 1.0, 0.08, -Math.cos(a) * 1.0]}>
              <boxGeometry args={[0.1, 0.05, 0.1]} />
              <meshStandardMaterial color={m === mode ? '#fde047' : '#94a3b8'} emissive={m === mode ? '#a16207' : '#000000'} />
            </mesh>
          );
        })}
        <group rotation={[0, -dialAngle, 0]}>
          <Cyl r={0.72} h={0.32} position={[0, 0.2, 0]} color="#374151" rough={0.35} metal={0.2} />
          <Box size={[0.14, 0.12, 0.72]} position={[0, 0.4, -0.3]} color="#f8fafc" rough={0.4} />
        </group>
      </group>
      {/* function buttons */}
      {[-1.1, 0, 1.1].map((x) => (
        <Box key={x} size={[0.55, 0.12, 0.3]} position={[x, 1.1, -hz + 2.55]} color="#facc15" rough={0.6} />
      ))}
      {/* jacks, plug-in leads and probes */}
      {jacks.map(({ id, p }) => {
        const color = jackColor[id] ?? '#dc2626';
        const probeTo: V3 = [p[0] * 1.8, 0.2, p[2] + 2.2];
        return (
          <group key={id}>
            <Cyl r={0.2} h={0.1} position={[p[0], 1.1, p[2] - 0.55]} color="#475569" metal={0.8} rough={0.3} />
            <Cyl r={0.12} h={0.14} position={[p[0], 1.12, p[2] - 0.55]} color={color} />
            <Probe from={[p[0], 1.2, p[2] - 0.55]} to={probeTo} color={color} />
          </group>
        );
      })}
    </group>
  );
}
