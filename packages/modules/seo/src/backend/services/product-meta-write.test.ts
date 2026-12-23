import { describe, expect, it } from 'vitest';
import { MetadataStorage, type EntityMetadata } from '@mikro-orm/core';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import { SEO_PRODUCT_ROW_VALUE_PROPERTIES } from './product-meta-write.js';

/**
 * Spec 216 (FR-063; coordinator ruling 3 of 2026-12-23) — the product write rule deletes a product
 * override row only when it holds nothing. `applyWithin` decides that over
 * {@link SEO_PRODUCT_ROW_VALUE_PROPERTIES}; a value property of `SeoMetaOverride` missing there would
 * be dropped silently: a row whose five 216 fields are inherited but which still holds that value
 * (spec 220's robots directive, its canonical override) would be deleted.
 *
 * No such property exists on 216's base, so the behaviour cannot be shown with a stored value. This
 * guard holds the list to the entity instead: whichever of 216 and spec 220 merges second turns it
 * red until the product write rule reads every value property.
 */
function decoratedMetadataOf(cls: object): EntityMetadata {
  return (cls as Record<symbol, EntityMetadata>)[MetadataStorage.META_SYMBOL]!;
}

/** Identity, address and bookkeeping: everything else on the row is a value. */
const NOT_VALUES = new Set(['id', 'entityType', 'entityId', 'locale', 'salesChannelId', 'createdAt', 'updatedAt']);

describe('the product write rule decides removal over every value of the row (FR-063 guard)', () => {
  it('reads every value property of SeoMetaOverride', () => {
    const values = Object.keys(decoratedMetadataOf(SeoMetaOverride).properties).filter((name) => !NOT_VALUES.has(name));
    expect(values.length).toBeGreaterThan(0);
    expect([...SEO_PRODUCT_ROW_VALUE_PROPERTIES].sort()).toEqual(values.sort());
  });
});
