import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  // @raah/db is consumed from source (the package has no build step)
  resolve: {
    alias: { '@raah/db': fileURLToPath(new URL('../../packages/db/src/index.ts', import.meta.url)) },
  },
  test: {
    include: ['test/**/*.db.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
