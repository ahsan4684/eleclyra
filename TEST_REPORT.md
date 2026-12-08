# Eleclyra Automated Test Report

- **Generated:** 2026-12-08T12:48:43.849Z
- **Overall Result:** ✅ ALL CHECKS PASSED
- **Total Duration:** 179.93s (Timeouts: 5s Unit / 20s E2E)
- **TypeScript (`tsc -b`):** ✅ Passed
- **Vitest Unit & Registry Sweep:** 1419 / 1419 passed (✅ Passed)
- **Playwright E2E Suite:** 17 / 17 passed (✅ Passed)
- **Component Registry Coverage:** 88 / 88 core archetypes + 828 curated named parts across 178 categories verified

---

## Local Catalog Inventory by Category

| Category Family | Curated Named Parts | Representative Parts Verified |
| :--- | :---: | :--- |
| Microcontrollers (ESP32 / AVR / RP2040 / STM32 / PIC / 8051 / MSP430 / RV32) | 18 | `ESP32-DEVKIT-V1`, `ESP32-S3-DEVKITC`, `ESP32-C3-MINI`, `ESP8266-NODEMCU`, `ATMEGA328P-UNO`, `ARDUINO-NANO`, +12 more |
| FPGAs & Programmable Logic (iCE40 / Artix-7 / Cyclone IV / Generic) | 4 | `ICE40UP5K-SG48`, `XC7A35T-BASYS3`, `EP4CE6E22C8N`, `VERILOG-FPGA` |
| Sensors & Input Modules (HC-SR04 / DHT / PIR / IMU / ACS712 / Gas / Keypad) | 16 | `HC-SR04`, `DHT11`, `DHT22-AM2302`, `HC-SR501-PIR`, `TCRT5000`, `TCRT5900`, +10 more |
| Motor Drivers & Displays (L298N / DRV8825 / A4988 / OLED / LCD / NeoPixel) | 10 | `L298N-MOD`, `L293DNE`, `DRV8825`, `A4988`, `MD10C-CYTRON`, `5161AS-7SEG`, +4 more |
| Power Regulators & Analog ICs (78xx / LM317 / Buck / 555 / Op-Amp / ADC / DAC) | 15 | `LM7805CT`, `LM7812CT`, `AMS1117-3.3`, `LM317T`, `LM2596S-5.0`, `MT3608`, +9 more |
| Named Semiconductors & Discrete Passives (IRFZ44N / BC547 / Caps / Thermistors) | 10 | `IRFZ44N`, `BC547B`, `MLCC-100N`, `CAP-ELEC-100U`, `CAP-TANT-10U`, `CAP-FILM-1U`, +4 more |
| 74xx & 40xx Digital Logic ICs (Gates / Shift Registers / Counters / Buffers) | 12 | `74HC00`, `74HC04`, `74HC08`, `74HC32`, `74HC86`, `74HC595`, +6 more |
| Second-Wave Named Parts (`namedPartsExtra.ts`: diodes, LEDs, BJTs/FETs, op-amps, regulators, converters, logic, batteries, motors, speakers, protection…) | 743 | `LM35DZ`, `TMP36GZ`, `LM386N-1`, `INA169`, `CR2032`, `IRF520N`, `BC337-40`, `LM324N`, `LM1117-3.3`, `MG996R`, `SPK-8R-3W`, +732 more |
| Core Simulation Archetypes (`COMPONENT_CATALOG`) | 88 | All base passive, active, digital, MCU, FPGA, motor & protection archetypes |
| Taxonomy Subcategories (`CATALOG_TAXONOMY`) | 178 | + 10,000+ E12/E24/E96 SMD/Axial passive & discrete variants indexed in FlexSearch |

---

## Wiring & UI Checklist

