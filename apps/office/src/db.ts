import pg from 'pg';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { OfficeEvent } from './events.js';

/** Optional Postgres persistence. If the database is unreachable the office still runs in memory. */
export class Store {
  private pool?: pg.Pool;
  ok = false;

  constructor(
    private url?: string,
    private migrationsDir = join(process.cwd(), 'migrations'),
  ) {}

  async init(): Promise<void> {
    if (!this.url) return;
    try {
      this.pool = new pg.Pool({ connectionString: this.url, max: 3, connectionTimeoutMillis: 3000 });
      await this.pool.query('CREATE SCHEMA IF NOT EXISTS office');
      await this.pool.query(
        'CREATE TABLE IF NOT EXISTS office.migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
      );
      const done = new Set(
        (await this.pool.query('SELECT name FROM office.migrations')).rows.map((r) => r.name),
      );
      for (const f of readdirSync(this.migrationsDir)
        .filter((n) => n.endsWith('.sql'))
        .sort()) {
        if (done.has(f)) continue;
        await this.pool.query(readFileSync(join(this.migrationsDir, f), 'utf8'));
        await this.pool.query('INSERT INTO office.migrations (name) VALUES ($1)', [f]);
      }
      await this.pool.query("DELETE FROM office.events WHERE ts < now() - interval '30 days'");
      this.ok = true;
    } catch (e) {
      console.warn(`[office] database unavailable, running in memory: ${(e as Error).message}`);
      this.ok = false;
    }
  }

  async save(ev: OfficeEvent): Promise<void> {
    if (!this.ok || !this.pool || ev.demo) return;
    try {
      await this.pool.query(
        'INSERT INTO office.events (ts, role, session, kind, tool, file, ticket, branch, summary, demo, data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [
          ev.ts,
          ev.role,
          ev.session ?? null,
          ev.kind,
          ev.tool ?? null,
          ev.file ?? null,
          ev.ticket ?? null,
          ev.branch ?? null,
          ev.summary,
          ev.demo,
          JSON.stringify(ev.data),
        ],
      );
    } catch (e) {
      console.warn(`[office] could not store event: ${(e as Error).message}`);
    }
  }

  async recent(limit = 2000): Promise<OfficeEvent[]> {
    if (!this.ok || !this.pool) return [];
    const { rows } = await this.pool.query(
      'SELECT ts, role, session, kind, tool, file, ticket, branch, summary, demo, data FROM office.events WHERE NOT demo ORDER BY ts DESC LIMIT $1',
      [limit],
    );
    return rows.reverse().map((r) => ({
      ...r,
      ts: new Date(r.ts).toISOString(),
      session: r.session ?? undefined,
      tool: r.tool ?? undefined,
      file: r.file ?? undefined,
      ticket: r.ticket ?? undefined,
      branch: r.branch ?? undefined,
    }));
  }

  async close() {
    await this.pool?.end();
  }
}
