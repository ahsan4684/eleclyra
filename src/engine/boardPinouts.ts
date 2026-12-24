import type { PinSpec } from './dipPackage.ts';

/**
 * Physical header pinouts of the development boards, listed in the order the pins sit on the real board
 * (left header top→bottom, then right header top→bottom), so wiring on screen matches wiring on the bench.
 *
 * Token format: `id|label|bit|adc`
 *   - `bit`  GPIO bit the firmware drives (pins without one are wireable but have no firmware function:
 *            reset, boot, oscillator, VIN, or pins the simulator core cannot drive)
 *   - `adc`  ADC channel, when `analogRead` works on the pin
 *   - ids `3v3…`, `5v…` are supply outputs and ids `gnd…` are board ground (several may exist)
 */
interface BoardPinout {
  arch: string;
  left: string;
  right: string;
  /** Extra C names, e.g. LED_BUILTIN */
  macros?: Record<string, number>;
  /** Real GPIO numbers that live on another firmware bit (numbers above 31 do not fit the 32-bit port) */
  aliases?: Record<number, number>;
}

const range = (from: number, to: number): number[] => {
  const step = from <= to ? 1 : -1;
  return Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => from + i * step);
};

/**
 * ATmega16A / ATmega32A, PDIP-40, datasheet pin order (1-20 down the left, 40-21 down the right).
 * Sketch numbers follow MightyCore's "standard" pinout: PB0-7 = 0-7, PD0-7 = 8-15, PC0-7 = 16-23, PA0-7 = 24-31 (A0-A7).
 */
const MEGA32_DIP40: Pick<BoardPinout, 'left' | 'right' | 'macros'> = {
  left: [
    'pb0|PB0/D0|0 pb1|PB1/D1|1 pb2|PB2/D2|2 pb3|PB3/D3~|3 pb4|PB4/SS/D4|4 pb5|PB5/MOSI/D5|5 pb6|PB6/MISO/D6|6 pb7|PB7/SCK/D7|7',
    'rst|RESET 5v|VCC gnd|GND xtal2|XTAL2 xtal1|XTAL1',
    'pd0|PD0/RX/D8|8 pd1|PD1/TX/D9|9 pd2|PD2/INT0/D10|10 pd3|PD3/INT1/D11|11 pd4|PD4/D12~|12 pd5|PD5/D13~|13 pd6|PD6/D14|14',
  ].join(' '),
  right: [
    ...range(0, 7).map((i) => `pa${i}|PA${i}/A${i}|${24 + i}|${i}`),
    'aref|AREF gnd2|GND 5v2|AVCC',
    ...range(7, 2).map((i) => `pc${i}|PC${i}/D${16 + i}|${16 + i}`),
    'pc1|PC1/SDA/D17|17 pc0|PC0/SCL/D16|16 pd7|PD7/D15~|15',
  ].join(' '),
  macros: {
    LED_BUILTIN: 0,
    ...Object.fromEntries(range(0, 7).map((i) => [`A${i}`, 24 + i])),
    SS: 4,
    MOSI: 5,
    MISO: 6,
    SCK: 7,
    SCL: 16,
    SDA: 17,
  },
};

const ATMEGA328_DIP28: Pick<BoardPinout, 'left' | 'right'> = {
  left: 'rst|PC6/RST d0|PD0/RX|0 d1|PD1/TX|1 d2|PD2|2 d3|PD3~|3 d4|PD4|4 5v|VCC gnd|GND xtal1|XTAL1 xtal2|XTAL2 d5|PD5~|5 d6|PD6~|6 d7|PD7|7 d8|PB0|8',
  right: 'a5|PC5/SCL|19|5 a4|PC4/SDA|18|4 a3|PC3|17|3 a2|PC2|16|2 a1|PC1|15|1 a0|PC0|14|0 gnd2|GND aref|AREF 5v2|AVCC d13|PB5/SCK|13 d12|PB4/MISO|12 d11|PB3/MOSI~|11 d10|PB2~|10 d9|PB1~|9',
};

