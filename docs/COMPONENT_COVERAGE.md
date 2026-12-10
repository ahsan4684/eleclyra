# Component coverage

This is an audit of the library against the top-level families a distributor (DigiKey / Mouser) uses.
It is **not** every part in the world. Distributors list millions of orderable numbers; this library has
786 curated named parts, 147 named devices with their own pinout, and about 11,700 searchable entries
(most of them generated passive values). Anything not listed under "gaps" may still be missing.

## Fidelity levels

| Level | Meaning |
|---|---|
| Device model | Own pinout and its own transfer function, truth table or bus protocol |
| Archetype | A generic physics model (diode, MOSFET, op-amp, LDO ...) with typical datasheet parameters |
| Simplified | Present and wired up, but noticeably less than the real part (listed below) |

Archetype parts do not model package parasitics, temperature drift, noise, bandwidth or most
absolute-maximum ratings unless the archetype says so.

## Family by family

| Distributor family | Covered | Level | Main gaps |
|---|---|---|---|
| Resistors, potentiometers, trimmers | E-series values, wirewound, shunts, arrays, NTC/PTC/LDR, heaters and lamps | Archetype | Lamp cold inrush, heater thermal mass, varistor-style specialty resistors |
| Capacitors | MLCC, electrolytic, tantalum, film, mica, supercap, trimmer | Archetype | DC-bias derating, dielectric absorption |
| Inductors, transformers, ferrites | Chokes, power inductors, beads, common-mode, mains and centre-tapped transformers | Archetype | Multi-winding SMPS transformers, current transformers, core loss |
| Circuit protection | Fuses, PTC, breakers, TVS, MOV, inrush NTC | Archetype | GDTs, eFuse ICs, RCDs |
| Diodes, bridges, LEDs | Rectifier, Schottky, signal, zener series, TVS, bridges, indicator/IR/UV/power LEDs | Archetype | Reverse recovery, SiC diodes, RGB multi-die LEDs (except WS2812B) |
| Transistors, thyristors | NPN, PNP, Darlington, N/P/depletion MOSFET, JFET N, IGBT, SCR, TRIAC, DIAC | Archetype | P-channel JFETs, GaN/SiC devices, dual-transistor arrays, UJT/PUT |
| Op-amps, comparators, in-amps | Common single parts | Archetype | Dual/quad packages are one channel per symbol; GBW, slew rate, offset not modelled |
| Linear and switching regulators | Fixed LDOs, 78xx, LM317, TL431 (device), buck, boost, charge pump | Mixed | Negative regulators (79xx, LM337), isolated converters, controller-plus-external-FET designs |
| Power management ICs | Reset supervisors, watchdogs, load switches, gate drivers, current-sense amps, TP4056 charger, ULN2003/2803, LM3914/15 | Device | Dead time and propagation delay in gate drivers, battery gauges, BMS/balancers, ideal-diode and USB-PD controllers, constant-current LED drivers |
| Analog switches and multiplexers | CD4066, 4051, 4052, 4053, 74HC4067 | Device | Charge injection, bandwidth, signal-range clipping, DG4xx / precision switches, I2C bus multiplexers |
| Logic | Gates; 74HC74/161/163/193/393/164/573/574/151/85/283/125, CD4013/4040/4094/4511/4538, 74LS47, TPIC6B595, 595/165/138/244/245, CD4017/4026 | Mixed | Basic gates are one gate per symbol (no quad 74HC00 package, no 3/4-input gates); 74HC165 has 4 parallel inputs, 244/245 have 4 bits, CD4017 exposes Q0-Q5; JK parts are one flip-flop; CD4060, 74HC4017, CD4543, encoders (148), ALUs are missing |
| Memory | I2C EEPROM/FRAM; SPI NOR flash (W25Q), EEPROM, SRAM, FRAM | Device | Contents are lost when the simulation is reset; no QSPI, parallel SRAM/EPROM, NAND, SD cards, Microwire (93C46); flash/EEPROM write-protect and HOLD pins |
| Data converters | ADS1115, MCP3008, PCF8591, MCP4725, MCP4921, HX711, generic ADC/DAC | Device / Archetype | Most other ADC/DAC families, audio codecs, I2S |
| Timing | 555/556, crystals/oscillators, PLL, DS3231, monostable | Mixed | DS1307, PCF8563, Si5351 programming |
| Interface ICs | RS-485, RS-232, CAN, USB-UART, level shifters, MCP23017, PCF8574 | Mixed | MCP23017 interrupts and BANK=1; Ethernet, USB host/device PHYs, LIN, IO-Link, isolators |
| Sensors | Temperature (analog, I2C, SPI, 1-Wire, current output), humidity, pressure (BMP/BME, MPX), light, distance, IMU, gas, hall, current, load cell, soil, IR | Device / Simplified | VL53L0X only acknowledges its address; magnetometers, colour, particulate, CO2, encoders other than KY-040 |
| Displays | LED, 7-segment, HD44780, WS2812B, 8x8 matrix | Mixed | SSD1306 and the I2C LCD backpack only acknowledge their address; TFT, e-paper, HD44780 8-bit mode, MAX7219 register decoding beyond the shift register |
| Switches, relays | SPST, pushbutton, DIP, rotary, keypad, SPDT relays, relay module, SSR | Mixed | DPDT/latching relays; the SSR turns off immediately rather than at current zero |
| Motors and drivers | DC, gear, fan, stepper, servo, solenoid; L298N, L293D, TB6612, DRV8833, BTS7960, A4988, DRV8825, MD10C | Mixed | Three-phase BLDC motors and drivers, microstepping, driver current limiting and thermal shutdown |
| Connectors | Screw terminals (2-4), pin headers (4/6/8) as 5 mOhm pass-throughs | Device | USB, barrel jacks, D-sub, RJ45, FPC, card edge: effectively the whole connector catalogue |
| Test instruments | Probes, function generator, DMM | Mixed | Bench supply with current limit, electronic load |
| Microcontrollers and FPGAs | AVR on avr8js, RP2040 on rp2040js, Verilog FPGAs | Mixed | ESP32, STM32, ESP8266, PIC, 8051, MSP430 and Teensy boards run on the RV32 core with their pinout, not their own instruction sets or peripherals; smaller AVRs share a larger AVR profile; no Wi-Fi/BLE radio |
| RF, wireless, optoelectronic modules | None beyond IR receiver/emitters and optocouplers | - | Radio modules (nRF24, LoRa, GSM, GPS), antennas, mixers, RF amplifiers, fibre |
| Mechanical, thermal, cable | Not modelled | - | Heatsinks, enclosures, wire gauges |

