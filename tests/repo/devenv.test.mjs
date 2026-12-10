// F-02 acceptance: docker compose services, one-command `pnpm dev`, seed script, README.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exists, text, json } from './_helpers.mjs';

const compose = () => text('docker-compose.yml');

for (const [svc, re] of [
  ['postgis', /postgis\/postgis/],
  ['osrm', /osrm-backend/],
  ['vroom', /vroom-docker/],
  ['minio', /minio\/minio/],
  ['mail catcher', /mailpit|mailhog|maildev/i],
]) {
  test(`docker-compose.yml defines ${svc}`, () => {
    assert.match(compose(), re, `${svc} image missing from docker-compose.yml`);
  });
}

test('every published port is bound to 127.0.0.1 only', () => {
  const ports = [...compose().matchAll(/^\s+-\s+['"]?([^'"\s]*\d+:\d+)['"]?\s*$/gm)].map((m) => m[1]);
  assert.ok(ports.length >= 5, 'expected published ports for all services');
  for (const port of ports) assert.match(port, /^127\.0\.0\.1:/, `port ${port} must bind 127.0.0.1`);
});

test('MinIO and mail catcher expose S3 and SMTP ports', () => {
  const c = compose();
  assert.match(c, /:9000['"]?\s*$/m, 'MinIO S3 port 9000 not published');
  assert.match(c, /:1025['"]?\s*$/m, 'SMTP port 1025 not published');
});

test('root package.json has a one-command `dev` script', () => {
  const pkg = json('package.json');
  assert.ok(pkg.scripts?.dev, 'root "dev" script missing');
  assert.match(pkg.scripts.dev, /compose|docker|dev/, 'dev script should bring up services');
});

test('seed script exists and is wired to `pnpm seed`', () => {
  const pkg = json('package.json');
  assert.ok(pkg.scripts?.seed, 'root "seed" script missing');
  assert.ok(
    exists('packages/db/src/seed.ts') || exists('packages/db/scripts/seed.ts') || exists('scripts/seed.ts'),
    'seed script file missing',
  );
});

test('README documents the dev environment', () => {
  const r = text('README.md');
  for (const word of [/pnpm dev/, /pnpm seed/, /minio/i, /mail/i, /\/health/]) {
    assert.match(r, word, `README must mention ${word}`);
  }
});

test('.env.example lists storage and mail settings (names only checked)', () => {
  const e = text('.env.example');
  assert.match(e, /^S3_ENDPOINT=/m);
  assert.match(e, /^SMTP_HOST=/m);
});

test('dev and seed load .env via scripts/env.sh, default API port is not 3000', () => {
  assert.match(text('scripts/dev.sh'), /scripts\/env\.sh/);
  assert.match(text('scripts/seed.sh'), /scripts\/env\.sh/);
  assert.match(text('scripts/env.sh'), /DATABASE_URL/);
  assert.doesNotMatch(text('apps/api/src/server.ts'), /\?\? 3000\b/);
  assert.doesNotMatch(text('apps/api/src/probes.ts'), /raah:raah@/);
});

test('pnpm dev names its compose services and never starts office', () => {
  const up = text('scripts/dev.sh')
    .split('\n')
    .find((l) => /docker compose .*\bup\b/.test(l));
  assert.ok(up, 'dev.sh has an up line');
  for (const svc of ['postgis', 'osrm', 'vroom', 'minio', 'mailpit'])
    assert.match(up, new RegExp(`\\b${svc}\\b`));
  assert.doesNotMatch(up, /office/);
});
