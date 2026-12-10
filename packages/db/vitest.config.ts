import { defineConfig } from 'vitest/config';

// DB tests need real PostGIS; run them with `pnpm --filter @raah/db exec vitest run -c vitest.db.config.ts`.
export default defineConfig({ test: { exclude: ['**/node_modules/**', '**/*.db.test.ts'] } });
