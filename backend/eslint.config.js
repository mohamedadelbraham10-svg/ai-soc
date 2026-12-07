// Configuration ESLint du backend (Mission 22B).
// Base : règles recommandées JavaScript et TypeScript, sans réécriture de style.
// Une règle s'appuyant sur les types est ajoutée car elle cible un vrai risque d'un serveur
// Express asynchrone : une promesse oubliée (erreur non gérée, écriture non attendue).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'coverage/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts', 'test/**/*.ts'],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.test.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      // « declare global { namespace Express } » est la façon standard d'étendre les types d'Express.
      '@typescript-eslint/no-namespace': ['error', { allowDeclarations: true }],
      // Les variables préfixées par « _ » sont volontairement ignorées (paramètres imposés par une signature).
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrors: 'none',
      }],
    },
  },
);
