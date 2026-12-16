import { describe, expect, it } from 'vitest';
import { ListTranslationsQuerySchema, type TranslationBundleEntries } from '@endora-commerce/contracts';
import {
  TranslationCatalogue,
  type CatalogueOverrideRow,
  type CatalogueOverrideFilter,
} from './translation-catalogue.js';

/**
 * Spec 206 WP-3, T030 / T035 (FR-012, FR-020, FR-021, FR-043) — the editor's
 * queries over the in-memory catalogue: the rows of the list, one entry, and
 * the completeness summary.
 *
 * The catalogue is the English source of every present module: a plural group
 * is one row under its base key (the ruling on #2432), a module that is off
 * has no rows. Each row carries, per shown language, the text a reader at the
 * requested scope gets, where it is inherited from, and the override held at
 * that scope.
 */

const CH = '00000000-0000-4000-8000-0000000000c1';

const BUNDLES: Record<string, Record<string, TranslationBundleEntries>> = {
  en: {
    orders: {
      'detail.title': 'Order',
      'items.count.one': '{count} item',
      'items.count.other': '{count} items',
      'link.help': 'See <b>help</b> for {name}',
    },
    returns: { 'detail.title': 'Return' },
  },
  pl: {
    orders: {
      'detail.title': 'Zamówienie',
      'items.count.one': '{count} pozycja',
      'items.count.few': '{count} pozycje',
      'items.count.other': '{count} pozycji',
    },
    returns: { 'detail.title': 'Zwrot' },
  },
};

const OVERLAY: Record<string, Record<string, TranslationBundleEntries>> = {
  pl: { orders: { 'link.help': 'Zobacz <b>pomoc</b> dla {name}' } },
};

let nextId = 0;
function override(row: Partial<CatalogueOverrideRow> & Pick<CatalogueOverrideRow, 'key' | 'language' | 'forms'>): CatalogueOverrideRow {
  nextId += 1;
  return {
    id: `00000000-0000-4000-8000-${String(nextId).padStart(12, '0')}`,
    namespace: 'orders',
    salesChannelId: null,
    shape: 'message',
    status: 'current',
    revision: 1,
    baseFormsAtSave: null,
    ...row,
  };
}

function catalogue(
  overrides: CatalogueOverrideRow[] = [],
  options: {
    present?: (namespace: string) => boolean;
    enabled?: string[];
    overlay?: Record<string, Record<string, TranslationBundleEntries>>;
    /** language → namespace → key → overlay module id. */
    overlayOwners?: Record<string, Record<string, Record<string, string>>>;
  } = {},
): { catalogue: TranslationCatalogue; filters: CatalogueOverrideFilter[] } {
  const filters: CatalogueOverrideFilter[] = [];
  const overlay = options.overlay ?? OVERLAY;
  return {
    filters,
    catalogue: new TranslationCatalogue({
      snapshot: async (language) => ({
        bundles: new Map(Object.entries(BUNDLES[language] ?? {})),
        overlay: new Map(Object.entries(overlay[language] ?? {})),
        ...(options.overlayOwners?.[language] === undefined
          ? {}
          : {
              overlayOwners: new Map(
                Object.entries(options.overlayOwners[language]!).map(([namespace, keys]) => [namespace, keys]),
              ),
            }),
      }),
      isPresent: options.present ?? ((namespace) => namespace !== 'returns'),
      enabledLanguages: () => options.enabled ?? ['en', 'pl', 'de'],
      readOverrides: async (filter) => {
        filters.push(filter);
        return overrides.filter((row) => {
          if (filter.namespace !== undefined && row.namespace !== filter.namespace) return false;
          if (filter.key !== undefined && row.key !== filter.key) return false;
          if (filter.channel === null) return row.salesChannelId === null;
          if (filter.channel === 'all') return true;
          return row.salesChannelId === null || row.salesChannelId === filter.channel;
        });
      },
    }),
  };
}

function query(raw: Record<string, unknown>) {
  return ListTranslationsQuerySchema.parse(raw);
}

