import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type {
  AdminI18nTranslatePort,
  ComparisonOwnerView,
  ComparisonAttributeRow,
  ComparisonDisplayMode,
} from '@endora-commerce/contracts';
import {
  AssetByteFetcher,
  IMAGE_FALLBACK_BYTES,
} from './asset-byte-fetcher.js';
import {
  ComparisonPdfRenderer,
  filterRowsByMode,
  pickOrientation,
} from './comparison-pdf-renderer.js';

const bundles = Object.fromEntries(
  (['en', 'pl'] as const).map((language) => [
    language,
    JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>,
  ]),
) as Record<string, Record<string, string>>;
const i18n: Pick<AdminI18nTranslatePort, 'translate'> = {
  translate: async (moduleId, key, language) => bundles[language]?.[key] ?? `${moduleId}.${key}`,
};

/**
 * T051 — Unit test for the PDF document-definition. Asserts on the
 * pdfmake document object (no bytes stream) so the test is fast and
 * deterministic.
 */

describe('pickOrientation', () => {
  it('returns landscape when product count >= 3', () => {
    expect(pickOrientation(3)).toBe('landscape');
    expect(pickOrientation(4)).toBe('landscape');
  });

  it('returns portrait for 1 or 2 products', () => {
    expect(pickOrientation(0)).toBe('portrait');
    expect(pickOrientation(1)).toBe('portrait');
    expect(pickOrientation(2)).toBe('portrait');
  });
});

describe('filterRowsByMode', () => {
  const rows: ComparisonAttributeRow[] = [
    {
      key: 'a',
      label: { en: 'A' },
      valueType: 'string',
      values: ['x', 'x'],
      rowClass: 'common',
    },
    {
      key: 'b',
      label: { en: 'B' },
      valueType: 'string',
      values: ['x', 'y'],
      rowClass: 'different',
    },
  ];

  it("keeps every row in 'all' mode", () => {
    expect(filterRowsByMode(rows, 'all')).toHaveLength(2);
  });
  it("keeps only common rows in 'common'", () => {
    const filtered = filterRowsByMode(rows, 'common');
    expect(filtered.map((r) => r.key)).toEqual(['a']);
  });
  it("keeps only different rows in 'differences'", () => {
    const filtered = filterRowsByMode(rows, 'differences');
    expect(filtered.map((r) => r.key)).toEqual(['b']);
  });
});

// ---------------------------------------------------------------------------
// Document-definition assertions (single render).
// ---------------------------------------------------------------------------

class StubAssetFetcher extends AssetByteFetcher {
  constructor(private readonly fail = false) {
    super();
  }
  override async fetch(_url: string): Promise<Buffer> {
    if (this.fail) return IMAGE_FALLBACK_BYTES;
    return Buffer.from('ok');
  }
}

function fixtureView(overrides: Partial<ComparisonOwnerView> = {}): ComparisonOwnerView {
  return {
    id: '00000000-0000-4000-8000-000000000111',
    shareToken: 'AAAAAAAAAAAAAAAAAAAAAA',
    displayMode: 'all',
    maxProducts: 4,
    // The owner exports their own comparison, so the figures in it are their
    // organisation's.
    pricedFor: 'organization',
    hiddenProductCount: 0,
    products: [
      productSummary('p1', 'Red Widget', 'http://localhost/red.png', 1900),
      productSummary('p2', 'Blue Widget', 'http://localhost/blue.png', 2400),
      productSummary('p3', 'Green Widget', null, null),
    ],
    comparableAttributes: [
      {
        key: 'color',
        label: { en: 'Color' },
        valueType: 'string',
        values: ['red', 'blue', 'green'],
        rowClass: 'different',
      },
      {
        key: 'material',
        label: { en: 'Material' },
        valueType: 'string',
        values: ['steel', 'steel', 'steel'],
        rowClass: 'common',
      },
    ],
    createdAt: '2026-05-01T12:00:00.000Z',
    updatedAt: '2026-05-01T12:00:00.000Z',
    ...overrides,
  };
}

function productSummary(
  id: string,
  name: string,
  primaryAssetUrl: string | null,
  amount: number | null,
) {
  return {
    id,
    sku: `SKU-${id}`,
    name,
    slug: id,
    type: 'simple' as const,
    primaryAssetUrl,
    price: amount === null ? null : { amount, currency: 'PLN' },
    available: true,
    addedAt: '2026-05-01T12:00:00.000Z',
  };
}

