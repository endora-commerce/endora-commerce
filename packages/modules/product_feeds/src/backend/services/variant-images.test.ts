import { describe, expect, it } from 'vitest';
import { FeedGenerationService, type FeedItemHydrationScope } from './feed-generation.service.js';

/** Issue #377 — an item of a variant carries the images chosen for it, else those of its product. */
describe('the images of a variant in a feed', () => {
  const variant = (id: string) => ({ id, parentProductId: 'p1', sku: id, variantAttributeValues: {} });
  const generation = new FeedGenerationService({
    catalogProducts: {
      findByIds: async () => [{ id: 'p1', slug: 'p1', type: 'configurable', name: { 'pl-PL': 'p1' }, description: {}, attributeValues: {} }],
      listVariantsByProductIds: async () => [variant('red'), variant('blue'), variant('green')],
    },
    catalogCategories: { listAssignmentsForProducts: async () => [], findByIds: async () => [] },
    catalogGallery: {
      listForProducts: async () => [
        { productId: 'p1', assetId: 'front', position: 0 },
        { productId: 'p1', assetId: 'warm', position: 1, variantIds: ['red'] },
        { productId: 'p1', assetId: 'cold', position: 2, variantIds: ['blue', 'red'] },
        { productId: 'p1', assetId: 'private', position: 3, variantIds: ['blue'] },
      ],
    },
    catalogUrlKeys: { effectiveKeys: async () => new Map() },
    resolvePublicImageUrls: async () => new Map(['front', 'warm', 'cold'].map((id) => [id, `https://cdn.example.com/${id}.jpg`])),
    resolveAvailability: async () => new Map(),
    resolveVariantAvailability: async () => new Map(),
    resolveNamedListPrice: async () => new Map(),
    resolveTaxRate: async () => null,
  } as never);
  const scope: FeedItemHydrationScope = {
    salesChannelId: 'channel-1',
    channelDefaultCurrency: 'PLN',
    taxonomy: null,
    itemGranularity: 'variant',
    context: {
      languageCode: 'pl-PL',
      languageFallbacks: [],
      currencyCode: 'PLN',
      pricePresentation: 'net',
      taxCountry: null,
      storefrontOrigin: 'https://shop.example.com',
      channelUrl: { languages: ['pl-PL'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: false },
      salesChannelId: 'channel-1',
      priceListId: 'book',
    },
  };

  it('are the chosen ones in the order of the gallery, and the whole gallery for a variant without any', async () => {
    const url = (id: string): string => `https://cdn.example.com/${id}.jpg`;
    const items = await generation.hydrateItems(['p1'], scope);
    expect(items.map(({ variantId, imageUrls, privateImageCount }) => [variantId, imageUrls, privateImageCount])).toEqual([
      ['red', [url('warm'), url('cold')], 0],
      ['blue', [url('cold')], 1],
      ['green', [url('front'), url('warm'), url('cold')], 1],
    ]);
  });
});
