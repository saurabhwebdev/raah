import { AGENTS, REVIEW_ROLES, type Dept } from './roster.js';
import type { OfficeEvent, Stage } from './events.js';
import { cardNote, cleanTitle, sentence, stageFor, toolLine } from './humanize.js';

/** working = blue, testing = violet, reviewing = amber, waiting = red (needs Saurabh), idle = grey */
export type Status = 'working' | 'testing' | 'reviewing' | 'waiting' | 'idle';

export interface Action {
  ts: string;
  text: string;
  ticket?: string;
}
export interface AgentState {
  role: string;
  label: string;
  dept: Dept;
  status: Status;
  phase?: string; // runner phase: tests, implement, review1, ...
  detail: string; // latest tool use in plain English
  ticket?: string;
  pr?: number;
  branch?: string;
  lastTs?: string;
  actions: Action[]; // newest first, max 20
  files: string[]; // newest first, max 15
  tests?: { passed: number; failed: number; ts: string };
}

export interface TicketState {
  id: string;
  stage: Stage;
  since: string; // entered the current stage
  updated: string;
  owners: string[]; // roles, most recent first
  pr?: number;
  note: string; // latest plain-English status for the card
}

export interface FeedItem {
  ts: string;
  text: string;
  role: string;
  ticket?: string;
}

export interface PrInfo {
  number: number;
  title: string;
  branch: string;
  url: string;
  draft: boolean;
}
export interface IssueInfo {
  number: number;
  title: string;
  url: string;
  labels: string[];
  state: string;
  closedAt?: string | null;
}
export interface TicketIssue extends IssueInfo {
  id: string; // F-01
  name: string; // title without the id
  week: string; // week-1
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
  issues: { open: number };
  tickets: TicketIssue[];
  decisions: DecisionInfo[];
}

export interface OfficeState {
  demo: boolean;
  agents: Record<string, AgentState>;
  tickets: Record<string, TicketState>;
  feed: FeedItem[]; // newest first, max 60
  titles: Record<string, string>; // ticket id -> plain title
  today: { day: string; merged: number; testRuns: number; agentRuns: number };
  github: GithubState;
  spend: { today: number | null; budget: number | null; currency: string; day?: string };
}

const IDLE_MS = 5 * 60 * 1000;
const FEED_MAX = 60;

export function emptyGithub(repo = ''): GithubState {
  return {
    ok: false,
    repo,
    ci: { status: 'unknown', conclusion: null, jobs: [] },
    prs: [],
    issues: { open: 0 },
    tickets: [],
    decisions: [],
  };
}

export function createState(demo = false): OfficeState {
  const agents: Record<string, AgentState> = {};
  for (const a of AGENTS) {
    agents[a.role] = {
      role: a.role,
      label: a.label,
      dept: a.dept,
      status: 'idle',
      detail: '',
      actions: [],
      files: [],
    };
  }
  return {
    demo,
    agents,
    tickets: {},
    feed: [],
    titles: {},
    today: { day: '', merged: 0, testRuns: 0, agentRuns: 0 },
    github: emptyGithub(),
    spend: { today: null, budget: null, currency: 'USD' },
  };
}

export function titleOf(state: OfficeState, id?: string): string {
  if (!id) return 'a ticket';
  const t = state.titles[id];
  return t ? `${id} ${t}` : id;
}

function statusFor(ev: OfficeEvent, a: AgentState): Status {
  if (ev.data.waiting) return 'waiting';
  if (['Stop', 'SessionEnd', 'SubagentStop'].includes(ev.kind)) return 'idle';
  if (ev.kind === 'RunnerPhase' && ev.summary.startsWith('Finished')) return 'idle';
  const phase = typeof ev.data.phase === 'string' ? ev.data.phase : a.phase;
  const line = toolLine(ev);
  if (line === 'Running tests' || phase === 'tests') return 'testing';
  if (phase?.startsWith('review') || REVIEW_ROLES.has(a.role) || a.role === 'release-guardian')
    return 'reviewing';
  if (a.role === 'test-engineer' || a.role === 'qa-lead' || a.role === 'performance') return 'testing';
  return 'working';
}

