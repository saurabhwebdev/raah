/**
 * Turns raw agent events into plain English for the command centre:
 * which stage a ticket is in, what an agent is doing, and activity-feed sentences.
 */
import type { OfficeEvent, Stage } from './events.js';
import { STAGES } from './events.js';
import { AGENTS } from './roster.js';

const LABELS = new Map(AGENTS.map((a) => [a.role, a.label]));
export const roleLabel = (role: string): string => LABELS.get(role) ?? role;

const base = (p?: string) => (p ? p.split('/').pop() || p : '');

/** Runner phase names (tests, implement, review2, fix-review1, merge-main, fix-ci1) -> board stage. */
export function stageForPhase(phase: string): Stage | undefined {
  if (phase === 'tests') return 'tests';
  if (
    phase === 'implement' ||
    phase.startsWith('fix-review') ||
    phase === 'merge-main' ||
    phase.startsWith('fix-ci')
  )
    return 'building';
  if (phase.startsWith('review')) return 'review';
  return undefined;
}

/** The board stage an event moves its ticket to, if any. */
export function stageFor(ev: OfficeEvent): Stage | undefined {
  const s = ev.data.stage;
  if (typeof s === 'string' && (STAGES as readonly string[]).includes(s)) return s as Stage;
  if (ev.kind !== 'RunnerPhase') return undefined;
  const phase = typeof ev.data.phase === 'string' ? ev.data.phase : undefined;
  if (phase && !ev.summary.startsWith('Finished')) return stageForPhase(phase);
  if (/^Opened PR/.test(ev.summary)) return 'review';
  if (/^Merged PR/.test(ev.summary)) return 'merged';
  return undefined;
}

/** What an agent is doing, from its current runner phase ("Writing tests for Dev environment"). */
export function phaseLine(phase: string | undefined, title: string, pr?: number): string {
  if (!phase) return '';
  if (phase === 'tests') return `Writing tests for ${title}`;
  if (phase === 'implement') return `Building ${title}`;
  if (phase.startsWith('review')) return pr ? `Reviewing PR #${pr} · ${title}` : `Reviewing ${title}`;
  if (phase.startsWith('fix-review')) return `Addressing review comments on ${title}`;
  if (phase === 'merge-main') return `Updating ${title} with the latest main`;
  if (phase.startsWith('fix-ci')) return `Fixing failing checks on ${title}`;
  return `Working on ${title}`;
}

const TEST_CMD =
  /\b(vitest|jest|pnpm( -r)?( --filter \S+)? (test|run test)|npm test|pytest|playwright test|node --test|schema_test|test:)/;

/** A short human description of a single tool use ("Editing tenant.ts", "Running tests"). */
export function toolLine(ev: OfficeEvent): string {
  const cmd = typeof ev.data.command === 'string' ? ev.data.command : '';
  switch (ev.tool) {
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return ev.file ? `Editing ${base(ev.file)}` : 'Editing code';
    case 'Read':
      return ev.file ? `Reading ${base(ev.file)}` : 'Reading code';
    case 'Grep':
    case 'Glob':
      return 'Searching the code';
    case 'WebSearch':
    case 'WebFetch':
      return 'Researching';
    case 'Task':
    case 'Agent':
      return 'Handing work to a teammate';
    case 'Bash':
      if (TEST_CMD.test(cmd)) return 'Running tests';
      if (/\bgit commit\b/.test(cmd)) return 'Committing work';
      if (/\bgh pr (review|comment)\b/.test(cmd)) return 'Writing a review';
      if (/\bgh pr diff\b/.test(cmd)) return 'Reading the pull request';
      if (/\bgh issue create\b/.test(cmd)) return 'Opening an issue';
      if (/\bpnpm (install|add|i)\b/.test(cmd)) return 'Installing packages';
      if (/\b(tsc|typecheck)\b/.test(cmd)) return 'Type-checking';
      if (/\b(eslint|lint|prettier|format)\b/.test(cmd)) return 'Checking code style';
      if (/\bpsql\b/.test(cmd)) return 'Checking the database';
      if (/\bdocker\b/.test(cmd)) return 'Working with containers';
      if (/^\s*git\b/.test(cmd)) return 'Using git';
      return 'Running a command';
    default:
      return '';
  }
}

