import http from 'node:http';
import { URL } from 'node:url';
import { createRateLimiter, guardRequest, readJsonBody } from '../compiler/policy.js';

const PORT = Number(process.env.PORT ?? 4101);
const HOST = process.env.HOST ?? '127.0.0.1';

const BUILTIN_EXT_PARTS = [
  { mpn: 'LM358DR', reference: 'U', value: 'Dual Op-Amp', footprint: 'SOIC-8', manufacturer: 'TI', description: 'Dual Operational Amplifier' },
  { mpn: 'NE555DR', reference: 'U', value: 'Timer IC', footprint: 'SOIC-8', manufacturer: 'TI', description: 'Precision RC Timer' },
  { mpn: 'AMS1117-3.3', reference: 'U', value: '3.3V LDO', footprint: 'SOT-223', manufacturer: 'AMS', description: '1A Linear Voltage Regulator 3.3V' },
  { mpn: 'LM2596S-5.0', reference: 'U', value: '5.0V Buck', footprint: 'TO-263-5', manufacturer: 'TI', description: '3A Step-Down Switching Regulator 5V' },
  { mpn: 'IRF540NPBF', reference: 'Q', value: '100V 33A NMOS', footprint: 'TO-220', manufacturer: 'Infineon', description: 'Power N-Channel MOSFET' },
  { mpn: 'IRL540NPBF', reference: 'Q', value: '100V Logic NMOS', footprint: 'TO-220', manufacturer: 'Infineon', description: 'Logic-Level N-MOSFET' },
  { mpn: '2N2222A', reference: 'Q', value: 'NPN BJT', footprint: 'TO-92', manufacturer: 'ON Semi', description: 'General-Purpose NPN Switching Transistor' },
  { mpn: 'PC817X1NSZ', reference: 'U', value: 'Optocoupler', footprint: 'DIP-4', manufacturer: 'Sharp', description: 'Galvanic Optocoupler Phototransistor' },
  { mpn: 'MAX485ESA', reference: 'U', value: 'RS-485', footprint: 'SOIC-8', manufacturer: 'Analog', description: 'Low-Power Slew-Rate Limited RS-485 Transceiver' },
  { mpn: 'MCP2551-I/SN', reference: 'U', value: 'CAN', footprint: 'SOIC-8', manufacturer: 'Microchip', description: 'High-Speed CAN Transceiver' },
  { mpn: 'SMBJ15CA', reference: 'D', value: '15V TVS', footprint: 'SMB', manufacturer: 'Littelfuse', description: 'Bidirectional 600W TVS Surge Diode' },
  { mpn: 'BT136-600E', reference: 'TR', value: '600V 4A TRIAC', footprint: 'TO-220', manufacturer: 'WeEn', description: '4-Quadrant Sensitive TRIAC' },
];

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024;
const MAX_QUERY_CHARS = 128;
const allowRate = createRateLimiter(120, 60_000);

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

/** Upstream JSON with a hard size cap (the timeout comes from the fetch signal). */
async function readCappedJson(resp) {
  const chunks = [];
  let total = 0;
  for await (const chunk of resp.body) {
    total += chunk.length;
    if (total > MAX_UPSTREAM_BYTES) throw new Error('Upstream response too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const field = (v, fallback) => String(v ?? fallback ?? '').slice(0, 256);

function parseKicadSymbols(text) {
  const out = [];
  const symHeaderRe = /\(symbol\s+"([^":\s]+)"/g;
  const spans = [];
  let m;
  while ((m = symHeaderRe.exec(text)) !== null) {
    if (!/_\d+_\d+$/.test(m[1])) spans.push({ name: m[1], start: m.index });
  }
  for (let i = 0; i < spans.length; i++) {
    const cur = spans[i];
    const end = i + 1 < spans.length ? spans[i + 1].start : text.length;
    const block = text.slice(cur.start, end);
    const getProp = (k) => block.match(new RegExp(`\\(property\\s+"${k}"\\s+"([^"]*)"`))?.[1];
    out.push({
      mpn: cur.name,
      reference: getProp('Reference') ?? 'U',
      value: getProp('Value') ?? cur.name,
      footprint: getProp('Footprint')?.split(':').pop() ?? 'KiCad',
      manufacturer: 'KiCad Sym',
      description: getProp('Description') ?? getProp('ki_description') ?? cur.name,
    });
  }
  return out;
}

async function queryUpstreamLcsc(q) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1800);
  try {
    const resp = await fetch(
      `https://wmsc.lcsc.com/ftps/wm/search/global?keyword=${encodeURIComponent(q)}`,
      { signal: controller.signal, redirect: 'error', headers: { Accept: 'application/json' } },
    );
    if (!resp.ok) return [];
    const data = await readCappedJson(resp);
    const list = data?.result?.productSearchResultVO?.productList;
    return (Array.isArray(list) ? list : []).slice(0, 20).map((item) => ({
      mpn: field(item.productModel, item.productCode),
      reference: 'U',
      value: field(item.productModel),
      footprint: field(item.encapStandard, 'SMD'),
      manufacturer: field(item.brandNameEn, 'LCSC'),
      description: field(item.productIntroEn ?? item.catalogName, item.productModel),
    }));
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

const server = http.createServer(async (req, res) => {
  if (guardRequest(req, res, allowRate)) return;

  // Fixed base: a hostile Host header or request target must not be able to throw here.
  let parsedUrl;
  try {
    parsedUrl = new URL(req.url ?? '/', 'http://localhost');
  } catch {
    sendJson(res, 400, { error: 'Bad request' });
    return;
  }

  if (req.method === 'GET' && parsedUrl.pathname === '/health') {
    sendJson(res, 200, { ok: true, service: 'eleclyra-catalog-proxy' });
    return;
  }

  if (req.method === 'GET' && parsedUrl.pathname === '/api/resolve') {
    const q = (parsedUrl.searchParams.get('q') ?? '').trim();
    if (!q || q.length > MAX_QUERY_CHARS) {
      sendJson(res, 400, { error: 'Query parameter q must be 1-128 characters', parts: [] });
      return;
    }

    const qLower = q.toLowerCase();
    const localHits = BUILTIN_EXT_PARTS.filter(
      (p) =>
        p.mpn.toLowerCase().includes(qLower) ||
        p.value.toLowerCase().includes(qLower) ||
        p.description.toLowerCase().includes(qLower),
    );
    const liveLcsc = await queryUpstreamLcsc(q);
    const combined = [...liveLcsc, ...localHits];
    sendJson(res, 200, { ok: true, query: q, parts: combined });
    return;
  }

  if (req.method === 'POST' && parsedUrl.pathname === '/api/kicad/parse') {
    try {
      const body = await readJsonBody(req, MAX_BODY_BYTES);
      const parts = parseKicadSymbols(String(body.kicadSym ?? ''));
      sendJson(res, 200, { ok: true, parts });
    } catch (err) {
      sendJson(res, 400, { error: String(err), parts: [] });
    }
    return;
  }

  sendJson(res, 404, { error: 'Not Found' });
});

server.requestTimeout = 15_000;
server.headersTimeout = 10_000;
server.listen(PORT, HOST, () => {
  console.log(`[eleclyra-catalog-proxy] Listening on http://${HOST}:${PORT}`);
});
