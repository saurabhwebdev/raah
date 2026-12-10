// F-09: 600 req/min per API key, 120 req/min per user for writes; Retry-After on 429.
// Contract for src/conventions/rate-limit.ts:
//   createRateLimiter({ now: () => number /* ms */ }) -> { check(subject) -> Decision }
//   subject = { kind: 'api_key' | 'user', id: string, write: boolean }
//   Decision = { allowed: true, remaining: number } | { allowed: false, retryAfterSeconds: number }  (integer >= 1)
//   Window: 60 s. API keys: any request counts (600). Users: only writes count (120); reads are not limited here.
import { describe, expect, it } from 'vitest';
import { createRateLimiter } from '../../src/conventions/rate-limit';

const setup = () => {
  let t = 1_000_000;
  const rl = createRateLimiter({ now: () => t });
  return { rl, advance: (ms: number) => (t += ms) };
};

describe('rate limiting', () => {
  it('allows 600 requests per minute per API key then blocks with Retry-After', () => {
    const { rl, advance } = setup();
    for (let i = 0; i < 600; i++)
      expect(rl.check({ kind: 'api_key', id: 'k1', write: false }).allowed).toBe(true);
    const d = rl.check({ kind: 'api_key', id: 'k1', write: false });
    expect(d.allowed).toBe(false);
    if (!d.allowed) {
      expect(Number.isInteger(d.retryAfterSeconds)).toBe(true);
      expect(d.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(d.retryAfterSeconds).toBeLessThanOrEqual(60);
    }
    advance(61_000);
    expect(rl.check({ kind: 'api_key', id: 'k1', write: false }).allowed).toBe(true);
  });

  it('limits users to 120 writes per minute', () => {
    const { rl } = setup();
    for (let i = 0; i < 120; i++)
      expect(rl.check({ kind: 'user', id: 'u1', write: true }).allowed).toBe(true);
    expect(rl.check({ kind: 'user', id: 'u1', write: true }).allowed).toBe(false);
  });

  it('does not count user reads against the write budget', () => {
    const { rl } = setup();
    for (let i = 0; i < 500; i++)
      expect(rl.check({ kind: 'user', id: 'u1', write: false }).allowed).toBe(true);
    expect(rl.check({ kind: 'user', id: 'u1', write: true }).allowed).toBe(true);
  });

  it('keeps subjects independent', () => {
    const { rl } = setup();
    for (let i = 0; i < 121; i++) rl.check({ kind: 'user', id: 'u1', write: true });
    expect(rl.check({ kind: 'user', id: 'u2', write: true }).allowed).toBe(true);
    expect(rl.check({ kind: 'api_key', id: 'u1', write: true }).allowed).toBe(true);
  });

  it('reports remaining budget', () => {
    const { rl } = setup();
    const d = rl.check({ kind: 'user', id: 'u1', write: true });
    expect(d).toEqual({ allowed: true, remaining: 119 });
  });
});
