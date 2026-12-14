import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolvePlural, type Bundle } from '@endora-commerce/admin-kit/i18n';

/**
 * Review checkpoint B, fix 3 — counted days read naturally in both shipped
 * languages: "1 day / N days", "1 dzień / 2 dni / 5 dni", through the bundles'
 * plural groups. Since spec 206 (WP-5) the selection is the kit's `tPlural`
 * (`resolvePlural` is its pure half), which replaced `translatePlural`.
 */

function shipped(language: 'en' | 'pl'): Bundle {
  return {
    quote_requests: JSON.parse(
      readFileSync(resolve(process.cwd(), `../packages/modules/quote_requests/i18n/${language}.json`), 'utf8'),
    ) as Record<string, string>,
  };
}

function plural(language: 'en' | 'pl', bundle: Bundle, key: string, days: number): string {
  return resolvePlural({
    scope: 'quote_requests',
    key,
    count: days,
    language,
    bundle,
    fallbackBundle: shipped('en'),
    params: { days },
  }).value;
}

describe('quote_requests counted days', () => {
  it.each([
    [1, 'valid 1 day from sharing'],
    [2, 'valid 2 days from sharing'],
    [21, 'valid 21 days from sharing'],
  ])('en %i', (days, expected) => {
    expect(plural('en', shipped('en'), 'share.meta.validityDays', days)).toBe(expected);
  });

  it.each([
    [1, 'ważna 1 dzień od udostępnienia'],
    [2, 'ważna 2 dni od udostępnienia'],
    [5, 'ważna 5 dni od udostępnienia'],
    [22, 'ważna 22 dni od udostępnienia'],
  ])('pl %i', (days, expected) => {
    expect(plural('pl', shipped('pl'), 'share.meta.validityDays', days)).toBe(expected);
  });

  it('answers a Polish reader from the English group, with English rules, when Polish has none', () => {
    // Polish calls 3 `few`; the English group answers whole and English calls 3 `other`.
    expect(plural('pl', {}, 'validity.unshared.days', 3)).toBe('Valid for 3 days from the moment you share the quote.');
  });
});
