// domain.transition (F-07): the one way a business row changes status. Runs on the caller's tenant
// transaction (never BEGIN/COMMIT here), so the status update, the events row and the queued side
// effects commit or roll back together. Allowed moves come from status_transitions, never from code.
// See docs/build-pack/03-state-machines.md.
import type { TenantClient } from '../../db/src/tenancy';

export type ActorType = 'user' | 'driver' | 'api_key' | 'system';
export interface Actor {
  type: ActorType;
  id?: string;
  role: string;
}
export interface SideEffect {
  name: string;
  data?: Record<string, unknown>;
}
export interface TransitionInput {
  entity: string;
  id: string;
  to: string;
  actor: Actor;
  reason?: string;
  occurredAt?: Date;
  idempotencyKey?: string;
  sideEffects?: SideEffect[];
}
export interface TransitionResult {
  from: string;
  to: string;
  eventId: string;
}
/** Sends a job on the caller's transaction (pg-boss: see pgBossQueue). */
export interface JobQueue {
  send(tx: TenantClient, name: string, data: Record<string, unknown>): Promise<unknown>;
}

export class TransitionError extends Error {
  constructor(
    public readonly code: 'invalid_transition' | 'not_found',
    public readonly status: 409 | 404,
    message: string,
  ) {
    super(message);
    this.name = 'TransitionError';
  }
}

// Entity name -> table. Identifiers cannot be bound parameters, so this is a fixed allow-list of
// tables that carry a `status` column; which transitions are legal stays in status_transitions.
const TABLES: Record<string, string> = {
  order: 'orders',
  order_line: 'order_lines',
  plan_run: 'plan_runs',
  trip: 'trips',
  stop: 'stops',
  payment: 'payments',
  cash_handover: 'cash_handovers',
};

/**
 * Adapter for pg-boss: `boss.send(name, data, { db })` where db runs on the same transaction.
 * `boss` is typed structurally so this package does not depend on pg-boss directly.
 */
export function pgBossQueue(boss: {
  send(
    name: string,
    data: object,
    options: { db: { executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }> } },
  ): Promise<unknown>;
}): JobQueue {
  return {
    send: (tx, name, data) =>
      boss.send(name, data, {
        db: {
          executeSql: async (text, values) => ({ rows: (await tx.query(text, values as unknown[])).rows }),
        },
      }),
  };
}

export async function transition(
  tx: TenantClient,
  input: TransitionInput,
  deps: { queue?: JobQueue } = {},
): Promise<TransitionResult> {
  const { entity, id, to, actor } = input;
  const table = Object.hasOwn(TABLES, entity) ? TABLES[entity] : undefined;
  if (!table) throw new TransitionError('invalid_transition', 409, `unknown entity '${entity}'`);
  if (input.sideEffects?.length && !deps.queue) {
    throw new Error('transition: sideEffects given but no job queue configured');
  }

  // Lock the row: a concurrent transition waits, then sees the new status and is rejected.
  const cur = await tx.query(`SELECT company_id, status FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
  if (cur.rowCount === 0) throw new TransitionError('not_found', 404, `${entity} ${id} not found`);
  const { company_id: companyId, status: from } = cur.rows[0] as { company_id: string; status: string };

  // A company row for the same move overrides the global default (even with empty roles).
  const rule = await tx.query(
    `SELECT roles FROM status_transitions
      WHERE entity = $1 AND from_code = $2 AND to_code = $3 AND (company_id IS NULL OR company_id = $4)
      ORDER BY company_id NULLS LAST LIMIT 1`,
    [entity, from, to, companyId],
  );
  const roles = rule.rows[0]?.roles as string[] | undefined;
  if (!roles || !roles.includes(actor.role)) {
    throw new TransitionError(
      'invalid_transition',
      409,
      `${entity} cannot move ${from} -> ${to} for role '${actor.role}'`,
    );
  }

  await tx.query(`UPDATE ${table} SET status = $2 WHERE id = $1`, [id, to]);

  const data: Record<string, unknown> = { from, to };
  if (input.reason !== undefined) data.reason = input.reason;
  const ev = await tx.query(
    `INSERT INTO events (company_id, occurred_at, actor_type, actor_id, entity_type, entity_id, event_type, data, idempotency_key)
     VALUES ($1, COALESCE($2::timestamptz, now()), $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [
      companyId,
      input.occurredAt ?? null,
      actor.type,
      actor.id ?? null,
      entity,
      id,
      `${entity}.${to}`,
      JSON.stringify(data),
      input.idempotencyKey ?? null,
    ],
  );

  for (const fx of input.sideEffects ?? []) {
    await deps.queue!.send(tx, fx.name, { ...(fx.data ?? {}), company_id: companyId });
  }
  return { from, to, eventId: ev.rows[0].id as string };
}
