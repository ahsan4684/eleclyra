import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { liveSimRef, useCircuitStore } from '../../store/circuitStore.ts';
import { U } from '../helpers.ts';
import { brushedAlu, canvasTex, roundedSlabGeo } from '../materials.ts';
import { BoardGlow, Box, Cyl, Lead, PinLegs, PrintPlane, drawLabel, pinVoltage, type PartProps, type V3 } from '../primitives.tsx';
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
} from '../partsPcb.tsx';
import type { DetailId } from './detail.ts';

/** Purpose-built models for boards, bare DIP microcontrollers and breakout modules. */

const HALF_PI = Math.PI / 2;
/** top surface of every module / board below */
const TOP = 0.5;
const STEEL = '#c9ced6';
const BLACK = '#121317';
const GOLD = '#d9b340';

/** Flat silkscreen text (cached canvas texture, shared by identical parts). */
function Text({ text, w, h, at, fg = '#e2e8f0', rot = 0 }: { text: string; w: number; h: number; at: V3; fg?: string; rot?: number }) {
  const px = Math.min(512, Math.max(64, Math.round((64 * w) / h)));
  const tex = canvasTex(`m3d:${fg}:${px}:${text}`, px, 64, (g) => drawLabel(g.canvas, [text], { fg }));
  return <PrintPlane tex={tex} w={w} h={h} position={at} rotation={[-HALF_PI, 0, rot]} />;
}

function extents(def: PartProps['def']) {
  const hx = U(Math.max(...def.pins.map((p) => Math.abs(p.dx)))) + 0.6;
  const hz = U(Math.max(def.height / 2, ...def.pins.map((p) => Math.abs(p.dy) + 10)));
  return { hx, hz };
}

