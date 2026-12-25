import { describe, expect, it } from 'vitest';
import * as catalog from './catalog.js';

/**
 * Issue #1971 — `category.created.v1` and `category.deleted.v1`, raised by the
 * `catalog` Category Commands, are `catalog`'s contract. A subscriber (the
 * storefront navigation flush, the search re-index of a deleted category's
 * products) parses the payload against these schemas rather than reading the
 * emitter's source to learn what it carries. They mirror `category.updated.v1`:
 * the category id, beside the `eventId` / `occurredAt` envelope every
 * in-process event carries.
 */
describe('catalog owns its category create and delete event payloads', () => {
  const envelope = { eventId: '1d7a1b0e-6c51-4c3e-9d8b-3d2b1e2f0a11', occurredAt: '2026-12-09T10:00:00.000Z' };
  const categoryId = '0b8f5f0e-2a0e-4f55-8a53-0f3f7cbe0a01';

  it('parses the payload of category.created.v1', () => {
    expect(catalog.categoryCreatedEventSchema.parse({ ...envelope, categoryId })).toMatchObject({ categoryId });
  });

  it('parses the payload of category.deleted.v1', () => {
    expect(catalog.categoryDeletedEventSchema.parse({ ...envelope, categoryId })).toMatchObject({ categoryId });
  });

  it('refuses a payload with no category id, or one that is not a uuid', () => {
    expect(catalog.categoryCreatedEventSchema.safeParse(envelope).success).toBe(false);
    expect(catalog.categoryDeletedEventSchema.safeParse({ ...envelope, categoryId: 'bolts' }).success).toBe(false);
  });
});

/**
 * Feature 214 (T005; `contracts/ports-and-events.md` §5) — `category.url_keys.updated.v1`, raised by
 * every Command whose key write changed a category's Channel or Channel × language keys (and beside
 * `category.updated.v1` when its Global key changed). Subscribers — catalog's storefront flush,
 * megamenu, seo, spec 213's address source — parse it against this schema.
 */
describe('catalog owns the category URL-key event payload', () => {
  const envelope = { eventId: '1d7a1b0e-6c51-4c3e-9d8b-3d2b1e2f0a11', occurredAt: '2026-12-17T10:00:00.000Z' };
  const categoryId = '0b8f5f0e-2a0e-4f55-8a53-0f3f7cbe0a01';

  it('parses the payload of category.url_keys.updated.v1', () => {
    expect(catalog.categoryUrlKeysUpdatedEventSchema.parse({ ...envelope, categoryId })).toMatchObject({ categoryId });
  });

  it('refuses a payload with no category id, or one that is not a uuid', () => {
    expect(catalog.categoryUrlKeysUpdatedEventSchema.safeParse(envelope).success).toBe(false);
    expect(catalog.categoryUrlKeysUpdatedEventSchema.safeParse({ ...envelope, categoryId: 'drills' }).success).toBe(false);
  });
});

/** Feature 214 (T005; `contracts/admin-api.md` §3) — the create and update requests carry scoped keys. */
describe('the category create and update requests accept channelUrlKeys and confirmRedirectShadows', () => {
  const channelId = '00000000-0000-4000-8000-0000000000c1';
  const create = { name: { en: 'Drills' }, slug: 'drills' };

  it('accepts both as optional', () => {
    expect(catalog.createCategoryRequestSchema.safeParse(create).success).toBe(true);
    expect(
      catalog.createCategoryRequestSchema.safeParse({
        ...create,
        channelUrlKeys: [{ channelId, key: 'power-drills' }, { channelId, languageCode: 'en-US', key: { inherit: true } }],
        confirmRedirectShadows: ['power-drills'],
      }).success,
    ).toBe(true);
    expect(catalog.updateCategoryRequestSchema.safeParse({ channelUrlKeys: [{ channelId, languageCode: null, key: 'x' }] }).success).toBe(
      true,
    );
    expect(catalog.updateCategoryRequestSchema.safeParse({ confirmRedirectShadows: ['x'] }).success).toBe(true);
  });

  it('refuses a null key and more than 2 000 entries', () => {
    expect(catalog.updateCategoryRequestSchema.safeParse({ channelUrlKeys: [{ channelId, key: null }] }).success).toBe(false);
    const many = Array.from({ length: 2001 }, () => ({ channelId, key: 'x' }));
    expect(catalog.createCategoryRequestSchema.safeParse({ ...create, channelUrlKeys: many }).success).toBe(false);
    expect(catalog.updateCategoryRequestSchema.safeParse({ channelUrlKeys: many }).success).toBe(false);
  });
});
