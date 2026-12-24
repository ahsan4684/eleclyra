import { useContext, useLayoutEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { liveSimRef } from '../store/circuitStore.ts';
import { U, bodyExtents, ledColor } from './helpers.ts';
import {
  brushedAlu,
  canvasTex,
  dBodyGeo,
  goldMat,
  icPlastic,
  roundedSlabGeo,
  segmentGeo,
  steelMat,
  tinMat,
  to220TabGeo,
  unitBox,
} from './materials.ts';
import {
  BentLead,
  Box,
  Cyl,
  Lathe,
  Lead,
  PartActionsContext,
  PinLegs,
  PrintPlane,
  TopLabel,
  drawLabel,
  liveTel,
  pinLocal,
  pinVoltage,
  type PartProps,
  type V3,
} from './primitives.tsx';
import {
  BarrelJack,
  ElectroCan,
  HeaderStrips,
  HeatSink,
  MeshCan,
  PcbBoard,
  PinPosts,
  ScrewTerminal,
  Smd,
  SmdChip,
  TactileButton,
  Trimmer,
  UsbPort,
} from './partsPcb.tsx';

const HALF_PI = Math.PI / 2;

/** Cached pad-printed text: identical markings share one canvas texture. */
function textTex(lines: string[], fg: string, w = 256, h = 64): THREE.CanvasTexture {
  return canvasTex(`txt:${fg}:${w}x${h}:${lines.join('\n')}`, w, h, (g) => drawLabel(g.canvas, lines, { fg }));
}

/** Flat stamped-metal strip (IC / transistor legs): one shared unit box, scaled. */
function Strip({ size, position }: { size: V3; position: V3 }) {
  return <mesh geometry={unitBox()} material={tinMat()} position={position} scale={size} castShadow />;
}

/** Leg from a body edge out over the pin and down into the pad (DIP / SOIC style), all legs in one draw call. */
function ChipLegs({ def, hx, hz, y }: { def: PartProps['def']; hx: number; hz: number; y: number }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const d = new THREE.Object3D();
    let n = 0;
    const strip = (size: V3, position: V3) => {
      d.position.set(...position);
      d.scale.set(...size);
      d.updateMatrix();
      mesh.setMatrixAt(n++, d.matrix);
    };
    for (const p of def.pins) {
      const px = U(p.dx);
      const pz = U(p.dy);
      const tx = Math.max(-hx, Math.min(hx, px));
      const tz = Math.max(-hz, Math.min(hz, pz));
      const alongX = Math.abs(px - tx) >= Math.abs(pz - tz);
      const run = alongX ? Math.abs(px - tx) : Math.abs(pz - tz);
      if (run > 0.01) {
        strip(alongX ? [run + 0.12, 0.07, 0.24] : [0.24, 0.07, run + 0.12], [(px + tx) / 2, y, (pz + tz) / 2]);
      }
      strip(alongX ? [0.08, y, 0.14] : [0.14, y, 0.08], [px, y / 2, pz]);
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [def, hx, hz, y]);
  return <instancedMesh ref={ref} args={[unitBox(), tinMat(), Math.max(1, def.pins.length * 2)]} castShadow />;
}

// ---------------------------------------------------------------------------------------------
// Transistors
// ---------------------------------------------------------------------------------------------

export function To92Part({ comp, def }: PartProps) {
  const xs = def.pins.map((p) => U(p.dx));
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const order = [...def.pins].sort((a, b) => a.dx - b.dx || a.dy - b.dy);
  const pitch = Math.min(0.3, 0.9 / Math.max(1, order.length - 1));
  return (
    <group>
      {order.map((p, i) => {
        const tx = cx + (i - (order.length - 1) / 2) * pitch;
        return (
          <BentLead
            key={p.id}
            points={[
              [U(p.dx), -0.02, U(p.dy)],
              [U(p.dx), 0.32, U(p.dy)],
              [tx, 0.55, 0.05],
              [tx, 0.9, 0.05],
            ]}
          />
        );
      })}
      <mesh position={[cx, 0.78, 0]} geometry={dBodyGeo(0.62, 1.15)} material={icPlastic('#141519')} castShadow receiveShadow />
      <PrintPlane
        tex={textTex([def.shortName.slice(0, 9), comp.label.slice(0, 8)], '#c9d1dc', 192, 128)}
        w={1.02}
        h={0.68}
        position={[cx, 1.36, 0.62 * Math.sin(0.28) + 0.004]}
        rotation={[0, 0, 0]}
      />
    </group>
  );
}

export function To220Part({ comp, def }: PartProps) {
  const xs = def.pins.map((p) => U(p.dx));
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  return (
    <group>
      {def.pins.map((p, i) => {
        const tx = cx + (i - (def.pins.length - 1) / 2) * 0.55;
        return (
          <BentLead
            key={p.id}
            r={0.07}
            points={[
              [U(p.dx), -0.02, U(p.dy)],
              [U(p.dx), 0.3, U(p.dy)],
              [tx, 0.55, 0.05],
              [tx, 0.9, 0.05],
            ]}
          />
        );
      })}
      <group position={[cx, 0, 0]}>
        <Box size={[1.9, 1.5, 0.6]} position={[0, 1.55, 0.06]} color="#14161b" rough={0.42} radius={0.08} coat={0.35} bump />
        <mesh position={[0, 0.85, -0.3]} geometry={to220TabGeo(1.9, 2.3, 0.16)} material={brushedAlu()} castShadow receiveShadow />
        <PrintPlane
          tex={textTex([def.shortName.slice(0, 10), comp.label.slice(0, 10)], '#d5dbe3', 256, 160)}
          w={1.6}
          h={1.0}
          position={[0, 1.55, 0.365]}
          rotation={[0, 0, 0]}
        />
      </group>
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Generic IC (DIP / SOIC style) — also used for gates, analog ICs and Custom ICs
// ---------------------------------------------------------------------------------------------

const IC_COLORS: Record<string, string> = {
  analog_ic: '#1b2029',
  digital: '#15171c',
  interface: '#1a1a30',
  semiconductor: '#141519',
  custom: '#3f1a7a',
  passive: '#292524',
  magnetics: '#292524',
  programmable: '#141519',
  power: '#1d2128',
  protection: '#1d2128',
  motor: '#1d2128',
};

export function IcPart({ comp, def }: PartProps) {
  const { hx, hz } = bodyExtents(def);
  const color = comp.type === 'res_array' || comp.type === 'pull_bus' ? '#3f3a35' : (IC_COLORS[def.category] ?? '#141519');
  const lines = [def.shortName.slice(0, 10), comp.label.slice(0, 10)];
  const labelW = Math.min(hx * 1.7, 4.5);
  const labelH = Math.min(hz * 1.2, 1.6);
  return (
    <group>
      <ChipLegs def={def} hx={hx} hz={hz} y={0.46} />
      <Box size={[hx * 2, 0.68, hz * 2]} position={[0, 0.52, 0]} color={color} rough={0.46} radius={0.09} coat={0.3} bump />
      {/* pin-1 dimple and end notch */}
      <Cyl r={0.12} h={0.012} position={[-hx * 0.78, 0.862, -hz * 0.78]} color="#4b515c" rough={0.25} seg={16} cast={false} />
      {hz > 1 && <Cyl r={Math.min(0.26, hx * 0.3)} h={0.014} position={[0, 0.861, -hz + 0.06]} color="#07080a" rough={0.7} seg={18} cast={false} />}
      <TopLabel lines={lines} w={labelW} h={labelH} y={0.875} fg="#cbd5e1" />
    </group>
  );
}

export function XtalPart({ comp, def }: PartProps) {
  const f = Number(comp.props.frequencyHz ?? 1000);
  const text = f >= 1e6 ? `${(f / 1e6).toFixed(3)}M` : f >= 1e3 ? `${(f / 1e3).toFixed(1)}k` : `${f}Hz`;
  const { hx, hz } = bodyExtents(def);
  const w = hx * 1.6;
  const d = hz * 1.5;
  return (
    <group>
      <PinLegs def={def} height={0.4} />
      <mesh position={[0, 0.34, 0]} geometry={roundedSlabGeo(w + 0.16, 0.12, d + 0.16, Math.min(w, d) / 2, 0.03)} material={steelMat()} castShadow />
      <mesh position={[0, 0.44, 0]} geometry={roundedSlabGeo(w, 0.86, d, Math.min(w, d) * 0.45, 0.1)} material={brushedAlu()} castShadow receiveShadow />
      <PrintPlane tex={textTex([text], '#111827')} w={hx * 1.3} h={0.5} position={[0, 1.312, 0]} />
    </group>
  );
}

export function RelayPart({ comp, def }: PartProps) {
  const { hx, hz } = bodyExtents(def);
  const ledRef = useRef<THREE.MeshStandardMaterial>(null);
  useFrame(() => {
    const closed = Boolean(liveTel(comp.id)?.relayClosed);
    if (ledRef.current) {
      ledRef.current.emissive.set(closed ? '#22c55e' : '#7f1d1d');
      ledRef.current.emissiveIntensity = closed ? 2.5 : 0.3;
    }
  });
  return (
    <group>
      <PinLegs def={def} height={0.4} />
      <Box size={[hx * 2, 0.14, hz * 2]} position={[0, 0.22, 0]} color="#0c1220" rough={0.5} radius={0.03} />
      <Box size={[hx * 2, 1.58, hz * 2]} position={[0, 1.06, 0]} color="#1b4fd0" rough={0.28} radius={0.14} coat={0.7} />
      <TopLabel lines={['RELAY', comp.label]} w={hx * 1.6} h={Math.min(hz * 1.3, 1.4)} y={1.86} fg="#e0f2fe" />
      <mesh position={[hx * 0.6, 1.88, -hz * 0.6]}>
        <boxGeometry args={[0.28, 0.08, 0.28]} />
        <meshStandardMaterial ref={ledRef} color="#7f1d1d" emissive="#7f1d1d" emissiveIntensity={0.3} toneMapped={false} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Breakout modules
// ---------------------------------------------------------------------------------------------

function pcbExtents(def: PartProps['def'], pad = 0.6) {
  const mx = Math.max(...def.pins.map((p) => Math.abs(p.dx)), def.width / 2 - 10);
  const mz = Math.max(...def.pins.map((p) => Math.abs(p.dy)), def.height / 2 - 10);
  return { hx: U(mx) + pad, hz: U(mz) + pad };
}

/** Breakout PCB with its legs and pin header (shared by both module families). */
function Breakout({ def, hx, hz, color }: { def: PartProps['def']; hx: number; hz: number; color: string }) {
  return (
    <>
      <PinLegs def={def} height={0.3} />
      <PcbBoard hx={hx} hz={hz} y={0.34} t={0.14} color={color} />
      <HeaderStrips def={def} hz={hz} y={0.52} />
      <PinPosts def={def} y={0.78} h={0.5} />
    </>
  );
}

export function ModulePart({ comp, def }: PartProps) {
  const { hx, hz } = pcbExtents(def);
  const pcb = comp.type === 'boost_conv' ? '#a3171c' : comp.type === 'usb_uart' ? '#74141a' : '#1648b8';
  return (
    <group>
      <Breakout def={def} hx={hx} hz={hz} color={pcb} />
      {comp.type === 'usb_uart' ? (
        <>
          <UsbPort position={[0, 0.41, -hz + 1.2]} />
          <SmdChip position={[0, 0.41, hz * 0.3]} />
        </>
      ) : (
        <>
          {/* shielded power inductor, regulator, two electrolytics and the adjust trimmer */}
          <Box size={[1.1, 0.55, 1.1]} position={[-hx * 0.42, 0.69, hz * 0.3]} color="#35383f" rough={0.6} radius={0.2} bump />
          <ElectroCan position={[hx * 0.45, 0.41, -hz * 0.35]} r={0.38} />
          <ElectroCan position={[hx * 0.45, 0.41, hz * 0.35]} r={0.38} />
          <SmdChip position={[0, 0.41, 0]} />
          <Trimmer position={[-hx * 0.3, 0.41, -hz * 0.45]} />
        </>
      )}
      <Smd position={[0.9, 0.41, hz * 0.55]} />
      <Smd position={[-0.9, 0.41, 0]} rotation={HALF_PI} color="#9a7b54" />
      <TopLabel lines={[def.shortName, comp.label]} w={Math.min(hx * 1.5, 3)} h={0.9} y={0.42} fg="#e2e8f0" />
    </group>
  );
}

export function SensorModulePart({ comp, def }: PartProps) {
  const { hx, hz } = pcbExtents(def, 0.5);
  const id = String(comp.props.deviceId ?? '').toLowerCase();
  const pcb = /hc_sr04|ads|mcp|mpu|bmp/.test(id)
    ? '#1648b8'
    : /dht|tcrt|ir_|pir/.test(id)
      ? '#136b36'
      : /l298|l293|drv|a4988|md10/.test(id)
        ? '#a3171c'
        : '#0d655e';
  const driver = /l298|l293|md10/.test(id);
  return (
    <group>
      <Breakout def={def} hx={hx} hz={hz} color={pcb} />
      {/^hc_sr04/.test(id) ? (
        <>
          <MeshCan position={[-hx * 0.5, 0.41, 0]} />
          <MeshCan position={[hx * 0.5, 0.41, 0]} />
        </>
      ) : /^dht/.test(id) ? (
        <group>
          <Box size={[hx * 1.2, 1.2, hz * 1.3]} position={[0, 1.0, 0]} color={/22/.test(id) ? '#e2e8f0' : '#2aa9e8'} rough={0.45} radius={0.14} coat={0.3} />
          {[-2, -1, 0, 1, 2].map((i) => (
            <Box key={i} size={[0.1, 0.02, hz * 0.9]} position={[i * hx * 0.2, 1.605, 0]} color="#10222e" rough={0.8} cast={false} />
          ))}
        </group>
      ) : /^pir/.test(id) ? (
        <>
          <Cyl r={Math.min(hx, hz) * 0.82} h={0.2} position={[0, 0.5, 0]} color="#e8ecef" rough={0.45} seg={28} />
          <mesh position={[0, 0.58, 0]} castShadow>
            <sphereGeometry args={[Math.min(hx, hz) * 0.75, 14, 7, 0, Math.PI * 2, 0, HALF_PI]} />
            <meshPhysicalMaterial color="#f8fafc" roughness={0.28} clearcoat={0.6} transparent opacity={0.92} flatShading />
          </mesh>
        </>
      ) : /^(tcrt|ir_)/.test(id) ? (
        <>
          <Box size={[1.8, 0.8, 1.0]} position={[0, 0.85, 0]} color="#12151c" rough={0.5} radius={0.08} />
          <Cyl r={0.28} h={0.14} position={[-0.45, 1.3, 0]} color="#7cd0ff" opacity={0.75} coat={1} rough={0.08} />
          <Cyl r={0.28} h={0.14} position={[0.45, 1.3, 0]} color="#101218" coat={1} rough={0.08} />
        </>
      ) : driver ? (
        <>
          <HeatSink position={[0, 0.41, -hz * 0.1]} w={Math.min(hx * 1.2, 2.2)} d={Math.min(hz * 0.8, 1.1)} />
          <ScrewTerminal position={[-hx * 0.55, 0.41, hz * 0.55]} />
          <ScrewTerminal position={[hx * 0.55, 0.41, hz * 0.55]} />
        </>
      ) : (
        <>
          <SmdChip position={[0, 0.41, 0]} size={[Math.min(hx * 1.1, 1.6), 0.24, Math.min(hz * 1.1, 1.2)]} />
          <Smd position={[-hx * 0.55, 0.41, -hz * 0.5]} />
          <Smd position={[hx * 0.55, 0.41, -hz * 0.5]} color="#9a7b54" />
          <Smd position={[hx * 0.55, 0.41, hz * 0.5]} />
        </>
      )}
      <TopLabel lines={[def.shortName, comp.label]} w={Math.min(hx * 1.4, 3)} h={0.8} y={0.42} fg="#f1f5f9" rotZ={0} />
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Displays
// ---------------------------------------------------------------------------------------------

const SEGMENTS: Array<{ id: string; pos: V3; vertical: boolean }> = [
  { id: 'a', pos: [0, 0, -1.3], vertical: false },
  { id: 'b', pos: [0.65, 0, -0.65], vertical: true },
  { id: 'c', pos: [0.65, 0, 0.65], vertical: true },
  { id: 'd', pos: [0, 0, 1.3], vertical: false },
  { id: 'e', pos: [-0.65, 0, 0.65], vertical: true },
  { id: 'f', pos: [-0.65, 0, -0.65], vertical: true },
  { id: 'g', pos: [0, 0, 0], vertical: false },
];

export function SevenSegPart({ comp, def }: PartProps) {
  const matsRef = useRef<Array<THREE.MeshStandardMaterial | null>>([]);
  const color = ledColor(comp.props.color);
  const w = (def.width / 20) * 0.78;
  const d = (def.height / 20) * 0.72;
  useFrame(() => {
    const vcom = pinVoltage(comp.id, 'com');
    SEGMENTS.forEach((s, i) => {
      const m = matsRef.current[i];
      if (!m) return;
      const dv = pinVoltage(comp.id, s.id) - vcom;
      const on = Math.abs(dv) > 1.2;
      m.emissive.set(on ? color : '#000000');
      m.emissiveIntensity = on ? 1.6 : 0;
      m.color.set(on ? color : '#46262a');
    });
  });
  return (
    <group>
      <PinLegs def={def} height={0.35} />
      <Box size={[w, 0.9, d]} position={[0, 0.55, 0]} color="#d9dce1" rough={0.45} radius={0.08} />
      <Box size={[w * 0.94, 0.04, d * 0.95]} position={[0, 1.0, 0]} color="#16110f" rough={0.22} radius={0.015} cast={false} />
      <group position={[0, 1.04, -0.2]}>
        {SEGMENTS.map((s, i) => (
          <mesh key={s.id} position={s.pos} rotation={[0, s.vertical ? HALF_PI : 0, 0]} geometry={segmentGeo(1.22, 0.24, 0.05)}>
            <meshStandardMaterial ref={(m) => { matsRef.current[i] = m; }} color="#46262a" roughness={0.35} toneMapped={false} />
          </mesh>
        ))}
        <Cyl r={0.13} h={0.05} position={[1.05, 0, 1.3]} color="#46262a" rough={0.35} seg={14} cast={false} />
      </group>
    </group>
  );
}

/** A character LCD: 16x2 faintly visible cells on the lit backlight, one character in each. */
function drawCharCells(canvas: HTMLCanvasElement, lines: string[], backlight: string): void {
  const g = canvas.getContext('2d');
  if (!g) return;
  g.clearRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = `${backlight}cc`;
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.font = 'bold 44px ui-monospace, Consolas, monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 16; col++) {
      const x = 16 + col * 30;
      const y = 8 + row * 58;
      g.fillStyle = 'rgba(2, 20, 30, 0.12)';
      g.fillRect(x + 2, y, 26, 54);
      g.fillStyle = '#0b1220';
      g.fillText(lines[row]?.[col] ?? '', x + 15, y + 28);
    }
  }
}

export function LcdPart({ comp, def }: PartProps) {
  const hx = U(def.width / 2);
  const hz = U(def.height / 2);
  const isOled = /ssd1306|matrix/i.test(String(comp.props.deviceId ?? ''));
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const texRef = useRef<THREE.CanvasTexture | null>(null);
  const lastRef = useRef('');
  if (!canvasRef.current) {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 128;
    canvasRef.current = c;
    texRef.current = new THREE.CanvasTexture(c);
    texRef.current.colorSpace = THREE.SRGBColorSpace;
  }
  const bl = isOled ? '#020617' : ledColor(comp.props.backlight ?? 'cyan');
  useFrame(() => {
    const lines = liveTel(comp.id)?.lcdLines ?? ['', ''];
    const key = `${lines[0]}|${lines[1]}|${bl}`;
    if (key === lastRef.current || !canvasRef.current || !texRef.current) return;
    lastRef.current = key;
    if (isOled) {
      drawLabel(canvasRef.current, [lines[0] || ' ', lines[1] || ' '], {
        fg: '#e2e8f0',
        bg: '#020617',
        font: 'bold 52px ui-monospace, Consolas, monospace',
      });
    } else drawCharCells(canvasRef.current, lines, bl);
    texRef.current.needsUpdate = true;
  });
  return (
    <group>
      <PinLegs def={def} height={0.3} />
      <PcbBoard hx={hx} hz={hz} y={0.34} color={isOled ? '#18337c' : '#12602f'} />
      <PinPosts def={def} y={0.55} h={0.3} />
      {/* stamped-steel bezel around the glass */}
      <Box size={[hx * 1.8, 0.2, hz * 1.1]} position={[0, 0.52, -hz * 0.15]} color={isOled ? '#0b0d12' : '#2a2d33'} metal={0.8} rough={0.38} radius={0.05} />
      <mesh position={[0, 0.63, -hz * 0.15]} rotation={[-HALF_PI, 0, 0]}>
        <planeGeometry args={[hx * 1.65, hz * 0.95]} />
        <meshBasicMaterial map={texRef.current} toneMapped={false} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Motors
// ---------------------------------------------------------------------------------------------

function useSpin(compId: string, axis: 'x' | 'y' = 'x', scale = 0.006, maxRadPerSec = 14) {
  const ref = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    const rpm = liveTel(compId)?.motorRpm ?? 0;
    const w = Math.sign(rpm) * Math.min(Math.abs(rpm) * scale, maxRadPerSec);
    if (ref.current) ref.current.rotation[axis] += w * dt;
  });
  return ref;
}

export function DcMotorPart({ comp, def }: PartProps) {
  const spin = useSpin(comp.id);
  const p0 = pinLocal(def, 0);
  const p1 = pinLocal(def, 1);
  const mid: V3 = [(p0[0] + p1[0]) / 2, 0, (p0[2] + p1[2]) / 2];
  const ang = Math.atan2(p1[2] - p0[2], p1[0] - p0[0]);
  return (
    <group>
      <Lead a={p0} b={[p0[0] * 0.55, 0.9, p0[2] * 0.55]} color="#dc2626" />
      <Lead a={p1} b={[p1[0] * 0.55, 0.9, p1[2] * 0.55]} color="#111827" />
      <group position={mid} rotation={[0, -ang, 0]}>
        <Cyl r={0.95} h={2.3} position={[-0.3, 1.0, 0]} rotation={[0, 0, HALF_PI]} color="#aab4c0" metal={1} rough={0.32} seg={32} />
        <Cyl r={0.97} h={0.4} position={[-1.3, 1.0, 0]} rotation={[0, 0, HALF_PI]} color="#e8e6da" rough={0.5} seg={32} />
        <Cyl r={0.96} h={0.08} position={[0.5, 1.0, 0]} rotation={[0, 0, HALF_PI]} color="#6b7480" metal={1} rough={0.4} seg={32} cast={false} />
        <Cyl r={0.3} h={0.22} position={[0.95, 1.0, 0]} rotation={[0, 0, HALF_PI]} color="#c99a3c" metal={1} rough={0.3} seg={20} />
        {[-1, 1].map((s) => (
          <Box key={s} size={[0.08, 0.4, 0.28]} position={[-1.55, 1.0, s * 0.55]} color="#c99a3c" metal={1} rough={0.35} />
        ))}
        <group position={[1.0, 1.0, 0]} ref={spin}>
          <Cyl r={0.12} h={1.6} position={[0.6, 0, 0]} rotation={[0, 0, HALF_PI]} color="#e2e8f0" metal={1} rough={0.18} seg={14} />
          <Cyl r={0.24} h={0.3} position={[1.3, 0, 0]} rotation={[0, 0, HALF_PI]} color="#e2620f" rough={0.35} coat={0.6} seg={18} />
          <Box size={[0.14, 1.3, 0.26]} position={[1.3, 0, 0]} color="#f97316" rough={0.35} radius={0.05} coat={0.6} />
          <Box size={[0.14, 0.26, 1.3]} position={[1.3, 0, 0]} color="#f97316" rough={0.35} radius={0.05} coat={0.6} />
        </group>
      </group>
    </group>
  );
}

export function SpeakerPart({ comp, def }: PartProps) {
  const r = comp.props.dcr !== undefined && Number(comp.props.dcr) < 5 ? 1.7 : 1.4;
  const pa = pinLocal(def, 0);
  const pb = pinLocal(def, 1);
  return (
    <group>
      <Lead a={pa} b={[-r * 0.8, 0.5, 0]} color="#d4a017" />
      <Lead a={pb} b={[r * 0.8, 0.5, 0]} color="#d4a017" />
      <Cyl r={r * 0.62} h={0.6} position={[0, 0.5, 0]} color="#2a2e36" metal={0.8} rough={0.4} />
      {/* pressed-steel basket: open shell from the magnet up to the rim */}
      <Lathe
        profile={[
          [r * 0.62, 0.78],
          [r * 0.98, 1.2],
          [r, 1.3],
          [r * 0.92, 1.32],
        ]}
        color="#8d97a4"
        metal={1}
        rough={0.35}
        seg={32}
      />
      {/* paper cone */}
      <Lathe
        profile={[
          [r * 0.92, 1.31],
          [r * 0.34, 0.98],
          [0, 0.98],
        ]}
        color="#23262d"
        rough={0.88}
        seg={32}
      />
      <mesh position={[0, 1.31, 0]} rotation={[HALF_PI, 0, 0]}>
        <torusGeometry args={[r * 0.86, r * 0.07, 8, 36]} />
        <meshStandardMaterial color="#0c0d10" roughness={0.75} />
      </mesh>
      <mesh position={[0, 0.98, 0]}>
        <sphereGeometry args={[r * 0.3, 18, 10, 0, Math.PI * 2, 0, HALF_PI]} />
        <meshPhysicalMaterial color="#4b5563" roughness={0.35} clearcoat={0.5} />
      </mesh>
      <PrintPlane tex={textTex([comp.label], '#e2e8f0')} w={1.0} h={0.25} position={[0, 0.55, r * 0.62 + 0.012]} rotation={[0, 0, 0]} />
    </group>
  );
}

export function BuzzerPart({ comp, def }: PartProps) {
  const piezo = comp.type === 'capacitor';
  const pa = pinLocal(def, 0);
  const pb = pinLocal(def, 1);
  return (
    <group>
      <Lead a={pa} b={[-0.6, 0.4, 0]} />
      <Lead a={pb} b={[0.6, 0.4, 0]} />
      {piezo ? (
        <>
          <Cyl r={1.15} h={0.07} position={[0, 0.45, 0]} color="#c98a2c" metal={1} rough={0.28} seg={36} />
          <Cyl r={0.8} h={0.06} position={[0, 0.5, 0]} color="#e9e7df" rough={0.35} coat={0.4} seg={32} />
          <Cyl r={0.12} h={0.05} position={[0.35, 0.54, 0]} color="#cdd1d6" metal={1} rough={0.2} seg={12} />
        </>
      ) : (
        <>
          <Lathe
            profile={[
              [0, 0.25],
              [0.82, 0.25],
              [0.86, 0.3],
              [0.86, 1.06],
              [0.8, 1.15],
              [0.2, 1.15],
              [0.15, 1.02],
              [0, 1.02],
            ]}
            color="#15171c"
            rough={0.4}
            coat={0.35}
            seg={32}
          />
          <PrintPlane tex={textTex(['+'], '#e5e7eb', 64, 64)} w={0.36} h={0.36} position={[-0.48, 1.153, 0.3]} />
        </>
      )}
    </group>
  );
}

export function StepperPart({ comp, def }: PartProps) {
  const spin = useSpin(comp.id, 'y');
  const { hx, hz } = bodyExtents(def);
  const w = hx * 1.8;
  const d = hz * 1.5;
  const boss = Math.min(w, d) * 0.3;
  return (
    <group>
      <PinLegs def={def} height={0.5} />
      {/* NEMA-style: aluminium end caps around a darker laminated stack */}
      <Box size={[w, 0.45, d]} position={[0, 0.5, 0]} color="#b9c0c9" metal={1} rough={0.4} radius={0.12} />
      <Box size={[w * 0.96, 1.1, d * 0.96]} position={[0, 1.27, 0]} color="#30343c" metal={0.75} rough={0.45} radius={0.14} />
      <Box size={[w, 0.3, d]} position={[0, 1.9, 0]} color="#c3c9d1" metal={1} rough={0.35} radius={0.1} />
      <Cyl r={boss} h={0.1} position={[0, 2.1, 0]} color="#d3d8df" metal={1} rough={0.28} seg={28} />
      {[-1, 1].flatMap((sx) =>
        [-1, 1].map((sz) => (
          <Cyl key={`${sx},${sz}`} r={0.15} h={0.07} position={[sx * w * 0.38, 2.07, sz * d * 0.38]} color="#3b4048" metal={1} rough={0.4} seg={12} cast={false} />
        )),
      )}
      <group position={[0, 2.14, 0]} ref={spin}>
        <Cyl r={0.17} h={0.9} position={[0, 0.45, 0]} color="#e2e8f0" metal={1} rough={0.18} seg={14} />
        <Box size={[1.1, 0.14, 0.24]} position={[0.4, 0.85, 0]} color="#f97316" rough={0.35} radius={0.05} coat={0.6} />
      </group>
    </group>
  );
}

export function ServoPart({ comp, def }: PartProps) {
  const hornRef = useRef<THREE.Group>(null);
  const angRef = useRef(0);
  const { hx, hz } = bodyExtents(def);
  const duty = Number(comp.props.targetDuty ?? 0.5);
  useFrame((_, dt) => {
    // the solver reports the horn angle the control pulses have driven it to (0..180 degrees) as motorRpm
    const deg = liveTel(comp.id)?.motorRpm;
    const target = ((deg === undefined ? Math.max(0, Math.min(1, duty)) : deg / 180) - 0.5) * Math.PI;
    angRef.current += (target - angRef.current) * Math.min(1, dt * 6);
    if (hornRef.current) hornRef.current.rotation.y = -angRef.current;
  });
  return (
    <group>
      <PinLegs def={def} height={0.4} />
      <Box size={[hx * 1.5, 1.7, hz * 1.4]} position={[-hx * 0.15, 0.95, 0]} color="#1b52d8" rough={0.22} radius={0.14} coat={0.8} />
      <Box size={[hx * 2.0, 0.14, hz * 0.6]} position={[-hx * 0.15, 1.5, 0]} color="#1b52d8" rough={0.25} radius={0.04} coat={0.8} />
      {[-1, 1].map((s) => (
        <Cyl key={s} r={0.12} h={0.02} position={[-hx * 0.15 + s * hx * 0.88, 1.58, 0]} color="#050608" rough={0.8} seg={12} cast={false} />
      ))}
      <TopLabel lines={['SERVO', comp.label]} w={hx * 0.9} h={hz * 0.7} y={1.806} fg="#e0f2fe" />
      <group position={[hx * 0.55, 1.85, 0]}>
        <Cyl r={0.3} h={0.3} color="#e7e9ee" rough={0.35} coat={0.4} />
        <group ref={hornRef} position={[0, 0.2, 0]}>
          <Box size={[1.7, 0.1, 0.34]} position={[0.55, 0, 0]} color="#f8fafc" rough={0.35} radius={0.04} coat={0.4} />
          <Cyl r={0.2} h={0.14} color="#c7ccd4" metal={1} rough={0.3} seg={14} />
          {[0.65, 0.95, 1.25].map((x) => (
            <Cyl key={x} r={0.07} h={0.11} position={[x, 0, 0]} color="#8d939e" rough={0.7} seg={10} cast={false} />
          ))}
        </group>
      </group>
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Development boards
// ---------------------------------------------------------------------------------------------

function StatusLed({ position, color, test }: { position: V3; color: string; test: () => boolean }) {
  const ref = useRef<THREE.MeshStandardMaterial>(null);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    m.emissiveIntensity = test() ? 2 : 0.05;
  });
  return (
    <mesh position={position}>
      <boxGeometry args={[0.34, 0.1, 0.2]} />
      <meshStandardMaterial ref={ref} color={color} emissive={color} emissiveIntensity={0.05} roughness={0.2} toneMapped={false} />
    </mesh>
  );
}

const gpioBit = (compId: string, bit: number) => () => {
  const g = liveSimRef.current?.mcuStates[compId]?.gpioOut ?? 0;
  return ((g >>> bit) & 1) === 1;
};

/** Development-board PCB with gold legs, header sockets and pins. */
function DevBoard({ def, hx, hz, color }: { def: PartProps['def']; hx: number; hz: number; color: string }) {
  return (
    <>
      <PinLegs def={def} height={0.42} color="#d4a017" />
      <PcbBoard hx={hx} hz={hz} color={color} />
      <HeaderStrips def={def} hz={hz} y={0.76} />
      <PinPosts def={def} />
    </>
  );
}

/** Quad flat package: body plus a gull-wing fringe on all four sides. */
function Qfp({ position, s }: { position: V3; s: number }) {
  return (
    <group position={position}>
      {[0, HALF_PI].map((a) => (
        <group key={a} rotation={[0, a, 0]}>
          {Array.from({ length: 8 }, (_, i) => (
            <Strip key={i} size={[s + 0.44, 0.04, s * 0.055]} position={[0, 0.04, (i - 3.5) * s * 0.11]} />
          ))}
        </group>
      ))}
      <Box size={[s, 0.28, s]} position={[0, 0.16, 0]} color="#121317" rough={0.45} radius={0.05} bump coat={0.25} />
      <Cyl r={0.08} h={0.01} position={[-s * 0.36, 0.302, -s * 0.36]} color="#6b7280" rough={0.3} seg={10} cast={false} />
    </group>
  );
}

function CrystalCan({ position, rotation = 0 }: { position: V3; rotation?: number }) {
  return (
    <mesh position={position} rotation={[0, rotation, 0]} geometry={roundedSlabGeo(0.55, 0.35, 1.0, 0.27, 0.06)} material={brushedAlu()} castShadow />
  );
}

export function BoardAvrPart({ comp, def }: PartProps) {
  const { hx, hz } = pcbExtents(def, 0.7);
  // the Pro Mini has no USB socket or barrel jack, only a 6-pin programming header
  const proMini = String(comp.props.deviceId ?? '') === 'arduino_pro_mini';
  const nano = proMini || /nano|attiny|leonardo/i.test(String(comp.props.deviceId ?? ''));
  const pcb = nano ? '#0c416f' : '#0a5590';
  const chipLen = nano ? 1.2 : 3.4;
  return (
    <group>
      <DevBoard def={def} hx={hx} hz={hz} color={pcb} />
      {nano ? (
        <>
          {proMini ? (
            Array.from({ length: 6 }, (_, i) => (
              <Box key={i} size={[0.14, 0.5, 0.14]} position={[(i - 2.5) * 0.38, 0.75, -hz + 0.35]} color="#d4a017" metal={0.85} rough={0.3} />
            ))
          ) : (
            <UsbPort position={[0, 0.5, -hz + 0.7]} size={[1.5, 0.55, 1.3]} />
          )}
          <group position={[0, 0.5, 0]} rotation={[0, Math.PI / 4, 0]}>
            <Qfp position={[0, 0, 0]} s={1.3} />
          </group>
          <CrystalCan position={[0, 0.5, 1.9]} rotation={HALF_PI} />
        </>
      ) : (
        <>
          <UsbPort position={[-hx * 0.35, 0.5, -hz + 1.3]} />
          <BarrelJack position={[hx * 0.45, 0.5, -hz + 1.2]} />
          {/* socketed DIP-28 */}
          {Array.from({ length: 14 }, (_, i) => (
            <Strip key={i} size={[1.95, 0.06, 0.1]} position={[0, 0.62, hz * 0.15 + (i - 6.5) * 0.23]} />
          ))}
          <Box size={[1.5, 0.4, chipLen]} position={[0, 0.7, hz * 0.15]} color="#111318" rough={0.42} radius={0.07} bump coat={0.3} />
          <CrystalCan position={[-1.5, 0.5, hz * 0.15]} />
          <ElectroCan position={[hx * 0.3, 0.5, -hz + 3.0]} r={0.34} h={0.7} />
          <ElectroCan position={[hx * 0.55, 0.5, -hz + 3.0]} r={0.34} h={0.7} />
        </>
      )}
      <TopLabel
        lines={[proMini ? 'PRO MINI' : nano ? 'NANO' : 'UNO', 'ATmega328P']}
        w={nano ? 0.9 : 1.3}
        h={nano ? 0.5 : Math.min(2.6, hz * 0.4)}
        y={nano ? 0.815 : 0.905}
        fg="#b6c2d2"
        rotZ={nano ? 0 : HALF_PI}
      />
      <TactileButton position={[-hx * 0.5, 0.5, -hz * (nano ? 0.35 : 0.4)]} />
      <Smd position={[hx * 0.35, 0.5, hz * 0.35]} />
      <Smd position={[hx * 0.35, 0.5, hz * 0.45]} color="#9a7b54" />
      <Smd position={[-hx * 0.4, 0.5, hz * 0.55]} rotation={HALF_PI} />
      <StatusLed position={[hx * 0.6, 0.55, -hz * 0.2]} color="#f59e0b" test={gpioBit(comp.id, 13)} />
      <StatusLed position={[hx * 0.6, 0.55, -hz * 0.05]} color="#22c55e" test={() => liveSimRef.current !== null} />
      <group position={[0, 0, hz * 0.8]}>
        <TopLabel lines={[comp.label]} w={2.6} h={0.55} y={0.505} fg="#f1f5f9" />
      </group>
    </group>
  );
}

export function BoardRp2040Part({ comp, def }: PartProps) {
  const { hx, hz } = pcbExtents(def, 0.7);
  return (
    <group>
      <DevBoard def={def} hx={hx} hz={hz} color="#116b34" />
      <UsbPort position={[0, 0.5, -hz + 0.7]} size={[1.6, 0.55, 1.3]} />
      <Box size={[1.5, 0.28, 1.5]} position={[0, 0.65, 0.4]} color="#111318" rough={0.45} radius={0.04} bump coat={0.25} />
      <TopLabel lines={['RP2040']} w={1.3} h={0.45} y={0.8} fg="#e2e8f0" />
      <SmdChip position={[0.2, 0.5, -1.1]} size={[0.8, 0.16, 0.6]} />
      <CrystalCan position={[0, 0.5, 1.9]} rotation={HALF_PI} />
      <TactileButton position={[-hx * 0.4, 0.5, -hz + 2.4]} color="#f8fafc" />
      <Smd position={[hx * 0.35, 0.5, 0.9]} />
      <Smd position={[-hx * 0.35, 0.5, 0.9]} color="#9a7b54" />
      <StatusLed position={[hx * 0.45, 0.55, -hz + 2.4]} color="#22c55e" test={gpioBit(comp.id, 25)} />
      <group position={[0, 0, hz * 0.75]}>
        <TopLabel lines={[comp.label, def.shortName]} w={2.6} h={0.8} y={0.505} fg="#ecfccb" />
      </group>
    </group>
  );
}

/** Gold meander antenna printed on an RF module. */
const antennaTex = (): THREE.CanvasTexture =>
  canvasTex('antenna', 256, 96, (g) => {
    g.strokeStyle = '#d9b340';
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(14, 90);
    for (let i = 0; i < 6; i++) {
      const x = 14 + i * 44;
      g.lineTo(x, i % 2 ? 62 : 14);
      g.lineTo(x, i % 2 ? 14 : 62);
      g.lineTo(x + 44, i % 2 ? 14 : 62);
    }
    g.stroke();
  });

export function BoardMcuPart({ comp, def }: PartProps) {
  const { hx, hz } = pcbExtents(def, 0.7);
  const id = String(comp.props.deviceId ?? '').toLowerCase();
  const esp = /esp|wemos/.test(id); // the D1 Mini is an ESP8266 board
  const stm = /stm/.test(id);
  const teensy = /teensy/.test(id);
  const msp = /msp430/.test(id);
  // bare radio modules carry an antenna and chips only: no USB socket, no buttons
  const radioModule = id === 'esp32_wroom32' || id === 'esp01';
  const esp01 = id === 'esp01';
  const pcb = id === 'wemos_d1_mini' ? '#1d4f9e' : esp ? '#10151f' : stm ? '#1648b8' : teensy ? '#136b33' : msp ? '#a3161d' : '#531fa8';
  const chipText = esp01 ? 'ESP8266EX' : esp ? 'ESP' : stm ? 'STM32' : teensy ? 'IMXRT1062' : msp ? 'MSP430' : 'RV32IM';
  return (
    <group>
      <DevBoard def={def} hx={hx} hz={hz} color={pcb} />
      {esp01 ? (
        <>
          <PrintPlane tex={antennaTex()} w={hx * 0.9} h={0.7} position={[0, 0.505, -hz + 0.5]} rough={0.35} />
          <Box size={[1.4, 0.26, 1.4]} position={[0, 0.63, -0.1]} color="#121317" rough={0.45} radius={0.04} bump />
          <SmdChip position={[0, 0.5, hz - 0.55]} size={[0.8, 0.16, 0.55]} />
        </>
      ) : esp ? (
        <>
          {/* RF module: sub-board, antenna and tinned shield can */}
          <Box size={[hx * 1.5, 0.08, 4.8]} position={[0, 0.54, -hz + 2.5]} color="#0b0e14" rough={0.35} coat={0.4} radius={0.02} />
          <PrintPlane tex={antennaTex()} w={hx * 1.25} h={1.0} position={[0, 0.584, -hz + 0.8]} rough={0.35} />
          <mesh position={[0, 0.58, -hz + 3.1]} geometry={roundedSlabGeo(hx * 1.35, 0.32, 3.0, 0.15, 0.04)} material={brushedAlu()} castShadow receiveShadow />
          {!radioModule && (
            <>
              <UsbPort position={[0, 0.5, hz - 0.9]} size={[1.5, 0.55, 1.4]} rotation={Math.PI} />
              <TactileButton position={[-hx * 0.5, 0.5, hz - 0.9]} color="#14151a" />
              <TactileButton position={[hx * 0.5, 0.5, hz - 0.9]} color="#14151a" />
            </>
          )}
        </>
      ) : (
        <>
          <Qfp position={[0, 0.5, 0]} s={1.9} />
          <UsbPort position={[0, 0.5, -hz + 0.8]} size={[1.6, 0.6, 1.5]} />
          <CrystalCan position={[0, 0.5, 2.0]} rotation={HALF_PI} />
          <TactileButton position={[-hx * 0.45, 0.5, hz * 0.6]} />
          <Smd position={[hx * 0.4, 0.5, -1.4]} />
          <Smd position={[-hx * 0.4, 0.5, -1.4]} color="#9a7b54" />
        </>
      )}
      {/* the ESP marking is printed on the shield can, which sits towards the antenna end */}
      <group position={[0, 0, esp01 ? -0.1 : esp ? -hz + 3.1 : 0]}>
        <TopLabel lines={[chipText]} w={esp01 ? 1.3 : 1.6} h={esp01 ? 0.4 : 0.5} y={esp01 ? 0.765 : esp ? 0.912 : 0.815} fg={esp && !esp01 ? '#111827' : '#cbd5e1'} />
      </group>
      {!esp01 && (
        <>
          <StatusLed position={[hx * 0.5, 0.55, hz * 0.6]} color="#38bdf8" test={gpioBit(comp.id, 13)} />
          <StatusLed position={[hx * 0.5, 0.55, hz * 0.6 - 0.35]} color="#22c55e" test={() => liveSimRef.current !== null} />
          <group position={[0, 0, esp ? 0 : hz * 0.8]}>
            <TopLabel lines={[comp.label, def.shortName]} w={2.8} h={0.8} y={0.505} fg="#f1f5f9" />
          </group>
        </>
      )}
    </group>
  );
}

export function BoardFpgaPart({ comp, def }: PartProps) {
  const { hx, hz } = pcbExtents(def, 0.7);
  const ledMask = () => liveSimRef.current?.fpgaStates[comp.id]?.onboardLeds ?? 0;
  const s = hx * 1.1;
  return (
    <group>
      <DevBoard def={def} hx={hx} hz={hz} color="#0a4a38" />
      {/* BGA: substrate plus moulded cap */}
      <Box size={[s * 1.18, 0.1, s * 1.18]} position={[0, 0.55, 0]} color="#1d5b43" rough={0.4} radius={0.02} />
      <Box size={[s, 0.42, s]} position={[0, 0.8, 0]} color="#10131a" rough={0.28} metal={0.2} radius={0.07} coat={0.5} />
      <mesh position={[-s * 0.42, 1.015, -s * 0.42]} rotation={[-HALF_PI, 0, 0]} material={goldMat()}>
        <circleGeometry args={[0.12, 3]} />
      </mesh>
      <TopLabel lines={['FPGA', def.shortName]} w={hx * 0.9} h={hx * 0.5} y={1.015} fg="#a7f3d0" />
      <UsbPort position={[0, 0.5, -hz + 0.8]} size={[1.6, 0.6, 1.5]} />
      <CrystalCan position={[0, 0.5, -s * 0.59 - 0.5]} rotation={HALF_PI} />
      {[-2, -1, 0, 1, 2].map((i) => (
        <Smd key={i} position={[i * s * 0.2, 0.5, s * 0.59 + 0.3]} rotation={HALF_PI} color={i % 2 ? '#9a7b54' : '#2a2623'} />
      ))}
      {[0, 1, 2, 3].map((i) => (
        <StatusLed key={i} position={[-hx * 0.45 + i * 0.6, 0.55, hz * 0.7]} color="#fb923c" test={() => ((ledMask() >>> i) & 1) === 1} />
      ))}
      <group position={[0, 0, hz * 0.88]}>
        <TopLabel lines={[comp.label]} w={2.6} h={0.55} y={0.505} fg="#d1fae5" />
      </group>
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Slider / key interaction helpers used by the dispatcher
// ---------------------------------------------------------------------------------------------

/** Clickable DIP slider overlay: lets the user flip switches directly in 3D. */
export function DipClickLayer({ comp }: { comp: PartProps['comp'] }) {
  const { setProp } = useContext(PartActionsContext);
  return (
    <>
      {[0, 1, 2, 3].map((i) => (
        <mesh
          key={i}
          position={[0, 0.9, -1.5 + i * 1.0]}
          onClick={(e) => {
            e.stopPropagation();
            setProp(comp.id, `sw${i}`, !comp.props[`sw${i}`]);
          }}
        >
          <boxGeometry args={[1.2, 0.3, 0.6]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
      ))}
    </>
  );
}

export function KeypadClickLayer({ comp }: { comp: PartProps['comp'] }) {
  const { setProp } = useContext(PartActionsContext);
  return (
    <>
      {Array.from({ length: 16 }, (_, k) => {
        const r = Math.floor(k / 4);
        const c = k % 4;
        return (
          <mesh
            key={k}
            position={[(c - 1.5) * 0.7, 0.7, (r - 1.5) * 0.85]}
            onPointerDown={(e) => {
              e.stopPropagation();
              setProp(comp.id, 'pressedKey', k);
            }}
            onPointerUp={(e) => {
              e.stopPropagation();
              setProp(comp.id, 'pressedKey', -1);
            }}
            onPointerOut={() => {
              if (Number(comp.props.pressedKey ?? -1) === k) setProp(comp.id, 'pressedKey', -1);
            }}
          >
            <boxGeometry args={[0.6, 0.4, 0.7]} />
            <meshBasicMaterial transparent opacity={0} depthWrite={false} />
          </mesh>
        );
      })}
    </>
  );
}
