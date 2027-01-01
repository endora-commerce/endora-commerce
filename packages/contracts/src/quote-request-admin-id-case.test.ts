import { describe, expect, it } from 'vitest';
import { adminCreateQuoteRequestSchema, adminPatchQuoteRequestSchema } from './quote-requests.js';

/**
 * Spec 202 (QA 3a, security NIT) — the operator's quote bodies name products, variants and stored
 * lines by UUID in either case; the write keys everything by the stored lower-case id, so the ids
 * are lower-cased at parse (`canonicalUuidSchema`, as the catalog's write requests since
 * `202-canonical-product-ids`). An upper-case id used to answer 500 on create and modify.
 */
const PRODUCT = '0A1B2C3D-4E5F-4A7B-8C9D-0E1F2A3B4C5D';
const VARIANT = 'ABCDEF01-2345-4789-ABCD-EF0123456789';
const LINE = 'FEDCBA98-7654-4321-8FED-CBA987654321';
const SPLIT = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
const ORG = '11111111-2222-4333-8444-555555555555';

describe('admin quote request bodies — ids are canonical (lower-case)', () => {
  it('create: productId and variantId', () => {
    const body = adminCreateQuoteRequestSchema.parse({
      organizationId: ORG,
      customerAccountId: ORG,
      items: [{ productId: PRODUCT, variantId: VARIANT, quantity: 1 }],
    });
    expect(body.items[0]).toMatchObject({ productId: PRODUCT.toLowerCase(), variantId: VARIANT.toLowerCase() });
  });

  it('modify: id, productId, variantId and splitFromId', () => {
    const body = adminPatchQuoteRequestSchema.parse({
      items: [
        { id: LINE, productId: PRODUCT, variantId: VARIANT, quantity: 1 },
        { productId: PRODUCT, splitFromId: SPLIT, quantity: 2 },
      ],
    });
    expect(body.items?.[0]).toMatchObject({
      id: LINE.toLowerCase(),
      productId: PRODUCT.toLowerCase(),
      variantId: VARIANT.toLowerCase(),
    });
    expect(body.items?.[1]).toMatchObject({ productId: PRODUCT.toLowerCase(), splitFromId: SPLIT.toLowerCase() });
  });

  it('still refuses what is not a UUID', () => {
    expect(
      adminCreateQuoteRequestSchema.safeParse({ organizationId: ORG, customerAccountId: ORG, items: [{ productId: 'not-a-uuid', quantity: 1 }] })
        .success,
    ).toBe(false);
  });
});
