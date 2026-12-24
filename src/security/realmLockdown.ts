/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Realm lockdown for the Custom IC script sandbox. Two independent layers:
 *
 * 1. `compileScoped()` - scripts resolve free identifiers through a `with` scope that hides every
 *    global except a small allow-list of pure JavaScript builtins. `onmessage = ...`, `close()`,
 *    `new FontFace(...)` and friends evaluate to `undefined` / throw.
 * 2. `lockdownRealm()` - `pins.write.constructor('return self')()` would still reach the real
 *    global through the Function constructor, so in the simulation Worker we disable
 *    string-to-code and delete network / storage / loader APIs from the global *and its prototype
 *    chain*.
 *
 * Neither layer isolates scripts from the builtins they share with the simulator: a script can
 * modify `Array.prototype`, and that lasts until the next compile restores it. See SECURITY.md.
 */

type G = Record<string | symbol, any>;

export interface LockedRealm {
  /** Builds a function from vetted source. The only remaining dynamic-code entry point. */
  compile(params: readonly string[], body: string): (...args: any[]) => unknown;
  /**
   * Undoes any change scripts made to the shared builtins. Must run before script source is
   * checked or compiled: the checks and the compiler wrapper call those builtins, so a script that
   * replaced `Array.prototype.join` or `RegExp.prototype.test` could otherwise smuggle `import()`
   * into the next compile. Throws (fail closed) if something was made impossible to undo.
   */
  restore(): void;
  /** Names that were actually removed/neutralised (for tests / diagnostics). */
  neutralised: string[];
}

/** The only global names a script can see. Everything here is pure computation. */
export const SCRIPT_ALLOWED_GLOBALS: readonly string[] = [
  'Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'JSON', 'Date', 'RegExp', 'Symbol', 'BigInt',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'Reflect',
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
  'NaN', 'Infinity', 'undefined', 'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'encodeURIComponent', 'decodeURIComponent',
  'ArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
  'TextEncoder', 'TextDecoder', 'console',
];

/**
 * Compiles `body` as a function of `params` whose free identifiers are restricted to
 * SCRIPT_ALLOWED_GLOBALS. `body` must itself begin with 'use strict' for writes to hidden names
 * to throw.
 */
export function compileScoped(
  F: FunctionConstructor,
  params: readonly string[],
  body: string,
): (...args: any[]) => unknown {
  // Parse check first: only a body that is a complete FunctionBody on its own may be embedded
  // below, so `}} escape(); {{` style source cannot break out of the wrapper.
  F(...params, body);

  // Plain null-prototype records only: a script that tampers with Set.prototype / Object.prototype
  // must not be able to change what these traps answer.
  const allowed: Record<string, boolean> = Object.create(null);
  for (const name of SCRIPT_ALLOWED_GLOBALS) allowed[name] = true;
  const handler: ProxyHandler<object> = Object.create(null);
  handler.has = (_t, key) => typeof key === 'string' && allowed[key] !== true;
  handler.get = () => undefined;
  handler.set = () => false;
  const scope = new Proxy(Object.create(null) as object, handler);

  const factory = F('__scope', `with (__scope) { return function (${params.join(',')}) {\n${body}\n}; }`) as (
    s: object,
  ) => (...args: any[]) => unknown;
  return factory(scope);
}

/** Globals a worker could use to reach the network, spawn code or persist data. */
export const REALM_REMOVED_GLOBALS: readonly string[] = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'WebSocketStream',
  'WebTransport',
  'EventSource',
  'importScripts',
  'Worker',
  'SharedWorker',
  'indexedDB',
  'caches',
  'BroadcastChannel',
  'RTCPeerConnection',
  'openDatabase',
  'requestFileSystem',
  'requestFileSystemSync',
  'webkitRequestFileSystem',
  'webkitRequestFileSystemSync',
  'localStorage',
  'sessionStorage',
  'navigator',
  'fonts',
  'FontFace',
  'Notification',
  'createImageBitmap',
  'fetchLater',
  'cookieStore',
];

