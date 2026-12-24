# Eleclyra

Eleclyra is a free electronics lab that runs in your web browser: build circuits in 2D or 3D and watch them work.
Wire resistors, LEDs, chips, sensors and boards such as Arduino, ESP32 and STM32 on their real pins, and write code for them.
Measure with a multimeter and oscilloscope, or solder your own board on the virtual workbench.
It is still being built, so some parts are simplified and you may find mistakes.
**Please try it and tell me what is broken or what should change:** [open an issue](../../issues).

## Try it

**Open it in your browser: <https://ahsan4684.github.io/eleclyra/>**

To run it on your own computer instead, you need [Node.js](https://nodejs.org) 22 or newer.

```bash
git clone https://github.com/ahsan4684/eleclyra.git
cd eleclyra
npm install
npm run dev
```

Then open the address it prints (usually http://localhost:5173). When you report a bug, say what you did, what you expected and what happened; a screenshot or a saved `.circuit.json` helps a lot.

---

## Key Capabilities

- **True MNA Analog + Nonlinear Physics (`src/engine/mna/`)**:
  - Sparse-friendly LU-factored Modified Nodal Analysis (`G · V = I`) with Backward-Euler reactive integration for capacitors and inductors.
  - Damped Newton-Raphson solver for Shockley diodes/LEDs/Zeners, Ebers-Moll NPN/PNP BJTs, Shichman-Hodges NMOS/PMOS MOSFETs, saturating Op-Amps, relays, switches, and potentiometers.
  - Real-time power dissipation (`P = I^2 R` / `V * I`) with LED optical luminosity scaling and thermal burnout detection.
- **Event-Driven Digital & Synthesizable Verilog FPGA (`src/engine/digital/`, `src/engine/fpga/`)**:
  - Behavioral Verilog RTL parser & structural/sequential synthesizer (`module`, `input`, `output`, `wire`, `reg`, `assign`, `always @(posedge clk)`, `always @(*)`, `case`, tri-state `1'bz`).
  - Pluggable silicon pinouts (`Lattice iCE40-HX8K`, `Xilinx Artix-7 35T`) with configurable bank `Vccio` (`3.3V / 2.5V / 1.8V`) coupled directly as CMOS pin drivers in the analog netlist.
- **Pluggable WebAssembly Microcontroller Core (`src/engine/mcu/`)**:
  - Unified `VirtualMCU` interface synchronizing GPIO, Hardware PWM, 10-bit ADC, and USART peripherals with MNA nodes every simulation tick.
  - **ATmega328P (`avr8js`)**: Runs real `.hex` / `.elf` / `.bin` AVR binaries instruction-by-instruction.
  - **RP2040 Cortex-M0+ (`rp2040js`)**: 32-bit ARM microcontroller execution.
  - **EleclyraUno RV32 (`rv32i_cpu.wasm`)**: In-browser Arduino-C & RV32I assembler compiling directly to RISC-V WebAssembly machine code with zero server dependency.
  - Optional Docker/Node compilation microservice (`server/compiler/`) for remote `avr-gcc` / `arm-none-eabi-gcc` builds.
- **Custom IC Studio & SPICE Importer (`src/engine/customIc/`)**:
  - Package selected sub-circuits directly from the canvas, author sandboxed JavaScript behavioral ICs (`onTick(pins, dt)`), write Verilog ICs, or import SPICE `.model` / `.subckt` netlists.
  - Export standalone `.ic.json` libraries and bundle Custom ICs transparently inside `.circuit.json` project files.
- **Interactive 3D Board View (`src/view3d/`)** — switch any circuit between the 2D schematic and a 3D PCB scene with the **2D / 3D** toolbar switch (or `2` / `3`):
  - A 3D model for every archetype and named catalog part: colour-banded resistors, electrolytic/ceramic caps, helical coils, glass diodes with cathode bands, domed LEDs, TO-92 / TO-220 transistors, DIP ICs with printed labels, Arduino/Pico/ESP32/STM32/FPGA boards, sensor & motor-driver breakouts, 7-segment/LCD/OLED displays, relays, motors, servos, and more.
  - **Live**: LEDs glow with real brightness, 7-segment digits light from the simulated pin voltages, LCDs show their text, motors/servos spin, relays/fuses/breakers change state, board status LEDs follow real GPIO (e.g. D13 / GP25), wires are colour-graded by node voltage and animated beads show current direction and magnitude.
  - **Fully interactive**: orbit/pan/zoom, click-select, drag to move (with undo), place parts from the palette, draw wires pin-to-pin, attach oscilloscope probes, toggle switches/buttons/DIP sliders/keypad keys, hover any pin for live V and I.
  - three.js loads lazily the first time you open it; the 2D render loop is paused while 3D is showing.
- **MCU Register Inspector (`src/components/RegisterInspector.tsx`, `src/engine/mcu/registerMaps.ts`)** — press `G` or use the **Regs** button. Side-effect-free live snapshots of every register: the complete ATmega328P SFR map (all 87 documented I/O + extended-I/O registers with bit-level decode — PORTx/DDRx/PINx, Timer0/1/2, ADC, USART0, SPI, TWI, interrupts, SREG …) plus R0–R31, PC and cycles; RV32 x0–x31 with ABI names, PC and the MMIO block; RP2040 R0–R12/SP/LR/PC/xPSR/NVIC plus SIO, UART, ADC and TIMER registers. Hex/dec/bin, search by name/peripheral/address, and changed registers flash.
- **Real bus-protocol sensors (`src/engine/protocol/`)** — I2C, SPI and 1-Wire parts are genuine *targets*, not "always-ACK" stubs. Each part is a state machine fed the sampled pin levels of the simulated nets, so firmware has to get the bus right (START/STOP, addressing, ACK/NACK, repeated START, clock polarity, bit order, timing, CRCs):
  - **I2C** (open-drain, address-accurate; a missing or mis-addressed part NACKs): BMP280 / BME280 (Bosch calibration trim + 20-bit raw ADC, forced/normal modes, oversampling, IIR; verified against the datasheet integer algorithms), MPU6050 (powers up asleep, ±2…16 g / 250…2000 °/s ranges), DS3231 (BCD clock that counts simulated time, OSF flag), AT24C02/32/256 EEPROM (page writes with wrap, 5 ms write cycle with NACK-polling, WP, non-volatile), PCF8574/A (quasi-bidirectional port, INT), BH1750 (measurement-time accurate), LM75 (OS thermostat), INA219 (reads the real shunt/bus voltages in the circuit), ADS1115 (reads real analog nodes; mux, PGA, single-shot/continuous) and MCP4725 (its register drives a real analog node; power-down modes).
  - **SPI** (modes 0–3, MISO tri-stated while CS is high so devices share a bus): MAX6675, MAX31855 (fault bits), MCP3008 (start/null-bit framing, single/differential).
  - **1-Wire**: DS18B20 (64-bit ROM + CRC, SEARCH/MATCH/SKIP/READ ROM, CONVERT T with 94–750 ms conversion time, CRC-8 scratchpad, alarm/resolution registers) and DHT11/DHT22 (40-bit frame with checksum). Slot timing is stretched by a per-part **Protocol Time Stretch** (default ×10 / ×5) so firmware can bit-bang it at simulator step sizes (≥10 µs).
  - Placed from the palette under *Interface → I2C Sensors / I2C RTC, EEPROM & Expanders / SPI Thermocouples / 1-Wire*; every part has its 3D model. Three ready-made labs (toolbar preset menu): **I2C Sensors**, **DAC → ADC Loopback + I/O Expander** and **DS18B20 + MAX6675 + MCP3008** — RV32 firmware bit-bangs the buses and the results arrive on the UART console, with the whole digital→analog→digital path closed through the MNA solver.
  - Honest limits: VL53L0X, SSD1306 and the I2C LCD backpack answer at the right address (correct ACK/NACK) but their register files are *not* modelled; the INT/ALERT/OS lines of a few parts are simplified; bus speeds are limited by the ≥10 µs sub-step, so firmware uses ~16 kHz I2C and ~12 kHz SPI.
- **Digital multimeter** — press `D` (or the toolbar button), click once for the red lead and once for the black. DC/AC volts (10 MΩ input), DC/AC amps (burden shunt, blowable fuse), ohms, continuity, diode, capacitance and frequency, shown on the 2D symbol, the 3D model and a large readout in the inspector. The click-to-probe tool is 2D only; capacitance is approximate (timed charging).
- **Soldering workbench (`src/workbench/`)** — the board button in the toolbar, or *Custom IC → Build on workbench*: perfboard, stripboard, breadboard, bare PCB and SMD adapters; place parts, solder pins (an unsoldered pin is not connected), bridge, jumper, cut tracks, probe with the meter and package the result as a Custom IC. Only the 555, op-amp, comparator, BJT and MOSFET use real-world pad numbering, so do not copy other chips' wiring onto real hardware.
- **Security** — see [SECURITY.md](SECURITY.md) for what is and is not protected (custom IC scripts are restricted but share the simulator's JavaScript realm: only load ones you trust).
- **More boards and modules** — Arduino Pro Mini, Wemos D1 mini and Raspberry Pi Pico W can be placed and programmed (Wi-Fi and Bluetooth are not simulated). TM1637 4-digit display, SPI SD card, HC-05, MFRC522 RFID and nRF24L01+ modules are in the library with simulated wired protocols; there is no real radio, only a virtual peer.
- **Real board pinouts** — STM32 Blue/Black Pill, ESP32, ESP8266, Arduino, PIC, 8051, MSP430, Teensy and Pico show every physical header pin in board order, in 2D and 3D. Sketches can use the printed names (`PB12`, `D7`, `IO27`, `P1_0`). Limits are listed in the coverage document.
- **Beginner-friendly screen** — named drawing tools on the board, one-click basic parts, and a hint line that says what to do next.
- **890 named catalog parts + parametric E-series variants (`src/catalog/`)**, with coverage and remaining gaps listed in [docs/COMPONENT_COVERAGE.md](docs/COMPONENT_COVERAGE.md) — every part drives its real parameters in the solver and is audited by a 50-step NaN/Infinity simulation:
  - *Semiconductors*: 17 rectifier/fast/Schottky/germanium diodes (real Vf), 9 Zeners and 8 shunt voltage references, 18 LEDs incl. white/yellow/orange/**IR 940nm/UV** at their true forward voltages, photodiodes, 36 BJTs (β and power), 19 NMOS + 9 PMOS + depletion FETs (Vth/Kp), JFETs, IGBTs, SCRs, TRIACs, DIACs, bridges, varactors.
  - *Analog ICs*: 15 op-amps, comparators, instrumentation amps, 555 timers, **36 linear regulators** (78xx, LM1117, AMS1117, MCP1700 … with real dropout), 13 buck + 7 boost converters (real efficiency), charge pumps, digipots, PLLs, oscillators, optocouplers, RS-485/CAN/RS-232 transceivers, USB bridges.
  - *New behavioral devices with real transfer functions*: LM35 (10 mV/°C), TMP36, TEMT6000 light sensor, Sharp GP2Y0A21 IR ranger (datasheet curve), capacitive soil probe, INA169 current monitor (true current output), LM386 audio amp (Vs/2 bias, gain 20/200, rail clipping), ACS712 20A/30A.
  - *Power & electromechanical*: 30 batteries across 7 chemistries (CR2032 primary lithium with 15 Ω ESR, NiMH, LiFePO₄, Li-ion 18650/21700, LiPo 1S–4S, SLA …) with real discharge curves, 7 solar panels, 10 DC/gear motors (back-EMF constants), 7 steppers, 8 servos, solenoids/electromagnets, **speakers, buzzers and piezo elements** modelled as their real R+L / capacitive loads, relays, switches, fuses (fast, slow-blow, ATO), polyfuses, MCBs, TVS, MOVs, NTC/PTC thermistors, LDRs, trimmers, transformers, ferrite beads.
  - *74xx / 40xx logic*: 42 more gates, flip-flops, counters and multiplexers (HC / LS / CD40 / LVC). One section of each multi-gate package is simulated.
- **Virtual Lab Instruments (`src/components/`)**:
  - **4-Channel 60fps Oscilloscope**: Real-time waveforms via lock-free shared ring buffers, Time/Div, Volts/Div, edge triggering, and precision delta cursors.
  - **Protocol Logic Analyzer**: Live decoding of UART (8N1 ASCII/Hex), I2C (Start/Address/ACK/Data/Stop), and SPI (MOSI/MISO/CLK/CS) frames plus standard `.vcd` waveform export.
- **Programming & learning**: Blocks (no typing), Python (a MicroPython subset translated to C), Arduino-style C, and a serial monitor with an input box (type and press Send to feed the program). Debug steps through RV32 sketches. Guided Lessons (More menu) walk from a first LED to code and check your circuit.
- **Arduino libraries (`src/engine/mcu/libExtra.ts`)**: DHT (DHT11/DHT22), Stepper, OneWire + DallasTemperature, EEPROM, SPI and IRremote are available in the C subset. Each library turns on with its `#include`, and a sketch that declares its own version of a name keeps its own.
- **MicroPython (`src/python/`)**: classes with one base class (inheritance and `__init__` attributes) and list comprehensions with one `for` and an optional `if`. Multiple inheritance, generator expressions and `module.Class` bases are rejected with a clear message.
- **AI assistant writes MicroPython**: when the code is Python (or you ask for it), the assistant answers in MicroPython and Apply translates it for the board, the same as the editor.
- **Verilog system tasks (`src/engine/fpga/verilog.ts`)**: `$display`, `$write`, `$strobe`, `$monitor` (prints when its text changes) and `$readmemh` / `$readmemb` (the data is written in the string, since there are no files).
- **Monte Carlo tolerance (`src/analysis/tolerance.ts`)**: the Analyze panel's *Tolerance (Monte Carlo)* tab solves the DC point of many builds in which every resistor is randomly off by up to ±its tolerance (up to 2000 runs) and shows the spread of the result.
- **New sensors and chips**: HC-SR04 ultrasonic ranger, HX711 load-cell amplifier, SHT31 humidity/temperature sensor, VL53L0X time-of-flight ranger, MCP23017 I/O expander and DS1307 real-time clock are in the library. The VL53L0X register file is not modelled.
- **Circuit checks (Problems button)**: warnings for LEDs without a resistor or reversed, reversed capacitors, I2C buses without pull-ups or with clashing addresses, floating inputs, fighting outputs, missing flyback diodes and pins over their limits.
- **Breadboard view (More menu)**: see the circuit on a solderless breadboard; *Build from schematic* lays it out for you.
- **Touch**: pinch to zoom and pan the schematic with two fingers.

---

## System Architecture

```mermaid
flowchart TB
    UI["Glassmorphic React UI + Monaco IDE + Demo Launcher\n(src/components/*)"]
    STORE["Zustand Store + Zero-Re-render Sim Buffers\n(src/store/circuitStore.ts · liveSimRef)"]
    CANVAS["60fps HTML5 Canvas 2D Schematic Viewport\n(src/canvas/SchematicViewport.ts · renderer.ts · router.ts)"]
    LAB["Virtual Instruments Dock\n(OscilloscopePanel · LogicAnalyzerPanel · DiagnosticsToasts)"]

    WORKER["Simulation Web Worker Thread\n(src/engine/worker.ts · simKernel.ts)"]
    MNA["Modified Nodal Analysis Solver\n(mnaSolver.ts · linearSolver.ts · devices.ts)"]
    DIG["Event-Driven Digital & Verilog FPGA Engine\n(digitalEngine.ts · fpgaDevice.ts · verilog.ts)"]
    MCU["Pluggable WASM / ISA MCUs\n(rv32i_cpu.wasm · avr8js · rp2040js)"]
    IC["Custom IC & SPICE Engine\n(expand.ts · scriptEngine.ts · spiceParser.ts)"]
    COMP["Optional Compiler Microservice\n(server/compiler/index.js · Docker GCC)"]

    UI <--> STORE
    STORE --> CANVAS
    STORE --> LAB
    UI -- "Compiled C/Verilog/Hex & Edit Commands" --> WORKER
    WORKER -- "Transferable Float64Array Snapshots + Telemetry" --> STORE

    WORKER --> MCU
    WORKER --> DIG
    WORKER --> IC
    MCU -- "Mixed-Signal CMOS Drivers & ADC Reads" --> MNA
    DIG -- "Tri-State Drivers & Schmitt Thresholds" --> MNA
    IC -- "Subcircuit Netlist & Behavioral Pins" --> MNA
    UI -. "HTTP /compile (Optional Remote GCC)" .-> COMP
```

---

## Interactive Starter Demos

Open **Demos** in the top toolbar (or press `M`) to switch instantly between 12 featured demos (`FEATURED_DEMOS` in `src/engine/presets.ts`). The four numbered below are described here; the launcher also lists the I2C Sensor Lab, MicroPython Blink, I2C LCD with Wire, Serial Input LED Switch, Python Class Blinkers, Water Level Alarm, FPGA `$display` Ticker and CD4060 Oscillator Blinker:

1. **Arduino/AVR Blinking LED & PWM Motor** (`ATmega328P · avr8js`) — Real `.hex` binary blinking D13 and modulating hardware PWM on D9 into an RC filter + inductive MOSFET motor coil with flyback diode protection.
2. **FPGA Verilog Binary Counter -> 7-Segment** (`iCE40 Verilog RTL`) — Live synthesized Verilog counter and LUT 7-segment decoder driving a common-cathode display through current-limiting resistors.
3. **MCU-to-FPGA SPI Bus + Protocol Analyzer** (`RV32 <-> FPGA SPI`) — WASM RISC-V SPI master exchanging full-duplex bytes (`0x37+` / `0xA5`) with a Verilog FPGA SPI slave peripheral decoded live in the Logic Analyzer.
4. **Analog RC Oscillator & Op-Amp Amplifier** (`MNA Analog AC`) — 60Hz sine source cascading through a 2-stage RC phase-shift network and 5.7x non-inverting Op-Amp amplifier showing synchronized sinusoidal waveforms.

The preset menu also carries three protocol labs (`REAL I2C`, `MIXED I2C`, `1-WIRE/SPI`) that wire themselves with a deterministic router (`src/engine/autoWire.ts`) and are covered end to end by `tests/engine/protocol-cosim.test.ts`.

---

## Quick Start

### Prerequisites
- Node.js 22+ and npm

### Run Locally
```bash
npm install
npm run dev
```

### Run Tests & Production Build
```bash
npm test          # Runs the Vitest mixed-signal, FPGA, MCU, Custom IC, and preset suites
npm run build     # Rebuilds RV32 WASM binary, type-checks with tsc -b, and bundles via Vite
```

### Optional Compiler Microservice (`avr-gcc` / `arm-none-eabi-gcc`)
See [server/compiler/README.md](server/compiler/README.md) to start the Dockerized C/C++ firmware compiler endpoint on `http://localhost:4000/compile`.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Tap Space` | Play / Pause simulation |
| `Space + Drag` / `Middle Drag` | Pan infinite canvas |
| `Mouse Wheel` | Smooth cursor-centered zoom |
| `V` / `W` / `P` / `H` | Select / Wire / Voltage Probe / Pan tool |
| `R` | Rotate selected components or placement ghost |
| `Delete` / `Backspace` | Delete selected components & wires |
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo schematic edits |
| `Ctrl+D` | Duplicate selected components |
| `F` | Fit schematic to screen |
| `S` / `I` / `M` | Toggle Instruments Dock / Code Studio IDE / Demo Launcher |
| `2` / `3` | Switch to the 2D schematic / 3D board view |
| `G` | Toggle the MCU Register Inspector |
| `?` or `F1` | Open workbench shortcuts & engine reference |
| `Esc` | Cancel wire routing or active tool |
