import { WAVE3_DEVICE_DEFS } from '../engine/wave3Devices.ts';
import type { ComponentCategory, ComponentType, PropValue } from '../engine/types.ts';
import type { NamedPartSeed } from './namedParts.ts';

type Add = (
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
  aliases?: string[],
) => void;

/** `[mpn, deviceId, taxonomy leaf, value, package, manufacturer, aliases (| separated), props]` */
type DeviceRow = [string, string, string, string, string, string, string?, Record<string, PropValue>?];

const DEVICE_PARTS: DeviceRow[] = [
  // logic
  ['SN74HC74N', 'ic_74hc74', 'dig_dff', 'Dual D, PRE/CLR', 'DIP-14', 'TI', 'dual flip flop'],
  ['SN74HC161N', 'ic_74hc161', 'dig_counter', 'Binary, async clear', 'DIP-16', 'TI', 'presettable counter'],
  ['SN74HC163N', 'ic_74hc163', 'dig_counter', 'Binary, sync clear', 'DIP-16', 'TI', 'synchronous counter'],
  ['SN74HC393N', 'ic_74hc393', 'dig_counter', 'Dual 4-bit ripple', 'DIP-14', 'TI', 'ripple counter'],
  ['CD4040BE', 'ic_cd4040', 'dig_counter', '12-stage divider', 'DIP-16', 'TI', 'cd4040|frequency divider'],
  ['SN74HC164N', 'ic_74hc164', 'dig_74xx_shift', '8-bit SIPO', 'DIP-14', 'TI', '74hc164|shift register'],
  ['CD4094BE', 'ic_cd4094', 'dig_74xx_shift', 'Shift-and-store', 'DIP-16', 'TI', 'cd4094|hef4094|74hc4094'],
  ['TPIC6B595N', 'ic_tpic6b595', 'dig_74xx_shift', '50V 150mA sinks', 'DIP-20', 'TI', 'power shift register'],
  ['SN74HC573AN', 'ic_74hc573', 'dig_latch', 'Octal transparent latch', 'DIP-20', 'TI', '74hc573|octal latch'],
  ['SN74HC373N', 'ic_74hc573', 'dig_latch', 'Octal transparent latch', 'DIP-20', 'TI', '74hc373'],
  ['SN74HC574N', 'ic_74hc574', 'dig_latch', 'Octal D register', 'DIP-20', 'TI', '74hc574|octal flip flop'],
  ['SN74HC374N', 'ic_74hc574', 'dig_latch', 'Octal D register', 'DIP-20', 'TI', '74hc374'],
  ['SN74HC151N', 'ic_74hc151', 'dig_mux', '8:1 selector', 'DIP-16', 'TI', '74hc151'],
  ['SN74HC85N', 'ic_74hc85', 'dig_arith', '4-bit magnitude', 'DIP-16', 'TI', '74hc85|magnitude comparator'],
  ['SN74HC283N', 'ic_74hc283', 'dig_arith', '4-bit adder', 'DIP-16', 'TI', '74hc283|full adder'],
  ['CD4511BE', 'ic_cd4511', 'dig_decoder_7seg', 'Common cathode', 'DIP-16', 'TI', 'cd4511|74hc4511|bcd decoder'],
  ['SN74LS47N', 'ic_74ls47', 'dig_decoder_7seg', 'Common anode', 'DIP-16', 'TI', '74ls47|7447|bcd decoder'],
  ['SN74HC125N-Q', 'ic_74hc125', 'if_tribuf', 'Quad, OE/ each', 'DIP-14', 'TI', '74hc125|quad buffer'],
  ['CD4538BE', 'ic_cd4538', 'dig_mono', 'Dual one-shot', 'DIP-16', 'TI', 'cd4538|monostable|one shot|74hc4538'],
  // supervisors
  ['MCP100-450', 'ic_supervisor', 'ana_supervisor', '4.475V open→high', 'TO-92', 'Microchip', 'reset supervisor', { vth: 4.475, delayMs: 350 }],
  ['MAX809S', 'ic_supervisor', 'ana_supervisor', '2.93V RESET/', 'SOT-23', 'Maxim', 'reset ic|apm809', { vth: 2.93, delayMs: 240 }],
  ['MAX809L', 'ic_supervisor', 'ana_supervisor', '4.63V RESET/', 'SOT-23', 'Maxim', 'reset ic', { vth: 4.63, delayMs: 240 }],
  ['MAX810L', 'ic_supervisor', 'ana_supervisor', '4.63V RESET', 'SOT-23', 'Maxim', 'reset ic', { vth: 4.63, delayMs: 240, activeHigh: true }],
  ['DS1813-5', 'ic_supervisor', 'ana_supervisor', '4.62V open drain', 'TO-92', 'Maxim', 'econoreset', { vth: 4.62, delayMs: 150, openDrain: true }],
  ['TPS3823-50', 'ic_watchdog', 'ana_supervisor', '4.55V, WDT 1.6s', 'SOT-23-5', 'TI', 'watchdog'],
  ['TPS3823-33', 'ic_watchdog', 'ana_supervisor', '2.93V, WDT 1.6s', 'SOT-23-5', 'TI', 'watchdog', { vth: 2.93, vdd: 3.3 }],
  // analog switches
  ['CD4066BE', 'ic_cd4066', 'ana_switch', '4 x SPST 125Ω', 'DIP-14', 'TI', 'cd4066|analog switch|bilateral switch'],
  ['74HC4066N', 'ic_cd4066', 'ana_switch', '4 x SPST 30Ω', 'DIP-14', 'Nexperia', 'analog switch', { ron: 30 }],
  ['CD4051BE', 'ic_cd4051', 'ana_switch', '8:1', 'DIP-16', 'TI', 'cd4051|analog multiplexer'],
  ['74HC4051N', 'ic_cd4051', 'ana_switch', '8:1 70Ω', 'DIP-16', 'Nexperia', '74hc4051|analog multiplexer', { ron: 70 }],
  ['CD4053BE', 'ic_cd4053', 'ana_switch', '3 x SPDT', 'DIP-16', 'TI', 'cd4053|74hc4053'],
  ['CD74HC4067', 'ic_74hc4067', 'ana_switch', '16:1 70Ω', 'SOIC-24', 'TI', '74hc4067|16 channel mux'],
  // drivers, load switches
  ['ULN2003A', 'ic_uln2003', 'ana_loadsw', '7 x 500mA 50V', 'DIP-16', 'TI', 'uln2003|darlington array|stepper driver'],
  ['ULN2803A', 'ic_uln2803', 'ana_loadsw', '8 x 500mA 50V', 'DIP-18', 'TI', 'uln2803|darlington array'],
  ['TPS22918', 'ic_load_switch', 'ana_loadsw', '5.5V 2A 52mΩ', 'SOT-23-6', 'TI', 'load switch'],
  ['AP2191', 'ic_load_switch', 'ana_loadsw', '5.5V 1.5A 90mΩ', 'SOT-25', 'Diodes Inc', 'usb power switch', { ron: 0.09 }],
  ['IR2104PBF', 'ic_ir2104', 'ana_gatedrv', '600V half bridge', 'DIP-8', 'Infineon', 'ir2104|gate driver'],
  ['IR2110PBF', 'ic_ir2110', 'ana_gatedrv', '500V high/low', 'DIP-14', 'Infineon', 'ir2110|ir2113|gate driver'],
  ['TC4427CPA', 'ic_tc4427', 'ana_gatedrv', 'Dual 1.5A', 'DIP-8', 'Microchip', 'tc4427|mosfet driver'],
  ['TC4426CPA', 'ic_tc4427', 'ana_gatedrv', 'Dual 1.5A inverting', 'DIP-8', 'Microchip', 'tc4426|mosfet driver', { inverting: true }],
  // linear
  ['TL431ACLP', 'ic_tl431', 'ana_shuntreg', '2.495V adj shunt', 'TO-92', 'TI', 'tl431|shunt regulator|adjustable zener'],
  ['TLV431AIDBZ', 'ic_tl431', 'ana_shuntreg', '1.24V adj shunt', 'SOT-23', 'TI', 'tlv431', { vref: 1.24 }],
  ['INA180A1', 'ic_csa', 'ana_csa', 'G=20', 'SOT-23-6', 'TI', 'ina180|current sense amplifier', { gain: 20 }],
  ['INA180A2', 'ic_csa', 'ana_csa', 'G=50', 'SOT-23-6', 'TI', 'current sense amplifier', { gain: 50 }],
  ['INA180A3', 'ic_csa', 'ana_csa', 'G=100', 'SOT-23-6', 'TI', 'current sense amplifier', { gain: 100 }],
  ['INA180A4', 'ic_csa', 'ana_csa', 'G=200', 'SOT-23-6', 'TI', 'current sense amplifier', { gain: 200 }],
  ['INA199A1', 'ic_csa', 'ana_csa', 'G=50', 'SC-70', 'TI', 'ina199|current shunt monitor', { gain: 50 }],
  ['MAX4080S', 'ic_csa', 'ana_csa', 'G=60, 76V', 'SOIC-8', 'Maxim', 'max4080|high side current', { gain: 60 }],
  ['LM3914N-1', 'ic_lm3914', 'ana_bargraph', '10-step linear', 'DIP-18', 'TI', 'lm3914|bar graph driver'],
  ['LM3915N-1', 'ic_lm3915', 'ana_bargraph', '10-step 3dB', 'DIP-18', 'TI', 'lm3915|vu meter'],
  ['TP4056-MODULE', 'tp4056', 'ana_charger', '1A 4.2V', 'Module', 'NanJing Top Power', 'tp4056|lipo charger|li-ion charger'],
  // motor drivers, relays
  ['TB6612FNG', 'tb6612', 'mot_hbridge', '1.2A dual', 'SSOP-24', 'Toshiba', 'tb6612|motor driver'],
  ['DRV8833', 'drv8833', 'mot_hbridge', '1.5A dual', 'HTSSOP-16', 'TI', 'motor driver'],
  ['MX1508', 'drv8833', 'mot_hbridge', '1.5A dual', 'SOP-16', 'Mixic', 'motor driver'],
  ['BTS7960-MOD', 'bts7960', 'mot_hbridge', '43A H-bridge', 'Module', 'Infineon', 'bts7960|ibt-2'],
  ['RELAY-1CH-5V', 'relay_mod', 'if_relaymod', '10A active-low', 'Module', 'Generic', 'relay module'],
  ['SSR-40DA', 'ssr_module', 'if_relaymod', '40A zero-cross', 'Panel', 'Fotek', 'solid state relay|ssr'],
  ['SSR-RANDOM', 'ssr_module', 'if_relaymod', 'Random turn-on', 'SIP', 'Generic', 'solid state relay', { zeroCross: false }],
  // sensors
  ['LOADCELL-1KG', 'load_cell', 'if_loadcell', '1kg 1mV/V', 'Bar', 'Generic', 'load cell|strain gauge', { capacityKg: 1, loadKg: 0.5, sensitivity: 1 }],
  ['LOADCELL-5KG', 'load_cell', 'if_loadcell', '5kg 2mV/V', 'Bar', 'Generic', 'load cell|strain gauge', { capacityKg: 5, sensitivity: 2 }],
  ['LOADCELL-50KG', 'load_cell', 'if_loadcell', '50kg 2mV/V', 'S-type', 'Generic', 'load cell', { capacityKg: 50, loadKg: 10 }],
  ['HX711', 'hx711', 'if_loadcell', '24-bit bridge ADC', 'SOP-16', 'Avia', 'load cell amplifier|weigh scale'],
  ['MPX4115A', 'mpx_pressure', 'if_pressure', '15-115kPa', 'SIP-6', 'NXP', 'pressure sensor', { k: 0.009, offset: -0.095, pressureKpa: 101 }],
  ['MPX5010DP', 'mpx_pressure', 'if_pressure', '0-10kPa', 'SIP-6', 'NXP', 'pressure sensor', { k: 0.09, offset: 0.04, pressureKpa: 5 }],
  ['MPX5050DP', 'mpx_pressure', 'if_pressure', '0-50kPa', 'SIP-6', 'NXP', 'pressure sensor', { k: 0.018, offset: 0.04, pressureKpa: 25 }],
  ['MPX5100AP', 'mpx_pressure', 'if_pressure', '0-100kPa', 'SIP-6', 'NXP', 'pressure sensor', { k: 0.009, offset: 0.04, pressureKpa: 50 }],
  ['MPX5700AP', 'mpx_pressure', 'if_pressure', '0-700kPa', 'SIP-6', 'NXP', 'pressure sensor', { k: 0.0012858, offset: 0.04, pressureKpa: 300 }],
  ['AD590JH', 'ic_ad590', 'if_pressure', '1µA/K', 'TO-52', 'Analog Devices', 'ad590|temperature sensor'],
  ['LOOP-TX-420MA', 'loop_tx', 'if_pressure', '4-20mA', 'DIN', 'Generic', '4-20ma|current loop|transmitter'],
  // connectors
  ['TB-5.08-2P', 'conn_term2', 'if_conn_term', '5.08mm 2P', 'THT', 'Phoenix', 'screw terminal|connector'],
  ['TB-5.08-3P', 'conn_term3', 'if_conn_term', '5.08mm 3P', 'THT', 'Phoenix', 'screw terminal|connector'],
  ['TB-5.08-4P', 'conn_term4', 'if_conn_term', '5.08mm 4P', 'THT', 'Phoenix', 'screw terminal|connector'],
  ['HDR-2.54-1X4', 'conn_hdr4', 'if_conn_hdr', '2.54mm 4P', 'THT', 'Generic', 'pin header|dupont|connector'],
  ['HDR-2.54-1X6', 'conn_hdr6', 'if_conn_hdr', '2.54mm 6P', 'THT', 'Generic', 'pin header|connector'],
  ['HDR-2.54-1X8', 'conn_hdr8', 'if_conn_hdr', '2.54mm 8P', 'THT', 'Generic', 'pin header|connector'],
  // memories and bus parts
  ['W25Q16JVSSIQ', 'w25q16', 'if_mem_spi', '16Mbit NOR', 'SOIC-8', 'Winbond', 'w25q16|spi flash'],
  ['W25Q32JVSSIQ', 'w25q32', 'if_mem_spi', '32Mbit NOR', 'SOIC-8', 'Winbond', 'w25q32|spi flash'],
  ['W25Q64JVSSIQ', 'w25q64', 'if_mem_spi', '64Mbit NOR', 'SOIC-8', 'Winbond', 'w25q64|spi flash'],
  ['W25Q128JVSIQ', 'w25q128', 'if_mem_spi', '128Mbit NOR', 'SOIC-8', 'Winbond', 'w25q128|spi flash'],
  ['25LC010A', 'eep25lc010', 'if_mem_spi', '1Kbit EEPROM', 'DIP-8', 'Microchip', 'spi eeprom'],
  ['25LC640A', 'eep25lc640', 'if_mem_spi', '64Kbit EEPROM', 'DIP-8', 'Microchip', 'spi eeprom|at25640'],
  ['25LC256-I/P', 'eep25lc256', 'if_mem_spi', '256Kbit EEPROM', 'DIP-8', 'Microchip', '25lc256|spi eeprom|at25256'],
  ['23LC1024-I/P', 'sram23lc1024', 'if_mem_spi', '1Mbit SRAM', 'DIP-8', 'Microchip', '23lc1024|spi sram|23k256'],
  ['FM25CL64B', 'fram25cl64', 'if_mem_spi', '64Kbit FRAM', 'SOIC-8', 'Infineon', 'spi fram|mb85rs64'],
  ['AT24C01C', 'at24c01', 'if_i2c_system', '1Kbit I2C', 'DIP-8', 'Microchip', 'i2c eeprom|24lc01'],
  ['AT24C64D', 'at24c64', 'if_i2c_system', '64Kbit I2C', 'DIP-8', 'Microchip', 'i2c eeprom|24lc64'],
  ['AT24C128C', 'at24c128', 'if_i2c_system', '128Kbit I2C', 'DIP-8', 'Microchip', 'i2c eeprom|24lc128'],
  ['AT24C512C', 'at24c512', 'if_i2c_system', '512Kbit I2C', 'DIP-8', 'Microchip', 'i2c eeprom|24lc512'],
  ['FM24C64B', 'fm24c64', 'if_i2c_system', '64Kbit I2C FRAM', 'SOIC-8', 'Infineon', 'i2c fram'],
  ['MCP23017-E/SP', 'mcp23017', 'if_i2c_system', '16 GPIO', 'DIP-28', 'Microchip', 'mcp23017|port expander'],
  ['PCF8591T', 'pcf8591', 'ana_adc', '4xADC + DAC', 'SO-16', 'NXP', 'pcf8591|i2c adc|i2c dac'],
  ['MCP4921-E/P', 'mcp4921', 'ana_dac', '12-bit SPI', 'DIP-8', 'Microchip', 'mcp4921|spi dac'],
  ['TMP102', 'tmp102', 'if_i2c_sensor', '12-bit temp', 'SOT-563', 'TI', 'i2c temperature'],
  ['MCP9808-E/MS', 'mcp9808', 'if_i2c_sensor', '±0.25°C', 'MSOP-8', 'Microchip', 'mcp9808|i2c temperature'],
  ['SHT31-DIS', 'sht31', 'if_i2c_sensor', 'RH/T ±2%', 'DFN-8', 'Sensirion', 'sht31|sht30|humidity'],
];

