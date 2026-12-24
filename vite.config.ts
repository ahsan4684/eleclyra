import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// ---- Content-Security-Policy & security headers (see SECURITY.md) ------------------------------

/** Extra HTTPS origins the app may call, e.g. ELECLYRA_CONNECT_SRC="https://compiler.example.com". */
const extraConnect = (process.env.ELECLYRA_CONNECT_SRC ?? '')
  .split(/[\s,]+/)
  .filter((s) => /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?$/.test(s));

function pageCsp(dev: boolean): string {
  // Only the dev server is relaxed: React refresh needs inline + eval, HMR needs a WebSocket.
  const script = dev ? "'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:" : "'self' 'wasm-unsafe-eval'";
  // api.anthropic.com: only the AI assistant's "use my API key" mode calls it, and only when the user presses Ask AI
  const connect = ["'self'", 'data:', 'blob:', 'http://localhost:*', 'http://127.0.0.1:*', 'https://api.anthropic.com', ...extraConnect];
  if (dev) connect.push('ws://localhost:*', 'ws://127.0.0.1:*');
  return [
    "default-src 'self'",
    `script-src ${script}`,
    "style-src 'self' 'unsafe-inline'", // React style props and Monaco inject styles
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connect.join(' ')}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/**
 * A dedicated worker takes its CSP from its own HTTP response, not from the page's <meta>.
 * The simulation worker runs user scripts, so it needs eval but gets no network at all.
 */
const SIM_WORKER_CSP = "default-src 'none'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; connect-src 'none'";
const SIM_WORKER_PATH = /^\/assets\/worker-[\w-]+\.js(?:\?|$)/;

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()',
};

function securityPolicy(): Plugin {
  let dev = false;
  return {
    name: 'eleclyra-security-policy',
    configResolved(config) {
      dev = config.command === 'serve' && !config.isPreview;
    },
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: pageCsp(dev) },
          injectTo: 'head-prepend',
        },
      ];
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '/';
        if (SIM_WORKER_PATH.test(url)) res.setHeader('Content-Security-Policy', SIM_WORKER_CSP);
        else if (!url.startsWith('/assets/')) {
          res.setHeader('Content-Security-Policy', `${pageCsp(false)}; frame-ancestors 'none'`);
        }
        next();
      });
    },
  };
}

export default defineConfig({
  // '/' everywhere except GitHub Pages, where the site lives under /eleclyra/ (see scripts/deploy-pages.mjs)
  base: process.env.ELECLYRA_BASE ?? '/',
  plugins: [react(), tailwindcss(), securityPolicy()],
  server: {
    headers: BASE_HEADERS,
  },
  preview: {
    headers: BASE_HEADERS,
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'esnext',
    rolldownOptions: {
      output: {
        // Libraries change far less often than the app, so they get their own cacheable chunks
        codeSplitting: {
          groups: [
            { name: 'emulators', test: /node_modules[\\/](rp2040js|avr8js)[\\/]/, priority: 2 },
            { name: 'vendor', test: /node_modules[\\/](react|react-dom|scheduler|zustand|flexsearch|lucide-react|@tanstack)[\\/]/, priority: 1 },
          ],
        },
      },
    },
  },
  optimizeDeps: {
    exclude: ['monaco-editor'],
  },
});
