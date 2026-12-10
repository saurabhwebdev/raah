import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../../.claude/hooks/office-hook.sh', import.meta.url));
const run = (env: Record<string, string>) => {
  const t = Date.now();
  const r = spawnSync('bash', [script], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Edit' }),
    env: { PATH: process.env.PATH ?? '', HOME: '/tmp', ...env },
    timeout: 10_000,
  });
  return { code: r.status, ms: Date.now() - t };
};

describe('office hook script', () => {
  it('exits 0 quickly when the office server is down', () => {
    const r = run({ OFFICE_TOKEN: 'x'.repeat(20), OFFICE_URL: 'http://127.0.0.1:9' });
    expect(r.code).toBe(0);
    expect(r.ms).toBeLessThan(3000);
  });
  it('exits 0 when the URL does not resolve', () => {
    const r = run({ OFFICE_TOKEN: 'x'.repeat(20), OFFICE_URL: 'http://office.invalid:4300' });
    expect(r.code).toBe(0);
    expect(r.ms).toBeLessThan(3000);
  });
  it('exits 0 without a token (office not configured)', () => {
    expect(run({}).code).toBe(0);
  });
});