/** Activity-feed sentence for an event, or null when the event is too low-level for the feed. */
export function sentence(ev: OfficeEvent, title: (id?: string) => string): string | null {
  const out = rawSentence(ev, title);
  return out ? out.charAt(0).toUpperCase() + out.slice(1) : null;
}

function rawSentence(ev: OfficeEvent, title: (id?: string) => string): string | null {
  const who = roleLabel(ev.role);
  const t = title(ev.ticket);
  const pr = typeof ev.data.pr === 'number' ? ev.data.pr : undefined;
  if (ev.data.verdict === 'approve') return `${who} approved PR #${pr ?? '?'} · ${t}`;
  if (ev.data.verdict === 'changes') return `${who} asked for changes on PR #${pr ?? '?'} · ${t}`;
  if (ev.kind === 'RunnerPhase') {
    const s = ev.summary;
    let m: RegExpMatchArray | null;
    if ((m = s.match(/^Opened PR #(\d+)/))) return `${who} opened PR #${m[1]} · ${t}`;
    if ((m = s.match(/^Merged PR #(\d+)/))) return `Merged PR #${m[1]} · ${t}`;
    if (/^Paused: usage limit/.test(s)) return 'Paused for the Claude usage limit; resumes automatically';
    if (/^Runner error/.test(s)) return `${t} hit an error; it will be retried`;
    if (ev.data.stage === 'checks') return `Waiting for CI checks on PR #${pr ?? '?'} · ${t}`;
    if (ev.data.stage === 'blocked') return `${t} is blocked: ${s}`;
    const phase = typeof ev.data.phase === 'string' ? ev.data.phase : '';
    if (phase && !s.startsWith('Finished')) {
      const line = phaseLine(phase, t, pr);
      return `${who}: ${line.charAt(0).toLowerCase()}${line.slice(1)}`;
    }
    return null;
  }
  const tests = ev.data.tests as { passed: number; failed: number } | undefined;
  if (tests)
    return `${who} ran tests: ${tests.passed} passed, ${tests.failed} failed${ev.ticket ? ` · ${t}` : ''}`;
  if (ev.data.waiting) return `${who} is waiting for input`;
  return null;
}

/** Short status for a ticket card ("Reviewer B asked for changes", "Writing tests"), or null. */
export function cardNote(ev: OfficeEvent): string | null {
  const who = roleLabel(ev.role);
  const pr = typeof ev.data.pr === 'number' ? ev.data.pr : undefined;
  if (ev.data.verdict === 'approve') return `${who} approved`;
  if (ev.data.verdict === 'changes') return `${who} asked for changes`;
  const tests = ev.data.tests as { passed: number; failed: number } | undefined;
  if (tests) return `Tests: ${tests.passed} passed, ${tests.failed} failed`;
  if (ev.kind !== 'RunnerPhase') return null;
  const s = ev.summary;
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^Opened PR #(\d+)/))) return `PR #${m[1]} opened`;
  if ((m = s.match(/^Merged PR #(\d+)/))) return `Merged as PR #${m[1]}`;
  if (/^Runner error/.test(s)) return 'Hit an error; will be retried';
  if (ev.data.stage === 'checks') return `Waiting for CI checks${pr ? ` on PR #${pr}` : ''}`;
  if (ev.data.stage === 'blocked') return `Blocked: ${s}`;
  const phase = typeof ev.data.phase === 'string' ? ev.data.phase : '';
  if (!phase || s.startsWith('Finished')) return null;
  if (phase === 'tests') return 'Writing tests';
  if (phase === 'implement') return 'Building';
  if (phase.startsWith('review')) return `${who} reviewing`;
  if (phase.startsWith('fix-review')) return 'Addressing review comments';
  if (phase === 'merge-main') return 'Updating with the latest main';
  if (phase.startsWith('fix-ci')) return 'Fixing failing checks';
  return null;
}

/** "F-03: Migrations from `02-schema.sql`" -> "Migrations from 02-schema.sql" */
export const cleanTitle = (s: string): string => s.replace(/`/g, '').trim();
