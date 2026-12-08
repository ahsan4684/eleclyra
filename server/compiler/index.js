import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  assertAssemblyAllowed,
  assertDependenciesAllowed,
  assertSourceAllowed,
  createRateLimiter,
  guardRequest,
  parseDependencies,
  readJsonBody,
  redactPaths,
} from './policy.js';

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.PORT ?? 4000);
// Loopback by default: this service runs a compiler on whatever it is sent.
const HOST = process.env.HOST ?? '127.0.0.1';
const COMPILE_TIMEOUT_MS = 12_000;
const MAX_BODY_BYTES = 512 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_CONCURRENT = 2;
const allowRate = createRateLimiter(60, 60_000);
let active = 0;

/** Argument-array spawn only (no shell), bounded in time and output. */
function run(bin, args, cwd) {
  return execFileAsync(bin, args, {
    cwd,
    timeout: COMPILE_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
}

async function readOutput(file) {
  if ((await stat(file)).size > MAX_OUTPUT_BYTES) throw new Error('Compiled output is too large.');
  return readFile(file, 'utf8');
}

async function hasBinary(bin) {
  try {
    await execFileAsync(bin, ['--version'], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function parseGccDiagnostics(stderr) {
  const diagnostics = [];
  for (const line of String(stderr ?? '').split(/\r?\n/)) {
    const m = line.match(/:(\d+):(\d+):\s*(?:fatal )?(error|warning):\s*(.+)$/);
    if (m) {
      diagnostics.push({
        line: Number.parseInt(m[1], 10) || 1,
        col: Number.parseInt(m[2], 10) || 1,
        severity: m[3],
        message: m[4].trim(),
      });
    }
  }
  return diagnostics;
}

function ensureAvrEntry(code) {
  if (/\bmain\s*\(/.test(code)) return code;
  return `#include <avr/io.h>
#include <util/delay.h>
${code}
int main(void) {
  setup();
  while (1) { loop(); }
}
`;
}

const RP2040_BAREMETAL_LD = `ENTRY(Reset_Handler)
MEMORY {
  FLASH (rx) : ORIGIN = 0x10000000, LENGTH = 2048K
  RAM  (rwx) : ORIGIN = 0x20000000, LENGTH = 256K
}
SECTIONS {
  .vectors : {
    LONG(ORIGIN(RAM) + LENGTH(RAM))
    LONG(Reset_Handler | 1)
  } > FLASH
  .text : {
    *(.text*)
    *(.rodata*)
  } > FLASH
  .data : {
    *(.data*)
  } > RAM AT > FLASH
  .bss : {
    *(.bss*)
  } > RAM
}
`;

const RP2040_CRT0_WRAPPER = `
extern int main(void);
void Reset_Handler(void) {
  main();
  while (1) { __asm volatile ("wfi"); }
}
`;

/** The compiler's own header search path, used to vet what the preprocessor opened. */
async function includeRoots(gcc, flags, cwd) {
  const probe = path.join(cwd, 'probe.c');
  await writeFile(probe, '', 'utf8');
  const { stderr } = await run(gcc, [...flags, '-E', '-v', probe], cwd);
  const block = /#include <\.\.\.> search starts here:\r?\n([\s\S]*?)End of search list\./.exec(stderr)?.[1] ?? '';
  return block.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

/**
 * source -> (dependency check) -> assembly -> (directive check) -> ELF. The checked assembly is
 * what gets assembled, so nothing can differ between check and use.
 */
async function buildElf(gcc, cflags, ldflags, tmpDir, source) {
  const srcPath = path.join(tmpDir, 'firmware.c');
  const asmPath = path.join(tmpDir, 'firmware.s');
  const elfPath = path.join(tmpDir, 'firmware.elf');
  const quiet = ['-fno-diagnostics-show-caret'];
  await writeFile(srcPath, source, 'utf8');

  const roots = await includeRoots(gcc, cflags, tmpDir);
  const deps = await run(gcc, [...cflags, ...quiet, '-M', srcPath], tmpDir);
  assertDependenciesAllowed(parseDependencies(deps.stdout), [tmpDir, ...roots]);

  const { stderr } = await run(gcc, [...cflags, ...quiet, '-fno-lto', '-S', srcPath, '-o', asmPath], tmpDir);
  assertAssemblyAllowed(await readOutput(asmPath));
  await run(gcc, [...cflags, ...ldflags, asmPath, '-o', elfPath], tmpDir);
  return { elfPath, stderr };
}

async function compileAvr(tmpDir, code, fCpu) {
  const hexPath = path.join(tmpDir, 'firmware.hex');
  const cflags = ['-mmcu=atmega328p', `-DF_CPU=${fCpu}UL`, '-Os', '-Wall'];
  const { elfPath, stderr } = await buildElf('avr-gcc', cflags, [], tmpDir, ensureAvrEntry(code));
  await run('avr-objcopy', ['-O', 'ihex', '-R', '.eeprom', elfPath, hexPath], tmpDir);
  return { format: 'hex', data: await readOutput(hexPath), stderr };
}

async function compileRp2040(tmpDir, code) {
  const ldPath = path.join(tmpDir, 'rp2040.ld');
  const hexPath = path.join(tmpDir, 'firmware.hex');
  const source = /\bReset_Handler\b/.test(code) ? code : `${code}\n${RP2040_CRT0_WRAPPER}`;
  await writeFile(ldPath, RP2040_BAREMETAL_LD, 'utf8');
  const { elfPath, stderr } = await buildElf(
    'arm-none-eabi-gcc',
    ['-mcpu=cortex-m0plus', '-mthumb', '-Os'],
    ['-nostdlib', `-T${ldPath}`],
    tmpDir,
    source,
  );
  await run('arm-none-eabi-objcopy', ['-O', 'ihex', elfPath, hexPath], tmpDir);
  return { format: 'hex', data: await readOutput(hexPath), stderr };
}

async function handleCompile(req, res) {
  let tmpDir = '';
  try {
    const body = await readJsonBody(req, MAX_BODY_BYTES);
    const arch = String(body.arch ?? '');
    const code = String(body.code ?? '');
    const rawClock = Math.round(Number(body.fCpu ?? 16_000_000));
    const fCpu = Number.isFinite(rawClock) ? Math.min(1e9, Math.max(1, rawClock)) : 16_000_000;
    const compile =
      arch === 'avr_atmega328p' || arch === 'avr'
        ? compileAvr
        : arch === 'arm_rp2040' || arch === 'rp2040'
          ? compileRp2040
          : null;

    if (!code.trim()) {
      sendJson(res, 400, { ok: false, error: 'Source code cannot be empty.' });
      return;
    }
    if (!compile) {
      sendJson(res, 400, {
        ok: false,
        error: "Unsupported remote compiler architecture. Expected 'avr_atmega328p' or 'arm_rp2040'.",
      });
      return;
    }
    assertSourceAllowed(code);

    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'eleclyra-cc-'));
    const result = await compile(tmpDir, code, fCpu);
    sendJson(res, 200, {
      ok: true,
      format: result.format,
      data: result.data,
      warnings: parseGccDiagnostics(redactPaths(result.stderr, tmpDir)),
    });
  } catch (err) {
    const stderr = err && typeof err === 'object' && 'stderr' in err ? String(err.stderr) : '';
    const message = redactPaths(stderr || (err instanceof Error ? err.message : 'Compilation failed.'), tmpDir);
    sendJson(res, 422, { ok: false, error: message, diagnostics: parseGccDiagnostics(message) });
  } finally {
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

const server = http.createServer(async (req, res) => {
  if (guardRequest(req, res, allowRate)) return;

  if (req.method === 'GET' && req.url === '/health') {
    const [avrGcc, armGcc] = await Promise.all([
      hasBinary('avr-gcc'),
      hasBinary('arm-none-eabi-gcc'),
    ]);
    sendJson(res, 200, {
      ok: true,
      service: 'eleclyra-compiler',
      toolchains: { avrGcc, armGcc },
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/compile') {
    if (active >= MAX_CONCURRENT) {
      sendJson(res, 429, { ok: false, error: 'Compiler is busy, try again.' });
      return;
    }
    active++;
    try {
      await handleCompile(req, res);
    } finally {
      active--;
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: 'Not found' });
});

server.requestTimeout = 15_000;
server.headersTimeout = 10_000;
server.listen(PORT, HOST, () => {
  console.log(`Eleclyra Compiler Service listening on http://${HOST}:${PORT}`);
});
