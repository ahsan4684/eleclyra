import type { PlacedComponent } from '../types.ts';
import type { StampEnv, TelemetryEnv } from '../mna/parametricStamp.ts';
import { stepTimer555 } from './analogIcs.ts';
import { WAVE3_DEVICE_IDS } from '../wave3Devices.ts';
import { stampWave3Device, updateWave3State } from './wave3Analog.ts';
import { stampExtraDevice } from '../parts-extra/analog.ts';
import { EXTRA_DEVICE_IDS } from '../parts-extra/defs.ts';

const ANALOG_DEVICE_IDS = new Set([
  'l298n',
  'l293d',
  'cytron_md10c',
  'drv8825',
  'a4988',
  'lm317',
  'ne556',
  'acs712',
  'zmpt101b',
  'joy_xy',
  'tcrt5000',
  'tcrt5900',
  'mq2_gas',
  'pir_motion',
  'hall_sensor',
  'tsop38238',
  'ads1115',
  'mcp4725',
  'mcp3008',
  'ssd1306_oled',
  'lcd_16x2_i2c',
  'vl53l0x',
  'mpu6050',
  'matrix_8x8',
  'ws2812b',
  'lm35',
  'tmp36',
  'temt6000',
  'gp2y0a21',
  'soil_moisture',
  'ina169',
  'lm386',
  // protocol parts (digital side lives in engine/protocol/): supply load + analog pins only
  'bmp280',
  'bme280',
  'ds3231',
  'at24c02',
  'at24c32',
  'at24c256',
  'pcf8574',
  'pcf8574a',
  'bh1750',
  'lm75',
  'ina219',
  'max6675',
  'max31855',
  'ds18b20',
  'dht11',
  'dht22',
]);

/** Typical supply current (A) drawn by protocol parts, stamped as a resistor from supply to ground */
const PROTOCOL_SUPPLY_CURRENT: Record<string, number> = {
  bmp280: 5e-6,
  bme280: 8e-6,
  ds3231: 200e-6,
  at24c02: 100e-6,
  at24c32: 100e-6,
  at24c256: 150e-6,
  pcf8574: 20e-6,
  pcf8574a: 20e-6,
  bh1750: 120e-6,
  lm75: 250e-6,
  ina219: 1e-3,
  max6675: 1.5e-3,
  max31855: 1.5e-3,
  ds18b20: 1e-3,
  dht11: 0.5e-3,
  dht22: 0.5e-3,
};

const lm317Regulating = (vIn: number, vAdj: number) => vAdj + 1.25 <= vIn - 1.4;

export function isBuiltinAnalogDevice(deviceId: string): boolean {
  return ANALOG_DEVICE_IDS.has(deviceId) || WAVE3_DEVICE_IDS.has(deviceId) || EXTRA_DEVICE_IDS.has(deviceId);
}

