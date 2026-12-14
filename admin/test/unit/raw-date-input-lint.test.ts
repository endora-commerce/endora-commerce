/**
 * Issue #1881 — admin sources render a date field through the kit's `DateInput`.
 *
 * A native `<input type="date">` draws its placeholder and its day / month / year
 * order from the browser's locale, not from the admin UI language: a Polish browser
 * showed `dd.mm.rrrr` under English labels. The lint rule refuses `type="date"` in
 * admin code, the raw-enum rule's way (#1434): a site that must keep the native
 * control carries an `eslint-disable-next-line no-restricted-syntax -- <why>`. This
 * pins what the rule refuses, what it leaves alone, and where it applies.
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
// The root config is untyped JavaScript; a computed specifier keeps `tsc` from
// asking for its declarations.
const rootConfig = pathToFileURL(resolve(rootPath, 'eslint.config.js')).href;
const { rawDateInputSelectors } = (await import(/* @vite-ignore */ rootConfig)) as {
  rawDateInputSelectors: () => RestrictedSyntax[];
};

function findings(source: string): string[] {
  const linter = new Linter({ configType: 'flat' });
  const messages = linter.verify(source, {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: { 'no-restricted-syntax': ['error', ...rawDateInputSelectors()] },
  });
  const fatal = messages.find((message) => message.fatal);
  if (fatal) throw new Error(fatal.message);
  return messages.map((message) => message.message);
}

describe('raw date input rule (#1881)', () => {
  it.each([
    '<Input type="date" value={v} onChange={set} />',
    '<input type="date" />',
    "<Input type={'date'} />",
    '<Input type={`date`} />',
    '<TextControl {...props} type="date" />',
  ])('refuses %s', (source) => {
    const messages = findings(source);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/DateInput/);
    expect(messages[0]).toMatch(/#1881/);
  });

  it.each([
    '<DateInput value={v} onChange={set} />',
    '<Input type="datetime-local" />',
    '<Input type="time" />',
    '<Input type="text" />',
    '<Input type={kind} />',
    "const field = { type: 'date' };",
    "onPick({ key: 'age', type: 'date' });",
  ])('leaves %s alone', (source) => {
    expect(findings(source)).toHaveLength(0);
  });

  it('is silenced by a disable comment that gives the reason, the documented escape hatch', () => {
    const source = [
      '// eslint-disable-next-line no-restricted-syntax -- a native control is needed here because …',
      '<input type="date" />;',
    ].join('\n');
    expect(findings(source)).toHaveLength(0);
  });

  async function selectorsFor(cwd: string, path: string): Promise<string[]> {
    const eslint = new ESLint({ cwd });
    const config = (await eslint.calculateConfigForFile(path)) as { rules?: Record<string, unknown> };
    const rule = config.rules?.['no-restricted-syntax'];
    if (!Array.isArray(rule)) return [];
    return (rule.slice(1) as RestrictedSyntax[]).map((entry) => entry.selector);
  }

  it.each([
    'packages/modules/orders/src/admin/pages/OrdersList.tsx',
    'packages/modules/related_payers/src/admin/panels/PayersPanel.tsx',
    'packages/admin-kit/src/components/controls/PlatformControl.tsx',
    'packages/admin-kit/src/i18n/TranslationProvider.tsx',
    'packages/admin-shell/src/App.tsx',
    'backend/src/apps/example/modules/example/admin/Screen.tsx',
  ])('applies to %s', async (path) => {
    const selectors = await selectorsFor(rootPath, path);
    for (const { selector } of rawDateInputSelectors()) expect(selectors).toContain(selector);
  });

  it("applies to the admin application's own sources", async () => {
    const selectors = await selectorsFor(resolve(rootPath, 'admin'), 'src/main.tsx');
    for (const { selector } of rawDateInputSelectors()) expect(selectors).toContain(selector);
  });

  it.each(['packages/modules/orders/src/admin/line-groups.test.tsx'])('does not apply to %s', async (path) => {
    const selectors = await selectorsFor(rootPath, path);
    for (const { selector } of rawDateInputSelectors()) expect(selectors).not.toContain(selector);
  });
});
