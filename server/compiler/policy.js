/**
 * Security policy for the local helper services (compiler + catalog proxy).
 * Pure functions, no side effects, so tests/security can exercise them without a toolchain.
 */
import path from 'node:path';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const list = (value) => String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export function isAllowedOrigin(origin, extra = list(process.env.ALLOWED_ORIGINS)) {
  if (extra.includes(origin)) return true;
  try {
    const u = new URL(origin);
    return (u.protocol === 'http:' || u.protocol === 'https:') && LOCAL_HOSTS.has(u.hostname) && u.origin === origin;
  } catch {
    return false;
  }
}

/** Rejects DNS-rebinding requests: the browser sends the attacker's hostname in `Host`. */
export function isAllowedHost(host, extra = list(process.env.ALLOWED_HOSTS)) {
  if (!host) return false;
  const name = String(host).replace(/:\d+$/, '').toLowerCase();
  return LOCAL_HOSTS.has(name) || extra.includes(name);
}

/** Fixed-window rate limit, global to the process (these services are single-user). */
export function createRateLimiter(max = 60, windowMs = 60_000, now = Date.now) {
  let start = now();
  let count = 0;
  return () => {
    if (now() - start >= windowMs) {
      start = now();
      count = 0;
    }
    return ++count <= max;
  };
}

/**
 * Applies Host/Origin/rate/preflight checks. Returns true when the request was already answered.
 * A disallowed Origin is refused outright: omitting the CORS header would still run the request.
 */
export function guardRequest(req, res, allowRate) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Origin');
  const deny = (status, error) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error }));
    return true;
  };
  if (!isAllowedHost(req.headers.host)) return deny(403, 'Host not allowed');
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (!isAllowedOrigin(origin)) return deny(403, 'Origin not allowed (set ALLOWED_ORIGINS)');
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return true;
  }
  // JSON-only POSTs force a CORS preflight, so a plain HTML form cannot drive the service.
  if (req.method === 'POST' && !/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
    return deny(415, 'Content-Type must be application/json');
  }
  if (!allowRate()) return deny(429, 'Rate limit exceeded');
  return false;
}

export async function readJsonBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error(`Request payload exceeds ${Math.floor(maxBytes / 1024)} KB limit.`);
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

export class SourcePolicyError extends Error {}

/** Splices continued lines and blanks comments (string/char literals are left intact). */
function stripForScan(code) {
  return code
    .replace(/\r\n?/g, '\n')
    .replace(/\\[ \t]*\n/g, '')
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (m) => (m[0] === '/' ? ' ' : m));
}

const INCLUDE_TARGET = /^(?:<([^<>"]+)>|"([^<>"]+)")\s*$/;

/**
 * First-line source check: only literal, relative, `..`-free #include targets. The authoritative
 * checks are assertDependenciesAllowed() and assertAssemblyAllowed() on the compiler's own output.
 */
export function assertSourceAllowed(code) {
  for (const line of stripForScan(code).split('\n')) {
    const m = /^\s*(?:#|%:)\s*(include_next|include|import|embed)\b\s*(.*)$/.exec(line);
    if (!m) continue;
    const t = INCLUDE_TARGET.exec(m[2]);
    const target = t?.[1] ?? t?.[2];
    if (m[1] !== 'include' || !target || !/^[A-Za-z0-9_+.\-/]+$/.test(target) || target.startsWith('/') || target.includes('..')) {
      throw new SourcePolicyError(`Forbidden include directive: only toolchain headers may be included (#${m[1]} ${m[2].slice(0, 80)})`);
    }
  }
}

/** Parses `gcc -M` output into the list of files the preprocessor opened. */
export function parseDependencies(makeRule) {
  const body = makeRule.replace(/\\\r?\n/g, ' ').replace(/^[^\n]*?:(?=\s)/, '');
  return (body.match(/(?:\\ |\S)+/g) ?? []).map((s) => s.replace(/\\ /g, ' '));
}

/** `roots[0]` is the build directory; relative entries resolve against it. */
export function assertDependenciesAllowed(files, roots) {
  const fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const allowed = roots.map((r) => fold(path.resolve(r) + path.sep));
  for (const file of files) {
    const full = fold(path.resolve(roots[0], file));
    if (!allowed.some((root) => full.startsWith(root))) {
      throw new SourcePolicyError('Source includes a file outside the toolchain headers.');
    }
  }
}

/**
 * `.incbin` / `.include` in inline asm would copy any server file into the returned firmware, and
 * they can be spelled in countless ways in C. So the check runs on the generated assembly, where
 * they must appear literally; macro directives are refused because they can synthesise names.
 */
export function assertAssemblyAllowed(asm) {
  if (/\.(?:incbin|include|macro|irpc?|altmacro)(?![A-Za-z0-9_$])/i.test(asm)) {
    throw new SourcePolicyError('Inline assembly may not use .incbin, .include or assembler macros.');
  }
}

/** Never leak server paths in diagnostics. */
export function redactPaths(message, tmpDir) {
  const text = tmpDir ? String(message).split(tmpDir + path.sep).join('').split(tmpDir).join('.') : String(message);
  return text.slice(0, 16_000);
}
