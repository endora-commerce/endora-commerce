import { describe, expect, it } from 'vitest';
import { resolvePlural } from '@endora-commerce/admin-kit/i18n';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';

/**
 * T050 / FR-015 — the admin kit's plural resolution (spec 206, WP-5).
 *
 * The form is selected with the rules of the language that **answers**, and a
 * group falls back to English **as a unit**: an untranslated group never pairs
 * the reader's category with an English form, and a translated group never
 * borrows a missing form from English.
 */
describe('resolvePlural', () => {
  const en: Bundle = {
    carts: {
      'items.one': '{count} item',
      'items.other': '{count} items',
    },
  };
  const pl: Bundle = {
    carts: {
      'items.one': '{count} pozycja',
      'items.few': '{count} pozycje',
      'items.many': '{count} pozycji',
      'items.other': '{count} pozycji (ułamek)',
    },
  };

  it('selects the reader-language form with the reader-language rules', () => {
    const out = resolvePlural({ scope: 'carts', key: 'items', count: 3, language: 'pl', bundle: pl, fallbackBundle: en });
    expect(out).toEqual({ value: '3 pozycje', outcome: 'requested' });
    expect(resolvePlural({ scope: 'carts', key: 'items', count: 5, language: 'pl', bundle: pl, fallbackBundle: en }).value).toBe(
      '5 pozycji',
    );
  });

  it('falls back to the English group and selects with English rules', () => {
    // Polish calls 2 `few`; English calls it `other`. The English group answers
    // whole, so the reader sees the English `other` form.
    const out = resolvePlural({ scope: 'carts', key: 'items', count: 2, language: 'pl', bundle: {}, fallbackBundle: en });
    expect(out).toEqual({ value: '2 items', outcome: 'en' });
  });

  it('selects with English rules for a language CLDR gives a `zero` category', () => {
    // Arabic calls 0 `zero`; the English group has no `zero` and English calls 0 `other`.
    const out = resolvePlural({ scope: 'carts', key: 'items', count: 0, language: 'ar', bundle: {}, fallbackBundle: en });
    expect(out.value).toBe('0 items');
  });

  it('never borrows a missing form from English when the reader-language group exists', () => {
    const partial: Bundle = { carts: { 'items.other': '{count} pozycji' } };
    const out = resolvePlural({ scope: 'carts', key: 'items', count: 1, language: 'pl', bundle: partial, fallbackBundle: en });
    expect(out).toEqual({ value: '1 pozycji', outcome: 'requested' });
  });

  it('treats a group without `other` as absent', () => {
    const noOther: Bundle = { carts: { 'items.one': '{count} pozycja' } };
    const out = resolvePlural({ scope: 'carts', key: 'items', count: 1, language: 'pl', bundle: noOther, fallbackBundle: en });
    expect(out).toEqual({ value: '1 item', outcome: 'en' });
  });

  it('offers `count` as a placeholder and keeps a caller-supplied one', () => {
    expect(resolvePlural({ scope: 'carts', key: 'items', count: 7, language: 'en', bundle: en }).value).toBe('7 items');
    expect(
      resolvePlural({ scope: 'carts', key: 'items', count: 1200, language: 'en', bundle: en, params: { count: '1,200' } }).value,
    ).toBe('1,200 items');
  });

  it('answers the `scope.key` placeholder when no language has the group', () => {
    const out = resolvePlural({ scope: 'carts', key: 'missing', count: 1, language: 'pl', bundle: pl, fallbackBundle: en });
    expect(out).toEqual({ value: 'carts.missing', outcome: 'placeholder' });
  });

  it('answers a language no module ships from its overrides, else from English', () => {
    const de: Bundle = { carts: { 'items.one': '{count} Artikel', 'items.other': '{count} Artikel' } };
    expect(resolvePlural({ scope: 'carts', key: 'items', count: 4, language: 'de', bundle: de, fallbackBundle: en }).value).toBe(
      '4 Artikel',
    );
    expect(resolvePlural({ scope: 'carts', key: 'items', count: 4, language: 'de', bundle: {}, fallbackBundle: en }).value).toBe(
      '4 items',
    );
  });

  it('does not read an enum-like lone `.other` key as a plural group (the English source decides)', () => {
    // `kind.other` is the label of the enum value `other`, not a plural form.
    const enumLike: Bundle = { crm: { 'kind.other': 'Other', 'kind.lead': 'Lead' } };
    expect(resolvePlural({ scope: 'crm', key: 'kind', count: 3, language: 'en', bundle: enumLike })).toEqual({
      value: 'crm.kind',
      outcome: 'placeholder',
    });
  });

  it("decides plural vs message from the English source, not from the reader's bundle", () => {
    const englishMessage: Bundle = { crm: { 'kind.other': 'Other' } };
    const polishForms: Bundle = { crm: { 'kind.few': 'Inne', 'kind.other': 'Inne' } };
    expect(
      resolvePlural({ scope: 'crm', key: 'kind', count: 3, language: 'pl', bundle: polishForms, fallbackBundle: englishMessage })
        .outcome,
    ).toBe('placeholder');
  });

  it('renders a tagged form as plain text', () => {
    const tagged: Bundle = { carts: { 'items.one': '<b>{count}</b> item', 'items.other': '<b>{count}</b> items' } };
    expect(resolvePlural({ scope: 'carts', key: 'items', count: 2, language: 'en', bundle: tagged }).value).toBe('2 items');
  });
});

describe('resolve — plain text over the shared message format', () => {
  it('drops formatting tags and keeps their text', async () => {
    const { resolve } = await import('@endora-commerce/admin-kit/i18n');
    const out = resolve({
      scope: 'cms',
      key: 'consent',
      language: 'en',
      bundle: { cms: { consent: 'I accept the <link:terms>terms</link:terms> of <b>{shop}</b>' } },
      params: { shop: 'Acme' },
    });
    expect(out.value).toBe('I accept the terms of Acme');
  });

  it('inserts a value verbatim, never re-scanning it for tags', async () => {
    const { resolve } = await import('@endora-commerce/admin-kit/i18n');
    const out = resolve({
      scope: 'cms',
      key: 'hello',
      language: 'en',
      bundle: { cms: { hello: 'Hello {name}' } },
      params: { name: '<b>{x}</b>' },
    });
    expect(out.value).toBe('Hello <b>{x}</b>');
  });
});
