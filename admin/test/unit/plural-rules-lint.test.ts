/**
 * Spec 206, WP-5 (T054) — admin sources select plural forms through the kit.
 *
 * A screen that calls `Intl.PluralRules` itself picks a category with the
 * reader's rules and then looks the suffixed key up key by key, which pairs an
 * Arabic `zero` with an English group that has no such form (FR-015). The lint
 * rule refuses the call outside `packages/admin-kit/src/i18n/`; this pins what
 * it refuses, what it leaves alone, and where it applies.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ESLint, Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

interface RestrictedSyntax {
  selector: string;
  message: string;
}

const rootPath = resolve(process.cwd(), '..');
const rootConfig = pathToFileURL(resolve(rootPath, 'eslint.config.js')).href;
const { pluralRulesSelectors } = (await import(/* @vite-ignore */ rootConfig)) as {
  pluralRulesSelectors: () => RestrictedSyntax[];
};

function findings(source: string): number {
  const linter = new Linter({ configType: 'flat' });
  const messages = linter.verify(source, {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    rules: { 'no-restricted-syntax': ['error', ...pluralRulesSelectors()] },
  });
  const fatal = messages.find((message) => message.fatal);
  if (fatal) throw new Error(fatal.message);
  return messages.length;
}

describe('Intl.PluralRules in admin sources (spec 206 WP-5)', () => {
  it.each([
    "t(`k.${new Intl.PluralRules(language).select(n)}`);",
    'const rules = new Intl.PluralRules(language);',
    "const supported = Intl.PluralRules.supportedLocalesOf(['de']);",
    'const { PluralRules } = Intl;',
    'const rules = new globalThis.Intl.PluralRules(language);',
  ])('refuses %s', (source) => {
    expect(findings(source)).toBe(1);
  });

  it.each([
    "tPlural('orders', 'lines', n);",
    'new Intl.NumberFormat(language).format(n);',
    'const PluralRules = 1;',
  ])('leaves %s alone', (source) => {
    expect(findings(source)).toBe(0);
  });

  async function ruleIds(path: string): Promise<string[]> {
    const eslint = new ESLint({ cwd: rootPath });
    const config = (await eslint.calculateConfigForFile(path)) as { rules?: Record<string, unknown> };
    const rule = config.rules?.['no-restricted-syntax'];
    if (!Array.isArray(rule)) return [];
    return (rule.slice(1) as RestrictedSyntax[]).map((entry) => entry.selector);
  }

  it.each([
    'packages/modules/orders/src/admin/line-groups.tsx',
    'packages/modules/quote_requests/src/admin/share-confirm.ts',
    'packages/admin-shell/src/App.tsx',
    'packages/admin-kit/src/components/save-session/SaveSessionSummary.tsx',
    'packages/page-builder-admin/src/email/email-template-layout.ts',
  ])('applies to %s', async (path) => {
    const selectors = await ruleIds(path);
    for (const { selector } of pluralRulesSelectors()) expect(selectors).toContain(selector);
  });

  it.each(['packages/admin-kit/src/i18n/TranslationProvider.tsx', 'packages/modules/orders/src/admin/line-groups.test.tsx'])(
    'does not apply to %s',
    async (path) => {
      const selectors = await ruleIds(path);
      for (const { selector } of pluralRulesSelectors()) expect(selectors).not.toContain(selector);
    },
  );
});
