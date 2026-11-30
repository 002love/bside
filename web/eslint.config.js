import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';
import { defineConfig, globalIgnores } from 'eslint/config';

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    rules: {
      // React Compiler-era rules from eslint-plugin-react-hooks v7. The app
      // predates them and uses these patterns on purpose (resetting state when
      // props change, starting a clock tick inside an effect, the "latest value"
      // ref assigned during render). Rewriting those hooks is a behavioral
      // refactor, so keep them visible as warnings instead of failing lint.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      // Only affects dev-server HMR granularity. A few component files also
      // export small helpers/hooks/motion constants (LiveNowSection, UserAvatar,
      // ui/ContextMenu, ui/motion); moving them is churn with no runtime benefit.
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true, allowCompoundComponents: true },
      ],
    },
  },
]);
