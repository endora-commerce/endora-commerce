import { describe, expect, it, vi } from 'vitest';
import { MetadataStorage, type EntityMetadata } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, scopedValueInvalidDetailsSchema, type ScopeRef, type SeoEntityType } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import { SEO_PRODUCT_ROW_VALUE_PROPERTIES, createSeoProductMetaWritePort, planSeoProductRowWrite, type SeoProductRowValues } from './product-meta-write.js';
import { seoMetaValueRefusal } from './seo-meta-value-rules.js';

/**
 * `specs/220-page-robots-canonical/` T032 (FR-001, FR-003, FR-004, FR-005; `contracts/directives-api.md`
 * §3) — the product write port takes the page directives beside the five metadata fields.
 *
 * - `robots` is one of the four tokens; `canonical` is a §1 cell, stored as its columns and read back
 *   as the same cell;
 * - neither takes an empty override (`not_emptyable`), `inherit` at Global is refused as for every
 *   product field (`inherit_at_global`), and the neutral *Index, follow* and `self` are accepted at
 *   Global — the resolver reads them as no directive;
 * - a §1 problem, a canonical naming the product itself and a missing identity target are each
 *   `422 SCOPED_VALUE_INVALID`, `field: 'seo:canonical'`, reason `invalid`, the message naming the
 *   specific reason, and nothing is written;
 * - a row is deleted only when every column, directives included, is `NULL`.
 *
 * The rows themselves are pinned against PostgreSQL by `backend/test/contract/seo/product-meta-write-port.test.ts`.
 */

const PRODUCT = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b2';
const CHANNEL = '00000000-0000-4000-8000-0000000000c3';
const G: ScopeRef = { level: 'global' };
const C: ScopeRef = { level: 'channel', channelId: CHANNEL };
const CL: ScopeRef = { level: 'channel_language', channelId: CHANNEL, languageCode: 'pl-PL' };

const EMPTY_ROW: SeoProductRowValues = {
  title: null,
  description: null,
  ogTitle: null,
  ogDescription: null,
  ogImageUrl: null,
  robots: null,
  canonical: null,
};

/** An EntityManager whose one row at the scope is `row`; it records every statement. */
function fakeEm(row: Record<string, unknown> | null = null) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const em = {
    execute: vi.fn(async (sql: string, params: unknown[] = []) => {
      statements.push({ sql, params });
      return sql.trimStart().startsWith('select') ? (row === null ? [] : [row]) : [];
    }),
  } as unknown as EntityManager;
  const writes = () => statements.filter((s) => !s.sql.trimStart().startsWith('select'));
  return { em, writes };
}

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
}

describe('220 — planSeoProductRowWrite', () => {
  it('sets both directives on a new row and reads them back as cells', () => {
    const plan = planSeoProductRowWrite(null, {
      robots: { op: 'set', value: 'NOINDEX, FOLLOW' },
      canonical: { op: 'set', value: `category:${OTHER}` },
    });
    expect(plan.action).toBe('insert');
    expect(plan.next.robots).toBe('NOINDEX, FOLLOW');
    expect(plan.next.canonical).toEqual({ kind: 'entity', entityType: 'category', entityId: OTHER });
    expect(plan.before).toEqual({ robots: { inherited: true }, canonical: { inherited: true } });
    expect(plan.after).toEqual({ robots: { own: 'NOINDEX, FOLLOW' }, canonical: { own: `category:${OTHER}` } });
  });

  it('keeps a row holding only a directive', () => {
    const current = { ...EMPTY_ROW, title: 'T', robots: 'NOINDEX, FOLLOW' as const };
    const plan = planSeoProductRowWrite(current, { title: { op: 'inherit' } });
    expect(plan.action).toBe('update');
    expect(plan.next).toEqual({ ...EMPTY_ROW, robots: 'NOINDEX, FOLLOW' });
  });

  it('keeps a row holding only a canonical override', () => {
    const current = { ...EMPTY_ROW, robots: 'NOINDEX, FOLLOW' as const, canonical: { kind: 'path', path: '/en/x' } as const };
    expect(planSeoProductRowWrite(current, { robots: { op: 'inherit' } }).action).toBe('update');
  });

  it('deletes the row once every column, directives included, is NULL', () => {
    const current = { ...EMPTY_ROW, canonical: { kind: 'self' } as const };
    const plan = planSeoProductRowWrite(current, { canonical: { op: 'inherit' } });
    expect(plan.action).toBe('delete');
    expect(plan.before).toEqual({ canonical: { own: 'self' } });
    expect(plan.after).toEqual({ canonical: { inherited: true } });
  });

  it('writes nothing when no row exists and every named field inherits', () => {
    expect(planSeoProductRowWrite(null, { robots: { op: 'inherit' } }).action).toBe('none');
  });
});

