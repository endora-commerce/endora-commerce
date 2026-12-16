import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { CatalogProductRecord, FeedTemplatePreviewRequest } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import type { ProductFeedVisibilityNarrower } from '../product-visibility-refusal.js';
import type { FeedItemSource } from './item-field-resolver.interface.js';
import { TemplatePreviewService } from './template-preview.service.js';

/**
 * `specs/202-product-visibility-rules/` T151 (FR-106, D29, US5-33, FR-005) — the template preview of
 * a product hidden from the acting administrator answers exactly as an unknown product, and nothing of
 * it is hydrated; a hidden variant named by id answers as an unknown variant; with no variant named a
 * hidden variant is never picked; a product with no visible variant answers as an unknown product.
 *
 * Ids are compared through the catalog's spelling: the fake narrower answers database-spelled
 * (lower-case) ids, as the real `filterVisible` does, so a visible product or variant named in upper
 * case still renders.
 */

const CHANNEL_ID = '66666666-6666-4666-8666-666666666666';
const VISIBLE = 'aaaaaaaa-0000-4000-8000-00000000000a';
const HIDDEN = 'bbbbbbbb-0000-4000-8000-00000000000b';
const ALL_VARIANTS_HIDDEN = 'cccccccc-0000-4000-8000-00000000000c';
const UNKNOWN = 'dddddddd-0000-4000-8000-00000000000d';
const V_HIDDEN = 'eeeeeeee-0000-4000-8000-0000000000e1';
const V_VISIBLE = 'eeeeeeee-0000-4000-8000-0000000000e2';
const V_VISIBLE_2 = 'eeeeeeee-0000-4000-8000-0000000000e3';
const V_OTHER_HIDDEN = 'eeeeeeee-0000-4000-8000-0000000000e4';

/** Variants per product, in the order `hydrateItems` answers them: the hidden one first. */
const VARIANTS: Record<string, string[]> = {
  [VISIBLE]: [V_HIDDEN, V_VISIBLE, V_VISIBLE_2],
  [HIDDEN]: [],
  [ALL_VARIANTS_HIDDEN]: [V_OTHER_HIDDEN],
};

const VISIBLE_PRODUCTS = new Set([VISIBLE, ALL_VARIANTS_HIDDEN]);
const VISIBLE_VARIANTS = new Set([V_VISIBLE, V_VISIBLE_2]);

function item(productId: string, variantId: string | null): FeedItemSource {
  return { productId, variantId, sku: `SKU-${variantId ?? productId}`, name: 'Item' } as unknown as FeedItemSource;
}

function build() {
  const hydrateItems = vi.fn(async (productIds: string[]) =>
    productIds.flatMap((id) => {
      const variants = VARIANTS[id] ?? [];
      return variants.length > 0 ? variants.map((v) => item(id, v)) : [item(id, null)];
    }),
  );
  const resolve = vi.fn((input: { item: FeedItemSource }) => {
    void input;
    return { fields: [], skipped: false, skipReason: null, issues: [] };
  });
  const em = {
    findOne: async (entity: unknown, where: { id?: string }) =>
      entity === SalesChannel && where.id === CHANNEL_ID
        ? {
            id: CHANNEL_ID,
            defaultCurrency: 'PLN',
            defaultLanguage: 'pl-PL',
            languages: ['pl-PL'],
            prefixDefaultLanguage: false,
          }
        : null,
    find: async () => [],
  } as unknown as EntityManager;
  const service = new TemplatePreviewService({
    emFactory: () => em,
    catalogProducts: {
      // Postgres reads a UUID in either case and answers its own spelling.
      findById: async (id: string) =>
        VARIANTS[id.toLowerCase()] !== undefined
          ? ({ id: id.toLowerCase(), sku: 'SKU', name: 'Product' } as unknown as CatalogProductRecord)
          : null,
    } as never,
    generation: { hydrateItems } as never,
    resolver: { resolve } as never,
    listProductFieldKeys: async () => new Set<string>(),
    listActiveLanguages: async () => [],
    loadTaxonomyResolution: async () => {
      throw new Error('not bound');
    },
    storefrontOriginFor: async () => 'https://shop.example',
  });
  return { service, hydrateItems, resolve };
}

/** Answers the database's spelling (lower case) of every id it lets through. */
function narrower() {
  const visible = vi.fn(async (asked: { productIds?: readonly string[]; variantIds?: readonly string[] }) => ({
    productIds: new Set((asked.productIds ?? []).map((id) => id.toLowerCase()).filter((id) => VISIBLE_PRODUCTS.has(id))),
    variantIds: new Set((asked.variantIds ?? []).map((id) => id.toLowerCase()).filter((id) => VISIBLE_VARIANTS.has(id))),
  }));
  const value: ProductFeedVisibilityNarrower = { visible };
  return { narrower: value, visible };
}

function request(productId: string, variantId?: string): FeedTemplatePreviewRequest {
  return {
    draft: {
      providerCode: 'custom',
      outputFormat: 'csv',
      itemGranularity: 'variant',
      taxonomyProviderCode: null,
      fields: [{ outputName: 'sku', sourceKind: 'sku', sortOrder: 0 }],
    },
    context: { salesChannelId: CHANNEL_ID },
    productId,
    ...(variantId !== undefined ? { variantId } : {}),
  } as unknown as FeedTemplatePreviewRequest;
}

async function failure(promise: Promise<unknown>): Promise<HttpError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
}

