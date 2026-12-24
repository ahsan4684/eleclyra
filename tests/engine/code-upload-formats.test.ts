import { describe, expect, it } from 'vitest';
import { assembleAvr, asmChipFor } from '../../src/code/avrAsm.ts';
import { compileArduinoCToRv32 } from '../../src/engine/mcu/compiler.ts';
import { compileVerilog, DEFAULT_FPGA_VERILOG, FPGA_UART_TX_VERILOG } from '../../src/engine/fpga/verilog.ts';
import { compilePython } from '../../src/python/compile.ts';
import { pythonTemplate } from '../../src/python/boards.ts';

// Sample files for each extension the code panel accepts (.py .ino .c .cpp .h .s .asm for MCUs, .v .sv for FPGAs).
const SKETCH_INO = `int count = 0;
void setup() { pinMode(13, OUTPUT); }
void loop() { count++; digitalWrite(13, HIGH); delay(250); digitalWrite(13, LOW); delay(250); }
`;

const SKETCH_C = `int add(int a, int b) { return a + b; }
void setup() { pinMode(13, OUTPUT); }
void loop() { digitalWrite(13, add(1, 0)); }
`;

const SKETCH_CPP = `// C++ file: same Arduino entry points
void setup() { pinMode(13, OUTPUT); }
void loop() { digitalWrite(13, HIGH); delay(100); }
`;

const PROGRAM_ASM = `.equ LED = 5
.def tmp = r16
    sbi DDRB, LED
    ldi tmp, 1
    out PORTB, tmp
done:
    rjmp done
`;

describe('code file upload: programmable parts accept their source files', () => {
  it('.ino / .c / .cpp sketches compile for the RV32 core (mcu_rv32)', () => {
    for (const src of [SKETCH_INO, SKETCH_C, SKETCH_CPP]) {
      const res = compileArduinoCToRv32(src);
      expect(res.errors).toEqual([]);
      expect(res.ok).toBe(true);
      expect(res.assembly.length).toBeGreaterThan(0);
    }
  });

  it('.py files compile for the AVR and RV32 boards (mcu_avr, mcu_rv32)', () => {
    for (const arch of ['avr_atmega328p', 'rv32im']) {
      const res = compilePython(pythonTemplate(arch), arch);
      expect(res.errors).toEqual([]);
      expect(res.ok).toBe(true);
      expect(res.code.length).toBeGreaterThan(0);
    }
  });

  it('.s / .asm files assemble for the AVR board (mcu_avr)', () => {
    expect(asmChipFor('avr_atmega328p')).toBe('atmega328p');
    const res = assembleAvr(PROGRAM_ASM, 'atmega328p');
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.bytes.length).toBeGreaterThan(0);
  });

  it('.v / .sv designs compile for the FPGA part (fpga)', () => {
    for (const src of [DEFAULT_FPGA_VERILOG, FPGA_UART_TX_VERILOG]) {
      const mod = compileVerilog(src);
      expect(mod.moduleName.length).toBeGreaterThan(0);
      expect(mod.ports.length).toBeGreaterThan(0);
    }
  });
});
