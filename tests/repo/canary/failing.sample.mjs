// Deliberately failing sample test (F-01). It is NOT picked up by the normal test run
// (file name does not end in .test.mjs). tests/repo/ci.test.mjs runs it and asserts it exits non-zero,
// which proves the test runner reports failures. CI must fail whenever a test like this is in the run.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('deliberately failing sample test', () => {
  assert.equal(1 + 1, 3);
});