describe('ComparisonPdfRenderer.buildDocumentDefinition', () => {
  const renderer = new ComparisonPdfRenderer(i18n);

  it('emits one column per product plus the label column', async () => {
    const view = fixtureView();
    const def = await renderer.buildDocumentDefinition(view, new StubAssetFetcher());
    const table = (def.content as Array<{ table?: { body: unknown[][] } }>).find(
      (c) => c.table !== undefined,
    );
    expect(table?.table?.body[0]).toHaveLength(view.products.length + 1);
  });

  it("includes both rows in 'all' mode (one common + one different)", async () => {
    const def = await renderer.buildDocumentDefinition(fixtureView(), new StubAssetFetcher());
    const table = (def.content as Array<{ table?: { body: unknown[][] } }>).find(
      (c) => c.table !== undefined,
    );
    // headerRow + 2 body rows
    expect(table?.table?.body).toHaveLength(3);
  });

  it("emits only different rows in 'differences' mode", async () => {
    const view = fixtureView({ displayMode: 'differences' as ComparisonDisplayMode });
    const def = await renderer.buildDocumentDefinition(view, new StubAssetFetcher());
    const table = (def.content as Array<{ table?: { body: unknown[][] } }>).find(
      (c) => c.table !== undefined,
    );
    // header + 1 body row (the 'color' different row)
    expect(table?.table?.body).toHaveLength(2);
  });

  it('chooses landscape orientation for 3+ products', async () => {
    const def = await renderer.buildDocumentDefinition(fixtureView(), new StubAssetFetcher());
    expect(def.pageOrientation).toBe('landscape');
  });

  it('chooses portrait orientation for 2 products', async () => {
    const view = fixtureView({ products: fixtureView().products.slice(0, 2) });
    const def = await renderer.buildDocumentDefinition(view, new StubAssetFetcher());
    expect(def.pageOrientation).toBe('portrait');
  });

  it('substitutes a placeholder when image fetch fails', async () => {
    const def = await renderer.buildDocumentDefinition(fixtureView(), new StubAssetFetcher(true));
    // The renderer never throws on a fetch failure — placeholder bytes
    // ride into the document definition unchanged.
    expect(def.content).toBeDefined();
  });
});

/**
 * Review 2, finding 1 (release 0.108.0) — a comparison's price is a resolver
 * amount, and the PDF wrote it as the bare number. Since the owner ruling of
 * 2026-10-25 (worked examples §10.18) it is a unit price shown with its
 * significant places, up to four, at least two (`unitPriceDisplayText`).
 */
describe('ComparisonPdfRenderer — the price is written by the unit-price rule', () => {
  it.each([
    [9.045, '9.045 PLN'],
    [0.0125, '0.0125 PLN'],
    [1.5, '1.50 PLN'],
    [1900, '1900.00 PLN'],
  ])('%s is written as %s', async (amount, text) => {
    const view = fixtureView({ products: [{ ...productSummary('p1', 'Red Widget', null, amount), priceDisplayMode: 'net_only' }] });
    const def = await new ComparisonPdfRenderer(i18n).buildDocumentDefinition(view, new StubAssetFetcher());
    expect(JSON.stringify(def.content)).toContain(JSON.stringify(text));
  });

  it.each([
    ['net_only', 0.23, '100.00 PLN'],
    ['gross_only', 0.23, '123.00 PLN gross'],
    ['gross_only', null, '100.00 PLN net'],
    ['both', 0.23, '100.00 PLN net'],
    [undefined, undefined, '100.00 PLN net'],
  ] as const)('issue #3195 — on a store in %s, at the rate %s, it is %s', async (priceDisplayMode, vatRate, text) => {
    const product = { ...productSummary('p1', 'Red Widget', null, 100), ...(priceDisplayMode ? { priceDisplayMode } : {}), vatRate };
    const def = await new ComparisonPdfRenderer(i18n).buildDocumentDefinition(fixtureView({ products: [product] }), new StubAssetFetcher());
    expect(JSON.stringify(def.content)).toContain(JSON.stringify(text));
  });
});


/**
 * Issue #2605 — the fallback PDF (document templates off) names each attribute row in the
 * export's language, any channel language, instead of English first: the exact tag, then the
 * same primary language, then English, then any label the row has.
 */
