// F-01 acceptance: pnpm workspace layout, TypeScript strict, lint + format.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exists, text, json } from './_helpers.mjs';

const projects = ['apps/api', 'apps/web', 'apps/driver', 'packages/db', 'packages/domain', 'packages/ui'];

test('pnpm workspace file covers apps/* and packages/*', () => {
  assert.ok(exists('pnpm-workspace.yaml'), 'pnpm-workspace.yaml missing');
  const ws = text('pnpm-workspace.yaml');
  assert.match(ws, /apps\/\*/);
  assert.match(ws, /packages\/\*/);
});

for (const dir of projects) {
  test(`${dir} is a package with typecheck script and strict tsconfig`, () => {
    assert.ok(exists(dir, 'package.json'), `${dir}/package.json missing`);
    const pkg = json(dir, 'package.json');
    assert.ok(pkg.name, 'name required');
    assert.ok(pkg.scripts?.typecheck, `${dir} needs a typecheck script`);
    assert.ok(exists(dir, 'tsconfig.json'), `${dir}/tsconfig.json missing`);
  });
}

test('shared tsconfig has strict true and every project extends it', () => {
  assert.ok(exists('tsconfig.base.json'), 'tsconfig.base.json missing');
  assert.equal(json('tsconfig.base.json').compilerOptions?.strict, true);
  for (const dir of projects) {
    assert.match(text(dir, 'tsconfig.json'), /tsconfig\.base\.json/, `${dir} must extend the base tsconfig`);
  }
});

test('root scripts: lint, format check, typecheck, test', () => {
  const s = json('package.json').scripts ?? {};
  for (const k of ['lint', 'format:check', 'typecheck', 'test'])
    assert.ok(s[k], `root script "${k}" missing`);
  assert.ok(json('package.json').packageManager?.startsWith('pnpm@'), 'packageManager must pin pnpm');
});

test('lint and format config exist and lockfile is committed', () => {
  assert.ok(
    exists('eslint.config.js') || exists('eslint.config.mjs') || exists('eslint.config.ts'),
    'eslint config missing',
  );
  assert.ok(
    exists('.prettierrc') ||
      exists('.prettierrc.json') ||
      exists('prettier.config.js') ||
      exists('.prettierrc.mjs'),
    'prettier config missing',
  );
  assert.ok(exists('pnpm-lock.yaml'), 'pnpm-lock.yaml missing');
});
