import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ComparisonDisplayMode, ComparisonOwnerView } from '@endora-commerce/contracts';
import { I18nService, MissingKeyLogger } from '@endora-commerce/mod-i18n/backend';
import { ComparisonPdfRenderer } from '../../../../packages/modules/comparisons/src/backend/services/comparison-pdf-renderer.js';
import { AssetByteFetcher } from '../../../../packages/modules/comparisons/src/backend/services/asset-byte-fetcher.js';

const CHANNEL_A = '00000000-0000-4000-8000-00000000000a';
const CHANNEL_B = '00000000-0000-4000-8000-00000000000b';
const bundles = Object.fromEntries(
  (['en', 'pl'] as const).map((language) => [
    language,
    JSON.parse(readFileSync(new URL(`../../../../packages/modules/comparisons/i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>,
  ]),
) as Record<string, Record<string, string>>;

const message = (text: string) => ({ shape: 'message' as const, forms: { other: text }, status: 'current' as const });

function translator(options: { missingPolish?: boolean } = {}): I18nService {
  const instance = new Map([['comparisons', new Map([['pdf.title', message('Tytuł instancji')]])]]);
  const englishOverride = new Map([['comparisons', new Map([
    ['pdf.title', message('English fallback from the resolver')],
    ['pdf.mode.differences', message('English differences override')],
    ['pdf.removedProduct', message('English removed-product fallback')],
  ])]]);
  const channels = new Map([
    [CHANNEL_A, new Map([['pdf.title', message('Tytuł kanału A')], ['pdf.mode.common', message('Tryb kanału A')], ['pdf.removedProduct', message('Usunięty w kanale A')]])],
    [CHANNEL_B, new Map([['pdf.title', message('Tytuł kanału B')]])],
  ]);
  return new I18nService({
    em: () => { throw new Error('PDF translation must not read the database'); },
    missingKeyLogger: new MissingKeyLogger({ logger: { info: () => {} } }),
    snapshot: {
      get: async (language) => ({
        language,
        bundleVersion: 1,
        overrideRevision: 0,
        bundles: new Map([['comparisons', language === 'pl' && options.missingPolish ? {} : bundles[language] ?? {}]]),
        overlay: new Map(),
        overlayOwners: new Map(),
        instance: language === 'pl' && !options.missingPolish ? instance : language === 'en' ? englishOverride : new Map(),
      }),
    },
    channelDeltas: {
      get: async (language, channelId) =>
        language === 'pl' && channelId !== null
          ? new Map([['comparisons', channels.get(channelId) ?? new Map()]])
          : new Map(),
    },
    ambientReader: () => null,
  });
}

const view: ComparisonOwnerView = {
  id: '00000000-0000-4000-8000-000000000111',
  shareToken: 'AAAAAAAAAAAAAAAAAAAAAA',
  displayMode: 'all',
  maxProducts: 4,
  pricedFor: 'organization',
  hiddenProductCount: 0,
  products: [],
  comparableAttributes: [],
  createdAt: '2026-05-01T12:00:00.000Z',
  updatedAt: '2026-05-01T12:00:00.000Z',
};

async function pdfCopy(renderer: ComparisonPdfRenderer, mode: ComparisonDisplayMode, language: string, channelId?: string) {
  const def = await renderer.buildDocumentDefinition(
    { ...view, displayMode: mode }, new AssetByteFetcher(), language, channelId,
  );
  const content = def.content as Array<{ text?: string }>;
  return { metadata: def.info?.title, heading: content[0]?.text, caption: content[1]?.text };
}

describe('fixed comparison PDF through the translation port', () => {
  it.each([
    ['all', 'Tryb: Wszystkie atrybuty'],
    ['common', 'Tryb: Tylko wspólne atrybuty'],
    ['differences', 'Tryb: Tylko różnice'],
  ] as const)('resolves the entire %s-mode caption in Polish', async (mode, caption) => {
    const renderer = new ComparisonPdfRenderer(translator());
    // Channel B overrides only the title; captions still come from the Polish bundle.
    expect(await pdfCopy(renderer, mode, 'pl-PL', CHANNEL_B)).toEqual({
      metadata: 'Tytuł kanału B', heading: 'Tytuł kanału B', caption,
    });
  });

  it('applies channel overrides before instance and bundle text, per render', async () => {
    const renderer = new ComparisonPdfRenderer(translator());
    const [onA, onB] = await Promise.all([
      pdfCopy(renderer, 'common', 'pl-PL', CHANNEL_A),
      pdfCopy(renderer, 'common', 'pl-PL', CHANNEL_B),
    ]);
    expect(onA).toEqual({
      metadata: 'Tytuł kanału A', heading: 'Tytuł kanału A', caption: 'Tryb kanału A',
    });
    expect(onB).toEqual({
      metadata: 'Tytuł kanału B', heading: 'Tytuł kanału B', caption: 'Tryb: Tylko wspólne atrybuty',
    });
    expect(await pdfCopy(renderer, 'common', 'pl-PL')).toEqual({
      metadata: 'Tytuł instancji', heading: 'Tytuł instancji', caption: 'Tryb: Tylko wspólne atrybuty',
    });
  });

  it('falls back through English translation layers when Polish entries are missing', async () => {
    const result = await pdfCopy(new ComparisonPdfRenderer(translator({ missingPolish: true })), 'differences', 'pl-PL');
    expect(result).toEqual({
      metadata: 'English fallback from the resolver', heading: 'English fallback from the resolver', caption: 'English differences override',
    });
    // An English channel override is served through the same resolver when a language is unsupported.
    const english = await pdfCopy(new ComparisonPdfRenderer(translator()), 'all', 'de-DE', CHANNEL_A);
    expect(english).toEqual({
      metadata: 'English fallback from the resolver', heading: 'English fallback from the resolver', caption: 'Mode: All attributes',
    });
  });
});

describe('fixed comparison PDF removed-product translation through the real resolver', () => {
  it('uses the channel override for marked columns and falls back through English when Polish is absent', async () => {
    const product = { id: '00000000-0000-4000-8000-000000000099', name: '(removed product)', sku: '', slug: '', type: 'simple' as const,
      primaryAssetUrl: null, primaryAssetId: null, price: null, available: false, minOrderQuantity: null,
      addedAt: '2026-05-01T12:00:00.000Z' };
    const renderName = async (instance: I18nService, channelId?: string) => {
      const def = await new ComparisonPdfRenderer(instance).buildDocumentDefinition(
        { ...view, products: [product] }, new AssetByteFetcher(), 'pl-PL', channelId, [0],
      );
      const table = (def.content as Array<{ table?: { body: Array<Array<{ stack?: Array<{ text?: string }> }>> } }>).find((c) => c.table)!.table!;
      return table.body[0]![1]!.stack![0]!.text;
    };
    expect(await renderName(translator(), CHANNEL_A)).toBe('Usunięty w kanale A');
    expect(await renderName(translator())).toBe('(usunięty produkt)');
    expect(await renderName(translator({ missingPolish: true }))).toBe('English removed-product fallback');
  });
});
