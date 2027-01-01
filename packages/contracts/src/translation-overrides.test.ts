// Shapes of every route in specs/206-module-translation-overrides/
// contracts/http-api.md, the `i18n.overridesDir` manifest field and the
// `i18n.translations.changed` payload (WP-1 T005). The routes arrive in later
// work packages; these schemas are what they build against.

import { describe, expect, it } from 'vitest';
import { ModuleI18nManifestSchema } from './modules.js';
import { TRANSLATION_FORM_MAX_CHARACTERS } from './translation-messages.js';
import {
  TranslationFormsSchema,
  DeleteTranslationOrphanBodySchema,
  DeleteTranslationOverrideBodySchema,
  GetTranslationEntryQuerySchema,
  GetTranslationEntryResponseSchema,
  ImportTranslationsQuerySchema,
  ImportTranslationsResponseSchema,
  ListTranslationLanguagesResponseSchema,
  ListTranslationScopeChannelsResponseSchema,
  ListTranslationsQuerySchema,
  ListTranslationsResponseSchema,
  PutTranslationOverrideBodySchema,
  PutTranslationOverrideResponseSchema,
  RefreshStorefrontCatalogueResponseSchema,
  ReviewTranslationOverrideBodySchema,
  StorefrontCatalogueResponseSchema,
  StorefrontTranslationOverridesQuerySchema,
  StorefrontTranslationOverridesResponseSchema,
  TRANSLATION_CSV_COLUMNS,
  TRANSLATION_CSV_FILE_REFUSALS,
  TRANSLATION_CSV_IMPORT_COLUMNS,
  TRANSLATION_CSV_MAX_BYTES,
  TRANSLATION_CSV_MAX_ROWS,
  TRANSLATION_IMPORT_ROW_CODES,
  TRANSLATIONS_CHANGED_EVENT,
  ExportTranslationsQuerySchema,
  ImportTranslationsRefusedDetailsSchema,
  TranslationImportFindingSchema,
  TranslationKeyRenamesSchema,
  TranslationFindingSchema,
  TranslationOverrideInvalidDetailsSchema,
  TranslationsChangedEventPayloadSchema,
  TranslationsChangedSignalSchema,
  TranslationSummaryResponseSchema,
  storefrontTranslationCacheTags,
} from './translation-overrides.js';

const CHANNEL = '0b6f3f5e-2c1d-4d6e-9a3b-6a1f0c2d3e4f';

const identity = {
  surface: 'platform',
  namespace: 'carts',
  key: 'minicart.item_count',
  language: 'pl',
  salesChannelId: null,
} as const;

const row = {
  surface: 'platform',
  namespace: 'carts',
  key: 'minicart.item_count',
  shape: 'plural',
  source: 'module',
  placeholders: ['count'],
  tags: [],
  perLanguage: {
    en: { effective: { one: '{count} item', other: '{count} items' }, inheritedFrom: { layer: 'default', language: 'en' } },
    de: {
      effective: { one: '{count} Artikel', other: '{count} Artikel' },
      inheritedFrom: { layer: 'instance', language: 'de' },
      override: { forms: { one: '{count} Artikel', other: '{count} Artikel' }, status: 'current', revision: 2 },
    },
    ja: { effective: { one: '{count} item', other: '{count} items' }, inheritedFrom: { layer: 'default', language: 'en' } },
    xx: { effective: null, inheritedFrom: null },
  },
};

