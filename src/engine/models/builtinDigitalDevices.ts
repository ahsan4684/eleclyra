import { isProtocolDevice } from '../protocol/registry.ts';
import type { LogicValue, PlacedComponent } from '../types.ts';
import { isWave3Logic } from './wave3Digital.ts';

/**
 * Simple behavioral digital parts evaluated here. Bus-protocol parts (I2C / SPI / 1-Wire sensors, ADCs, DACs,
 * EEPROMs, RTCs …) live in `engine/protocol/` as real slave state machines and are dispatched before this.
 */
const DIGITAL_DEVICE_IDS = new Set([
  'hc_sr04',
  'rotary_enc',
  'drv8825',
  'a4988',
  'matrix_8x8',
  'ws2812b',
  'ic_74hc595',
  'ic_74hc165',
  'ic_74hc138',
  'ic_74hc244',
  'ic_74hc245',
  'ic_cd4017',
  'ic_cd4026',
]);

export function isBuiltinDigitalDevice(deviceId: string | undefined): boolean {
  return Boolean(deviceId && (DIGITAL_DEVICE_IDS.has(deviceId) || isProtocolDevice(deviceId) || isWave3Logic(deviceId)));
}

export interface BuiltinDigitalState {
  prevClk: LogicValue;
  prevClk2: LogicValue;
  prevScl: LogicValue;
  prevSda: LogicValue;
  shiftReg: number;
  latchReg: number;
  counterVal: number;
  trigUs: number;
  echoRemUs: number;
  armed: boolean;
  oneWireLowUs: number;
  oneWireRemUs: number;
  i2cBitCount: number;
  i2cActive: boolean;
}

function makeDefaultState(): BuiltinDigitalState {
  return {
    prevClk: '0',
    prevClk2: '0',
    prevScl: '1',
    prevSda: '1',
    shiftReg: 0,
    latchReg: 0,
    counterVal: 0,
    trigUs: 0,
    echoRemUs: 0,
    armed: false,
    oneWireLowUs: 0,
    oneWireRemUs: 0,
    i2cBitCount: 0,
    i2cActive: false,
  };
}

const SEVEN_SEG_TABLE: readonly [number, number, number, number, number, number, number][] = [
  [1, 1, 1, 1, 1, 1, 0], // 0
  [0, 1, 1, 0, 0, 0, 0], // 1
  [1, 1, 0, 1, 1, 0, 1], // 2
  [1, 1, 1, 1, 0, 0, 1], // 3
  [0, 1, 1, 0, 0, 1, 1], // 4
  [1, 0, 1, 1, 0, 1, 1], // 5
  [1, 0, 1, 1, 1, 1, 1], // 6
  [1, 1, 1, 0, 0, 0, 0], // 7
  [1, 1, 1, 1, 1, 1, 1], // 8
  [1, 1, 1, 1, 0, 1, 1], // 9
];

/**
 * Evaluates clocked, shift-register, decoder, counter, I2C, SPI, and 1-wire named modules
 * deterministically from pin logic levels and elapsed timestep.
 */
