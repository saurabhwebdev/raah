import { defineConfig } from 'vitest/config';

// DB tests need real PostGIS (TEST_DATABASE_ADMIN_URL); run with `pnpm --filter @raah/api test:db`.
export default defineConfig({
  test: {
    include: ['test/**/*.db.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
