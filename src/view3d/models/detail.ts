/**
 * Which purpose-built model (beyond the archetype kinds in `helpers.ts`) a named part gets.
 * Pure data, so it can be unit tested without three.js.
 */

export type DetailId =
  // boards and bare microcontrollers
  | 'dip_chip'
  | 'mega'
  | 'leonardo'
  | 'pill'
  | 'fpga_board'
  // lights and displays
  | 'neopixel'
  | 'matrix'
  // modules that would otherwise be a bare PCB with one chip
  | 'header'
  | 'screw_term'
  | 'idc'
  | 'jst'
  | 'db9'
  | 'rj45'
  | 'usb'
  | 'audio'
  | 'sma'
  | 'relay_mod'
  | 'ssr'
  | 'stepper_driver'
  | 'motor_driver'
  | 'gps'
  | 'rfid'
  | 'radio'
  | 'encoder'
  | 'joystick'
  | 'gas'
  | 'distance'
  | 'ir_receiver'
  | 'soil'
  | 'rtc'
  | 'charger'
  | 'load'
  | 'transformer_sense'
  | 'current_sense'
  | 'seg4'
  | 'sensor_chip'
  | 'tds_probe'
  | 'turbidity'
  | 'flow'
  | 'uv'
  | 'tilt'
  | 'mic'
  | 'rain'
  | 'water_level'
  | 'coin_motor'
  | 'laser';

const RULES: Array<[RegExp, DetailId]> = [
  [/^water_tds$/, 'tds_probe'],
  [/^water_turbidity$/, 'turbidity'],
  [/^water_flow$/, 'flow'],
  [/^temt_guva_uv$/, 'uv'],
  [/^vibration_sw520$/, 'tilt'],
  [/^sound_/, 'mic'],
  [/^rain_/, 'rain'],
  [/^water_level$/, 'water_level'],
  [/^vibration_motor$/, 'coin_motor'],
  [/^laser_/, 'laser'],
  [/^(atmega(8a|16a|32a|328p)_dip|attiny(85|13a)|pic16f877a|at89c51)$/, 'dip_chip'],
  [/^(arduino_mega|atmega2560_tqfp)$/, 'mega'],
  [/^arduino_leonardo$/, 'leonardo'],
  [/^stm32f(103|411)$/, 'pill'],
  [/^fpga_/, 'fpga_board'],
  [/^ws2812/, 'neopixel'],
  [/^matrix_/, 'matrix'],
  [/^conn_(hdr|pin)/, 'header'],
  [/^conn_term/, 'screw_term'],
  [/^conn_idc/, 'idc'],
  [/^conn_jst/, 'jst'],
  [/^conn_db9/, 'db9'],
  [/^conn_rj45/, 'rj45'],
  [/^conn_(usbc|microusb)/, 'usb'],
  [/^conn_audio/, 'audio'],
  [/^conn_sma/, 'sma'],
  [/^relay_mod/, 'relay_mod'],
  [/^ssr_/, 'ssr'],
  [/^(a4988|drv8825)/, 'stepper_driver'],
  [/^(tb6612|drv8833|drv8313|bts7960)/, 'motor_driver'],
  [/^gps_/, 'gps'],
  [/^rf_rc522/, 'rfid'],
  [/^rf_/, 'radio'],
  [/^rotary_enc/, 'encoder'],
  [/^joy_/, 'joystick'],
  [/^mq\d/, 'gas'],
  [/^(vl53|gp2y)/, 'distance'],
  [/^tsop/, 'ir_receiver'],
  [/^soil/, 'soil'],
  [/^ds(3231|1307)/, 'rtc'],
  [/^l9110/, 'motor_driver'],
  [/^(adxl|aht|mlx|tcs|pca9685|sound_|flame_|rain_|water_|obstacle_|touch_|vibration_|reed_|sdcard_spi|laser_)/, 'sensor_chip'],
  [/^tm1637/, 'seg4'],
  [/^tp4056/, 'charger'],
  [/^(load_cell|mpx_|loop_tx|hx711)/, 'load'],
  [/^zmpt/, 'transformer_sense'],
  [/^(acs712|ina169)/, 'current_sense'],
  [/^(mpu|bmp|bme|bh1750|tmp102|mcp9808|sht31|ads1115|mcp4725|mcp3008|temt|hall)/, 'sensor_chip'],
];

export function detailFor(deviceId: unknown): DetailId | null {
  if (typeof deviceId !== 'string' || !deviceId) return null;
  const id = deviceId.toLowerCase();
  return RULES.find(([re]) => re.test(id))?.[1] ?? null;
}
