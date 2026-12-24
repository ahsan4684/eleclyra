import { BUILTIN_DEVICE_DEFS } from '../engine/builtinDevices.ts';
import { COMPONENT_CATALOG } from '../engine/catalog.ts';
import type { ComponentDefinition, PropValue } from '../engine/types.ts';
import type { AiCircuitSpec, AiCodeEdit } from './aiSpec.ts';

function settingsOf(def: ComponentDefinition): string {
  const out: string[] = [];
  for (const [k, v] of Object.entries(def.defaultProps)) {
    if (k === 'deviceId' || k === 'code' || k === 'verilog' || k === 'portMapJson') continue;
    if (typeof v === 'string' && v.length > 24) continue;
    out.push(`${k}=${typeof v === 'string' ? JSON.stringify(v) : String(v as PropValue)}`);
  }
  return out.slice(0, 8).join(' ');
}

/** Compact list of every basic part and named device with its pin ids, so the AI can only use what exists */
export function buildPartReference(): string {
  const lines: string[] = ['## Basic parts (use "type")'];
  for (const [type, def] of Object.entries(COMPONENT_CATALOG)) {
    if (type === 'custom_ic') continue;
    const s = settingsOf(def);
    lines.push(`${type} | ${def.shortName} | pins: ${def.pins.map((p) => p.id).join(',')}${s ? ` | settings: ${s}` : ''}`);
  }
  lines.push('', '## Named devices (use "device")');
  for (const [id, def] of Object.entries(BUILTIN_DEVICE_DEFS)) {
    const s = settingsOf(def);
    lines.push(`${id} | ${def.shortName} | pins: ${def.pins.map((p) => p.id).join(',')}${s ? ` | settings: ${s}` : ''}`);
  }
  return lines.join('\n');
}

export const REPLY_FORMAT = `Answer with ONE JSON object and nothing else (a \`\`\`json fence is fine):
{
  "explanation": "one or two plain sentences saying what you built or changed",
  "circuit": {                       // only when the request needs parts or wiring
    "name": "short title",
    "parts": [ {"id":"u1","device":"esp32_devkit","label":"U1"}, {"id":"r1","type":"resistor","props":{"resistance":330}} ],
    "nets": [ {"name":"gnd","pins":[["u1","gnd"],["r1","b"],["d1","k"]]} ]
  },
  "code": [                          // only when a microcontroller or FPGA needs a program
    {"target":"u1","language":"c","source":"void setup(){...}\\nvoid loop(){...}"}
  ]
}
"language" is "c", "asm", "python" (MicroPython, for microcontroller boards) or "verilog" (FPGA only).`;

export const RULES = `Rules for the circuit:
- Describe parts and nets only. Never give coordinates or wires: the app places the parts and draws the wires.
- A net lists every pin that is joined together. A pin may be in ONE net only; put all pins of one signal in the same net.
- Use only the part ids, "type"/"device" names, pin ids and settings from the part reference. Pin ids are exact (lower case).
- Every circuit needs a ground reference: join ground pins in one net (the "ground" part's pin "gnd" or a board's gnd pin).
- Supply parts: "battery" or "dc_source" pins pos/neg (check the reference). Boards that make their own rails have 3v3/5v/gnd pins; the bare "esp32_wroom32" module has NO regulator and needs 3.0-3.6 V on its "vdd" pin.
- Give each LED a series resistor (about 220-1000 ohm). Add pull-ups where a bus needs them.
- Use parts that exist; if something is missing, use the nearest basic part and say so in "explanation".

Rules for microcontroller code (language "c", Arduino style, runs on a small 32-bit integer compiler):
- int, float, char, bool, arrays (up to 2D), enum, struct (also typedef struct), switch, function macros and a basic String (literals, +, +=, ==, !=, length(), print, String(number)). Classes work, but without inheritance or virtual. No double, no typedef of plain types, no & references or address-of.
- Libraries (#include them): Wire, Servo, LiquidCrystal_I2C, SPI, EEPROM, DHT, Stepper, OneWire, DallasTemperature, IRremote (IrReceiver). No others; bit-bang other buses with digitalWrite/digitalRead.
- Interrupts: attachInterrupt(digitalPinToInterrupt(pin), handler, RISING/FALLING/CHANGE). They are polled between statements and during delay(), so very short pulses can be missed.
- Available: pinMode, digitalWrite, digitalRead, analogRead, analogWrite, delay, delayMicroseconds, millis, micros, map, constrain, min, max, abs, Serial.begin/print/println/available/read/parseInt/readString/readStringUntil, sprintf, sqrt, pow, random, tone, noTone, pulseIn, shiftOut, HIGH, LOW, INPUT, OUTPUT, INPUT_PULLUP, LED_BUILTIN.
- Pin names are the ones printed on the board's pin labels, for example D13, A0, PA8, IO23, P1_0 (or plain numbers on Arduino boards).
- Write setup() and loop(). Print progress with Serial.println so the user can follow it in the Console tab.
Rules for MicroPython (language "python"), when the user asks for Python or the current code is Python; otherwise use C:
- A subset that is translated for the board: machine (Pin, PWM, ADC) and time (sleep, sleep_ms, sleep_us, ticks_ms). Import what you use; do not use other modules or Arduino functions.
- Write a top-level script with a "while True:" loop (no setup()/loop()). Print progress with print().
- Pin(13, Pin.OUT) or Pin("D13", Pin.OUT), using the board's pin numbers or labels.
Rules for FPGA code (language "verilog"): one module; supports always/always_ff/always_comb blocks, assign, casez, generate, tasks, logic, typedef enum, packed structs, case, for loops, functions, memories, module instances, parameters and initial blocks; vectors up to 53 bits; top-level port names that match pin ids bind straight to those pins.`;

export function buildSystemPrompt(): string {
  return `You are the circuit and firmware assistant inside Eleclyra, a browser electronics simulator. The user describes what they want; you answer by building or changing a circuit and writing code for its microcontrollers or FPGAs.

${RULES}

${REPLY_FORMAT}

# Part reference
${buildPartReference()}`;
}

export interface AiRequestContext {
  request: string;
  /** Current circuit, when the user wants it changed rather than replaced */
  current?: { spec: AiCircuitSpec; code: AiCodeEdit[] };
  /** Id of the selected microcontroller or FPGA, used when the request is only about code */
  target?: string;
  mode: 'circuit' | 'code';
}

export function buildUserMessage(ctx: AiRequestContext): string {
  const parts: string[] = [];
  if (ctx.mode === 'code') {
    parts.push(
      `Write or change the program for part "${ctx.target ?? ''}" only. Answer with "code" for that target and no "circuit".`,
    );
  } else if (ctx.current && ctx.current.spec.parts.length > 0) {
    parts.push('Change the current circuit as asked and return the COMPLETE new circuit (all parts and all nets).');
  } else {
    parts.push('Build a new circuit for this request.');
  }
  if (ctx.current && ctx.current.spec.parts.length > 0) {
    parts.push(`Current circuit:\n${JSON.stringify(ctx.current.spec)}`);
    if (ctx.current.code.length > 0) {
      parts.push(`Current code:\n${JSON.stringify(ctx.current.code)}`);
    }
  }
  parts.push(`Request:\n${ctx.request}`);
  return parts.join('\n\n');
}