/**
 * ATmega2560, TQFP-100 in datasheet order (pins 1-50 down the left, 51-100 down the right). Pins that the Arduino
 * Mega 2560 brings out carry its names (D0-D53, A0-A15 = 54-69); the other port pins are numbered 70 upwards.
 */
const ATMEGA2560_TQFP100 = ((): Pick<BoardPinout, 'left' | 'right' | 'macros'> => {
  const tokens = [
    'PG5:4 PE0:0 PE1:1 PE2 PE3:5 PE4:2 PE5:3 PE6 PE7 VCC GND PH0:17 PH1:16 PH2 PH3:6 PH4:7 PH5:8 PH6:9',
    'PB0:53 PB1:52 PB2:51 PB3:50 PB4:10 PB5:11 PB6:12 PB7:13 PH7 PG3 PG4 RESET VCC GND XTAL2 XTAL1',
    'PL0:49 PL1:48 PL2:47 PL3:46 PL4:45 PL5:44 PL6:43 PL7:42 PD0:21 PD1:20 PD2:19 PD3:18 PD4 PD5 PD6 PD7:38',
    'PG0:41 PG1:40 PC0:37 PC1:36 PC2:35 PC3:34 PC4:33 PC5:32 PC6:31 PC7:30 VCC GND PJ0:15 PJ1:14 PJ2 PJ3 PJ4 PJ5 PJ6 PG2:39',
    'PA7:29 PA6:28 PA5:27 PA4:26 PA3:25 PA2:24 PA1:23 PA0:22 PJ7 VCC GND',
    'PK7:69 PK6:68 PK5:67 PK4:66 PK3:65 PK2:64 PK1:63 PK0:62 PF7:61 PF6:60 PF5:59 PF4:58 PF3:57 PF2:56 PF1:55 PF0:54',
    'AREF GND AVCC',
  ]
    .join(' ')
    .split(' ');
  const seen: Record<string, number> = {};
  const unique = (id: string) => {
    const n = (seen[id] = (seen[id] ?? 0) + 1);
    return n === 1 ? id : `${id}${n}`;
  };
  let extra = 70;
  const out = tokens.map((t) => {
    const [name, num] = t.split(':') as [string, string?];
    if (name === 'VCC' || name === 'AVCC') return `${unique('5v')}|${name}`;
    if (name === 'GND') return `${unique('gnd')}|GND`;
    if (name === 'RESET') return 'rst|RESET';
    if (!/^P[A-L]\d$/.test(name)) return `${name.toLowerCase()}|${name}`;
    if (num === undefined) return `${name.toLowerCase()}|${name}|${extra++}`;
    const n = Number(num);
    if (n >= 54) return `a${n - 54}|${name}/A${n - 54}|${n}|${n - 54}`;
    return `d${n}|${name}/D${n}|${n}`;
  });
  return {
    left: out.slice(0, 50).join(' '),
    right: out.slice(50).join(' '),
    macros: { LED_BUILTIN: 13, ...Object.fromEntries(range(0, 15).map((i) => [`A${i}`, 54 + i])), SS: 53, MOSI: 51, MISO: 50, SCK: 52, SDA: 20, SCL: 21 },
  };
})();