const shape = (e: HttpError) => ({ status: e.statusCode, code: e.code, message: e.message, details: e.details ?? null });

/** The item the preview rendered: the one handed to the resolver. */
const rendered = (resolve: ReturnType<typeof build>['resolve']) => resolve.mock.calls[0]![0].item;

describe('template preview — narrowed by the acting administrator’s visibility (spec 202 FR-106)', () => {
  it('a hidden product answers exactly as an unknown one, and is never hydrated', async () => {
    const { service, hydrateItems } = build();
    const { narrower: n } = narrower();
    const unknown = shape(await failure(service.preview(request(UNKNOWN), n)));
    expect(unknown).toEqual({ status: 404, code: 'NOT_FOUND', message: 'Product not found.', details: null });
    const hidden = shape(await failure(service.preview(request(HIDDEN), n)));
    expect(hidden).toEqual(unknown);
    expect(hydrateItems).not.toHaveBeenCalled();
  });

  it('a named hidden variant of a visible product answers exactly as an unknown variant', async () => {
    const { service } = build();
    const { narrower: n } = narrower();
    const unknownVariant = shape(await failure(service.preview(request(VISIBLE, UNKNOWN), n)));
    expect(unknownVariant).toEqual({ status: 404, code: 'NOT_FOUND', message: 'Product variant not found.', details: null });
    expect(shape(await failure(service.preview(request(VISIBLE, V_HIDDEN), n)))).toEqual(unknownVariant);
  });

  it('no variant named ⇒ the first visible item is rendered, never the hidden first one', async () => {
    const { service, resolve } = build();
    const { narrower: n } = narrower();
    await service.preview(request(VISIBLE), n);
    expect(rendered(resolve).variantId).toBe(V_VISIBLE);
  });

  it('a product whose every variant is hidden answers as an unknown product, with or without a variant named', async () => {
    const { service } = build();
    const { narrower: n } = narrower();
    const unknown = shape(await failure(service.preview(request(UNKNOWN), n)));
    expect(shape(await failure(service.preview(request(ALL_VARIANTS_HIDDEN), n)))).toEqual(unknown);
    expect(shape(await failure(service.preview(request(ALL_VARIANTS_HIDDEN, V_OTHER_HIDDEN), n)))).toEqual(unknown);
  });

  it('a visible product and variant named in upper case are rendered, not refused (catalog spelling)', async () => {
    const { service, resolve } = build();
    const { narrower: n } = narrower();
    await expect(service.preview(request(VISIBLE.toUpperCase()), n)).resolves.toBeDefined();
    expect(rendered(resolve).productId).toBe(VISIBLE);
    resolve.mockClear();
    await expect(service.preview(request(VISIBLE.toUpperCase(), V_VISIBLE_2.toUpperCase()), n)).resolves.toBeDefined();
    expect(rendered(resolve).variantId).toBe(V_VISIBLE_2);
  });

  it('a hidden product named in upper case still answers exactly as an unknown one', async () => {
    const { service, hydrateItems } = build();
    const { narrower: n } = narrower();
    const unknown = shape(await failure(service.preview(request(UNKNOWN), n)));
    expect(shape(await failure(service.preview(request(HIDDEN.toUpperCase()), n)))).toEqual(unknown);
    expect(shape(await failure(service.preview(request(VISIBLE, V_HIDDEN.toUpperCase()), n)))).toEqual(
      shape(await failure(service.preview(request(VISIBLE, UNKNOWN), n))),
    );
    expect(hydrateItems.mock.calls.flatMap(([asked]) => asked)).not.toContain(HIDDEN);
  });

  it('the narrower is asked with the catalog record’s ids, not the request’s spelling', async () => {
    const { service } = build();
    const { narrower: n, visible } = narrower();
    await service.preview(request(VISIBLE.toUpperCase()), n);
    const askedProducts = visible.mock.calls.flatMap(([asked]) => [...(asked.productIds ?? [])]);
    expect(askedProducts).toContain(VISIBLE);
    expect(askedProducts).not.toContain(VISIBLE.toUpperCase());
  });

  it('null ⇒ today’s behaviour: the hidden product and its first variant render (pin)', async () => {
    const { service, resolve } = build();
    await service.preview(request(HIDDEN), null);
    expect(rendered(resolve).productId).toBe(HIDDEN);
    resolve.mockClear();
    await service.preview(request(VISIBLE), null);
    expect(rendered(resolve).variantId).toBe(V_HIDDEN);
    resolve.mockClear();
    await service.preview(request(VISIBLE, V_HIDDEN), null);
    expect(rendered(resolve).variantId).toBe(V_HIDDEN);
    expect(shape(await failure(service.preview(request(UNKNOWN), null)))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Product not found.',
      details: null,
    });
  });

  it('null ⇒ the variant id is compared exactly, as before: one named in upper case answers as an unknown variant (T168, SC-003)', async () => {
    const { service } = build();
    expect(shape(await failure(service.preview(request(VISIBLE, V_VISIBLE_2.toUpperCase()), null)))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Product variant not found.',
      details: null,
    });
  });

  it('a narrower that rejects ⇒ its own error, not caught (TM-22)', async () => {
    const { service } = build();
    const boom = new Error('scope read failed');
    await expect(service.preview(request(VISIBLE), { visible: async () => Promise.reject(boom) })).rejects.toBe(boom);
  });
});
