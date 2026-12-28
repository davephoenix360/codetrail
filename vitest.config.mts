import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: { __DEV__: 'false' },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    include: ['src/**/*.test.ts', 'cloudflare-worker*/src/**/*.test.ts'],
    env: { EXPO_PUBLIC_CODETRAIL_EXCHANGE_URL: 'https://worker.test' },
    unstubGlobals: true,
  },
});
