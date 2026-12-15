// Admin (React + Vite) ESLint config — extends the shared root config and
// adds the React-specific plugins this app's source relies on (the root
// config is framework-agnostic; see its header comment).
import rootConfig, {
  developerIdAriaLabelSelectors,
  pluralRulesSelectors,
  rawDateInputSelectors,
  rawEnumInJsxSelectors,
} from '../eslint.config.js';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';

export default [
  ...rootConfig,
  {
    files: ['**/*.ts', '**/*.tsx'],
    plugins: {
      'react-hooks': reactHooks,
      'jsx-a11y': jsxA11y,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'jsx-a11y/alt-text': 'warn',
    },
  },
  // Issues #1434 and #1475 — the root config's raw-enum and developer-id
  // aria-label rules, over this workspace's own screens (the root's globs are
  // relative to the repository root).
  // Spec 206 (WP-5): and `Intl.PluralRules`, over `.ts` too — plural forms are
  // the kit's `tPlural`. Issue #1881: and a native `type="date"`, which follows
  // the browser locale — a day is entered through the kit's `DateInput`.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.ts', '**/*.test.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...rawEnumInJsxSelectors(),
        ...developerIdAriaLabelSelectors(),
        ...pluralRulesSelectors(),
        ...rawDateInputSelectors(),
      ],
    },
  },
];
