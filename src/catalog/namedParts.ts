import type { ComponentCategory, ComponentType, PropValue } from '../engine/types.ts';
import { SOURCE_DEVICE_DEFS } from '../engine/sources/defs.ts';
import { EXTRA_NAMED_PARTS } from './namedPartsExtra.ts';

export interface NamedPartSeed {
  id: string;
  mpn: string;
  name: string;
  archetype: ComponentType;
  category: ComponentCategory;
  subcategoryId: string;
  valueDisplay: string;
  packageName: string;
  manufacturer: string;
  description: string;
  props: Record<string, PropValue>;
  aliases: string[];
}

function p(
  id: string,
  mpn: string,
  name: string,
  archetype: ComponentType,
  category: ComponentCategory,
  subcategoryId: string,
  valueDisplay: string,
  packageName: string,
  manufacturer: string,
  description: string,
  props: Record<string, PropValue>,
  aliases: string[],
): NamedPartSeed {
  return {
    id,
    mpn,
    name,
    archetype,
    category,
    subcategoryId,
    valueDisplay,
    packageName,
    manufacturer,
    description,
    props,
    aliases,
  };
}

/**
 * Exhaustive curated catalog of first-class MCUs, FPGAs, Sensors, Motor Drivers,
 * Displays, Power/Analog ICs, Semiconductors, Passives & 74xx/40xx Digital Logic.
 */
