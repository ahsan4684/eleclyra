import { rotateOffset } from './catalog.ts';
import { BUILTIN_DEVICE_DEFS } from './builtinDevices.ts';
import type { PlacedComponent, WireSegment } from './types.ts';

/**
 * Files saved before boards and chips got their full physical pinouts have wires ending where the old, shorter
 * symbols had their pins. This moves those wire ends to the same pin on the new symbol so nothing comes loose.
 * Table: `pinId,dx,dy` of the old symbols.
 */
const OLD: Record<string, string> = {
  esp32_devkit: '3v3,-80,-80 gnd,-80,-60 io34,-80,-40 io12,-80,-20 io13,-80,20 io14,-80,40 io25,-80,60 io26,-80,80 io2,80,-100 io4,80,-80 io5,80,-60 io18,80,-40 io19,80,-20 io21,80,20 io22,80,40 io23,80,60 tx0,80,80 rx0,80,100',
  esp32_s3: '3v3,-80,-40 gnd,-80,-20 io34,-80,0 io12,-80,20 io13,-80,40 io2,80,-60 io4,80,-40 io5,80,-20 io21,80,0 io22,80,20 tx0,80,40 rx0,80,60',
  esp32_c3: '3v3,-80,-40 gnd,-80,-20 io34,-80,20 io4,-80,40 io2,80,-60 io5,80,-40 io21,80,-20 io22,80,20 tx0,80,40 rx0,80,60',
  esp8266_nodemcu: '3v3,-80,-60 gnd,-80,-40 a0,-80,-20 d0,-80,0 d1,-80,20 d2,-80,40 d3,-80,60 d4,80,-60 d5,80,-40 d6,80,-20 d7,80,0 d8,80,20 tx,80,40 rx,80,60',
  arduino_nano: '5v,-80,-80 gnd,-80,-60 a0,-80,-40 a1,-80,-20 a2,-80,20 a3,-80,40 a4,-80,60 a5,-80,80 d0,80,-80 d1,80,-60 d2,80,-40 d3,80,-20 d5,80,20 d6,80,40 d9,80,60 d13,80,80',
  arduino_mega: '5v,-80,-80 gnd,-80,-60 a0,-80,-40 a1,-80,-20 a2,-80,20 a3,-80,40 a4,-80,60 a5,-80,80 d0,80,-80 d1,80,-60 d2,80,-40 d3,80,-20 d5,80,0 d9,80,20 d11,80,40 d12,80,60 d13,80,80',
  arduino_leonardo: '5v,-80,-60 gnd,-80,-40 a0,-80,-20 a1,-80,20 a4,-80,40 a5,-80,60 d0,80,-60 d1,80,-40 d3,80,-20 d2,80,20 d9,80,40 d13,80,60',
  attiny85: '5v,-80,-40 gnd,-80,-20 pb3,-80,20 pb4,-80,40 pb0,80,-20 pb1,80,0 pb2,80,20',
  stm32f103: '3v3,-80,-100 gnd,-80,-80 pa0,-80,-60 pa1,-80,-40 pa2,-80,-20 pa3,-80,20 pa4,-80,40 pa5,-80,60 pa6,-80,80 pa7,-80,100 pc13,80,-40 pa9,80,-20 pa10,80,0 pb6,80,20 pb7,80,40',
  stm32f401: '3v3,-80,-60 gnd,-80,-40 pa0,-80,-20 pa1,-80,20 pa4,-80,40 pa5,-80,60 pa9,80,-40 pa10,80,-20 pb6,80,20 pb7,80,40',
  stm32f411: '3v3,-80,-60 gnd,-80,-40 pa0,-80,-20 pa1,-80,20 pa5,-80,40 pa7,-80,60 pc13,80,-40 pa9,80,-20 pa10,80,0 pb6,80,20 pb7,80,40',
  pic16f877a: '5v,-80,-60 gnd,-80,-40 ra0,-80,-20 ra1,-80,0 rb0,-80,20 rb1,-80,40 rb2,-80,60 rb3,80,-40 rb4,80,-20 rc2,80,0 rc6,80,20 rc7,80,40',
  at89c51: '5v,-80,-60 gnd,-80,-40 p1_0,-80,-20 p1_1,-80,0 p1_2,-80,20 p1_3,-80,40 p1_4,-80,60 p1_5,80,-40 p2_0,80,-20 p2_1,80,0 p3_0,80,20 p3_1,80,40',
  msp430g2553: '3v3,-80,-60 gnd,-80,-40 p1_0,-80,-20 p1_1,-80,20 p1_2,-80,40 p1_3,-80,60 p1_6,80,-40 p1_7,80,-20 p2_0,80,20 p2_1,80,40',
  teensy40: '3v3,-80,-60 gnd,-80,-40 a0,-80,-20 a1,-80,0 a2,-80,20 d2,-80,40 d3,-80,60 d4,80,-40 d5,80,-20 d6,80,0 d9,80,20 d13,80,40',
  ic_74hc165: 'pl,-70,-80 cp,-70,-60 ce,-70,-40 ds,-70,-20 d0,-70,20 d1,-70,40 d2,-70,60 d3,-70,80 q7,70,-20 vcc,70,0 gnd,70,20',
  ic_74hc244: 'oe,-70,-40 a0,-70,-20 a1,-70,0 a2,-70,20 a3,-70,40 y0,70,-40 y1,70,-20 y2,70,20 y3,70,40',
  ic_74hc245: 'dir,-70,-60 oe,-70,-40 a0,-70,-20 a1,-70,20 a2,-70,40 a3,-70,60 b0,70,-40 b1,70,-20 b2,70,20 b3,70,40',
  ic_cd4017: 'clk,-70,-20 inh,-70,0 rst,-70,20 q0,70,-60 q1,70,-40 q2,70,-20 q3,70,0 q4,70,20 q5,70,40 co,70,60',
};

