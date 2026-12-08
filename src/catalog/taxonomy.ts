import type { ComponentCategory, ComponentType } from '../engine/types.ts';

export interface SubcategoryNode {
  id: string;
  parentCategory: ComponentCategory;
  label: string;
  archetypes: ComponentType[];
  keywords: string[];
}

export interface DomainGroup {
  id: ComponentCategory;
  label: string;
  accentColor: string;
  subcategories: SubcategoryNode[];
}

function sub(
  id: string,
  parentCategory: ComponentCategory,
  label: string,
  archetypes: ComponentType[],
  keywords: string[],
): SubcategoryNode {
  return { id, parentCategory, label, archetypes, keywords };
}

/**
 * 120+ leaf component subcategories organized into 11 top-level electrical/electronic domains.
 */
export const CATALOG_TAXONOMY: DomainGroup[] = [
  {
    id: 'power',
    label: 'Power Sources & Energy',
    accentColor: '#f59e0b',
    subcategories: [
      sub('pwr_gnd', 'power', 'Ground & 0V Reference', ['ground'], ['gnd', 'earth', 'return']),
      sub('pwr_dc_rail', 'power', 'Regulated DC Supplies', ['dc_source'], ['vcc', 'vdd', 'supply', 'bench']),
      sub('pwr_ac_wave', 'power', 'AC Sine & Function Generators', ['func_gen'], ['ac', 'sine', 'square', 'triangle', 'pwm']),
      sub('pwr_isrc', 'power', 'Constant Current Sources', ['current_source'], ['current', 'bias', 'cc']),
      sub('pwr_alkaline', 'power', 'Primary Alkaline / Zinc Cells', ['battery'], ['aa', 'aaa', '9v', '1.5v', 'alkaline']),
      sub('pwr_liion', 'power', 'Lithium-Ion 18650 / 21700 Cells', ['battery'], ['li-ion', '18650', '3.7v', 'cell']),
      sub('pwr_lipo', 'power', 'LiPo Pouch Packs (1S/2S/3S)', ['battery'], ['lipo', 'drone', 'battery']),
      sub('pwr_lead_acid', 'power', 'SLA / Lead-Acid Automotive', ['battery'], ['12v', 'lead-acid', 'sla']),
      sub('pwr_solar', 'power', 'Monocrystalline Photovoltaic Solar', ['solar_cell'], ['pv', 'solar', 'panel', 'cell']),
      sub('pwr_bias_ref', 'power', 'Precision Bias & Reference Rails', ['dc_source'], ['vref', '5v', '3v3', '12v', '24v']),
      sub('pwr_coin', 'power', 'Lithium Coin Cells (CR2032 / CR2025)', ['battery'], ['cr2032', 'cr2025', 'coin', 'button cell', 'lithium']),
      sub('pwr_nimh', 'power', 'NiMH / NiCd Rechargeable Cells', ['battery'], ['nimh', 'eneloop', 'rechargeable', '1.2v']),
      sub('pwr_lifepo4', 'power', 'LiFePO4 Deep-Cycle Cells', ['battery'], ['lifepo4', 'lfp', '3.2v', 'solar storage']),
    ],
  },
  {
    id: 'protection',
    label: 'Circuit Protection',
    accentColor: '#ef4444',
    subcategories: [
      sub('prot_fuse_fast', 'protection', 'Fast-Acting Glass & SMD Fuses', ['fuse'], ['fuse', 'fast-blow', 'i2t']),
      sub('prot_fuse_slow', 'protection', 'Time-Delay Surge Fuses', ['fuse'], ['slow-blow', 'lag', 'inrush']),
      sub('prot_ptc', 'protection', 'PTC Resettable Polyfuses', ['ptc_fuse'], ['polyfuse', 'pptc', 'resettable']),
      sub('prot_breaker', 'protection', 'Magnetic / Thermal Circuit Breakers', ['breaker'], ['mcb', 'breaker', 'trip']),
      sub('prot_tvs_uni', 'protection', 'Unidirectional TVS Surge Diodes', ['tvs_diode'], ['tvs', 'esd', 'smaj']),
      sub('prot_tvs_bi', 'protection', 'Bidirectional ESD / AC Clamps', ['tvs_diode'], ['smbj', 'bidirectional', 'clamp']),
      sub('prot_mov', 'protection', 'Metal Oxide Varistors (MOV)', ['varistor'], ['mov', 'varistor', 'mains', 'surge']),
      sub('prot_inrush', 'protection', 'NTC Inrush Current Limiters', ['thermistor'], ['ntc', 'inrush', 'soft-start']),
      sub('prot_fusible', 'protection', 'Flameproof Fusible Resistors', ['resistor'], ['fusible', 'safety']),
    ],
  },
  {
    id: 'passive',
    label: 'Resistors, Caps & Sensors',
    accentColor: '#38bdf8',
    subcategories: [
      sub('pas_res_carbon', 'passive', 'Carbon Film E12 Resistors (5%)', ['resistor'], ['carbon', 'axial', 'thru-hole']),
      sub('pas_res_metal', 'passive', 'Metal Film Precision E24/E96 (1%)', ['resistor'], ['metal film', '0.1%', '1%']),
      sub('pas_res_power', 'passive', 'Power Wirewound Resistors (2W-50W)', ['resistor'], ['wirewound', 'cement', 'power']),
      sub('pas_res_shunt', 'passive', 'Current-Sense Shunt Resistors', ['resistor'], ['shunt', 'kelvin', 'milliohm']),
      sub('pas_res_smd', 'passive', 'SMD Thick-Film 0603 / 0805 / 1206', ['resistor'], ['smd', '0603', '0805', '1206']),
      sub('pas_res_net', 'passive', 'DIP/SIP Resistor Networks & Arrays', ['res_array'], ['array', 'network', 'pack']),
      sub('pas_pot_linear', 'passive', 'Linear Rotary & Slide Potentiometers', ['potentiometer'], ['pot', 'dial', 'divider']),
      sub('pas_pot_trim', 'passive', 'Multi-Turn PCB Trimpots', ['potentiometer'], ['trimpot', 'calibration', 'bourns']),
      sub('pas_rheostat', 'passive', 'High-Power Wirewound Rheostats', ['potentiometer'], ['rheostat', 'variable']),
      sub('pas_ldr', 'passive', 'CdS Photoresistors (LDR)', ['ldr'], ['light', 'lux', 'cds', 'optical']),
      sub('pas_ntc', 'passive', 'NTC Thermistors (Temp Sense)', ['thermistor'], ['ntc', 'temperature', '10k', 'beta']),
      sub('pas_ptc_temp', 'passive', 'PTC Silicone Temp & Trip Sensors', ['thermistor'], ['ptc', 'thermal']),
      sub('pas_cap_mlcc', 'passive', 'Ceramic MLCC Capacitors (0402-1210)', ['capacitor'], ['ceramic', 'mlcc', 'x7r', 'c0g', 'np0']),
      sub('pas_cap_hv', 'passive', 'High-Voltage Ceramic Disc Caps', ['capacitor'], ['disc', 'kv', 'snubber']),
      sub('pas_cap_elec', 'passive', 'Aluminum Electrolytic (Polarized)', ['capacitor'], ['electrolytic', 'radial', 'bulk']),
      sub('pas_cap_lowesr', 'passive', 'Low-ESR Switching Electrolytics', ['capacitor'], ['low-esr', 'smps', 'decoupling']),
      sub('pas_cap_tant', 'passive', 'Solid Tantalum Polarized Capacitors', ['capacitor'], ['tantalum', 'smd', 'polarized']),
      sub('pas_cap_film', 'passive', 'Polypropylene / Polyester Film Caps', ['capacitor'], ['film', 'wima', 'mkp', 'mylar']),
      sub('pas_cap_mica', 'passive', 'Silver Mica RF Timing Capacitors', ['capacitor'], ['mica', 'rf', 'precision']),
      sub('pas_cap_super', 'passive', 'EDLC Supercapacitors (0.1F - 10F)', ['capacitor'], ['supercap', 'edlc', 'backup', 'farad']),
      sub('pas_cap_trim', 'passive', 'Variable Air & Ceramic Trimmers', ['capacitor'], ['trimmer', 'tuning', 'variable']),
      sub('pas_heater', 'passive', 'Heating Elements & Filament Lamps', ['resistor'], ['heater', 'cartridge', 'lamp', 'bulb']),
    ],
  },
  {
    id: 'magnetics',
    label: 'Inductors & Transformers',
    accentColor: '#a855f7',
    subcategories: [
      sub('mag_air', 'magnetics', 'Air-Core RF Inductors', ['inductor'], ['air-core', 'vhf', 'uhf', 'coil']),
      sub('mag_ferrite', 'magnetics', 'Ferrite-Core Axial Chokes', ['inductor'], ['ferrite', 'choke', 'filter']),
      sub('mag_toroid', 'magnetics', 'Toroidal Iron-Powder Inductors', ['inductor'], ['toroid', 't50', 'emi']),
      sub('mag_power', 'magnetics', 'Shielded SMD Power Buck Inductors', ['inductor'], ['shielded', 'smps', 'power']),
      sub('mag_cm', 'magnetics', 'Common-Mode EMI/EMC Chokes', ['coupled_inductor'], ['common-mode', 'differential', 'emi']),
      sub('mag_xfmr_down', 'magnetics', 'Step-Down Power Transformers', ['transformer'], ['transformer', 'mains', 'isolation']),
      sub('mag_xfmr_up', 'magnetics', 'Step-Up Inverter Transformers', ['transformer'], ['step-up', 'ccfl', 'boost']),
      sub('mag_xfmr_ct', 'magnetics', 'Center-Tapped Split Transformers', ['transformer_ct'], ['center-tap', 'bifilar', 'audio']),
      sub('mag_coupled', 'magnetics', 'Flyback & SEPIC Coupled Inductors', ['coupled_inductor'], ['flyback', 'sepic', '1:1']),
      sub('mag_solenoid', 'magnetics', 'Linear Electromagnetic Solenoids', ['solenoid'], ['solenoid', 'actuator', 'valve']),
      sub('mag_relay_coil', 'magnetics', 'Reed & Power Relay Coils', ['relay'], ['coil', 'latch', 'isolation']),
      sub('mag_bead', 'magnetics', 'Ferrite Beads & RF Chokes', ['inductor'], ['ferrite bead', 'emi', 'choke', 'rf choke']),
    ],
  },
  {
    id: 'semiconductor',
    label: 'Diodes, BJTs, FETs & Thyristors',
    accentColor: '#10b981',
    subcategories: [
      sub('semi_diode_std', 'semiconductor', 'General Rectifier Diodes (1N400x)', ['diode'], ['rectifier', '1n4007', '1n4004']),
      sub('semi_diode_fast', 'semiconductor', 'Fast & Signal Diodes (1N4148)', ['diode'], ['signal', 'switching', '1n4148']),
      sub('semi_schottky', 'semiconductor', 'Schottky Low-Vf Diodes (1N5819)', ['diode'], ['schottky', 'low-vf', 'bat54']),
      sub('semi_zener', 'semiconductor', 'Zener Voltage References (2.4V-51V)', ['zener'], ['zener', 'clamp', 'reference']),
      sub('semi_led_vis', 'semiconductor', 'Indicator LEDs (Red/Green/Cyan/White)', ['led'], ['led', '5mm', 'indicator']),
      sub('semi_led_hp', 'semiconductor', 'High-Power / IR / Laser LEDs', ['led'], ['ir', 'laser', 'high-power']),
      sub('semi_pd', 'semiconductor', 'Silicon PIN Photodiodes', ['photodiode'], ['photodiode', 'optical', 'receiver']),
      sub('semi_varactor', 'semiconductor', 'Varactor RF Capacitance Diodes', ['varactor'], ['varicap', 'varactor', 'vco']),
      sub('semi_tunnel', 'semiconductor', 'Tunnel (Esaki) NDR Diodes', ['tunnel_diode'], ['tunnel', 'esaki', 'ndr']),
      sub('semi_bridge', 'semiconductor', 'Single-Phase Bridge Rectifiers', ['bridge_rectifier'], ['bridge', 'kbu', 'mb6s']),
      sub('semi_scr', 'semiconductor', 'SCR Silicon Controlled Rectifiers', ['scr'], ['thyristor', 'scr', 'crowbar']),
      sub('semi_triac', 'semiconductor', 'AC Phase-Control TRIACs', ['triac'], ['triac', 'dimmer', 'ac-switch']),
      sub('semi_diac', 'semiconductor', 'Symmetrical Breakover DIACs', ['diac'], ['diac', 'db3', 'trigger']),
      sub('semi_npn', 'semiconductor', 'Small-Signal & Power NPN BJTs', ['npn_bjt'], ['2n2222', '2n3904', 'bc547', '2n3055']),
      sub('semi_pnp', 'semiconductor', 'Complementary PNP BJTs', ['pnp_bjt'], ['2n3906', 'bc557', 'tip32']),
      sub('semi_darlington', 'semiconductor', 'High-Gain Darlington Transistors', ['darlington_npn'], ['tip122', 'uln', 'darlington']),
      sub('semi_nmos', 'semiconductor', 'Enhancement N-Channel MOSFETs', ['nmos'], ['irf540', '2n7000', 'irlz44']),
      sub('semi_pmos', 'semiconductor', 'High-Side P-Channel MOSFETs', ['pmos'], ['irf9540', 'bs250', 'ao3401']),
      sub('semi_dmos', 'semiconductor', 'Depletion-Mode Normally-ON MOSFETs', ['nmos_depletion'], ['dn2540', 'bss159', 'depletion']),
      sub('semi_jfet', 'semiconductor', 'Low-Noise N-Channel JFETs', ['jfet_n'], ['j113', '2n5457', 'mpf102']),
      sub('semi_igbt', 'semiconductor', 'High-Voltage Power IGBTs', ['igbt'], ['igbt', 'inverter', 'traction']),
      sub('semi_led_ir', 'semiconductor', 'Infrared & Ultraviolet LEDs', ['led'], ['ir led', 'infrared', '940nm', 'uv led', '395nm']),
    ],
  },
  {
    id: 'analog_ic',
    label: 'Analog, Power & Timing ICs',
    accentColor: '#ec4899',
    subcategories: [
      sub('ana_opamp_gp', 'analog_ic', 'General-Purpose & Rail Op-Amps', ['opamp'], ['lm358', 'lm741', 'mcp6002']),
      sub('ana_opamp_audio', 'analog_ic', 'Low-Noise JFET/Audio Op-Amps', ['opamp'], ['tl072', 'ne5532', 'opa2134']),
      sub('ana_comp', 'analog_ic', 'Schmitt Analog Comparators', ['comparator'], ['lm393', 'lm339', 'tlv3501']),
      sub('ana_inamp', 'analog_ic', 'Precision Instrumentation Amplifiers', ['inamp'], ['ina128', 'ad620', 'strain']),
      sub('ana_555', 'analog_ic', '555 Precision Timers & CMOS Versions', ['timer_555'], ['ne555', 'lm555', 'tlc555']),
      sub('ana_ldo_3v3', 'analog_ic', '3.3V & Fixed LDO Linear Regulators', ['ldo_reg'], ['ams1117', 'lm1117', 'xc6206']),
      sub('ana_ldo_hv', 'analog_ic', '78xx / Linear 5V-12V Regulators', ['ldo_reg'], ['lm7805', 'lm7812', 'lm317']),
      sub('ana_buck', 'analog_ic', 'Synchronous Buck DC-DC Converters', ['buck_conv'], ['lm2596', 'mp1584', 'tps5430']),
      sub('ana_boost', 'analog_ic', 'Step-Up Boost Switching Converters', ['boost_conv'], ['mt3608', 'xl6009', 'tps61023']),
      sub('ana_cpump', 'analog_ic', 'Switched-Cap Charge Pumps', ['charge_pump'], ['icl7660', 'max1044', 'doubler']),
      sub('ana_adc', 'analog_ic', 'SAR & Flash ADC Data Converters', ['adc_ic'], ['adc', 'ads1115', 'mcp3008']),
      sub('ana_dac', 'analog_ic', 'R-2R & Buffered DAC Converters', ['dac_ic'], ['dac', 'mcp4725', 'mcp4921']),
      sub('ana_digipot', 'analog_ic', 'SPI/Up-Down Digital Potentiometers', ['digipot'], ['mcp41010', 'ds1804', 'digipot']),
      sub('ana_xtal', 'analog_ic', 'Quartz Crystals & Active Oscillators', ['xtal_osc'], ['crystal', 'xtal', '16mhz']),
      sub('ana_pll', 'analog_ic', 'PLL Clock Multipliers & Synthesizers', ['pll'], ['pll', 'cd4046', 'si5351']),
      sub('ana_vref', 'analog_ic', 'Shunt Voltage References (LM4040 / LM336)', ['zener'], ['vref', 'lm4040', 'lm336', 'reference', 'bandgap']),
      sub('ana_audio_amp', 'analog_ic', 'Audio Power Amplifiers (LM386)', ['comparator'], ['lm386', 'audio amp', 'speaker driver', 'amplifier']),
      sub('ana_switch', 'analog_ic', 'Analog Switches & Multiplexers', ['mux4'], ['cd4066', 'cd4051', 'cd4053', '74hc4067', 'analog switch']),
      sub('ana_csa', 'analog_ic', 'Current-Sense Amplifiers', ['comparator'], ['ina180', 'ina199', 'max4080', 'shunt']),
      sub('ana_supervisor', 'analog_ic', 'Reset Supervisors & Watchdogs', ['comparator'], ['max809', 'mcp100', 'tps3823', 'reset', 'watchdog']),
      sub('ana_gatedrv', 'analog_ic', 'MOSFET / IGBT Gate Drivers', ['comparator'], ['ir2104', 'ir2110', 'tc4427', 'gate driver']),
      sub('ana_loadsw', 'analog_ic', 'Load Switches & Darlington Arrays', ['comparator', 'ldo_reg'], ['uln2003', 'uln2803', 'load switch']),
      sub('ana_shuntreg', 'analog_ic', 'Programmable Shunt Regulators', ['comparator'], ['tl431', 'tlv431', 'shunt regulator']),
      sub('ana_charger', 'analog_ic', 'Battery Charger ICs & Modules', ['comparator'], ['tp4056', 'charger', 'li-ion']),
      sub('ana_bargraph', 'analog_ic', 'LED Bar-Graph Drivers', ['comparator'], ['lm3914', 'lm3915', 'bar graph', 'vu meter']),
    ],
  },
  {
    id: 'digital',
    label: 'Digital Logic & Displays',
    accentColor: '#06b6d4',
    subcategories: [
      sub('dig_clock', 'digital', 'TTL/CMOS Digital Clock Sources', ['clock'], ['clock', 'clk', 'square']),
      sub('dig_input', 'digital', 'Interactive Digital Toggle Probes', ['logic_in', 'logic_probe'], ['probe', 'bit', 'test']),
      sub('dig_gate_pkg', 'digital', 'Complete Logic Gate Chips (DIP-14)', ['comparator'], ['74hc00', '74hc04', '74hc08', '74hc32', 'cd4011', 'quad gate']),
      sub('dig_and', 'digital', '74HC/CD4000 AND Gates', ['gate_and'], ['74hc08', 'and']),
      sub('dig_nand', 'digital', 'Universal NAND Logic Gates', ['gate_nand'], ['74hc00', 'nand']),
      sub('dig_or', 'digital', 'Combinational OR Gates', ['gate_or'], ['74hc32', 'or']),
      sub('dig_nor', 'digital', 'Universal NOR Logic Gates', ['gate_nor'], ['74hc02', 'nor']),
      sub('dig_xor', 'digital', 'XOR Comparator & Parity Gates', ['gate_xor'], ['74hc86', 'xor']),
      sub('dig_not', 'digital', 'Inverters & Schmitt Triggers', ['gate_not'], ['74hc04', '74hc14', 'inverter']),
      sub('dig_dff', 'digital', 'Edge-Triggered D Flip-Flops', ['dff'], ['74hc74', 'register', 'latch']),
      sub('dig_jkff', 'digital', 'JK Master-Slave Flip-Flops', ['jkff'], ['74hc112', 'toggle']),
      sub('dig_counter', 'digital', 'Synchronous Binary Ripple Counters', ['counter4'], ['74hc163', 'counter', 'divider']),
      sub('dig_mux', 'digital', 'Data Selectors & 4:1 Multiplexers', ['mux4'], ['74hc153', 'mux', 'selector']),
      sub('dig_7seg', 'digital', '7-Segment LED Numeric Displays', ['seven_seg'], ['7-seg', 'display', 'hex']),
      sub('dig_lcd', 'digital', 'Alphanumeric HD44780 / I2C LCDs', ['lcd_16x2'], ['lcd', '16x2', 'hd44780']),
      sub('dig_oled_matrix', 'digital', 'SSD1306 OLED & 8x8 LED Matrix', ['lcd_16x2'], ['ssd1306', 'oled', 'matrix', 'max7219']),
      sub('dig_74xx_shift', 'digital', '74HC595/165/138 Shift & Decoders', ['counter4', 'mux4'], ['74hc595', '74hc165', '74hc138']),
      sub('dig_40xx_cnt', 'digital', 'CD4017 / CD4026 Decade CMOS ICs', ['counter4'], ['cd4017', 'cd4026', '40xx']),
      sub('dig_latch', 'digital', 'Octal Latches & Registers', ['buffer_tristate'], ['74hc573', '74hc574', 'latch', 'register']),
      sub('dig_arith', 'digital', 'Adders & Magnitude Comparators', ['mux4'], ['74hc283', '74hc85', 'adder', 'alu']),
      sub('dig_decoder_7seg', 'digital', 'BCD to 7-Segment Decoders', ['mux4'], ['cd4511', '7447', 'bcd']),
      sub('dig_mono', 'digital', 'Monostable Multivibrators', ['timer_555'], ['cd4538', 'one-shot', 'monostable']),
    ],
  },
  {
    id: 'interface',
    label: 'Switches, Sensors & Comms',
    accentColor: '#14b8a6',
    subcategories: [
      sub('if_toggle', 'interface', 'SPST Panel & Slide Switches', ['switch_spst'], ['switch', 'spst']),
      sub('if_push', 'interface', 'Momentary Tactile Pushbuttons', ['pushbutton'], ['button', 'tactile', 'momentary']),
      sub('if_relay', 'interface', 'Electromechanical SPDT Relays', ['relay'], ['relay', 'spdt', 'contact']),
      sub('if_dip', 'interface', '4-Bit Configuration DIP Switches', ['dip_switch4'], ['dip', 'config', 'jumpers']),
      sub('if_rotary', 'interface', '4-Way Rotary Selectors & Encoders', ['rotary_switch'], ['rotary', 'encoder', 'ky-040']),
      sub('if_keypad', 'interface', '4x4 Matrix Keypads & Joysticks', ['keypad_4x4', 'potentiometer'], ['keypad', 'joystick', 'ky-023']),
      sub('if_sensor_dist', 'interface', 'Ultrasonic, ToF Laser & PIR Motion', ['comparator'], ['hc-sr04', 'vl53l0x', 'pir']),
      sub('if_sensor_env', 'interface', 'DHT11/22, MQ-2 Gas & Optical IR', ['comparator'], ['dht11', 'dht22', 'mq-2', 'tcrt5000', 'tsop38238']),
      sub('if_sensor_elec', 'interface', 'MPU6050 IMU, ACS712, ZMPT101B & Hall', ['comparator'], ['mpu6050', 'acs712', 'zmpt101b', 'hall']),
      sub('if_pullbus', 'interface', 'I2C / SPI Pull-Up Termination Arrays', ['pull_bus'], ['i2c', 'pullup', 'termination']),
      sub('if_lvl', 'interface', 'Bidirectional Level Shifters (74HC245)', ['level_shifter'], ['3v3-to-5v', 'txs0102', '74hc245']),
      sub('if_tribuf', 'interface', 'Tri-State Bus Line Drivers (74HC244)', ['buffer_tristate'], ['74hc125', '74hc244', 'tristate']),
      sub('if_opto', 'interface', 'Phototransistor Optocouplers', ['optocoupler'], ['pc817', '4n25', 'isolation']),
      sub('if_rs485', 'interface', 'RS-485 Differential Transceivers', ['transceiver_bus'], ['max485', 'modbus', 'rs485']),
      sub('if_can', 'interface', 'Automotive CAN-FD Transceivers', ['transceiver_bus'], ['mcp2551', 'tja1050', 'can']),
      sub('if_rs232', 'interface', 'RS-232 ±9V Serial Drivers', ['transceiver_bus'], ['max232', 'serial', 'com']),
      sub('if_usb', 'interface', 'USB-to-UART Serial Bridges', ['usb_uart'], ['ft232', 'ch340', 'cp2102']),
      sub('if_sensor_analog', 'interface', 'Analog Sensors (LM35 / TMP36 / TEMT6000 / GP2Y0A21)', ['comparator'], ['lm35', 'tmp36', 'temt6000', 'gp2y0a21', 'soil', 'analog sensor']),
      sub('if_i2c_sensor', 'interface', 'I2C Sensors (BMP280 / BME280 / BH1750 / LM75 / INA219)', ['comparator'], ['bmp280', 'bme280', 'bh1750', 'lm75', 'ina219', 'i2c sensor', 'barometer', 'lux']),
      sub('if_i2c_system', 'interface', 'I2C RTC, EEPROM & I/O Expanders (DS3231 / AT24Cxx / PCF8574)', ['comparator'], ['ds3231', 'rtc', 'at24c', 'eeprom', 'pcf8574', 'i/o expander']),
      sub('if_spi_sensor', 'interface', 'SPI Thermocouple Converters (MAX6675 / MAX31855)', ['comparator'], ['max6675', 'max31855', 'thermocouple', 'k-type', 'spi sensor']),
      sub('if_onewire', 'interface', '1-Wire Sensors (DS18B20 / DHT)', ['comparator'], ['ds18b20', '1-wire', 'onewire', 'dht']),
      sub('if_sensor_resistive', 'interface', 'Resistive Sensors (Flex / FSR / Soil / Thermal)', ['resistor'], ['flex', 'fsr', 'force', 'resistive sensor']),
      sub('if_mem_spi', 'interface', 'SPI Flash, EEPROM, SRAM & FRAM', ['comparator'], ['w25q', 'flash', '25lc', 'sram', 'fram', 'spi memory']),
      sub('if_loadcell', 'interface', 'Load Cells & Bridge ADCs', ['comparator', 'adc_ic'], ['hx711', 'load cell', 'strain', 'scale']),
      sub('if_pressure', 'interface', 'Pressure & Current-Output Sensors', ['comparator'], ['mpx', 'pressure', 'ad590', '4-20ma']),
      sub('if_relaymod', 'interface', 'Relay Modules & Solid-State Relays', ['comparator'], ['relay module', 'ssr', 'solid state']),
      sub('if_conn_io', 'interface', 'USB, Power, Audio, RF & D-Sub Connectors', ['comparator'], ['usb', 'usb-c', 'db9', 'rj45', 'audio jack', 'sma', 'jst']),
      sub('if_rf', 'interface', 'Wireless, RFID, GSM & GPS Modules', ['comparator'], ['bluetooth', 'nrf24', 'lora', 'rfid', 'gsm', 'gps', '433mhz']),
      sub('if_conn_term', 'interface', 'Terminal Blocks', ['comparator'], ['terminal', 'screw', 'connector']),
      sub('if_conn_hdr', 'interface', 'Pin Headers & Sockets', ['comparator'], ['header', 'dupont', 'connector', 'jumper']),
      sub('if_dmm', 'interface', 'Digital Multimeters (DMM / Voltmeter / Ammeter / Ohmmeter)', ['dmm'], ['multimeter', 'dmm', 'voltmeter', 'ammeter', 'ohmmeter', 'fluke', 'uni-t', 'meter']),
    ],
  },
  {
    id: 'motor',
    label: 'Motors & Driver Modules',
    accentColor: '#f97316',
    subcategories: [
      sub('mot_dc', 'motor', 'Brushed Permanent-Magnet DC Motors', ['dc_motor'], ['dc-motor', 'spindle', 'back-emf']),
      sub('mot_gear', 'motor', 'Geared Robotics DC Drive Motors', ['dc_motor'], ['n20', '775', 'gear-motor']),
      sub('mot_stepper', 'motor', 'Bipolar 2-Phase NEMA Stepper Motors', ['stepper_motor'], ['nema17', 'stepper', 'cnc']),
      sub('mot_servo', 'motor', 'PWM Micro/Standard Servo Actuators', ['servo_motor'], ['sg90', 'mg996r', 'servo']),
      sub('mot_hbridge', 'motor', 'H-Bridge DC Drivers (L298N / L293D / MD10C)', ['comparator'], ['l298n', 'l293d', 'md10c', 'cytron']),
      sub('mot_step_drv', 'motor', 'STEP/DIR Stepper Drivers (A4988 / DRV8825)', ['comparator'], ['a4988', 'drv8825', 'microstep']),
      sub('mot_audio', 'motor', 'Speakers, Buzzers & Audio Transducers', ['solenoid', 'capacitor'], ['speaker', 'buzzer', 'piezo', 'transducer', 'audio']),
      sub('mot_actuator', 'motor', 'Solenoids, Vibration Motors & Electromagnets', ['solenoid', 'dc_motor'], ['solenoid', 'vibration', 'electromagnet', 'actuator']),
      sub('mot_fan', 'motor', 'DC Cooling Fans', ['dc_motor'], ['fan', 'cooling', 'blower']),
    ],
  },
  {
    id: 'programmable',
    label: 'MCUs & Verilog FPGAs',
    accentColor: '#8b5cf6',
    subcategories: [
      sub('prog_rv32', 'programmable', 'RISC-V 32-Bit WASM Microcontrollers', ['mcu_rv32'], ['riscv', 'rv32i', 'arduino']),
      sub('prog_esp', 'programmable', 'Espressif ESP32 / ESP32-S3 / C3 / ESP8266', ['mcu_rv32'], ['esp32', 'esp8266', 'nodemcu', 'wifi']),
      sub('prog_stm32', 'programmable', 'STMicro STM32F1/F4 (Blue Pill / Nucleo)', ['mcu_rv32'], ['stm32', 'blue pill', 'nucleo', 'black pill']),
      sub('prog_avr', 'programmable', 'AVR8 Arduino Uno / Nano / Mega / ATtiny85', ['mcu_avr'], ['atmega328p', 'uno', 'nano', 'mega', 'leonardo', 'attiny85']),
      sub('prog_rp2040', 'programmable', 'ARM Cortex-M0+/M7 (RP2040 Pico & Teensy 4.0)', ['mcu_rp2040', 'mcu_rv32'], ['rp2040', 'pico', 'teensy']),
      sub('prog_classic', 'programmable', 'PIC16F877A, AT89C51 (8051) & MSP430G2553', ['mcu_rv32'], ['pic16f877a', '8051', 'at89c51', 'msp430']),
      sub('prog_ice40', 'programmable', 'Lattice iCE40-HX8K / UP5K Verilog FPGAs', ['fpga'], ['ice40', 'ice40up5k', 'verilog']),
      sub('prog_artix', 'programmable', 'Xilinx Artix-7 & Altera Cyclone IV FPGAs', ['fpga'], ['artix', 'basys3', 'cyclone']),
    ],
  },
  {
    id: 'custom',
    label: 'User Custom ICs & SPICE',
    accentColor: '#94a3b8',
    subcategories: [
      sub('cust_script', 'custom', 'Behavioral JS/TS Custom ICs', ['custom_ic'], ['script', 'sensor', 'ic']),
      sub('cust_verilog', 'custom', 'Custom HDL Verilog Chips', ['custom_ic'], ['hdl', 'module']),
      sub('cust_subckt', 'custom', 'Packaged Hierarchical Sub-Circuits', ['custom_ic'], ['subcircuit', 'module']),
      sub('cust_spice', 'custom', 'Imported SPICE .SUBCKT Modules', ['custom_ic'], ['spice', 'subckt', 'model']),
    ],
  },
];

/** Flat lookup list of all 120+ leaf categories */
export const ALL_SUBCATEGORIES: SubcategoryNode[] = CATALOG_TAXONOMY.flatMap((g) => g.subcategories);

export const SUBCATEGORY_BY_ID: Record<string, SubcategoryNode> = Object.fromEntries(
  ALL_SUBCATEGORIES.map((s) => [s.id, s]),
);

const ARCHETYPE_DEFAULT_SUBCAT: Partial<Record<ComponentType, string>> = {};
for (const subcat of ALL_SUBCATEGORIES) {
  for (const arch of subcat.archetypes) {
    if (!ARCHETYPE_DEFAULT_SUBCAT[arch]) {
      ARCHETYPE_DEFAULT_SUBCAT[arch] = subcat.id;
    }
  }
}

export function getDefaultSubcategoryForType(type: ComponentType): string {
  return ARCHETYPE_DEFAULT_SUBCAT[type] ?? 'pas_res_metal';
}
