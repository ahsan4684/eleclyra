import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { formatEngineering, ledColor, resistorBands, U, bodyExtents } from './helpers.ts';
import { cylGeo, glassMat, latheGeo, solderMat } from './materials.ts';
import {
  AxialFrame,
  BentLead,
  BoardGlow,
  Box,
  Cyl,
  GlowSprite,
  Lathe,
  Lead,
  PrintPlane,
  liveTel,
  pinLocal,
  pinVoltage,
  useLabelTexture,
  type PartProps,
  type V3,
} from './primitives.tsx';

const COPPER = '#c0702a';
const HALF_PI = Math.PI / 2;

/** Bent through-hole leads: pin → up to body height → horizontally into the body end (rounded elbows). */
function BentLeads({ len, h, bodyHalf, r = 0.045 }: { len: number; h: number; bodyHalf: number; r?: number }) {
  return (
    <>
      {[-1, 1].map((s) => (
        <BentLead
          key={s}
          r={r}
          round={0.24}
          points={[
            [(s * len) / 2, -0.02, 0],
            [(s * len) / 2, h, 0],
            [s * bodyHalf, h, 0],
          ]}
        />
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Cached procedural textures used by the passives
// ---------------------------------------------------------------------------------------------

const texCache = new Map<string, THREE.CanvasTexture>();
function cachedTex(key: string, w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  let t = texCache.get(key);
  if (!t) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d')!;
    draw(g);
    t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    texCache.set(key, t);
  }
  return t;
}

function sleeveTexture(label: string, base: string): THREE.CanvasTexture {
  return cachedTex(`sleeve:${label}:${base}`, 768, 256, (g) => {
    const W = 768;
    const H = 256;
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, base);
    grad.addColorStop(1, base);
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    // polarity stripe centred at u = 0.75 (the -X side of the axial frame)
    const sx = W * 0.75;
    g.fillStyle = '#dfe5ec';
    g.fillRect(sx - W * 0.085, 0, W * 0.17, H);
    g.fillStyle = '#1b2433';
    for (let i = 0; i < 4; i++) g.fillRect(sx - 22, 30 + i * 58, 44, 11);
    // value text facing +Z (u = 0, drawn twice so it wraps the seam)
    g.fillStyle = '#f1f5f9';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const cx of [0, W]) {
      g.font = 'bold 56px Arial, Helvetica, sans-serif';
      g.fillText(label, cx, 96);
      g.font = 'bold 34px Arial, Helvetica, sans-serif';
      g.fillText('25V  105°C', cx, 160);
    }
    g.font = 'bold 40px Arial, Helvetica, sans-serif';
    g.fillText('ELECLYRA', W * 0.5, 128);
  });
}

function ventTexture(): THREE.CanvasTexture {
  return cachedTex('vent', 128, 128, (g) => {
    g.clearRect(0, 0, 128, 128);
    g.strokeStyle = 'rgba(50,55,62,0.9)';
    g.lineWidth = 3;
    g.lineCap = 'round';
    g.beginPath();
    g.arc(64, 64, 58, 0, Math.PI * 2);
    g.stroke();
    g.lineWidth = 2.5;
    g.beginPath();
    // the scored "K" vent
    g.moveTo(40, 36);
    g.lineTo(88, 92);
    g.moveTo(88, 36);
    g.lineTo(40, 92);
    g.stroke();
  });
}

function solarTexture(): THREE.CanvasTexture {
  return cachedTex('solar', 512, 512, (g) => {
    g.fillStyle = '#c9ced6';
    g.fillRect(0, 0, 512, 512);
    const n = 6;
    const cell = 512 / n;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const x = c * cell + 7;
        const y = r * cell + 7;
        const s = cell - 14;
        const grad = g.createLinearGradient(x, y, x + s, y + s);
        grad.addColorStop(0, '#142a6b');
        grad.addColorStop(1, '#0a1a45');
        g.fillStyle = grad;
        g.beginPath();
        g.moveTo(x + 9, y);
        g.lineTo(x + s - 9, y);
        g.lineTo(x + s, y + 9);
        g.lineTo(x + s, y + s - 9);
        g.lineTo(x + s - 9, y + s);
        g.lineTo(x + 9, y + s);
        g.lineTo(x, y + s - 9);
        g.lineTo(x, y + 9);
        g.closePath();
        g.fill();
        // fingers + busbars
        g.strokeStyle = 'rgba(190,200,225,0.35)';
        g.lineWidth = 1;
        for (let k = 1; k < 14; k++) {
          g.beginPath();
          g.moveTo(x + 4, y + (k * s) / 14);
          g.lineTo(x + s - 4, y + (k * s) / 14);
          g.stroke();
        }
        g.strokeStyle = 'rgba(215,222,238,0.85)';
        g.lineWidth = 3;
        for (const f of [0.33, 0.66]) {
          g.beginPath();
          g.moveTo(x + s * f, y);
          g.lineTo(x + s * f, y + s);
          g.stroke();
        }
      }
    }
  });
}

function legendTexture(): THREE.CanvasTexture {
  return cachedTex('keypad-legend', 280, 340, (g) => {
    g.clearRect(0, 0, 280, 340);
    g.fillStyle = '#0f172a';
    g.font = 'bold 40px Arial, Helvetica, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const keys = ['1', '2', '3', 'A', '4', '5', '6', 'B', '7', '8', '9', 'C', '*', '0', '#', 'D'];
    keys.forEach((k, i) => g.fillText(k, (i % 4) * 70 + 35, Math.floor(i / 4) * 85 + 44));
  });
}

function ldrTexture(): THREE.CanvasTexture {
  return cachedTex('ldr', 128, 128, (g) => {
    g.fillStyle = '#c7a65c';
    g.fillRect(0, 0, 128, 128);
    g.strokeStyle = '#6b3410';
    g.lineWidth = 7;
    g.lineJoin = 'round';
    g.beginPath();
    for (let i = 0; i < 6; i++) {
      const y = 20 + i * 18;
      g.moveTo(i % 2 ? 108 : 20, y);
      g.lineTo(i % 2 ? 20 : 108, y);
      if (i < 5) g.lineTo(i % 2 ? 20 : 108, y + 18);
    }
    g.stroke();
    g.strokeStyle = '#c8cdd3';
    g.lineWidth = 3;
    g.beginPath();
    g.arc(64, 64, 60, 0, Math.PI * 2);
    g.stroke();
  });
}

/** 3-digit EIA capacitor marking (e.g. 100 nF -> "104"). */
function capCode(farads: number): string {
  const pf = farads * 1e12;
  if (!Number.isFinite(pf) || pf <= 0) return '000';
  if (pf < 10) return `${pf.toFixed(1)}p`.replace('.', 'R');
  let e = Math.floor(Math.log10(pf));
  let digits = Math.round(pf / Math.pow(10, e - 1));
  if (digits >= 100) {
    digits = Math.round(digits / 10);
    e += 1;
  }
  return `${digits}${Math.max(0, e - 1)}`;
}

