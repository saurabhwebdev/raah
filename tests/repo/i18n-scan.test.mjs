// F-10: the hard-coded-string scanner must fail on each everyday shape and pass on i18n-clean code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanSource, collectKeys } from './i18n-scan.mjs';

const bad = {
  'plain text': `export const A = () => <h2>Hello world</h2>;`,
  'long className then text': `export const A = () => <div className="flex min-h-screen items-center justify-center gap-4">Nothing here</div>;`,
  'arrow in handler then text': `export const A = () => <button onClick={() => go()}>Save order</button>;`,
  'text after expression': `export const A = ({count}) => <p>{count} orders planned</p>;`,
  'multi-line text': `export const A = () => (\n  <p>\n    Please pick\n    a route\n  </p>\n);`,
  'attribute braces string': `export const A = () => <Foo title={'Delete route'} />;`,
  'attribute string': `export const A = () => <input placeholder="Search" />;`,
  'ternary strings': `export const A = ({ok}) => <p>{ok ? 'Saved' : 'Failed'}</p>;`,
  'expression string child': `export const A = () => <p>{"Hello"}</p>;`,
  'default prop value': `export const A = ({ title = 'Nothing here' }) => <p>{title}</p>;`,
  'template literal child': 'export const A = ({n}) => <p>{`${n} orders planned`}</p>;',
  'template literal attribute': 'export const A = ({n}) => <input placeholder={`Search ${n}`} />;',
};
for (const [name, src] of Object.entries(bad))
  test(`scanner flags: ${name}`, () => assert.ok(scanSource(src).length > 0, src));

test('scanner passes clean code', () => {
  const ok = `
    import { t } from '../i18n';
    export const A = ({ n, ok }) => (
      <div className="flex gap-4" role="status" aria-busy="true">
        <button type="button" onClick={() => go()} aria-label={t('common.retry')}>{t('common.retry')}</button>
        <p>{ok ? t('a.b') : t('c.d')} {n}</p>
        <NavLink to="/orders" end>{n > 1 ? n : 0}</NavLink>
      </div>
    );`;
  assert.deepEqual(scanSource(ok), []);
});

test('collectKeys: literal keys ok, dynamic keys reported', () => {
  const ok = collectKeys(`t('a.b'); t(i.labelKey); const x = { labelKey: 'c.d' };`);
  assert.deepEqual(ok, { keys: ['a.b', 'c.d'], dynamic: [] });
  for (const src of ["t(c ? 'a.x' : 'a.y')", 't(`nav.${x}`)', 't(k)'])
    assert.equal(collectKeys(src).dynamic.length, 1, src);
});
