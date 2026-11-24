import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['**/node_modules/**', '**/dist/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['apps/console/src/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
    rules: {
      // These packages' entry points pull in node:crypto, which the browser bundle can't contain.
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            { name: '@trimtab/core', message: 'Import values from @trimtab/core/domain; only types from @trimtab/core.', allowTypeImports: true },
            { name: '@trimtab/policy', message: 'Only types from @trimtab/policy in the browser.', allowTypeImports: true },
            { name: '@trimtab/pipeline', message: 'Only types from @trimtab/pipeline in the browser.', allowTypeImports: true },
          ],
        },
      ],
    },
  },
);