/** Lens-shaped disc (ceramic caps, thermistors, varistors): axis along Y, bottom → top. */
const lensProfile = (r: number, t = 0.11): Array<[number, number]> => [
  [0, -t],
  [r * 0.55, -t],
  [r * 0.9, -t * 0.85],
  [r, -t * 0.4],
  [r, t * 0.4],
  [r * 0.9, t * 0.85],
  [r * 0.55, t],
  [0, t],
];

/** Wound-wire cylinder (axis Y) whose radius ripples to suggest individual turns. */
function windingProfile(r: number, h: number, turns: number): Array<[number, number]> {
  const pts: Array<[number, number]> = [[0, -h / 2]];
  pts.push([r * 0.9, -h / 2]);
  const n = turns * 6;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push([r + 0.018 * Math.sin(t * turns * Math.PI * 2), -h / 2 + 0.03 + t * (h - 0.06)]);
  }
  pts.push([r * 0.9, h / 2]);
  pts.push([0, h / 2]);
  return pts;
}

// ---------------------------------------------------------------------------------------------
// Passives
// ---------------------------------------------------------------------------------------------

const RES_PROFILE: Array<[number, number]> = [
  [0, -0.86],
  [0.12, -0.85],
  [0.23, -0.81],
  [0.3, -0.74],
  [0.33, -0.66],
  [0.3, -0.58],
  [0.265, -0.52],
  [0.26, -0.4],
  [0.26, 0.4],
  [0.265, 0.52],
  [0.3, 0.58],
  [0.33, 0.66],
  [0.3, 0.74],
  [0.23, 0.81],
  [0.12, 0.85],
  [0, 0.86],
];

export function ResistorPart({ comp, def }: PartProps) {
  const ohms = Number(comp.props.resistance ?? 220);
  const maxP = Math.max(1e-6, Number(comp.props.maxPower ?? 0.5));
  const bands = resistorBands(ohms);
  const matRef = useRef<THREE.MeshPhysicalMaterial>(null);
  useFrame(() => {
    const m = matRef.current;
    if (!m) return;
    const t = liveTel(comp.id);
    const f = t ? Math.min(1, t.powerWatts / maxP) : 0;
    m.emissive.setRGB(f * 0.9, f * 0.22, 0);
    m.emissiveIntensity = f;
    m.color.set(t?.burnedOut ? '#1c1917' : '#d9c08f');
  });
  return (
    <AxialFrame def={def}>
      {(len) => (
        <>
          <BentLeads len={len} h={0.42} bodyHalf={0.8} />
          <mesh position={[0, 0.42, 0]} rotation={[0, 0, HALF_PI]} geometry={latheGeo(RES_PROFILE, 28)} castShadow receiveShadow>
            <meshPhysicalMaterial ref={matRef} color="#d9c08f" roughness={0.5} clearcoat={0.35} clearcoatRoughness={0.3} />
          </mesh>
          {[-0.42, -0.22, -0.02, 0.4].map((x, i) => (
            <Cyl key={i} r={0.268} h={i === 3 ? 0.07 : 0.1} position={[x, 0.42, 0]} rotation={[0, 0, HALF_PI]} color={bands[i]!} rough={0.45} seg={20} cast={false} />
          ))}
        </>
      )}
    </AxialFrame>
  );
}

const CAN_TOP: Array<[number, number]> = [
  [0, 0],
  [0.6, 0],
  [0.645, 0.03],
  [0.645, 0.075],
  [0.6, 0.115],
  [0.52, 0.11],
  [0.5, 0.095],
  [0, 0.095],
];

const sleeveMats = new Map<string, THREE.MeshPhysicalMaterial>();
function sleeveMat(label: string, base: string): THREE.MeshPhysicalMaterial {
  const key = `${label}|${base}`;
  let m = sleeveMats.get(key);
  if (!m) {
    m = new THREE.MeshPhysicalMaterial({ map: sleeveTexture(label, base), roughness: 0.42, metalness: 0.05, clearcoat: 0.45, clearcoatRoughness: 0.2 });
    sleeveMats.set(key, m);
  }
  return m;
}

export function CapacitorPart({ comp, def }: PartProps) {
  const cap = Number(comp.props.capacitance ?? 1e-5);
  const label = formatEngineering(cap, 'F');
  const electrolytic = cap >= 4.7e-7;
  const film = !electrolytic && cap >= 4.7e-8;
  const codeTex = useLabelTexture([capCode(cap)], { fg: '#1b1f27', bg: null }, [256, 128]);
  const filmTex = useLabelTexture([label], { fg: '#1b1f27', bg: null }, [256, 96]);
  const sleeveBase = cap >= 1e-3 ? '#0d3a73' : cap >= 1e-4 ? '#8a1f1f' : '#143e8c';
  return (
    <AxialFrame def={def}>
      {(len) =>
        electrolytic ? (
          <>
            {[-1, 1].map((s) => (
              <Lead key={s} a={[(s * len) / 2, 0, 0]} b={[s * 0.3, 0.1, 0]} />
            ))}
            <Cyl r={0.6} h={0.08} position={[0, 0.07, 0]} color="#16161a" rough={0.7} seg={28} />
            <mesh position={[0, 0.75, 0]} material={sleeveMat(label, sleeveBase)} castShadow receiveShadow>
              <cylinderGeometry args={[0.625, 0.625, 1.3, 36, 1, true]} />
            </mesh>
            <Lathe profile={CAN_TOP} position={[0, 1.4, 0]} color="#c9ced6" rough={0.38} metal={1} seg={36} />
            <PrintPlane tex={ventTexture()} w={0.92} h={0.92} position={[0, 1.4 + 0.097, 0]} rough={0.4} />
          </>
        ) : film ? (
          <>
            {[-1, 1].map((s) => (
              <BentLead
                key={s}
                round={0.2}
                points={[
                  [(s * len) / 2, -0.02, 0],
                  [(s * len) / 2, 0.22, 0],
                  [s * 0.55, 0.5, 0],
                ]}
              />
            ))}
            <Box size={[1.6, 1.1, 0.6]} position={[0, 0.95, 0]} color="#d49a14" rough={0.35} radius={0.12} coat={0.5} />
            <PrintPlane tex={filmTex} w={1.3} h={0.45} position={[0, 0.95, 0.307]} rotation={[0, 0, 0]} />
          </>
        ) : (
          <>
            {[-1, 1].map((s) => (
              <BentLead
                key={s}
                round={0.25}
                points={[
                  [(s * len) / 2, -0.02, 0],
                  [(s * len) / 2, 0.18, 0],
                  [s * 0.14, 0.5, 0],
                ]}
              />
            ))}
            <Lathe profile={lensProfile(0.52, 0.12)} position={[0, 0.98, 0]} rotation={[HALF_PI, 0, 0]} color="#d98a16" rough={0.3} coat={0.6} />
            <PrintPlane tex={codeTex} w={0.55} h={0.27} position={[0, 1.0, 0.125]} rotation={[0, 0, 0]} />
          </>
        )
      }
    </AxialFrame>
  );
}

