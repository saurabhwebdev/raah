// F-01 "tests first": CI fails on a deliberately failing sample test, and runs typecheck, unit, db tests on every PR.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { exists, text, p } from './_helpers.mjs';

test('a deliberately failing sample test makes the runner exit non-zero', () => {
  const r = spawnSync(process.execPath, ['--test', p('tests/repo/canary/failing.sample.mjs')], {
    encoding: 'utf8',
    env: { ...process.env, NODE_TEST_CONTEXT: undefined }, // run as a top-level run, not a subtest of this one
  });
  assert.notEqual(r.status, 0, 'the sample failing test must fail the run');
});

test('root package.json test script runs vitest/unit tests (fails CI when a test fails)', () => {
  assert.ok(exists('package.json'), 'package.json missing');
  const pkg = JSON.parse(text('package.json'));
  assert.ok(pkg.scripts?.test, 'root "test" script missing');
  assert.ok(!/\|\|\s*true/.test(pkg.scripts.test), 'test script must not swallow failures');
});

test('CI workflow runs on pull_request and has typecheck, lint, unit and db test steps', () => {
  const ci = text('.github/workflows/ci.yml');
  assert.match(ci, /pull_request/);
  assert.match(ci, /pnpm\s+(run\s+)?(-r\s+)?typecheck/, 'CI must run pnpm typecheck');
  assert.match(ci, /pnpm\s+(run\s+)?lint/, 'CI must run pnpm lint');
  assert.match(ci, /pnpm\s+(run\s+)?(-r\s+)?test(:unit)?\b/, 'CI must run pnpm unit tests');
  assert.match(
    ci,
    /pnpm\s+(run\s+)?(-r\s+)?test:db|pnpm\s+--filter\s+@?\S*db\S*\s+test/,
    'CI must run db tests',
  );
  assert.match(ci, /pnpm\s+install\s+--frozen-lockfile/, 'CI must install with a frozen lockfile');
  assert.ok(!/continue-on-error:\s*true/.test(ci), 'no CI step may ignore failures');
});
