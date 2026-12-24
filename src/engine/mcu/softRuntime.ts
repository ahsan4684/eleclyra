/**
 * Soft-float (IEEE 754 single, round to nearest even) and String support, written in the compiler's own C subset.
 * compiler.ts appends it to sketches that use float or String. A float travels as its bit pattern in an unsigned.
 * A String is a 128-byte buffer; anything that does not fit stops the sketch with a message.
 */
export const SOFT_RUNTIME = `
void __halt(const char *why) {
  Serial.println();
  Serial.println(why);
  while (1) { }
}
void __s_long() { __halt("Error: String longer than 127 characters"); }
void __s_noreturn() { __halt("Error: a String function ended without return"); }
int __s_len(char *s) {
  int n = 0;
  while (s[n]) n++;
  return n;
}
void __s_copy(char *d, char *s) {
  int i = 0;
  while (s[i]) {
    if (i >= 127) __s_long();
    d[i] = s[i];
    i++;
  }
  d[i] = 0;
}
void __s_catc(char *d, int c) {
  int n = __s_len(d);
  if (c == 0) return;
  if (n >= 127) __s_long();
  d[n] = c;
  d[n + 1] = 0;
}
void __s_cat(char *d, char *s) {
  int n = __s_len(d);
  __s_copy_at(d, s, n);
}
void __s_copy_at(char *d, char *s, int n) {
  int i = 0;
  while (s[i]) {
    if (n + i >= 127) __s_long();
    d[n + i] = s[i];
    i++;
  }
  d[n + i] = 0;
}
void __s_catu(char *d, unsigned v) {
  char t[12];
  int n = 0;
  do {
    t[n] = 48 + v % 10;
    v = v / 10;
    n++;
  } while (v != 0);
  while (n > 0) {
    n--;
    __s_catc(d, t[n]);
  }
}
void __s_cati(char *d, int v) {
  unsigned u = v;
  if (v < 0) {
    __s_catc(d, 45);
    u = 0u - u;
  }
  __s_catu(d, u);
}
int __s_eq(char *a, char *b) {
  int i = 0;
  while (a[i] && a[i] == b[i]) i++;
  return a[i] == b[i];
}

int __f_isnan(unsigned x) { return (x & 0x7FFFFFFF) > 0x7F800000u; }
unsigned __f_pack(unsigned sign, int e, unsigned m) {
  if (m == 0) return sign;
  while (m >= 0x8000000u) {
    m = (m >> 1) | (m & 1);
    e++;
  }
  while (m < 0x4000000u) {
    m = m << 1;
    e--;
  }
  if (e <= 0) {
    int s = 1 - e;
    if (s > 30) m = 1;
    else m = (m >> s) | ((m & ((1u << s) - 1)) != 0);
    e = 1;
  }
  unsigned rest = m & 7;
  m = m >> 3;
  if (rest > 4 || (rest == 4 && (m & 1))) m++;
  e = e - 1;
  if (e >= 254) return sign | 0x7F800000u;
  unsigned r = e;
  return sign | ((r << 23) + m);
}
unsigned __f_add(unsigned a, unsigned b) {
  if (__f_isnan(a) || __f_isnan(b)) return 0x7FC00000u;
  if ((a & 0x7FFFFFFF) == 0x7F800000) {
    if ((b & 0x7FFFFFFF) == 0x7F800000 && a != b) return 0x7FC00000u;
    return a;
  }
  if ((b & 0x7FFFFFFF) == 0x7F800000) return b;
  if ((a & 0x7FFFFFFF) < (b & 0x7FFFFFFF)) {
    unsigned t = a;
    a = b;
    b = t;
  }
  int ea = (a >> 23) & 255;
  int eb = (b >> 23) & 255;
  unsigned ma = a & 0x7FFFFF;
  unsigned mb = b & 0x7FFFFF;
  if (ea) ma = ma | 0x800000;
  else ea = 1;
  if (eb) mb = mb | 0x800000;
  else eb = 1;
  ma = ma << 3;
  mb = mb << 3;
  int d = ea - eb;
  if (d > 30) mb = mb != 0;
  else if (d > 0) mb = (mb >> d) | ((mb & ((1u << d) - 1)) != 0);
  unsigned sa = a & 0x80000000u;
  unsigned sb = b & 0x80000000u;
  if (sa == sb) return __f_pack(sa, ea, ma + mb);
  if (ma == mb) return 0;
  return __f_pack(sa, ea, ma - mb);
}
unsigned __f_sub(unsigned a, unsigned b) { return __f_add(a, b ^ 0x80000000u); }
unsigned __f_mul(unsigned a, unsigned b) {
  if (__f_isnan(a) || __f_isnan(b)) return 0x7FC00000u;
  unsigned sign = (a ^ b) & 0x80000000u;
  unsigned x = a & 0x7FFFFFFF;
  unsigned y = b & 0x7FFFFFFF;
  if (x == 0x7F800000 || y == 0x7F800000) {
    if (x == 0 || y == 0) return 0x7FC00000u;
    return sign | 0x7F800000u;
  }
  if (x == 0 || y == 0) return sign;
  int ea = x >> 23;
  int eb = y >> 23;
  unsigned ma = x & 0x7FFFFF;
  unsigned mb = y & 0x7FFFFF;
  if (ea) ma = ma | 0x800000;
  else {
    ea = 1;
    while (ma < 0x800000) { ma = ma << 1; ea--; }
  }
  if (eb) mb = mb | 0x800000;
  else {
    eb = 1;
    while (mb < 0x800000) { mb = mb << 1; eb--; }
  }
  unsigned ah = ma >> 12;
  unsigned al = ma & 0xFFF;
  unsigned bh = mb >> 12;
  unsigned bl = mb & 0xFFF;
  unsigned mid = ah * bl + al * bh;
  unsigned low = al * bl + ((mid & 0xFFF) << 12);
  unsigned high = ah * bh + (mid >> 12) + (low >> 24);
  low = low & 0xFFFFFF;
  return __f_pack(sign, ea + eb - 127, (high << 4) | (low >> 20) | ((low & 0xFFFFF) != 0));
}
unsigned __f_div(unsigned a, unsigned b) {
  if (__f_isnan(a) || __f_isnan(b)) return 0x7FC00000u;
  unsigned sign = (a ^ b) & 0x80000000u;
  unsigned x = a & 0x7FFFFFFF;
  unsigned y = b & 0x7FFFFFFF;
  if (x == 0x7F800000) {
    if (y == 0x7F800000) return 0x7FC00000u;
    return sign | 0x7F800000u;
  }
  if (y == 0x7F800000) return sign;
  if (y == 0) {
    if (x == 0) return 0x7FC00000u;
    return sign | 0x7F800000u;
  }
  if (x == 0) return sign;
  int ea = x >> 23;
  int eb = y >> 23;
  unsigned ma = x & 0x7FFFFF;
  unsigned mb = y & 0x7FFFFF;
  if (ea) ma = ma | 0x800000;
  else {
    ea = 1;
    while (ma < 0x800000) { ma = ma << 1; ea--; }
  }
  if (eb) mb = mb | 0x800000;
  else {
    eb = 1;
    while (mb < 0x800000) { mb = mb << 1; eb--; }
  }
  unsigned q = 0;
  for (int i = 0; i < 28; i++) {
    q = q << 1;
    if (ma >= mb) {
      ma = ma - mb;
      q = q | 1;
    }
    ma = ma << 1;
  }
  return __f_pack(sign, ea - eb + 126, q | (ma != 0));
}
int __f_cmp(unsigned a, unsigned b) {
  if (__f_isnan(a) || __f_isnan(b)) return 2;
  if (a == b || ((a | b) & 0x7FFFFFFF) == 0) return 0;
  unsigned sa = a >> 31;
  if (sa != (b >> 31)) {
    if (sa) return -1;
    return 1;
  }
  if ((a < b) != sa) return -1;
  return 1;
}
unsigned __f_utof(unsigned v) { return __f_pack(0, 153, v); }
unsigned __f_itof(int v) {
  unsigned u = v;
  if (v < 0) return __f_pack(0x80000000u, 153, 0u - u);
  return __f_pack(0, 153, u);
}
unsigned __f_toi(unsigned x, int isUnsigned) {
  int e = (x >> 23) & 255;
  if (e < 127) return 0;
  unsigned m = (x & 0x7FFFFF) | 0x800000;
  if (e < 159) {
    if (e >= 150) m = m << (e - 150);
    else m = m >> (150 - e);
    if (x >> 31) {
      if (!isUnsigned && m <= 0x80000000u) return 0u - m;
    } else if (isUnsigned || m < 0x80000000u) return m;
  }
  __halt("Error: float value does not fit in an integer");
  return 0;
}
unsigned __f_abs(unsigned a) { return a & 0x7FFFFFFF; }
unsigned __f_min(unsigned a, unsigned b) {
  if (__f_cmp(a, b) == -1) return a;
  return b;
}
unsigned __f_max(unsigned a, unsigned b) {
  if (__f_cmp(a, b) == 1) return a;
  return b;
}
unsigned __f_constrain(unsigned x, unsigned lo, unsigned hi) {
  if (__f_cmp(x, lo) == -1) return lo;
  if (__f_cmp(x, hi) == 1) return hi;
  return x;
}
void __f_cat(char *d, unsigned x) {
  if (__f_isnan(x)) {
    __s_cat(d, "nan");
    return;
  }
  if ((x & 0x7FFFFFFF) == 0x7F800000) {
    __s_cat(d, "inf");
    return;
  }
  int e = (x >> 23) & 255;
  if (e >= 159) {
    __s_cat(d, "ovf");
    return;
  }
  unsigned m = x & 0x7FFFFF;
  if (e) m = m | 0x800000;
  else e = 1;
  if ((x >> 31) && (x & 0x7FFFFFFF)) __s_catc(d, 45);
  unsigned whole = 0;
  unsigned cents = 0;
  if (e >= 150) whole = m << (e - 150);
  else {
    int s = 150 - e;
    if (s < 32) {
      whole = m >> s;
      cents = ((m & ((1u << s) - 1)) * 100 + (1u << (s - 1))) >> s;
    }
  }
  if (cents == 100) {
    whole++;
    cents = 0;
  }
  __s_catu(d, whole);
  __s_catc(d, 46);
  __s_catc(d, 48 + cents / 10);
  __s_catc(d, 48 + cents % 10);
}
void __f_print(unsigned x) {
  char b[24];
  b[0] = 0;
  __f_cat(b, x);
  Serial.print(b);
}
`;
