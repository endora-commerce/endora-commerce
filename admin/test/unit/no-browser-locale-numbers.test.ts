/**
 * A figure a person reads in the panel is written in the admin UI language —
 * issue #3882. The same amount used to read `1234,56 zł`, `1,234.56 PLN` or
 * `1234.56`, by the currency, by the screen or by the browser. Amounts go
 * through the kit's `formatMoney(amount, currency, language)`, counts through
 * `formatNumber(value, language)`, rates through `formatPercent(share, language)`
 * (`@endora-commerce/admin-kit/lib`).
 *
 * The form of `formatMoney` without a language still exists for consumers
 * outside this repository, so the rule is held here rather than by the type.
 * The population is the same as in `no-browser-locale-dates.test.ts`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { adminSources, repoRoot } from '../helpers/admin-sources';

/** `toFixed(` whose text no person reads as it is, or that is a fallback. Two-way: a stale entry fails too. */
const TO_FIXED: Record<string, { count: number; reason: string }> = {
  'packages/admin-kit/src/lib/money.ts': { count: 1, reason: 'the fallback for a currency code Intl does not know' },
  'packages/modules/carts/src/admin/zones/OrganizationApprovalLimit.tsx': { count: 1, reason: 'the text of a field' },
  'packages/modules/crm/src/admin/lib/labels.ts': { count: 1, reason: 'a typed amount as the decimal string the API takes' },
  'packages/modules/crm/src/admin/pages/OpportunityBoardPage.tsx': { count: 1, reason: 'a sum as a decimal string, written by moneyLabel' },
  'packages/modules/crm/src/admin/pages/analytics/RepEffectivenessCard.tsx': { count: 1, reason: 'a sum as a decimal string, written by moneyLabel' },
  'packages/modules/crm/src/admin/pages/analytics/stall-parts.tsx': { count: 2, reason: 'sums as decimal strings, written by moneyLabel' },
};

const missing = (argument: ts.Expression | undefined): boolean => argument === undefined || argument.getText() === 'undefined';

/** What breaks the rule in one source, each as the line it stands on. */
function findings(text: string, file = 'source.tsx'): { withoutLanguage: string[]; toFixed: number } {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const withoutLanguage: string[] = [];
  let toFixed = 0;
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
    const called = node.expression;
    const name = ts.isPropertyAccessExpression(called) ? called.name.text : called.getText();
    const args = node.arguments ?? [];
    const bad =
      (name === 'formatMoney' && missing(args[2])) ||
      ((name === 'toLocaleString' || name === 'NumberFormat') && missing(args[0]));
    if (bad) withoutLanguage.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    if (name === 'toFixed') toFixed += 1;
  };
  visit(source);
  return { withoutLanguage, toFixed };
}

const all = adminSources().map((file) => ({ file, ...findings(readFileSync(path.join(repoRoot, file), 'utf8'), file) }));

describe('admin figures are written in the admin language (#3882)', () => {
  it('no formatMoney, toLocaleString or Intl.NumberFormat goes without a language', () => {
    const found = all.flatMap((source) => source.withoutLanguage);
    // The one exception: the deprecated no-language fallback of `formatDateTime`, a date.
    expect(found.map((place) => place.replace(/:\d+$/, ''))).toEqual(['packages/admin-kit/src/lib/format.ts']);
  });

  it('every toFixed is listed in TO_FIXED with its reason, and every entry is still exact', () => {
    const found = Object.fromEntries(all.filter(({ toFixed }) => toFixed > 0).map(({ file, toFixed }) => [file, toFixed]));
    expect(found).toEqual(Object.fromEntries(Object.entries(TO_FIXED).map(([file, { count }]) => [file, count])));
  });

  it('the scan tells the forms apart, and still sees the sources', () => {
    expect(
      findings("formatMoney(1, 'PLN');\nformatMoney(1, 'PLN', undefined, { unitPrice: true });\nformatMoney(1, 'PLN', language);\nn.toLocaleString();\nn.toLocaleString(language);\nnew Intl.NumberFormat();\nn?.toLocaleString();\nn.toFixed(2);"),
    ).toEqual({ withoutLanguage: ['source.tsx:1', 'source.tsx:2', 'source.tsx:4', 'source.tsx:6', 'source.tsx:7'], toFixed: 1 });
    expect(all.length).toBeGreaterThan(500);
  });
});
