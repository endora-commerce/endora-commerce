import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Issue #3898, part 3 — the inventory guide says how to settle the stock of orders sent before the
 * 0.118.0 upgrade, in English and in Polish, and says the returns sentence in the same words the
 * screen does: a returned parcel the settling cannot see is entered by hand afterwards.
 */
const ROOT = resolve(__dirname, '../../../..');
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8');
const guide = {
  en: read('packages/modules/inventory/docs/inventory.md'),
  pl: read('docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/inventory.md'),
};
const screen = {
  en: JSON.parse(read('packages/modules/orders/i18n/en.json')) as Record<string, string>,
  pl: JSON.parse(read('packages/modules/orders/i18n/pl.json')) as Record<string, string>,
};

describe('the guide to settling orders sent before the upgrade (issue #3898)', () => {
  it.each(['en', 'pl'] as const)('has the section in %s, with its route, its permission and the CLI', (language) => {
    const text = guide[language];
    expect(text).toContain('{#settling-sent-before-upgrade}');
    expect(text).toContain('`/orders/stock-settlement`');
    expect(text).toContain('`inventory:write`');
    expect(text).toContain('--apply --settlement=<id>');
    // The two forward references of the release before point at the section now, not at a later release.
    expect(text).not.toMatch(/(later release|kolejne wydanie)[^.]*#3898/);
    expect(text.match(/\(#settling-sent-before-upgrade\)/g)?.length).toBe(2);
  });

  it.each(['en', 'pl'] as const)('says the returns sentence in %s as the screen does', (language) => {
    const sentence = screen[language]['stockSettlement.returns']!;
    expect(sentence).toBeTruthy();
    expect(guide[language]).toContain(`**${sentence}**`);
  });
});