describe('220 — the write port and the page directives', () => {
  const port = (lookup = vi.fn(async (_type: SeoEntityType, ids: readonly string[]) => new Set(ids))) => ({ port: createSeoProductMetaWritePort({ lookup }), lookup });

  it.each([G, C, CL])('writes a robots token and a canonical cell at %o', async (scope) => {
    const { em, writes } = fakeEm();
    const { port: p } = port();
    const result = await p.applyWithin(em, {
      productId: PRODUCT,
      scope,
      changes: { robots: { op: 'set', value: 'INDEX, NOFOLLOW' }, canonical: { op: 'set', value: '/en/c/drills' } },
    });
    expect(result.after).toEqual({ robots: { own: 'INDEX, NOFOLLOW' }, canonical: { own: '/en/c/drills' } });
    expect(writes()).toHaveLength(1);
    expect(writes()[0]!.sql).toMatch(/^\s*insert into seo_meta_overrides/);
    expect(writes()[0]!.params).toEqual(expect.arrayContaining(['INDEX, NOFOLLOW', 'path', '/en/c/drills']));
  });

  it('reads the stored directives as their own values', async () => {
    const { em } = fakeEm({
      id: 'row',
      robots: 'NOINDEX, NOFOLLOW',
      canonical_kind: 'entity',
      canonical_entity_type: 'product',
      canonical_entity_id: OTHER,
      canonical_path: null,
    });
    const { port: p } = port();
    expect(await p.readWithin(em, { productId: PRODUCT, scope: C, fields: ['robots', 'canonical', 'title'] })).toEqual({
      robots: { own: 'NOINDEX, NOFOLLOW' },
      canonical: { own: `product:${OTHER}` },
      title: { inherited: true },
    });
  });

  it('accepts the neutral values at Global', async () => {
    const { em, writes } = fakeEm();
    const { port: p } = port();
    await p.applyWithin(em, {
      productId: PRODUCT,
      scope: G,
      changes: { robots: { op: 'set', value: 'INDEX, FOLLOW' }, canonical: { op: 'set', value: 'self' } },
    });
    expect(writes()).toHaveLength(1);
  });

  it.each([
    ['robots', { op: 'empty' }, C, 'not_emptyable'],
    ['canonical', { op: 'empty' }, CL, 'not_emptyable'],
    ['robots', { op: 'inherit' }, G, 'inherit_at_global'],
    ['canonical', { op: 'inherit' }, G, 'inherit_at_global'],
    ['robots', { op: 'set', value: 'noindex' }, C, 'invalid'],
  ] as const)('refuses %s %o at %o as %s, writing nothing', async (field, op, scope, reason) => {
    const { em, writes } = fakeEm();
    const { port: p } = port();
    const error = await refusal(p.applyWithin(em, { productId: PRODUCT, scope, changes: { [field]: op } }));
    expect(error.statusCode).toBe(422);
    expect(error.code).toBe(ERROR_CODES.SCOPED_VALUE_INVALID);
    expect(scopedValueInvalidDetailsSchema.parse(error.details).fields).toEqual([{ field: `seo:${field}`, scope, reason }]);
    expect(writes()).toHaveLength(0);
  });

  it.each([
    ['a malformed cell', 'nonsense', 'malformed'],
    ['a path with a query', '/en/c/drills?sort=price', 'has_query'],
    ['an unsafe path', '//evil.example/x', 'unsafe_path'],
    ['a protected path', '/api/x', 'protected_path'],
    ['an over-long path', `/${'a'.repeat(2048)}`, 'too_long'],
    ['the product itself', `product:${PRODUCT}`, 'target_self'],
    ['the product itself in upper case', `product:${PRODUCT.toUpperCase()}`, 'target_self'],
  ])('refuses %s as invalid, naming the reason, writing nothing', async (_name, cell, specific) => {
    const { em, writes } = fakeEm();
    const { port: p, lookup } = port();
    const error = await refusal(p.applyWithin(em, { productId: PRODUCT, scope: C, changes: { canonical: { op: 'set', value: cell } } }));
    expect(error.code).toBe(ERROR_CODES.SCOPED_VALUE_INVALID);
    expect(scopedValueInvalidDetailsSchema.parse(error.details).fields).toEqual([{ field: 'seo:canonical', scope: C, reason: 'invalid' }]);
    expect(error.message).toContain(specific);
    expect(error.details).toMatchObject({ code: `canonical_${specific}` });
    expect(lookup).not.toHaveBeenCalled();
    expect(writes()).toHaveLength(0);
  });

  it('refuses a missing identity target as invalid, naming target_missing, through the owners’ read ports', async () => {
    const { em, writes } = fakeEm();
    const { port: p, lookup } = port(vi.fn(async () => new Set<string>()));
    const error = await refusal(
      p.applyWithin(em, { productId: PRODUCT, scope: CL, changes: { canonical: { op: 'set', value: `cms_page:${OTHER}` } } }),
    );
    expect(lookup).toHaveBeenCalledWith('cms_page', [OTHER]);
    expect(scopedValueInvalidDetailsSchema.parse(error.details).fields).toEqual([{ field: 'seo:canonical', scope: CL, reason: 'invalid' }]);
    expect(error.message).toContain('target_missing');
    expect(error.details).toMatchObject({ code: 'canonical_target_missing' });
    expect(writes()).toHaveLength(0);
  });

  it('checks an identity target only for an identity cell', async () => {
    const { em } = fakeEm();
    const { port: p, lookup } = port();
    await p.applyWithin(em, { productId: PRODUCT, scope: C, changes: { canonical: { op: 'set', value: 'self' } } });
    await p.applyWithin(em, { productId: PRODUCT, scope: C, changes: { canonical: { op: 'set', value: `category:${OTHER}` } } });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('a refused directive leaves the metadata of the same call unwritten', async () => {
    const { em, writes } = fakeEm();
    const { port: p } = port();
    await refusal(
      p.applyWithin(em, {
        productId: PRODUCT,
        scope: C,
        changes: { title: { op: 'set', value: 'Kept out' }, canonical: { op: 'set', value: `product:${PRODUCT}` } },
      }),
    );
    expect(writes()).toHaveLength(0);
  });
});

/**
 * Spec 216 (FR-063; coordinator ruling 3 of 2026-12-23) — the product write rule deletes a product
 * override row only when it holds nothing. `applyWithin` decides that over
 * {@link SEO_PRODUCT_ROW_VALUE_PROPERTIES}; a value property of `SeoMetaOverride` missing there would
 * be dropped silently: a row whose five 216 fields are inherited but which still holds that value
 * (spec 220's robots directive, its canonical override) would be deleted.
 * This guard holds the list to the entity.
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
 * Review of #2959, fixes 3 and 4 — the port never reports a write it did not make. A field the port
 * does not store is a programming error (a column bound without widening the port), so `readWithin` and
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

  it('readWithin throws on a field it does not store', async () => {
    await expect(port.readWithin(untouched, { productId, scope, fields: ['title', 'keywords' as never] })).rejects.toThrow(
      /unknown SEO field "keywords"/,
    );
  });

  it('applyWithin throws on a change it does not store', async () => {
    await expect(
      port.applyWithin(untouched, { productId, scope, changes: { keywords: { op: 'set', value: 'x' } } as never }),
    ).rejects.toThrow(/unknown SEO field "keywords"/);
  });

  it('the error is a programming error, not a cell refusal', async () => {
    const error = await port.readWithin(untouched, { productId, scope, fields: ['keywords' as never] }).catch((caught: unknown) => caught);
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