## Added in wave 4 (these override the "missing" cells above)

- **Complete logic chips, real DIP-14 pinouts:** 74HC00/02/04/08/14/32/86, CD4001/4011/4069. 74HC165, 74HC244, 74HC245 and CD4017 now have all their pins.
- **Connectors:** pin headers 1x2 to 1x40, IDC 2x5, JST-XH, DE-9, RJ45, USB-C and Micro-USB breakouts, 3.5 mm audio, SMA. Contacts are plain terminals.
- **Power:** USB 5 V charger, DC wall adapter, 7905/7912/7915 and LM337 negative regulators.
- **Motors:** three-phase winding model (no rotor motion) and the DRV8313 triple half-bridge.
- **Radio and GPS:** NEO-6M sends real NMEA sentences. HC-05, nRF24L01+, SX1278, RC522, SIM800L and 433 MHz modules have correct pins and supply current only: **their radio links are not simulated**.
- **Boards:** every development board shows its full physical header pinout; ESP-01 added.

## Added in wave 5

- **Verilog (FPGA and custom ICs):** part-selects with parameter bounds (`a[W-2:0]`), `[i +: w]`, memories (`reg [34:0] q [0:7]`, up to 4096 words), `function`s with locals, `for` loops (1024 iterations at most), and module instances with `#(.P(v))` overrides (flattened). Vectors up to 53 bits are exact. Not supported: recursion, `generate`, positional parameter overrides, `initial` blocks.
- **SPI memories (W25Q, 25LC, FM25, 23LC):** /WP and /HOLD pins (weak pull-ups), block-protect bits that really block program and erase, hardware write-protect of the status register, and a preload at any hex address from hex bytes or text.
- **ESP32-WROOM-32:** the bare module with its 38 datasheet pins plus ground pad; it has no regulator, so 3V3 (pin 2) is a supply input and it stays off outside 2.7-3.9 V. The DevKit still exists.
- **Olimex iCE40HX8K-EVB:** 3V3/GND pins, clock, two buttons, two LEDs and four GPIO headers with their first 8 positions each. Header pins are named by position (`g1_1`), not by FPGA ball, and the supply pins do not gate the logic.
- **Firmware:** `const char *` parameters, locals, globals and string arrays print as text with `Serial.print`.
- **Auto-router:** tall designs are split into columns automatically; each side of the gap between two columns has its own trunk zone, so nets cannot merge across columns.
- **More Verilog and C:** replication `{N{x}}` with a parameter count, character and string literals (`"B"`, `"\n"`, up to 6 characters, read as ASCII numbers), and C casts such as `(char)c`, `(uint8_t)x`, `(int8_t)x`.
- **Olimex iCE40HX8K-EVB:** all 40 positions of GPIO1-GPIO4 (`g1_5` is pin 5 of GPIO1), 5 V input on VIN. Positions are not matched to FPGA balls, and the real headers' power positions are plain I/O here.
- **Clock part:** the nominal frequency goes up to 100 MHz with a "slow-down" factor N: the clock runs at frequency / N so the simulation can follow it.

### Board pin limits

- Arduino Mega pins 14-53 and A6-A15 are wireable but not driven (the emulator core is an ATmega328P); Leonardo uses the same core.
- Nucleo-64 shows the Arduino headers, not the Morpho headers.
- Reset, boot, oscillator, VIN and AREF pins are wireable but have no electrical function.
- ESP32-S3 IO35, IO36, IO37, IO46 and PIC RE2 cannot be driven (32-bit port).
- Independent PWM only on firmware bits 0-15; higher bits share a duty register with bit minus 16.

## Notes on the wave-3 device models

- Logic parts need a supply (at least 1.5 V) between VCC and GND; without it the outputs float.
- Unused asynchronous controls (preset, clear, load, reset) have a weak pull-up so an unwired pin is
  inactive. Output enables and other inputs behave like floating inputs reading low.
- CD4538 timing comes from the `rExt` / `cExt` properties, not from parts wired to the pins.
- Supervisor, watchdog and monostable delays resolve to the simulation step.

## Where things live

- Definitions: `src/engine/wave3Devices.ts`, `src/engine/builtinDevices.ts`
- Behaviour: `src/engine/models/wave3Digital.ts`, `wave3Analog.ts`, `src/engine/protocol/devices/`
- Parts and taxonomy: `src/catalog/namedParts*.ts`, `taxonomy.ts`
- Tests: `tests/engine/catalog-wave3.test.ts`
