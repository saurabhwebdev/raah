import type { OfficeEvent } from './events.js';
import type { DecisionInfo } from './state.js';

/**
 * Demo mode: replays a realistic day so the command centre looks alive before (or between) real runs.
 * Events use the same shapes as the agent runner and Claude Code hooks. Clearly labelled DEMO in the UI;
 * demo events are kept in a separate state and never stored.
 */
type Data = Record<string, unknown>;
type Step = {
  role: string;
  summary: string;
  ticket?: string;
  kind?: string;
  tool?: string;
  file?: string;
  data?: Data;
};

const phase = (role: string, ph: string, ticket: string, pr?: number): Step => ({
  role,
  ticket,
  kind: 'RunnerPhase',
  summary: `${ph} ${ticket}`,
  data: { phase: ph, ...(pr ? { pr } : {}) },
});
const done = (role: string, ph: string, ticket: string): Step => ({
  role,
  ticket,
  kind: 'RunnerPhase',
  summary: `Finished ${ph} ${ticket}`,
  data: { phase: ph, cost_usd: 0.4 },
});
const tool = (role: string, ticket: string, t: string, arg: string, data: Data = {}): Step => ({
  role,
  ticket,
  kind: 'PreToolUse',
  tool: t,
  summary: t,
  ...(t === 'Bash' ? { data: { command: arg, ...data } } : { file: arg, data }),
});
const runner = (role: string, summary: string, ticket: string, data: Data): Step => ({
  role,
  ticket,
  kind: 'RunnerPhase',
  summary,
  data,
});

// Seeded immediately so every column has something; then the loop moves tickets along.
const SEED: Step[] = [
  runner('release-guardian', 'Merged PR #34', 'F-01', { pr: 34, stage: 'merged' }),
  runner('release-guardian', 'Merged PR #36', 'M-15', { pr: 36, stage: 'merged' }),
  phase('integrations-dev', 'implement', 'M-05'),
  tool('integrations-dev', 'M-05', 'Edit', 'packages/providers/src/geocoder/chain.ts'),
  phase('reviewer-b', 'review1', 'F-02', 37),
  runner('reviewer-a', 'Reviewer verdict', 'F-02', { pr: 37, verdict: 'changes', stage: 'review' }),
  phase('test-engineer', 'tests', 'F-03'),
  tool('test-engineer', 'F-03', 'Edit', 'packages/db/test/migrations.test.ts'),
  runner('devops', 'Waiting for checks', 'M-09', { pr: 39, stage: 'checks' }),
];

const LOOP: Step[] = [
  tool('test-engineer', 'F-03', 'Bash', 'pnpm --filter @raah/db test', { tests: { passed: 0, failed: 7 } }),
  done('test-engineer', 'tests', 'F-03'),
  phase('architect', 'implement', 'F-03'),
  tool('architect', 'F-03', 'Edit', 'packages/db/migrations/0001_init.sql'),
  phase('devops', 'fix-review1', 'F-02', 37),
  tool('devops', 'F-02', 'Edit', 'docker-compose.yml'),
  tool('integrations-dev', 'M-05', 'Bash', 'pnpm --filter @raah/providers test', {
    tests: { passed: 31, failed: 0 },
  }),
  done('integrations-dev', 'implement', 'M-05'),
  runner('integrations-dev', 'Opened PR #42', 'M-05', { pr: 42 }),
  phase('reviewer-a', 'review1', 'M-05', 42),
  tool('reviewer-a', 'M-05', 'Bash', 'gh pr diff 42'),
  tool('architect', 'F-03', 'Bash', 'pnpm --filter @raah/db test', { tests: { passed: 7, failed: 0 } }),
  done('devops', 'fix-review1', 'F-02'),
  phase('reviewer-a', 'review2', 'F-02', 37),
  runner('reviewer-a', 'Reviewer verdict', 'F-02', { pr: 37, verdict: 'approve', stage: 'review' }),
  runner('reviewer-b', 'Reviewer verdict', 'F-02', { pr: 37, verdict: 'approve', stage: 'review' }),
  runner('devops', 'Waiting for checks', 'F-02', { pr: 37, stage: 'checks' }),
  runner('release-guardian', 'Merged PR #39', 'M-09', { pr: 39, stage: 'merged' }),
  phase('reviewer-b', 'review1', 'M-05', 42),
  runner('reviewer-b', 'Reviewer verdict', 'M-05', { pr: 42, verdict: 'approve', stage: 'review' }),
  runner('reviewer-a', 'Reviewer verdict', 'M-05', { pr: 42, verdict: 'approve', stage: 'review' }),
  runner('integrations-dev', 'Waiting for checks', 'M-05', { pr: 42, stage: 'checks' }),
  {
    role: 'product-manager',
    ticket: 'M-13',
    kind: 'Notification',
    summary: 'Needs a decision',
    data: { waiting: true },
  },
  runner('release-guardian', 'Merged PR #37', 'F-02', { pr: 37, stage: 'merged' }),
  phase('test-engineer', 'tests', 'F-04'),
  tool('test-engineer', 'F-04', 'Edit', 'apps/api/test/tenancy.test.ts'),
  runner('release-guardian', 'Merged PR #42', 'M-05', { pr: 42, stage: 'merged' }),
];

export const DEMO_DECISION: DecisionInfo = {
  number: 0,
  title: 'DEMO · Decision needed: SMS provider for driver login codes',
  url: '#',
  labels: ['decision-needed'],
  state: 'open',
  question: 'Which SMS provider should send driver login codes? (demo example)',
  options: [
    '**MSG91**: Indian, DLT support, lowest cost per OTP',
    '**Twilio**: global and simple, costlier in India',
    '**Gupshup SMS**: same vendor as a possible WhatsApp provider',
  ],
  recommendation: 'MSG91, because DLT registration is straightforward and cost per OTP is lowest. (demo)',
};

export class DemoSimulator {
  private i = 0;
  private timer?: NodeJS.Timeout;
  constructor(
    private emit: (ev: OfficeEvent) => void,
    private intervalMs = 2500,
  ) {}
  start() {
    if (this.timer) return;
    const now = Date.now();
    SEED.forEach((s, k) => this.emitStep(s, new Date(now - (SEED.length - k) * 90_000)));
    this.timer = setInterval(() => this.step(), this.intervalMs);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
  get running() {
    return !!this.timer;
  }
  step() {
    this.emitStep(LOOP[this.i % LOOP.length], new Date());
    this.i++;
  }
  private emitStep(s: Step, at: Date) {
    this.emit({
      ts: at.toISOString(),
      role: s.role,
      kind: s.kind ?? 'PreToolUse',
      summary: s.summary,
      demo: true,
      tool: s.tool,
      file: s.file,
      ticket: s.ticket,
      session: 'demo',
      data: s.data ?? {},
    });
  }
}
