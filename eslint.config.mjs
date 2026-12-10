import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', 'poc/**', 'tests/repo/**'] },
  ...tseslint.configs.recommended,
);
