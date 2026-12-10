// Tenancy middleware (F-04). The only way application code gets a database client:
//  - the pool logs in as a LOGIN role that is only a member of raah_app (no superuser, no BYPASSRLS,
//    owns no tables) and every connection also runs `role=raah_app`; this is verified on every transaction;
//  - every unit of work runs in a transaction that first sets app.company_id (transaction-local);
//  - the handle returned by createTenantPool exposes no raw query()/connect().
// RLS policies (migration 012) do the rest: with no tenant set, tenant tables return 0 rows.
import pg from 'pg';

const APP_ROLE = 'raah_app';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The only thing `fn` gets: queries, and only while the transaction is open. */
export interface TenantClient {
  query: pg.PoolClient['query'];
}

export interface TenantPool {
  withTenant<T>(companyId: string, fn: (client: TenantClient) => Promise<T>): Promise<T>;
  end(): Promise<void>;
}

// One round trip: sets the tenant and reports whether the login identity could escape RLS.
const BEGIN_SQL = `SELECT set_config('app.company_id', $1, true),
  current_user::text AS cu,
  EXISTS (SELECT 1 FROM pg_roles r WHERE pg_has_role(session_user, r.oid, 'MEMBER') AND (r.rolsuper OR r.rolbypassrls)) AS bypass,
  EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname IN ('public', 'auth') AND c.relkind IN ('r', 'p')
             AND pg_has_role(session_user, c.relowner, 'MEMBER')) AS owns`;

/**
 * A pool whose connections log in as `connectionString`'s user and run as `raah_app`.
 * That user MUST be a LOGIN role that is only a member of raah_app: a superuser, BYPASSRLS or table-owner
 * login could `SET ROLE NONE` out of RLS, so withTenant refuses to run (and destroys the connection).
 */
export function createTenantPool(
  connectionString: string,
  opts: Omit<pg.PoolConfig, 'connectionString' | 'options'> = {},
): TenantPool {
  // pg merges URL parameters over the config object: an `options` parameter would silently drop our role.
  if (new URL(connectionString).searchParams.has('options') || 'options' in opts) {
    throw new Error('createTenantPool: the connection string / config must not set `options`');
  }
  const pool = new pg.Pool({ ...opts, connectionString, options: `-c role=${APP_ROLE}` });
  pool.on('error', () => {}); // idle client errors must not crash the process; the client is dropped

  return {
    async withTenant<T>(companyId: string, fn: (client: TenantClient) => Promise<T>): Promise<T> {
      if (typeof companyId !== 'string' || !UUID.test(companyId)) {
        throw new Error('withTenant: companyId must be a uuid');
      }
      const client = await pool.connect();
      let destroy = false;
      let open = false;
      try {
        await client.query('BEGIN');
        open = true;
        const g = (await client.query(BEGIN_SQL, [companyId])).rows[0];
        if (g.cu !== APP_ROLE || g.bypass || g.owns) {
          destroy = true;
          throw new Error(
            `withTenant: refusing to run: login role must be a plain member of ${APP_ROLE} (not superuser, BYPASSRLS or table owner)`,
          );
        }
        const scoped: TenantClient = {
          query: ((...args: unknown[]) =>
            open
              ? (client.query as (...a: unknown[]) => unknown)(...args)
              : Promise.reject(new Error('withTenant: transaction has ended'))) as pg.PoolClient['query'],
        };
        const result = await fn(scoped);
        let post: { cu: string; tenant: string | null };
        try {
          post = (
            await client.query(
              "SELECT current_user::text AS cu, current_setting('app.company_id', true) AS tenant",
            )
          ).rows[0];
        } catch {
          // an aborted transaction rejects every statement: fn swallowed an error, nothing can be committed
          throw new Error(
            'withTenant: transaction was rolled back (a statement failed and the error was swallowed)',
          );
        }
        if (post.cu !== APP_ROLE) {
          destroy = true; // fn changed the session role: never return this connection to the pool
          throw new Error(`withTenant: role changed to ${post.cu} inside the transaction`);
        }
        if (post.tenant !== companyId) {
          throw new Error('withTenant: app.company_id was changed inside the transaction');
        }
        const done = await client.query('COMMIT');
        open = false;
        if ((done as unknown as { command: string }).command !== 'COMMIT') {
          throw new Error(
            'withTenant: transaction was rolled back (a statement failed and the error was swallowed)',
          );
        }
        return result;
      } catch (err) {
        open = false;
        try {
          await client.query('ROLLBACK');
        } catch {
          destroy = true; // connection is unusable
        }
        throw err;
      } finally {
        open = false;
        if (!destroy) {
          try {
            await client.query('DISCARD ALL'); // clear any session-level state (e.g. set_config(..., false))
            // DISCARD ALL runs SET SESSION AUTHORIZATION DEFAULT, which also drops the startup `role=raah_app`
            await client.query(`SET ROLE ${APP_ROLE}`);
          } catch {
            destroy = true;
          }
        }
        client.release(destroy ? true : undefined);
      }
    },
    end: () => pool.end(),
  };
}
