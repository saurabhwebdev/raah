// Tenancy middleware (F-04). The only way application code gets a database client:
//  - every connection runs as raah_app (no superuser, no BYPASSRLS), set at connection startup;
//  - every unit of work runs in a transaction that first sets app.company_id (transaction-local).
// RLS policies (migration 012) do the rest: with no tenant set, tenant tables return 0 rows.
import pg from 'pg';

const APP_ROLE = 'raah_app';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A pool whose every connection runs as `raah_app`, even when the URL's user is a superuser. */
export function createTenantPool(connectionString: string, opts: Omit<pg.PoolConfig, 'connectionString'> = {}): pg.Pool {
  const extra = `-c role=${APP_ROLE}`;
  const options = opts.options ? `${opts.options} ${extra}` : extra; // ours last so it wins
  return new pg.Pool({ ...opts, connectionString, options });
}

/** Run `fn` in a transaction scoped to `companyId`. Rolls back on error; never leaks the tenant to the pool. */
export async function withTenant<T>(pool: pg.Pool, companyId: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  if (typeof companyId !== 'string' || !UUID.test(companyId)) {
    throw new Error('withTenant: companyId must be a uuid');
  }
  const client = await pool.connect();
  let failed = false;
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.company_id', $1, true)", [companyId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      failed = true; // connection is unusable: destroy it rather than return it to the pool
    }
    throw err;
  } finally {
    client.release(failed ? true : undefined);
  }
}
