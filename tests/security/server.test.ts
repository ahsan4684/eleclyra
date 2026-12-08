import { describe, expect, it } from 'vitest';
import {
  assertAssemblyAllowed,
  assertDependenciesAllowed,
  assertSourceAllowed,
  createRateLimiter,
  isAllowedHost,
  isAllowedOrigin,
  parseDependencies,
} from '../../server/compiler/policy.js';

describe('compiler service: source policy', () => {
  it.each([
    '#include "/etc/passwd"',
    '#include </etc/shadow>',
    '#include "../../.ssh/id_rsa"',
    '#include "C:\\Users\\me\\secret.txt"',
    '  # /* x */ include "/etc/passwd"',
    '#inc\\\nlude "/etc/passwd"',
    '%:include "/etc/passwd"',
    '#define F "/etc/passwd"\n#include F',
    '#include_next </etc/passwd>',
    'const char k[] = {\n#embed "/etc/passwd"\n};',
  ])('rejects %j', (code) => {
    expect(() => assertSourceAllowed(code)).toThrow(/Forbidden include/);
  });

  it('allows ordinary toolchain headers', () => {
    expect(() => assertSourceAllowed('#include <avr/io.h>\n#include <util/delay.h>\n// #include "/x"\n')).not.toThrow();
  });

  it.each(['\t.incbin "/etc/passwd"', '.INCLUDE "x"', '.macro m a\n.inc\\a "x"\n.endm', '.irpc c,bin'])(
    'rejects assembly %j',
    (asm) => {
      expect(() => assertAssemblyAllowed(asm)).toThrow(/may not use/);
    },
  );

  it('allows compiler-style assembly', () => {
    expect(() => assertAssemblyAllowed('.file "a.c"\n.text\n.global main\n nop\n.ident "GCC"')).not.toThrow();
  });

  it('rejects dependencies outside the toolchain headers', () => {
    const deps = parseDependencies('firmware.o: /tmp/b/firmware.c /usr/lib/avr/include/avr/io.h \\\n /etc/passwd\n');
    expect(deps).toHaveLength(3);
    const roots = ['/tmp/b', '/usr/lib/avr/include'];
    expect(() => assertDependenciesAllowed(deps, roots)).toThrow(/outside/);
    expect(() => assertDependenciesAllowed(deps.slice(0, 2), roots)).not.toThrow();
    expect(() => assertDependenciesAllowed(['/usr/lib/avr/include/../../../../etc/passwd'], roots)).toThrow();
  });
});

describe('local services: request policy', () => {
  it('only trusts loopback origins and hosts', () => {
    expect(isAllowedOrigin('http://localhost:5173', [])).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:4173', [])).toBe(true);
    for (const bad of ['https://evil.test', 'http://localhost.evil.test', 'null', 'http://localhost@evil.test']) {
      expect(isAllowedOrigin(bad, []), bad).toBe(false);
    }
    expect(isAllowedHost('127.0.0.1:4000', [])).toBe(true);
    expect(isAllowedHost('rebind.evil.test:4000', [])).toBe(false);
  });

  it('rate limits', () => {
    let t = 0;
    const allow = createRateLimiter(2, 1000, () => t);
    expect([allow(), allow(), allow()]).toEqual([true, true, false]);
    t = 1000;
    expect(allow()).toBe(true);
  });
});
