# Eleclyra External Catalog Proxy

Lightweight Node.js HTTP microservice bridging external open-source component metadata (KiCad `.kicad_sym` libraries and live LCSC/SnapMagic MPN queries) into Eleclyra's real-time MNA/Digital Parametric Physics Engine.

## Run Locally

```bash
cd server/catalog-proxy
node index.js
```

Listens on `http://127.0.0.1:4101` (`PORT` / `HOST` env vars supported).

## Endpoints

- `GET /health` — Health status
- `GET /api/resolve?q=<mpn-or-keyword>` — Resolves live external MPN specifications returned ready for client-side `bindExternalMpnToPhysics()` & IndexedDB caching
- `POST /api/kicad/parse` — Parses raw `.kicad_sym` S-expression text into normalized `ExternalPartSpec[]`
