import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ScopeRef } from '@endora-commerce/contracts';
import { ScopedValuesReadService, type ScopedValuesReadDeps } from './scoped-values-read.service.js';
import type { ScopedProductState } from './scoped-values-state.js';

/**
 * Issue #2602 — the product editor's scoped read names its channels, and the library's alternate
 * text at the Global scope, in the language the admin reads the response in: any enabled
 * language, not English first. Without a language the answer keeps the identification order
 * (`en-US`, `en`, then any value).
 */

const CHANNEL = '00000000-0000-4000-8000-00000000c001';
const ASSET = '00000000-0000-4000-8000-00000000a001';

function state(): ScopedProductState {
  return {
    product: {
      id: '00000000-0000-4000-8000-00000000p001',
      sku: 'SKU-1',
      type: 'simple',
      attributeSetId: null,
      name: { 'en-US': 'Screw' },
      description: null,
      status: 'active',
      publishFrom: null,
      publishUntil: null,
      visibility: 'public',
      allowedOrganizationIds: [],
      minOrderQuantity: null,
      returnable: true,
      slug: 'screw',
      attributeValues: {},
      archivedAt: null,
      manageStock: false,
      backorderEnabled: false,
      lowStockThreshold: null,
      lowStockThresholdMode: 'inherit',
      fulfilmentStrategy: null,
      fulfilmentStrategyWarehouseOrder: null,
      downloadAssetId: null,
      downloadUrl: null,
    },
    version: '1',
    categoryIds: [],
    members: [
      { id: CHANNEL, code: 'b2b-de', name: { 'de-DE': 'Großhandel', 'en-US': 'Wholesale' }, languages: ['de-DE', 'en-US'] },
    ],
    pendingChannels: [],
    channelRows: [],
    languageRows: [],
    valueOverrides: [],
    galleryItems: [{ id: 'g1', assetId: ASSET, position: 0, altText: null, hidden: false }],
    galleryLabels: [],
    galleryOverrides: [],
    roleOverrides: [],
    attachments: [],
    attachmentOverrides: [],
    packagingUnits: [],
    packagingOverrides: [],
    urlKeys: [],
    attributes: new Map(),
  } as unknown as ScopedProductState;
}

function service(): ScopedValuesReadService {
  const deps = {
    membership: { listChannelsForEntity: async () => [] },
    listAttributes: async () => [],
    assets: {
      findByIds: async () => [
        { id: ASSET, storageUrl: '/a.png', altText: { 'de-DE': 'Eine Schraube', 'en-US': 'A screw' } },
      ],
    },
  } as unknown as ScopedValuesReadDeps;
  return new ScopedValuesReadService(() => ({}) as EntityManager, deps);
}

const GLOBAL: ScopeRef = { level: 'global' };

describe('the scoped read in the request language (issue #2602)', () => {
  it('names a channel in a German admin`s language', async () => {
    const data = await service().project(state(), GLOBAL, 'de');
    expect(data.validScopes.channels[0]!.name).toBe('Großhandel');
  });

  it('reads the library`s alternate text at Global in a German admin`s language', async () => {
    const data = await service().project(state(), GLOBAL, 'de');
    expect(data.gallery.items[0]!.assetAltText).toBe('Eine Schraube');
  });

  it('keeps English without a language', async () => {
    const data = await service().project(state(), GLOBAL);
    expect(data.validScopes.channels[0]!.name).toBe('Wholesale');
    expect(data.gallery.items[0]!.assetAltText).toBe('A screw');
  });

  it('shows a name in another language before the code, for a language nobody wrote', async () => {
    const one = state();
    one.members[0]!.name = { 'pl-PL': 'Hurt' };
    const data = await service().project(one, GLOBAL, 'de');
    expect(data.validScopes.channels[0]!.name).toBe('Hurt');
  });
});
