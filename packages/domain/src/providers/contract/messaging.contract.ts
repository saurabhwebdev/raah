import { describe, it, expect } from 'vitest';
import type { CallbackRequest, MessagingProvider } from '../index';

/** Every MessagingProvider adapter must pass this suite. */
export function messagingProviderContract(
  name: string,
  make: () => MessagingProvider,
  opts: { makeUnauthenticatedCallback?: () => CallbackRequest } = {},
): void {
  describe(`MessagingProvider contract: ${name}`, () => {
    it('send resolves with a non-empty message id and a status', async () => {
      const p = make();
      const r = await p.send('van_nearby', '+919800000001', { owner: 'Asha', minutes: '8' });
      expect(typeof r.id).toBe('string');
      expect(r.id.length).toBeGreaterThan(0);
      expect(['queued', 'sent']).toContain(r.status);
    });

    it('gives each send a distinct id', async () => {
      const p = make();
      const a = await p.send('van_nearby', '+919800000001', {});
      const b = await p.send('van_nearby', '+919800000001', {});
      expect(a.id).not.toBe(b.id);
    });

    it('rejects an empty template name or recipient', async () => {
      const p = make();
      await expect(p.send('', '+919800000001', {})).rejects.toThrow();
      await expect(p.send('van_nearby', '', {})).rejects.toThrow();
    });

    it('parseCallback returns null for a request it cannot understand', () => {
      const p = make();
      expect(
        p.parseCallback({ headers: {}, rawBody: '"not a callback"', body: 'not a callback' }),
      ).toBeNull();
    });

    if (opts.makeUnauthenticatedCallback) {
      it('parseCallback rejects an unsigned or tampered request', () => {
        const p = make();
        expect(p.parseCallback(opts.makeUnauthenticatedCallback!())).toBeNull();
      });
    }
  });
}
