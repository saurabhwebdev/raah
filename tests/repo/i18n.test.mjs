// F-10: CI fails on hard-coded UI strings and on missing / unused i18n keys in apps/web.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { p } from './_helpers.mjs';
import { scanSource } from './i18n-scan.mjs';

const src = p('apps', 'web', 'src');
const walk = (d) =>
  readdirSync(d).flatMap((f) => {
    const full = join(d, f);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
const files = existsSync(src) ? walk(src) : [];
const tsx = files.filter((f) => f.endsWith('.tsx'));
const code = files.filter((f) => /\.(ts|tsx)$/.test(f));

test('web shell has translation file and components exist', () => {
  assert.ok(existsSync(join(src, 'i18n', 'en.json')), 'apps/web/src/i18n/en.json missing');
  for (const c of ['Layout', 'EmptyState', 'ErrorState', 'LoadingState']) {
    assert.ok(
      tsx.some((f) => f.endsWith(`/${c}.tsx`)),
      `component ${c}.tsx missing under apps/web/src`,
    );
  }
});

test('no hard-coded UI strings in .tsx (AST scan)', () => {
  assert.ok(tsx.length > 0, 'no .tsx files in apps/web/src yet');
  const offenders = tsx.flatMap((f) => scanSource(readFileSync(f, 'utf8'), f));
  assert.deepEqual(offenders, [], `hard-coded UI strings:\n${offenders.join('\n')}`);
});

test('every t("key") used in code exists in en.json', () => {
  const enPath = join(src, 'i18n', 'en.json');
  assert.ok(existsSync(enPath), 'en.json missing');
  const en = JSON.parse(readFileSync(enPath, 'utf8'));
  const missing = [];
  for (const f of code) {
    const s = readFileSync(f, 'utf8');
    for (const m of s.matchAll(/\bt\(\s*['"]([\w.-]+)['"]/g)) {
      if (!(m[1] in en)) missing.push(`${f}: ${m[1]}`);
    }
    for (const m of s.matchAll(/labelKey:\s*['"]([\w.-]+)['"]/g)) {
      if (!(m[1] in en)) missing.push(`${f}: ${m[1]}`);
    }
  }
  assert.deepEqual(missing, [], `missing i18n keys:\n${missing.join('\n')}`);
});

test('en.json keys are well-formed, placeholders well-formed, and every key is used', () => {
  const enPath = join(src, 'i18n', 'en.json');
  assert.ok(existsSync(enPath), 'en.json missing');
  const en = JSON.parse(readFileSync(enPath, 'utf8'));
  for (const [k, v] of Object.entries(en)) {
    assert.match(k, /^[a-z0-9_]+(\.[a-z0-9_]+)+$/, k);
    assert.equal(v.replace(/\{\w+\}/g, '').match(/[{}]/), null, `malformed placeholder in ${k}`);
  }
  const used = new Set();
  for (const f of code) {
    const s = readFileSync(f, 'utf8');
    for (const m of s.matchAll(/\bt\(\s*['"]([\w.-]+)['"]/g)) used.add(m[1]);
    for (const m of s.matchAll(/labelKey:\s*['"]([\w.-]+)['"]/g)) used.add(m[1]);
  }
  const unused = Object.keys(en).filter((k) => !used.has(k));
  assert.deepEqual(unused, [], `unused i18n keys:\n${unused.join('\n')}`);
});
