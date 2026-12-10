// Fixed 60 s window per subject: 600/min per API key (any request), 120/min per user (writes only).
import { ApiError } from './errors';

export interface RateSubject {
  kind: 'api_key' | 'user';
  id: string;
  write: boolean;
}
export type Decision = { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number };

const WINDOW_MS = 60_000;
const LIMITS = { api_key: 600, user: 120 } as const;

export function createRateLimiter(opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  const windows = new Map<string, { start: number; count: number }>();
  let lastPrune = now();

  return {
    check(s: RateSubject): Decision {
      const limit = LIMITS[s.kind];
      const t = now();
      if (t - lastPrune > WINDOW_MS) {
        for (const [k, w] of windows) if (t - w.start >= WINDOW_MS) windows.delete(k);
        lastPrune = t;
      }
      if (s.kind === 'user' && !s.write) return { allowed: true, remaining: limit };
      const key = `${s.kind}:${s.id}`;
      let w = windows.get(key);
      if (!w || t - w.start >= WINDOW_MS) {
        w = { start: t, count: 0 };
        windows.set(key, w);
      }
      if (w.count >= limit) {
        const secs = Math.ceil((w.start + WINDOW_MS - t) / 1000);
        return { allowed: false, retryAfterSeconds: Math.min(60, Math.max(1, secs)) };
      }
      w.count++;
      return { allowed: true, remaining: limit - w.count };
    },
  };
}

/** Throws rate_limited (429) carrying details.retry_after_seconds; the HTTP layer sets Retry-After. */
export function enforceRateLimit(limiter: ReturnType<typeof createRateLimiter>, s: RateSubject): number {
  const d = limiter.check(s);
  if (!d.allowed) {
    throw new ApiError('rate_limited', 'Too many requests', { retry_after_seconds: d.retryAfterSeconds });
  }
  return d.remaining;
}