/** Parts already in the catalog that used a simplified single-gate archetype; they now run the real device. */
const UPGRADES: Record<string, string> = {
  '74HC74': 'ic_74hc74',
  '74LS74': 'ic_74hc74',
  CD4013BE: 'ic_cd4013',
  '74HC161': 'ic_74hc161',
  '74LS161': 'ic_74hc161',
  '74HC163': 'ic_74hc163',
  '74HC193': 'ic_74hc193',
  '74HC393': 'ic_74hc393',
  CD4052BE: 'ic_cd4052',
  '74HC4052': 'ic_cd4052',
};

export function registerWave3Parts(add: Add, existing: NamedPartSeed[]): void {
  const defs = new Map(WAVE3_DEVICE_DEFS.map((d) => [d.deviceId, d]));
  for (const part of existing) {
    const def = defs.get(UPGRADES[part.mpn] ?? '');
    if (!def) continue;
    part.props = { ...def.defaultProps, ...part.props, deviceId: def.deviceId };
    part.description = def.description;
  }
  for (const [mpn, deviceId, leaf, value, pkg, mfr, aliases, props] of DEVICE_PARTS) {
    const def = defs.get(deviceId)!;
    add(mpn, `${mpn} ${def.name.replace(/^\S*\d\S*( \/ \S+)? /, '')}`, def.type, def.category, leaf, value, pkg, mfr, def.description, { ...def.defaultProps, ...props, deviceId }, aliases?.split('|'));
  }
  registerArchetypeParts(add);
}

