# Eleclyra Compilation Microservice

Zero-dependency Node.js microservice wrapping `avr-gcc` (ATmega328P) and `arm-none-eabi-gcc` (RP2040 Cortex-M0+) to compile C/C++ sketches into Intel `.hex` binaries for browser execution inside Eleclyra.

## Run with Docker (recommended)

```sh
docker build -t eleclyra-compiler ./server/compiler
docker run --rm -p 127.0.0.1:4000:4000 --network bridge --memory 1g --pids-limit 128 eleclyra-compiler
```

The service listens on `127.0.0.1` and accepts browser requests from `localhost` pages only. Set `ALLOWED_ORIGINS` / `ALLOWED_HOSTS` (comma separated) to widen that. Do not expose it to a network; see `SECURITY.md`.

## Run Locally (with system toolchains installed)

```sh
node server/compiler/index.js
```

Verify available toolchains at `GET http://localhost:4000/health`, and point Eleclyra's Code Studio endpoint field to `http://localhost:4000/compile`.
