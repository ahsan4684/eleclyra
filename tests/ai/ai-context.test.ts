import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, REPLY_FORMAT, RULES } from '../../src/ai/aiContext.ts';
import { validateAiCode } from '../../src/ai/aiSpec.ts';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';
import { COMPONENT_CATALOG } from '../../src/engine/catalog.ts';
import type { PlacedComponent } from '../../src/engine/types.ts';

const exists = (id: string) => Object.hasOwn(COMPONENT_CATALOG, id) || Object.hasOwn(BUILTIN_DEVICE_DEFS, id);
const errors = (type: string, language: 'c' | 'verilog', source: string) =>
  validateAiCode({ id: 'u1', type, props: {} } as unknown as PlacedComponent, { target: 'u1', language, source });

describe('AI context', () => {
  it('only mentions part ids that exist', () => {
    const listed = buildSystemPrompt().split('# Part reference')[1]!.split('\n').filter((l) => l.includes(' | pins: '));
    expect(listed.length).toBeGreaterThan(50);
    for (const line of listed) expect(exists(line.split(' | ')[0]!), line).toBe(true);
    const text = `${RULES}\n${REPLY_FORMAT}`;
    const named = [...text.matchAll(/"(?:device|type)":"(\w+)"/g), ...text.matchAll(/"(\w+_\w+|battery|ground)"/g)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(3);
    for (const id of named) expect(exists(id), id).toBe(true);
  });

  const sketches = [
    'typedef struct { int x; } P; P p; enum E { A, B }; int g[2][2]; void setup(){ p.x = 1; } void loop(){}',
    'class L { int p; public: L(int q) { p = q; } void on() { digitalWrite(p, HIGH); } }; L l(13); void setup(){ l.on(); } void loop(){}',
    'volatile int n; void h(){ n++; } void setup(){ attachInterrupt(digitalPinToInterrupt(2), h, RISING); } void loop(){}',
    'char s[20]; void setup(){ sprintf(s, "%d", 1); if (Serial.available()) { int c = Serial.read(); int d = Serial.parseInt(); String a = Serial.readString(); String b = Serial.readStringUntil(\'x\'); } float f = sqrt(2.0) + pow(2, 3); random(3); tone(8, 440); noTone(8); pulseIn(2, HIGH); shiftOut(1, 2, MSBFIRST, 3); } void loop(){}',
    '#include <Wire.h>\n#include <Servo.h>\n#include <LiquidCrystal_I2C.h>\n#include <SPI.h>\n#include <EEPROM.h>\n#include <DHT.h>\n#include <Stepper.h>\n#include <OneWire.h>\n#include <DallasTemperature.h>\n#include <IRremote.h>\nServo v; LiquidCrystal_I2C l(0x27, 16, 2); DHT d(2, DHT22); Stepper m(2048, 8, 9, 10, 11); OneWire ow(3); DallasTemperature t(&ow);\nvoid setup(){ Wire.begin(); v.attach(9); l.init(); SPI.begin(); EEPROM.write(0, 1); d.begin(); m.step(1); t.begin(); IrReceiver.begin(4); } void loop(){}',
  ];
  it.each(['mcu_avr', 'mcu_rv32'])('the C features it promises compile on %s', (type) => {
    for (const source of sketches) expect(errors(type, 'c', source)).toEqual([]);
  });

  it('the Verilog features it promises compile', () => {
    for (const source of [
      'module m(input a, output [3:0] y); genvar i; generate for (i=0;i<4;i=i+1) begin: g assign y[i]=a; end endgenerate endmodule',
      "module m(input logic clk, output logic [1:0] y); typedef enum logic [1:0] {A,B} s_t; s_t s; typedef struct packed { logic [1:0] f; } t_t; t_t t; always_ff @(posedge clk) begin s<=B; t.f<=s; end always_comb y=t.f; endmodule",
      "module m(input [3:0] a, output reg [3:0] y); task t; input [3:0] v; output [3:0] o; o=v; endtask always @(*) begin casez(a) 4'b1???: t(a,y); default: y=0; endcase end endmodule",
    ]) expect(errors('fpga', 'verilog', source)).toEqual([]);
  });
});