describe('ComparisonPdfRenderer — attribute labels in the export language', () => {
  const labelled = fixtureView({
    comparableAttributes: [
      {
        key: 'color',
        label: { 'en-US': 'Colour', 'de-DE': 'Farbe', 'pl-PL': 'Kolor' },
        valueType: 'string',
        values: ['red', 'blue', 'green'],
        rowClass: 'different',
      },
      {
        key: 'material',
        label: { 'pl-PL': 'Materiał' },
        valueType: 'string',
        values: ['steel', 'steel', 'steel'],
        rowClass: 'common',
      },
    ],
  });
  const labels = async (language?: string): Promise<string[]> => {
    const def = await new ComparisonPdfRenderer(i18n).buildDocumentDefinition(labelled, new StubAssetFetcher(), language);
    const table = (def.content as Array<{ table?: { body: Array<Array<{ text?: unknown }>> } }>).find((c) => c.table);
    return table!.table!.body.slice(1).map((row) => String(row[0]!.text));
  };

  it('reads the German label for a German export', async () => {
    expect(await labels('de-DE')).toEqual(['Farbe', 'Materiał']);
  });

  it('reads a label of the same primary language', async () => {
    expect(await labels('de')).toEqual(['Farbe', 'Materiał']);
  });

  it('reads English for a language the row has no label in, and with no language', async () => {
    expect(await labels('fr-FR')).toEqual(['Colour', 'Materiał']);
    expect(await labels()).toEqual(['Colour', 'Materiał']);
  });
});

/** Issue #2734 — the fixed PDF's own copy follows the export language, not just its attribute rows. */
describe('ComparisonPdfRenderer — fixed-layout title and mode caption', () => {
  async function headingAndCaption(mode: ComparisonDisplayMode, language: string) {
    const def = await new ComparisonPdfRenderer(i18n).buildDocumentDefinition(
      fixtureView({ displayMode: mode }),
      new StubAssetFetcher(),
      language,
    );
    const content = def.content as Array<{ text?: string }>;
    return { title: def.info?.title, heading: content[0]?.text, caption: content[1]?.text };
  }

  it('prints the Polish title in the PDF metadata', async () => {
    const { title } = await headingAndCaption('all', 'pl-PL');
    expect(title).toBe('Porównanie produktów');
  });

  it('prints the Polish title in the visible heading', async () => {
    const { heading } = await headingAndCaption('all', 'pl-PL');
    expect(heading).toBe('Porównanie produktów');
  });

  it.each([
    ['all', /wszystkie atrybuty/i],
    ['common', /wspólne atrybuty/i],
    ['differences', /różnice/i],
  ] as const)('prints the Polish %s-mode caption', async (mode, label) => {
    const { caption } = await headingAndCaption(mode, 'pl-PL');
    expect(caption).toMatch(label);
    expect(caption).not.toContain('Mode:');
  });

  it('falls back to the English title and caption for an untranslated export language', async () => {
    const { title, heading, caption } = await headingAndCaption('common', 'de-DE');
    expect(title).toBe('Product comparison');
    expect(heading).toBe(title);
    expect(caption).toBe('Mode: Common attributes only');
  });
});

describe('ComparisonPdfRenderer — explicitly marked placeholder columns', () => {
  it('translates multiple marked columns only, including when a real product has the placeholder name', async () => {
    const names = ['(removed product)', '(removed product)', 'Historical product', '(removed product)'];
    const view = fixtureView({ products: names.map((name, index) => productSummary(`p${index}`, name, null, null)) });
    const translate = vi.fn(i18n.translate);
    const def = await new ComparisonPdfRenderer({ translate }).buildDocumentDefinition(
      view, new StubAssetFetcher(), 'pl-PL', 'channel-a', [1, 3],
    );
    const table = (def.content as Array<{ table?: { body: Array<Array<{ stack?: Array<{ text?: string }> }>> } }>).find((c) => c.table)!.table!;
    expect(table.body[0]!.slice(1).map((cell) => cell.stack?.find((part) => part.text !== undefined)?.text)).toEqual([
      '(removed product)', '(usunięty produkt)', 'Historical product', '(usunięty produkt)',
    ]);
    expect(translate.mock.calls.filter((call) => call[1] === 'pdf.removedProduct')).toHaveLength(1);
  });

  it('does not request placeholder text when there are no marked columns', async () => {
    const translate = vi.fn(i18n.translate);
    await new ComparisonPdfRenderer({ translate }).buildDocumentDefinition(fixtureView(), new StubAssetFetcher(), 'pl-PL', undefined, []);
    expect(translate.mock.calls.map((call) => call[1])).not.toContain('pdf.removedProduct');
  });
});
