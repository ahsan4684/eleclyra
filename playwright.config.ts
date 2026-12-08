import fs from 'node:fs';
import { chromium, defineConfig } from '@playwright/test';

const hasBundledChromium = fs.existsSync(chromium.executablePath());

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 20_000,
  expect: {
    timeout: 5_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 1400, height: 900 },
    acceptDownloads: true,
    headless: true,
    launchOptions: {
      ...(hasBundledChromium ? {} : { channel: 'msedge' }),
      // WebGL must work headless for the 3D board view specs (software fallback if there is no GPU)
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    },
  },
  webServer: {
    command: 'npx vite build && npx vite preview --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 45_000,
  },
});
