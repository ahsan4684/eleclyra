/**
 * More Arduino libraries in the compiler's C subset: DHT, Stepper, OneWire + DallasTemperature, EEPROM, SPI and
 * IRremote. A library is switched on by its #include, and only when the sketch declares no such name of its own, so
 * sketches that bring their own versions keep compiling. Runtime functions use libRuntime.ts (SPI reuses its wait).
 */
export interface ExtraMethod {
  fn: string;
  min: number;
  max: number;
  ret?: 'int' | 'uint' | 'float' | 'void';
  /** Values for the trailing arguments a sketch leaves out */
  defaults?: number[];
  /** Arguments are accepted and dropped */
  ignore?: boolean;
}

export interface ExtraLib {
  include: string;
  name: string;
  /** Constructor argument counts; absent for a ready-made object such as SPI */
  ctor?: number[];
  methods: Record<string, ExtraMethod>;
  macros?: Record<string, string>;
  /** Methods receive the object's number first, then this many of its constructor arguments */
  indexed?: number;
  runtime: (spi: [number, number, number]) => string;
}

const m = (fn: string, min = 0, max = min, ret: ExtraMethod['ret'] = 'void', more: Partial<ExtraMethod> = {}): ExtraMethod => ({ fn, min, max, ret, ...more });
const nothing = m('', 0, 8, 'void', { ignore: true });

const SSD1306_FONT = '0,0,0,0,0,0,0,95,0,0,0,7,0,7,0,20,127,20,127,20,36,42,127,42,18,35,19,8,100,98,54,73,86,32,80,0,8,7,3,0,0,28,34,65,0,0,65,34,28,0,42,28,127,28,42,8,8,62,8,8,0,128,112,48,0,8,8,8,8,8,0,0,96,96,0,32,16,8,4,2,62,81,73,69,62,0,66,127,64,0,114,73,73,73,70,33,65,73,77,51,24,20,18,127,16,39,69,69,69,57,60,74,73,73,49,65,33,17,9,7,54,73,73,73,54,70,73,73,41,30,0,0,20,0,0,0,64,52,0,0,0,8,20,34,65,20,20,20,20,20,0,65,34,20,8,2,1,89,9,6,62,65,93,89,78,124,18,17,18,124,127,73,73,73,54,62,65,65,65,34,127,65,65,65,62,127,73,73,73,65,127,9,9,9,1,62,65,65,81,115,127,8,8,8,127,0,65,127,65,0,32,64,65,63,1,127,8,20,34,65,127,64,64,64,64,127,2,28,2,127,127,4,8,16,127,62,65,65,65,62,127,9,9,9,6,62,65,81,33,94,127,9,25,41,70,38,73,73,73,50,3,1,127,1,3,63,64,64,64,63,31,32,64,32,31,63,64,56,64,63,99,20,8,20,99,3,4,120,4,3,97,89,73,77,67,0,127,65,65,65,2,4,8,16,32,0,65,65,65,127,4,2,1,2,4,64,64,64,64,64,0,3,7,8,0,32,84,84,120,64,127,40,68,68,56,56,68,68,68,40,56,68,68,40,127,56,84,84,84,24,0,8,126,9,2,24,164,164,156,120,127,8,4,4,120,0,68,125,64,0,32,64,64,61,0,127,16,40,68,0,0,65,127,64,0,124,4,120,4,120,124,8,4,4,120,56,68,68,68,56,252,24,36,36,24,24,36,36,24,252,124,8,4,4,8,72,84,84,84,36,4,4,63,68,36,60,64,64,32,124,28,32,64,32,28,60,64,48,64,60,68,40,16,40,68,76,144,144,144,124,68,100,84,76,68,0,8,54,65,0,0,0,119,0,0,0,65,54,8,0,2,1,2,4,2';