/** PCB with legs, header strips and pin posts: the base of every module here. */
function Base({ def, color }: { def: PartProps['def']; color: string }) {
  const { hx, hz } = extents(def);
  return (
    <>
      <PinLegs def={def} height={0.4} color={GOLD} />
      <PcbBoard hx={hx} hz={hz} y={0.42} color={color} />
      <HeaderStrips def={def} hz={hz} y={0.72} />
      <PinPosts def={def} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Microcontrollers and boards
// ---------------------------------------------------------------------------------------------

/** A real DIP chip seated in a socket on a small adapter board, so its pins stay clickable where they are. */
function DipChip({ def }: PartProps) {
  const { hz } = extents(def);
  const rows = Math.ceil(def.pins.length / 2);
  const len = hz * 2 - 0.8;
  return (
    <group>
      <Base def={def} color="#0f5132" />
      {/* socket rails and the gull legs reaching into them */}
      {[-1, 1].map((s) => (
        <Box key={s} size={[0.55, 0.28, len]} position={[s * 1.85, TOP + 0.14, 0]} color="#1c1d22" rough={0.6} radius={0.05} />
      ))}
      {def.pins.map((p) => (
        <Box key={p.id} size={[0.7, 0.07, 0.3]} position={[Math.sign(p.dx) * 1.8, TOP + 0.42, U(p.dy)]} color={STEEL} metal={1} rough={0.3} radius={0.01} cast={false} />
      ))}
      <Box size={[3.1, 0.62, len - 0.1]} position={[0, TOP + 0.62, 0]} color={BLACK} rough={0.45} radius={0.09} coat={0.35} bump />
      <Cyl r={0.34} h={0.014} position={[0, TOP + 0.934, -len / 2 + 0.12]} color="#050506" rough={0.8} seg={18} cast={false} />
      <Cyl r={0.13} h={0.014} position={[-1.1, TOP + 0.934, -len / 2 + 0.55]} color="#8b919c" rough={0.4} seg={14} cast={false} />
      <Text text={def.shortName.toUpperCase()} w={Math.min(rows * 0.75, len - 0.9)} h={0.85} at={[0, TOP + 0.945, 0]} rot={HALF_PI} fg="#d5dbe5" />
    </group>
  );
}

/** Quad flat pack with gull-wing fringe. */
function Qfp({ at, s, label }: { at: V3; s: number; label: string }) {
  return (
    <group position={at}>
      {[0, HALF_PI].map((a) => (
        <group key={a} rotation={[0, a, 0]}>
          {Array.from({ length: 9 }, (_, i) => (
            <Box key={i} size={[s + 0.4, 0.04, s * 0.05]} position={[0, 0.03, (i - 4) * s * 0.095]} color={STEEL} metal={1} rough={0.3} radius={0.005} cast={false} />
          ))}
        </group>
      ))}
      <Box size={[s, 0.26, s]} position={[0, 0.15, 0]} color={BLACK} rough={0.45} radius={0.04} coat={0.25} bump />
      <Text text={label} w={s * 0.85} h={s * 0.22} at={[0, 0.29, 0]} fg="#cbd5e1" />
    </group>
  );
}

function Crystal({ at }: { at: V3 }) {
  return <mesh position={at} geometry={roundedSlabGeo(1.0, 0.35, 0.55, 0.27, 0.06)} material={brushedAlu()} castShadow />;
}

function PowerLed({ at, color }: { at: V3; color: string }) {
  const ref = useRef<THREE.MeshStandardMaterial>(null);
  useFrame(() => {
    if (ref.current) ref.current.emissiveIntensity = liveSimRef.current ? 2 : 0.05;
  });
  return (
    <mesh position={at}>
      <boxGeometry args={[0.34, 0.1, 0.2]} />
      <meshStandardMaterial ref={ref} color={color} emissive={color} emissiveIntensity={0.05} toneMapped={false} />
    </mesh>
  );
}

function MegaBoard({ def, comp }: PartProps) {
  const { hz } = extents(def);
  const bare = comp.props.deviceId === 'atmega2560_tqfp';
  return (
    <group>
      <Base def={def} color={bare ? '#0f5132' : '#0a5590'} />
      <group position={[0, 0, bare ? 0 : -hz * 0.25]}>
        <group rotation={[0, Math.PI / 4, 0]}>
          <Qfp at={[0, TOP, 0]} s={3.2} label="ATMEGA2560" />
        </group>
      </group>
      {!bare && (
        <>
          <UsbPort position={[-2.4, TOP, -hz + 1.2]} />
          <BarrelJack position={[2.6, TOP, -hz + 1.1]} />
          <Crystal at={[-2.2, TOP, -hz * 0.25 + 3.4]} />
          <ElectroCan position={[1.2, TOP, -hz + 3.4]} r={0.4} h={0.8} />
          <ElectroCan position={[2.4, TOP, -hz + 3.4]} r={0.4} h={0.8} />
          <TactileButton position={[2.8, TOP, -hz * 0.25 - 3.6]} />
          <SmdChip position={[-2.6, TOP, -hz * 0.25 - 3.4]} size={[1.1, 0.2, 1.1]} />
          <Text text="ARDUINO" w={4} h={1} at={[0, TOP + 0.005, hz * 0.25]} />
          <Text text="MEGA 2560" w={4} h={0.8} at={[0, TOP + 0.005, hz * 0.25 + 1.2]} />
        </>
      )}
      <PowerLed at={[2.8, TOP + 0.05, 0]} color="#22c55e" />
    </group>
  );
}

function LeonardoBoard({ def }: PartProps) {
  const { hz } = extents(def);
  return (
    <group>
      <Base def={def} color="#0a5590" />
      <UsbPort position={[-2.2, TOP, -hz + 0.8]} size={[1.5, 0.55, 1.3]} />
      <BarrelJack position={[2.4, TOP, -hz + 1.1]} />
      <group rotation={[0, Math.PI / 4, 0]}>
        <Qfp at={[0, TOP, 0]} s={2} label="32U4" />
      </group>
      <Crystal at={[0, TOP, 2.6]} />
      <ElectroCan position={[0.4, TOP, -hz + 3.2]} r={0.38} h={0.75} />
      <TactileButton position={[-2.6, TOP, 2.2]} />
      <Text text="LEONARDO" w={4.2} h={0.8} at={[0, TOP + 0.005, hz - 1.4]} />
      <PowerLed at={[2.6, TOP + 0.05, 2]} color="#22c55e" />
    </group>
  );
}

/** Blue Pill / Black Pill. */
function PillBoard({ def, comp }: PartProps) {
  const { hz } = extents(def);
  const black = comp.props.deviceId === 'stm32f411';
  return (
    <group>
      <Base def={def} color={black ? '#14171f' : '#1550c4'} />
      <UsbPort position={[0, TOP, -hz + 0.6]} size={[1.7, 0.5, 1.2]} />
      <group rotation={[0, Math.PI / 4, 0]}>
        <Qfp at={[0, TOP, 0]} s={2} label={black ? 'F411' : 'F103'} />
      </group>
      <Crystal at={[0, TOP, 2.3]} />
      {/* BOOT jumpers (Blue Pill) or buttons (Black Pill) */}
      {[-1, 1].map((s) =>
        black ? (
          <TactileButton key={s} position={[s * 1.6, TOP, -2.6]} color="#f8fafc" />
        ) : (
          <Box key={s} size={[0.5, 0.55, 1]} position={[s * 0.8, TOP + 0.28, -2.7]} color="#f4c20d" rough={0.4} radius={0.08} />
        ),
      )}
      {/* SWD header */}
      <Box size={[2.6, 0.4, 0.45]} position={[0, TOP + 0.2, hz - 0.6]} color={BLACK} rough={0.5} />
      {[-0.9, -0.3, 0.3, 0.9].map((x) => (
        <Box key={x} size={[0.12, 0.5, 0.12]} position={[x, TOP + 0.6, hz - 0.6]} color={GOLD} metal={1} rough={0.3} radius={0.005} cast={false} />
      ))}
      <Text text={black ? 'BLACK PILL' : 'BLUE PILL'} w={3.6} h={0.7} at={[0, TOP + 0.005, 4]} />
      <PowerLed at={[1.8, TOP + 0.05, 2.8]} color="#ef4444" />
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Lights and displays
// ---------------------------------------------------------------------------------------------

function NeoPixel({ comp, def }: PartProps) {
  const color = /^#[0-9a-f]{6}$/i.test(String(comp.props.colorHex)) ? String(comp.props.colorHex) : '#00f0ff';
  const die = useRef<THREE.MeshStandardMaterial>(null);
  const pool = useRef<THREE.Mesh>(null);
  useFrame(() => {
    // a sketch driving the strip sets the colour; without one the LED shows its own colour when powered
    const sent = useCircuitStore.getState().componentTelemetry[comp.id]?.rgb;
    const on = pinVoltage(comp.id, 'vdd') - pinVoltage(comp.id, 'gnd') > 3 && sent !== '#000000';
    if (die.current) {
      die.current.emissive.set(sent ?? color);
      die.current.emissiveIntensity = on ? 2.6 : 0.05;
    }
    if (pool.current) {
      (pool.current.material as THREE.MeshBasicMaterial).color.set(sent ?? color);
      pool.current.visible = on;
      (pool.current.material as THREE.MeshBasicMaterial).opacity = on ? 0.5 : 0;
    }
  });
  return (
    <group>
      {/* a small round board between the pins, so the pins (not the board) take the clicks */}
      {def.pins.map((p) => (
        <Lead key={p.id} a={[U(p.dx), 0.08, U(p.dy)]} b={[Math.sign(p.dx) * 1.5, TOP - 0.1, U(p.dy)]} />
      ))}
      <Cyl r={1.9} h={0.16} position={[0, TOP - 0.08, 0]} color="#0d0f14" rough={0.36} coat={0.4} />
      <Box size={[2.2, 0.4, 2.2]} position={[0, TOP + 0.2, 0]} color="#f1f5f9" rough={0.4} radius={0.12} />
      <Cyl r={0.82} h={0.05} position={[0, TOP + 0.42, 0]} color="#d8dee6" rough={0.2} seg={28} cast={false} />
      <mesh position={[0, TOP + 0.47, 0]} rotation={[-HALF_PI, 0, 0]}>
        <circleGeometry args={[0.55, 24]} />
        <meshStandardMaterial ref={die} color="#3a3f47" emissive={color} emissiveIntensity={0.05} toneMapped={false} />
      </mesh>
      <BoardGlow color={color} meshRef={pool} size={7} />
    </group>
  );
}

const matrixTex = () =>
  canvasTex('m3d:matrix', 256, 256, (g) => {
    g.fillStyle = '#17090a';
    g.fillRect(0, 0, 256, 256);
    // resting pattern: the simulator does not drive the individual dots
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        g.fillStyle = '#4a1c1f';
        g.beginPath();
        g.arc(16 + x * 32, 16 + y * 32, 12, 0, Math.PI * 2);
        g.fill();
      }
    }
  });

function Matrix({ def }: PartProps) {
  return (
    <group>
      <Base def={def} color="#1648b8" />
      <Box size={[3.6, 0.55, 3.6]} position={[0, TOP + 0.28, 0]} color="#101013" rough={0.35} radius={0.06} />
      <PrintPlane tex={matrixTex()} w={3.4} h={3.4} position={[0, TOP + 0.565, 0]} rough={0.25} />
    </group>
  );
}

/** 4-digit 7-segment module (TM1637); shows the digits the simulated chip has latched. */
function Seg4({ comp, def }: PartProps) {
  const shown = useRef('');
  const tex = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 96;
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, []);
  useEffect(() => () => tex.dispose(), [tex]);
  useFrame(() => {
    const d = useCircuitStore.getState().componentTelemetry[comp.id]?.display;
    const digits = d?.kind === 'seg4' && d.on ? d.digits : [0, 0, 0, 0];
    const key = digits.join();
    if (key === shown.current) return;
    shown.current = key;
    const ctx = (tex.image as HTMLCanvasElement).getContext('2d')!;
    ctx.fillStyle = '#140808';
    ctx.fillRect(0, 0, 256, 96);
    // segments a..g as [x, y, w, h] inside a 40 x 70 digit cell
    const SEGS = [[6, 0, 28, 7], [34, 6, 7, 28], [34, 41, 7, 28], [6, 68, 28, 7], [-1, 41, 7, 28], [-1, 6, 7, 28], [6, 34, 28, 7]] as const;
    digits.forEach((bits, i) => {
      const x = 16 + i * 60;
      SEGS.forEach(([sx, sy, w, h], s) => {
        ctx.fillStyle = bits & (1 << s) ? '#ff3b30' : '#3a1414';
        ctx.fillRect(x + sx, 10 + sy, w, h);
      });
      ctx.fillStyle = bits & 0x80 ? '#ff3b30' : '#3a1414';
      ctx.fillRect(x + 46, 78, 7, 7);
    });
    tex.needsUpdate = true;
  });
  return (
    <group>
      <Base def={def} color="#1648b8" />
      <Box size={[4, 0.6, 1.6]} position={[0, TOP + 0.3, 0]} color="#d9d9d9" rough={0.5} radius={0.05} />
      <mesh position={[0, TOP + 0.61, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[3.8, 1.42]} />
        <meshBasicMaterial map={tex} toneMapped={false} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Modules and connectors
// ---------------------------------------------------------------------------------------------

/** What sits in the middle of each module (between the two header rows). */
function Topping({ id, comp, def }: PartProps & { id: DetailId }) {
  const { hz } = extents(def);
  const dev = String(comp.props.deviceId ?? '');
  const deep = hz * 2 - 0.6;
  switch (id) {
    case 'header': {
      const n = Math.max(1, Math.ceil(def.pins.length / 2));
      return (
        <>
          <Box size={[1.6, 0.6, deep]} position={[0, TOP + 0.3, 0]} color={BLACK} rough={0.5} radius={0.06} />
          {Array.from({ length: n }, (_, i) => (
            <Box key={i} size={[0.5, 0.05, 0.5]} position={[0, TOP + 0.62, (i - (n - 1) / 2) * Math.min(1, (deep - 0.6) / n)]} color="#020203" rough={0.9} radius={0.01} cast={false} />
          ))}
        </>
      );
    }
    case 'screw_term':
      return <ScrewTerminal position={[0, TOP, 0]} rotation={HALF_PI} ways={def.pins.length / 2} />;
    case 'idc':
      return (
        <>
          <Box size={[2.2, 0.9, deep + 0.4]} position={[0, TOP + 0.45, 0]} color="#2b2f36" rough={0.5} radius={0.08} />
          <Box size={[1.4, 0.05, deep - 0.4]} position={[0, TOP + 0.91, 0]} color="#050506" rough={0.9} cast={false} />
          {[-1, 1].flatMap((s) =>
            [0, 1, 2, 3, 4].map((i) => (
              <Box key={`${s}${i}`} size={[0.14, 0.35, 0.14]} position={[s * 0.3, TOP + 1.05, (i - 2) * 0.5]} color={GOLD} metal={1} rough={0.3} radius={0.005} cast={false} />
            )),
          )}
        </>
      );
    case 'jst':
      return (
        <>
          <Box size={[1.3, 0.9, deep]} position={[0, TOP + 0.45, 0]} color="#ede9dc" rough={0.55} radius={0.06} />
          <Box size={[0.7, 0.05, deep - 0.5]} position={[0, TOP + 0.91, 0]} color="#3b3a34" rough={0.9} cast={false} />
        </>
      );
    case 'db9':
      return (
        <>
          <Box size={[3, 0.25, deep + 0.6]} position={[0, TOP + 0.13, 0]} color={STEEL} metal={1} rough={0.35} radius={0.05} />
          <mesh position={[0, TOP + 0.55, 0]} rotation={[0, HALF_PI, 0]} geometry={roundedSlabGeo(deep - 0.4, 0.6, 1.5, 0.55, 0.06)} material={brushedAlu()} />
          {Array.from({ length: 9 }, (_, i) => (
            <Cyl key={i} r={0.1} h={0.04} position={[i < 5 ? -0.25 : 0.25, TOP + 1.18, (i < 5 ? i - 2 : i - 6.5) * 0.42]} color={GOLD} metal={1} rough={0.3} seg={10} cast={false} />
          ))}
        </>
      );
    case 'rj45':
      return (
        <>
          <Box size={[3.2, 1.8, 2.8]} position={[0, TOP + 0.9, 0]} color={STEEL} metal={1} rough={0.35} radius={0.08} />
          <Box size={[1.9, 0.06, 1.6]} position={[0, TOP + 1.82, 0.2]} color="#06070a" rough={0.9} cast={false} />
          {[-0.6, -0.36, -0.12, 0.12, 0.36, 0.6].map((x) => (
            <Box key={x} size={[0.09, 0.05, 0.8]} position={[x, TOP + 1.86, 0.5]} color={GOLD} metal={1} rough={0.3} radius={0.005} cast={false} />
          ))}
        </>
      );
    case 'usb':
      return dev === 'conn_usbc' ? (
        <>
          <Box size={[1.9, 0.6, 1.8]} position={[0, TOP + 0.3, -0.2]} color={STEEL} metal={1} rough={0.28} radius={0.29} />
          <Box size={[1.4, 0.22, 0.06]} position={[0, TOP + 0.3, -1.12]} color="#050506" rough={0.9} radius={0.01} cast={false} />
          <Text text="USB-C" w={1.8} h={0.45} at={[0, TOP + 0.005, hz - 0.35]} />
        </>
      ) : (
        <>
          <UsbPort position={[0, TOP, -0.2]} size={[1.7, 0.6, 1.6]} />
          <Text text="MICRO USB" w={2.4} h={0.45} at={[0, TOP + 0.005, hz - 0.35]} />
        </>
      );
    case 'audio':
      return (
        <>
          <Box size={[2.2, 0.9, 1.8]} position={[0, TOP + 0.45, 0.3]} color="#1d1f26" rough={0.45} radius={0.1} />
          <Cyl r={0.45} h={0.9} position={[0, TOP + 0.55, -0.95]} rotation={[HALF_PI, 0, 0]} color={STEEL} metal={1} rough={0.3} />
          <Cyl r={0.2} h={0.05} position={[0, TOP + 0.55, -1.42]} rotation={[HALF_PI, 0, 0]} color="#030304" rough={0.9} seg={14} cast={false} />
        </>
      );
    case 'sma':
      return (
        <>
          <Box size={[1.8, 0.35, 1.8]} position={[0, TOP + 0.18, 0]} color={GOLD} metal={1} rough={0.3} />
          <Cyl r={0.65} h={1.3} position={[0, TOP + 1, 0]} color={GOLD} metal={1} rough={0.35} />
          <Cyl r={0.4} h={0.05} position={[0, TOP + 1.67, 0]} color="#f1f5f9" rough={0.4} cast={false} />
          <Cyl r={0.09} h={0.1} position={[0, TOP + 1.72, 0]} color={GOLD} metal={1} rough={0.3} seg={8} cast={false} />
        </>
      );
    case 'relay_mod':
      return (
        <>
          <Box size={[2.6, 1.5, deep - 0.5]} position={[0.2, TOP + 0.75, 0]} color="#1b52d8" rough={0.25} radius={0.12} coat={0.7} />
          <Text text="SRD-05VDC" w={2.3} h={0.5} at={[0.2, TOP + 1.51, -0.25]} fg="#e0f2fe" />
          <Text text="10A 250V" w={1.8} h={0.4} at={[0.2, TOP + 1.51, 0.35]} fg="#e0f2fe" />
          <SmdChip position={[-1.7, TOP, -0.5]} size={[0.6, 0.2, 0.7]} />
          <PowerLed at={[-1.7, TOP + 0.05, 0.8]} color="#ef4444" />
        </>
      );
    case 'ssr':
      return (
        <>
          <Box size={[3.4, 1, deep - 0.3]} position={[0, TOP + 0.5, 0]} color="#e7e5dc" rough={0.45} radius={0.1} />
          <Text text="SOLID STATE" w={3} h={0.55} at={[0, TOP + 1.01, 0]} fg="#1f2937" />
        </>
      );
    case 'stepper_driver':
      return (
        <>
          <SmdChip position={[-0.3, TOP, -0.3]} size={[1.4, 0.2, 1.4]} />
          <HeatSink position={[-0.3, TOP + 0.2, -0.3]} w={1.4} d={1.4} h={0.7} fins={5} />
          <Cyl r={0.38} h={0.3} position={[1.4, TOP + 0.15, 0.8]} color={GOLD} metal={1} rough={0.3} seg={18} />
          <Box size={[0.5, 0.04, 0.1]} position={[1.4, TOP + 0.31, 0.8]} color="#3a2f10" rough={0.6} radius={0.01} cast={false} />
          <Text text={def.shortName} w={2} h={0.5} at={[0, TOP + 0.005, hz - 0.5]} />
        </>
      );
    case 'motor_driver':
      return dev === 'bts7960' ? (
        <>
          <HeatSink position={[0, TOP, 0]} w={3} d={deep - 0.4} h={1.6} fins={7} />
          <Text text="BTS7960 43A" w={2.6} h={0.4} at={[0, TOP + 0.005, hz - 0.25]} />
        </>
      ) : (
        <>
          <SmdChip position={[0, TOP, -0.2]} size={[1.7, 0.22, 1.5]} />
          <ElectroCan position={[1.7, TOP, -0.2]} r={0.4} h={0.8} />
          <Smd position={[-1.6, TOP, -0.6]} />
          <Smd position={[-1.6, TOP, 0.2]} color="#9a7b54" />
          <Text text={def.shortName} w={2.4} h={0.5} at={[0, TOP + 0.005, hz - 0.45]} />
        </>
      );
    case 'gps':
      return (
        <>
          <Box size={[2.6, 0.55, 2.6]} position={[0, TOP + 0.28, 0]} color="#d8cfae" rough={0.6} radius={0.1} />
          <Box size={[1.5, 0.06, 1.5]} position={[0, TOP + 0.58, 0]} color="#c9ced6" metal={1} rough={0.35} radius={0.02} />
          <Cyl r={0.14} h={0.08} position={[0, TOP + 0.65, 0]} color={GOLD} metal={1} rough={0.3} seg={10} cast={false} />
          <Text text="NEO-6M GPS" w={2.6} h={0.4} at={[0, TOP + 0.005, hz - 0.28]} />
        </>
      );
    case 'rfid':
      return (
        <>
          {[2.3, 1.9, 1.5].map((s, i) => (
            <group key={s}>
              {[-1, 1].map((k) => (
                <group key={k}>
                  <Box size={[s * 1.5, 0.015, 0.07]} position={[0, TOP + 0.008 + i * 0.001, k * s * 0.7]} color={GOLD} metal={1} rough={0.35} radius={0.001} cast={false} />
                  <Box size={[0.07, 0.015, s * 1.4]} position={[k * s * 0.75, TOP + 0.008, 0]} color={GOLD} metal={1} rough={0.35} radius={0.001} cast={false} />
                </group>
              ))}
            </group>
          ))}
          <SmdChip position={[0, TOP, 0]} size={[1, 0.18, 1]} />
          <Text text="RC522 RFID" w={2} h={0.4} at={[0, TOP + 0.005, 0.95]} />
        </>
      );
    case 'radio':
      return (
        <>
          <mesh position={[0, TOP, 0.2]} geometry={roundedSlabGeo(2.6, 0.45, deep * 0.6, 0.15, 0.04)} material={brushedAlu()} castShadow />
          <Text text={def.shortName} w={2.3} h={0.5} at={[0, TOP + 0.46, 0.2]} fg="#111827" />
          {/* meander antenna */}
          {Array.from({ length: 7 }, (_, i) => (
            <Box key={i} size={[0.09, 0.02, 0.6]} position={[(i - 3) * 0.32, TOP + 0.01, -hz + 0.55]} color={GOLD} metal={1} rough={0.35} radius={0.001} cast={false} />
          ))}
        </>
      );
    case 'encoder':
      return (
        <>
          <Box size={[2.2, 0.8, 2.2]} position={[0, TOP + 0.4, 0]} color={STEEL} metal={1} rough={0.4} radius={0.08} />
          <Cyl r={0.55} h={0.3} position={[0, TOP + 0.95, 0]} color={STEEL} metal={1} rough={0.3} />
          <Cyl r={0.9} h={1.1} position={[0, TOP + 1.65, 0]} color="#1b1d23" rough={0.4} seg={16} coat={0.4} />
          <Box size={[0.12, 0.03, 0.7]} position={[0, TOP + 2.21, -0.4]} color="#f8fafc" rough={0.4} radius={0.01} cast={false} />
        </>
      );
    case 'joystick':
      return (
        <>
          <Box size={[2.8, 0.9, Math.min(2.8, deep)]} position={[0, TOP + 0.45, 0]} color="#16181d" rough={0.5} radius={0.14} />
          <Cyl r={1} h={0.3} position={[0, TOP + 1.0, 0]} color="#0c0d10" rough={0.8} />
          <Cyl r={0.28} h={0.8} position={[0, TOP + 1.45, 0]} color={STEEL} metal={1} rough={0.3} seg={14} />
          <Cyl r={0.85} rTop={0.72} h={0.45} position={[0, TOP + 2.0, 0]} color="#1f2229" rough={0.65} />
        </>
      );
    case 'gas':
      return (
        <>
          <MeshCan position={[0, TOP, 0]} r={1.35} h={1.3} />
          <Text text={def.shortName} w={1.6} h={0.4} at={[0, TOP + 0.005, hz - 0.25]} />
        </>
      );
    case 'tds_probe':
      return (
        <>
          <Box size={[1.1, 0.7, 0.8]} position={[0, TOP + 0.35, -hz + 0.5]} color="#f1f5f9" rough={0.5} radius={0.06} />
          <Cyl r={0.14} h={1.4} position={[0, TOP + 0.35, -hz - 0.6]} rotation={[HALF_PI, 0, 0]} color={BLACK} rough={0.7} seg={10} />
          <Cyl r={0.6} h={2.8} position={[0, TOP + 0.35, -hz - 2.7]} rotation={[HALF_PI, 0, 0]} color="#1b1d23" rough={0.4} />
          {[-0.22, 0.22].map((x) => (
            <Cyl key={x} r={0.11} h={1} position={[x, TOP + 0.35, -hz - 4.5]} rotation={[HALF_PI, 0, 0]} color={STEEL} metal={1} rough={0.25} seg={10} />
          ))}
          <SmdChip position={[0, TOP, 0.4]} />
          <Text text="TDS" w={1.4} h={0.45} at={[0, TOP + 0.005, hz - 0.3]} />
        </>
      );
    case 'turbidity':
      return (
        <>
          <Cyl r={1.1} h={1.6} position={[0, TOP + 0.8, -hz - 1.8]} color="#e2e8f0" rough={0.35} coat={0.6} />
          {[-0.65, 0.65].map((x) => (
            <Box key={x} size={[0.55, 1.4, 1]} position={[x, TOP + 2.3, -hz - 1.8]} color="#cbd5e1" rough={0.15} radius={0.12} />
          ))}
          <Box size={[0.3, 0.15, 1.6]} position={[0, TOP + 0.1, -hz - 0.3]} color={BLACK} rough={0.7} radius={0.04} />
          <SmdChip position={[0, TOP, 0.3]} />
          <Text text="SEN0189" w={2} h={0.4} at={[0, TOP + 0.005, hz - 0.3]} />
        </>
      );
    case 'flow':
      return (
        <>
          <Cyl r={0.75} h={6.4} position={[0, TOP + 1.1, 0]} rotation={[0, 0, HALF_PI]} color="#1b1d23" rough={0.5} />
          {[-2.8, 2.8].map((x) => (
            <Cyl key={x} r={0.92} h={0.9} position={[x, TOP + 1.1, 0]} rotation={[0, 0, HALF_PI]} color="#26282e" rough={0.55} seg={12} />
          ))}
          <Cyl r={1.4} h={1.9} position={[0, TOP + 1.1, 0]} color="#1b1d23" rough={0.45} coat={0.4} />
          <Box size={[1.3, 0.25, 1.3]} position={[0, TOP + 2.17, 0]} color="#26282e" rough={0.5} radius={0.06} />
          <Text text="YF-S201  >>>" w={2.4} h={0.4} at={[0, TOP + 2.31, 0]} />
        </>
      );
    case 'uv':
      return (
        <>
          <Box size={[1.3, 0.3, 1.1]} position={[0, TOP + 0.15, -0.3]} color="#d8d2c4" rough={0.4} radius={0.05} />
          <Box size={[0.8, 0.08, 0.7]} position={[0, TOP + 0.34, -0.3]} color="#6d28d9" rough={0.05} metal={0.3} radius={0.02} />
          <Smd position={[-1.4, TOP, -0.3]} />
          <Smd position={[1.4, TOP, -0.3]} color="#9a7b54" />
          <Text text="GUVA-S12SD" w={2.4} h={0.45} at={[0, TOP + 0.005, hz - 0.35]} />
        </>
      );
    case 'tilt':
      return (
        <>
          <Cyl r={0.45} h={1.8} position={[0, TOP + 0.55, -hz + 0.6]} rotation={[HALF_PI, 0, 0]} color={GOLD} metal={1} rough={0.3} />
          <SmdChip position={[-0.6, TOP, 0.8]} />
          <Trimmer position={[1.3, TOP, 0.6]} />
        </>
      );
    case 'mic':
      return (
        <>
          <Cyl r={0.95} h={1.1} position={[0, TOP + 0.55, -hz + 1.1]} color={STEEL} metal={1} rough={0.35} />
          <Cyl r={0.75} h={0.06} position={[0, TOP + 1.13, -hz + 1.1]} color="#0c0d10" rough={0.95} cast={false} />
          <SmdChip position={[-0.6, TOP, 0.9]} />
          <Trimmer position={[1.3, TOP, 0.7]} />
        </>
      );
    case 'rain':
    case 'water_level': {
      const rain = id === 'rain';
      return (
        <>
          <Box size={[rain ? 4 : 2, 0.16, 4.4]} position={[0, TOP + 0.08, -hz - 2.4]} color={rain ? '#111318' : '#a3171c'} rough={0.4} radius={0.03} />
          {(rain ? [-1.5, -0.9, -0.3, 0.3, 0.9, 1.5] : [-0.6, -0.3, 0, 0.3, 0.6]).map((x) => (
            <Box key={x} size={[0.14, 0.03, 3.8]} position={[x, TOP + 0.175, -hz - 2.4]} color={GOLD} metal={1} rough={0.3} radius={0.01} cast={false} />
          ))}
          <SmdChip position={[0, TOP, 0.2]} />
          <Text text={def.shortName} w={2} h={0.4} at={[0, TOP + 0.005, hz - 0.3]} />
        </>
      );
    }
    case 'coin_motor':
      return (
        <>
          <Cyl r={1.25} h={0.6} position={[0, TOP + 0.3, -0.2]} color={STEEL} metal={1} rough={0.25} />
          <Cyl r={0.2} h={0.04} position={[0, TOP + 0.62, -0.2]} color="#475569" metal={1} rough={0.4} cast={false} />
          <Text text="VIBRATE" w={1.8} h={0.4} at={[0, TOP + 0.005, hz - 0.3]} />
        </>
      );
    case 'laser':
      return (
        <>
          <Cyl r={0.6} h={2.2} position={[0, TOP + 0.65, -hz + 0.6]} rotation={[HALF_PI, 0, 0]} color={GOLD} metal={1} rough={0.25} />
          <Cyl r={0.3} h={0.08} position={[0, TOP + 0.65, -hz - 0.52]} rotation={[HALF_PI, 0, 0]} color="#ef4444" rough={0.05} seg={14} />
          <Smd position={[0, TOP, 0.9]} />
          <Text text="650nm" w={1.4} h={0.4} at={[0, TOP + 0.005, hz - 0.3]} />
        </>
      );
    case 'distance': {
      const sharp = dev.startsWith('gp2y');
      return (
        <>
          <Box size={sharp ? [3.6, 1.3, 1.6] : [1.8, 0.4, 1]} position={[0, TOP + (sharp ? 0.65 : 0.2), 0]} color={BLACK} rough={0.45} radius={0.1} />
          {[-1, 1].map((s) => (
            <Cyl key={s} r={sharp ? 0.55 : 0.2} h={0.12} position={[s * (sharp ? 0.95 : 0.45), TOP + (sharp ? 1.35 : 0.45), 0]} color={s < 0 ? '#3a1420' : '#101a2c'} rough={0.08} coat={1} />
          ))}
          <Text text={def.shortName} w={2.2} h={0.4} at={[0, TOP + 0.005, hz - 0.3]} />
        </>
      );
    }
    case 'ir_receiver':
      return (
        <>
          <Box size={[1.6, 1.3, 0.7]} position={[0, TOP + 0.65, 0]} color={BLACK} rough={0.3} radius={0.08} coat={0.6} />
          <mesh position={[0, TOP + 0.65, 0.35]} rotation={[HALF_PI, 0, 0]}>
            <sphereGeometry args={[0.55, 16, 8, 0, Math.PI * 2, 0, HALF_PI]} />
            <meshPhysicalMaterial color="#141418" roughness={0.15} clearcoat={1} />
          </mesh>
        </>
      );
    case 'soil':
      return (
        <>
          {[-1, 1].map((s) => (
            <group key={s}>
              <Box size={[0.8, 0.14, 4]} position={[s * 0.6, TOP + 0.07, -hz - 1.6]} color={GOLD} metal={1} rough={0.35} radius={0.02} />
              <Cyl r={0.4} rTop={0} h={0.9} position={[s * 0.6, TOP + 0.07, -hz - 4]} rotation={[-HALF_PI, 0, 0]} color={GOLD} metal={1} rough={0.35} seg={4} />
            </group>
          ))}
          <SmdChip position={[0, TOP, 0.2]} />
          <Trimmer position={[1.4, TOP, 0.2]} />
        </>
      );
    case 'rtc':
      return (
        <>
          <Cyl r={1.25} h={0.28} position={[-0.7, TOP + 0.14, 0]} color="#1c1d22" rough={0.5} />
          <Cyl r={1.05} h={0.2} position={[-0.7, TOP + 0.36, 0]} color={STEEL} metal={1} rough={0.3} />
          <Text text="CR2032" w={1.5} h={0.4} at={[-0.7, TOP + 0.47, 0]} fg="#334155" />
          <SmdChip position={[1.4, TOP, -0.3]} size={[1, 0.2, 1.4]} />
          <Crystal at={[1.4, TOP, 1]} />
        </>
      );
    case 'charger':
      return (
        <>
          <UsbPort position={[0, TOP, -hz + 0.7]} size={[1.6, 0.55, 1.2]} />
          <SmdChip position={[0, TOP, 0.4]} size={[1.1, 0.2, 0.9]} />
          <PowerLed at={[-1.4, TOP + 0.05, 0.4]} color="#ef4444" />
          <PowerLed at={[-1.4, TOP + 0.05, 0.9]} color="#3b82f6" />
          <Text text="TP4056" w={1.6} h={0.4} at={[0, TOP + 0.005, hz - 0.3]} />
        </>
      );
    case 'load':
      return dev === 'load_cell' ? (
        <>
          <Box size={[3.6, 1, 1.5]} position={[0, TOP + 0.5, 0]} color="#b9c0c9" metal={1} rough={0.4} radius={0.1} />
          {[-0.55, 0.55].map((x) => (
            <Cyl key={x} r={0.42} h={0.03} position={[x, TOP + 1.01, 0]} color="#0c0d10" rough={0.9} cast={false} />
          ))}
          <Box size={[1.1, 0.04, 0.3]} position={[0, TOP + 1.02, 0]} color="#0c0d10" rough={0.9} cast={false} />
        </>
      ) : (
        <>
          <SmdChip position={[0, TOP, 0]} size={[1.6, 0.24, 1.2]} />
          <Smd position={[-1.6, TOP, -0.4]} />
          <Smd position={[1.6, TOP, -0.4]} color="#9a7b54" />
          <Text text={def.shortName} w={2.2} h={0.5} at={[0, TOP + 0.005, hz - 0.45]} />
        </>
      );
    case 'transformer_sense':
      return (
        <>
          <Box size={[2.2, 1.5, 2]} position={[-0.6, TOP + 0.75, 0]} color="#174ea6" rough={0.35} radius={0.14} />
          <Text text="ZMPT101B" w={1.9} h={0.4} at={[-0.6, TOP + 1.51, 0]} />
          <Trimmer position={[1.5, TOP, 0]} />
        </>
      );
    case 'current_sense':
      return (
        <>
          <ScrewTerminal position={[0, TOP, -hz + 0.65]} />
          <SmdChip position={[0, TOP, 0.55]} size={[1.3, 0.22, 1]} />
          <Text text={def.shortName} w={2} h={0.4} at={[0, TOP + 0.005, hz - 0.25]} />
        </>
      );
    default:
      return (
        <>
          <Box size={[1.1, 0.25, 1.1]} position={[0, TOP + 0.13, -0.3]} color={/^(bmp|bme)/.test(dev) ? STEEL : BLACK} metal={/^(bmp|bme)/.test(dev) ? 1 : 0.05} rough={0.35} radius={0.05} />
          <Cyl r={0.1} h={0.02} position={[-0.25, TOP + 0.265, -0.55]} color="#04050a" rough={0.9} seg={10} cast={false} />
          <Smd position={[-1.4, TOP, -0.5]} />
          <Smd position={[-1.4, TOP, 0.1]} color="#9a7b54" />
          <Smd position={[1.4, TOP, -0.5]} color="#9a7b54" />
          <Smd position={[1.4, TOP, 0.1]} />
          <Text text={def.shortName} w={2.6} h={0.55} at={[0, TOP + 0.005, hz - 0.45]} />
        </>
      );
  }
}

const MODULE_COLORS: Partial<Record<DetailId, string>> = {
  relay_mod: '#0d3f86',
  ssr: '#0d3f86',
  stepper_driver: '#14532d',
  motor_driver: '#a3171c',
  gps: '#1648b8',
  rfid: '#1648b8',
  encoder: '#111318',
  joystick: '#111318',
  gas: '#1648b8',
  soil: '#111318',
  rtc: '#1648b8',
  charger: '#1648b8',
  transformer_sense: '#1648b8',
  tds_probe: '#1648b8',
  turbidity: '#14532d',
  flow: '#111318',
  uv: '#5b21b6',
  tilt: '#1648b8',
  mic: '#a3171c',
  rain: '#1648b8',
  water_level: '#a3171c',
  coin_motor: '#14532d',
  laser: '#111318',
};

export function DetailModel({ id, comp, def }: PartProps & { id: Exclude<DetailId, 'fpga_board'> }) {
  const p = { comp, def };
  switch (id) {
    case 'dip_chip':
      return <DipChip {...p} />;
    case 'mega':
      return <MegaBoard {...p} />;
    case 'leonardo':
      return <LeonardoBoard {...p} />;
    case 'pill':
      return <PillBoard {...p} />;
    case 'neopixel':
      return <NeoPixel {...p} />;
    case 'matrix':
      return <Matrix {...p} />;
    case 'seg4':
      return <Seg4 {...p} />;
    default:
      return (
        <group>
          <Base def={def} color={MODULE_COLORS[id] ?? '#0d655e'} />
          <Topping id={id} {...p} />
        </group>
      );
  }
}
