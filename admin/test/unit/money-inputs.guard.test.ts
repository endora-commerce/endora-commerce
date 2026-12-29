import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Issue #3817: the browser's own number field drops the decimal sign its language does not use, so
 * `150,50` is saved as 15050. A field for an amount or a rate is a `DecimalInput`; this fails when a
 * new one is not. Whole numbers keep `type="number"`.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** Fields that match and hold no money: `file` → why. */
const NOT_MONEY: Record<string, string> = {
  'packages/modules/cms/src/admin/pages/BrandPage.tsx': 'sizes and ratios of the brand theme',
  'packages/modules/forms/src/admin/components/ConditionRuleEditor.tsx': 'the number a form condition compares with',
  'packages/modules/forms/src/admin/components/FieldInspector.tsx': 'the limits of a form field',
};

const DECIMAL = /step="(?:any|0?\.\d+)"|step=\{0?\.\d+\}|inputMode="decimal"/;
/** What the field is bound to, or named after. */
const MONEY = /(?:value|id|name|aria-label|label)=[^\n]*(?:price|amount|cost\b|refund|total|budget|percent|surcharge|fee\b|\brate\b)/i;

function screens(): string[] {
  const roots = [
    ...['admin-kit', 'admin-shell'].map((name) => join(ROOT, 'packages', name, 'src')),
    ...readdirSync(join(ROOT, 'packages/modules')).map((name) => join(ROOT, 'packages/modules', name, 'src/admin')),
  ];
  return roots.flatMap((root) => {
    try {
      return readdirSync(root, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
        .map((file) => join(root, file));
    } catch {
      return [];
    }
  });
}

/** The number fields of a source that hold a decimal or an amount, as `line` numbers. */
export function moneyInNumberFields(source: string): number[] {
  return [...source.matchAll(/type="number"/g)].flatMap((match) => {
    const element = source.slice(source.lastIndexOf('<', match.index), source.indexOf('/>', match.index));
    return DECIMAL.test(element) || MONEY.test(element) ? [source.slice(0, match.index).split('\n').length] : [];
  });
}

describe('amounts are not typed into the browser’s number field', () => {
  it('recognises one, and leaves a whole number alone', () => {
    expect(moneyInNumberFields('<Input\n type="number"\n step="0.01"\n value={x}\n/>')).toEqual([2]);
    expect(moneyInNumberFields('<Input type="number" value={agreedUnitPrice} />')).toEqual([1]);
    expect(moneyInNumberFields('<Input type="number" min={1} value={quantity} />')).toEqual([]);
  });

  it('finds none in the admin', () => {
    const files = screens();
    expect(files.length).toBeGreaterThan(300);
    const found = files.flatMap((file) => {
      const name = relative(ROOT, file);
      return name in NOT_MONEY ? [] : moneyInNumberFields(readFileSync(file, 'utf8')).map((line) => `${name}:${line}`);
    });
    expect(found, 'use DecimalInput from @endora-commerce/admin-kit/ui').toEqual([]);
  });

  it('exempts only files that still have such a field', () => {
    for (const file of Object.keys(NOT_MONEY)) {
      expect(moneyInNumberFields(readFileSync(join(ROOT, file), 'utf8')), file).not.toEqual([]);
    }
  });
});
