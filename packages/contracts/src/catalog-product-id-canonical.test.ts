import { describe, expect, it } from 'vitest';
import {
  bulkCreateLinksRequestSchema,
  bulkUpdateProductsRequestSchema,
  createBundleSlotOptionRequestSchema,
  createGroupedItemRequestSchema,
} from './catalog.js';
import {
  ArchiveProductsParamsSchema,
  AssignProductsToCategoryParamsSchema,
  RemoveProductsFromCategoryParamsSchema,
  RestoreProductsParamsSchema,
  SetProductStatusParamsSchema,
  SetProductsVisibilityParamsSchema,
} from './prompt-actions.js';

/**
 * Spec 202 — a product id a write names is canonicalised at ingress: the database reads a UUID in
 * either case, so the request carries it lower-case and every audit entry, hook payload, stored
 * selection and undo record downstream names the product one way.
 */
const ID = '0e8a3b2c-1111-4222-8333-abcdefabcdef';
const UPPER = ID.toUpperCase();
const CATEGORY = '00000000-0000-4000-8000-0000000000c1';

describe('catalog write requests carry product ids lower-case', () => {
  it('the bulk update', () => {
    const parsed = bulkUpdateProductsRequestSchema.parse({ productIds: [UPPER], fields: { status: 'active' } });
    expect(parsed.productIds).toEqual([ID]);
  });

  it.each([
    ['archive', ArchiveProductsParamsSchema, {}],
    ['restore', RestoreProductsParamsSchema, {}],
    ['set status', SetProductStatusParamsSchema, { status: 'active' }],
    ['set visibility', SetProductsVisibilityParamsSchema, { visibility: 'public' }],
    ['assign to category', AssignProductsToCategoryParamsSchema, { categoryId: CATEGORY }],
    ['remove from category', RemoveProductsFromCategoryParamsSchema, { categoryId: CATEGORY }],
  ] as const)('the assistant %s tool', (_name, schema, rest) => {
    expect(schema.parse({ productIds: [UPPER], ...rest }).productIds).toEqual([ID]);
  });

  it('a link, a grouped child and a bundle option name their product lower-case', () => {
    expect(bulkCreateLinksRequestSchema.parse({ links: [{ targetProductId: UPPER, kind: 'related' }] }).links[0]!.targetProductId).toBe(ID);
    expect(createGroupedItemRequestSchema.parse({ childProductId: UPPER, quantity: 1 }).childProductId).toBe(ID);
    expect(createBundleSlotOptionRequestSchema.parse({ optionProductId: UPPER }).optionProductId).toBe(ID);
  });

  it('a non-UUID is still refused', () => {
    expect(bulkUpdateProductsRequestSchema.safeParse({ productIds: [`{${ID}}`], fields: { status: 'active' } }).success).toBe(false);
  });
});
