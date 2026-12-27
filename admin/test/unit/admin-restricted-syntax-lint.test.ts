/**
 * Issue #2533 — every admin-wide `no-restricted-syntax` rule reaches every admin source.
 *
 * A later config block's list replaces an earlier one's, and a glob of the root config matches
 * nothing for a package with a config of its own. So each file is resolved here from the directory
 * its own lint run starts in, and has to have the whole of `adminRestrictedSyntax()`.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

interface RestrictedSyntax {
  selector: string;
  message: string;
}
type Selectors = () => RestrictedSyntax[];

const rootPath = resolve(process.cwd(), '..');
const rootConfig = (await import(/* @vite-ignore */ pathToFileURL(resolve(rootPath, 'eslint.config.js')).href)) as {
  adminRestrictedSyntax: Selectors;
  developerIdAriaLabelSelectors: Selectors;
  pluralRulesSelectors: Selectors;
  rawDateInputSelectors: Selectors;
  rawEnumInJsxSelectors: Selectors;
};
const selectorsOf = (list: RestrictedSyntax[]): string[] => list.map((entry) => entry.selector);

async function effectiveSelectors(cwd: string, path: string): Promise<string[]> {
  const config = (await new ESLint({ cwd: resolve(rootPath, cwd) }).calculateConfigForFile(path)) as {
    rules?: Record<string, unknown>;
  };
  const rule = config.rules?.['no-restricted-syntax'];
  return Array.isArray(rule) ? selectorsOf(rule.slice(1) as RestrictedSyntax[]) : [];
}

describe('the admin-wide lint rules (issue #2533)', () => {
  it('are the raw enum, developer id, plural and raw date input rules', () => {
    expect(selectorsOf(rootConfig.adminRestrictedSyntax())).toEqual([
      ...selectorsOf(rootConfig.rawEnumInJsxSelectors()),
      ...selectorsOf(rootConfig.developerIdAriaLabelSelectors()),
      ...selectorsOf(rootConfig.pluralRulesSelectors()),
      ...selectorsOf(rootConfig.rawDateInputSelectors()),
    ]);
  });

  it.each([
    ['admin', 'src/main.tsx'],
    ['packages/admin-shell', 'src/App.tsx'],
    ['packages/admin-shell', 'src/modules/platform/CommandHooksPage.tsx'],
    ['packages/admin-kit', 'src/components/save-session/SaveSessionSummary.tsx'],
    ['packages/page-builder-admin', 'src/chrome/CatalogPickers.tsx'],
    ['packages/modules/orders', 'src/admin/line-groups.tsx'],
    ['.', 'backend/src/apps/example/modules/example/admin/Screen.tsx'],
  ])('all reach a source of %s in its own lint run', async (cwd, path) => {
    expect(await effectiveSelectors(cwd, path)).toEqual(selectorsOf(rootConfig.adminRestrictedSyntax()));
  });
});
