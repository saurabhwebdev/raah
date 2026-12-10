import pg from 'pg';
import type { Probes } from './health';

const TIMEOUT_MS = 3000;

async function get(url: string, init?: RequestInit): Promise<void> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`status ${res.status}`);
}

export function createProbes(env: NodeJS.ProcessEnv = process.env): Probes {
  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL ?? 'postgres://raah:raah@127.0.0.1:5434/raah',
    connectionTimeoutMillis: TIMEOUT_MS,
    max: 2,
  });
  const osrm = env.OSRM_URL ?? 'http://127.0.0.1:5001';
  const vroom = env.VROOM_URL ?? 'http://127.0.0.1:3001';
  const s3 = env.S3_ENDPOINT ?? 'http://127.0.0.1:9000';
  return {
    db: async () => void (await pool.query('select 1')),
    osrm: () => get(`${osrm}/route/v1/driving/73.8567,18.5204;73.9143,18.5679?overview=false`),
    vroom: () => get(`${vroom}/health`),
    storage: () => get(`${s3}/minio/health/live`),
  };
}
