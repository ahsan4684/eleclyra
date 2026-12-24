import type { ProtocolDevice } from '../protocol/types.ts';
import { Adxl345Device, Aht20Device, Ds1307Device, Mlx90614Device, Pca9685Device, Tcs34725Device } from './i2c.ts';
import { ExtraLogicDevice, LOGIC_MODELS } from './logic.ts';
import { LoraDevice, Rf433RxDevice, Rf433TxDevice, Sim800Device } from './radios.ts';
import { Hc05Device, Nrf24Device, Rc522Device, SdCardDevice, Tm1637Device } from './modules.ts';

/** Spread into the protocol registry: every extra part with digital behaviour */
export const EXTRA_BUS_FACTORIES: Record<string, () => ProtocolDevice> = {
  tm1637: () => new Tm1637Device(),
  sdcard_spi: () => new SdCardDevice(),
  rf_hc05: () => new Hc05Device(),
  rf_rc522: () => new Rc522Device(),
  rf_nrf24: () => new Nrf24Device(),
  rf_lora: () => new LoraDevice(),
  rf_sim800: () => new Sim800Device(),
  rf_433tx: () => new Rf433TxDevice(),
  rf_433rx: () => new Rf433RxDevice(),
  adxl345: () => new Adxl345Device(),
  ds1307: () => new Ds1307Device(),
  aht20: () => new Aht20Device(),
  mlx90614: () => new Mlx90614Device(),
  pca9685: () => new Pca9685Device(),
  tcs34725: () => new Tcs34725Device(),
  ...Object.fromEntries(Object.entries(LOGIC_MODELS).map(([id, m]) => [id, () => new ExtraLogicDevice(m)])),
};
