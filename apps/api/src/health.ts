export type Probe = () => Promise<unknown>;
export type Probes = Record<'db' | 'osrm' | 'vroom' | 'storage', Probe>;
export type Check = { ok: boolean };
export type HealthResult = {
  status: 'ok' | 'error';
  checks: Record<keyof Probes, Check>;
};

/** Runs every probe; never exposes error text (it may contain connection strings). */
export async function checkHealth(probes: Probes): Promise<HealthResult> {
  const names = Object.keys(probes) as (keyof Probes)[];
  const results = await Promise.all(
    names.map(async (n) => {
      try {
        await probes[n]();
        return [n, { ok: true }] as const;
      } catch {
        return [n, { ok: false }] as const;
      }
    }),
  );
  const checks = Object.fromEntries(results) as HealthResult['checks'];
  return { status: results.every(([, c]) => c.ok) ? 'ok' : 'error', checks };
}