export const EXTRA_LIBS: ExtraLib[] = [
  {
    include: 'Adafruit_NeoPixel',
    name: 'Adafruit_NeoPixel',
    ctor: [2, 3],
    indexed: 2,
    macros: { NEO_GRB: '82', NEO_RGB: '6', NEO_RBG: '9', NEO_GBR: '161', NEO_BRG: '88', NEO_BGR: '164', NEO_GRBW: '210', NEO_RGBW: '198', NEO_KHZ800: '0', NEO_KHZ400: '256' },
    methods: {
      begin: m('__np_begin'),
      show: m('__np_show'),
      // (n, color) or (n, r, g, b); -1 marks the packed form
      setPixelColor: m('__np_set', 2, 4, 'void', { defaults: [-1, 0] }),
      getPixelColor: m('__np_get', 1, 1, 'uint'),
      fill: m('__np_fill', 0, 3, 'void', { defaults: [0, 0, 0] }),
      clear: m('__np_clear'),
      setBrightness: m('__np_bright', 1),
      getBrightness: m('__np_getbright', 0, 0, 'int'),
      numPixels: m('__np_length', 0, 0, 'int'),
      Color: m('__np_color', 3, 3, 'uint'),
      ColorHSV: m('__np_hsv', 1, 3, 'uint', { defaults: [255, 255] }),
      gamma32: m('__np_gamma32', 1, 1, 'uint'),
      gamma8: m('__np_gamma8', 1, 1, 'int'),
    },
    // Colours go to the simulated strip as data (no bit timing): 4 strips of up to 256 pixels
    runtime: () => `
unsigned __np_px[1024];
unsigned __np_out[1024];
int __np_dim[4];
int __np_max(int n) { return n > 256 ? 256 : n; }
void __np_begin(int s, int n, int pin) { pinMode(pin, 1); digitalWrite(pin, 0); }
void __np_bright(int s, int n, int pin, int b) { __np_dim[s & 3] = 255 - (b & 255); }
int __np_getbright(int s, int n, int pin) { return 255 - __np_dim[s & 3]; }
int __np_length(int s, int n, int pin) { return n; }
unsigned __np_color(int s, int n, int pin, int r, int g, int b) { return ((r & 255) << 16) | ((g & 255) << 8) | (b & 255); }
void __np_set(int s, int n, int pin, int i, int r, int g, int b) {
  unsigned c = r;
  if (g >= 0) c = ((r & 255) << 16) | ((g & 255) << 8) | (b & 255);
  if (i >= 0 && i < __np_max(n)) __np_px[(s & 3) * 256 + i] = c;
}
unsigned __np_get(int s, int n, int pin, int i) { return i >= 0 && i < __np_max(n) ? __np_px[(s & 3) * 256 + i] : 0; }
void __np_fill(int s, int n, int pin, unsigned c, int first, int count) {
  int end = count > 0 ? first + count : n;
  for (int i = first; i < end && i < __np_max(n); i++) __np_px[(s & 3) * 256 + i] = c;
}
void __np_clear(int s, int n, int pin) { for (int i = 0; i < __np_max(n); i++) __np_px[(s & 3) * 256 + i] = 0; }
void __np_show(int s, int n, int pin) {
  int base = (s & 3) * 256;
  int scale = 256 - __np_dim[s & 3];
  for (int i = 0; i < __np_max(n); i++) {
    unsigned c = __np_px[base + i];
    int r = (((c >> 16) & 255) * scale) >> 8;
    int g = (((c >> 8) & 255) * scale) >> 8;
    int b = ((c & 255) * scale) >> 8;
    __np_out[base + i] = (r << 16) | (g << 8) | b;
  }
  __np_latch(s & 3, ((pin + 1) << 16) | __np_max(n), __np_out, base);
}
unsigned __np_hsv(int s, int n, int pin, int hue, int sat, int val) {
  int h = ((hue & 65535) * 1530 + 32768) / 65536;
  int r = 0;
  int g = 0;
  int b = 0;
  if (h < 510) {
    if (h < 255) { r = 255; g = h; } else { r = 510 - h; g = 255; }
  } else if (h < 1020) {
    if (h < 765) { g = 255; b = h - 510; } else { g = 1020 - h; b = 255; }
  } else if (h < 1530) {
    if (h < 1275) { r = h - 1020; b = 255; } else { r = 255; b = 1530 - h; }
  } else r = 255;
  int v1 = 1 + (val & 255);
  int s1 = 1 + (sat & 255);
  int s2 = 255 - (sat & 255);
  r = ((((r * s1) >> 8) + s2) * v1) >> 8;
  g = ((((g * s1) >> 8) + s2) * v1) >> 8;
  b = ((((b * s1) >> 8) + s2) * v1) >> 8;
  return (r << 16) | (g << 8) | b;
}
int __np_gamma8(int s, int n, int pin, int x) { x &= 255; return (x * x + 127) / 255; }
unsigned __np_gamma32(int s, int n, int pin, unsigned c) {
  return (__np_gamma8(s, n, pin, c >> 16) << 16) | (__np_gamma8(s, n, pin, c >> 8) << 8) | __np_gamma8(s, n, pin, c);
}
`,
  },
  {
    include: 'Adafruit_SSD1306',
    name: 'Adafruit_SSD1306',
    ctor: [2, 3, 4, 6, 7],
    indexed: 0,
    macros: { SSD1306_SWITCHCAPVCC: '2', SSD1306_EXTERNALVCC: '1', SSD1306_WHITE: '1', SSD1306_BLACK: '0', SSD1306_INVERSE: '2', WHITE: '1', BLACK: '0', INVERSE: '2' },
    methods: {
      begin: m('__oled_begin', 0, 2, 'int', { defaults: [2, 60] }),
      display: m('__oled_display'),
      clearDisplay: m('__oled_clear'),
      drawPixel: m('__oled_pixel', 3),
      drawLine: m('__oled_line', 5),
      drawRect: m('__oled_rect', 5),
      fillRect: m('__oled_fill', 5),
      drawCircle: m('__oled_circle', 4),
      setCursor: m('__oled_cursor', 2),
      setTextSize: m('__oled_size', 1),
      setTextColor: m('__oled_color', 1, 2, 'void', { defaults: [-1] }),
      write: m('__oled_write', 1),
      print: m('__oled_print', 1),
      println: m('__oled_print', 0, 1),
    },
    // 128x64 over the real I2C pins; display() only sends the columns that changed, as the bus is slow here
    runtime: () => `
char __oled_font[475] = {${SSD1306_FONT}};
char __oled_buf[1024];
char __oled_sent[1024];
int __oled_addr;
int __oled_x;
int __oled_y;
int __oled_ts;
int __oled_fg;
int __oled_bg;
void __oled_cmds(int a, int b, int c) {
  __i2c_start();
  __i2c_send(__oled_addr << 1);
  __i2c_send(0);
  __i2c_send(a);
  if (b >= 0) __i2c_send(b);
  if (c >= 0) __i2c_send(c);
  __i2c_stop();
}
int __oled_begin(int s, int vcc, int addr) {
  __wire_begin();
  __oled_addr = addr;
  __oled_ts = 1;
  __oled_fg = 1;
  __oled_bg = -1;
  __oled_cmds(32, 0, -1);
  __oled_cmds(141, 20, -1);
  __oled_cmds(175, -1, -1);
  return 1;
}
void __oled_clear(int s) {
  for (int i = 0; i < 1024; i++) __oled_buf[i] = 0;
  __oled_x = 0;
  __oled_y = 0;
}
void __oled_display(int s) {
  for (int p = 0; p < 8; p++) {
    int a = -1;
    int b = -1;
    for (int x = 0; x < 128; x++) if (__oled_buf[p * 128 + x] != __oled_sent[p * 128 + x]) {
      if (a < 0) a = x;
      b = x;
    }
    if (a < 0) continue;
    __oled_cmds(33, a, b);
    __oled_cmds(34, p, p);
    __i2c_start();
    __i2c_send(__oled_addr << 1);
    __i2c_send(64);
    for (int x = a; x <= b; x++) {
      __i2c_send(__oled_buf[p * 128 + x] & 255);
      __oled_sent[p * 128 + x] = __oled_buf[p * 128 + x];
    }
    __i2c_stop();
  }
}
void __oled_pixel(int s, int x, int y, int c) {
  if (x < 0 || x > 127 || y < 0 || y > 63) return;
  int i = x + (y / 8) * 128;
  int bit = 1 << (y & 7);
  int v = __oled_buf[i] & 255;
  if (c == 2) v ^= bit; else if (c) v |= bit; else v &= 255 - bit;
  __oled_buf[i] = v;
}
void __oled_line(int s, int x, int y, int x1, int y1, int c) {
  int dx = x1 > x ? x1 - x : x - x1;
  int dy = y1 > y ? y - y1 : y1 - y;
  int sx = x < x1 ? 1 : -1;
  int sy = y < y1 ? 1 : -1;
  int err = dx + dy;
  while (1) {
    __oled_pixel(s, x, y, c);
    if (x == x1 && y == y1) break;
    int e = 2 * err;
    if (e >= dy) { err += dy; x += sx; }
    if (e <= dx) { err += dx; y += sy; }
  }
}
void __oled_fill(int s, int x, int y, int w, int h, int c) {
  for (int i = 0; i < w; i++) for (int j = 0; j < h; j++) __oled_pixel(s, x + i, y + j, c);
}
void __oled_rect(int s, int x, int y, int w, int h, int c) {
  __oled_fill(s, x, y, w, 1, c);
  __oled_fill(s, x, y + h - 1, w, 1, c);
  __oled_fill(s, x, y + 1, 1, h - 2, c);
  __oled_fill(s, x + w - 1, y + 1, 1, h - 2, c);
}
void __oled_circle(int s, int cx, int cy, int r, int c) {
  int x = r;
  int y = 0;
  int err = 1 - r;
  while (x >= y) {
    __oled_pixel(s, cx + x, cy + y, c); __oled_pixel(s, cx - x, cy + y, c);
    __oled_pixel(s, cx + x, cy - y, c); __oled_pixel(s, cx - x, cy - y, c);
    __oled_pixel(s, cx + y, cy + x, c); __oled_pixel(s, cx - y, cy + x, c);
    __oled_pixel(s, cx + y, cy - x, c); __oled_pixel(s, cx - y, cy - x, c);
    y++;
    if (err < 0) err += 2 * y + 1;
    else { x--; err += 2 * (y - x) + 1; }
  }
}
void __oled_cursor(int s, int x, int y) { __oled_x = x; __oled_y = y; }
void __oled_size(int s, int n) { __oled_ts = n > 0 ? n : 1; }
void __oled_color(int s, int fg, int bg) { __oled_fg = fg; __oled_bg = bg; }
void __oled_write(int s, int ch) {
  int z = __oled_ts;
  if (ch == 13) return;
  if (ch == 10) { __oled_x = 0; __oled_y += 8 * z; return; }
  if (__oled_x + 6 * z > 128) { __oled_x = 0; __oled_y += 8 * z; }
  int g = ch >= 32 && ch < 127 ? ch - 32 : 31;
  for (int i = 0; i < 6; i++) {
    int bits = i < 5 ? __oled_font[g * 5 + i] & 255 : 0;
    for (int j = 0; j < 8; j++) {
      int c = (bits >> j) & 1 ? __oled_fg : __oled_bg;
      if (c >= 0) __oled_fill(s, __oled_x + i * z, __oled_y + j * z, z, z, c);
    }
  }
  __oled_x += 6 * z;
}
void __oled_print(int s, char *text) {
  for (int i = 0; text[i]; i++) __oled_write(s, text[i] & 255);
}
`,
  },
  {
    include: 'DHT',
    name: 'DHT',
    ctor: [2],
    macros: { DHT11: '11', DHT22: '22', DHT21: '21', AM2302: '22' },
    methods: {
      begin: m('__dht_begin'),
      readTemperature: m('__dht_temperature', 0, 1, 'float', { defaults: [0] }),
      readHumidity: m('__dht_humidity', 0, 0, 'float'),
    },
    // the simulated sensor stretches its pulses 5x: a 0 is high for about 130 us, a 1 for about 350 us
    runtime: () => `
int __dht_data[5];
int __dht_pin = -1;
int __dht_ok;
unsigned long __dht_at;
int __dht_level(int pin, int level) {
  unsigned long start = micros();
  while (digitalRead(pin) == level) if (micros() - start > 20000) return 0;
  return micros() - start + 1;
}
int __dht_read(int pin) {
  if (pin == __dht_pin && millis() - __dht_at < 2000) return __dht_ok;
  __dht_pin = pin;
  __dht_ok = 0;
  pinMode(pin, 1);
  digitalWrite(pin, 0);
  delay(20);
  pinMode(pin, 2);
  __dht_at = millis();
  __dht_level(pin, 0);
  if (!__dht_level(pin, 1) || !__dht_level(pin, 0) || !__dht_level(pin, 1)) return 0;
  for (int i = 0; i < 40; i++) {
    if (!__dht_level(pin, 0)) return 0;
    int high = __dht_level(pin, 1);
    if (!high) return 0;
    __dht_data[i / 8] = ((__dht_data[i / 8] << 1) | (high > 240)) & 255;
  }
  __dht_ok = ((__dht_data[0] + __dht_data[1] + __dht_data[2] + __dht_data[3]) & 255) == __dht_data[4];
  return __dht_ok;
}
void __dht_begin(int pin, int type) { pinMode(pin, 2); __dht_pin = -1; }
float __dht_nan() { float z = 0; return z / z; }
float __dht_temperature(int pin, int type, int fahrenheit) {
  if (!__dht_read(pin)) return __dht_nan();
  float t = __dht_data[2];
  if (type == 11) {
    t += (__dht_data[3] & 15) * 0.1;
    if (__dht_data[3] & 128) t = -t;
  } else {
    t = (((__dht_data[2] & 127) << 8) | __dht_data[3]) * 0.1;
    if (__dht_data[2] & 128) t = -t;
  }
  if (fahrenheit) t = t * 1.8 + 32;
  return t;
}
float __dht_humidity(int pin, int type) {
  if (!__dht_read(pin)) return __dht_nan();
  if (type == 11) return __dht_data[0] + __dht_data[1] * 0.1;
  return ((__dht_data[0] << 8) | __dht_data[1]) * 0.1;
}
`,
  },
  {
    include: 'Stepper',
    name: 'Stepper',
    ctor: [3, 5],
    methods: { setSpeed: m('__st_speed', 1), step: m('__st_step', 1) },
    runtime: () => `
long __st_wait[16];
int __st_pos[16];
void __st_speed(int i, int steps, int a, int b, int c, int d, int rpm) {
  if (steps > 0 && rpm > 0) __st_wait[i] = 60000000 / steps / rpm;
}
void __st_step(int i, int steps, int a, int b, int c, int d, int n) {
  int dir = n < 0 ? -1 : 1;
  pinMode(a, 1);
  pinMode(b, 1);
  if (c >= 0) { pinMode(c, 1); pinMode(d, 1); }
  for (int k = n * dir; k > 0; k--) {
    __st_pos[i] = (__st_pos[i] + dir) & 3;
    int p = __st_pos[i];
    if (c >= 0) {
      digitalWrite(a, p == 0 || p == 3);
      digitalWrite(b, p == 1 || p == 2);
      digitalWrite(c, p < 2);
      digitalWrite(d, p > 1);
    } else {
      digitalWrite(a, p == 1 || p == 2);
      digitalWrite(b, p < 2);
    }
    long wait = __st_wait[i];
    delay(wait / 1000);
    delayMicroseconds(wait % 1000);
  }
}
`,
  },
  {
    include: 'OneWire',
    name: 'OneWire',
    ctor: [1],
    methods: { reset: m('__ow_reset', 0, 0, 'int'), write: m('__ow_write', 1, 2, 'void', { defaults: [0] }), read: m('__ow_read', 0, 0, 'int'), skip: m('__ow_skip') },
    // slot times are the real ones stretched 10x, as the simulated 1-Wire parts expect
    runtime: () => `
int __ow_reset(int p) {
  digitalWrite(p, 0); pinMode(p, 1); delayMicroseconds(4800);
  pinMode(p, 2); delayMicroseconds(800);
  int present = digitalRead(p) == 0;
  delayMicroseconds(4000);
  return present;
}
void __ow_bit(int p, int b) {
  digitalWrite(p, 0); pinMode(p, 1);
  delayMicroseconds(b ? 120 : 600);
  pinMode(p, 2);
  delayMicroseconds(b ? 600 : 150);
}
int __ow_rbit(int p) {
  digitalWrite(p, 0); pinMode(p, 1); delayMicroseconds(120);
  pinMode(p, 2); delayMicroseconds(150);
  int v = digitalRead(p);
  delayMicroseconds(500);
  return v;
}
void __ow_write(int p, int v, int power) { for (int i = 0; i < 8; i++) __ow_bit(p, (v >> i) & 1); }
int __ow_read(int p) {
  int v = 0;
  for (int i = 0; i < 8; i++) v |= __ow_rbit(p) << i;
  return v;
}
void __ow_skip(int p) { __ow_write(p, 204, 0); }
`,
  },
  {
    include: 'DallasTemperature',
    name: 'DallasTemperature',
    ctor: [1],
    macros: { DEVICE_DISCONNECTED_C: '(-127)', DEVICE_DISCONNECTED_F: '(-196)' },
    methods: {
      begin: m('__ds_begin'),
      requestTemperatures: m('__ds_request'),
      getTempCByIndex: m('__ds_c', 1, 1, 'float'),
      getTempFByIndex: m('__ds_f', 1, 1, 'float'),
      getDeviceCount: m('__ds_count', 0, 0, 'int'),
    },
    // one sensor per pin (SKIP ROM)
    runtime: () => `
void __ds_begin(int p) { pinMode(p, 2); }
int __ds_count(int p) { return __ow_reset(p); }
void __ds_request(int p) {
  if (!__ow_reset(p)) return;
  __ow_skip(p);
  __ow_write(p, 68, 0);
  delay(750);
}
float __ds_c(int p, int index) {
  if (index != 0 || !__ow_reset(p)) return -127.0;
  __ow_skip(p);
  __ow_write(p, 190, 0);
  int lo = __ow_read(p);
  int hi = __ow_read(p);
  int raw = (hi << 8) | lo;
  if (raw & 32768) raw -= 65536;
  return raw * 0.0625;
}
float __ds_f(int p, int index) {
  float c = __ds_c(p, index);
  if (c <= -127.0) return -196.0;
  return c * 1.8 + 32;
}
`,
  },
  {
    include: 'EEPROM',
    name: 'EEPROM',
    methods: {
      begin: nothing,
      commit: nothing,
      read: m('__ee_read', 1, 1, 'int'),
      write: m('__ee_write', 2),
      update: m('__ee_write', 2),
      length: m('__ee_length', 0, 0, 'int'),
      get: m('__ee_load', 2),
      put: m('__ee_save', 2),
    },
    // 1 KB kept in RAM (lost when the simulation restarts), stored inverted so a fresh cell reads 255
    runtime: () => `
char __ee_mem[1024];
int __ee_read(int a) { return 255 - (__ee_mem[a & 1023] & 255); }
void __ee_write(int a, int v) { __ee_mem[a & 1023] = 255 - (v & 255); }
int __ee_length() { return 1024; }
void __ee_save(int a, int v, int size) { for (int i = 0; i < size; i++) __ee_write(a + i, v >> (8 * i)); }
int __ee_load(int a, int size) {
  int v = 0;
  for (int i = 0; i < size; i++) v |= __ee_read(a + i) << (8 * i);
  return v;
}
`,
  },
  {
    include: 'SPI',
    name: 'SPI',
    macros: { SPI_MODE0: '0', SPI_MODE1: '1', SPI_MODE2: '2', SPI_MODE3: '3' },
    methods: {
      begin: m('__spi_begin'),
      end: nothing,
      transfer: m('__spi_transfer', 1, 1, 'int'),
      beginTransaction: nothing,
      endTransaction: nothing,
      setClockDivider: nothing,
      setBitOrder: m('__spi_order', 1),
      setDataMode: m('__spi_mode', 1),
    },
    runtime: ([mosi, miso, sck]) => `
int __spi_lsb;
int __spi_cpol;
int __spi_cpha;
void __spi_order(int order) { __spi_lsb = order == 0; }
void __spi_mode(int mode) { __spi_cpol = mode >> 1; __spi_cpha = mode & 1; digitalWrite(${sck}, __spi_cpol); }
void __spi_begin() {
  digitalWrite(${sck}, __spi_cpol);
  pinMode(${sck}, 1);
  pinMode(${mosi}, 1);
  pinMode(${miso}, 0);
}
int __spi_transfer(int out) {
  int in = 0;
  for (int i = 0; i < 8; i++) {
    int b = __spi_lsb ? i : 7 - i;
    if (__spi_cpha) digitalWrite(${sck}, !__spi_cpol);
    digitalWrite(${mosi}, (out >> b) & 1);
    __i2c_wait();
    digitalWrite(${sck}, __spi_cpha ? __spi_cpol : !__spi_cpol);
    in |= digitalRead(${miso}) << b;
    __i2c_wait();
    if (!__spi_cpha) digitalWrite(${sck}, __spi_cpol);
  }
  return in;
}
`,
  },
  {
    include: 'IRremote',
    name: 'IrReceiver',
    macros: { ENABLE_LED_FEEDBACK: '1', DISABLE_LED_FEEDBACK: '0' },
    methods: {
      begin: m('__ir_begin', 1, 2, 'void', { defaults: [0] }),
      decode: m('__ir_decode', 0, 0, 'int'),
      resume: nothing,
      command: m('__ir_cmd', 0, 0, 'int'),
      address: m('__ir_addr', 0, 0, 'int'),
      raw: m('__ir_word', 0, 0, 'uint'),
    },
    // NEC only, read by polling: decode() has to be called while the frame starts
    runtime: () => `
int __ir_pin = -1;
unsigned __ir_data;
void __ir_begin(int pin, int feedback) { __ir_pin = pin; pinMode(pin, 0); }
int __ir_until(int level) {
  unsigned long start = micros();
  while (digitalRead(__ir_pin) != level) if (micros() - start > 15000) return 0;
  return 1;
}
int __ir_decode() {
  if (__ir_pin < 0 || digitalRead(__ir_pin)) return 0;
  unsigned long start = micros();
  if (!__ir_until(1) || micros() - start < 6000) return 0;
  if (!__ir_until(0)) return 0;
  unsigned long last = micros();
  unsigned data = 0;
  for (int i = 0; i < 32; i++) {
    if (!__ir_until(1) || !__ir_until(0)) return 0;
    unsigned long now = micros();
    if (now - last > 1687) data |= 1u << i;
    last = now;
  }
  __ir_until(1);
  __ir_data = data;
  return 1;
}
int __ir_cmd() { return (__ir_data >> 16) & 255; }
int __ir_addr() { return __ir_data & 255; }
unsigned __ir_word() { return __ir_data; }
`,
  },
];

/** The libraries `source` includes and does not replace with declarations of its own */
export function activeExtraLibs(source: string, typeWords: string): Map<string, ExtraLib> {
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');
  const found = new Map<string, ExtraLib>();
  for (const lib of EXTRA_LIBS) {
    // DallasTemperature.h pulls in nothing by itself: a sketch includes OneWire.h too
    if (!new RegExp(`#\\s*include\\s*[<"]${lib.include}\\.h[>"]`).test(code)) continue;
    const own = new RegExp(`\\b(?:class|struct|namespace)\\s+${lib.name}\\b|#\\s*define\\s+${lib.name}\\b|\\b${typeWords}[\\s*&]+${lib.name}\\b|}\\s*${lib.name}\\s*;`);
    if (!own.test(code)) found.set(lib.name, lib);
  }
  return found;
}