| Verification Item | Status | Evidence / Method |
| :--- | :---: | :--- |
| TypeScript Strict Build (`tsc -b`) | ✅ | 5.95s |
| Real Mouse Pin-to-Pin Wiring (DC Source -> Resistor -> GND) | ✅ | Playwright `a)` (`page.mouse.move` + `click`) |
| Netlist Snapping & Electrical Net Merging (`net_gnd`, `net_1`) | ✅ | Playwright `a)` (`window.__ELECLYRA_TEST__`) |
| Live Non-Zero Resistor Current Simulation on Play | ✅ | Playwright `a)` (`MNA > 15mA @ 5V/220Ω`) |
| Wire Break Selection & Current Drop to `0A` | ✅ | Playwright `b)` (Select wire + `Delete`) |
| UI Component Sweep (87 Parts via FlexSearch + Virtualized Palette) | ✅ | Playwright `c1)..c6)` (`0` console/render errors) |
| Parametric Physics & 120+ Category FlexSearch (<10ms) + KiCad External Binder | ✅ | Vitest `parametric-models.test.ts` + Playwright `d2)` |
| Mandatory Named Parts Search & Physics Audit (`esp32`, `hc-sr04`, `l298n`, `74hc595`, ...) | ✅ | Vitest `required-parts.test.ts` (828 curated named parts) + Playwright `d2)` |
| Protocol Sensors: real I2C / SPI / 1-Wire targets (BMP280/BME280, MPU6050, DS3231, AT24Cxx, PCF8574, BH1750, LM75, ADS1115, INA219, MCP4725, MAX6675/31855, MCP3008, DS18B20, DHT11/22) | ✅ | Vitest `protocol-devices.test.ts` (bit-banging bus master, CRC vectors, Bosch integer-algorithm round trips) |
| Protocol Co-Simulation: RV32 firmware ↔ protocol targets through MNA (3 preset labs, live prop edits, NACK on missing part, DAC→ADC analog loopback) | ✅ | Vitest `protocol-cosim.test.ts` (UART output of real firmware is the assertion) |
| Oscilloscope Live Wire Probe & Non-Flat Waveform Capture | ✅ | Playwright `d1)` (`Vpp > 0.8V`) |
| Infinite Canvas Pan (`Space+Drag`) & Cursor Zoom (`Wheel`) | ✅ | Playwright `d1)` (Camera `panX` & `zoom` delta) |
| Microcontroller Execution (`Compile & Run` RV32 WASM + AVR/RP2040) | ✅ | Playwright `d1)` + Vitest MCU suites |
| FPGA Verilog RTL Synthesis & Live Mixed-Signal Execution | ✅ | Playwright `d1)` + Vitest FPGA suite |
| Custom IC Studio Create, Export & Re-Import (`.ic.json`) | ✅ | Playwright `d2)` + Vitest Custom IC suite |
| Schematic Save & Reload Restore (`.circuit.json`) | ✅ | Playwright `d2)` + Vitest schema & sweep suites |

---

## Component Coverage Table (88 Components)

Every entry registered in `COMPONENT_CATALOG` (`src/engine/catalog.ts`) is verified both headless (metadata, unique IDs/pins, 50-timestep MNA+mixed-signal simulation with zero NaN/Infinity, and `.circuit.json` round-trip) and via real Playwright browser interaction.

