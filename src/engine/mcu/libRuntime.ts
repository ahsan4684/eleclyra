/**
 * Wire, Servo and LiquidCrystal_I2C, in the compiler's own C subset. compiler.ts appends this to sketches that use
 * them. Wire bit-bangs the board's SDA/SCL pins (open drain: low = OUTPUT, released = INPUT_PULLUP), so the bytes
 * reach the simulated I2C parts through the circuit. Each clock phase outlasts one simulation step.
 */
export const libRuntime = (sda: number, scl: number): string => `
int __w_tx[33];
int __w_ntx;
int __w_addr;
int __w_rx[32];
int __w_nrx;
int __w_pos;
int __sv_pin[16];
int __lcd_addr[16];
int __lcd_cols[16];
int __lcd_bl[16];

int __serial_available() { return __rx_avail(); }
int __serial_peek() { return __rx_peek(); }
int __serial_read() {
  int c = __rx_peek();
  if (c >= 0) __rx_take();
  return c;
}
// next byte without taking it, or -1 after Arduino's default 1 s timeout
int __serial_wait() {
  unsigned long start = millis();
  while (__rx_avail() == 0) {
    if (millis() - start >= 1000) return -1;
  }
  return __rx_peek();
}
int __serial_parseInt() {
  int c = __serial_wait();
  while (c >= 0 && c != '-' && (c < '0' || c > '9')) {
    __rx_take();
    c = __serial_wait();
  }
  int sign = 1;
  int value = 0;
  if (c == '-') {
    sign = -1;
    __rx_take();
    c = __serial_wait();
  }
  while (c >= '0' && c <= '9') {
    value = value * 10 + (c - '0');
    __rx_take();
    c = __serial_wait();
  }
  return sign * value;
}
String __serial_readStringUntil(int end) {
  String s = "";
  while (1) {
    int c = __serial_wait();
    if (c < 0) break;
    __rx_take();
    if (c == end) break;
    char ch = c;
    s += ch;
  }
  return s;
}
String __serial_readString() { return __serial_readStringUntil(-1); }

void __i2c_wait() { delayMicroseconds(120); }
void __i2c_low(int p) { digitalWrite(p, 0); pinMode(p, 1); }
void __i2c_high(int p) { pinMode(p, 2); }
void __i2c_start() {
  __i2c_high(${sda}); __i2c_high(${scl}); __i2c_wait();
  __i2c_low(${sda}); __i2c_wait();
  __i2c_low(${scl}); __i2c_wait();
}
void __i2c_stop() {
  __i2c_low(${sda}); __i2c_wait();
  __i2c_high(${scl}); __i2c_wait();
  __i2c_high(${sda}); __i2c_wait();
}
int __i2c_bit(int b) {
  if (b) __i2c_high(${sda}); else __i2c_low(${sda});
  __i2c_high(${scl}); __i2c_wait();
  int v = digitalRead(${sda});
  __i2c_low(${scl}); __i2c_wait();
  return v;
}
int __i2c_send(int b) {
  for (int i = 7; i >= 0; i--) __i2c_bit((b >> i) & 1);
  return __i2c_bit(1) == 0;
}
int __i2c_recv(int ack) {
  int v = 0;
  for (int i = 0; i < 8; i++) v = (v << 1) | __i2c_bit(1);
  __i2c_bit(!ack);
  return v;
}
void __wire_begin() { __i2c_high(${sda}); __i2c_high(${scl}); __i2c_wait(); }
void __wire_beginTransmission(int a) { __w_addr = a; __w_ntx = 0; }
int __wire_write(int b) {
  if (__w_ntx >= 32) return 0;
  __w_tx[__w_ntx] = b & 255;
  __w_ntx++;
  return 1;
}
int __wire_write_str(char *s) {
  int n = 0;
  while (s[n] && __wire_write(s[n])) n++;
  return n;
}
int __wire_endTransmission(int stop) {
  int r = 0;
  __i2c_start();
  if (!__i2c_send(__w_addr << 1)) r = 2;
  for (int i = 0; r == 0 && i < __w_ntx; i++) if (!__i2c_send(__w_tx[i])) r = 3;
  if (stop || r) __i2c_stop();
  __w_ntx = 0;
  return r;
}
int __wire_requestFrom(int a, int n) {
  if (n > 32) n = 32;
  __w_pos = 0;
  __w_nrx = 0;
  __i2c_start();
  if (__i2c_send((a << 1) | 1)) {
    while (__w_nrx < n) {
      __w_rx[__w_nrx] = __i2c_recv(__w_nrx < n - 1);
      __w_nrx++;
    }
  }
  __i2c_stop();
  return __w_nrx;
}
int __wire_available() { return __w_nrx - __w_pos; }
int __wire_read() {
  if (__w_pos >= __w_nrx) return -1;
  int v = __w_rx[__w_pos];
  __w_pos++;
  return v;
}

void __servo_attach(int i, int pin) {
  __sv_pin[i] = pin + 1;
  pinMode(pin, 1);
  __servo_us(i, ((pin + 1) << 16) | 1472);
}
void __servo_write(int i, int v) {
  if (!__sv_pin[i]) return;
  if (v < 544) v = 544 + constrain(v, 0, 180) * 1856 / 180;
  __servo_us(i, (__sv_pin[i] << 16) | min(v, 2400));
}

// PCF8574 backpack: P0 = RS, P2 = EN, P3 = backlight, P4..P7 = D4..D7
void __lcd_nibble(int bits) {
  __i2c_send(bits);
  __i2c_send(bits | 4);
  __i2c_send(bits);
}
void __lcd_begin(int i) {
  __i2c_start();
  __i2c_send(__lcd_addr[i] << 1);
}
void __lcd_byte(int i, int v, int rs) {
  int f = rs | __lcd_bl[i];
  __lcd_begin(i);
  __lcd_nibble((v & 240) | f);
  __lcd_nibble(((v << 4) & 240) | f);
  __i2c_stop();
}
void __lcd_clear(int i) { __lcd_byte(i, 1, 0); delayMicroseconds(2000); }
void __lcd_init(int i, int addr, int cols) {
  __lcd_addr[i] = addr;
  __lcd_cols[i] = cols;
  __wire_begin();
  delay(50);
  for (int k = 0; k < 4; k++) {
    __lcd_begin(i);
    __lcd_nibble((k < 3 ? 48 : 32) | __lcd_bl[i]);
    __i2c_stop();
    delayMicroseconds(4500);
  }
  __lcd_byte(i, 40, 0);
  __lcd_byte(i, 12, 0);
  __lcd_byte(i, 6, 0);
  __lcd_clear(i);
}
void __lcd_backlight(int i, int addr) {
  __lcd_addr[i] = addr;
  __lcd_bl[i] = 8;
  __lcd_begin(i);
  __i2c_send(8);
  __i2c_stop();
}
void __lcd_setCursor(int i, int col, int row) {
  int a = col;
  if (row & 1) a += 64;
  if (row & 2) a += __lcd_cols[i];
  __lcd_byte(i, 128 | a, 0);
}
void __lcd_print(int i, char *s) {
  int n = 0;
  while (s[n]) {
    __lcd_byte(i, s[n], 1);
    n++;
  }
}
`;
