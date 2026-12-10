// Dev seed: one demo company. Idempotent. Run with `pnpm seed` (needs the schema applied).
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set: run via `pnpm seed` with a .env file');
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query(
    `insert into companies (code, name, timezone) values ('demo', 'Demo Distributors', 'Asia/Kolkata')
     on conflict (code) do nothing`,
  );
  console.log('seeded: company "demo"');
} finally {
  await client.end();
}