function rollDay(state: OfficeState, ts: string) {
  const day = ts.slice(0, 10);
  if (state.today.day !== day) state.today = { day, merged: 0, testRuns: 0, agentRuns: 0 };
}

export function applyEvent(state: OfficeState, ev: OfficeEvent): OfficeState {
  const a = state.agents[ev.role];
  if (!a) return state;
  rollDay(state, ev.ts);

  // ---- agent
  if (ev.kind === 'RunnerPhase' && typeof ev.data.phase === 'string' && !ev.summary.startsWith('Finished')) {
    a.phase = ev.data.phase;
    a.detail = '';
  }
  a.status = statusFor(ev, a);
  if (a.status === 'idle') a.phase = undefined;
  const line = toolLine(ev);
  if (line) a.detail = line;
  a.lastTs = ev.ts;
  if (ev.ticket) a.ticket = ev.ticket;
  if (typeof ev.data.pr === 'number') a.pr = ev.data.pr;
  if (ev.branch) a.branch = ev.branch;
  if (ev.file && ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(ev.tool ?? '')) {
    a.files = [ev.file, ...a.files.filter((f) => f !== ev.file)].slice(0, 15);
  }
  const tests = ev.data.tests as { passed: number; failed: number } | undefined;
  if (tests) {
    a.tests = { ...tests, ts: ev.ts };
    state.today.testRuns++;
  }

  // ---- ticket flow board
  const text = sentence(ev, (id) => titleOf(state, id));
  const stage = stageFor(ev);
  if (ev.ticket && (stage || text || cardNote(ev))) {
    const t = (state.tickets[ev.ticket] ||= {
      id: ev.ticket,
      stage: stage ?? 'building',
      since: ev.ts,
      updated: ev.ts,
      owners: [],
      note: '',
    });
    if (stage && stage !== t.stage) {
      t.stage = stage;
      t.since = ev.ts;
      if (stage === 'merged') state.today.merged++;
    }
    t.updated = ev.ts;
    if (ev.role !== 'release-guardian' || t.owners.length === 0)
      t.owners = [ev.role, ...t.owners.filter((r) => r !== ev.role)].slice(0, 4);
    if (typeof ev.data.pr === 'number') t.pr = ev.data.pr;
    const note = cardNote(ev);
    if (note) t.note = note;
  }
  if (ev.kind === 'RunnerPhase' && ev.summary.startsWith('Finished')) state.today.agentRuns++;

  // ---- activity feed + action log
  if (text) {
    state.feed.unshift({ ts: ev.ts, text, role: ev.role, ticket: ev.ticket });
    if (state.feed.length > FEED_MAX) state.feed.length = FEED_MAX;
  }
  const actionText = text ?? (line || ev.summary);
  a.actions.unshift({ ts: ev.ts, text: actionText, ticket: ev.ticket });
  if (a.actions.length > 20) a.actions.length = 20;

  // ---- usage: list-price cost reported by headless Claude runs (the Max plan is not billed per token)
  if (typeof ev.data.cost_usd === 'number') {
    const day = ev.ts.slice(0, 10);
    if (state.spend.day !== day) {
      state.spend.day = day;
      state.spend.today = 0;
    }
    state.spend.today = Math.round(((state.spend.today ?? 0) + ev.data.cost_usd) * 100) / 100;
  }
  return state;
}

/** Time-based changes: agents go idle after 5 quiet minutes. */
export function tick(state: OfficeState, nowMs = Date.now()): boolean {
  let changed = false;
  for (const a of Object.values(state.agents)) {
    if (a.status !== 'idle' && a.status !== 'waiting' && a.lastTs && nowMs - Date.parse(a.lastTs) > IDLE_MS) {
      a.status = 'idle';
      a.phase = undefined;
      changed = true;
    }
  }
  return changed;
}

/** Ticket titles from GitHub issues ("F-02: Dev environment" -> "Dev environment"). */
export function setTitles(state: OfficeState, tickets: TicketIssue[]) {
  for (const t of tickets) state.titles[t.id] = cleanTitle(t.name);
}
