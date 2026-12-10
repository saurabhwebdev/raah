// F-10: AST scan for hard-coded UI strings in .tsx files (TypeScript compiler, no regex on source).
// Flags: JSX text, string literals in JSX attributes (except non-text attributes), string literals
// anywhere inside JSX expression children (ternaries, &&, ...), and string defaults in destructuring
// / parameter initialisers. String arguments of t(...) are fine.
import ts from 'typescript';

const NON_TEXT_ATTRS = new Set([
  'className',
  'key',
  'type',
  'role',
  'to',
  'id',
  'htmlFor',
  'name',
  'href',
  'variant',
  'size',
  'dir',
  'lang',
  'target',
  'rel',
  'autoComplete',
  'inputMode',
  'aria-busy',
  'aria-live',
  'aria-hidden',
  'aria-current',
  'aria-expanded',
  'aria-haspopup',
]);
const hasLetters = (s) => /\p{L}{2,}/u.test(s);
const isStr = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

function isTCallArg(n) {
  const p = n.parent;
  return (
    p &&
    ts.isCallExpression(p) &&
    ts.isIdentifier(p.expression) &&
    p.expression.text === 't' &&
    p.arguments[0] === n
  );
}

function insideJsxExpression(n) {
  for (let c = n.parent; c; c = c.parent) {
    if (ts.isJsxExpression(c))
      return !(c.parent && ts.isJsxAttribute(c.parent) && NON_TEXT_ATTRS.has(c.parent.name.getText()));
    if (ts.isJsxAttribute(c)) return !NON_TEXT_ATTRS.has(c.name.getText());
    if (ts.isFunctionLike(c) && !ts.isArrowFunction(c)) return false;
  }
  return false;
}

export function scanSource(source, fileName = 'x.tsx') {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out = [];
  const at = (n, what, s) => {
    const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
    out.push(`${fileName}:${line + 1}: ${what} "${s.trim()}"`);
  };
  const visit = (n) => {
    if (ts.isJsxText(n) && hasLetters(n.text)) at(n, 'JSX text', n.text.replace(/\s+/g, ' '));
    else if (isStr(n) && hasLetters(n.text) && !isTCallArg(n)) {
      const p = n.parent;
      if (ts.isJsxAttribute(p) && !NON_TEXT_ATTRS.has(p.name.getText())) at(n, 'attribute', n.text);
      else if (!ts.isJsxAttribute(p) && insideJsxExpression(n)) at(n, 'string in JSX expression', n.text);
      else if ((ts.isBindingElement(p) || ts.isParameter(p)) && p.initializer === n)
        at(n, 'default value', n.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