describe('TranslationCatalogue.list — rows (T030, FR-020)', () => {
  it('lists the English source of every present module, a plural group as one row under its base key', async () => {
    const { catalogue: c } = catalogue();
    const page = await c.list(query({ languages: ['en'] }));
    expect(page.items.map((row) => `${row.namespace}.${row.key}`)).toEqual([
      'orders.detail.title',
      'orders.items.count',
      'orders.link.help',
    ]);
    expect(page.total).toBe(3);
    const group = page.items.find((row) => row.key === 'items.count')!;
    expect(group.shape).toBe('plural');
    expect(group.placeholders).toEqual(['count']);
    expect(group.surface).toBe('platform');
    const help = page.items.find((row) => row.key === 'link.help')!;
    expect(help.placeholders).toEqual(['name']);
    expect(help.tags).toEqual(['b']);
  });

  it('leaves out the keys of a module that is off', async () => {
    const { catalogue: c } = catalogue([], { present: () => true });
    const all = await c.list(query({ languages: ['en'] }));
    expect(all.items.some((row) => row.namespace === 'returns')).toBe(true);
    const { catalogue: off } = catalogue();
    const page = await off.list(query({ languages: ['en'], namespace: 'returns' }));
    expect(page.items).toEqual([]);
    expect(page.total).toBe(0);
  });

  it("marks a key an overlay file sets as source 'overlay', the rest as 'module'", async () => {
    const { catalogue: c } = catalogue();
    const page = await c.list(query({ languages: ['en'] }));
    expect(Object.fromEntries(page.items.map((row) => [row.key, row.source]))).toEqual({
      'detail.title': 'module',
      'items.count': 'module',
      'link.help': 'overlay',
    });
    // No writer map: the id is omitted, and the screen keeps the unnamed badge.
    expect(page.items.find((row) => row.key === 'link.help')!.overlayModuleIds).toBeUndefined();
  });

  it('answers the shown languages, every enabled one when none is named', async () => {
    const { catalogue: c } = catalogue();
    const named = await c.list(query({ languages: ['pl'] }));
    expect(Object.keys(named.items[0]!.perLanguage)).toEqual(['pl']);
    const all = await c.list(query({}));
    expect(Object.keys(all.items[0]!.perLanguage)).toEqual(['en', 'pl', 'de']);
  });

  it('gives each language its effective text and where it is inherited from', async () => {
    const { catalogue: c } = catalogue();
    const page = await c.list(query({ languages: ['pl', 'de'] }));
    const title = page.items.find((row) => row.key === 'detail.title')!;
    expect(title.perLanguage['pl']).toEqual({
      effective: { other: 'Zamówienie' },
      inheritedFrom: { layer: 'default', language: 'pl' },
    });
    // No module ships German: the English default answers.
    expect(title.perLanguage['de']).toEqual({
      effective: { other: 'Order' },
      inheritedFrom: { layer: 'default', language: 'en' },
    });
    const help = page.items.find((row) => row.key === 'link.help')!;
    expect(help.perLanguage['pl']!.inheritedFrom).toEqual({ layer: 'overlay', language: 'pl' });
    const group = page.items.find((row) => row.key === 'items.count')!;
    expect(group.perLanguage['pl']!.effective).toEqual({
      one: '{count} pozycja',
      few: '{count} pozycje',
      other: '{count} pozycji',
    });
  });

  it('shows the override held at the scope with its status and revision; the inheritance is what lies beneath it', async () => {
    const { catalogue: c } = catalogue([
      override({ key: 'detail.title', language: 'pl', forms: { other: 'Zlecenie' }, revision: 3 }),
    ]);
    const page = await c.list(query({ languages: ['pl'] }));
    const title = page.items.find((row) => row.key === 'detail.title')!;
    expect(title.perLanguage['pl']).toEqual({
      effective: { other: 'Zlecenie' },
      inheritedFrom: { layer: 'default', language: 'pl' },
      override: { forms: { other: 'Zlecenie' }, status: 'current', revision: 3 },
    });
  });

  it('does not apply an incompatible override, but still shows it', async () => {
    const { catalogue: c } = catalogue([
      override({ key: 'detail.title', language: 'pl', forms: { other: 'Zlecenie' }, status: 'incompatible' }),
    ]);
    const page = await c.list(query({ languages: ['pl'] }));
    const title = page.items.find((row) => row.key === 'detail.title')!;
    expect(title.perLanguage['pl']!.effective).toEqual({ other: 'Zamówienie' });
    expect(title.perLanguage['pl']!.override?.status).toBe('incompatible');
  });
});

