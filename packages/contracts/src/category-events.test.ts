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
