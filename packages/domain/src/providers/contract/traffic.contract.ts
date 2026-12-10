import { describe, it, expect } from 'vitest';
import type { TrafficSource } from '../index';

/** Every TrafficSource adapter must pass this suite. */
export function trafficSourceContract(name: string, make: () => TrafficSource): void {
  describe(`TrafficSource contract: ${name}`, () => {
    const q = { zoneId: 'zone-1', vehicleClass: 'tempo', at: new Date('2026-03-02T04:30:00Z') };

    it('returns a positive finite factor (actual / free-flow) and a source', async () => {
      const r = await make().factor(q);
      expect(Number.isFinite(r.factor)).toBe(true);
      expect(r.factor).toBeGreaterThan(0);
      expect(r.source.length).toBeGreaterThan(0);
    });

    it('is deterministic for the same query', async () => {
      const p = make();
      expect(await p.factor(q)).toEqual(await p.factor(q));
    });
  });
}