// ===================================================================================================
// Distributor families that the existing physics archetypes model faithfully
// ===================================================================================================
function registerArchetypeParts(add: Add): void {
  // BZX55C 500 mW zener series (one orderable value per E24 step)
  for (const vz of [2.4, 2.7, 3.0, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1, 10, 11, 12, 13, 15, 16, 18, 20, 22, 24, 27, 30, 33]) {
    const code = vz < 10 ? vz.toFixed(1).replace('.', 'V') : `${vz}`;
    add(`BZX55C${code}`, `BZX55C${code} ${vz}V 500mW Zener`, 'zener', 'semiconductor', 'semi_zener', `${vz}V 0.5W`, 'DO-35', 'Vishay', `${vz}V 500mW zener regulator diode.`, { vz }, ['zener', 'bzx55']);
  }
  for (const [mpn, vf, leaf, rating, pkg] of [
    ['1N4002', 0.85, 'semi_diode_std', '100V 1A', 'DO-41'],
    ['1N4005', 0.85, 'semi_diode_std', '600V 1A', 'DO-41'],
    ['1N4006', 0.85, 'semi_diode_std', '800V 1A', 'DO-41'],
    ['6A10', 0.9, 'semi_diode_std', '1000V 6A', 'R-6'],
    ['BY229-600', 1.1, 'semi_diode_fast', '600V 8A fast', 'TO-220AC'],
    ['MUR460', 1.05, 'semi_diode_fast', '600V 4A ultrafast', 'DO-201AD'],
    ['SB560', 0.62, 'semi_schottky', '60V 5A', 'DO-201AD'],
    ['SB5100', 0.75, 'semi_schottky', '100V 5A', 'DO-201AD'],
    ['MBR20100CT', 0.7, 'semi_schottky', '100V 20A', 'TO-220'],
  ] as const) {
    add(mpn, `${mpn} ${rating} Diode`, 'diode', 'semiconductor', leaf, rating, pkg, 'Vishay', `${rating} diode, forward drop ${vf}V at rated current.`, { vf }, ['diode']);
  }
  for (const [mpn, rating, vth, kp, pw, pkg, mfr] of [
    ['IRF1404', '40V 202A', 3, 25, 333, 'TO-220', 'Infineon'],
    ['IRF3710', '100V 57A', 3, 12, 200, 'TO-220', 'Infineon'],
    ['IRFP250N', '200V 30A', 3, 6, 214, 'TO-247', 'Infineon'],
    ['IRFP260N', '200V 50A', 3, 9, 300, 'TO-247', 'Infineon'],
    ['IRFP460', '500V 20A', 3.5, 5, 280, 'TO-247', 'Vishay'],
    ['STP75NF75', '75V 80A', 3, 14, 300, 'TO-220', 'STMicro'],
    ['AOD4184A', '40V 50A logic', 1.9, 20, 50, 'TO-252', 'AOS'],
    ['AO3404A', '30V 5.8A logic', 1.5, 4, 1.4, 'SOT-23', 'AOS'],
    ['IRLML2502', '20V 4.2A logic', 0.9, 5, 1.25, 'SOT-23', 'Infineon'],
  ] as const) {
    add(mpn, `${mpn} N-Channel MOSFET`, 'nmos', 'semiconductor', 'semi_nmos', `${rating} Vth=${vth}V`, pkg, mfr, `N-channel MOSFET (${rating}), threshold ${vth}V.`, { vth, kp, maxPower: pw }, ['mosfet', 'nmos']);
  }
  for (const [mpn, gain, railV, leaf, pkg, mfr] of [
    ['MCP6001-I/P', 100000, 5.5, 'ana_opamp_gp', 'DIP-8', 'Microchip'],
    ['LMV358', 100000, 5, 'ana_opamp_gp', 'SOIC-8', 'TI'],
    ['OPA340', 1000000, 5, 'ana_opamp_gp', 'SOT-23-5', 'TI'],
    ['LT1013', 5000000, 15, 'ana_opamp_gp', 'DIP-8', 'Analog Devices'],
    ['LF356N', 200000, 15, 'ana_opamp_gp', 'DIP-8', 'TI'],
    ['NE5534P', 100000, 15, 'ana_opamp_audio', 'DIP-8', 'TI'],
    ['OPA1612', 3000000, 15, 'ana_opamp_audio', 'SOIC-8', 'TI'],
  ] as const) {
    add(mpn, `${mpn} Operational Amplifier`, 'opamp', 'analog_ic', leaf, `±${railV}V`, pkg, mfr, `Op-amp, open-loop gain ${gain}, output swing ±${railV}V (bandwidth and offset not modelled).`, { gain, railV }, ['opamp', 'op-amp']);
  }
  for (const [mpn, volts, amps, ohms, pkg] of [
    ['FAN-3010-5V', 5, 0.1, 40, '30mm'],
    ['FAN-4010-12V', 12, 0.1, 90, '40mm'],
    ['FAN-8025-12V', 12, 0.18, 45, '80mm'],
    ['FAN-12025-12V', 12, 0.3, 26, '120mm'],
    ['FAN-4020-24V', 24, 0.1, 160, '40mm'],
  ] as const) {
    const ke = (volts - 0.2 * amps * ohms) / 400;
    add(mpn, `${volts}V ${pkg} DC Cooling Fan`, 'dc_motor', 'motor', 'mot_fan', `${volts}V ${amps}A`, pkg, 'Generic', `Brushless-style fan modelled as a DC motor: ${ohms}Ω winding.`, { resistance: ohms, inductance: 0.002, ke, inertia: 0.00005, maxPower: volts * amps * 3 }, ['fan', 'cooling fan']);
  }
  for (const [mpn, name, ohms, watts] of [
    ['HEATER-12V-40W', '12V 40W Cartridge Heater (3D printer)', 3.6, 40],
    ['HEATER-24V-40W', '24V 40W Cartridge Heater', 14.4, 40],
    ['PTFE-PAD-12V-10W', '12V 10W Silicone Heater Pad', 14.4, 10],
    ['LAMP-12V-5W', '12V 5W Filament Lamp (hot resistance)', 28.8, 5],
    ['LAMP-24V-21W', '24V 21W Filament Lamp (hot resistance)', 27.4, 21],
  ] as const) {
    add(mpn, name, 'resistor', 'passive', 'pas_heater', `${ohms}Ω ${watts}W`, 'Wire', 'Generic', `${name}: resistive load (temperature rise and cold inrush are not modelled).`, { resistance: ohms, maxPower: watts * 1.25 }, ['heater', 'lamp']);
  }
  // bare MCU chips whose device definitions run on the avr8js cores
  add('ATMEGA328P-PU', 'ATmega328P-PU bare DIP-28 MCU', 'mcu_avr', 'programmable', 'prog_avr', '16MHz AVR', 'DIP-28', 'Microchip', 'Bare ATmega328P on the avr8js core.', { deviceId: 'atmega328p_dip', mcuArch: 'avr_atmega328p' }, ['atmega328p chip', 'atmega168', 'atmega88']);
  add('ATMEGA32A-PU', 'ATmega32A-PU 40-pin DIP MCU (ATmega32)', 'mcu_avr', 'programmable', 'prog_avr', '16MHz AVR', 'DIP-40', 'Microchip', 'ATmega32A with PORTA-PD, 8-channel ADC and USART on the avr8js CPU core.', { deviceId: 'atmega32a_dip', mcuArch: 'avr_atmega32' }, ['atmega32', 'atmega32a', 'mega32', 'mega 32', 'avr 32']);
  add('ATMEGA16A-PU', 'ATmega16A-PU 40-pin DIP MCU (ATmega16)', 'mcu_avr', 'programmable', 'prog_avr', '16MHz AVR', 'DIP-40', 'Microchip', 'ATmega16A, pin compatible with the ATmega32A.', { deviceId: 'atmega16a_dip', mcuArch: 'avr_atmega16' }, ['atmega16', 'atmega16a', 'mega16']);
  add('ATMEGA8A-PU', 'ATmega8A-PU 28-pin DIP MCU (ATmega8)', 'mcu_avr', 'programmable', 'prog_avr', '8MHz AVR', 'DIP-28', 'Microchip', 'ATmega8A on the avr8js CPU core with its own register map.', { deviceId: 'atmega8a_dip', mcuArch: 'avr_atmega8' }, ['atmega8', 'atmega8a', 'mega8']);
  add('ATMEGA2560-16AU', 'ATmega2560 bare TQFP-100 MCU', 'mcu_avr', 'programmable', 'prog_avr', '16MHz AVR', 'TQFP-100', 'Microchip', 'Bare ATmega2560 with all 100 datasheet pins.', { deviceId: 'atmega2560_tqfp', mcuArch: 'avr_atmega2560' }, ['atmega2560 chip', 'atmega2560', 'mega2560 chip']);
  add('ATTINY13A-PU', 'ATtiny13A 8-pin MCU', 'mcu_avr', 'programmable', 'prog_avr', '9.6MHz AVR', 'DIP-8', 'Microchip', 'Pin-compatible small tinyAVR run on the ATtiny85 profile; flash size and peripheral differences are not modelled.', { deviceId: 'attiny13a', mcuArch: 'avr_attiny85' }, ['attiny13', 'attiny25', 'attiny45']);

// ===================================================================================================
// Wave 4: whole logic chips, connectors, plug-in power, negative regulators, BLDC, GPS / radio, ESP-01
// ===================================================================================================
for (const def of WAVE3_DEVICE_DEFS) {
  const id = def.deviceId;
  const gate = /^ic_(74hc(00|02|04|08|14|32|86)|cd(4001|4011|4069))$/.test(id);
  const conn = /^conn_(pin|idc|jst|db9|rj45|usbc|microusb|audio|sma)/.test(id);
  const leaf = gate
    ? 'dig_gate_pkg'
    : conn
      ? /^conn_(pin|idc)/.test(id)
        ? 'if_conn_hdr'
        : 'if_conn_io'
      : /^(rf_|gps_)/.test(id)
        ? 'if_rf'
        : /^psu_/.test(id)
          ? 'pwr_dc_rail'
          : /^reg_/.test(id)
            ? 'pwr_bias_ref'
            : /^(motor_bldc|drv8313)$/.test(id)
              ? 'mot_dc'
              : null;
  if (!leaf) continue;
  const mpn = gate ? `${def.shortName}-DIP14` : def.shortName;
  add(mpn, def.name, def.type, def.category, leaf, def.shortName, gate ? 'DIP-14' : 'Module', 'Generic', def.description, { deviceId: id }, [id, def.name.toLowerCase()]);
}
add('ESP-01', 'ESP-01 ESP8266 module (8-pin)', 'mcu_rv32', 'programmable', 'prog_esp', '3.3V Wi-Fi', 'Module-8P', 'Ai-Thinker', '8-pin ESP8266 module with GPIO0/GPIO2/RX/TX. Wi-Fi is not simulated.', { deviceId: 'esp01', mcuArch: 'esp8266' }, ['esp01', 'esp-01s', 'esp8266 module']);
}