/** Stamps MNA analog, power-stage, sensor, and rail loads for first-class named devices. */
export function stampBuiltinAnalogDevice(
  comp: PlacedComponent,
  deviceId: string,
  env: StampEnv,
): boolean {
  if (EXTRA_DEVICE_IDS.has(deviceId)) {
    stampExtraDevice(comp, deviceId, env);
    return true;
  }
  if (WAVE3_DEVICE_IDS.has(deviceId)) {
    stampWave3Device(comp, deviceId, env);
    return true;
  }
  if (!ANALOG_DEVICE_IDS.has(deviceId)) return false;
  const { sys, getPinNode, nodeV, matIdx, stampG, stampI, state } = env;

  const driveNorton = (pinId: string, targetV: number, rOut = 20) => {
    const n = getPinNode(comp.id, pinId);
    if (n <= 0) return;
    const idx = matIdx(n);
    const g = 1 / Math.max(0.05, rOut);
    sys.addMatrix(idx, idx, g);
    sys.addRhs(idx, g * targetV);
  };

  switch (deviceId) {
    case 'l298n': {
      const nVs = getPinNode(comp.id, 'vs');
      const nGnd = getPinNode(comp.id, 'gnd');
      const vGnd = nodeV(nGnd);
      const vSupply = Math.max(vGnd + 0.5, nodeV(nVs));
      const vOutHi = Math.max(vGnd, vSupply - 1.2);
      stampG(nVs, nGnd, 1 / 5000);
      driveNorton('v5', vGnd + 5.0, 0.2);

      const driveBridge = (enPin: string, inAPin: string, inBPin: string, outAPin: string, outBPin: string) => {
        const en = nodeV(getPinNode(comp.id, enPin)) - vGnd >= 1.5;
        const a = nodeV(getPinNode(comp.id, inAPin)) - vGnd >= 1.5;
        const b = nodeV(getPinNode(comp.id, inBPin)) - vGnd >= 1.5;
        if (!en || a === b) {
          stampG(getPinNode(comp.id, outAPin), nGnd, 1e-6);
          stampG(getPinNode(comp.id, outBPin), nGnd, 1e-6);
        } else {
          driveNorton(outAPin, a ? vOutHi : vGnd, 0.45);
          driveNorton(outBPin, b ? vOutHi : vGnd, 0.45);
        }
      };
      driveBridge('ena', 'in1', 'in2', 'out1', 'out2');
      driveBridge('enb', 'in3', 'in4', 'out3', 'out4');
      return true;
    }

    case 'l293d': {
      const nVcc1 = getPinNode(comp.id, 'vcc1');
      const nVcc2 = getPinNode(comp.id, 'vcc2');
      const nGnd = getPinNode(comp.id, 'gnd');
      const vGnd = nodeV(nGnd);
      const vMot = Math.max(vGnd, nodeV(nVcc2) - 1.2);
      stampG(nVcc1, nGnd, 1 / 4000);
      stampG(nVcc2, nGnd, 1 / 5000);
      const en12 = nodeV(getPinNode(comp.id, 'en12')) - vGnd >= 1.5;
      const en34 = nodeV(getPinNode(comp.id, 'en34')) - vGnd >= 1.5;
      const a1 = nodeV(getPinNode(comp.id, 'a1')) - vGnd >= 1.5;
      const a2 = nodeV(getPinNode(comp.id, 'a2')) - vGnd >= 1.5;
      const a3 = nodeV(getPinNode(comp.id, 'a3')) - vGnd >= 1.5;
      const a4 = nodeV(getPinNode(comp.id, 'a4')) - vGnd >= 1.5;
      if (en12) {
        driveNorton('y1', a1 ? vMot : vGnd, 0.8);
        driveNorton('y2', a2 ? vMot : vGnd, 0.8);
      } else {
        stampG(getPinNode(comp.id, 'y1'), nGnd, 1e-6);
        stampG(getPinNode(comp.id, 'y2'), nGnd, 1e-6);
      }
      if (en34) {
        driveNorton('y3', a3 ? vMot : vGnd, 0.8);
        driveNorton('y4', a4 ? vMot : vGnd, 0.8);
      } else {
        stampG(getPinNode(comp.id, 'y3'), nGnd, 1e-6);
        stampG(getPinNode(comp.id, 'y4'), nGnd, 1e-6);
      }
      return true;
    }

    case 'cytron_md10c': {
      const nVin = getPinNode(comp.id, 'vin');
      const nGnd = getPinNode(comp.id, 'gnd');
      const vGnd = nodeV(nGnd);
      const vIn = Math.max(vGnd, nodeV(nVin));
      stampG(nVin, nGnd, 1 / 5000);
      const pwmHigh = nodeV(getPinNode(comp.id, 'pwm')) - vGnd >= 1.5;
      const dirHigh = nodeV(getPinNode(comp.id, 'dir')) - vGnd >= 1.5;
      if (pwmHigh) {
        driveNorton('ma', dirHigh ? vIn : vGnd, 0.08);
        driveNorton('mb', dirHigh ? vGnd : vIn, 0.08);
      } else {
        driveNorton('ma', vGnd, 0.08);
        driveNorton('mb', vGnd, 0.08);
      }
      return true;
    }

    case 'drv8825':
    case 'a4988': {
      const nVmot = getPinNode(comp.id, 'vmot');
      const nVdd = getPinNode(comp.id, 'vdd');
      const nGnd = getPinNode(comp.id, 'gnd');
      const vGnd = nodeV(nGnd);
      const vMot = Math.max(vGnd, nodeV(nVmot));
      stampG(nVmot, nGnd, 1 / 4000);
      stampG(nVdd, nGnd, 1 / 10000);
      const phase = Number(comp.props._stepperPhase ?? 0) & 3;
      const enActive = nodeV(getPinNode(comp.id, 'en')) - vGnd < 1.5; // active-low EN
      if (!enActive) {
        for (const p of ['a1', 'a2', 'b1', 'b2']) stampG(getPinNode(comp.id, p), nGnd, 1e-6);
      } else {
        const seq: Array<[boolean, boolean, boolean, boolean]> = [
          [true, false, true, false],
          [false, true, true, false],
          [false, true, false, true],
          [true, false, false, true],
        ];
        const [pa1, pa2, pb1, pb2] = seq[phase]!;
        driveNorton('a1', pa1 ? vMot : vGnd, 0.35);
        driveNorton('a2', pa2 ? vMot : vGnd, 0.35);
        driveNorton('b1', pb1 ? vMot : vGnd, 0.35);
        driveNorton('b2', pb2 ? vMot : vGnd, 0.35);
      }
      return true;
    }

    case 'lm317': {
      const nIn = getPinNode(comp.id, 'in');
      const nAdj = getPinNode(comp.id, 'adj');
      const nOut = getPinNode(comp.id, 'out');
      const vIn = nodeV(nIn);
      const vAdj = nodeV(nAdj);
      stampG(nIn, nOut, 1e-4);
      // 50uA ADJ pin bias current flowing out of ADJ node
      stampI(nIn, nAdj, 50e-6);
      if (lm317Regulating(vIn, vAdj)) {
        const g = 1 / 0.12;
        const o = nOut > 0 ? matIdx(nOut) : -1;
        const a = nAdj > 0 ? matIdx(nAdj) : -1;
        const i = nIn > 0 ? matIdx(nIn) : -1;
        for (const [row, sign] of [[o, 1], [i, -1]] as const) {
          if (row < 0) continue;
          if (o >= 0) sys.addMatrix(row, o, sign * g);
          if (a >= 0) sys.addMatrix(row, a, -sign * g);
          sys.addRhs(row, sign * g * 1.25);
        }
      } else {
        driveNorton('out', Math.max(vAdj, vIn - 1.4), 0.12);
      }
      return true;
    }

    case 'ne556': {
      const nVcc = getPinNode(comp.id, 'vcc');
      const nGnd = getPinNode(comp.id, 'gnd');
      const vVcc = nodeV(nVcc);
      const vGnd = nodeV(nGnd);
      for (const ch of ['1', '2'] as const) {
        const nCtrl = getPinNode(comp.id, `ctrl${ch}`);
        // internal 5k-5k-5k divider, tapped by CTRL at 2/3 of the supply
        if (nCtrl > 0) {
          stampG(nVcc, nCtrl, 1 / 5000);
          stampG(nCtrl, nGnd, 1 / 10000);
        } else stampG(nVcc, nGnd, 1 / 15000);
        const res = stepTimer555(
          vVcc,
          vGnd,
          nodeV(getPinNode(comp.id, `trig${ch}`)),
          nodeV(getPinNode(comp.id, `thres${ch}`)),
          nodeV(getPinNode(comp.id, `rst${ch}`)),
          nCtrl > 0 ? nodeV(nCtrl) : null,
          state.timer555Out.get(`${comp.id}:${ch}`) ?? false,
        );
        stampG(getPinNode(comp.id, `rst${ch}`), nVcc, 1e-5); // RESET pulled high
        stampG(getPinNode(comp.id, `disch${ch}`), nGnd, 1 / res.rDischarge);
        driveNorton(`out${ch}`, res.outVoltage, 25);
      }
      return true;
    }

    case 'acs712': {
      const nIpP = getPinNode(comp.id, 'ipp');
      const nIpN = getPinNode(comp.id, 'ipn');
      const nVcc = getPinNode(comp.id, 'vcc');
      const nGnd = getPinNode(comp.id, 'gnd');
      const rShunt = 0.002;
      stampG(nIpP, nIpN, 1 / rShunt);
      stampG(nVcc, nGnd, 1 / 500);
      const vcc = nodeV(nVcc);
      const gnd = nodeV(nGnd);
      const iSense = (nodeV(nIpP) - nodeV(nIpN)) / rShunt;
      const sens = Math.max(0.05, Number(comp.props.sensitivity ?? 0.185));
      const vOut = Math.max(gnd, Math.min(vcc, gnd + (vcc - gnd) * 0.5 + sens * iSense));
      driveNorton('out', vOut, 20);
      return true;
    }

    case 'zmpt101b': {
      const nL = getPinNode(comp.id, 'l');
      const nN = getPinNode(comp.id, 'n');
      const nVcc = getPinNode(comp.id, 'vcc');
      const nGnd = getPinNode(comp.id, 'gnd');
      stampG(nL, nN, 1 / 220000);
      stampG(nVcc, nGnd, 1 / 1000);
      const vcc = nodeV(nVcc);
      const gnd = nodeV(nGnd);
      const vAc = nodeV(nL) - nodeV(nN);
      const scale = Number(comp.props.gain ?? 0.08);
      const vOut = Math.max(gnd + 0.1, Math.min(vcc - 0.1, gnd + 0.5 * (vcc - gnd) + scale * vAc));
      driveNorton('out', vOut, 25);
      return true;
    }

    case 'joy_xy': {
      const nVcc = getPinNode(comp.id, 'vcc');
      const nGnd = getPinNode(comp.id, 'gnd');
      const nVrx = getPinNode(comp.id, 'vrx');
      const nVry = getPinNode(comp.id, 'vry');
      const rTot = 10000;
      const rx = Math.max(0.01, Math.min(0.99, Number(comp.props.joyX ?? 0.5)));
      const ry = Math.max(0.01, Math.min(0.99, Number(comp.props.joyY ?? 0.5)));
      stampG(nVcc, nVrx, 1 / ((1 - rx) * rTot));
      stampG(nVrx, nGnd, 1 / (rx * rTot));
      stampG(nVcc, nVry, 1 / ((1 - ry) * rTot));
      stampG(nVry, nGnd, 1 / (ry * rTot));
      stampG(getPinNode(comp.id, 'sw'), nGnd, Boolean(comp.props.pressed) ? 100 : 1e-8);
      return true;
    }

    case 'tcrt5000':
    case 'tcrt5900':
    case 'mq2_gas':
    case 'pir_motion':
    case 'hall_sensor':
    case 'tsop38238': {
      const nVcc = getPinNode(comp.id, 'vcc');
      const nGnd = getPinNode(comp.id, 'gnd');
      const vcc = nodeV(nVcc);
      const gnd = nodeV(nGnd);
      const supply = Math.max(0, vcc - gnd);
      stampG(nVcc, nGnd, 1 / (deviceId === 'mq2_gas' ? 40 : 1200));

      let norm = 0;
      if (deviceId === 'mq2_gas') {
        norm = Math.max(0, Math.min(1, Number(comp.props.gasPpm ?? 250) / 2000));
      } else if (deviceId === 'pir_motion') {
        norm = Boolean(comp.props.motionDetected ?? true) ? 1.0 : 0.0;
      } else if (deviceId === 'hall_sensor') {
        norm = Math.max(0, Math.min(1, 0.5 + Number(comp.props.magneticMt ?? 20) / 100));
      } else if (deviceId === 'tsop38238') {
        norm = Boolean(comp.props.irActive ?? true) ? 0.0 : 1.0; // active low
      } else {
        norm = Math.max(0, Math.min(1, Number(comp.props.reflectance ?? 0.7)));
      }

      if (supply < 2.2) {
        driveNorton('out', gnd, 100);
        driveNorton('ao', gnd, 100);
        driveNorton('do', gnd, 100);
      } else {
        const digHi = norm >= 0.5 ? vcc : gnd;
        driveNorton('out', deviceId === 'pir_motion' ? (norm >= 0.5 ? gnd + 3.3 : gnd) : digHi, 30);
        driveNorton('ao', gnd + norm * supply, 50);
        driveNorton('do', digHi, 30);
      }
      return true;
    }

    case 'lm35':
    case 'tmp36':
    case 'temt6000':
    case 'gp2y0a21':
    case 'soil_moisture': {
      const nVcc = getPinNode(comp.id, 'vcc');
      const nGnd = getPinNode(comp.id, 'gnd');
      const vcc = nodeV(nVcc);
      const gnd = nodeV(nGnd);
      const supply = Math.max(0, vcc - gnd);
      const outPin = deviceId === 'temt6000' ? 'sig' : deviceId === 'gp2y0a21' ? 'vo' : deviceId === 'soil_moisture' ? 'aout' : 'out';

      // Supply current drawn from the rail (datasheet typical): LM35 60µA, TMP36 50µA, TEMT6000 module ~1mA, GP2Y0A21 33mA, soil probe 5mA
      const iSupply =
        deviceId === 'lm35' ? 60e-6 : deviceId === 'tmp36' ? 50e-6 : deviceId === 'temt6000' ? 1e-3 : deviceId === 'gp2y0a21' ? 33e-3 : 5e-3;
      stampG(nVcc, nGnd, iSupply / Math.max(supply, 2.5));

      let vOut = gnd;
      let rOut = 0.1;
      if (deviceId === 'lm35') {
        const tC = Number(comp.props.temperatureC ?? 25);
        // +10 mV/°C, single-supply LM35 cannot swing below ground; output stage needs ~1.5V headroom
        vOut = supply >= 4.0 ? gnd + Math.max(0, Math.min(supply - 1.5, 0.01 * tC)) : gnd;
      } else if (deviceId === 'tmp36') {
        const tC = Number(comp.props.temperatureC ?? 25);
        vOut = supply >= 2.7 ? gnd + Math.max(0, Math.min(supply, 0.5 + 0.01 * tC)) : gnd;
      } else if (deviceId === 'temt6000') {
        // Phototransistor current into the module's 10kΩ load: ≈ 5 mV per lux, clamps at the rail
        const lux = Math.max(0, Number(comp.props.lux ?? 120));
        vOut = gnd + Math.min(Math.max(0, supply - 0.1), 0.005 * lux);
        rOut = 10_000;
      } else if (deviceId === 'gp2y0a21') {
        const d = Math.max(1, Number(comp.props.distanceCm ?? 30));
        // Fit to the datasheet curve (10cm→2.3V, 20cm→1.3V, 30cm→0.9V, 50cm→0.56V, 80cm→0.37V): Vo ≈ 29.6/(d+2.86).
        // The output peaks at ~3.1V near 6cm; closer than that the triangulation folds back and the reading falls.
        const vCurve = d >= 6 ? 29.6 / (d + 2.86) : 0.4 + (3.1 - 0.4) * (d / 6);
        vOut = supply >= 4.0 ? gnd + Math.min(supply - 0.2, Math.max(0.35, Math.min(3.1, vCurve))) : gnd;
        rOut = 30;
      } else {
        const pct = Math.max(0, Math.min(100, Number(comp.props.moisturePct ?? 40)));
        vOut = supply >= 3.0 ? gnd + supply * (0.85 - 0.49 * (pct / 100)) : gnd;
        rOut = 1000;
      }
      driveNorton(outPin, vOut, rOut);
      return true;
    }

    case 'ina169': {
      const nVs = getPinNode(comp.id, 'vs');
      const nGnd = getPinNode(comp.id, 'gnd');
      const nP = getPinNode(comp.id, 'vinp');
      const nN = getPinNode(comp.id, 'vinn');
      const supply = Math.max(0, nodeV(nVs) - nodeV(nGnd));
      stampG(nVs, nGnd, 0.0006 / Math.max(supply, 2.7)); // 600µA quiescent
      // Inputs are high-impedance (≈10µA bias): keep both nodes numerically anchored without loading the shunt
      stampG(nP, nGnd, 1e-7);
      stampG(nN, nGnd, 1e-7);
      const nOut = getPinNode(comp.id, 'out');
      const vSense = Math.max(0, nodeV(nP) - nodeV(nN)); // unidirectional high-side monitor
      // True current-output stage: Iout = Vsense / 1kΩ flows into the OUT node and develops Vout across the
      // user's external load resistor RL (Vout = Vsense·RL/1kΩ). Compliance collapses ~0.8V below V+.
      stampG(nOut, nGnd, 1e-7);
      const headroom = Math.max(0, Math.min(1, (supply - 0.8 - (nodeV(nOut) - nodeV(nGnd))) / 0.3));
      const iOut = supply >= 2.7 ? (vSense / 1000) * headroom : 0;
      stampI(nVs, nOut, iOut);
      return true;
    }

    case 'lm386': {
      const nVs = getPinNode(comp.id, 'vs');
      const nGnd = getPinNode(comp.id, 'gnd');
      const gnd = nodeV(nGnd);
      const supply = Math.max(0, nodeV(nVs) - gnd);
      stampG(nVs, nGnd, 0.004 / Math.max(supply, 4)); // 4 mA quiescent
      stampG(getPinNode(comp.id, 'inp'), nGnd, 1 / 50_000); // 50kΩ input bias resistor to ground
      stampG(getPinNode(comp.id, 'inn'), nGnd, 1 / 50_000);
      const gain = Math.max(1, Number(comp.props.gain ?? 20));
      const vDiff = nodeV(getPinNode(comp.id, 'inp')) - nodeV(getPinNode(comp.id, 'inn'));
      // Output idles at Vs/2 and swings to within ~1V of each rail (class-AB push-pull)
      const mid = gnd + supply / 2;
      const vOut = supply >= 4 ? Math.max(gnd + 0.4, Math.min(gnd + supply - 1.0, mid + gain * vDiff)) : gnd;
      driveNorton('out', vOut, 2);
      driveNorton('byp', gnd + supply / 2, 25000); // internal 15k+15k divider reference
      return true;
    }

    case 'mcp4725': {
      const nVdd = getPinNode(comp.id, 'vdd');
      const nGnd = getPinNode(comp.id, 'gnd');
      stampG(nVdd, nGnd, 1 / 2500);
      const vdd = Math.max(0, nodeV(nVdd) - nodeV(nGnd));
      // The I2C target publishes its DAC register / power-down mode; before it has ever run, the EEPROM default
      // (mid-scale 0x800) applies, as on a freshly powered part.
      const code = Math.max(0, Math.min(4095, Number(comp.props._dacCode ?? 0x800)));
      const pd = Math.max(0, Math.min(3, Math.round(Number(comp.props._dacPd ?? 0))));
      const nOut = getPinNode(comp.id, 'out');
      if (vdd < 1.8) {
        // unpowered: output floats to ground through the ESD structure
        stampG(nOut, nGnd, 1 / 100_000);
      } else if (pd === 0) {
        driveNorton('out', nodeV(nGnd) + (vdd * code) / 4096, 15);
      } else {
        // power-down: output pulled to ground through an internal 1k / 100k / 500k resistor
        stampG(nOut, nGnd, 1 / (pd === 1 ? 1_000 : pd === 2 ? 100_000 : 500_000));
      }
      return true;
    }

    case 'ads1115': {
      const nVdd = getPinNode(comp.id, 'vdd');
      const nGnd = getPinNode(comp.id, 'gnd');
      stampG(nVdd, nGnd, 1 / 2500);
      for (const ap of ['a0', 'a1', 'a2', 'a3', 'addr']) {
        const na = getPinNode(comp.id, ap);
        if (na > 0) sys.addMatrix(matIdx(na), matIdx(na), 1e-7);
      }
      return true;
    }

    case 'mcp3008': {
      const nVdd = getPinNode(comp.id, 'vdd');
      const nVref = getPinNode(comp.id, 'vref');
      const nGnd = getPinNode(comp.id, 'gnd');
      stampG(nVdd, nGnd, 1 / 2500);
      stampG(nVref, nGnd, 1 / 10000);
      for (let i = 0; i < 8; i++) {
        const nc = getPinNode(comp.id, `ch${i}`);
        if (nc > 0) sys.addMatrix(matIdx(nc), matIdx(nc), 1e-7);
      }
      return true;
    }

    case 'ina219': {
      const nVs = getPinNode(comp.id, 'vs');
      const nGnd = getPinNode(comp.id, 'gnd');
      stampG(nVs, nGnd, (PROTOCOL_SUPPLY_CURRENT.ina219 ?? 1e-3) / 3.3);
      // IN- is the bus-voltage sense input (~800 kΩ to ground); IN+ only sees the shunt differential
      const nInn = getPinNode(comp.id, 'vinn');
      const nInp = getPinNode(comp.id, 'vinp');
      if (nInn > 0) sys.addMatrix(matIdx(nInn), matIdx(nInn), 1 / 800_000);
      if (nInp > 0) sys.addMatrix(matIdx(nInp), matIdx(nInp), 1e-7);
      return true;
    }

    case 'bmp280':
    case 'bme280':
    case 'ds3231':
    case 'at24c02':
    case 'at24c32':
    case 'at24c256':
    case 'pcf8574':
    case 'pcf8574a':
    case 'bh1750':
    case 'lm75':
    case 'max6675':
    case 'max31855':
    case 'ds18b20':
    case 'dht11':
    case 'dht22': {
      const pPin = ['vcc', 'vdd', 'vin', 'vs'].map((p) => getPinNode(comp.id, p)).find((n) => n > 0) ?? 0;
      const gPin = getPinNode(comp.id, 'gnd');
      const nominal = Math.max(1.8, Number(comp.props.vdd ?? 3.3));
      if (pPin > 0) stampG(pPin, gPin, (PROTOCOL_SUPPLY_CURRENT[deviceId] ?? 1e-3) / nominal);
      return true;
    }

    case 'ssd1306_oled':
    case 'lcd_16x2_i2c':
    case 'vl53l0x':
    case 'mpu6050':
    case 'matrix_8x8':
    case 'ws2812b': {
      const pPin = getPinNode(comp.id, 'vcc') > 0 ? getPinNode(comp.id, 'vcc') : getPinNode(comp.id, 'vdd') > 0 ? getPinNode(comp.id, 'vdd') : getPinNode(comp.id, 'vin');
      const gPin = getPinNode(comp.id, 'gnd') > 0 ? getPinNode(comp.id, 'gnd') : getPinNode(comp.id, 'vss');
      stampG(pPin, gPin, 1 / (deviceId === 'matrix_8x8' ? 220 : 1200));
      return true;
    }

    default:
      return false;
  }
}