/** Records the builtins as they are now and returns a function that puts them back. */
function snapshotIntrinsics(g: G, F: FunctionConstructor): () => void {
  // Captured now, and only index loops / null-prototype records below: nothing a script can
  // replace is consulted while restoring.
  const { ownKeys, getOwnPropertyDescriptor, defineProperty, deleteProperty, getPrototypeOf, setPrototypeOf } = Reflect;
  const create = Object.create;
  const Err = Error;

  const roots = F(
    '"use strict"; return [Function.prototype,' +
      ' Object.getPrototypeOf([][Symbol.iterator]()),' +
      ' Object.getPrototypeOf(""[Symbol.iterator]()),' +
      ' Object.getPrototypeOf(new Map()[Symbol.iterator]()),' +
      ' Object.getPrototypeOf(new Set()[Symbol.iterator]()),' +
      ' Object.getPrototypeOf(/a/[Symbol.matchAll]("")),' +
      ' Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())),' +
      ' Object.getPrototypeOf(function* () {}),' +
      ' Object.getPrototypeOf(function* () {}).prototype,' +
      ' Object.getPrototypeOf(Int8Array),' +
      ' Object.getPrototypeOf(Int8Array).prototype];',
  )() as object[];
  for (const name of [...SCRIPT_ALLOWED_GLOBALS, 'Promise', 'Proxy']) {
    const value = g[name] as { prototype?: unknown } | undefined;
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) continue;
    roots.push(value as object);
    if (typeof value.prototype === 'object' && value.prototype !== null) roots.push(value.prototype);
  }

  const saved = roots.map((target) => {
    const keys = ownKeys(target);
    const known = create(null) as Record<string | symbol, boolean>;
    const descriptors = keys.map((key) => {
      known[key] = true;
      const d = getOwnPropertyDescriptor(target, key)!;
      setPrototypeOf(d, null); // `Object.prototype.get = ...` must not leak into it
      return d;
    });
    return { target, proto: getPrototypeOf(target), keys, known, descriptors };
  });

  return () => {
    let intact = true;
    for (let i = 0; i < saved.length; i++) {
      const { target, proto, keys, known, descriptors } = saved[i]!;
      if (getPrototypeOf(target) !== proto && !setPrototypeOf(target, proto)) intact = false;
      const current = ownKeys(target);
      for (let k = 0; k < current.length; k++) {
        if (known[current[k]!] !== true && !deleteProperty(target, current[k]!)) intact = false;
      }
      for (let k = 0; k < keys.length; k++) {
        if (!defineProperty(target, keys[k]!, descriptors[k]!)) intact = false;
      }
    }
    if (!intact) {
      throw new Err('A script permanently altered JavaScript builtins; reload the page to run scripts again.');
    }
  };
}

const cache = new WeakMap<object, LockedRealm>();

export function lockdownRealm(g: G): LockedRealm {
  const hit = cache.get(g);
  if (hit) return hit;

  const F = g.Function as FunctionConstructor;
  const neutralised: string[] = [];
  const apply = Reflect.apply;

  // A function created *inside the target realm* so `blocked.constructor` is realm-local too.
  const blocked = F('"use strict"; throw new TypeError("Dynamic code evaluation is disabled in the Eleclyra sandbox");') as (...a: any[]) => never;
  // Keep `x instanceof Function` working for library code after the global is replaced.
  (blocked as { prototype: unknown }).prototype = F.prototype;

  const fnProtos = F(
    '"use strict"; return [Function.prototype,' +
      ' Object.getPrototypeOf(async function () {}),' +
      ' Object.getPrototypeOf(function* () {}),' +
      ' Object.getPrototypeOf(async function* () {})];',
  )() as object[];
  for (const proto of fnProtos) {
    Object.defineProperty(proto, 'constructor', { value: blocked, writable: false, configurable: false, enumerable: false });
  }
  neutralised.push('Function.prototype.constructor', 'AsyncFunction', 'GeneratorFunction', 'AsyncGeneratorFunction');

  const lock = (name: string, value: unknown): void => {
    try {
      Object.defineProperty(g, name, { value, writable: false, configurable: false, enumerable: false });
      neutralised.push(name);
    } catch {
      /* non-configurable in this host; the script scope + worker CSP still apply */
    }
  };

  for (const name of REALM_REMOVED_GLOBALS) {
    if (!(name in g)) continue;
    // In browsers many of these live on WorkerGlobalScope.prototype, not on the global itself:
    // delete every copy along the chain, otherwise getPrototypeOf(global).fetch still works.
    for (let o: any = g; o && o !== g.Object?.prototype; o = Object.getPrototypeOf(o)) {
      if (Object.prototype.hasOwnProperty.call(o, name)) Reflect.deleteProperty(o, name);
    }
    lock(name, undefined);
  }

  lock('Function', blocked);
  lock('eval', blocked);

  for (const timer of ['setTimeout', 'setInterval'] as const) {
    const orig = g[timer];
    if (typeof orig !== 'function') continue;
    const wrapped = function (handler: unknown, ...rest: unknown[]): unknown {
      if (typeof handler !== 'function') {
        throw new TypeError(`${timer} with a string handler is disabled in the Eleclyra sandbox`);
      }
      // Captured Reflect.apply: a script that overrides Function.prototype.call must not be
      // handed the global object by the host's own timer calls.
      return apply(orig, g, [handler, ...rest]);
    };
    lock(timer, wrapped);
  }

  const restore = snapshotIntrinsics(g, F);
  const realm: LockedRealm = {
    compile: (params, body) => {
      restore();
      return compileScoped(F, params, body);
    },
    restore,
    neutralised,
  };
  cache.set(g, realm);
  return realm;
}