describe('TranslationCatalogue — the overlay module that wrote the text (issue #2479)', () => {
  const owners = { pl: { orders: { 'link.help': 'acme_wording' } } };

  it('names that module on the inheritance and on the row', async () => {
    const { catalogue: c } = catalogue([], { overlayOwners: owners });
    const page = await c.list(query({ languages: ['pl'] }));
    const help = page.items.find((row) => row.key === 'link.help')!;
    expect(help.source).toBe('overlay');
    expect(help.overlayModuleIds).toEqual(['acme_wording']);
    expect(help.perLanguage['pl']!.inheritedFrom).toEqual({
      layer: 'overlay',
      language: 'pl',
      moduleId: 'acme_wording',
    });
    const entry = (await c.entry({ surface: 'platform', namespace: 'orders', key: 'link.help', scope: 'instance' }))!;
    expect(entry.perLanguage['pl']!.chain.find((step) => step.layer === 'overlay')).toMatchObject({
      language: 'pl',
      moduleId: 'acme_wording',
    });
  });

  it('lists every writer when different languages are written by different overlays', async () => {
    const { catalogue: c } = catalogue([], {
      overlay: {
        pl: { orders: { 'link.help': 'Pomoc A' } },
        de: { orders: { 'link.help': 'Hilfe B' } },
      },
      overlayOwners: {
        pl: { orders: { 'link.help': 'ovl_b' } },
        de: { orders: { 'link.help': 'ovl_a' } },
      },
    });
    const page = await c.list(query({ languages: ['pl', 'de'] }));
    const help = page.items.find((row) => row.key === 'link.help')!;
    expect(help.overlayModuleIds).toEqual(['ovl_a', 'ovl_b']);
    expect(help.perLanguage['pl']!.inheritedFrom).toEqual({ layer: 'overlay', language: 'pl', moduleId: 'ovl_b' });
    expect(help.perLanguage['de']!.inheritedFrom).toEqual({ layer: 'overlay', language: 'de', moduleId: 'ovl_a' });
  });

  it('keeps the writers on the row when the inherited text is an instance override', async () => {
    const { catalogue: c } = catalogue(
      [override({ key: 'link.help', language: 'pl', forms: { other: 'Instancja <b>pomoc</b> dla {name}' } })],
      { overlayOwners: owners },
    );
    const page = await c.list(query({ languages: ['pl'], scope: CH }));
    const help = page.items.find((row) => row.key === 'link.help')!;
    expect(help.perLanguage['pl']!.inheritedFrom).toEqual({ layer: 'instance', language: 'pl' });
    expect(help.overlayModuleIds).toEqual(['acme_wording']);
    expect(help.source).toBe('overlay');
  });

  it('omits moduleId on a plural group written by more than one overlay, and lists both', async () => {
    const { catalogue: c } = catalogue([], {
      overlay: {
        pl: {
          orders: {
            'items.count.one': 'a',
            'items.count.few': 'b',
            'items.count.many': 'c',
            'items.count.other': 'd',
          },
        },
      },
      overlayOwners: {
        pl: {
          orders: {
            'items.count.one': 'ovl_a',
            'items.count.few': 'ovl_a',
            'items.count.many': 'ovl_b',
            'items.count.other': 'ovl_b',
          },
        },
      },
    });
    const page = await c.list(query({ languages: ['pl'] }));
    const group = page.items.find((row) => row.key === 'items.count')!;
    expect(group.perLanguage['pl']!.inheritedFrom).toEqual({ layer: 'overlay', language: 'pl' });
    expect(group.overlayModuleIds).toEqual(['ovl_a', 'ovl_b']);
  });
});

