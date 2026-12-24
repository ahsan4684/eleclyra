import type { ComponentCategory, ComponentType, PropValue } from '../engine/types.ts';
import type { NamedPartSeed } from './namedParts.ts';

/**
 * Second curated wave of first-class named parts. Every entry maps onto a simulated physics archetype and
 * drives its real parameters (forward voltage, β, Vth/Kp, dropout, efficiency, coil resistance, internal
 * resistance, ratings …) so each part genuinely behaves differently in the solver, not just in its label.
 * Parameters are typical datasheet values.
 */

import { registerWave3Parts } from './namedPartsWave3.ts';
import { registerPartsExtra } from '../engine/parts-extra/catalogParts.ts';
import { SUBCATEGORY_BY_ID } from './taxonomy.ts';

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

const out: NamedPartSeed[] = [];

function add(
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
  aliases: string[] = [],
): void {
  const m = mpn.toLowerCase();
  const al = new Set<string>([m, m.replace(/[^a-z0-9]/g, ''), ...aliases.map((a) => a.toLowerCase())]);
  out.push({
    id: `x_${slug(mpn)}`,
    mpn,
    name,
    archetype,
    // A part always lives in the palette domain of its taxonomy leaf (a speaker coil is a "motor" domain part
    // even though it shares the solenoid archetype), so derive the category from the leaf.
    category: SUBCATEGORY_BY_ID[subcategoryId]?.parentCategory ?? category,
    subcategoryId,
    valueDisplay,
    packageName,
    manufacturer,
    description,
    props,
    aliases: Array.from(al),
  });
}

// ===================================================================================================
// DIODES, ZENERS & VOLTAGE REFERENCES
// ===================================================================================================
const DIODES: Array<[string, string, number, string, string, string, string]> = [
  ['1N4001', '1N4001 50V 1A Rectifier Diode', 0.85, 'semi_diode_std', 'DO-41', 'Diotec', '50V 1A'],
  ['1N4004', '1N4004 400V 1A Rectifier Diode', 0.85, 'semi_diode_std', 'DO-41', 'Diotec', '400V 1A'],
  ['1N5399', '1N5399 1000V 1.5A Rectifier Diode', 0.9, 'semi_diode_std', 'DO-15', 'Vishay', '1000V 1.5A'],
  ['1N5408', '1N5408 1000V 3A Rectifier Diode', 0.9, 'semi_diode_std', 'DO-201AD', 'ON Semi', '1000V 3A'],
  ['1N4448', '1N4448 High-Speed Switching Diode', 0.72, 'semi_diode_fast', 'DO-35', 'Vishay', '100V 200mA 4ns'],
  ['1N914', '1N914 Fast Switching Diode', 0.72, 'semi_diode_fast', 'DO-35', 'Fairchild', '100V 200mA'],
  ['UF4007', 'UF4007 1000V Ultrafast Rectifier', 1.0, 'semi_diode_fast', 'DO-41', 'Vishay', '1000V 1A 75ns'],
  ['FR107', 'FR107 1000V Fast-Recovery Rectifier', 1.0, 'semi_diode_fast', 'DO-41', 'Diodes Inc', '1000V 1A 500ns'],
  ['1N34A', '1N34A Germanium Point-Contact Diode', 0.22, 'semi_diode_fast', 'DO-7', 'Generic', 'Ge Vf≈0.22V'],
  ['1N60P', '1N60P Germanium Signal Diode (Crystal Radio)', 0.25, 'semi_diode_fast', 'DO-35', 'Generic', 'Ge Vf≈0.25V'],
  ['1N5817', '1N5817 20V 1A Schottky Diode', 0.32, 'semi_schottky', 'DO-41', 'ON Semi', '20V 1A Vf=0.32V'],
  ['1N5822', '1N5822 40V 3A Schottky Diode', 0.45, 'semi_schottky', 'DO-201AD', 'ON Semi', '40V 3A Vf=0.45V'],
  ['SS14', 'SS14 40V 1A SMD Schottky', 0.45, 'semi_schottky', 'SMA', 'Vishay', '40V 1A'],
  ['SS34', 'SS34 40V 3A SMD Schottky', 0.5, 'semi_schottky', 'SMC', 'Vishay', '40V 3A'],
  ['MBR0540', 'MBR0540 40V 0.5A Schottky', 0.38, 'semi_schottky', 'SOD-123', 'ON Semi', '40V 0.5A'],
  ['MBR1045', 'MBR1045 45V 10A Schottky Rectifier', 0.55, 'semi_schottky', 'TO-220', 'ON Semi', '45V 10A'],
  ['BAT85', 'BAT85 30V Small-Signal Schottky', 0.35, 'semi_schottky', 'DO-34', 'Vishay', '30V 200mA'],
];
for (const [mpn, name, vf, sub, pkg, mfr, rating] of DIODES) {
  add(mpn, name, 'diode', 'semiconductor', sub, rating, pkg, mfr, `${name}, forward drop ${vf}V at rated current.`, { vf }, ['diode']);
}

const ZENERS: Array<[string, number, string, string]> = [
  ['1N4728A', 3.3, '1W', 'DO-41'],
  ['1N4733A', 5.1, '1W', 'DO-41'],
  ['1N4735A', 6.2, '1W', 'DO-41'],
  ['1N4742A', 12, '1W', 'DO-41'],
  ['1N4744A', 15, '1W', 'DO-41'],
  ['1N4747A', 20, '1W', 'DO-41'],
  ['1N5231B', 5.1, '0.5W', 'DO-35'],
  ['1N5338B', 5.1, '5W', 'T-18'],
  ['1N5349B', 12, '5W', 'T-18'],
];
for (const [mpn, vz, pwr, pkg] of ZENERS) {
  add(mpn, `${mpn} ${vz}V ${pwr} Zener Diode`, 'zener', 'semiconductor', 'semi_zener', `${vz}V ${pwr}`, pkg, 'ON Semi', `${vz}V ${pwr} silicon Zener regulator diode.`, { vz }, ['zener', `${vz}v zener`]);
}

const VREFS: Array<[string, string, number, string, string]> = [
  ['LM4040-2.5', 'LM4040-2.5 Precision Shunt Reference', 2.5, 'SOT-23', 'TI'],
  ['LM4040-4.1', 'LM4040-4.1 Precision Shunt Reference', 4.096, 'SOT-23', 'TI'],
  ['LM4040-5.0', 'LM4040-5.0 Precision Shunt Reference', 5.0, 'SOT-23', 'TI'],
  ['LM4040-10', 'LM4040-10 Precision Shunt Reference', 10.0, 'SOT-23', 'TI'],
  ['LM336-2.5', 'LM336-2.5 2.49V Voltage Reference', 2.49, 'TO-92', 'TI'],
  ['LM385-1.2', 'LM385-1.2 Micropower 1.235V Reference', 1.235, 'TO-92', 'TI'],
  ['AD589', 'AD589 1.235V Precision Reference', 1.235, 'TO-92', 'Analog Devices'],
  ['LM329', 'LM329 6.9V Precision Reference', 6.9, 'TO-92', 'TI'],
];
for (const [mpn, name, vz, pkg, mfr] of VREFS) {
  add(mpn, name, 'zener', 'analog_ic', 'ana_vref', `${vz}V Ref`, pkg, mfr, `Two-terminal shunt voltage reference holding ${vz}V.`, { vz }, ['voltage reference', 'shunt reference', 'vref']);
}