let coilCache: THREE.TubeGeometry | null = null;
function coilGeometry(): THREE.TubeGeometry {
  if (!coilCache) {
    const pts: THREE.Vector3[] = [];
    const turns = 8;
    const R = 0.46;
    const span = 1.9;
    for (let i = 0; i <= turns * 14; i++) {
      const t = i / (turns * 14);
      const a = t * turns * Math.PI * 2;
      pts.push(new THREE.Vector3(-span / 2 + t * span, 0.62 + Math.sin(a) * R, Math.cos(a) * R));
    }
    coilCache = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 220, 0.07, 8, false);
  }
  return coilCache;
}

export function InductorPart({ def }: PartProps) {
  return (
    <AxialFrame def={def}>
      {(len) => (
        <>
          <Lead a={[-len / 2, -0.02, 0]} b={[-len / 2, 0.62, 0]} />
          <Lead a={[len / 2, -0.02, 0]} b={[len / 2, 0.62, 0]} />
          <Lead a={[-len / 2, 0.62, 0]} b={[-0.95, 0.62, 0.46]} color={COPPER} />
          <Lead a={[len / 2, 0.62, 0]} b={[0.95, 0.62, 0.46]} color={COPPER} />
          <Cyl r={0.33} h={1.9} position={[0, 0.62, 0]} rotation={[0, 0, HALF_PI]} color="#2b2a2f" rough={0.7} />
          {[-1, 1].map((s) => (
            <Cyl key={s} r={0.58} h={0.07} position={[s * 1.0, 0.62, 0]} rotation={[0, 0, HALF_PI]} color="#1d1c21" rough={0.5} coat={0.2} />
          ))}
          <mesh geometry={coilGeometry()} castShadow>
            <meshPhysicalMaterial color="#c4601f" metalness={1} roughness={0.28} clearcoat={0.6} clearcoatRoughness={0.1} />
          </mesh>
        </>
      )}
    </AxialFrame>
  );
}

