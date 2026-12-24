# Security

Eleclyra opens files, custom ICs and scripts made by other people. This page says what is
protected, and what is not. Report problems privately to the repository owner.

## Protected

**Custom IC scripts** run only in the simulation Web Worker.

- Scripts can name only pure JavaScript builtins (`Math`, `Array`, ...). Every other global reads as
  `undefined`, and assigning to one throws.
- `Function`, `eval`, string timers and `x.constructor('...')` are disabled in that worker.
- Network, storage and worker-spawning APIs are deleted from the worker global and its prototypes.
- `import()`, `eval` and `async` are rejected at compile time. The `import()` rejection is a check of the source text, not a browser guarantee; on a host without the worker header below it is the only thing stopping `import()`.
- Runaway `for` / `while` loops are stopped and the script is disabled.

**Imported files** (`.circuit.json`, `.ic.json`, drag and drop, stored custom ICs) are size, depth and
count limited, refuse `__proto__` / `constructor` / `prototype` keys, and are rebuilt field by field.
SVG symbols containing scripts, handlers or external references are replaced. Nested sub-circuit
expansion and Verilog vector widths are capped.

**Browser policy.** The production build carries a Content-Security-Policy: no inline or remote
scripts, no `eval` on the page, and network access only to the app itself, `localhost` and origins
listed at build time in `ELECLYRA_CONNECT_SRC` (HTTPS only), plus `api.anthropic.com` for the AI assistant (see below).

**Local services** (`server/`) listen on `127.0.0.1`, refuse foreign `Origin` and `Host` headers,
require JSON, and are rate and size limited. The compiler runs without a shell, with timeouts, and
refuses source that tries to read server files (`#include` outside the toolchain, `.incbin`,
`.include`).

## Hosting requirement

A Web Worker takes its policy from the HTTP response of its own script, **not** from the page.
`vite preview` sends the right headers; a static host does **not** unless you configure it:

| Path | Header |
| --- | --- |
| `/assets/worker-*.js` | `Content-Security-Policy: default-src 'none'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; connect-src 'none'` |
| HTML | the policy in the page's `<meta>`, plus `frame-ancestors 'none'` |
| everything | `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` |

Without the worker header, only the JavaScript-level sandbox stands between a script and the network.
The dev server uses a deliberately relaxed policy; do not expose it.

## NOT protected

- **The script sandbox is not a hard isolation boundary.** Scripts share one JavaScript realm with
  the simulator. A malicious script can modify builtins (for example `Array.prototype`; this is undone before the next script is compiled, but lasts until then), falsify
  results, interfere with other chips and microcontrollers in the circuit, and might send forged
  simulation messages to the page. Treat results of a circuit with untrusted scripts as untrusted.
- **A script can freeze the simulation.** Recursion, regular expressions, huge allocations or custom
  iterators are not bounded, and there is no watchdog. Reload the page.
- **Large but legal files** can still be slow or use much memory.
- **Verilog, SPICE, C and firmware parsers** are not fuzz tested.
- **The compiler service is not a sandbox.** It runs GCC on submitted code. Prefer the Docker image,
  never expose it to a network or to people you do not trust. Programs on your own computer can call
  it (they send no `Origin`).
- **Data that leaves your machine:** the compiler endpoint you configure receives your source code.
  The catalog proxy, if you run it, sends your part search text to LCSC (`wmsc.lcsc.com`).
- **AI assistant:** in its optional "use my API key" mode, pressing Ask AI sends your request, your circuit and the part list to `api.anthropic.com` with your own key. The key is kept only in this browser (the tab's session storage, or local storage if you tick "Remember"), and is sent only in the request header. Nothing is sent until you press the button. AI answers are never run automatically: they go through the same hardened importer as a file, and you press Apply. The "Copy & paste" mode sends nothing from the app.
- **Local data** (custom ICs, settings, part cache) is stored unencrypted in the browser.

## Checks

`npx vitest run tests/security` and `npm audit`.
