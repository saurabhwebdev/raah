import { describe, expect, it } from 'vitest';
import { applyEvent, createState, setTitles, tick } from '../src/state.js';
import type { OfficeEvent } from '../src/events.js';

let n = 0;
const ev = (p: Partial<OfficeEvent>): OfficeEvent => ({
  ts: new Date(Date.parse('2026-12-10T10:00:00.000Z') + n++ * 1000).toISOString(),
  role: 'backend-dev',
  kind: 'PreToolUse',
  summary: 'x',
  demo: false,
  data: {},
  ...p,
});

describe('state reducer', () => {
  it('has all 21 agents idle at start, in four departments', () => {
    const s = createState();
    expect(Object.keys(s.agents)).toHaveLength(21);
    expect(new Set(Object.values(s.agents).map((a) => a.dept))).toEqual(
      new Set(['product', 'build', 'quality', 'release']),
    );
    expect(Object.values(s.agents).every((a) => a.status === 'idle')).toBe(true);
  });
  it('derives agent status and a plain-English detail line', () => {
    const s = createState();
    applyEvent(s, ev({ tool: 'Edit', file: 'apps/api/src/a.ts' }));
    expect(s.agents['backend-dev'].status).toBe('working');
    expect(s.agents['backend-dev'].detail).toBe('Editing a.ts');
    expect(s.agents['backend-dev'].files).toEqual(['apps/api/src/a.ts']);
    applyEvent(s, ev({ tool: 'Bash', data: { command: 'pnpm --filter api test' } }));
    expect(s.agents['backend-dev'].status).toBe('testing');
    applyEvent(s, ev({ role: 'reviewer-b', tool: 'Read' }));
    expect(s.agents['reviewer-b'].status).toBe('reviewing');
    applyEvent(s, ev({ role: 'devops', kind: 'Notification', data: { waiting: true } }));
    expect(s.agents['devops'].status).toBe('waiting');
    applyEvent(s, ev({ kind: 'Stop' }));
    expect(s.agents['backend-dev'].status).toBe('idle');
  });
  it('moves a ticket across the board and writes the card note and feed', () => {
    const s = createState();
    setTitles(s, [
      {
        id: 'F-02',
        name: 'Dev environment',
        week: 'week-1',
        number: 3,
        title: 'F-02: Dev environment',
        url: '',
        labels: [],
        state: 'open',
      },
    ]);
    applyEvent(
      s,
      ev({
        role: 'test-engineer',
        kind: 'RunnerPhase',
        summary: 'tests F-02',
        ticket: 'F-02',
        data: { phase: 'tests' },
      }),
    );
    expect(s.tickets['F-02'].stage).toBe('tests');
    expect(s.agents['test-engineer'].phase).toBe('tests');
    applyEvent(
      s,
      ev({
        role: 'devops',
        kind: 'RunnerPhase',
        summary: 'implement F-02',
        ticket: 'F-02',
        data: { phase: 'implement' },
      }),
    );
    expect(s.tickets['F-02'].stage).toBe('building');
    applyEvent(
      s,
      ev({ role: 'devops', kind: 'RunnerPhase', summary: 'Opened PR #37', ticket: 'F-02', data: { pr: 37 } }),
    );
    applyEvent(
      s,
      ev({
        role: 'reviewer-b',
        kind: 'RunnerPhase',
        summary: 'v',
        ticket: 'F-02',
        data: { pr: 37, verdict: 'changes', stage: 'review' },
      }),
    );
    expect(s.tickets['F-02']).toMatchObject({
      stage: 'review',
      pr: 37,
      note: 'Reviewer B asked for changes',
    });
    expect(s.feed[0].text).toBe('Reviewer B asked for changes on PR #37 · F-02 Dev environment');
    applyEvent(
      s,
      ev({
        role: 'release-guardian',
        kind: 'RunnerPhase',
        summary: 'Merged PR #37',
        ticket: 'F-02',
        data: { pr: 37, stage: 'merged' },
      }),
    );
    expect(s.tickets['F-02'].stage).toBe('merged');
    expect(s.today.merged).toBe(1);
    expect(s.tickets['F-02'].owners[0]).toBe('reviewer-b'); // release guardian does not take over ownership
  });
  it('counts test runs and finished agent runs today, and adds list-price usage per day', () => {
    const s = createState();
    applyEvent(s, ev({ kind: 'PostToolUse', data: { tests: { passed: 3, failed: 0 } } }));
    applyEvent(
      s,
      ev({
        kind: 'RunnerPhase',
        summary: 'Finished implement F-02',
        data: { phase: 'implement', cost_usd: 1.5 },
      }),
    );
    applyEvent(
      s,
      ev({ kind: 'RunnerPhase', summary: 'Finished tests F-02', data: { phase: 'tests', cost_usd: 2.25 } }),
    );
    expect(s.today).toMatchObject({ testRuns: 1, agentRuns: 2 });
    expect(s.spend.today).toBe(3.75);
    expect(s.agents['backend-dev'].status).toBe('idle');
  });
  it('keeps only the last 20 actions, newest first', () => {
    const s = createState();
    for (let i = 0; i < 25; i++) applyEvent(s, ev({ tool: 'Edit', file: `f${i}.ts` }));
    expect(s.agents['backend-dev'].actions).toHaveLength(20);
    expect(s.agents['backend-dev'].actions[0].text).toBe('Editing f24.ts');
  });
  it('goes idle after 5 quiet minutes but keeps "waiting on you"', () => {
    const s = createState();
    applyEvent(s, ev({ tool: 'Edit', ts: '2026-12-10T10:00:00.000Z' }));
    applyEvent(
      s,
      ev({ role: 'devops', kind: 'Notification', data: { waiting: true }, ts: '2026-12-10T10:00:00.000Z' }),
    );
    expect(tick(s, Date.parse('2026-12-10T10:06:00.000Z'))).toBe(true);
    expect(s.agents['backend-dev'].status).toBe('idle');
    expect(s.agents['devops'].status).toBe('waiting');
  });
  it('ignores unknown roles', () => {
    const s = createState();
    applyEvent(s, ev({ role: 'intruder' }));
    expect(s.agents['intruder']).toBeUndefined();
  });
});