| # | Type | Component | Category | 50-Step Sim & Schema | UI Interaction | Status |
| :---: | :--- | :--- | :--- | :---: | :---: | :---: |
| 1 | `ground` | Ground Reference (`GND`) | power | ✅ Pass | ✅ Pass | ✅ |
| 2 | `dc_source` | DC Voltage Source (`VCC`) | power | ✅ Pass | ✅ Pass | ✅ |
| 3 | `func_gen` | Function Generator (`AC GEN`) | power | ✅ Pass | ✅ Pass | ✅ |
| 4 | `resistor` | Resistor (`RES`) | passive | ✅ Pass | ✅ Pass | ✅ |
| 5 | `potentiometer` | Potentiometer (`POT`) | passive | ✅ Pass | ✅ Pass | ✅ |
| 6 | `capacitor` | Capacitor (`CAP`) | passive | ✅ Pass | ✅ Pass | ✅ |
| 7 | `inductor` | Inductor (`IND`) | magnetics | ✅ Pass | ✅ Pass | ✅ |
| 8 | `switch_spst` | Toggle Switch (`SW`) | passive | ✅ Pass | ✅ Pass | ✅ |
| 9 | `pushbutton` | Tactile Pushbutton (`BTN`) | passive | ✅ Pass | ✅ Pass | ✅ |
| 10 | `relay` | SPDT Relay (`RLY`) | passive | ✅ Pass | ✅ Pass | ✅ |
| 11 | `diode` | Silicon Diode (`1N4148`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 12 | `led` | Light Emitting Diode (`LED`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 13 | `zener` | Zener Diode (`ZENER`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 14 | `npn_bjt` | NPN Transistor (`2N2222`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 15 | `pnp_bjt` | PNP Transistor (`2N3906`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 16 | `nmos` | N-Channel MOSFET (`2N7000`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 17 | `pmos` | P-Channel MOSFET (`BS250`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 18 | `opamp` | Operational Amplifier (`OPAMP`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 19 | `clock` | Digital Clock (`CLK`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 20 | `logic_in` | Logic Switch (`BIT`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 21 | `logic_probe` | Logic Probe (`PROBE`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 22 | `gate_and` | AND Gate (`AND`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 23 | `gate_nand` | NAND Gate (`NAND`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 24 | `gate_or` | OR Gate (`OR`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 25 | `gate_nor` | NOR Gate (`NOR`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 26 | `gate_xor` | XOR Gate (`XOR`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 27 | `gate_not` | Inverter (NOT) (`NOT`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 28 | `dff` | D Flip-Flop (`DFF`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 29 | `jkff` | JK Flip-Flop (`JKFF`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 30 | `counter4` | 4-Bit Binary Counter (`CNT4`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 31 | `mux4` | 4:1 Multiplexer (`MUX4`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 32 | `seven_seg` | 7-Segment Display (`7-SEG`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 33 | `lcd_16x2` | 16×2 Character LCD (`LCD16x2`) | digital | ✅ Pass | ✅ Pass | ✅ |
| 34 | `fpga` | EleclyraFPGA ICE-64 (`FPGA`) | programmable | ✅ Pass | ✅ Pass | ✅ |
| 35 | `mcu_rv32` | EleclyraUno RV32 (WASM) (`RV32 MCU`) | programmable | ✅ Pass | ✅ Pass | ✅ |
| 36 | `mcu_avr` | ATmega328P (AVR8) (`AVR UNO`) | programmable | ✅ Pass | ✅ Pass | ✅ |
| 37 | `mcu_rp2040` | RP2040 Pico (ARM M0+) (`RP2040`) | programmable | ✅ Pass | ✅ Pass | ✅ |
| 38 | `custom_ic` | Custom IC (`IC`) | custom | ✅ Pass | ✅ Pass | ✅ |
| 39 | `current_source` | DC Current Source (`ISRC`) | power | ✅ Pass | ✅ Pass | ✅ |
| 40 | `battery` | Battery Cell (Rechargeable) (`BAT`) | power | ✅ Pass | ✅ Pass | ✅ |
| 41 | `solar_cell` | Photovoltaic Solar Cell (`PV`) | power | ✅ Pass | ✅ Pass | ✅ |
| 42 | `fuse` | Cartridge Fuse (I²t) (`FUSE`) | protection | ✅ Pass | ✅ Pass | ✅ |
| 43 | `ptc_fuse` | PTC Resettable Polyfuse (`PTC`) | protection | ✅ Pass | ✅ Pass | ✅ |
| 44 | `breaker` | Circuit Breaker (Resettable) (`CB`) | protection | ✅ Pass | ✅ Pass | ✅ |
| 45 | `tvs_diode` | TVS Surge Suppressor (`TVS`) | protection | ✅ Pass | ✅ Pass | ✅ |
| 46 | `ldr` | Photoresistor (LDR) (`LDR`) | passive | ✅ Pass | ✅ Pass | ✅ |
| 47 | `thermistor` | Thermistor (NTC/PTC) (`THERM`) | passive | ✅ Pass | ✅ Pass | ✅ |
| 48 | `varistor` | Metal Oxide Varistor (MOV) (`MOV`) | passive | ✅ Pass | ✅ Pass | ✅ |
| 49 | `res_array` | 4x Resistor Network (`RN4`) | passive | ✅ Pass | ✅ Pass | ✅ |
| 50 | `transformer` | Step-Up/Down Transformer (`XFMR`) | magnetics | ✅ Pass | ✅ Pass | ✅ |
| 51 | `transformer_ct` | Center-Tap Transformer (`CT-XF`) | magnetics | ✅ Pass | ✅ Pass | ✅ |
| 52 | `coupled_inductor` | Coupled Inductor / Choke (`CM-CH`) | magnetics | ✅ Pass | ✅ Pass | ✅ |
| 53 | `solenoid` | Electromagnetic Solenoid (`SOL`) | magnetics | ✅ Pass | ✅ Pass | ✅ |
| 54 | `photodiode` | Photodiode (`PD`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 55 | `varactor` | Varactor Tuning Diode (`VCAP`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 56 | `tunnel_diode` | Tunnel (Esaki) Diode (`TD`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 57 | `bridge_rectifier` | Full-Wave Bridge Rectifier (`BRG`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 58 | `darlington_npn` | Darlington NPN (TIP122) (`DARL`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 59 | `nmos_depletion` | Depletion-Mode NMOS (`DNMOS`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 60 | `jfet_n` | N-Channel JFET (`JFET`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 61 | `igbt` | Insulated Gate Bipolar (IGBT) (`IGBT`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 62 | `scr` | Silicon Controlled Rectifier (`SCR`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 63 | `triac` | TRIAC AC Switch (`TRIAC`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 64 | `diac` | DIAC Bidirectional Trigger (`DIAC`) | semiconductor | ✅ Pass | ✅ Pass | ✅ |
| 65 | `comparator` | Analog Comparator (Hysteresis) (`COMP`) | analog_ic | ✅ Pass | ✅ Pass | ✅ |
| 66 | `inamp` | Instrumentation Amplifier (`INA`) | analog_ic | ✅ Pass | ✅ Pass | ✅ |
| 67 | `timer_555` | NE555 Precision Timer IC (`555`) | analog_ic | ✅ Pass | ✅ Pass | ✅ |
| 68 | `ldo_reg` | LDO Linear Voltage Regulator (`LDO`) | analog_ic | ✅ Pass | ✅ Pass | ✅ |
| 69 | `buck_conv` | Step-Down Buck Converter (`BUCK`) | analog_ic | ✅ Pass | ✅ Pass | ✅ |
| 70 | `boost_conv` | Step-Up Boost Converter (`BOOST`) | analog_ic | ✅ Pass | ✅ Pass | ✅ |
| 71 | `charge_pump` | Charge Pump Doubler/Inverter (`CPUMP`) | analog_ic | ✅ Pass | ✅ Pass | ✅ |
| 72 | `adc_ic` | 4-Bit Flash/SAR ADC IC (`ADC`) | analog_ic | ✅ Pass | ✅ Pass | ✅ |
| 73 | `dac_ic` | 4-Bit R-2R Buffered DAC (`DAC`) | analog_ic | ✅ Pass | ✅ Pass | ✅ |
| 74 | `digipot` | Digital Potentiometer (`DPOT`) | analog_ic | ✅ Pass | ✅ Pass | ✅ |
| 75 | `xtal_osc` | Crystal Oscillator Module (`XTAL`) | analog_ic | ✅ Pass | ✅ Pass | ✅ |
| 76 | `pll` | PLL Frequency Multiplier (`PLL`) | analog_ic | ✅ Pass | ✅ Pass | ✅ |
| 77 | `dip_switch4` | 4-Channel DIP Switch (`DIP4`) | interface | ✅ Pass | ✅ Pass | ✅ |
| 78 | `rotary_switch` | 4-Position Rotary Selector (`ROT`) | interface | ✅ Pass | ✅ Pass | ✅ |
| 79 | `keypad_4x4` | 4x4 Matrix Keypad (`KEY16`) | interface | ✅ Pass | ✅ Pass | ✅ |
| 80 | `pull_bus` | 4-Line Pull-Up/Down Array (`PULL4`) | interface | ✅ Pass | ✅ Pass | ✅ |
| 81 | `level_shifter` | Bidirectional Level Shifter (`LVL`) | interface | ✅ Pass | ✅ Pass | ✅ |
| 82 | `buffer_tristate` | Tri-State Bus Buffer (`TRIBUF`) | interface | ✅ Pass | ✅ Pass | ✅ |
| 83 | `optocoupler` | Phototransistor Optocoupler (`OPTO`) | interface | ✅ Pass | ✅ Pass | ✅ |
| 84 | `transceiver_bus` | RS-485 / CAN / RS-232 Transceiver (`XCVR`) | interface | ✅ Pass | ✅ Pass | ✅ |
| 85 | `usb_uart` | USB-to-UART Bridge (`USB`) | interface | ✅ Pass | ✅ Pass | ✅ |
| 86 | `dc_motor` | Brushed DC Motor (`M-DC`) | motor | ✅ Pass | ✅ Pass | ✅ |
| 87 | `stepper_motor` | Bipolar Stepper Motor (`STEP`) | motor | ✅ Pass | ✅ Pass | ✅ |
| 88 | `servo_motor` | PWM Servo Actuator (`SERVO`) | motor | ✅ Pass | ✅ Pass | ✅ |

---

## Suite Execution Breakdown

### Vitest Engine & Schema Suites

| Suite File | Result | Passed | Duration |
| :--- | :---: | :---: | :---: |
| `src/canvas/router.test.ts` | ✅ Passed | 2 / 2 | 3ms |
| `src/types/circuit.test.ts` | ✅ Passed | 1 / 1 | 8ms |
| `src/view3d/helpers.test.ts` | ✅ Passed | 8 / 8 | 10ms |
| `tests/engine/all-components.test.ts` | ✅ Passed | 90 / 90 | 1909ms |
| `tests/engine/board-pinouts.test.ts` | ✅ Passed | 15 / 15 | 164ms |
| `tests/engine/catalog-wave3.test.ts` | ✅ Passed | 139 / 139 | 1275ms |
| `tests/engine/catalog-wave4.test.ts` | ✅ Passed | 12 / 12 | 136ms |
| `tests/engine/dmm.test.ts` | ✅ Passed | 13 / 13 | 1728ms |
| `tests/engine/more-parts.test.ts` | ✅ Passed | 16 / 16 | 1108ms |
| `tests/engine/parametric-models.test.ts` | ✅ Passed | 6 / 6 | 964ms |
| `tests/engine/protocol-cosim.test.ts` | ✅ Passed | 9 / 9 | 11871ms |
| `tests/engine/protocol-devices.test.ts` | ✅ Passed | 35 / 35 | 1007ms |
| `tests/engine/required-parts.test.ts` | ✅ Passed | 950 / 950 | 4938ms |
| `tests/security/importers.test.ts` | ✅ Passed | 16 / 16 | 80ms |
| `tests/security/sandbox.test.ts` | ✅ Passed | 22 / 22 | 40ms |
| `tests/security/server.test.ts` | ✅ Passed | 19 / 19 | 10ms |
| `src/engine/customIc/customIc.test.ts` | ✅ Passed | 5 / 5 | 65ms |
| `src/engine/analyzer/analyzer.test.ts` | ✅ Passed | 4 / 4 | 6ms |
| `src/engine/digital/digital.test.ts` | ✅ Passed | 6 / 6 | 45ms |
| `src/engine/mna/mna.test.ts` | ✅ Passed | 9 / 9 | 27ms |
| `src/engine/mcu/mcu.test.ts` | ✅ Passed | 3 / 3 | 34ms |
| `src/engine/mcu/pluggable.test.ts` | ✅ Passed | 5 / 5 | 308ms |
| `src/engine/mcu/registerMaps.test.ts` | ✅ Passed | 4 / 4 | 191ms |
| `tests/workbench/workbench.test.ts` | ✅ Passed | 16 / 16 | 70ms |
| `src/engine/fpga/fpga.test.ts` | ✅ Passed | 4 / 4 | 152ms |
| `src/engine/worker/presets.test.ts` | ✅ Passed | 10 / 10 | 1387ms |

### Playwright Browser E2E Scenarios

| Scenario | Result | Duration |
| :--- | :---: | :---: |
| 2D/3D switch: toolbar, keyboard shortcuts, 2D loop pauses, state survives the round-trip | ✅ Passed | 10.63s |
| every one of the 88 archetypes + 51 named catalog parts renders a 3D model without errors | ✅ Passed | 26.73s |
| select, drag-to-move, undo and live LED state in 3D | ✅ Passed | 15.51s |
| place a part on the 3D board, then click-toggle a switch and an input bit | ✅ Passed | 11.29s |
| new second-wave parts are placeable from the palette and get matching 3D models | ✅ Passed | 12.83s |
| Register Inspector shows live ATmega328P SFRs, decodes bits, searches and switches radix | ✅ Passed | 3.80s |
| Switching presets swaps the CPU core (AVR demo no longer runs on a stale RV32 core) | ✅ Passed | 1.22s |
| a) Real Mouse Wiring Test: wires DC Source + Resistor + GND into valid nets and simulates non-zero current | ✅ Passed | 3.86s |
| b) Wire Break Test: selects and deletes one live wire via mouse/keyboard and asserts current drops to 0A | ✅ Passed | 4.21s |
| c1) Component UI Placement Sweep (Batch 1/6): searches, places, rotates (R), moves, undoes, redoes, and deletes with 0 errors | ✅ Passed | 9.36s |
| c2) Component UI Placement Sweep (Batch 2/6): searches, places, rotates (R), moves, undoes, redoes, and deletes with 0 errors | ✅ Passed | 9.05s |
| c3) Component UI Placement Sweep (Batch 3/6): searches, places, rotates (R), moves, undoes, redoes, and deletes with 0 errors | ✅ Passed | 9.74s |
| c4) Component UI Placement Sweep (Batch 4/6): searches, places, rotates (R), moves, undoes, redoes, and deletes with 0 errors | ✅ Passed | 9.47s |
| c5) Component UI Placement Sweep (Batch 5/6): searches, places, rotates (R), moves, undoes, redoes, and deletes with 0 errors | ✅ Passed | 9.49s |
| c6) Component UI Placement Sweep (Batch 6/6): searches, places, rotates (R), moves, undoes, redoes, and deletes with 0 errors | ✅ Passed | 8.36s |
| d1) Simulation Features Check: Oscilloscope probe waveform, Pan/Zoom, MCU/FPGA live execution | ✅ Passed | 4.30s |
| d2) Catalog Search (esp32, hc-sr04, 4.7k), 120+ Tree, Custom IC .ic.json, and Save/Reload .circuit.json | ✅ Passed | 3.99s |
