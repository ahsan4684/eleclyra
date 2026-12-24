/**
 * attachInterrupt() for the C subset. The core has no interrupt controller, so the compiler looks at the pins between
 * statements (and while delay() waits) and calls the handler on the edge asked for.
 */
import type { MacroToken as Token } from './cExtras.ts';

/** Appends the dispatcher for the handlers the sketch names; `lex` turns C source into tokens (with its EOF) */
export function lowerInterrupts(tokens: Token[], lex: (src: string) => Token[]): Token[] {
  if (!tokens.some((t) => t.text === 'attachInterrupt')) return tokens;
  const renames: Record<string, string> = { delay: '__irq_delay', detachInterrupt: '__detach', interrupts: '__irq_enable', noInterrupts: '__irq_disable' };
  const handlers: string[] = [];
  const out: Token[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i]!;
    const call = tokens[i + 1]!.text === '(';
    if (call && t.text === 'attachInterrupt') {
      let depth = 0;
      let comma = i + 2;
      for (; comma < tokens.length - 1 && !(depth === 0 && tokens[comma]!.text === ','); comma++) {
        if (tokens[comma]!.text === '(') depth++;
        else if (tokens[comma]!.text === ')') depth--;
      }
      // not `attachInterrupt(pin, name, mode)`: leave it for the parser to report
      if (tokens[comma + 2]?.text !== ',') return tokens;
      const name = tokens[comma + 1]!.text;
      if (!handlers.includes(name)) handlers.push(name);
      out.push({ ...t, text: '__attach' }, tokens[i + 1]!, { ...t, kind: 'num', text: String(handlers.indexOf(name)) }, { ...t, kind: 'sym', text: ',' });
      out.push(...tokens.slice(i + 2, comma));
      i = comma + 1; // drops `, name`
    } else if (call && Object.hasOwn(renames, t.text)) out.push({ ...t, text: renames[t.text]! });
    else out.push(t);
  }
  const n = handlers.length;
  const source = `
int __irq_pin[${n}]; int __irq_mode[${n}]; int __irq_last[${n}]; int __irq_on[${n}]; int __irq_busy; int __irq_off;
void __attach(int k, int pin, int mode) { __irq_pin[k] = pin; __irq_mode[k] = mode; __irq_last[k] = digitalRead(pin); __irq_on[k] = 1; }
void __detach(int pin) { for (int k = 0; k < ${n}; k++) if (__irq_pin[k] == pin) __irq_on[k] = 0; }
void __irq_enable() { __irq_off = 0; }
void __irq_disable() { __irq_off = 1; }
int __irq_edge(int k) {
  if (!__irq_on[k]) return 0;
  int v = digitalRead(__irq_pin[k]);
  int m = __irq_mode[k];
  if (m == 0) return !v;
  if (v == __irq_last[k]) return 0;
  __irq_last[k] = v;
  return m == 1 || (m == 2 && !v) || (m == 3 && v);
}
void __irq_poll() {
  if (__irq_busy || __irq_off) return;
  __irq_busy = 1;
  ${handlers.map((h, k) => `if (__irq_edge(${k})) ${h}();`).join('\n  ')}
  __irq_busy = 0;
}
void __irq_delay(int ms) {
  unsigned long start = micros();
  unsigned long wait = ms * 1000;
  do { __irq_poll(); } while (micros() - start < wait);
}
`;
  return [...out, ...lex(source)];
}