describe('ListTranslationsQuerySchema', () => {
  it('applies defaults', () => {
    expect(ListTranslationsQuerySchema.parse({})).toEqual({
      surface: 'platform',
      scope: 'instance',
      page: 1,
      pageSize: 50,
    });
  });

  it('normalises repeatable fields and coerces paging from the query string', () => {
    const parsed = ListTranslationsQuerySchema.parse({
      surface: 'storefront',
      namespace: 'carts',
      languages: ['en', 'pl'],
      q: '  cart ',
      scope: CHANNEL,
      filter: 'missingIn:de',
      page: '2',
      pageSize: '100',
    });
    expect(parsed).toEqual({
      surface: 'storefront',
      namespace: ['carts'],
      languages: ['en', 'pl'],
      q: 'cart',
      scope: CHANNEL,
      filter: 'missingIn:de',
      page: 2,
      pageSize: 100,
    });
  });

  it.each(['overridden', 'missingIn:pl', 'status:base_changed', 'status:orphaned', 'source:module', 'source:overlay'])(
    'accepts the filter %s',
    (filter) => {
      expect(ListTranslationsQuerySchema.safeParse({ filter }).success).toBe(true);
    },
  );

  it.each([
    { filter: 'status:stale' },
    { filter: 'missingIn:de-AT' },
    { filter: 'source:core' },
    { pageSize: '101' },
    { page: '0' },
    { scope: 'channel-a' },
    { surface: 'admin' },
    { languages: ['EN'] },
  ])('refuses %j', (query) => {
    expect(ListTranslationsQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe('ListTranslationsResponseSchema', () => {
  it('accepts a page of rows with inheritance per language', () => {
    expect(ListTranslationsResponseSchema.parse({ data: { items: [row], total: 1, page: 1, pageSize: 50 } }).data.items).toHaveLength(1);
  });

  it('refuses an unknown layer or status', () => {
    const bad = {
      ...row,
      perLanguage: { ...row.perLanguage, en: { effective: { other: 'x' }, inheritedFrom: { layer: 'pack', language: 'en' } } },
    };
    expect(ListTranslationsResponseSchema.safeParse({ data: { items: [bad], total: 1, page: 1, pageSize: 50 } }).success).toBe(false);
  });
});

describe('overlay module id (issue #2479, spec 206 US2/US8)', () => {
  it('keeps moduleId on an overlay inheritance and chain step, and the writers on the row', () => {
    const named = {
      ...row,
      source: 'overlay' as const,
      overlayModuleIds: ['acme_wording', 'ovl_b'],
      perLanguage: {
        pl: {
          effective: { other: 'Zlecenie' },
          inheritedFrom: { layer: 'overlay', language: 'pl', moduleId: 'acme_wording' },
        },
      },
    };
    const listed = ListTranslationsResponseSchema.parse({ data: { items: [named], total: 1, page: 1, pageSize: 50 } });
    expect(listed.data.items[0]!.overlayModuleIds).toEqual(['acme_wording', 'ovl_b']);
    expect(listed.data.items[0]!.perLanguage['pl']!.inheritedFrom).toEqual({
      layer: 'overlay',
      language: 'pl',
      moduleId: 'acme_wording',
    });
    expect(listed.data.items[0]!.source).toBe('overlay');

    const entry = {
      ...named,
      reference: [],
      perLanguage: {
        pl: {
          ...named.perLanguage.pl,
          requiredCategories: ['other'],
          chain: [{ layer: 'overlay', language: 'pl', forms: { other: 'Zlecenie' }, moduleId: 'acme_wording' }],
        },
      },
    };
    const read = GetTranslationEntryResponseSchema.parse({ data: entry });
    expect(read.data.perLanguage['pl']!.chain[0]).toEqual({
      layer: 'overlay',
      language: 'pl',
      forms: { other: 'Zlecenie' },
      moduleId: 'acme_wording',
    });
  });

  it('still accepts a row that names no overlay module', () => {
    const listed = ListTranslationsResponseSchema.parse({ data: { items: [row], total: 1, page: 1, pageSize: 50 } });
    expect(listed.data.items[0]!.overlayModuleIds).toBeUndefined();
    expect(listed.data.items[0]!.perLanguage['en']!.inheritedFrom).toEqual({ layer: 'default', language: 'en' });
  });

  it('refuses an empty or overlong module id', () => {
    const inherited = (moduleId: string) => ({
      ...row,
      perLanguage: {
        pl: { effective: { other: 'x' }, inheritedFrom: { layer: 'overlay', language: 'pl', moduleId } },
      },
    });
    const page = (items: unknown[]) => ({ data: { items, total: 1, page: 1, pageSize: 50 } });
    expect(ListTranslationsResponseSchema.safeParse(page([inherited('')])).success).toBe(false);
    expect(ListTranslationsResponseSchema.safeParse(page([inherited('x'.repeat(65))])).success).toBe(false);
    expect(
      ListTranslationsResponseSchema.safeParse(page([{ ...row, overlayModuleIds: [''] }])).success,
    ).toBe(false);
    expect(
      GetTranslationEntryResponseSchema.safeParse({
        data: {
          ...row,
          reference: [],
          perLanguage: {
            pl: {
              effective: { other: 'x' },
              inheritedFrom: { layer: 'overlay', language: 'pl' },
              requiredCategories: ['other'],
              chain: [{ layer: 'overlay', language: 'pl', forms: { other: 'x' }, moduleId: '' }],
            },
          },
        },
      }).success,
    ).toBe(false);
  });

  it('keeps source as module or overlay', () => {
    expect(
      ListTranslationsResponseSchema.safeParse({
        data: { items: [{ ...row, source: 'acme_wording' }], total: 1, page: 1, pageSize: 50 },
      }).success,
    ).toBe(false);
  });
});

describe('entry', () => {
  it('reads the entry query with a default scope', () => {
    expect(GetTranslationEntryQuerySchema.parse({ surface: 'platform', namespace: 'carts', key: 'a.b' })).toEqual({
      surface: 'platform',
      namespace: 'carts',
      key: 'a.b',
      scope: 'instance',
    });
    expect(GetTranslationEntryQuerySchema.safeParse({ namespace: 'carts' }).success).toBe(false);
  });

  it('carries required categories, the reference, the chain and the old base', () => {
    const entry = {
      ...row,
      reference: [
        { language: 'en', forms: { one: '{count} item', other: '{count} items' } },
        { language: 'pl', forms: { one: '{count} pozycja', other: '{count} pozycji' } },
      ],
      perLanguage: {
        de: {
          ...row.perLanguage.de,
          requiredCategories: ['one', 'other'],
          chain: [
            { layer: 'instance', language: 'de', forms: { one: '{count} Artikel', other: '{count} Artikel' } },
            { layer: 'default', language: 'en', forms: { one: '{count} item', other: '{count} items' } },
          ],
          previousBase: { one: '{count} item', other: '{count} items' },
        },
      },
    };
    expect(GetTranslationEntryResponseSchema.safeParse({ data: entry }).success).toBe(true);
  });
});

describe('override writes', () => {
  it('PUT body: identity, forms and an optional revision', () => {
    const body = { ...identity, forms: { one: 'a', few: 'b', many: 'c', other: 'd' } };
    expect(PutTranslationOverrideBodySchema.parse(body)).toEqual(body);
    expect(PutTranslationOverrideBodySchema.parse({ ...body, revision: 3, salesChannelId: CHANNEL }).revision).toBe(3);
  });

  it('PUT body leaves form completeness to validateOverride, not to the schema', () => {
    // A missing category is a TRANSLATION_OVERRIDE_INVALID finding (422), not a 400.
    expect(PutTranslationOverrideBodySchema.safeParse({ ...identity, forms: { one: 'a' } }).success).toBe(true);
  });

  it.each([
    { forms: { singular: 'a' } },
    { forms: { other: 1 } },
    { language: 'pl-PL' },
    { salesChannelId: 'web' },
    { surface: 'admin' },
    { revision: 0 },
    { key: '' },
  ])('PUT body refuses %j', (patch) => {
    expect(PutTranslationOverrideBodySchema.safeParse({ ...identity, forms: { other: 'x' }, ...patch }).success).toBe(false);
  });

  it('PUT response: the row and warnings', () => {
    const response = {
      data: {
        row,
        warnings: [{ code: 'PLACEHOLDER_OMITTED', severity: 'warning', form: 'one', placeholder: 'count' }],
      },
    };
    expect(PutTranslationOverrideResponseSchema.safeParse(response).success).toBe(true);
  });

  it('DELETE and review require the revision; orphan deletion does not', () => {
    expect(DeleteTranslationOverrideBodySchema.safeParse({ ...identity, revision: 4 }).success).toBe(true);
    expect(DeleteTranslationOverrideBodySchema.safeParse(identity).success).toBe(false);
    expect(ReviewTranslationOverrideBodySchema.safeParse({ ...identity, revision: 4 }).success).toBe(true);
    expect(ReviewTranslationOverrideBodySchema.safeParse(identity).success).toBe(false);
    expect(DeleteTranslationOrphanBodySchema.safeParse(identity).success).toBe(true);
  });

  it('the 422 details list findings', () => {
    const details = {
      findings: [
        { code: 'PLURAL_FORM_MISSING', severity: 'error', form: 'few' },
        { code: 'TAG_SET_MISMATCH', severity: 'error', form: 'other', tag: 'b' },
      ],
    };
    expect(TranslationOverrideInvalidDetailsSchema.parse(details)).toEqual(details);
    expect(TranslationFindingSchema.safeParse({ code: 'SOMETHING_ELSE', severity: 'error' }).success).toBe(false);
  });
});

describe('summary and languages', () => {
  it('summary: completeness per surface and module, counts per status', () => {
    const summary = {
      data: {
        languages: [
          {
            language: 'de',
            completeness: { overall: 0.25, bySurface: { platform: 0.3 }, byModule: { carts: 1, catalog: 0.1 } },
            statusCounts: { current: 10, base_changed: 1, incompatible: 0, orphaned: 2 },
          },
        ],
        moduleNames: { carts: 'Carts', catalog: 'Catalog' },
      },
    };
    expect(TranslationSummaryResponseSchema.safeParse(summary).success).toBe(true);
    const over = JSON.parse(JSON.stringify(summary)) as typeof summary;
    over.data.languages[0]!.completeness.overall = 1.5;
    expect(TranslationSummaryResponseSchema.safeParse(over).success).toBe(false);
  });

  it('summary: names each module it lists, by id (issue #2480)', () => {
    const summary = { data: { languages: [], moduleNames: { carts: 'Koszyki', catalog: 'Katalog' } } };
    expect(TranslationSummaryResponseSchema.parse(summary).data).toMatchObject({
      moduleNames: { carts: 'Koszyki', catalog: 'Katalog' },
    });
    expect(TranslationSummaryResponseSchema.safeParse({ data: { languages: [] } }).success).toBe(false);
  });

  it('languages: code, native label, shipped, completeness', () => {
    const response = {
      data: [
        { code: 'en', nativeLabel: 'English', shipped: true, completeness: 1 },
        { code: 'de', nativeLabel: 'Deutsch', shipped: false, completeness: 0.12 },
      ],
    };
    expect(ListTranslationLanguagesResponseSchema.parse(response)).toEqual(response);
    expect(ListTranslationLanguagesResponseSchema.safeParse({ data: [{ code: 'de-DE', nativeLabel: 'x', shipped: false, completeness: 0 }] }).success).toBe(false);
  });

  it('scope channels: id, code, name and whether the channel is active — inactive ones included', () => {
    const response = {
      data: [
        { id: '7d4c7a52-3c0e-4a8e-9d55-0b5d9e0f6a11', code: 'b2b', name: { 'en-US': 'Wholesale', 'pl-PL': 'Hurt' }, active: true },
        { id: '1f0e9b0a-2d3c-4b5a-8e7f-6a5b4c3d2e1f', code: 'outlet', name: { en: 'Outlet' }, active: false },
      ],
    };
    expect(ListTranslationScopeChannelsResponseSchema.parse(response)).toEqual(response);
    expect(ListTranslationScopeChannelsResponseSchema.safeParse({ data: [{ ...response.data[0], id: 'b2b' }] }).success).toBe(false);
    expect(ListTranslationScopeChannelsResponseSchema.safeParse({ data: [{ ...response.data[0], name: {} }] }).success).toBe(false);
    const { active: _active, ...withoutActive } = response.data[0]!;
    expect(ListTranslationScopeChannelsResponseSchema.safeParse({ data: [withoutActive] }).success).toBe(false);
  });
});

describe('storefront surface', () => {
  it('catalogue refresh answers the hash and fetchedAt', () => {
    expect(
      RefreshStorefrontCatalogueResponseSchema.safeParse({ data: { hash: 'a'.repeat(64), fetchedAt: '2026-12-09T10:00:00.000Z' } }).success,
    ).toBe(true);
  });

  it('delivery query: a translation language and an optional channel code', () => {
    expect(StorefrontTranslationOverridesQuerySchema.parse({ language: 'pl' })).toEqual({ language: 'pl' });
    expect(StorefrontTranslationOverridesQuerySchema.parse({ language: 'pl', salesChannel: 'b2b' })).toEqual({ language: 'pl', salesChannel: 'b2b' });
    expect(StorefrontTranslationOverridesQuerySchema.safeParse({ language: 'pl-PL' }).success).toBe(false);
  });

  it('delivery response: entries only', () => {
    const response = { data: { language: 'pl', channel: null, revision: 7, entries: { 'cart.title': 'Koszyk' } } };
    expect(StorefrontTranslationOverridesResponseSchema.parse(response)).toEqual(response);
    expect(
      StorefrontTranslationOverridesResponseSchema.safeParse({ data: { ...response.data, entries: { a: { other: 'x' } } } }).success,
    ).toBe(false);
  });

  it('storefront app catalogue: hash and flat entries per locale tag', () => {
    expect(StorefrontCatalogueResponseSchema.safeParse({ hash: 'abc', locales: { 'pl-PL': { 'cart.title': 'Koszyk' } } }).success).toBe(true);
  });
});

describe('CSV', () => {
  it('names the columns in order: identity, context for the translator, the override and its revision', () => {
    expect(TRANSLATION_CSV_COLUMNS).toEqual([
      'surface',
      'namespace',
      'key',
      'form',
      'language',
      'channel',
      'placeholders',
      'reference',
      'current',
      'override',
      'status',
      'revision',
    ]);
  });

  it('reads only the identity, the override and the revision on import; the context columns are ignored', () => {
    expect(TRANSLATION_CSV_IMPORT_COLUMNS).toEqual(['surface', 'namespace', 'key', 'form', 'language', 'channel', 'override', 'revision']);
    for (const column of TRANSLATION_CSV_IMPORT_COLUMNS) expect(TRANSLATION_CSV_COLUMNS).toContain(column);
  });

  it('caps an imported file at 5 MB', () => {
    expect(TRANSLATION_CSV_MAX_BYTES).toBe(5 * 1024 * 1024);
  });

  it('export query: the list query without paging', () => {
    const parsed = ExportTranslationsQuerySchema.parse({
      languages: 'de',
      namespace: ['orders', 'carts'],
      scope: CHANNEL,
      filter: 'status:base_changed',
    });
    expect(parsed).toEqual({
      surface: 'platform',
      languages: ['de'],
      namespace: ['orders', 'carts'],
      scope: CHANNEL,
      filter: 'status:base_changed',
    });
    expect(ExportTranslationsQuerySchema.parse({})).toEqual({ surface: 'platform', scope: 'instance' });
    expect(Object.keys(ExportTranslationsQuerySchema.shape)).not.toContain('page');
    expect(ExportTranslationsQuerySchema.safeParse({ filter: 'nonsense' }).success).toBe(false);
  });

  it('import query: dryRun from the query string, defaulting to a dry run', () => {
    expect(ImportTranslationsQuerySchema.parse({})).toEqual({ dryRun: true });
    expect(ImportTranslationsQuerySchema.parse({ dryRun: 'false' })).toEqual({ dryRun: false });
    expect(ImportTranslationsQuerySchema.parse({ dryRun: 'true' })).toEqual({ dryRun: true });
    expect(ImportTranslationsQuerySchema.safeParse({ dryRun: 'yes' }).success).toBe(false);
  });

  it('import response: the counts and every finding per row, named by its spreadsheet row', () => {
    const response = {
      data: {
        dryRun: true,
        applied: false,
        rowsRead: 3,
        overridesChanged: 1,
        overridesUnchanged: 0,
        rowsWithErrors: 1,
        findings: [
          {
            row: 2,
            code: 'PLACEHOLDER_UNKNOWN',
            severity: 'error',
            namespace: 'orders',
            key: 'detail.title',
            language: 'de',
            form: 'other',
            placeholder: 'x',
          },
          { row: 3, code: 'VERSION_CONFLICT', severity: 'error' },
        ],
      },
    };
    expect(ImportTranslationsResponseSchema.parse(response)).toEqual(response);
  });

  it('import finding: a validation code or a row refusal, never another string; the header is row 1', () => {
    for (const code of TRANSLATION_IMPORT_ROW_CODES) {
      expect(TranslationImportFindingSchema.safeParse({ row: 2, code, severity: 'error' }).success, code).toBe(true);
    }
    expect(TRANSLATION_IMPORT_ROW_CODES).toEqual([
      'SURFACE_UNSUPPORTED',
      'KEY_UNKNOWN',
      'LANGUAGE_DISABLED',
      'CHANNEL_UNKNOWN',
      'FORM_UNKNOWN',
      'ROW_DUPLICATE',
      'REVISION_INVALID',
      'VERSION_CONFLICT',
    ]);
    expect(TranslationImportFindingSchema.safeParse({ row: 2, code: 'PLACEHOLDER_OMITTED', severity: 'warning' }).success).toBe(true);
    expect(TranslationImportFindingSchema.safeParse({ row: 2, code: 'SOMETHING_ELSE', severity: 'error' }).success).toBe(false);
    expect(TranslationImportFindingSchema.safeParse({ row: 1, code: 'KEY_UNKNOWN', severity: 'error' }).success).toBe(false);
  });

  it('a refused real import carries its findings in the 422 details', () => {
    const details = { findings: [{ row: 4, code: 'EMPTY', severity: 'error', form: 'few' }] };
    expect(ImportTranslationsRefusedDetailsSchema.parse(details)).toEqual(details);
  });

  it('a refused file names why in details.code', () => {
    expect(TRANSLATION_CSV_FILE_REFUSALS).toEqual([
      'csv_empty',
      'csv_columns_missing',
      'csv_columns_duplicate',
      'csv_too_large',
      'csv_too_many_rows',
      'csv_encoding',
    ]);
  });
});

describe('translation CSV — review fixes (#2456)', () => {
  it('caps an import at 5,000 rows with an override', () => {
    expect(TRANSLATION_CSV_MAX_ROWS).toBe(5000);
  });

  it('a finding may name its column and its scope; the scope is null for the whole instance', () => {
    const finding = { row: 2, code: 'KEY_UNKNOWN', severity: 'error', column: 'key', salesChannelId: null };
    expect(TranslationImportFindingSchema.parse(finding)).toEqual(finding);
    expect(TranslationImportFindingSchema.safeParse({ ...finding, salesChannelId: '00000000-0000-4000-8000-0000000000c1' }).success).toBe(true);
    expect(TranslationImportFindingSchema.safeParse({ ...finding, column: 'note' }).success).toBe(false);
  });
});

describe('key renames', () => {
  it('renames.json is a flat map of old key to new key', () => {
    expect(TranslationKeyRenamesSchema.parse({ 'cart.count_one': 'cart.count', 'a.b': 'a.c' })).toEqual({
      'cart.count_one': 'cart.count',
      'a.b': 'a.c',
    });
  });

  it.each([
    ['a nested value', { a: { b: 'c' } }],
    ['an empty target', { a: '' }],
    ['a key renamed to itself', { a: 'a' }],
    ['an array', ['a', 'b']],
  ])('refuses %s', (_label, value) => {
    expect(TranslationKeyRenamesSchema.safeParse(value).success).toBe(false);
  });
});

describe('events', () => {
  it('names the in-process event and its payload', () => {
    expect(TRANSLATIONS_CHANGED_EVENT).toBe('i18n.translations.changed');
    expect(TranslationsChangedEventPayloadSchema.parse({ surface: 'platform', language: 'de', scope: 'instance' })).toEqual({
      surface: 'platform',
      language: 'de',
      scope: 'instance',
    });
    expect(TranslationsChangedEventPayloadSchema.safeParse({ surface: 'platform', language: 'de', scope: 'global' }).success).toBe(false);
  });

  // Spec 206 (WP-6 review) — a full drop (reconnect, reset, unreadable message) names no
  // language and no surface: every derived cache drops everything.
  it("carries a full drop as scope 'all'", () => {
    expect(TranslationsChangedEventPayloadSchema.parse({ scope: 'all' })).toEqual({ scope: 'all' });
    expect(TranslationsChangedEventPayloadSchema.safeParse({ scope: 'instance' }).success).toBe(false);
  });

  it('describes the cross-process signal', () => {
    const signal = { surface: 'platform', namespace: 'carts', language: 'pl', salesChannelId: null, revision: 12 };
    expect(TranslationsChangedSignalSchema.parse(signal)).toEqual(signal);
    expect(TranslationsChangedSignalSchema.safeParse({ ...signal, salesChannelId: CHANNEL }).success).toBe(true);
  });
});

describe('manifest i18n.overridesDir', () => {
  it('is optional and leaves bundlesDir defaulted', () => {
    expect(ModuleI18nManifestSchema.parse({})).toEqual({ bundlesDir: 'i18n' });
    expect(ModuleI18nManifestSchema.parse({ overridesDir: 'i18n/overrides' })).toEqual({
      bundlesDir: 'i18n',
      overridesDir: 'i18n/overrides',
    });
  });

  it('refuses an empty overridesDir', () => {
    expect(ModuleI18nManifestSchema.safeParse({ overridesDir: '' }).success).toBe(false);
  });
});

describe('TranslationFormsSchema — the per-form length limit', () => {
  it('accepts a form at the limit and refuses one past it', () => {
    expect(TranslationFormsSchema.safeParse({ other: 'x'.repeat(TRANSLATION_FORM_MAX_CHARACTERS) }).success).toBe(true);
    expect(TranslationFormsSchema.safeParse({ other: 'x'.repeat(TRANSLATION_FORM_MAX_CHARACTERS + 1) }).success).toBe(false);
  });

  it('refuses a 5 MB form without reading it as a message', () => {
    expect(TranslationFormsSchema.safeParse({ other: 'x'.repeat(5_000_000) }).success).toBe(false);
  });
});

// One spelling of the storefront's cache tags, shared by the storefront's read (WP-8) and the
// backend's revalidation (WP-7).
describe('storefrontTranslationCacheTags', () => {
  it('names the language, and the channel when there is one', () => {
    expect(storefrontTranslationCacheTags('pl', 'b2b')).toEqual(['i18n:storefront:pl', 'i18n:storefront:pl:b2b']);
  });

  it('names the language alone for instance wording', () => {
    expect(storefrontTranslationCacheTags('de', undefined)).toEqual(['i18n:storefront:de']);
    expect(storefrontTranslationCacheTags('de', null)).toEqual(['i18n:storefront:de']);
    expect(storefrontTranslationCacheTags('de', '')).toEqual(['i18n:storefront:de']);
  });
});

describe('TranslationOverrideStateSchema — the scope of an orphan listed elsewhere (review of #2448)', () => {
  it('accepts an override with and without the scope it is held at', async () => {
    const { TranslationOverrideStateSchema } = await import('./translation-overrides.js');
    const state = { forms: { other: 'x' }, status: 'orphaned', revision: 1 };
    expect(TranslationOverrideStateSchema.parse(state)).toEqual(state);
    const channel = '6a7e0f4e-6c39-4d63-9b8c-2f0e7b1a0011';
    expect(TranslationOverrideStateSchema.parse({ ...state, salesChannelId: channel }).salesChannelId).toBe(channel);
    expect(TranslationOverrideStateSchema.safeParse({ ...state, salesChannelId: 'web' }).success).toBe(false);
  });
});
