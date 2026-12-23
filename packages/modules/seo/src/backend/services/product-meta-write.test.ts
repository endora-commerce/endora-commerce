import { describe, expect, it } from 'vitest';
import { MetadataStorage, type EntityMetadata } from '@mikro-orm/core';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import { HttpError } from '@endora-commerce/platform/http';
import { SEO_PRODUCT_ROW_VALUE_PROPERTIES, createSeoProductMetaWritePort } from './product-meta-write.js';
import { seoMetaValueRefusal } from './seo-meta-value-rules.js';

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

/**
 * Review of #2959, fixes 3 and 4 — the port never reports a write it did not make. A field outside the
 * five is a programming error (a column bound without widening the port), so `readWithin` and
 * `applyWithin` throw on it rather than answering `{ inherited: true }` or dropping it; an op other
 * than `set`, `empty` or `inherit` is refused `invalid` rather than clearing the stored value. Both
 * are decided before the port touches the database: the stand-in below throws if it is touched.
 */
describe('the product write port refuses what it cannot write (review fixes 3, 4)', () => {
  const untouched = new Proxy(
    {},
    {
      get(_target, property) {
        throw new Error(`the EntityManager was touched (${String(property)})`);
      },
    },
  ) as never;
  const port = createSeoProductMetaWritePort();
  const productId = '00000000-0000-4000-8000-000000000001';
  const scope = { level: 'global' } as const;

  it('readWithin throws on a field outside the five', async () => {
    await expect(port.readWithin(untouched, { productId, scope, fields: ['title', 'robots' as never] })).rejects.toThrow(
      /unknown SEO field "robots"/,
    );
  });

  it('applyWithin throws on a change outside the five', async () => {
    await expect(
      port.applyWithin(untouched, { productId, scope, changes: { robots: { op: 'set', value: 'noindex' } } as never }),
    ).rejects.toThrow(/unknown SEO field "robots"/);
  });

  it('the error is a programming error, not a cell refusal', async () => {
    const error = await port.readWithin(untouched, { productId, scope, fields: ['robots' as never] }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(HttpError);
  });

  it('seoMetaValueRefusal refuses an op other than set, empty or inherit as invalid', () => {
    expect(seoMetaValueRefusal('title', { op: 'clear', value: 'x' } as never, true)).toBe('invalid');
    expect(seoMetaValueRefusal('title', { op: 'clear' } as never, true)).toBe('invalid');
    expect(seoMetaValueRefusal('title', { op: 'set', value: 'x' }, true)).toBeNull();
    expect(seoMetaValueRefusal('title', { op: 'empty' }, true)).toBeNull();
    expect(seoMetaValueRefusal('title', { op: 'inherit' }, true)).toBeNull();
  });

  it('applyWithin refuses an unknown op as invalid instead of clearing the stored value', async () => {
    const error = await port
      .applyWithin(untouched, { productId, scope, changes: { title: { op: 'clear', value: 'x' } as never } })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).details).toMatchObject({ field: 'seo.title', reason: 'invalid' });
  });
});
