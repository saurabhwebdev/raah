import { describe, it, expect } from 'vitest';
import type { Geocoder } from '../index';

/** Every Geocoder adapter must pass this suite. `known` is an address the adapter can resolve. */
export function geocoderContract(
  name: string,
  make: () => Geocoder,
  known: { address: string; pincode: string },
): void {
  describe(`Geocoder contract: ${name}`, () => {
    it('resolves a known address to a valid point with quality and source', async () => {
      const r = await make().geocode(known);
      expect(r).not.toBeNull();
      expect(r!.point.lat).toBeGreaterThanOrEqual(-90);
      expect(r!.point.lat).toBeLessThanOrEqual(90);
      expect(r!.point.lng).toBeGreaterThanOrEqual(-180);
      expect(r!.point.lng).toBeLessThanOrEqual(180);
      expect(['rooftop', 'street', 'area', 'pincode']).toContain(r!.quality);
      expect(r!.source.length).toBeGreaterThan(0);
    });

    it('returns null (does not throw) when nothing matches', async () => {
      expect(await make().geocode({ address: 'zzzz nowhere', pincode: '000000' })).toBeNull();
    });
  });
}
