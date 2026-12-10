import { describe, expect, it } from 'vitest';
import { Deduper, fromHook, resolveRole, ticketFromBranch } from '../src/events.js';

describe('hook payload -> OfficeEvent', () => {
  it('maps an Edit by a subagent, keeps the path relative and never stores file contents', () => {
    const ev = fromHook(
      {
        hook_event_name: 'PreToolUse',
        session_id: 's1',
        cwd: '/srv/raah',
        agent_type: 'backend-dev',
        tool_name: 'Edit',
        tool_input: {
          file_path: '/srv/raah/apps/api/src/x.ts',
          old_string: 'SECRET_A',
          new_string: 'SECRET_B',
        },
      },
      { branch: 'feat/F-04-tenancy' },
    );
    expect(ev.role).toBe('backend-dev');
    expect(ev.file).toBe('apps/api/src/x.ts');
    expect(ev.ticket).toBe('F-04');
    expect(ev.summary).toBe('Editing apps/api/src/x.ts');
    expect(JSON.stringify(ev)).not.toContain('SECRET_');
  });
  it('parses test counts from a Bash PostToolUse', () => {
    const ev = fromHook(
      {
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'pnpm test' },
        tool_response: { stdout: 'Tests  41 passed | 1 failed' },
      },
      {},
    );
    expect(ev.data.tests).toEqual({ passed: 41, failed: 1 });
  });
  it('marks notifications as waiting', () => {
    const ev = fromHook(
      { hook_event_name: 'Notification', message: 'Claude needs your permission' },
      { role: 'devops' },
    );
    expect(ev.role).toBe('devops');
    expect(ev.data.waiting).toBe(true);
  });
  it('resolves roles: subagent type, then header, else orchestrator', () => {
    expect(resolveRole('reviewer-a', 'devops')).toBe('reviewer-a');
    expect(resolveRole('general-purpose', 'devops')).toBe('devops');
    expect(resolveRole(undefined, undefined)).toBe('orchestrator');
  });
  it('finds tickets in branch names', () => {
    expect(ticketFromBranch('feat/M-12-restricted-zones')).toBe('M-12');
    expect(ticketFromBranch('fix/42-null-check')).toBe('#42');
    expect(ticketFromBranch('main')).toBeUndefined();
  });
});

describe('runner events', () => {
  it("uses the runner's summary, cost and hand-off, and drops unknown fields", () => {
    const ev = fromHook(
      {
        hook_event_name: 'RunnerPhase',
        agent_type: 'devops',
        raah_summary: 'Opened PR #40',
        raah_data: {
          cost_usd: 1.25,
          stage: 'review',
          phase: 'review2',
          pr: 37,
          verdict: 'approve',
          other: 'x',
          stage2: 1,
        },
      },
      { branch: 'feat/F-01-repo' },
    );
    expect(ev.summary).toBe('Opened PR #40');
    expect(ev.data).toEqual({
      cost_usd: 1.25,
      stage: 'review',
      phase: 'review2',
      pr: 37,
      verdict: 'approve',
    });
    expect(ev.ticket).toBe('F-01');
  });
});

describe('dedupe', () => {
  it('drops the second copy of the same hook event within 5 s, keeps later repeats and runner events', () => {
    const d = new Deduper();
    const e = fromHook(
      {
        hook_event_name: 'PostToolUse',
        session_id: 's',
        tool_name: 'Bash',
        tool_input: { command: 'pnpm test' },
      },
      {},
    );
    const t = Date.parse('2026-12-10T10:00:00Z');
    expect(d.isDuplicate(e, t)).toBe(false);
    expect(d.isDuplicate(e, t + 300)).toBe(true);
    expect(d.isDuplicate(e, t + 60_000)).toBe(false);
    const r = fromHook({ hook_event_name: 'RunnerPhase', raah_summary: 'tests F-03' }, {});
    expect(d.isDuplicate(r, t)).toBe(false);
    expect(d.isDuplicate(r, t + 1)).toBe(false);
  });
});
