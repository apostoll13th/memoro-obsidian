import tseslint from 'typescript-eslint';
export default tseslint.config({ ignores: ['main.js', 'node_modules/**', 'dist/**'] },
  ...tseslint.configs.recommended,
  { files: ['**/*.ts'], rules: { '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }] } });
