import { AGENTS, REVIEW_ROLES, type RoomId } from './roster.js';
import type { OfficeEvent } from './events.js';

export type Status = 'coding' | 'testing' | 'reviewing' | 'waiting' | 'idle';

export interface Action {
  ts: string;
  summary: string;
  kind: string;
  ticket?: string;
}
export interface AgentState {
  role: string;
  label: string;
  room: RoomId; // home room
  visiting?: RoomId; // temporary room after a hand-off (walks there and back)
  visitUntil?: number; // epoch ms
  status: Status;
  activity: string; // speech bubble
  ticket?: string;
  branch?: string;
  lastTs?: string;
  actions: Action[]; // newest first, max 20
  files: string[]; // newest first, max 15
  tests?: { passed: number; failed: number; ts: string };
}

export interface PrInfo {
  number: number;
  title: string;
  branch: string;
  url: string;
  checks: string;
  draft: boolean;
}
export interface IssueInfo {
  number: number;
  title: string;
  url: string;
  labels: string[];
  state: string;
}
export interface DecisionInfo extends IssueInfo {
  question: string;
  options: string[];
  recommendation: string;
}
export interface GithubState {
  ok: boolean;
  error?: string;
  fetchedAt?: string;
  repo: string;
  ci: {
    status: string;
    conclusion: string | null;
    url?: string;
    at?: string;
    jobs: { name: string; conclusion: string | null }[];
  };
  prs: PrInfo[];
  issues: { open: number; closedRecent: IssueInfo[]; backlog: IssueInfo[]; inReview: IssueInfo[] };
  decisions: DecisionInfo[];
}

export interface OfficeState {
  demo: boolean;
  agents: Record<string, AgentState>;
  github: GithubState;
  spend: { today: number | null; budget: number | null; currency: string; day?: string };
}

const IDLE_MS = 5 * 60 * 1000;
const VISIT_MS = 12 * 1000;
const TEST_CMD =
  /\b(vitest|jest|pnpm( -r)?( --filter \S+)? test|npm test|pytest|playwright|schema_test|test:)/;

export function emptyGithub(repo = ''): GithubState {
  return {
    ok: false,
    repo,
    ci: { status: 'unknown', conclusion: null, jobs: [] },
    prs: [],
    issues: { open: 0, closedRecent: [], backlog: [], inReview: [] },
    decisions: [],
  };
}

export function createState(demo = false): OfficeState {
  const agents: Record<string, AgentState> = {};
  for (const a of AGENTS) {
    agents[a.role] = {
      role: a.role,
      label: a.label,
      room: a.room,
      status: 'idle',
      activity: '',
      actions: [],
      files: [],
    };
  }
  return { demo, agents, github: emptyGithub(), spend: { today: null, budget: null, currency: 'USD' } };
}

function statusFor(ev: OfficeEvent, role: string): Status {
  if (ev.data.waiting) return 'waiting';
  if (['Stop', 'SessionEnd', 'SubagentStop'].includes(ev.kind)) return 'idle';
  const cmd = typeof ev.data.command === 'string' ? ev.data.command : '';
  if (ev.tool === 'Bash' && TEST_CMD.test(cmd)) return 'testing';
  if (ev.tool === 'Bash' && /gh pr review|gh pr diff/.test(cmd)) return 'reviewing';
  if (REVIEW_ROLES.has(role) || role === 'release-guardian') return 'reviewing';
  if (['qa-lead', 'test-engineer', 'performance'].includes(role)) return 'testing';
  return 'coding';
}

/** Where an agent walks to for a hand-off (dev opens a PR -> review room, etc.). */
function visitFor(ev: OfficeEvent, home: RoomId): RoomId | undefined {
  const cmd = typeof ev.data.command === 'string' ? ev.data.command : '';
  if (/gh pr create/.test(cmd) && home !== 'review') return 'review';
  if (/gh pr merge/.test(cmd) && home !== 'server') return 'server';
  if (ev.data.handoffTo && typeof ev.data.handoffTo === 'string') return ev.data.handoffTo as RoomId;
  if (ev.data.waiting && home !== 'desk') return 'desk';
  return undefined;
}

export function applyEvent(state: OfficeState, ev: OfficeEvent, nowMs = Date.parse(ev.ts)): OfficeState {
  const a = state.agents[ev.role];
  if (!a) return state;
  a.status = statusFor(ev, ev.role);
  a.activity = a.status === 'idle' ? '' : ev.summary;
  a.lastTs = ev.ts;
  if (ev.ticket) a.ticket = ev.ticket;
  if (ev.branch) a.branch = ev.branch;
  a.actions.unshift({ ts: ev.ts, summary: ev.summary, kind: ev.kind, ticket: ev.ticket });
  if (a.actions.length > 20) a.actions.length = 20;
  if (
    ev.file &&
    (ev.tool === 'Edit' || ev.tool === 'Write' || ev.tool === 'MultiEdit' || ev.tool === 'NotebookEdit')
  ) {
    a.files = [ev.file, ...a.files.filter((f) => f !== ev.file)].slice(0, 15);
  }
  const t = ev.data.tests as { passed: number; failed: number } | undefined;
  if (t) a.tests = { ...t, ts: ev.ts };
  // Spend: list-price cost reported by headless Claude runs (the Max plan is not billed per token; shown for scale).
  if (typeof ev.data.cost_usd === 'number') {
    const day = ev.ts.slice(0, 10);
    if (state.spend.day !== day) {
      state.spend.day = day;
      state.spend.today = 0;
    }
    state.spend.today = Math.round(((state.spend.today ?? 0) + ev.data.cost_usd) * 100) / 100;
  }
  const visit = visitFor(ev, a.room);
  if (visit) {
    a.visiting = visit;
    a.visitUntil = nowMs + VISIT_MS;
  }
  return state;
}

/** Time-based changes: agents go idle after 5 quiet minutes, visits end. */
export function tick(state: OfficeState, nowMs = Date.now()): boolean {
  let changed = false;
  for (const a of Object.values(state.agents)) {
    if (a.visiting && a.visitUntil && nowMs > a.visitUntil) {
      a.visiting = undefined;
      a.visitUntil = undefined;
      changed = true;
    }
    if (a.status !== 'idle' && a.lastTs && nowMs - Date.parse(a.lastTs) > IDLE_MS) {
      a.status = 'idle';
      a.activity = '';
      changed = true;
    }
  }
  return changed;
}