describe('TranslationCatalogue.list — a channel inherits the instance (T031, FR-022)', () => {
  it('answers the instance override at a channel with no override of its own', async () => {
    const { catalogue: c } = catalogue([
      override({ key: 'detail.title', language: 'pl', forms: { other: 'Zlecenie' } }),
    ]);
    const page = await c.list(query({ languages: ['pl'], scope: CH }));
    const title = page.items.find((row) => row.key === 'detail.title')!;
    expect(title.perLanguage['pl']).toEqual({
      effective: { other: 'Zlecenie' },
      inheritedFrom: { layer: 'instance', language: 'pl' },
    });
  });

  it("answers the channel's own override over the instance one, and shows only the channel's at that scope", async () => {
    const { catalogue: c } = catalogue([
      override({ key: 'detail.title', language: 'pl', forms: { other: 'Zlecenie' } }),
      override({ key: 'detail.title', language: 'pl', forms: { other: 'Zamówienie hurtowe' }, salesChannelId: CH, revision: 2 }),
    ]);
    const page = await c.list(query({ languages: ['pl'], scope: CH }));
    const title = page.items.find((row) => row.key === 'detail.title')!;
    expect(title.perLanguage['pl']).toEqual({
      effective: { other: 'Zamówienie hurtowe' },
      inheritedFrom: { layer: 'instance', language: 'pl' },
      override: { forms: { other: 'Zamówienie hurtowe' }, status: 'current', revision: 2 },
    });
    const instance = await c.list(query({ languages: ['pl'] }));
    expect(instance.items.find((row) => row.key === 'detail.title')!.perLanguage['pl']!.override?.forms).toEqual({
      other: 'Zlecenie',
    });
  });

  it("never reads another channel's rows", async () => {
    const { catalogue: c, filters } = catalogue();
    await c.list(query({ languages: ['pl'], scope: CH }));
    expect(filters.every((filter) => filter.channel === CH)).toBe(true);
  });
});

describe('TranslationCatalogue.list — filters, search and paging (T030, FR-021)', () => {
  it('filters to the keys overridden at the scope in a shown language', async () => {
    const { catalogue: c } = catalogue([
      override({ key: 'detail.title', language: 'pl', forms: { other: 'Zlecenie' } }),
      override({ key: 'link.help', language: 'en', forms: { other: 'Read <b>help</b>' } }),
    ]);
    const page = await c.list(query({ languages: ['pl'], filter: 'overridden' }));
    expect(page.items.map((row) => row.key)).toEqual(['detail.title']);
  });

  it('filters to the keys missing in a language: a plural group lacking a required form is missing', async () => {
    const { catalogue: c } = catalogue();
    const page = await c.list(query({ languages: ['pl'], filter: 'missingIn:pl' }));
    expect(page.items.map((row) => row.key)).toEqual(['items.count']);
    const german = await c.list(query({ languages: ['de'], filter: 'missingIn:de' }));
    expect(german.total).toBe(3);
  });

  it('filters by override status and by source', async () => {
    const { catalogue: c } = catalogue([
      override({ key: 'detail.title', language: 'pl', forms: { other: 'Zlecenie' }, status: 'base_changed' }),
    ]);
    expect((await c.list(query({ languages: ['pl'], filter: 'status:base_changed' }))).items.map((r) => r.key)).toEqual([
      'detail.title',
    ]);
    expect((await c.list(query({ languages: ['pl'], filter: 'source:overlay' }))).items.map((r) => r.key)).toEqual([
      'link.help',
    ]);
  });

  it('searches the key and the text of every shown language, ignoring case', async () => {
    const { catalogue: c } = catalogue();
    expect((await c.list(query({ languages: ['en', 'pl'], q: 'zamówienie' }))).items.map((r) => r.key)).toEqual([
      'detail.title',
    ]);
    expect((await c.list(query({ languages: ['en'], q: 'zamówienie' }))).items).toEqual([]);
    expect((await c.list(query({ languages: ['en'], q: 'ITEMS.COUNT' }))).items.map((r) => r.key)).toEqual(['items.count']);
  });

  it('pages after filtering, and reports the total', async () => {
    const { catalogue: c } = catalogue();
    const first = await c.list(query({ languages: ['en'], pageSize: 2 }));
    const second = await c.list(query({ languages: ['en'], pageSize: 2, page: 2 }));
    expect(first.items.map((r) => r.key)).toEqual(['detail.title', 'items.count']);
    expect(second.items.map((r) => r.key)).toEqual(['link.help']);
    expect([first.total, second.total, second.page, second.pageSize]).toEqual([3, 3, 2, 2]);
  });
});

