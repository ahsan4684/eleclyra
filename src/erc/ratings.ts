/**
 * Supply ratings of named parts, in volts. `min`..`max` is the normal operating range, above `abs` the real part is
 * damaged. The limits are deliberately on the lenient side (breakout modules often carry their own regulator), and a
 * part that is not listed is simply not voltage checked.
 */
export interface SupplyRating {
  min: number;
  max: number;
  abs: number;
}

const r = (min: number, max: number, abs: number): SupplyRating => ({ min, max, abs });

const HC = r(2, 6, 7);
const CD4000 = r(3, 18, 20);
const SPI_FLASH = r(2.7, 3.6, 4.6);
const I2C_EEPROM = r(1.7, 5.5, 6.5);

/** deviceId -> pin id -> rating */
export const SUPPLY_RATINGS: Record<string, Record<string, SupplyRating>> = {
  esp32_wroom32: { vdd: r(3.0, 3.6, 3.9) },

  bmp280: { vcc: r(1.7, 3.6, 4.25) },
  bme280: { vcc: r(1.7, 3.6, 4.25) },
  ds3231: { vcc: r(2.3, 5.5, 6) },
  mpu6050: { vcc: r(2.3, 5.5, 6) },
  at24c01: { vcc: I2C_EEPROM },
  at24c02: { vcc: I2C_EEPROM },
  at24c32: { vcc: I2C_EEPROM },
  at24c64: { vcc: I2C_EEPROM },
  at24c128: { vcc: I2C_EEPROM },
  at24c256: { vcc: I2C_EEPROM },
  at24c512: { vcc: I2C_EEPROM },
  fm24c64: { vcc: r(2.7, 5.5, 6.5) },
  pcf8574: { vcc: r(2.5, 6, 7) },
  pcf8574a: { vcc: r(2.5, 6, 7) },
  pcf8591: { vcc: r(2.5, 6, 7) },
  mcp23017: { vcc: r(1.8, 5.5, 6.5) },
  bh1750: { vcc: r(2.4, 5.5, 6) },
  lm75: { vcc: r(2.7, 5.5, 6.5) },
  tmp102: { vcc: r(1.4, 3.6, 4) },
  mcp9808: { vcc: r(2.7, 5.5, 6) },
  sht31: { vcc: r(2.4, 5.5, 6) },
  ina219: { vs: r(3, 5.5, 6) },
  max6675: { vcc: r(3, 5.5, 6) },
  max31855: { vcc: r(3, 5.5, 6) },
  ds18b20: { vdd: r(3, 5.5, 6) },
  dht11: { vcc: r(3, 5.5, 6) },
  dht22: { vcc: r(3, 6, 6.5) },
  vl53l0x: { vcc: r(2.6, 5.5, 6) },
  ssd1306_oled: { vcc: r(3, 5.5, 6) },
  lcd_16x2_i2c: { vcc: r(3, 5.5, 6) },
  ads1115: { vdd: r(2, 5.5, 7) },
  mcp4725: { vdd: r(2.7, 5.5, 6.5) },
  mcp4921: { vdd: r(2.7, 5.5, 6.5) },
  mcp3008: { vdd: r(2.7, 5.5, 7) },
  hx711: { vcc: r(2.6, 5.5, 6) },

  w25q16: { vcc: SPI_FLASH },
  w25q32: { vcc: SPI_FLASH },
  w25q64: { vcc: SPI_FLASH },
  w25q128: { vcc: SPI_FLASH },
  eep25lc010: { vcc: r(2.5, 5.5, 6.5) },
  eep25lc640: { vcc: r(2.5, 5.5, 6.5) },
  eep25lc256: { vcc: r(2.5, 5.5, 6.5) },
  sram23lc1024: { vcc: r(2.5, 5.5, 6.5) },
  fram25cl64: { vcc: r(2.7, 3.65, 5) },

  hc_sr04: { vcc: r(4.5, 5.5, 6) },
  ws2812b: { vdd: r(3.5, 5.3, 6) },
  acs712: { vcc: r(4.5, 5.5, 8) },
  lm35: { vcc: r(4, 30, 35) },
  tmp36: { vcc: r(2.7, 5.5, 7) },
  gp2y0a21: { vcc: r(4.5, 5.5, 7) },
  lm386: { vs: r(4, 18, 22) },
  ne556: { vcc: r(4.5, 16, 18) },

  l298n: { vs: r(4.8, 46, 50) },
  l293d: { vcc1: r(4.5, 7, 7), vcc2: r(4.5, 36, 36) },
  drv8825: { vmot: r(8, 45, 47) },
  a4988: { vmot: r(8, 35, 40) },
  tb6612: { vm: r(2.5, 13.5, 15), vcc: r(2.7, 5.5, 6) },
  drv8833: { vm: r(2, 10.8, 11.8) },

  rf_nrf24: { vcc: r(1.9, 3.6, 3.9) },
  rf_rc522: { vcc: r(2.5, 3.6, 4) },
  rf_lora: { vcc: r(1.8, 3.7, 3.9) },
  rf_sim800: { vcc: r(3.4, 4.4, 4.5) },

  ic_74hc595: { vcc: HC },
  ic_74hc165: { vcc: HC },
  ic_74hc244: { vcc: HC },
  ic_74hc245: { vcc: HC },
  ic_74hc00: { vcc: HC },
  ic_74hc02: { vcc: HC },
  ic_74hc04: { vcc: HC },
  ic_74hc08: { vcc: HC },
  ic_74hc14: { vcc: HC },
  ic_74hc32: { vcc: HC },
  ic_74hc86: { vcc: HC },
  ic_74hc74: { vcc: HC },
  ic_74hc85: { vcc: HC },
  ic_74hc125: { vcc: HC },
  ic_74hc151: { vcc: HC },
  ic_74hc161: { vcc: HC },
  ic_74hc163: { vcc: HC },
  ic_74hc164: { vcc: HC },
  ic_74hc193: { vcc: HC },
  ic_74hc283: { vcc: HC },
  ic_74hc393: { vcc: HC },
  ic_74hc573: { vcc: HC },
  ic_74hc574: { vcc: HC },
  ic_74ls47: { vcc: r(4.75, 5.25, 7) },
  ic_cd4001: { vcc: CD4000 },
  ic_cd4011: { vcc: CD4000 },
  ic_cd4013: { vcc: CD4000 },
  ic_cd4017: { vcc: CD4000 },
  ic_cd4040: { vcc: CD4000 },
  ic_cd4069: { vcc: CD4000 },
  ic_cd4094: { vcc: CD4000 },
  ic_cd4511: { vcc: CD4000 },
};

/** Ratings of generic (non-device) part types */
export const TYPE_SUPPLY_RATINGS: Record<string, Record<string, SupplyRating>> = {
  timer_555: { vcc: r(4.5, 16, 18) },
};