const BASE_NAMED_PARTS: NamedPartSeed[] = [
  // === 18 MICROCONTROLLERS ===
  p('mcu_esp32', 'ESP32-DEVKIT-V1', 'ESP32 DevKit V1 (Wi-Fi/BLE)', 'mcu_rv32', 'programmable', 'prog_esp', '3.3V Dual-Core', 'DevKit-30P', 'Espressif', 'ESP32 Wi-Fi/BLE 3.3V DevKit V1 bound to live WASM core & GPIO/I2C/SPI/UART.', { deviceId: 'esp32_devkit', mcuArch: 'esp32' }, ['esp32', 'esp-32', 'wroom', 'devkit', 'wifi', 'ble']),
  p('mcu_esp32_wroom32', 'ESP32-WROOM-32', 'ESP32-WROOM-32 Module (bare, 3.3V supply)', 'mcu_rv32', 'programmable', 'prog_esp', '3.3V Dual-Core', 'SMD-38', 'Espressif', 'Bare ESP32-WROOM-32 module with its 38 datasheet pins; powered through the 3V3 pin (3.0-3.6 V), not VIN.', { deviceId: 'esp32_wroom32', mcuArch: 'esp32' }, ['esp32-wroom-32', 'esp32 wroom', 'esp32 module', 'wroom-32', 'esp-wroom-32']),
  p('mcu_esp32s3','ESP32-S3-DEVKITC', 'ESP32-S3 DevKitC', 'mcu_rv32', 'programmable', 'prog_esp', '3.3V Vector AI', 'DevKitC', 'Espressif', 'ESP32-S3 USB-OTG & AI/BLE MCU module.', { deviceId: 'esp32_s3', mcuArch: 'esp32_s3' }, ['esp32-s3', 'esp32s3', 's3']),
  p('mcu_esp32c3', 'ESP32-C3-MINI', 'ESP32-C3 (RISC-V Wi-Fi/BLE)', 'mcu_rv32', 'programmable', 'prog_esp', '3.3V RV32', 'SuperMini', 'Espressif', 'Native RISC-V 32-bit ESP32-C3 Wi-Fi/BLE module.', { deviceId: 'esp32_c3', mcuArch: 'esp32_c3' }, ['esp32-c3', 'esp32c3', 'c3', 'risc-v']),
  p('mcu_esp8266', 'ESP8266-NODEMCU', 'ESP8266 NodeMCU v3', 'mcu_rv32', 'programmable', 'prog_esp', '3.3V Wi-Fi', 'NodeMCU', 'Espressif', 'ESP8266 NodeMCU Amica/LoLin 3.3V Wi-Fi development board.', { deviceId: 'esp8266_nodemcu', mcuArch: 'esp8266' }, ['esp8266', 'esp-8266', 'nodemcu', 'esp12e']),
  p('mcu_uno', 'ATMEGA328P-UNO', 'Arduino Uno (ATmega328P)', 'mcu_avr', 'programmable', 'prog_avr', '5V 16MHz AVR', 'UNO-R3', 'Arduino / avr8js', 'Real avr8js instruction-accurate Arduino Uno ATmega328P.', {}, ['arduino uno', 'uno', 'atmega328p', 'avr']),
  p('mcu_nano', 'ARDUINO-NANO', 'Arduino Nano (ATmega328P)', 'mcu_avr', 'programmable', 'prog_avr', '5V 16MHz AVR', 'DIP-30', 'Arduino / avr8js', 'Arduino Nano breadboard microcontroller on avr8js.', { deviceId: 'arduino_nano', mcuArch: 'avr_nano' }, ['arduino nano', 'nano', 'atmega328']),
  p('mcu_pro_mini', 'ARDUINO-PRO-MINI', 'Arduino Pro Mini (ATmega328P)', 'mcu_avr', 'programmable', 'prog_avr', '5V 16MHz AVR', 'Pro Mini', 'Arduino / avr8js', 'Arduino Pro Mini 5V/16MHz breadboard board on avr8js.', { deviceId: 'arduino_pro_mini', mcuArch: 'avr_nano' }, ['arduino pro mini', 'pro mini', 'promini']),
  p('mcu_d1_mini', 'WEMOS-D1-MINI', 'Wemos D1 mini (ESP8266)', 'mcu_rv32', 'programmable', 'prog_esp', '3.3V Wi-Fi', 'D1 mini', 'Wemos', 'Wemos/LOLIN D1 mini ESP8266 board. Wi-Fi is not simulated.', { deviceId: 'wemos_d1_mini', mcuArch: 'esp8266' }, ['wemos d1 mini', 'd1 mini', 'wemos', 'lolin d1']),
  p('mcu_pico_w', 'RP2040-PICO-W', 'Raspberry Pi Pico W (RP2040)', 'mcu_rp2040', 'programmable', 'prog_rp2040', '3.3V ARM M0+', 'Pico-40P', 'Raspberry Pi', 'Pico W header pinout on rp2040js. Wi-Fi/Bluetooth are not simulated; the onboard LED is driven as GP25.', {}, ['pico w', 'picow', 'raspberry pi pico w']),
  p('mcu_mega', 'ARDUINO-MEGA2560', 'Arduino Mega 2560 (ATmega2560)', 'mcu_avr', 'programmable', 'prog_avr', '5V 16MHz AVR', 'MEGA2560', 'Arduino / avr8js', 'Arduino Mega 2560 extended header AVR board.', { deviceId: 'arduino_mega', mcuArch: 'avr_mega' }, ['arduino mega', 'mega 2560', 'mega2560', 'atmega2560']),
  p('mcu_leonardo', 'ARDUINO-LEONARDO', 'Arduino Leonardo (ATmega32U4)', 'mcu_avr', 'programmable', 'prog_avr', '5V USB AVR', 'LEONARDO', 'Arduino / avr8js', 'ATmega32U4 native USB Arduino Leonardo board.', { deviceId: 'arduino_leonardo', mcuArch: 'avr_leonardo' }, ['arduino leonardo', 'leonardo', 'atmega32u4']),
  p('mcu_attiny85', 'ATTINY85-20PU', 'ATtiny85 (8-Pin AVR MCU)', 'mcu_avr', 'programmable', 'prog_avr', '5V 8MHz DIP-8', 'DIP-8', 'Microchip / avr8js', '8-pin ATtiny85 tiny AVR microcontroller powered by avr8js.', { deviceId: 'attiny85', mcuArch: 'avr_attiny85' }, ['attiny85', 'attiny', 'tiny85', 'digispark']),
  p('mcu_rp2040_named', 'RP2040-PICO', 'Raspberry Pi Pico (RP2040)', 'mcu_rp2040', 'programmable', 'prog_rp2040', '3.3V ARM M0+', 'Pico-40P', 'Raspberry Pi', 'Dual ARM Cortex-M0+ RP2040 powered by rp2040js.', {}, ['rp2040', 'raspberry pi pico', 'pico', 'cortex-m0+']),
  p('mcu_stm32f103', 'STM32F103C8T6', 'STM32F103C8T6 (Blue Pill)', 'mcu_rv32', 'programmable', 'prog_stm32', '3.3V 72MHz M3', 'BluePill', 'STMicro', 'ARM Cortex-M3 Blue Pill dev board (PC13, PA0..PA10, PB6/PB7 I2C).', { deviceId: 'stm32f103', mcuArch: 'stm32f103' }, ['stm32', 'stm32f103', 'stm32f103c8t6', 'blue pill', 'bluepill']),
  p('mcu_stm32f401', 'STM32F401RE', 'STM32F401RE (Nucleo-64)', 'mcu_rv32', 'programmable', 'prog_stm32', '3.3V 84MHz M4', 'Nucleo-64', 'STMicro', 'ARM Cortex-M4 STM32F401 Nucleo-64 development board.', { deviceId: 'stm32f401', mcuArch: 'stm32f401' }, ['stm32f401', 'stm32f401re', 'nucleo', 'stm32']),
  p('mcu_stm32f411', 'STM32F411CEU6', 'STM32F411 (Black Pill Cortex-M4)', 'mcu_rv32', 'programmable', 'prog_stm32', '3.3V 100MHz M4', 'BlackPill', 'STMicro', 'ARM Cortex-M4F STM32F411 high-speed Black Pill board.', { deviceId: 'stm32f411', mcuArch: 'stm32f411' }, ['stm32f411', 'black pill', 'blackpill', 'stm32']),
  p('mcu_pic16', 'PIC16F877A-I/P', 'PIC16F877A (Mid-Range PIC MCU)', 'mcu_rv32', 'programmable', 'prog_classic', '5V 20MHz PIC', 'DIP-40', 'Microchip', 'Classic 8-bit PIC16F877A microcontroller with PORTA/B/C & CCP.', { deviceId: 'pic16f877a', mcuArch: 'pic16f877a' }, ['pic16', 'pic16f877a', 'pic', 'microchip']),
  p('mcu_8051', 'AT89C51-24PU', 'AT89C51 (Intel 8051 Classic MCU)', 'mcu_rv32', 'programmable', 'prog_classic', '5V MCS-51', 'DIP-40', 'Intel / Atmel', 'AT89C51 8051 8-bit classic microcontroller (P1/P2/P3 GPIO & UART).', { deviceId: 'at89c51', mcuArch: 'intel_8051' }, ['8051', 'at89c51', 'at89s52', 'mcs51']),
  p('mcu_msp430', 'MSP430G2553IN20', 'MSP430G2553 (TI LaunchPad)', 'mcu_rv32', 'programmable', 'prog_classic', '3.3V 16-bit RISC', 'DIP-20', 'TI', 'TI MSP430G2553 ultra-low-power 16-bit LaunchPad MCU.', { deviceId: 'msp430g2553', mcuArch: 'msp430g2553' }, ['msp430', 'msp430g2553', 'launchpad']),
  p('mcu_teensy40', 'TEENSY-4.0', 'Teensy 4.0 (Cortex-M7 600MHz)', 'mcu_rv32', 'programmable', 'prog_rp2040', '3.3V M7', 'Teensy4', 'PJRC', 'PJRC Teensy 4.0 i.MX RT1062 ARM Cortex-M7 development board.', { deviceId: 'teensy40', mcuArch: 'teensy40' }, ['teensy', 'teensy 4.0', 'teensy4', 'imxrt']),
  p('mcu_eleclyra_rv32', 'ELECLYRA-RV32', 'EleclyraUno RV32 (RISC-V WASM)', 'mcu_rv32', 'programmable', 'prog_rv32', '5V RV32IM', 'UNO-RV32', 'Eleclyra', 'Native 32-bit RISC-V WASM Arduino-compatible MCU.', {}, ['rv32', 'risc-v', 'eleclyrauno', 'arduino']),

  // === 4 FPGAs & PLDs ===
  p('fpga_olimex_hx8k_evb', 'ICE40HX8K-EVB', 'Olimex iCE40HX8K-EVB FPGA Board (headers, LEDs, buttons)', 'fpga', 'programmable', 'prog_ice40', '7.7K LUT, 4 GPIO headers', 'EVB board', 'Olimex', 'Olimex iCE40HX8K-EVB model with 5V IN/GND pins, clock, two buttons, two LEDs and four 40-pin GPIO headers (all 160 positions).', { deviceId: 'fpga_olimex_hx8k_evb', boardProfile: 'ice40_hx8k_evb' }, ['olimex', 'ice40hx8k-evb', 'hx8k', 'evb', 'icestorm', 'fpga']),
  p('fpga_ice40up5k', 'ICE40UP5K-SG48', 'Lattice iCE40UP5K Verilog FPGA', 'fpga', 'programmable', 'prog_ice40', '5.2K LUT + SPRAM', 'SG48 / Upduino', 'Lattice', 'Lattice iCE40UP5K Verilog RTL FPGA with dual-bank LVCMOS & 7-seg/GPIO fabric.', { boardProfile: 'ice40_up5k' }, ['ice40', 'ice40up5k', 'upduino', 'lattice', 'fpga']),
  p('fpga_artix7', 'XC7A35T-BASYS3', 'Xilinx Artix-7 (Basys3 / Nexys FPGA)', 'fpga', 'programmable', 'prog_artix', '33K Logic Cells', 'Basys3 / CPG236', 'AMD Xilinx', 'Xilinx Artix-7 XC7A35T Basys3/Nexys Verilog FPGA profile.', { boardProfile: 'artix7_35t' }, ['artix', 'artix-7', 'basys3', 'nexys', 'xilinx', 'fpga']),
  p('fpga_cyclone4', 'EP4CE6E22C8N', 'Altera Cyclone IV EP4CE6 FPGA', 'fpga', 'programmable', 'prog_artix', '6.2K LEs', 'EQFP-144', 'Altera / Intel', 'Altera Cyclone IV DE0-Nano compatible Verilog FPGA.', { boardProfile: 'cyclone4_ep4ce6' }, ['cyclone', 'cyclone iv', 'altera', 'ep4ce6', 'fpga']),
  p('fpga_generic', 'VERILOG-FPGA', 'Generic Verilog HDL FPGA', 'fpga', 'programmable', 'prog_ice40', '16K LUT RTL', 'BGA-256', 'Eleclyra', 'Synthesizable Verilog RTL FPGA fabric.', { boardProfile: 'generic_fpga' }, ['generic verilog fpga', 'verilog', 'fpga', 'pld', 'cpld']),

  // === 16 SENSORS & MODULES ===
  p('sens_hcsr04', 'HC-SR04', 'HC-SR04 Ultrasonic Distance Sensor', 'comparator', 'interface', 'if_sensor_dist', '2-400cm 5V', '4P-Header', 'Generic', 'Real 58us/cm echo pulse generator triggered by >=10us TRIG.', { deviceId: 'hc_sr04' }, ['hc-sr04', 'hcsr04', 'ultrasonic', 'sonar', 'distance']),
  p('sens_dht11', 'DHT11', 'DHT11 Temperature & Humidity Sensor', 'comparator', 'interface', 'if_sensor_env', '0-50°C 1-Wire', 'SIP-4', 'Aosong', '1-Wire digital temperature & relative humidity sensor.', { deviceId: 'dht11' }, ['dht11', 'temp sensor', 'humidity']),
  p('sens_dht22', 'DHT22-AM2302', 'DHT22 / AM2302 Precision Temp/RH', 'comparator', 'interface', 'if_sensor_env', '-40..80°C 1-Wire', 'SIP-4', 'Aosong', 'High-precision 1-Wire temperature & humidity module.', { deviceId: 'dht22' }, ['dht22', 'am2302', 'temperature', 'humidity']),
  p('sens_pir', 'HC-SR501-PIR', 'PIR Motion Sensor (HC-SR501)', 'comparator', 'interface', 'if_sensor_dist', '3.3V Pyroelectric', 'Module-3P', 'Generic', 'Passive infrared motion detector module.', { deviceId: 'pir_motion' }, ['pir', 'pir motion', 'hc-sr501', 'motion sensor']),
  p('sens_tcrt5000', 'TCRT5000', 'TCRT5000 Reflective IR Optical Sensor', 'comparator', 'interface', 'if_sensor_env', 'AO + DO Line', 'Module-4P', 'Vishay', 'Reflective infrared optical object & line-follower sensor.', { deviceId: 'tcrt5000' }, ['tcrt5000', 'ir sensor', 'line follower']),
  p('sens_tcrt5900', 'TCRT5900', 'TCRT5900 Optical Reflective Sensor', 'comparator', 'interface', 'if_sensor_env', 'AO + DO IR', 'Module-4P', 'Vishay', 'High-contrast reflective IR emitter/phototransistor pair.', { deviceId: 'tcrt5900' }, ['tcrt5900', 'tcrt', 'ir sensor']),
  p('sens_tsop38238', 'TSOP38238', 'TSOP38238 38kHz IR Receiver', 'comparator', 'interface', 'if_sensor_env', '38kHz Active-Low', 'SIP-3', 'Vishay', 'Infrared remote-control demodulator IC.', { deviceId: 'tsop38238' }, ['tsop38238', 'tsop', 'ir receiver', 'remote']),
  p('sens_vl53l0x', 'VL53L0X', 'VL53L0X Time-of-Flight (ToF) Laser', 'comparator', 'interface', 'if_sensor_dist', 'I2C 0x29 2m', 'LGA-12', 'STMicro', 'Laser ToF ranging module with live I2C slave ACK.', { deviceId: 'vl53l0x' }, ['vl53l0x', 'tof', 'laser distance', 'lidar']),
  p('sens_mpu6050', 'MPU6050', 'MPU6050 6-Axis Accelerometer + Gyro', 'comparator', 'interface', 'if_sensor_elec', 'I2C 0x68 IMU', 'QFN-24', 'InvenSense', '6-DOF MEMS accelerometer & gyroscope over I2C.', { deviceId: 'mpu6050' }, ['mpu6050', 'imu', 'gyro', 'accelerometer', '6050']),
  p('sens_acs712', 'ACS712-05B', 'ACS712 Hall-Effect Current Sensor', 'comparator', 'interface', 'if_sensor_elec', '185mV/A Hall', 'SOIC-8', 'Allegro', 'Measures live IP+->IP- current proportionally on analog OUT.', { deviceId: 'acs712' }, ['acs712', 'current sensor', 'hall current']),
  p('sens_zmpt101b', 'ZMPT101B', 'ZMPT101B AC Voltage Sensor Module', 'comparator', 'interface', 'if_sensor_elec', 'AC Sense Vcc/2', 'Module', 'Zeming', 'Precision AC transformer voltage sense module.', { deviceId: 'zmpt101b' }, ['zmpt101b', 'ac voltage sensor', 'zmpt']),
  p('sens_mq2', 'MQ-2', 'MQ-2 Smoke & LPG Gas Sensor', 'comparator', 'interface', 'if_sensor_env', 'AO + DO ppm', 'Module-4P', 'Hanwei', 'SnO2 smoke/combustible gas sensor module.', { deviceId: 'mq2_gas' }, ['mq-2', 'mq2', 'smoke sensor', 'gas sensor']),
  p('sens_hall', 'A3144-HALL', 'Hall Effect Magnetic Sensor', 'comparator', 'interface', 'if_sensor_elec', 'Magnetic mT', 'TO-92', 'Allegro', 'Magnetic flux polarity sensor module.', { deviceId: 'hall_sensor' }, ['hall effect', 'hall sensor', 'a3144', 'ss49e', 'magnet']),
  p('sens_rot_enc', 'KY-040-ENC', 'Rotary Encoder Module (KY-040)', 'comparator', 'interface', 'if_rotary', 'Quad CLK/DT/SW', 'KY-040', 'Generic', 'Quadrature CLK/DT incremental encoder with tactile pushbutton.', { deviceId: 'rotary_enc' }, ['rotary encoder', 'encoder', 'ky-040', 'quadrature']),
  p('sens_joystick', 'KY-023-JOY', 'Analog XY Joystick (KY-023)', 'comparator', 'interface', 'if_keypad', 'Dual 10kΩ + SW', 'KY-023', 'Generic', '2-axis analog XY potentiometer joystick + SW pushbutton.', { deviceId: 'joy_xy' }, ['analog joystick', 'joystick', 'ky-023', 'thumbstick']),
  p('sens_keypad4x4', 'KEYPAD-4X4', '4x4 Matrix Keypad (16-Key)', 'keypad_4x4', 'interface', 'if_keypad', '4x4 Rows/Cols', 'Membrane', 'Generic', '16-key row/column multiplexed switch matrix.', {}, ['4x4 keypad', 'keypad', 'matrix keypad']),

  // === 10 MOTOR DRIVERS & DISPLAYS ===
  p('drv_l298n', 'L298N-MOD', 'L298N Dual H-Bridge Motor Driver', 'comparator', 'motor', 'mot_hbridge', '2A Dual 46V', 'Multiwatt-15', 'STMicro', 'Dual full H-bridge power driver + onboard 5V regulator.', { deviceId: 'l298n' }, ['l298n', 'l298', 'h-bridge', 'motor driver']),
  p('drv_l293d', 'L293DNE', 'L293D Quad Half-H Motor Driver', 'comparator', 'motor', 'mot_hbridge', '600mA x 4', 'DIP-16', 'TI', '16-pin DIP quadruple high-current motor driver IC.', { deviceId: 'l293d' }, ['l293d', 'l293', 'motor driver']),
  p('drv_drv8825', 'DRV8825', 'DRV8825 Stepper Motor Driver', 'comparator', 'motor', 'mot_step_drv', '2.5A STEP/DIR', 'Carrier-16', 'TI', 'Bipolar STEP/DIR microstepping motor driver.', { deviceId: 'drv8825' }, ['drv8825', 'stepper driver', '8825']),
  p('drv_a4988', 'A4988', 'A4988 Microstepping Stepper Driver', 'comparator', 'motor', 'mot_step_drv', '2A STEP/DIR', 'Carrier-16', 'Allegro', 'Allegro DMOS microstepping STEP/DIR driver.', { deviceId: 'a4988' }, ['a4988', 'stepstick', 'stepper driver']),
  p('drv_md10c', 'MD10C-CYTRON', 'Cytron MD10C 13A DC Motor Driver', 'comparator', 'motor', 'mot_hbridge', '13A PWM/DIR', 'Module', 'Cytron', 'High-current 13A MOSFET H-bridge PWM/DIR driver.', { deviceId: 'cytron_md10c' }, ['cytron md10c', 'md10c', 'cytron']),
  p('disp_7seg', '5161AS-7SEG', '7-Segment LED Display', 'seven_seg', 'digital', 'dig_7seg', 'Common-Cathode', 'DIP-10', 'Kingbright', 'Live 7-segment Shockley LED digit display.', {}, ['7-segment', '7 segment', 'seven segment', 'display']),
  p('disp_lcd_i2c', 'LCD-16X2-I2C', '16x2 I2C LCD (PCF8574 Backpack)', 'lcd_16x2', 'digital', 'dig_lcd', 'I2C 0x27', '16x2 Module', 'Hitachi', 'HD44780 16x2 LCD driven via 2-wire I2C SCL/SDA.', { deviceId: 'lcd_16x2_i2c' }, ['16x2 i2c lcd', 'i2c lcd', 'lcd', 'pcf8574']),
  p('disp_ssd1306', 'SSD1306-OLED', 'SSD1306 128x64 I2C OLED Display', 'lcd_16x2', 'digital', 'dig_oled_matrix', 'I2C 0x3C OLED', '0.96-OLED', 'Solomon', '128x64 monochrome I2C OLED display controller.', { deviceId: 'ssd1306_oled' }, ['ssd1306', 'oled', '128x64', 'i2c display']),
  p('disp_matrix8x8', 'MAX7219-8X8', '8x8 LED Matrix Module (MAX7219)', 'lcd_16x2', 'digital', 'dig_oled_matrix', 'SPI 8x8 Matrix', 'FC-16', 'Maxim', '8x8 dot-matrix LED module controlled over 3-wire SPI.', { deviceId: 'matrix_8x8' }, ['8x8 led matrix', '8x8 matrix', 'max7219', 'led matrix']),
  p('disp_ws2812b', 'WS2812B', 'WS2812B NeoPixel Addressable RGB LED', 'led', 'semiconductor', 'semi_led_vis', '5V Single-Wire', '5050-4P', 'WorldSemi', 'Addressable smart RGB NeoPixel with DIN/DOUT cascade.', { deviceId: 'ws2812b' }, ['ws2812b', 'ws2812', 'neopixel', 'rgb led']),

  // === 15 POWER & ANALOG ICs ===
  p('pwr_lm7805', 'LM7805CT', 'LM7805 5V Linear Regulator', 'ldo_reg', 'analog_ic', 'ana_ldo_hv', '5.0V 1.5A', 'TO-220', 'TI / Fairchild', 'Classic 7805 5.0V positive voltage regulator.', { vOut: 5.0, vDropout: 1.8 }, ['lm7805', '7805', '5v regulator']),
  p('pwr_lm7812', 'LM7812CT', 'LM7812 12V Linear Regulator', 'ldo_reg', 'analog_ic', 'ana_ldo_hv', '12.0V 1.5A', 'TO-220', 'ON Semi', 'Classic 7812 12V positive voltage regulator.', { vOut: 12.0, vDropout: 1.8 }, ['lm7812', '7812', '12v regulator']),
  p('pwr_ams1117', 'AMS1117-3.3', 'AMS1117-3.3 3.3V LDO Regulator', 'ldo_reg', 'analog_ic', 'ana_ldo_3v3', '3.3V 1A LDO', 'SOT-223', 'AMS', 'Low-dropout 3.3V linear voltage regulator.', { vOut: 3.3, vDropout: 1.1 }, ['ams1117', 'ams1117-3.3', 'lm1117', '3.3v ldo']),
  p('pwr_lm317', 'LM317T', 'LM317 Adjustable Linear Regulator', 'ldo_reg', 'analog_ic', 'ana_ldo_hv', '1.25-37V Adj', 'TO-220', 'TI', 'Adjustable positive regulator holding Vout = Vadj + 1.25V.', { deviceId: 'lm317' }, ['lm317', 'adjustable regulator', '317']),
  p('pwr_lm2596', 'LM2596S-5.0', 'LM2596 3A Step-Down Buck Converter', 'buck_conv', 'analog_ic', 'ana_buck', '5.0V 3A Buck', 'TO-263-5', 'TI', 'Switching step-down buck DC-DC converter IC.', { vOut: 5.0, efficiency: 0.9 }, ['lm2596', 'buck', '2596']),
  p('pwr_mt3608', 'MT3608', 'MT3608 Step-Up Boost Converter', 'boost_conv', 'analog_ic', 'ana_boost', '12V 2A Boost', 'SOT23-6', 'AeroSemi', 'High-efficiency DC-DC step-up boost converter.', { vOut: 12.0, efficiency: 0.92 }, ['mt3608', 'boost', '3608']),
  p('ana_ne555_ic', 'NE555P', 'NE555 Precision Timer IC', 'timer_555', 'analog_ic', 'ana_555', '4.5-16V Timer', 'DIP-8', 'TI', 'Classic NE555 astable/monostable precision timer.', {}, ['ne555', 'lm555', '555', 'timer']),
  p('ana_ne556_ic', 'NE556N', 'NE556 Dual Precision Timer IC', 'timer_555', 'analog_ic', 'ana_555', 'Dual 555 DIP-14', 'DIP-14', 'TI', 'Dual independent 555 timer channels in DIP-14.', { deviceId: 'ne556' }, ['ne556', 'lm556', '556', 'dual timer']),
  p('ana_lm741', 'LM741CN', 'LM741 General-Purpose Op-Amp', 'opamp', 'analog_ic', 'ana_opamp_gp', '±15V Gain=200k', 'DIP-8', 'TI', 'Classic general-purpose operational amplifier.', { gain: 200000, railV: 15 }, ['lm741', '741', 'opamp', 'op-amp']),
  p('ana_lm358_ic', 'LM358P', 'LM358 Dual Single-Supply Op-Amp', 'opamp', 'analog_ic', 'ana_opamp_gp', '3-32V Op-Amp', 'DIP-8', 'TI', 'Single-supply ground-sensing op-amp.', { gain: 100000, railV: 12 }, ['lm358', '358', 'opamp']),
  p('ana_tl072_ic', 'TL072CP', 'TL072 Low-Noise JFET Op-Amp', 'opamp', 'analog_ic', 'ana_opamp_audio', 'JFET Audio ±15V', 'DIP-8', 'TI', 'Low-noise JFET-input audio & filter op-amp.', { gain: 200000, railV: 15 }, ['tl072', '072', 'jfet opamp']),
  p('ana_ads1115', 'ADS1115', 'ADS1115 16-Bit 4-Ch I2C ADC', 'adc_ic', 'analog_ic', 'ana_adc', '16-Bit I2C 0x48', 'VSSOP-10', 'TI', 'Precision 16-bit programmable gain I2C ADC.', { deviceId: 'ads1115' }, ['ads1115', '16-bit adc', 'i2c adc']),
  p('ana_mcp3008', 'MCP3008-I/P', 'MCP3008 10-Bit 8-Ch SPI ADC', 'adc_ic', 'analog_ic', 'ana_adc', '10-Bit SPI', 'DIP-16', 'Microchip', '8-channel 10-bit SAR ADC over hardware SPI.', { deviceId: 'mcp3008' }, ['mcp3008', 'spi adc', 'adc']),
  p('ana_mcp4725', 'MCP4725', 'MCP4725 12-Bit I2C DAC', 'dac_ic', 'analog_ic', 'ana_dac', '12-Bit I2C 0x60', 'SOT23-6', 'Microchip', 'Single-channel 12-bit rail-to-rail I2C DAC.', { deviceId: 'mcp4725' }, ['mcp4725', 'i2c dac', 'dac']),
  p('if_pc817_ic', 'PC817C', 'PC817 Photocoupler Optoisolator', 'optocoupler', 'interface', 'if_opto', '5kVrms CTR=200%', 'DIP-4', 'Sharp', 'Galvanically isolated LED-phototransistor optocoupler.', { ctr: 200, vf: 1.2 }, ['pc817', 'optocoupler', 'optoisolator', '817']),

  // === MISSING NAMED SEMICONDUCTORS & PASSIVE ARCHETYPES ===
  p('semi_irfz44n', 'IRFZ44N', 'IRFZ44N 55V 49A Power N-MOSFET', 'nmos', 'semiconductor', 'semi_nmos', '55V 49A Vth=2.8V', 'TO-220', 'Infineon', 'High-current HEXFET power N-channel MOSFET.', { vth: 2.8, kp: 2.0, maxPower: 94 }, ['irfz44n', 'irfz44', 'z44n', 'nmos', 'mosfet']),
  p('semi_bc547_n', 'BC547B', 'BC547 Small-Signal NPN Transistor', 'npn_bjt', 'semiconductor', 'semi_npn', '45V 100mA β=290', 'TO-92', 'Diotec', 'General-purpose small-signal NPN BJT.', { beta: 290, maxPower: 0.5 }, ['bc547', 'npn']),
  p('semi_cap_cer', 'MLCC-100N', 'Ceramic Capacitor (MLCC)', 'capacitor', 'passive', 'pas_cap_mlcc', '100nF 50V X7R', '0805', 'Murata', 'Non-polarized multilayer ceramic decoupling capacitor.', { capacitance: 100e-9, capType: 'ceramic', ratedVoltage: 50, polarized: false }, ['ceramic', 'ceramic capacitor', 'mlcc']),
  p('semi_cap_elec', 'CAP-ELEC-100U', 'Electrolytic Capacitor (Polarized)', 'capacitor', 'passive', 'pas_cap_elec', '100µF 25V', 'Radial', 'Nichicon', 'Polarized aluminum electrolytic capacitor (simulates reverse-polarity breakdown!).', { capacitance: 100e-6, capType: 'electrolytic', ratedVoltage: 25, polarized: true }, ['electrolytic', 'electrolytic capacitor', 'polarized capacitor']),
  p('semi_cap_tant', 'CAP-TANT-10U', 'Tantalum Capacitor (Polarized)', 'capacitor', 'passive', 'pas_cap_tant', '10µF 16V', 'Case-B', 'KEMET', 'Solid tantalum polarized SMD capacitor.', { capacitance: 10e-6, capType: 'tantalum', ratedVoltage: 16, polarized: true }, ['tantalum', 'tantalum capacitor']),
  p('semi_cap_film', 'CAP-FILM-1U', 'Polypropylene Film Capacitor', 'capacitor', 'passive', 'pas_cap_film', '1µF 250V MKP', 'Box-Film', 'WIMA', 'Low-loss audio & snubber film capacitor.', { capacitance: 1e-6, capType: 'film', ratedVoltage: 250, polarized: false }, ['film', 'film capacitor', 'wima', 'mkp']),
  p('semi_cap_super', 'SUPERCAP-1F', 'Supercapacitor (EDLC 1F 5.5V)', 'capacitor', 'passive', 'pas_cap_super', '1.0F 5.5V', 'EDLC', 'Maxwell', 'Electric double-layer energy storage supercapacitor.', { capacitance: 1.0, capType: 'supercap', ratedVoltage: 5.5, polarized: true }, ['supercapacitor', 'supercap', 'edlc', 'ultracap']),
  p('semi_cap_var', 'TRIMMER-CAP', 'Variable / Trimmer Capacitor', 'capacitor', 'passive', 'pas_cap_trim', '5-60pF Trimmer', 'Trimmer', 'Sprague', 'Mechanically tunable RF variable capacitor.', { capacitance: 47e-12, capType: 'trimmer', ratedVoltage: 50, polarized: false }, ['variable capacitor', 'trimmer capacitor', 'tuning cap']),
  p('pas_therm_ntc', 'NTC-10K', 'NTC Thermistor (Negative Temp Coeff)', 'thermistor', 'passive', 'pas_ntc', '10kΩ β=3950', 'Radial', 'Vishay', 'Steinhart-Hart NTC temperature sensor.', { thermType: 'ntc', thermMode: 'ntc', r25: 10000, beta: 3950, tempC: 25, temperatureC: 25 }, ['ntc', 'ntc thermistor', 'thermistor']),
  p('pas_therm_ptc', 'PTC-1K', 'PTC Thermistor (Positive Temp Coeff)', 'thermistor', 'passive', 'pas_ptc_temp', '1kΩ @25°C PTC', 'Radial', 'Murata', 'PTC positive temperature coefficient thermal resistor.', { thermType: 'ptc', thermMode: 'ptc', r25: 1000, beta: 3950, tempC: 25, temperatureC: 25 }, ['ptc', 'ptc thermistor', 'thermistor']),

  // === 12 DIGITAL LOGIC (74xx & 40xx) ===
  p('dig_74hc00', '74HC00', '74HC00 Quad 2-Input NAND Gate', 'gate_nand', 'digital', 'dig_nand', '2-6V CMOS NAND', 'DIP-14', 'TI / Nexperia', 'Quad 2-input positive-NAND gate (SN74HC00N).', { vdd: 5.0 }, ['74hc00', '7400', 'nand']),
  p('dig_74hc04', '74HC04', '74HC04 Hex Inverter (NOT Gate)', 'gate_not', 'digital', 'dig_not', '2-6V CMOS NOT', 'DIP-14', 'TI / Nexperia', 'Hex inverter / NOT logic gate (SN74HC04N).', { vdd: 5.0 }, ['74hc04', '7404', 'inverter', 'not']),
  p('dig_74hc08', '74HC08', '74HC08 Quad 2-Input AND Gate', 'gate_and', 'digital', 'dig_and', '2-6V CMOS AND', 'DIP-14', 'TI / Nexperia', 'Quad 2-input positive-AND gate (SN74HC08N).', { vdd: 5.0 }, ['74hc08', '7408', 'and']),
  p('dig_74hc32', '74HC32', '74HC32 Quad 2-Input OR Gate', 'gate_or', 'digital', 'dig_or', '2-6V CMOS OR', 'DIP-14', 'TI / Nexperia', 'Quad 2-input positive-OR gate (SN74HC32N).', { vdd: 5.0 }, ['74hc32', '7432', 'or']),
  p('dig_74hc86', '74HC86', '74HC86 Quad 2-Input XOR Gate', 'gate_xor', 'digital', 'dig_xor', '2-6V CMOS XOR', 'DIP-14', 'TI / Nexperia', 'Quad 2-input exclusive-OR gate (SN74HC86N).', { vdd: 5.0 }, ['74hc86', '7486', 'xor']),
  p('dig_74hc595', '74HC595', '74HC595 8-Bit Shift Register', 'counter4', 'digital', 'dig_74xx_shift', 'SIPO + Latch', 'DIP-16', 'TI / Nexperia', '8-bit serial-in parallel-out shift register with output storage latch.', { deviceId: 'ic_74hc595' }, ['74hc595', '595', 'shift register']),
  p('dig_74hc165', '74HC165', '74HC165 Parallel-Load Shift Register', 'counter4', 'digital', 'dig_74xx_shift', '8-Bit PISO', 'DIP-16', 'TI / Nexperia', 'Parallel-in serial-out shift register IC.', { deviceId: 'ic_74hc165' }, ['74hc165', '165', 'piso']),
  p('dig_74hc138', '74HC138', '74HC138 3-to-8 Line Decoder', 'mux4', 'digital', 'dig_74xx_shift', '3-to-8 Demux', 'DIP-16', 'TI / Nexperia', 'High-speed 3-to-8 inverting line decoder.', { deviceId: 'ic_74hc138' }, ['74hc138', '138', 'decoder']),
  p('dig_74hc244', '74HC244', '74HC244 Tri-State Line Buffer', 'buffer_tristate', 'interface', 'if_tribuf', 'Octal Buffer', 'DIP-20', 'TI / Nexperia', 'Tri-state non-inverting line driver array.', { deviceId: 'ic_74hc244' }, ['74hc244', '244', 'buffer']),
  p('dig_74hc245', '74HC245', '74HC245 Bidirectional Bus Transceiver', 'level_shifter', 'interface', 'if_lvl', 'Dir + OE/', 'DIP-20', 'TI / Nexperia', 'Bidirectional octal CMOS bus transceiver.', { deviceId: 'ic_74hc245' }, ['74hc245', '245', 'bus transceiver']),
  p('dig_cd4017', 'CD4017BE', 'CD4017 Decade Johnson Counter', 'counter4', 'digital', 'dig_40xx_cnt', '1-of-10 Ring', 'DIP-16', 'TI', '5-stage CMOS decade counter with decoded one-hot outputs.', { deviceId: 'ic_cd4017' }, ['cd4017', '4017', 'johnson counter', 'decade counter']),
  p('dig_cd4026', 'CD4026BE', 'CD4026 Decade Counter + 7-Seg Driver', 'counter4', 'digital', 'dig_40xx_cnt', 'Counter+7Seg', 'DIP-16', 'TI', 'CMOS decade counter with integrated 7-segment display decoder.', { deviceId: 'ic_cd4026' }, ['cd4026', '4026', '7-segment counter']),
];

/** Lab sources from `engine/sources`: mains, noise, behavioural and the four dependent sources. */
export const SOURCE_NAMED_PARTS: NamedPartSeed[] = Object.values(SOURCE_DEVICE_DEFS).map((d) =>
  p(d.deviceId, d.shortName, d.name, d.type, 'power', d.type === 'func_gen' ? 'pwr_ac_wave' : /ccs$/.test(d.deviceId) ? 'pwr_isrc' : 'pwr_dc_rail',
    'Lab source', 'Virtual', 'Eleclyra', d.description, { ...d.defaultProps }, [d.shortName.toLowerCase(), d.deviceId.slice(4), 'source']),
);

/** First wave (85 hand-picked flagship parts) followed by the second wave in `namedPartsExtra.ts`. */
export const CURATED_NAMED_PARTS: NamedPartSeed[] = [...BASE_NAMED_PARTS, ...EXTRA_NAMED_PARTS];
