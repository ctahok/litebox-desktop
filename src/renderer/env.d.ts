/// <reference types="vite/client" />

import type { LiteBoxApi } from '../shared/types';

declare global {
  interface Window {
    liteboxApi: LiteBoxApi;
  }
}

export {};
