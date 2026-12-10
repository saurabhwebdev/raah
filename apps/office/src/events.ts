import { ROLE_SET } from './roster.js';

/** Stages of a ticket on the flow board, left to right. */
export const STAGES = ['next', 'tests', 'building', 'review', 'checks', 'merged', 'blocked'] as const;
export type Stage = (typeof STAGES)[number];

export interface OfficeEvent {
  ts: string; // ISO time
  role: string; // agent role from the roster
  session?: string;
  kind: string; // SessionStart, PreToolUse, ... or demo/github kinds
  tool?: string;
  file?: string;
  ticket?: string;
  branch?: string;
  summary: string; // short human text for the speech bubble / log
  demo: boolean;
  data: Record<string, unknown>;
}

const MAX = 200;
const clip = (s: unknown, n = MAX): string | undefined =>
  typeof s === 'string' ? (s.length > n ? s.slice(0, n - 1) + '…' : s) : undefined;

export function ticketFromBranch(branch?: string): string | undefined {
  if (!branch) return undefined;
  const t = branch.match(/\b([FM]-\d{2})\b/i);
  if (t) return t[1].toUpperCase();
  const f = branch.match(/^(?:fix|feat)\/(\d+)-/);
  return f ? `#${f[1]}` : undefined;
}

/** Pick the agent role: subagent type from the hook payload, then the header/env role, else orchestrator. */
export function resolveRole(agentType?: unknown, headerRole?: string): string {
  for (const r of [agentType, headerRole]) {
    if (typeof r === 'string') {
      const k = r.trim().toLowerCase();
      if (ROLE_SET.has(k)) return k;
    }
  }
  return 'orchestrator';
}

function relPath(p: string | undefined, cwd: string | undefined): string | undefined {
  if (!p) return undefined;
  if (cwd && p.startsWith(cwd + '/')) return p.slice(cwd.length + 1);
  const i = p.indexOf('/raah/');
  return i >= 0 ? p.slice(i + 6) : p;
}

function describeTool(tool: string, input: Record<string, unknown>, file?: string): string {
  const cmd = clip(input.command, 80);
  switch (tool) {
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return `Editing ${file ?? 'a file'}`;
    case 'Read':
      return `Reading ${file ?? 'a file'}`;
    case 'Grep':
    case 'Glob':
      return `Searching ${clip(input.pattern, 40) ?? 'the code'}`;
    case 'Bash':
      return cmd ? `$ ${cmd}` : 'Running a command';
    case 'WebSearch':
    case 'WebFetch':
      return 'Researching on the web';
    case 'Task':
    case 'Agent':
      return `Handing off to ${clip(input.subagent_type, 40) ?? 'another agent'}`;
    default:
      return tool;
  }
}

/** Turn a raw Claude Code hook payload into a compact OfficeEvent. Never stores file contents. */
export function fromHook(
  payload: Record<string, unknown>,
  headers: { role?: string; branch?: string },
  now = new Date(),
): OfficeEvent {
  const kind = String(payload.hook_event_name ?? 'Unknown');
  const cwd = typeof payload.cwd === 'string' ? payload.cwd : undefined;
  const input = (
    payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {}
  ) as Record<string, unknown>;
  const tool = typeof payload.tool_name === 'string' ? payload.tool_name : undefined;
  const file = relPath((input.file_path ?? input.notebook_path ?? input.path) as string | undefined, cwd);
  const role = resolveRole(payload.agent_type, headers.role);
  const branch = clip(headers.branch, 100);
  let summary = kind;
  const data: Record<string, unknown> = {};
  if (tool) summary = describeTool(tool, input, file);
  if (tool === 'Bash') data.command = clip(input.command, 300);
  if (kind === 'PostToolUse' && tool === 'Bash') {
    const resp = payload.tool_response as Record<string, unknown> | undefined;
    const out = `${resp?.stdout ?? ''}\n${resp?.stderr ?? ''}`;
    const passed = out.match(/(\d+)\s+passed/);
    const failed = out.match(/(\d+)\s+failed/);
    if (passed || failed) data.tests = { passed: passed ? +passed[1] : 0, failed: failed ? +failed[1] : 0 };
  }
  if (kind === 'PostToolUseFailure') summary = `Failed: ${summary}`;
  if (kind === 'SessionStart') summary = 'Started work';
  if (kind === 'SessionEnd' || kind === 'Stop' || kind === 'SubagentStop') summary = 'Finished';
  if (kind === 'SubagentStart') summary = 'Joined the task';
  if (kind === 'UserPromptSubmit') summary = 'Got new instructions';
  if (kind === 'Notification') {
    summary = clip(payload.message, 120) ?? 'Waiting for input';
    data.waiting = true;
  }
  // Events from the agent runner (ops/agents/runner.py): explicit summary and a small, whitelisted data object.
  if (typeof payload.raah_summary === 'string') summary = payload.raah_summary;
  const rd = payload.raah_data;
  if (rd && typeof rd === 'object') {
    const r = rd as Record<string, unknown>;
    if (typeof r.cost_usd === 'number') data.cost_usd = r.cost_usd;
    if (r.waiting === true) data.waiting = true;
    if (typeof r.stage === 'string' && STAGES.includes(r.stage as Stage)) data.stage = r.stage;
    if (typeof r.phase === 'string' && /^[a-z-]+\d*$/.test(r.phase)) data.phase = r.phase;
    if (typeof r.pr === 'number') data.pr = r.pr;
    if (r.verdict === 'approve' || r.verdict === 'changes') data.verdict = r.verdict;
  }
  return {
    ts: now.toISOString(),
    role,
    session: clip(payload.session_id, 80),
    kind,
    tool,
    file,
    ticket: ticketFromBranch(branch),
    branch,
    summary: clip(summary, 160) ?? kind,
    demo: false,
    data,
  };
}

/**
 * Drops repeats of the same hook event. Agents started by the runner get the office hooks both from the
 * project settings and from the runner's --settings file, so every event can arrive twice.
 */
export class Deduper {
  private seen = new Map<string, number>();
  constructor(private windowMs = 5000) {}
  key(ev: OfficeEvent): string {
    return JSON.stringify([
      ev.session,
      ev.role,
      ev.kind,
      ev.tool,
      ev.file,
      ev.summary,
      ev.data.command,
      ev.data.tests,
    ]);
  }
  isDuplicate(ev: OfficeEvent, nowMs = Date.parse(ev.ts)): boolean {
    if (ev.kind === 'RunnerPhase') return false; // runner events are sent once
    const k = this.key(ev);
    const last = this.seen.get(k);
    this.seen.set(k, nowMs);
    if (this.seen.size > 2000) {
      for (const [key, t] of this.seen) if (nowMs - t > this.windowMs) this.seen.delete(key);
    }
    return last !== undefined && nowMs - last < this.windowMs;
  }
}