// ===================================================================================================
// LEDs & PHOTODIODES
// ===================================================================================================
const LEDS: Array<[string, string, string, number, string, string, string]> = [
  ['LED-5MM-RED', '5mm Red LED (1.85V)', 'red', 30, 'semi_led_vis', '5mm T-1¾', 'Kingbright'],
  ['LED-5MM-GREEN', '5mm Green LED (2.15V)', 'green', 30, 'semi_led_vis', '5mm T-1¾', 'Kingbright'],
  ['LED-5MM-YELLOW', '5mm Yellow LED (2.1V)', 'yellow', 30, 'semi_led_vis', '5mm T-1¾', 'Kingbright'],
  ['LED-5MM-ORANGE', '5mm Orange LED (2.05V)', 'orange', 30, 'semi_led_vis', '5mm T-1¾', 'Kingbright'],
  ['LED-5MM-BLUE', '5mm Blue LED (3.1V)', 'blue', 30, 'semi_led_vis', '5mm T-1¾', 'Kingbright'],
  ['LED-5MM-WHITE', '5mm White LED (3.2V)', 'white', 30, 'semi_led_vis', '5mm T-1¾', 'Kingbright'],
  ['LED-3MM-RED', '3mm Red LED (1.85V)', 'red', 25, 'semi_led_vis', '3mm T-1', 'Kingbright'],
  ['LED-3MM-GREEN', '3mm Green LED (2.15V)', 'green', 25, 'semi_led_vis', '3mm T-1', 'Kingbright'],
  ['LED-0603-RED', '0603 SMD Red LED', 'red', 20, 'semi_led_vis', '0603', 'Lite-On'],
  ['LED-0603-GREEN', '0603 SMD Green LED', 'green', 20, 'semi_led_vis', '0603', 'Lite-On'],
  ['LED-0603-WHITE', '0603 SMD White LED', 'white', 20, 'semi_led_vis', '0603', 'Lite-On'],
  ['LED-1W-WHITE', '1W High-Power White LED (350mA)', 'white', 350, 'semi_led_hp', 'Star-20mm', 'Cree'],
  ['LED-3W-WHITE', '3W High-Power White LED (700mA)', 'white', 700, 'semi_led_hp', 'Star-20mm', 'Cree'],
  ['LED-3W-BLUE', '3W High-Power Blue LED (700mA)', 'blue', 700, 'semi_led_hp', 'Star-20mm', 'Cree'],
  ['LED-10W-COB', '10W White COB LED (1A)', 'white', 1000, 'semi_led_hp', 'COB-20mm', 'Generic'],
  ['TSAL6100', 'TSAL6100 940nm Infrared LED (1.25V)', 'ir', 100, 'semi_led_ir', '5mm', 'Vishay'],
  ['IR333-A', 'IR333-A 940nm IR Emitter (1.25V)', 'ir', 100, 'semi_led_ir', '5mm', 'Everlight'],
  ['LED-UV-395', '395nm Ultraviolet LED (3.4V)', 'uv', 30, 'semi_led_ir', '5mm', 'Generic'],
];
for (const [mpn, name, color, maxMa, sub, pkg, mfr] of LEDS) {
  add(mpn, name, 'led', 'semiconductor', sub, name.replace(/^[^(]*/, '').replace(/[()]/g, '') || color, pkg, mfr, `${name}. Forward voltage and brightness follow the real emitter physics.`, { color, maxCurrentMa: maxMa }, ['led', `${color} led`]);
}
for (const [mpn, name, irr, pkg, mfr] of [
  ['BPW34', 'BPW34 Silicon PIN Photodiode', 500, 'DIP-2', 'Vishay'],
  ['BPW21R', 'BPW21R Calibrated Photodiode', 400, 'TO-5', 'Vishay'],
  ['VEMD5010X01', 'VEMD5010X01 High-Speed Photodiode', 600, 'SMD', 'Vishay'],
] as Array<[string, string, number, string, string]>) {
  add(mpn, name, 'photodiode', 'semiconductor', 'semi_pd', 'Photocurrent ∝ light', pkg, mfr, `${name}, reverse photocurrent proportional to illumination.`, { irradiance: irr, vf: 0.65 }, ['photodiode', 'light sensor']);
}

// ===================================================================================================
// BIPOLAR TRANSISTORS  [mpn, name, β, maxPower(W), rating, package, manufacturer]
// ===================================================================================================
type Bjt = [string, string, number, number, string, string, string];
const NPN: Bjt[] = [
  ['BC337-40', 'BC337-40 NPN Transistor', 250, 0.625, '45V 800mA', 'TO-92', 'ON Semi'],
  ['BC338-25', 'BC338-25 NPN Transistor', 160, 0.625, '25V 800mA', 'TO-92', 'ON Semi'],
  ['BC548B', 'BC548B Low-Noise NPN', 290, 0.5, '30V 100mA', 'TO-92', 'Fairchild'],
  ['BC639', 'BC639 NPN Medium-Power', 160, 0.8, '80V 1A', 'TO-92', 'ON Semi'],
  ['2N5551', '2N5551 High-Voltage NPN', 120, 0.625, '160V 600mA', 'TO-92', 'Fairchild'],
  ['MPSA42', 'MPSA42 300V NPN', 50, 0.625, '300V 500mA', 'TO-92', 'ON Semi'],
  ['PN2222A', 'PN2222A General NPN', 150, 0.625, '40V 1A', 'TO-92', 'ON Semi'],
  ['2N4401', '2N4401 Switching NPN', 150, 0.625, '40V 600mA', 'TO-92', 'ON Semi'],
  ['2N5088', '2N5088 Low-Noise High-Gain NPN', 400, 0.625, '30V 50mA', 'TO-92', 'ON Semi'],
  ['S8050', 'S8050 NPN 1.5A', 200, 0.625, '25V 700mA', 'TO-92', 'Generic'],
  ['2SC1815', '2SC1815 Audio NPN', 200, 0.4, '50V 150mA', 'TO-92', 'Toshiba'],
  ['2N2219A', '2N2219A NPN', 150, 0.8, '40V 800mA', 'TO-39', 'Central'],
  ['BD139', 'BD139 NPN Power', 100, 12.5, '80V 1.5A', 'TO-126', 'ST'],
  ['TIP31C', 'TIP31C NPN Power', 30, 40, '100V 3A', 'TO-220', 'ST'],
  ['TIP41C', 'TIP41C NPN Power', 30, 65, '100V 6A', 'TO-220', 'ST'],
  ['MJE3055T', 'MJE3055T NPN Power', 40, 75, '60V 10A', 'TO-220', 'ON Semi'],
  ['2N3055', '2N3055 Classic NPN Power', 50, 115, '60V 15A', 'TO-3', 'ON Semi'],
];
const PNP: Bjt[] = [
  ['BC327-40', 'BC327-40 PNP Transistor', 250, 0.625, '-45V 800mA', 'TO-92', 'ON Semi'],
  ['BC557B', 'BC557B Low-Noise PNP', 290, 0.5, '-45V 100mA', 'TO-92', 'Fairchild'],
  ['BC640', 'BC640 PNP Medium-Power', 160, 0.8, '-80V 1A', 'TO-92', 'ON Semi'],
  ['2N2907A', '2N2907A Switching PNP', 150, 0.4, '-60V 600mA', 'TO-92', 'ON Semi'],
  ['2N4403', '2N4403 Switching PNP', 150, 0.625, '-40V 600mA', 'TO-92', 'ON Semi'],
  ['2N5401', '2N5401 High-Voltage PNP', 100, 0.625, '-150V 600mA', 'TO-92', 'Fairchild'],
  ['MPSA92', 'MPSA92 300V PNP', 50, 0.625, '-300V 500mA', 'TO-92', 'ON Semi'],
  ['S8550', 'S8550 PNP 1.5A', 200, 0.625, '-25V 700mA', 'TO-92', 'Generic'],
  ['2SA1015', '2SA1015 Audio PNP', 200, 0.4, '-50V 150mA', 'TO-92', 'Toshiba'],
  ['BD140', 'BD140 PNP Power', 100, 12.5, '-80V 1.5A', 'TO-126', 'ST'],
  ['TIP32C', 'TIP32C PNP Power', 30, 40, '-100V 3A', 'TO-220', 'ST'],
  ['TIP42C', 'TIP42C PNP Power', 30, 65, '-100V 6A', 'TO-220', 'ST'],
  ['MJE2955T', 'MJE2955T PNP Power', 40, 75, '-60V 10A', 'TO-220', 'ON Semi'],
];
const DARL: Bjt[] = [
  ['TIP120', 'TIP120 NPN Power Darlington', 1000, 65, '60V 5A', 'TO-220', 'ST'],
  ['TIP121', 'TIP121 NPN Power Darlington', 1000, 65, '80V 5A', 'TO-220', 'ST'],
  ['TIP110', 'TIP110 NPN Darlington', 1000, 50, '60V 2A', 'TO-220', 'ST'],
  ['TIP102', 'TIP102 NPN Power Darlington', 1000, 80, '100V 8A', 'TO-220', 'ST'],
  ['BDX53C', 'BDX53C NPN Power Darlington', 750, 60, '100V 8A', 'TO-220', 'ST'],
  ['MPSA13', 'MPSA13 NPN Darlington', 5000, 0.625, '30V 500mA', 'TO-92', 'ON Semi'],
];
for (const [mpn, name, beta, pw, rating, pkg, mfr] of NPN) {
  add(mpn, name, 'npn_bjt', 'semiconductor', 'semi_npn', `${rating} β=${beta}`, pkg, mfr, `${name} (${rating}), current gain β=${beta}, ${pw}W.`, { beta, maxPower: pw }, ['npn', 'transistor']);
}
for (const [mpn, name, beta, pw, rating, pkg, mfr] of PNP) {
  add(mpn, name, 'pnp_bjt', 'semiconductor', 'semi_pnp', `${rating} β=${beta}`, pkg, mfr, `${name} (${rating}), current gain β=${beta}, ${pw}W.`, { beta, maxPower: pw }, ['pnp', 'transistor']);
}
for (const [mpn, name, beta, pw, rating, pkg, mfr] of DARL) {
  add(mpn, name, 'darlington_npn', 'semiconductor', 'semi_darlington', `${rating} β=${beta}`, pkg, mfr, `${name} (${rating}), composite gain β=${beta}.`, { beta, maxPower: pw }, ['darlington', 'transistor']);
}

// ===================================================================================================
// MOSFETs / JFETs / IGBTs / THYRISTORS  — [mpn, name, Vth, Kp, maxPower, rating, package, mfr]
// ===================================================================================================
type Fet = [string, string, number, number, number, string, string, string];
const NMOS: Fet[] = [
  ['IRF520N', 'IRF520N Power N-MOSFET', 3.0, 1.0, 48, '100V 9.7A', 'TO-220', 'Infineon'],
  ['IRF530N', 'IRF530N Power N-MOSFET', 3.0, 1.4, 63, '100V 17A', 'TO-220', 'Infineon'],
  ['IRF630N', 'IRF630N Power N-MOSFET', 3.0, 1.5, 82, '200V 9.3A', 'TO-220', 'Infineon'],
  ['IRF640N', 'IRF640N Power N-MOSFET', 3.0, 2.2, 150, '200V 18A', 'TO-220', 'Infineon'],
  ['IRF740', 'IRF740 Power N-MOSFET', 3.5, 1.7, 125, '400V 10A', 'TO-220', 'Vishay'],
  ['IRF840', 'IRF840 Power N-MOSFET', 3.5, 1.3, 125, '500V 8A', 'TO-220', 'Vishay'],
  ['IRFZ34N', 'IRFZ34N Power N-MOSFET', 3.0, 1.8, 68, '55V 29A', 'TO-220', 'Infineon'],
  ['IRF3205', 'IRF3205 Power N-MOSFET', 3.0, 2.5, 200, '55V 110A', 'TO-220', 'Infineon'],
  ['IRFB4110', 'IRFB4110 Power N-MOSFET', 3.0, 3.0, 370, '100V 180A', 'TO-220', 'Infineon'],
  ['IRL540N', 'IRL540N Logic-Level N-MOSFET', 1.6, 2.0, 140, '100V 36A', 'TO-220', 'Infineon'],
  ['IRLB8721', 'IRLB8721 Logic-Level N-MOSFET', 1.8, 2.5, 65, '30V 62A', 'TO-220', 'Infineon'],
  ['IRLZ34N', 'IRLZ34N Logic-Level N-MOSFET', 1.7, 1.8, 68, '55V 30A', 'TO-220', 'Infineon'],
  ['FQP30N06L', 'FQP30N06L Logic-Level N-MOSFET', 1.7, 2.2, 79, '60V 32A', 'TO-220', 'ON Semi'],
  ['STP55NF06L', 'STP55NF06L Logic-Level N-MOSFET', 1.5, 2.0, 95, '60V 55A', 'TO-220', 'ST'],
  ['AO3400A', 'AO3400A 30V N-MOSFET', 1.0, 1.0, 1.4, '30V 5.7A', 'SOT-23', 'Alpha & Omega'],
  ['SI2302', 'SI2302 20V N-MOSFET', 0.9, 0.9, 1.25, '20V 2.6A', 'SOT-23', 'Vishay'],
  ['BSS138', 'BSS138 Level-Shifter N-MOSFET', 1.3, 0.05, 0.36, '50V 220mA', 'SOT-23', 'ON Semi'],
  ['BS170', 'BS170 Small-Signal N-MOSFET', 2.1, 0.12, 0.83, '60V 500mA', 'TO-92', 'ON Semi'],
  ['2N7002', '2N7002 Small-Signal N-MOSFET', 1.8, 0.08, 0.2, '60V 115mA', 'SOT-23', 'Nexperia'],
];
const PMOS: Fet[] = [
  ['IRF4905', 'IRF4905 Power P-MOSFET', 3.0, 1.5, 200, '-55V -74A', 'TO-220', 'Infineon'],
  ['IRF5305', 'IRF5305 Power P-MOSFET', 3.0, 1.1, 110, '-55V -31A', 'TO-220', 'Infineon'],
  ['IRF9Z34N', 'IRF9Z34N Power P-MOSFET', 3.0, 0.9, 68, '-55V -19A', 'TO-220', 'Infineon'],
  ['IRF9Z24N', 'IRF9Z24N Power P-MOSFET', 3.0, 0.7, 45, '-55V -12A', 'TO-220', 'Infineon'],
  ['FQP27P06', 'FQP27P06 Power P-MOSFET', 3.0, 1.2, 120, '-60V -27A', 'TO-220', 'ON Semi'],
  ['AO3401A', 'AO3401A 30V P-MOSFET', 1.0, 0.8, 1.4, '-30V -4A', 'SOT-23', 'Alpha & Omega'],
  ['IRLML6402', 'IRLML6402 Logic-Level P-MOSFET', 1.0, 0.9, 1.3, '-20V -3.7A', 'SOT-23', 'Infineon'],
  ['SI2301', 'SI2301 20V P-MOSFET', 0.85, 0.6, 1.25, '-20V -2.3A', 'SOT-23', 'Vishay'],
  ['BSS84', 'BSS84 Small-Signal P-MOSFET', 1.5, 0.05, 0.36, '-50V -130mA', 'SOT-23', 'Nexperia'],
];
const DMOS: Fet[] = [
  ['BSS139', 'BSS139 Depletion N-MOSFET', -1.4, 0.1, 0.36, '250V 30mA', 'SOT-23', 'Infineon'],
  ['BSP129', 'BSP129 Depletion N-MOSFET', -1.4, 0.12, 1.8, '240V 350mA', 'SOT-223', 'Infineon'],
  ['DN3535', 'DN3535 Depletion N-MOSFET', -2.0, 0.12, 1.6, '350V 150mA', 'TO-92', 'Microchip'],
];
for (const [mpn, name, vth, kp, pw, rating, pkg, mfr] of NMOS) {
  add(mpn, name, 'nmos', 'semiconductor', 'semi_nmos', `${rating} Vth=${vth}V`, pkg, mfr, `${name} (${rating}), threshold ${vth}V.`, { vth, kp, maxPower: pw }, ['mosfet', 'nmos']);
}
for (const [mpn, name, vth, kp, pw, rating, pkg, mfr] of PMOS) {
  add(mpn, name, 'pmos', 'semiconductor', 'semi_pmos', `${rating} Vth=-${vth}V`, pkg, mfr, `${name} (${rating}), threshold -${vth}V.`, { vth, kp, maxPower: pw }, ['mosfet', 'pmos']);
}
for (const [mpn, name, vth, kp, pw, rating, pkg, mfr] of DMOS) {
  add(mpn, name, 'nmos_depletion', 'semiconductor', 'semi_dmos', `${rating} Vth=${vth}V`, pkg, mfr, `${name} (${rating}), normally-on at Vgs=0.`, { vth, kp, maxPower: pw }, ['depletion mosfet']);
}

for (const [mpn, name, vp, idss, pkg, mfr] of [
  ['2N5457', '2N5457 N-Channel JFET', -2.5, 0.003, 'TO-92', 'ON Semi'],
  ['2N5458', '2N5458 N-Channel JFET', -3.0, 0.006, 'TO-92', 'ON Semi'],
  ['2N3819', '2N3819 N-Channel JFET', -3.0, 0.008, 'TO-92', 'Fairchild'],
  ['J111', 'J111 N-Channel JFET Switch', -3.0, 0.02, 'TO-92', 'ON Semi'],
  ['J201', 'J201 Low-Noise N-Channel JFET', -0.8, 0.001, 'TO-92', 'ON Semi'],
  ['BF245A', 'BF245A N-Channel JFET', -2.0, 0.004, 'TO-92', 'NXP'],
  ['BF245B', 'BF245B N-Channel JFET', -3.0, 0.01, 'TO-92', 'NXP'],
  ['2N4416', '2N4416 RF N-Channel JFET', -3.0, 0.01, 'TO-72', 'Siliconix'],
] as Array<[string, string, number, number, string, string]>) {
  add(mpn, name, 'jfet_n', 'semiconductor', 'semi_jfet', `Vp=${vp}V Idss=${idss * 1000}mA`, pkg, mfr, `${name}, pinch-off ${vp}V, Idss ${idss * 1000}mA.`, { vp, idss, maxPower: 0.35 }, ['jfet']);
}

for (const [mpn, name, vth, kp, vceSat, pw, rating, pkg, mfr] of [
  ['IRG4BC30KD', 'IRG4BC30KD Short-Circuit-Rated IGBT', 4.5, 2.0, 2.2, 100, '600V 28A', 'TO-220', 'Infineon'],
  ['FGA25N120ANTD', 'FGA25N120ANTD 1200V IGBT', 5.5, 1.5, 2.0, 312, '1200V 50A', 'TO-3P', 'ON Semi'],
  ['IKW40N120H3', 'IKW40N120H3 1200V High-Speed IGBT', 5.0, 2.0, 2.05, 480, '1200V 80A', 'TO-247', 'Infineon'],
  ['HGTG30N60A4', 'HGTG30N60A4 600V SMPS IGBT', 4.5, 2.5, 1.8, 463, '600V 75A', 'TO-247', 'ON Semi'],
] as Array<[string, string, number, number, number, number, string, string, string]>) {
  add(mpn, name, 'igbt', 'semiconductor', 'semi_igbt', rating, pkg, mfr, `${name} (${rating}), Vce(sat) ${vceSat}V.`, { vth, kp, vceSat, maxPower: pw }, ['igbt']);
}

for (const [mpn, name, iGt, iHold, rGate, rating, pkg, mfr] of [
  ['2N6504', '2N6504 25V 16A SCR', 0.015, 0.02, 150, '50V 25A', 'TO-220', 'ON Semi'],
  ['TYN612', 'TYN612 12A 600V SCR', 0.015, 0.04, 100, '600V 12A', 'TO-220', 'ST'],
  ['C106D', 'C106D Sensitive-Gate SCR', 0.0002, 0.003, 1000, '400V 4A', 'TO-126', 'ON Semi'],
  ['MCR100-6', 'MCR100-6 Sensitive-Gate SCR', 0.0001, 0.001, 1000, '400V 0.8A', 'TO-92', 'ON Semi'],
  ['2N5060', '2N5060 Sensitive-Gate SCR', 0.0002, 0.005, 1000, '30V 0.8A', 'TO-92', 'ON Semi'],
  ['BT169D', 'BT169D Sensitive-Gate SCR', 0.00005, 0.002, 1000, '400V 0.8A', 'TO-92', 'WeEn'],
] as Array<[string, string, number, number, number, string, string, string]>) {
  add(mpn, name, 'scr', 'semiconductor', 'semi_scr', rating, pkg, mfr, `${name} (${rating}), gate trigger ${iGt * 1000}mA.`, { iGt, iHold, rGate }, ['scr', 'thyristor']);
}
for (const [mpn, name, iGt, iHold, rGate, rating, pkg, mfr] of [
  ['BTA16-600B', 'BTA16-600B 16A 600V TRIAC', 0.05, 0.05, 80, '600V 16A', 'TO-220', 'ST'],
  ['BTA12-600', 'BTA12-600 12A 600V TRIAC', 0.035, 0.03, 100, '600V 12A', 'TO-220', 'ST'],
  ['BT137-600E', 'BT137-600E 8A TRIAC', 0.01, 0.015, 150, '600V 8A', 'TO-220', 'WeEn'],
  ['BT138-600', 'BT138-600 12A TRIAC', 0.035, 0.03, 100, '600V 12A', 'TO-220', 'WeEn'],
  ['MAC97A6', 'MAC97A6 Sensitive TRIAC', 0.005, 0.01, 300, '400V 0.6A', 'TO-92', 'ON Semi'],
  ['Q4015L5', 'Q4015L5 Sensitive-Gate TRIAC', 0.01, 0.02, 150, '400V 15A', 'TO-220', 'Littelfuse'],
  ['TIC206D', 'TIC206D 4A TRIAC', 0.005, 0.02, 200, '400V 4A', 'TO-220', 'Bourns'],
] as Array<[string, string, number, number, number, string, string, string]>) {
  add(mpn, name, 'triac', 'semiconductor', 'semi_triac', rating, pkg, mfr, `${name} (${rating}) AC switch.`, { iGt, iHold, rGate }, ['triac']);
}
for (const [mpn, name, vBreakover] of [
  ['DB4', 'DB4 40V Trigger DIAC', 40],
  ['HT32', 'HT32 32V Trigger DIAC', 32],
  ['ST2', 'ST2 32V Trigger DIAC', 32],
] as Array<[string, string, number]>) {
  add(mpn, name, 'diac', 'semiconductor', 'semi_diac', `Vbo=${vBreakover}V`, 'DO-35', 'STMicro', `${name}, breakover ${vBreakover}V.`, { vBreakover, iHold: 0.002 }, ['diac']);
}
for (const [mpn, name, vf, rating, pkg] of [
  ['DB107', 'DB107 1A 1000V Bridge Rectifier', 0.9, '1000V 1A', 'DIP-4'],
  ['DF04M', 'DF04M 1A 400V Bridge Rectifier', 0.95, '400V 1A', 'DFM'],
  ['MB6S', 'MB6S 0.5A 600V SMD Bridge', 0.95, '600V 0.5A', 'SOIC-4'],
  ['W10M', 'W10M 1.5A 1000V Bridge Rectifier', 1.0, '1000V 1.5A', 'WOM'],
  ['GBU808', 'GBU808 8A 800V Bridge Rectifier', 1.0, '800V 8A', 'GBU'],
  ['KBU1010', 'KBU1010 10A 1000V Bridge Rectifier', 1.0, '1000V 10A', 'KBU'],
  ['KBPC5010', 'KBPC5010 50A 1000V Bridge Rectifier', 1.0, '1000V 50A', 'KBPC'],
] as Array<[string, string, number, string, string]>) {
  add(mpn, name, 'bridge_rectifier', 'semiconductor', 'semi_bridge', rating, pkg, 'Diodes Inc', `${name}, full-wave rectifier, ${vf}V drop per leg.`, { vf }, ['bridge rectifier']);
}
for (const [mpn, name, cZeroPf, m, pkg] of [
  ['BB112', 'BB112 AM-Band Varactor', 500, 0.5, 'TO-92'],
  ['BB135', 'BB135 UHF Varactor', 12, 0.5, 'SOD-323'],
  ['BB910', 'BB910 FM-Band Varactor', 17, 0.5, 'SOD-323'],
  ['MV2109', 'MV2109 Tuning Varactor', 33, 0.5, 'TO-92'],
  ['1N5139', '1N5139 Hyperabrupt Tuning Varactor', 14, 0.5, 'DO-7'],
] as Array<[string, string, number, number, string]>) {
  add(mpn, name, 'varactor', 'semiconductor', 'semi_varactor', `C0=${cZeroPf}pF`, pkg, 'NXP', `${name}, voltage-controlled junction capacitance (${cZeroPf}pF at 0V).`, { cZeroPf, vj: 0.7, m }, ['varactor', 'varicap']);
}

// ===================================================================================================
// ANALOG ICs
// ===================================================================================================
for (const [mpn, name, gain, railV, sub, pkg, mfr, note] of [
  ['LM324N', 'LM324 Quad Single-Supply Op-Amp', 100000, 12, 'ana_opamp_gp', 'DIP-14', 'TI', '3-32V'],
  ['LF353N', 'LF353 Dual JFET-Input Op-Amp', 100000, 15, 'ana_opamp_gp', 'DIP-8', 'TI', '±15V JFET'],
  ['LF411CN', 'LF411 Low-Offset JFET Op-Amp', 200000, 15, 'ana_opamp_gp', 'DIP-8', 'TI', '±15V JFET'],
  ['CA3140E', 'CA3140 BiMOS Op-Amp', 100000, 15, 'ana_opamp_gp', 'DIP-8', 'Renesas', 'MOSFET input'],
  ['OP07CP', 'OP07 Ultra-Low-Offset Op-Amp', 400000, 15, 'ana_opamp_gp', 'DIP-8', 'TI', '±15V precision'],
  ['TLC272CP', 'TLC272 Dual LinCMOS Op-Amp', 100000, 8, 'ana_opamp_gp', 'DIP-8', 'TI', '3-16V'],
  ['MCP6002-I/P', 'MCP6002 Rail-to-Rail Op-Amp', 100000, 5.5, 'ana_opamp_gp', 'DIP-8', 'Microchip', '1.8-6V RRIO'],
  ['AD8605', 'AD8605 Precision Rail-to-Rail Op-Amp', 300000, 5.5, 'ana_opamp_gp', 'SOT-23', 'Analog Devices', '2.7-5.5V RRIO'],
  ['TL071CP', 'TL071 Low-Noise JFET Op-Amp', 200000, 15, 'ana_opamp_audio', 'DIP-8', 'TI', 'Audio JFET'],
  ['TL082CP', 'TL082 Dual Low-Noise JFET Op-Amp', 200000, 15, 'ana_opamp_audio', 'DIP-8', 'TI', 'Audio JFET'],
  ['TL084CN', 'TL084 Quad Low-Noise JFET Op-Amp', 200000, 15, 'ana_opamp_audio', 'DIP-14', 'TI', 'Audio JFET'],
  ['NE5532P', 'NE5532 Dual Low-Noise Audio Op-Amp', 100000, 15, 'ana_opamp_audio', 'DIP-8', 'TI', 'Audio ±15V'],
  ['LM833N', 'LM833 Dual Audio Op-Amp', 316000, 15, 'ana_opamp_audio', 'DIP-8', 'TI', 'Audio ±15V'],
  ['OPA2134PA', 'OPA2134 Hi-Fi Audio Op-Amp', 1000000, 15, 'ana_opamp_audio', 'DIP-8', 'TI', 'Hi-Fi ±15V'],
  ['LM4562N', 'LM4562 Ultra-Low-Distortion Audio Op-Amp', 1000000, 17, 'ana_opamp_audio', 'DIP-8', 'TI', 'Hi-Fi ±17V'],
] as Array<[string, string, number, number, string, string, string, string]>) {
  add(mpn, name, 'opamp', 'analog_ic', sub, note, pkg, mfr, `${name}, open-loop gain ${gain}, output swing ±${railV}V.`, { gain, railV }, ['opamp', 'op-amp', 'operational amplifier']);
}
for (const [mpn, name, hyst, pkg, mfr] of [
  ['LM311', 'LM311 Single Voltage Comparator', 5, 'DIP-8', 'TI'],
  ['LM339N', 'LM339 Quad Voltage Comparator', 7, 'DIP-14', 'TI'],
  ['LM2903N', 'LM2903 Low-Power Dual Comparator', 7, 'DIP-8', 'TI'],
  ['LM319N', 'LM319 Dual High-Speed Comparator', 8, 'DIP-14', 'TI'],
  ['LMV331', 'LMV331 Low-Voltage Comparator', 5, 'SOT-23', 'TI'],
  ['TLV3201', 'TLV3201 Rail-to-Rail Comparator', 3, 'SOT-23', 'TI'],
] as Array<[string, string, number, string, string]>) {
  add(mpn, name, 'comparator', 'analog_ic', 'ana_comp', `Hyst ${hyst}mV`, pkg, mfr, `${name}, ${hyst}mV hysteresis.`, { hysteresisMv: hyst }, ['comparator']);
}
for (const [mpn, name, gain, railV, pkg, mfr] of [
  ['AD620AN', 'AD620 Instrumentation Amp (G=100)', 100, 15, 'DIP-8', 'Analog Devices'],
  ['INA114AP', 'INA114 Precision Instrumentation Amp (G=100)', 100, 15, 'DIP-8', 'TI'],
  ['INA126P', 'INA126 Micropower Instrumentation Amp (G=100)', 100, 15, 'DIP-8', 'TI'],
  ['INA333', 'INA333 Zero-Drift Instrumentation Amp (G=100)', 100, 2.5, 'MSOP-8', 'TI'],
  ['AD8221', 'AD8221 Precision Instrumentation Amp (G=100)', 100, 15, 'SOIC-8', 'Analog Devices'],
] as Array<[string, string, number, number, string, string]>) {
  add(mpn, name, 'inamp', 'analog_ic', 'ana_inamp', `G=${gain}`, pkg, mfr, `${name}, gain set by RG.`, { gain, railV }, ['instrumentation amplifier', 'inamp']);
}
for (const [mpn, name, pkg, mfr] of [
  ['LM555CN', 'LM555 Bipolar Timer', 'DIP-8', 'TI'],
  ['LMC555CN', 'LMC555 CMOS Low-Power Timer', 'DIP-8', 'TI'],
  ['TLC555CP', 'TLC555 LinCMOS Timer', 'DIP-8', 'TI'],
  ['ICM7555IPA', 'ICM7555 CMOS Timer', 'DIP-8', 'Renesas'],
  ['NE555D', 'NE555D SOIC-8 Timer', 'SOIC-8', 'TI'],
] as Array<[string, string, string, string]>) {
  add(mpn, name, 'timer_555', 'analog_ic', 'ana_555', 'Timer', pkg, mfr, `${name}, astable/monostable precision timer.`, {}, ['555', 'timer']);
}

// Linear regulators [mpn, name, Vout, dropout, package, mfr]
for (const [mpn, name, vOut, vDropout, pkg, mfr] of [
  ['LM7806CT', 'LM7806 6V Linear Regulator', 6, 2.0, 'TO-220', 'TI'],
  ['LM7808CT', 'LM7808 8V Linear Regulator', 8, 2.0, 'TO-220', 'TI'],
  ['LM7809CT', 'LM7809 9V Linear Regulator', 9, 2.0, 'TO-220', 'TI'],
  ['LM7810CT', 'LM7810 10V Linear Regulator', 10, 2.0, 'TO-220', 'TI'],
  ['LM7815CT', 'LM7815 15V Linear Regulator', 15, 2.0, 'TO-220', 'TI'],
  ['LM7818CT', 'LM7818 18V Linear Regulator', 18, 2.0, 'TO-220', 'TI'],
  ['LM7824CT', 'LM7824 24V Linear Regulator', 24, 2.0, 'TO-220', 'TI'],
  ['L78L05ACZ', 'L78L05 100mA 5V Regulator', 5, 1.7, 'TO-92', 'ST'],
  ['L78L12ACZ', 'L78L12 100mA 12V Regulator', 12, 1.7, 'TO-92', 'ST'],
  ['LM1117T-5.0', 'LM1117-5.0 800mA LDO', 5, 1.2, 'TO-220', 'TI'],
  ['LM2940T-5.0', 'LM2940-5.0 1A Low-Dropout Regulator', 5, 0.5, 'TO-220', 'TI'],
  ['LM2940T-12', 'LM2940-12 1A Low-Dropout Regulator', 12, 0.5, 'TO-220', 'TI'],
  ['AMS1117-5.0', 'AMS1117-5.0 1A LDO', 5, 1.1, 'SOT-223', 'AMS'],
  ['LP2950ACZ-5.0', 'LP2950-5.0 Micropower LDO', 5, 0.38, 'TO-92', 'TI'],
  ['MCP1700-5002E', 'MCP1700-5.0 250mA Low-Quiescent LDO', 5, 0.178, 'SOT-23', 'Microchip'],
  ['HT7550-1', 'HT7550 5.0V Low-Power LDO', 5, 0.2, 'TO-92', 'Holtek'],
] as Array<[string, string, number, number, string, string]>) {
  add(mpn, name, 'ldo_reg', 'analog_ic', 'ana_ldo_hv', `${vOut}V Vdo=${vDropout}V`, pkg, mfr, `${name}, regulates ${vOut}V with ${vDropout}V dropout.`, { vOut, vDropout }, ['regulator', 'linear regulator', `${vOut}v regulator`]);
}
for (const [mpn, name, vOut, vDropout, pkg, mfr] of [
  ['LM1117-3.3', 'LM1117-3.3 800mA LDO', 3.3, 1.2, 'SOT-223', 'TI'],
  ['LM1117-2.5', 'LM1117-2.5 800mA LDO', 2.5, 1.2, 'SOT-223', 'TI'],
  ['LM1117-1.8', 'LM1117-1.8 800mA LDO', 1.8, 1.2, 'SOT-223', 'TI'],
  ['LD1117V33', 'LD1117V33 800mA LDO', 3.3, 1.1, 'TO-220', 'ST'],
  ['AMS1117-2.5', 'AMS1117-2.5 1A LDO', 2.5, 1.1, 'SOT-223', 'AMS'],
  ['AMS1117-1.8', 'AMS1117-1.8 1A LDO', 1.8, 1.1, 'SOT-223', 'AMS'],
  ['AMS1117-1.2', 'AMS1117-1.2 1A LDO', 1.2, 1.1, 'SOT-223', 'AMS'],
  ['L78L33ACZ', 'L78L33 100mA 3.3V Regulator', 3.3, 1.7, 'TO-92', 'ST'],
  ['MCP1700-3302E', 'MCP1700-3.3 250mA Low-Quiescent LDO', 3.3, 0.178, 'SOT-23', 'Microchip'],
  ['MCP1700-1802E', 'MCP1700-1.8 250mA Low-Quiescent LDO', 1.8, 0.178, 'SOT-23', 'Microchip'],
  ['AP2112K-3.3', 'AP2112K-3.3 600mA LDO', 3.3, 0.25, 'SOT-23-5', 'Diodes Inc'],
  ['AP2112K-1.8', 'AP2112K-1.8 600mA LDO', 1.8, 0.25, 'SOT-23-5', 'Diodes Inc'],
  ['XC6206P332MR', 'XC6206P332 3.3V 200mA LDO', 3.3, 0.25, 'SOT-23', 'Torex'],
  ['HT7333-A', 'HT7333 3.3V Low-Power LDO', 3.3, 0.17, 'TO-92', 'Holtek'],
  ['LP2950ACZ-3.3', 'LP2950-3.3 Micropower LDO', 3.3, 0.38, 'TO-92', 'TI'],
  ['LP2985-33', 'LP2985-3.3 150mA LDO', 3.3, 0.28, 'SOT-23-5', 'TI'],
] as Array<[string, string, number, number, string, string]>) {
  add(mpn, name, 'ldo_reg', 'analog_ic', 'ana_ldo_3v3', `${vOut}V Vdo=${vDropout}V`, pkg, mfr, `${name}, regulates ${vOut}V with ${vDropout}V dropout.`, { vOut, vDropout }, ['regulator', 'ldo', `${vOut}v ldo`]);
}

for (const [mpn, name, vOut, eff, pkg, mfr] of [
  ['LM2575-5.0', 'LM2575 1A Step-Down Buck (5V)', 5, 0.77, 'TO-220-5', 'TI'],
  ['LM2575-12', 'LM2575 1A Step-Down Buck (12V)', 12, 0.88, 'TO-220-5', 'TI'],
  ['LM2575-3.3', 'LM2575 1A Step-Down Buck (3.3V)', 3.3, 0.75, 'TO-220-5', 'TI'],
  ['LM2596S-3.3', 'LM2596 3A Step-Down Buck (3.3V)', 3.3, 0.73, 'TO-263-5', 'TI'],
  ['LM2596S-12', 'LM2596 3A Step-Down Buck (12V)', 12, 0.88, 'TO-263-5', 'TI'],
  ['MP1584EN', 'MP1584 3A Mini Buck Module', 5, 0.92, 'SOIC-8E', 'MPS'],
  ['MP2307DN', 'MP2307 3A Mini-360 Buck', 3.3, 0.92, 'SOIC-8E', 'MPS'],
  ['MP2315', 'MP2315 3A Synchronous Buck', 3.3, 0.93, 'QFN-8', 'MPS'],
  ['XL4015', 'XL4015 5A Step-Down Buck', 5, 0.9, 'TO-263-5', 'XLSEMI'],
  ['AP63203', 'AP63203 2A Buck (3.3V)', 3.3, 0.91, 'TSOT-26', 'Diodes Inc'],
  ['AP63205', 'AP63205 2A Buck (5V)', 5, 0.92, 'TSOT-26', 'Diodes Inc'],
  ['TPS54331', 'TPS54331 3A Buck (5V)', 5, 0.9, 'SOIC-8', 'TI'],
  ['TPS62130', 'TPS62130 3A Synchronous Buck (1.8V)', 1.8, 0.93, 'QFN-16', 'TI'],
] as Array<[string, string, number, number, string, string]>) {
  add(mpn, name, 'buck_conv', 'analog_ic', 'ana_buck', `${vOut}V ${Math.round(eff * 100)}% Eff`, pkg, mfr, `${name}, ${Math.round(eff * 100)}% efficiency.`, { vOut, efficiency: eff }, ['buck', 'step-down converter']);
}
for (const [mpn, name, vOut, eff, pkg, mfr] of [
  ['XL6009', 'XL6009 4A Step-Up/Down Boost (12V)', 12, 0.88, 'TO-263-5', 'XLSEMI'],
  ['SX1308', 'SX1308 2A Mini Boost (12V)', 12, 0.9, 'SOT-23-6', 'Suxin'],
  ['LM2577-12', 'LM2577 3A Step-Up Boost (12V)', 12, 0.85, 'TO-220-5', 'TI'],
  ['TPS61090', 'TPS61090 Synchronous Boost (5V)', 5, 0.92, 'QFN-10', 'TI'],
  ['TPS61023', 'TPS61023 3.7A Boost (5V)', 5, 0.94, 'SOT-563', 'TI'],
  ['MCP1640B', 'MCP1640B Synchronous Boost (3.3V)', 3.3, 0.9, 'SOT-23-6', 'Microchip'],
  ['TPS61200', 'TPS61200 Boost for 1-cell Li/AA (3.3V)', 3.3, 0.93, 'QFN-10', 'TI'],
] as Array<[string, string, number, number, string, string]>) {
  add(mpn, name, 'boost_conv', 'analog_ic', 'ana_boost', `${vOut}V ${Math.round(eff * 100)}% Eff`, pkg, mfr, `${name}, ${Math.round(eff * 100)}% efficiency.`, { vOut, efficiency: eff }, ['boost', 'step-up converter']);
}
for (const [mpn, name, pkg, mfr] of [
  ['TC7660', 'TC7660 Charge-Pump Voltage Inverter', 'DIP-8', 'Microchip'],
  ['MAX660', 'MAX660 Charge-Pump Inverter', 'DIP-8', 'Analog Devices'],
  ['LM2662', 'LM2662 Switched-Cap Inverter', 'DIP-8', 'TI'],
  ['LTC1044', 'LTC1044 Switched-Cap Converter', 'DIP-8', 'Analog Devices'],
  ['MAX1044', 'MAX1044 Voltage Converter', 'DIP-8', 'Analog Devices'],
] as Array<[string, string, string, string]>) {
  add(mpn, name, 'charge_pump', 'analog_ic', 'ana_cpump', '-5V Inverter', pkg, mfr, `${name}, generates -Vin from a single rail.`, { vOut: -5 }, ['charge pump', 'voltage inverter']);
}
for (const [mpn, name, r, steps, pkg, mfr] of [
  ['MCP41010', 'MCP41010 10kΩ SPI Digital Pot', 10000, 256, 'DIP-8', 'Microchip'],
  ['MCP41050', 'MCP41050 50kΩ SPI Digital Pot', 50000, 256, 'DIP-8', 'Microchip'],
  ['MCP41100', 'MCP41100 100kΩ SPI Digital Pot', 100000, 256, 'DIP-8', 'Microchip'],
  ['MCP4131-103', 'MCP4131 10kΩ 7-bit SPI Digital Pot', 10000, 129, 'DIP-8', 'Microchip'],
  ['X9C102', 'X9C102 1kΩ Up/Down Digital Pot', 1000, 100, 'DIP-8', 'Renesas'],
  ['X9C103', 'X9C103 10kΩ Up/Down Digital Pot', 10000, 100, 'DIP-8', 'Renesas'],
  ['X9C503', 'X9C503 50kΩ Up/Down Digital Pot', 50000, 100, 'DIP-8', 'Renesas'],
] as Array<[string, string, number, number, string, string]>) {
  add(mpn, name, 'digipot', 'analog_ic', 'ana_digipot', `${r / 1000}kΩ ${steps} steps`, pkg, mfr, `${name}, ${steps}-step wiper.`, { resistance: r, wiper: 0.5, steps }, ['digital potentiometer', 'digipot']);
}
for (const [mpn, name, pkg] of [
  ['CD4046BE', 'CD4046 CMOS Micropower PLL', 'DIP-16'],
  ['74HC4046A', '74HC4046A High-Speed PLL', 'DIP-16'],
  ['CD74HC7046A', 'CD74HC7046A PLL with Lock Detector', 'DIP-16'],
] as Array<[string, string, string]>) {
  add(mpn, name, 'pll', 'analog_ic', 'ana_pll', 'PLL ×4', pkg, 'TI', `${name}, phase-locked-loop frequency multiplier.`, { inFreqHz: 100, multiplier: 4, vdd: 5 }, ['pll', 'phase locked loop']);
}
for (const [mpn, name, f] of [
  ['ASE-32.768KHZ', 'ASE 32.768 kHz Clock Oscillator', 32768],
  ['SG-8002-10K', '10 kHz Clock Oscillator Module', 10000],
  ['SG-8002-5K', '5 kHz Clock Oscillator Module', 5000],
] as Array<[string, string, number]>) {
  add(mpn, name, 'xtal_osc', 'analog_ic', 'ana_xtal', `${f >= 1000 ? f / 1000 + ' kHz' : f + ' Hz'}`, 'DIP-14 Can', 'Abracon', `${name}, square-wave output.`, { frequencyHz: f, vdd: 5 }, ['oscillator', 'clock oscillator', 'crystal']);
}

// ===================================================================================================
// ANALOG SENSORS & AMPLIFIERS  (new behavioral device models with real transfer functions)
// ===================================================================================================
add('LM35DZ', 'LM35 Celsius Temperature Sensor (10mV/°C)', 'comparator', 'interface', 'if_sensor_analog', '10mV/°C 0-150°C', 'TO-92', 'TI', 'Linear +10.0 mV/°C analog temperature sensor, 4-30V supply.', { deviceId: 'lm35' }, ['lm35', 'temperature sensor', 'analog temperature']);
add('TMP36GZ', 'TMP36 Temperature Sensor (500mV + 10mV/°C)', 'comparator', 'interface', 'if_sensor_analog', '-40..125°C 2.7-5.5V', 'TO-92', 'Analog Devices', '10 mV/°C with 500 mV offset so negative temperatures read on a single supply.', { deviceId: 'tmp36' }, ['tmp36', 'tmp35', 'temperature sensor']);
add('TEMT6000', 'TEMT6000 Ambient Light Sensor Module', 'comparator', 'interface', 'if_sensor_analog', '≈5mV/lux', 'Module-3P', 'Vishay', 'Phototransistor light sensor into 10kΩ: 5mV per lux, saturating at the rail.', { deviceId: 'temt6000' }, ['temt6000', 'light sensor', 'lux sensor']);
add('GP2Y0A21YK0F', 'Sharp GP2Y0A21YK0F IR Distance Sensor', 'comparator', 'interface', 'if_sensor_analog', '10-80cm 2.3V→0.4V', 'JST-3P', 'Sharp', 'Analog IR triangulation ranger, 33mA at 5V.', { deviceId: 'gp2y0a21' }, ['gp2y0a21', 'sharp ir', 'ir distance', 'sharp distance']);
add('SOIL-MOISTURE-V1.2', 'Capacitive Soil Moisture Sensor v1.2', 'comparator', 'interface', 'if_sensor_analog', '0.85-0.36×Vcc', 'Module-3P', 'DFRobot', 'Capacitive soil probe: analog output falls as soil gets wetter.', { deviceId: 'soil_moisture' }, ['soil moisture', 'moisture sensor', 'capacitive soil']);
add('INA169', 'INA169 High-Side Current-Shunt Monitor', 'comparator', 'interface', 'if_sensor_elec', 'Iout=Vsense/1kΩ', 'SOT-23-5', 'TI', 'Current-output shunt monitor: add RL from OUT to GND, Vout = Vsense×RL/1kΩ.', { deviceId: 'ina169' }, ['ina169', 'current shunt monitor', 'ina168', 'high side current']);
add('ACS712ELCTR-20A-T', 'ACS712-20A Hall Current Sensor', 'comparator', 'interface', 'if_sensor_elec', '100mV/A ±20A', 'SOIC-8', 'Allegro', 'Hall current sensor, 100 mV/A on the 20A variant.', { deviceId: 'acs712', sensitivity: 0.1 }, ['acs712 20a', 'acs712-20a', 'current sensor 20a']);
add('ACS712ELCTR-30A-T', 'ACS712-30A Hall Current Sensor', 'comparator', 'interface', 'if_sensor_elec', '66mV/A ±30A', 'SOIC-8', 'Allegro', 'Hall current sensor, 66 mV/A on the 30A variant.', { deviceId: 'acs712', sensitivity: 0.066 }, ['acs712 30a', 'acs712-30a', 'current sensor 30a']);
add('LM386N-1', 'LM386N-1 Audio Power Amplifier (G=20)', 'comparator', 'analog_ic', 'ana_audio_amp', 'Gain 20 (26dB)', 'DIP-8', 'TI', 'Low-voltage audio amp, gain 20, output idles at Vs/2.', { deviceId: 'lm386', gain: 20 }, ['lm386', 'audio amplifier', 'speaker amp']);
add('LM386N-4', 'LM386N-4 Audio Amp (G=200 w/ capacitor)', 'comparator', 'analog_ic', 'ana_audio_amp', 'Gain 200 (46dB)', 'DIP-8', 'TI', 'LM386 with a capacitor across pins 1-8 for gain 200.', { deviceId: 'lm386', gain: 200 }, ['lm386 g200', 'lm386n-4']);

// ===================================================================================================
// PROTOCOL SENSORS & BUS DEVICES  (real I2C / SPI / 1-Wire targets: addresses, register files, CRCs, timing)
// ===================================================================================================
add('BMP280', 'BMP280 Barometric Pressure & Temperature', 'comparator', 'interface', 'if_i2c_sensor', 'I2C 0x76/0x77 300-1100hPa', 'LGA-8', 'Bosch', 'Bosch barometer with factory calibration trim, forced/normal modes and oversampling; firmware applies the datasheet compensation.', { deviceId: 'bmp280' }, ['bmp280', 'barometer', 'pressure sensor', 'bmp-280']);
add('BME280', 'BME280 Pressure, Humidity & Temperature', 'comparator', 'interface', 'if_i2c_sensor', 'I2C 0x76/0x77 T+RH+P', 'LGA-8', 'Bosch', 'Bosch environmental sensor: temperature, pressure and humidity on I2C with calibration registers.', { deviceId: 'bme280' }, ['bme280', 'environment sensor', 'humidity pressure', 'bme-280']);
add('BH1750FVI', 'BH1750 Ambient Light Sensor (I2C lux)', 'comparator', 'interface', 'if_i2c_sensor', 'I2C 0x23/0x5C 1-65535lx', 'WSOF-6', 'Rohm', 'Digital 16-bit ambient light sensor, continuous and one-shot H/H2/L resolution modes.', { deviceId: 'bh1750' }, ['bh1750', 'gy-302', 'lux sensor i2c', 'light sensor i2c']);
add('LM75A', 'LM75A Digital Temperature Sensor', 'comparator', 'interface', 'if_i2c_sensor', 'I2C 0x48-0x4F 0.5°C', 'SOIC-8', 'NXP', 'I2C temperature sensor with programmable over-temperature OS output.', { deviceId: 'lm75' }, ['lm75', 'tmp75', 'i2c thermometer', 'ds1621']);
add('INA219', 'INA219 I2C Current & Power Monitor', 'comparator', 'interface', 'if_i2c_sensor', 'I2C 0x40-0x4F 26V', 'SOT-23-8', 'TI', 'High-side shunt/bus monitor with calibration, current and power registers.', { deviceId: 'ina219' }, ['ina219', 'power monitor', 'current monitor i2c', 'ina220']);
add('DS3231SN', 'DS3231 Temperature-Compensated RTC', 'comparator', 'interface', 'if_i2c_system', 'I2C 0x68 ±2ppm', 'SOIC-16W', 'Maxim', 'Real-time clock that actually counts simulated time in BCD registers; OSF flag; temperature registers.', { deviceId: 'ds3231' }, ['ds3231', 'rtc', 'real time clock', 'ds1307']);
add('AT24C02C', 'AT24C02 2Kbit I2C EEPROM', 'comparator', 'interface', 'if_i2c_system', '256B I2C 0x50', 'DIP-8', 'Microchip', 'Serial EEPROM: page writes with wrap, 5 ms write cycle with ACK polling, write-protect pin.', { deviceId: 'at24c02' }, ['at24c02', '24c02', 'eeprom', '24lc02']);
add('AT24C32', 'AT24C32 32Kbit I2C EEPROM', 'comparator', 'interface', 'if_i2c_system', '4KiB I2C 0x50', 'SOIC-8', 'Microchip', 'Serial EEPROM with 16-bit addressing and 32-byte pages (as on DS3231 RTC modules).', { deviceId: 'at24c32' }, ['at24c32', '24c32', 'eeprom 4k', '24lc32']);
add('AT24C256C', 'AT24C256 256Kbit I2C EEPROM', 'comparator', 'interface', 'if_i2c_system', '32KiB I2C 0x50', 'DIP-8', 'Microchip', 'Serial EEPROM with 16-bit addressing and 64-byte pages.', { deviceId: 'at24c256' }, ['at24c256', '24c256', '24lc256', 'eeprom 32k']);
add('PCF8574', 'PCF8574 I2C 8-Bit I/O Expander', 'comparator', 'interface', 'if_i2c_system', 'I2C 0x20-0x27', 'DIP-16', 'NXP', 'Quasi-bidirectional I/O port with interrupt output.', { deviceId: 'pcf8574' }, ['pcf8574', 'pcf8574t', 'i2c io expander', 'port expander']);
add('PCF8574A', 'PCF8574A I2C 8-Bit I/O Expander', 'comparator', 'interface', 'if_i2c_system', 'I2C 0x38-0x3F', 'DIP-16', 'NXP', 'Address-range variant of the PCF8574 I/O expander.', { deviceId: 'pcf8574a' }, ['pcf8574a', 'i2c io expander a']);
add('MAX6675', 'MAX6675 K-Type Thermocouple Converter', 'comparator', 'interface', 'if_spi_sensor', 'SPI 0-1024°C 0.25°C', 'SO-8', 'Maxim', 'Cold-junction compensated K-type thermocouple digitizer with 16-bit SPI frame.', { deviceId: 'max6675' }, ['max6675', 'thermocouple spi', 'k type', 'k-type thermocouple']);
add('MAX31855', 'MAX31855 Thermocouple Converter', 'comparator', 'interface', 'if_spi_sensor', 'SPI 14-bit + faults', 'SO-8', 'Maxim', '32-bit SPI frame with thermocouple, cold-junction and short/open fault bits.', { deviceId: 'max31855' }, ['max31855', 'thermocouple converter', 'max31856']);
add('DS18B20', 'DS18B20 1-Wire Digital Thermometer', 'comparator', 'interface', 'if_onewire', '-55..125°C ±0.5°C', 'TO-92', 'Maxim', 'Unique-ROM 1-Wire thermometer with CRC-protected scratchpad and 9-12-bit conversion.', { deviceId: 'ds18b20' }, ['ds18b20', '1-wire', 'onewire', 'ds18s20', 'temperature probe']);

// Opto-isolators, bus transceivers, USB bridges, buffers, level shifters
for (const [mpn, name, ctr, vf, pkg, mfr] of [
  ['4N25', '4N25 Phototransistor Optocoupler', 50, 1.2, 'DIP-6', 'Vishay'],
  ['4N35', '4N35 Phototransistor Optocoupler', 100, 1.2, 'DIP-6', 'Vishay'],
  ['TLP521-1', 'TLP521-1 Photocoupler', 100, 1.15, 'DIP-4', 'Toshiba'],
  ['EL817', 'EL817 Photocoupler', 200, 1.2, 'DIP-4', 'Everlight'],
  ['LTV-817', 'LTV-817 Photocoupler', 200, 1.2, 'DIP-4', 'Lite-On'],
  ['H11A1', 'H11A1 Photocoupler', 50, 1.2, 'DIP-6', 'Fairchild'],
  ['CNY17-3', 'CNY17-3 Photocoupler', 160, 1.25, 'DIP-6', 'Vishay'],
  ['SFH617A-3', 'SFH617A-3 Photocoupler', 160, 1.25, 'DIP-4', 'Vishay'],
] as Array<[string, string, number, number, string, string]>) {
  add(mpn, name, 'optocoupler', 'interface', 'if_opto', `CTR=${ctr}%`, pkg, mfr, `${name}, current-transfer ratio ${ctr}%.`, { ctr, vf }, ['optocoupler', 'optoisolator', 'photocoupler']);
}
for (const [mpn, name, protocol, vdd, sub, pkg, mfr] of [
  ['SN75176B', 'SN75176B RS-485 Transceiver', 'rs485', 5, 'if_rs485', 'DIP-8', 'TI'],
  ['SP3485', 'SP3485 3.3V RS-485 Transceiver', 'rs485', 3.3, 'if_rs485', 'SOIC-8', 'MaxLinear'],
  ['MAX3485', 'MAX3485 3.3V RS-485 Transceiver', 'rs485', 3.3, 'if_rs485', 'DIP-8', 'Analog Devices'],
  ['TJA1050', 'TJA1050 High-Speed CAN Transceiver', 'can', 5, 'if_can', 'SOIC-8', 'NXP'],
  ['MCP2562', 'MCP2562 High-Speed CAN Transceiver', 'can', 5, 'if_can', 'DIP-8', 'Microchip'],
  ['SN65HVD230', 'SN65HVD230 3.3V CAN Transceiver', 'can', 3.3, 'if_can', 'SOIC-8', 'TI'],
  ['MAX3232', 'MAX3232 3.3V RS-232 Transceiver', 'rs232', 3.3, 'if_rs232', 'DIP-16', 'Analog Devices'],
  ['ST232', 'ST232 5V RS-232 Transceiver', 'rs232', 5, 'if_rs232', 'DIP-16', 'ST'],
] as Array<[string, string, string, number, string, string, string]>) {
  add(mpn, name, 'transceiver_bus', 'interface', sub, `${protocol.toUpperCase()} ${vdd}V`, pkg, mfr, `${name}.`, { protocol, vdd }, [protocol, 'transceiver']);
}
for (const [mpn, name, vdd, pkg, mfr] of [
  ['CH340G', 'CH340G USB-to-UART Bridge', 5, 'SOIC-16', 'WCH'],
  ['CP2102', 'CP2102 USB-to-UART Bridge', 3.3, 'QFN-28', 'Silicon Labs'],
  ['PL2303HX', 'PL2303HX USB-to-UART Bridge', 5, 'SSOP-28', 'Prolific'],
  ['FT231XS', 'FT231XS USB-to-UART Bridge', 3.3, 'SSOP-20', 'FTDI'],
] as Array<[string, string, number, string, string]>) {
  add(mpn, name, 'usb_uart', 'interface', 'if_usb', 'USB 2.0 FS', pkg, mfr, `${name}.`, { vdd }, ['usb serial', 'usb uart', 'usb ttl']);
}
for (const [mpn, name, pkg] of [
  ['SN74HC126N', '74HC126 Quad Tri-State Buffer', 'DIP-14'],
  ['SN74HC241N', '74HC241 Octal Tri-State Buffer', 'DIP-20'],
  ['SN74HC541N', '74HC541 Octal Tri-State Buffer', 'DIP-20'],
  ['SN74LVC1G125', '74LVC1G125 Single Tri-State Buffer', 'SOT-23-5'],
] as Array<[string, string, string]>) {
  add(mpn, name, 'buffer_tristate', 'interface', 'if_tribuf', 'High-Z', pkg, 'TI', `${name}.`, { vdd: 5 }, ['tri-state buffer', 'buffer']);
}
for (const [mpn, name, pkg] of [
  ['TXB0104', 'TXB0104 4-Bit Level Translator', 'TSSOP-14'],
  ['TXS0108E', 'TXS0108E 8-Bit Level Translator', 'TSSOP-20'],
  ['SN74LVC245A', '74LVC245A Octal Bus Transceiver', 'TSSOP-20'],
] as Array<[string, string, string]>) {
  add(mpn, name, 'level_shifter', 'interface', 'if_lvl', 'Bidirectional', pkg, 'TI', `${name}.`, { direction: 'A2B' }, ['level shifter', 'level translator']);
}

// ===================================================================================================
// DIGITAL LOGIC  (one gate / flip-flop / section of each package is simulated)
// ===================================================================================================
type Logic = [string, string, ComponentType, string, number, string, string];
const LOGIC: Logic[] = [
  ['74HC02', '74HC02 Quad 2-Input NOR Gate', 'gate_nor', 'dig_nor', 5, 'DIP-14', 'TI'],
  ['74LS02', '74LS02 Quad 2-Input NOR Gate', 'gate_nor', 'dig_nor', 5, 'DIP-14', 'TI'],
  ['CD4001BE', 'CD4001 CMOS Quad 2-Input NOR', 'gate_nor', 'dig_nor', 5, 'DIP-14', 'TI'],
  ['74LS00', '74LS00 Quad 2-Input NAND Gate', 'gate_nand', 'dig_nand', 5, 'DIP-14', 'TI'],
  ['CD4011BE', 'CD4011 CMOS Quad 2-Input NAND', 'gate_nand', 'dig_nand', 5, 'DIP-14', 'TI'],
  ['CD4093BE', 'CD4093 CMOS Quad Schmitt NAND', 'gate_nand', 'dig_nand', 5, 'DIP-14', 'TI'],
  ['74HC132', '74HC132 Quad Schmitt-Trigger NAND', 'gate_nand', 'dig_nand', 5, 'DIP-14', 'TI'],
  ['74LVC1G00', '74LVC1G00 Single 3.3V NAND', 'gate_nand', 'dig_nand', 3.3, 'SOT-23-5', 'TI'],
  ['74LS08', '74LS08 Quad 2-Input AND Gate', 'gate_and', 'dig_and', 5, 'DIP-14', 'TI'],
  ['CD4081BE', 'CD4081 CMOS Quad 2-Input AND', 'gate_and', 'dig_and', 5, 'DIP-14', 'TI'],
  ['74LVC1G08', '74LVC1G08 Single 3.3V AND', 'gate_and', 'dig_and', 3.3, 'SOT-23-5', 'TI'],
  ['74LS32', '74LS32 Quad 2-Input OR Gate', 'gate_or', 'dig_or', 5, 'DIP-14', 'TI'],
  ['CD4071BE', 'CD4071 CMOS Quad 2-Input OR', 'gate_or', 'dig_or', 5, 'DIP-14', 'TI'],
  ['74LVC1G32', '74LVC1G32 Single 3.3V OR', 'gate_or', 'dig_or', 3.3, 'SOT-23-5', 'TI'],
  ['74LS86', '74LS86 Quad 2-Input XOR Gate', 'gate_xor', 'dig_xor', 5, 'DIP-14', 'TI'],
  ['CD4070BE', 'CD4070 CMOS Quad XOR', 'gate_xor', 'dig_xor', 5, 'DIP-14', 'TI'],
  ['74LVC1G86', '74LVC1G86 Single 3.3V XOR', 'gate_xor', 'dig_xor', 3.3, 'SOT-23-5', 'TI'],
  ['74LS04', '74LS04 Hex Inverter', 'gate_not', 'dig_not', 5, 'DIP-14', 'TI'],
  ['74HC14', '74HC14 Hex Schmitt-Trigger Inverter', 'gate_not', 'dig_not', 5, 'DIP-14', 'TI'],
  ['CD4069UBE', 'CD4069UB CMOS Hex Inverter', 'gate_not', 'dig_not', 5, 'DIP-14', 'TI'],
  ['CD40106BE', 'CD40106 CMOS Hex Schmitt Inverter', 'gate_not', 'dig_not', 5, 'DIP-14', 'TI'],
  ['74LVC1G04', '74LVC1G04 Single 3.3V Inverter', 'gate_not', 'dig_not', 3.3, 'SOT-23-5', 'TI'],
  ['74AHC1G14', '74AHC1G14 Single Schmitt Inverter', 'gate_not', 'dig_not', 3.3, 'SOT-23-5', 'TI'],
  ['74HC74', '74HC74 Dual D Flip-Flop', 'dff', 'dig_dff', 5, 'DIP-14', 'TI'],
  ['74LS74', '74LS74 Dual D Flip-Flop', 'dff', 'dig_dff', 5, 'DIP-14', 'TI'],
  ['CD4013BE', 'CD4013 CMOS Dual D Flip-Flop', 'dff', 'dig_dff', 5, 'DIP-14', 'TI'],
  ['74HC73', '74HC73 Dual JK Flip-Flop', 'jkff', 'dig_jkff', 5, 'DIP-14', 'TI'],
  ['74HC76', '74HC76 Dual JK Flip-Flop', 'jkff', 'dig_jkff', 5, 'DIP-16', 'TI'],
  ['74HC107', '74HC107 Dual JK Flip-Flop', 'jkff', 'dig_jkff', 5, 'DIP-14', 'TI'],
  ['74LS112', '74LS112 Dual JK Flip-Flop', 'jkff', 'dig_jkff', 5, 'DIP-16', 'TI'],
  ['CD4027BE', 'CD4027 CMOS Dual JK Flip-Flop', 'jkff', 'dig_jkff', 5, 'DIP-16', 'TI'],
  ['74HC161', '74HC161 4-Bit Synchronous Binary Counter', 'counter4', 'dig_counter', 5, 'DIP-16', 'TI'],
  ['74HC163', '74HC163 4-Bit Synchronous Counter', 'counter4', 'dig_counter', 5, 'DIP-16', 'TI'],
  ['74HC191', '74HC191 4-Bit Up/Down Counter', 'counter4', 'dig_counter', 5, 'DIP-16', 'TI'],
  ['74HC193', '74HC193 4-Bit Up/Down Counter', 'counter4', 'dig_counter', 5, 'DIP-16', 'TI'],
  ['74HC393', '74HC393 Dual 4-Bit Binary Counter', 'counter4', 'dig_counter', 5, 'DIP-14', 'TI'],
  ['74LS161', '74LS161 4-Bit Synchronous Counter', 'counter4', 'dig_counter', 5, 'DIP-16', 'TI'],
  ['CD4516BE', 'CD4516 CMOS 4-Bit Up/Down Counter', 'counter4', 'dig_counter', 5, 'DIP-16', 'TI'],
  ['74HC153', '74HC153 Dual 4-to-1 Multiplexer', 'mux4', 'dig_mux', 5, 'DIP-16', 'TI'],
  ['74LS153', '74LS153 Dual 4-to-1 Multiplexer', 'mux4', 'dig_mux', 5, 'DIP-16', 'TI'],
  ['CD4052BE', 'CD4052 CMOS Dual 4-Channel Mux', 'mux4', 'dig_mux', 5, 'DIP-16', 'TI'],
  ['74HC4052', '74HC4052 Dual 4-Channel Analog Mux', 'mux4', 'dig_mux', 5, 'DIP-16', 'TI'],
];
for (const [mpn, name, arch, sub, vdd, pkg, mfr] of LOGIC) {
  add(mpn, name, arch, 'digital', sub, `${vdd}V logic`, pkg, mfr, `${name} (one section of the package simulated).`, { vdd }, ['logic ic', 'digital logic']);
}

// ===================================================================================================
// PASSIVES, SENSORS (resistive), MAGNETICS & PROTECTION
// ===================================================================================================
const NTC: Array<[string, string, number, number, string]> = [
  ['NTC-100K-3950', '100kΩ NTC Thermistor B3950 (3D-Printer)', 100000, 3950, 'pas_ntc'],
  ['NCP18XH103', 'NCP18XH103 10kΩ NTC B3380', 10000, 3380, 'pas_ntc'],
  ['NTC-10K-3435', '10kΩ NTC Thermistor B3435', 10000, 3435, 'pas_ntc'],
  ['NTC-2K2-3977', '2.2kΩ NTC Thermistor B3977', 2200, 3977, 'pas_ntc'],
  ['NTC-50K-3950', '50kΩ NTC Thermistor B3950', 50000, 3950, 'pas_ntc'],
  ['NTC-5D-9', '5Ω NTC Inrush Limiter (5D-9)', 5, 2800, 'prot_inrush'],
  ['NTC-10D-11', '10Ω NTC Inrush Limiter (10D-11)', 10, 3000, 'prot_inrush'],
  ['NTC-2R5-15', '2.5Ω NTC Inrush Limiter (2R5-15)', 2.5, 2600, 'prot_inrush'],
];
for (const [mpn, name, r25, beta, sub] of NTC) {
  const prot = sub === 'prot_inrush';
  add(mpn, name, 'thermistor', prot ? 'protection' : 'passive', sub, `${r25 >= 1000 ? r25 / 1000 + 'kΩ' : r25 + 'Ω'} β=${beta}`, prot ? 'Disc' : 'Radial', 'Vishay', `${name}, Steinhart-Hart NTC.`, { thermType: 'ntc', thermMode: 'ntc', r25, beta, tempC: 25, temperatureC: 25 }, ['ntc', 'thermistor']);
}
add('KTY81-110', 'KTY81-110 Silicon PTC Temperature Sensor', 'thermistor', 'passive', 'pas_ptc_temp', '1kΩ @25°C PTC', 'SOD-70', 'NXP', 'Silicon-spreading-resistance PTC temperature sensor.', { thermType: 'ptc', thermMode: 'ptc', r25: 1000, beta: 3000, tempC: 25, temperatureC: 25 }, ['kty81', 'silicon ptc', 'thermistor']);
add('PTC-100', '100Ω PTC Thermistor', 'thermistor', 'passive', 'pas_ptc_temp', '100Ω @25°C PTC', 'Radial', 'Murata', 'Positive-temperature-coefficient thermistor.', { thermType: 'ptc', thermMode: 'ptc', r25: 100, beta: 3600, tempC: 25, temperatureC: 25 }, ['ptc', 'thermistor']);

for (const [mpn, name, rDark, gamma, lux] of [
  ['GL5516', 'GL5516 Photoresistor LDR (5mm)', 2000000, 0.6, 250],
  ['GL5528', 'GL5528 Photoresistor LDR (5mm)', 1000000, 0.6, 250],
  ['GL5537', 'GL5537 Photoresistor LDR (5mm)', 2000000, 0.6, 250],
  ['GL12528', 'GL12528 Photoresistor LDR (12mm)', 1000000, 0.7, 250],
  ['VT90N2', 'VT90N2 Photoresistor LDR', 500000, 0.9, 250],
] as Array<[string, string, number, number, number]>) {
  add(mpn, name, 'ldr', 'passive', 'pas_ldr', 'Light-dependent resistor', 'Radial', 'Generic', `${name}, resistance falls with illuminance.`, { lux, rDark, gamma }, ['ldr', 'photoresistor', 'light dependent resistor']);
}

for (const [mpn, name, r, sub, pkg, mfr] of [
  ['3296W-103', '3296W 10kΩ Multi-Turn Trimmer', 10000, 'pas_pot_trim', 'Cermet-25T', 'Bourns'],
  ['3296W-502', '3296W 5kΩ Multi-Turn Trimmer', 5000, 'pas_pot_trim', 'Cermet-25T', 'Bourns'],
  ['3296W-104', '3296W 100kΩ Multi-Turn Trimmer', 100000, 'pas_pot_trim', 'Cermet-25T', 'Bourns'],
  ['3386P-103', '3386P 10kΩ Trimmer', 10000, 'pas_pot_trim', 'Trimmer-9mm', 'Bourns'],
  ['3362P-501', '3362P 500Ω Trimmer', 500, 'pas_pot_trim', 'Trimmer-6mm', 'Bourns'],
  ['RK09-B10K', 'RK09 10kΩ Panel Potentiometer', 10000, 'pas_pot_linear', '9mm-Shaft', 'Alps'],
  ['RS60-B10K', 'RS60 10kΩ Slide Potentiometer (60mm)', 10000, 'pas_pot_linear', 'Slide-60mm', 'Alps'],
  ['RV30-B100K', 'RV30 100kΩ Panel Potentiometer', 100000, 'pas_pot_linear', '16mm-Shaft', 'Alpha'],
  ['WW-RHEO-50R', '50Ω 3W Wirewound Rheostat', 50, 'pas_rheostat', 'Panel-3W', 'Ohmite'],
  ['WW-RHEO-1K', '1kΩ 3W Wirewound Rheostat', 1000, 'pas_rheostat', 'Panel-3W', 'Ohmite'],
] as Array<[string, string, number, string, string, string]>) {
  add(mpn, name, 'potentiometer', 'passive', sub, `${r >= 1000 ? r / 1000 + 'kΩ' : r + 'Ω'}`, pkg, mfr, `${name}, adjustable voltage divider.`, { resistance: r, wiper: 0.5 }, ['potentiometer', 'pot', 'trimmer']);
}

// Resistive sensors (the user sets the sensed value through the part's resistance property)
for (const [mpn, name, r, pkg, mfr, desc] of [
  ['FLEX-2.2', 'Flex Sensor 2.2" (25kΩ flat)', 25000, 'Flex-2.2in', 'Spectra Symbol', 'Bend sensor: ~25kΩ flat, rising as it bends.'],
  ['FLEX-4.5', 'Flex Sensor 4.5" (10kΩ flat)', 10000, 'Flex-4.5in', 'Spectra Symbol', 'Bend sensor: ~10kΩ flat, rising as it bends.'],
  ['FSR402', 'FSR 402 Force-Sensitive Resistor', 100000, 'FSR-18mm', 'Interlink', 'Resistance drops from >1MΩ to ~1kΩ as force increases.'],
  ['FSR406', 'FSR 406 Square Force Sensor', 100000, 'FSR-39mm', 'Interlink', 'Large-area force-sensitive resistor.'],
  ['YL-69', 'YL-69 Resistive Soil Moisture Probe', 20000, 'Probe', 'Generic', 'Two-prong soil probe: resistance falls as soil gets wetter.'],
  ['WATER-LEVEL-SENSOR', 'Water Level Sensor (Trace Array)', 50000, 'Module', 'Generic', 'Exposed-trace water depth sensor.'],
] as Array<[string, string, number, string, string, string]>) {
  add(mpn, name, 'resistor', 'interface', 'if_sensor_resistive', `${r >= 1000 ? r / 1000 + 'kΩ' : r + 'Ω'} typical`, pkg, mfr, desc, { resistance: r, maxPower: 0.1 }, ['flex sensor', 'force sensor', 'resistive sensor']);
}

// Fuses, polyfuses, breakers
for (const [mpn, name, amps, pkg] of [
  ['0218.500', 'T500mA 250V Slow-Blow Fuse', 0.5, '5x20mm'],
  ['0218001', 'T1A 250V Slow-Blow Fuse', 1, '5x20mm'],
  ['0218002', 'T2A 250V Slow-Blow Fuse', 2, '5x20mm'],
  ['0218003.', 'T3.15A 250V Slow-Blow Fuse', 3.15, '5x20mm'],
  ['0218005', 'T5A 250V Slow-Blow Fuse', 5, '5x20mm'],
  ['0218010', 'T10A 250V Slow-Blow Fuse', 10, '5x20mm'],
] as Array<[string, string, number, string]>) {
  add(`FUSE-${mpn}`, name, 'fuse', 'protection', 'prot_fuse_slow', `${amps}A time-delay`, pkg, 'Littelfuse', `${name}: tolerates inrush, opens on sustained overload (I²t ten times a fast-blow fuse).`, { ratingAmps: amps, i2tLimit: Math.max(0.05, amps * amps * 0.4), resistance: 0.05 }, ['slow blow fuse', 'time delay fuse', 'fuse']);
}
for (const [mpn, name, amps] of [
  ['ATO-5A', 'ATO Blade Fuse 5A (Automotive)', 5],
  ['ATO-10A', 'ATO Blade Fuse 10A (Automotive)', 10],
  ['ATO-15A', 'ATO Blade Fuse 15A (Automotive)', 15],
  ['ATO-20A', 'ATO Blade Fuse 20A (Automotive)', 20],
  ['ATO-30A', 'ATO Blade Fuse 30A (Automotive)', 30],
] as Array<[string, string, number]>) {
  add(mpn, name, 'fuse', 'protection', 'prot_fuse_fast', `${amps}A 32V`, 'ATO Blade', 'Littelfuse', `${name}.`, { ratingAmps: amps, i2tLimit: Math.max(0.05, amps * amps * 0.06), resistance: 0.01 }, ['blade fuse', 'automotive fuse', 'car fuse']);
}
for (const [mpn, name, hold, trip, r] of [
  ['MF-R010', 'MF-R010 0.1A Resettable Polyfuse', 0.1, 0.3, 4.5],
  ['MF-R050', 'MF-R050 0.5A Resettable Polyfuse', 0.5, 1.0, 0.65],
  ['MF-R110', 'MF-R110 1.1A Resettable Polyfuse', 1.1, 2.2, 0.2],
  ['MF-R250', 'MF-R250 2.5A Resettable Polyfuse', 2.5, 5.0, 0.08],
  ['MF-R500', 'MF-R500 5A Resettable Polyfuse', 5, 10, 0.03],
  ['MF-MSMF050', 'MF-MSMF050 0.5A SMD Polyfuse', 0.5, 1.0, 0.7],
  ['1812L150', '1812L150 1.5A SMD Polyfuse', 1.5, 3.0, 0.1],
] as Array<[string, string, number, number, number]>) {
  add(mpn, name, 'ptc_fuse', 'protection', 'prot_ptc', `Ihold ${hold}A Itrip ${trip}A`, 'Radial/SMD', 'Bourns', `${name}: holds ${hold}A, trips above ${trip}A, resets when cooled.`, { holdAmps: hold, tripAmps: trip, resistance: r }, ['polyfuse', 'pptc', 'resettable fuse']);
}
for (const [mpn, name, amps] of [
  ['MCB-C6', 'MCB 6A 1-Pole Breaker (C-Curve)', 6],
  ['MCB-C10', 'MCB 10A 1-Pole Breaker (C-Curve)', 10],
  ['MCB-C16', 'MCB 16A 1-Pole Breaker (C-Curve)', 16],
  ['MCB-C32', 'MCB 32A 1-Pole Breaker (C-Curve)', 32],
] as Array<[string, string, number]>) {
  add(mpn, name, 'breaker', 'protection', 'prot_breaker', `${amps}A trip`, 'DIN-Rail', 'Schneider', `${name}.`, { tripAmps: amps, tripped: false, resistance: 0.01 }, ['mcb', 'circuit breaker']);
}

// TVS diodes [mpn, name, breakdown V, bidirectional]
for (const [mpn, name, vb, bi, pkg] of [
  ['SMAJ5.0A', 'SMAJ5.0A 5V Unidirectional TVS', 6.4, false, 'SMA'],
  ['SMAJ12A', 'SMAJ12A 12V Unidirectional TVS', 13.3, false, 'SMA'],
  ['SMAJ24A', 'SMAJ24A 24V Unidirectional TVS', 26.7, false, 'SMA'],
  ['P6KE6.8A', 'P6KE6.8A 600W Unidirectional TVS', 6.8, false, 'DO-15'],
  ['P6KE18A', 'P6KE18A 600W Unidirectional TVS', 18, false, 'DO-15'],
  ['SMBJ5.0CA', 'SMBJ5.0CA 5V Bidirectional TVS', 6.4, true, 'SMB'],
  ['SMBJ15CA', 'SMBJ15CA 15V Bidirectional TVS', 16.7, true, 'SMB'],
  ['SMBJ24CA', 'SMBJ24CA 24V Bidirectional TVS', 26.7, true, 'SMB'],
  ['1.5KE24CA', '1.5KE24CA 1500W Bidirectional TVS', 26.7, true, 'DO-201'],
] as Array<[string, string, number, boolean, string]>) {
  add(mpn, name, 'tvs_diode', 'protection', bi ? 'prot_tvs_bi' : 'prot_tvs_uni', `Vbr ${vb}V`, pkg, 'Littelfuse', `${name}, clamps surges above ${vb}V.`, { vBreakdown: vb, bidirectional: bi }, ['tvs', 'surge suppressor', 'esd protection']);
}
// Varistors (vClamp ≈ V1mA varistor voltage)
for (const [mpn, name, v1ma, rating] of [
  ['S07K11', 'S07K11 11Vac Varistor', 18, '11Vac / 14Vdc'],
  ['S07K14', 'S07K14 14Vac Varistor', 22, '14Vac / 18Vdc'],
  ['S10K20', 'S10K20 20Vac Varistor', 33, '20Vac / 26Vdc'],
  ['S10K275', 'S10K275 275Vac Mains Varistor', 430, '275Vac / 350Vdc'],
  ['S14K250', 'S14K250 250Vac Mains Varistor', 390, '250Vac / 320Vdc'],
  ['S20K385', 'S20K385 385Vac Varistor', 620, '385Vac / 505Vdc'],
] as Array<[string, string, number, string]>) {
  add(mpn, name, 'varistor', 'protection', 'prot_mov', rating, 'Disc', 'EPCOS', `${name}, conducts above ${v1ma}V.`, { vClamp: v1ma, alpha: 25 }, ['mov', 'varistor', 'metal oxide varistor']);
}

// Inductors, ferrite beads, chokes
for (const [mpn, name, l, isat, dcr, sub, core, pkg] of [
  ['CDRH104R-100', 'CDRH104R 10µH Shielded Power Inductor', 10e-6, 4.2, 0.04, 'mag_power', 'choke', 'CDRH104R'],
  ['CDRH104R-470', 'CDRH104R 47µH Shielded Power Inductor', 47e-6, 2.0, 0.09, 'mag_power', 'choke', 'CDRH104R'],
  ['CDRH127-221', 'CDRH127 220µH Power Inductor', 220e-6, 1.1, 0.25, 'mag_power', 'choke', 'CDRH127'],
  ['SRR1260-100', 'SRR1260 10µH Power Inductor', 10e-6, 7.0, 0.02, 'mag_power', 'choke', 'SRR1260'],
  ['RFC-100U', '100µH RF Choke', 100e-6, 0.5, 0.8, 'mag_ferrite', 'ferrite', 'Axial'],
  ['RFC-1M', '1mH Axial RF Choke', 1e-3, 0.25, 4.0, 'mag_ferrite', 'ferrite', 'Axial'],
  ['BLM18AG601', 'BLM18AG601 Ferrite Bead (600Ω@100MHz)', 0.95e-6, 0.5, 0.3, 'mag_bead', 'ferrite', '0603'],
  ['BLM21PG221', 'BLM21PG221 Ferrite Bead (220Ω@100MHz)', 0.35e-6, 2.0, 0.05, 'mag_bead', 'ferrite', '0805'],
  ['BLM31PG601', 'BLM31PG601 Power Ferrite Bead (600Ω@100MHz)', 0.95e-6, 3.0, 0.04, 'mag_bead', 'ferrite', '1206'],
] as Array<[string, string, number, number, number, string, string, string]>) {
  add(mpn, name, 'inductor', 'magnetics', sub, `${l >= 1e-3 ? l * 1e3 + 'mH' : l * 1e6 + 'µH'} Isat ${isat}A`, pkg, 'Murata', `${name}, DCR ${dcr}Ω.`, { inductance: l, coreType: core, iSat: isat, dcr }, ['inductor', 'choke']);
}
for (const [mpn, name, lp, k] of [
  ['ACM2520-601', 'ACM2520 Common-Mode Choke', 0.0003, 0.99],
  ['B82793C0105N', 'B82793 1mH Common-Mode Choke', 0.001, 0.99],
  ['744232102', 'WE-CNSW 1mH Common-Mode Choke', 0.001, 0.98],
] as Array<[string, string, number, number]>) {
  add(mpn, name, 'coupled_inductor', 'magnetics', 'mag_cm', `${lp * 1e3}mH`, 'SMD/Thru', 'TDK', `${name}.`, { primaryInductance: lp, turnsRatio: 1, couplingK: k }, ['common mode choke', 'emi choke']);
}
// Transformers [mpn, name, primary L, Ns/Np, sub, archetype]
for (const [mpn, name, lp, n, sub, arch] of [
  ['EI30-230-12', 'EI-30 230V→12V 3VA Mains Transformer', 10, 0.052, 'mag_xfmr_down', 'transformer'],
  ['EI30-120-12', 'EI-30 120V→12V 3VA Mains Transformer', 5, 0.1, 'mag_xfmr_down', 'transformer'],
  ['EI42-230-24', 'EI-42 230V→24V 10VA Mains Transformer', 8, 0.104, 'mag_xfmr_down', 'transformer'],
  ['EI48-230-9', 'EI-48 230V→9V 6VA Mains Transformer', 9, 0.039, 'mag_xfmr_down', 'transformer'],
  ['AUDIO-600-600', '600Ω:600Ω Audio Isolation Transformer', 1, 1, 'mag_xfmr_down', 'transformer'],
  ['PULSE-1-1', '1:1 Gate-Drive Pulse Transformer', 0.0005, 1, 'mag_xfmr_down', 'transformer'],
  ['STEPUP-12-230', '12V→230V Inverter Transformer', 0.05, 19.2, 'mag_xfmr_up', 'transformer'],
  ['EI30-230-12-0-12', 'EI-30 230V→12-0-12 Center-Tap Transformer', 10, 0.104, 'mag_xfmr_ct', 'transformer_ct'],
  ['EI42-230-15-0-15', 'EI-42 230V→15-0-15 Center-Tap Transformer', 8, 0.13, 'mag_xfmr_ct', 'transformer_ct'],
] as Array<[string, string, number, number, string, ComponentType]>) {
  add(mpn, name, arch, 'magnetics', sub, `Ns/Np=${n}`, 'Chassis', 'Hammond', `${name}, magnetizing inductance ${lp}H, coupling 0.995.`, { primaryInductance: lp, turnsRatio: n, couplingK: 0.995 }, ['transformer', 'mains transformer']);
}

// Relays [mpn, name, coil Ω, pickup V]
for (const [mpn, name, rc, pu, pkg, mfr] of [
  ['SRD-05VDC-SL-C', 'SRD-05VDC 5V SPDT Power Relay', 70, 3.75, 'Blue-10A', 'Songle'],
  ['SRD-12VDC-SL-C', 'SRD-12VDC 12V SPDT Power Relay', 400, 9, 'Blue-10A', 'Songle'],
  ['SRD-24VDC-SL-C', 'SRD-24VDC 24V SPDT Power Relay', 1600, 18, 'Blue-10A', 'Songle'],
  ['G5LE-1-DC12', 'G5LE-1 12V SPDT Relay', 400, 9, 'G5LE', 'Omron'],
  ['HF46F-G-5-HS1', 'HF46F 5V SPDT Relay', 62.5, 3.75, 'HF46F', 'Hongfa'],
  ['G2R-1-E-DC24', 'G2R-1-E 24V SPDT Relay', 1600, 18, 'G2R', 'Omron'],
  ['9007-05-00', 'Coto 9007 5V Reed Relay', 500, 3.75, 'SIP-4', 'Coto'],
] as Array<[string, string, number, number, string, string]>) {
  add(mpn, name, 'relay', 'interface', 'if_relay', `Coil ${rc}Ω pick-up ${pu}V`, pkg, mfr, `${name}, coil ${rc}Ω, pulls in at ${pu}V.`, { coilResistance: rc, pickupVoltage: pu }, ['relay', 'spdt relay']);
}

// Switches & pushbuttons
for (const [mpn, name, arch, sub, pkg, extra] of [
  ['TACT-6X6', '6×6mm Tactile Pushbutton', 'pushbutton', 'if_push', 'THT-6mm', {}],
  ['TACT-12X12', '12×12mm Tactile Pushbutton', 'pushbutton', 'if_push', 'THT-12mm', {}],
  ['ARCADE-BTN-30', '30mm Arcade Pushbutton', 'pushbutton', 'if_push', 'Panel-30mm', {}],
  ['E-STOP-NC', 'Emergency-Stop Mushroom Button', 'switch_spst', 'if_push', 'Panel-22mm', { closed: true }],
  ['MTS-102', 'MTS-102 Mini Toggle Switch (SPST)', 'switch_spst', 'if_toggle', 'Toggle', { closed: false }],
  ['KCD1-101', 'KCD1 Rocker Switch (SPST)', 'switch_spst', 'if_toggle', 'Rocker', { closed: false }],
  ['SS12D00', 'SS12D00 Slide Switch (SPST)', 'switch_spst', 'if_toggle', 'Slide', { closed: false }],
  ['KW12-3', 'KW12-3 Micro Limit Switch', 'switch_spst', 'if_toggle', 'Micro', { closed: false }],
  ['REED-SWITCH', 'Reed Switch (Magnet Operated)', 'switch_spst', 'if_toggle', 'Glass-14mm', { closed: false }],
] as Array<[string, string, ComponentType, string, string, Record<string, PropValue>]>) {
  add(mpn, name, arch, 'interface', sub, arch === 'pushbutton' ? 'Momentary' : 'Latching', pkg, 'Generic', `${name}.`, extra, ['switch', 'button']);
}

// ===================================================================================================
// POWER SOURCES: batteries & solar
// ===================================================================================================
type Cell = [string, string, string, number, number, number, string, string];
// [mpn, name, chemistry, nominalV, rInternal Ω, capacity mAh, subcategory, package]
const CELLS: Cell[] = [
  ['CR2032', 'CR2032 3V Lithium Coin Cell (225mAh)', 'li_primary', 3.0, 15, 225, 'pwr_coin', '20mm Coin'],
  ['CR2025', 'CR2025 3V Lithium Coin Cell (160mAh)', 'li_primary', 3.0, 20, 160, 'pwr_coin', '20mm Coin'],
  ['CR1220', 'CR1220 3V Lithium Coin Cell (35mAh)', 'li_primary', 3.0, 40, 35, 'pwr_coin', '12mm Coin'],
  ['CR123A', 'CR123A 3V Lithium Cell (1500mAh)', 'li_primary', 3.0, 0.4, 1500, 'pwr_coin', 'CR123'],
  ['LR44', 'LR44 1.5V Alkaline Button Cell (150mAh)', 'alkaline', 1.5, 8, 150, 'pwr_alkaline', 'Button'],
  ['AAA-ALK', 'AAA 1.5V Alkaline Cell (1100mAh)', 'alkaline', 1.5, 0.25, 1100, 'pwr_alkaline', 'AAA'],
  ['AA-ALK', 'AA 1.5V Alkaline Cell (2500mAh)', 'alkaline', 1.5, 0.15, 2500, 'pwr_alkaline', 'AA'],
  ['C-ALK', 'C 1.5V Alkaline Cell (8000mAh)', 'alkaline', 1.5, 0.1, 8000, 'pwr_alkaline', 'C'],
  ['D-ALK', 'D 1.5V Alkaline Cell (12000mAh)', 'alkaline', 1.5, 0.08, 12000, 'pwr_alkaline', 'D'],
  ['PP3-9V-ALK', '9V PP3 Alkaline Battery (550mAh)', 'alkaline', 9.0, 1.5, 550, 'pwr_alkaline', 'PP3'],
  ['AAA-NIMH', 'AAA 1.2V NiMH Cell (800mAh)', 'nimh', 1.2, 0.08, 800, 'pwr_nimh', 'AAA'],
  ['AA-NIMH', 'AA 1.2V NiMH Cell (2000mAh)', 'nimh', 1.2, 0.05, 2000, 'pwr_nimh', 'AA'],
  ['ENELOOP-AA', 'Eneloop AA NiMH Cell (1900mAh)', 'nimh', 1.2, 0.03, 1900, 'pwr_nimh', 'AA'],
  ['PP3-8V4-NIMH', '8.4V NiMH 7-Cell Pack (200mAh)', 'nimh', 8.4, 0.5, 200, 'pwr_nimh', 'PP3'],
  ['LFP-18650', '18650 LiFePO4 Cell 3.2V (1500mAh)', 'lifepo4', 3.2, 0.03, 1500, 'pwr_lifepo4', '18650'],
  ['LFP-32650', '32650 LiFePO4 Cell 3.2V (5000mAh)', 'lifepo4', 3.2, 0.01, 5000, 'pwr_lifepo4', '32650'],
  ['LFP-12V-20AH', '12.8V 4S LiFePO4 Pack (20Ah)', 'lifepo4', 12.8, 0.05, 20000, 'pwr_lifepo4', 'Pack'],
  ['NCR18650B', 'Panasonic NCR18650B Li-Ion (3400mAh)', 'li_ion', 3.6, 0.045, 3400, 'pwr_liion', '18650'],
  ['INR18650-25R', 'Samsung 25R Li-Ion (2500mAh, 20A)', 'li_ion', 3.6, 0.025, 2500, 'pwr_liion', '18650'],
  ['INR21700-50E', 'Samsung 50E 21700 Li-Ion (5000mAh)', 'li_ion', 3.6, 0.015, 5000, 'pwr_liion', '21700'],
  ['ICR14500', '14500 Li-Ion Cell (800mAh)', 'li_ion', 3.7, 0.12, 800, 'pwr_liion', '14500'],
  ['LIPO-1S-500', 'LiPo 1S 3.7V 500mAh', 'lipo', 3.7, 0.15, 500, 'pwr_lipo', 'Pouch'],
  ['LIPO-1S-1000', 'LiPo 1S 3.7V 1000mAh', 'lipo', 3.7, 0.09, 1000, 'pwr_lipo', 'Pouch'],
  ['LIPO-2S-2200', 'LiPo 2S 7.4V 2200mAh', 'lipo', 7.4, 0.04, 2200, 'pwr_lipo', 'Pack'],
  ['LIPO-3S-2200', 'LiPo 3S 11.1V 2200mAh', 'lipo', 11.1, 0.03, 2200, 'pwr_lipo', 'Pack'],
  ['LIPO-4S-5000', 'LiPo 4S 14.8V 5000mAh', 'lipo', 14.8, 0.02, 5000, 'pwr_lipo', 'Pack'],
  ['SLA-6V-4AH5', '6V 4.5Ah Sealed Lead-Acid', 'lead_acid', 6.0, 0.03, 4500, 'pwr_lead_acid', 'SLA'],
  ['SLA-12V-1AH2', '12V 1.2Ah Sealed Lead-Acid', 'lead_acid', 12.0, 0.1, 1200, 'pwr_lead_acid', 'SLA'],
  ['SLA-12V-7AH', '12V 7Ah Sealed Lead-Acid', 'lead_acid', 12.0, 0.02, 7000, 'pwr_lead_acid', 'SLA'],
  ['CAR-12V-60AH', '12V 60Ah Automotive Battery', 'lead_acid', 12.6, 0.005, 60000, 'pwr_lead_acid', 'Group-24'],
];
for (const [mpn, name, chem, vNom, rInt, cap, sub, pkg] of CELLS) {
  add(mpn, name, 'battery', 'power', sub, `${vNom}V ${cap >= 1000 ? cap / 1000 + 'Ah' : cap + 'mAh'}`, pkg, 'Generic', `${name}: ${chem.replace('_', ' ')} chemistry, ${rInt}Ω internal resistance, realistic discharge curve.`, { chemistry: chem, voltage: vNom, nominalV: vNom, rInternal: rInt, capacityMah: cap, socPct: 100 }, ['battery', 'cell', chem]);
}
for (const [mpn, name, voc, isc, pkg] of [
  ['PV-0V5-100MA', 'Mono Solar Cell 0.5V 100mA (52×52mm)', 0.6, 0.1, 'Cell'],
  ['PV-2V-40MA', 'Mini Solar Panel 2V 40mA', 2.4, 0.04, 'Panel-45mm'],
  ['PV-5V-200MA', 'Solar Panel 5V 200mA (1W)', 6.0, 0.2, 'Panel-110mm'],
  ['PV-6V-330MA', 'Solar Panel 6V 330mA (2W)', 7.2, 0.33, 'Panel-136mm'],
  ['PV-12V-5W', 'Solar Panel 12V 5W (18V Vmp)', 21.6, 0.32, 'Panel-250mm'],
  ['PV-12V-20W', 'Solar Panel 12V 20W', 22.5, 1.2, 'Panel-430mm'],
  ['PV-12V-50W', 'Solar Panel 12V 50W', 22.0, 3.0, 'Panel-540mm'],
] as Array<[string, string, number, number, string]>) {
  add(mpn, name, 'solar_cell', 'power', 'pwr_solar', `Voc ${voc}V Isc ${isc}A`, pkg, 'Generic', `${name}, single-diode photovoltaic model.`, { irradiance: 1000, voc, isc }, ['solar panel', 'solar cell', 'pv']);
}

// ===================================================================================================
// MOTORS, STEPPERS, SERVOS, SOLENOIDS & AUDIO TRANSDUCERS
// ===================================================================================================
// [mpn, name, R (Ω), L (H), ke (V·s/rad), rated power W, sub, package]
for (const [mpn, name, r, l, ke, pw, sub, pkg] of [
  ['RF-130', 'RF-130 3V Hobby DC Motor (12000rpm)', 2.2, 0.0005, 0.0021, 3, 'mot_dc', '130-size'],
  ['RS-360SH', 'RS-360SH 7.2V DC Motor (13000rpm)', 0.9, 0.0004, 0.005, 40, 'mot_dc', '360-size'],
  ['RS-540', 'RS-540 12V DC Motor (19000rpm)', 0.3, 0.0003, 0.0055, 100, 'mot_dc', '540-size'],
  ['MOTOR-555', '555 12V DC Motor (8000rpm)', 1.2, 0.001, 0.0135, 60, 'mot_dc', '555-size'],
  ['MOTOR-775', '775 12V DC Motor (6000rpm)', 0.6, 0.001, 0.018, 150, 'mot_dc', '775-size'],
  ['VIB-COIN-3V', '3V Coin Vibration Motor (10000rpm)', 20, 0.0001, 0.0026, 0.5, 'mot_actuator', '10mm Coin'],
  ['N20-6V-100RPM', 'N20 6V Gear Motor (100rpm)', 11, 0.002, 0.5, 3, 'mot_gear', 'N20'],
  ['N20-12V-300RPM', 'N20 12V Gear Motor (300rpm)', 20, 0.002, 0.34, 5, 'mot_gear', 'N20'],
  ['TT-6V-200RPM', 'TT 6V Gear Motor (200rpm)', 6, 0.001, 0.26, 4, 'mot_gear', 'TT'],
  ['JGA25-370-12V', 'JGA25-370 12V Gear Motor (130rpm)', 7.5, 0.003, 0.8, 8, 'mot_gear', 'JGA25'],
] as Array<[string, string, number, number, number, number, string, string]>) {
  add(mpn, name, 'dc_motor', 'motor', sub, `R=${r}Ω ke=${ke}`, pkg, 'Generic', `${name}: armature ${r}Ω / ${l * 1000}mH, back-EMF constant ${ke} V·s/rad.`, { resistance: r, inductance: l, ke, inertia: 0.00002, maxPower: pw }, ['dc motor', 'motor', 'gear motor']);
}
for (const [mpn, name, r, l, angle, rating, pkg] of [
  ['17HS3401', '17HS3401 NEMA-17 Stepper (1.3A)', 2.8, 0.005, 1.8, '1.3A 1.8°', 'NEMA-17'],
  ['17HS8401', '17HS8401 NEMA-17 Stepper (1.8A)', 1.4, 0.0024, 1.8, '1.8A 1.8°', 'NEMA-17'],
  ['17HS19-2004S1', '17HS19-2004S1 NEMA-17 Stepper (2A)', 1.4, 0.003, 1.8, '2.0A 1.8°', 'NEMA-17'],
  ['23HS22-2804S', '23HS22-2804S NEMA-23 Stepper (2.8A)', 0.9, 0.0038, 1.8, '2.8A 1.8°', 'NEMA-23'],
  ['23HS45-4204S', '23HS45-4204S NEMA-23 Stepper (4.2A)', 0.45, 0.0018, 1.8, '4.2A 1.8°', 'NEMA-23'],
  ['28BYJ-48', '28BYJ-48 5V Geared Stepper (bipolar use)', 62, 0.02, 0.088, '5V 64:1 gear', '28BYJ'],
  ['JK42HS34-0404', 'JK42HS34 NEMA-17 Stepper (0.4A)', 30, 0.035, 1.8, '0.4A 1.8°', 'NEMA-17'],
] as Array<[string, string, number, number, number, string, string]>) {
  add(mpn, name, 'stepper_motor', 'motor', 'mot_stepper', rating, pkg, 'StepperOnline', `${name}: coil ${r}Ω / ${l * 1000}mH.`, { coilResistance: r, coilInductance: l, stepAngle: angle }, ['stepper', 'stepper motor', 'nema']);
}
for (const [mpn, name, rating, pkg] of [
  ['MG90S', 'MG90S Metal-Gear Micro Servo', '4.8-6V 2.2kg·cm', 'Micro-3P'],
  ['MG946R', 'MG946R Metal-Gear Servo', '4.8-6V 13kg·cm', 'Std-3P'],
  ['MG995', 'MG995 Metal-Gear Servo', '4.8-7.2V 10kg·cm', 'Std-3P'],
  ['MG996R', 'MG996R High-Torque Servo', '4.8-7.2V 11kg·cm', 'Std-3P'],
  ['DS3218MG', 'DS3218MG 20kg Digital Servo', '5-6.8V 20kg·cm', 'Std-3P'],
  ['HS-311', 'HS-311 Standard Servo', '4.8-6V 3.7kg·cm', 'Std-3P'],
  ['HS-422', 'HS-422 Standard Servo', '4.8-6V 4.1kg·cm', 'Std-3P'],
  ['S3003', 'Futaba S3003 Standard Servo', '4.8-6V 3.2kg·cm', 'Std-3P'],
] as Array<[string, string, string, string]>) {
  add(mpn, name, 'servo_motor', 'motor', 'mot_servo', rating, pkg, 'Generic', `${name}, closed-loop PWM position servo.`, { targetDuty: 0.5 }, ['servo', 'rc servo']);
}
for (const [mpn, name, l, dcr, iSat, sub, pkg] of [
  ['SOL-12V-PUSH', '12V Push-Pull Solenoid', 0.03, 8, 2.0, 'mag_solenoid', 'Open-frame'],
  ['SOL-24V-PUSH', '24V Push-Pull Solenoid', 0.08, 32, 1.0, 'mag_solenoid', 'Open-frame'],
  ['SOL-5V-MINI', '5V Mini Solenoid', 0.005, 5, 1.5, 'mag_solenoid', 'Mini'],
  ['SOL-LOCK-12V', '12V Door-Lock Solenoid', 0.05, 12, 1.2, 'mot_actuator', 'Lock'],
  ['EMAG-12V-25KG', '12V 25kg Electromagnet', 0.2, 12.5, 1.0, 'mot_actuator', 'Holding Magnet'],
  ['VALVE-12V', '12V Water Solenoid Valve', 0.1, 40, 0.5, 'mot_actuator', 'Valve-1/2in'],
] as Array<[string, string, number, number, number, string, string]>) {
  add(mpn, name, 'solenoid', 'magnetics', sub, `${dcr}Ω ${l * 1000}mH`, pkg, 'Generic', `${name}, coil ${dcr}Ω / ${l * 1000}mH, plunger moves with current.`, { inductance: l, dcr, coreType: 'ferrite', iSat }, ['solenoid', 'electromagnet', 'actuator']);
}
// Speakers & buzzers: voice-coil / magnetic-buzzer coils are R + L loads (solenoid model); piezo elements are capacitors
for (const [mpn, name, dcr, l, rating, style, pkg] of [
  ['SPK-8R-0W5', '8Ω 0.5W Mini Speaker (28mm)', 7.2, 0.0001, '8Ω 0.5W', 'speaker', '28mm'],
  ['SPK-8R-1W', '8Ω 1W Speaker (36mm)', 7.0, 0.00012, '8Ω 1W', 'speaker', '36mm'],
  ['SPK-8R-3W', '8Ω 3W Speaker (40mm)', 6.8, 0.00015, '8Ω 3W', 'speaker', '40mm'],
  ['SPK-4R-3W', '4Ω 3W Speaker (50mm)', 3.4, 0.0001, '4Ω 3W', 'speaker', '50mm'],
  ['SPK-4R-10W', '4Ω 10W Woofer (3in)', 3.2, 0.0004, '4Ω 10W', 'speaker', '76mm'],
  ['SPK-32R-EAR', '32Ω Earphone Driver', 30, 0.00005, '32Ω', 'speaker', '13mm'],
  ['TMB12A05', 'TMB12A05 Magnetic Buzzer 5V (passive)', 42, 0.0003, '5V 42Ω coil', 'buzzer', '12mm'],
  ['HCM1206X', 'HCM1206X Magnetic Transducer 3V', 16, 0.0002, '3V 16Ω coil', 'buzzer', '12mm'],
] as Array<[string, string, number, number, string, string, string]>) {
  add(mpn, name, 'solenoid', 'motor', 'mot_audio', rating, pkg, 'Generic', `${name}: voice-coil modelled as ${dcr}Ω in series with ${l * 1e3}mH.`, { inductance: l, dcr, coreType: 'air', iSat: 2, partStyle: style }, ['speaker', 'buzzer', 'transducer']);
}
for (const [mpn, name, c, pkg] of [
  ['PIEZO-27MM', 'Piezo Disc 27mm (20nF)', 20e-9, '27mm'],
  ['PS1240', 'PS1240 Piezo Buzzer Element (12nF)', 12e-9, '12mm'],
  ['PIEZO-35MM', 'Piezo Disc 35mm (30nF)', 30e-9, '35mm'],
] as Array<[string, string, number, string]>) {
  add(mpn, name, 'capacitor', 'motor', 'mot_audio', `${c * 1e9}nF piezo`, pkg, 'Murata', `${name}: a piezoelectric element is electrically a ${c * 1e9}nF capacitor.`, { capacitance: c, capType: 'ceramic', ratedVoltage: 30, polarized: false, partStyle: 'buzzer' }, ['piezo', 'piezo buzzer', 'piezo element']);
}

// Bench instrument: handheld True-RMS digital multimeter (see engine/models/dmm.ts)
add('DMM-TRMS', 'Digital Multimeter 4000-count True-RMS (DMM)', 'dmm', 'interface', 'if_dmm', 'V A Ω Hz F diode', 'Handheld', 'Generic', 'Handheld DMM: DC/AC volts (10 MΩ), DC/AC amps (shunt burden + fuse), ohms, continuity, diode, capacitance, frequency. Red lead in VΩ or A jack, black in COM.', { mode: 'dcv', range: 'auto' }, ['multimeter', 'dmm', 'voltmeter', 'ammeter', 'ohmmeter', 'fluke', 'uni-t', 'meter', 'continuity tester']);

registerWave3Parts(add, out);
registerPartsExtra(add, out);

export const EXTRA_NAMED_PARTS: NamedPartSeed[] = out;