const BOARDS: Record<string, BoardPinout> = {
  atmega32a_dip: { arch: 'avr_atmega32', ...MEGA32_DIP40 },
  atmega16a_dip: { arch: 'avr_atmega16', ...MEGA32_DIP40 },
  atmega8a_dip: {
    arch: 'avr_atmega8',
    left: ATMEGA328_DIP28.left.replace(/(PD[356])~/g, '$1'),
    right: ATMEGA328_DIP28.right,
  },
  atmega2560_tqfp: { arch: 'avr_atmega2560', ...ATMEGA2560_TQFP100 },
  esp32_devkit: {
    arch: 'esp32',
    left: 'rst|EN io36|VP/36|9|1 io39|VN/39|10|2 io34|D34|8|0 io35|D35|11|3 io32|D32|6|6 io33|D33|7|7 io25|D25|25|8 io26|D26|26|9 io27|D27|27|10 io14|D14|14|11 io12|D12|12|12 io13|D13|13|13 gnd|GND vin|VIN',
    right: 'io23|D23/MOSI|23 io22|D22/SCL|22 tx0|TX0|1 rx0|RX0|3 io21|D21/SDA|21 io19|D19/MISO|19 io18|D18/SCK|18 io5|D5/CS|5 io17|TX2/17|17 io16|RX2/16|16 io4|D4|4|14 io2|D2/LED|2|15 io15|D15|15|16 gnd2|GND 3v3|3V3',
    macros: { LED_BUILTIN: 2 },
    aliases: { 32: 6, 33: 7, 34: 8, 35: 11, 36: 9, 39: 10 },
  },
  /**
   * Bare ESP32-WROOM-32 module in datasheet pin order (pins 1-24 down the left, then 38 down to 25 on the right, then the
   * ground pad). There is no regulator: 3V3 (pin 2) is a supply INPUT and must be fed 3.0-3.6 V. IO6-IO11 are wired to the
   * module's own flash, so they are listed but have no firmware function.
   */
  esp32_wroom32: {
    arch: 'esp32',
    left: 'gnd|GND vdd|3V3 rst|EN io36|SENSOR_VP/IO36|9|1 io39|SENSOR_VN/IO39|10|2 io34|IO34|8|0 io35|IO35|11|3 io32|IO32|6|6 io33|IO33|7|7 io25|IO25|25|8 io26|IO26|26|9 io27|IO27|27|10 io14|IO14|14|11 io12|IO12|12|12 gnd2|GND io13|IO13|13|13 io9|SD2/IO9 io10|SD3/IO10 io11|CMD/IO11 io6|CLK/IO6 io7|SD0/IO7 io8|SD1/IO8 io15|IO15|15|16 io2|IO2/LED|2|15',
    right: 'gnd3|GND io23|IO23/MOSI|23 io22|IO22/SCL|22 tx0|TXD0/IO1|1 rx0|RXD0/IO3|3 io21|IO21/SDA|21 nc|NC io19|IO19/MISO|19 io18|IO18/SCK|18 io5|IO5/CS|5 io17|IO17|17 io16|IO16|16 io4|IO4|4|14 io0|IO0/BOOT|0|17 gnd4|GND-PAD',
    macros: { LED_BUILTIN: 2 },
    aliases: { 32: 6, 33: 7, 34: 8, 35: 11, 36: 9, 39: 10 },
  },
  esp32_s3: {
    arch: 'esp32_s3',
    left: '3v3|3V3 3v32|3V3 rst|RST io4|IO4|4|4 io5|IO5|5|5 io6|IO6|6|6 io7|IO7|7|7 io15|IO15|15|14 io16|IO16|16|15 io17|IO17|17|16 io18|IO18|18|17 io8|IO8/SDA|8|0 io3|IO3|3|3 io46|IO46 io9|IO9/SCL|9|8 io10|IO10|10|9 io11|IO11|11|10 io12|IO12|12|11 io13|IO13|13|12 io14|IO14|14|13 5v|5V gnd|GND',
    right: 'gnd2|GND io43|TX/43|22 io44|RX/44|23 io1|IO1|1|1 io2|IO2|2|2 io42|IO42|24 io41|IO41|25 io40|IO40|26 io39|IO39|27 io38|IO38/LED|28 io37|IO37 io36|IO36 io35|IO35 io0|IO0/BOOT|0 io45|IO45|29 io48|IO48|30 io47|IO47|31 io21|IO21|21 io20|IO20/D+|20|19 io19|IO19/D-|19|18 gnd3|GND gnd4|GND',
    macros: { LED_BUILTIN: 28 },
    aliases: { 38: 28, 39: 27, 40: 26, 41: 25, 42: 24, 43: 22, 44: 23, 45: 29, 47: 31, 48: 30 },
  },
  esp32_c3: {
    arch: 'esp32_c3',
    left: '5v|5V gnd|GND 3v3|3V3 io4|IO4|4|4 io3|IO3|3|3 io2|IO2|2|2 io1|IO1|1|1 io0|IO0|0|0',
    right: 'io5|IO5|5|8 io6|IO6|6 io7|IO7|7 io8|IO8/SDA/LED|8 io9|IO9/SCL|9 io10|IO10|10 io20|RX/20|20 io21|TX/21|21',
    macros: { LED_BUILTIN: 8 },
  },
  esp8266_nodemcu: {
    arch: 'esp8266',
    left: 'a0|A0|17|0 rsv|RSV rsv2|RSV sd3|SD3/10|10 sd2|SD2/9|9 sd1|SD1 cmd|CMD sd0|SD0 clk|CLK gnd|GND 3v3|3V3 en|EN rst|RST gnd2|GND vin|VIN',
    right: 'd0|D0/16|16 d1|D1/SCL|5 d2|D2/SDA|4 d3|D3/0|0 d4|D4/LED|2 3v32|3V3 gnd3|GND d5|D5/SCK|14 d6|D6/MISO|12 d7|D7/MOSI|13 d8|D8/CS|15 rx|RX|3 tx|TX|1 gnd4|GND 3v33|3V3',
    macros: { LED_BUILTIN: 2 },
  },
  esp01: {
    arch: 'esp8266',
    left: 'gnd|GND d4|GPIO2|2 d3|GPIO0|0 rx|RX|3',
    right: 'tx|TX|1 en|CH_PD rst|RST vcc|VCC',
  },
  arduino_nano: {
    arch: 'avr_nano',
    left: 'd1|D1/TX|1 d0|D0/RX|0 rst|RST gnd|GND d2|D2|2 d3|D3~|3 d4|D4|4 d5|D5~|5 d6|D6~|6 d7|D7|7 d8|D8|8 d9|D9~|9 d10|D10~|10 d11|D11/MOSI~|11 d12|D12/MISO|12',
    right: 'vin|VIN gnd2|GND rst2|RST 5v|5V a7|A7 a6|A6 a5|A5/SCL|19|5 a4|A4/SDA|18|4 a3|A3|17|3 a2|A2|16|2 a1|A1|15|1 a0|A0|14|0 aref|AREF 3v3|3V3 d13|D13/LED|13',
  },
  // 5 V / 16 MHz Pro Mini; A4-A7 are the inboard holes
  arduino_pro_mini: {
    arch: 'avr_nano',
    left: 'd1|TXO/D1|1 d0|RXI/D0|0 rst|RST gnd|GND d2|D2|2 d3|D3~|3 d4|D4|4 d5|D5~|5 d6|D6~|6 d7|D7|7 d8|D8|8 d9|D9~|9 a4|A4/SDA|18|4 a5|A5/SCL|19|5',
    right: 'vin|RAW gnd2|GND rst2|RST 5v|VCC a3|A3|17|3 a2|A2|16|2 a1|A1|15|1 a0|A0|14|0 d13|D13/LED|13 d12|D12/MISO|12 d11|D11/MOSI~|11 d10|D10~|10 a6|A6 a7|A7',
  },
  wemos_d1_mini: {
    arch: 'esp8266',
    left: 'rst|RST a0|A0|17|0 d0|D0/16|16 d5|D5/SCK|14 d6|D6/MISO|12 d7|D7/MOSI|13 d8|D8/CS|15 3v3|3V3',
    right: 'tx|TX|1 rx|RX|3 d1|D1/SCL|5 d2|D2/SDA|4 d3|D3/0|0 d4|D4/LED|2 gnd|GND 5v|5V',
    macros: { LED_BUILTIN: 2 },
  },
  arduino_mega: {
    arch: 'avr_mega',
    left: 'rst|RST 3v3|3V3 5v|5V gnd|GND gnd2|GND vin|VIN a0|A0|14|0 a1|A1|15|1 a2|A2|16|2 a3|A3|17|3 a4|A4|18|4 a5|A5|19|5 a6|A6 a7|A7 a8|A8 a9|A9 a10|A10 a11|A11 a12|A12 a13|A13 a14|A14 a15|A15 d22|D22 d24|D24 d26|D26 d28|D28 d30|D30 d32|D32 d34|D34 d36|D36 d38|D38 d40|D40 d42|D42 d44|D44~ d46|D46~ d48|D48 d50|D50/MISO d52|D52/SCK 5v2|5V gnd3|GND',
    right: 'scl|SCL aref|AREF gnd4|GND d13|D13/LED~|13 d12|D12~|12 d11|D11~|11 d10|D10~|10 d9|D9~|9 d8|D8~|8 d7|D7~|7 d6|D6~|6 d5|D5~|5 d4|D4~|4 d3|D3~|3 d2|D2~|2 d1|TX0|1 d0|RX0|0 d14|TX3 d15|RX3 d16|TX2 d17|RX2 d18|TX1 d19|RX1 sda|SDA d23|D23 d25|D25 d27|D27 d29|D29 d31|D31 d33|D33 d35|D35 d37|D37 d39|D39 d41|D41 d43|D43 d45|D45~ d47|D47 d49|D49 d51|D51/MOSI d53|D53/SS',
  },
  arduino_leonardo: {
    arch: 'avr_leonardo',
    left: 'ioref|IOREF rst|RST 3v3|3V3 5v|5V gnd|GND gnd2|GND vin|VIN a0|A0|14|0 a1|A1|15|1 a2|A2|16|2 a3|A3|17|3 a4|A4|18|4 a5|A5|19|5',
    right: 'scl|SCL sda|SDA aref|AREF gnd3|GND d13|D13/LED~|13 d12|D12|12 d11|D11~|11 d10|D10~|10 d9|D9~|9 d8|D8|8 d7|D7|7 d6|D6~|6 d5|D5~|5 d4|D4|4 d3|D3/SCL~|3 d2|D2/SDA|2 d1|D1/TX|1 d0|D0/RX|0',
  },
  attiny85: {
    arch: 'avr_attiny85',
    left: 'rst|PB5/RST pb3|PB3/A3|3|3 pb4|PB4/A2|4|2 gnd|GND',
    right: '5v|VCC pb2|PB2/SCK|2|1 pb1|PB1/MISO~|1 pb0|PB0/MOSI~|0',
  },
  atmega328p_dip: { arch: 'avr_atmega328p', ...ATMEGA328_DIP28 },
  attiny13a: {
    arch: 'avr_attiny85',
    left: 'rst|PB5/RST pb3|PB3/A3|3|3 pb4|PB4/A2|4|2 gnd|GND',
    right: '5v|VCC pb2|PB2/SCK|2|1 pb1|PB1/MISO~|1 pb0|PB0/MOSI~|0',
  },
  stm32f103: {
    arch: 'stm32f103',
    left: 'vbat|VBAT pc13|PC13/LED|13 pc14|PC14|30 pc15|PC15|31 pa0|PA0|0|0 pa1|PA1|1|1 pa2|PA2/TX2|2|2 pa3|PA3/RX2|3|3 pa4|PA4/CS|4|4 pa5|PA5/SCK|5|5 pa6|PA6/MISO|6|6 pa7|PA7/MOSI|7|7 pb0|PB0|17|8 pb1|PB1|18|9 pb10|PB10|24 pb11|PB11|25 rst|RST 3v3|3V3 gnd|GND gnd2|GND',
    right: 'pb12|PB12|26 pb13|PB13|27 pb14|PB14|28 pb15|PB15|29 pa8|PA8|8 pa9|PA9/TX1|9 pa10|PA10/RX1|10 pa11|PA11|14 pa12|PA12|15 pa15|PA15|16 pb3|PB3|19 pb4|PB4|20 pb5|PB5|21 pb6|PB6/SCL|11 pb7|PB7/SDA|12 pb8|PB8|22 pb9|PB9|23 5v|5V gnd3|GND 3v32|3V3',
    macros: { LED_BUILTIN: 13 },
  },
  stm32f411: {
    arch: 'stm32f411',
    left: 'pb12|PB12|26 pb13|PB13|27 pb14|PB14|28 pb15|PB15|29 pa8|PA8|8 pa9|PA9/TX|9 pa10|PA10/RX|10 pa11|PA11|14 pa12|PA12|15 pa15|PA15|16 pb3|PB3|19 pb4|PB4|20 pb5|PB5|21 pb6|PB6/SCL|11 pb7|PB7/SDA|12 pb8|PB8|22 pb9|PB9|23 5v|5V gnd|GND 3v3|3V3',
    right: 'vbat|VBAT pc13|PC13/LED|13 pc14|PC14|30 pc15|PC15|31 rst|RST pa0|PA0/KEY|0|0 pa1|PA1|1|1 pa2|PA2|2|2 pa3|PA3|3|3 pa4|PA4/CS|4|4 pa5|PA5/SCK|5|5 pa6|PA6/MISO|6|6 pa7|PA7/MOSI|7|7 pb0|PB0|17|8 pb1|PB1|18|9 pb2|PB2|25 pb10|PB10|24 3v32|3V3 gnd2|GND 5v2|5V',
    macros: { LED_BUILTIN: 13 },
  },
  stm32f401: {
    arch: 'stm32f401',
    left: 'ioref|IOREF rst|NRST 3v3|3V3 5v|5V gnd|GND gnd2|GND vin|VIN pa0|A0/PA0|0|0 pa1|A1/PA1|1|1 pa4|A2/PA4|4|4 pb0|A3/PB0|14|8 pc1|A4/PC1|15|9 pc0|A5/PC0|16|10 pc13|BTN/PC13|13',
    right: 'pb8|D15/SCL/PB8|23 pb9|D14/SDA/PB9|22 aref|AREF gnd3|GND pa5|D13/LED/PA5|5|5 pa6|D12/PA6|6 pa7|D11/PA7|7 pb6|D10/PB6|11 pc7|D9/PC7|21 pa9|D8/PA9|9 pa8|D7/PA8|8 pb10|D6/PB10|20 pb4|D5/PB4|19 pb5|D4/PB5|18 pb3|D3/PB3|17 pa10|D2/PA10|10 pa2|D1/TX/PA2|2|2 pa3|D0/RX/PA3|3|3 pb7|CN7/PB7|12',
    macros: { LED_BUILTIN: 5, A0: 0, A1: 1, A2: 4, A3: 14, A4: 15, A5: 16 },
  },
  pic16f877a: {
    arch: 'pic16f877a',
    left: 'rst|MCLR ra0|RA0/AN0|14|0 ra1|RA1/AN1|15|1 ra2|RA2/AN2|16|2 ra3|RA3/AN3|17|3 ra4|RA4|24 ra5|RA5/AN4|18|4 re0|RE0/AN5|19|5 re1|RE1/AN6|20|6 re2|RE2/AN7|32|7 5v|VDD gnd|VSS osc1|OSC1 osc2|OSC2 rc0|RC0|21 rc1|RC1/CCP2|22 rc2|RC2/CCP1|9 rc3|RC3/SCL|23 rd0|RD0|0 rd1|RD1|1',
    right: 'rb7|RB7|31 rb6|RB6|30 rb5|RB5|29 rb4|RB4|6 rb3|RB3|5 rb2|RB2|4 rb1|RB1|3 rb0|RB0/INT|2 5v2|VDD gnd2|VSS rd7|RD7|28 rd6|RD6|27 rd5|RD5|26 rd4|RD4|25 rc7|RC7/RX|12 rc6|RC6/TX|11 rc5|RC5|13 rc4|RC4/SDA|10 rd3|RD3|8 rd2|RD2|7',
  },
  at89c51: {
    arch: 'intel_8051',
    left: 'p1_0|P1.0|2 p1_1|P1.1|3 p1_2|P1.2|4 p1_3|P1.3|5 p1_4|P1.4|6 p1_5|P1.5|7 p1_6|P1.6|0 p1_7|P1.7|1 rst|RST p3_0|P3.0/RXD|11 p3_1|P3.1/TXD|12 p3_2|P3.2/INT0|8 p3_3|P3.3/INT1|13 p3_4|P3.4/T0|14 p3_5|P3.5/T1|15 p3_6|P3.6/WR|16 p3_7|P3.7/RD|17 xtal2|XTAL2 xtal1|XTAL1 gnd|GND',
    right: '5v|VCC p0_0|P0.0|18 p0_1|P0.1|19 p0_2|P0.2|20 p0_3|P0.3|21 p0_4|P0.4|22 p0_5|P0.5|23 p0_6|P0.6|24 p0_7|P0.7|25 ea|EA/VPP ale|ALE psen|PSEN p2_7|P2.7|31 p2_6|P2.6|30 p2_5|P2.5|29 p2_4|P2.4|28 p2_3|P2.3|27 p2_2|P2.2|26 p2_1|P2.1|10 p2_0|P2.0|9',
  },
  msp430g2553: {
    arch: 'msp430g2553',
    left: '3v3|VCC p1_0|P1.0/LED|2|2 p1_1|P1.1/RX|3|3 p1_2|P1.2/TX|4|4 p1_3|P1.3/A3|5|5 p1_4|P1.4|8|0 p1_5|P1.5|12|8 p2_0|P2.0|9 p2_1|P2.1/PWM|10 p2_2|P2.2|11',
    right: 'gnd|GND p2_6|P2.6/XIN|16 p2_7|P2.7/XOUT|17 test|TEST rst|RST p1_7|P1.7/SDA|7|7 p1_6|P1.6/SCL/LED2|6|6 p2_5|P2.5|15 p2_4|P2.4|14 p2_3|P2.3|13',
    // analogRead(A0..A7) = P1.0..P1.7
    macros: { LED_BUILTIN: 2, A0: 2, A1: 3, A2: 4, A3: 5, A4: 8, A5: 12, A6: 6, A7: 7 },
  },
  teensy40: {
    arch: 'teensy40',
    left: 'gnd|GND d0|0/RX1|0 d1|1/TX1|1 d2|2~|2 d3|3~|3 d4|4~|4 d5|5~|5 d6|6~|6 d7|7~|7 d8|8~|8 d9|9~|9 d10|10/CS|10 d11|11/MOSI|11 d12|12/MISO|12',
    right: 'vin|VIN gnd2|GND 3v3|3V3 d23|23/A9|23 d22|22/A8|22 d21|21/A7|21|7 d20|20/A6|20|6 a5|A5/SCL|19|5 a4|A4/SDA|18|4 a3|A3|17|3 a2|A2|16|2 a1|A1|15|1 a0|A0|14|0 d13|13/LED|13',
    macros: { LED_BUILTIN: 13, A6: 20, A7: 21, A8: 22, A9: 23 },
  },
};