describe('TranslationCatalogue.entry (T030)', () => {
  it('adds the required forms, the shipped references and the layer chain per language', async () => {
    const { catalogue: c } = catalogue([
      override({ key: 'items.count', language: 'pl', shape: 'plural', forms: { one: 'a', few: 'b', many: 'c', other: 'd' } }),
    ]);
    const entry = (await c.entry({ surface: 'platform', namespace: 'orders', key: 'items.count', scope: 'instance' }))!;
    expect(entry.reference).toEqual([
      { language: 'en', forms: { one: '{count} item', other: '{count} items' } },
      { language: 'pl', forms: { one: '{count} pozycja', few: '{count} pozycje', other: '{count} pozycji' } },
    ]);
    expect(entry.perLanguage['pl']!.requiredCategories).toEqual(['one', 'few', 'many', 'other']);
    expect(entry.perLanguage['en']!.requiredCategories).toEqual(['one', 'other']);
    expect(entry.perLanguage['pl']!.chain.map((step) => `${step.layer}:${step.language}`)).toEqual([
      'instance:pl',
      'default:pl',
      'default:en',
    ]);
    expect(entry.perLanguage['de']!.chain.map((step) => `${step.layer}:${step.language}`)).toEqual(['default:en']);
  });

  it('serves the base a base_changed override was saved over, from the override row', async () => {
    const { catalogue: c } = catalogue([
      override({
        key: 'detail.title',
        language: 'pl',
        forms: { other: 'Zlecenie' },
        status: 'base_changed',
        baseFormsAtSave: { other: 'Zamówienie (stare)' },
      }),
    ]);
    const entry = (await c.entry({ surface: 'platform', namespace: 'orders', key: 'detail.title', scope: 'instance' }))!;
    expect(entry.perLanguage['pl']!.previousBase).toEqual({ other: 'Zamówienie (stare)' });
    expect(entry.perLanguage['en']!.previousBase).toBeUndefined();
  });

  it('answers nothing for an unknown key, a suffixed key of a group, or a module that is off', async () => {
    const { catalogue: c } = catalogue();
    expect(await c.entry({ surface: 'platform', namespace: 'orders', key: 'nope', scope: 'instance' })).toBeNull();
    expect(await c.entry({ surface: 'platform', namespace: 'orders', key: 'items.count.one', scope: 'instance' })).toBeNull();
    expect(await c.entry({ surface: 'platform', namespace: 'returns', key: 'detail.title', scope: 'instance' })).toBeNull();
    expect(await c.entry({ surface: 'storefront', namespace: 'storefront', key: 'x', scope: 'instance' })).toBeNull();
  });
});

