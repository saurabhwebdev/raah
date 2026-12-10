// Dev seed: one demo company. Idempotent. Run with `pnpm seed` (needs the schema applied).
import pg from 'pg';

const url = process.env.DATABASE_URL ?? 'postgres://raah:raah@127.0.0.1:5434/raah';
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