interface ParsedPin {
  id: string;
  label: string;
  bit?: number;
  adc?: number;
}

const parse = (row: string): ParsedPin[] =>
  row.split(' ').map((token) => {
    const [id, label, bit, adc] = token.split('|') as [string, string, string?, string?];
    return {
      id,
      label,
      ...(bit !== undefined ? { bit: Number(bit) } : {}),
      ...(adc !== undefined ? { adc: Number(adc) } : {}),
    };
  });

const toSpec = (p: ParsedPin): PinSpec => {
  if (/^(3v3|5v)\d*$/.test(p.id)) return [p.id, p.label, 'power', 'out'];
  if (/^gnd\d*$/.test(p.id)) return [p.id, p.label, 'power', 'bidir'];
  // bare modules take their supply on `vdd` / `vcc` instead of making their own rails
  if (p.id === 'vdd' || p.id === 'vcc') return [p.id, p.label, 'power', 'in'];
  // pins without a firmware function are plain analog terminals (wireable, never driven by the digital engine)
  return [p.id, p.label, p.bit === undefined ? 'analog' : 'mixed', 'bidir'];
};

export function boardPinSpecs(deviceId: string): { left: PinSpec[]; right: PinSpec[] } {
  const b = BOARDS[deviceId];
  if (!b) throw new Error(`No pinout for board '${deviceId}'`);
  return { left: parse(b.left).map(toSpec), right: parse(b.right).map(toSpec) };
}