export function PotentiometerPart({ comp, def }: PartProps) {
  const wiper = Math.max(0, Math.min(1, Number(comp.props.wiper ?? 0.5)));
  const ang = -2.35 + wiper * 4.7; // ~270° sweep
  return (
    <group>
      {def.pins.map((p) => (
        <Lead key={p.id} a={[U(p.dx), -0.02, U(p.dy)]} b={[U(p.dx) * 0.55, 0.3, U(p.dy) * 0.55]} />
      ))}
      {/* blue trimmer housing with a brass rotor and slotted screw head */}
      <Box size={[2.3, 0.9, 2.3]} position={[0, 0.5, 0]} color="#1c52c9" rough={0.35} radius={0.16} coat={0.5} />
      <Cyl r={0.82} h={0.06} position={[0, 0.98, 0]} color="#0f2f7d" rough={0.4} seg={32} />
      <Cyl r={0.62} h={0.18} position={[0, 1.04, 0]} color="#c9a227" metal={1} rough={0.28} seg={32} />
      <group position={[0, 1.15, 0]} rotation={[0, -ang, 0]}>
        <Box size={[1.0, 0.07, 0.15]} color="#1a1c20" rough={0.5} radius={0.02} />
        <Box size={[0.12, 0.075, 0.5]} color="#e8e8e8" position={[0.4, 0, 0]} rough={0.5} radius={0.02} />
      </group>
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Diodes / LEDs
// ---------------------------------------------------------------------------------------------

const DIODE_PALETTE: Record<string, { body: string; band: string; glass?: boolean }> = {
  diode: { body: '#15161a', band: '#d7dbe2' },
  zener: { body: '#e08a12', band: '#14161a', glass: true },
  tvs_diode: { body: '#1c2735', band: '#38bdf8' },
  tunnel_diode: { body: '#c08a1c', band: '#14161a', glass: true },
  varactor: { body: '#6d28d9', band: '#e5e7eb' },
  diac: { body: '#3a414d', band: '#fbbf24' },
};

const DIODE_PROFILE: Array<[number, number]> = [
  [0, -0.64],
  [0.12, -0.63],
  [0.2, -0.59],
  [0.24, -0.52],
  [0.25, -0.4],
  [0.25, 0.4],
  [0.24, 0.52],
  [0.2, 0.59],
  [0.12, 0.63],
  [0, 0.64],
];

export function DiodePart({ comp, def }: PartProps) {
  const pal = DIODE_PALETTE[comp.type] ?? DIODE_PALETTE.diode!;
  const cathodeId = /^(k|c|cath|cathode)$/i;
  const bandAtEnd = !(def.pins[0] && cathodeId.test(def.pins[0].id) && !(def.pins[1] && cathodeId.test(def.pins[1].id)));
  const bx = bandAtEnd ? 0.42 : -0.42;
  return (
    <AxialFrame def={def}>
      {(len) => (
        <>
          <BentLeads len={len} h={0.36} bodyHalf={0.6} />
          {pal.glass ? (
            <>
              <Cyl r={0.12} h={0.9} position={[0, 0.36, 0]} rotation={[0, 0, HALF_PI]} color="#2a2118" rough={0.5} seg={12} cast={false} />
              <Cyl r={0.04} h={1.1} position={[0, 0.36, 0]} rotation={[0, 0, HALF_PI]} color="#e5e7eb" metal={1} rough={0.3} seg={8} cast={false} />
              <Lathe profile={DIODE_PROFILE} position={[0, 0.36, 0]} rotation={[0, 0, HALF_PI]} material={glassMat(pal.body, 0.5)} />
            </>
          ) : (
            <Lathe profile={DIODE_PROFILE} position={[0, 0.36, 0]} rotation={[0, 0, HALF_PI]} color={pal.body} rough={0.32} metal={0.05} coat={0.45} />
          )}
          <Cyl r={0.256} h={0.17} position={[bx, 0.36, 0]} rotation={[0, 0, HALF_PI]} color={pal.band} rough={0.38} seg={20} cast={false} />
        </>
      )}
    </AxialFrame>
  );
}

/** 5 mm LED epoxy lens: flange, straight wall, domed top (axis Y, bottom → top). */
const LED_PROFILE: Array<[number, number]> = (() => {
  const pts: Array<[number, number]> = [
    [0.2, 0],
    [0.43, 0],
    [0.43, 0.06],
    [0.37, 0.09],
    [0.36, 0.55],
  ];
  const n = 9;
  for (let k = 1; k <= n; k++) {
    const a = (k / n) * HALF_PI;
    pts.push([0.36 * Math.cos(a), 0.55 + 0.4 * Math.sin(a)]);
  }
  return pts;
})();

export function LedPart({ comp, def, passive = false }: PartProps & { passive?: boolean }) {
  const color = passive ? '#93c5fd' : ledColor(comp.props.color);
  const bodyRef = useRef<THREE.MeshPhysicalMaterial>(null);
  const coreRef = useRef<THREE.MeshStandardMaterial>(null);
  const haloRef = useRef<THREE.Sprite>(null);
  const poolRef = useRef<THREE.Mesh>(null);
  useFrame(() => {
    const t = liveTel(comp.id);
    const b = passive ? 0 : Math.max(0, Math.min(1, t?.brightness ?? 0));
    const dead = Boolean(t?.burnedOut);
    const m = bodyRef.current;
    if (m) {
      m.emissive.set(dead ? '#000000' : color);
      m.emissiveIntensity = dead ? 0 : 0.04 + b * 1.7;
      m.opacity = dead ? 0.95 : 0.62 + b * 0.3;
      m.color.set(dead ? '#18181b' : color);
    }
    const c = coreRef.current;
    if (c) {
      c.emissive.set(dead ? '#000000' : color);
      c.emissiveIntensity = dead ? 0 : 0.1 + b * 5;
    }
    const h = haloRef.current;
    if (h) {
      const s = 1.2 + b * 3.4;
      h.scale.set(s, s, 1);
      (h.material as THREE.SpriteMaterial).opacity = b * 0.75;
      h.visible = b > 0.02;
    }
    const p = poolRef.current;
    if (p) {
      const s = 3 + b * 4;
      p.scale.set(s, s, 1);
      (p.material as THREE.MeshBasicMaterial).opacity = b * 0.6;
      p.visible = b > 0.02;
    }
  });
  return (
    <AxialFrame def={def}>
      {(len) => (
        <>
          {[-1, 1].map((s) => (
            <BentLead
              key={s}
              round={0.3}
              points={[
                [(s * len) / 2, -0.02, 0],
                [(s * len) / 2, 0.3, 0],
                [s * 0.16, 0.55, 0],
                [s * 0.16, s < 0 ? 1.05 : 0.95, 0],
              ]}
            />
          ))}
          <BoardGlow color={color} meshRef={poolRef} />
          {/* inner die cup + glowing junction, visible through the clear epoxy */}
          <Cyl r={0.1} h={0.24} position={[-0.0, 0.92, 0]} rTop={0.17} color="#cfd4da" metal={1} rough={0.25} seg={12} cast={false} />
          <mesh position={[0, 1.07, 0]}>
            <sphereGeometry args={[0.075, 12, 8]} />
            <meshStandardMaterial ref={coreRef} color="#1a1a1a" emissive={color} emissiveIntensity={0.1} />
          </mesh>
          <mesh position={[0, 0.7, 0]} castShadow receiveShadow geometry={latheGeo(LED_PROFILE, 28)}>
            <meshPhysicalMaterial
              ref={bodyRef}
              color={color}
              transparent
              opacity={0.65}
              roughness={0.12}
              clearcoat={1}
              clearcoatRoughness={0.05}
              emissive={color}
              emissiveIntensity={0.05}
            />
          </mesh>
          <GlowSprite color={color} position={[0, 1.15, 0]} spriteRef={haloRef} />
        </>
      )}
    </AxialFrame>
  );
}

// ---------------------------------------------------------------------------------------------
// Protection
// ---------------------------------------------------------------------------------------------

export function FusePart({ comp, def }: PartProps) {
  const glassRef = useRef<THREE.MeshPhysicalMaterial>(null);
  const filRef = useRef<THREE.Mesh>(null);
  useFrame(() => {
    const t = liveTel(comp.id);
    const blown = Boolean(t?.burnedOut);
    if (filRef.current) filRef.current.visible = !blown;
    glassRef.current?.color.set(blown ? '#44403c' : '#e0f2fe');
  });
  return (
    <AxialFrame def={def}>
      {(len) => (
        <>
          <BentLeads len={len} h={0.4} bodyHalf={0.95} />
          <mesh position={[0, 0.4, 0]} rotation={[0, 0, HALF_PI]} geometry={cylGeo(0.3, 0.3, 1.5, 24)}>
            <meshPhysicalMaterial ref={glassRef} color="#e0f2fe" transparent opacity={0.4} roughness={0.05} clearcoat={1} clearcoatRoughness={0.03} />
          </mesh>
          {[-1, 1].map((s) => (
            <Cyl key={s} r={0.32} h={0.32} position={[s * 0.8, 0.4, 0]} rotation={[0, 0, HALF_PI]} color="#c8a24a" metal={1} rough={0.28} seg={24} />
          ))}
          <mesh ref={filRef} position={[0, 0.4, 0]} rotation={[0, 0, HALF_PI]} geometry={cylGeo(0.025, 0.025, 1.3, 6)} material={solderMat()} />
        </>
      )}
    </AxialFrame>
  );
}

export function PtcPart({ comp, def }: PartProps) {
  const ref = useRef<THREE.MeshPhysicalMaterial>(null);
  useFrame(() => {
    const t = liveTel(comp.id);
    const hot = t?.overloaded ? 1 : 0;
    if (ref.current) {
      ref.current.emissive.setRGB(hot * 0.9, hot * 0.3, 0);
      ref.current.emissiveIntensity = hot;
    }
  });
  const tex = useLabelTexture(['PTC'], { fg: '#3b2a05', bg: null }, [128, 64]);
  return (
    <AxialFrame def={def}>
      {(len) => (
        <>
          {[-1, 1].map((s) => (
            <BentLead
              key={s}
              round={0.25}
              points={[
                [(s * len) / 2, -0.02, 0],
                [(s * len) / 2, 0.25, 0],
                [s * 0.3, 0.7, 0],
              ]}
            />
          ))}
          <mesh position={[0, 1.2, 0]} rotation={[HALF_PI, 0, 0]} geometry={latheGeo(lensProfile(0.68, 0.11), 32)} castShadow>
            <meshPhysicalMaterial ref={ref} color="#f2c522" roughness={0.32} clearcoat={0.6} clearcoatRoughness={0.12} />
          </mesh>
          <PrintPlane tex={tex} w={0.7} h={0.35} position={[0, 1.2, 0.115]} rotation={[0, 0, 0]} />
        </>
      )}
    </AxialFrame>
  );
}

export function BreakerPart({ comp, def }: PartProps) {
  const tripped = Boolean(comp.props.tripped);
  return (
    <AxialFrame def={def}>
      {(len) => (
        <>
          <BentLeads len={len} h={0.4} bodyHalf={1.0} />
          <Box size={[2.0, 0.8, 1.1]} position={[0, 0.4, 0]} color="#16181d" rough={0.4} radius={0.1} coat={0.2} />
          <Box size={[1.5, 0.05, 0.7]} position={[0, 0.82, 0]} color="#2a2d34" rough={0.5} />
          <group position={[0, 0.8, 0]} rotation={[0, 0, tripped ? 0.45 : -0.45]}>
            <Box size={[0.2, 0.7, 0.35]} position={[0, 0.35, 0]} color={tripped ? '#ef4444' : '#22c55e'} rough={0.35} radius={0.06} coat={0.4} />
          </group>
        </>
      )}
    </AxialFrame>
  );
}

export function DiscPart({ comp, def }: PartProps) {
  const style =
    comp.type === 'varistor'
      ? { color: '#2c5fd6', r: 0.78, label: '14D471' }
      : comp.type === 'thermistor'
        ? { color: '#c24a14', r: 0.55, label: 'NTC' }
        : { color: '#d3b370', r: 0.72, label: '' };
  const ldr = comp.type === 'ldr';
  const tex = useLabelTexture([style.label || ' '], { fg: '#f1f5f9', bg: null }, [256, 64]);
  return (
    <AxialFrame def={def}>
      {(len) => (
        <>
          {[-1, 1].map((s) => (
            <BentLead
              key={s}
              round={0.25}
              points={[
                [(s * len) / 2, -0.02, 0],
                [(s * len) / 2, 0.2, 0],
                [s * 0.3, 0.55, 0],
              ]}
            />
          ))}
          <Lathe
            profile={lensProfile(style.r, 0.1)}
            position={[0, 0.55 + style.r, 0]}
            rotation={[HALF_PI, 0, 0]}
            color={style.color}
            rough={ldr ? 0.5 : 0.28}
            coat={ldr ? 0.1 : 0.55}
            seg={32}
          />
          {ldr ? (
            <PrintPlane tex={ldrTexture()} w={style.r * 1.75} h={style.r * 1.75} position={[0, 0.55 + style.r, 0.103]} rotation={[0, 0, 0]} rough={0.35} />
          ) : (
            <PrintPlane tex={tex} w={style.r * 1.2} h={style.r * 0.3} position={[0, 0.55 + style.r, 0.103]} rotation={[0, 0, 0]} />
          )}
        </>
      )}
    </AxialFrame>
  );
}

// ---------------------------------------------------------------------------------------------
// Switches
// ---------------------------------------------------------------------------------------------

/** Brass binding screw: round post with a slotted head. */
function ScrewPost({ position, r = 0.2 }: { position: V3; r?: number }) {
  return (
    <group position={position}>
      <Cyl r={r} h={0.28} position={[0, 0.14, 0]} color="#c9a227" metal={1} rough={0.25} seg={18} />
      <Cyl r={r * 0.82} h={0.06} position={[0, 0.3, 0]} color="#d8b43a" metal={1} rough={0.22} seg={18} />
      <Box size={[r * 1.4, 0.04, 0.05]} position={[0, 0.34, 0]} color="#2a2316" metal={0.4} radius={0.01} />
    </group>
  );
}

export function SwitchPart({ comp, def }: PartProps) {
  const closed = comp.type === 'switch_spst' ? Boolean(comp.props.closed ?? true) : Boolean(comp.props.state);
  return (
    <AxialFrame def={def}>
      {(len) => (
        <>
          <Lead a={[-len / 2, -0.02, 0]} b={[-1.2, 0.5, 0]} />
          <Lead a={[len / 2, -0.02, 0]} b={[1.2, 0.5, 0]} />
          {/* porcelain-style knife-switch base */}
          <Box size={[2.8, 0.4, 1.2]} position={[0, 0.2, 0]} color="#e6e0cf" rough={0.28} radius={0.1} coat={0.6} />
          <Box size={[2.4, 0.05, 0.8]} position={[0, 0.41, 0]} color="#d4cdb8" rough={0.3} radius={0.02} />
          <ScrewPost position={[-1.2, 0.4, 0]} />
          <ScrewPost position={[1.2, 0.4, 0]} />
          <group position={[-1.2, 0.74, 0]} rotation={[0, 0, closed ? 0 : 0.7]}>
            <Box size={[2.4, 0.1, 0.3]} position={[1.2, 0, 0]} color="#d78a45" metal={1} rough={0.22} radius={0.03} />
            <Cyl r={0.17} h={0.55} position={[2.1, 0.3, 0]} color={closed ? '#16a34a' : '#dc2626'} rough={0.3} coat={0.5} seg={16} />
          </group>
        </>
      )}
    </AxialFrame>
  );
}

export function PushbuttonPart({ comp, def }: PartProps) {
  const pressed = Boolean(comp.props.pressed);
  return (
    <AxialFrame def={def}>
      {(len) => (
        <>
          {[-1, 1].map((s) => (
            <BentLead
              key={s}
              round={0.2}
              points={[
                [(s * len) / 2, -0.02, 0],
                [(s * len) / 2, 0.22, 0],
                [s * 0.75, 0.3, 0],
              ]}
            />
          ))}
          <Box size={[1.7, 0.5, 1.7]} position={[0, 0.3, 0]} color="#1d1d21" rough={0.45} radius={0.1} bump />
          <Box size={[1.62, 0.07, 1.62]} position={[0, 0.575, 0]} color="#c0c6cf" metal={1} rough={0.3} radius={0.03} />
          <Cyl r={0.56} h={0.38} position={[0, pressed ? 0.63 : 0.82, 0]} color={pressed ? '#16a34a' : '#e11d2a'} rough={0.28} coat={0.7} seg={28} />
        </>
      )}
    </AxialFrame>
  );
}

export function RotaryPart({ comp, def }: PartProps) {
  const pos = Math.round(Number(comp.props.position ?? 0)) % 4;
  return (
    <group>
      {def.pins.map((p) => (
        <Lead key={p.id} a={[U(p.dx), -0.02, U(p.dy)]} b={[U(p.dx) * 0.7, 0.3, U(p.dy) * 0.7]} />
      ))}
      <Cyl r={1.4} h={0.5} position={[0, 0.35, 0]} color="#3a4658" rough={0.4} metal={0.7} seg={36} coat={0.2} />
      <Cyl r={1.25} h={0.06} position={[0, 0.62, 0]} color="#d9dde4" rough={0.35} metal={0.9} seg={36} />
      <Cyl r={0.82} h={0.7} position={[0, 0.98, 0]} color="#0e1218" rough={0.28} seg={36} coat={0.6} />
      <Cyl r={0.62} h={0.06} position={[0, 1.36, 0]} color="#1d2430" rough={0.3} seg={36} coat={0.5} />
      <group position={[0, 1.4, 0]} rotation={[0, -pos * HALF_PI + Math.PI / 4, 0]}>
        <Box size={[0.12, 0.05, 0.7]} position={[0, 0, -0.25]} color="#fbbf24" rough={0.4} radius={0.02} />
      </group>
    </group>
  );
}

export function DipSwitchPart({ comp, def }: PartProps) {
  const { hx, hz } = bodyExtents(def);
  const states = [0, 1, 2, 3].map((i) => Boolean(comp.props[`sw${i}`]));
  const tex = useLabelTexture(['ON'], { fg: '#f8fafc', bg: null }, [128, 64]);
  return (
    <group>
      {def.pins.map((p) => (
        <Lead key={p.id} a={[U(p.dx), -0.02, U(p.dy)]} b={[U(p.dx) * 0.88, 0.35, U(p.dy)]} />
      ))}
      <Box size={[hx * 2, 0.7, hz * 2]} position={[0, 0.45, 0]} color="#c4262d" rough={0.35} radius={0.08} coat={0.45} />
      <PrintPlane tex={tex} w={0.9} h={0.45} position={[-hx * 0.6, 0.805, -hz * 0.88]} rotation={[-HALF_PI, 0, 0]} />
      {states.map((on, i) => (
        <group key={i} position={[0, 0.82, -1.5 + i * 1.0]}>
          <Box size={[1.1, 0.06, 0.55]} color="#0f172a" rough={0.5} radius={0.02} />
          <Box size={[0.45, 0.12, 0.4]} position={[on ? 0.3 : -0.3, 0.06, 0]} color={on ? '#fbbf24' : '#f1f3f6'} rough={0.35} radius={0.04} coat={0.4} />
        </group>
      ))}
    </group>
  );
}

export function KeypadPart({ comp, def }: PartProps) {
  const pressed = Number(comp.props.pressedKey ?? -1);
  const { hx, hz } = bodyExtents(def);
  return (
    <group>
      {def.pins.map((p) => (
        <Lead key={p.id} a={[U(p.dx), -0.02, U(p.dy)]} b={[U(p.dx) * 0.9, 0.3, U(p.dy)]} />
      ))}
      <Box size={[hx * 2, 0.3, hz * 2]} position={[0, 0.3, 0]} color="#1a2230" rough={0.5} radius={0.1} coat={0.2} />
      {Array.from({ length: 16 }, (_, k) => {
        const r = Math.floor(k / 4);
        const c = k % 4;
        const down = k === pressed;
        return (
          <Box
            key={k}
            size={[0.52, 0.25, 0.56]}
            position={[(c - 1.5) * 0.7, down ? 0.5 : 0.62, (r - 1.5) * 0.85]}
            color={down ? '#22c55e' : '#e6e9ee'}
            rough={0.4}
            radius={0.07}
            coat={0.35}
          />
        );
      })}
      <PrintPlane tex={legendTexture()} w={2.8} h={3.4} position={[0, 0.752, 0]} rotation={[-HALF_PI, 0, 0]} />
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------------------------

export function GroundPart({ def }: PartProps) {
  const [p0] = def.pins;
  const pin: V3 = p0 ? [U(p0.dx), 0, U(p0.dy)] : [0, 0, -1];
  return (
    <group>
      <Lead a={pin} b={[pin[0], 0.35, pin[2]]} color={COPPER} />
      <Box size={[1.4, 0.1, 0.35]} position={[pin[0], 0.35, pin[2] + 0.5]} color="#c97a3a" metal={1} rough={0.22} radius={0.03} />
      <Box size={[0.9, 0.1, 0.35]} position={[pin[0], 0.35, pin[2] + 0.9]} color="#c97a3a" metal={1} rough={0.22} radius={0.03} />
      <Box size={[0.4, 0.1, 0.35]} position={[pin[0], 0.35, pin[2] + 1.3]} color="#c97a3a" metal={1} rough={0.22} radius={0.03} />
    </group>
  );
}

/** Chrome-ringed binding post (red / black). */
function BindingPost({ position, color }: { position: V3; color: string }) {
  return (
    <group position={position}>
      <Cyl r={0.3} h={0.22} position={[0, 0.11, 0]} color="#d5d9df" metal={1} rough={0.2} seg={24} />
      <Cyl r={0.24} h={0.46} position={[0, 0.42, 0]} color={color} rough={0.3} coat={0.5} seg={24} />
      <Cyl r={0.14} h={0.1} position={[0, 0.7, 0]} color="#e3b93e" metal={1} rough={0.2} seg={16} />
    </group>
  );
}

export function SourceBoxPart({ comp, def }: PartProps) {
  const isCurrent = comp.type === 'current_source';
  const v = Number(comp.props.voltage ?? comp.props.current ?? 0);
  const label = isCurrent ? formatEngineering(v, 'A') : formatEngineering(v, 'V');
  const p0 = pinLocal(def, 0);
  const p1 = pinLocal(def, 1);
  const mid: V3 = [(p0[0] + p1[0]) / 2, 0, (p0[2] + p1[2]) / 2];
  const ang = Math.atan2(p1[2] - p0[2], p1[0] - p0[0]);
  const len = Math.hypot(p1[0] - p0[0], p1[2] - p0[2]);
  const tex = useLabelTexture([isCurrent ? 'I-SRC' : 'DC', label], { fg: '#67e8f9' }, [256, 128]);
  return (
    <group>
      <group position={mid} rotation={[0, -ang, 0]}>
        <Box size={[len - 0.5, 1.1, 1.9]} position={[0, 0.55, 0]} color="#1b2230" rough={0.4} metal={0.3} radius={0.14} coat={0.25} />
        <Box size={[len - 0.9, 0.06, 1.5]} position={[0, 1.12, 0]} color="#0a0e15" rough={0.15} radius={0.03} coat={1} />
        <mesh position={[0, 1.16, 0]} rotation={[-HALF_PI, 0, HALF_PI]}>
          <planeGeometry args={[Math.max(1.4, len - 1.3), 1.3]} />
          <meshBasicMaterial map={tex} transparent toneMapped={false} />
        </mesh>
      </group>
      {[p0, p1].map((p, i) => (
        <BindingPost key={i} position={[p[0], 0, p[2]]} color={i === 0 ? '#dc2626' : '#15181d'} />
      ))}
    </group>
  );
}

export function BatteryPart({ comp, def }: PartProps) {
  const soc = Number(comp.props.socPct ?? 95);
  const p0 = pinLocal(def, 0);
  const p1 = pinLocal(def, 1);
  const mid: V3 = [(p0[0] + p1[0]) / 2, 0, (p0[2] + p1[2]) / 2];
  const ang = Math.atan2(p1[2] - p0[2], p1[0] - p0[0]);
  const len = Math.hypot(p1[0] - p0[0], p1[2] - p0[2]);
  const tex = useLabelTexture([`${Number(comp.props.voltage ?? 3.7).toFixed(1)}V`, `${Math.round(soc)}%`], { fg: '#fef3c7' }, [256, 128]);
  return (
    <group>
      <Lead a={p0} b={[p0[0], 0.9, p0[2]]} color="#dc2626" />
      <Lead a={p1} b={[p1[0], 0.9, p1[2]]} color="#111827" />
      <group position={mid} rotation={[0, -ang, 0]}>
        <Cyl r={0.8} h={len - 0.5} position={[0, 0.9, 0]} rotation={[0, 0, HALF_PI]} color="#0f8a3f" rough={0.28} metal={0.35} coat={0.8} seg={36} />
        <Cyl r={0.82} h={0.12} position={[-(len - 0.5) / 2 + 0.2, 0.9, 0]} rotation={[0, 0, HALF_PI]} color="#e8ebf0" rough={0.4} seg={36} />
        <Cyl r={0.82} h={0.1} position={[(len - 0.5) / 2 - 0.2, 0.9, 0]} rotation={[0, 0, HALF_PI]} color="#e8ebf0" rough={0.4} seg={36} />
        <Cyl r={0.34} h={0.22} position={[(len - 0.5) / 2 + 0.1, 0.9, 0]} rotation={[0, 0, HALF_PI]} color="#d5d9df" metal={1} rough={0.2} seg={24} />
        <Cyl r={0.7} h={0.06} position={[-(len - 0.5) / 2 - 0.02, 0.9, 0]} rotation={[0, 0, HALF_PI]} color="#cfd4da" metal={1} rough={0.28} seg={32} />
        <mesh position={[0, 0.9, 0.815]}>
          <planeGeometry args={[1.5, 0.75]} />
          <meshBasicMaterial map={tex} transparent toneMapped={false} />
        </mesh>
      </group>
    </group>
  );
}

export function FuncGenPart({ comp, def }: PartProps) {
  const p0 = pinLocal(def, 0);
  const p1 = pinLocal(def, 1);
  const f = Number(comp.props.frequency ?? 120);
  const tex = useLabelTexture(['AC GEN', `${String(comp.props.waveform ?? 'sine')} ${formatEngineering(f, 'Hz')}`], { fg: '#86efac' }, [256, 128]);
  return (
    <group>
      <Box size={[2.6, 1.0, 3.0]} position={[0, 0.5, 0]} color="#3a4658" rough={0.35} metal={0.35} radius={0.14} coat={0.25} />
      <Box size={[2.3, 0.04, 1.35]} position={[0, 1.02, -0.4]} color="#05070b" rough={0.12} radius={0.015} coat={1} />
      <mesh position={[0, 1.05, -0.4]} rotation={[-HALF_PI, 0, 0]}>
        <planeGeometry args={[2.1, 1.1]} />
        <meshBasicMaterial map={tex} transparent toneMapped={false} />
      </mesh>
      {[0.7, -0.7].map((x) => (
        <group key={x} position={[x, 1.0, 0.95]}>
          <Cyl r={0.26} h={0.16} position={[0, 0.08, 0]} color="#1a1d23" rough={0.4} seg={24} />
          <Cyl r={0.2} h={0.22} position={[0, 0.2, 0]} color="#e5e8ed" metal={1} rough={0.3} seg={24} />
          <Cyl r={0.04} h={0.04} position={[0, 0.32, 0]} color="#e3b93e" metal={1} rough={0.3} seg={8} />
        </group>
      ))}
      {[p0, p1].map((p, i) => (
        <group key={i}>
          <Lead a={p} b={[p[0], 0.5, p[2]]} color={i === 0 ? '#dc2626' : '#111827'} r={0.07} />
          <BindingPost position={[p[0], -0.1, p[2]]} color={i === 0 ? '#dc2626' : '#15181d'} />
        </group>
      ))}
    </group>
  );
}

export function SolarPart({ comp, def }: PartProps) {
  const irr = Math.max(0, Math.min(1.3, Number(comp.props.irradiance ?? 800) / 1000));
  const p0 = pinLocal(def, 0);
  const p1 = pinLocal(def, 1);
  return (
    <group>
      <Lead a={p0} b={[p0[0], 0.4, p0[2]]} color="#dc2626" />
      <Lead a={p1} b={[p1[0], 0.4, p1[2]]} color="#111827" />
      {/* anodised aluminium frame + back sheet */}
      <Box size={[3.4, 0.14, 3.4]} position={[0, 0.42, 0]} color="#bfc6d0" metal={1} rough={0.38} radius={0.05} />
      {[
        [0, -1.67, 3.4, 0.12],
        [0, 1.67, 3.4, 0.12],
        [-1.67, 0, 0.12, 3.2],
        [1.67, 0, 0.12, 3.2],
      ].map(([x, z, w, d], i) => (
        <Box key={i} size={[w!, 0.2, d!]} position={[x!, 0.55, z!]} color="#aeb5bf" metal={1} rough={0.35} radius={0.03} />
      ))}
      <mesh position={[0, 0.5, 0]} rotation={[-HALF_PI, 0, 0]}>
        <planeGeometry args={[3.1, 3.1]} />
        <meshPhysicalMaterial
          map={solarTexture()}
          emissive="#3b82f6"
          emissiveIntensity={irr * 0.28}
          roughness={0.22}
          metalness={0.3}
          clearcoat={1}
          clearcoatRoughness={0.05}
        />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Magnetics
// ---------------------------------------------------------------------------------------------

export function TransformerPart({ comp, def }: PartProps) {
  const { hx, hz } = bodyExtents(def);
  void comp;
  return (
    <group>
      {def.pins.map((p) => (
        <Lead key={p.id} a={[U(p.dx), -0.02, U(p.dy)]} b={[U(p.dx) * 0.8, 0.4, U(p.dy) * 0.8]} />
      ))}
      {/* laminated EI core: yokes + centre limb */}
      <Box size={[hx * 1.9, 0.2, hz * 1.5]} position={[0, 0.2, 0]} color="#7a828f" metal={0.9} rough={0.4} radius={0.03} />
      <Box size={[hx * 1.9, 0.2, hz * 1.5]} position={[0, 1.45, 0]} color="#7a828f" metal={0.9} rough={0.4} radius={0.03} />
      <Box size={[0.3, 1.1, hz * 1.4]} position={[0, 0.82, 0]} color="#5a616c" metal={0.9} rough={0.45} radius={0.02} />
      {[-1, 1].map((s) => (
        <group key={s} position={[s * hx * 0.5, 0.82, 0]}>
          <Lathe profile={windingProfile(0.64, 1.1, 14)} color={s < 0 ? '#b8501c' : '#a8691b'} metal={1} rough={0.32} coat={0.5} seg={24} />
          <Cyl r={0.66} h={0.06} position={[0, 0.0, 0]} color="#1f2024" rough={0.7} seg={24} cast={false} />
        </group>
      ))}
      <Box size={[hx * 1.9, 0.06, 0.4]} position={[0, 1.58, hz * 0.85]} color="#c0c5cc" metal={0.9} rough={0.35} radius={0.01} />
    </group>
  );
}

export function SolenoidPart({ comp, def }: PartProps) {
  const plungerRef = useRef<THREE.Group>(null);
  useFrame(() => {
    const t = liveTel(comp.id);
    const iSat = Math.max(1e-6, Number(comp.props.iSat ?? 2));
    const f = Math.min(1, Math.abs(t?.pinCurrents[0] ?? 0) / iSat);
    if (plungerRef.current) plungerRef.current.position.x = 0.5 + f * 0.9;
  });
  return (
    <AxialFrame def={def}>
      {(len) => (
        <>
          <Lead a={[-len / 2, -0.02, 0]} b={[-1.0, 0.6, 0]} />
          <Lead a={[len / 2, -0.02, 0]} b={[1.0, 0.6, 0]} />
          <Lathe profile={windingProfile(0.62, 2.0, 18)} position={[0, 0.7, 0]} rotation={[0, 0, HALF_PI]} color="#a86a14" metal={1} rough={0.3} coat={0.55} seg={28} />
          {[-1, 1].map((s) => (
            <Cyl key={s} r={0.7} h={0.08} position={[s * 1.0, 0.7, 0]} rotation={[0, 0, HALF_PI]} color="#2a2c31" rough={0.5} seg={28} />
          ))}
          <group ref={plungerRef} position={[0.5, 0.7, 0]}>
            <Cyl r={0.26} h={2.0} rotation={[0, 0, HALF_PI]} color="#aeb6c1" metal={1} rough={0.2} seg={20} />
          </group>
        </>
      )}
    </AxialFrame>
  );
}

export function BridgePart({ def }: PartProps) {
  const { hx, hz } = bodyExtents(def);
  const tex = useLabelTexture(['~  +  ~  -'], { fg: '#e5e7eb', bg: null }, [256, 64]);
  return (
    <group>
      {def.pins.map((p) => (
        <Lead key={p.id} a={[U(p.dx), -0.02, U(p.dy)]} b={[U(p.dx) * 0.8, 0.35, U(p.dy) * 0.8]} />
      ))}
      <Box size={[hx * 2, 0.9, hz * 2]} position={[0, 0.5, 0]} color="#14161b" rough={0.4} radius={0.12} coat={0.25} bump />
      <mesh position={[-hx * 0.7, 0.955, -hz * 0.7]} rotation={[-HALF_PI, 0, 0]}>
        <circleGeometry args={[0.12, 14]} />
        <meshStandardMaterial color="#0a0b0e" roughness={0.7} />
      </mesh>
      <mesh position={[0, 0.96, 0]} rotation={[-HALF_PI, 0, 0]} renderOrder={1}>
        <planeGeometry args={[hx * 1.5, 0.4]} />
        <meshStandardMaterial map={tex} transparent roughness={0.6} depthWrite={false} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------------------------
// Logic I/O
// ---------------------------------------------------------------------------------------------

export function LogicIoPart({ comp, def }: PartProps) {
  const lampRef = useRef<THREE.MeshStandardMaterial>(null);
  const vdd = Number(comp.props.vdd ?? 5);
  useFrame(() => {
    if (comp.type !== 'logic_probe' || !lampRef.current) return;
    const v = pinVoltage(comp.id, 'in');
    const on = v >= vdd * 0.5 ? 1 : 0;
    lampRef.current.emissive.set(on ? '#22c55e' : '#7f1d1d');
    lampRef.current.emissiveIntensity = on ? 2.2 : 0.4;
  });
  const p = pinLocal(def, 0);
  const side = p[0] >= 0 ? 1 : -1;
  const nominalHz = Number(comp.props.frequency ?? 2);
  const hzText = nominalHz >= 1e6 ? `${nominalHz / 1e6}MHz` : nominalHz >= 1e3 ? `${nominalHz / 1e3}kHz` : `${nominalHz}Hz`;
  const slow = Number(comp.props.slowdown ?? 1);
  const label =
    comp.type === 'clock' ? (slow > 1 ? `${hzText} /${slow}` : hzText) : comp.type === 'logic_in' ? 'BIT' : 'PROBE';
  const tex = useLabelTexture([label], { fg: '#e2e8f0' }, [256, 64]);
  const state = Boolean(comp.props.state);
  return (
    <group>
      <BentLead
        round={0.2}
        points={[
          [p[0], -0.02, p[2]],
          [p[0], 0.35, p[2]],
          [side * 0.9, 0.35, 0],
        ]}
      />
      <group position={[-side * 0.5, 0, 0]}>
        {comp.type === 'logic_probe' ? (
          <>
            <Cyl r={0.5} h={0.4} position={[0, 0.25, 0]} color="#15181d" rough={0.35} coat={0.5} />
            <Cyl r={0.52} h={0.06} position={[0, 0.06, 0]} color="#c8cdd4" metal={1} rough={0.3} />
            <mesh position={[0, 0.45, 0]} castShadow>
              <sphereGeometry args={[0.38, 24, 16, 0, Math.PI * 2, 0, HALF_PI]} />
              <meshPhysicalMaterial ref={lampRef} color="#7f1d1d" emissive="#7f1d1d" emissiveIntensity={0.4} roughness={0.15} clearcoat={1} />
            </mesh>
          </>
        ) : comp.type === 'clock' ? (
          <>
            {/* metal-can oscillator */}
            <Box size={[1.8, 0.5, 1.2]} position={[0, 0.3, 0]} color="#c5cbd3" metal={1} rough={0.28} radius={0.14} />
            <mesh position={[0, 0.557, 0]} rotation={[-HALF_PI, 0, 0]} renderOrder={1}>
              <planeGeometry args={[1.6, 0.4]} />
              <meshStandardMaterial map={tex} transparent roughness={0.6} depthWrite={false} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
            </mesh>
          </>
        ) : (
          <>
            <Box size={[1.5, 0.4, 1.0]} position={[0, 0.22, 0]} color="#1f2630" rough={0.4} radius={0.08} coat={0.3} />
            <Cyl r={0.2} h={0.12} position={[0, 0.46, 0]} color="#cfd4da" metal={1} rough={0.25} seg={20} />
            <group position={[0, 0.45, 0]} rotation={[0, 0, state ? -0.5 : 0.5]}>
              <Cyl r={0.1} h={0.7} position={[0, 0.3, 0]} color={state ? '#22c55e' : '#aeb6c1'} metal={state ? 0.1 : 1} rough={0.25} coat={0.4} seg={14} />
            </group>
          </>
        )}
      </group>
    </group>
  );
}
