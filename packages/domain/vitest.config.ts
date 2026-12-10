import { defineConfig } from 'vitest/config';

// DB tests need real PostGIS: `pnpm --filter @raah/domain test:db` (needs TEST_DATABASE_ADMIN_URL).
export default defineConfig({ test: { exclude: ['**/node_modules/**', '**/*.db.test.ts'] } });