export function extractBuiltinAnalogTelemetry(
  comp: PlacedComponent,
  deviceId: string,
  env: TelemetryEnv,
  pinsLen: number,
): boolean {
  if (EXTRA_DEVICE_IDS.has(deviceId)) {
    env.pinCurrentsByComp[comp.id] = new Array<number>(pinsLen).fill(0);
    env.powerByComp[comp.id] = 0.01;
    // Output telemetry for the input-only gadgets: laser module light and vibration motor spin
    const gnd = env.nodeVoltages[env.getPinNode(comp.id, 'gnd')] ?? 0;
    const rel = (pin: string) => (env.nodeVoltages[env.getPinNode(comp.id, pin)] ?? 0) - gnd;
    const powered = rel('vcc') >= 2.5;
    if (deviceId === 'laser_ky008' && env.ledBrightnessByComp) {
      env.ledBrightnessByComp[comp.id] = powered && rel('s') > 1.5 ? 1 : 0;
    }
    if (deviceId === 'vibration_motor') {
      env.motorRpmByComp[comp.id] = powered && rel('in') > 1.5 ? 10000 : 0;
    }
    return true;
  }
  if (WAVE3_DEVICE_IDS.has(deviceId)) {
    updateWave3State(comp, deviceId, env);
    env.pinCurrentsByComp[comp.id] = new Array<number>(pinsLen).fill(0);
    env.powerByComp[comp.id] = 0.01;
    return true;
  }
  if (!ANALOG_DEVICE_IDS.has(deviceId)) return false;
  const { nodeVoltages, getPinNode, converged, state } = env;
  const nv = (pinId: string) => nodeVoltages[getPinNode(comp.id, pinId)] ?? 0;

  if (deviceId === 'ne556') {
    const vVcc = nv('vcc');
    const vGnd = nv('gnd');
    for (const ch of ['1', '2'] as const) {
      const res = stepTimer555(
        vVcc,
        vGnd,
        nv(`trig${ch}`),
        nv(`thres${ch}`),
        nv(`rst${ch}`),
        getPinNode(comp.id, `ctrl${ch}`) > 0 ? nv(`ctrl${ch}`) : null,
        state.timer555Out.get(`${comp.id}:${ch}`) ?? false,
      );
      if (converged) state.timer555Out.set(`${comp.id}:${ch}`, res.outHigh);
    }
  }

  if (deviceId === 'lm317') {
    const vIn = nv('in');
    const vAdj = nv('adj');
    const vOut = nv('out');
    const target = lm317Regulating(vIn, vAdj) ? vAdj + 1.25 : Math.max(vAdj, vIn - 1.4);
    const iOut = (target - vOut) / 0.12;
    const iLeak = (vIn - vOut) * 1e-4;
    // pins: in, adj, out; positive = entering the part
    env.pinCurrentsByComp[comp.id] = [iOut + iLeak + 50e-6, -50e-6, -(iOut + iLeak)];
    env.powerByComp[comp.id] = Math.abs((vIn - vOut) * (iOut + iLeak));
    return true;
  }

  const currents = new Array<number>(pinsLen).fill(0);
  if (deviceId === 'acs712') {
    const iSense = (nv('ipp') - nv('ipn')) / 0.002;
    currents[0] = iSense;
    currents[1] = -iSense;
    env.powerByComp[comp.id] = Math.abs((nv('ipp') - nv('ipn')) * iSense);
  } else {
    env.powerByComp[comp.id] = 0.01;
  }
  env.pinCurrentsByComp[comp.id] = currents;
  return true;
}
