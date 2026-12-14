import type {
  TranslationEntry,
  TranslationLanguageEntry,
  TranslationRow,
} from '@endora-commerce/contracts';

/**
 * Spec 206 WP-4 — the editor API's answers, shaped by the WP-1 contracts
 * (`packages/contracts/src/translation-overrides.ts`). The API itself is WP-3's
 * (#2419); these tests mock the module's own client over it.
 */

export const CHANNEL_ID = '00000000-0000-4000-8000-0000000000c1';
export const OTHER_CHANNEL_ID = '00000000-0000-4000-8000-0000000000c2';

/**
 * An orphaned channel override as WP-3 lists it at the instance scope under
 * `filter=status:orphaned`: the channel is named in `override.salesChannelId`,
 * and nothing resolves for the key any more.
 */
export function orphanRow(salesChannelId: string, key: string): TranslationRow {
  const [namespace, ...rest] = key.split('.');
  return {
    surface: 'platform',
    namespace: namespace!,
    key: rest.join('.'),
    shape: 'message',
    source: 'module',
    placeholders: [],
    tags: [],
    perLanguage: {
      en: { effective: null, inheritedFrom: null },
      pl: {
        effective: null,
        inheritedFrom: null,
        override: { forms: { other: 'Stara etykieta' }, status: 'orphaned', revision: 7, salesChannelId },
      },
    },
  };
}

export const LANGUAGES: TranslationLanguageEntry[] = [
  { code: 'en', nativeLabel: 'English', shipped: true, completeness: 1 },
  { code: 'pl', nativeLabel: 'Polski', shipped: true, completeness: 0.98 },
  { code: 'de', nativeLabel: 'Deutsch', shipped: false, completeness: 0.12 },
  { code: 'ja', nativeLabel: '日本語', shipped: false, completeness: 0 },
];

export const SUMMARY = {
  languages: [
    {
      language: 'pl',
      completeness: { overall: 0.98, bySurface: { platform: 0.98 }, byModule: { quote_requests: 1, carts: 0.9 } },
      statusCounts: { current: 10, base_changed: 3, incompatible: 1, orphaned: 2 },
    },
    {
      language: 'de',
      completeness: { overall: 0.12, bySurface: { platform: 0.12 }, byModule: { quote_requests: 0.5, carts: 0 } },
      statusCounts: { current: 4, base_changed: 0, incompatible: 0, orphaned: 0 },
    },
  ],
  moduleNames: { quote_requests: 'Quote requests', carts: 'Carts' },
} as const;

export function messageRow(over: Partial<TranslationRow> = {}): TranslationRow {
  return {
    surface: 'platform',
    namespace: 'quote_requests',
    key: 'actions.submit.label',
    shape: 'message',
    source: 'module',
    placeholders: [],
    tags: [],
    perLanguage: {
      en: { effective: { other: 'Send request' }, inheritedFrom: { layer: 'default', language: 'en' } },
      pl: {
        effective: { other: 'Poproś o wycenę' },
        inheritedFrom: null,
        override: { forms: { other: 'Poproś o wycenę' }, status: 'current', revision: 2 },
      },
    },
    ...over,
  };
}

export function pluralRow(): TranslationRow {
  return {
    surface: 'platform',
    namespace: 'carts',
    key: 'minicart.item_count',
    shape: 'plural',
    source: 'overlay',
    placeholders: ['count'],
    tags: [],
    perLanguage: {
      en: { effective: { one: '{count} item', other: '{count} items' }, inheritedFrom: { layer: 'default', language: 'en' } },
      pl: {
        effective: { one: '{count} produkt', few: '{count} produkty', many: '{count} produktów', other: '{count} produktu' },
        inheritedFrom: { layer: 'overlay', language: 'pl' },
      },
    },
  };
}

export function messageEntry(over: Partial<TranslationEntry> = {}): TranslationEntry {
  return {
    surface: 'platform',
    namespace: 'customer_accounts',
    key: 'greeting',
    shape: 'message',
    source: 'module',
    placeholders: ['name'],
    tags: [],
    reference: [
      { language: 'en', forms: { other: 'Hello, {name}' } },
      { language: 'pl', forms: { other: 'Witaj, {name}' } },
    ],
    perLanguage: {
      en: {
        effective: { other: 'Hello, {name}' },
        inheritedFrom: { layer: 'default', language: 'en' },
        requiredCategories: ['other'],
        chain: [{ layer: 'default', language: 'en', forms: { other: 'Hello, {name}' } }],
      },
      pl: {
        effective: { other: 'Witaj, {name}' },
        inheritedFrom: { layer: 'default', language: 'pl' },
        requiredCategories: ['other'],
        chain: [
          { layer: 'default', language: 'pl', forms: { other: 'Witaj, {name}' } },
          { layer: 'default', language: 'en', forms: { other: 'Hello, {name}' } },
        ],
      },
    },
    ...over,
  };
}

export function pluralEntry(): TranslationEntry {
  return {
    surface: 'platform',
    namespace: 'carts',
    key: 'minicart.item_count',
    shape: 'plural',
    source: 'module',
    placeholders: ['count'],
    tags: [],
    reference: [
      { language: 'en', forms: { one: '{count} item', other: '{count} items' } },
      { language: 'pl', forms: { one: '{count} produkt', few: '{count} produkty', many: '{count} produktów', other: '{count} produktu' } },
    ],
    perLanguage: {
      en: {
        effective: { one: '{count} item', other: '{count} items' },
        inheritedFrom: { layer: 'default', language: 'en' },
        requiredCategories: ['one', 'other'],
        chain: [{ layer: 'default', language: 'en', forms: { one: '{count} item', other: '{count} items' } }],
      },
      pl: {
        effective: { one: '{count} produkt', few: '{count} produkty', many: '{count} produktów', other: '{count} produktu' },
        inheritedFrom: { layer: 'default', language: 'pl' },
        requiredCategories: ['one', 'few', 'many', 'other'],
        chain: [],
      },
      ja: {
        effective: { one: '{count} item', other: '{count} items' },
        inheritedFrom: { layer: 'default', language: 'en' },
        requiredCategories: ['other'],
        chain: [],
      },
    },
  };
}
