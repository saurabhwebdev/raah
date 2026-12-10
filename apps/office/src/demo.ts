import type { OfficeEvent } from './events.js';
import type { DecisionInfo } from './state.js';

/** Scripted, realistic-looking activity so the office looks alive before the real agents start. Clearly DEMO. */
type Step = [
  role: string,
  summary: string,
  extra?: Partial<OfficeEvent> & {
    command?: string;
    tests?: { passed: number; failed: number };
    handoffTo?: string;
    waiting?: boolean;
  },
];

const SCRIPT: Step[] = [
  ['orchestrator', 'Picking next ticket: F-04 Tenancy middleware', { ticket: 'F-04' }],
  ['product-manager', 'Tightening acceptance criteria for F-04', { ticket: 'F-04' }],
  [
    'architect',
    'Reading 02-schema.sql (RLS policies)',
    { tool: 'Read', file: 'docs/build-pack/02-schema.sql', ticket: 'F-04' },
  ],
  [
    'test-engineer',
    'Editing apps/api/test/tenancy.test.ts',
    { tool: 'Edit', file: 'apps/api/test/tenancy.test.ts', ticket: 'F-04' },
  ],
  [
    'test-engineer',
    '$ pnpm --filter api test tenancy',
    {
      tool: 'Bash',
      command: 'pnpm --filter api test tenancy',
      tests: { passed: 0, failed: 6 },
      ticket: 'F-04',
    },
  ],
  [
    'backend-dev',
    'Editing apps/api/src/db/tenant.ts',
    { tool: 'Edit', file: 'apps/api/src/db/tenant.ts', ticket: 'F-04', branch: 'feat/F-04-tenancy' },
  ],
  [
    'web-dev',
    'Editing apps/web/src/layout/AppShell.tsx',
    { tool: 'Edit', file: 'apps/web/src/layout/AppShell.tsx', ticket: 'F-10', branch: 'feat/F-10-web-shell' },
  ],
  [
    'optimisation-engineer',
    'Reading poc/routing/realistic.py',
    { tool: 'Read', file: 'poc/routing/realistic.py' },
  ],
  [
    'backend-dev',
    '$ pnpm --filter api test',
    { tool: 'Bash', command: 'pnpm --filter api test', tests: { passed: 42, failed: 0 }, ticket: 'F-04' },
  ],
  [
    'devops',
    'Editing .github/workflows/ci.yml',
    { tool: 'Edit', file: '.github/workflows/ci.yml', ticket: 'F-01' },
  ],
  ['qa-lead', 'Mapping F-04 criteria to tests', { ticket: 'F-04' }],
  [
    'backend-dev',
    '$ gh pr create --title "F-04: Tenancy middleware"',
    { tool: 'Bash', command: 'gh pr create --title "F-04: Tenancy middleware"', ticket: 'F-04' },
  ],
  [
    'reviewer-a',
    'Reviewing PR #33 (correctness, tests)',
    { tool: 'Bash', command: 'gh pr diff 33', ticket: 'F-04' },
  ],
  [
    'reviewer-b',
    'Reviewing PR #33 (RLS, tenancy)',
    { tool: 'Bash', command: 'gh pr diff 33', ticket: 'F-04' },
  ],
  ['security', 'Checking set_config per transaction', { tool: 'Grep', ticket: 'F-04' }],
  [
    'integrations-dev',
    'Editing packages/providers/src/geocoder/google.ts',
    { tool: 'Edit', file: 'packages/providers/src/geocoder/google.ts', ticket: 'M-14' },
  ],
  ['india-distribution-expert', 'Reviewing credit policy defaults', { ticket: 'M-13' }],
  ['ux-designer', 'Speccing W4 depot screen states', { ticket: 'M-02' }],
  ['mobile-dev', 'Reading 04-api.md (sync contract)', { tool: 'Read', file: 'docs/build-pack/04-api.md' }],
  [
    'performance',
    '$ EXPLAIN ANALYZE outlets near depot',
    { tool: 'Bash', command: "psql -c 'EXPLAIN ANALYZE ...'" },
  ],
  ['integrations-dev', 'Needs a decision: which SMS provider?', { waiting: true, ticket: 'M-15' }],
  ['reviewer-a', 'Approved PR #33', { ticket: 'F-04' }],
  ['reviewer-b', 'Approved PR #33', { ticket: 'F-04' }],
  [
    'release-guardian',
    '$ gh pr merge 33 --squash',
    { tool: 'Bash', command: 'gh pr merge 33 --squash', ticket: 'F-04' },
  ],
  ['docs-writer', 'Editing docs/build-pack/04-api.md', { tool: 'Edit', file: 'docs/build-pack/04-api.md' }],
  [
    'red-team',
    'Trying cross-tenant read on /api/v1/outlets',
    { tool: 'Bash', command: "curl -H 'X-Company-Id: other' ..." },
  ],
  ['support', 'Triaging: import fails on Tally CSV', {}],
  ['backend-dev', 'Finished', { kind: 'Stop' }],
];

export const DEMO_DECISION: DecisionInfo = {
  number: 0,
  title: 'DEMO · Decision needed: SMS provider for driver OTP',
  url: '#',
  labels: ['decision-needed'],
  state: 'open',
  question: 'Which SMS provider should send driver login codes? (DEMO example)',
  options: [
    '**MSG91**: Indian, DLT support, cheap per SMS',
    '**Twilio**: global, simple API, costlier in India',
    '**Gupshup SMS**: same vendor as a possible WhatsApp BSP',
  ],
  recommendation: 'MSG91, because DLT registration is straightforward and cost per OTP is lowest. (DEMO)',
};

export class DemoSimulator {
  private i = 0;
  private timer?: NodeJS.Timeout;
  constructor(
    private emit: (ev: OfficeEvent) => void,
    private intervalMs = 1800,
  ) {}
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.step(), this.intervalMs);
    this.step();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
  get running() {
    return !!this.timer;
  }
  step() {
    const [role, summary, extra = {}] = SCRIPT[this.i % SCRIPT.length];
    this.i++;
    const { command, tests, handoffTo, waiting, ...rest } = extra;
    this.emit({
      ts: new Date().toISOString(),
      role,
      kind: rest.kind ?? 'PreToolUse',
      summary,
      demo: true,
      tool: rest.tool,
      file: rest.file,
      ticket: rest.ticket,
      branch: rest.branch,
      session: 'demo',
      data: {
        ...(command ? { command } : {}),
        ...(tests ? { tests } : {}),
        ...(handoffTo ? { handoffTo } : {}),
        ...(waiting ? { waiting } : {}),
      },
    });
  }
}
