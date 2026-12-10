import { describe, expect, it } from 'vitest';
import {
  cardNote,
  cleanTitle,
  phaseLine,
  sentence,
  stageFor,
  stageForPhase,
  toolLine,
} from '../src/humanize.js';
import type { OfficeEvent } from '../src/events.js';

const ev = (p: Partial<OfficeEvent>): OfficeEvent => ({
  ts: '2026-12-10T10:00:00.000Z',
  role: 'devops',
  kind: 'RunnerPhase',
  summary: '',
  demo: false,
  data: {},
  ...p,
});
const title = (id?: string) => (id === 'F-02' ? 'F-02 Dev environment' : (id ?? 'a ticket'));

describe('stage mapping', () => {
  it('maps runner phases to board stages', () => {
    expect(stageForPhase('tests')).toBe('tests');
    expect(stageForPhase('implement')).toBe('building');
    expect(stageForPhase('fix-review2')).toBe('building');
    expect(stageForPhase('merge-main')).toBe('building');
    expect(stageForPhase('fix-ci1')).toBe('building');
    expect(stageForPhase('review1')).toBe('review');
    expect(stageForPhase('something-else')).toBeUndefined();
  });
  it('prefers an explicit stage, ignores "Finished" phase events and reads PR milestones', () => {
    expect(stageFor(ev({ summary: 'x', data: { stage: 'checks' } }))).toBe('checks');
    expect(stageFor(ev({ summary: 'tests F-02', data: { phase: 'tests' } }))).toBe('tests');
    expect(stageFor(ev({ summary: 'Finished tests F-02', data: { phase: 'tests' } }))).toBeUndefined();
    expect(stageFor(ev({ summary: 'Opened PR #37' }))).toBe('review');
    expect(stageFor(ev({ summary: 'Merged PR #37' }))).toBe('merged');
    expect(stageFor(ev({ kind: 'PreToolUse', tool: 'Edit' }))).toBeUndefined();
  });
});

describe('plain-English sentences', () => {
  it('describes runner milestones and review verdicts', () => {
    expect(sentence(ev({ ticket: 'F-02', summary: 'Opened PR #37' }), title)).toBe(
      'DevOps opened PR #37 · F-02 Dev environment',
    );
    expect(
      sentence(ev({ role: 'reviewer-b', ticket: 'F-02', data: { verdict: 'changes', pr: 37 } }), title),
    ).toBe('Reviewer B asked for changes on PR #37 · F-02 Dev environment');
    expect(
      sentence(ev({ role: 'reviewer-a', ticket: 'F-02', data: { verdict: 'approve', pr: 37 } }), title),
    ).toBe('Reviewer A approved PR #37 · F-02 Dev environment');
    expect(sentence(ev({ role: 'release-guardian', ticket: 'F-02', summary: 'Merged PR #37' }), title)).toBe(
      'Merged PR #37 · F-02 Dev environment',
    );
    expect(
      sentence(
        ev({ role: 'test-engineer', ticket: 'F-02', summary: 'tests F-02', data: { phase: 'tests' } }),
        title,
      ),
    ).toBe('Test engineer: writing tests for F-02 Dev environment');
    expect(sentence(ev({ summary: 'Paused: usage limit (10 min)', data: { waiting: true } }), title)).toMatch(
      /usage limit/,
    );
  });
  it('keeps low-level noise out of the feed but reports test runs', () => {
    expect(sentence(ev({ summary: 'Finished tests F-02', data: { phase: 'tests' } }), title)).toBeNull();
    expect(sentence(ev({ kind: 'PreToolUse', tool: 'Read', file: 'a.ts' }), title)).toBeNull();
    expect(
      sentence(
        ev({ kind: 'PostToolUse', role: 'backend-dev', data: { tests: { passed: 42, failed: 1 } } }),
        title,
      ),
    ).toBe('Backend developer ran tests: 42 passed, 1 failed');
  });
  it('describes tool use without raw commands or paths', () => {
    expect(toolLine(ev({ kind: 'PreToolUse', tool: 'Edit', file: 'apps/api/src/db/tenant.ts' }))).toBe(
      'Editing tenant.ts',
    );
    expect(
      toolLine(ev({ kind: 'PreToolUse', tool: 'Bash', data: { command: 'pnpm --filter api test' } })),
    ).toBe('Running tests');
    expect(toolLine(ev({ kind: 'PreToolUse', tool: 'Bash', data: { command: 'git commit -m x' } }))).toBe(
      'Committing work',
    );
    expect(toolLine(ev({ kind: 'PreToolUse', tool: 'Bash', data: { command: 'gh pr diff 37' } }))).toBe(
      'Reading the pull request',
    );
    expect(toolLine(ev({ kind: 'PreToolUse', tool: 'Bash', data: { command: 'rm -rf build' } }))).toBe(
      'Running a command',
    );
  });
  it('describes what an agent is doing from its phase', () => {
    expect(phaseLine('review2', 'F-02 Dev environment', 37)).toBe('Reviewing PR #37 · F-02 Dev environment');
    expect(phaseLine('merge-main', 'F-02 Dev environment')).toBe(
      'Updating F-02 Dev environment with the latest main',
    );
    expect(phaseLine(undefined, 'x')).toBe('');
  });
});

describe('card notes and titles', () => {
  it('gives short card statuses', () => {
    expect(cardNote(ev({ role: 'reviewer-b', data: { verdict: 'changes', pr: 37 } }))).toBe(
      'Reviewer B asked for changes',
    );
    expect(cardNote(ev({ summary: 'implement F-02', data: { phase: 'implement' } }))).toBe('Building');
    expect(cardNote(ev({ role: 'reviewer-a', summary: 'review2 F-02', data: { phase: 'review2' } }))).toBe(
      'Reviewer A reviewing',
    );
    expect(cardNote(ev({ summary: 'Waiting for checks', data: { stage: 'checks', pr: 37 } }))).toBe(
      'Waiting for CI checks on PR #37',
    );
    expect(cardNote(ev({ summary: 'Merged PR #37' }))).toBe('Merged as PR #37');
    expect(cardNote(ev({ kind: 'PostToolUse', data: { tests: { passed: 4, failed: 0 } } }))).toBe(
      'Tests: 4 passed, 0 failed',
    );
    expect(cardNote(ev({ summary: 'Finished implement F-02', data: { phase: 'implement' } }))).toBeNull();
  });
  it('capitalises sentences and strips backticks from titles', () => {
    expect(sentence(ev({ summary: 'Runner error on F-09' }), () => 'a ticket')).toBe(
      'A ticket hit an error; it will be retried',
    );
    expect(cleanTitle('Migrations from `02-schema.sql`')).toBe('Migrations from 02-schema.sql');
  });
});