describe('TranslationCatalogue.summary — completeness (T035, FR-012, FR-043)', () => {
  it('counts a plural group only when every required form of the language is present', async () => {
    const { catalogue: c } = catalogue();
    const summary = await c.summary();
    const byLanguage = Object.fromEntries(summary.languages.map((entry) => [entry.language, entry]));
    expect(byLanguage['en']!.completeness.overall).toBe(1);
    // pl: the title and (through the overlay) the help text; the group lacks `many`.
    expect(byLanguage['pl']!.completeness.overall).toBeCloseTo(2 / 3);
    expect(byLanguage['pl']!.completeness.byModule).toEqual({ orders: 2 / 3 });
    expect(byLanguage['pl']!.completeness.bySurface).toEqual({ platform: 2 / 3 });
    expect(byLanguage['de']!.completeness.overall).toBe(0);
  });

  it('counts an instance override that completes a group, never a channel override', async () => {
    const forms = { one: 'a', few: 'b', many: 'c', other: 'd' };
    const channelOnly = catalogue([
      override({ key: 'items.count', language: 'pl', shape: 'plural', forms, salesChannelId: CH }),
    ]).catalogue;
    expect((await channelOnly.summary()).languages.find((l) => l.language === 'pl')!.completeness.overall).toBeCloseTo(2 / 3);
    const instance = catalogue([override({ key: 'items.count', language: 'pl', shape: 'plural', forms })]).catalogue;
    expect((await instance.summary()).languages.find((l) => l.language === 'pl')!.completeness.overall).toBe(1);
  });

  it('counts the overrides of each language by status, every scope included', async () => {
    const { catalogue: c } = catalogue([
      override({ key: 'detail.title', language: 'pl', forms: { other: 'a' } }),
      override({ key: 'detail.title', language: 'pl', forms: { other: 'b' }, salesChannelId: CH, status: 'orphaned' }),
      override({ key: 'link.help', language: 'pl', forms: { other: 'c' }, status: 'base_changed' }),
    ]);
    const pl = (await c.summary()).languages.find((l) => l.language === 'pl')!;
    expect(pl.statusCounts).toEqual({ current: 1, base_changed: 1, incompatible: 0, orphaned: 1 });
  });
});

describe('TranslationCatalogue — the storefront surface (spec 206 WP-7, T073)', () => {
  const STOREFRONT: Record<string, TranslationBundleEntries> = {
    en: { 'cart.add': 'Add to cart', 'cart.items.one': '{count} item', 'cart.items.other': '{count} items' },
    pl: { 'cart.add': 'Dodaj do koszyka' },
  };

  function storefront(overrides: CatalogueOverrideRow[] = []): TranslationCatalogue {
    return new TranslationCatalogue({
      surface: 'storefront',
      snapshot: async (language) => ({
        bundles: new Map(STOREFRONT[language] ? [['storefront', STOREFRONT[language]!]] : []),
        overlay: new Map(),
      }),
      isPresent: (namespace) => namespace === 'storefront',
      enabledLanguages: () => ['en', 'pl'],
      readOverrides: async () => overrides,
    });
  }

  it('lists the storefront keys, rows marked storefront, plural groups as one row', async () => {
    const page = await storefront().list(ListTranslationsQuerySchema.parse({ surface: 'storefront' }));
    expect(page.items.map((row) => [row.surface, row.namespace, row.key, row.shape])).toEqual([
      ['storefront', 'storefront', 'cart.add', 'message'],
      ['storefront', 'storefront', 'cart.items', 'plural'],
    ]);
    expect(page.items[0]!.perLanguage['pl']!.effective).toEqual({ other: 'Dodaj do koszyka' });
  });

  it('answers the platform surface with nothing, and the platform catalogue answers the storefront with nothing', async () => {
    expect((await storefront().list(ListTranslationsQuerySchema.parse({ surface: 'platform' }))).total).toBe(0);
    const { catalogue: platform } = catalogue();
    expect((await platform.list(ListTranslationsQuerySchema.parse({ surface: 'storefront' }))).total).toBe(0);
  });

  it('serves an entry with the storefront override layered in', async () => {
    const entry = await storefront([
      override({ namespace: 'storefront', key: 'cart.add', language: 'pl', forms: { other: 'Do koszyka' } }),
    ]).entry({ surface: 'storefront', namespace: 'storefront', key: 'cart.add', scope: 'instance' });
    expect(entry?.surface).toBe('storefront');
    expect(entry?.perLanguage['pl']?.effective).toEqual({ other: 'Do koszyka' });
    expect(entry?.perLanguage['pl']?.inheritedFrom).toEqual({ layer: 'default', language: 'pl' });
  });

  it('counts its summary under the storefront surface', async () => {
    const summary = await storefront().summary();
    const pl = summary.languages.find((language) => language.language === 'pl')!;
    expect(Object.keys(pl.completeness.bySurface)).toEqual(['storefront']);
    expect(pl.completeness.overall).toBe(0.5);
  });
});
