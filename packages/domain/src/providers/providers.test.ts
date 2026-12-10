import { describe, it, expect } from 'vitest';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { ConsoleMessagingProvider, ConsoleSmsProvider } from './index';
import type { Geocoder, MessagingProvider, TrafficSource } from './index';
import { messagingProviderContract } from './contract/messaging.contract';
import { smsProviderContract } from './contract/sms.contract';
import { geocoderContract } from './contract/geocoder.contract';
import { trafficSourceContract } from './contract/traffic.contract';

const quiet = { log: () => {} };

messagingProviderContract('console', () => new ConsoleMessagingProvider(quiet));
smsProviderContract('console', () => new ConsoleSmsProvider({ logger: quiet }));

// Reference signed-callback adapter: shows what real BSP adapters must do (verify HMAC over rawBody).
const SECRET = 'test-secret';
const sign = (raw: string) => createHmac('sha256', SECRET).update(raw).digest('hex');
const signedFake = (): MessagingProvider => ({
  send: (t, to) =>
    t && to ? Promise.resolve({ id: randomUUID(), status: 'queued' }) : Promise.reject(new Error('bad')),
  parseCallback: (req) => {
    const raw = typeof req.rawBody === 'string' ? req.rawBody : Buffer.from(req.rawBody).toString('utf8');
    const got = Buffer.from(req.headers['x-signature'] ?? '', 'hex');
    const want = Buffer.from(sign(raw), 'hex');
    if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
    const b = JSON.parse(raw) as { id: string; status: 'delivered' };
    return { id: b.id, status: b.status, raw: b };
  },
});
messagingProviderContract('signed reference fake', signedFake, {
  makeUnauthenticatedCallback: () => {
    const rawBody = JSON.stringify({ id: 'm1', status: 'delivered' });
    return { headers: { 'x-signature': 'deadbeef' }, rawBody, body: JSON.parse(rawBody) };
  },
});

// Reference fakes keep the Geocoder/TrafficSource contracts honest until real adapters exist.
geocoderContract(
  'reference fake',
  (): Geocoder => ({
    geocode: async ({ pincode }) =>
      pincode === '411001'
        ? { point: { lat: 18.5204, lng: 73.8567 }, quality: 'pincode', source: 'fake' }
        : null,
  }),
  { address: 'FC Road', pincode: '411001' },
);
trafficSourceContract('reference fake', (): TrafficSource => ({
  factor: async () => ({ factor: 1.3, source: 'configured' }),
}));

describe('ConsoleMessagingProvider recording', () => {
  it('records each message for assertions and logs it', async () => {
    const lines: string[] = [];
    const p = new ConsoleMessagingProvider({ log: (l: string) => lines.push(l) });
    const r = await p.send('van_nearby', '+919800000001', { owner: 'Asha' });
    expect(p.sent).toHaveLength(1);
    expect(p.sent[0]).toMatchObject({
      id: r.id,
      template: 'van_nearby',
      to: '+919800000001',
      variables: { owner: 'Asha' },
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('van_nearby');
  });

  it('clear() empties the record; failed sends are not recorded', async () => {
    const p = new ConsoleMessagingProvider(quiet);
    await p.send('t', '+919800000001', {});
    p.clear();
    expect(p.sent).toEqual([]);
    await expect(p.send('', '+919800000001', {})).rejects.toThrow();
    expect(p.sent).toEqual([]);
  });

  it('returns a copy so callers cannot mutate the record', async () => {
    const p = new ConsoleMessagingProvider(quiet);
    await p.send('t', '+919800000001', {});
    (p.sent as unknown[]).length = 0;
    expect(p.sent).toHaveLength(1);
  });
});

describe('ConsoleSmsProvider recording', () => {
  it('records sms for assertions', async () => {
    const p = new ConsoleSmsProvider({ logger: quiet });
    const r = await p.send('+919800000002', 'code 111111');
    expect(p.sent).toEqual([{ id: r.id, to: '+919800000002', body: 'code 111111' }]);
  });

  it('logs each sms through a class-based logger', async () => {
    class L {
      lines: string[] = [];
      log(l: string) {
        this.lines.push(l);
      }
    }
    const logger = new L();
    await new ConsoleSmsProvider({ logger }).send('+919800000002', 'code 111111');
    expect(logger.lines).toHaveLength(1);
    expect(logger.lines[0]).toContain('+919800000002');
  });

  it('exposes a fixed OTP for dev and tests', () => {
    expect(new ConsoleSmsProvider({ logger: quiet }).fixedOtp).toMatch(/^\d{6}$/);
    expect(new ConsoleSmsProvider({ logger: quiet, fixedOtp: '654321' }).fixedOtp).toBe('654321');
  });
});

describe('ConsoleMessagingProvider.parseCallback', () => {
  const p = new ConsoleMessagingProvider(quiet);
  const cb = (body: unknown) => p.parseCallback({ headers: {}, rawBody: JSON.stringify(body), body });

  it('parses a valid body into { id, status, raw }', () => {
    const body = { id: 'm1', status: 'delivered' };
    expect(cb(body)).toEqual({ id: 'm1', status: 'delivered', raw: body });
  });

  it('rejects unknown status, empty or missing id, and null', () => {
    expect(cb({ id: 'm1', status: 'bogus' })).toBeNull();
    expect(cb({ id: '', status: 'sent' })).toBeNull();
    expect(cb({ status: 'sent' })).toBeNull();
    expect(cb({ id: 'm1' })).toBeNull();
    expect(cb(null)).toBeNull();
  });
});