/** Old pin ids that name a different physical pin on the real board */
const RENAMED: Record<string, Record<string, string>> = {
  esp32_s3: { io34: 'io1', io21: 'io8', io22: 'io9', tx0: 'io43', rx0: 'io44' },
  esp32_c3: { io34: 'io0', io21: 'io8', io22: 'io9', tx0: 'io21', rx0: 'io20' },
};

export function migrateLegacyPinouts(
  components: PlacedComponent[],
  wires: WireSegment[],
): { components: PlacedComponent[]; wires: WireSegment[] } {
  const moves = new Map<string, { x: number; y: number }>();
  const upgraded = components.map((c) => {
    const deviceId = typeof c.props.deviceId === 'string' ? c.props.deviceId : '';
    if (c.props.pinoutRev === 2 || !Object.hasOwn(OLD, deviceId) || !Object.hasOwn(BUILTIN_DEVICE_DEFS, deviceId)) return c;
    const def = BUILTIN_DEVICE_DEFS[deviceId]!;
    for (const token of OLD[deviceId]!.split(' ')) {
      const [oldId, dx, dy] = token.split(',') as [string, string, string];
      const id = RENAMED[deviceId]?.[oldId] ?? oldId;
      const pin = def.pins.find((p) => p.id === id);
      if (!pin) continue;
      const from = rotateOffset(c.x, c.y, Number(dx), Number(dy), c.rotation);
      moves.set(`${from.x},${from.y}`, rotateOffset(c.x, c.y, pin.dx, pin.dy, c.rotation));
    }
    return { ...c, props: { ...c.props, pinoutRev: 2 } };
  });
  if (moves.size === 0) return { components: upgraded, wires };

  const movedWires = wires.map((w) => {
    const points = w.points.flatMap((p, i) => {
      const to = moves.get(`${p.x},${p.y}`);
      const isEnd = i === 0 || i === w.points.length - 1;
      if (!to || !isEnd) return [p];
      // keep the wire orthogonal with one elbow between the old route and the new pin position
      const neighbour = w.points[i === 0 ? 1 : i - 1];
      if (!neighbour || neighbour.x === to.x || neighbour.y === to.y) return [{ ...to }];
      const elbow = { x: neighbour.x, y: to.y };
      return i === 0 ? [{ ...to }, elbow] : [elbow, { ...to }];
    });
    return { ...w, points };
  });
  return { components: upgraded, wires: movedWires };
}
