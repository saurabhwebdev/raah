import { describe, it, expect } from 'vitest';
import { ConsoleMessagingProvider, ConsoleSmsProvider } from './index';
import type { Geocoder, TrafficSource } from './index';
import { messagingProviderContract } from './contract/messaging.contract';
import { smsProviderContract } from './contract/sms.contract';
import { geocoderContract } from './contract/geocoder.contract';
import { trafficSourceContract } from './contract/traffic.contract';

const quiet = { log: () => {} };

messagingProviderContract('console', () => new ConsoleMessagingProvider(quiet));
smsProviderContract('console', () => new ConsoleSmsProvider(quiet));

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
trafficSourceContract(
  'reference fake',
  (): TrafficSource => ({ factor: async () => ({ factor: 1.3, source: 'configured' }) }),
);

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
    const p = new ConsoleSmsProvider(quiet);
    const r = await p.send('+919800000002', 'code 111111');
    expect(p.sent).toEqual([{ id: r.id, to: '+919800000002', body: 'code 111111' }]);
  });

  it('exposes a fixed OTP for dev and tests', () => {
    expect(new ConsoleSmsProvider(quiet).fixedOtp).toMatch(/^\d{6}$/);
    expect(new ConsoleSmsProvider({ ...quiet, fixedOtp: '654321' }).fixedOtp).toBe('654321');
  });
});
