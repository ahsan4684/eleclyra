/// <reference types="vite/client" />

import type { EleclyraTestHook } from './test/testHook.ts';

declare global {
  interface Window {
    __ELECLYRA_TEST__?: EleclyraTestHook;
  }
}