const byArch = (arch: string): BoardPinout | undefined => Object.values(BOARDS).find((b) => b.arch === arch);

/** GPIO routing of a board's firmware-controllable pins */
export function boardGpio(arch: string): Array<{ pinId: string; label: string; bit: number; adc?: number }> {
  const b = byArch(arch);
  if (!b) throw new Error(`No pinout for MCU architecture '${arch}'`);
  return [...parse(b.left), ...parse(b.right)]
    .filter((p) => p.bit !== undefined)
    .map((p) => ({ pinId: p.id, label: p.label, bit: p.bit!, ...(p.adc !== undefined ? { adc: p.adc } : {}) }));
}

/** boardGpio() plus pins that only another package of the same chip brings out */
export function firmwareGpio(arch: string): ReturnType<typeof boardGpio> {
  // the bare WROOM-32 module has IO0, which the DevKit keeps for its BOOT button
  const extra = arch === 'esp32' ? [{ pinId: 'io0', label: 'IO0/BOOT', bit: 0, adc: 17 }] : [];
  return [...boardGpio(arch), ...extra];
}

export interface AvrChipRoute {
  pinId: string;
  port: string;
  bit: number;
  adcChannel?: number;
  /** Arduino-style pin number printed on the symbol (MightyCore / Arduino Mega numbering) */
  arduino: number;
}

