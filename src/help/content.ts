/** The user guide. Every statement describes something the app does today; keep it that way when editing. */
export interface HelpSection {
  id: string;
  title: string;
  /** extra words people may search for */
  keywords: string;
  /** paragraphs; a line starting with "- " is a list item */
  body: string[];
}

export const HELP_SECTIONS: HelpSection[] = [
  {
    id: 'start',
    title: 'Getting started',
    keywords: 'begin first circuit tutorial new how to',
    body: [
      '- Pick a part in the library on the left, then click the board to put it down.',
      '- Click a pin (small circle), then click the pin it should reach. That draws a wire.',
      '- Add a Ground to your circuit. Without one the app picks its own 0 V reference and tells you.',
      '- Press Run (or tap Space) to power the circuit, then click any part to see its voltage and current.',
      'Demos (M) loads a ready-made circuit. Loading a demo replaces the board and clears undo, so save your work first.',
    ],
  },
  {
    id: 'editing',
    title: 'Building and editing',
    keywords: 'move select delete rotate undo redo wire duplicate switch button potentiometer knob',
    body: [
      'Select (V) moves parts and box-selects. Move view (H), the middle mouse button or Space + drag pans. The wheel zooms and F shows the whole circuit.',
      '- R turns a part, Del removes the selection, Ctrl+D duplicates, Ctrl+A selects all.',
      '- Ctrl+Z undoes and Ctrl+Y redoes. Shift + click adds to the selection.',
      '- While wiring, click empty board to add a corner. Right-click or Esc cancels.',
      '- Click a switch, breaker, rotary switch or logic input to toggle it. Hold a pushbutton. Drag the bar of a potentiometer.',
      '- On a touch screen, two fingers pinch to zoom and pan. A part placed by touch drops when the finger lifts, so a pinch never drops one by accident.',
      'Selecting one part opens the Inspector, where you change its values and name and read live pin voltages and currents.',
    ],
  },
  {
    id: 'library',
    title: 'Parts library',
    keywords: 'search component resistor led arduino esp32 stm32 board part number custom',
    body: [
      'The Basic building blocks grid holds everyday parts. Search finds parts by name, value or part number, for example 4.7k, 555 or ESP32. The category tree browses by type.',
      'Ext looks up a part number outside the built-in catalog; it uses the optional catalog service when you run it, and built-in data otherwise.',
      'Sensor modules include MQ-135, MQ-7, MQ-3, MQ-4, MQ-5, MQ-8 and MQ-9 gas sensors, a TDS water sensor, a turbidity sensor, a YF-S201 flow sensor, a GUVA-S12SD UV sensor and an SW-520D tilt switch. Their warm-up times are not modelled. The CD4060 ripple counter is also in the library.',
      'Not every listed part has a full model of its own. Some behave as a generic part of their family.',
    ],
  },
  {
    id: 'simulation',
    title: 'Running the simulation',
    keywords: 'run pause step reset speed slowed clock slow converge ground error warning problems',
    body: [
      '- Space runs and pauses. The toolbar also has single step, reset and a speed menu.',
      '- A "slowed" warning means the computer cannot keep up with fast signals at that speed. Results stay correct; choose a lower speed or raise Slow-down on the Clock part.',
      '- The Problems button lists circuit checks: LEDs with no resistor or reversed, reversed capacitors, I2C buses without pull-up resistors or with clashing addresses, floating inputs, outputs that fight each other, missing flyback diodes, and pins over their voltage or current limits. Click the select button on a problem to find the part.',
    ],
  },
  {
    id: 'meter',
    title: 'Multimeter',
    keywords: 'dmm voltage current resistance continuity diode fuse probe measure amps ohms',
    body: [
      'Press D (2D view), click for the red lead, then click for the black lead. Choose the function and range on the meter in the Inspector. HOLD, REL and MIN/MAX are there too.',
      '- Voltage: connect in parallel.',
      '- Current: break the circuit and put the meter in series. A blown fuse can be replaced from the panel.',
      '- Resistance, diode, continuity and capacitance: power the circuit off first.',
    ],
  },
  {
    id: 'scope',
    title: 'Oscilloscope and logic analyzer',
    keywords: 'waveform graph trigger uart i2c spi vcd decode frequency cursor',
    body: [
      'S opens the instrument dock. The oscilloscope has four channels: press Pick on a channel (or P) and click a wire or pin. Set time/div, volts/div and the trigger. Hold freezes the picture. Click the screen to pin a cursor; Shift + click clears it.',
      'The logic analyzer records digital pins and decodes UART, I2C and SPI. Use Auto-Detect or Bus Pins to say which signal is which. Export .vcd saves the capture for other tools.',
    ],
  },
  {
    id: 'analysis',
    title: 'Circuit analysis',
    keywords: 'dc operating point sweep ac bode spectrum fft frequency response',
    body: [
      'More menu, Analyze circuit: DC operating point, DC sweep, AC response (Bode) and Spectrum (FFT).',
      'Tolerance (Monte Carlo) tab: solves many builds in which each resistor is randomly off by up to its tolerance (up to 2000 runs) and shows the spread of the result.',
    ],
  },
  {
    id: 'code',
    title: 'Programming microcontrollers and FPGAs',
    keywords: 'code arduino c cpp assembly hex elf bin compile upload firmware serial uart verilog fpga blocks registers',
    body: [
      'Place a microcontroller or FPGA board, then open Code (I).',
      '- RISC-V (RV32) boards compile in the browser: a subset of Arduino C (integers, float and basic String; no double) or RV32IM assembly. Press Compile & Run.',
      '- ATmega and RP2040 boards run real firmware: upload a .hex, .elf or .bin file, or compile with the optional compile server in server/compiler (set its address with the server button).',
      '- ESP32, STM32, PIC, 8051, MSP430 and Teensy boards use their real pin names but run on the RV32 core. Firmware built by their own toolchains will not run.',
      '- FPGA: write a subset of Verilog, press Synthesize RTL and map ports to pins on the Pin Mapping tab.',
      '- On the RV32 board, Debug pauses the sketch, steps through it and shows variables and pin states.',
      '- Blocks builds a program without typing: pin, PWM, tone, wait, print, variable, random, map, if/else, repeat, while, for and break blocks.',
      '- Python lets you write a MicroPython subset that is translated to C for the board. Classes take one base class (inheritance), and list comprehensions with one for loop work; multiple inheritance is not supported.',
      '- Arduino libraries are built in: DHT, Stepper, OneWire with DallasTemperature, EEPROM, SPI and IRremote. Each one is switched on by its #include line.',
      '- FPGA Verilog supports $display, $write, $strobe, $monitor and $readmemh / $readmemb (data goes in the string, since there are no files).',
      '- The serial monitor shows what the chip prints; type in its box and press Send to give the program input.',
      'G opens the register inspector for live CPU and peripheral registers.',
    ],
  },
  {
    id: 'view3d',
    title: '3D board view',
    keywords: 'three dimensional webgl orbit camera graphics slow black screen gpu',
    body: [
      'Press 3 for the 3D board and 2 for the schematic. Drag to orbit, right-drag to pan, wheel to zoom. Isometric, Top, Front and Side set the camera; Names shows part labels. Alt + drag turns a potentiometer.',
      'Wire colors show voltage. Meter leads are placed in the 2D view.',
      'The 3D view needs WebGL. If it is missing or slow, turn on hardware acceleration in the browser. Adding ?gfx=low to the address uses lighter graphics, ?gfx=high the full ones.',
    ],
  },
  {
    id: 'customic',
    title: 'Custom chips',
    keywords: 'subcircuit spice verilog script package ic.json dip qfp bga',
    body: [
      'Select two or more parts and choose Package parts as IC, or open the Custom IC studio from the More menu. A chip can hold a sub-circuit, a SPICE model, a Verilog module or a sandboxed JavaScript behavior.',
      'Chips are kept in this browser and can be exported and imported as .ic.json files.',
    ],
  },
  {
    id: 'breadboard',
    title: 'Breadboard view',
    keywords: 'breadboard view jumper build from schematic power rails',
    body: [
      'More menu, Breadboard view: plug parts into a solderless breadboard, drag from a free hole to run a jumper and watch live readings. Build from schematic lays out the circuit on the canvas for you; Undo brings the old board back.',
    ],
  },
  {
    id: 'lessons',
    title: 'Lessons',
    keywords: 'lesson learn tutorial course exercise check progress',
    body: [
      'More menu, Lessons: guided circuits from a first LED up to code, including Python and serial input. Open circuit replaces what is on the canvas, then follow the steps and press Check my circuit.',
    ],
  },
  {
    id: 'bench',
    title: 'Workbench (soldering)',
    keywords: 'solder breadboard perfboard stripboard pcb footprint jumper cold joint',
    body: [
      'More menu, Workbench: put real packages on a breadboard, perfboard, stripboard or PCB, solder the pins, add jumpers and probe with the meter. Unsoldered pins are not connected; a cold joint is resistive. The workbench saves itself in this browser and can be saved to a file.',
    ],
  },
  {
    id: 'files',
    title: 'Saving, sharing and exporting',
    keywords: 'save open load download import export files share link png svg spice netlist lost reload autosave',
    body: [
      'The board is autosaved in this browser and comes back when you reload. It is one copy only, and very large projects (big firmware images) do not fit, so use Files to keep anything you care about.',
      '- Files: save in this browser, open, rename, export, import and delete circuits.',
      '- Download .circuit.json in the More menu keeps a copy on your computer. You can drop such a file onto the board.',
      '- Share & export: a share link, a PNG or SVG picture and a SPICE netlist.',
      'Open files and links only from people you trust, and read any warning the app shows.',
    ],
  },
  {
    id: 'ai',
    title: 'AI assistant',
    keywords: 'claude api key generate build privacy',
    body: [
      'Describe a circuit or a program, check the answer, then press Apply. Use your own Claude API key, or copy the request into any AI chat and paste the reply back.',
      'With a key, your request, your circuit and the part list are sent to api.anthropic.com. "Remember the key" stores it in this browser; do not use that on a shared computer.',
    ],
  },
  {
    id: 'shortcuts',
    title: 'Keyboard shortcuts',
    keywords: 'keys hotkeys keyboard',
    body: [
      '- V select, H move view, W wire, P scope probe, D meter',
      '- R turn, Del delete, Ctrl+D duplicate, Ctrl+A select all, Ctrl+Z / Ctrl+Y undo and redo',
      '- Space run or pause (hold and drag to pan), F show all, Esc cancel',
      '- 2 schematic, 3 board view, S instruments, I code, G registers, M demos, ? help',
    ],
  },
  {
    id: 'limits',
    title: 'What is not simulated',
    keywords: 'limits wifi bluetooth radio mega reset oscillator accuracy',
    body: [
      '- No Wi-Fi, Bluetooth or other radio links. Radio modules have their pins and supply current only.',
      '- Reset, boot, oscillator, VIN and AREF pins can be wired but have no electrical effect.',
      '- Arduino Mega pins 14 to 53 and A6 to A15 can be wired but firmware does not drive them.',
      '- This is a learning tool. Check the datasheet before you build real hardware.',
    ],
  },
];