export function evaluateBuiltinDigitalDevice(
  comp: PlacedComponent,
  deviceId: string,
  dtSec: number,
  readPin: (pinId: string) => LogicValue,
  scheduleOut: (pinId: string, val: LogicValue) => void,
  stateMap: Map<string, BuiltinDigitalState>,
): void {
  let st = stateMap.get(comp.id);
  if (!st) {
    st = makeDefaultState();
    stateMap.set(comp.id, st);
  }
  const dtUs = Math.max(0, dtSec * 1e6);

  switch (deviceId) {
    case 'hc_sr04': {
      const trig = readPin('trig') === '1';
      if (trig) {
        st.trigUs += dtUs;
        if (st.trigUs >= 8) st.armed = true;
      } else {
        if (st.armed) {
          const distCm = Math.max(2, Math.min(400, Number(comp.props.distanceCm ?? 25)));
          st.echoRemUs = distCm * 58;
          st.armed = false;
        }
        st.trigUs = 0;
      }
      if (st.echoRemUs > 0) {
        scheduleOut('echo', '1');
        st.echoRemUs = Math.max(0, st.echoRemUs - dtUs);
      } else {
        scheduleOut('echo', '0');
      }
      break;
    }

    case 'rotary_enc': {
      const step = Math.round(Number(comp.props.position ?? 0)) & 3;
      const gray: readonly [LogicValue, LogicValue][] = [
        ['0', '0'],
        ['1', '0'],
        ['1', '1'],
        ['0', '1'],
      ];
      const [a, b] = gray[step]!;
      scheduleOut('clk', a);
      scheduleOut('dt', b);
      scheduleOut('sw', Boolean(comp.props.pressed) ? '0' : '1');
      break;
    }

    case 'drv8825':
    case 'a4988': {
      const stepIn = readPin('step');
      const dir = readPin('dir') === '1';
      if (st.prevClk === '0' && stepIn === '1') {
        st.counterVal = (st.counterVal + (dir ? 1 : 3)) & 3;
        comp.props._stepperPhase = st.counterVal;
      }
      st.prevClk = stepIn;
      break;
    }

    case 'matrix_8x8': {
      const cs = readPin('cs');
      const clk = readPin('clk');
      if (st.prevClk === '0' && clk === '1') {
        st.shiftReg = ((st.shiftReg << 1) | (readPin('din') === '1' ? 1 : 0)) & 0xffff;
      }
      if (st.prevClk2 === '0' && cs === '1') {
        st.latchReg = st.shiftReg;
      }
      st.prevClk = clk;
      st.prevClk2 = cs;
      break;
    }

    case 'ws2812b': {
      scheduleOut('dout', readPin('din'));
      break;
    }

    case 'ic_74hc595': {
      const oeLow = readPin('oe') !== '1'; // active low, defaults enabled
      const mrLow = readPin('mr') === '0';
      const shcp = readPin('shcp');
      const stcp = readPin('stcp');
      // latch first: with SHCP tied to STCP the storage register stays one pulse behind (datasheet)
      if (st.prevClk2 === '0' && stcp === '1') {
        st.latchReg = mrLow ? 0 : st.shiftReg;
      }
      if (mrLow) {
        st.shiftReg = 0;
      } else if (st.prevClk === '0' && shcp === '1') {
        st.shiftReg = ((st.shiftReg << 1) | (readPin('ds') === '1' ? 1 : 0)) & 0xff;
      }
      st.prevClk = shcp;
      st.prevClk2 = stcp;
      for (let i = 0; i < 8; i++) {
        scheduleOut(`q${i}`, oeLow ? (((st.latchReg >> i) & 1) !== 0 ? '1' : '0') : 'Z');
      }
      scheduleOut('q7s', (st.shiftReg & 0x80) !== 0 ? '1' : '0'); // Q7' cascade output
      break;
    }

    case 'ic_74hc165': {
      const plLow = readPin('pl') === '0';
      const cp: LogicValue = readPin('cp') === '1' || readPin('ce') === '1' ? '1' : '0'; // internal clock = CP OR CE
      if (plLow) {
        let loaded = 0;
        for (let i = 0; i < 8; i++) if (readPin(`d${i}`) === '1') loaded |= 1 << i;
        st.shiftReg = loaded;
      } else if (st.prevClk === '0' && cp === '1') {
        st.shiftReg = ((st.shiftReg << 1) | (readPin('ds') === '1' ? 1 : 0)) & 0xff;
      }
      st.prevClk = cp;
      scheduleOut('q7', ((st.shiftReg >> 7) & 1) !== 0 ? '1' : '0');
      scheduleOut('q7n', ((st.shiftReg >> 7) & 1) !== 0 ? '0' : '1');
      break;
    }

    case 'ic_74hc138': {
      const enabled = readPin('e1') !== '1' && readPin('e2') !== '1' && readPin('e3') !== '0';
      const addr =
        (readPin('a0') === '1' ? 1 : 0) |
        (readPin('a1') === '1' ? 2 : 0) |
        (readPin('a2') === '1' ? 4 : 0);
      for (let i = 0; i < 8; i++) {
        scheduleOut(`y${i}`, enabled && i === addr ? '0' : '1');
      }
      break;
    }

    case 'ic_74hc244': {
      const en1 = readPin('oe') !== '1';
      const en2 = readPin('oe2') !== '1';
      for (let i = 0; i < 8; i++) {
        scheduleOut(`y${i}`, (i < 4 ? en1 : en2) ? readPin(`a${i}`) : 'Z');
      }
      break;
    }

    case 'ic_74hc245': {
      const oeLow = readPin('oe') !== '1';
      const dirA2B = readPin('dir') !== '0';
      for (let i = 0; i < 8; i++) {
        if (!oeLow) {
          scheduleOut(`a${i}`, 'Z');
          scheduleOut(`b${i}`, 'Z');
        } else if (dirA2B) {
          scheduleOut(`b${i}`, readPin(`a${i}`));
          scheduleOut(`a${i}`, 'Z');
        } else {
          scheduleOut(`a${i}`, readPin(`b${i}`));
          scheduleOut(`b${i}`, 'Z');
        }
      }
      break;
    }

    case 'ic_cd4017': {
      const rst = readPin('rst') === '1';
      const clk: LogicValue = readPin('clk') === '1' && readPin('inh') !== '1' ? '1' : '0';
      if (rst) {
        st.counterVal = 0;
      } else if (st.prevClk === '0' && clk === '1') {
        st.counterVal = (st.counterVal + 1) % 10;
      }
      st.prevClk = clk;
      for (let i = 0; i < 10; i++) {
        scheduleOut(`q${i}`, st.counterVal === i ? '1' : '0');
      }
      scheduleOut('co', st.counterVal < 5 ? '1' : '0');
      break;
    }

    case 'ic_cd4026': {
      const rst = readPin('rst') === '1';
      const dei = readPin('dei') !== '0';
      const clk: LogicValue = readPin('clk') === '1' && readPin('inh') !== '1' ? '1' : '0';
      if (rst) {
        st.counterVal = 0;
      } else if (st.prevClk === '0' && clk === '1') {
        st.counterVal = (st.counterVal + 1) % 10;
      }
      st.prevClk = clk;
      const segs = SEVEN_SEG_TABLE[st.counterVal % 10]!;
      const segNames = ['a', 'b', 'c', 'd', 'e', 'f', 'g'] as const;
      for (let i = 0; i < 7; i++) {
        scheduleOut(segNames[i]!, dei && segs[i] === 1 ? '1' : '0');
      }
      scheduleOut('co', st.counterVal < 5 ? '1' : '0');
      scheduleOut('deo', dei ? '1' : '0'); // display enable passed on to the next stage
      scheduleOut('ucs', segs[2] === 1 ? '1' : '0'); // segment c, not gated by DEI
      break;
    }
  }
}