/** AVR port/bit behind every firmware pin of a chip whose labels start with the port name (`PB0/D0`, `PF0/A0`) */
export function avrPinRoutes(arch: string): AvrChipRoute[] {
  return boardGpio(arch).map((p) => {
    const port = /P([A-L])([0-7])/.exec(p.label);
    if (!port) throw new Error(`Pin '${p.pinId}' of '${arch}' does not name its AVR port`);
    return {
      pinId: p.pinId,
      port: port[1]!,
      bit: Number(port[2]),
      arduino: p.bit,
      ...(p.adc !== undefined ? { adcChannel: p.adc } : {}),
    };
  });
}

export interface BoardCompileEnv {
  macros: Record<string, string>;
  aliases: Record<string, string>;
}

/** C names for a board's pins (PA8, IO21, D5, P1_0 …) so sketches can use what is printed on the board */
export function boardCompileEnv(arch: string): BoardCompileEnv | undefined {
  const b = byArch(arch);
  if (!b) return undefined;
  const macros: Record<string, string> = {};
  for (const p of firmwareGpio(arch)) {
    // A0..A15 keep the Arduino numbering that analogRead() already understands
    if (!/^a\d+$/.test(p.pinId)) macros[p.pinId.toUpperCase()] = String(p.bit);
  }
  for (const [k, v] of Object.entries(b.macros ?? {})) macros[k] = String(v);
  const aliases: Record<string, string> = {};
  for (const [k, v] of Object.entries(b.aliases ?? {})) aliases[k] = String(v);
  return { macros, aliases };
}
