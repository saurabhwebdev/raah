import { describe, it, expect } from 'vitest';
import type { SmsProvider } from '../index';

/** Every SmsProvider adapter must pass this suite. */
export function smsProviderContract(name: string, make: () => SmsProvider): void {
  describe(`SmsProvider contract: ${name}`, () => {
    it('send resolves with a non-empty id', async () => {
      const r = await make().send('+919800000002', 'Your Raah code is 123456');
      expect(typeof r.id).toBe('string');
      expect(r.id.length).toBeGreaterThan(0);
    });

    it('rejects an empty recipient or body', async () => {
      const p = make();
      await expect(p.send('', 'hi')).rejects.toThrow();
      await expect(p.send('+919800000002', '')).rejects.toThrow();
    });
  });
}
