import { describe, expect, it } from 'vitest';
import { applyEvent, createState, tick } from '../src/state.js';
import type { OfficeEvent } from '../src/events.js';

const ev = (p: Partial<OfficeEvent>): OfficeEvent => ({
  ts: '2026-12-10T10:00:00.000Z',
  role: 'backend-dev',
  kind: 'PreToolUse',
  summary: 'x',
  demo: false,
  data: {},
  ...p,
});

describe('state reducer', () => {
  it('has all 21 agents idle at start', () => {
    const s = createState();
    expect(Object.keys(s.agents)).toHaveLength(21);
    expect(Object.values(s.agents).every((a) => a.status === 'idle')).toBe(true);
  });
  it('derives status from the tool and command', () => {
    const s = createState();
    applyEvent(s, ev({ tool: 'Edit', file: 'a.ts', summary: 'Editing a.ts' }));
    expect(s.agents['backend-dev'].status).toBe('coding');
    expect(s.agents['backend-dev'].files).toEqual(['a.ts']);
    applyEvent(s, ev({ tool: 'Bash', data: { command: 'pnpm --filter api test' } }));
    expect(s.agents['backend-dev'].status).toBe('testing');
    applyEvent(s, ev({ role: 'reviewer-b', tool: 'Read' }));
    expect(s.agents['reviewer-b'].status).toBe('reviewing');
    applyEvent(s, ev({ role: 'devops', kind: 'Notification', data: { waiting: true } }));
    expect(s.agents['devops'].status).toBe('waiting');
    applyEvent(s, ev({ kind: 'Stop' }));
    expect(s.agents['backend-dev'].status).toBe('idle');
  });
  it('keeps only the last 20 actions, newest first', () => {
    const s = createState();
    for (let i = 0; i < 25; i++) applyEvent(s, ev({ summary: `step ${i}` }));
    expect(s.agents['backend-dev'].actions).toHaveLength(20);
    expect(s.agents['backend-dev'].actions[0].summary).toBe('step 24');
  });
  it('walks a dev to the review room when a PR is opened, then back', () => {
    const s = createState();
    const t = Date.parse('2026-12-10T10:00:00.000Z');
    applyEvent(s, ev({ tool: 'Bash', data: { command: 'gh pr create --fill' } }), t);
    expect(s.agents['backend-dev'].visiting).toBe('review');
    tick(s, t + 60_000);
    expect(s.agents['backend-dev'].visiting).toBeUndefined();
  });
  it('goes idle after 5 quiet minutes', () => {
    const s = createState();
    applyEvent(s, ev({ tool: 'Edit' }));
    expect(tick(s, Date.parse('2026-12-10T10:06:00.000Z'))).toBe(true);
    expect(s.agents['backend-dev'].status).toBe('idle');
  });
  it('ignores unknown roles', () => {
    const s = createState();
    applyEvent(s, ev({ role: 'intruder' }));
    expect(s.agents['intruder']).toBeUndefined();
  });
});

describe('spend', () => {
  it('adds up list-price cost per day', () => {
    const s = createState();
    applyEvent(s, ev({ data: { cost_usd: 1.5 } }));
    applyEvent(s, ev({ data: { cost_usd: 2.25 } }));
    expect(s.spend.today).toBe(3.75);
    applyEvent(s, ev({ ts: '2026-12-11T00:01:00.000Z', data: { cost_usd: 1 } }));
    expect(s.spend.today).toBe(1);
  });
});
