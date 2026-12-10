import { defineConfig } from 'vitest/config';

// Smoke tests need the dev stack (`pnpm dev`); run them with `pnpm --filter @raah/api test:smoke`.
export default defineConfig({
  test: { exclude: ['**/node_modules/**', '**/*.smoke.test.ts', '**/*.db.test.ts'] },
});
