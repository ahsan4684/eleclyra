import { describe, expect, it } from 'vitest';
import { createEmptyProbes } from '../presets.ts';
import type { CircuitDocument, PlacedComponent } from '../types.ts';
import { SimulationKernel } from '../worker/simKernel.ts';
import { resolveFpgaPinBindings } from './boards.ts';
import {
  compileVerilog,
  DEFAULT_FPGA_VERILOG,
  FPGA_SPI_SLAVE_VERILOG,
  FPGA_UART_TX_VERILOG,
  FpgaInstance,
} from './verilog.ts';

function makeDoc(name: string, components: PlacedComponent[], wires: CircuitDocument['wires'] = []): CircuitDocument {
  return {
    version: 1,
    name,
    components,
    wires,
    probes: createEmptyProbes(),
  };
}

describe('Phase 5: FPGA Silicon Profiles, Verilog Compiler & MCU Mixed-Signal Interop', () => {
  it('compiles Counter, SPI Slave, and UART TX Verilog modules with ordered ports and tri-state Z', () => {
    for (const src of [DEFAULT_FPGA_VERILOG, FPGA_SPI_SLAVE_VERILOG, FPGA_UART_TX_VERILOG]) {
      const res = compileVerilog(src);
      expect(res.errors).toHaveLength(0);
      expect(res.ports.length).toBeGreaterThanOrEqual(4);
    }

    // Parameterized width expressions + open-drain inout tristate Z behavior
    const i2cTriSrc = `
      module tri_io #(parameter WIDTH = 4) (
        input wire oe,
        input wire [WIDTH-1:0] din,
        inout wire sda,
        output wire [WIDTH-1:0] bus_out
      );
        assign sda = oe ? din[0] : 1'bz;
        assign bus_out = din;
      endmodule
    `;
    const compRes = compileVerilog(i2cTriSrc);
    expect(compRes.errors).toHaveLength(0);
    expect(compRes.ports.map((p) => `${p.name}:${p.direction}:${p.width}`)).toEqual([
      'oe:input:1',
      'din:input:4',
      'sda:inout:1',
      'bus_out:output:4',
    ]);

    const inst = new FpgaInstance(i2cTriSrc);
    const triDisabled = inst.evaluate({ oe: '0', din0: '0', din1: '1' });
    expect(triDisabled.sda).toBe('Z');
    expect(triDisabled.bus_out0).toBe('0');
    expect(triDisabled.bus_out1).toBe('1');

    const triEnabled = inst.evaluate({ oe: '1', din0: '0', din1: '1' });
    expect(triEnabled.sda).toBe('0');
  });

  it('drives real dual I/O bank voltages (Artix-7 Bank A 1.8V / Bank B 3.3V) and LED current in MNA', () => {
    // fpga1 at (200, 200): blink=(120, 260), seg0=(280, 200)
    // r_seg at (320, 200): a=(280, 200), b=(360, 200)
    // led_seg at (360, 240, rot=90): a=(360, 200), k=(360, 280); gnd at (360, 300): gnd=(360, 280)
    const doc = makeDoc('fpga-banks', [
      {
        id: 'fpga1',
        type: 'fpga',
        label: 'U_FPGA',
        x: 200,
        y: 200,
        rotation: 0,
        props: {
          verilog: DEFAULT_FPGA_VERILOG,
          boardProfile: 'artix7_35t',
          bankAVccio: 1.8,
          bankBVccio: 3.3,
          swMask: 0b0001, // SW0 = 1 -> blink = count[0] ^ sw0 = 0 ^ 1 = 1 (Bank A @ 1.8V)
          portMapJson: '',
        },
      },
      { id: 'r_seg', type: 'resistor', label: 'R1', x: 320, y: 200, rotation: 0, props: { resistance: 220 } },
      { id: 'led_seg', type: 'led', label: 'D1', x: 360, y: 240, rotation: 90, props: { color: 'red', maxCurrentMa: 30 } },
      { id: 'gnd', type: 'ground', label: 'GND', x: 360, y: 300, rotation: 0, props: {} },
    ]);

    const kernel = new SimulationKernel(doc);
    const frame = kernel.advance(0.002);

    const fpgaTel = frame.fpgaStates['fpga1']!;
    expect(fpgaTel.compiled).toBe(true);
    expect(fpgaTel.boardProfile).toBe('artix7_35t');
    expect(fpgaTel.bankAVccio).toBe(1.8);
    expect(fpgaTel.bankBVccio).toBe(3.3);
    expect(fpgaTel.onboardSwitches).toBe(1);

    // Bank A pin 'blink' is '1' -> driven at ~1.8V
    const nBlink = frame.netlist.pinToNode['fpga1:blink']!;
    expect(frame.nodeVoltages[nBlink]!).toBeGreaterThan(1.7);
    expect(frame.nodeVoltages[nBlink]!).toBeLessThan(1.9);

    // Bank B pin 'seg0' (count=0 -> seg = 7'b0111111 -> bit 0 = '1') drives Red LED at 3.3V through 220 Ohm + 40 Ohm R_out
    const nSeg0 = frame.netlist.pinToNode['fpga1:seg0']!;
    expect(frame.nodeVoltages[nSeg0]!).toBeGreaterThan(2.9);
    const ledTel = frame.componentTelemetry['led_seg']!;
    expect(ledTel.pinCurrents[0]!).toBeGreaterThan(0.003);
    expect(ledTel.brightness ?? 0).toBeGreaterThan(0.15);
  });

  it('supports custom top-level Verilog port-to-pin remapping & onboard SW/LED arrays', () => {
    const customVerilog = `
      module custom_logic(
        input wire btn_a,
        input wire btn_b,
        output wire y_and,
        output wire y_xor,
        output wire [3:0] led
      );
        assign y_and = btn_a & btn_b;
        assign y_xor = btn_a ^ btn_b;
        assign led = {2'b01, y_xor, y_and};
      endmodule
    `;
    const compiled = compileVerilog(customVerilog);
    expect(compiled.errors).toHaveLength(0);

    const bindings = resolveFpgaPinBindings(compiled.ports, {
      boardProfile: 'ice40_hx8k',
      bankAVccio: 3.3,
      bankBVccio: 2.5,
      portMapJson: JSON.stringify({
        sw0: 'btn_a',
        sw1: 'btn_b',
        seg0: 'y_and',
        seg1: 'y_xor',
      }),
    });

    const seg0Bind = bindings.find((b) => b.pinId === 'seg0')!;
    const seg1Bind = bindings.find((b) => b.pinId === 'seg1')!;
    expect(seg0Bind.flatPort).toBe('y_and');
    expect(seg0Bind.vccio).toBe(2.5);
    expect(seg1Bind.flatPort).toBe('y_xor');

    const doc = makeDoc('fpga-custom-remap', [
      {
        id: 'fpga_c',
        type: 'fpga',
        label: 'U1',
        x: 200,
        y: 200,
        rotation: 0,
        props: {
          verilog: customVerilog,
          boardProfile: 'ice40_hx8k',
          bankAVccio: 3.3,
          bankBVccio: 2.5,
          swMask: 0b0001, // btn_a = 1, btn_b = 0 -> y_and=0, y_xor=1
          portMapJson: JSON.stringify({
            sw0: 'btn_a',
            sw1: 'btn_b',
            seg0: 'y_and',
            seg1: 'y_xor',
          }),
        },
      },
    ]);

    const kernel = new SimulationKernel(doc);
    const frame = kernel.advance(0.001);
    const nSeg0 = frame.netlist.pinToNode['fpga_c:seg0']!;
    const nSeg1 = frame.netlist.pinToNode['fpga_c:seg1']!;
    expect(frame.nodeVoltages[nSeg0]!).toBeLessThan(0.2); // y_and = 0
    expect(frame.nodeVoltages[nSeg1]!).toBeGreaterThan(2.3); // y_xor = 1 @ Bank B 2.5V
    expect(frame.fpgaStates['fpga_c']!.onboardLeds).toBe(0b0110); // {2'b01, 1, 0}
  });

  it('communicates between RV32 WASM MCU (SPI Master) and FPGA Verilog RTL (SPI Slave) over physical wires', () => {
    // Wire RV32 MCU at (100, 200) directly to FPGA at (400, 200):
    // mcu.d13 (180,280) -> fpga.clk/sck (320,120)
    // mcu.d10 (180,220) -> fpga.rst/cs_n (320,140)
    // mcu.d11 (180,240) -> fpga.sw0/mosi (320,180)
    // fpga.blink/miso (320,260) -> mcu.d12 (180,260)
    const mcuSpiMasterC = `
      #define PIN_CS   10
      #define PIN_MOSI 11
      #define PIN_MISO 12
      #define PIN_SCK  13

      void pause_spi() {
        delayMicroseconds(40);
      }

      void setup() {
        pinMode(PIN_CS, OUTPUT);
        pinMode(PIN_MOSI, OUTPUT);
        pinMode(PIN_SCK, OUTPUT);
        pinMode(PIN_MISO, INPUT);
        Serial.begin(115200);

        // Pulse CS LOW->HIGH first so FPGA triggers posedge cs_n and preloads 0xA5
        digitalWrite(PIN_SCK, LOW);
        digitalWrite(PIN_CS, LOW);
        pause_spi();
        digitalWrite(PIN_CS, HIGH);
        pause_spi();

        // Start SPI Mode-0 full-duplex transfer: send 0x37, receive 0xA5
        digitalWrite(PIN_CS, LOW);
        pause_spi();

        int tx = 55; // 0x37
        int rx = 0;
        for (int b = 7; b >= 0; b--) {
          int bit = (tx >> b) & 1;
          digitalWrite(PIN_MOSI, bit);
          pause_spi();
          digitalWrite(PIN_SCK, HIGH);
          pause_spi();
          rx = (rx << 1) | (digitalRead(PIN_MISO) & 1);
          digitalWrite(PIN_SCK, LOW);
          pause_spi();
        }

        digitalWrite(PIN_CS, HIGH);
        pause_spi();
        Serial.print("SPI_RX=");
        Serial.println(rx);
      }

      void loop() {
        delay(10);
      }
    `;

    const doc = makeDoc(
      'fpga-mcu-spi-interop',
      [
        {
          id: 'mcu1',
          type: 'mcu_rv32',
          label: 'U_MCU',
          x: 100,
          y: 200,
          rotation: 0,
          props: {
            code: mcuSpiMasterC,
            mode: 'c',
            clockHz: 1_000_000,
            simStepUs: 10,
          },
        },
        {
          id: 'fpga1',
          type: 'fpga',
          label: 'U_FPGA',
          x: 400,
          y: 200,
          rotation: 0,
          props: {
            verilog: FPGA_SPI_SLAVE_VERILOG,
            boardProfile: 'ice40_hx8k',
            bankAVccio: 3.3,
            bankBVccio: 3.3,
            swMask: 0,
            portMapJson: JSON.stringify({
              clk: 'sck',
              rst: 'cs_n',
              sw0: 'mosi',
              blink: 'miso',
            }),
          },
        },
      ],
      [
        { id: 'w_sck', points: [{ x: 180, y: 280 }, { x: 250, y: 280 }, { x: 250, y: 120 }, { x: 320, y: 120 }] },
        { id: 'w_cs', points: [{ x: 180, y: 220 }, { x: 230, y: 220 }, { x: 230, y: 140 }, { x: 320, y: 140 }] },
        { id: 'w_mosi', points: [{ x: 180, y: 240 }, { x: 220, y: 240 }, { x: 220, y: 180 }, { x: 320, y: 180 }] },
        { id: 'w_miso', points: [{ x: 320, y: 260 }, { x: 180, y: 260 }] },
      ],
    );

    const kernel = new SimulationKernel(doc);

    // Run 8 ms total so SPI frame + UART print complete deterministically
    let lastFrame = kernel.advance(0.0005, 240, 2000);
    for (let k = 0; k < 15; k++) {
      lastFrame = kernel.advance(0.0005, 240, 2000);
    }

    const mcuTel = lastFrame.mcuStates['mcu1']!;
    const fpgaTel = lastFrame.fpgaStates['fpga1']!;

    expect(mcuTel.compiled).toBe(true);
    expect(fpgaTel.compiled).toBe(true);

    // FPGA received 0x37 -> latched rx_byte & low nibble 7 into count & decoded 7-seg 7'b0000111 (0x07)
    expect(fpgaTel.regValues['rx_byte']).toBe(0x37);
    expect(fpgaTel.regValues['count']).toBe(7);
    expect(fpgaTel.regValues['seg']).toBe(0b0000111);

    // MCU received FPGA's 0xA5 (165) response byte bit-for-bit over MISO!
    expect(mcuTel.uartOutput).toContain('SPI_RX=165');
  });
});
